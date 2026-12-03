'use strict';
// chrome-app.js — run a local web UI in Chrome, driven by node, with no HTTP
// server. Written to be lifted into other tools unchanged (it knows nothing
// about dolphin-lite-web); it uses only node built-ins.
//
// How it works
//   • node starts Chrome with --remote-debugging-pipe and its own profile
//     directory, and talks the Chrome DevTools Protocol (CDP) over that pipe
//     (cdp.js). No TCP port is opened for it.
//   • Pages live at a made-up origin (default http://app.localhost). node
//     intercepts every request to it with Fetch.enable/Fetch.requestPaused and
//     answers with Fetch.fulfillRequest, using your serve() function.
//   • The page calls node with chromeApp.call(op, args) → Promise, which goes
//     through a Runtime.addBinding binding; node runs handlers[op](args, win)
//     and sends the result back with Runtime.evaluate. node pushes events to
//     a page with win.send(name, data); the page listens with
//     chromeApp.on(name, fn). The small client that defines window.chromeApp
//     is injected into every page (Page.addScriptToEvaluateOnNewDocument), so
//     pages need no <script src> for it.
//
// API
//   const app = new ChromeApp({
//     origin,      // 'http://name.localhost' — the pages' origin (no trailing /)
//     serve,       // async (url: URL) => { status?, headers?, body } | null (→ 404)
//     handlers,    // { op: async (args, win) => result }
//     profileDir,  // Chrome user-data-dir (required: Chrome 136+ refuses
//                  //   remote debugging on the default profile)
//     chrome,      // optional: Chrome binary; default $CHROME_APP_BROWSER, else
//                  //   the first of google-chrome, google-chrome-stable,
//                  //   chromium, chromium-browser on PATH
//     chromeArgs,  // optional: extra Chrome flags
//     appWindows,  // optional: true → windows are Chrome "app" windows
//                  //   (--app: no tab strip or address bar), in which Chrome
//                  //   reserves no keyboard shortcuts, so the page gets
//                  //   Ctrl+W, Ctrl+T, Ctrl+N, ... (see _createAppTarget)
//   });
//   const win = await app.open('/?x=1', { width, height, left, top });
//   win.send('name', data);       // event to that page
//   win.on('closed', fn);         // the window/tab went away
//   win.reload();
//   app.windows                   // Set of open windows
//   app.on('idle', fn)            // the last window closed
//   await app.close();            // close Chrome
//
//   ChromeApp.linkListener({ port, host, onOpen })  // see below

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs   = require('fs');
const http = require('http');
const path = require('path');
const { CDP } = require('./cdp');

const BINDING = '__chromeAppSend';

// Injected into every page before its own scripts run
const CLIENT = `(() => {
  if (window.chromeApp) return;
  const send = msg => window.${BINDING}(msg);   // looked up per call
  const pending = new Map(), listeners = new Map();
  let nextId = 1;
  window.chromeApp = {
    call(op, args = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send(JSON.stringify({ id, op, args }));
      });
    },
    // Fire and forget (safe in beforeunload/pagehide)
    post(op, args = {}) { send(JSON.stringify({ id: 0, op, args })); },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name).delete(fn);
    },
    // Called by node
    _reply(id, error, result) {
      const p = pending.get(id); if (!p) return;
      pending.delete(id);
      error === null ? p.resolve(result) : p.reject(new Error(error));
    },
    _event(name, data) {
      for (const fn of listeners.get(name) || []) { try { fn(data); } catch (e) { console.error(e); } }
    },
  };
})();`;

function onPath(cmd) {
  return (process.env.PATH || '').split(path.delimiter).some(d => {
    try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch { return false; }
  });
}

function findChrome() {
  if (process.env.CHROME_APP_BROWSER) return process.env.CHROME_APP_BROWSER;
  const c = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find(onPath);
  if (!c) throw new Error('No Chrome found on PATH (set CHROME_APP_BROWSER to its path)');
  return c;
}

class AppWindow extends EventEmitter {
  constructor(app, targetId, sessionId) {
    super();
    this.app = app;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }
  _eval(expression) {
    return this.app._cdp.send('Runtime.evaluate', { expression }, this.sessionId).catch(() => {});
  }
  send(name, data) {
    return this._eval(`window.chromeApp && chromeApp._event(${JSON.stringify(name)}, ${JSON.stringify(data ?? null)})`);
  }
  reload() { return this.app._cdp.send('Page.reload', {}, this.sessionId).catch(() => {}); }
  close()  { return this.app._cdp.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {}); }
}

class ChromeApp extends EventEmitter {
  constructor(opts) {
    super();
    if (!opts.origin || !opts.profileDir) throw new Error('ChromeApp needs origin and profileDir');
    this.opts = { handlers: {}, serve: async () => null, chromeArgs: [], ...opts };
    this.origin = opts.origin.replace(/\/+$/, '');
    this.windows = new Set();
    this._byTarget = new Map();
    this._bySession = new Map();
    this._chrome = null;
    this._cdp = null;
    this._starting = null;
  }

  // Start Chrome if it is not running (it exits by itself when its last
  // window closes, so this can happen more than once)
  _ensureChrome() {
    if (this._cdp) return Promise.resolve();
    if (this._starting) return this._starting;
    this._starting = (async () => {
      fs.mkdirSync(this.opts.profileDir, { recursive: true });
      const bin = this.opts.chrome || findChrome();
      this._bin = bin;
      const args = [
        '--remote-debugging-pipe',
        `--user-data-dir=${this.opts.profileDir}`,
        '--no-first-run', '--no-default-browser-check',
        '--no-startup-window',
        ...this.opts.chromeArgs,
      ];
      // fds: 0 stdin, 1 stdout, 2 stderr, 3 → Chrome reads, 4 → Chrome writes
      const chrome = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
      const cdp = new CDP(chrome.stdio[3], chrome.stdio[4]);
      chrome.on('error', e => this.emit('error', e));
      cdp.on('disconnected', () => this._onChromeGone(chrome));
      chrome.on('exit', () => this._onChromeGone(chrome));
      this._chrome = chrome;
      this._cdp = cdp;
      cdp.on('Fetch.requestPaused', (p, sid) => this._onRequest(p, sid));
      cdp.on('Runtime.bindingCalled', (p, sid) => this._onCall(p, sid));
      cdp.on('Target.targetDestroyed', p => this._onTargetGone(p.targetId));
      cdp.on('Target.detachedFromTarget', p => {
        const w = this._bySession.get(p.sessionId); if (w) this._onTargetGone(w.targetId);
      });
      await cdp.send('Target.setDiscoverTargets', { discover: true });
    })().finally(() => { this._starting = null; });
    return this._starting;
  }

  _onChromeGone(chrome) {
    if (this._chrome !== chrome) return;
    this._chrome = null;
    this._cdp = null;
    for (const w of [...this.windows]) this._onTargetGone(w.targetId);
  }

  _onTargetGone(targetId) {
    const w = this._byTarget.get(targetId);
    if (!w) return;
    this._byTarget.delete(targetId);
    this._bySession.delete(w.sessionId);
    this.windows.delete(w);
    w.emit('closed');
    if (this.windows.size === 0) this.emit('idle');
  }

  // Open a page of this app (pathAndQuery like '/?dir=x') in a new window
  async open(pathAndQuery = '/', bounds = {}) {
    await this._ensureChrome();
    const cdp = this._cdp;
    const { width, height, left, top } = bounds;
    const targetId = (this.opts.appWindows && await this._createAppTarget()) ||
      (await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true })).targetId;
    const want = {};
    if (width > 0 && height > 0) Object.assign(want, { width, height });
    if (Number.isFinite(left) && Number.isFinite(top)) Object.assign(want, { left, top });
    if (Object.keys(want).length) {
      try {
        const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId });
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: want });
      } catch {}
    }
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const win = new AppWindow(this, targetId, sessionId);
    this._byTarget.set(targetId, win);
    this._bySession.set(sessionId, win);
    this.windows.add(win);
    // Everything is in place before the first request is made
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${this.origin}/*` }] }, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);   // needed for bindingCalled events
    await cdp.send('Runtime.addBinding', { name: BINDING }, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: CLIENT }, sessionId);
    await cdp.send('Page.navigate', { url: this.origin + pathAndQuery }, sessionId);
    try { await cdp.send('Page.bringToFront', {}, sessionId); } catch {}
    return win;
  }

  // A new app window; resolves its targetId, or null if none appeared.
  // CDP's Target.createTarget can only make tabs and ordinary windows, so
  // this starts Chrome once more with the same profile and --app=URL: the
  // running Chrome (Chromium's process singleton) opens the window and the
  // second process exits. --app wants a web URL (Chrome opens an ordinary
  // New Tab for about:blank), and the app window keeps its app look only
  // within that URL's origin, so the URL is this app's own origin with a
  // fragment that tells our window apart. Its first load happens before we
  // can intercept it and fails harmlessly; open() then navigates it again.
  _createAppTarget() {
    const tag = `#chrome-app-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return new Promise(resolve => {
      const done = id => { clearTimeout(timer); this._cdp && this._cdp.off('Target.targetCreated', onCreated); resolve(id); };
      const onCreated = p => { if (p.targetInfo.type === 'page' && p.targetInfo.url.endsWith(tag)) done(p.targetInfo.targetId); };
      const timer = setTimeout(() => done(null), 10000);
      this._cdp.on('Target.targetCreated', onCreated);
      const c = spawn(this._bin, [`--user-data-dir=${this.opts.profileDir}`, `--app=${this.origin}/${tag}`],
        { stdio: 'ignore', detached: true });
      c.on('error', () => done(null));
      c.unref();
    });
  }

  async _onRequest(p, sessionId) {
    const cdp = this._cdp;
    let res = null;
    try { res = await this.opts.serve(new URL(p.request.url)); }
    catch (e) { res = { status: 500, headers: { 'Content-Type': 'text/plain' }, body: String(e && e.stack || e) }; }
    if (!res) res = { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'Not found' };
    const headers = Object.entries({ 'Cache-Control': 'no-store', ...(res.headers || {}) })
      .map(([name, value]) => ({ name, value: String(value) }));
    const body = Buffer.isBuffer(res.body) ? res.body : Buffer.from(String(res.body ?? ''));
    await cdp.send('Fetch.fulfillRequest', {
      requestId: p.requestId, responseCode: res.status || 200,
      responseHeaders: headers, body: body.toString('base64'),
    }, sessionId).catch(() => {});
  }

  async _onCall(p, sessionId) {
    if (p.name !== BINDING) return;
    const win = this._bySession.get(sessionId);
    let msg;
    try { msg = JSON.parse(p.payload); } catch { return; }
    let error = null, result = null;
    const h = this.opts.handlers[msg.op];
    try {
      if (!h) throw new Error(`Unknown operation: ${msg.op}`);
      result = await h(msg.args || {}, win);
    } catch (e) { error = (e && e.message) || String(e); }
    if (!msg.id || !this._cdp) return;   // post(): no reply wanted
    await this._cdp.send('Runtime.evaluate', {
      expression: `chromeApp._reply(${msg.id}, ${JSON.stringify(error)}, ${JSON.stringify(result ?? null)})`,
      contextId: p.executionContextId,
    }, sessionId).catch(() => {});        // the page may have gone meanwhile
  }

  // Close Chrome and wait for its process to end (so its profile directory
  // can be removed safely afterwards)
  async close() {
    const chrome = this._chrome;
    if (!chrome) return;
    const exited = chrome.exitCode !== null || chrome.signalCode !== null
      ? Promise.resolve()
      : new Promise(r => chrome.once('exit', r));
    try { await this._cdp.send('Browser.close'); } catch {}
    const timer = setTimeout(() => { try { chrome.kill('SIGKILL'); } catch {} }, 5000);
    await exited;
    clearTimeout(timer);
  }

  // A one-route HTTP listener, so that ordinary links in any browser can ask
  // this app to open a window: GET http://localhost:<port>/<anything>?<query>
  // calls onOpen(url) and answers 204 No Content, which leaves the page with
  // the link where it is (RFC 9110 §15.3.5). It accepts only a user's click:
  // a top-level navigation (Sec-Fetch-Mode: navigate) with user activation
  // (Sec-Fetch-User: ?1), to a loopback Host name. Images, fetch() and
  // scripted redirects from other sites cannot trigger it.
  static linkListener({ port, host = '127.0.0.1', onOpen }) {
    const okHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    const server = http.createServer(async (req, res) => {
      const hostname = (req.headers.host || '').replace(/:\d+$/, '');
      const fine = req.method === 'GET' && okHosts.has(hostname) &&
                   req.headers['sec-fetch-mode'] === 'navigate' &&
                   req.headers['sec-fetch-user'] === '?1';
      if (!fine) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('Forbidden'); }
      try { await onOpen(new URL(req.url, `http://${req.headers.host}`)); res.writeHead(204); }
      catch (e) { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.write(String(e.message || e)); }
      res.end();
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(server));
    });
  }
}

module.exports = { ChromeApp };

// markdown-viewer extension: loaded first in the app page (app/index.html,
// a copy of the viewer's index.html that launch --install-extension makes).
// Defines window.chromeApp with the same API that chrome-app.js injects in
// window mode, so app.js does not know which mode it is in:
//   chromeApp.call(op, args) → Promise, chromeApp.post(op, args),
//   chromeApp.on(event, fn), chromeApp.mode ('tab' here).
// And three things only tab mode has:
//   chromeApp.startFiles() → Promise of { files, devtools, error }: the file
//     the tab's link names (window mode puts it in the page's address)
//   chromeApp.closeTab()   → closes this tab (File → Exit)
//   chromeApp.openTab(path) → opens a file as a new viewer tab (folder tree)
//
// The page talks to its own native messaging host process (launch, role
// "api"), which answers with api.js. A page opened for a link
// (?link=web+mdview:..., as Chrome does once setup.html has registered the
// handler, or as the background worker does) gives the host the link; the
// host answers { ready: { files, devtools, error } } with the link turned
// into a full path.
(() => {
  if (window.chromeApp) return;
  const HOST = 'pflagerd_markdown_viewer';

  // app/index.html is web-accessible (a web+mdview: link on any page
  // navigates to it), so refuse to run inside another page's frame: that
  // page could otherwise show your files under its own controls. The
  // exception is the workbench (pflagerd/workbench), an extension whose
  // panels hold apps: every frame above this one must be the workbench (or
  // this extension). location.ancestorOrigins lists them:
  // https://html.spec.whatwg.org/multipage/nav-history-apis.html#dom-location-ancestororigins
  // The workbench's ID is fixed by the "key" in its manifest; it is also
  // listed under web_accessible_resources → extension_ids in manifest.json.
  const FRAME_ANCESTORS = [location.origin, 'chrome-extension://eplpknohkbedmgnfakaoiekcoolfalmb'];
  if (window.top !== window && !(location.ancestorOrigins.length > 0
      && [...location.ancestorOrigins].every(o => FRAME_ANCESTORS.includes(o)))) {
    window.stop();
    document.documentElement.textContent = 'The Markdown Viewer only runs as a tab of its own.';
    throw new Error('framed');
  }

  const pending = new Map(), listeners = new Map(), pieces = new Map();
  const queue = [];   // calls made before the host is ready
  let port = null, ready = false, dead = null, nextId = 1;   // dead: why the host went away
  let resolveStart;
  const start = new Promise(r => { resolveStart = r; });

  const send = msg => (ready ? port.postMessage(msg) : queue.push(msg));
  const emit = (name, data) => {
    for (const fn of listeners.get(name) || []) { try { fn(data); } catch (err) { console.error(err); } }
  };

  window.chromeApp = {
    mode: 'tab',
    call(op, args = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        if (dead) { reject(new Error(dead)); return; }
        pending.set(id, { resolve, reject });
        send({ id, op, args });
      });
    },
    post(op, args = {}) { if (!dead) send({ id: 0, op, args }); },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name).delete(fn);
    },
    startFiles() { return start; },
    // A file as a viewer tab of its own (the folder tree, in tab mode)
    openTab(path) {
      chrome.runtime.sendMessage({ link: 'web+mdview://' + path.split('/').map(encodeURIComponent).join('/') });
    },
    closeTab() {
      chrome.tabs.getCurrent(tab => { if (tab) chrome.tabs.remove(tab.id); else window.close(); });
    },
  };

  function fail(why) {
    dead = why;
    for (const p of pending.values()) p.reject(new Error(why));
    pending.clear();
    queue.length = 0;
    resolveStart({ files: [], devtools: false, error: why });
  }

  function onHostMessage(msg) {
    if (!msg) return;
    if (msg.ready) {
      // Show the file in the address as window mode does (?file=...), so the
      // address says what is shown; the link is not needed any more.
      const { files = [], devtools = false, error = null } = msg.ready;
      const q = new URLSearchParams();
      for (const f of files) q.append('file', f);
      if (devtools) q.set('devtools', '');
      if (files.length) history.replaceState(null, '', location.pathname + '?' + q.toString());
      ready = true;
      for (const m of queue.splice(0)) port.postMessage(m);
      resolveStart({ files, devtools, error });
      return;
    }
    if (typeof msg.event === 'string') { emit(msg.event, msg.data); return; }
    // A long answer comes in pieces (see "Long answers" in launch)
    if (typeof msg.piece === 'string') { pieces.set(msg.id, (pieces.get(msg.id) || '') + msg.piece); return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error != null) { pieces.delete(msg.id); p.reject(new Error(msg.error)); return; }
    if (msg.pieces) { const text = pieces.get(msg.id) || 'null'; pieces.delete(msg.id); p.resolve(JSON.parse(text)); return; }
    p.resolve(msg.result);
  }

  // The link: ?link=... when opened for one; ?file=... after a reload of a
  // tab whose address was already rewritten.
  const q = new URLSearchParams(location.search);
  let link = q.get('link') || '';
  if (!link && q.get('file')) {
    link = 'web+mdview://' + q.get('file').split('/').map(encodeURIComponent).join('/') + (q.has('devtools') ? '?devtools' : '');
  }

  if (/[?&]window(=|&|#|$)/.test(link)) {
    // Asks for a separate window: hand it to the background worker, which
    // has the host start one, and leave this tab.
    chrome.runtime.sendMessage({ link });
    window.stop();
    if (history.length > 1) history.back(); else window.close();
    return;
  }

  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(() => {
    const why = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'disconnected';
    ready = false;
    fail(`The viewer's native host is not running (${why}). Run  ./launch --install-extension  in your markdown-viewer checkout, then reload this tab.`);
    emit('host-gone', why);
  });
  port.postMessage({ role: 'api', link });
})();

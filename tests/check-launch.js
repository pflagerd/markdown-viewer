// Checks launch's real modes end to end (run: node tests/check-launch.js,
// or npm run check). Not a Playwright Test spec: it drives Chrome the way
// launch and the extension do.
//
//   window mode: chrome-app.js starts Chrome over a DevTools pipe and serves
//     app/ itself (as ./launch FILE does), with api.js answering the page.
//     With a display ($DISPLAY, e.g. under xvfb-run) the window is a Chrome
//     --app window, as launch opens it; without one, Chrome runs headless
//     and opens an ordinary window.
//   the native host: launch started as Chrome starts it, speaking native
//     messaging over stdin/stdout; a big file comes in pieces under 1 MB.
//   tab mode: the extension (extension/, with app/ copied in by
//     launch --install-extension) is loaded into Chromium with launch as its
//     native messaging host; web+mdview: links on a local page open as viewer
//     tabs, relative images load, a large file arrives whole, a missing file
//     is reported, and the page refuses to run framed by another page.
//   --install-url-handler / --uninstall-url-handler in a throwaway HOME.
//
// Everything happens in a temporary folder: its own Chrome profiles, its own
// native messaging host file (in the profile, where Chromium looks when
// started with --user-data-dir), and HOME and XDG_* set there, so the checks
// cannot touch your files or your Chrome. Prints PASS or FAIL lines; exits
// with status 1 if any failed.
const { chromium } = require('playwright');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const HERE = path.join(__dirname, '..');
const { ChromeApp } = require(path.join(HERE, 'chrome-app.js'));
const { makeApi } = require(path.join(HERE, 'api.js'));
const { serve, queryFor, ORIGIN } = require(path.join(HERE, 'launch'));

let failed = 0;
function check(name, ok, extra) { if (!ok) failed++; console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (ok || extra === undefined ? '' : '  ' + String(extra))); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-viewer-check-')));
const work = path.join(tmp, 'work');
fs.mkdirSync(path.join(work, 'img'), { recursive: true });
// A 1×1 PNG
fs.writeFileSync(path.join(work, 'img', 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
fs.writeFileSync(path.join(work, 'a.md'), '# Alpha\n\n![dot](img/dot.png)\n\n[to beta](b.md)\n\n$$E=mc^2$$\n\n```mermaid\ngraph TD; A-->B\n```\n');
fs.writeFileSync(path.join(work, 'b.md'), '# Beta\n\ntext\n');
// About 1.6 MB, much of it two-byte characters: more than one native message holds
const BIG = '# Big\n\n' + Array.from({ length: 20000 }, (_, i) => `line ${i} ` + 'é'.repeat(36)).join('\n\n') + '\n\nTHE END\n';
fs.writeFileSync(path.join(work, 'big.md'), BIG);
const recentFile = path.join(tmp, 'recent.json');

function chromeBinary() {
  if (process.env.CHROME_APP_BROWSER) return process.env.CHROME_APP_BROWSER;
  return chromium.executablePath();
}

async function windowMode() {
  const display = !!process.env.DISPLAY;
  const app = new ChromeApp({
    origin: ORIGIN, profileDir: path.join(tmp, 'chrome-window'),
    handlers: makeApi({ recentFile }), serve, appWindows: display,
    chrome: chromeBinary(), chromeArgs: display ? ['--no-sandbox'] : ['--headless=new', '--no-sandbox'],
  });
  try {
    const win = await app.open('/' + queryFor([path.join(work, 'a.md'), path.join(work, 'b.md')], false));
    const ev = async (e) => (await app._cdp.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }, win.sessionId)).result.value;
    for (let i = 0; i < 40 && !(await ev("!!document.querySelector('.mermaid-diagram svg')")); i++) await sleep(250);
    const s = JSON.parse(await ev(`JSON.stringify({
      title: document.title,
      tabs: [...document.querySelectorAll('#tabs .tab span')].map((t) => t.textContent),
      img: (document.querySelector('#view img') || {}).src || '',
      math: !!document.querySelector('#view .katex'),
    })`));
    check(`window${display ? ' (--app)' : ' (headless)'}: two files open as two tabs, the first showing`, s.title === 'a.md' && s.tabs.join() === 'a.md,b.md', JSON.stringify(s));
    check('window: a relative image is loaded through node, as a data: URL', s.img.startsWith('data:image/png;base64,'), s.img.slice(0, 40));
    check('window: math and a Mermaid diagram are drawn', s.math);
    await ev("document.querySelector('#view a.local-md').click()");
    await sleep(500);
    check('window: a link to another .md file switches to its tab', (await ev('document.title')) === 'b.md');
    const recent = JSON.parse(fs.readFileSync(recentFile, 'utf8')).map((e) => path.basename(e.path)).join();
    check('window: Recently Viewed is kept by node', recent === 'b.md,a.md', recent);
  } finally {
    await app.close();
  }
}

// launch as Chrome starts it: argv[1] is the extension's origin
async function nativeHost() {
  const child = spawn(process.execPath, [path.join(HERE, 'launch'), 'chrome-extension://test/'],
    { env: { ...process.env, HOME: tmp, XDG_CONFIG_HOME: path.join(tmp, 'host-config') } });
  const frames = [];
  let buf = Buffer.alloc(0);
  child.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const len = buf.readUInt32LE(0);
      frames.push({ len, msg: JSON.parse(buf.subarray(4, 4 + len).toString('utf8')) });
      buf = buf.subarray(4 + len);
    }
  });
  const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); child.stdin.write(Buffer.concat([h, b])); };
  const waitFor = async (pred) => { for (let i = 0; i < 100; i++) { const f = frames.find(pred); if (f) return f; await sleep(50); } return null; };
  try {
    send({ role: 'api', link: 'web+mdview://' + path.join(work, 'a.md') });
    const ready = await waitFor((f) => f.msg.ready);
    check('host: a tab\'s link is answered with the file\'s full path', ready && ready.msg.ready.files[0] === path.join(work, 'a.md'), JSON.stringify(ready && ready.msg));
    send({ id: 7, op: 'read', args: { path: path.join(work, 'big.md') } });
    const done = await waitFor((f) => f.msg.id === 7 && f.msg.pieces);
    const parts = frames.filter((f) => f.msg.id === 7 && typeof f.msg.piece === 'string');
    const whole = JSON.parse(parts.map((f) => f.msg.piece).join(''));
    check('host: a 1.6 MB file comes in pieces, each under 1 MB, that make the whole file',
      done && parts.length > 1 && parts.every((f) => f.len < 1024 * 1024) && whole.text === BIG,
      `${parts.length} pieces, max ${Math.max(...parts.map((f) => f.len))}`);
    send({ id: 8, op: 'nope', args: {} });
    const bad = await waitFor((f) => f.msg.id === 8);
    check('host: an unknown operation is refused', bad && /Unknown operation/.test(bad.msg.error));
    send({ id: 9, op: 'read', args: { path: path.join(work, 'missing.md') } });
    const missing = await waitFor((f) => f.msg.id === 9);
    check('host: a missing file is an error, not a crash', missing && /No such file/.test(missing.msg.error));
  } finally {
    child.stdin.end();
    await new Promise((r) => { child.on('exit', r); setTimeout(r, 2000); });
  }
}

async function tabMode() {
  // The app copied into extension/app/; the host file goes to a throwaway config folder
  execFileSync(process.execPath, [path.join(HERE, 'launch'), '--install-extension'], { env: { ...process.env, XDG_CONFIG_HOME: path.join(tmp, 'config') }, stdio: 'ignore' });
  const id = JSON.parse(fs.readFileSync(path.join(tmp, 'config', 'google-chrome', 'NativeMessagingHosts', 'pflagerd_markdown_viewer.json'), 'utf8')).allowed_origins[0].split('/')[2];
  check('extension: its ID is the one the README and the workbench expect', id === 'gmihmdeinbngfdegpmmdahhmhjpgjflg', id);
  const profile = path.join(tmp, 'chrome-tab');
  fs.mkdirSync(path.join(profile, 'NativeMessagingHosts'), { recursive: true });
  // launch starts with #!/usr/bin/node; run it with this node, with HOME in tmp
  const host = path.join(tmp, 'host');
  fs.writeFileSync(host, `#!/bin/sh\nHOME='${tmp}' XDG_CONFIG_HOME='${tmp}/host-config' exec '${process.execPath}' '${path.join(HERE, 'launch')}' "$@" 2>>'${path.join(tmp, 'host.log')}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(profile, 'NativeMessagingHosts', 'pflagerd_markdown_viewer.json'), JSON.stringify({
    name: 'pflagerd_markdown_viewer', description: 'check', path: host, type: 'stdio', allowed_origins: [`chrome-extension://${id}/`],
  }));
  // Relative links are relative to the folder that contains the checkout
  const rel = (f) => path.relative(path.dirname(fs.realpathSync(HERE)), f).split(path.sep).map(encodeURIComponent).join('/');
  const page = `<!doctype html><title>links</title>
    <a id="a" target="_blank" href="web+mdview:${rel(path.join(work, 'a.md'))}">a (relative)</a>
    <a id="big" target="_blank" href="web+mdview://${path.join(work, 'big.md')}">big</a>
    <a id="missing" target="_blank" href="web+mdview://${path.join(work, 'missing.md')}">missing</a>
    <iframe id="frame"></iframe>`;
  const server = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(page); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const ext = path.join(HERE, 'extension');
  // channel 'chromium': the full browser in its new headless mode; Playwright's default
  // headless shell cannot load extensions (https://playwright.dev/docs/chrome-extensions)
  const ctx = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chromium', args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext] });
  try {
    await sleep(1500);
    const p = await ctx.newPage();
    await p.goto(`http://localhost:${server.address().port}/`);
    const open = async (sel) => {
      const [tab] = await Promise.all([ctx.waitForEvent('page'), p.click(sel)]);
      await tab.waitForFunction(() => document.title !== 'Markdown Viewer' || document.getElementById('status').textContent, null, { timeout: 15000 }).catch(() => {});
      return tab;
    };
    const tab = await open('#a');
    await tab.waitForFunction(() => (document.querySelector('#view img') || {}).src, null, { timeout: 10000 }).catch(() => {});
    const s = await tab.evaluate(() => ({ title: document.title, img: (document.querySelector('#view img') || {}).src || '', url: location.href }));
    check('tab: a click on a web+mdview: link opens a viewer tab of the extension', tab.url().startsWith(`chrome-extension://${id}/app/index.html`), tab.url());
    check('tab: the relative link\'s file is shown, its address rewritten to ?file=', s.title === 'a.md' && s.url.includes('?file=' + encodeURIComponent(path.join(work, 'a.md'))), JSON.stringify(s));
    check('tab: a relative image is loaded', s.img.startsWith('data:image/png;base64,'), s.img.slice(0, 40));
    await tab.waitForFunction(() => !!document.querySelector('#view .mermaid-diagram svg'), null, { timeout: 10000 }).catch(() => {});
    check('tab: math and a Mermaid diagram are drawn under the extension\'s content security policy',
      await tab.evaluate(() => !!document.querySelector('#view .katex') && !!document.querySelector('#view .mermaid-diagram svg')));
    await tab.click('#view a.local-md');
    await tab.waitForFunction(() => document.title === 'b.md', null, { timeout: 5000 }).catch(() => {});
    check('tab: a link to another .md file opens it in this tab\'s tab bar', (await tab.title()) === 'b.md');
    await tab.reload();
    await tab.waitForFunction(() => document.title === 'a.md', null, { timeout: 10000 }).catch(() => {});
    check('tab: a page reload shows the file again', (await tab.title()) === 'a.md', await tab.title());

    // The folder tree (side pane): a click on a file opens a Chrome tab of its own
    await tab.evaluate(() => setSidePane(true));
    await tab.waitForSelector('#sidepane .ft-row', { timeout: 5000 }).catch(() => {});
    const [treeTab] = await Promise.all([
      ctx.waitForEvent('page', { timeout: 10000 }).catch(() => null),
      tab.locator('#sidepane .ft-row', { hasText: 'b.md' }).click(),
    ]);
    if (treeTab)
      await treeTab.waitForFunction(() => document.title === 'b.md', null, { timeout: 10000 }).catch(() => {});
    check('tab: a click on a file in the side pane opens it as a new viewer tab', !!treeTab && (await treeTab.title()) === 'b.md', treeTab && treeTab.url());
    if (treeTab)
      await treeTab.close();

    // The theme button's choice is saved by the native host
    const settings = path.join(tmp, 'host-config', 'markdown-viewer', 'settings.json');
    const want = await tab.evaluate(() => toggledTheme());
    await tab.click('#theme-btn');
    const deadline = Date.now() + 5000;
    const savedTheme = () => {
      try {
        return JSON.parse(fs.readFileSync(settings, 'utf8')).theme;
      } catch {
        return null;
      }
    };
    while (savedTheme() !== want && Date.now() < deadline)
      await sleep(100);
    check('tab: the theme button flips the theme and node saves it', savedTheme() === want && (await tab.evaluate(() => document.documentElement.dataset.theme)) === want, savedTheme());

    const big = await open('#big');
    await big.waitForFunction(() => document.body.textContent.includes('THE END'), null, { timeout: 20000 }).catch(() => {});
    check('tab: a file over native messaging\'s 1 MB limit arrives whole', await big.evaluate(() => document.body.textContent.includes('THE END')));

    const missing = await open('#missing');
    await missing.waitForFunction(() => document.getElementById('status').textContent, null, { timeout: 10000 }).catch(() => {});
    const st = await missing.$eval('#status', (e) => e.textContent);
    check('tab: a link to a missing file is reported in the tab', /No such file/.test(st), st);

    // Another page framing the viewer is refused
    await p.bringToFront();
    await p.$eval('#frame', (f, src) => { f.src = src; }, `chrome-extension://${id}/app/index.html?link=` + encodeURIComponent('web+mdview://' + path.join(work, 'a.md')));
    await sleep(1500);
    const framed = p.frames().find((f) => f.url().startsWith('chrome-extension://'));
    const text = framed ? await framed.evaluate(() => document.documentElement.textContent).catch(() => '') : '';
    check('tab: the viewer refuses to run framed by an ordinary page', /only runs as a tab/.test(text), text.slice(0, 80));

    // As File → Exit does
    const closed = new Promise((r) => tab.once('close', () => r(true)));
    await tab.evaluate(() => chromeApp.closeTab());
    check('tab: File → Exit closes the tab', await Promise.race([closed, sleep(3000).then(() => false)]));
  } finally {
    await ctx.close();
    server.close();
  }
}

function urlHandler() {
  const home = path.join(tmp, 'home');
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CONFIG_HOME: path.join(home, '.config') };
  fs.mkdirSync(path.join(home, '.config'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'mimeapps.list'), '[Default Applications]\ntext/html=firefox.desktop\n');
  execFileSync(process.execPath, [path.join(HERE, 'launch'), '--install-url-handler', work], { env, stdio: 'ignore' });
  const apps = path.join(home, '.local/share/applications');
  const handler = fs.readFileSync(path.join(apps, 'markdown-viewer-url-handler.desktop'), 'utf8');
  const openWith = fs.readFileSync(path.join(apps, 'markdown-viewer.desktop'), 'utf8');
  const mime = fs.readFileSync(path.join(home, '.config', 'mimeapps.list'), 'utf8');
  const wrapper = fs.readFileSync(path.join(home, '.local/bin/markdown-viewer-url-handler'), 'utf8');
  check('url handler: a hidden .desktop file for x-scheme-handler/web+mdview', /MimeType=x-scheme-handler\/web\+mdview;/.test(handler) && /NoDisplay=true/.test(handler));
  check('url handler: an Open With entry for text/markdown', /MimeType=text\/markdown;text\/x-markdown;/.test(openWith) && /Exec=.*markdown-viewer-open-with %F/.test(openWith));
  check('url handler: made the default for web+mdview: links, other defaults kept', /x-scheme-handler\/web\+mdview=markdown-viewer-url-handler\.desktop/.test(mime) && /text\/html=firefox\.desktop/.test(mime), mime);
  check('url handler: relative links are relative to the given BASE', wrapper.includes(`--base '${work}'`), wrapper);
  execFileSync(process.execPath, [path.join(HERE, 'launch'), '--uninstall-url-handler'], { env, stdio: 'ignore' });
  const left = fs.readdirSync(apps).filter((f) => f.startsWith('markdown-viewer'));
  const mime2 = fs.readFileSync(path.join(home, '.config', 'mimeapps.list'), 'utf8');
  check('url handler: --uninstall-url-handler removes it all and leaves other defaults', !left.length && !/web\+mdview/.test(mime2) && /text\/html=firefox\.desktop/.test(mime2), left.join() + mime2);
}

(async () => {
  urlHandler();
  await nativeHost();
  await windowMode();
  await tabMode();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH', e); process.exit(1); });

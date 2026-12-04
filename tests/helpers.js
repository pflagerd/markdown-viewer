// Shared conventions for every spec file.
//
//   const { test, expect, openApp, openFiles, ... } = require('./helpers');
//
// IMPORTANT: import `test` from here, NOT from '@playwright/test'.
//
// The page runs as it does in window mode (./launch FILE): it is loaded from
// launch's made-up origin http://markdown-viewer.localhost, answered by
// launch's own serve() (here through page.route instead of the DevTools
// pipe), and window.chromeApp is defined before the page's scripts run,
// with every call answered by the real api.js in this test process. Each
// test gets its own folder of files (its "disk") and its own Recently Viewed
// list, so nothing touches your files or your ~/.config.
//
// What tests cannot do: click through the Open dialog's real folders of your
// computer. Files are written into the test's folder instead and opened with
// the app's own openPaths(), which is what the dialog, the launcher and
// links call; the dialog itself is tested in file-menu.spec.js against the
// test's folder.

const base = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeApi } = require('../api.js');
const { serve, ORIGIN } = require('../launch');

const expect = base.expect;

const workDirs = new WeakMap();   // browser context -> { root, dir, recentFile, settingsFile, api }

// Set up per browser context, so that every page (window) of a test shares
// one folder of files and one Recently Viewed list, as windows of one
// launch do.
const test = base.test.extend({
  context: async ({ context }, use) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-viewer-test-')));
    const dir = path.join(root, 'docs');
    fs.mkdirSync(dir);
    const recentFile = path.join(root, 'config', 'recent.json');
    const settingsFile = path.join(root, 'config', 'settings.json');
    const api = makeApi({ recentFile, settingsFile });
    workDirs.set(context, { root, dir, recentFile, settingsFile, api });
    await context.route(`${ORIGIN}/**`, async (route) => {
      const res = await serve(new URL(route.request().url()));
      if (!res) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
      return route.fulfill({ status: 200, headers: res.headers, body: res.body });
    });
    await context.exposeBinding('__mvCall', async (_source, op, args) => {
      try {
        if (!Object.hasOwn(api, op)) throw new Error(`Unknown operation: ${op}`);
        return { result: (await api[op](args || {})) ?? null };
      } catch (e) { return { error: (e && e.message) || String(e) }; }
    });
    // What chrome-app.js injects in window mode
    await context.addInitScript(() => {
      if (window.chromeApp) return;
      const listeners = new Map();
      window.chromeApp = {
        call(op, args = {}) {
          return window.__mvCall(op, args).then((r) => {
            if (r.error != null) throw new Error(r.error);
            return r.result;
          });
        },
        post(op, args = {}) { window.__mvCall(op, args); },
        on(name, fn) {
          if (!listeners.has(name)) listeners.set(name, new Set());
          listeners.get(name).add(fn);
          return () => listeners.get(name).delete(fn);
        },
        _event(name, data) { for (const fn of listeners.get(name) || []) fn(data); },
      };
    });
    await use(context);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  },
});

/* ---------- starting the app, collecting errors ---------- */

const errorLogs = new WeakMap();   // page -> [{ text, url }]

// Errors that are expected in every test and say nothing about the app.
const ALWAYS_IGNORED = [
  // DOMPurify (and Mermaid, which uses it) parses a document's HTML to clean
  // it; when that HTML has an inline event handler (onclick=...), Chrome
  // reports that the page's Content Security Policy blocked the handler, even
  // though it is removed and never runs. That report is the CSP working, not
  // an app error. (The suite before the port did not see these reports; it
  // ran in persistent browser contexts. Why that hid them is not known.)
  (e) => /^Executing inline event handler violates the following Content Security Policy/.test(e.text)
    && /\/vendor\/(dompurify|mermaid)\//.test(e.url),
];

/**
 * Loads the app and waits until its scripts have run.
 * `query` is the page's query string as launch writes it, e.g.
 * '?devtools' or '?file=/abs/a.md'.
 * Starts recording uncaught exceptions and console errors; read them with
 * appErrors(page).
 */
async function openApp(page, query = '') {
  if (!errorLogs.has(page)) {
    const log = [];
    errorLogs.set(page, log);
    page.on('pageerror', (err) => log.push({ text: `pageerror: ${err.message}`, url: '' }));
    page.on('console', (msg) => {
      if (msg.type() === 'error') log.push({ text: msg.text(), url: msg.location().url || '' });
    });
  }
  await page.goto(`${ORIGIN}/${query}`);
  // app.js is the last script and declares openPaths at top level; the
  // vendored libraries it needs are loaded before it.
  await page.waitForFunction(() => typeof openPaths === 'function'
    && [typeof marked, typeof DOMPurify, typeof hljs, typeof katex].every((t) => t !== 'undefined'));
  await page.evaluate(() => started);
}

/**
 * Uncaught exceptions and console errors seen since openApp(), as strings.
 * `ignore` lists what the test itself provokes on purpose, as RegExps matched
 * against "<message> <url>", e.g. appErrors(page, [/\/missing\.png$/]) for an
 * image that is meant not to load, or [/Content Security Policy/].
 * Typical use: expect(appErrors(page)).toEqual([]);
 */
function appErrors(page, ignore = []) {
  return (errorLogs.get(page) || [])
    .filter((e) => !ALWAYS_IGNORED.some((fn) => fn(e)))
    .map((e) => (e.url ? `${e.text} ${e.url}` : e.text))
    .filter((line) => !ignore.some((re) => re.test(line)));
}

/* ---------- files ---------- */

/** The test's folder of files: { root, dir, recentFile, api }. */
function work(page) { return workDirs.get(page.context()); }

/** Absolute path of a file in the test's folder. */
function filePath(page, name) { return path.join(work(page).dir, name); }

/**
 * Creates or overwrites a file on disk (in the test's folder). `name` may
 * contain folders. The app does not notice by itself; use File > Reload.
 */
async function writeFile(page, name, content) {
  const p = filePath(page, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

/** Deletes a file on disk, e.g. to test a file that vanished. */
async function removeFile(page, name) {
  fs.rmSync(filePath(page, name), { force: true });
}

/**
 * Writes the files and opens them the way a launch with those files does:
 * one document per file, in order, the first one showing.
 * `files` is an ordered list of { name, content }. Resolves when the visible
 * document has been rendered completely, Mermaid diagrams included
 * (openPaths() awaits the whole render).
 */
async function openFiles(page, files) {
  for (const f of files) await writeFile(page, f.name, f.content);
  await page.evaluate((paths) => openPaths(paths), files.map((f) => filePath(page, f.name)));
  await waitForRendered(page);
}

/** Shorthand: open one document called doc.md with this Markdown. */
async function openMarkdown(page, content, name = 'doc.md') {
  await openFiles(page, [{ name, content }]);
}

/**
 * Makes File > Open… (and the `o` key) choose these files without showing
 * the dialog: `names` are files in the test's folder, or null to cancel.
 */
async function stubOpenDialog(page, names) {
  const paths = names && names.map((n) => filePath(page, n));
  await page.evaluate((paths) => {
    window.__openCalls = 0;
    window.chooseFiles = async () => { window.__openCalls++; return paths; };
  }, paths);
}

/* ---------- rendering ---------- */

// A document may contain elements whose ids collide with the app's own
// (DOMPurify keeps id attributes). The app's elements come first in the page,
// so every helper addresses "the first element with that id".
const appEl = (page, id) => page.locator(`#${id}`).first();

/** The rendered document root (the app's <main id="view">). */
function view(page) { return appEl(page, 'view'); }

/**
 * Waits until no Mermaid block is still waiting to be drawn: every
 * ```mermaid block has either become a diagram or has an error note above it.
 * Returns at once for documents without Mermaid.
 */
async function waitForRendered(page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll('#view pre > code.language-mermaid')]
      .every((code) => code.parentElement.previousElementSibling?.classList.contains('render-error')));
}

/**
 * Runs `action` (something that makes the app render the document again:
 * Reload, switching tabs, changing the colour scheme, ...) and waits until the
 * old rendering has been replaced and the new one is complete.
 */
async function rerender(page, action) {
  await page.evaluate(() => {
    window.__staleRender = document.querySelector('#view').firstElementChild;
    if (!window.__staleRender) throw new Error('rerender(): nothing is rendered yet');
  });
  await action();
  await page.waitForFunction(() => !window.__staleRender || !window.__staleRender.isConnected);
  await waitForRendered(page);
}

/** Text of the status area in the toolbar ('' when there is no message). */
async function statusText(page) {
  return (await appEl(page, 'status').textContent()).trim();
}

/* ---------- tabs ---------- */

/**
 * { names, active }: labels of the tabs in the tab bar, in order, and the
 * label of the selected one. The tab bar is only shown for two or more
 * documents; when it is hidden this returns { names: [], active: null }.
 * For the single-document case use shownFilename(page).
 */
async function tabs(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('#tabs');   // first match = the app's
    if (!bar || bar.hidden || !bar.getClientRects().length) return { names: [], active: null };
    const all = [...bar.querySelectorAll('[role="tab"]')];
    const label = (t) => (t.querySelector('span') || t).textContent;
    const sel = all.find((t) => t.getAttribute('aria-selected') === 'true');
    return { names: all.map(label), active: sel ? label(sel) : null };
  });
}

/** Locator of the tab with this label. */
function tab(page, name) {
  return appEl(page, 'tabs').locator('[role="tab"]').filter({ has: page.getByText(name, { exact: true }) });
}

/** File name shown in the toolbar when there is no tab bar, else null. */
async function shownFilename(page) {
  const el = appEl(page, 'filename');
  return (await el.isVisible()) ? (await el.textContent()).trim() : null;
}

/* ---------- File menu ---------- */

const fileMenu = (page) => appEl(page, 'file-menu');
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Opens the File menu (no-op when it is already open). */
async function openFileMenu(page) {
  if (!(await fileMenu(page).isVisible())) await appEl(page, 'file-menu-btn').click();
  await expect(fileMenu(page)).toBeVisible();
}

/**
 * Locator of a top-level File menu item by its label, without the shortcut
 * hint: fileMenuItem(page, 'Reload'), 'Open…', 'Close', 'Close All', 'Exit', 'Side-Pane',
 * 'Recently Viewed'.
 */
function fileMenuItem(page, label) {
  const esc = escapeRe(label);
  // The label is followed by an optional shortcut (<kbd>) or submenu arrow.
  return fileMenu(page).locator('> [role^="menuitem"], #recent-btn')
    .filter({ hasText: new RegExp(`^\\s*${esc}\\s*(F5|O|Ctrl\\+Alt\\+P|▸)?\\s*$`) });
}

/** Opens the File menu if necessary and clicks the item with this label. */
async function clickFileMenuItem(page, label) {
  await openFileMenu(page);
  await fileMenuItem(page, label).click();
}

/** Opens File > Recently Viewed and leaves it open. */
async function openRecentMenu(page) {
  await openFileMenu(page);
  const sub = fileMenu(page).locator('#recent-menu');
  // Hovering opens the submenu, as it does for a mouse user.
  await fileMenu(page).locator('#recent-btn').hover();
  await expect(sub).toBeVisible();
}

/**
 * File names listed under File > Recently Viewed, newest first ([] when the
 * list is empty). Leaves the submenu open so an entry can be clicked next.
 */
async function recentItems(page) {
  await openRecentMenu(page);
  // Entries come first, then a separator, then "Clear".
  return fileMenu(page).locator('#recent-menu').evaluate((menu) => {
    const names = [];
    for (const el of menu.children) {
      if (el.tagName === 'HR') break;
      if (!el.disabled) names.push(el.textContent);   // disabled = "No recent files"
    }
    return names;
  });
}

/** Opens File > Recently Viewed and clicks the entry with this file name. */
async function clickRecentItem(page, name) {
  await openRecentMenu(page);
  await fileMenu(page).locator('#recent-menu [role="menuitem"]')
    .filter({ hasText: new RegExp(`^${escapeRe(name)}$`) }).first().click();
}

module.exports = {
  test, expect,
  openApp, appErrors,
  work, filePath, writeFile, removeFile, openFiles, openMarkdown, stubOpenDialog,
  view, waitForRendered, rerender, statusText,
  tabs, tab, shownFilename,
  openFileMenu, fileMenuItem, clickFileMenuItem, openRecentMenu, recentItems, clickRecentItem,
};

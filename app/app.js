'use strict';

const view = document.getElementById('view');
const filenameEl = document.getElementById('filename');
const statusEl = document.getElementById('status');
const tabsEl = document.getElementById('tabs');
const emptyEl = document.getElementById('empty');
const fileMenuBtn = document.getElementById('file-menu-btn');
const fileMenu = document.getElementById('file-menu');
const recentBtn = document.getElementById('recent-btn');
const recentMenu = document.getElementById('recent-menu');
const contextMenu = document.getElementById('context-menu');

const docs = [];            // open documents: { path, name, source, scroll }
let active = -1;            // index into docs of the one being shown, -1 if none
let renderSeq = 0;          // guards against overlapping async renders

/* ---------- Markdown → HTML ---------- */

// Math is emitted as inert placeholders and typeset by KaTeX only after the
// HTML has been sanitized, so KaTeX markup never has to pass the sanitizer.
// The TeX is percent-encoded because the sanitizer drops attributes whose
// value looks like markup ("]>", "-->", "</"), which ordinary formulas contain.
const mathPlaceholder = (tex, display) => display
  ? `<div class="math" data-display="1" data-tex="${encodeURIComponent(tex)}"></div>\n`
  : `<span class="math" data-tex="${encodeURIComponent(tex)}"></span>`;

marked.use({
  gfm: true,
  extensions: [
    {
      name: 'mathBlock',
      level: 'block',
      start(src) { const i = src.indexOf('$$'); return i < 0 ? undefined : i; },
      tokenizer(src) {
        const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
        if (m) return { type: 'mathBlock', raw: m[0], text: m[1].trim() };
      },
      renderer(token) { return mathPlaceholder(token.text, true); },
    },
    {
      name: 'mathInline',
      level: 'inline',
      start(src) { const i = src.indexOf('$'); return i < 0 ? undefined : i; },
      tokenizer(src) {
        let m = /^\$\$([^\n]+?)\$\$/.exec(src);
        if (m) return { type: 'mathInline', raw: m[0], text: m[1].trim(), display: true };
        // Opening $ must be followed by a non-space, closing $ must follow a
        // non-space and not be followed by a digit, so "$5 and $10" stays text.
        m = /^\$((?:\\.|[^\\$\n])+?)\$(?!\d)/.exec(src);
        if (m && !/^\s|\s$/.test(m[1])) {
          return { type: 'mathInline', raw: m[0], text: m[1], display: false };
        }
      },
      renderer(token) { return mathPlaceholder(token.text, token.display); },
    },
  ],
});

function slugify(text, used) {
  const base = text.trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-') || 'section';
  let slug = base;
  for (let n = 1; used.has(slug); n++) slug = `${base}-${n}`;
  used.add(slug);
  return slug;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(s);
  });
}

let mermaidLoading = null;
function loadMermaid() {
  mermaidLoading ??= loadScript('vendor/mermaid/mermaid.min.js');
  return mermaidLoading;
}

async function renderMermaid(root, seq) {
  const blocks = root.querySelectorAll('pre > code.language-mermaid');
  if (!blocks.length) return;
  await loadMermaid();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: isDarkTheme() ? 'dark' : 'default',
  });
  let n = 0;
  for (const code of blocks) {
    if (seq !== renderSeq) return;
    const pre = code.parentElement;
    try {
      const { svg } = await mermaid.render(`mermaid-${seq}-${n++}`, code.textContent);
      const figure = document.createElement('div');
      figure.className = 'mermaid-diagram';
      figure.innerHTML = svg;
      pre.replaceWith(figure);
    } catch (err) {
      const note = document.createElement('p');
      note.className = 'render-error';
      note.textContent = `Mermaid: ${err.message || err}`;
      pre.before(note);
      // Mermaid leaves its error graphic in the document; remove it.
      document.querySelectorAll('body > [id^="dmermaid-"]').forEach((el) => el.remove());
    }
  }
}

function typesetMath(root) {
  // GitHub also accepts ```math fenced blocks.
  for (const code of root.querySelectorAll('pre > code.language-math')) {
    const div = document.createElement('div');
    div.className = 'math';
    div.dataset.display = '1';
    div.dataset.tex = encodeURIComponent(code.textContent);
    code.parentElement.replaceWith(div);
  }
  for (const el of root.querySelectorAll('.math[data-tex]')) {
    let tex = el.dataset.tex;
    try { tex = decodeURIComponent(tex); } catch { /* hand-written placeholder: use as is */ }
    katex.render(tex, el, {
      displayMode: el.dataset.display === '1',
      throwOnError: false,
    });
  }
}

function highlightCode(root) {
  for (const code of root.querySelectorAll('pre > code[class*="language-"]')) {
    const lang = /language-([^\s]+)/.exec(code.className)[1];
    if (lang !== 'mermaid' && hljs.getLanguage(lang)) hljs.highlightElement(code);
  }
}

// A link or image written relative to the document (or as file:), as
// opposed to one with a scheme of its own (https:, mailto:, data:, ...).
const isLocalRef = (href) => !/^[a-z][a-z0-9+.-]*:/i.test(href) || /^file:/i.test(href);
const MARKDOWN_RE = /\.(md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext)$/i;

function fixLinks(root) {
  for (const a of root.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (href.startsWith('#')) continue;
    if (/^(https?:|mailto:)/i.test(href)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else if (isLocalRef(href) && !href.startsWith('//') && MARKDOWN_RE.test(href.split(/[?#]/)[0])) {
      // Another Markdown file next to this one: opens in a tab of the viewer.
      a.classList.add('local-md');
      a.title = href;
    } else if (/^web\+[a-z]+:/i.test(href)) {
      // A link for another of your apps (web+tedit:, ...): a tab of its own.
      a.target = '_blank';
    } else {
      // Only Markdown files open in the viewer; anything else local (a
      // program, a folder, a PDF) is not followed.
      a.classList.add('unresolved');
      a.title = `Only Markdown files open in the viewer (${href})`;
    }
  }
}

// Images with a local path are not loaded by the page itself (it cannot
// reach your files): the sanitizer hook below moves such a src aside to
// data-local-src, before any load can start, and loadLocalImages() then asks
// node for the image and shows it as a data: URL.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName !== 'IMG' || !node.hasAttribute('src')) return;
  const src = node.getAttribute('src');
  if (!src || src.startsWith('//') || !isLocalRef(src)) return;
  node.setAttribute('data-local-src', src);
  node.removeAttribute('src');
});

async function loadLocalImages(root, docPath, seq) {
  const imgs = [...root.querySelectorAll('img[data-local-src]')];
  await Promise.all(imgs.map(async (img) => {
    const href = img.getAttribute('data-local-src');
    try {
      const { path } = await chromeApp.call('resolve', { from: docPath, href });
      const { url } = await chromeApp.call('asset', { path });
      if (seq === renderSeq) img.src = url;
    } catch (err) {
      img.classList.add('missing');
      img.title = `${href}: ${err.message || err}`;
    }
  }));
}

async function render(source, scroll = 0, docPath = null) {
  const seq = ++renderSeq;
  const html = DOMPurify.sanitize(marked.parse(source), { FORBID_TAGS: ['style', 'form'] });
  const root = document.createElement('div');
  root.innerHTML = html;

  const used = new Set();
  for (const h of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    if (!h.id) h.id = slugify(h.textContent, used);
  }
  fixLinks(root);
  typesetMath(root);
  highlightCode(root);

  view.replaceChildren(...root.childNodes);
  window.scrollTo(0, scroll);
  await Promise.all([
    renderMermaid(view, seq),
    docPath ? loadLocalImages(view, docPath, seq) : null,
  ]);
}

/* ---------- Documents and tabs ---------- */

function setStatus(text) { statusEl.textContent = text; }

function buildTab(doc, i) {
  const tab = document.createElement('div');
  tab.className = 'tab';
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', String(i === active));
  tab.tabIndex = 0;
  tab.title = doc.path;
  const label = document.createElement('span');
  label.textContent = doc.name;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tab-close';
  close.setAttribute('aria-label', `Close ${doc.name}`);
  close.textContent = '×';
  close.addEventListener('click', (e) => { e.stopPropagation(); closeDoc(i); });
  tab.addEventListener('click', () => activate(i));
  tab.addEventListener('auxclick', (e) => { if (e.button === 1) closeDoc(i); });
  tab.addEventListener('keydown', (e) => {
    // The key gate has already suppressed modified variants such as Ctrl+Enter.
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(i); }
  });
  tab.append(label, close);
  return tab;
}

// Brings the page in line with docs/active. The tab bar exists only while
// more than one document is open.
function showActive() {
  const doc = docs[active];
  tabsEl.hidden = docs.length < 2;
  tabsEl.replaceChildren(...docs.map(buildTab));
  filenameEl.hidden = docs.length > 1;
  for (const item of fileMenu.querySelectorAll('[data-needs-doc]')) item.disabled = !doc;
  if (!doc) {
    renderSeq++;
    filenameEl.textContent = 'No file open';
    document.title = 'Markdown Viewer';
    view.replaceChildren(emptyEl);
    return Promise.resolve();
  }
  filenameEl.textContent = doc.name;
  filenameEl.title = doc.path;
  document.title = doc.name;
  followInTree();
  return render(doc.source, doc.scroll, doc.path);
}

function saveScroll() {
  if (docs[active]) docs[active].scroll = window.scrollY;
}

function activate(i) {
  saveScroll();
  active = i;
  return showActive();
}

// Opens each file (an absolute path) in its own tab, re-reading it if it is
// already open, and shows the first one.
async function openPaths(paths) {
  let first = -1;
  setStatus('');
  for (const p of paths) {
    try {
      const { path, name, text } = await chromeApp.call('read', { path: p });
      let i = docs.findIndex((d) => d.path === path);
      if (i < 0) i = docs.push({ path, name, source: text, scroll: 0 }) - 1;
      else docs[i].source = text;
      await rememberRecent(path);
      if (first < 0) first = i;
    } catch (err) {
      setStatus(`Could not read ${p.slice(p.lastIndexOf('/') + 1)}: ${err.message || err}`);
    }
  }
  if (first >= 0) await activate(first);
}

async function reloadActive() {
  const doc = docs[active];
  if (!doc) return;
  try {
    doc.source = (await chromeApp.call('read', { path: doc.path })).text;
    setStatus('');
  } catch (err) {
    setStatus(`Could not read ${doc.name}: ${err.message || err}`);
    return;
  }
  saveScroll();
  await showActive();
}

function closeDoc(i) {
  if (!docs[i]) return;
  saveScroll();
  docs.splice(i, 1);
  if (i < active) active--;
  else if (i === active) active = Math.min(i, docs.length - 1);
  return showActive();
}

function closeAll() {
  docs.length = 0;
  active = -1;
  return showActive();
}

async function pickFile() {
  let paths;
  try {
    paths = await chooseFiles();
  } catch (err) {
    setStatus(String(err.message || err));
    return;
  }
  if (paths && paths.length) await openPaths(paths);
}

/* ---------- Open dialog ---------- */

// The viewer's own file dialog. Chrome's file picker hands a page a file's
// contents but not its path, and node needs the path (to read the file
// again, and to find the images and files it links to).
const openDialog = document.getElementById('open-dialog');
const openPathInput = document.getElementById('open-path');
const openList = document.getElementById('open-list');
const openAll = document.getElementById('open-all');
const openOk = document.getElementById('open-ok');
const openError = document.getElementById('open-error');
let openDir = null;          // the folder the dialog shows
let lastOpenDir = null;      // where the dialog starts next time
let openResolve = null;

const joinPath = (dir, name) => (dir.endsWith('/') ? dir : dir + '/') + name;
const dirOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';

function selectedEntries() {
  return [...openList.querySelectorAll('[aria-selected="true"]')];
}

// Open needs something chosen in the list, or a path typed other than the
// folder shown.
function updateOpenOk() {
  const typed = openPathInput.value.trim();
  openOk.disabled = !selectedEntries().length && (!typed || typed.replace(/\/+$/, '') === (openDir || '').replace(/\/+$/, ''));
}

async function showDir(dir) {
  openError.textContent = '';
  let listing;
  try {
    listing = await chromeApp.call('list', { dir, all: openAll.checked });
  } catch (err) {
    openError.textContent = String(err.message || err);
    return false;
  }
  openDir = listing.dir;
  openPathInput.value = openDir.endsWith('/') ? openDir : openDir + '/';
  const rows = [];
  if (listing.parent) rows.push({ name: '..', dir: true, path: listing.parent });
  for (const e of listing.entries) rows.push({ ...e, path: joinPath(openDir, e.name) });
  openList.replaceChildren(...rows.map((e) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    li.dataset.path = e.path;
    li.dataset.dir = e.dir ? '1' : '';
    li.textContent = e.dir && e.name !== '..' ? `${e.name}/` : e.name;
    li.className = e.dir ? 'is-dir' : 'is-file';
    return li;
  }));
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'none';
    li.textContent = openAll.checked ? 'Empty folder' : 'No Markdown files here';
    openList.append(li);
  }
  openList.scrollTop = 0;
  updateOpenOk();
  return true;
}

function finishOpen(paths) {
  if (openDir) lastOpenDir = openDir;
  const resolve = openResolve;
  openResolve = null;
  if (openDialog.open) openDialog.close();
  if (resolve) resolve(paths);
}

// Resolves to the chosen files' paths, or null when cancelled.
async function chooseFiles() {
  if (openResolve) return null;
  closeMenu();
  closeContextMenu();
  let start = lastOpenDir;
  if (docs[active]) start = dirOf(docs[active].path);
  if (!start) {
    try { start = (await chromeApp.call('config')).home; } catch { start = '/'; }
  }
  const result = new Promise((resolve) => { openResolve = resolve; });
  openDialog.showModal();
  if (!(await showDir(start))) await showDir('/');
  openList.focus();
  return result;
}

async function confirmOpen() {
  const chosen = selectedEntries();
  if (chosen.length === 1 && chosen[0].dataset.dir) { await showDir(chosen[0].dataset.path); return; }
  const files = chosen.filter((li) => !li.dataset.dir).map((li) => li.dataset.path);
  if (files.length) { finishOpen(files); return; }
  // Nothing chosen in the list: what was typed. A folder is shown, a file opened.
  let typed = openPathInput.value.trim();
  if (!typed) return;
  if (!typed.startsWith('/')) typed = joinPath(openDir || '/', typed);
  if (typed.endsWith('/') || !(await chromeApp.call('list', { dir: typed }).then(() => false, () => true))) {
    await showDir(typed);
    return;
  }
  finishOpen([typed]);
}

openList.addEventListener('click', (e) => {
  const li = e.target.closest('li[role="option"]');
  if (!li) return;
  if (!(e.ctrlKey || e.shiftKey) || li.dataset.dir) {
    for (const other of selectedEntries()) other.setAttribute('aria-selected', 'false');
  }
  li.setAttribute('aria-selected', String(!(e.ctrlKey && li.getAttribute('aria-selected') === 'true')));
  updateOpenOk();
});
openList.addEventListener('dblclick', (e) => {
  const li = e.target.closest('li[role="option"]');
  if (!li) return;
  if (li.dataset.dir) showDir(li.dataset.path);
  else finishOpen([li.dataset.path]);
});
openList.addEventListener('keydown', (e) => {
  const items = [...openList.querySelectorAll('li[role="option"]')];
  if (!items.length) return;
  let at = items.findIndex((li) => li.getAttribute('aria-selected') === 'true');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    at = e.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : Math.max(at - 1, 0);
    for (const li of items) li.setAttribute('aria-selected', 'false');
    items[at].setAttribute('aria-selected', 'true');
    items[at].scrollIntoView({ block: 'nearest' });
    updateOpenOk();
    e.preventDefault();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    confirmOpen();
  }
});
openPathInput.addEventListener('input', () => {
  for (const li of selectedEntries()) li.setAttribute('aria-selected', 'false');
  updateOpenOk();
});
openPathInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); confirmOpen(); }
});
openAll.addEventListener('change', () => { if (openDir) showDir(openDir); });
openOk.addEventListener('click', () => confirmOpen());
document.getElementById('open-cancel').addEventListener('click', () => finishOpen(null));
openDialog.addEventListener('close', () => { if (openResolve) finishOpen(null); });

/* ---------- Recently viewed ---------- */

// Kept by node in ~/.config/markdown-viewer/recent.json (api.js), so every
// window and tab of the viewer shares one list.
const getRecent = () => chromeApp.call('recentGet');

async function rememberRecent(path) {
  try {
    await chromeApp.call('recentAdd', { path });
  } catch (err) {
    console.warn('Could not update the recently viewed list', err);
  }
}

function openRecent(path) {
  return openPaths([path]);
}

async function fillRecentMenu() {
  let list = [];
  try { list = await getRecent(); } catch (err) { console.warn(err); }
  const items = list.map((entry) => {
    const b = menuItem(entry.name);
    b.title = entry.path;
    b.addEventListener('click', () => { closeMenu(); openRecent(entry.path); });
    return b;
  });
  if (!items.length) {
    const none = menuItem('No recent files');
    none.disabled = true;
    items.push(none);
  }
  const clear = menuItem('Clear');
  clear.disabled = !list.length;
  clear.addEventListener('click', async () => {
    closeMenu();
    try { await chromeApp.call('recentClear'); } catch (err) { setStatus(String(err.message || err)); }
  });
  recentMenu.replaceChildren(...items, document.createElement('hr'), clear);
}

/* ---------- File menu ---------- */

function menuItem(label) {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('role', 'menuitem');
  b.textContent = label;
  return b;
}

const enabledItems = (menu) =>
  [...menu.querySelectorAll('[role^="menuitem"]')]
    .filter((el) => !el.disabled && el.closest('.menu') === menu);

function openSubmenu(focusFirst) {
  recentMenu.hidden = false;
  recentBtn.setAttribute('aria-expanded', 'true');
  if (focusFirst) enabledItems(recentMenu)[0]?.focus();
}
function closeSubmenu() {
  recentMenu.hidden = true;
  recentBtn.setAttribute('aria-expanded', 'false');
}
async function openMenu() {
  closeContextMenu();
  await fillRecentMenu();
  fileMenu.hidden = false;
  fileMenuBtn.setAttribute('aria-expanded', 'true');
  enabledItems(fileMenu)[0]?.focus();
}
function closeMenu() {
  closeSubmenu();
  fileMenu.hidden = true;
  fileMenuBtn.setAttribute('aria-expanded', 'false');
}

function exitApp() {
  if (window.top !== window) {
    setStatus('The viewer is inside another page here; close it there');
    return;
  }
  if (chromeApp.mode === 'tab') { chromeApp.closeTab(); return; }
  window.close();
  // Chrome refuses to close some windows from script (for example an ordinary
  // browser tab with history); say so instead of doing nothing.
  setTimeout(() => setStatus('This window cannot be closed by the app; use the window\'s close button'), 300);
}

const actions = {
  open: pickFile,
  sidePane: () => setSidePane(!sidePaneShown),
  darkTheme: () => setTheme(toggledTheme()),
  autoTheme: () => setTheme(theme === 'auto' ? (isDarkTheme() ? 'dark' : 'light') : 'auto'),
  reload: reloadActive,
  close: () => closeDoc(active),
  closeAll,
  exit: exitApp,
};

fileMenuBtn.addEventListener('click', () => (fileMenu.hidden ? openMenu() : closeMenu()));

fileMenu.addEventListener('click', (e) => {
  const item = e.target.closest('[data-action]');
  if (!item || item.disabled) return;
  closeMenu();
  actions[item.dataset.action]();
});

// Hovering has usually opened the submenu already, so a click must not toggle
// it shut again.
recentBtn.addEventListener('click', () => openSubmenu(true));
// With a mouse the submenu follows the pointer, like a desktop menu.
fileMenu.addEventListener('mouseover', (e) => {
  const item = e.target.closest('[role^="menuitem"]');
  if (!item) return;
  if (item === recentBtn) openSubmenu(false);
  else if (item.closest('.menu') === fileMenu) closeSubmenu();
});

document.addEventListener('mousedown', (e) => {
  if (!fileMenu.hidden && !e.target.closest('#menubar')) closeMenu();
});
window.addEventListener('blur', closeMenu);

/* ---------- Context menu ---------- */

// Replaces Chrome's own right-click menu, most of which (Back, Reload, Save
// as…, View page source, Inspect) makes no sense for the viewer.
let contextReturnFocus = null;

function copyText(text) {
  navigator.clipboard.writeText(text).then(
    () => setStatus(''),
    (err) => setStatus(`Could not copy: ${err.message || err}`),
  );
}

function contextMenuItems(target) {
  const items = [];
  const add = (label, run, disabled = false) => {
    const b = menuItem(label);
    b.disabled = disabled;
    b.addEventListener('click', () => { closeContextMenu(); run(); });
    items.push(b);
  };
  // Taken now rather than at click time, so it is what the user saw selected.
  const selected = String(window.getSelection());
  if (selected) add('Copy', () => copyText(selected));
  const a = target instanceof Element ? target.closest('#view a[href]') : null;
  if (a) {
    // a.href would resolve #anchors and relative links against the app's own
    // URL, which says nothing about the document; copy those as written.
    const written = a.getAttribute('href');
    const asWritten = written.startsWith('#') || a.classList.contains('unresolved')
      || a.classList.contains('local-md');
    add('Copy Link Address', () => copyText(asWritten ? written : a.href));
  }
  if (items.length) items.push(document.createElement('hr'));
  add('Reload', actions.reload, !docs[active]);
  add('Close', actions.close, !docs[active]);
  return items;
}

function openContextMenu(target, x, y) {
  closeMenu();
  if (contextMenu.hidden) contextReturnFocus = document.activeElement;
  contextMenu.replaceChildren(...contextMenuItems(target));
  contextMenu.hidden = false;
  // Keep the whole menu inside the viewport.
  const maxX = document.documentElement.clientWidth - contextMenu.offsetWidth - 2;
  const maxY = document.documentElement.clientHeight - contextMenu.offsetHeight - 2;
  contextMenu.style.left = `${Math.max(0, Math.min(x, maxX))}px`;
  contextMenu.style.top = `${Math.max(0, Math.min(y, maxY))}px`;
  // Focus goes to the menu itself, not to an item: Enter then cannot activate
  // whatever had focus in the page, and no item looks chosen before a key is
  // pressed. Focusing does not disturb the text selection.
  contextMenu.focus({ preventScroll: true });
}

function closeContextMenu() {
  if (contextMenu.hidden) return;
  const hadFocus = contextMenu.contains(document.activeElement);
  contextMenu.hidden = true;
  if (hadFocus && contextReturnFocus?.isConnected) contextReturnFocus.focus({ preventScroll: true });
  contextReturnFocus = null;
}

document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (openDialog.open)
    return;
  // The folder tree has a right-click menu of its own (filetree.js).
  if (sidePaneEl.contains(e.target)) {
    closeMenu();
    closeContextMenu();
    return;
  }
  if (contextMenu.contains(e.target)) return;
  openContextMenu(e.target, e.clientX, e.clientY);
});

document.addEventListener('mousedown', (e) => {
  if (contextMenu.hidden) return;
  // Inside the menu: keep the text selection (and focus) where they are so
  // that Copy still has something to copy.
  if (contextMenu.contains(e.target)) e.preventDefault();
  else closeContextMenu();
});
window.addEventListener('blur', closeContextMenu);
// Capturing, so that scrolling inside a code block or table counts too.
window.addEventListener('scroll', closeContextMenu, true);

/* ---------- Keyboard ---------- */

// The viewer answers to the keys below and to no others: every other
// keystroke is suppressed, so that browser shortcuts which make no sense here
// (reload the page, save, view source, history, dev tools…) do nothing.
// Ctrl+W, Ctrl+N, Ctrl+T and Alt+F4 never reach a page and still work.
// Entries are written as produced by keyCombo().
const ALLOWED_KEYS = new Set([
  // Reload the current file
  'F5', 'Ctrl+r', 'r',
  // Open
  'o',
  // Menus and focus
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'Shift+Tab',
  // Scrolling
  'PageUp', 'PageDown', 'Home', 'End', 'Space', 'Shift+Space', 'Ctrl+Home', 'Ctrl+End',
  // Copy, select all
  'Ctrl+c', 'Ctrl+a',
  // Chrome's find bar and print dialog
  'Ctrl+f', 'Ctrl+p',
  // Zoom ("+" is Shift+"=" on many layouts)
  'Ctrl++', 'Ctrl+Shift++', 'Ctrl+=', 'Ctrl+-', 'Ctrl+0',
  // Show or hide the side pane (the folder tree), as in text-editor
  'Ctrl+Alt+p',
]);

// Allowed as well when the server was started in dev-tools mode.
const DEVTOOLS_KEYS = new Set([
  'F12', 'Ctrl+Shift+i', 'Ctrl+Shift+j', 'Ctrl+Shift+c',
  // Reload the page itself
  'Ctrl+Shift+r', 'Ctrl+F5',
]);

// Pressed on their own these do nothing, and they must stay usable as part of
// the combinations above.
const MODIFIER_KEYS = new Set([
  'Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock',
  'Fn', 'FnLock', 'Hyper', 'Super', 'Symbol', 'SymbolLock',
]);

// The numeric keypad zooms too, whatever NumLock makes the keys produce.
const NUMPAD_ZOOM = { NumpadAdd: '+', NumpadSubtract: '-', Numpad0: '0' };

let devtoolsEnabled = false;

// "Ctrl+Shift+i", "Shift+Tab", "r"…: modifiers in the order Ctrl, Alt, Shift,
// Meta, then the key. Letters are lower case whatever Shift and CapsLock say.
function keyCombo(e) {
  let key = e.key;
  if (e.ctrlKey && NUMPAD_ZOOM[e.code]) key = NUMPAD_ZOOM[e.code];
  else if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toLowerCase();
  return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '')
    + (e.shiftKey ? 'Shift+' : '') + (e.metaKey ? 'Meta+' : '') + key;
}

// Typing in a text field of the Open dialog: characters and the usual
// editing keys, besides the keys allowed everywhere.
const TEXT_FIELD_KEYS = new Set([
  'Backspace', 'Delete', 'Shift+Home', 'Shift+End', 'Shift+ArrowLeft', 'Shift+ArrowRight',
  'Ctrl+ArrowLeft', 'Ctrl+ArrowRight', 'Ctrl+Shift+ArrowLeft', 'Ctrl+Shift+ArrowRight',
  'Ctrl+Backspace', 'Ctrl+Delete', 'Ctrl+v', 'Ctrl+x', 'Ctrl+z', 'Ctrl+Shift+z', 'Ctrl+y',
]);
const inTextField = (e) => e.target instanceof HTMLInputElement && e.target.type === 'text';

function isAllowedKey(e) {
  if (MODIFIER_KEYS.has(e.key)) return true;
  if (inTextField(e) && ((e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey)
      || TEXT_FIELD_KEYS.has(keyCombo(e)))) return true;
  const combo = keyCombo(e);
  return ALLOWED_KEYS.has(combo) || (devtoolsEnabled && DEVTOOLS_KEYS.has(combo));
}

// Capturing on window, so this runs before anything else sees the key.
// Suppressed keys only lose their default action; the event still propagates.
window.addEventListener('keydown', (e) => {
  if (!isAllowedKey(e)) e.preventDefault();
}, true);

// Whether launch was started with --devtools (or the link asked for
// ?devtools) is decided at start; see "Starting" at the end.

// Ctrl+Alt+P shows or hides the side pane, as in text-editor.
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && e.key.toLowerCase() === 'p' && !openDialog.open) {
    e.preventDefault();
    setSidePane(!sidePaneShown);
  }
});

// F5 and Ctrl+R would reload the page, which forgets the open files; make them
// re-read the current file instead.
document.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  if (openDialog.open) { if (key === 'f5' || (key === 'r' && e.ctrlKey)) e.preventDefault(); return; }
  if (e.shiftKey || e.altKey || e.metaKey) return;
  if ((key === 'f5' && !e.ctrlKey) || (key === 'r' && e.ctrlKey)) {
    e.preventDefault();
    reloadActive();
  }
});

document.addEventListener('keydown', (e) => {
  // Suppressed keys (for example Shift+ArrowDown) must not drive the menus.
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if (openDialog.open) return;   // the dialog has keys of its own
  const inContext = !contextMenu.hidden;
  if (fileMenu.hidden && !inContext) {
    if (e.shiftKey) return;
    const key = e.key.toLowerCase();    // CapsLock must not disable the shortcuts
    if (key === 'o') pickFile();
    else if (key === 'r') reloadActive();
    return;
  }
  const inSub = !recentMenu.hidden && recentMenu.contains(document.activeElement);
  const items = enabledItems(inContext ? contextMenu : inSub ? recentMenu : fileMenu);
  const at = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
  else if (e.key === 'ArrowUp') items[(Math.max(at, 0) - 1 + items.length) % items.length]?.focus();
  else if (inContext) {
    if (e.key !== 'Escape') return;
    closeContextMenu();
  } else if (e.key === 'ArrowRight' && document.activeElement === recentBtn) openSubmenu(true);
  else if (e.key === 'ArrowLeft' && inSub) { closeSubmenu(); recentBtn.focus(); }
  else if (e.key === 'Escape') {
    if (inSub) { closeSubmenu(); recentBtn.focus(); } else { closeMenu(); fileMenuBtn.focus(); }
  } else return;
  e.preventDefault();
});

// A link to another Markdown file: open it in a tab (or switch to it), then
// go to the #heading the link names, if any.
async function openLinkedDoc(href) {
  const doc = docs[active];
  if (!doc) return;
  let target;
  try {
    target = (await chromeApp.call('resolve', { from: doc.path, href })).path;
  } catch (err) { setStatus(String(err.message || err)); return; }
  await openPaths([target]);
  const hash = href.includes('#') ? href.slice(href.indexOf('#') + 1) : '';
  if (hash && docs[active] && docs[active].path === target) {
    let id = hash;
    try { id = decodeURIComponent(id); } catch { /* keep raw */ }
    view.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView();
  }
}

view.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (href.startsWith('#')) {
    e.preventDefault();
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch { /* keep raw */ }
    // Look inside the document first: a heading can share an id with the app's
    // own elements ("# View" becomes id="view").
    (view.querySelector(`[id="${CSS.escape(id)}"]`) || document.body).scrollIntoView();
  } else if (a.classList.contains('local-md')) {
    e.preventDefault();
    openLinkedDoc(a.getAttribute('href'));
  } else if (a.classList.contains('unresolved')) {
    e.preventDefault();
    setStatus(a.title);
  }
});

// Diagrams are drawn in the theme's colours, so they are drawn again when it
// changes: by Chrome's setting in Auto, or by the theme button (theme.js).
function redrawForTheme() {
  if (docs[active] && view.querySelector('.mermaid-diagram')) {
    saveScroll();
    showActive();
  }
}
themeDarkQuery.addEventListener('change', () => {
  if (theme === 'auto')
    redrawForTheme();
});

// Shows theme t (theme.js), drawing diagrams again if the look changed
function changeTheme(t) {
  const wasDark = isDarkTheme();
  applyTheme(t);
  if (isDarkTheme() !== wasDark)
    redrawForTheme();
}

function setTheme(t) {
  changeTheme(t);
  chromeApp.call('settingsSet', { theme }).catch((e) => setStatus(`Could not save the theme: ${e.message || e}`));
}

applyTheme(theme);   // the button's tip and the menu's checks, now that they exist
document.getElementById('theme-btn').addEventListener('click', () => setTheme(toggledTheme()));
// The saved choice wins over this page's copy (window and tab mode keep
// separate copies, but share the settings file).
chromeApp.call('settingsGet').then((s) => {
  if (s && THEMES.includes(s.theme) && s.theme !== theme)
    changeTheme(s.theme);
}).catch(() => {});

/* ---------- Side pane: the folder tree ---------- */

// filetree.js (copied unchanged from pflagerd/text-editor): a folder tree like
// Dolphin's Folders panel or WebStorm's Project view. It is rooted at the
// shown file's folder and follows it when another file is shown; Up and Set
// as Root look around until then. A click on a Markdown file opens it: in
// window mode as a tab of this window, in tab mode as a new Chrome tab (each
// link is a Chrome tab of its own there), or switches to it if it is open
// here already. Shown or hidden with File → Side-Pane or Ctrl+Alt+P; the
// choice is remembered.
const sidePaneEl = document.getElementById('sidepane');
const sidePaneItem = document.getElementById('sidepane-item');
const SIDE_PANE_KEY = 'markdown-viewer.sidePane';
let sidePaneShown = false;
let tree = null;
let treeFollows = null;   // the folder the tree last followed

function treeList(dir) {
  return chromeApp.call('list', { dir, all: true }).then((r) => ({
    dir: r.dir,
    parent: r.parent,
    entries: r.entries.map((e) => ({ name: e.name, isDir: e.dir })),
  }));
}

function treeOpen(path) {
  if (!MARKDOWN_RE.test(path)) {
    setStatus(`Only Markdown files open in the viewer (${path})`);
    return;
  }
  const i = docs.findIndex((d) => d.path === path);
  if (i >= 0)
    activate(i);
  else if (chromeApp.mode === 'tab' && typeof chromeApp.openTab === 'function')
    chromeApp.openTab(path);
  else
    openPaths([path]);
}

function followInTree() {
  const doc = docs[active];
  if (!tree || !doc)
    return;
  const dir = dirOf(doc.path);
  if (dir !== treeFollows) {
    treeFollows = dir;
    tree.setRoot(dir).then(() => tree.reveal(doc.path)).catch(() => {});
  } else {
    tree.reveal(doc.path);
  }
}

// The page moves right by the pane's width, which you can drag (CSS resize).
const sidePaneWidth = new ResizeObserver(() => {
  if (sidePaneShown)
    document.body.style.setProperty('--sidepane-width', `${sidePaneEl.offsetWidth}px`);
});
sidePaneWidth.observe(sidePaneEl);

function setSidePane(on) {
  sidePaneShown = on;
  sidePaneEl.hidden = !on;
  document.body.classList.toggle('with-sidepane', on);
  sidePaneItem.setAttribute('aria-checked', String(on));
  try {
    localStorage.setItem(SIDE_PANE_KEY, on ? '1' : '0');
  } catch {}
  if (!on)
    return;
  if (!tree) {
    tree = new FileTree(sidePaneEl, {
      list: treeList,
      open: treeOpen,
    });
  }
  if (docs[active]) {
    followInTree();
  } else if (!tree.root) {
    chromeApp.call('config').then((c) => tree.setRoot(c.home)).catch(() => {});
  }
}

try {
  if (localStorage.getItem(SIDE_PANE_KEY) === '1')
    setSidePane(true);
} catch {}

/* ---------- Starting ---------- */

// What to show first. Window mode: the page's address says it,
// ?file=/abs/a.md&file=/abs/b.md (&devtools), as launch wrote it. Tab mode:
// the extension's chromeApp.startFiles() turns the link the tab was opened
// for into the same (extension/app-shim.js). One tab per file, the first
// one showing.
function startFromQuery() {
  const q = new URLSearchParams(location.search);
  return Promise.resolve({ files: q.getAll('file').filter((f) => f.startsWith('/')), devtools: q.has('devtools') });
}

const started = (typeof chromeApp.startFiles === 'function' ? chromeApp.startFiles() : startFromQuery())
  .then(async ({ files = [], devtools = false, error = null } = {}) => {
    devtoolsEnabled = devtools === true;
    if (files.length) await openPaths(files);
    if (error) setStatus(error);
  })
  .catch((err) => setStatus(String(err.message || err)));

// More files for this window or tab (from the workbench, or a test).
chromeApp.on('open', (data) => {
  if (data && Array.isArray(data.files)) openPaths(data.files);
  else if (data && data.error) setStatus(data.error);
});

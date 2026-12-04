'use strict';
// api.js — what the viewer page asks node for, with chromeApp.call(op, args).
// The same operations answer in both modes: window mode (chrome-app.js runs
// them in launch) and tab mode (launch runs them as the extension's native
// messaging host). The page only ever reads: nothing here writes a file
// except the Recently Viewed list and the settings.
//
//   config()               → { home }
//   read({ path })          → { path, name, text }      a Markdown file
//   asset({ path })         → { url }                   an image, as a data: URL
//   resolve({ from, href }) → { path }                  a relative link or image
//                                                       in the file `from`
//   list({ dir, all })      → { dir, parent, entries: [{ name, dir }] }
//                                                       for the Open dialog
//   recentGet()             → [{ path, name }]          newest first
//   recentAdd({ path })     → the new list
//   recentClear()           → []
//   settingsGet()           → { theme }                 'auto' | 'light' | 'dark'
//   settingsSet({ theme })  → the new settings
// Uses only node's built-in modules.

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const CONFIG_DIR = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'markdown-viewer');
const RECENT_FILE = path.join(CONFIG_DIR, 'recent.json');
const RECENT_MAX = 10;
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const THEMES = ['auto', 'light', 'dark'];

const MAX_TEXT  = 32 * 1024 * 1024;   // a Markdown file larger than this is refused
const MAX_IMAGE = 16 * 1024 * 1024;
const MARKDOWN_RE = /\.(md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext)$/i;
const IMAGE_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

function absolute(p, what = 'path') {
  if (typeof p !== 'string' || !p) throw new Error(`No ${what} given`);
  if (!path.isAbsolute(p)) throw new Error(`Not an absolute path: ${p}`);
  return path.normalize(p);
}

async function statFile(p, max) {
  let st;
  try { st = await fs.promises.stat(p); } catch (e) {
    throw new Error(e.code === 'ENOENT' ? `No such file: ${p}` : `Cannot read ${p}: ${e.message}`);
  }
  if (st.isDirectory()) throw new Error(`Is a folder, not a file: ${p}`);
  if (!st.isFile()) throw new Error(`Not a file: ${p}`);
  if (st.size > max) throw new Error(`Too large (${st.size} bytes; the limit is ${max}): ${p}`);
  return st;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;   // written whole, then renamed
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function makeApi({ recentFile = RECENT_FILE, settingsFile = SETTINGS_FILE } = {}) {
  const readSettings = () => {
    let s = {};
    try {
      s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    } catch {}
    return { theme: s && THEMES.includes(s.theme) ? s.theme : 'auto' };
  };
  const readRecent = () => {
    try {
      const list = JSON.parse(fs.readFileSync(recentFile, 'utf8'));
      return Array.isArray(list) ? list.filter(e => e && typeof e.path === 'string')
        .map(e => ({ path: e.path, name: path.basename(e.path) })) : [];
    } catch { return []; }
  };
  const writeRecent = list => {
    fs.mkdirSync(path.dirname(recentFile), { recursive: true });
    const tmp = `${recentFile}.${process.pid}.tmp`;   // written whole, then renamed
    fs.writeFileSync(tmp, JSON.stringify(list.map(e => ({ path: e.path })), null, 2) + '\n');
    fs.renameSync(tmp, recentFile);
    return list;
  };

  return {
    async config() { return { home: os.homedir() }; },

    async read({ path: p }) {
      p = absolute(p);
      await statFile(p, MAX_TEXT);
      const text = await fs.promises.readFile(p, 'utf8');
      return { path: p, name: path.basename(p), text: text.replace(/^﻿/, '') };
    },

    async asset({ path: p }) {
      p = absolute(p);
      const type = IMAGE_TYPES[path.extname(p).toLowerCase()];
      if (!type) throw new Error(`Not an image the viewer shows: ${p}`);
      await statFile(p, MAX_IMAGE);
      const data = await fs.promises.readFile(p);
      return { url: `data:${type};base64,${data.toString('base64')}` };
    },

    // A link or image as written in a document (percent-encoded, maybe with
    // ?query or #fragment), resolved against that document's folder.
    // https://spec.commonmark.org/0.31.2/#link-destination
    async resolve({ from, href }) {
      from = absolute(from, 'document');
      if (typeof href !== 'string') throw new Error('No link given');
      let rest = href.split(/[?#]/)[0];
      if (/^file:/i.test(rest)) rest = rest.replace(/^file:(\/\/[^/]*)?/i, '');
      let p;
      try { p = decodeURIComponent(rest); } catch { p = rest; }
      if (!p) return { path: from };
      return { path: path.resolve(path.dirname(from), p) };
    },

    async list({ dir, all = false }) {
      dir = absolute(dir, 'folder');
      let items;
      try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) {
        throw new Error(e.code === 'ENOENT' ? `No such folder: ${dir}` : `Cannot list ${dir}: ${e.message}`);
      }
      const entries = [];
      for (const d of items) {
        let isDir = d.isDirectory();
        if (d.isSymbolicLink()) {
          try { isDir = fs.statSync(path.join(dir, d.name)).isDirectory(); } catch { continue; }
        }
        if (isDir || all || MARKDOWN_RE.test(d.name)) entries.push({ name: d.name, dir: isDir });
      }
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      entries.sort((a, b) => (b.dir - a.dir) || collator.compare(a.name, b.name));
      const parent = path.dirname(dir);
      return { dir, parent: parent === dir ? null : parent, entries };
    },

    async recentGet() { return readRecent(); },
    async recentAdd({ path: p }) {
      p = absolute(p);
      const list = [{ path: p, name: path.basename(p) }, ...readRecent().filter(e => e.path !== p)];
      return writeRecent(list.slice(0, RECENT_MAX));
    },
    async recentClear() { return writeRecent([]); },
    async settingsGet() { return readSettings(); },
    async settingsSet({ theme } = {}) {
      if (!THEMES.includes(theme))
        throw new Error(`Not a theme: ${theme}`);
      const settings = { ...readSettings(), theme };
      writeJson(settingsFile, settings);
      return settings;
    },
  };
}

module.exports = { makeApi, RECENT_FILE, SETTINGS_FILE, MARKDOWN_RE };

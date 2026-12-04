'use strict';
// theme.js — the toolbar's theme button flips between Light and Dark, one
// click each way (as text-editor's does). Automatic (follow Chrome) is the
// default until the first click, and File → Automatic Theme turns it back
// on; File → Dark Theme is the button as a menu item. Loaded in <head> so a forced theme shows on the
// first paint. The choice is kept in ~/.config/markdown-viewer/settings.json
// (api.js settingsGet/settingsSet, shared by window and tab mode); this
// page's localStorage holds a copy only so that first paint is right.
//
// A forced theme sets <html data-theme="light|dark">: style.css reads it, and
// so do the highlight.js style sheets and theme-color tags below, whose media
// queries are rewritten here. Mermaid asks isDarkTheme() when it draws.

const THEMES = ['auto', 'light', 'dark'];
const THEME_KEY = 'markdown-viewer.theme';
const themeDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let theme = 'auto';

function isDarkTheme() {
  return theme === 'dark' || (theme === 'auto' && themeDarkQuery.matches);
}

// Media for the light and dark variant of something: the OS query in Auto,
// otherwise all for the forced one and nothing for the other.
function themeMedia(dark) {
  if (theme === 'auto')
    return dark ? '(prefers-color-scheme: dark)' : '(prefers-color-scheme: light)';
  return (theme === 'dark') === dark ? 'all' : 'not all';
}

function applyTheme(t) {
  theme = THEMES.includes(t) ? t : 'auto';
  if (theme === 'auto')
    document.documentElement.removeAttribute('data-theme');
  else
    document.documentElement.setAttribute('data-theme', theme);
  for (const el of document.querySelectorAll('[data-theme-variant]'))
    el.media = themeMedia(el.dataset.themeVariant === 'dark');
  showTheme();
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
  return theme;
}

// The opposite of what is showing, so every click shows a change
function toggledTheme() {
  return isDarkTheme() ? 'light' : 'dark';
}

// The button's tip, e.g. "Theme: Light. Click for Dark", and the File
// menu's checks
function showTheme() {
  const look = isDarkTheme() ? 'Dark' : 'Light';
  const tip = `Theme: ${look}${theme === 'auto' ? ' (automatic, follows Chrome)' : ''}. Click for ${look === 'Dark' ? 'Light' : 'Dark'}`;
  const button = document.getElementById('theme-btn');
  if (button) {
    button.title = tip;
    button.setAttribute('aria-label', tip);
    button.dataset.theme = theme;
  }
  const dark = document.getElementById('dark-theme-item');
  const auto = document.getElementById('auto-theme-item');
  if (dark)
    dark.setAttribute('aria-checked', String(isDarkTheme()));
  if (auto)
    auto.setAttribute('aria-checked', String(theme === 'auto'));
}
themeDarkQuery.addEventListener('change', showTheme);

try {
  applyTheme(localStorage.getItem(THEME_KEY));
} catch {
  applyTheme('auto');
}

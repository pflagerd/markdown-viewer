'use strict';
// filetree.js: a folder tree for a side panel, like the Folders panel of KDE's
// Dolphin or WebStorm's Project view. One root folder at the top; folders open
// in place (▸/▾) and are read only when opened; a click on a file opens it.
//
// Self-contained so that each app can copy it unchanged (with filetree.css):
// it knows nothing about the app around it. The app passes in
//   list(dir)     → Promise of { dir, parent, entries: [{ name, isDir }] }
//                   (folders first; parent is null at /)
//   open(path)    → called when a file is clicked or Enter is pressed on it
//   rootChanged(dir) (optional) → called after Up or Set as Root
//
//   const tree = new FileTree(element, { list, open });
//   await tree.setRoot('/home/me/project');
//   tree.reveal('/home/me/project/src/a.py');   // open its folders, select it
//   tree.refresh('/home/me/project/src');       // re-read one folder (or all)
//   tree.setHidden(true);                       // show dot files
//
// Keyboard (when the tree has focus): ↑/↓ move, → opens a folder or goes into
// it, ← closes it or goes to its parent, Enter opens, Home/End.
// Paths are POSIX and absolute.

class FileTree {
  constructor(container, { list, open, rootChanged = null, hidden = false } = {}) {
    this.list = list;
    this.open = open;
    this.rootChanged = rootChanged;
    this.hidden = hidden;
    this.root = null;
    this.parent = null;          // the root's parent folder, or null at /
    this.selected = null;        // the selected row's path
    this.expanded = new Set();   // open folders, kept across refreshes
    this.rows = new Map();       // path → its <li>

    this.el = document.createElement('div');
    this.el.className = 'filetree';
    this.el.innerHTML = '<div class="ft-head"><button class="ft-up" title="Parent folder">' + FileTree.icon('up') + '</button><span class="ft-root"></span><button class="ft-hidden" title="Show hidden files">' + FileTree.icon('eye') + '</button><button class="ft-refresh" title="Reload">' + FileTree.icon('reload') + '</button></div><ul class="ft-tree" role="tree" tabindex="0"></ul><div class="ft-menu" hidden></div>';
    container.append(this.el);
    this.ul = this.el.querySelector('.ft-tree');
    this.menu = this.el.querySelector('.ft-menu');

    this.el.querySelector('.ft-up').onclick = () => this.up();
    this.el.querySelector('.ft-refresh').onclick = () => this.refresh();
    this.el.querySelector('.ft-hidden').onclick = () => this.setHidden(!this.hidden);
    this.ul.addEventListener('click', e => this.onClick(e));
    this.ul.addEventListener('dblclick', e => this.onDblClick(e));
    this.ul.addEventListener('keydown', e => this.onKey(e));
    this.ul.addEventListener('contextmenu', e => this.onContextMenu(e));
    document.addEventListener('mousedown', e => {
      if (!this.menu.contains(e.target))
        this.menu.hidden = true;
    });
  }

  static icon(name) {
    const d = {
      up: '<path d="m6 15 6-6 6 6"/>',
      reload: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4v4h-4"/>',
      eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
      folder: '<path d="M3 6.5V19h18V8.5h-9L10 6H3.5"/>',
      file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    }[name];
    return `<svg class="ft-i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  }

  static base(p) {
    return p.replace(/\/+$/, '').split('/').pop() || '/';
  }

  static join(dir, name) {
    return dir.endsWith('/') ? dir + name : dir + '/' + name;
  }

  // Is p the folder dir or inside it?
  static within(p, dir) {
    return p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/');
  }

  async setRoot(dir) {
    const r = await this.list(dir);
    this.root = r.dir;
    this.parent = r.parent;
    const name = this.el.querySelector('.ft-root');
    name.textContent = FileTree.base(this.root);
    name.title = this.root;
    this.el.querySelector('.ft-up').disabled = !this.parent;
    this.rows.clear();
    this.ul.textContent = '';
    this.fill(this.ul, r.entries, this.root, 0);
    await this.reopen(this.root);
    if (this.selected && this.rows.has(this.selected))
      this.rows.get(this.selected).classList.add('sel');
    if (this.rootChanged)
      this.rootChanged(this.root);
  }

  // Go to the root's parent folder, keeping the old root open in it
  async up() {
    if (!this.parent)
      return;
    this.expanded.add(this.root);
    await this.setRoot(this.parent);
  }

  setHidden(on) {
    this.hidden = on;
    this.el.querySelector('.ft-hidden').classList.toggle('on', on);
    return this.refresh();
  }

  // Re-read dir (an open folder, or the root), or every open folder
  async refresh(dir = null) {
    if (!this.root)
      return;
    if (!dir || dir === this.root)
      return this.setRoot(this.root);
    const li = this.rows.get(dir);
    if (li && li.classList.contains('open'))
      await this.load(li, dir);
  }

  // Rows for entries, under parentEl (the tree, or a folder's <ul>)
  fill(parentEl, entries, dir, depth) {
    for (const e of entries) {
      if (!this.hidden && e.name.startsWith('.'))
        continue;
      const p = FileTree.join(dir, e.name);
      const li = document.createElement('li');
      li.className = e.isDir ? 'ft-dir' : 'ft-file';
      li.dataset.path = p;
      li.setAttribute('role', 'treeitem');
      if (e.isDir)
        li.setAttribute('aria-expanded', 'false');
      const row = document.createElement('div');
      row.className = 'ft-row';
      row.style.paddingLeft = (4 + depth * 14) + 'px';
      row.innerHTML = '<span class="ft-twisty"></span>' + FileTree.icon(e.isDir ? 'folder' : 'file') + '<span class="ft-name"></span>';
      row.querySelector('.ft-name').textContent = e.name;
      row.title = p;
      li.append(row);
      parentEl.append(li);
      this.rows.set(p, li);
    }
  }

  // Read a folder's entries into its row
  async load(li, dir) {
    let r;
    try {
      r = await this.list(dir);
    } catch (e) {
      r = { entries: [] };
      li.title = e.message;
    }
    let ul = li.querySelector(':scope > ul');
    if (ul) {
      for (const sub of ul.querySelectorAll('li'))
        this.rows.delete(sub.dataset.path);
      ul.textContent = '';
    } else {
      ul = document.createElement('ul');
      ul.setAttribute('role', 'group');
      li.append(ul);
    }
    this.fill(ul, r.entries, dir, this.depthOf(dir) + 1);
    await this.reopen(dir);
    if (this.selected && this.rows.has(this.selected))
      this.rows.get(this.selected).classList.add('sel');
  }

  // Re-open the folders under dir that were open before
  async reopen(dir) {
    for (const p of [...this.expanded]) {
      const li = this.rows.get(p);
      if (li && FileTree.within(p, dir) && p !== dir && !li.classList.contains('open'))
        await this.expand(li);
    }
  }

  depthOf(p) {
    if (p === this.root)
      return -1;
    const rel = p.slice(this.root.length).replace(/^\/+/, '');
    return rel.split('/').length - 1;
  }

  async expand(li) {
    li.classList.add('open');
    li.setAttribute('aria-expanded', 'true');
    this.expanded.add(li.dataset.path);
    await this.load(li, li.dataset.path);
  }

  collapse(li) {
    li.classList.remove('open');
    li.setAttribute('aria-expanded', 'false');
    this.expanded.delete(li.dataset.path);
    const ul = li.querySelector(':scope > ul');
    if (ul) {
      for (const sub of ul.querySelectorAll('li'))
        this.rows.delete(sub.dataset.path);
      ul.remove();
    }
  }

  toggle(li) {
    if (li.classList.contains('open'))
      this.collapse(li);
    else
      return this.expand(li);
  }

  select(p, scroll = true) {
    if (this.selected && this.rows.has(this.selected))
      this.rows.get(this.selected).classList.remove('sel');
    this.selected = p;
    const li = p && this.rows.get(p);
    if (!li)
      return;
    li.classList.add('sel');
    if (scroll)
      li.querySelector('.ft-row').scrollIntoView({ block: 'nearest' });
  }

  // Open the folders down to p and select it (if it is under the root)
  async reveal(p) {
    if (!this.root || !p || !FileTree.within(p, this.root)) {
      this.select(p, false);
      return;
    }
    const parts = p.slice(this.root.length).replace(/^\/+/, '').split('/');
    let dir = this.root;
    for (const part of parts.slice(0, -1)) {
      dir = FileTree.join(dir, part);
      const li = this.rows.get(dir);
      if (!li)
        break;
      if (!li.classList.contains('open'))
        await this.expand(li);
    }
    this.select(p);
  }

  activate(li) {
    if (li.classList.contains('ft-dir'))
      return this.toggle(li);
    this.open(li.dataset.path);
  }

  onClick(e) {
    const row = e.target.closest('.ft-row');
    if (!row)
      return;
    const li = row.parentElement;
    this.select(li.dataset.path, false);
    if (li.classList.contains('ft-file'))
      this.open(li.dataset.path);
    else if (e.detail <= 1)   // not the second click of a double click
      this.toggle(li);
  }

  // A double click on a folder makes it the root (the single clicks already
  // opened and closed it)
  onDblClick(e) {
    const row = e.target.closest('.ft-row');
    if (row && row.parentElement.classList.contains('ft-dir'))
      this.setRoot(row.parentElement.dataset.path);
  }

  visibleRows() {
    return [...this.ul.querySelectorAll('li')].filter(li => li.offsetParent !== null);
  }

  onKey(e) {
    const rows = this.visibleRows();
    if (!rows.length)
      return;
    const li = this.selected && this.rows.get(this.selected);
    const i = li ? rows.indexOf(li) : -1;
    let to = null;
    if (e.key === 'ArrowDown') {
      to = rows[Math.min(rows.length - 1, i + 1)];
    } else if (e.key === 'ArrowUp') {
      to = rows[Math.max(0, i - 1)];
    } else if (e.key === 'Home') {
      to = rows[0];
    } else if (e.key === 'End') {
      to = rows[rows.length - 1];
    } else if (e.key === 'ArrowRight' && li && li.classList.contains('ft-dir')) {
      if (li.classList.contains('open'))
        to = li.querySelector(':scope > ul > li');
      else
        this.expand(li);
    } else if (e.key === 'ArrowLeft' && li) {
      if (li.classList.contains('open'))
        this.collapse(li);
      else
        to = li.parentElement.closest('li');
    } else if (e.key === 'Enter' && li) {
      this.activate(li);
    } else {
      return;
    }
    e.preventDefault();
    if (to)
      this.select(to.dataset.path);
  }

  onContextMenu(e) {
    const row = e.target.closest('.ft-row');
    e.preventDefault();
    const li = row ? row.parentElement : null;
    const items = [];
    if (li && li.classList.contains('ft-dir')) {
      items.push(['Set as Root', () => this.setRoot(li.dataset.path)]);
      items.push([li.classList.contains('open') ? 'Collapse' : 'Expand', () => this.toggle(li)]);
    } else if (li) {
      items.push(['Open', () => this.open(li.dataset.path)]);
    }
    if (this.parent)
      items.push(['Parent Folder as Root', () => this.up()]);
    items.push(['Reload', () => this.refresh(li && li.classList.contains('ft-dir') ? li.dataset.path : null)]);
    if (li)
      this.select(li.dataset.path, false);
    this.menu.textContent = '';
    for (const [label, run] of items) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => {
        this.menu.hidden = true;
        run();
      };
      this.menu.append(b);
    }
    const box = this.el.getBoundingClientRect();
    this.menu.style.left = (e.clientX - box.left) + 'px';
    this.menu.style.top = (e.clientY - box.top) + 'px';
    this.menu.hidden = false;
  }
}

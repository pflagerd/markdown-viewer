# markdown-viewer

A Markdown viewer for Chrome/Chromium on Linux, built the same way as
[dolphin-lite-web](https://github.com/pflagerd/dolphin-lite-web), [text-editor](https://github.com/pflagerd/text-editor)
and python-editor: a `#!/usr/bin/node` launcher drives Chrome over the DevTools protocol through a pipe, and a Chrome
extension with a native messaging host opens `web+mdview:` links as tabs in your everyday Chrome. There is no HTTP
server, no TCP port and no npm dependency at run time. Requirements are tracked in
[issue 1](https://github.com/pflagerd/markdown-viewer/issues/1).

- [GitHub Flavored Markdown](https://github.github.com/gfm/) (tables, task lists, strikethrough, autolinks), rendered by marked
- Syntax-highlighted code blocks (highlight.js)
- Mermaid diagrams (` ```mermaid ` fenced blocks)
- Math with KaTeX (`$…$`, `$$…$$`, ` ```math ` fenced blocks)
- Relative images (`![](img/x.png)`) and links to other Markdown files (`[next](part2.md#intro)`) work: node reads
  them next to the document
- Light and dark: automatic (following Chrome's appearance setting, `prefers-color-scheme`) until you pick one with the toolbar's theme button
- Raw HTML in a document is sanitized by DOMPurify; scripts in a document never run
- No build step; every library is vendored under `app/vendor/`

## Run it

```bash
./launch notes.md               # one file, in its own window
./launch a.md b.md c.md         # three files, one window, one tab each
./launch --devtools notes.md    # the same, with F12 and the other dev-tools keys let through
./launch --help
```

It needs `node` at `/usr/bin/node` (Kubuntu: `sudo apt install nodejs`) and Chrome or Chromium: the first of
`google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser` on `PATH`, or `$CHROME_APP_BROWSER`. Windows
are Chrome [`--app`](https://peter.sh/experiments/chromium-command-line-switches/#app) windows (no tab strip or address
bar). All of them share one Chrome with its own profile in `~/.cache/markdown-viewer/chrome`, driven by one `launch`
process: a second `./launch` hands its files to the running one over a Unix socket and exits. That process exits
when its last window closes.

Recently Viewed is kept in `~/.config/markdown-viewer/recent.json`, shared by every window and tab.

## Links

`web+mdview:` links open the viewer. Relative paths are relative to the folder that contains this checkout; absolute
paths start with `///`:

```html
<a target="_blank" href="web+mdview:dpp/notes/chapter2.md">Chapter 2 notes</a>
<a target="_blank" href="web+mdview:///home/you/notes.md?window">in a separate window</a>
```

Add `?window` for a separate window, `?devtools` for dev-tools keys. Only lowercase letters may follow `web+` in a
scheme name ([HTML Standard, custom scheme handlers](https://html.spec.whatwg.org/multipage/system-state.html#normalize-protocol-handler-parameters)).

### Tabs in your everyday Chrome (the extension)

```bash
./launch --install-extension     # copies app/ into extension/app/ and writes Chrome's native messaging host file
./launch --uninstall-extension
```

Then once in Chrome: `chrome://extensions` → Developer mode → **Load unpacked** → choose `extension/`. Its ID is
`gmihmdeinbngfdegpmmdahhmhjpgjflg` (fixed by the `key` in `extension/manifest.json`). Chrome starts `launch` as the
extension's [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging);
the host file goes to `~/.config/google-chrome/NativeMessagingHosts/pflagerd_markdown_viewer.json` (and Chromium's
folder, if Chromium has been used). No root needed.

On your own pages (`http://localhost`, `http://127.0.0.1`, and `file://` if you allow it in the extension's details)
a click on a `web+mdview:` link is caught by the extension, so nothing else is needed. For such links on any other
page, the setup page that opens on install has a button that registers the extension as Chrome's handler for
`web+mdview:` (undo in `chrome://settings/handlers`). After changing anything in `app/`, or pulling a new version,
run `--install-extension` again and reload the extension.

Chrome passes at most 1 MB in one message from a native host, so larger answers (a big file, an image) go in pieces
and are put together in the tab (`sendAnswer` in `launch`, `extension/app-shim.js`).

### Links outside Chrome, and Open With

```bash
./launch --install-url-handler [BASE]   # BASE: what relative links are relative to
./launch --uninstall-url-handler
```

This writes, following the [freedesktop desktop entry](https://specifications.freedesktop.org/desktop-entry-spec/latest/)
and [MIME applications](https://specifications.freedesktop.org/mime-apps-spec/latest/) specs, with no root:

- `~/.local/share/applications/markdown-viewer-url-handler.desktop` and `~/.local/bin/markdown-viewer-url-handler`,
  and makes them the default for `x-scheme-handler/web+mdview` in `~/.config/mimeapps.list`, so `xdg-open
  'web+mdview:///tmp/hello.md'` and links in other programs open the viewer;
- `~/.local/share/applications/markdown-viewer.desktop` and `~/.local/bin/markdown-viewer-open-with`, which put
  **Markdown Viewer** in the file manager's *Open With* menu for `text/markdown` files. It is not made the default
  for Markdown files; that stays your choice in Dolphin.

Either way, if the extension is installed and Chrome is running, the file opens as a tab there; otherwise in a
separate window.

### In the workbench

A viewer tab refuses to run inside another page's frame, except inside
[pflagerd/workbench](https://github.com/pflagerd/workbench) (extension ID `eplpknohkbedmgnfakaoiekcoolfalmb`), whose
panels hold apps; there each panel gets its own native host, as a tab would. To allow another framing extension, add
its origin to `FRAME_ANCESTORS` in `extension/app-shim.js` and its ID to `extension_ids` in `extension/manifest.json`.

## Using it

### File menu

| Item | What it does |
|------|--------------|
| **Open…** (`o`) | The viewer's own Open dialog: folders and Markdown files (tick **All files** for the rest), a path field you can type into, Ctrl+click for several files. Each chosen file opens in a new tab. |
| **Recently Viewed** | The last 10 files viewed, newest first (full path in the tooltip); choosing one opens it. **Clear** at the bottom empties the list. |
| **Side-Pane** (`Ctrl+Alt+P`) | Shows or hides the folder tree (below). |
| **Dark Theme** | Flips between Light and Dark, like the toolbar's theme button; checked when dark. |
| **Automatic Theme** | Follows Chrome's light or dark appearance again; checked when on. |
| **Reload** (`F5`, `Ctrl+R`, `r`) | Reads the current file from disk again, keeping the scroll position. |
| **Close** | Closes the current file. Tabs also have their own × and close on middle-click. |
| **Close All** | Closes every file in the window. |
| **Exit** | Closes the window (or the Chrome tab). |

Open uses its own dialog rather than Chrome's file picker because Chrome's picker gives a page a file's contents but
not its path, and the viewer needs the path to read the file again and to find the images and files it links to.

### Theme

The round half-filled button at the right of the toolbar flips between Light and Dark, one click each way, as in
text-editor. Until the first click the theme is automatic: it follows Chrome's appearance setting
([`prefers-color-scheme`](https://drafts.csswg.org/mediaqueries-5/#prefers-color-scheme)). **File → Dark Theme** does
what the button does and is checked when the viewer is dark; **File → Automatic Theme** goes back to following Chrome.
Code colours and Mermaid diagrams switch with it. The choice is kept in `~/.config/markdown-viewer/settings.json`,
shared by windows and Chrome tabs.

### Side pane: the folder tree

**File → Side-Pane** (`Ctrl+Alt+P`) shows a folder tree at the left, like Dolphin's Folders panel or WebStorm's
Project view, the same one as in text-editor (`app/filetree.js` and `app/filetree.css`, copied unchanged from
pflagerd/text-editor at commit `1e4a488`). It is rooted at the shown file's folder and follows it when you switch to a
file in another folder.

- Folders open in place (▸/▾). A double click on a folder, or **Set as Root** in its right-click menu, makes it the
  root. **Up** (^) goes to the parent folder.
- The eye button shows dot files, and the reload button reads the folders again.
- A click on a Markdown file opens it. In a window it opens as a tab of that window. In a Chrome tab it opens as a
  new Chrome tab, since each link is a tab of its own there. A file that is open already is switched to. Other files
  are listed but not opened.
- From the keyboard, with the tree focused: ↑/↓ move, → opens a folder, ← closes it, Enter opens, Home/End.
- The pane's width can be dragged at its bottom-right corner. Whether it is shown is remembered.

### Keyboard

Only these keys do anything; every other keystroke is suppressed (in the Open dialog's path field, typing works too).

| Keys | Effect |
|------|--------|
| `F5`, `Ctrl+R`, `r` | Reload the current file |
| `o` | Open |
| Arrows, `Enter`, `Escape`, `Tab`, `Shift+Tab` | Menus and focus |
| Arrows, `PageUp`, `PageDown`, `Home`, `End`, `Space`, `Shift+Space` | Scrolling |
| `Ctrl+C`, `Ctrl+A` | Copy, select all |
| `Ctrl+F` | Chrome's find bar |
| `Ctrl+P` | Print |
| `Ctrl +`, `Ctrl -`, `Ctrl 0`, `Ctrl`+mouse wheel | Zoom |
| `Ctrl+Alt+P` | Show or hide the side pane |

With `--devtools` (or `?devtools` on a link) the viewer also lets through `F12`, `Ctrl+Shift+I`, `Ctrl+Shift+J`,
`Ctrl+Shift+C`, `Ctrl+Shift+R` and `Ctrl+F5`.

In a tab of your everyday Chrome, Chrome keeps some shortcuts from every page, so they still work there, for example
`Ctrl+W` and `Ctrl+T`. In an `--app` window Chrome reserves fewer of them: pflagerd/terminal checked that `Ctrl+W`,
`Ctrl+T` and `Ctrl+N` reach the page there, so the viewer suppresses them like any other key (close the window with
**File → Exit** or the window's own close button).

### Right-click menu

Chrome's own context menu is replaced by: **Copy** (when text is selected), **Copy Link Address** (on a link),
**Reload** and **Close** (the current file).

## Files

| File | What it is |
|---|---|
| `launch` | the launcher, link and Open With handler, and native messaging host |
| `api.js` | what the page asks node for: read a file, an image, list a folder, Recently Viewed, the theme setting |
| `app/` | the viewer page (`index.html`, `app.js`, `theme.js`, `style.css`, `icons/`, `vendor/`) |
| `app/filetree.js`, `app/filetree.css` | the side pane's folder tree: unchanged copies from pflagerd/text-editor at commit `1e4a488` |
| `chrome-app.js` | from [pflagerd/terminal](https://github.com/pflagerd/terminal) commit `caf40ef` (PR 4): dolphin-lite-web's at `88249b0` plus its `appWindows` option for `--app` windows |
| `cdp.js`, `native-messaging.js` | unchanged copies from dolphin-lite-web at commit `88249b0` |
| `extension/` | the Chrome extension for tab mode (`app/` is copied into `extension/app/` by `--install-extension`) |
| `tests/` | the Playwright tests and `check-launch.js` |

## Tests

The tests are the only part that needs npm.

```bash
npm install                        # installs @playwright/test (the version pinned in package.json) into node_modules/
npx playwright install chromium    # downloads the Chromium build that this Playwright version drives
npm test                           # runs `playwright test`: every tests/*.spec.js
npm run check                      # runs `node tests/check-launch.js`
xvfb-run -a npm run check          # the same with a display, so window mode uses a real --app window
```

`npm test` runs 467 tests of the page (rendering, sanitizing, File menu and Open dialog, tabs, Recently Viewed,
keys, the right-click menu, the side pane, the theme). Each test loads the page from launch's own `serve()` and answers its calls with the real
`api.js`, in a temporary folder of its own (see `tests/helpers.js`). `npm run check` drives the real modes end to end
in throwaway profiles and folders: window mode through `chrome-app.js`, `launch` as a native messaging host
(including a 1.6 MB file in pieces), the extension in Chromium with `web+mdview:` links on a local page, and
`--install-url-handler` / `--uninstall-url-handler` in a throwaway `HOME`. `xvfb-run` is in Kubuntu's `xvfb` package
([xvfb-run(1)](https://manpages.ubuntu.com/manpages/noble/man1/xvfb-run.1.html)); `-a` picks a free display number.

## What has and has not been tested

Tested in a Linux container (Chrome for Testing 158 and Playwright's Chromium, headless and under Xvfb): everything
in the two suites above, a real `./launch a.md b.md` followed by a second `./launch` handing over to it and the
process exiting when Chrome went away, and the viewer framed by an extension with the workbench's pinned ID.

Not tested yet on a real Kubuntu desktop: Dolphin's *Open With* entry, `xdg-open` with the installed handler, and
the extension in an everyday (non-testing) Chrome.

## Known limitations

- Only Markdown files open from links in a document; a link to a program, a folder or a PDF is marked and not followed.
- Remote `http(s)` images are loaded if a document references them, including through a `style` attribute in raw HTML.
- The file is not watched; use **File → Reload** after editing.
- Chrome's own *Reload* (in its ⋮ menu) cannot be intercepted. In a tab it shows the file again (the address says
  which); in a window, too, since launch puts the files in the address.

## Vendored libraries

| Library | Version | Licence |
|---------|---------|---------|
| [marked](https://github.com/markedjs/marked) | 18.2.0 | MIT |
| [DOMPurify](https://github.com/cure53/DOMPurify) | 3.4.17 | MPL-2.0 OR Apache-2.0 |
| [highlight.js](https://github.com/highlightjs/highlight.js) | 11.12.0 | BSD-3-Clause |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 0.19.1 | MIT |
| [Mermaid](https://github.com/mermaid-js/mermaid) | 12.3.0 | MIT |

Each library's licence file is next to it in `app/vendor/`.

## License

MIT, see [LICENSE](LICENSE).

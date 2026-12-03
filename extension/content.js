// markdown-viewer extension: content script on the pages listed under
// "content_scripts" in manifest.json (your local pages).
//
// A click on <a href="web+mdview:..."> is taken over here, so the link works
// on these pages even if Chrome was never told that the extension handles
// web+mdview: (setup.html), and handed to the background worker, which opens
// the file as a viewer tab (or, with ?window in the link, in a separate
// window). Chrome then never sees the link, so it does not ask
// "Open xdg-open?". Ctrl/Shift/middle clicks are taken over too.
function onClick(e) {
  if (e.defaultPrevented || (e.button !== 0 && e.button !== 1)) return;
  const a = e.target instanceof Element && e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (!/^web\+mdview:/i.test(href)) return;
  e.preventDefault();
  e.stopPropagation();
  chrome.runtime.sendMessage({ link: href });
}
document.addEventListener('click', onClick, true);
document.addEventListener('auxclick', onClick, true);

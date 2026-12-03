// Registers this extension's app page as the handler for web+mdview: links
// (navigator.registerProtocolHandler:
// https://html.spec.whatwg.org/multipage/system-state.html#custom-handlers).
// Chrome asks the user to allow it.
document.getElementById('register').addEventListener('click', () => {
  const status = document.getElementById('status');
  try {
    navigator.registerProtocolHandler('web+mdview', chrome.runtime.getURL('app/index.html') + '?link=%s');
    status.textContent = 'Asked Chrome. If a prompt appeared by the address bar, allow it; then try a web+mdview: link.';
  } catch (e) {
    status.textContent = 'Chrome refused: ' + e.message;
  }
});

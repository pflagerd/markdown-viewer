'use strict';
// native-messaging.js — the host side of Chrome's native messaging, for a
// node program that an extension starts with chrome.runtime.connectNative().
// Reusable: knows nothing about any particular app; node built-ins only.
//
// Chrome starts the host with the extension's origin as its argument and
// talks over stdin/stdout: each message is a 32-bit length in native byte
// order followed by that many bytes of UTF-8 JSON. Messages to Chrome may be
// at most 1 MB. https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
//
//   const { isNativeHostLaunch, nativeHost } = require('./native-messaging');
//   if (isNativeHostLaunch()) {
//     const host = nativeHost({ onMessage: msg => ..., onClose: () => ... });
//     host.send({ any: 'json' });
//   }
// nativeHost() also sends console.log to stderr, since stdout belongs to the
// protocol (Chrome shows a host's stderr in its own log, if run from a terminal).

const MAX_TO_CHROME = 1024 * 1024;

// Was this process started by Chrome as a native messaging host?
function isNativeHostLaunch(argv = process.argv.slice(2)) {
  return typeof argv[0] === 'string' && argv[0].startsWith('chrome-extension://');
}

function nativeHost({ onMessage, onClose }) {
  console.log = (...a) => console.error(...a);
  let buf = Buffer.alloc(0);
  process.stdin.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);   // native order; x86-64 and arm64 are little-endian
      if (buf.length < 4 + len) break;
      const text = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);
      let msg;
      try { msg = JSON.parse(text); } catch { continue; }
      try { onMessage(msg); } catch (e) { console.error(e); }
    }
  });
  process.stdin.on('end', () => onClose && onClose());
  process.stdout.on('error', () => onClose && onClose());
  return {
    send(obj) {
      const body = Buffer.from(JSON.stringify(obj), 'utf8');
      if (body.length > MAX_TO_CHROME) throw new Error(`message of ${body.length} bytes is over Chrome's 1 MB limit`);
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length, 0);
      process.stdout.write(Buffer.concat([head, body]));
    },
  };
}

module.exports = { isNativeHostLaunch, nativeHost };

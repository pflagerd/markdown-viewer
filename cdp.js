'use strict';
// A minimal Chrome DevTools Protocol client over --remote-debugging-pipe.
//
// Chrome started with --remote-debugging-pipe reads protocol messages from
// file descriptor 3 and writes its own to file descriptor 4; each message is
// one JSON object followed by a NUL byte. No TCP port is opened.
// Protocol reference: https://chromedevtools.github.io/devtools-protocol/

const { EventEmitter } = require('events');

class CDP extends EventEmitter {
  // toChrome: writable stream (Chrome's fd 3); fromChrome: readable (fd 4)
  constructor(toChrome, fromChrome) {
    super();
    this._out = toChrome;
    this._nextId = 1;
    this._pending = new Map();
    let buf = Buffer.alloc(0);
    fromChrome.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      let nul;
      while ((nul = buf.indexOf(0)) !== -1) {
        const text = buf.subarray(0, nul).toString('utf8');
        buf = buf.subarray(nul + 1);
        if (text) this._dispatch(JSON.parse(text));
      }
    });
    // A pipe error means Chrome has gone; 'close' follows and handles it
    fromChrome.on('error', () => {});
    toChrome.on('error', () => {});
    fromChrome.on('close', () => {
      for (const { reject } of this._pending.values()) reject(new Error('Chrome closed the pipe'));
      this._pending.clear();
      this.emit('disconnected');
    });
  }

  _dispatch(msg) {
    if (msg.id !== undefined) {
      const p = this._pending.get(msg.id);
      if (!p) return;
      this._pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    } else {
      // Events: emitted as (params, sessionId) under their method name
      this.emit(msg.method, msg.params, msg.sessionId);
    }
  }

  // Send a command; sessionId targets an attached page (flatten mode)
  send(method, params = {}, sessionId) {
    const id = this._nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject, method });
      this._out.write(JSON.stringify(msg) + '\0');
    });
  }
}

module.exports = { CDP };

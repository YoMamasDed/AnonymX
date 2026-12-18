/**
 * AnonymX Closed Terminal Sandbox.
 *
 * Gira dentro <iframe sandbox="allow-scripts"> (origin opaco `null`, senza allow-same-origin)
 * e con CSP HTTP+meta `connect-src 'none'; img-src 'none'; frame-src 'none'; worker-src 'none'`.
 *
 * Prima di eseguire qualsiasi codice utente:
 *  - rimuove/blocca tutte le API di rete, storage, popup, worker e navigazione;
 *  - limita l'output (max 200 righe / 16 KB) per prevenire memory DoS;
 *  - accetta una sola esecuzione per iframe, autenticata da un nonce monouso;
 *  - il genitore applica un timeout rigido distruggendo l'iframe in caso di loop infinito.
 */
(function () {
  'use strict';

  var MAX_LINES = 200;
  var MAX_CHARS = 16384;
  var MAX_CODE_CHARS = 16000;
  var executed = false;

  // Blocca esplicitamente ogni API di uscita/rete/storage oltre alla CSP e all'origin opaco.
  var blockedApis = [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'Worker',
    'SharedWorker',
    'ServiceWorker',
    'open',
    'alert',
    'confirm',
    'prompt',
    'print',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'caches',
    'BroadcastChannel',
    'RTCPeerConnection',
    'webkitRTCPeerConnection',
  ];

  for (var i = 0; i < blockedApis.length; i++) {
    try {
      Object.defineProperty(window, blockedApis[i], {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch (_) {
      // Alcune proprietà non configurabili sono già bloccate dall'origin opaco.
    }
  }

  try {
    if (navigator && 'sendBeacon' in navigator) {
      Object.defineProperty(navigator, 'sendBeacon', { value: undefined, writable: false, configurable: false });
    }
  } catch (_) {}

  function formatVal(v, depth) {
    if (depth > 3) return '[...]';
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    var t = typeof v;
    if (t === 'string') return v;
    if (t === 'number' || t === 'boolean' || t === 'bigint') return String(v);
    if (t === 'symbol') return String(v);
    if (t === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
    if (v instanceof Error) return (v.name || 'Error') + ': ' + (v.message || '');
    if (Array.isArray(v)) {
      if (v.length > 50) return '[Array(' + v.length + ')]';
      return '[' + v.map(function (x) { return formatVal(x, depth + 1); }).join(', ') + ']';
    }
    try {
      var json = JSON.stringify(v);
      if (typeof json === 'string') return json.length > 1000 ? json.slice(0, 1000) + '…' : json;
    } catch (_) {}
    return Object.prototype.toString.call(v);
  }

  window.addEventListener('message', function (ev) {
    if (executed) return;
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || typeof data !== 'object') return;
    var token = data.token;
    var code = data.code;
    if (typeof token !== 'string' || token.length < 16 || typeof code !== 'string') return;
    if (code.length > MAX_CODE_CHARS) {
      window.parent.postMessage({ token: token, ok: false, lines: [], error: 'Code exceeds maximum sandbox size.' }, '*');
      return;
    }
    executed = true;

    var lines = [];
    var totalChars = 0;
    var truncated = false;

    function push(level, args) {
      if (lines.length >= MAX_LINES || totalChars >= MAX_CHARS) {
        truncated = true;
        return;
      }
      var text = Array.prototype.map.call(args, function (a) { return formatVal(a, 0); }).join(' ');
      if (text.length > 1024) text = text.slice(0, 1024) + '…';
      totalChars += text.length;
      lines.push({ level: level, text: text });
    }

    var safeConsole = Object.freeze({
      log: function () { push('log', arguments); },
      info: function () { push('info', arguments); },
      warn: function () { push('warn', arguments); },
      error: function () { push('error', arguments); },
    });

    try {
      // Ombreggia esplicitamente window, self, globalThis, document, parent, top, frames, location
      // così il codice utente non vede riferimenti al DOM o al frame padre.
      var runner = new Function(
        'console',
        'window',
        'self',
        'globalThis',
        'document',
        'parent',
        'top',
        'frames',
        'location',
        'navigator',
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        '"use strict";\n' + code
      );
      var ret = runner(
        safeConsole,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined
      );
      var result = ret !== undefined ? formatVal(ret, 0) : null;
      if (truncated) lines.push({ level: 'warn', text: '[output truncated]' });
      window.parent.postMessage({ token: token, ok: true, lines: lines, result: result }, '*');
    } catch (err) {
      var msg = err && typeof err === 'object' && 'message' in err ? (err.name || 'Error') + ': ' + err.message : String(err);
      window.parent.postMessage({ token: token, ok: false, lines: lines, error: msg }, '*');
    }
  });

  window.parent.postMessage({ ready: true }, '*');
})();

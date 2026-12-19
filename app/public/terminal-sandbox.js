(function () {
  'use strict';

  var MAX_LINES = 200;
  var MAX_CHARS = 16384;
  var MAX_CODE_CHARS = 48000;
  var MAX_DIAGNOSTICS = 40;
  var executed = false;
  var loadedScripts = {};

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
    } catch (_) {}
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

  function errorText(err) {
    if (err && typeof err === 'object' && 'message' in err) return (err.name || 'Error') + ': ' + err.message;
    return String(err);
  }

  function loadScript(url) {
    if (loadedScripts[url]) return loadedScripts[url];
    loadedScripts[url] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = url;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Impossibile caricare il compilatore nella sandbox.')); };
      document.head.appendChild(s);
    });
    return loadedScripts[url];
  }

  function basename(name) {
    var s = String(name);
    var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function compileTypeScript(code) {
    var ts = window.ts;
    var libs = window.__ANONYMX_TS_LIBS__ || {};
    if (!ts || typeof ts.createProgram !== 'function') throw new Error('Compilatore TypeScript non disponibile nella sandbox.');
    var MAIN = 'main.ts';
    var DEFAULT_LIB = 'lib.es2020.full.d.ts';

    function readLib(fileName) {
      var base = basename(fileName);
      if (base === MAIN) return code;
      return Object.prototype.hasOwnProperty.call(libs, base) ? libs[base] : undefined;
    }

    var options = {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      lib: [DEFAULT_LIB],
      strict: false,
      esModuleInterop: true,
      skipLibCheck: true,
      noEmit: false,
      types: [],
      newLine: ts.NewLineKind.LineFeed,
    };

    var host = {
      getSourceFile: function (fileName, languageVersion) {
        var text = readLib(fileName);
        if (text === undefined) return undefined;
        return ts.createSourceFile(basename(fileName), text, languageVersion, true);
      },
      writeFile: function () {},
      getDefaultLibFileName: function () { return DEFAULT_LIB; },
      getDefaultLibLocation: function () { return ''; },
      useCaseSensitiveFileNames: function () { return true; },
      getCanonicalFileName: function (f) { return f; },
      getCurrentDirectory: function () { return ''; },
      getNewLine: function () { return '\n'; },
      fileExists: function (f) { return readLib(f) !== undefined; },
      readFile: function (f) { return readLib(f); },
    };

    var program = ts.createProgram([DEFAULT_LIB, MAIN], options, host);
    var all = ts.getPreEmitDiagnostics(program);
    var errors = [];
    for (var k = 0; k < all.length && errors.length < MAX_DIAGNOSTICS; k++) {
      var d = all[k];
      if (d.category !== ts.DiagnosticCategory.Error) continue;
      var where = '';
      if (d.file && typeof d.start === 'number') {
        var pos = d.file.getLineAndCharacterOfPosition(d.start);
        where = basename(d.file.fileName) + ':' + (pos.line + 1) + ':' + (pos.character + 1) + ' ';
      }
      var codeId = d.code ? 'TS' + d.code + ' ' : '';
      errors.push({ text: where + codeId + ts.flattenDiagnosticMessageText(d.messageText, ' ') });
    }
    if (errors.length > 0) return { ok: false, errors: errors };

    var output = '';
    program.emit(program.getSourceFile(MAIN), function (fileName, text) {
      if (/\.js$/.test(fileName)) output += text;
    });
    if (!output) output = ts.transpileModule(code, { compilerOptions: options, fileName: MAIN }).outputText;
    return { ok: true, js: output };
  }

  function runJs(jsCode, extra) {
    var safeConsole = extra.console;
    var names = [
      'console', 'window', 'self', 'globalThis', 'document', 'parent', 'top', 'frames', 'location', 'navigator',
      'fetch', 'XMLHttpRequest', 'WebSocket', 'indexedDB', 'localStorage', 'sessionStorage', 'RTCPeerConnection',
    ];
    var values = [safeConsole, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined];
    for (var key in extra.globals) {
      if (!Object.prototype.hasOwnProperty.call(extra.globals, key)) continue;
      names.push(key);
      values.push(extra.globals[key]);
    }
    var runner;
    try {
      runner = Function.apply(null, names.concat(['"use strict";\n' + jsCode]));
    } catch (err) {
      return { phase: 'compile', error: errorText(err) };
    }
    try {
      var ret = runner.apply(undefined, values);
      return { phase: 'run', value: ret };
    } catch (err) {
      return { phase: 'run', error: errorText(err) };
    }
  }

  function execute(lang, code, payload) {
    var lines = [];
    var totalChars = 0;
    var truncated = false;

    function push(level, text) {
      if (lines.length >= MAX_LINES || totalChars >= MAX_CHARS) {
        truncated = true;
        return;
      }
      var s = String(text);
      if (s.length > 1024) s = s.slice(0, 1024) + '…';
      totalChars += s.length;
      lines.push({ level: level, text: s });
    }

    var safeConsole = Object.freeze({
      log: function () { push('log', Array.prototype.map.call(arguments, function (a) { return formatVal(a, 0); }).join(' ')); },
      info: function () { push('info', Array.prototype.map.call(arguments, function (a) { return formatVal(a, 0); }).join(' ')); },
      warn: function () { push('warn', Array.prototype.map.call(arguments, function (a) { return formatVal(a, 0); }).join(' ')); },
      error: function () { push('error', Array.prototype.map.call(arguments, function (a) { return formatVal(a, 0); }).join(' ')); },
    });

    function finish(ok, result, error, phase) {
      if (truncated) lines.push({ level: 'warn', text: '[output troncato]' });
      var msg = { token: payload.token, ok: ok, lines: lines, result: result, error: error };
      if (phase) msg.phase = phase;
      window.parent.postMessage(msg, '*');
    }

    if (lang === 'json') {
      try {
        var parsed = JSON.parse(code);
        var pretty = JSON.stringify(parsed, null, 2);
        if (pretty === undefined) pretty = 'null';
        push('info', 'JSON valido.');
        finish(true, pretty, null, 'compile');
      } catch (err) {
        finish(false, null, 'JSON non valido: ' + errorText(err), 'compile');
      }
      return;
    }

    if (lang === 'ts') {
      try {
        var compiled = compileTypeScript(code);
        if (!compiled.ok) {
          for (var e = 0; e < compiled.errors.length; e++) push('error', compiled.errors[e].text);
          finish(false, null, 'Compilazione TypeScript non riuscita: ' + compiled.errors.length + ' errori.', 'compile');
          return;
        }
        push('info', 'TypeScript compilato in JavaScript (' + compiled.js.length + ' caratteri).');
        var exportsObj = {};
        var moduleObj = { exports: exportsObj };
        var tsRun = runJs(compiled.js, {
          console: safeConsole,
          globals: {
            exports: exportsObj,
            module: moduleObj,
            require: function (name) { throw new Error('require("' + name + '") non è disponibile nella sandbox.'); },
          },
        });
        if (tsRun.phase === 'compile') {
          push('error', tsRun.error);
          finish(false, null, tsRun.error, 'compile');
          return;
        }
        if (tsRun.error) {
          finish(false, null, tsRun.error, 'run');
          return;
        }
        var tsResult = tsRun.value !== undefined ? formatVal(tsRun.value, 0) : null;
        finish(true, tsResult, null, 'run');
      } catch (err) {
        finish(false, null, errorText(err), 'compile');
      }
      return;
    }

    var jsRun = runJs(code, { console: safeConsole, globals: {} });
    if (jsRun.phase === 'compile') {
      finish(false, null, jsRun.error, 'compile');
      return;
    }
    if (jsRun.error) {
      finish(false, null, jsRun.error, 'run');
      return;
    }
    finish(true, jsRun.value !== undefined ? formatVal(jsRun.value, 0) : null, null, 'run');
  }

  window.addEventListener('message', function (ev) {
    if (executed) return;
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || typeof data !== 'object') return;
    var token = data.token;
    var code = data.code;
    var lang = typeof data.lang === 'string' ? data.lang : 'js';
    if (typeof token !== 'string' || token.length < 16 || typeof code !== 'string') return;
    if (code.length > MAX_CODE_CHARS) {
      window.parent.postMessage({ token: token, ok: false, lines: [], result: null, error: 'Il codice supera la dimensione massima della sandbox.', phase: 'compile' }, '*');
      return;
    }
    executed = true;
    if (lang === 'ts') {
      var chain = Promise.resolve();
      if (typeof data.libsUrl === 'string' && data.libsUrl) chain = chain.then(function () { return loadScript(data.libsUrl); });
      if (typeof data.compilerUrl === 'string' && data.compilerUrl) chain = chain.then(function () { return loadScript(data.compilerUrl); });
      chain.then(
        function () { execute('ts', code, data); },
        function (err) {
          window.parent.postMessage({ token: token, ok: false, lines: [], result: null, error: errorText(err), phase: 'compile' }, '*');
        }
      );
      return;
    }
    execute(lang === 'json' ? 'json' : 'js', code, data);
  });

  window.parent.postMessage({ ready: true }, '*');
})();

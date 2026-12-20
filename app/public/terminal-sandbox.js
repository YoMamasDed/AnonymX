(function () {
  'use strict';

  var MAX_LINES = 200;
  var MAX_CHARS = 16384;
  var MAX_CODE_CHARS = 48000;
  var MAX_DIAGNOSTICS = 40;
  var executed = false;
  var loadedScripts = {};
  var activeToken = null;
  var inputWaiter = null;

  function requestInput(kind, prompt) {
    return new Promise(function (resolve) {
      inputWaiter = { resolve: resolve };
      var msg = { token: activeToken, inputRequest: kind };
      if (typeof prompt === 'string' && prompt) msg.inputPrompt = prompt.slice(0, 200);
      window.parent.postMessage(msg, '*');
    });
  }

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

  function CppError(index, message) {
    this.index = index;
    this.message = message;
    this.cpp = true;
  }

  function cppTokenize(src) {
    var out = [];
    var i = 0;
    var n = src.length;
    var ops3 = ['<<=', '>>='];
    var ops2 = ['<<', '>>', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '::', '->'];
    var escapes = { n: '\n', t: '\t', r: '\r', '0': '\0', '\\': '\\', '"': '"', "'": "'" };
    while (i < n) {
      var ch = src.charAt(i);
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === '/' && src.charAt(i + 1) === '/') {
        while (i < n && src.charAt(i) !== '\n') i++;
        continue;
      }
      if (ch === '/' && src.charAt(i + 1) === '*') {
        var end = src.indexOf('*/', i + 2);
        if (end < 0) throw new CppError(i, 'commento non chiuso');
        i = end + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        var j = i + 1;
        var val = '';
        while (j < n && src.charAt(j) !== ch) {
          var c = src.charAt(j);
          if (c === '\\') {
            var nx = src.charAt(j + 1);
            val += Object.prototype.hasOwnProperty.call(escapes, nx) ? escapes[nx] : nx;
            j += 2;
          } else {
            val += c;
            j++;
          }
        }
        if (j >= n) throw new CppError(i, 'stringa o carattere non chiuso');
        out.push({ t: ch === '"' ? 'str' : 'char', v: val, i: i });
        i = j + 1;
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src.charAt(i + 1)))) {
        var num = /^(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?([uUlLfF]*)/.exec(src.slice(i));
        out.push({ t: 'num', v: num[0], i: i });
        i += num[0].length;
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        var idm = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
        out.push({ t: 'id', v: idm[0], i: i });
        i += idm[0].length;
        continue;
      }
      var three = src.substr(i, 3);
      if (ops3.indexOf(three) >= 0) {
        out.push({ t: 'op', v: three, i: i });
        i += 3;
        continue;
      }
      var two = src.substr(i, 2);
      if (ops2.indexOf(two) >= 0) {
        out.push({ t: 'op', v: two, i: i });
        i += 2;
        continue;
      }
      if ('{}()[];,.<>+-*/%=!&|^~?:'.indexOf(ch) >= 0) {
        out.push({ t: 'op', v: ch, i: i });
        i++;
        continue;
      }
      throw new CppError(i, "carattere non riconosciuto '" + ch + "'");
    }
    out.push({ t: 'eof', v: '', i: n });
    return out;
  }

  var CPP_TYPE_WORDS = [
    'int', 'long', 'short', 'char', 'bool', 'float', 'double', 'void', 'unsigned', 'signed', 'size_t',
    'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'uint',
    'string', 'auto',
  ];
  var CPP_SKIP_WORDS = ['const', 'static', 'volatile', 'register', 'inline', 'mutable', 'constexpr'];

  function cppCompile(src) {
    var lines = String(src).split(/\r?\n/);
    for (var li = 0; li < lines.length; li++) {
      if (/^\s*#/.test(lines[li])) lines[li] = lines[li].replace(/\S/g, ' ');
    }
    var source = lines.join('\n');
    try {
      return cppCompileSource(source);
    } catch (err) {
      if (err && err.cpp && typeof err.where !== 'string') err.where = cppErrorText(err, source);
      throw err;
    }
  }

  function cppCompileSource(source) {
    var toks = cppTokenize(source);
    var p = 0;
    var types = {};
    var cur = toks[0];

    function advance() {
      cur = toks[++p] || toks[toks.length - 1];
    }
    function peek(k) {
      return toks[Math.min(p + k, toks.length - 1)];
    }
    function is(v) {
      return cur.v === v && cur.t !== 'eof';
    }
    function eat(v) {
      if (is(v)) {
        advance();
        return true;
      }
      return false;
    }
    function expect(v) {
      if (!eat(v)) fail("atteso '" + v + "' ma trovato " + (cur.t === 'eof' ? 'fine del codice' : "'" + cur.v + "'"));
    }
    function fail(msg, tok) {
      throw new CppError((tok || cur).i, msg);
    }
    function isTypeStart() {
      if (cur.t !== 'id') return false;
      if (CPP_TYPE_WORDS.indexOf(cur.v) >= 0 || CPP_SKIP_WORDS.indexOf(cur.v) >= 0) return true;
      return cur.v === 'std' && peek(1).v === '::' && peek(2).t === 'id' && CPP_TYPE_WORDS.indexOf(peek(2).v) >= 0;
    }
    function kindOf(typeName) {
      if (typeName === 'string') return 'string';
      if (typeName === 'double' || typeName === 'float') return 'num';
      if (typeName === 'bool') return 'bool';
      if (typeName === 'char') return 'char';
      if (typeName === 'void') return 'void';
      if (typeName === 'auto') return 'any';
      return 'int';
    }
    function defaultFor(kind) {
      if (kind === 'string' || kind === 'char') return "''";
      if (kind === 'bool') return 'false';
      if (kind === 'int' || kind === 'num') return '0';
      return 'undefined';
    }
    function parseType() {
      var kind = 'int';
      for (;;) {
        if (is('std') && peek(1).v === '::') {
          advance();
          advance();
          continue;
        }
        if (cur.t === 'id' && CPP_SKIP_WORDS.indexOf(cur.v) >= 0) {
          advance();
          continue;
        }
        if (cur.t === 'id' && CPP_TYPE_WORDS.indexOf(cur.v) >= 0) {
          kind = kindOf(cur.v);
          advance();
          while (is('*') || is('&')) advance();
          return kind;
        }
        fail("tipo non supportato '" + cur.v + "'");
      }
    }
    function streamKeywordHere() {
      if (cur.t === 'id' && cur.v === 'std' && peek(1).v === '::' && peek(2).t === 'id' && ['cout', 'cin', 'cerr'].indexOf(peek(2).v) >= 0) {
        return peek(2).v;
      }
      if (cur.t === 'id' && ['cout', 'cin', 'cerr'].indexOf(cur.v) >= 0) return cur.v;
      return null;
    }
    function skipStream() {
      if (is('std') && peek(1).v === '::') advance();
      advance();
    }
    function emitCall(name, args) {
      var builtins = {
        to_string: function (a) { return 'String(' + a[0] + ')'; },
        stoi: function (a) { return 'parseInt(' + a[0] + ', 10)'; },
        stod: function (a) { return 'parseFloat(' + a[0] + ')'; },
        stof: function (a) { return 'parseFloat(' + a[0] + ')'; },
        abs: function (a) { return 'Math.abs(' + a[0] + ')'; },
        sqrt: function (a) { return 'Math.sqrt(' + a[0] + ')'; },
        pow: function (a) { return 'Math.pow(' + a[0] + ', ' + a[1] + ')'; },
        min: function (a) { return 'Math.min(' + a.join(', ') + ')'; },
        max: function (a) { return 'Math.max(' + a.join(', ') + ')'; },
        floor: function (a) { return 'Math.floor(' + a[0] + ')'; },
        ceil: function (a) { return 'Math.ceil(' + a[0] + ')'; },
        round: function (a) { return 'Math.round(' + a[0] + ')'; },
      };
      if (Object.prototype.hasOwnProperty.call(builtins, name)) return builtins[name](args);
      return 'await ' + name + '(' + args.join(', ') + ')';
    }
    function emitMethod(obj, m, args) {
      switch (m) {
        case 'size':
        case 'length':
          return '(' + obj + ').length';
        case 'substr':
          return '(' + obj + ').substr(' + args.join(', ') + ')';
        case 'at':
          return '(' + obj + ')[' + (args[0] || '0') + ']';
        case 'empty':
          return '((' + obj + ').length === 0)';
        case 'push_back':
        case 'append':
          return '(' + obj + ' += ' + (args[0] || "''") + ')';
        case 'pop_back':
          return '(' + obj + ' = (' + obj + ').slice(0, -1))';
        case 'clear':
          return '(' + obj + " = '')";
        case 'find':
          return '(' + obj + ').indexOf(' + args.join(', ') + ')';
        case 'c_str':
          return obj;
        case 'front':
          return '(' + obj + ')[0]';
        case 'back':
          return '(' + obj + ').slice(-1)[0]';
        default:
          fail('metodo .' + m + '() non supportato nella sandbox C++');
      }
    }
    function parseArgs() {
      var args = [];
      if (!is(')')) {
        for (;;) {
          args.push(parseAssign());
          if (eat(',')) continue;
          break;
        }
      }
      return args;
    }
    function parsePrimary() {
      var tok = cur;
      if (tok.t === 'num') {
        advance();
        return tok.v.replace(/[uUlLfF]+$/, '');
      }
      if (tok.t === 'str' || tok.t === 'char') {
        advance();
        return JSON.stringify(tok.v);
      }
      if (tok.t === 'op' && tok.v === '(') {
        advance();
        var e = parseExpr();
        expect(')');
        return '(' + e + ')';
      }
      if (tok.t === 'id') {
        if (tok.v === 'std' && peek(1).v === '::') {
          advance();
          advance();
          tok = cur;
        }
        if (tok.t === 'id') {
          var v = tok.v;
          if (v === 'true' || v === 'false') {
            advance();
            return v;
          }
          if (v === 'endl') {
            advance();
            return '"\\n"';
          }
          if (v === 'NULL' || v === 'nullptr') {
            advance();
            return 'null';
          }
          if (v === 'npos') {
            advance();
            return '-1';
          }
          if (v === 'string' && peek(1).v === '::') {
            advance();
            advance();
            return parsePrimary();
          }
          if (peek(1).v === '(') {
            advance();
            advance();
            var args = parseArgs();
            expect(')');
            return emitCall(v, args);
          }
          advance();
          return v;
        }
      }
      fail('espressione non valida' + (tok.t === 'eof' ? ' (codice incompleto)' : " vicino a '" + tok.v + "'"));
    }
    function parsePostfix() {
      var e = parsePrimary();
      for (;;) {
        if (is('[')) {
          advance();
          var idx = parseExpr();
          expect(']');
          e = e + '[' + idx + ']';
          continue;
        }
        if (is('.')) {
          advance();
          if (cur.t !== 'id') fail('nome del campo o metodo atteso');
          var m = cur.v;
          advance();
          if (is('(')) {
            advance();
            var args = parseArgs();
            expect(')');
            e = emitMethod(e, m, args);
          } else {
            e = e + '.' + m;
          }
          continue;
        }
        if (is('++') || is('--')) {
          e = e + cur.v;
          advance();
          continue;
        }
        break;
      }
      return e;
    }
    function parseUnary() {
      if (cur.t === 'op' && (cur.v === '!' || cur.v === '-' || cur.v === '+' || cur.v === '~')) {
        var op = cur.v;
        advance();
        var inner = parseUnary();
        return op === '~' ? '(~' + inner + ')' : op + inner;
      }
      if (cur.t === 'op' && (cur.v === '++' || cur.v === '--')) {
        var inc = cur.v;
        advance();
        return inc + parseUnary();
      }
      if (cur.t === 'op' && (cur.v === '*' || cur.v === '&')) {
        advance();
        return parseUnary();
      }
      return parsePostfix();
    }
    function parseMul() {
      var left = parseUnary();
      while (cur.t === 'op' && (cur.v === '*' || cur.v === '/' || cur.v === '%')) {
        var op = cur.v;
        advance();
        left = '(' + left + ' ' + op + ' ' + parseUnary() + ')';
      }
      return left;
    }
    function parseAdd() {
      var left = parseMul();
      while (cur.t === 'op' && (cur.v === '+' || cur.v === '-')) {
        var op = cur.v;
        advance();
        left = '(' + left + ' ' + op + ' ' + parseMul() + ')';
      }
      return left;
    }
    function parseRel() {
      var left = parseAdd();
      while (cur.t === 'op' && (cur.v === '<' || cur.v === '>' || cur.v === '<=' || cur.v === '>=')) {
        var op = cur.v;
        advance();
        left = '(' + left + ' ' + op + ' ' + parseAdd() + ')';
      }
      return left;
    }
    function parseEq() {
      var left = parseRel();
      while (cur.t === 'op' && (cur.v === '==' || cur.v === '!=')) {
        var op = cur.v;
        advance();
        left = '(' + left + ' ' + op + ' ' + parseRel() + ')';
      }
      return left;
    }
    function parseAnd() {
      var left = parseEq();
      while (cur.t === 'op' && cur.v === '&&') {
        advance();
        left = '(' + left + ' && ' + parseEq() + ')';
      }
      return left;
    }
    function parseOr() {
      var left = parseAnd();
      while (cur.t === 'op' && cur.v === '||') {
        advance();
        left = '(' + left + ' || ' + parseAnd() + ')';
      }
      return left;
    }
    function parseTernary() {
      var c = parseOr();
      if (eat('?')) {
        var a = parseExpr();
        expect(':');
        var b = parseAssign();
        return '(' + c + ' ? ' + a + ' : ' + b + ')';
      }
      return c;
    }
    function parseAssign() {
      var left = parseTernary();
      if (cur.t === 'op' && ['=', '+=', '-=', '*=', '/=', '%='].indexOf(cur.v) >= 0) {
        var op = cur.v;
        advance();
        return left + ' ' + op + ' ' + parseAssign();
      }
      return left;
    }
    function parseExpr() {
      return parseAssign();
    }
    function parseDecl() {
      var kind = parseType();
      var parts = [];
      for (;;) {
        if (cur.t !== 'id') fail('nome della variabile atteso');
        var name = cur.v;
        advance();
        types[name] = kind;
        if (is('[')) {
          advance();
          var size = is(']') ? '0' : parseExpr();
          expect(']');
          parts.push(name + ' = new Array(' + size + ').fill(' + defaultFor(kind) + ')');
        } else if (eat('=')) {
          if (is('{')) fail('inizializzazione con graffe non supportata nella sandbox C++');
          parts.push(name + ' = ' + parseAssign());
        } else if (is('(')) {
          advance();
          var init = is(')') ? defaultFor(kind) : parseExpr();
          expect(')');
          parts.push(name + ' = ' + init);
        } else {
          parts.push(name + ' = ' + defaultFor(kind));
        }
        if (eat(',')) continue;
        break;
      }
      expect(';');
      return 'let ' + parts.join(', ') + ';';
    }
    function parsePrint(isErr) {
      skipStream();
      var parts = [];
      while (eat('<<')) parts.push(parseAdd());
      expect(';');
      return (isErr ? '__err' : '__out') + '(' + parts.join(', ') + ');';
    }
    function parseRead() {
      skipStream();
      var parts = [];
      while (eat('>>')) {
        if (cur.t !== 'id') fail('variabile attesa dopo >>');
        var name = cur.v;
        advance();
        var target = name;
        if (is('[')) {
          advance();
          var idx = parseExpr();
          expect(']');
          target = name + '[' + idx + ']';
        }
        if (is('(')) fail('cin su metodo non supportato nella sandbox C++');
        parts.push(target + ' = await __cin(' + JSON.stringify(types[name] || 'string') + ');');
      }
      expect(';');
      return parts.join('\n') || ';';
    }
    function parseFor() {
      advance();
      expect('(');
      var init = '';
      if (is(';')) {
        advance();
      } else if (isTypeStart()) {
        init = parseDecl();
      } else {
        init = parseExpr() + ';';
        expect(';');
      }
      var cond = '';
      if (!is(';')) cond = parseExpr();
      expect(';');
      var step = '';
      if (!is(')')) step = parseExpr();
      expect(')');
      var body = parseStatement();
      return 'for (' + init + ' ' + cond + '; ' + step + ') ' + body;
    }
    function parseBlock() {
      expect('{');
      var out = [];
      while (!is('}')) {
        if (cur.t === 'eof') fail("attesa '}'");
        var st = parseStatement();
        if (st) out.push(st);
      }
      expect('}');
      return '{\n' + out.join('\n') + '\n}';
    }
    function parseStatement() {
      if (is('{')) return parseBlock();
      if (is(';')) {
        advance();
        return '';
      }
      if (cur.t === 'id') {
        var w = cur.v;
        if (w === 'using' || w === 'typedef') {
          while (cur.t !== 'eof' && !is(';')) advance();
          expect(';');
          return '';
        }
        if (w === 'if') {
          advance();
          expect('(');
          var c = parseExpr();
          expect(')');
          var th = parseStatement();
          var el = '';
          if (eat('else')) el = ' else ' + parseStatement();
          return 'if (' + c + ') ' + th + el;
        }
        if (w === 'while') {
          advance();
          expect('(');
          var wc = parseExpr();
          expect(')');
          return 'while (' + wc + ') ' + parseStatement();
        }
        if (w === 'do') {
          advance();
          var dbody = parseStatement();
          expect('while');
          expect('(');
          var dc = parseExpr();
          expect(')');
          expect(';');
          return 'do ' + dbody + ' while (' + dc + ');';
        }
        if (w === 'for') return parseFor();
        if (w === 'break') {
          advance();
          expect(';');
          return 'break;';
        }
        if (w === 'continue') {
          advance();
          expect(';');
          return 'continue;';
        }
        if (w === 'return') {
          advance();
          if (eat(';')) return 'return;';
          var rv = parseExpr();
          expect(';');
          return 'return ' + rv + ';';
        }
        if (w === 'getline') {
          advance();
          expect('(');
          if (is('std')) advance();
          if (is('::')) advance();
          if (!is('cin')) fail('getline supporta solo cin');
          advance();
          expect(',');
          if (cur.t !== 'id') fail('variabile attesa in getline');
          var gname = cur.v;
          advance();
          if (eat(',')) parseExpr();
          expect(')');
          expect(';');
          types[gname] = types[gname] || 'string';
          return gname + ' = await __cin("line");';
        }
        if (['switch', 'case', 'default', 'goto', 'try', 'throw', 'struct', 'class', 'template', 'enum', 'namespace', 'delete', 'new'].indexOf(w) >= 0) {
          fail("'" + w + "' non è supportato nella sandbox C++");
        }
      }
      var sk = streamKeywordHere();
      if (sk === 'cout' || sk === 'cerr') return parsePrint(sk === 'cerr');
      if (sk === 'cin') return parseRead();
      if (isTypeStart()) return parseDecl();
      var e = parseExpr();
      expect(';');
      return e + ';';
    }

    var globals = [];
    var funcs = [];
    var hasMain = false;
    while (cur.t !== 'eof') {
      if (is(';')) {
        advance();
        continue;
      }
      if (is('using') || is('typedef')) {
        while (cur.t !== 'eof' && !is(';')) advance();
        expect(';');
        continue;
      }
      var startPos = p;
      var retKind = parseType();
      if (cur.t !== 'id') fail('nome della funzione o variabile atteso');
      var nameTok = cur;
      advance();
      if (is('(')) {
        advance();
        var params = [];
        if (!is(')')) {
          if (cur.t === 'id' && cur.v === 'void' && peek(1).v === ')') {
            advance();
          } else {
            for (;;) {
              var pk = parseType();
              var pname = null;
              if (cur.t === 'id') {
                pname = cur.v;
                advance();
              }
              if (is('[')) {
                advance();
                if (!is(']')) parseExpr();
                expect(']');
              }
              if (!pname) pname = '_p' + params.length;
              params.push(pname);
              types[pname] = pk;
              if (eat(',')) continue;
              break;
            }
          }
        }
        expect(')');
        if (is('const')) advance();
        if (eat(';')) continue;
        if (!is('{')) fail("'{' atteso dopo l'intestazione della funzione");
        var fbody = parseBlock();
        if (nameTok.v === 'main') hasMain = true;
        funcs.push((retKind === 'void' ? 'async function ' : 'async function ') + nameTok.v + '(' + params.join(', ') + ') ' + fbody);
      } else {
        p = startPos;
        cur = toks[p];
        globals.push(parseDecl());
      }
    }
    if (!hasMain) throw new CppError(source.length, 'manca la funzione main()');
    var js = 'return (async function () {\n' + globals.join('\n') + '\n' + funcs.join('\n') + '\nawait main();\n})();';
    return { js: js };
  }

  function cppErrorText(err, source) {
    var line = 1;
    var col = 1;
    var idx = typeof err.index === 'number' ? err.index : 0;
    for (var i = 0; i < idx && i < source.length; i++) {
      if (source.charAt(i) === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
    }
    return 'main.cpp:' + line + ':' + col + ' errore: ' + err.message;
  }

  function runLangSandbox(ext, lang, code, payload, push, progress, finish) {
    var stdinText = typeof payload.stdin === 'string' ? payload.stdin : '';
    function pushLine(level, text) {
      var lvl = level === 'info' || level === 'warn' || level === 'error' ? level : 'log';
      push(lvl, typeof text === 'string' ? text : String(text));
    }
    function askInput(kind, prompt) {
      progress();
      return requestInput(kind === 'token' || kind === 'prompt' ? kind : 'line', typeof prompt === 'string' ? prompt : '');
    }
    var started;
    try {
      started = ext.runLang(lang, code, { push: pushLine, input: askInput, stdin: stdinText });
    } catch (err) {
      finish(false, null, errorText(err), 'run');
      return;
    }
    Promise.resolve(started).then(
      function (res) {
        var r = res && typeof res === 'object' ? res : {};
        finish(r.ok === true, r.result === undefined ? null : r.result, r.error ? String(r.error) : null, r.phase === 'compile' ? 'compile' : 'run');
      },
      function (err) {
        finish(false, null, errorText(err), 'run');
      }
    );
  }

  function execute(lang, code, payload) {
    var lines = [];
    var totalChars = 0;
    var truncated = false;
    activeToken = payload.token;

    function progress() {
      window.parent.postMessage({ token: payload.token, progress: true, lines: lines.slice() }, '*');
    }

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

    if (lang === 'cpp') {
      var compiled = null;
      try {
        compiled = cppCompile(code);
      } catch (err) {
        var cppMsg = err && err.where ? err.where : errorText(err);
        push('error', cppMsg);
        finish(false, null, 'Compilazione C++ non riuscita.', 'compile');
        return;
      }
      push('info', 'C++ compilato in JavaScript (' + compiled.js.length + ' caratteri).');
      var cppOut = '';
      var cppAppend = function (s) {
        cppOut += s;
        var nl;
        while ((nl = cppOut.indexOf('\n')) >= 0) {
          push('log', cppOut.slice(0, nl));
          cppOut = cppOut.slice(nl + 1);
        }
      };
      var cppFlush = function () {
        if (cppOut.length > 0) {
          push('log', cppOut);
          cppOut = '';
        }
      };
      var cppOutFn = function () {
        for (var a = 0; a < arguments.length; a++) {
          var v = arguments[a];
          cppAppend(typeof v === 'boolean' ? (v ? '1' : '0') : v === undefined || v === null ? '' : String(v));
        }
      };
      var cppErrFn = function () {
        for (var a = 0; a < arguments.length; a++) {
          var v = arguments[a];
          var text = typeof v === 'boolean' ? (v ? '1' : '0') : v === undefined || v === null ? '' : String(v);
          var parts = text.split('\n');
          for (var b = 0; b < parts.length; b++) if (parts[b].length > 0) push('error', parts[b]);
        }
      };
      var stdinText = typeof payload.stdin === 'string' ? payload.stdin.slice(0, 4000) : '';
      var cppTokens = stdinText.split(/\s+/).filter(function (t) { return t.length > 0; });
      var cppLines = stdinText.length > 0 ? stdinText.split(/\r?\n/) : [];
      if (cppLines.length > 1 && cppLines[cppLines.length - 1] === '') cppLines.pop();
      var cppParse = function (raw, kind) {
        if (kind === 'int' || kind === 'char') {
          var iv = parseInt(raw, 10);
          return isNaN(iv) ? 0 : iv;
        }
        if (kind === 'num') {
          var fv = parseFloat(raw);
          return isNaN(fv) ? 0 : fv;
        }
        if (kind === 'bool') return raw === '1' || raw === 'true';
        return raw;
      };
      var cppInFn = async function (kind) {
        if (kind === 'line') {
          if (cppLines.length > 0) return cppLines.shift();
          cppFlush();
          progress();
          var line = await requestInput('line');
          if (line === null || line === undefined) {
            throw new Error('Input esaurito: il programma chiede un\'altra riga con getline. Esegui di nuovo il programma e inseriscila quando te la chiede.');
          }
          return String(line);
        }
        var raw = null;
        if (cppTokens.length > 0) raw = cppTokens.shift();
        while (raw === null) {
          cppFlush();
          progress();
          var typed = await requestInput('token');
          if (typed === null || typed === undefined) {
            throw new Error('Input esaurito: il programma chiede altri valori con cin. Esegui di nuovo il programma e inseriscili quando te li chiede.');
          }
          var parts = String(typed).split(/\s+/).filter(function (t) { return t.length > 0; });
          if (parts.length === 0) continue;
          raw = parts.shift();
          for (var pi = parts.length - 1; pi >= 0; pi--) cppTokens.unshift(parts[pi]);
        }
        return cppParse(raw, kind);
      };
      var cppRun = runJs(compiled.js, {
        console: safeConsole,
        globals: { __out: cppOutFn, __err: cppErrFn, __cin: cppInFn },
      });
      if (cppRun.phase === 'compile') {
        push('error', cppRun.error);
        finish(false, null, cppRun.error, 'compile');
        return;
      }
      Promise.resolve(cppRun.value).then(
        function () {
          cppFlush();
          finish(true, null, null, 'run');
        },
        function (err) {
          cppFlush();
          var runMsg = err && typeof err.message === 'string' && err.message.indexOf('Input esaurito') === 0 ? err.message : errorText(err);
          finish(false, null, runMsg, 'run');
        }
      );
      return;
    }

    if (lang === 'py') {
      var Sk = window.Sk;
      if (!Sk || typeof Sk.configure !== 'function' || typeof Sk.importMainWithBody !== 'function') {
        finish(false, null, 'Interprete Python non disponibile nella sandbox.', 'compile');
        return;
      }
      var pyOut = '';
      var pyAppend = function (s) {
        pyOut += s;
        var nl;
        while ((nl = pyOut.indexOf('\n')) >= 0) {
          push('log', pyOut.slice(0, nl));
          pyOut = pyOut.slice(nl + 1);
        }
      };
      var pyFlush = function () {
        if (pyOut.length > 0) {
          push('log', pyOut);
          pyOut = '';
        }
      };
      var pyIsSyntax = function (err) {
        var name = err && typeof err === 'object' && typeof err.tp$name === 'string' ? err.tp$name : '';
        return name === 'SyntaxError' || name === 'IndentationError' || name === 'TabError';
      };
      var pyErrorText = function (err) {
        if (err && typeof err === 'object' && typeof err.tp$name === 'string') {
          var text = '';
          try {
            text = String(err);
          } catch (_) {
            text = '';
          }
          if (text && text.indexOf(err.tp$name) === 0) return text;
          var detail = '';
          try {
            if (err.args && err.args.v && err.args.v.length > 0) {
              detail = err.args.v.map(function (a) { return a && typeof a.v === 'string' ? a.v : String(a); }).join(', ');
            }
          } catch (_) {}
          return detail ? err.tp$name + ': ' + detail : err.tp$name;
        }
        return errorText(err);
      };
      try {
        Sk.configure({
          output: function (text) { pyAppend(String(text)); },
          read: function (x) {
            if (Sk.builtinFiles === undefined || !Sk.builtinFiles.files || Sk.builtinFiles.files[x] === undefined) {
              throw new Error("File not found: '" + x + "'");
            }
            return Sk.builtinFiles.files[x];
          },
          inputfun: function (prompt) {
            pyFlush();
            progress();
            return requestInput('prompt', typeof prompt === 'string' ? prompt : '').then(function (value) {
              if (value === null || value === undefined) {
                throw new Error('Input esaurito: il programma chiede un altro dato con input(). Esegui di nuovo il programma e inseriscilo quando te lo chiede.');
              }
              return value;
            });
          },
          inputfunTakesPrompt: true,
          __future__: Sk.python3,
        });
      } catch (err) {
        finish(false, null, errorText(err), 'compile');
        return;
      }
      Sk.misceval.asyncToPromise(function () {
        return Sk.importMainWithBody('<stdin>', false, code, true);
      }).then(
        function () {
          pyFlush();
          finish(true, null, null, 'run');
        },
        function (err) {
          pyFlush();
          finish(false, null, pyErrorText(err), pyIsSyntax(err) ? 'compile' : 'run');
        }
      );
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

    var extLangs = window.__ANONYMX_SANDBOX_LANGS__;
    if (extLangs && extLangs.hasLang(lang)) {
      runLangSandbox(extLangs, lang, code, payload, push, progress, finish);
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
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || typeof data !== 'object') return;
    if (executed) {
      if (inputWaiter && data.token === activeToken) {
        if (data.inputCancel === true) {
          var cancelled = inputWaiter;
          inputWaiter = null;
          cancelled.resolve(null);
        } else if (typeof data.inputValue === 'string') {
          var answered = inputWaiter;
          inputWaiter = null;
          answered.resolve(data.inputValue);
        }
      }
      return;
    }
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
    if (lang === 'py') {
      var pyChain = Promise.resolve();
      if (typeof data.pythonUrl === 'string' && data.pythonUrl) pyChain = pyChain.then(function () { return loadScript(data.pythonUrl); });
      if (typeof data.pythonStdlibUrl === 'string' && data.pythonStdlibUrl) pyChain = pyChain.then(function () { return loadScript(data.pythonStdlibUrl); });
      pyChain.then(
        function () {
          execute('py', code, data);
        },
        function (err) {
          window.parent.postMessage({ token: token, ok: false, lines: [], result: null, error: 'Impossibile caricare l\'interprete Python nella sandbox. ' + errorText(err), phase: 'compile' }, '*');
        }
      );
      return;
    }
    var extLangs = window.__ANONYMX_SANDBOX_LANGS__;
    if (extLangs && extLangs.hasLang(lang)) {
      var extChain = Promise.resolve();
      var canonical = extLangs.normalizeId(lang);
      if (canonical === 'lua' && !window.fengari && typeof data.luaUrl === 'string' && data.luaUrl) {
        extChain = extChain.then(function () { return loadScript(data.luaUrl); });
      }
      extChain.then(
        function () { execute(lang, code, data); },
        function (err) {
          window.parent.postMessage({ token: token, ok: false, lines: [], result: null, error: 'Impossibile caricare l\'interprete Lua nella sandbox. ' + errorText(err), phase: 'compile' }, '*');
        }
      );
      return;
    }
    execute(lang === 'json' || lang === 'cpp' ? lang : 'js', code, data);
  });

  window.parent.postMessage({ ready: true }, '*');
})();

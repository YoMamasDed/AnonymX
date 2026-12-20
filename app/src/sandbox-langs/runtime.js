import { LangError } from './clike.js';

export const MAX_RANGE = 1000000;

export function deepEq(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

export function deepClone(v) {
  if (Array.isArray(v)) return v.slice();
  if (v instanceof Map) return new Map(v);
  if (v instanceof Set) return new Set(v);
  if (v && typeof v === 'object') {
    if (v.__some === true || v.__ok === true || v.__err === true) return v;
    return Object.assign(Object.create(Object.getPrototypeOf(v)), v);
  }
  return v;
}

export function containsVal(x, v) {
  if (typeof x === 'string') return x.includes(String(v));
  if (Array.isArray(x)) return x.some((i) => deepEq(i, v));
  if (x instanceof Set) return x.has(v);
  if (x instanceof Map) return x.has(v);
  if (x && typeof x === 'object') return Object.prototype.hasOwnProperty.call(x, v);
  return false;
}

export function formatVal(v, depth = 0) {
  if (depth > 3) return '[...]';
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  const t = typeof v;
  if (t === 'string') return v;
  if (t === 'number' || t === 'boolean' || t === 'bigint') return String(v);
  if (t === 'symbol') return String(v);
  if (t === 'function') return '[Function ' + (v.name || 'anonymous') + ']';
  if (v instanceof Error) return (v.name || 'Error') + ': ' + (v.message || '');
  if (v.__some === true) return 'Some(' + formatVal(v.v, depth + 1) + ')';
  if (v.__ok === true) return 'Ok(' + formatVal(v.v, depth + 1) + ')';
  if (v.__err === true) return 'Err(' + formatVal(v.e, depth + 1) + ')';
  if (typeof v.__variant === 'string') return v.__variant + '(' + (v.v || []).map((x) => formatVal(x, depth + 1)).join(', ') + ')';
  if (Array.isArray(v)) {
    if (v.length > 50) return '[Array(' + v.length + ')]';
    return '[' + v.map((x) => formatVal(x, depth + 1)).join(', ') + ']';
  }
  if (v instanceof Map) return 'Map(' + v.size + ') {' + [...v.entries()].slice(0, 20).map(([k, x]) => formatVal(k, depth + 1) + ' => ' + formatVal(x, depth + 1)).join(', ') + '}';
  if (v instanceof Set) return 'Set(' + v.size + ') {' + [...v.values()].slice(0, 20).map((x) => formatVal(x, depth + 1)).join(', ') + '}';
  try {
    const json = JSON.stringify(v);
    if (typeof json === 'string') return json.length > 1000 ? json.slice(0, 1000) + '…' : json;
  } catch {
  }
  return Object.prototype.toString.call(v);
}

export function formatPrintf(fmt, args) {
  let out = '';
  let ai = 0;
  let i = 0;
  while (i < fmt.length) {
    const ch = fmt[i];
    if (ch !== '%') {
      out += ch;
      i++;
      continue;
    }
    if (fmt[i + 1] === '%') {
      out += '%';
      i += 2;
      continue;
    }
    const m = /^%(?:(\d+)\$)?([-+ #0]*)(\d+)?(?:\.(\d+))?(hh|h|ll|l|L|z|j|t)?([diouxXeEfgGscp%])/.exec(fmt.slice(i));
    if (!m) {
      out += ch;
      i++;
      continue;
    }
    i += m[0].length;
    const flags = m[2] || '';
    const width = m[3] ? parseInt(m[3], 10) : 0;
    const prec = m[4] !== undefined ? parseInt(m[4], 10) : null;
    const conv = m[6];
    const value = args[ai++];
    let s;
    if (conv === 'd' || conv === 'i' || conv === 'u') {
      const n = Number(value);
      s = String(Math.trunc(Number.isFinite(n) ? n : 0));
    } else if (conv === 'f' || conv === 'F' || conv === 'e' || conv === 'E' || conv === 'g' || conv === 'G') {
      const n = Number(value);
      const digits = prec === null ? 6 : prec;
      if (conv === 'f' || conv === 'F') s = (Number.isFinite(n) ? n : 0).toFixed(digits);
      else if (conv === 'e' || conv === 'E') s = (Number.isFinite(n) ? n : 0).toExponential(digits);
      else s = String(Number((Number.isFinite(n) ? n : 0).toPrecision(prec === null ? 6 : Math.max(1, prec))));
      if (conv === 'E' || conv === 'G') s = s.toUpperCase();
    } else if (conv === 'x' || conv === 'X' || conv === 'o') {
      const n = Math.trunc(Number(value) || 0);
      const u = n < 0 ? (n >>> 0) : n;
      s = conv === 'o' ? u.toString(8) : conv === 'X' ? u.toString(16).toUpperCase() : u.toString(16);
    } else if (conv === 'c') {
      s = typeof value === 'number' ? String.fromCharCode(value) : String(value).slice(0, 1);
    } else if (conv === 's') {
      s = value === null || value === undefined ? '(null)' : typeof value === 'boolean' ? (value ? 'true' : 'false') : formatVal(value);
      if (prec !== null) s = s.slice(0, prec);
    } else if (conv === 'p') {
      s = '[indirizzo]';
    } else s = String(value);
    if (width > s.length) {
      const pad = flags.includes('0') && !flags.includes('-') && conv !== 's' ? '0' : ' ';
      if (flags.includes('-')) s = s.padEnd(width, ' ');
      else if (pad === '0' && /^[-+]/.test(s)) s = s[0] + s.slice(1).padStart(width - 1, '0');
      else s = s.padStart(width, pad);
    }
    if (flags.includes('+') && /^[0-9]/.test(s) && (conv === 'd' || conv === 'i' || conv === 'f')) s = '+' + s;
    out += s;
  }
  return out;
}

class InputQueue {
  constructor(io, stdin, syncOnly) {
    this.io = io;
    this.syncOnly = syncOnly === true;
    this.lines = [];
    this.tokens = [];
    this.asked = 0;
    const raw = typeof stdin === 'string' ? stdin : '';
    if (raw.length > 0) {
      const ls = raw.split(/\r?\n/);
      if (ls.length > 1 && ls[ls.length - 1] === '') ls.pop();
      this.lines = ls;
      this.tokens = raw.split(/\s+/).filter((t) => t.length > 0);
    }
  }
  exhausted(kind) {
    const what = kind === 'line' ? 'una riga' : 'un dato';
    return new LangError(
      `Input esaurito: il programma chiede ${what} ma non ne è stato fornito. Inseriscilo nel campo Input ed esegui di nuovo il programma.`,
      'run',
      0,
    );
  }
  lineSync() {
    if (this.lines.length > 0) return this.lines.shift();
    throw this.exhausted('line');
  }
  tokenSync() {
    if (this.tokens.length === 0) throw this.exhausted('token');
    return this.tokens.shift();
  }
  async line(kind = 'line', prompt = '') {
    if (this.lines.length > 0) return this.lines.shift();
    if (this.syncOnly) throw this.exhausted('line');
    this.asked++;
    const v = await this.io.input(kind, prompt);
    if (v === null || v === undefined) throw this.exhausted('line');
    return String(v);
  }
  async token(kind = 'token', prompt = '') {
    while (this.tokens.length === 0) {
      if (this.syncOnly) throw this.exhausted('token');
      this.asked++;
      const typed = await this.io.input(kind, prompt);
      if (typed === null || typed === undefined) throw this.exhausted('token');
      const parts = String(typed).split(/\s+/).filter((t) => t.length > 0);
      for (let i = parts.length - 1; i >= 0; i--) this.tokens.unshift(parts[i]);
    }
    return this.tokens.shift();
  }
}

export function createRuntime(io, options = {}) {
  const input = new InputQueue(io, options.stdin, options.syncInput === true);
  const types = Object.create(null);
  let buf = '';
  const push = (level, text) => io.push(level, text);
  const write = (text) => {
    buf += text === null || text === undefined ? 'null' : String(text);
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      push('log', buf.slice(0, nl).replace(/\r$/, ''));
      buf = buf.slice(nl + 1);
    }
  };
  const writeln = (text = '') => write(String(text) + '\n');
  const flush = () => {
    if (buf.length > 0) {
      push('log', buf);
      buf = '';
    }
  };
  const safeConsole = Object.freeze({
    log: (...a) => writeln(a.map((x) => formatVal(x, 0)).join(' ')),
    info: (...a) => push('info', a.map((x) => formatVal(x, 0)).join(' ')),
    warn: (...a) => push('warn', a.map((x) => formatVal(x, 0)).join(' ')),
    error: (...a) => push('error', a.map((x) => formatVal(x, 0)).join(' ')),
  });
  const toInt = (v) => {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number') return Math.trunc(v);
    const s = String(v).trim();
    const n = Number(s);
    if (s === '' || Number.isNaN(n)) throw new Error(`impossibile convertire '${String(v)}' in un numero intero`);
    return Math.trunc(n);
  };
  const toFloat = (v) => {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number') return v;
    const s = String(v).trim().replace(',', '.');
    const n = Number(s);
    if (s === '' || Number.isNaN(n)) throw new Error(`impossibile convertire '${String(v)}' in un numero`);
    return n;
  };
  const globals = {
    console: safeConsole,
    __truthy: (v) => {
      if (v === null || v === undefined || v === false || v === 0 || v === '' || (typeof v === 'number' && Number.isNaN(v))) return false;
      return true;
    },
    __bool: (v) => (typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : v !== null && v !== undefined && v !== '' && v !== false),
    __idiv: (a, b) => {
      if (Number(b) === 0) throw new Error('tentativo di divisione per zero');
      return Math.trunc(Number(a) / Number(b));
    },
    __imod: (a, b) => {
      if (Number(b) === 0) throw new Error('tentativo di divisione per zero (resto)');
      return Number(a) % Number(b);
    },
    __mod: (a, b) => {
      const bb = Number(b);
      if (bb === 0) throw new Error('tentativo di divisione per zero (resto)');
      const r = ((Number(a) % bb) + bb) % bb;
      return r;
    },
    __concat: (a, b) => String(a) + String(b),
    __cmp: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
    __range: (a, b, incl) => {
      const start = Number(a);
      const end = Number(b);
      if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error('intervallo non valido');
      const out = [];
      const stop = incl ? end + 1 : end;
      if (stop - start > MAX_RANGE) throw new Error('intervallo troppo grande per la sandbox');
      for (let i = start; i < stop; i++) out.push(i);
      return out;
    },
    __iter: (x) => iterOf(x),
    __asTuple: (x) => (Array.isArray(x) ? x : x && typeof x === 'object' && x.__tuple ? x.v : [x]),
    __len: (x) => {
      if (x === null || x === undefined) return 0;
      if (typeof x === 'string' || Array.isArray(x)) return x.length;
      if (x instanceof Map || x instanceof Set) return x.size;
      if (typeof x === 'object') return Object.keys(x).length;
      return 0;
    },
    __mk: (name, obj) => {
      const C = types[name];
      if (typeof C === 'function') return Object.assign(Object.create(C.prototype), obj);
      return Object.assign({}, obj);
    },
    __jcall: (cls, self, name, args) => {
      if (cls && typeof cls[name] === 'function') return cls[name](...args);
      if (cls && cls.prototype && typeof cls.prototype[name] === 'function') return cls.prototype[name].apply(self, args);
      throw new Error(`${name} non è definito`);
    },
    __ctor: (name, args) => {
      const C = types[name];
      if (typeof C !== 'function') throw new Error(`tipo sconosciuto: ${name}`);
      if (C.__plain) return C(...args);
      return new C(...args);
    },
    __try: (v) => {
      if (v === null || v === undefined) throw new Error('valore assente (None) propagato con ?');
      if (v && typeof v === 'object') {
        if (v.__ok === true || v.__some === true) return v.v;
        if (v.__err === true) throw v.e instanceof Error ? v.e : new Error(formatVal(v.e));
      }
      return v;
    },
    __nn: (v) => {
      if (v === null || v === undefined) throw new Error('chiamato unwrap() su un valore assente (None)');
      if (v && typeof v === 'object') {
        if (v.__ok === true || v.__some === true) return v.v;
        if (v.__err === true) throw new Error('chiamato unwrap() su Err: ' + formatVal(v.e));
      }
      return v;
    },
    __toInt: toInt,
    __toFloat: toFloat,
    __toStr: (v) => {
      if (v && typeof v === 'object' && (v.__some === true || v.__ok === true)) return __toStr(v.v);
      if (typeof v === 'boolean') return v ? 'true' : 'false';
      if (v === null || v === undefined) return 'null';
      return String(v);
    },
    __abs: Math.abs,
    __sqrt: Math.sqrt,
    __floor: Math.floor,
    __ceil: Math.ceil,
    __round: (x, digits) => {
      const n = Number(x);
      if (digits === undefined) return Math.round(n);
      const f = 10 ** Number(digits);
      return Math.round(n * f) / f;
    },
    __pow: Math.pow,
    __max: (...a) => Math.max(...a),
    __min: (...a) => Math.min(...a),
    __readLine: async (prompt = '') => input.line(prompt ? 'prompt' : 'line', prompt),
    __readToken: async () => {
      const t = await input.token('token', '');
      return t;
    },
    __readInt: async () => toInt(await input.token('token', '')),
    __readFloat: async () => toFloat(await input.token('token', '')),
    __readLineSync: () => input.lineSync(),
    __readTokenSync: () => input.tokenSync(),
    __readIntSync: () => toInt(input.tokenSync()),
    __readFloatSync: () => toFloat(input.tokenSync()),
    __readCharSync: () => {
      const t = input.tokenSync();
      return typeof t === 'string' ? t.charCodeAt(0) : Number(t);
    },
    __now: () => Date.now(),
    __ref: (get, set) => ({ get, set }),
    __types: types,
    __clone: deepClone,
    __eq: deepEq,
    __contains: containsVal,
    __map: (x, f) => {
      if (x && typeof x === 'object' && x.__some === true) return { __some: true, v: f(x.__some === true ? x.v : null) };
      if (x === null || x === undefined) return null;
      return [...iterOf(x)].map(f);
    },
    __filter: (x, f) => [...iterOf(x)].filter(f),
    __sum: (x) => [...iterOf(x)].reduce((s, v) => s + Number(v), 0),
    __product: (x) => [...iterOf(x)].reduce((s, v) => s * Number(v), 1),
    __count: (x) => [...iterOf(x)].length,
    __rev: (x) => [...iterOf(x)].reverse(),
    __enumerate: (x) => [...iterOf(x)].map((v, i) => [i, v]),
    __take: (x, n) => [...iterOf(x)].slice(0, Number(n)),
    __skip: (x, n) => [...iterOf(x)].slice(Number(n)),
    __zip: (x, y) => [...iterOf(x)].map((v, i) => [v, [...iterOf(y)][i]]).filter((p) => p[1] !== undefined),
    __fold: (x, init, f) => [...iterOf(x)].reduce((acc, v) => f(acc, v), init),
    __any: (x, f) => [...iterOf(x)].some((v) => !!f(v)),
    __all: (x, f) => [...iterOf(x)].every((v) => !!f(v)),
    __find: (x, f) => {
      for (const v of iterOf(x)) if (f(v)) return { __some: true, v };
      return null;
    },
    __position: (x, f) => {
      const arr = [...iterOf(x)];
      const i = arr.findIndex((v) => f(v));
      return i < 0 ? null : i;
    },
    __sort: (arr, cmp) => {
      const a = Array.isArray(arr) ? arr : [...iterOf(arr)];
      a.sort(cmp || ((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
      return a;
    },
    __sortByKey: (arr, f) => {
      const a = Array.isArray(arr) ? arr : [...iterOf(arr)];
      a.sort((x, y) => {
        const kx = f(x);
        const ky = f(y);
        return kx < ky ? -1 : kx > ky ? 1 : 0;
      });
      return a;
    },
    __minIter: (x) => {
      const a = [...iterOf(x)];
      return a.length === 0 ? null : a.reduce((m, v) => (v < m ? v : m));
    },
    __maxIter: (x) => {
      const a = [...iterOf(x)];
      return a.length === 0 ? null : a.reduce((m, v) => (v > m ? v : m));
    },
    __join: (x, sep = '') => [...iterOf(x)].join(sep),
    __flatMap: (x, f) => [...iterOf(x)].flatMap((v) => f(v)),
  };
  function iterOf(x) {
    if (x === null || x === undefined) throw new Error('valore non iterabile');
    if (Array.isArray(x)) return x;
    if (typeof x === 'string') return Array.from(x);
    if (x instanceof Map) return [...x.entries()];
    if (x instanceof Set) return [...x.values()];
    if (typeof x[Symbol.iterator] === 'function') return [...x];
    if (typeof x === 'object' && typeof x.length === 'number') return Array.from(x);
    if (typeof x === 'object') return Object.entries(x);
    throw new Error('valore non iterabile');
  }
  const api = {
    write,
    writeln,
    flush,
    push,
    readLine: (prompt = '') => input.line(prompt ? 'prompt' : 'line', prompt),
    readToken: () => input.token('token', ''),
    readLineSync: () => input.lineSync(),
    readTokenSync: () => input.tokenSync(),
    formatPrintf: (fmt, args) => formatPrintf(String(fmt), args),
    formatVal,
    toInt,
    toFloat,
    iter: (x) => iterOf(x),
  };
  if (options.extraGlobals) {
    const extra = typeof options.extraGlobals === 'function' ? options.extraGlobals(api) : options.extraGlobals;
    Object.assign(globals, extra);
  }
  return {
    globals,
    types,
    input,
    write,
    writeln,
    flush,
    push,
    console: safeConsole,
    formatPrintf: (fmt, args) => formatPrintf(String(fmt), args),
  };
}

export async function executeJs(jsCode, rt) {
  const names = [
    'console', 'window', 'self', 'globalThis', 'document', 'parent', 'top', 'frames', 'location', 'navigator',
    'fetch', 'XMLHttpRequest', 'WebSocket', 'indexedDB', 'localStorage', 'sessionStorage', 'RTCPeerConnection',
  ];
  const values = [rt.console, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined];
  for (const key of Object.keys(rt.globals)) {
    const at = names.indexOf(key);
    if (at >= 0) values[at] = rt.globals[key];
    else {
      names.push(key);
      values.push(rt.globals[key]);
    }
  }
  let runner;
  try {
    runner = Function.apply(null, names.concat(['"use strict";\n' + jsCode]));
  } catch (err) {
    return { phase: 'compile', error: (err && err.name ? err.name + ': ' : '') + (err && err.message ? err.message : String(err)) };
  }
  try {
    const ret = runner.apply(undefined, values);
    const value = ret && typeof ret.then === 'function' ? await ret : ret;
    return { phase: 'run', value, error: null };
  } catch (err) {
    if (err && err.__exit === true) return { phase: 'run', value: undefined, error: null };
    const msg = err && typeof err.message === 'string' ? err.message : String(err);
    return { phase: 'run', value: undefined, error: msg };
  }
}

export async function runCompiledDialect(dialect, src, io) {
  const { Compiler } = await import('./compiler.js');
  const rt = createRuntime(io, { stdin: dialect.stdin || io.stdin || '', extraGlobals: dialect.runtimeGlobals, syncInput: dialect.asyncInput !== true });
  if (dialect.runtimeTypes) Object.assign(rt.types, dialect.runtimeTypes());
  for (const key of Object.keys(rt.types)) {
    if (/^[A-Za-z_$][\w$]*$/.test(key) && !(key in globalThis) && !(key in rt.globals)) rt.globals[key] = rt.types[key];
  }
  let compiled;
  try {
    compiled = new Compiler(dialect, src).compile();
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
  const wrapped = `return (async () => {\n${compiled.js}\n})();`;
  const res = await executeJs(wrapped, rt);
  rt.flush();
  if (res.phase === 'compile') return { ok: false, result: null, error: `Codice generato non valido: ${res.error}`, phase: 'compile' };
  if (res.error) return { ok: false, result: null, error: res.error, phase: 'run' };
  return { ok: true, result: null, error: null, phase: 'run', js: compiled.js };
}

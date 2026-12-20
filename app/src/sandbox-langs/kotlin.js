import { interpolate } from './interp.js';
import { parseClassDecl } from './cstyle.js';
import { tokenize } from './clike.js';

const KOTLIN_TYPES = new Set([
  'Int', 'Long', 'Short', 'Byte', 'Float', 'Double', 'Boolean', 'Char', 'String', 'Unit', 'Any', 'Nothing',
  'List', 'MutableList', 'Map', 'MutableMap', 'Set', 'MutableSet', 'Array', 'IntArray', 'DoubleArray', 'Pair', 'Triple',
  'Exception', 'RuntimeException', 'IllegalArgumentException', 'IllegalStateException', 'Number', 'Comparable', 'Iterable',
]);

function kstr(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return '[' + v.map(kstr).join(', ') + ']';
  if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => `${kstr(k)}=${kstr(x)}`).join(', ') + '}';
  if (v instanceof Set) return '[' + [...v.values()].map(kstr).join(', ') + ']';
  return String(v);
}

function kotlinGlobals(api) {
  const println = (a) => api.writeln(kstr(a));
  const helpers = {
    __k_println: (...a) => api.writeln(a.map(kstr).join(' ')),
    __k_print: (...a) => api.write(a.map(kstr).join(' ')),
    __kadd: (x, v) => {
      if (x instanceof Map) x.set(v[0], v[1]);
      else if (x instanceof Set) x.add(v);
      else x.push(v);
      return true;
    },
    __kremove: (x, v) => {
      if (x instanceof Map) return x.delete(v);
      if (x instanceof Set) return x.delete(v);
      if (Array.isArray(x)) {
        if (typeof v === 'number') return x.splice(v, 1)[0];
        const i = x.indexOf(v);
        if (i >= 0) return x.splice(i, 1)[0];
      }
      return null;
    },
    __kput: (x, k, v) => {
      if (x instanceof Map) {
        const old = x.has(k) ? x.get(k) : null;
        x.set(k, v);
        return old;
      }
      return (x[k] = v);
    },
    __kget: (x, k, def) => {
      if (x instanceof Map) return x.has(k) ? x.get(k) : def === undefined ? null : def;
      if (Array.isArray(x)) return k >= 0 && k < x.length ? x[k] : def === undefined ? null : def;
      if (typeof x === 'string') return k >= 0 && k < x.length ? x[k] : def === undefined ? null : def;
      return x[k] === undefined ? (def === undefined ? null : def) : x[k];
    },
    __kcontainsKey: (x, k) => (x instanceof Map ? x.has(k) : x instanceof Set ? x.has(k) : Array.isArray(x) ? x.includes(k) : k in Object(x)),
    __kcontains: (x, v) => {
      if (x instanceof Map) return x.has(v);
      if (x instanceof Set) return x.has(v);
      if (typeof x === 'string') return x.includes(String(v));
      if (Array.isArray(x)) return x.some((i) => i === v || (i && typeof i === 'object' && JSON.stringify(i) === JSON.stringify(v)));
      return false;
    },
    __kjoin: (x, sep, pre, post) => {
      const s = sep === undefined ? ', ' : String(sep);
      const body = __kiter(x).map(kstr).join(s);
      return (pre === undefined ? '' : String(pre)) + body + (post === undefined ? '' : String(post));
    },
    __kiter: (x) => iter(x),
    __krange: (a, b) => __range(a, b, true),
    __kuntil: (a, b) => __range(a, b, false),
    __kdownTo: (a, b) => {
      const out = [];
      for (let i = Number(a); i >= Number(b); i--) out.push(i);
      return out;
    },
    __klet: (x, fn) => fn(x),
    __kalso: (x, fn) => {
      fn(x);
      return x;
    },
    __kmap: (x, fn) => __kiter(x).map(fn),
    __kfilter: (x, fn) => __kiter(x).filter(fn),
    __concatList: (a, b) => (Array.isArray(a) ? a.concat(b) : typeof a === 'string' ? a + String(b) : a + b),
    __kformat: (fmt, args) => {
      let i = 0;
      return String(fmt).replace(/%([-+]?)(\d*)(?:\.(\d+))?([sdfxXeEoc%])/g, (m, sign, width, prec, conv) => {
        if (conv === '%') return '%';
        const v = args[i++];
        let s;
        if (conv === 'd') {
          s = String(Math.trunc(Number(v)));
          if (sign === '+' && Number(v) >= 0) s = '+' + s;
        } else if (conv === 'f') {
          s = Number(v).toFixed(prec === undefined ? 6 : Number(prec));
          if (sign === '+' && Number(v) >= 0) s = '+' + s;
        } else if (conv === 'x') s = (Number(v) >>> 0).toString(16);
        else if (conv === 'X') s = (Number(v) >>> 0).toString(16).toUpperCase();
        else if (conv === 'o') s = (Number(v) >>> 0).toString(8);
        else if (conv === 'e' || conv === 'E') s = Number(v).toExponential(prec === undefined ? 6 : Number(prec));
        else if (conv === 'c') s = String.fromCharCode(Number(v));
        else s = String(v);
        if (width) {
          const w = Number(width);
          if (s.length < w) s = sign === '-' ? s + ' '.repeat(w - s.length) : ' '.repeat(w - s.length) + s;
        }
        return s;
      });
    },
  };
  void println;
  return helpers;
  function entry(k, v) {
    const e = [k, v];
    e.key = k;
    e.value = v;
    return e;
  }
  function iter(x) {
    if (Array.isArray(x)) return x;
    if (typeof x === 'string') return Array.from(x);
    if (x instanceof Map) return [...x.entries()].map(([k, v]) => entry(k, v));
    if (x instanceof Set) return [...x.values()];
    if (x && typeof x === 'object') return Object.entries(x).map(([k, v]) => entry(k, v));
    return [];
  }
}

function kotlinTypes() {
  const list = (...a) => a;
  const mapOf = (...a) => {
    const m = new Map();
    if (a.length && a.every((x) => x && typeof x === 'object' && 'first' in x && 'second' in x)) {
      for (const p of a) m.set(p.first, p.second);
      return m;
    }
    for (let i = 0; i + 1 < a.length; i += 2) m.set(a[i], a[i + 1]);
    return m;
  };
  const setOf = (...a) => new Set(a);
  function Pair(first, second) {
    this.first = first;
    this.second = second;
    this.toString = () => `(${kstr(first)}, ${kstr(second)})`;
  }
  Pair.prototype.component1 = function () {
    return this.first;
  };
  Pair.prototype.component2 = function () {
    return this.second;
  };
  function Triple(first, second, third) {
    this.first = first;
    this.second = second;
    this.third = third;
    this.toString = () => `(${kstr(first)}, ${kstr(second)}, ${kstr(third)})`;
  }
  return {
    listOf: list,
    mutableListOf: list,
    arrayOf: list,
    intArrayOf: list,
    doubleArrayOf: list,
    setOf,
    mutableSetOf: setOf,
    hashSetOf: setOf,
    mapOf,
    mutableMapOf: mapOf,
    hashMapOf: mapOf,
    linkedMapOf: mapOf,
    emptyList: () => [],
    emptySet: () => new Set(),
    emptyMap: () => new Map(),
    Pair,
    Triple,
  };
}

const methods = {
  uppercase: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  lowercase: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  toUpperCase: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  toLowerCase: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  trim: (b) => ({ c: `String(${b.c}).trim()`, t: 'str' }),
  trimEnd: (b) => ({ c: `String(${b.c}).trimEnd()`, t: 'str' }),
  trimStart: (b) => ({ c: `String(${b.c}).trimStart()`, t: 'str' }),
  substring: (b, args) => ({ c: args[1] ? `String(${b.c}).slice(${args[0].c}, ${args[1].c})` : `String(${b.c}).slice(${args[0].c})`, t: 'str' }),
  startsWith: (b, args) => ({ c: `String(${b.c}).startsWith(${args[0].c})`, t: 'bool' }),
  endsWith: (b, args) => ({ c: `String(${b.c}).endsWith(${args[0].c})`, t: 'bool' }),
  contains: (b, args) => ({ c: `__kcontains(${b.c}, ${args[0].c})`, t: 'bool' }),
  containsKey: (b, args) => ({ c: `__kcontainsKey(${b.c}, ${args[0].c})`, t: 'bool' }),
  replace: (b, args) => ({ c: `String(${b.c}).split(${args[0].c}).join(${args[1].c})`, t: 'str' }),
  split: (b, args) => ({ c: `String(${b.c}).split(${args[0].c})`, t: 'any' }),
  toInt: (b, args) => ({ c: args[0] ? `parseInt(String(${b.c}).trim(), ${args[0].c})` : `((x) => { const n = parseInt(String(x).trim(), 10); if (Number.isNaN(n)) throw new Error("NumberFormatException: For input string: \\"" + x + "\\""); return n; })(${b.c})`, t: 'int' }),
  toIntOrNull: (b) => ({ c: `((x) => { const n = parseInt(String(x).trim(), 10); return Number.isNaN(n) ? null : n; })(${b.c})`, t: 'any' }),
  toDouble: (b) => ({ c: `((x) => { const n = Number(String(x).trim()); if (Number.isNaN(n)) throw new Error("NumberFormatException: For input string: \\"" + x + "\\""); return n; })(${b.c})`, t: 'float' }),
  toDoubleOrNull: (b) => ({ c: `((x) => { const n = Number(String(x).trim()); return Number.isNaN(n) ? null : n; })(${b.c})`, t: 'any' }),
  toFloat: (b) => ({ c: `Number(${b.c})`, t: 'float' }),
  toLong: (b) => ({ c: `Math.trunc(Number(${b.c}))`, t: 'int' }),
  toString: (b, args) => (args[0] ? ({ c: `Math.trunc(Number(${b.c})).toString(${args[0].c})`, t: 'str' }) : ({ c: `__toStr(${b.c})`, t: 'str' })),
  reversed: (b) => ({ c: `(Array.isArray(${b.c}) ? ${b.c}.slice().reverse() : Array.from(String(${b.c})).reverse().join(''))`, t: 'any' }),
  repeat: (b, args) => ({ c: `String(${b.c}).repeat(Math.max(0, ${args[0].c}))`, t: 'str' }),
  format: (b, args) => ({ c: `__kformat(${b.c}, [${args.map((a) => a.c).join(', ')}])`, t: 'str' }),
  padStart: (b, args) => ({ c: `String(${b.c}).padStart(${args[0].c}, ${args[1] ? args[1].c : "' '"})`, t: 'str' }),
  padEnd: (b, args) => ({ c: `String(${b.c}).padEnd(${args[0].c}, ${args[1] ? args[1].c : "' '"})`, t: 'str' }),
  indexOf: (b, args) => ({ c: `(typeof ${b.c} === 'string' ? String(${b.c}).indexOf(${args[0].c}) : __kiter(${b.c}).findIndex((__x) => __eq(__x, ${args[0].c})))`, t: 'int' }),
  lastIndexOf: (b, args) => ({ c: `String(${b.c}).lastIndexOf(${args[0].c})`, t: 'int' }),
  first: (b) => ({ c: `__kiter(${b.c})[0]`, t: 'any' }),
  last: (b) => ({ c: `((__a) => __a[__a.length - 1])(__kiter(${b.c}))`, t: 'any' }),
  firstOrNull: (b) => ({ c: `((__a) => __a.length ? __a[0] : null)(__kiter(${b.c}))`, t: 'any' }),
  lastOrNull: (b) => ({ c: `((__a) => __a.length ? __a[__a.length - 1] : null)(__kiter(${b.c}))`, t: 'any' }),
  drop: (b, args) => ({ c: `__kiter(${b.c}).slice(${args[0].c})`, t: 'any' }),
  take: (b, args) => ({ c: `__kiter(${b.c}).slice(0, ${args[0].c})`, t: 'any' }),
  isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  isNotEmpty: (b) => ({ c: `(__len(${b.c}) !== 0)`, t: 'bool' }),
  isBlank: (b) => ({ c: `(String(${b.c}).trim().length === 0)`, t: 'bool' }),
  sorted: (b) => ({ c: `__kiter(${b.c}).slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))`, t: 'any' }),
  sortedBy: (b, args) => ({ c: `__sortByKey(__kiter(${b.c}), ${args[0].c})`, t: 'any' }),
  sortedDescending: (b) => ({ c: `__kiter(${b.c}).slice().sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))`, t: 'any' }),
  sum: (b) => ({ c: `__sum(${b.c})`, t: 'any' }),
  sumOf: (b, args) => ({ c: `__kiter(${b.c}).reduce((__s, __v) => __s + Number(${args[0].c}(__v)), 0)`, t: 'any' }),
  average: (b) => ({ c: `((__a) => __a.length ? __a.reduce((s, v) => s + Number(v), 0) / __a.length : NaN)(__kiter(${b.c}))`, t: 'float' }),
  max: (b) => ({ c: `__maxIter(__kiter(${b.c}))`, t: 'any' }),
  min: (b) => ({ c: `__minIter(__kiter(${b.c}))`, t: 'any' }),
  maxOrNull: (b) => ({ c: `__maxIter(__kiter(${b.c}))`, t: 'any' }),
  minOrNull: (b) => ({ c: `__minIter(__kiter(${b.c}))`, t: 'any' }),
  maxOf: (b, args) => ({ c: `Math.max(...__kiter(${b.c}).map(${args[0].c}))`, t: 'any' }),
  minOf: (b, args) => ({ c: `Math.min(...__kiter(${b.c}).map(${args[0].c}))`, t: 'any' }),
  count: (b, args) => ({ c: args[0] ? `__kiter(${b.c}).filter(${args[0].c}).length` : `__kiter(${b.c}).length`, t: 'int' }),
  filter: (b, args) => ({ c: `__kiter(${b.c}).filter(${args[0].c})`, t: 'any' }),
  filterNot: (b, args) => ({ c: `__kiter(${b.c}).filter((__x) => !${args[0].c}(__x))`, t: 'any' }),
  map: (b, args) => ({ c: `__kiter(${b.c}).map(${args[0].c})`, t: 'any' }),
  mapIndexed: (b, args) => ({ c: `__kiter(${b.c}).map((v, i) => ${args[0].c}(i, v))`, t: 'any' }),
  forEach: (b, args) => ({ c: `(__kiter(${b.c}).forEach(${args[0].c}), undefined)`, t: 'void' }),
  forEachIndexed: (b, args) => ({ c: `(__kiter(${b.c}).forEach((v, i) => ${args[0].c}(i, v)), undefined)`, t: 'void' }),
  any: (b, args) => ({ c: args[0] ? `__kiter(${b.c}).some(${args[0].c})` : `(__kiter(${b.c}).length > 0)`, t: 'bool' }),
  all: (b, args) => ({ c: `__kiter(${b.c}).every(${args[0].c})`, t: 'bool' }),
  none: (b, args) => ({ c: args[0] ? `!__kiter(${b.c}).some(${args[0].c})` : `(__kiter(${b.c}).length === 0)`, t: 'bool' }),
  find: (b, args) => ({ c: `((__a) => { const __v = __a.find(${args[0].c}); return __v === undefined ? null : __v; })(__kiter(${b.c}))`, t: 'any' }),
  firstOrNull2: (b) => ({ c: `${b.c}`, t: 'any' }),
  indexOfFirst: (b, args) => ({ c: `__kiter(${b.c}).findIndex(${args[0].c})`, t: 'int' }),
  joinToString: (b, args) => ({ c: `__kjoin(${b.c}, ${args[0] ? args[0].c : 'undefined'}, ${args[1] ? args[1].c : 'undefined'}, ${args[2] ? args[2].c : 'undefined'})`, t: 'str' }),
  add: (b, args) => ({ c: `__kadd(${b.c}, ${args.length > 1 ? `[${args.map((a) => a.c).join(', ')}]` : args[0].c})`, t: 'bool' }),
  addAll: (b, args) => ({ c: `(__kiter(${args[0].c}).forEach((__x) => __kadd(${b.c}, __x)), true)`, t: 'bool' }),
  remove: (b, args) => ({ c: `__kremove(${b.c}, ${args[0].c})`, t: 'any' }),
  removeAt: (b, args) => ({ c: `${b.c}.splice(${args[0].c}, 1)[0]`, t: 'any' }),
  put: (b, args) => ({ c: `__kput(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'any' }),
  get: (b, args) => ({ c: `__kget(${b.c}, ${args[0].c})`, t: 'any' }),
  getOrDefault: (b, args) => ({ c: `__kget(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'any' }),
  getOrElse: (b, args) => ({ c: `__kget(${b.c}, ${args[0].c}, ${args[1].c}())`, t: 'any' }),
  getOrPut: (b, args) => ({ c: `((__m) => { if (!__m.has(${args[0].c})) __m.set(${args[0].c}, ${args[1].c}()); return __m.get(${args[0].c}); })(${b.c})`, t: 'any' }),
  clear: (b) => ({ c: `((x) => { if (x instanceof Map || x instanceof Set) x.clear(); else if (Array.isArray(x)) x.length = 0; return undefined; })(${b.c})`, t: 'void' }),
  toList: (b) => ({ c: `__kiter(${b.c}).slice()`, t: 'any' }),
  toMutableList: (b) => ({ c: `__kiter(${b.c}).slice()`, t: 'any' }),
  toSet: (b) => ({ c: `new Set(__kiter(${b.c}))`, t: 'any' }),
  toTypedArray: (b) => ({ c: `__kiter(${b.c}).slice()`, t: 'any' }),
  plus: (b, args) => ({ c: `(__concatList(${b.c}, ${args[0].c}))`, t: 'any' }),
  let: (b, args) => ({ c: `(${args[0].c})(${b.c})`, t: 'any' }),
  also: (b, args) => ({ c: `__kalso(${b.c}, ${args[0].c})`, t: 'any' }),
  apply: (b, args) => ({ c: `__kalso(${b.c}, ${args[0].c})`, t: 'any' }),
  run: (b, args) => ({ c: `(${args[0].c})()`, t: 'any' }),
  component1: (b) => ({ c: `${b.c}[0] !== undefined ? ${b.c}[0] : ${b.c}.first`, t: 'any' }),
  component2: (b) => ({ c: `${b.c}[1] !== undefined ? ${b.c}[1] : ${b.c}.second`, t: 'any' }),
  toPair: (b, args) => ({ c: `new Pair(${b.c}, ${args[0].c})`, t: 'any' }),
  abs: (b) => ({ c: `Math.abs(${b.c})`, t: 'any' }),
  lowercase2: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
};

function kotlinFnHeader() {
  const c = this;
  if (c.atId('fun')) c.advance();
  if (c.eat('<')) c.skipBalanced('<', '>');
  let nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della funzione atteso');
  let name = nameTok.v;
  while (c.eat('.')) {
    if (c.eat('<')) c.skipBalanced('<', '>');
    nameTok = c.advance();
    if (nameTok.t !== 'id') c.fail('nome della funzione atteso');
    name = nameTok.v;
  }
  if (c.eat('<')) c.skipBalanced('<', '>');
  const params = [];
  c.expect('(');
  c.parseParams(params, '()');
  c.expect(')');
  let ret = 'void';
  if (c.eat(':')) ret = c.parseType().kind;
  if (c.atId('where')) c.skipUntilBraceOrAssign();
  return { name, params, ret };
}

function kotlinLambda() {
  const c = this;
  if (!c.at('{')) c.fail("attesa '{' per la lambda");
  let hasArrow = false;
  let depth = 0;
  for (let i = c.p + 1; i < c.toks.length; i++) {
    const tk = c.toks[i];
    if (tk.t === 'eof') break;
    if (tk.v === '{' || tk.v === '(' || tk.v === '[') depth++;
    else if (tk.v === '}' || tk.v === ')' || tk.v === ']') {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && tk.v === '->') {
      hasArrow = true;
      break;
    } else if (depth === 0 && (tk.v === ';' || tk.t === 'str')) break;
  }
  const braceIdx = c.p;
  c.expect('{');
  c.pushScope();
  const params = [];
  if (hasArrow) {
    while (!c.at('->')) {
      const tk = c.cur();
      if (tk.v === ',') {
        c.advance();
        continue;
      }
      if (tk.t !== 'id') c.fail('parametro della lambda non valido');
      c.advance();
      let kind = 'any';
      if (c.eat(':')) kind = c.parseType().kind;
      params.push(tk.v);
      c.declare(tk.v, kind);
    }
    c.expect('->');
  } else {
    params.push('it');
    c.declare('it', 'any');
  }
  const prevTail = c.tailTarget;
  const prevBlock = c.blockTail;
  c.p = braceIdx;
  c.tailTarget = true;
  const body = c.parseBlock();
  c.tailTarget = prevTail;
  c.blockTail = prevBlock;
  c.popScope();
  return { c: `((${params.join(', ')}) => ${body})`, t: 'any' };
}

function parseKotlinArm(c) {
  if (c.at('{')) {
    const prevTail = c.tailTarget;
    c.tailTarget = true;
    const b = c.parseBlock();
    c.tailTarget = prevTail;
    return b;
  }
  const e = c.parseExpr();
  c.eat(';');
  if (e.t === 'void') return `{ ${e.c}; }`;
  return `{ return ${e.c}; }`;
}

function parseKotlinWhen() {
  const c = this;
  c.expect('when');
  let disc = null;
  if (c.eat('(')) {
    c.parenDepth++;
    disc = c.parseExpr();
    c.parenDepth--;
    c.expect(')');
  }
  const tmp = `__w${c.tmpId++}`;
  c.expect('{');
  let code = '';
  let hasElse = false;
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.eatId('else')) {
      c.expect('->');
      const body = parseKotlinArm(c);
      code += `else ${body}\n`;
      hasElse = true;
      c.eat(';');
      continue;
    }
    const conds = [];
    do {
      if (disc && c.eatId('in')) conds.push(`__kcontains(${c.parseExpr().c}, ${tmp})`);
      else if (disc && c.eatId('is')) {
        const ty = c.parseType();
        conds.push(`(${tmp} instanceof __types.${ty.text.replace(/ /g, '')})`);
      } else if (disc) conds.push(`__eq(${tmp}, ${c.parseExpr().c})`);
      else conds.push(`__truthy(${c.parseExpr().c})`);
    } while (c.eat(','));
    c.expect('->');
    const body = parseKotlinArm(c);
    const cond = conds.join(' || ');
    if (!code) code += `if (${cond}) ${body}\n`;
    else code += `else if (${cond}) ${body}\n`;
    c.eat(';');
  }
  c.expect('}');
  if (!hasElse) code += 'else { return undefined; }\n';
  const init = disc ? `const ${tmp} = ${disc.c};` : `const ${tmp} = true;`;
  return { c: `((() => {\n${init}\n${code}})())`, t: 'any' };
}

export const kotlin = {
  id: 'kotlin',
  file: 'Main.kt',
  newlineStatements: true,
  importLine: 'import',
  importAlso: new Set(['package']),
  tokenize: { templateExpr: true },
  preTokenize: (src) => tokenize(src, { file: 'Main.kt', templateExpr: true }),
  interp: function ktInterp(t) {
    if (t.t !== 'str') return null;
    return interpolate(this, t.text, { brace: false, dollarName: true, strFn: '__toStr' });
  },
  modifiers: new Set(['public', 'private', 'protected', 'internal', 'open', 'final', 'abstract', 'sealed', 'data', 'inner', 'enum', 'annotation', 'value', 'inline', 'operator', 'infix', 'tailrec', 'suspend', 'override', 'external', 'expect', 'actual', 'const', 'lateinit']),
  memberModifiers: new Set(['public', 'private', 'protected', 'internal', 'open', 'final', 'abstract', 'override', 'open', 'suspend', 'inline', 'operator', 'infix', 'tailrec', 'external', 'const', 'lateinit', 'companion']),
  typeDeclKeywords: new Set(['class', 'interface', 'object']),
  parseTypeDecl: parseClassDecl,
  kotlinClass: true,
  bareProps: true,
  notNullAssert: true,
  fnKeywords: new Set(['fun']),
  fnHeader: kotlinFnHeader,
  exprBodyArrow: true,
  classScopeCalls: true,
  varKeywords: new Set(['val', 'var']),
  cStyleDecls: false,
  allowUninitialized: false,
  defaultFor: (kind) => (kind === 'int' ? '0' : kind === 'float' ? '0' : kind === 'bool' ? 'false' : kind === 'str' ? "''" : 'null'),
  bools: { true: 'true', false: 'false' },
  nulls: ['null'],
  allowSwitch: false,
  forInKeyword: 'in',
  forInInside: true,
  inOperator: true,
  inclusiveRange: true,
  trailingLambda: kotlinLambda,
  foreachIter: (c) => `__kiter(${c})`,
  indexGet: (o, i) => `__kget(${o}, ${i})`,
  indexSet: (o, i, v) => `((__o, __i, __v) => { if (__o instanceof Map) __o.set(__i, __v); else __o[__i] = __v; return __v; })(${o}, ${i}, ${v})`,
  infixOps: {
    to: { prec: 7, fn: (a, b) => ({ c: `new __types.Pair(${a.c}, ${b.c})`, t: 'any' }) },
  },
  tryStmt: true,
  intDivision: true,
  thisNames: new Set(['this']),
  knownTypes: KOTLIN_TYPES,
  typeStart: (t, c) => {
    if (t.t === 'id' && (KOTLIN_TYPES.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
  memberHooks: {
    size: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
    length: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
    keys: (b) => ({ c: `[...${b.c}.keys()]`, t: 'any' }),
    values: (b) => ({ c: `[...${b.c}.values()]`, t: 'any' }),
    isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  },
  parseSpecialPrimary(t) {
    if (t.v === 'when') return parseKotlinWhen.call(this);
    if (t.v === 'object' && this.peek().v === ':') {
      this.advance();
      this.advance();
      this.skipToSemiOrBrace();
      return { c: '{}', t: 'any' };
    }
    return null;
  },
  builtins: {
    println: (args) => ({ c: `__k_println(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    print: (args) => ({ c: `__k_print(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    readLine: () => ({ c: `__readLineSync()`, t: 'str' }),
    readln: () => ({ c: `__readLineSync()`, t: 'str' }),
    readlnOrNull: () => ({ c: `((() => { try { return __readLineSync(); } catch (__e) { return null; } })())`, t: 'any' }),
    require: (args) => ({ c: `((c, m) => { if (!__truthy(c)) throw new Error(m || 'requisito non soddisfatto'); return undefined; })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    check: (args) => ({ c: `((c, m) => { if (!__truthy(c)) throw new Error(m || 'controllo fallito'); return undefined; })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    error: (args) => ({ c: `((m) => { throw new Error(m === undefined ? 'errore' : String(m)); })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    TODO: (args) => ({ c: `((m) => { throw new Error(m === undefined ? 'operazione non implementata' : String(m)); })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    maxOf: (args) => ({ c: `Math.max(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
    minOf: (args) => ({ c: `Math.min(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
    abs: (args) => ({ c: `Math.abs(${args[0].c})`, t: 'any' }),
    sqrt: (args) => ({ c: `Math.sqrt(${args[0].c})`, t: 'any' }),
    repeat: (args) => ({ c: `((__n, __f) => { for (let __i = 0; __i < __n; __i++) __f(__i); })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  },
  methods,
  runtimeGlobals: kotlinGlobals,
  runtimeTypes: kotlinTypes,
  needMain: true,
  callMain: true,
  mainCallCode: function mainCall() {
    if (this.mainClass) {
      if (this.mainClassStatic) return `__types.${this.mainClass}.main([]);`;
      return `__types.${this.mainClass}.prototype.main.call(__types.${this.mainClass}.prototype, []);`;
    }
    return 'main([]);';
  },
  missingMain: 'manca la funzione main()',
};

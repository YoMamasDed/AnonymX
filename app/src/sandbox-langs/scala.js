import { interpolate } from './interp.js';
import { tokenize } from './clike.js';

const SCALA_TYPES = new Set([
  'Int', 'Long', 'Short', 'Byte', 'Float', 'Double', 'Boolean', 'Char', 'String', 'Unit', 'Any', 'AnyVal', 'AnyRef', 'Nothing',
  'Either', 'Left', 'Right', 'Tuple2',
]);

function slIter(x) {
  if (x === null || x === undefined) throw new Error('UnsupportedOperationException: iterabile nullo');
  if (Array.isArray(x)) return x.slice();
  if (typeof x === 'string') return Array.from(x);
  if (x instanceof Map) return [...x.entries()].map(([k, v]) => slPair(k, v));
  if (x instanceof Set) return [...x.values()];
  if (x && x.__some) return [x.v];
  if (x && x.__none) return [];
  if (typeof x[Symbol.iterator] === 'function') return [...x];
  if (typeof x === 'object') return Object.entries(x);
  throw new Error('UnsupportedOperationException: oggetto non iterabile');
}

function slPair(a, b) {
  const p = [a, b];
  p._1 = a;
  p._2 = b;
  p.__pair = true;
  return p;
}

function slSome(v) {
  return { __some: true, v };
}

function slShow(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    if (v.__pair) return `(${slShow(v[0])},${slShow(v[1])})`;
    return `List(${v.map(slShow).join(', ')})`;
  }
  if (v instanceof Map) return `Map(${[...v.entries()].map(([k, x]) => `${slShow(k)} -> ${slShow(x)}`).join(', ')})`;
  if (v instanceof Set) return `Set(${[...v.values()].map(slShow).join(', ')})`;
  if (v.__some) return `Some(${slShow(v.v)})`;
  if (v.__none) return 'None';
  return String(v);
}

function slEmpty(v) {
  if (v && v.__some) return false;
  if (v && v.__none) return true;
  if (v === null || v === undefined) return true;
  if (typeof v === 'string' || Array.isArray(v)) return v.length === 0;
  if (v instanceof Map || v instanceof Set) return v.size === 0;
  return Object.keys(v).length === 0;
}

function slMap(entries) {
  const m = new Map();
  for (const p of entries) {
    if (Array.isArray(p)) m.set(p[0], p[1]);
    else if (p && typeof p === 'object') m.set(p._1 !== undefined ? p._1 : p[0], p._2 !== undefined ? p._2 : p[1]);
    else throw new Error('TypeError: coppia chiave-valore attesa');
  }
  return m;
}

function slPrintf(fmt, args) {
  let i = 0;
  return String(fmt).replace(/%([-+]?)(\d*)(?:\.(\d+))?([sdfxXeE%n])/g, (m, sign, width, prec, conv) => {
    if (conv === '%') return '%';
    if (conv === 'n') return '\n';
    const v = args[i++];
    let s;
    if (conv === 'd') s = String(Math.trunc(Number(v)));
    else if (conv === 'f') s = Number(v).toFixed(prec === undefined ? 6 : Number(prec));
    else if (conv === 'x') s = (Number(v) >>> 0).toString(16);
    else if (conv === 'X') s = (Number(v) >>> 0).toString(16).toUpperCase();
    else if (conv === 'e' || conv === 'E') s = Number(v).toExponential(prec === undefined ? 6 : Number(prec));
    else s = slShow(v);
    if (sign === '+' && typeof v === 'number' && v >= 0 && conv !== 's') s = '+' + s;
    if (width) s = s.padStart(Number(width), ' ');
    return s;
  });
}

function scalaGlobals(api) {
  return {
    __sc_println: (...a) => api.writeln(a.map(slShow).join(' ')),
    __sc_print: (...a) => api.write(a.map(slShow).join(' ')),
    __sm_iter: slIter,
    __sm_show: slShow,
    __sm_empty: slEmpty,
    __sm_some: slSome,
    __sm_map: slMap,
    __sm_isEmpty: (x) => slEmpty(x),
    __sm_nonEmpty: (x) => !slEmpty(x),
    __sm_mapf: (x, f) => (x && x.__some ? slSome(f(x.v)) : slIter(x).map(f)),
    __sm_foreach: (x, f) => {
      if (x && x.__some) f(x.v);
      else if (x && x.__none) return undefined;
      else slIter(x).forEach(f);
      return undefined;
    },
    __sm_flatMap: (x, f) => slIter(x).flatMap((v) => slIter(f(v))),
    __sm_foldLeft: (x, init) => (f) => slIter(x).reduce((a, v) => f(a, v), init),
    __sm_mkString: (x, ...a) => {
      const strs = slIter(x).map(slShow);
      if (a.length === 0) return strs.join('');
      if (a.length === 1) return strs.join(String(a[0]));
      return String(a[0]) + strs.join(String(a[1])) + String(a[2]);
    },
    __sm_sortBy: (x, f) => slIter(x).map((v) => [f(v), v]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((p) => p[1]),
    __sm_zip: (x, y) => {
      const a = slIter(x);
      const b = slIter(y);
      const n = Math.min(a.length, b.length);
      const out = [];
      for (let i = 0; i < n; i++) out.push(slPair(a[i], b[i]));
      return out;
    },
    __sm_zipWithIndex: (x) => slIter(x).map((v, i) => slPair(v, i)),
    __sm_getOrElse: (o, d, fallback) => {
      if (o instanceof Map) return o.has(d) ? o.get(d) : fallback;
      if (o && o.__some) return o.v;
      return d;
    },
    __concat: (a, b) => slShow(a) + slShow(b),
    __sm_get: (o) => {
      if (o && o.__some) return o.v;
      throw new Error('NoSuchElementException: None.get');
    },
    __sm_contains: (x, v) => {
      if (typeof x === 'string') return x.includes(v);
      if (x instanceof Set || x instanceof Map) return x.has(v);
      return slIter(x).some((e) => e === v || (Array.isArray(e) && Array.isArray(v) && e.length === v.length && e.every((y, i) => y === v[i])));
    },
    __sm_apply: (f, args) => {
      if (typeof f === 'function') return f(...args);
      if (f instanceof Map) {
        if (!f.has(args[0])) throw new Error(`NoSuchElementException: chiave non trovata: ${slShow(args[0])}`);
        return f.get(args[0]);
      }
      if (Array.isArray(f) || typeof f === 'string') {
        if (args[0] < 0 || args[0] >= f.length) throw new Error(`IndexOutOfBoundsException: indice ${args[0]}`);
        return f[args[0]];
      }
      if (f && f.__some) return f.v;
      throw new Error('TypeError: valore non richiamabile');
    },
    __sm_printf: (fmt, ...rest) => api.write(slPrintf(fmt, rest)),
    __sm_assert: (c, m) => {
      if (!c) throw new Error(m === undefined ? 'AssertionError: asserzione fallita' : `AssertionError: ${m}`);
      return undefined;
    },
    __sm_toInt: (s) => {
      const n = parseInt(String(s).trim(), 10);
      if (String(s).trim() === '' || Number.isNaN(n)) throw new Error(`NumberFormatException: For input string: "${s}"`);
      return n;
    },
    __sm_toDouble: (s) => {
      const n = Number(String(s).trim());
      if (String(s).trim() === '' || Number.isNaN(n)) throw new Error(`NumberFormatException: For input string: "${s}"`);
      return n;
    },
    __sm_format: (fmt, ...rest) => slPrintf(fmt, rest),
    __sm_error: (m) => new Error(m),
  };
}

function scalaTypes() {
  return { Pair: function Pair(a, b) { return slPair(a, b); } };
}

const noParen = (b, fn, t = 'any') => ({ c: fn(b), t });

const methods = {
  length: (b) => noParen(b, (x) => `__len(${x.c})`, 'int'),
  size: (b) => noParen(b, (x) => `__len(${x.c})`, 'int'),
  isEmpty: (b) => noParen(b, (x) => `__sm_isEmpty(${x.c})`, 'bool'),
  nonEmpty: (b) => noParen(b, (x) => `__sm_nonEmpty(${x.c})`, 'bool'),
  isDefined: (b) => noParen(b, (x) => `__sm_nonEmpty(${x.c})`, 'bool'),
  head: (b) => noParen(b, (x) => `__sm_iter(${x.c})[0]`),
  last: (b) => noParen(b, (x) => `((__a) => __a[__a.length - 1])(__sm_iter(${x.c}))`),
  tail: (b) => noParen(b, (x) => `__sm_iter(${x.c}).slice(1)`),
  init: (b) => noParen(b, (x) => `__sm_iter(${x.c}).slice(0, -1)`),
  sum: (b) => noParen(b, (x) => `__sm_iter(${x.c}).reduce((__a, __v) => __a + __v, 0)`),
  product: (b) => noParen(b, (x) => `__sm_iter(${x.c}).reduce((__a, __v) => __a * __v, 1)`),
  max: (b) => noParen(b, (x) => `__sm_iter(${x.c}).reduce((__a, __v) => (__a > __v ? __a : __v))`),
  min: (b) => noParen(b, (x) => `__sm_iter(${x.c}).reduce((__a, __v) => (__a < __v ? __a : __v))`),
  reversed: (b) => noParen(b, (x) => `__sm_iter(${x.c}).reverse()`),
  reverse: (b) => noParen(b, (x) => `__sm_iter(${x.c}).reverse()`),
  sorted: (b) => noParen(b, (x) => `__sm_iter(${x.c}).sort((__a, __v) => (__a < __v ? -1 : __a > __v ? 1 : 0))`),
  distinct: (b) => noParen(b, (x) => `[...new Set(__sm_iter(${x.c}))]`),
  toList: (b) => noParen(b, (x) => `__sm_iter(${x.c})`),
  toSeq: (b) => noParen(b, (x) => `__sm_iter(${x.c})`),
  toVector: (b) => noParen(b, (x) => `__sm_iter(${x.c})`),
  toArray: (b) => noParen(b, (x) => `__sm_iter(${x.c})`),
  toSet: (b) => noParen(b, (x) => `new Set(__sm_iter(${x.c}))`),
  toMap: (b) => noParen(b, (x) => `new Map(__sm_iter(${x.c}).map((__p) => [__p[0], __p[1]]))`),
  keys: (b) => noParen(b, (x) => `[...${x.c}.keys()]`),
  values: (b) => noParen(b, (x) => `[...${x.c}.values()]`),
  keySet: (b) => noParen(b, (x) => `new Set(${x.c}.keys())`),
  toString: (b) => noParen(b, (x) => `__sm_show(${x.c})`, 'str'),
  toInt: (b) => noParen(b, (x) => `__sm_toInt(${x.c})`, 'int'),
  toDouble: (b) => noParen(b, (x) => `__sm_toDouble(${x.c})`, 'float'),
  toFloat: (b) => noParen(b, (x) => `__sm_toDouble(${x.c})`, 'float'),
  toLong: (b) => noParen(b, (x) => `Math.trunc(__sm_toDouble(${x.c}))`, 'int'),
  toUpperCase: (b) => noParen(b, (x) => `String(${x.c}).toUpperCase()`, 'str'),
  toLowerCase: (b) => noParen(b, (x) => `String(${x.c}).toLowerCase()`, 'str'),
  trim: (b) => noParen(b, (x) => `String(${x.c}).trim()`, 'str'),
  charAt: (b, args) => noParen(b, (x) => `String(${x.c}).charAt(${args[0].c})`, 'str'),
  substring: (b, args) => noParen(b, (x) => `String(${x.c}).slice(${args[0].c}, ${args[1] ? args[1].c : 'undefined'})`, 'str'),
  split: (b, args) => noParen(b, (x) => `((__s, __sep) => (__sep instanceof RegExp ? String(__s).split(__sep) : String(__s).split(String(__sep))))(${x.c}, ${args[0].c})`),
  replace: (b, args) => noParen(b, (x) => `String(${x.c}).split(String(${args[0].c})).join(String(${args[1].c}))`, 'str'),
  replaceAll: (b, args) => noParen(b, (x) => `String(${x.c}).split(String(${args[0].c})).join(String(${args[1].c}))`, 'str'),
  startsWith: (b, args) => noParen(b, (x) => `String(${x.c}).startsWith(${args[0].c})`, 'bool'),
  endsWith: (b, args) => noParen(b, (x) => `String(${x.c}).endsWith(${args[0].c})`, 'bool'),
  contains: (b, args) => noParen(b, (x) => `__sm_contains(${x.c}, ${args[0].c})`, 'bool'),
  capitalize: (b) => noParen(b, (x) => `((__s) => __s.charAt(0).toUpperCase() + __s.slice(1))(String(${x.c}))`, 'str'),
  stripPrefix: (b, args) => noParen(b, (x) => `((__s, __p) => (__s.startsWith(__p) ? __s.slice(__p.length) : __s))(String(${x.c}), String(${args[0].c}))`, 'str'),
  stripSuffix: (b, args) => noParen(b, (x) => `((__s, __p) => (__s.endsWith(__p) ? __s.slice(0, __s.length - __p.length) : __s))(String(${x.c}), String(${args[0].c}))`, 'str'),
  indexOf: (b, args) => noParen(b, (x) => `(typeof ${x.c} === 'string' ? String(${x.c}).indexOf(${args[0].c}) : __sm_iter(${x.c}).indexOf(${args[0].c}))`, 'int'),
  map: (b, args) => noParen(b, (x) => `__sm_mapf(${x.c}, ${args[0].c})`),
  filter: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).filter(${args[0].c})`),
  filterNot: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).filter((__v) => !__truthy(${args[0].c}(__v)))`),
  flatMap: (b, args) => noParen(b, (x) => `__sm_flatMap(${x.c}, ${args[0].c})`),
  foreach: (b, args) => noParen(b, (x) => `__sm_foreach(${x.c}, ${args[0].c})`, 'void'),
  count: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).filter(${args[0].c}).length`, 'int'),
  exists: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).some(${args[0].c})`, 'bool'),
  forall: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).every(${args[0].c})`, 'bool'),
  find: (b, args) => noParen(b, (x) => `((__r) => (__r === undefined ? null : __r))(__sm_iter(${x.c}).find(${args[0].c}))`),
  foldLeft: (b, args) => noParen(b, (x) => `__sm_foldLeft(${x.c}, ${args[0].c})`),
  reduce: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).reduce(${args[0].c})`),
  reduceLeft: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).reduce(${args[0].c})`),
  mkString: (b, args) => noParen(b, (x) => `__sm_mkString(${x.c}${args.length ? ', ' + args.map((a) => a.c).join(', ') : ''})`, 'str'),
  sortBy: (b, args) => noParen(b, (x) => `__sm_sortBy(${x.c}, ${args[0].c})`),
  sortWith: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).sort(${args[0].c})`),
  maxBy: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).reduce((__a, __v) => (${args[0].c}(__v) > ${args[0].c}(__a) ? __v : __a))`),
  minBy: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).reduce((__a, __v) => (${args[0].c}(__v) < ${args[0].c}(__a) ? __v : __a))`),
  take: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).slice(0, ${args[0].c})`),
  drop: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).slice(${args[0].c})`),
  slice: (b, args) => noParen(b, (x) => `__sm_iter(${x.c}).slice(${args[0].c}, ${args[1] ? args[1].c : 'undefined'})`),
  zip: (b, args) => noParen(b, (x) => `__sm_zip(${x.c}, ${args[0].c})`),
  zipWithIndex: (b) => noParen(b, (x) => `__sm_zipWithIndex(${x.c})`),
  getOrElse: (b, args) => noParen(b, (x) => `__sm_getOrElse(${x.c}, ${args[0].c}, ${args[1] ? args[1].c : 'undefined'})`),
  get: (b) => noParen(b, (x) => `__sm_get(${x.c})`),
  orElse: (b, args) => noParen(b, (x) => `((__o) => (__o && (__o.__some || __o.__none) ? __o : (${x.c} || ${args[0].c})))((${x.c} && ${x.c}.__some ? ${x.c} : null))`),
  toUpperCaseAll: (b) => noParen(b, (x) => `__sm_iter(${x.c}).map((__v) => String(__v).toUpperCase())`),
  abs: (b) => noParen(b, (x) => `Math.abs(${x.c})`),
  round: (b) => noParen(b, (x) => `Math.round(${x.c})`, 'int'),
  floor: (b) => noParen(b, (x) => `Math.floor(${x.c})`, 'int'),
  ceil: (b) => noParen(b, (x) => `Math.ceil(${x.c})`, 'int'),
  formatted: (b, args) => noParen(b, (x) => `__sm_format(${args.length ? args[0].c : '""'}, ${x.c})`, 'str'),
  format: (b, args) => noParen(b, (x) => `__sm_format(${x.c}${args.length ? ', ' + args.map((a) => a.c).join(', ') : ''})`, 'str'),
  updated: (b, args) => noParen(b, (x) => `new Map(${x.c}).set(${args[0].c}, ${args[1].c})`),
  getMessage: (b) => ({ c: `(${b.c} && ${b.c}.message !== undefined ? ${b.c}.message : String(${b.c}))`, t: 'str' }),
};

const memberHooks = {
  length: (b) => methods.length(b),
  size: (b) => methods.size(b),
  isEmpty: (b) => methods.isEmpty(b),
  nonEmpty: (b) => methods.nonEmpty(b),
  head: (b) => methods.head(b),
  last: (b) => methods.last(b),
  tail: (b) => methods.tail(b),
  init: (b) => methods.init(b),
  sum: (b) => methods.sum(b),
  product: (b) => methods.product(b),
  max: (b) => methods.max(b),
  min: (b) => methods.min(b),
  reversed: (b) => methods.reversed(b),
  reverse: (b) => methods.reverse(b),
  sorted: (b) => methods.sorted(b),
  distinct: (b) => methods.distinct(b),
  toList: (b) => methods.toList(b),
  toSeq: (b) => methods.toSeq(b),
  toVector: (b) => methods.toVector(b),
  toArray: (b) => methods.toArray(b),
  toSet: (b) => methods.toSet(b),
  toMap: (b) => methods.toMap(b),
  keys: (b) => methods.keys(b),
  values: (b) => methods.values(b),
  keySet: (b) => methods.keySet(b),
  zipWithIndex: (b) => methods.zipWithIndex(b),
  isDefined: (b) => methods.isDefined(b),
  toString: (b) => methods.toString(b),
  toInt: (b) => methods.toInt(b),
  toDouble: (b) => methods.toDouble(b),
  toFloat: (b) => methods.toFloat(b),
  toLong: (b) => methods.toLong(b),
  toUpperCase: (b) => methods.toUpperCase(b),
  toLowerCase: (b) => methods.toLowerCase(b),
  trim: (b) => methods.trim(b),
  capitalize: (b) => methods.capitalize(b),
  distinct2: (b) => methods.distinct(b),
  getMessage: (b) => ({ c: `(${b.c} && ${b.c}.message !== undefined ? ${b.c}.message : String(${b.c}))`, t: 'str' }),
  _1: (b) => ({ c: `${b.c}[0]`, t: 'any' }),
  _2: (b) => ({ c: `${b.c}[1]`, t: 'any' }),
};

function scalaFnHeader() {
  const c = this;
  if (c.atId('def')) c.advance();
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della funzione atteso');
  const name = nameTok.v;
  if (c.at('[')) c.skipBalanced('[', ']');
  const params = [];
  c.expect('(');
  c.parseParams(params, '()');
  c.expect(')');
  let ret = 'any';
  if (c.eat(':')) ret = c.parseType().kind;
  return { name, params, ret };
}

function parseScalaSpecialTop(mods, kw) {
  if (kw === 'package') {
    this.advance();
    while (this.cur().t !== 'eof' && !this.cur().nl && !this.at(';')) this.advance();
    this.eat(';');
    return '';
  }
  this.advance();
  const nameTok = this.advance();
  if (nameTok.t !== 'id') this.fail("nome dell'oggetto atteso");
  if (this.atId('extends')) {
    this.advance();
    while (!this.at('{') && this.cur().t !== 'eof') this.advance();
  }
  if (!this.at('{')) this.fail("atteso '{' dopo l'oggetto");
  this.advance();
  const out = [];
  while (!this.at('}')) {
    if (this.cur().t === 'eof') this.fail("attesa '}'");
    if (this.eat(';')) continue;
    const item = this.parseTopItem();
    if (item) out.push(item);
  }
  this.expect('}');
  return out.join('\n');
}

function scalaPre(src) {
  let s = src;
  s = s.replace(/\b(?:scala\.)?math\.(sqrt|abs|pow|max|min|floor|ceil|round|sin|cos|tan|log|exp|hypot|atan2)\b/g, '$1');
  s = s.replace(/\b(?:scala\.)?math\.Pi\b/g, 'Math.PI');
  s = s.replace(/\b(?:scala\.)?io\.StdIn\.(readLine|readInt|readDouble|readBoolean)\s*\(/g, '$1(');
  s = s.replace(/\bStdIn\.(readLine|readInt|readDouble|readBoolean)\s*\(/g, '$1(');
  s = s.replace(/\bnew\s+(?:[\w.]+\.)*(?:Exception|RuntimeException|IllegalArgumentException|IllegalStateException|Error)\s*\(/g, '__sm_error(');
  s = s.replace(/catch\s*\{\s*case\s+(\w+)\s*:\s*[\w.<>]+\s*=>/g, 'catch ($1) {');
  s = s.replace(/catch\s*\{\s*case\s+_\s*(?::\s*[\w.<>]+\s*)?=>/g, 'catch (__e) {');
  const toks = tokenize(s, { file: 'Main.scala', stringPrefixes: ['s', 'f', 'raw'] });
  for (const tk of toks) {
    if (tk.t === 'op' && tk.v === '<-') {
      tk.t = 'id';
      tk.v = 'in';
    }
  }
  return toks;
}

export const scala = {
  id: 'scala',
  file: 'Main.scala',
  newlineStatements: true,
  tokenize: { stringPrefixes: ['s', 'f', 'raw'] },
  preTokenize: scalaPre,
  interp: function scalaInterp(t) {
    if (t.t !== 'str' || (t.prefix !== 's' && t.prefix !== 'f')) return null;
    return interpolate(this, t.text, { dollarName: true, strFn: '__sm_show' });
  },
  modifiers: new Set(['private', 'protected', 'override', 'final', 'implicit', 'lazy', 'sealed', 'abstract', 'open', 'inline', 'transparent', 'erased']),
  specialTop: new Set(['object', 'package']),
  parseSpecialTop: parseScalaSpecialTop,
  fnKeywords: new Set(['def']),
  fnHeader: scalaFnHeader,
  exprBodyArrow: true,
  scalaBlockBody: true,
  javaLambdas: true,
  arrowLambda: '=>',
  varKeywords: new Set(['val', 'var']),
  declStyle: 'let',
  bools: { true: 'true', false: 'false' },
  nulls: ['null'],
  unknownIsAny: true,
  allowTopLevelStatements: true,
  tryStmt: true,
  forInKeyword: 'in',
  forInInside: true,
  inOperator: true,
  inclusiveRange: true,
  infixOps: {
    to: { prec: 7, fn: (a, b) => ({ c: `__range(${a.c}, ${b.c}, true)`, t: 'any' }) },
    until: { prec: 7, fn: (a, b) => ({ c: `__range(${a.c}, ${b.c}, false)`, t: 'any' }) },
    '->': { prec: 6, fn: (a, b) => ({ c: `new __types.Pair(${a.c}, ${b.c})`, t: 'any' }) },
  },
  constants: {
    None: ['({ __none: true })', 'any'],
  },
  knownTypes: SCALA_TYPES,
  typeStart: (t, c) => {
    if (t.t === 'id' && (SCALA_TYPES.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
  callHook(base, args) {
    void base;
    return { c: `__sm_apply(${base.c}, [${args.map((a) => a.c).join(', ')}])`, t: 'any' };
  },
  memberHooks,
  builtins: {
    println: (args) => ({ c: `__sc_println(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    print: (args) => ({ c: `__sc_print(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    printf: (args) => ({ c: `__sm_printf(${args[0].c}${args.length > 1 ? ', ' + args.slice(1).map((a) => a.c).join(', ') : ''})`, t: 'void' }),
    readLine: () => ({ c: '__readLineSync()', t: 'str' }),
    readInt: () => ({ c: '__sm_toInt(__readLineSync())', t: 'int' }),
    readDouble: () => ({ c: '__sm_toDouble(__readLineSync())', t: 'float' }),
    readBoolean: () => ({ c: `((__s) => { const __v = String(__s).trim().toLowerCase(); if (__v === 'true') return true; if (__v === 'false') return false; throw new Error('NumberFormatException: ' + __s); })(__readLineSync())`, t: 'bool' }),
    List: (args) => ({ c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' }),
    Vector: (args) => ({ c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' }),
    Seq: (args) => ({ c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' }),
    Array: (args) => ({ c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' }),
    Map: (args) => ({ c: `__sm_map([${args.map((a) => a.c).join(', ')}])`, t: 'any' }),
    Set: (args) => ({ c: `new Set([${args.map((a) => a.c).join(', ')}])`, t: 'any' }),
    Some: (args) => ({ c: `__sm_some(${args[0] ? args[0].c : 'null'})`, t: 'any' }),
    Option: (args) => ({ c: `((__v) => (__v === null || __v === undefined ? { __none: true } : __sm_some(__v)))(${args[0] ? args[0].c : 'null'})`, t: 'any' }),
    require: (args) => ({ c: `__sm_assert(${args[0].c}${args[1] ? ', ' + args[1].c : ''})`, t: 'void' }),
    assert: (args) => ({ c: `__sm_assert(${args[0].c}${args[1] ? ', ' + args[1].c : ''})`, t: 'void' }),
    abs: (args) => ({ c: `Math.abs(${args[0].c})`, t: 'any' }),
    sqrt: (args) => ({ c: `Math.sqrt(${args[0].c})`, t: 'float' }),
    pow: (args) => ({ c: `Math.pow(${args[0].c}, ${args[1].c})`, t: 'float' }),
    floor: (args) => ({ c: `Math.floor(${args[0].c})`, t: 'float' }),
    ceil: (args) => ({ c: `Math.ceil(${args[0].c})`, t: 'float' }),
    round: (args) => ({ c: `Math.round(${args[0].c})`, t: 'int' }),
    max: (args) => ({ c: `Math.max(${args[0].c}, ${args[1].c})`, t: 'any' }),
    min: (args) => ({ c: `Math.min(${args[0].c}, ${args[1].c})`, t: 'any' }),
    sin: (args) => ({ c: `Math.sin(${args[0].c})`, t: 'float' }),
    cos: (args) => ({ c: `Math.cos(${args[0].c})`, t: 'float' }),
    log: (args) => ({ c: `Math.log(${args[0].c})`, t: 'float' }),
    exp: (args) => ({ c: `Math.exp(${args[0].c})`, t: 'float' }),
  },
  methods,
  runtimeGlobals: scalaGlobals,
  runtimeTypes: scalaTypes,
  needMain: false,
  callMain: true,
  mainCallCode: 'main([]);',
};

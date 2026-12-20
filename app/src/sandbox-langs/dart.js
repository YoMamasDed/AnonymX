import { interpolate } from './interp.js';
import { cFnHeader, parseClassDecl } from './cstyle.js';
import { tokenize } from './clike.js';

const DART_TYPES = new Set([
  'void', 'Object', 'dynamic', 'var', 'final', 'const',
  'Future', 'Stream', 'Function', 'Duration', 'DateTime', 'Null', 'Never', 'Type', 'Symbol', 'Runes', 'Record',
]);

function dartIter(x) {
  if (x === null || x === undefined) throw new Error('NoSuchMethodError: iterabile nullo');
  if (Array.isArray(x)) return x;
  if (typeof x === 'string') return Array.from(x);
  if (x instanceof Map) return [...x.entries()].map(([k, v]) => { const e = [k, v]; e.key = k; e.value = v; return e; });
  if (x instanceof Set) return [...x.values()];
  if (typeof x[Symbol.iterator] === 'function') return [...x];
  if (typeof x === 'object') return Object.entries(x);
  throw new Error('NoSuchMethodError: oggetto non iterabile');
}

function dartGlobals(api) {
  const show = (v) => {
    if (v === null || v === undefined) return 'null';
    if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => `${show(k)}: ${show(x)}`).join(', ') + '}';
    if (v instanceof Set) return '{' + [...v.values()].map(show).join(', ') + '}';
    if (Array.isArray(v)) return '[' + v.map(show).join(', ') + ']';
    if (typeof v === 'string') return v;
    return String(v);
  };
  return {
    __dshow: show,
    __dprint: (...a) => api.writeln(a.map(show).join(' ')),
    __dwrite: (...a) => api.write(a.map(show).join('')),
    __dwriteln: (...a) => api.write(a.map(show).join('') + '\n'),
    __dparseInt: (s) => {
      const n = parseInt(String(s).trim(), 10);
      if (Number.isNaN(n)) throw new Error(`FormatException: Invalid radix-10 number (${s})`);
      return n;
    },
    __dparseDouble: (s) => {
      const n = Number(String(s).trim());
      if (Number.isNaN(n)) throw new Error(`FormatException: Invalid double (${s})`);
      return n;
    },
    __djoin: (x, sep) => dartIter(x).map(show).join(sep === undefined || sep === null ? '' : String(sep)),
    __diter: dartIter,
    __dkeys: (x) => (x instanceof Map ? [...x.keys()] : Object.keys(x || {})),
    __dvalues: (x) => (x instanceof Map ? [...x.values()] : Object.values(x || {})),
    __dentries: (x) => (x instanceof Map ? [...x.entries()] : Object.entries(x || {})).map(([k, v]) => { const e = [k, v]; e.key = k; e.value = v; return e; }),
    __dcontains: (x, v) => {
      if (typeof x === 'string') return x.includes(v);
      if (x instanceof Set || x instanceof Map) return x.has(v);
      return dartIter(x).some((e) => e === v || (Array.isArray(e) && Array.isArray(v) && e.length === v.length && e.every((y, i) => y === v[i])));
    },
    __dadd: (x, v) => {
      if (x instanceof Set) x.add(v);
      else if (x instanceof Map && v && typeof v === 'object') x.set(v.key, v.value);
      else x.push(v);
      return x;
    },
    __dput: (x, k, v) => {
      if (x instanceof Map) x.set(k, v);
      else x[k] = v;
      return v;
    },
    __dget: (x, k) => {
      if (x instanceof Map) return x.has(k) ? x.get(k) : null;
      return x[k];
    },
  };
}

const methods = {
  length: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  isNotEmpty: (b) => ({ c: `(__len(${b.c}) !== 0)`, t: 'bool' }),
  toString: (b) => ({ c: `__dshow(${b.c})`, t: 'str' }),
  toUpperCase: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  toLowerCase: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  trim: (b) => ({ c: `String(${b.c}).trim()`, t: 'str' }),
  trimLeft: (b) => ({ c: `String(${b.c}).trimStart()`, t: 'str' }),
  trimRight: (b) => ({ c: `String(${b.c}).trimEnd()`, t: 'str' }),
  split: (b, args) => ({ c: `String(${b.c}).split(${args[0].c})`, t: 'any' }),
  join: (b, args) => ({ c: `__djoin(${b.c}, ${args[0] ? args[0].c : "''"})`, t: 'str' }),
  startsWith: (b, args) => ({ c: `String(${b.c}).startsWith(${args[0].c})`, t: 'bool' }),
  endsWith: (b, args) => ({ c: `String(${b.c}).endsWith(${args[0].c})`, t: 'bool' }),
  contains: (b, args) => ({ c: `__dcontains(${b.c}, ${args[0].c})`, t: 'bool' }),
  substring: (b, args) => ({ c: `(String(${b.c}).slice(${args[0].c}, ${args[1] ? args[1].c : 'undefined'}))`, t: 'str' }),
  replaceAll: (b, args) => ({ c: `String(${b.c}).split(${args[0].c}).join(${args[1].c})`, t: 'str' }),
  replaceFirst: (b, args) => ({ c: `String(${b.c}).replace(${args[0].c}, ${args[1].c})`, t: 'str' }),
  padLeft: (b, args) => ({ c: `String(${b.c}).padStart(${args[0].c}, ${args[1] ? args[1].c : "' '"})`, t: 'str' }),
  padRight: (b, args) => ({ c: `String(${b.c}).padEnd(${args[0].c}, ${args[1] ? args[1].c : "' '"})`, t: 'str' }),
  indexOf: (b, args) => ({ c: `(typeof ${b.c} === 'string' ? String(${b.c}).indexOf(${args[0].c}, ${args[1] ? args[1].c : '0'}) : __diter(${b.c}).indexOf(${args[0].c}))`, t: 'int' }),
  lastIndexOf: (b, args) => ({ c: `(typeof ${b.c} === 'string' ? String(${b.c}).lastIndexOf(${args[0].c}) : __diter(${b.c}).lastIndexOf(${args[0].c}))`, t: 'int' }),
  codeUnitAt: (b, args) => ({ c: `String(${b.c}).charCodeAt(${args[0].c})`, t: 'int' }),
  compareTo: (b, args) => ({ c: `(String(${b.c}) < String(${args[0].c}) ? -1 : String(${b.c}) > String(${args[0].c}) ? 1 : 0)`, t: 'int' }),
  add: (b, args) => ({ c: `(__dadd(${b.c}, ${args[0].c}), undefined)`, t: 'void' }),
  addAll: (b, args) => ({ c: `(__diter(${args[0].c}).forEach((__x) => __dadd(${b.c}, __x)), undefined)`, t: 'void' }),
  insert: (b, args) => ({ c: `(${b.c}.splice(${args[0].c}, 0, ${args[1].c}), undefined)`, t: 'void' }),
  remove: (b, args) => ({ c: `((x, v) => { if (x instanceof Map || x instanceof Set) return x.delete(v); const i = x.indexOf(v); if (i >= 0) { x.splice(i, 1); return true; } return false; })(${b.c}, ${args[0].c})`, t: 'bool' }),
  removeAt: (b, args) => ({ c: `${b.c}.splice(${args[0].c}, 1)[0]`, t: 'any' }),
  removeLast: (b) => ({ c: `${b.c}.pop()`, t: 'any' }),
  removeWhere: (b, args) => ({ c: `((x, f) => { for (let i = x.length - 1; i >= 0; i--) if (f(x[i])) x.splice(i, 1); return undefined; })(${b.c}, ${args[0].c})`, t: 'void' }),
  clear: (b) => ({ c: `((x) => { if (x instanceof Map || x instanceof Set) x.clear(); else x.length = 0; return undefined; })(${b.c})`, t: 'void' }),
  insertAll: (b, args) => ({ c: `(${b.c}.splice(${args[0].c}, 0, ...__diter(${args[1].c})), undefined)`, t: 'void' }),
  first: (b) => ({ c: `__diter(${b.c})[0]`, t: 'any' }),
  last: (b) => ({ c: `((__a) => __a[__a.length - 1])(__diter(${b.c}))`, t: 'any' }),
  elementAt: (b, args) => ({ c: `__diter(${b.c})[${args[0].c}]`, t: 'any' }),
  map: (b, args) => ({ c: `__diter(${b.c}).map(${args[0].c})`, t: 'any' }),
  where: (b, args) => ({ c: `__diter(${b.c}).filter(${args[0].c})`, t: 'any' }),
  forEach: (b, args) => ({ c: `(__diter(${b.c}).forEach(${args[0].c}), undefined)`, t: 'void' }),
  any: (b, args) => ({ c: `__diter(${b.c}).some(${args[0].c})`, t: 'bool' }),
  every: (b, args) => ({ c: `__diter(${b.c}).every(${args[0].c})`, t: 'bool' }),
  reduce: (b, args) => ({ c: `__diter(${b.c}).reduce(${args[0].c})`, t: 'any' }),
  fold: (b, args) => ({ c: `__diter(${b.c}).reduce((__acc, __v) => ${args[1].c}(__acc, __v), ${args[0].c})`, t: 'any' }),
  toList: (b) => ({ c: `__diter(${b.c}).slice()`, t: 'any' }),
  toSet: (b) => ({ c: `new Set(__diter(${b.c}))`, t: 'any' }),
  toUpperCase2: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  reversed: (b) => ({ c: `__diter(${b.c}).slice().reverse()`, t: 'any' }),
  skip: (b, args) => ({ c: `__diter(${b.c}).slice(${args[0].c})`, t: 'any' }),
  take: (b, args) => ({ c: `__diter(${b.c}).slice(0, ${args[0].c})`, t: 'any' }),
  sort: (b, args) => ({ c: `(${b.c}.sort(${args[0] ? args[0].c : '((a, b) => (a < b ? -1 : a > b ? 1 : 0))'}), undefined)`, t: 'void' }),
  keys: (b) => ({ c: `[...${b.c}.keys()]`, t: 'any' }),
  values: (b) => ({ c: `[...${b.c}.values()]`, t: 'any' }),
  entries: (b) => ({ c: `[...${b.c}.entries()].map(([k, v]) => { const e = [k, v]; e.key = k; e.value = v; return e; })`, t: 'any' }),
  containsKey: (b, args) => ({ c: `(${b.c} instanceof Map ? ${b.c}.has(${args[0].c}) : (${args[0].c} in Object(${b.c})))`, t: 'bool' }),
  putIfAbsent: (b, args) => ({ c: `((m, k, f) => { if (!m.has(k)) m.set(k, f()); return m.get(k); })(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'any' }),
  removeWhere2: () => null,
  abs: (b) => ({ c: `Math.abs(${b.c})`, t: 'any' }),
  toStringAsFixed: (b, args) => ({ c: `Number(${b.c}).toFixed(${args[0].c})`, t: 'str' }),
  round: (b) => ({ c: `Math.round(${b.c})`, t: 'int' }),
  floor: (b) => ({ c: `Math.floor(${b.c})`, t: 'int' }),
  ceil: (b) => ({ c: `Math.ceil(${b.c})`, t: 'int' }),
  toInt: (b) => ({ c: `Math.trunc(${b.c})`, t: 'int' }),
  toDouble: (b) => ({ c: `Number(${b.c})`, t: 'float' }),
  firstWhere: (b, args) => ({ c: `((a, f) => { const v = a.find(f); if (v === undefined) throw new Error('StateError: No element'); return v; })(__diter(${b.c}), ${args[0].c})`, t: 'any' }),
};

function parseDartBraceLiteral() {
  this.expect('{');
  this.parenDepth++;
  if (this.at('}')) {
    this.advance();
    this.parenDepth--;
    return { c: 'new Map()', t: 'any' };
  }
  const first = this.parseExpr();
  if (this.eat(':')) {
    const val = this.parseExpr();
    const pairs = [`[${first.c}, ${val.c}]`];
    while (this.eat(',')) {
      if (this.at('}')) break;
      const k = this.parseExpr();
      this.expect(':');
      const v = this.parseExpr();
      pairs.push(`[${k.c}, ${v.c}]`);
    }
    this.parenDepth--;
    this.expect('}');
    return { c: `new Map([${pairs.join(', ')}])`, t: 'any' };
  }
  const items = [first.c];
  while (this.eat(',')) {
    if (this.at('}')) break;
    items.push(this.parseExpr().c);
  }
  this.parenDepth--;
  this.expect('}');
  return { c: `new Set([${items.join(', ')}])`, t: 'any' };
}

function dartPre(src) {
  let s = src.replace(/<\?php|\?>/g, ' ');
  s = s.replace(/\bstdout\.write\s*\(/g, '__dwrite(');
  s = s.replace(/\bstdout\.writeln\s*\(/g, '__dwriteln(');
  s = s.replace(/\bstdin\.readLineSync\s*\(\s*\)/g, '__readLineSync()');
  s = s.replace(/\bint\.parse\s*\(/g, '__dparseInt(');
  s = s.replace(/\bint\.tryParse\s*\(/g, '__dtryParseInt(');
  s = s.replace(/\bdouble\.parse\s*\(/g, '__dparseDouble(');
  s = s.replace(/\bdouble\.tryParse\s*\(/g, '__dtryParseDouble(');
  return tokenize(s, { file: 'main.dart', singleIsString: true, templateExpr: true, hashComment: true });
}

export const dart = {
  id: 'dart',
  file: 'main.dart',
  tokenize: { singleIsString: true, templateExpr: true },
  preTokenize: dartPre,
  interp: function dartInterp(t) {
    if (t.t !== 'str') return null;
    return interpolate(this, t.text, { brace: false, dollarName: true, strFn: '__toStr' });
  },
  cStyleDecls: true,
  cLike: true,
  exprBodyArrow: true,
  javaLambdas: true,
  arrowLambda: '=>',
  forInKeyword: 'in',
  forInInside: true,
  importLine: 'import',
  parseBraceLiteral: parseDartBraceLiteral,
  fnHeader: cFnHeader,
  typeDeclKeywords: new Set(['class', 'mixin', 'extension']),
  parseTypeDecl: parseClassDecl,
  modifiers: new Set(['static', 'final', 'const', 'late', 'external', 'abstract', 'factory', 'covariant', 'required']),
  memberModifiers: new Set(['static', 'final', 'const', 'late', 'external', 'abstract', 'factory', 'covariant', 'override']),
  varKeywords: new Set(['var', 'final', 'const']),
  typedVarKeywords: new Set(['final', 'const']),
  allowUninitialized: true,
  explicitArrayTypes: true,
  nullableTypes: true,
  arrayTypes: true,
  bareProps: true,
  defaultFor: (kind) => (kind === 'int' ? '0' : kind === 'float' ? '0' : kind === 'bool' ? 'false' : kind === 'str' ? "''" : 'null'),
  bools: { true: 'true', false: 'false' },
  nulls: ['null'],
  nullAssertAll: true,
  allowSwitch: true,
  indexGet: (o, i) => `__dget(${o}, ${i})`,
  indexSet: (o, i, v) => `__dput(${o}, ${i}, ${v})`,
  memberHooks: {
    length: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
    isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
    isNotEmpty: (b) => ({ c: `(__len(${b.c}) !== 0)`, t: 'bool' }),
    keys: (b) => ({ c: `__dkeys(${b.c})`, t: 'any' }),
    values: (b) => ({ c: `__dvalues(${b.c})`, t: 'any' }),
    entries: (b) => ({ c: `__dentries(${b.c})`, t: 'any' }),
    first: (b) => ({ c: `__diter(${b.c})[0]`, t: 'any' }),
    last: (b) => ({ c: `((__a) => __a[__a.length - 1])(__diter(${b.c}))`, t: 'any' }),
    reversed: (b) => ({ c: `__diter(${b.c}).slice().reverse()`, t: 'any' }),
  },
  needMain: true,
  callMain: true,
  mainCallCode: 'main();',
  missingMain: 'manca la funzione main()',
  knownTypes: DART_TYPES,
  builtins: {
    print: (args) => ({ c: `__dprint(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    identical: (args) => ({ c: `(${args[0].c} === ${args[1].c})`, t: 'bool' }),
    max: (args) => ({ c: `Math.max(${args[0].c}, ${args[1].c})`, t: 'any' }),
    min: (args) => ({ c: `Math.min(${args[0].c}, ${args[1].c})`, t: 'any' }),
    sqrt: (args) => ({ c: `Math.sqrt(${args[0].c})`, t: 'float' }),
    pow: (args) => ({ c: `Math.pow(${args[0].c}, ${args[1].c})`, t: 'float' }),
    List: (args) => {
      if (args.some((a) => a.label === 'filled')) {
        const fill = args.find((a) => a.label === 'filled');
        const grow = args.find((a) => a.label === 'growable');
        void grow;
        return { c: `Array(Math.max(0, Math.trunc(Number(${args[0] ? args[0].c : '0'})))).fill(${fill ? fill.c : 'null'})`, t: 'any' };
      }
      return { c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' };
    },
    Map: () => ({ c: 'new Map()', t: 'any' }),
    Set: (args) => ({ c: args.length ? `new Set(__diter(${args[0].c}))` : 'new Set()', t: 'any' }),
    Iterable: (args) => ({ c: `__diter(${args[0].c})`, t: 'any' }),
    int: (args) => ({ c: args[0] ? `Math.trunc(Number(${args[0].c}))` : '0', t: 'int' }),
    double: (args) => ({ c: args[0] ? `Number(${args[0].c})` : '0', t: 'float' }),
    num: (args) => ({ c: `Number(${args[0] ? args[0].c : '0'})`, t: 'float' }),
    String: (args) => ({ c: args[0] ? `__dshow(${args[0].c})` : "''", t: 'str' }),
    bool: () => ({ c: 'false', t: 'bool' }),
  },
  methods,
  runtimeGlobals: (api) => {
    const g = dartGlobals(api);
    g.__dtryParseInt = (s) => {
      const n = parseInt(String(s).trim(), 10);
      return Number.isNaN(n) ? null : n;
    };
    g.__dtryParseDouble = (s) => {
      const n = Number(String(s).trim());
      return Number.isNaN(n) ? null : n;
    };
    return g;
  },
};

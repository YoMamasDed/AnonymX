import { cFnHeader, parseClassDecl } from './cstyle.js';

const JAVA_TYPES = new Set([
  'byte', 'short', 'int', 'long', 'float', 'double', 'boolean', 'char', 'void', 'var',
  'String', 'Integer', 'Long', 'Double', 'Float', 'Boolean', 'Character', 'Byte', 'Short', 'Number', 'Object',
  'Math', 'System', 'Arrays', 'Collections', 'StringBuilder', 'StringBuffer', 'List', 'ArrayList', 'LinkedList',
  'Map', 'HashMap', 'TreeMap', 'LinkedHashMap', 'Set', 'HashSet', 'TreeSet', 'LinkedHashSet', 'Queue', 'Deque', 'ArrayDeque',
  'Iterator', 'Optional', 'Scanner', 'Exception', 'RuntimeException', 'IllegalArgumentException', 'IllegalStateException',
  'NullPointerException', 'IndexOutOfBoundsException', 'ArithmeticException', 'UnsupportedOperationException', 'Error', 'Throwable',
  'Comparable', 'Iterable', 'Collection', 'Thread', 'Stream', 'Collectors', 'Function', 'BiFunction', 'Predicate', 'Consumer', 'Supplier',
]);

function jstr(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return '[' + v.map((x) => (x === null || x === undefined ? 'null' : String(x))).join(', ') + ']';
  return String(v);
}

function jerr(name) {
  function E(msg) {
    this.message = msg === undefined || msg === null ? '' : String(msg);
    this.name = name;
  }
  E.prototype = Object.create(Error.prototype);
  E.prototype.constructor = E;
  E.prototype.toString = function () {
    return this.message ? `${name}: ${this.message}` : name;
  };
  E.prototype.getMessage = function () {
    return this.message;
  };
  return E;
}

function javaGlobals(api) {
  const out = (s) => api.write(s);
  const println = (...a) => api.writeln(a.map(jstr).join(' '));
  const print = (...a) => api.write(a.map(jstr).join(' '));
  const printf = (fmt, ...a) => api.write(api.formatPrintf(String(fmt).replace(/%n/g, '\n'), a));
  const stream = { println, print, printf };
  return {
    __sys: { out: stream, err: stream },
    __jget: (x, k) => {
      if (x instanceof Map) return x.has(k) ? x.get(k) : null;
      if (Array.isArray(x) || typeof x === 'string') return x[k];
      return x === null || x === undefined ? null : x[k];
    },
    __jset: (x, k, v) => {
      if (x instanceof Map) return x.set(k, v);
      x[k] = v;
      return v;
    },
    __jadd: (x, ...v) => {
      if (x instanceof Set) v.forEach((i) => x.add(i));
      else if (x instanceof Map && v.length === 2) x.set(v[0], v[1]);
      else if (Array.isArray(x)) x.push(...v);
      return true;
    },
    __jremove: (x, k) => {
      if (x instanceof Map) return x.delete(k) ? x.get(k) : null;
      if (x instanceof Set) return x.delete(k);
      if (Array.isArray(x)) {
        if (typeof k === 'number') return x.splice(k, 1)[0];
        const i = x.indexOf(k);
        if (i >= 0) return x.splice(i, 1)[0];
        return null;
      }
      if (typeof x === 'string') return x.replace(String(k), '');
      return null;
    },
    __jput: (x, k, v) => {
      const old = x instanceof Map && x.has(k) ? x.get(k) : null;
      x.set(k, v);
      return old;
    },
    __jentries: (x) => {
      if (!(x instanceof Map)) return [];
      return [...x.entries()].map(([k, v]) => ({
        key: k,
        value: v,
        getKey: () => k,
        getValue: () => v,
        toString: () => `${k}=${v}`,
      }));
    },
    __jkeys: (x) => (x instanceof Map ? [...x.keys()] : []),
    __jvalues: (x) => (x instanceof Map ? [...x.values()] : x instanceof Set ? [...x.values()] : []),
    __jindexOf: (x, v, last) => {
      if (x instanceof Map) return [...x.keys()].indexOf(v);
      if (x instanceof Set) return [...x.values()].indexOf(v);
      if (typeof x === 'string' && typeof v === 'string') return last ? x.lastIndexOf(v) : x.indexOf(v);
      if (Array.isArray(x)) return last ? x.lastIndexOf(v) : x.indexOf(v);
      return -1;
    },
    __jjoin: (arr, sep) => (Array.isArray(arr) ? arr.map(jstr).join(sep === undefined ? ', ' : String(sep)) : jstr(arr)),
    __jarr: (arr) => (Array.isArray(arr) ? arr : [...arr]),
    __jformat: (fmt, args) => api.formatPrintf(String(fmt).replace(/%n/g, '\n'), args),
    __jexit: () => {
      const e = new Error('uscita');
      e.__exit = true;
      throw e;
    },
  };
}

function javaTypes() {
  const types = {};
  const E = jerr;
  const arr = [];
  function StringC(v) {
    if (v === undefined) return '';
    return jstr(v);
  }
  StringC.__plain = true;
  StringC.valueOf = (v) => jstr(v);
  StringC.format = (fmt, ...args) => javaFormat(String(fmt).replace(/%n/g, '\n'), args);
  StringC.join = (sep, ...items) => items.map(jstr).join(String(sep));
  StringC.copyValueOf = (a) => (Array.isArray(a) ? a.join('') : String(a));
  types.String = StringC;
  function Integer(v) {
    return Math.trunc(Number(v));
  }
  Integer.__plain = true;
  Integer.parseInt = (s, radix) => {
    const n = parseInt(String(s).trim(), radix === undefined ? 10 : Number(radix));
    if (Number.isNaN(n)) throw new Error(`NumberFormatException: For input string: "${s}"`);
    return n;
  };
  Integer.valueOf = (v) => Math.trunc(Number(v));
  Integer.toString = (v, radix) => Math.trunc(Number(v)).toString(radix === undefined ? 10 : Number(radix));
  Integer.MAX_VALUE = 2147483647;
  Integer.MIN_VALUE = -2147483648;
  Integer.compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  types.Integer = Integer;
  function Double(v) {
    return Number(v);
  }
  Double.__plain = true;
  Double.parseDouble = (s) => {
    const n = Number(String(s).trim());
    if (Number.isNaN(n)) throw new Error(`NumberFormatException: For input string: "${s}"`);
    return n;
  };
  Double.valueOf = (v) => Number(v);
  Double.toString = (v) => String(Number(v));
  Double.isNaN = (v) => Number.isNaN(Number(v));
  Double.MAX_VALUE = Number.MAX_VALUE;
  types.Double = Double;
  types.Float = Double;
  types.Long = Integer;
  types.Short = Integer;
  types.Byte = Integer;
  function BooleanC(v) {
    return !!v;
  }
  BooleanC.__plain = true;
  BooleanC.parseBoolean = (s) => String(s).toLowerCase() === 'true';
  BooleanC.valueOf = (v) => !!v;
  BooleanC.toString = (v) => (v ? 'true' : 'false');
  BooleanC.TRUE = true;
  BooleanC.FALSE = false;
  types.Boolean = BooleanC;
  function Character(v) {
    return typeof v === 'number' ? String.fromCharCode(v) : String(v).slice(0, 1);
  }
  Character.__plain = true;
  Character.toUpperCase = (ch) => String(ch).toUpperCase();
  Character.toLowerCase = (ch) => String(ch).toLowerCase();
  Character.isDigit = (ch) => /^[0-9]$/.test(typeof ch === 'number' ? String.fromCharCode(ch) : String(ch));
  Character.isLetter = (ch) => /^[A-Za-z]$/.test(typeof ch === 'number' ? String.fromCharCode(ch) : String(ch));
  types.Character = Character;
  types.Math = {
    PI: Math.PI,
    E: Math.E,
    abs: Math.abs,
    max: Math.max,
    min: Math.min,
    pow: Math.pow,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    floor: Math.floor,
    ceil: Math.ceil,
    round: Math.round,
    random: Math.random,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    log: Math.log,
    log10: Math.log10,
    exp: Math.exp,
  };
  types.Arrays = {
    toString: (a) => '[' + (Array.isArray(a) ? a.map(jstr).join(', ') : jstr(a)) + ']',
    sort: (a) => {
      a.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      return undefined;
    },
    fill: (a, v) => {
      a.fill(v);
      return undefined;
    },
    copyOf: (a, n) => a.slice(0, Number(n)),
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    asList: (...a) => a,
  };
  types.Collections = {
    sort: (a) => {
      a.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      return undefined;
    },
    reverse: (a) => {
      a.reverse();
      return undefined;
    },
    max: (a) => Math.max(...a),
    min: (a) => Math.min(...a),
    frequency: (a, v) => a.filter((x) => x === v).length,
  };
  function StringBuilder(v) {
    this.parts = v === undefined ? [] : [String(v)];
    this.append = (x) => {
      this.parts.push(jstr(x));
      return this;
    };
    this.toString = () => this.parts.join('');
    this.length = () => this.parts.join('').length;
    this.reverse = () => {
      this.parts = [this.parts.join('').split('').reverse().join('')];
      return this;
    };
  }
  types.StringBuilder = StringBuilder;
  types.StringBuffer = StringBuilder;
  types.Object = function Object() {};
  types.Object.prototype.toString = function () {
    return '[object Object]';
  };
  for (const name of ['Exception', 'RuntimeException', 'IllegalArgumentException', 'IllegalStateException', 'NullPointerException', 'IndexOutOfBoundsException', 'ArithmeticException', 'UnsupportedOperationException', 'Error', 'NumberFormatException', 'NoSuchElementException']) {
    types[name] = E(name);
  }
  types.Arrays = types.Arrays;
  void arr;
  return types;
}

function javaFormat(fmt, args) {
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
    const m = /^%(?:(\d+)\$)?([-+ 0,(]*)(\d+)?(?:\.(\d+))?([a-zA-Z])/.exec(fmt.slice(i));
    if (!m) {
      out += ch;
      i++;
      continue;
    }
    i += m[0].length;
    const flags = m[2] || '';
    const width = m[3] ? parseInt(m[3], 10) : 0;
    const prec = m[4] !== undefined ? parseInt(m[4], 10) : null;
    const conv = m[5];
    const value = args[ai++];
    let s;
    if (conv === 'd' || conv === 'o' || conv === 'x' || conv === 'X') {
      const n = Math.trunc(Number(value) || 0);
      s = conv === 'd' ? String(n) : conv === 'o' ? n.toString(8) : conv === 'x' ? n.toString(16) : n.toString(16).toUpperCase();
    } else if (conv === 'f' || conv === 'e' || conv === 'E' || conv === 'g' || conv === 'G') {
      const n = Number(value) || 0;
      s = conv === 'f' ? n.toFixed(prec === null ? 6 : prec) : conv === 'e' || conv === 'E' ? n.toExponential(prec === null ? 6 : prec) : String(n);
      if (conv === 'E' || conv === 'G') s = s.toUpperCase();
    } else if (conv === 's' || conv === 'S') {
      s = jstr(value);
      if (prec !== null) s = s.slice(0, prec);
      if (conv === 'S') s = s.toUpperCase();
    } else if (conv === 'c') s = typeof value === 'number' ? String.fromCharCode(value) : String(value).slice(0, 1);
    else if (conv === 'b' || conv === 'B') s = value === null || value === undefined ? 'false' : typeof value === 'boolean' ? String(value) : 'true';
    else s = jstr(value);
    if (flags.includes(',') && (conv === 'd' || conv === 'f')) {
      const neg = s.startsWith('-');
      const body = neg ? s.slice(1) : s;
      const dot = body.indexOf('.');
      const ip = dot >= 0 ? body.slice(0, dot) : body;
      const fp = dot >= 0 ? body.slice(dot) : '';
      s = (neg ? '-' : '') + ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + fp;
    }
    if (width > s.length) {
      if (flags.includes('-')) s = s.padEnd(width, ' ');
      else if (flags.includes('0') && !flags.includes('-') && conv !== 's' && conv !== 'S') {
        if (/^[-+]/.test(s)) s = s[0] + s.slice(1).padStart(width - 1, '0');
        else s = s.padStart(width, '0');
      } else s = s.padStart(width, ' ');
    }
    if (flags.includes('+') && /^[0-9]/.test(s)) s = '+' + s;
    out += s;
  }
  return out;
}

const methods = {
  length: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  size: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  charAt: (b, args) => ({ c: `${b.c}[${args[0].c}]`, t: 'str' }),
  substring: (b, args) => ({ c: args[1] ? `${b.c}.slice(${args[0].c}, ${args[1].c})` : `${b.c}.slice(${args[0].c})`, t: 'str' }),
  toUpperCase: (b) => ({ c: `${b.c}.toUpperCase()`, t: 'str' }),
  toLowerCase: (b) => ({ c: `${b.c}.toLowerCase()`, t: 'str' }),
  trim: (b) => ({ c: `${b.c}.trim()`, t: 'str' }),
  strip: (b) => ({ c: `${b.c}.trim()`, t: 'str' }),
  equals: (b, args) => ({ c: `__eq(${b.c}, ${args[0].c})`, t: 'bool' }),
  equalsIgnoreCase: (b, args) => ({ c: `(String(${b.c}).toLowerCase() === String(${args[0].c}).toLowerCase())`, t: 'bool' }),
  contains: (b, args) => ({ c: `__contains(${b.c}, ${args[0].c})`, t: 'bool' }),
  startsWith: (b, args) => ({ c: `${b.c}.startsWith(${args[0].c})`, t: 'bool' }),
  endsWith: (b, args) => ({ c: `${b.c}.endsWith(${args[0].c})`, t: 'bool' }),
  indexOf: (b, args) => ({ c: `__jindexOf(${b.c}, ${args[0].c})`, t: 'int' }),
  lastIndexOf: (b, args) => ({ c: `__jindexOf(${b.c}, ${args[0].c}, true)`, t: 'int' }),
  replace: (b, args) => ({ c: `${b.c}.split(${args[0].c}).join(${args[1].c})`, t: 'str' }),
  split: (b, args) => ({ c: `${b.c}.split(${args[0].c})`, t: 'any' }),
  concat: (b, args) => ({ c: `__concat(${b.c}, ${args[0].c})`, t: 'str' }),
  toString: (b) => ({ c: `__toStr(${b.c})`, t: 'str' }),
  compareTo: (b, args) => ({ c: `(String(${b.c}) < String(${args[0].c}) ? -1 : String(${b.c}) > String(${args[0].c}) ? 1 : 0)`, t: 'int' }),
  abs: (b) => ({ c: `Math.abs(${b.c})`, t: 'any' }),
  intValue: (b) => ({ c: `Math.trunc(Number(${b.c}))`, t: 'int' }),
  doubleValue: (b) => ({ c: `Number(${b.c})`, t: 'float' }),
  add: (b, args) => ({ c: `__jadd(${b.c}, ${args.map((a) => a.c).join(', ')})`, t: 'bool' }),
  get: (b, args) => ({ c: `__jget(${b.c}, ${args[0].c})`, t: 'any' }),
  set: (b, args) => ({ c: `__jset(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'any' }),
  put: (b, args) => ({ c: `__jput(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'any' }),
  remove: (b, args) => ({ c: `__jremove(${b.c}, ${args[0].c})`, t: 'any' }),
  containsKey: (b, args) => ({ c: `(${b.c} instanceof Map ? ${b.c}.has(${args[0].c}) : __contains(${b.c}, ${args[0].c}))`, t: 'bool' }),
  keySet: (b) => ({ c: `__jkeys(${b.c})`, t: 'any' }),
  values: (b) => ({ c: `__jvalues(${b.c})`, t: 'any' }),
  entrySet: (b) => ({ c: `__jentries(${b.c})`, t: 'any' }),
  getKey: (b) => ({ c: `${b.c}.getKey()`, t: 'any' }),
  getValue: (b) => ({ c: `${b.c}.getValue()`, t: 'any' }),
  clear: (b) => ({ c: `(__len(${b.c}) >= 0 && (${b.c} instanceof Map || ${b.c} instanceof Set ? ${b.c}.clear() : Array.isArray(${b.c}) ? (${b.c}.length = 0) : null), undefined)`, t: 'void' }),
  addAll: (b, args) => ({ c: `(__iter(${args[0].c}).forEach((__x) => __jadd(${b.c}, __x)), true)`, t: 'bool' }),
  append: (b, args) => ({ c: `${b.c}.append(${args[0].c})`, t: 'any' }),
  push: (b, args) => ({ c: `__jadd(${b.c}, ${args[0].c})`, t: 'any' }),
  pop: (b) => ({ c: `${b.c}.pop()`, t: 'any' }),
  peek: (b) => ({ c: `${b.c}[${b.c}.length - 1]`, t: 'any' }),
  hasNext: (b) => ({ c: `(${b.c}.__i < ${b.c}.length)`, t: 'bool' }),
  next: (b) => ({ c: `${b.c}[${b.c}.__i++]`, t: 'any' }),
  stream: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  map: (b, args) => ({ c: `__iter(${b.c}).map(${args[0].c})`, t: 'any' }),
  filter: (b, args) => ({ c: `__iter(${b.c}).filter(${args[0].c})`, t: 'any' }),
  forEach: (b, args) => ({ c: `__iter(${b.c}).forEach(${args[0].c})`, t: 'void' }),
  count: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  sorted: (b) => ({ c: `__sort(__iter(${b.c}))`, t: 'any' }),
  sum: (b) => ({ c: `__sum(${b.c})`, t: 'any' }),
  toArray: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  reduce: (b, args) => ({ c: `__iter(${b.c}).reduce(${args[0].c}, ${args[1].c})`, t: 'any' }),
  collect: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  orElse: (b, args) => ({ c: `(${b.c} === null || ${b.c} === undefined ? ${args[0].c} : ${b.c})`, t: 'any' }),
  orElseThrow: (b) => ({ c: `__nn(${b.c})`, t: 'any' }),
  isPresent: (b) => ({ c: `(${b.c} !== null && ${b.c} !== undefined)`, t: 'bool' }),
  compare: (b, args) => ({ c: `(${b.c} < ${args[0].c} ? -1 : ${b.c} > ${args[0].c} ? 1 : 0)`, t: 'int' }),
};

const builtins = {
  println: (args) => ({ c: `__sys.out.println(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  print: (args) => ({ c: `__sys.out.print(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  printf: (args) => ({ c: `__sys.out.printf(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  Integer: {},
};

delete builtins.Integer;

export const java = {
  id: 'java',
  file: 'Main.java',
  importLine: 'import',
  importAlso: new Set(['package']),
  modifiers: new Set(['public', 'private', 'protected', 'static', 'final', 'abstract', 'synchronized', 'native', 'strictfp', 'sealed', 'non-sealed']),
  memberModifiers: new Set(['public', 'private', 'protected', 'static', 'final', 'abstract', 'synchronized', 'native', 'strictfp', 'transient', 'volatile', 'default', 'sealed']),
  atAttributes: true,
  typeDeclKeywords: new Set(['class', 'interface', 'enum', 'record']),
  enumAsClass: true,
  parseTypeDecl: parseClassDecl,
  cStyleDecls: true,
  cLike: true,
  explicitArrayTypes: true,
  dotTypes: true,
  braceArrays: true,
  newExpr: true,
  allowUninitialized: true,
  fnHeader: cFnHeader,
  defaultFor: (kind) => (kind === 'int' ? '0' : kind === 'float' ? '0' : kind === 'bool' ? 'false' : kind === 'str' ? "''" : 'null'),
  bools: { true: 'true', false: 'false' },
  nulls: ['null'],
  allowSwitch: true,
  classScopeCalls: true,
  forInKeyword: ':',
  tryStmt: true,
  intDivision: true,
  thisNames: new Set(['this']),
  ctorNames: new Set(['Main']),
  idAlias: { System: { c: '__sys', t: 'any' } },
  newMap: {
    ArrayList: () => '[]',
    LinkedList: () => '[]',
    List: () => '[]',
    HashMap: () => 'new Map()',
    LinkedHashMap: () => 'new Map()',
    TreeMap: () => 'new Map()',
    Map: () => 'new Map()',
    HashSet: () => 'new Set()',
    LinkedHashSet: () => 'new Set()',
    TreeSet: () => 'new Set()',
    Set: () => 'new Set()',
    ArrayDeque: () => '[]',
    Queue: () => '[]',
    Deque: () => '[]',
    Stack: () => '[]',
  },
  needMain: true,
  callMain: true,
  mainCallCode: function mainCall() {
    return this.mainClass ? `__types.${this.mainClass}.main();` : 'main();';
  },
  missingMain: 'manca il metodo main()',
  throwsTypes: [],
  builtins,
  methods,
  runtimeGlobals: javaGlobals,
  runtimeTypes: javaTypes,
  knownTypes: JAVA_TYPES,
  typeStart: (t, c) => {
    if (t.t === 'id' && (JAVA_TYPES.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
  javaLambdas: true,
  paramStyle: '()',
};

import { cFnHeader, parseClassDecl } from './cstyle.js';
import { tokenize } from './clike.js';
import { interpolate } from './interp.js';

const CS_TYPES = new Set([
  'sbyte', 'byte', 'short', 'ushort', 'int', 'uint', 'long', 'ulong', 'float', 'double', 'decimal', 'bool', 'char', 'string', 'object', 'void', 'var', 'dynamic', 'nint', 'nuint',
  'String', 'Int32', 'Int64', 'Double', 'Single', 'Boolean', 'Char', 'Object', 'Decimal', 'Math', 'Console', 'Convert', 'StringBuilder', 'Array', 'Random', 'DateTime', 'TimeSpan', 'Guid',
  'List', 'Dictionary', 'HashSet', 'Queue', 'Stack', 'LinkedList', 'SortedList', 'SortedSet', 'IEnumerable', 'IList', 'ICollection', 'IDictionary', 'IReadOnlyList', 'KeyValuePair',
  'Exception', 'ArgumentException', 'ArgumentNullException', 'InvalidOperationException', 'DivideByZeroException', 'IndexOutOfRangeException', 'FormatException', 'NullReferenceException', 'NotSupportedException', 'NotImplementedException', 'OverflowException', 'KeyNotFoundException', 'SystemException', 'ApplicationException', 'Task', 'Action', 'Func', 'Tuple', 'ValueTuple', 'Span',
]);

function cstr(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (Array.isArray(v)) return v.map(cstr).join(' ');
  return String(v);
}

function csGlobals(api) {
  const write = (s) => api.write(s);
  const writeLine = (s) => api.writeln(s === undefined ? '' : String(s));
  const consoleObj = {
    Write: (v) => write(cstr(v)),
    WriteLine: (...a) => writeLine(a.length ? a.map(cstr).join(' ') : ''),
    ReadLine: () => api.readLineSync(),
    Read: () => {
      const s = api.readLineSync();
      return s && s.length ? s.charCodeAt(0) : -1;
    },
  };
  const pad = (s, w, ch, right) => {
    const str = String(s);
    return right ? str.padEnd(w, ch || ' ') : str.padStart(w, ch || ' ');
  };
  const csFormat = (fmt, args) => {
    let ai = 0;
    let out = '';
    let i = 0;
    const f = String(fmt);
    while (i < f.length) {
      const ch = f[i];
      if (ch === '{') {
        if (f[i + 1] === '{') {
          out += '{';
          i += 2;
          continue;
        }
        const end = f.indexOf('}', i);
        if (end < 0) {
          out += ch;
          i++;
          continue;
        }
        const spec = f.slice(i + 1, end);
        const m = /^(\d+)(?:\s*,\s*(-?\d+))?(?::(.+))?$/.exec(spec);
        i = end + 1;
        if (!m) continue;
        let val = args[Number(m[1])];
        let sval;
        const code = m[3] || '';
        if (/^[dD]\d*$/.test(code)) sval = String(Math.trunc(Number(val))).padStart(code.length > 1 ? Number(code.slice(1)) : 0, '0');
        else if (/^[xX]\d*$/.test(code)) {
          sval = Math.trunc(Number(val)).toString(16).padStart(code.length > 1 ? Number(code.slice(1)) : 0, '0');
          if (code[0] === 'X') sval = sval.toUpperCase();
        } else if (code === '') sval = cstr(val);
        else if (/^[fF]\d*$/.test(code)) sval = Number(val).toFixed(code.length > 1 ? Number(code.slice(1)) : 2);
        else if (/^[nN]$/.test(code)) sval = Number(val).toLocaleString('en-US');
        else if (/^[eE]\d*$/.test(code)) sval = Number(val).toExponential(code.length > 1 ? Number(code.slice(1)) : 6);
        else if (/^0+\d*$/.test(code)) sval = String(val).padStart(code.length, '0');
        else sval = cstr(val);
        if (m[2] !== undefined) {
          const w = Number(m[2]);
          sval = w < 0 ? pad(sval, -w, ' ', true) : pad(sval, w, ' ', false);
        }
        out += sval;
        continue;
      }
      if (ch === '}' && f[i + 1] === '}') {
        out += '}';
        i += 2;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  };
  const fmtOne = (val, align, code) => {
    let s;
    const c = code || '';
    if (!c || c === 'g' || c === 'G') s = cstr(val);
    else if (/^[dD]\d*$/.test(c)) s = String(Math.trunc(Number(val))).padStart(c.length > 1 ? Number(c.slice(1)) : 0, '0');
    else if (/^[xX]\d*$/.test(c)) {
      s = Math.trunc(Number(val)).toString(16).padStart(c.length > 1 ? Number(c.slice(1)) : 0, '0');
      if (c[0] === 'X') s = s.toUpperCase();
    } else if (/^[nN]$/.test(c)) s = Number(val).toLocaleString('en-US');
    else if (/^[fF]\d*$/.test(c)) s = Number(val).toFixed(c.length > 1 ? Number(c.slice(1)) : 2);
    else if (/^[eE]\d*$/.test(c)) s = Number(val).toExponential(c.length > 1 ? Number(c.slice(1)) : 6);
    else if (/^0+\d*$/.test(c)) s = String(val).padStart(c.length, '0');
    else s = cstr(val);
    if (align !== null && align !== undefined) {
      const w = Number(align);
      s = w < 0 ? s.padEnd(-w, ' ') : s.padStart(w, ' ');
    }
    return s;
  };
  return {
    __console: consoleObj,
    __csstr: cstr,
    __csfmt1: fmtOne,
    __csformat: csFormat,
    __csjoin: (sep, ...a) => a.map(cstr).join(String(sep)),
    __cslist: (x) => (Array.isArray(x) ? x : [...x]),
    __csdict: (x) => (x instanceof Map ? x : new Map()),
    __csset: (x) => (x instanceof Set ? x : new Set()),
    __csentries: (x) => {
      if (!(x instanceof Map)) return [];
      return [...x.entries()].map(([k, v]) => ({ Key: k, Value: v }));
    },
    __csiter: (x) => (x instanceof Map ? [...x.entries()].map(([k, v]) => ({ Key: k, Value: v })) : api.iter(x)),
    __cskey: (x, k) => {
      if (x instanceof Map) return x.has(k) ? x.get(k) : null;
      return x === null || x === undefined ? null : x[k];
    },
    __cssetkey: (x, k, v) => {
      if (x instanceof Map) x.set(k, v);
      else x[k] = v;
      return v;
    },
    __cshas: (x, k) => (x instanceof Map || x instanceof Set ? x.has(k) : Array.isArray(x) ? x.includes(k) : typeof x === 'string' ? x.includes(String(k)) : false),
    __csadd: (x, ...v) => {
      if (x instanceof Set) v.forEach((i) => x.add(i));
      else if (x instanceof Map && v.length === 2) x.set(v[0], v[1]);
      else if (Array.isArray(x)) x.push(...v);
      return undefined;
    },
    __csremove: (x, k) => {
      if (x instanceof Map) return x.delete(k);
      if (x instanceof Set) return x.delete(k);
      if (Array.isArray(x)) {
        const i = x.indexOf(k);
        if (i >= 0) {
          x.splice(i, 1);
          return true;
        }
        return false;
      }
      return false;
    },
    __csindex: (x, k) => {
      if (x instanceof Map) return x.has(k) ? x.get(k) : null;
      if (x instanceof Set) return k;
      return null;
    },
    __csindexset: (x, k, v) => {
      if (Array.isArray(x)) {
        while (x.length <= k) x.push(0);
        x[k] = v;
      } else if (x instanceof Map) x.set(k, v);
      return v;
    },
    __csreadline: () => api.readLineSync(),
    __csreadkey: () => api.tokenSync(),
    __csrand: (min, max) => {
      if (max === undefined) return Math.floor(Math.random() * min);
      return Math.floor(Math.random() * (max - min)) + min;
    },
  };
}

function csTypes(api) {
  const types = {};
  const E = (name) => {
    function Err(msg) {
      this.message = msg === undefined || msg === null ? '' : String(msg);
      this.Message = this.message;
      this.name = name;
    }
    Err.prototype = Object.create(Error.prototype);
    Err.prototype.constructor = Err;
    return Err;
  };
  const fmt = (f, a) => api.formatPrintf ? csFormatBridge(String(f), a) : String(f);
  void fmt;
  function IntC(v) {
    return Math.trunc(Number(v));
  }
  function DoubleC(v) {
    return Number(v);
  }
  function BoolC(v) {
    return !!v;
  }
  function StrC(v) {
    return cstr(v);
  }
  function CharC(v) {
    return typeof v === 'number' ? String.fromCharCode(v) : String(v).slice(0, 1);
  }
  const withParse = (fn, parse, tryParse) => {
    fn.Parse = parse;
    fn.TryParse = tryParse || ((s, out) => {
      const n = parse(s);
      if (Number.isNaN(n) || n === null) return false;
      if (typeof out === 'function') out(n);
      return true;
    });
    return fn;
  };
  const parseIntStrict = (s) => {
    const n = parseInt(String(s).trim(), 10);
    if (Number.isNaN(n)) throw new (E('FormatException'))(`The input string '${s}' was not in a correct format.`);
    return n;
  };
  const parseDoubleStrict = (s) => {
    const n = Number(String(s).trim().replace(',', '.'));
    if (Number.isNaN(n)) throw new (E('FormatException'))(`The input string '${s}' was not in a correct format.`);
    return n;
  };
  types.int = withParse(IntC, parseIntStrict);
  types.Int32 = withParse(IntC, parseIntStrict);
  types.long = withParse(IntC, parseIntStrict);
  types.Int64 = types.long;
  types.short = withParse(IntC, parseIntStrict);
  types.byte = types.short;
  types.uint = withParse(IntC, parseIntStrict);
  types.double = withParse(DoubleC, parseDoubleStrict);
  types.Double = types.double;
  types.float = types.double;
  types.Single = types.double;
  types.decimal = types.double;
  types.bool = withParse(BoolC, (s) => String(s).trim().toLowerCase() === 'true');
  types.Boolean = types.bool;
  types.char = withParse(CharC, (s) => String(s).charCodeAt(0));
  types.Char = types.char;
  types.string = StrC;
  types.String = StrC;
  StrC.__plain = true;
  StrC.Format = (f, ...a) => csFormatBridge(String(f), a);
  StrC.Join = (sep, ...a) => a.flat().map(cstr).join(String(sep));
  StrC.IsNullOrEmpty = (s) => s === null || s === undefined || String(s) === '';
  StrC.IsNullOrWhiteSpace = (s) => s === null || s === undefined || String(s).trim() === '';
  StrC.Compare = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  StrC.Concat = (...a) => a.map(cstr).join('');
  function SB(v) {
    this.parts = v === undefined ? [] : [String(v)];
    this.Append = (x) => {
      this.parts.push(cstr(x));
      return this;
    };
    this.AppendLine = (x) => {
      this.parts.push((x === undefined ? '' : cstr(x)) + '\n');
      return this;
    };
    this.ToString = () => this.parts.join('');
    this.toString = this.ToString;
    this.Clear = () => {
      this.parts = [];
      return this;
    };
  }
  types.StringBuilder = SB;
  types.Math = {
    PI: Math.PI,
    E: Math.E,
    Max: (a, b) => Math.max(a, b),
    Min: (a, b) => Math.min(a, b),
    Abs: (a) => Math.abs(a),
    Pow: (a, b) => Math.pow(a, b),
    Sqrt: (a) => Math.sqrt(a),
    Floor: (a) => Math.floor(a),
    Ceiling: (a) => Math.ceil(a),
    Round: (a, d) => (d === undefined ? Math.round(a) : Math.round(Number(a) * 10 ** d) / 10 ** d),
    Sin: Math.sin,
    Cos: Math.cos,
    Tan: Math.tan,
    Log: Math.log,
    Log10: Math.log10,
    Exp: Math.exp,
  };
  types.Convert = {
    ToInt32: (v) => parseIntStrict(v),
    ToInt64: (v) => parseIntStrict(v),
    ToDouble: (v) => parseDoubleStrict(v),
    ToString: (v) => cstr(v),
    ToBoolean: (v) => (typeof v === 'string' ? v.trim().toLowerCase() === 'true' : !!v),
    ToChar: (v) => (typeof v === 'number' ? String.fromCharCode(v) : String(v).slice(0, 1)),
  };
  types.Random = function Random(seed) {
    let s = (Number(seed) || Date.now()) >>> 0;
    this.Next = (a, b) => {
      s = (s * 1103515245 + 12345) >>> 0;
      const r = s / 4294967296;
      if (a === undefined) return Math.floor(r * 2147483647);
      if (b === undefined) return Math.floor(r * (a + 1));
      return Math.floor(r * (b - a)) + a;
    };
    this.NextDouble = () => {
      this.Next();
      return (s % 100000) / 100000;
    };
  };
  function OpenArr(...a) {
    return Array.isArray(a[0]) ? a[0] : a;
  }
  types.Array = OpenArr;
  OpenArr.Sort = (a) => {
    a.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  };
  OpenArr.Reverse = (a) => {
    a.reverse();
  };
  types.Object = function Object() {};
  for (const name of ['Exception', 'ArgumentException', 'ArgumentNullException', 'InvalidOperationException', 'DivideByZeroException', 'IndexOutOfRangeException', 'FormatException', 'NullReferenceException', 'NotSupportedException', 'NotImplementedException', 'OverflowException', 'KeyNotFoundException', 'SystemException', 'ApplicationException', 'Error']) {
    types[name] = E(name);
  }
  return types;
}

function csFormatBridge(fmt, args) {
  let ai = 0;
  return String(fmt).replace(/\{(\d+)(?:\s*,\s*(-?\d+))?(?::([^}]+))?\}/g, (_, idx, align, code) => {
    const val = args[Number(idx)];
    let s;
    const c = code || '';
    if (!c || /^[gG]$/.test(c)) s = cstr(val);
    else if (/^[dD]\d*$/.test(c)) s = String(Math.trunc(Number(val))).padStart(c.length > 1 ? Number(c.slice(1)) : 0, '0');
    else if (/^[xX]\d*$/.test(c)) {
      s = Math.trunc(Number(val)).toString(16).padStart(c.length > 1 ? Number(c.slice(1)) : 0, '0');
      if (c[0] === 'X') s = s.toUpperCase();
    } else if (/^[fF]\d*$/.test(c)) s = Number(val).toFixed(c.length > 1 ? Number(c.slice(1)) : 2);
    else if (/^[nN]$/.test(c)) s = Number(val).toLocaleString('en-US');
    else if (/^[eE]\d*$/.test(c)) s = Number(val).toExponential(c.length > 1 ? Number(c.slice(1)) : 6);
    else if (/^0+\d*$/.test(c)) s = String(val).padStart(c.length, '0');
    else s = cstr(val);
    ai++;
    void ai;
    if (align !== undefined) {
      const w = Number(align);
      s = w < 0 ? s.padEnd(-w, ' ') : s.padStart(w, ' ');
    }
    return s;
  });
}

const methods = {
  WriteLine: (b, args) => ({ c: `__console.WriteLine(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  Write: (b, args) => ({ c: `__console.Write(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  ReadLine: () => ({ c: `__console.ReadLine()`, t: 'str' }),
  Read: () => ({ c: `__console.Read()`, t: 'int' }),
  Length: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  Count: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  ToUpper: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  ToLower: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  ToString: (b) => ({ c: `__toStr(${b.c})`, t: 'str' }),
  Trim: (b) => ({ c: `String(${b.c}).trim()`, t: 'str' }),
  Substring: (b, args) => ({ c: args[1] ? `String(${b.c}).slice(${args[0].c}, ${args[0].c} + ${args[1].c})` : `String(${b.c}).slice(${args[0].c})`, t: 'str' }),
  IndexOf: (b, args) => ({ c: `__jindexOf(${b.c}, ${args[0].c})`, t: 'int' }),
  Contains: (b, args) => ({ c: `__cshas(${b.c}, ${args[0].c})`, t: 'bool' }),
  ContainsKey: (b, args) => ({ c: `__cshas(${b.c}, ${args[0].c})`, t: 'bool' }),
  StartsWith: (b, args) => ({ c: `String(${b.c}).startsWith(${args[0].c})`, t: 'bool' }),
  EndsWith: (b, args) => ({ c: `String(${b.c}).endsWith(${args[0].c})`, t: 'bool' }),
  Replace: (b, args) => ({ c: `String(${b.c}).split(${args[0].c}).join(${args[1].c})`, t: 'str' }),
  Split: (b, args) => ({ c: `String(${b.c}).split(${args[0].c})`, t: 'any' }),
  Equals: (b, args) => ({ c: `__eq(${b.c}, ${args[0].c})`, t: 'bool' }),
  ToCharArray: (b) => ({ c: `Array.from(String(${b.c}))`, t: 'any' }),
  Add: (b, args) => ({ c: `__csadd(${b.c}, ${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  Push: (b, args) => ({ c: `__csadd(${b.c}, ${args[0].c})`, t: 'void' }),
  Enqueue: (b, args) => ({ c: `__csadd(${b.c}, ${args[0].c})`, t: 'void' }),
  Remove: (b, args) => ({ c: `__csremove(${b.c}, ${args[0].c})`, t: 'bool' }),
  Clear: (b) => ({ c: `((x) => { if (x instanceof Map || x instanceof Set) x.clear(); else if (Array.isArray(x)) x.length = 0; return undefined; })(${b.c})`, t: 'void' }),
  Pop: (b) => ({ c: `${b.c}.pop()`, t: 'any' }),
  Peek: (b) => ({ c: `${b.c}[${b.c}.length - 1]`, t: 'any' }),
  Dequeue: (b) => ({ c: `${b.c}.shift()`, t: 'any' }),
  Sort: (b) => ({ c: `(__sort(${b.c}) && (${b.c}.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), undefined))`, t: 'void' }),
  Reverse: (b) => ({ c: `${b.c}.reverse()`, t: 'void' }),
  Append: (b, args) => ({ c: `${b.c}.Append(${args[0].c})`, t: 'any' }),
  AppendLine: (b, args) => ({ c: `${b.c}.AppendLine(${args[0].c})`, t: 'any' }),
  Join: (b, args) => ({ c: `__csjoin(${args.map((a) => a.c).join(', ')})`, t: 'str' }),
  Format: (b, args) => ({ c: `__csformat(${args.map((a) => a.c).join(', ')})`, t: 'str' }),
  ToList: (b) => ({ c: `__cslist(__iter(${b.c}))`, t: 'any' }),
  ToArray: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  ToDictionary: (b) => ({ c: `new Map(__iter(${b.c}))`, t: 'any' }),
  Keys: (b) => ({ c: `[...${b.c}.keys()]`, t: 'any' }),
  Values: (b) => ({ c: `[...${b.c}.values()]`, t: 'any' }),
  GetValueOrDefault: (b, args) => ({ c: `__cskey(${b.c}, ${args[0].c})`, t: 'any' }),
  IsNullOrEmpty: (b, args) => ({ c: `String.IsNullOrEmpty(${args[0].c})`, t: 'bool' }),
  Parse: (b, args) => ({ c: `${b.c}.Parse(${args[0].c})`, t: 'any' }),
  Max: (b, args) => ({ c: `Math.max(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Min: (b, args) => ({ c: `Math.min(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Abs: (b, args) => ({ c: `Math.abs(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Pow: (b, args) => ({ c: `Math.pow(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Sqrt: (b, args) => ({ c: `Math.sqrt(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Floor: (b, args) => ({ c: `Math.floor(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Ceiling: (b, args) => ({ c: `Math.ceil(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  Round: (b, args) => ({ c: `Math.round(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  ToInt32: (b, args) => ({ c: `__types.int.Parse(${args[0].c})`, t: 'int' }),
  ToDouble: (b, args) => ({ c: `__types.double.Parse(${args[0].c})`, t: 'float' }),
};

export const csharp = {
  id: 'csharp',
  file: 'Program.cs',
  importLine: 'using',
  preTokenize: (src) => tokenize(src.replace(/^\s*#(?:region|endregion|pragma|nullable|define|undef|warning).*$/gm, ''), { file: 'Program.cs', stringPrefixes: ['$@', '@$', '$', '@'] }),
  interp: function csInterp(t) {
    if (!t.prefix || !t.prefix.includes('$')) return null;
    return interpolate(this, t.text, { csharp: true, doubleBrace: true, escapes: !t.prefix.includes('@'), strFn: '__csstr' });
  },
  modifiers: new Set(['public', 'private', 'protected', 'internal', 'static', 'readonly', 'sealed', 'abstract', 'virtual', 'override', 'async', 'partial', 'extern', 'unsafe', 'new', 'volatile', 'const', 'ref', 'out', 'in', 'params', 'this']),
  memberModifiers: new Set(['public', 'private', 'protected', 'internal', 'static', 'readonly', 'sealed', 'abstract', 'virtual', 'override', 'async', 'partial', 'extern', 'unsafe', 'new', 'volatile', 'const', 'event', 'required']),
  atAttributes: true,
  typeDeclKeywords: new Set(['class', 'struct', 'interface', 'enum', 'record']),
  enumAsClass: true,
  parseTypeDecl: parseClassDecl,
  cStyleDecls: true,
  cLike: true,
  explicitArrayTypes: true,
  dotTypes: true,
  braceArrays: true,
  newExpr: true,
  allowUninitialized: true,
  getters: true,
  foreachKw: true,
  forInKeyword: 'in',
  allowSwitch: true,
  tryStmt: true,
  intDivision: true,
  classScopeCalls: true,
  indexGet: (obj, idx) => `__cskey(${obj}, ${idx})`,
  indexSet: (obj, idx, val) => `__cssetkey(${obj}, ${idx}, ${val})`,
  foreachIter: (c) => `__csiter(${c})`,
  memberHooks: {
    Length: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
    Count: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
    Keys: (b) => ({ c: `[...${b.c}.keys()]`, t: 'any' }),
    Values: (b) => ({ c: `[...${b.c}.values()]`, t: 'any' }),
    IsEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  },
  fnHeader: cFnHeader,
  defaultFor: (kind) => (kind === 'int' ? '0' : kind === 'float' ? '0' : kind === 'bool' ? 'false' : kind === 'str' || kind === 'char' ? "''" : kind === 'any' ? '0' : 'null'),
  bools: { true: 'true', false: 'false' },
  nulls: ['null'],
  thisNames: new Set(['this']),
  idAlias: {
    Console: { kind: 'ns', name: 'Console', c: '__console', resolve: (args) => ({ c: `__console.Write(${args.map((a) => a.c).join(', ')})`, t: 'void' }) },
  },
  varKeywords: null,
  outParams: true,
  newMap: {
    List: () => '[]',
    ArrayList: () => '[]',
    LinkedList: () => '[]',
    Queue: () => '[]',
    Stack: () => '[]',
    HashSet: () => 'new Set()',
    SortedSet: () => 'new Set()',
    Dictionary: () => 'new Map()',
    SortedList: () => 'new Map()',
    SortedDictionary: () => 'new Map()',
  },
  needMain: true,
  callMain: true,
  mainNames: ['Main'],
  arrowMethods: true,
  mainCallCode: function mainCall() {
    return this.mainClass ? `__types.${this.mainClass}.Main([]);` : 'Main([]);';
  },
  missingMain: 'manca il metodo Main()',
  builtins: {
    WriteLine: (args) => ({ c: `__console.WriteLine(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    Write: (args) => ({ c: `__console.Write(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  },
  methods,
  runtimeGlobals: csGlobals,
  runtimeTypes: csTypes,
  knownTypes: CS_TYPES,
  typeStart: (t, c) => {
    if (t.t === 'id' && (CS_TYPES.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
  trailingReturnType: false,
};

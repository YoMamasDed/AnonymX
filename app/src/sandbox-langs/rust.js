import { tokenize } from './clike.js';
import { deepEq, containsVal } from './runtime.js';

const PRIMITIVES = new Set([
  'i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'f32', 'f64', 'bool', 'char', 'str',
]);

const TYPE_CTORS = new Set([
  'Vec', 'String', 'HashMap', 'HashSet', 'BTreeMap', 'BTreeSet', 'VecDeque', 'Box', 'Rc', 'Arc', 'Cell', 'RefCell', 'Option', 'Result', 'Self',
]);

function preTokenize(src) {
  const cleaned = src.replace(/([<&+,]|\bwhere|\bdyn|\bstatic)\s*'[A-Za-z_][A-Za-z0-9_]*(?![A-Za-z0-9_'])/g, (m, p1) => p1 + ' ');
  return tokenize(cleaned, { file: 'main.rs', stringPrefixes: ['br', 'r', 'b'] });
}

function display(v) {
  if (v && typeof v === 'object') {
    if (v.__some === true || v.__ok === true) return display(v.v);
    if (v.__err === true) return 'Err';
    if (typeof v.__variant === 'string') return v.__variant;
    if (Array.isArray(v)) return '[' + v.map(display).join(', ') + ']';
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v === null || v === undefined) return 'None';
  return String(v);
}

function debug(v) {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v === null || v === undefined) return 'None';
  if (Array.isArray(v)) return '[' + v.map(debug).join(', ') + ']';
  if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => debug(k) + ': ' + debug(x)).join(', ') + '}';
  if (v instanceof Set) return '{' + [...v.values()].map(debug).join(', ') + '}';
  if (v && typeof v === 'object') {
    if (v.__some === true) return 'Some(' + debug(v.v) + ')';
    if (v.__ok === true) return 'Ok(' + debug(v.v) + ')';
    if (v.__err === true) return 'Err(' + debug(v.e) + ')';
    if (typeof v.__variant === 'string') return v.__variant + (v.v && v.v.length ? '(' + v.v.map(debug).join(', ') + ')' : '');
    const keys = Object.keys(v);
    return '{ ' + keys.map((k) => k + ': ' + debug(v[k])).join(', ') + ' }';
  }
  return String(v);
}

function formatSpec(v, spec) {
  let s = spec || '';
  let kind = 'display';
  if (s.endsWith('?')) {
    kind = 'debug';
    s = s.slice(0, -1);
  } else if (/[xXbofeE]$/.test(s) && !/\d$/.test(s)) {
    kind = s.slice(-1);
    s = s.slice(0, -1);
  }
  if (s.endsWith('?')) {
    kind = 'debug';
    s = s.slice(0, -1);
  }
  s = s.replace('#', '');
  const m = /^(?:(.)?([<^>]))?([+-])?(0)?(\d+)?(?:\.(\d+))?$/.exec(s) || [];
  const fill = m[2] ? (m[1] || ' ') : (m[4] === '0' ? '0' : ' ');
  let align = m[2] || null;
  const plus = m[3] === '+';
  const width = m[5] ? parseInt(m[5], 10) : 0;
  const prec = m[6] !== undefined ? parseInt(m[6], 10) : null;
  let str;
  if (kind === 'debug') str = debug(v);
  else if (kind === 'x' || kind === 'X' || kind === 'b' || kind === 'o') {
    const n = Math.trunc(Number(v) || 0) >>> 0;
    str = kind === 'x' ? n.toString(16) : kind === 'X' ? n.toString(16).toUpperCase() : kind === 'b' ? n.toString(2) : n.toString(8);
  } else if (typeof v === 'number') {
    str = prec !== null ? v.toFixed(prec) : String(v);
  } else if (kind === 'f' || kind === 'e' || kind === 'E') {
    const n = Number(v) || 0;
    str = kind === 'f' ? n.toFixed(prec === null ? 6 : prec) : n.toExponential(prec === null ? 6 : prec);
    if (kind === 'E') str = str.toUpperCase();
  } else str = display(v);
  if (plus && /^[0-9]/.test(str)) str = '+' + str;
  if (width > str.length) {
    const pad = fill.repeat(width - str.length);
    if (!align) align = typeof v === 'number' ? '>' : '<';
    if (align === '>') str = pad + str;
    else if (align === '^') {
      const left = Math.floor((width - str.length) / 2);
      str = fill.repeat(left) + str + fill.repeat(width - str.length - left);
    } else str = str + pad;
  }
  return str;
}

function formatRust(tpl, pos, named) {
  pos = pos || [];
  named = named || [];
  let out = '';
  let auto = 0;
  let i = 0;
  while (i < tpl.length) {
    const ch = tpl[i];
    if (ch === '{') {
      if (tpl[i + 1] === '{') {
        out += '{';
        i += 2;
        continue;
      }
      const close = tpl.indexOf('}', i + 1);
      if (close < 0) {
        out += ch;
        i++;
        continue;
      }
      const inner = tpl.slice(i + 1, close);
      i = close + 1;
      const m = /^([A-Za-z_][A-Za-z0-9_]*|\d+)?(?::(.*))?$/.exec(inner);
      if (!m) {
        out += '{' + inner + '}';
        continue;
      }
      const id = m[1];
      let value;
      if (id === undefined || id === '') value = pos[auto++];
      else if (/^\d+$/.test(id)) value = pos[Number(id)];
      else {
        const idx = named.indexOf(id);
        value = idx >= 0 ? pos[idx] : undefined;
      }
      out += formatSpec(value, m[2] || '');
    } else if (ch === '}' && tpl[i + 1] === '}') {
      out += '}';
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function isNoneOrErr(v) {
  return v === null || v === undefined || (typeof v === 'object' && v.__err === true);
}

function rustGlobals(api) {
  const some = (v) => ({ __some: true, v });
  const ok = (v) => ({ __ok: true, v: v === undefined ? null : v });
  const writeBytes = (data) => {
    if (data instanceof Uint8Array) {
      let s = '';
      for (let i = 0; i < data.length; i++) s += String.fromCharCode(data[i]);
      api.write(s);
    } else if (Array.isArray(data)) {
      api.write(data.map((b) => String.fromCharCode(Number(b) || 0)).join(''));
    } else {
      api.write(String(data));
    }
  };
  const stdout = {
    write_all(data) {
      writeBytes(data);
      return ok(null);
    },
    write(data) {
      const s = String(data);
      api.write(s);
      return ok(data instanceof Uint8Array || Array.isArray(data) ? data.length : s.length);
    },
    flush() {
      api.flush();
      return ok(null);
    },
    lock() {
      return stdout;
    },
  };
  const stderr = { ...stdout, lock: () => stderr };
  const stdin = {
    lock() {
      return stdin;
    },
    lines() {
      const out = [];
      for (;;) {
        try {
          out.push(ok(api.readLineSync()));
        } catch {
          break;
        }
      }
      return out;
    },
  };
  return {
    __io: (kind) => (kind === 'stdout' ? stdout : kind === 'stderr' ? stderr : stdin),
    __ioReadLine: (set, cur) => {
      const line = String(api.readLineSync()) + '\n';
      set(String(cur) + line);
      return ok(line.length);
    },
    __ioReadToString: (set, cur) => {
      const parts = [];
      for (;;) {
        try {
          parts.push(String(api.readLineSync()));
        } catch {
          break;
        }
      }
      const text = parts.join('\n');
      set(String(cur) + text);
      return ok(text.length);
    },
    __rfmt: formatRust,
    __rdisp: display,
    __rdbg: debug,
    __write: (s) => api.write(String(s)),
    __writeln: (s) => api.writeln(String(s)),
    __ewrite: (s) => api.write(String(s)),
    __ewriteln: (s) => api.writeln(String(s)),
    __panic: (msg) => {
      throw new Error('panic: ' + display(msg));
    },
    __assert: (cond, msg) => {
      if (!cond) throw new Error('asserzione fallita: ' + msg);
    },
    __assertEq: (a, b) => {
      if (!deepEq(a, b)) throw new Error('asserzione fallita: assert_eq!\n  sinistra: ' + debug(a) + '\n  destra:  ' + debug(b));
    },
    __assertNe: (a, b) => {
      if (deepEq(a, b)) throw new Error('asserzione fallita: assert_ne! entrambi i valori sono ' + debug(a));
    },
    __expect: (v, msg) => {
      if (isNoneOrErr(v)) throw new Error('chiamato expect() su un valore assente: ' + display(msg));
      if (v && typeof v === 'object' && (v.__ok === true || v.__some === true)) return v.v;
      return v;
    },
    __unwrapOr: (v, d) => {
      if (isNoneOrErr(v)) return d;
      if (v && typeof v === 'object' && (v.__ok === true || v.__some === true)) return v.v;
      return v;
    },
    __unwrapOrDefault: (v) => {
      if (isNoneOrErr(v)) return 0;
      if (v && typeof v === 'object' && (v.__ok === true || v.__some === true)) return v.v;
      return v;
    },
    __get: (x, k) => {
      if (x instanceof Map) return x.has(k) ? some(x.get(k)) : null;
      if (Array.isArray(x) || typeof x === 'string') return k >= 0 && k < x.length ? some(x[k]) : null;
      if (x instanceof Set) return x.has(k) ? some(k) : null;
      if (x && typeof x === 'object') return Object.prototype.hasOwnProperty.call(x, k) ? some(x[k]) : null;
      return null;
    },
    __insert: (x, a, b) => {
      if (x instanceof Map) x.set(a, b);
      else if (x instanceof Set) x.add(a);
      else if (Array.isArray(x)) x.splice(a, 0, b);
      else if (x && typeof x === 'object') x[a] = b;
      return undefined;
    },
    __remove: (x, k) => {
      if (x instanceof Map) {
        if (!x.has(k)) return null;
        const v = x.get(k);
        x.delete(k);
        return some(v);
      }
      if (x instanceof Set) return x.delete(k) ? some(k) : null;
      if (Array.isArray(x)) {
        if (k < 0 || k >= x.length) return null;
        return some(x.splice(k, 1)[0]);
      }
      if (x && typeof x === 'object' && Object.prototype.hasOwnProperty.call(x, k)) {
        const v = x[k];
        delete x[k];
        return some(v);
      }
      return null;
    },
    __containsKey: (x, k) => {
      if (x instanceof Map || x instanceof Set) return x.has(k);
      if (x && typeof x === 'object') return Object.prototype.hasOwnProperty.call(x, k);
      return false;
    },
    __keys: (x) => (x instanceof Map || x instanceof Set ? [...x.keys()] : Object.keys(x)),
    __values: (x) => (x instanceof Map ? [...x.values()] : x instanceof Set ? [...x.values()] : Object.values(x)),
    __bytes: (x) => {
      const s = String(x);
      const out = [];
      for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
      return out;
    },
    __optMap: (x, f) => {
      if (x && typeof x === 'object' && x.__some === true) return some(f(x.v));
      if (x === null || x === undefined) return null;
      return [...x].map(f);
    },
    __cmpStr: (a, b) => String(a).localeCompare(String(b)),
    __charAt: (s, i) => String(s)[i],
    __repeat: (s, n) => String(s).repeat(Math.max(0, Number(n) || 0)),
    __powi: (a, b) => Math.pow(Number(a), Number(b)),
    __abs: Math.abs,
    __sqrt: Math.sqrt,
    __floor: Math.floor,
    __ceil: Math.ceil,
    __round: Math.round,
    __trunc: Math.trunc,
    __toString: display,
    __min: (a, b) => (a < b ? a : b),
    __max: (a, b) => (a > b ? a : b),
  };
}

function rustTypes() {
  function Vec(...items) {
    if (items.length === 1 && Array.isArray(items[0])) return items[0].slice();
    return items;
  }
  Vec.__plain = true;
  Vec.new = () => [];
  Vec.with_capacity = () => [];
  Vec.from = (arr) => [...arr];
  function StringCtor(v) {
    return v === undefined || v === null ? '' : display(v);
  }
  StringCtor.__plain = true;
  StringCtor.new = () => '';
  StringCtor.from = (v) => display(v);
  StringCtor.with_capacity = () => '';
  function HashMap(...entries) {
    return new Map(entries);
  }
  HashMap.__plain = true;
  HashMap.new = () => new Map();
  HashMap.from = (arr) => new Map(arr);
  HashMap.with_capacity = () => new Map();
  function HashSet(...items) {
    return new Set(items);
  }
  HashSet.__plain = true;
  HashSet.new = () => new Set();
  HashSet.from = (arr) => new Set(arr);
  HashSet.with_capacity = () => new Set();
  function wrap(v) {
    return v;
  }
  wrap.__plain = true;
  wrap.new = (v) => v;
  wrap.clone = (v) => v;
  const i32 = { MAX: 2147483647, MIN: -2147483648, BITS: 32 };
  const i64 = { MAX: Number.MAX_SAFE_INTEGER, MIN: Number.MIN_SAFE_INTEGER, BITS: 64 };
  const i16 = { MAX: 32767, MIN: -32768, BITS: 16 };
  const i8 = { MAX: 127, MIN: -128, BITS: 8 };
  const u32 = { MAX: 4294967295, MIN: 0, BITS: 32 };
  const u64 = { MAX: Number.MAX_SAFE_INTEGER, MIN: 0, BITS: 64 };
  const usize = { MAX: Number.MAX_SAFE_INTEGER, MIN: 0, BITS: 64 };
  const isize = { MAX: Number.MAX_SAFE_INTEGER, MIN: Number.MIN_SAFE_INTEGER, BITS: 64 };
  const f64 = { MAX: Number.MAX_VALUE, MIN: Number.MIN_VALUE, EPSILON: Number.EPSILON, INFINITY: Infinity, NEG_INFINITY: -Infinity, NAN: NaN, PI: Math.PI };
  const f32 = { MAX: 3.4028234663852886e38, MIN: 1.401298464324817e-45, EPSILON: 1.1920928955078125e-7, INFINITY: Infinity, NEG_INFINITY: -Infinity, NAN: NaN, PI: Math.PI };
  return {
    Vec, String: StringCtor, HashMap, HashSet, BTreeMap: HashMap, BTreeSet: HashSet, VecDeque: Vec,
    Rc: wrap, Arc: wrap, Cell: wrap, RefCell: wrap, Box: wrap,
    Option: wrap, Result: wrap, i32, i64, i16, i8, u32, u64, usize, isize, f64, f32,
  };
}

function formatCall(c, args) {
  const first = args[0];
  if (!first) return '__rfmt("", [])';
  if (!first.strLit) {
    if (args.length === 1) return `__rdisp(${first.c})`;
    return `__rfmt(${JSON.stringify(args.map(() => '%s').join(' '))}, [${args.map((a) => a.c).join(', ')}])`;
  }
  const tpl = first.value;
  const names = [];
  let i = 0;
  while (i < tpl.length) {
    if (tpl[i] === '{') {
      if (tpl[i + 1] === '{') {
        i += 2;
        continue;
      }
      const close = tpl.indexOf('}', i + 1);
      if (close < 0) break;
      const inner = tpl.slice(i + 1, close);
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(?::.*)?$/.exec(inner);
      if (m && !names.includes(m[1])) names.push(m[1]);
      i = close + 1;
    } else i++;
  }
  const pos = args.slice(1).map((a) => a.c);
  return `__rfmt(${JSON.stringify(tpl)}, [${pos.join(', ')}], [${names.join(', ')}])`;
}

function rustMacros(base, args) {
  const c = this;
  const name = base.name;
  if (name === 'println' || name === 'print' || name === 'eprintln' || name === 'eprint') {
    const fn = name === 'println' ? '__writeln' : name === 'print' ? '__write' : name === 'eprintln' ? '__ewriteln' : '__ewrite';
    return { c: `${fn}(${formatCall(c, args)})`, t: 'void' };
  }
  if (name === 'format') {
    if (args.length === 0) return { c: '""', t: 'str' };
    return { c: formatCall(c, args), t: 'str' };
  }
  if (name === 'panic') {
    return { c: `__panic(${args.length ? formatCall(c, args) : '"panico"'})`, t: 'any' };
  }
  if (name === 'assert' || name === 'debug_assert') {
    return { c: `__assert(${args[0] ? args[0].c : 'false'}, ${args[1] ? args[1].c : '"asserzione fallita"'})`, t: 'void' };
  }
  if (name === 'assert_eq' || name === 'debug_assert_eq') {
    return { c: `__assertEq(${args[0].c}, ${args[1].c})`, t: 'void' };
  }
  if (name === 'assert_ne') return { c: `__assertNe(${args[0].c}, ${args[1].c})`, t: 'void' };
  if (name === 'vec') {
    if (args.length === 1 && args[0].repeat) return { c: args[0].c, t: 'any' };
    return { c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' };
  }
  if (name === 'dbg') {
    const a = args[0] || { c: 'null' };
    return { c: `__dbg(${a.c})`, t: a.t || 'any' };
  }
  if (name === 'todo' || name === 'unimplemented' || name === 'unreachable') {
    return { c: '__panic("non ancora implementato (todo!)")', t: 'any' };
  }
  if (name === 'matches') {
    return { c: 'true', t: 'bool' };
  }
  c.fail(`la macro '${name}!' non è supportata nella sandbox`);
}

function readPathName(c) {
  let id = c.advance();
  if (id.t !== 'id') c.fail('nome atteso', id);
  if (c.eat('<')) c.skipBalanced('<', '>');
  while (c.eat('::')) {
    id = c.advance();
    if (id.t !== 'id') c.fail('nome atteso dopo ::', id);
    if (c.eat('<')) c.skipBalanced('<', '>');
  }
  return id;
}

function parseStruct(c) {
  c.expect('struct');
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della struct atteso', nameTok);
  const name = nameTok.v;
  if (c.eat('<')) c.skipBalanced('<', '>');
  if (c.atId('where')) c.skipUntilBraceOrAssign();
  if (c.eat(';')) return `__types.${name} = function() {};`;
  if (c.at('(')) {
    c.advance();
    const fields = [];
    while (!c.at(')')) {
      c.parseType();
      fields.push('f' + fields.length);
      if (!c.eat(',')) break;
    }
    c.expect(')');
    c.eat(';');
    c.types.set(name, { fields });
    return `__types.${name} = function(${fields.join(', ')}) { ${fields.map((f) => `this.${f} = ${f};`).join(' ')} };`;
  }
  c.expect('{');
  const fields = [];
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.atId('pub')) c.advance();
    const f = c.advance();
    if (f.t !== 'id') c.fail('nome del campo atteso', f);
    c.expect(':');
    c.parseType();
    fields.push(f.v);
    if (!c.eat(',')) break;
  }
  c.expect('}');
  c.types.set(name, { fields });
  (c.d.knownTypes || (c.d.knownTypes = new Set())).add(name);
  return `__types.${name} = function(${fields.map((f) => `${f}`).join(', ')}) { ${fields.map((f) => `this.${f} = ${f};`).join(' ')} };`;
}

function parseEnum(c) {
  c.expect('enum');
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome enum atteso', nameTok);
  const name = nameTok.v;
  if (c.eat('<')) c.skipBalanced('<', '>');
  if (c.atId('where')) c.skipUntilBraceOrAssign();
  c.expect('{');
  const variants = [];
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.at('#')) {
      c.advance();
      let depth = 0;
      do {
        const k = c.advance();
        if (k.v === '[') depth++;
        else if (k.v === ']') depth--;
        if (k.t === 'eof') c.fail('attributo non chiuso');
      } while (depth > 0);
      continue;
    }
    const v = c.advance();
    if (v.t !== 'id') c.fail('nome della variante atteso', v);
    let kind = 'unit';
    const fields = [];
    if (c.at('(')) {
      kind = 'tuple';
      c.advance();
      while (!c.at(')')) {
        c.parseType();
        fields.push('f' + fields.length);
        if (!c.eat(',')) break;
      }
      c.expect(')');
    } else if (c.at('{')) {
      kind = 'struct';
      let depth = 0;
      do {
        const k = c.advance();
        if (k.v === '{') depth++;
        else if (k.v === '}') depth--;
        if (k.t === 'eof') c.fail("attesa '}'");
      } while (depth > 0);
    }
    if (c.eat('=')) c.advance();
    variants.push({ name: v.v, kind, fields });
    if (!c.eat(',')) break;
  }
  c.expect('}');
  c.types.set(name, { enum: true });
  const defs = variants.map((v) => {
    if (v.kind === 'tuple') return `${v.name}: function(${v.fields.join(', ')}) { return { __variant: ${JSON.stringify(v.name)}, v: [${v.fields.join(', ')}] }; }`;
    if (v.kind === 'struct') return `${v.name}: function(o) { return { __variant: ${JSON.stringify(v.name)}, v: [], ...(o || {}) }; }`;
    return `${v.name}: ${JSON.stringify(v.name)}`;
  });
  return `__types.${name} = Object.freeze({ ${defs.join(', ')} });`;
}

function parseImpl(c) {
  c.expect('impl');
  if (c.eat('<')) c.skipBalanced('<', '>');
  let typeTok = readPathName(c);
  if (c.atId('for')) {
    c.advance();
    typeTok = readPathName(c);
  }
  const typeName = typeTok.v;
  c.expect('{');
  const lines = [];
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.at(';')) {
      c.advance();
      continue;
    }
    if (c.at('#')) {
      c.advance();
      let depth = 0;
      do {
        const k = c.advance();
        if (k.v === '[') depth++;
        else if (k.v === ']') depth--;
        if (k.t === 'eof') c.fail('attributo non chiuso');
      } while (depth > 0);
      continue;
    }
    while (c.cur().t === 'id' && ['pub', 'const', 'async', 'unsafe', 'default'].includes(c.cur().v)) {
      c.advance();
      if (c.at('(')) c.skipParens();
    }
    if (!c.atId('fn')) c.fail(`atteso fn dentro impl ma trovato ${c.describe(c.cur())}`);
    c.advance();
    const nameTok = c.advance();
    if (nameTok.t !== 'id') c.fail('nome del metodo atteso', nameTok);
    if (c.eat('<')) c.skipBalanced('<', '>');
    const params = [];
    c.expect('(');
    c.parseParams(params, '()');
    c.expect(')');
    let ret = 'void';
    if (c.eat('->')) ret = c.parseType().kind;
    if (c.atId('where')) c.skipUntilBraceOrAssign();
    const hasSelf = params.some((p) => p.self);
    const prevScope = c.scopes;
    const prevRet = c.currentReturn;
    const prevImpl = c.implType;
    c.scopes = [new Map(prevScope[0])];
    c.currentReturn = ret === 'void' ? 'any' : ret;
    c.implType = typeName;
    for (const p of params) if (p.name !== 'this') c.scopes[0].set(p.name, { type: p.type });
    const prevTail = c.tailTarget;
    c.tailTarget = true;
    const body = c.parseBlock();
    c.tailTarget = prevTail;
    c.implType = prevImpl;
    c.scopes = prevScope;
    c.currentReturn = prevRet;
    const argNames = params.filter((p) => !p.self).map((p) => p.name).join(', ');
    if (nameTok.v === 'new' && !hasSelf) {
      lines.push(`__types.${typeName} = function(${argNames}) ${body}`);
    } else if (hasSelf) {
      lines.push(`__types.${typeName}.prototype.${nameTok.v} = function(${argNames}) ${body};`);
    } else {
      lines.push(`__types.${typeName}.${nameTok.v} = function(${argNames}) ${body};`);
    }
  }
  c.expect('}');
  return lines.join('\n');
}

function parseConstItem(c) {
  const kw = c.cur().v;
  c.advance();
  if (c.atId('mut')) c.advance();
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della costante atteso', nameTok);
  let type = 'any';
  if (c.eat(':')) type = c.parseType().kind;
  c.expect('=');
  const e = c.parseExpr();
  c.endStmt();
  c.scopes[0].set(nameTok.v, { type: type === 'any' ? e.t : type });
  void kw;
  return `const ${nameTok.v} = ${e.c};`;
}

function parseSpecialTop(mods, kw) {
  if (kw === 'struct') return parseStruct(this);
  if (kw === 'enum') return parseEnum(this);
  if (kw === 'impl') return parseImpl(this);
  if (kw === 'const' || kw === 'static') return parseConstItem(this);
  return '';
}

function parsePattern(c) {
  const alts = [];
  do {
    alts.push(parseSinglePattern(c));
  } while (c.eat('|'));
  if (alts.length === 1) return alts[0];
  const names = alts[0].bindings.map((b) => b.name).join(',');
  for (const a of alts) {
    if (a.bindings.map((b) => b.name).join(',') !== names) c.fail('legami diversi nelle alternative del pattern');
  }
  return {
    tests: alts.map((a) => a.test),
    bindings: alts[0].bindings,
  };
}

function substM(code, repl) {
  return code.replace(/(^|[^\w$.])__m(?![\w$])/g, (m, pre) => pre + repl);
}

function parseSinglePattern(c) {
  const t = c.cur();
  if (t.t === 'op' && t.v === '_') {
    c.advance();
    return { tests: ['true'], bindings: [] };
  }
  if (t.t === 'op' && t.v === '&') {
    c.advance();
    if (c.atId('mut')) c.advance();
    return parseSinglePattern(c);
  }
  if (t.t === 'op' && t.v === '(') {
    c.advance();
    const inner = [];
    while (!c.at(')')) {
      inner.push(parsePattern(c));
      if (!c.eat(',')) break;
    }
    c.expect(')');
    const tests = [];
    const bindings = [];
    inner.forEach((p, idx) => {
      tests.push(...p.tests.map((test) => substM(test, `__m[${idx}]`)));
      bindings.push(...p.bindings.map((b) => ({ name: b.name, expr: substM(b.expr, `__m[${idx}]`) })));
    });
    return { tests, bindings };
  }
  if (t.t === 'op' && t.v === '-') {
    c.advance();
    const n = c.advance();
    if (n.t !== 'num') c.fail('numero atteso dopo -');
    return { tests: [`__m === ${-Number(String(n.num).replace(/_/g, ''))}`], bindings: [] };
  }
  if (t.t === 'num' || t.t === 'str' || t.t === 'char') {
    c.advance();
    let lit;
    if (t.t === 'num') {
      const raw = String(t.num).replace(/_/g, '');
      lit = /^0[xX]/.test(raw) ? String(parseInt(raw.slice(2), 16)) : /^0[bB]/.test(raw) ? String(parseInt(raw.slice(2), 2)) : /^0[oO]/.test(raw) ? String(parseInt(raw.slice(2), 8)) : raw.replace(/[A-Za-z]+$/, '');
    } else if (t.t === 'char') lit = String(t.v.codePointAt(0));
    else lit = JSON.stringify(t.v);
    let test = `__m === ${lit}`;
    if ((c.at('..') || c.at('..=')) && t.t !== 'str') {
      const incl = c.cur().v === '..=';
      c.advance();
      const hi = c.advance();
      const hiLit = hi.t === 'char' ? hi.v.codePointAt(0) : Number(String(hi.num).replace(/_/g, ''));
      const lo = t.t === 'char' ? t.v.codePointAt(0) : Number(lit);
      const varName = t.t === 'char' ? '__m.codePointAt(0)' : '__m';
      test = `(${varName} >= ${lo} && ${varName} ${incl ? '<=' : '<'} ${hiLit})`;
    }
    return { tests: [test], bindings: [] };
  }
  if (t.t === 'id') {
    if (t.v === 'true' || t.v === 'false') {
      c.advance();
      return { tests: [`__m === ${t.v}`], bindings: [] };
    }
    if (t.v === 'None') {
      c.advance();
      return { tests: ['(__m === null || __m === undefined)'], bindings: [] };
    }
    if (t.v === 'Some' || t.v === 'Ok' || t.v === 'Err') {
      c.advance();
      const tag = t.v === 'Some' ? '__some' : t.v === 'Ok' ? '__ok' : '__err';
      const field = t.v === 'Err' ? 'e' : 'v';
      const tests = [`typeof __m === 'object' && __m !== null && __m.${tag} === true`];
      const bindings = [];
      if (c.eat('(')) {
        const inner = parsePattern(c);
        c.expect(')');
        for (const x of inner.tests) tests.push(substM(x, `__m.${field}`));
        for (const b of inner.bindings) bindings.push({ name: b.name, expr: substM(b.expr, `__m.${field}`) });
      }
      return { tests, bindings };
    }
    if (t.v === 'mut') {
      c.advance();
      const nameTok = c.advance();
      if (nameTok.t !== 'id') c.fail('nome atteso dopo mut');
      return { tests: ['true'], bindings: [{ name: nameTok.v, expr: '__m' }] };
    }
    if (t.v === '_') {
      c.advance();
      return { tests: ['true'], bindings: [] };
    }
    const first = c.advance();
    if (c.at('::')) {
      const path = [first.v];
      while (c.eat('::')) {
        const nx = c.advance();
        if (nx.t !== 'id') c.fail('nome atteso dopo ::');
        path.push(nx.v);
      }
      const ref = path[0] === 'Self' && c.implType ? `__types.${[c.implType, ...path.slice(1)].join('.')}` : `__types.${path.join('.')}`;
      if (!c.at('(')) return { tests: [`__m === ${ref}`], bindings: [] };
      c.advance();
      const inner = [];
      while (!c.at(')')) {
        inner.push(parsePattern(c));
        if (!c.eat(',')) break;
      }
      c.expect(')');
      const vname = path[path.length - 1];
      const tests = [`__m !== null && typeof __m === 'object' && __m.__variant === ${JSON.stringify(vname)}`];
      const bindings = [];
      inner.forEach((p, idx) => {
        for (const x of p.tests) tests.push(substM(x, `__m.v[${idx}]`));
        for (const b of p.bindings) bindings.push({ name: b.name, expr: substM(b.expr, `__m.v[${idx}]`) });
      });
      return { tests, bindings };
    }
    if (c.eat('@')) {
      const sub = parseSinglePattern(c);
      return { tests: sub.tests, bindings: [{ name: first.v, expr: '__m' }, ...sub.bindings] };
    }
    return { tests: ['true'], bindings: [{ name: first.v, expr: '__m' }] };
  }
  c.fail(`pattern non supportato vicino a ${c.describe(t)}`);
}

function parseMatch(c) {
  c.expect('match');
  const disc = c.parseExpr();
  c.expect('{');
  const arms = [];
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    const pat = parsePattern(c);
    let guard = null;
    if (c.eatId('if')) {
      c.pushScope();
      for (const b of pat.bindings) c.declare(b.name, 'any');
      guard = c.parseExpr().c;
      c.popScope();
    }
    c.expect('=>');
    let bodyCode;
    let bindings = pat.bindings;
    c.pushScope();
    for (const b of bindings) c.declare(b.name, 'any');
    if (c.at('{')) {
      const prevTail = c.tailTarget;
      c.tailTarget = true;
      bodyCode = c.parseBlock();
      c.tailTarget = prevTail;
      c.eat(',');
    } else {
      const e = c.parseExpr();
      bodyCode = `{ return ${e.c}; }`;
      c.eat(',');
    }
    c.popScope();
    const test = pat.tests.join(' && ') + (guard ? ` && __truthy(${guard})` : '');
    arms.push({ test, body: bodyCode, bindings });
    bindings = null;
  }
  c.expect('}');
  const parts = [];
  for (const a of arms) {
    const binds = a.bindings.map((b) => `const ${b.name} = ${b.expr};`).join(' ');
    const branch = `{ ${binds} return (() => ${a.body})(); }`;
    parts.push(`if (${a.test}) ${branch}`);
  }
  const code = `((__m) => { ${parts.join(' else ')} else { throw new Error('nessun ramo match corrisponde al valore: ' + __rdbg(__m)); } })(${disc.c})`;
  return { c: code, t: 'any', blockLike: true };
}

function parseIfExpr(c) {
  c.expect('if');
  const cond = c.parseCond();
  const blockValue = () => {
    if (!c.at('{')) {
      const prevTail = c.tailTarget;
      c.tailTarget = true;
      const s = c.parseStatement();
      c.tailTarget = prevTail;
      return `(() => { ${c.lastStmtTail ? `return ${c.lastStmtTail};` : s} })()`;
    }
    const prevTail = c.tailTarget;
    c.tailTarget = true;
    const code = c.parseBlock();
    c.tailTarget = prevTail;
    return `(() => ${code})()`;
  };
  let code = `if (__truthy(${cond.c})) { __r = ${blockValue()}; }`;
  if (c.eat('else')) {
    if (c.atId('if')) code += ` else { __r = ${parseIfExpr(c).c}; }`;
    else code += ` else { __r = ${blockValue()}; }`;
  }
  return { c: `(() => { let __r; ${code} return __r; })()`, t: 'any' };
}

const IO_PATHS = {
  'io::stdin': 'stdin',
  'std::io::stdin': 'stdin',
  'io::stdout': 'stdout',
  'std::io::stdout': 'stdout',
  'io::stderr': 'stderr',
  'std::io::stderr': 'stderr',
};

function ioHandle(c, tok) {
  if (tok.v !== 'io' && tok.v !== 'std') return null;
  const toks = c.toks;
  let i = c.p;
  const segs = [];
  while (toks[i] && toks[i].t === 'id') {
    segs.push(toks[i].v);
    if (segs.length === 3 && segs[0] === 'std' && segs[1] === 'collections') {
      i++;
      break;
    }
    if (toks[i + 1] && toks[i + 1].v === '::' && toks[i + 2] && toks[i + 2].t === 'id') i += 2;
    else {
      i++;
      break;
    }
  }
  if (segs.length === 3 && segs[0] === 'std' && segs[1] === 'collections' && TYPE_CTORS.has(segs[2]) && segs[2] !== 'Self') {
    while (c.p < i) c.advance();
    return { kind: 'type', name: segs[2], typeName: segs[2], c: segs[2] };
  }
  const kind = IO_PATHS[segs.join('::')];
  if (!kind) return null;
  while (c.p < i) c.advance();
  const code = `__io(${JSON.stringify(kind)})`;
  return { kind: 'ns', name: kind, c: code, resolve: () => ({ c: code, t: 'any' }) };
}

function parseSpecialPrimary(tok) {
  const c = this;
  const v = tok.v;
  const handle = ioHandle(c, tok);
  if (handle) return handle;
  if (v === 'match') return parseMatch(c);
  if (v === 'if') return parseIfExpr(c);
  if (v === 'Some' || v === 'Ok' || v === 'Err') {
    c.advance();
    return {
      kind: 'ns',
      name: v,
      c: v,
      resolve: (args) => {
        const a = args[0] ? args[0].c : 'undefined';
        if (v === 'Some') return { c: `({ __some: true, v: ${a} })`, t: 'any' };
        if (v === 'Ok') return { c: `({ __ok: true, v: ${a} })`, t: 'any' };
        return { c: `({ __err: true, e: ${a} })`, t: 'any' };
      },
    };
  }
  if (v === 'Self') {
    c.advance();
    return { kind: 'type', typeName: c.implType || 'Self', c: c.implType || 'Self' };
  }
  if (TYPE_CTORS.has(v) || PRIMITIVES.has(v)) {
    c.advance();
    return { kind: 'type', typeName: v, c: v };
  }
  return null;
}

const NUMERIC_METHODS = {
  abs: (b) => ({ c: `Math.abs(${b.c})`, t: b.t }),
  sqrt: (b) => ({ c: `Math.sqrt(${b.c})`, t: 'float' }),
  floor: (b) => ({ c: `Math.floor(${b.c})`, t: 'float' }),
  ceil: (b) => ({ c: `Math.ceil(${b.c})`, t: 'float' }),
  round: (b) => ({ c: `Math.round(${b.c})`, t: 'float' }),
  trunc: (b) => ({ c: `Math.trunc(${b.c})`, t: 'int' }),
  sin: (b) => ({ c: `Math.sin(${b.c})`, t: 'float' }),
  cos: (b) => ({ c: `Math.cos(${b.c})`, t: 'float' }),
  tan: (b) => ({ c: `Math.tan(${b.c})`, t: 'float' }),
  ln: (b) => ({ c: `Math.log(${b.c})`, t: 'float' }),
  log10: (b) => ({ c: `Math.log10(${b.c})`, t: 'float' }),
  log2: (b) => ({ c: `Math.log2(${b.c})`, t: 'float' }),
  exp: (b) => ({ c: `Math.exp(${b.c})`, t: 'float' }),
  powi: (b, [a]) => ({ c: `Math.pow(${b.c}, ${a.c})`, t: b.t }),
  powf: (b, [a]) => ({ c: `Math.pow(${b.c}, ${a.c})`, t: 'float' }),
  pow: (b, [a]) => ({ c: `Math.pow(${b.c}, ${a.c})`, t: b.t }),
  signum: (b) => ({ c: `Math.sign(${b.c})`, t: b.t }),
  is_nan: (b) => ({ c: `Number.isNaN(${b.c})`, t: 'bool' }),
  is_infinite: (b) => ({ c: `!Number.isFinite(${b.c})`, t: 'bool' }),
  is_finite: (b) => ({ c: `Number.isFinite(${b.c})`, t: 'bool' }),
  to_radians: (b) => ({ c: `(${b.c} * Math.PI / 180)`, t: 'float' }),
  to_degrees: (b) => ({ c: `(${b.c} * 180 / Math.PI)`, t: 'float' }),
  clamp: (b, [lo, hi]) => ({ c: `__max(${lo.c}, __min(${hi.c}, ${b.c}))`, t: b.t }),
};

const methods = {
  len: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  is_empty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  clone: (b) => ({ c: `__clone(${b.c})`, t: b.t }),
  to_owned: (b) => ({ c: `__clone(${b.c})`, t: b.t }),
  to_string: (b) => ({ c: `__toString(${b.c})`, t: 'str' }),
  as_str: (b) => ({ c: `__toString(${b.c})`, t: 'str' }),
  as_ref: (b) => ({ c: b.c, t: b.t }),
  push: (b, args) => ({ c: `${b.c}.push(${args[0].c})`, t: 'void' }),
  push_str: (b, args) => ({ c: `(${b.c} = __concat(${b.c}, ${args[0].c}))`, t: 'void' }),
  pop: (b) => ({ c: `${b.c}.pop()`, t: 'any' }),
  read_line: (b, args) => ({ c: `__ioReadLine((__v) => { ${args[0].c} = __v; }, ${args[0].c})`, t: 'any' }),
  read_to_string: (b, args) => ({ c: `__ioReadToString((__v) => { ${args[0].c} = __v; }, ${args[0].c})`, t: 'any' }),
  insert: (b, args) => ({ c: `__insert(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'void' }),
  remove: (b, args) => ({ c: `__remove(${b.c}, ${args[0].c})`, t: 'any' }),
  get: (b, args) => ({ c: `__get(${b.c}, ${args[0].c})`, t: 'any' }),
  contains: (b, args) => ({ c: `__contains(${b.c}, ${args[0].c})`, t: 'bool' }),
  contains_key: (b, args) => ({ c: `__containsKey(${b.c}, ${args[0].c})`, t: 'bool' }),
  keys: (b) => ({ c: `__keys(${b.c})`, t: 'any' }),
  values: (b) => ({ c: `__values(${b.c})`, t: 'any' }),
  iter: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  into_iter: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  iter_mut: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  chars: (b) => ({ c: `__iter(${b.c})`, t: 'any' }),
  bytes: (b) => ({ c: `__bytes(${b.c})`, t: 'any' }),
  as_bytes: (b) => ({ c: `__bytes(${b.c})`, t: 'any' }),
  to_uppercase: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  to_lowercase: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  trim: (b) => ({ c: `String(${b.c}).trim()`, t: 'str' }),
  trim_start: (b) => ({ c: `String(${b.c}).trimStart()`, t: 'str' }),
  trim_end: (b) => ({ c: `String(${b.c}).trimEnd()`, t: 'str' }),
  replace: (b, args) => ({ c: `String(${b.c}).split(${args[0].c}).join(${args[1].c})`, t: 'str' }),
  split: (b, args) => ({ c: `String(${b.c}).split(${args[0].c})`, t: 'any' }),
  split_whitespace: (b) => ({ c: `String(${b.c}).trim().split(/\\s+/).filter((s) => s.length > 0)`, t: 'any' }),
  split_once: (b, args) => ({ c: `__splitOnce(${b.c}, ${args[0].c})`, t: 'any' }),
  starts_with: (b, args) => ({ c: `String(${b.c}).startsWith(${args[0].c})`, t: 'bool' }),
  ends_with: (b, args) => ({ c: `String(${b.c}).endsWith(${args[0].c})`, t: 'bool' }),
  find: (b, args) => ({ c: `((__i) => __i < 0 ? null : { __some: true, v: __i })(String(${b.c}).indexOf(${args[0].c}))`, t: 'any' }),
  rfind: (b, args) => ({ c: `((__i) => __i < 0 ? null : { __some: true, v: __i })(String(${b.c}).lastIndexOf(${args[0].c}))`, t: 'any' }),
  repeat: (b, args) => ({ c: `__repeat(${b.c}, ${args[0].c})`, t: 'str' }),
  parse: (b, args, name, genericArgs) => {
    const g = String(genericArgs || '');
    if (/^(i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)$/.test(g)) return { c: `__toInt(${b.c})`, t: 'int' };
    if (/^(f32|f64)$/.test(g)) return { c: `__toFloat(${b.c})`, t: 'float' };
    if (g === 'bool') return { c: `(String(${b.c}).trim() === 'true')`, t: 'bool' };
    if (!g) return { c: `__toInt(${b.c})`, t: 'int' };
    return { c: `String(${b.c})`, t: 'str' };
  },
  unwrap: (b) => ({ c: `__nn(${b.c})`, t: 'any' }),
  expect: (b, args) => ({ c: `__expect(${b.c}, ${args[0].c})`, t: 'any' }),
  unwrap_or: (b, args) => ({ c: `__unwrapOr(${b.c}, ${args[0].c})`, t: 'any' }),
  unwrap_or_else: (b, args) => ({ c: `__unwrapOr(${b.c}, (${args[0].c})())`, t: 'any' }),
  unwrap_or_default: (b) => ({ c: `__unwrapOrDefault(${b.c})`, t: 'any' }),
  is_some: (b) => ({ c: `(${b.c} !== null && ${b.c} !== undefined && typeof ${b.c} === 'object' && ${b.c}.__some === true)`, t: 'bool' }),
  is_none: (b) => ({ c: `!(${b.c} !== null && ${b.c} !== undefined && typeof ${b.c} === 'object' && ${b.c}.__some === true)`, t: 'bool' }),
  is_ok: (b) => ({ c: `(${b.c} !== null && typeof ${b.c} === 'object' && ${b.c}.__ok === true)`, t: 'bool' }),
  is_err: (b) => ({ c: `(${b.c} !== null && typeof ${b.c} === 'object' && ${b.c}.__err === true)`, t: 'bool' }),
  ok: (b) => ({ c: `(((${b.c} && ${b.c}.__ok === true) ? { __some: true, v: ${b.c}.v } : null))`, t: 'any' }),
  err: (b) => ({ c: `(((${b.c} && ${b.c}.__err === true) ? { __some: true, v: ${b.c}.e } : null))`, t: 'any' }),
  map: (b, args) => ({ c: `__map(${b.c}, ${args[0].c})`, t: 'any' }),
  filter: (b, args) => ({ c: `__filter(${b.c}, ${args[0].c})`, t: 'any' }),
  flat_map: (b, args) => ({ c: `__flatMap(${b.c}, ${args[0].c})`, t: 'any' }),
  collect: (b, args, name, genericArgs) => {
    if (String(genericArgs || '').startsWith('String')) return { c: `__join(${b.c}, '')`, t: 'str' };
    return { c: `[...__iter(${b.c})]`, t: 'any' };
  },
  sum: (b) => ({ c: `__sum(${b.c})`, t: 'any' }),
  product: (b) => ({ c: `__product(${b.c})`, t: 'any' }),
  count: (b) => ({ c: `__count(${b.c})`, t: 'int' }),
  rev: (b) => ({ c: `__rev(${b.c})`, t: 'any' }),
  enumerate: (b) => ({ c: `__enumerate(${b.c})`, t: 'any' }),
  take: (b, args) => ({ c: `__take(${b.c}, ${args[0].c})`, t: 'any' }),
  skip: (b, args) => ({ c: `__skip(${b.c}, ${args[0].c})`, t: 'any' }),
  zip: (b, args) => ({ c: `__zip(${b.c}, ${args[0].c})`, t: 'any' }),
  fold: (b, args) => ({ c: `__fold(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'any' }),
  reduce: (b, args) => ({ c: `__iter(${b.c}).reduce(${args[0].c})`, t: 'any' }),
  any: (b, args) => ({ c: `__any(${b.c}, ${args[0].c})`, t: 'bool' }),
  all: (b, args) => ({ c: `__all(${b.c}, ${args[0].c})`, t: 'bool' }),
  position: (b, args) => ({ c: `__position(${b.c}, ${args[0].c})`, t: 'any' }),
  sort: (b) => ({ c: `__sort(${b.c})`, t: 'void' }),
  sort_by_key: (b, args) => ({ c: `__sortByKey(${b.c}, ${args[0].c})`, t: 'void' }),
  sort_by: (b, args) => ({ c: `__sort(${b.c}, ${args[0].c})`, t: 'void' }),
  join: (b, args) => ({ c: `__join(${b.c}, ${args[0].c})`, t: 'str' }),
  first: (b) => ({ c: `(${b.c}).length > 0 ? { __some: true, v: (${b.c})[0] } : null`, t: 'any' }),
  last: (b) => ({ c: `(${b.c}).length > 0 ? { __some: true, v: (${b.c})[(${b.c}).length - 1] } : null`, t: 'any' }),
  min: (b, args) => (args.length === 0 ? { c: `__minIter(${b.c})`, t: 'any' } : { c: `Math.min(${b.c}, ${args[0].c})`, t: b.t }),
  max: (b, args) => (args.length === 0 ? { c: `__maxIter(${b.c})`, t: 'any' } : { c: `Math.max(${b.c}, ${args[0].c})`, t: b.t }),
  ...NUMERIC_METHODS,
};

const builtins = {
  drop: (args) => ({ c: `(${args[0] ? args[0].c : 'null'}, undefined)`, t: 'void' }),
  min: (args) => ({ c: `Math.min(${args.map((a) => a.c).join(', ')})`, t: unifyNum(args) }),
  max: (args) => ({ c: `Math.max(${args.map((a) => a.c).join(', ')})`, t: unifyNum(args) }),
  abs: (args) => ({ c: `Math.abs(${args[0].c})`, t: args[0].t }),
  sqrt: (args) => ({ c: `Math.sqrt(${args[0].c})`, t: 'float' }),
  pow: (args) => ({ c: `Math.pow(${args[0].c}, ${args[1].c})`, t: 'float' }),
};

function unifyNum(args) {
  return args.some((a) => a.t === 'float') ? 'float' : args.length ? args[0].t : 'any';
}

export const rust = {
  id: 'rust',
  file: 'main.rs',
  preTokenize,
  modifiers: new Set(['pub', 'async', 'unsafe', 'extern', 'default']),
  modParens: true,
  skipTop: new Set(['use', 'mod', 'trait', 'type', 'crate', 'macro_rules']),
  specialTop: new Set(['struct', 'enum', 'impl', 'const', 'static']),
  parseSpecialTop,
  fnKeywords: new Set(['fn']),
  rustFn: true,
  fnTypes: true,
  arrayTypes: true,
  lambdasLifetimes: true,
  generics: true,
  varKeywords: new Set(['let']),
  declMods: new Set(['mut', 'ref']),
  patternDecls: true,
  requireInit: true,
  tailExpr: true,
  flexSemi: true,
  ifLet: true,
  structLiterals: true,
  refs: 'strip',
  casts: true,
  intDivision: true,
  modSemantics: 'euclid',
  strictBool: true,
  rustLoop: true,
  rustClosures: true,
  rustTry: true,
  turbofish: true,
  macros: rustMacros,
  bools: { true: 'true', false: 'false' },
  nulls: ['None'],
  nullValue: 'null',
  thisNames: new Set(['self', 'this']),
  needMain: true,
  callMain: true,
  missingMain: 'manca la funzione main()',
  builtins,
  methods,
  parseSpecialPrimary,
  runtimeGlobals: rustGlobals,
  runtimeTypes: rustTypes,
  knownTypes: new Set([...TYPE_CTORS, ...PRIMITIVES]),
  typeStart: (t, c) => {
    if (t.t === 'id' && (c.d.knownTypes.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
};

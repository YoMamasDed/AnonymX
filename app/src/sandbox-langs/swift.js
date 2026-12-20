import { interpolate } from './interp.js';
import { tokenize } from './clike.js';

const SWIFT_TYPES = new Set([
  'Void', 'Any', 'AnyObject', 'Optional', 'Error', 'Result', 'Equatable', 'Comparable', 'Hashable', 'Codable', 'Sequence', 'Collection',
  'Numeric', 'BinaryInteger', 'FloatingPoint', 'Range', 'ClosedRange', 'Substring', 'StaticString', 'Never',
]);

const MODIFIERS = new Set([
  'public', 'private', 'fileprivate', 'internal', 'open', 'final', 'static', 'override', 'mutating', 'nonmutating', 'lazy', 'weak', 'unowned',
  'convenience', 'required', 'dynamic', 'indirect', 'nonisolated', 'optional', 'prefix', 'postfix', 'infix',
]);

function swiftShow(v) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (v instanceof Map) return '[' + [...v.entries()].map(([k, x]) => `${swiftShow(k)}: ${swiftShow(x)}`).join(', ') + ']';
  if (v instanceof Set) return 'Set([' + [...v.values()].map(swiftShow).join(', ') + '])';
  if (v && typeof v === 'object' && v.__some === true) return 'Optional(' + swiftShow(v.v) + ')';
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'string')) return '[' + v.map((x) => JSON.stringify(x)).join(', ') + ']';
    return '[' + v.map(swiftShow).join(', ') + ']';
  }
  if (v && typeof v === 'object' && typeof v.description === 'string') return v.description;
  if (v && typeof v === 'object' && typeof v.toString === 'function' && v.toString !== Object.prototype.toString) return String(v);
  return '[' + Object.entries(v).map(([k, x]) => `${k}: ${swiftShow(x)}`).join(', ') + ']';
}

function entry(k, v) {
  const e = [k, v];
  e.key = k;
  e.value = v;
  e.offset = k;
  e.element = v;
  return e;
}

function iter(x) {
  if (Array.isArray(x)) return x;
  if (typeof x === 'string') return Array.from(x);
  if (x instanceof Map) return [...x.entries()].map(([k, v]) => entry(k, v));
  if (x instanceof Set) return [...x.values()];
  if (x && typeof x === 'object') {
    if (typeof x[Symbol.iterator] === 'function') return [...x];
    return Object.entries(x).map(([k, v]) => entry(k, v));
  }
  return [];
}

function swiftGlobals(api) {
  const toNum = (x) => {
    if (typeof x === 'number') return x;
    const s = String(x).trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isNaN(n) ? null : n;
  };
  const helpers = {
    __sw_show: swiftShow,
    __sw_toStr: (v) => {
      if (v && typeof v === 'object' && v.__some === true) return swiftShow(v.v);
      if (v === null || v === undefined) return 'nil';
      return swiftShow(v);
    },
    __sw_print: (args, sep, term) => {
      api.write(args.map(swiftShow).join(sep === undefined ? ' ' : String(sep)) + (term === undefined ? '\n' : String(term)));
    },
    __sw_Int: (x) => {
      if (typeof x === 'number') return Math.trunc(x);
      if (typeof x === 'boolean') return x ? 1 : 0;
      const n = toNum(x);
      return n === null ? null : Math.trunc(n);
    },
    __sw_Double: (x) => (typeof x === 'number' ? x : toNum(x)),
    __sw_Float: (x) => (typeof x === 'number' ? Math.fround(x) : toNum(x)),
    __sw_Character: (x) => String(x).charAt(0),
    __sw_String: (a, b) => {
      if (typeof a === 'number') return String(a);
      if (a === null || a === undefined) return '';
      if (typeof a === 'object' && !Array.isArray(a) && a.__some === undefined) {
        if (a.repeating !== undefined && a.count !== undefined) return String(a.repeating).repeat(Math.max(0, Math.trunc(Number(a.count))));
      }
      if (Array.isArray(a) && a.length === 0 && b === undefined) return '';
      return swiftShow(a);
    },
    __sw_Array: (a, b) => {
      if (a && typeof a === 'object' && !Array.isArray(a) && a.repeating !== undefined) {
        return Array(Math.max(0, Math.trunc(Number(a.count)))).fill(a.repeating);
      }
      return Array.isArray(a) ? a.slice() : [...iter(a)];
    },
    __sw_stride: (o) => {
      o = o && typeof o === 'object' ? o : {};
      const from = Number(o.from !== undefined ? o.from : 0);
      const by = Number(o.by !== undefined ? o.by : 1) || 1;
      const through = o.through !== undefined;
      const to = Number(through ? o.through : o.to !== undefined ? o.to : 0);
      const out = [];
      if (by > 0) {
        const stop = through ? to + 1e-9 : to;
        for (let v = from; v < stop && out.length < 1000000; v += by) out.push(v);
      } else if (by < 0) {
        const stop = through ? to - 1e-9 : to;
        for (let v = from; v > stop && out.length < 1000000; v += by) out.push(v);
      }
      return out;
    },
    __sw_cs: { whitespaces: 'whitespaces', newlines: 'newlines', whitespacesAndNewlines: 'whitespacesAndNewlines' },
    __sw_get: (o, k, def) => {
      if (o instanceof Map) return o.has(k) ? o.get(k) : def === undefined ? null : def;
      if (o instanceof Set) return o.has(k);
      if (Array.isArray(o) || typeof o === 'string') return k >= 0 && k < o.length ? o[k] : def === undefined ? null : def;
      if (o && typeof o === 'object') return o[k] === undefined ? (def === undefined ? null : def) : o[k];
      return def === undefined ? null : def;
    },
    __sw_set: (o, k, v) => {
      if (o instanceof Map) o.set(k, v);
      else o[k] = v;
      return v;
    },
    __sw_iter: (x) => iter(x),
    __sw_contains: (x, v) => {
      if (x instanceof Map) return x.has(v);
      if (x instanceof Set) return x.has(v);
      if (typeof x === 'string') return x.includes(String(v));
      if (Array.isArray(x)) return x.some((i) => __sw_eq(i, v));
      return false;
    },
    __sw_eq: (a, b) => {
      if (a === b) return true;
      if (a && b && typeof a === 'object' && typeof b === 'object') {
        try {
          return JSON.stringify(a) === JSON.stringify(b);
        } catch {
          return false;
        }
      }
      return false;
    },
    __sw_sorted: (x, cmp) => {
      const a = iter(x).slice();
      if (cmp) a.sort((p, q) => (cmp(p, q) ? -1 : cmp(q, p) ? 1 : 0));
      else a.sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
      return a;
    },
    __sw_add: (x, v) => {
      if (x instanceof Set) x.add(v);
      else if (x instanceof Map && v && typeof v === 'object' && 'key' in v) x.set(v.key, v.value);
      else x.push(v);
      return undefined;
    },
    __sw_insert: (x, v, i) => {
      if (Array.isArray(x)) x.splice(Number(i), 0, v);
      else if (x instanceof Set) x.add(v);
      return undefined;
    },
    __sw_removeAt: (x, i) => x.splice(Number(i), 1)[0],
    __sw_put: (x, k, v) => {
      if (x instanceof Map) {
        const old = x.has(k) ? x.get(k) : null;
        x.set(k, v);
        return old;
      }
      const old = x[k] === undefined ? null : x[k];
      x[k] = v;
      return old;
    },
    __sw_trim: (s, set) => {
      let chars = ' \t\n\r';
      const mode = String(set);
      if (mode === 'whitespaces') chars = ' \t';
      else if (mode === 'newlines') chars = '\n\r';
      const isTrim = (ch) => chars.includes(ch);
      let a = 0;
      let b = String(s).length;
      while (a < b && isTrim(String(s)[a])) a++;
      while (b > a && isTrim(String(s)[b - 1])) b--;
      return String(s).slice(a, b);
    },
    __sw_join: (x, sep) => iter(x).map(swiftShow).join(sep === undefined ? '' : String(sep)),
    __sw_entry: entry,
    __sw_mapEntries: (x) => iter(x).map((p) => entry(p[0], p[1])),
    __sw_swap: (x, i, j) => {
      const t = x[i];
      x[i] = x[j];
      x[j] = t;
    },
  };
  return helpers;
}

const methods = {
  count: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
  isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
  first: (b) => ({ c: `((__a) => __a.length ? __a[0] : null)(__sw_iter(${b.c}))`, t: 'any' }),
  last: (b) => ({ c: `((__a) => __a.length ? __a[__a.length - 1] : null)(__sw_iter(${b.c}))`, t: 'any' }),
  append: (b, args) => ({ c: `(__sw_add(${b.c}, ${args[0].c}), undefined)`, t: 'void' }),
  insert: (b, args) => ({ c: `(__sw_insert(${b.c}, ${args[0].c}, ${args[1] ? args[1].c : '0'}), undefined)`, t: 'void' }),
  remove: (b, args) => ({ c: `(((x, v) => { if (x instanceof Map || x instanceof Set) return x.delete(v); const i = x.indexOf(v); return i >= 0 ? x.splice(i, 1)[0] : null; })(${b.c}, ${args[0].c}))`, t: 'any' }),
  removeAt: (b, args) => ({ c: `__sw_removeAt(${b.c}, ${args[0].c})`, t: 'any' }),
  removeLast: (b) => ({ c: `${b.c}.pop()`, t: 'any' }),
  removeFirst: (b) => ({ c: `${b.c}.shift()`, t: 'any' }),
  removeAll: (b) => ({ c: `((x) => { if (x instanceof Map || x instanceof Set) x.clear(); else x.length = 0; return undefined; })(${b.c})`, t: 'void' }),
  removeValue: (b, args) => ({ c: `(((m, k) => { const v = m.has(k) ? m.get(k) : null; m.delete(k); return v; })(${b.c}, ${args[0].c}))`, t: 'any' }),
  contains: (b, args) => ({ c: `(typeof ${args[0].c} === 'function' ? __sw_iter(${b.c}).some(${args[0].c}) : __sw_contains(${b.c}, ${args[0].c}))`, t: 'bool' }),
  allSatisfy: (b, args) => ({ c: `__sw_iter(${b.c}).every(${args[0].c})`, t: 'bool' }),
  firstWhere: (b, args) => ({ c: `((v) => v === undefined ? null : v)(__sw_iter(${b.c}).find(${args[0].c}))`, t: 'any' }),
  firstIndex: (b, args) => ({ c: `(typeof ${args[0].c} === 'function' ? __sw_iter(${b.c}).findIndex(${args[0].c}) : __sw_iter(${b.c}).findIndex((__x) => __sw_eq(__x, ${args[0].c})))`, t: 'any' }),
  sorted: (b, args) => ({ c: `__sw_sorted(${b.c}, ${args[0] ? args[0].c : 'null'})`, t: 'any' }),
  map: (b, args) => ({ c: `__sw_iter(${b.c}).map(${args[0].c})`, t: 'any' }),
  compactMap: (b, args) => ({ c: `__sw_iter(${b.c}).map(${args[0].c}).filter((__x) => __x !== null && __x !== undefined)`, t: 'any' }),
  flatMap: (b, args) => ({ c: `__sw_iter(${b.c}).flatMap((__x) => __sw_iter(${args[0].c}(__x)))`, t: 'any' }),
  filter: (b, args) => ({ c: `__sw_iter(${b.c}).filter(${args[0].c})`, t: 'any' }),
  forEach: (b, args) => ({ c: `(__sw_iter(${b.c}).forEach(${args[0].c}), undefined)`, t: 'void' }),
  reduce: (b, args) => ({ c: `((__it, __init, __fn) => { let __acc = __init; for (const __v of __it) __acc = __fn(__acc, __v); return __acc; })(__sw_iter(${b.c}), ${args[0].c}, ${args[1].c})`, t: 'any' }),
  reversed: (b) => ({ c: `__sw_iter(${b.c}).slice().reverse()`, t: 'any' }),
  enumerated: (b) => ({ c: `__sw_iter(${b.c}).map((v, i) => { const e = [i, v]; e.offset = i; e.element = v; return e; })`, t: 'any' }),
  dropFirst: (b, args) => ({ c: `__sw_iter(${b.c}).slice(${args[0] ? args[0].c : '1'})`, t: 'any' }),
  dropLast: (b, args) => ({ c: `__sw_iter(${b.c}).slice(0, Math.max(0, __sw_iter(${b.c}).length - ${args[0] ? args[0].c : '1'}))`, t: 'any' }),
  prefix: (b, args) => ({ c: `__sw_iter(${b.c}).slice(0, ${args[0].c})`, t: 'any' }),
  suffix: (b, args) => ({ c: `__sw_iter(${b.c}).slice(-${args[0].c})`, t: 'any' }),
  joined: (b, args) => ({ c: `__sw_join(${b.c}, ${args[0] ? args[0].c : 'undefined'})`, t: 'str' }),
  max: (b, args) => ({ c: `(((a, f) => { if (!a.length) return null; return a.reduce((m, v) => (f ? (f(m, v) ? m : v) : (v > m ? v : m))); })(__sw_iter(${b.c}), ${args[0] ? args[0].c : 'null'}))`, t: 'any' }),
  min: (b, args) => ({ c: `(((a, f) => { if (!a.length) return null; return a.reduce((m, v) => (f ? (f(m, v) ? v : m) : (v < m ? v : m))); })(__sw_iter(${b.c}), ${args[0] ? args[0].c : 'null'}))`, t: 'any' }),
  swapAt: (b, args) => ({ c: `(__sw_swap(${b.c}, ${args[0].c}, ${args[1].c}), undefined)`, t: 'void' }),
  sort: (b, args) => ({ c: `((x, f) => { if (f) x.sort((p, q) => (f(p, q) ? -1 : f(q, p) ? 1 : 0)); else x.sort((p, q) => (p < q ? -1 : p > q ? 1 : 0)); return undefined; })(${b.c}, ${args[0] ? args[0].c : 'null'})`, t: 'void' }),
  uppercased: (b) => ({ c: `String(${b.c}).toUpperCase()`, t: 'str' }),
  lowercased: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  capitalized: (b) => ({ c: `String(${b.c}).replace(/\\b\\w/g, (ch) => ch.toUpperCase())`, t: 'str' }),
  hasPrefix: (b, args) => ({ c: `String(${b.c}).startsWith(${args[0].c})`, t: 'bool' }),
  hasSuffix: (b, args) => ({ c: `String(${b.c}).endsWith(${args[0].c})`, t: 'bool' }),
  trimmingCharacters: (b, args) => ({ c: `__sw_trim(${b.c}, ${args[0].c})`, t: 'str' }),
  replacingOccurrences: (b, args) => ({ c: `String(${b.c}).split(${args[0].c}).join(${args[1].c})`, t: 'str' }),
  split: (b, args) => ({ c: `String(${b.c}).split(${args[0] ? args[0].c : "' '"})`, t: 'any' }),
  components: (b, args) => ({ c: `String(${b.c}).split(${args[0].c})`, t: 'any' }),
  joined2: (b) => ({ c: `${b.c}`, t: 'any' }),
  keys: (b) => ({ c: `[...${b.c}.keys()]`, t: 'any' }),
  values: (b) => ({ c: `[...${b.c}.values()]`, t: 'any' }),
  updateValue: (b, args) => ({ c: `__sw_put(${b.c}, ${args[1].c}, ${args[0].c})`, t: 'any' }),
  description: (b) => ({ c: `__sw_show(${b.c})`, t: 'str' }),
  mapValues: (b, args) => ({ c: `((m, f) => new Map([...m.entries()].map(([k, v]) => [k, f(v)])))(${b.c}, ${args[0].c})`, t: 'any' }),
  compactMapValues: (b, args) => ({ c: `((m, f) => new Map([...m.entries()].map(([k, v]) => [k, f(v)]).filter((p) => p[1] !== null && p[1] !== undefined)))(${b.c}, ${args[0].c})`, t: 'any' }),
  lowercased2: (b) => ({ c: `String(${b.c}).toLowerCase()`, t: 'str' }),
  index: (b, args) => ({ c: `String(${b.c}).indexOf(${args[0].c})`, t: 'int' }),
  distance: (b, args) => ({ c: `((a, x, y) => (typeof x === 'number' && typeof y === 'number' ? y - x : y - x))(${b.c}, ${args[0].c}, ${args[1].c})`, t: 'int' }),
  containsKey: (b, args) => ({ c: `(${b.c} instanceof Map ? ${b.c}.has(${args[0].c}) : (${args[0].c} in Object(${b.c})))`, t: 'bool' }),
  randomElement: (b) => ({ c: `((a) => a.length ? a[Math.floor(Math.random() * a.length)] : null)(__sw_iter(${b.c}))`, t: 'any' }),
  abs: (b) => ({ c: `Math.abs(${b.c})`, t: 'any' }),
};

function skipBalancedBlock(c) {
  if (!c.at('{')) return;
  let depth = 0;
  do {
    const k = c.advance();
    if (k.v === '{') depth++;
    else if (k.v === '}') depth--;
    if (k.t === 'eof') c.fail("attesa '}'");
  } while (depth > 0);
}

function skipSwiftModifiers(c) {
  c.lastMemberStatic = false;
  for (;;) {
    const t = c.cur();
    if (t.t === 'op' && t.v === '@') {
      c.advance();
      if (c.cur().t === 'id') c.advance();
      if (c.at('(')) c.skipParens();
      continue;
    }
    if (t.t === 'id' && MODIFIERS.has(t.v)) {
      c.advance();
      if (c.at('(')) c.skipParens();
      continue;
    }
    if (t.t === 'id' && t.v === 'class' && c.peek().t === 'id' && ['func', 'var', 'let', 'subscript', 'init'].includes(c.peek().v)) {
      c.advance();
      c.lastMemberStatic = true;
      continue;
    }
    if (t.t === 'id' && (t.v === 'static' || t.v === 'class')) {
      c.advance();
      c.lastMemberStatic = true;
      if (c.at('(')) c.skipParens();
      continue;
    }
    break;
  }
}

function parseAccessor(c) {
  c.expect('{');
  if (c.atId('get') || c.atId('set')) {
    if (c.atId('set')) {
      c.advance();
      if (c.at('(')) c.skipParens();
      skipBalancedBlock(c);
      if (c.atId('get')) {
        c.advance();
        return parseAccessorBlock(c);
      }
      return '{ return undefined; }';
    }
    c.advance();
  }
  const body = parseAccessorBlock(c);
  if (c.atId('set')) {
    c.advance();
    if (c.at('(')) c.skipParens();
    skipBalancedBlock(c);
  }
  return body;
}

function parseAccessorBlock(c) {
  const prevTT = c.tailTarget;
  const prevBT = c.blockTail;
  c.tailTarget = true;
  c.blockTail = true;
  let body;
  if (c.at('{')) body = c.parseBlock();
  else {
    const e = c.parseAssign();
    body = `{ return ${e.c}; }`;
  }
  c.tailTarget = prevTT;
  c.blockTail = prevBT;
  return body;
}

function parseSwiftBody(c, className, isStruct) {
  const d = c.d;
  const full = `__types.${className}`;
  const props = new Set();
  const instanceFields = [];
  let depth = 0;
  for (let i = c.p; i < c.toks.length; i++) {
    const tk = c.toks[i];
    if (tk.t === 'eof') break;
    if (tk.v === '{') {
      depth++;
      continue;
    }
    if (tk.v === '}') {
      depth--;
      if (depth === 0) break;
      continue;
    }
    if (depth !== 1) continue;
    const prev = c.toks[i - 1] || {};
    if (tk.t === 'id' && (prev.v === 'var' || prev.v === 'let')) {
      const nx = c.toks[i + 1] || {};
      if (nx.v === ':' || nx.v === '=') props.add(tk.v);
    }
  }
  const prevProps = c.propScope;
  c.propScope = props;
  c.types.set(className, { class: true });
  c.expect('{');
  const fieldInits = [];
  const members = [];
  const computed = [];
  const staticInits = [];
  let ctor = null;
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.eat(';')) continue;
    skipSwiftModifiers(c);
    if (c.at('}')) break;
    const isStatic = c.lastMemberStatic === true;
    const cur = c.cur();
    if (cur.t === 'id' && cur.v === 'init' && c.peek().v === '(') {
      c.advance();
      c.expect('(');
      const params = [];
      c.parseParams(params, 'swift');
      c.expect(')');
      if (c.at('?') || c.at('!')) c.advance();
      if (c.atId('throws')) {
        c.advance();
        while (c.cur().t === 'id' && !c.at('{')) c.advance();
      }
      const prevScope = c.scopes;
      const prevRet = c.currentReturn;
      c.scopes = [new Map(prevScope[0])];
      for (const p of params) c.scopes[0].set(p.name, { type: p.type });
      c.currentReturn = 'any';
      const body = c.parseBlock();
      c.scopes = prevScope;
      c.currentReturn = prevRet;
      ctor = { params: params.map((p) => p.name), body };
      continue;
    }
    if (cur.t === 'id' && cur.v === 'deinit') {
      c.advance();
      skipBalancedBlock(c);
      continue;
    }
    if (cur.t === 'id' && cur.v === 'subscript') {
      c.advance();
      if (c.at('(')) c.skipParens();
      if (c.eat('->')) c.parseType();
      skipBalancedBlock(c);
      continue;
    }
    if (cur.t === 'id' && cur.v === 'func') {
      const prevType = c.currentType;
      c.currentType = { name: isStatic ? full : `${full}.prototype`, className, full, isStatic };
      const line = c.parseFunction([]);
      c.currentType = prevType;
      if (line) members.push(line + ';');
      continue;
    }
    if (cur.t === 'id' && (cur.v === 'var' || cur.v === 'let')) {
      c.advance();
      if (c.cur().t !== 'id') c.fail('nome della proprietà atteso');
      const fname = c.advance().v;
      let ty = 'any';
      if (c.eat(':')) ty = c.parseType().kind;
      let def = null;
      let hasDef = false;
      if (c.eat('=')) {
        const e = c.parseAssign();
        def = e.c;
        hasDef = true;
      }
      if (c.at('{')) {
        const nx = c.peek();
        const isComputed = nx.t === 'id' && ['get', 'set', 'willSet', 'didSet'].includes(nx.v);
        if (isComputed) {
          const body = parseAccessor(c);
          const target = isStatic ? full : `${full}.prototype`;
          const setter = c.atId('set') ? ', set: function(__v) { this["' + fname + '"] = __v; }' : '';
          computed.push(`Object.defineProperty(${target}, ${JSON.stringify(fname)}, { get: function() ${body}, configurable: true${setter} });`);
          continue;
        }
        skipBalancedBlock(c);
      }
      const fill = hasDef ? def : d.defaultFor ? d.defaultFor(ty) : 'null';
      if (isStatic) staticInits.push(`${full}.${fname} = ${fill};`);
      else {
        fieldInits.push(`this.${fname} = ${fill};`);
        instanceFields.push(fname);
      }
      continue;
    }
    if (cur.t === 'id' && (cur.v === 'struct' || cur.v === 'class' || cur.v === 'enum' || cur.v === 'typealias')) {
      c.skipToSemiOrBrace();
      continue;
    }
    c.fail(`membro non riconosciuto nella classe '${className}' vicino a ${c.describe(cur)}`);
  }
  c.expect('}');
  c.propScope = prevProps;
  let params = ctor ? ctor.params : [];
  let body = ctor ? ctor.body.slice(1, -1) : '';
  if (!ctor && isStruct && instanceFields.length > 0) {
    params = instanceFields.slice();
    body = instanceFields.map((f) => `if (${f} !== undefined) this.${f} = ${f};`).join('\n');
  }
  const ctorLine = `${full} = function(${params.join(', ')}) {\n${fieldInits.join('\n')}\n${body}\n};`;
  return [ctorLine, ...staticInits, ...members, ...computed].join('\n');
}

function parseSwiftEnum(c, name) {
  c.types.set(name, { class: true });
  const entries = [];
  c.expect('{');
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.eat(';')) continue;
    skipSwiftModifiers(c);
    if (c.at('}')) break;
    if (c.eatId('case')) {
      for (;;) {
        const nm = c.advance();
        if (nm.t !== 'id') c.fail('nome del caso enum atteso');
        if (c.at('(')) c.skipParens();
        let val = JSON.stringify(nm.v);
        if (c.eat('=')) val = c.parseAssign().c;
        entries.push(`${nm.v}: ${val}`);
        if (!c.eat(',')) break;
      }
      continue;
    }
    if (c.atId('var') || c.atId('let') || c.atId('func') || c.atId('init')) {
      skipBalancedBlock(c);
      continue;
    }
    skipBalancedBlock(c);
  }
  c.expect('}');
  return `__types.${name} = { ${entries.join(', ')} };`;
}

function parseSwiftType() {
  const c = this;
  const kw = c.advance().v;
  if (kw === 'extension' || kw === 'protocol') {
    c.skipToSemiOrBrace();
    return '';
  }
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome del tipo atteso');
  const name = nameTok.v;
  if (c.eat('<')) c.skipBalanced('<', '>');
  while (!c.at('{') && !c.at(';') && c.cur().t !== 'eof') {
    if (c.at('<')) c.skipBalanced('<', '>');
    else c.advance();
  }
  if (kw === 'enum') return parseSwiftEnum(c, name);
  if (!c.at('{')) {
    c.eat(';');
    c.types.set(name, { class: true });
    return `__types.${name} = function() {};`;
  }
  return parseSwiftBody(c, name, kw === 'struct');
}

function parseDictionaryLiteral() {
  const c = this;
  const save = c.p;
  let depth = 0;
  let hasColon = false;
  for (let i = c.p; i < c.toks.length; i++) {
    const tk = c.toks[i];
    if (tk.t === 'eof') break;
    if (tk.v === '[' || tk.v === '(' || tk.v === '{') depth++;
    else if (tk.v === ']' || tk.v === ')' || tk.v === '}') {
      depth--;
      if (depth === 0) break;
    } else if (depth === 1 && tk.v === ':') hasColon = true;
  }
  if (!hasColon) {
    c.p = save;
    return null;
  }
  c.expect('[');
  c.parenDepth++;
  if (c.at(':')) {
    c.advance();
    c.parenDepth--;
    c.expect(']');
    return { c: 'new Map()', t: 'any' };
  }
  const pairs = [];
  while (!c.at(']')) {
    const k = c.parseExpr();
    c.expect(':');
    const v = c.parseExpr();
    pairs.push(`[${k.c}, ${v.c}]`);
    if (!c.eat(',')) break;
  }
  c.parenDepth--;
  c.expect(']');
  return { c: `new Map([${pairs.join(', ')}])`, t: 'any' };
}

function parseSwiftRepeat() {
  const c = this;
  c.expect('repeat');
  const prevLoop = c.loopDepth;
  c.loopDepth++;
  const body = c.parseBlock();
  c.loopDepth = prevLoop;
  c.expect('while');
  const cond = c.parseCond();
  c.endStmt();
  return `do ${body} while (__truthy(${cond.c}));`;
}

function parseSwiftGuard() {
  const c = this;
  c.expect('guard');
  let bind = null;
  if (c.atId('let') || c.atId('var')) {
    c.advance();
    bind = c.advance().v;
    c.expect('=');
  }
  const e = c.parseExpr();
  c.expect('else');
  c.expect('{');
  const out = [];
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    const st = c.parseStatement();
    if (st) out.push(st);
  }
  c.expect('}');
  const tmp = `__g${c.tmpId++}`;
  const neg = `if (${tmp} === null || ${tmp} === undefined) ${out.length ? `{\n${out.join('\n')}\n}` : '{}'}`;
  const bindCode = bind ? ` const ${bind} = ${tmp};` : '';
  return `{ const ${tmp} = ${e.c}; ${neg}${bindCode} }`;
}

export const swift = {
  id: 'swift',
  file: 'main.swift',
  newlineStatements: true,
  allowTopLevelStatements: true,
  importLine: 'import',
  tokenize: { parenExpr: true },
  preTokenize: (src) => tokenize(src, { file: 'main.swift', parenExpr: true }),
  interp: function swInterp(t) {
    if (t.t !== 'str') return null;
    return interpolate(this, t.text, { brace: false, parenInterp: true, strFn: '__sw_toStr' });
  },
  bareProps: true,
  varKeywords: new Set(['let', 'var']),
  declStyle: 'let',
  letIsConst: true,
  defaultFor: (kind) => (kind === 'int' ? '0' : kind === 'float' ? '0' : kind === 'bool' ? 'false' : kind === 'str' ? "''" : 'null'),
  fnKeywords: new Set(['func']),
  swiftFunc: true,
  swiftLabeledParams: true,
  swiftClosures: true,
  swiftImplicitReturn: true,
  tailExpr: true,
  ifLet: true,
  labelArgs: true,
  trailingLambda: function swiftTrailingClosure() {
    return this.parseSwiftClosure();
  },
  typeDeclKeywords: new Set(['struct', 'class', 'enum', 'extension', 'protocol']),
  parseTypeDecl: parseSwiftType,
  stringConcatPlus: true,
  bools: { true: 'true', false: 'false' },
  nulls: ['nil'],
  nullValue: 'null',
  thisNames: new Set(['self', 'this']),
  modifiers: MODIFIERS,
  memberModifiers: MODIFIERS,
  forInStyle: true,
  forInKeyword: 'in',
  foreachIter: (c) => `__sw_iter(${c})`,
  indexGet: (o, i) => `__sw_get(${o}, ${i})`,
  indexSet: (o, i, v) => `__sw_set(${o}, ${i}, ${v})`,
  butSet: (o, i, v) => `__sw_set(${o}, ${i}, ${v})`,
  nullAssert: true,
  nullAssertAll: true,
  notNullAssert: true,
  intDivision: true,
  nullableTypes: true,
  arrayTypes: true,
  dotShorthand: true,
  dotShorthandBase: '__sw_cs',
  parseBracketLiteral: parseDictionaryLiteral,
  specialStmt: new Set(['repeat', 'guard']),
  parseSpecialStmt: function (v) {
    if (v === 'repeat') return parseSwiftRepeat.call(this);
    if (v === 'guard') return parseSwiftGuard.call(this);
    return '';
  },
  memberHooks: {
    count: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
    isEmpty: (b) => ({ c: `(__len(${b.c}) === 0)`, t: 'bool' }),
    key: (b) => ({ c: `(${b.c} && ${b.c}.key !== undefined ? ${b.c}.key : ${b.c}[0])`, t: 'any' }),
    value: (b) => ({ c: `(${b.c} && ${b.c}.value !== undefined ? ${b.c}.value : ${b.c}[1])`, t: 'any' }),
    offset: (b) => ({ c: `(${b.c} && ${b.c}.offset !== undefined ? ${b.c}.offset : ${b.c}[0])`, t: 'any' }),
    element: (b) => ({ c: `(${b.c} && ${b.c}.element !== undefined ? ${b.c}.element : ${b.c}[1])`, t: 'any' }),
    first: (b) => ({ c: `((__a) => __a.length ? __a[0] : null)(__sw_iter(${b.c}))`, t: 'any' }),
    last: (b) => ({ c: `((__a) => __a.length ? __a[__a.length - 1] : null)(__sw_iter(${b.c}))`, t: 'any' }),
    keys: (b) => ({ c: `[...${b.c}.keys()]`, t: 'any' }),
    values: (b) => ({ c: `[...${b.c}.values()]`, t: 'any' }),
    description: (b) => ({ c: `__sw_show(${b.c})`, t: 'str' }),
  },
  builtins: {
    print: (args) => {
      let sep = null;
      let term = null;
      const vals = [];
      for (const a of args) {
        if (a.label === 'terminator') term = a.c;
        else if (a.label === 'separator') sep = a.c;
        else vals.push(a.c);
      }
      return {
        c: `__sw_print([${vals.join(', ')}], ${sep === null ? 'undefined' : sep}, ${term === null ? 'undefined' : term})`,
        t: 'void',
      };
    },
    Int: (args) => ({ c: `__sw_Int(${args[0] ? args[0].c : '0'})`, t: 'any' }),
    Double: (args) => ({ c: `__sw_Double(${args[0] ? args[0].c : '0'})`, t: 'float' }),
    Float: (args) => ({ c: `__sw_Float(${args[0] ? args[0].c : '0'})`, t: 'float' }),
    String: (args) => {
      if (args.some((a) => a.label === 'repeating')) {
        const rep = args.find((a) => a.label === 'repeating') || args[0];
        const cnt = args.find((a) => a.label === 'count') || args[1] || { c: '1' };
        return { c: `String(${rep.c}).repeat(Math.max(0, Math.trunc(Number(${cnt.c}))))`, t: 'str' };
      }
      return { c: `__sw_String(${args[0] ? args[0].c : 'undefined'})`, t: 'str' };
    },
    Character: (args) => ({ c: `__sw_Character(${args[0] ? args[0].c : "''"})`, t: 'str' }),
    Array: (args) => {
      if (args.some((a) => a.label === 'repeating')) {
        const rep = args.find((a) => a.label === 'repeating') || args[0];
        const cnt = args.find((a) => a.label === 'count') || args[1] || { c: '0' };
        return { c: `Array(Math.max(0, Math.trunc(Number(${cnt.c})))).fill(${rep.c})`, t: 'any' };
      }
      return { c: `[...__sw_iter(${args[0] ? args[0].c : '[]'})]`, t: 'any' };
    },
    readLine: () => ({ c: `__readLineSync()`, t: 'str' }),
    stride: (args) => ({ c: `__sw_stride({${args.map((a) => `${JSON.stringify(a.label || 'to')}: ${a.c}`).join(', ')}})`, t: 'any' }),
    abs: (args) => ({ c: `Math.abs(${args[0].c})`, t: 'any' }),
    min: (args) => ({ c: `Math.min(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
    max: (args) => ({ c: `Math.max(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
    sqrt: (args) => ({ c: `Math.sqrt(${args[0].c})`, t: 'float' }),
    pow: (args) => ({ c: `Math.pow(${args[0].c}, ${args[1].c})`, t: 'float' }),
    floor: (args) => ({ c: `Math.floor(${args[0].c})`, t: 'any' }),
    ceil: (args) => ({ c: `Math.ceil(${args[0].c})`, t: 'any' }),
    round: (args) => ({ c: `Math.round(${args[0].c})`, t: 'any' }),
    type: (args) => ({ c: `__sw_type(${args[0] ? args[0].c : 'null'})`, t: 'str' }),
    fatalError: (args) => ({ c: `(() => { throw new Error(${args[0] ? args[0].c : "'fatalError'"}); })()`, t: 'void' }),
    assert: (args) => ({ c: `((__c, __m) => { if (!__truthy(__c)) throw new Error(__m || 'assertion fallita'); return undefined; })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    precondition: (args) => ({ c: `((__c, __m) => { if (!__truthy(__c)) throw new Error(__m || 'precondizione fallita'); return undefined; })(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    print2: () => null,
    dump: (args) => ({ c: `__sw_print([${args.map((a) => a.c).join(', ')}], undefined, undefined)`, t: 'void' }),
    zip: (args) => ({ c: `__sw_iter(${args[0].c}).map((__v, __i) => [__v, __sw_iter(${args[1].c})[__i]]).filter((__p) => __p[1] !== undefined)`, t: 'any' }),
    stride2: () => null,
  },
  methods,
  runtimeGlobals: (api) => {
    const g = swiftGlobals(api);
    g.__sw_type = (v) => (v === null || v === undefined ? 'Optional' : Array.isArray(v) ? 'Array' : v instanceof Map ? 'Dictionary' : typeof v === 'number' ? (Number.isInteger(v) ? 'Int' : 'Double') : typeof v === 'string' ? 'String' : typeof v === 'boolean' ? 'Bool' : v && v.constructor ? v.constructor.name : typeof v);
    return g;
  },
  knownTypes: SWIFT_TYPES,
};

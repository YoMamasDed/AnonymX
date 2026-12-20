import { tokenize } from './clike.js';

const PHP_TOK = { file: 'main.php', singleIsString: true, hashComment: true };

function phpStr(v) {
  if (v === null || v === undefined) return '';
  if (v === true) return '1';
  if (v === false) return '';
  if (Array.isArray(v)) return 'Array';
  if (v instanceof Map) return 'Array';
  return String(v);
}

function phpTruthy(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v !== '' && v !== '0';
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map) return v.size > 0;
  return true;
}

function toArr(x) {
  if (x === null || x === undefined) return [];
  if (Array.isArray(x)) return x;
  if (x instanceof Map) return [...x.values()];
  if (typeof x === 'string') return Array.from(x);
  if (typeof x === 'object') return Object.values(x);
  return [x];
}

function toEntries(x) {
  if (x === null || x === undefined) return [];
  if (x instanceof Map) return [...x.entries()];
  if (Array.isArray(x)) return x.map((v, i) => [i, v]);
  if (typeof x === 'object') return Object.entries(x);
  return [];
}

function phpCount(x) {
  if (x === null || x === undefined) return 0;
  if (typeof x === 'string' || Array.isArray(x)) return x.length;
  if (x instanceof Map || x instanceof Set) return x.size;
  if (typeof x === 'object') return Object.keys(x).length;
  return 1;
}

function phpIsset(m, k) {
  if (m === null || m === undefined) return false;
  if (m instanceof Map) return m.has(k) && m.get(k) !== null && m.get(k) !== undefined;
  if (Array.isArray(m) || typeof m === 'string') {
    const i = Number(k);
    return Number.isInteger(i) && i >= 0 && i < m.length && m[i] !== null && m[i] !== undefined;
  }
  if (typeof m === 'object') return Object.prototype.hasOwnProperty.call(m, k) && m[k] !== null && m[k] !== undefined;
  return false;
}

function phpEmpty(v) {
  if (v === null || v === undefined) return true;
  return !phpTruthy(v);
}

function phpRepr(v, depth = 0) {
  if (v === null || v === undefined) return '';
  if (v === true) return '1';
  if (v === false) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v) || v instanceof Map) {
    const entries = toEntries(v);
    const pad = '    '.repeat(depth + 1);
    const lines = entries.map(([k, x]) => {
      const key = typeof k === 'number' ? k : `[${k}]`;
      const val = x && typeof x === 'object' ? `Array\n${pad}(\n${phpRepr(x, depth + 2)}\n${'    '.repeat(depth + 1)})` : phpStr(x);
      return `${pad}${key} => ${val}`;
    });
    return `Array\n${'    '.repeat(depth)}(\n${lines.join('\n')}\n${'    '.repeat(depth)})`;
  }
  return String(v);
}

function phpDump(v, out, indent = '') {
  if (v === null || v === undefined) out.push(`${indent}NULL`);
  else if (typeof v === 'boolean') out.push(`${indent}bool(${v})`);
  else if (typeof v === 'number') out.push(`${indent}${Number.isInteger(v) ? `int(${v})` : `float(${v})`}`);
  else if (typeof v === 'string') out.push(`${indent}string(${v.length}) "${v}"`);
  else {
    const entries = toEntries(v);
    out.push(`${indent}array(${entries.length}) {`);
    for (const [k, x] of entries) {
      out.push(`${indent}  [${k}]=>`);
      phpDump(x, out, indent + '  ');
    }
    out.push(`${indent}}`);
  }
}

function phpGlobals(api) {
  const fmt = (f, args) => api.formatPrintf(f, args);
  return {
    __toStr: phpStr,
    __concat: (a, b) => phpStr(a) + phpStr(b),
    __truthy: phpTruthy,
    __echo: (...a) => {
      api.write(a.map(phpStr).join(''));
    },
    __pget: (o, k) => {
      if (o === null || o === undefined) return null;
      if (o instanceof Map) return o.has(k) ? o.get(k) : null;
      if (Array.isArray(o) || typeof o === 'string') {
        const v = o[k];
        return v === undefined ? null : v;
      }
      if (typeof o === 'object') return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null;
      return null;
    },
    __pput: (o, k, v) => {
      if (o instanceof Map) {
        o.set(k, v);
        return v;
      }
      if (Array.isArray(o)) {
        o[k] = v;
        return v;
      }
      if (o && typeof o === 'object') {
        o[k] = v;
        return v;
      }
      return v;
    },
    __pmap: (pairs) => {
      const m = new Map();
      for (const p of pairs) m.set(p[0], p[1]);
      return m;
    },
    __pcount: phpCount,
    __pisset: phpIsset,
    __pempty: phpEmpty,
    __pincludes: (x, v) => toArr(x).some((e) => e === v),
    __phaskey: (m, k) => toEntries(m).some(([key]) => String(key) === String(k)),
    __pkeys: (x) => toEntries(x).map(([k]) => k),
    __pvalues: (x) => toEntries(x).map(([, v]) => v),
    __parr: toArr,
    __pimplode: (a, b) => {
      const sep = b === undefined ? '' : phpStr(a);
      const arr = b === undefined ? a : b;
      return toArr(arr).map(phpStr).join(sep);
    },
    __psort: (arr, cmp, reverse) => {
      if (Array.isArray(arr)) {
        arr.sort(cmp || ((a, b) => (a > b ? 1 : a < b ? -1 : 0)));
        if (reverse) arr.reverse();
      }
      return true;
    },
    __psprintf: (f, args) => fmt(f, args),
    __pprintf: (f, args) => {
      api.write(fmt(f, args));
      return fmt(f, args).length;
    },
    __pdump: (v) => {
      api.writeln(phpRepr(v));
      return true;
    },
    __pvar: (v) => {
      const out = [];
      phpDump(v, out);
      api.writeln(out.join('\n'));
      return undefined;
    },
    __pexit: () => {
      const e = new Error('exit');
      e.__exit = true;
      throw e;
    },
    __pfilter: (arr, cb) => {
      const fn = cb || phpTruthy;
      return toArr(arr).filter((v, i) => phpTruthy(fn(v, i)));
    },
    __preduce: (arr, cb, init, hasInit) => {
      const list = toArr(arr);
      if (hasInit) return list.reduce((acc, v) => cb(acc, v), init);
      return list.reduce((acc, v) => cb(acc, v));
    },
    __pmax: (...a) => {
      if (a.length === 1 && (Array.isArray(a[0]) || a[0] instanceof Map)) {
        const list = toArr(a[0]);
        return list.length ? list.reduce((x, y) => (x > y ? x : y)) : null;
      }
      return Math.max(...a.map(Number));
    },
    __pmin: (...a) => {
      if (a.length === 1 && (Array.isArray(a[0]) || a[0] instanceof Map)) {
        const list = toArr(a[0]);
        return list.length ? list.reduce((x, y) => (x < y ? x : y)) : null;
      }
      return Math.min(...a.map(Number));
    },
    __pnl2br: (s) => String(s).replace(/\r?\n/g, '<br />\n'),
    __pjsonenc: (v) => JSON.stringify(v instanceof Map ? Object.fromEntries(v) : v),
    __pjsondec: (s, assoc) => {
      const v = JSON.parse(String(s));
      if (!assoc) return v;
      const conv = (x) => {
        if (Array.isArray(x)) return x.map(conv);
        if (x && typeof x === 'object') {
          const m = new Map();
          for (const [k, y] of Object.entries(x)) m.set(k, conv(y));
          return m;
        }
        return x;
      };
      return conv(v);
    },
  };
}

const arg = (args, i, dflt = 'undefined') => (args[i] ? args[i].c : dflt);

const builtins = {
  count: (args) => ({ c: `__pcount(${arg(args, 0)})`, t: 'int' }),
  sizeof: (args) => ({ c: `__pcount(${arg(args, 0)})`, t: 'int' }),
  strlen: (args) => ({ c: `String(${arg(args, 0, '""')}).length`, t: 'int' }),
  strtoupper: (args) => ({ c: `String(${arg(args, 0, '""')}).toUpperCase()`, t: 'str' }),
  strtolower: (args) => ({ c: `String(${arg(args, 0, '""')}).toLowerCase()`, t: 'str' }),
  ucfirst: (args) => ({ c: `((__s) => __s.charAt(0).toUpperCase() + __s.slice(1))(String(${arg(args, 0, '""')}))`, t: 'str' }),
  lcfirst: (args) => ({ c: `((__s) => __s.charAt(0).toLowerCase() + __s.slice(1))(String(${arg(args, 0, '""')}))`, t: 'str' }),
  ucwords: (args) => ({ c: `String(${arg(args, 0, '""')}).replace(/\\b\\w/g, (__c) => __c.toUpperCase())`, t: 'str' }),
  trim: (args) => ({ c: `String(${arg(args, 0, '""')}).trim()`, t: 'str' }),
  ltrim: (args) => ({ c: `String(${arg(args, 0, '""')}).trimStart()`, t: 'str' }),
  rtrim: (args) => ({ c: `String(${arg(args, 0, '""')}).trimEnd()`, t: 'str' }),
  chop: (args) => ({ c: `String(${arg(args, 0, '""')}).trimEnd()`, t: 'str' }),
  str_repeat: (args) => ({ c: `String(${arg(args, 0, '""')}).repeat(Math.max(0, Number(${arg(args, 1, '0')})))`, t: 'str' }),
  str_replace: (args) => ({ c: `(() => { const __a = ${arg(args, 0)}; const __b = ${arg(args, 1)}; const __s = String(${arg(args, 2, '""')}); return (Array.isArray(__a) ? __a : [__a]).reduce((__acc, __x, __i) => __acc.split(String(__x)).join(String((Array.isArray(__b) ? __b : [__b])[__i] ?? (Array.isArray(__b) ? __b[0] : __b))), __s); })()`, t: 'str' }),
  str_ireplace: (args) => ({ c: `(() => { const __a = String(${arg(args, 0)}); const __b = String(${arg(args, 1)}); const __s = String(${arg(args, 2, '""')}); return __s.split(new RegExp(__a.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&'), 'gi')).join(__b); })()`, t: 'str' }),
  strpos: (args) => ({ c: `((__i) => (__i < 0 ? false : __i))(String(${arg(args, 0, '""')}).indexOf(String(${arg(args, 1, '""')}), Number(${arg(args, 2, '0')})))`, t: 'any' }),
  stripos: (args) => ({ c: `((__i) => (__i < 0 ? false : __i))(String(${arg(args, 0, '""')}).toLowerCase().indexOf(String(${arg(args, 1, '""')}).toLowerCase()))`, t: 'any' }),
  strrpos: (args) => ({ c: `((__i) => (__i < 0 ? false : __i))(String(${arg(args, 0, '""')}).lastIndexOf(String(${arg(args, 1, '""')})))`, t: 'any' }),
  str_contains: (args) => ({ c: `String(${arg(args, 0, '""')}).includes(String(${arg(args, 1, '""')}))`, t: 'bool' }),
  str_starts_with: (args) => ({ c: `String(${arg(args, 0, '""')}).startsWith(String(${arg(args, 1, '""')}))`, t: 'bool' }),
  str_ends_with: (args) => ({ c: `String(${arg(args, 0, '""')}).endsWith(String(${arg(args, 1, '""')}))`, t: 'bool' }),
  substr: (args) => ({ c: `String(${arg(args, 0, '""')}).substr(Number(${arg(args, 1, '0')}), ${args[2] ? `Number(${args[2].c})` : 'undefined'})`, t: 'str' }),
  strrev: (args) => ({ c: `Array.from(String(${arg(args, 0, '""')})).reverse().join('')`, t: 'str' }),
  str_pad: (args) => {
    const pad = arg(args, 2, '" "');
    const type = arg(args, 3, '1');
    return { c: `(() => { const __s = String(${arg(args, 0, '""')}); const __len = Number(${arg(args, 1, '0')}); const __p = String(${pad}).charAt(0) || ' '; const __t = Number(${type}); if (__s.length >= __len) return __s; const __n = __len - __s.length; if (__t === 0) return __p.repeat(__n) + __s; if (__t === 2) { const __l = Math.floor(__n / 2); return __p.repeat(__l) + __s + __p.repeat(__n - __l); } return __s + __p.repeat(__n); })()`, t: 'str' };
  },
  chr: (args) => ({ c: `String.fromCharCode(Number(${arg(args, 0, '0')}))`, t: 'str' }),
  ord: (args) => ({ c: `String(${arg(args, 0, '""')}).charCodeAt(0)`, t: 'int' }),
  sprintf: (args) => ({ c: `__psprintf(${arg(args, 0, '""')}, [${args.slice(1).map((a) => a.c).join(', ')}])`, t: 'str' }),
  printf: (args) => ({ c: `__pprintf(${arg(args, 0, '""')}, [${args.slice(1).map((a) => a.c).join(', ')}])`, t: 'int' }),
  implode: (args) => ({ c: `__pimplode(${arg(args, 0, '[]')}${args[1] ? ', ' + args[1].c : ''})`, t: 'str' }),
  join: (args) => ({ c: `__pimplode(${arg(args, 0, '[]')}${args[1] ? ', ' + args[1].c : ''})`, t: 'str' }),
  explode: (args) => ({ c: `String(${arg(args, 1, '""')}).split(String(${arg(args, 0, '""')}))`, t: 'any' }),
  array: (args) => ({ c: `[${args.map((a) => a.c).join(', ')}]`, t: 'any' }),
  array_push: (args) => ({ c: `(() => { const __a = ${arg(args, 0, '[]')}; for (const __v of [${args.slice(1).map((a) => a.c).join(', ')}]) __a.push(__v); return __a.length; })()`, t: 'int' }),
  array_pop: (args) => ({ c: `${arg(args, 0, '[]')}.pop()`, t: 'any' }),
  array_shift: (args) => ({ c: `${arg(args, 0, '[]')}.shift()`, t: 'any' }),
  array_unshift: (args) => ({ c: `${arg(args, 0, '[]')}.unshift(${args.slice(1).map((a) => a.c).join(', ')})`, t: 'int' }),
  array_sum: (args) => ({ c: `__parr(${arg(args, 0, '[]')}).reduce((__a, __v) => __a + Number(__v), 0)`, t: 'any' }),
  array_product: (args) => ({ c: `__parr(${arg(args, 0, '[]')}).reduce((__a, __v) => __a * Number(__v), 1)`, t: 'any' }),
  array_reverse: (args) => ({ c: `__parr(${arg(args, 0, '[]')}).slice().reverse()`, t: 'any' }),
  array_keys: (args) => ({ c: `__pkeys(${arg(args, 0, '[]')})`, t: 'any' }),
  array_values: (args) => ({ c: `__pvalues(${arg(args, 0, '[]')})`, t: 'any' }),
  array_map: (args) => ({ c: `__parr(${arg(args, 1, '[]')}).map(${arg(args, 0, '(__v) => __v')})`, t: 'any' }),
  array_filter: (args) => ({ c: `__pfilter(${arg(args, 0, '[]')}, ${arg(args, 1, 'null')})`, t: 'any' }),
  array_reduce: (args) => ({ c: `__preduce(${arg(args, 0, '[]')}, ${arg(args, 1, 'null')}, ${arg(args, 2, 'null')}, ${args[2] ? 'true' : 'false'})`, t: 'any' }),
  array_slice: (args) => ({ c: `__parr(${arg(args, 0, '[]')}).slice(Number(${arg(args, 1, '0')}), ${args[2] ? `Number(${args[2].c}) + Number(${arg(args, 1, '0')})` : 'undefined'})`, t: 'any' }),
  array_merge: (args) => ({ c: `[${args.map((a) => `...__parr(${a.c})`).join(', ')}]`, t: 'any' }),
  array_search: (args) => ({ c: `((__i) => (__i < 0 ? false : __i))(__parr(${arg(args, 1, '[]')}).indexOf(${arg(args, 0)}))`, t: 'any' }),
  in_array: (args) => ({ c: `__pincludes(${arg(args, 1, '[]')}, ${arg(args, 0)})`, t: 'bool' }),
  array_key_exists: (args) => ({ c: `__phaskey(${arg(args, 1, '[]')}, ${arg(args, 0)})`, t: 'bool' }),
  range: (args) => {
    const step = arg(args, 2, 'undefined');
    return { c: `(() => { const __a = Number(${arg(args, 0, '0')}); const __b = Number(${arg(args, 1, '0')}); const __st = ${step} === undefined ? (__a <= __b ? 1 : -1) : Math.abs(Number(${step})) * (__a <= __b ? 1 : -1); const __out = []; if (__st > 0) for (let __i = __a; __i <= __b; __i += __st) __out.push(__i); else if (__st < 0) for (let __i = __a; __i >= __b; __i += __st) __out.push(__i); return __out; })()`, t: 'any' };
  },
  sort: (args) => ({ c: `__psort(${arg(args, 0, '[]')}, null, false)`, t: 'bool' }),
  rsort: (args) => ({ c: `__psort(${arg(args, 0, '[]')}, null, true)`, t: 'bool' }),
  asort: (args) => ({ c: `__psort(${arg(args, 0, '[]')}, null, false)`, t: 'bool' }),
  arsort: (args) => ({ c: `__psort(${arg(args, 0, '[]')}, null, true)`, t: 'bool' }),
  ksort: (args) => ({ c: `(() => { const __a = ${arg(args, 0, '[]')}; if (Array.isArray(__a)) __a.sort((__x, __y) => (__x > __y ? 1 : __x < __y ? -1 : 0)); return true; })()`, t: 'bool' }),
  usort: (args) => ({ c: `__psort(${arg(args, 0, '[]')}, ${arg(args, 1, 'null')}, false)`, t: 'bool' }),
  uasort: (args) => ({ c: `__psort(${arg(args, 0, '[]')}, ${arg(args, 1, 'null')}, false)`, t: 'bool' }),
  number_format: (args) => {
    const dec = arg(args, 1, '0');
    const dsep = arg(args, 2, '"."');
    const tsep = arg(args, 3, '","');
    return { c: `(() => { const __n = Number(${arg(args, 0, '0')}); const __d = Number(${dec}); const __parts = __n.toFixed(Math.max(0, __d)).split('.'); __parts[0] = __parts[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g, String(${tsep})); return __parts.join(String(${dsep})); })()`, t: 'str' };
  },
  abs: (args) => ({ c: `Math.abs(Number(${arg(args, 0, '0')}))`, t: 'any' }),
  max: (args) => ({ c: `__pmax(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  min: (args) => ({ c: `__pmin(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
  round: (args) => ({ c: `((__n, __p) => { const __f = Math.pow(10, __p || 0); return Math.round(__n * __f) / __f; })(Number(${arg(args, 0, '0')}), ${arg(args, 1, '0')})`, t: 'any' }),
  floor: (args) => ({ c: `Math.floor(Number(${arg(args, 0, '0')}))`, t: 'float' }),
  ceil: (args) => ({ c: `Math.ceil(Number(${arg(args, 0, '0')}))`, t: 'float' }),
  pow: (args) => ({ c: `Math.pow(Number(${arg(args, 0, '0')}), Number(${arg(args, 1, '0')}))`, t: 'float' }),
  sqrt: (args) => ({ c: `Math.sqrt(Number(${arg(args, 0, '0')}))`, t: 'float' }),
  intdiv: (args) => ({ c: `Math.trunc(Number(${arg(args, 0, '0')}) / Number(${arg(args, 1, '1')}))`, t: 'int' }),
  intval: (args) => ({ c: `((__v) => { if (typeof __v === 'string') { const __m = __v.trim().match(/^[+-]?\\d+/); return __m ? parseInt(__m[0], 10) : 0; } return __v === null || __v === undefined || __v === false ? 0 : Math.trunc(Number(__v)); })(${arg(args, 0, '0')})`, t: 'int' }),
  floatval: (args) => ({ c: `((__v) => { if (typeof __v === 'string') { const __m = __v.trim().match(/^[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?/); return __m ? parseFloat(__m[0]) : 0; } return __v === null || __v === undefined || __v === false ? 0 : Number(__v); })(${arg(args, 0, '0')})`, t: 'float' }),
  doubleval: (args) => ({ c: `Number(${arg(args, 0, '0')})`, t: 'float' }),
  strval: (args) => ({ c: `__toStr(${arg(args, 0, '""')})`, t: 'str' }),
  is_numeric: (args) => ({ c: `((__v) => (typeof __v === 'number' && !Number.isNaN(__v)) || (typeof __v === 'string' && __v.trim() !== '' && !Number.isNaN(Number(__v))))(${arg(args, 0)})`, t: 'bool' }),
  is_int: (args) => ({ c: `(typeof ${arg(args, 0)} === 'number' && Number.isInteger(${arg(args, 0)}))`, t: 'bool' }),
  is_integer: (args) => ({ c: `(typeof ${arg(args, 0)} === 'number' && Number.isInteger(${arg(args, 0)}))`, t: 'bool' }),
  is_float: (args) => ({ c: `(typeof ${arg(args, 0)} === 'number' && !Number.isInteger(${arg(args, 0)}))`, t: 'bool' }),
  is_string: (args) => ({ c: `(typeof ${arg(args, 0)} === 'string')`, t: 'bool' }),
  is_bool: (args) => ({ c: `(typeof ${arg(args, 0)} === 'boolean')`, t: 'bool' }),
  is_array: (args) => ({ c: `(Array.isArray(${arg(args, 0)}) || ${arg(args, 0)} instanceof Map)`, t: 'bool' }),
  is_null: (args) => ({ c: `(${arg(args, 0)} === null || ${arg(args, 0)} === undefined)`, t: 'bool' }),
  empty: (args) => ({ c: `__pempty(${arg(args, 0)})`, t: 'bool' }),
  isset: (args) => ({ c: `(${args.map((a) => `(${a.c} !== null && ${a.c} !== undefined)`).join(' && ') || 'true'})`, t: 'bool' }),
  var_dump: (args) => ({ c: `__pvar(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
  print_r: (args) => ({ c: args[1] ? `(() => { const __s = __toStr(${arg(args, 0, '""')}); return __s; })()` : `__pdump(${arg(args, 0, '""')})`, t: args[1] ? 'str' : 'bool' }),
  readline: () => ({ c: '__readLineSync()', t: 'str' }),
  fgets: () => ({ c: '__readLineSync()', t: 'str' }),
  fread: () => ({ c: '__readLineSync()', t: 'str' }),
  file: () => ({ c: 'String(__readLineSync()).split("\\n")', t: 'any' }),
  nl2br: (args) => ({ c: `__pnl2br(${arg(args, 0, '""')})`, t: 'str' }),
  json_encode: (args) => ({ c: `__pjsonenc(${arg(args, 0)})`, t: 'str' }),
  json_decode: (args) => ({ c: `__pjsondec(${arg(args, 0, '""')}, ${arg(args, 1, 'false')})`, t: 'any' }),
  exit: () => ({ c: '__pexit()', t: 'void' }),
  die: () => ({ c: '__pexit()', t: 'void' }),
};

function phpSpecialPrimary(tok) {
  const c = this;
  const v = tok.v;
  if (v !== 'function' && v !== 'fn') return null;
  c.advance();
  c.expect('(');
  const params = [];
  c.parseParams(params, '()');
  c.expect(')');
  if (v === 'function' && c.atId('use')) {
    c.advance();
    c.expect('(');
    while (!c.at(')') && c.cur().t !== 'eof') {
      c.eat('&');
      c.advance();
      if (!c.eat(',')) break;
    }
    c.expect(')');
  }
  let ret = 'any';
  if (c.eat(':')) ret = c.parseType().kind;
  c.pushScope();
  const prevRet = c.currentReturn;
  c.currentReturn = ret === 'void' ? 'any' : ret;
  let body;
  if (v === 'fn') {
    c.expect('=>');
    const e = c.parseAssign();
    body = `{ return ${e.c}; }`;
  } else {
    body = c.parseBlock();
  }
  c.currentReturn = prevRet;
  c.popScope();
  return { c: `function(${params.map((p) => p.name).join(', ')}) ${body}`, t: 'any' };
}

function parsePhpArrayLiteral() {
  const c = this;
  const save = c.p;
  let depth = 0;
  let hasArrow = false;
  for (let i = c.p; i < c.toks.length; i++) {
    const tk = c.toks[i];
    if (tk.t === 'eof') break;
    if (tk.v === '[' || tk.v === '(' || tk.v === '{') depth++;
    else if (tk.v === ']' || tk.v === ')' || tk.v === '}') {
      depth--;
      if (depth === 0) break;
    } else if (depth === 1 && tk.v === '=>') hasArrow = true;
  }
  if (!hasArrow) {
    c.p = save;
    return null;
  }
  c.expect('[');
  c.parenDepth++;
  const pairs = [];
  let nextIdx = 0;
  while (!c.at(']')) {
    const first = c.parseExpr();
    if (c.eat('=>')) {
      const v = c.parseExpr();
      pairs.push(`[${first.c}, ${v.c}]`);
    } else {
      pairs.push(`[${nextIdx++}, ${first.c}]`);
    }
    if (!c.eat(',')) break;
  }
  c.parenDepth--;
  c.expect(']');
  return { c: `__pmap([${pairs.join(', ')}])`, t: 'any' };
}

function parsePhpEcho(kw) {
  const c = this;
  c.advance();
  const args = [];
  do {
    args.push(c.parseExpr());
  } while (c.eat(','));
  c.endStmt();
  if (!args.length) return '';
  if (kw === 'echo') return `__echo(${args.map((a) => a.c).join(', ')});`;
  return `__echo(${args[0].c});`;
}

function parsePhpForeach(toks) {
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'id' || t.v !== 'foreach') continue;
    if (!toks[i + 1] || toks[i + 1].v !== '(') continue;
    let depth = 0;
    let asIdx = -1;
    let closeIdx = -1;
    for (let j = i + 1; j < toks.length; j++) {
      const v = toks[j].v;
      if (toks[j].t === 'eof') break;
      if (v === '(' || v === '[' || v === '{') depth++;
      else if (v === ')' || v === ']' || v === '}') {
        depth--;
        if (depth === 0) {
          closeIdx = j;
          break;
        }
      } else if (depth === 1 && toks[j].t === 'id' && v === 'as') asIdx = j;
    }
    if (asIdx < 0 || closeIdx < 0 || closeIdx <= asIdx) continue;
    const left = toks.slice(i + 2, asIdx);
    const right = toks.slice(asIdx + 1, closeIdx);
    const arrow = right.findIndex((tk) => tk.v === '=>');
    let vars;
    if (arrow >= 0) {
      const k = right[arrow - 1];
      const v = right[arrow + 1];
      if (!k || !v) continue;
      vars = [k, { t: 'op', v: ',', i: k.i }, v];
    } else {
      if (!right[0]) continue;
      vars = [right[0]];
    }
    const repl = [
      { t: 'id', v: 'for', i: t.i, nl: t.nl },
      { t: 'op', v: '(', i: t.i },
      ...vars,
      { t: 'id', v: 'in', i: t.i },
      ...left,
      { t: 'op', v: ')', i: t.i },
    ];
    toks.splice(i, closeIdx - i + 1, ...repl);
  }
  return toks;
}

function phpPre(src) {
  let s = String(src).replace(/\r\n?/g, '\n');
  s = s.replace(/<\?(?:php)?/g, (m) => ' '.repeat(m.length));
  s = s.replace(/\?>/g, '  ');
  let toks = tokenize(s, PHP_TOK);
  toks = parsePhpForeach(toks);
  const vars = new Set();
  for (const tk of toks) {
    if (tk.t === 'id' && /^\$[A-Za-z_]\w*$/.test(tk.v) && tk.v !== '$this') vars.add(tk.v);
  }
  if (!vars.size) return toks;
  const decl = tokenize(`let ${[...vars].join(', ')};`, PHP_TOK).slice(0, -1);
  const out = [...decl, ...toks];
  for (const tk of out) tk.nl = false;
  return out;
}

function phpInterp(t) {
  if (t.t !== 'str') return null;
  const raw = t.text;
  if (t.quote === "'") {
    const s = raw.replace(/\\\\/g, '\\').replace(/\\'/g, "'");
    return { c: JSON.stringify(s), t: 'str', strLit: true, value: s };
  }
  if (!/[$\\]/.test(raw)) return null;
  const parts = [];
  let lit = '';
  const flush = () => {
    if (lit) {
      parts.push(JSON.stringify(lit));
      lit = '';
    }
  };
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const nx = raw[i + 1];
      lit += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx === 'r' ? '\r' : nx === '0' ? '\0' : nx === '$' || nx === '"' || nx === '\\' ? nx : '\\' + nx;
      i += 2;
      continue;
    }
    if (ch === '{' && raw[i + 1] === '$') {
      let depth = 1;
      let j = i + 1;
      for (; j < raw.length && depth > 0; j++) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}') depth--;
      }
      const end = j - 1;
      flush();
      parts.push(`__toStr(${this.parseEmbeddedExpr(raw.slice(i + 1, end)).c})`);
      i = end + 1;
      continue;
    }
    if (ch === '$' && /[A-Za-z_]/.test(raw[i + 1] || '')) {
      let j = i + 1;
      while (j < raw.length && /[A-Za-z0-9_]/.test(raw[j])) j++;
      flush();
      parts.push(`__toStr(${this.parseEmbeddedExpr(raw.slice(i, j)).c})`);
      i = j;
      continue;
    }
    lit += ch;
    i++;
  }
  flush();
  if (!parts.length) return { c: '""', t: 'str' };
  return { c: parts.reduce((a, b) => `__concat(${a}, ${b})`), t: 'str' };
}

export const php = {
  id: 'php',
  file: 'main.php',
  preTokenize: phpPre,
  tokenize: PHP_TOK,
  interp: phpInterp,
  fnKeywords: new Set(['function']),
  modifiers: new Set(['public', 'private', 'protected', 'static', 'final', 'abstract', 'readonly']),
  varKeywords: new Set(['let']),
  declStyle: 'let',
  bools: { true: 'true', false: 'false', TRUE: 'true', FALSE: 'false', True: 'true', False: 'false' },
  nulls: ['null', 'NULL', 'Null'],
  nullValue: 'null',
  unknownIsAny: true,
  allowTopLevelStatements: true,
  nullableTypes: true,
  noDotMember: true,
  arrowOp: true,
  concatOp: '.',
  concatAssign: true,
  intDivision: false,
  stringConcatPlus: false,
  tryStmt: true,
  allowSwitch: true,
  forInKeyword: 'in',
  forInInside: true,
  foreachKw: true,
  inOperator: false,
  specialStmt: new Set(['echo', 'print']),
  parseSpecialStmt: parsePhpEcho,
  parseSpecialPrimary: phpSpecialPrimary,
  parseBracketLiteral: parsePhpArrayLiteral,
  indexGet: (o, i) => `__pget(${o}, ${i})`,
  indexSet: (o, i, v) => `__pput(${o}, ${i}, ${v})`,
  constants: {
    PHP_EOL: ['"\\n"', 'str'],
    PHP_INT_MAX: ['Number.MAX_SAFE_INTEGER', 'int'],
    STDIN: ['0', 'int'],
    STDOUT: ['1', 'int'],
    M_PI: ['Math.PI', 'float'],
  },
  knownTypes: new Set(['int', 'float', 'string', 'bool', 'array', 'object', 'mixed', 'void', 'callable', 'iterable']),
  builtins,
  runtimeGlobals: phpGlobals,
};

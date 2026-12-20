import { tokenize } from './clike.js';

const ZIG_TYPES = new Set([
  'i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize',
  'f16', 'f32', 'f64', 'f80', 'f128', 'bool', 'void', 'noreturn', 'type', 'anyerror', 'anyframe', 'anytype',
]);

function zigIter(x) {
  if (Array.isArray(x)) return x.slice();
  if (typeof x === 'string') return Array.from(x);
  if (x instanceof Map) return [...x.entries()];
  if (x instanceof Set) return [...x.values()];
  if (x && typeof x[Symbol.iterator] === 'function') return [...x];
  if (x && typeof x === 'object') return Object.entries(x);
  throw new Error('valore non iterabile');
}

function zShow(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return '[' + v.map(zShow).join(', ') + ']';
  return String(v);
}

function zfmt(fmt, args) {
  let i = 0;
  const list = Array.isArray(args) ? args : args === undefined ? [] : [args];
  return String(fmt).replace(/\{([^{}]*)\}/g, (m, spec) => {
    void m;
    const v = list[i++];
    const k = spec.split(':')[0].trim();
    if (k === 's') return String(v);
    if (k === 'd') return String(Number(v));
    if (k === 'x') return (Number(v) >>> 0).toString(16);
    if (k === 'X') return (Number(v) >>> 0).toString(16).toUpperCase();
    if (k === 'b') return (Number(v) >>> 0).toString(2);
    if (k === 'c') return String.fromCharCode(Number(v));
    return zShow(v);
  });
}

function zigGlobals(api) {
  return {
    __zprint: (fmt, args) => {
      api.write(zfmt(fmt, args));
    },
    __zassert: (c) => {
      if (!c) throw new Error('assertion fallita');
      return undefined;
    },
    __zint: (x) => Math.trunc(Number(x)),
    __zdivTrunc: (a, b) => {
      if (Number(b) === 0) throw new Error('divisione per zero');
      return Math.trunc(Number(a) / Number(b));
    },
    __zenum: (x) => zigIter(x).map((v, i) => [v, i]),
  };
}

function findBlockEnd(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function rewriteWhileSteps(src) {
  const re = /\bwhile\s*\(([^()]*)\)\s*:\s*\(([^()]*)\)\s*\{/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    const open = re.lastIndex - 1;
    const close = findBlockEnd(src, open);
    if (close < 0) break;
    out += src.slice(last, m.index) + `while (${m[1]}) { try {`;
    out += rewriteWhileSteps(src.slice(open + 1, close));
    out += `} finally { ${m[2]}; } }`;
    last = close + 1;
    re.lastIndex = close + 1;
  }
  return out + src.slice(last);
}

function zigPre(src) {
  let s = String(src).replace(/\r\n?/g, '\n');
  s = s.replace(/^[ \t]*const\s+[A-Za-z_]\w*\s*=\s*@import\s*\([^)]*\)\s*;?[ \t]*$/gm, '');
  s = s.replace(/\bstd\s*\.\s*debug\s*\.\s*print\s*\(/g, '__zprint(');
  s = s.replace(/\bstd\s*\.\s*debug\s*\.\s*assert\s*\(/g, '__zassert(');
  s = s.replace(/\bstd\s*\.\s*math\s*\.\s*pi\b/g, 'Math.PI');
  s = s.replace(/\bstd\s*\.\s*math\s*\.\s*e\b/g, 'Math.E');
  s = s.replace(/\bstd\s*\.\s*math\s*\.\s*/g, 'Math.');
  s = s.replace(/@(min|max|abs|sqrt|floor|ceil|round|trunc)\s*\(/g, 'Math.$1(');
  s = s.replace(/@as\s*\(\s*[A-Za-z_][\w.]*\s*,\s*/g, '(');
  s = s.replace(/@intCast\s*\(\s*/g, '__zint(');
  s = s.replace(/@floatFromInt\s*\(\s*/g, 'Number(');
  s = s.replace(/@intFromFloat\s*\(\s*/g, 'Math.trunc(');
  s = s.replace(/@intFromBool\s*\(\s*/g, 'Number(');
  s = s.replace(/\btry\s+(?=[A-Za-z_@(])/g, '');
  s = s.replace(/\bfor\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*0\s*\.\.\s*\)\s*\|\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\|\s*\{/g, 'for (__zenum($1)) |__zp| { const $2 = __zp[0]; const $3 = __zp[1];');
  s = rewriteWhileSteps(s);
  s = s.replace(/\b(?:pub\s+)?fn\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s+([!?]?[A-Za-z_][\w.]*(?:\([^)]*\))?)\s*\{/g, (m, name, params, ret) => `fn ${name}(${params}) -> ${ret.replace(/^[!?]/, '')} {`);
  s = s.replace(/\[\s*_\s*\]\s*[A-Za-z_]\w*\s*\{/g, '{');
  s = s.replace(/\.\s*\{/g, '{');
  s = s.replace(/(?<![\w$])_\s*=\s*(?!=)/g, '');
  return tokenize(s, { file: 'main.zig' });
}

const methods = {
  len: (b) => ({ c: `__len(${b.c})`, t: 'int' }),
};

export const zig = {
  id: 'zig',
  file: 'main.zig',
  preTokenize: zigPre,
  modifiers: new Set(['pub', 'export', 'extern', 'inline', 'comptime']),
  fnKeywords: new Set(['fn']),
  varKeywords: new Set(['const', 'var']),
  declStyle: 'let',
  bools: { true: 'true', false: 'false' },
  nulls: ['null', 'undefined'],
  nullValue: 'null',
  unknownIsAny: true,
  braceArrays: true,
  zigFor: true,
  tryStmt: true,
  allowSwitch: false,
  intDivision: true,
  strictBool: false,
  needMain: true,
  callMain: true,
  mainCallCode: 'main();',
  missingMain: 'manca la funzione main()',
  knownTypes: ZIG_TYPES,
  typeStart: (t, c) => {
    if (t.t === 'id' && (ZIG_TYPES.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
  memberHooks: {
    len: (b) => methods.len(b),
  },
  methods,
  builtins: {
    len: (args) => ({ c: `__len(${args[0] ? args[0].c : '[]'})`, t: 'int' }),
    divTrunc: (args) => ({ c: `__zdivTrunc(${args[0].c}, ${args[1].c})`, t: 'int' }),
  },
  runtimeGlobals: zigGlobals,
};

const GO_TYPES = new Set([
  'bool', 'byte', 'complex64', 'complex128', 'error', 'float32', 'float64', 'int', 'int8', 'int16', 'int32', 'int64',
  'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr', 'any', 'comparable',
]);

function goVal(v) {
  if (v === null || v === undefined) return '<nil>';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return '[' + v.map(goVal).join(' ') + ']';
  if (v instanceof Map) return 'map[' + [...v.entries()].map(([k, x]) => `${goVal(k)}:${goVal(x)}`).join(' ') + ']';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return String(v);
}

function goFormat(fmt, args) {
  const f = String(fmt);
  let ai = 0;
  let out = '';
  for (let i = 0; i < f.length; i++) {
    const ch = f[i];
    if (ch !== '%') {
      out += ch;
      continue;
    }
    if (f[i + 1] === '%') {
      out += '%';
      i++;
      continue;
    }
    const m = /^%([-+# 0]*)(\d+)?(?:\.(\d+))?([a-zA-Z])/.exec(f.slice(i));
    if (!m) {
      out += ch;
      continue;
    }
    i += m[0].length - 1;
    const flags = m[1] || '';
    const width = m[2] ? Number(m[2]) : 0;
    const prec = m[3] !== undefined ? Number(m[3]) : null;
    const verb = m[4];
    const val = args[ai++];
    let s;
    if (verb === 'd' || verb === 'i') s = String(Math.trunc(Number(val)));
    else if (verb === 'f' || verb === 'F') s = Number(val).toFixed(prec === null ? 6 : prec);
    else if (verb === 'e' || verb === 'E') {
      s = Number(val).toExponential(prec === null ? 6 : prec);
      if (verb === 'E') s = s.toUpperCase();
    } else if (verb === 'g' || verb === 'G') s = String(Number(val));
    else if (verb === 's') {
      s = typeof val === 'string' ? val : goVal(val);
      if (prec !== null) s = s.slice(0, prec);
    } else if (verb === 'q') s = JSON.stringify(typeof val === 'string' ? val : goVal(val));
    else if (verb === 't') s = val ? 'true' : 'false';
    else if (verb === 'c') s = typeof val === 'number' ? String.fromCodePoint(val) : String(val);
    else if (verb === 'x' || verb === 'X') {
      if (typeof val === 'string') s = [...val].map((c) => c.codePointAt(0).toString(16).padStart(2, '0')).join('');
      else s = Math.trunc(Number(val)).toString(16);
      if (verb === 'X') s = s.toUpperCase();
    } else if (verb === 'o') s = Math.trunc(Number(val)).toString(8);
    else if (verb === 'b') s = Math.trunc(Number(val)).toString(2);
    else if (verb === 'T') {
      if (val === null || val === undefined) s = '<nil>';
      else if (Array.isArray(val)) s = '[]interface {}';
      else if (typeof val === 'number') s = Number.isInteger(val) ? 'int' : 'float64';
      else if (typeof val === 'string') s = 'string';
      else if (typeof val === 'boolean') s = 'bool';
      else s = typeof val;
    } else if (verb === 'p') s = '0x0';
    else s = goVal(val);
    if (width > s.length) {
      if (flags.includes('-')) s = s.padEnd(width, ' ');
      else if (flags.includes('0') && /^[0-9+-]/.test(s)) {
        if (/^[+-]/.test(s)) s = s[0] + s.slice(1).padStart(width - 1, '0');
        else s = s.padStart(width, '0');
      } else s = s.padStart(width, ' ');
    }
    if (flags.includes('+') && /^[0-9]/.test(s)) s = '+' + s;
    out += s;
  }
  return out;
}

function goGlobals(api) {
  const println = (...a) => api.writeln(a.map(goVal).join(' '));
  const print = (...a) => {
    let out = '';
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (typeof v === 'string') out += v;
      else out += (i > 0 && typeof a[i - 1] !== 'string' ? ' ' : '') + goVal(v);
    }
    api.write(out);
  };
  const printf = (fmt, ...a) => api.write(goFormat(fmt, a));
  const sprintf = (fmt, ...a) => goFormat(fmt, a);
  const setRef = (ref, text) => {
    if (ref && typeof ref.set === 'function') {
      const cur = ref.get();
      if (typeof cur === 'number') ref.set(Number(text));
      else if (typeof cur === 'boolean') ref.set(text === 'true' || text === '1');
      else ref.set(text);
    }
  };
  const scan = (...refs) => {
    let n = 0;
    for (const r of refs) {
      const t = api.readTokenSync();
      setRef(r, t);
      n++;
    }
    return n;
  };
  const scanln = (...refs) => {
    const t = api.readLineSync();
    const parts = t.trim().split(/\s+/).filter(Boolean);
    let n = 0;
    for (const r of refs) {
      if (n >= parts.length) break;
      setRef(r, parts[n]);
      n++;
    }
    return n;
  };
  const scanner = () => {
    let cur = '';
    let done = false;
    return {
      Scan: () => {
        if (done) return false;
        try {
          cur = api.readLineSync();
          return true;
        } catch {
          done = true;
          return false;
        }
      },
      Text: () => cur,
      Bytes: () => [...cur].map((c) => c.charCodeAt(0)),
      Err: () => null,
    };
  };
  const bufio = {
    NewScanner: () => scanner(),
    NewReader: () => ({ ReadString: (d) => [api.readLineSync() + (d === undefined ? '' : d), null] }),
    ScanLines: () => {},
    ScanWords: () => {},
  };
  const fmt = {
    Println: println,
    Print: print,
    Printf: printf,
    Sprintf: sprintf,
    Scan: scan,
    Scanln: scanln,
    Sprint: (...a) => a.map(goVal).join(''),
    Sprintln: (...a) => a.map(goVal).join(' ') + '\n',
    Fprintln: (w, ...a) => println(...a),
    Fprintf: (w, f, ...a) => printf(f, ...a),
  };
  const strings = {
    ToUpper: (s) => String(s).toUpperCase(),
    ToLower: (s) => String(s).toLowerCase(),
    Contains: (s, sub) => String(s).includes(String(sub)),
    ContainsAny: (s, chars) => [...String(chars)].some((c) => String(s).includes(c)),
    ContainsRune: (s, r) => String(s).includes(typeof r === 'number' ? String.fromCodePoint(r) : String(r)),
    Split: (s, sep) => String(s).split(String(sep)),
    Join: (arr, sep) => arr.join(String(sep)),
    HasPrefix: (s, p) => String(s).startsWith(String(p)),
    HasSuffix: (s, p) => String(s).endsWith(String(p)),
    TrimSpace: (s) => String(s).trim(),
    Trim: (s, cut) => {
      let a = String(s);
      const c = String(cut);
      while (a.length && c.includes(a[0])) a = a.slice(1);
      while (a.length && c.includes(a[a.length - 1])) a = a.slice(0, -1);
      return a;
    },
    TrimPrefix: (s, p) => (String(s).startsWith(String(p)) ? String(s).slice(String(p).length) : String(s)),
    TrimSuffix: (s, p) => (String(s).endsWith(String(p)) ? String(s).slice(0, String(s).length - String(p).length) : String(s)),
    TrimLeft: (s, cut) => String(s).replace(new RegExp(`^[${String(cut).replace(/[\\\]^-]/g, '\\$&')}]+`), ''),
    TrimRight: (s, cut) => String(s).replace(new RegExp(`[${String(cut).replace(/[\\\]^-]/g, '\\$&')}]+$`), ''),
    ReplaceAll: (s, a, b) => String(s).split(String(a)).join(String(b)),
    Replace: (s, a, b, n) => {
      let out = String(s);
      const lim = n === undefined || Number(n) < 0 ? Infinity : Number(n);
      let count = 0;
      let from = 0;
      while (count < lim) {
        const at = out.indexOf(String(a), from);
        if (at < 0) break;
        out = out.slice(0, at) + String(b) + out.slice(at + String(a).length);
        from = at + String(b).length;
        count++;
      }
      return out;
    },
    Index: (s, sub) => String(s).indexOf(String(sub)),
    LastIndex: (s, sub) => String(s).lastIndexOf(String(sub)),
    Repeat: (s, n) => String(s).repeat(Math.max(0, Number(n))),
    Count: (s, sub) => {
      const str = String(s);
      const sub2 = String(sub);
      if (!sub2) return [...str].length + 1;
      let c = 0;
      let at = 0;
      for (;;) {
        const i = str.indexOf(sub2, at);
        if (i < 0) break;
        c++;
        at = i + sub2.length;
      }
      return c;
    },
    Fields: (s) => String(s).trim().split(/\s+/).filter(Boolean),
    EqualFold: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
  };
  const strconv = {
    Atoi: (s) => {
      const n = parseInt(String(s).trim(), 10);
      if (Number.isNaN(n)) return [0, new Error(`strconv.Atoi: parsing "${s}": invalid syntax`)];
      return [n, null];
    },
    Itoa: (n) => String(Math.trunc(Number(n))),
    ParseInt: (s, base, bits) => {
      const n = parseInt(String(s).trim(), base === undefined ? 10 : Number(base));
      if (Number.isNaN(n)) return [0, new Error(`strconv.ParseInt: parsing "${s}": invalid syntax`)];
      return [n, null];
    },
    ParseFloat: (s) => {
      const n = Number(String(s).trim());
      if (Number.isNaN(n)) return [0, new Error(`strconv.ParseFloat: parsing "${s}": invalid syntax`)];
      return [n, null];
    },
    FormatInt: (n, base) => Math.trunc(Number(n)).toString(Number(base) || 10),
    FormatFloat: (f, fmtc, prec) => Number(f).toFixed(prec === undefined ? 6 : Number(prec)),
    Quote: (s) => JSON.stringify(String(s)),
  };
  const math = {
    Sqrt: Math.sqrt,
    Abs: Math.abs,
    Pow: Math.pow,
    Floor: Math.floor,
    Ceil: Math.ceil,
    Round: Math.round,
    Max: Math.max,
    Min: Math.min,
    Mod: (a, b) => a % b,
    Pi: Math.PI,
    Inf: Infinity,
    Log: Math.log,
    Log2: Math.log2,
    Log10: Math.log10,
    Sin: Math.sin,
    Cos: Math.cos,
    Tan: Math.tan,
    Trunc: Math.trunc,
  };
  const sortPkg = {
    Ints: (a) => {
      a.sort((x, y) => x - y);
    },
    Strings: (a) => {
      a.sort();
    },
    Float64s: (a) => {
      a.sort((x, y) => x - y);
    },
    Slice: (a, less) => {
      a.sort((x, y) => (less(x, y) ? -1 : less(y, x) ? 1 : 0));
    },
  };
  const nullWriter = { Write: () => 0 };
  const osPkg = {
    Exit: (code) => {
      const e = new Error('uscita');
      e.__exit = true;
      e.code = code;
      throw e;
    },
    Args: [],
    Getenv: () => '',
    Stdout: nullWriter,
    Stderr: nullWriter,
  };
  const errorsPkg = { New: (msg) => new Error(String(msg)) };
  const timePkg = {
    Sleep: () => {},
    Now: () => ({ Unix: () => Math.floor(Date.now() / 1000), String: () => new Date().toISOString() }),
    Second: 1,
    Millisecond: 1,
    Nanosecond: 1,
  };
  return {
    __go_fmt: fmt,
    __go_strings: strings,
    __go_strconv: strconv,
    __go_math: math,
    __go_sort: sortPkg,
    __go_os: osPkg,
    __go_errors: errorsPkg,
    __go_time: timePkg,
    __go_bufio: bufio,
    __go_keys: (x) => {
      if (Array.isArray(x) || typeof x === 'string') return [...Array(x.length).keys()];
      if (x instanceof Map) return [...x.keys()];
      if (x && typeof x === 'object') return Object.keys(x);
      return [];
    },
    __go_range: (x) => {
      if (Array.isArray(x) || typeof x === 'string') return [...x].map((v, i) => [i, v]);
      if (x instanceof Map) return [...x.entries()];
      if (x && typeof x === 'object') return Object.entries(x);
      return [];
    },
    __go_append: (arr, items) => (Array.isArray(arr) ? [...arr, ...items] : [...items]),
    __go_copy: (dst, src) => {
      let n = 0;
      for (let i = 0; i < src.length && i < dst.length; i++) {
        dst[i] = src[i];
        n++;
      }
      return n;
    },
    __go_delete: (m, k) => {
      if (m instanceof Map) m.delete(k);
      else if (m && typeof m === 'object') delete m[k];
      return undefined;
    },
    __go_panic: (v) => {
      throw new Error(typeof v === 'string' ? v : goVal(v));
    },
  };
}

function goTypes() {
  const n = (v) => Math.trunc(Number(v));
  const f = (v) => Number(v);
  const s = (v) => goVal(v);
  const b = (v) => !!v;
  const mark = (fn) => {
    fn.__plain = true;
    return fn;
  };
  const types = {
    int: mark(n),
    int8: mark(n),
    int16: mark(n),
    int32: mark(n),
    int64: mark(n),
    uint: mark(n),
    uint8: mark(n),
    uint16: mark(n),
    uint32: mark(n),
    uint64: mark(n),
    uintptr: mark(n),
    byte: mark(n),
    rune: mark(n),
    float32: mark(f),
    float64: mark(f),
    bool: mark(b),
    string: mark(s),
  };
  return types;
}

function goFnHeader() {
  const c = this;
  if (c.atId('func')) c.advance();
  let recv = null;
  if (c.at('(')) {
    c.advance();
    const parts = [];
    while (!c.at(')') && c.cur().t !== 'eof') {
      const tk = c.advance();
      if (tk.t === 'id' && tk.v !== '_') parts.push(tk.v);
    }
    c.expect(')');
    if (parts.length >= 2) recv = { name: parts[parts.length - 2], type: parts[parts.length - 1] };
    else if (parts.length === 1) recv = { name: parts[0], type: parts[0] };
  }
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della funzione atteso');
  const name = nameTok.v;
  if (c.at('[')) {
    c.advance();
    c.skipBalanced('[', ']');
  }
  const params = [];
  if (c.at('(')) {
    c.advance();
    c.parseParams(params, '()');
    c.expect(')');
  }
  let ret = 'void';
  if (c.at('(')) {
    c.advance();
    let first = null;
    let count = 0;
    while (!c.at(')') && c.cur().t !== 'eof') {
      if (c.cur().t === 'id' && (c.peek().t === 'id' || c.peek().v === '[' || c.peek().v === '*')) c.advance();
      const ty = c.parseType();
      if (first === null) first = ty.kind;
      count++;
      if (!c.eat(',')) break;
    }
    c.expect(')');
    ret = count === 1 && first ? first : 'any';
  } else if (c.cur().t === 'id' && !c.at('{')) {
    ret = c.parseType().kind;
  }
  if (recv) {
    params.unshift({ name: recv.name, type: 'any', alias: 'this' });
    c.currentType = { name: `__types.${recv.type}.prototype` };
  }
  return { name, params, ret };
}

function parseGoTypeSpec(c) {
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome del tipo atteso');
  const name = nameTok.v;
  if (c.at('[')) {
    c.advance();
    c.skipBalanced('[', ']');
  }
  if (c.atId('struct')) {
    c.advance();
    c.expect('{');
    const fields = [];
    while (!c.at('}') && c.cur().t !== 'eof') {
      if (c.eat(';')) continue;
      const line = [];
      let depth = 0;
      while (c.cur().t !== 'eof') {
        const tk = c.cur();
        if (depth === 0 && (tk.v === '}' || tk.v === ';' || (tk.nl && line.length))) break;
        if (tk.v === '(' || tk.v === '[' || tk.v === '{') depth++;
        else if (tk.v === ')' || tk.v === ']' || tk.v === '}') depth--;
        if (tk.v === ';' || tk.v === '}') break;
        line.push(tk);
        c.advance();
      }
      if (!line.length) continue;
      const names = [];
      let typeStart = -1;
      if (line.length === 1) {
        if (line[0].t === 'id') {
          names.push(line[0].v);
          typeStart = 0;
        }
      } else {
        let i = 0;
        for (;;) {
          if (line[i] && line[i].t === 'id') {
            names.push(line[i].v);
            if (line[i + 1] && line[i + 1].v === ',' && line[i + 2]) {
              i += 2;
              continue;
            }
            typeStart = i + 1;
          }
          break;
        }
      }
      if (!names.length || typeStart < 0) continue;
      const typeText = line.slice(typeStart).map((tk) => tk.v).join('');
      let def = 'null';
      if (/^(u?int|float|byte|rune|complex|uintptr)/.test(typeText)) def = '0';
      else if (/^string/.test(typeText)) def = "''";
      else if (/^bool/.test(typeText)) def = 'false';
      for (const fn of names) {
        fields.push({ name: fn, def });
      }
    }
    c.expect('}');
    c.types.set(name, { class: true });
    if (c.d.structTypes) c.d.structTypes.add(name);
    const args = fields.map((f) => f.name).join(', ');
    const body = fields.map((f) => `this.${f.name} = ${f.name} === undefined ? ${f.def} : ${f.name};`).join(' ');
    return `__types.${name} = function(${args}) { ${body} };`;
  }
  const ty = c.parseType();
  c.eat(';');
  c.types.set(name, {});
  if (c.d.knownTypes) c.d.knownTypes.add(name);
  void ty;
  return '';
}

function parseGoTypeDecl() {
  const c = this;
  c.expect('type');
  if (c.at('(')) {
    c.advance();
    const out = [];
    while (!c.at(')') && c.cur().t !== 'eof') {
      if (c.eat(';')) continue;
      out.push(parseGoTypeSpec(c));
    }
    c.expect(')');
    return out.filter(Boolean).join('\n');
  }
  return parseGoTypeSpec(c);
}

const goStructTypes = new Set();

export const go = {
  id: 'go',
  file: 'main.go',
  newlineStatements: true,
  specialTop: new Set(['package', 'var', 'const']),
  parseSpecialTop(mods, kw) {
    if (kw === 'package') {
      this.advance();
      while (this.cur().t !== 'eof' && !this.cur().nl) this.advance();
      return '';
    }
    return this.parseKeywordDecl(mods, this.cur());
  },
  fnKeywords: new Set(['func']),
  fnHeader: goFnHeader,
  goTypes: true,
  goRange: true,
  goFor: true,
  shortDecl: true,
  importLine: 'import',
  goImport: 'import',
  onImport: () => {},
  typeDeclKeywords: new Set(['type']),
  parseTypeDecl: parseGoTypeDecl,
  modifiers: new Set(['var', 'const']),
  allowSwitch: true,
  noFallthrough: true,
  implicitBreak: 'break;',
  coverlessSwitch: true,
  structLiterals: 'go',
  structTypes: goStructTypes,
  bools: { true: 'true', false: 'false' },
  nulls: ['nil'],
  indexGet: (obj, idx) => `${obj}[${idx}]`,
  indexSet: (obj, idx, val) => `(${obj}[${idx}] = ${val})`,
  intDivision: true,
  assignmentIsExpr: false,
  defaultFor: (kind) => (kind === 'int' ? '0' : kind === 'float' ? '0' : kind === 'bool' ? 'false' : kind === 'str' ? "''" : 'null'),
  idAlias: {
    fmt: { c: '__go_fmt', t: 'any' },
    strings: { c: '__go_strings', t: 'any' },
    strconv: { c: '__go_strconv', t: 'any' },
    math: { c: '__go_math', t: 'any' },
    sort: { c: '__go_sort', t: 'any' },
    os: { c: '__go_os', t: 'any' },
    errors: { c: '__go_errors', t: 'any' },
    time: { c: '__go_time', t: 'any' },
    bufio: { c: '__go_bufio', t: 'any' },
  },
  newMap: {
    make: () => '[]',
  },
  parseSpecialPrimary(t) {
    const d = this.d;
    if (t.v === 'make') {
      this.advance();
      this.expect('(');
      const ty = this.parseType();
      let code = '[]';
      if (ty.text.startsWith('map')) code = '{}';
      else if (/^chan/.test(ty.text)) code = '[]';
      if (this.eat(',')) {
        const n = this.parseExpr();
        if (code === '[]') {
          const fill = d.defaultFor(ty.kind);
          code = `new Array(${n.c}).fill(${fill})`;
          if (this.eat(',')) this.parseExpr();
        } else {
          code = '{}';
        }
      }
      this.expect(')');
      return { c: code, t: 'any' };
    }
    if (t.v === 'new') {
      this.advance();
      this.expect('(');
      const ty = this.parseType();
      this.expect(')');
      return { c: `__go_new(${JSON.stringify(ty.text)}, ${JSON.stringify(ty.kind)})`, t: 'any' };
    }
    return null;
  },
  builtins: {
    len: (args) => ({ c: `__len(${args[0].c})`, t: 'int' }),
    cap: (args) => ({ c: `__len(${args[0].c})`, t: 'int' }),
    append: (args) => ({ c: `__go_append(${args[0].c}, [${args.slice(1).map((a) => a.c).join(', ')}])`, t: 'any' }),
    copy: (args) => ({ c: `__go_copy(${args[0].c}, ${args[1].c})`, t: 'int' }),
    delete: (args) => ({ c: `__go_delete(${args[0].c}, ${args[1].c})`, t: 'void' }),
    panic: (args) => ({ c: `__go_panic(${args[0].c})`, t: 'void' }),
    println: (args) => ({ c: `__go_fmt.Println(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    print: (args) => ({ c: `__go_fmt.Print(${args.map((a) => a.c).join(', ')})`, t: 'void' }),
    min: (args) => ({ c: `Math.min(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
    max: (args) => ({ c: `Math.max(${args.map((a) => a.c).join(', ')})`, t: 'any' }),
    close: () => ({ c: 'undefined', t: 'void' }),
    recover: () => ({ c: 'null', t: 'any' }),
  },
  runtimeGlobals: (api) => {
    const base = goGlobals(api);
    return {
      ...base,
      __go_new: (text, kind) => {
        if (kind === 'int' || kind === 'float') return 0;
        if (kind === 'str') return '';
        if (kind === 'bool') return false;
        return null;
      },
    };
  },
  runtimeTypes: goTypes,
  knownTypes: GO_TYPES,
  needMain: true,
  callMain: true,
  mainCallCode: 'main();',
  missingMain: 'manca la funzione main()',
  typeStart: (t, c) => {
    if (t.t === 'id' && (GO_TYPES.has(t.v) || c.types.has(t.v))) return true;
    return undefined;
  },
};

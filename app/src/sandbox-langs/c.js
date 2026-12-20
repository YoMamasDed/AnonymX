import { cFnHeader } from './cstyle.js';

const C_TYPES = new Set([
  'void', 'char', 'short', 'int', 'long', 'float', 'double', 'signed', 'unsigned', 'bool', '_Bool', 'size_t', 'ssize_t',
  'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'FILE', 'struct', 'enum', 'union',
]);

function cGlobals(api) {
  const vf = api.formatVal;
  return {
    __printf: (fmt, args) => {
      const s = api.formatPrintf(fmt, args);
      api.write(s);
      return s.length;
    },
    __puts: (s) => {
      api.writeln(s === null || s === undefined ? '' : typeof s === 'boolean' ? (s ? 'true' : 'false') : typeof s === 'number' ? String(s) : Array.isArray(s) ? s.join('') : String(s));
      return 0;
    },
    __putchar: (ch) => {
      const s = typeof ch === 'number' ? String.fromCharCode(ch) : String(ch).slice(0, 1);
      api.write(s);
      return s.charCodeAt(0);
    },
    __sprintf: (fmt, args) => api.formatPrintf(fmt, args),
    __scanf: (fmt, setters) => {
      let count = 0;
      const specs = [];
      const re = /%(\*?)(\d+)?(hh|h|ll|l|L|z)?([diouxXeEfgGsc])/g;
      let m;
      while ((m = re.exec(String(fmt))) !== null) {
        if (m[1] === '*') continue;
        specs.push(m[4]);
      }
      for (let i = 0; i < setters.length; i++) {
        const conv = specs[i] || 's';
        const raw = api.readTokenSync();
        let value;
        if (conv === 'd' || conv === 'i' || conv === 'u') value = api.toInt(raw);
        else if (conv === 'f' || conv === 'e' || conv === 'g' || conv === 'E' || conv === 'G') value = api.toFloat(raw);
        else if (conv === 'c') value = typeof raw === 'string' ? raw.charCodeAt(0) : api.toInt(raw);
        else value = raw;
        if (setters[i]) setters[i](value);
        count++;
      }
      return count;
    },
    __strcmp: (a, b) => {
      const x = String(a);
      const y = String(b);
      return x < y ? -1 : x > y ? 1 : 0;
    },
    __strncmp: (a, b, n) => {
      const x = String(a).slice(0, Number(n));
      const y = String(b).slice(0, Number(n));
      return x < y ? -1 : x > y ? 1 : 0;
    },
    __toupper: (c) => (typeof c === 'number' ? String.fromCharCode(c).toUpperCase().charCodeAt(0) : String(c).toUpperCase()),
    __tolower: (c) => (typeof c === 'number' ? String.fromCharCode(c).toLowerCase().charCodeAt(0) : String(c).toLowerCase()),
    __isdigit: (c) => {
      const s = typeof c === 'number' ? String.fromCharCode(c) : String(c);
      return /^[0-9]$/.test(s);
    },
    __isalpha: (c) => {
      const s = typeof c === 'number' ? String.fromCharCode(c) : String(c);
      return /^[A-Za-z]$/.test(s);
    },
    __isalnum: (c) => {
      const s = typeof c === 'number' ? String.fromCharCode(c) : String(c);
      return /^[A-Za-z0-9]$/.test(s);
    },
    __isspace: (c) => {
      const s = typeof c === 'number' ? String.fromCharCode(c) : String(c);
      return /^\s$/.test(s);
    },
    __isupper: (c) => {
      const s = typeof c === 'number' ? String.fromCharCode(c) : String(c);
      return /^[A-Z]$/.test(s);
    },
    __islower: (c) => {
      const s = typeof c === 'number' ? String.fromCharCode(c) : String(c);
      return /^[a-z]$/.test(s);
    },
    __randSeed: { s: 1 },
    __rand: () => {
      const st = cGlobals._seed || (cGlobals._seed = { s: 1 });
      st.s = (st.s * 1103515245 + 12345) & 0x7fffffff;
      return st.s;
    },
    __srand: (n) => {
      cGlobals._seed = { s: Math.abs(Math.trunc(Number(n) || 0)) || 1 };
    },
    __exit: (code) => {
      const e = new Error('uscita dal programma');
      e.__exit = true;
      e.code = Number(code) || 0;
      throw e;
    },
    __charAt: (s, i) => String(s).charCodeAt(Number(i)) || 0,
    __cstr: (v) => vf(v),
  };
}

function parseCTypeDecl(mods) {
  const c = this;
  const kw = c.advance();
  if (kw.v === 'typedef') {
    c.skipToSemiOrBrace();
    return '';
  }
  if (kw.v === 'union') {
    c.skipToSemiOrBrace();
    return '';
  }
  if (kw.v === 'enum') {
    const nameTok = c.cur().t === 'id' ? c.advance() : { v: '__enum' };
    const name = nameTok.v;
    const members = [];
    if (c.eat('{')) {
      let next = 0;
      while (!c.at('}')) {
        if (c.cur().t === 'eof') c.fail("attesa '}'");
        const id = c.advance();
        if (id.t !== 'id') c.fail('nome della costante enum atteso');
        if (c.eat('=')) {
          const e = c.parseAssign();
          next = e.constVal !== undefined ? e.constVal : Number(e.c);
          if (!Number.isFinite(next)) next = 0;
        }
        c.scopes[0].set(id.v, { type: 'int', constValue: next });
        members.push(`${id.v}: ${next}`);
        next++;
        if (!c.eat(',')) break;
      }
      c.expect('}');
      c.eat(';');
      (c.d.knownTypes || (c.d.knownTypes = new Set())).add(name);
      return `__types.${name} = { ${members.join(', ')} };`;
    }
    c.eat(';');
    return '';
  }
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della struct atteso', nameTok);
  const name = nameTok.v;
  if (c.at(';')) {
    c.advance();
    return '';
  }
  c.expect('{');
  const fields = [];
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    const ty = c.parseType();
    for (;;) {
      const f = c.cur();
      if (f.t !== 'id') c.fail('nome del campo atteso');
      const fname = c.advance().v;
      while (c.at('[')) {
        c.advance();
        if (!c.at(']')) c.parseExpr();
        c.expect(']');
      }
      fields.push({ name: fname, type: ty.kind });
      if (!c.eat(',')) break;
    }
    c.expect(';');
  }
  c.expect('}');
  c.eat(';');
  if (!c.d.structTypes) c.d.structTypes = new Set();
  c.d.structTypes.add(name);
  c.types.set(name, { fields });
  return `__types.${name} = function(${fields.map((f) => f.name).join(', ')}) { ${fields.map((f) => `this.${f.name} = ${f.name};`).join(' ')} };`;
}

function defFor(kind) {
  if (kind === 'int') return '0';
  if (kind === 'float') return '0';
  if (kind === 'bool') return 'false';
  if (kind === 'str') return "''";
  return 'null';
}

const builtins = {
  printf: (args) => ({ c: `__printf(${args[0] ? args[0].c : '""'}, [${args.slice(1).map((a) => a.c).join(', ')}])`, t: 'int' }),
  fprintf: (args) => ({ c: `__printf(${args[1] ? args[1].c : '""'}, [${args.slice(2).map((a) => a.c).join(', ')}])`, t: 'int' }),
  puts: (args) => ({ c: `__puts(${args[0] ? args[0].c : '""'})`, t: 'int' }),
  putchar: (args) => ({ c: `__putchar(${args[0] ? args[0].c : '0'})`, t: 'int' }),
  getchar: () => ({ c: '__charAt(__readLineSync(), 0)', t: 'int' }),
  sprintf: (args) => {
    const dst = args[0] ? args[0].addrOf || args[0].c : 'null';
    return { c: `(${dst} = __sprintf(${args[1] ? args[1].c : '""'}, [${args.slice(2).map((a) => a.c).join(', ')}]))`, t: 'str' };
  },
  snprintf: (args) => {
    const dst = args[0] ? args[0].addrOf || args[0].c : 'null';
    return { c: `(${dst} = __sprintf(${args[2] ? args[2].c : '""'}, [${args.slice(3).map((a) => a.c).join(', ')}]))`, t: 'str' };
  },
  scanf: (args) => {
    const targets = args.slice(1).map((a) => `(__v => { ${a.addrOf || a.c} = __v; })`);
    return { c: `__scanf(${args[0] ? args[0].c : '""'}, [${targets.join(', ')}])`, t: 'int' };
  },
  fgets: (args) => ({ c: `(${args[0] ? args[0].addrOf || args[0].c : 'null'} = __readLineSync())`, t: 'str' }),
  gets: (args) => ({ c: `(${args[0] ? args[0].addrOf || args[0].c : 'null'} = __readLineSync())`, t: 'str' }),
  strlen: (args) => ({ c: `__len(${args[0] ? args[0].c : '""'})`, t: 'int' }),
  strcmp: (args) => ({ c: `__strcmp(${args[0].c}, ${args[1].c})`, t: 'int' }),
  strncmp: (args) => ({ c: `__strncmp(${args[0].c}, ${args[1].c}, ${args[2].c})`, t: 'int' }),
  strcpy: (args) => ({ c: `(${args[0].addrOf || args[0].c} = String(${args[1].c}))`, t: 'str' }),
  strncpy: (args) => ({ c: `(${args[0].addrOf || args[0].c} = String(${args[1].c}))`, t: 'str' }),
  strcat: (args) => ({ c: `(${args[0].addrOf || args[0].c} = __concat(${args[0].c}, ${args[1].c}))`, t: 'str' }),
  atoi: (args) => ({ c: `__toInt(${args[0].c})`, t: 'int' }),
  atol: (args) => ({ c: `__toInt(${args[0].c})`, t: 'int' }),
  atof: (args) => ({ c: `__toFloat(${args[0].c})`, t: 'float' }),
  strtol: (args) => ({ c: `__toInt(${args[0].c})`, t: 'int' }),
  abs: (args) => ({ c: `Math.abs(${args[0].c})`, t: 'int' }),
  labs: (args) => ({ c: `Math.abs(${args[0].c})`, t: 'int' }),
  fabs: (args) => ({ c: `Math.abs(${args[0].c})`, t: 'float' }),
  sqrt: (args) => ({ c: `Math.sqrt(${args[0].c})`, t: 'float' }),
  pow: (args) => ({ c: `Math.pow(${args[0].c}, ${args[1].c})`, t: 'float' }),
  floor: (args) => ({ c: `Math.floor(${args[0].c})`, t: 'float' }),
  ceil: (args) => ({ c: `Math.ceil(${args[0].c})`, t: 'float' }),
  round: (args) => ({ c: `Math.round(${args[0].c})`, t: 'float' }),
  sin: (args) => ({ c: `Math.sin(${args[0].c})`, t: 'float' }),
  cos: (args) => ({ c: `Math.cos(${args[0].c})`, t: 'float' }),
  tan: (args) => ({ c: `Math.tan(${args[0].c})`, t: 'float' }),
  log: (args) => ({ c: `Math.log(${args[0].c})`, t: 'float' }),
  exp: (args) => ({ c: `Math.exp(${args[0].c})`, t: 'float' }),
  fmod: (args) => ({ c: `(${args[0].c} % ${args[1].c})`, t: 'float' }),
  toupper: (args) => ({ c: `__toupper(${args[0].c})`, t: 'int' }),
  tolower: (args) => ({ c: `__tolower(${args[0].c})`, t: 'int' }),
  isdigit: (args) => ({ c: `__isdigit(${args[0].c})`, t: 'int' }),
  isalpha: (args) => ({ c: `__isalpha(${args[0].c})`, t: 'int' }),
  isalnum: (args) => ({ c: `__isalnum(${args[0].c})`, t: 'int' }),
  isspace: (args) => ({ c: `__isspace(${args[0].c})`, t: 'int' }),
  isupper: (args) => ({ c: `__isupper(${args[0].c})`, t: 'int' }),
  islower: (args) => ({ c: `__islower(${args[0].c})`, t: 'int' }),
  malloc: (args) => ({ c: `new Array(Math.max(0, Math.trunc(Number(${args[0].c}) / 8))).fill(0)`, t: 'any' }),
  calloc: (args) => ({ c: `new Array(Math.max(0, Math.trunc(Number(${args[0].c}) * Number(${args[1].c}) / 8))).fill(0)`, t: 'any' }),
  realloc: (args) => ({ c: `${args[0].c}`, t: 'any' }),
  free: (args) => ({ c: `(${args[0] ? args[0].c : 'null'}, undefined)`, t: 'void' }),
  rand: () => ({ c: '__rand()', t: 'int' }),
  srand: (args) => ({ c: `__srand(${args[0].c})`, t: 'void' }),
  exit: (args) => ({ c: `__exit(${args[0] ? args[0].c : '0'})`, t: 'void' }),
  memset: () => ({ c: 'undefined', t: 'void' }),
  memcpy: (args) => ({ c: `${args[0] ? args[0].c : 'undefined'}`, t: 'any' }),
};

export const c = {
  id: 'c',
  file: 'main.c',
  preprocess: true,
  cStyleDecls: true,
  cLike: true,
  pointerTypes: true,
  arrayTypeAfterName: true,
  braceArrays: true,
  allowUninitialized: true,
  refs: 'strip',
  addrOf: true,
  refObjs: true,
  arrowOp: true,
  cCasts: true,
  allowSwitch: true,
  sizeof: (kind) => (kind === 'float' ? '8' : kind === 'bool' || kind === 'void' ? '1' : '4'),
  fnHeader: cFnHeader,
  modifiers: new Set(['static', 'extern', 'inline', 'const', 'unsigned', 'signed', 'long', 'short', 'volatile', 'register', 'auto']),
  typeDeclKeywords: new Set(['struct', 'enum', 'union', 'typedef']),
  parseTypeDecl: parseCTypeDecl,
  defaultFor: defFor,
  bools: { true: 'true', false: 'false' },
  nulls: ['NULL'],
  nullValue: 'null',
  intDivision: true,
  needMain: true,
  callMain: true,
  mainCallCode: 'main();',
  missingMain: 'manca la funzione main()',
  builtins,
  runtimeGlobals: cGlobals,
  knownTypes: C_TYPES,
  typeStart: (t, c) => {
    if (t.t === 'id' && (C_TYPES.has(t.v) || c.types.has(t.v) || (c.d.structTypes && c.d.structTypes.has(t.v)) || (c.d.knownTypes && c.d.knownTypes.has(t.v)))) return true;
    return undefined;
  },
};

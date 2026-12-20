import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const FILE = 'main.r';
const KEYWORDS = new Set(['if', 'else', 'repeat', 'while', 'for', 'in', 'next', 'break', 'function', 'TRUE', 'FALSE', 'NULL', 'NA', 'NA_integer_', 'NA_real_', 'NA_character_', 'Inf', 'NaN', 'return', 'library', 'require']);
const CONSTS = new Set(['TRUE', 'FALSE', 'NULL', 'NA', 'NA_integer_', 'NA_real_', 'NA_character_', 'Inf', 'NaN']);
const MULTI_OPS = ['<<-', '->>', ':::', '::', '<-', '->', '<=', '>=', '==', '!=', '&&', '||', '[[', ']]', '**', '|>'];

function tokenize(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const push = (t, v, extra) => toks.push({ t, v, line, ...(extra || {}) });
  while (i < n) {
    const ch = src[i];
    if (ch === '\n') {
      push('nl', '\n');
      line++;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const start = line;
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < n) {
        const c = src[j];
        if (c === ch) {
          closed = true;
          break;
        }
        if (c === '\\' && ch !== '`') {
          const nx = src[j + 1];
          const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", '0': '\0' };
          if (nx === 'x') {
            const h = /^[0-9a-fA-F]{1,2}/.exec(src.slice(j + 2));
            if (h) {
              out += String.fromCharCode(parseInt(h[0], 16));
              j += 2 + h[0].length;
              continue;
            }
          }
          out += Object.prototype.hasOwnProperty.call(map, nx) ? map[nx] : nx;
          j += 2;
          continue;
        }
        if (c === '\n') line++;
        out += c;
        j++;
      }
      if (!closed) throw new LangError(`${FILE}:${start}: errore: stringa non chiusa`, 'compile', 0);
      push(ch === '`' ? 'id' : 'str', out);
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)(L)?/.exec(src.slice(i));
      const raw = m[1];
      const val = /^0[xX]/.test(raw) ? parseInt(raw, 16) : Number(raw);
      push('num', val, { int: !!m[2] });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z.]/.test(ch)) {
      const m = /^(?:\.\.\.|[A-Za-z.][A-Za-z0-9._]*)/.exec(src.slice(i));
      let name = m[0];
      if (name === '...' || /^\.\d/.test(name)) {
        if (name !== '...') throw new LangError(`${FILE}:${line}: errore: identificatore non valido '${name}'`, 'compile', 0);
      }
      if (KEYWORDS.has(name)) push('kw', name);
      else push('id', name);
      i += name.length;
      continue;
    }
    if (ch === '%') {
      const end = src.indexOf('%', i + 1);
      if (end < 0 || src.slice(i + 1, end).includes('\n')) throw new LangError(`${FILE}:${line}: errore: operatore %...% non chiuso`, 'compile', 0);
      push('op', src.slice(i, end + 1));
      i = end + 1;
      continue;
    }
    let matched = false;
    for (const op of MULTI_OPS) {
      if (src.startsWith(op, i)) {
        push('op', op);
        i += op.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    if ('+-*/^:()[]{},;$@=<>!&|~?\\'.includes(ch)) {
      push('op', ch);
      i++;
      continue;
    }
    throw new LangError(`${FILE}:${line}: errore: carattere non riconosciuto '${ch}'`, 'compile', 0);
  }
  push('eof', '');
  return toks;
}

const NA = { __na: true };
class BreakErr {}
class NextErr {}
class ReturnErr {
  constructor(v) {
    this.v = v;
  }
}

class Parser {
  constructor(src) {
    this.toks = tokenize(src);
    this.p = 0;
    this.depth = 0;
  }
  ws() {
    while (this.depth > 0 && this.toks[this.p].t === 'nl') this.p++;
  }
  cur() {
    this.ws();
    return this.toks[this.p];
  }
  raw() {
    return this.toks[this.p];
  }
  peek(k = 1) {
    let j = this.p;
    let seen = 0;
    while (j < this.toks.length - 1) {
      j++;
      if (this.depth > 0 && this.toks[j].t === 'nl') continue;
      seen++;
      if (seen >= k) break;
    }
    return this.toks[j];
  }
  isOp(v) {
    const t = this.cur();
    return t.t === 'op' && t.v === v;
  }
  eatOp(v) {
    if (this.isOp(v)) {
      this.p++;
      return true;
    }
    return false;
  }
  expectOp(v) {
    if (!this.eatOp(v)) this.fail(`atteso '${v}' ma trovato ${this.desc()}`);
  }
  isKw(v) {
    const t = this.cur();
    return t.t === 'kw' && t.v === v;
  }
  eatKw(v) {
    if (this.isKw(v)) {
      this.p++;
      return true;
    }
    return false;
  }
  desc() {
    const t = this.cur();
    if (t.t === 'eof') return 'fine del file';
    if (t.t === 'nl') return 'fine riga';
    if (t.t === 'str') return 'stringa';
    return `'${t.v}'`;
  }
  fail(msg, line) {
    const ln = line || this.cur().line;
    throw new LangError(`${FILE}:${ln}: errore: ${msg}`, 'compile', 0);
  }
  skipSep() {
    for (;;) {
      const t = this.raw();
      if (t.t === 'nl' || (t.t === 'op' && t.v === ';')) this.p++;
      else break;
    }
  }
  skipNl() {
    while (this.raw().t === 'nl') this.p++;
  }
  parseProgram() {
    const body = [];
    for (;;) {
      this.skipSep();
      if (this.raw().t === 'eof') break;
      const st = this.parseExpr();
      body.push(st);
      const t = this.raw();
      if (t.t === 'eof') break;
      if (t.t === 'nl' || (t.t === 'op' && t.v === ';')) continue;
      this.fail(`fine istruzione attesa ma trovato ${this.desc()}`);
    }
    return body;
  }
  parseBlock() {
    const body = [];
    for (;;) {
      this.skipSep();
      if (this.raw().t === 'eof') break;
      if (this.isOp('}')) break;
      body.push(this.parseExpr());
      const t = this.raw();
      if (t.t === 'eof' || (t.t === 'op' && (t.v === ';' || t.v === '}'))) continue;
      if (t.t === 'nl') continue;
      this.fail(`fine istruzione attesa ma trovato ${this.desc()}`);
    }
    return { k: 'block', body };
  }
  parseExpr() {
    return this.parseAssign();
  }
  parseAssign() {
    const left = this.parsePipe();
    const t = this.cur();
    if (t.t === 'op' && (t.v === '<-' || t.v === '<<-' || t.v === '=')) {
      this.p++;
      this.skipNl();
      const right = this.parseAssign();
      return { k: 'assign', target: left, e: right, super: t.v === '<<-' };
    }
    if (t.t === 'op' && (t.v === '->' || t.v === '->>')) {
      this.p++;
      this.skipNl();
      const right = this.parseAssign();
      return { k: 'assign', target: right, e: left, super: t.v === '->>' };
    }
    return left;
  }
  parsePipe() {
    let left = this.parseOr();
    while (this.isOp('|>')) {
      this.p++;
      this.skipNl();
      let rhs = this.parsePrimary();
      rhs = this.parsePostfix(rhs);
      if (rhs.k === 'call') rhs.args.unshift(left);
      else if (rhs.k === 'invoke') rhs.args.unshift(left);
      else this.fail('destra del pipe non valida');
      left = rhs;
    }
    return left;
  }
  parseOr() {
    let left = this.parseAnd();
    while (this.isOp('|') || this.isOp('||')) {
      const op = this.cur().v;
      this.p++;
      this.skipNl();
      left = { k: 'bin', op, a: left, b: this.parseAnd() };
    }
    return left;
  }
  parseAnd() {
    let left = this.parseNot();
    while (this.isOp('&') || this.isOp('&&')) {
      const op = this.cur().v;
      this.p++;
      this.skipNl();
      left = { k: 'bin', op, a: left, b: this.parseNot() };
    }
    return left;
  }
  parseNot() {
    if (this.isOp('!')) {
      this.p++;
      return { k: 'not', a: this.parseNot() };
    }
    return this.parseCompare();
  }
  parseCompare() {
    let left = this.parseAdd();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(t.v)) {
        this.p++;
        this.skipNl();
        left = { k: 'bin', op: t.v, a: left, b: this.parseAdd() };
      } else return left;
    }
  }
  parseAdd() {
    let left = this.parseMul();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && (t.v === '+' || t.v === '-')) {
        this.p++;
        this.skipNl();
        left = { k: 'bin', op: t.v, a: left, b: this.parseMul() };
      } else return left;
    }
  }
  parseMul() {
    let left = this.parseSpecial();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && (t.v === '*' || t.v === '/')) {
        this.p++;
        this.skipNl();
        left = { k: 'bin', op: t.v, a: left, b: this.parseSpecial() };
      } else return left;
    }
  }
  parseSpecial() {
    let left = this.parseSeq();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && t.v.startsWith('%') && t.v.length > 1) {
        this.p++;
        this.skipNl();
        left = { k: 'bin', op: t.v, a: left, b: this.parseSeq() };
      } else return left;
    }
  }
  parseSeq() {
    let left = this.parseUnary();
    if (this.isOp(':')) {
      this.p++;
      this.skipNl();
      return { k: 'bin', op: ':', a: left, b: this.parseUnary() };
    }
    return left;
  }
  parseUnary() {
    if (this.isOp('-')) {
      this.p++;
      return { k: 'neg', a: this.parseUnary() };
    }
    if (this.isOp('+')) {
      this.p++;
      return this.parseUnary();
    }
    if (this.isOp('~')) {
      this.p++;
      return { k: 'formula', text: this.parseUnary() };
    }
    if (this.isOp('?')) {
      this.p++;
      return { k: 'lit', v: null };
    }
    return this.parsePower();
  }
  parsePower() {
    const base = this.parsePostfix(this.parsePrimary());
    if (this.isOp('^') || this.isOp('**')) {
      this.p++;
      this.skipNl();
      return { k: 'bin', op: '^', a: base, b: this.parseUnary() };
    }
    return base;
  }
  parseArgs(close) {
    const args = [];
    this.depth++;
    this.skipNl();
    while (!this.isOp(close)) {
      if (this.cur().t === 'eof') this.fail(`atteso '${close}'`);
      if (this.isOp(',')) {
        args.push({ k: 'missing' });
      } else if (this.cur().t === 'id' && this.peek().t === 'op' && this.peek().v === '=' && this.peek(2).v !== '=') {
        const name = this.cur().v;
        this.p += 2;
        this.skipNl();
        args.push({ k: 'named', name, e: this.parseExpr() });
      } else {
        args.push(this.parseExpr());
      }
      this.skipNl();
      if (!this.eatOp(',')) break;
      this.skipNl();
      if ((close === ']' || close === ']]') && this.isOp(close)) {
        args.push({ k: 'missing' });
        break;
      }
    }
    this.skipNl();
    this.expectOp(close);
    this.depth--;
    return args;
  }
  parsePostfix(expr) {
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && t.v === '::') {
        this.p++;
        const nx = this.cur();
        if (nx.t !== 'id' && nx.t !== 'kw' && nx.t !== 'str') this.fail('nome atteso dopo ::');
        this.p++;
        expr = { k: 'sym', name: nx.v };
        continue;
      }
      if (t.t === 'op' && t.v === ':::') {
        this.p++;
        const nx = this.cur();
        if (nx.t !== 'id' && nx.t !== 'kw' && nx.t !== 'str') this.fail('nome atteso dopo :::');
        this.p++;
        expr = { k: 'sym', name: nx.v };
        continue;
      }
      if (t.t === 'op' && t.v === '(') {
        this.p++;
        const args = this.parseArgs(')');
        if (expr.k === 'sym') expr = { k: 'call', name: expr.name, args };
        else expr = { k: 'invoke', callee: expr, args };
        continue;
      }
      if (t.t === 'op' && (t.v === '[' || t.v === '[[')) {
        const dbl = t.v === '[[';
        this.p++;
        const args = this.parseArgs(dbl ? ']]' : ']');
        expr = { k: 'index', obj: expr, args, dbl };
        continue;
      }
      if (t.t === 'op' && t.v === '$') {
        this.p++;
        const nx = this.cur();
        if (nx.t !== 'id' && nx.t !== 'kw' && nx.t !== 'str') this.fail('nome atteso dopo $');
        this.p++;
        expr = { k: 'member', obj: expr, name: nx.v };
        continue;
      }
      if (t.t === 'op' && t.v === '@') {
        this.fail('gli slot S4 non sono supportati in questa sandbox');
      }
      return expr;
    }
  }
  parseIf() {
    this.p++;
    this.expectOp('(');
    this.depth++;
    const cond = this.parseExpr();
    this.expectOp(')');
    this.depth--;
    this.skipNl();
    const thenBranch = this.parseExpr();
    const save = this.p;
    this.skipNl();
    let elseBranch = null;
    if (this.isKw('else')) {
      this.p++;
      this.skipNl();
      elseBranch = this.parseExpr();
    } else {
      this.p = save;
    }
    return { k: 'if', cond, then: thenBranch, else: elseBranch };
  }
  parseFunction() {
    this.p++;
    this.expectOp('(');
    const params = [];
    this.depth++;
    this.skipNl();
    while (!this.isOp(')')) {
      const pn = this.cur();
      if (pn.t !== 'id') this.fail('parametro non valido');
      this.p++;
      let def = null;
      if (this.eatOp('=')) {
        this.skipNl();
        def = this.parseExpr();
      }
      params.push({ name: pn.v, def });
      this.skipNl();
      if (!this.eatOp(',')) break;
      this.skipNl();
    }
    this.expectOp(')');
    this.depth--;
    this.skipNl();
    const body = this.parseExpr();
    return { k: 'func', params, body };
  }
  parsePrimary() {
    const t = this.cur();
    if (t.t === 'num') {
      this.p++;
      return { k: 'lit', v: t.v, int: t.int };
    }
    if (t.t === 'str') {
      this.p++;
      return { k: 'lit', v: t.v };
    }
    if (t.t === 'kw') {
      if (t.v === 'if') return this.parseIf();
      if (t.v === 'function') return this.parseFunction();
      if (t.v === 'while') {
        this.p++;
        this.expectOp('(');
        this.depth++;
        const cond = this.parseExpr();
        this.expectOp(')');
        this.depth--;
        this.skipNl();
        return { k: 'while', cond, body: this.parseExpr() };
      }
      if (t.v === 'for') {
        this.p++;
        this.expectOp('(');
        this.depth++;
        const v = this.cur();
        if (v.t !== 'id') this.fail('variabile attesa dopo for');
        this.p++;
        if (!this.isKw('in')) this.fail("atteso 'in'");
        this.p++;
        const it = this.parseExpr();
        this.expectOp(')');
        this.depth--;
        this.skipNl();
        return { k: 'for', v: v.v, it, body: this.parseExpr() };
      }
      if (t.v === 'repeat') {
        this.p++;
        this.skipNl();
        return { k: 'repeat', body: this.parseExpr() };
      }
      if (t.v === 'else') this.fail("'else' senza if corrispondente");
      if (t.v === 'return' || t.v === 'next' || t.v === 'break') {
        this.p++;
        return { k: 'sym', name: t.v };
      }
      if (CONSTS.has(t.v)) {
        this.p++;
        return { k: 'const', name: t.v };
      }
    }
    if (t.t === 'op') {
      if (t.v === '(') {
        this.p++;
        this.depth++;
        const e = this.parseExpr();
        this.expectOp(')');
        this.depth--;
        return { k: 'paren', e };
      }
      if (t.v === '{') {
        this.p++;
        const b = this.parseBlock();
        this.expectOp('}');
        return b;
      }
      if (t.v === '\\') {
        this.p++;
        return this.parseFunction();
      }
    }
    if (t.t === 'id') {
      this.p++;
      if (t.v === 'library' || t.v === 'require') {
        this.p--;
        this.p++;
      }
      return { k: 'sym', name: t.v };
    }
    this.fail(`espressione non valida vicino a ${this.desc()}`);
    return null;
  }
}

function fmtNum(x) {
  if (Number.isNaN(x)) return 'NaN';
  if (!Number.isFinite(x)) return x > 0 ? 'Inf' : '-Inf';
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  const ax = Math.abs(x);
  if (ax !== 0 && (ax < 1e-4 || ax >= 1e7)) {
    const s = x.toExponential(5).replace(/\.?0+e/, 'e').replace(/e([+-])(\d)$/, 'e$10$2');
    return s;
  }
  let s = Number(x.toPrecision(7)).toString();
  if (s.includes('e')) s = x.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

export async function runR(code, io) {
  const src = String(code == null ? '' : code).replace(/\r\n?/g, '\n');
  let program;
  try {
    program = new Parser(src).parseProgram();
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: 'compile' };
    throw e;
  }
  const rt = createRuntime(io, { stdin: io.stdin, syncInput: true });
  let steps = 0;
  let depth = 0;
  let printedSomething = false;
  const fail = (msg) => {
    throw new LangError(msg, 'run', 0);
  };
  const tick = () => {
    steps++;
    if (steps > 1000000) fail('esecuzione interrotta: superato il limite di iterazioni');
  };

  class Env {
    constructor(parent) {
      this.vars = new Map();
      this.parent = parent;
    }
    has(name) {
      for (let e = this; e; e = e.parent) if (e.vars.has(name)) return true;
      return false;
    }
    get(name) {
      for (let e = this; e; e = e.parent) if (e.vars.has(name)) return e.vars.get(name);
      fail(`oggetto non trovato: ${name}`);
      return null;
    }
    set(name, v) {
      if (this.vars.has(name)) this.vars.set(name, v);
      else this.vars.set(name, v);
    }
    setSuper(name, v, global) {
      let found = null;
      for (let e = this.parent; e; e = e.parent) {
        if (e.vars.has(name)) {
          found = e;
          if (!global) break;
        }
      }
      (found || this).vars.set(name, v);
    }
  }

  const isNA = (x) => x === NA || (x && x.__na === true);
  const isVec = (x) => Array.isArray(x);
  const isList = (x) => !!x && typeof x === 'object' && x.__list === true;
  const mkList = (items, names) => ({ __list: true, items, names: names || null });
  const attr = (arr, key, val) => {
    Object.defineProperty(arr, key, { value: val, enumerable: false, writable: true, configurable: true });
    return arr;
  };
  const getNames = (v) => (isVec(v) || isList(v) ? (v.names && v.names.__list ? v.names.items : v.names) || null : null);
  const setNames = (v, names) => {
    if (isVec(v)) return attr(v, 'names', names);
    if (isList(v)) v.names = names;
    return v;
  };
  const len = (v) => {
    if (v === null || v === NA || v === undefined) return 1;
    if (isVec(v)) return v.length;
    if (isList(v)) return v.items.length;
    return 1;
  };
  const typeName = (v) => {
    if (v === null) return 'NULL';
    if (isNA(v)) return 'logical';
    if (isVec(v)) return v.length ? typeName(prim(v[0])) === 'character' ? 'character' : typeof prim(v[0]) === 'boolean' ? 'logical' : 'double' : 'NULL';
    if (isList(v)) return v.__class || 'list';
    if (typeof v === 'number') return 'double';
    if (typeof v === 'boolean') return 'logical';
    if (typeof v === 'string') return 'character';
    if (v && v.__func) return 'closure';
    if (v && v.__builtin) return 'builtin';
    return 'list';
  };
  const prim = (v) => v;
  const isNum = (v) => typeof v === 'number' || isNA(v);
  const isStr = (v) => typeof v === 'string';
  const isLgl = (v) => typeof v === 'boolean';
  const asVec = (v) => {
    if (v === null) return [];
    if (isVec(v)) return v;
    return [v];
  };
  const scalar = (v) => {
    if (isVec(v)) return v.length ? v[0] : NA;
    if (isList(v)) fail('valore di lista non valido in un contesto scalare');
    return v;
  };
  const toNum1 = (v) => {
    if (isNA(v)) return NA;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') {
      const n = Number(v.trim());
      if (v.trim() === '' || Number.isNaN(n)) fail(`impossibile convertire '${v}' in numero`);
      return n;
    }
    if (v === null) return NA;
    fail('argomento non numerico');
    return NA;
  };
  const toStr1 = (v) => {
    if (isNA(v)) return 'NA';
    if (v === null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return fmtNum(v);
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    if (Array.isArray(v)) return v.map(toStr1).join(' ');
    fail('impossibile convertire in stringa');
    return '';
  };
  const toLgl1 = (v) => {
    if (isNA(v)) return NA;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') {
      if (v === 'TRUE' || v === 'T' || v === 'true') return true;
      if (v === 'FALSE' || v === 'F' || v === 'false') return false;
    }
    if (v === null) return false;
    fail('valore logico non valido');
    return false;
  };
  const needLgl = (v) => {
    const s = scalar(v);
    const b = toLgl1(s);
    if (isNA(b)) fail('valore mancante (NA) dove serve TRUE o FALSE');
    return b;
  };
  const withRecycle = (a, b, fn) => {
    const va = asVec(a);
    const vb = asVec(b);
    const n = Math.max(va.length, vb.length);
    if (va.length === 0 || vb.length === 0) return [];
    const out = [];
    for (let i = 0; i < n; i++) out.push(fn(va[i % va.length], vb[i % vb.length]));
    if (va.length === n && getNames(a)) attr(out, 'names', getNames(a));
    else if (vb.length === n && getNames(b)) attr(out, 'names', getNames(b));
    return out.length === 1 ? out : out;
  };
  const numBin = (op, x, y) => {
    if (isNA(x) || isNA(y)) return NA;
    const a = toNum1(x);
    const b = toNum1(y);
    switch (op) {
      case '+':
        return a + b;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/':
        if (b === 0) return a === 0 ? NaN : a > 0 ? Infinity : -Infinity;
        return a / b;
      case '^':
        return Math.pow(a, b);
      case '%%': {
        if (b === 0) return NaN;
        return ((a % b) + b) % b;
      }
      case '%/%': {
        if (b === 0) return a > 0 ? Infinity : a < 0 ? -Infinity : NaN;
        return Math.floor(a / b);
      }
      default:
        fail(`operatore sconosciuto: ${op}`);
        return NA;
    }
  };
  const cmpBin = (op, x, y) => {
    if (isNA(x) || isNA(y)) return NA;
    const a = typeof x === 'number' || typeof y === 'number' ? [toNum1(x), toNum1(y)] : [x, y];
    if (isNA(a[0]) || isNA(a[1])) return NA;
    switch (op) {
      case '<':
        return a[0] < a[1];
      case '>':
        return a[0] > a[1];
      case '<=':
        return a[0] <= a[1];
      case '>=':
        return a[0] >= a[1];
      case '==':
        return a[0] === a[1];
      case '!=':
        return a[0] !== a[1];
      default:
        return false;
    }
  };
  const lglBin = (op, x, y) => {
    if (op === '&' || op === '&&') {
      if (x === false || y === false) return false;
      if (isNA(x) || isNA(y)) return NA;
      return toLgl1(x) && toLgl1(y);
    }
    if (x === true || y === true) return true;
    if (isNA(x) || isNA(y)) return NA;
    return toLgl1(x) || toLgl1(y);
  };
  const inOp = (x, table) => {
    const tv = asVec(table);
    return asVec(x).map((v) => {
      if (isNA(v)) return false;
      return tv.some((t) => cmpBin('==', v, t) === true);
    });
  };
  const seqOp = (a, b) => {
    const x = toNum1(scalar(a));
    const y = toNum1(scalar(b));
    if (isNA(x) || isNA(y)) fail('intervallo non valido con NA');
    const out = [];
    if (x <= y) {
      if (y - x > 1000000) fail('intervallo troppo grande per la sandbox');
      for (let v = x; v <= y + 1e-12; v++) out.push(v);
    } else {
      if (x - y > 1000000) fail('intervallo troppo grande per la sandbox');
      for (let v = x; v >= y - 1e-12; v--) out.push(v);
    }
    return out;
  };
  const binOp = (op, a, b) => {
    if (op === '+' || op === '-' || op === '*' || op === '/' || op === '^' || op === '%%' || op === '%/%') {
      if (isVec(a) || isVec(b)) return withRecycle(a, b, (x, y) => numBin(op, x, y));
      const r = numBin(op, a, b);
      return r;
    }
    if (op === '<' || op === '>' || op === '<=' || op === '>=' || op === '==' || op === '!=') {
      if (isVec(a) || isVec(b)) return withRecycle(a, b, (x, y) => cmpBin(op, x, y));
      return cmpBin(op, a, b);
    }
    if (op === '&' || op === '|') {
      if (isVec(a) || isVec(b)) return withRecycle(a, b, (x, y) => lglBin(op, x, y));
      return lglBin(op, a, b);
    }
    if (op === '&&' || op === '||') return lglBin(op, scalar(a), scalar(b));
    if (op === '%in%') {
      const r = inOp(a, b);
      return isVec(a) ? r : r[0];
    }
    if (op === ':') return seqOp(a, b);
    fail(`operatore non supportato: ${op}`);
    return NA;
  };

  let autoPrint = false;
  const fmtVector = (v, prefix) => {
    if (!prefix) prefix = '[1] ';
    const strs = v.map((x) => {
      if (typeof x === 'string') return `"${x}"`;
      return toStr1(x);
    });
    const out = [];
    let line = prefix;
    for (let i = 0; i < strs.length; i++) {
      const piece = strs[i];
      if (i > 0 && line.length + 1 + piece.length > 76) {
        out.push(line);
        const next = i + 1;
        line = `[${next}] `;
      }
      line += (line.endsWith('] ') ? '' : ' ') + piece;
    }
    out.push(line);
    return out.join('\n');
  };
  const printValue = (v, prefix = '', indent = '') => {
    if (v === null || v === undefined) return `${prefix}NULL`;
    if (isNA(v)) return `${prefix}NA`;
    if (isList(v)) {
      const names = v.names || v.items.map((_, i) => `[[${i + 1}]]`);
      const lines = v.__class === 'data.frame' ? [describeDf(v)] : [];
      if (lines.length) return prefix + lines.join('\n');
      const parts = [];
      for (let i = 0; i < v.items.length; i++) {
        const nm = names[i] ?? `[[${i + 1}]]`;
        const label = /^[A-Za-z.][A-Za-z0-9._]*$/.test(String(nm)) && !nm.startsWith('[[') ? `$${nm}` : `[[${i + 1}]]`;
        parts.push(`${indent}${label}\n${printValue(v.items[i], indent, indent + '  ')}`);
      }
      return parts.length ? indent + parts.join('\n') : 'list()';
    }
    if (isVec(v)) {
      if (v.length === 0) return `${prefix}${typeName(v) === 'character' ? 'character(0)' : 'numeric(0)'}`;
      return fmtVector(v, prefix);
    }
    if (typeof v === 'string') return `${prefix}[1] "${v}"`;
    if (typeof v === 'function' || (v && (v.__func || v.__builtin))) return `${prefix}function`;
    return `${prefix}[1] ${toStr1(v)}`;
  };
  const describeDf = (v) => {
    const n = v.items.length ? len(v.items[0]) : 0;
    const cols = v.items.map((c, i) => {
      const cv = asVec(c);
      const w = Math.max(String(v.names[i]).length, ...cv.slice(0, 20).map((x) => toStr1(x).length));
      return { name: String(v.names[i]), vals: cv, w };
    });
    const lines = [];
    lines.push(`  ${cols.map((c) => c.name.padEnd(c.w)).join(' ')}`);
    const show = Math.min(n, 50);
    for (let r = 0; r < show; r++) {
      lines.push(`${r + 1} ${cols.map((c) => toStr1(c.vals[r]).padStart(c.w)).join(' ')}`);
    }
    return lines.join('\n');
  };
  const auto = (v) => {
    if (!autoPrint) return;
    if (v && v.__invisible) return;
    if (typeof v === 'object' && v && (v instanceof Function || (v.__func && !v.__print))) {
      if (v.__func || v.__builtin) return;
    }
    rt.write(printValue(v, '') + '\n');
  };

  const env0 = new Env(null);
  const root = env0;
  const R_TRUE = true;
  const R_FALSE = false;
  void R_TRUE;
  void R_FALSE;

  const evalSeq = (body, env) => {
    let last = null;
    let prev = autoPrint;
    for (let i = 0; i < body.length; i++) {
      autoPrint = false;
      const st = body[i];
      const visibleTop = prev && !(st.k === 'assign' || st.k === 'func' || st.k === 'block');
      last = evalNode(st, env);
      if (visibleTop) auto(last);
    }
    autoPrint = prev;
    return last;
  };

  const makeFunc = (params, body, env) => ({ __func: true, params, body, env });
  const callFunction = (fn, args) => {
    depth++;
    if (depth > 500) fail('esecuzione interrotta: ricorsione troppo profonda');
    const fenv = new Env(fn.env);
    const pos = [];
    const namedMap = new Map();
    for (const a of args) {
      if (a && a.__named) namedMap.set(a.name, a.v);
      else pos.push(a);
    }
    for (let i = 0; i < fn.params.length; i++) {
      const p = fn.params[i];
      if (namedMap.has(p.name)) fenv.vars.set(p.name, namedMap.get(p.name));
      else if (i < pos.length) fenv.vars.set(p.name, pos[i]);
      else if (p.def) fenv.vars.set(p.name, evalNode(p.def, fenv));
      else fenv.vars.set(p.name, NA);
    }
    const prev = autoPrint;
    autoPrint = false;
    try {
      return evalNode(fn.body, fenv);
    } catch (e) {
      if (e instanceof ReturnErr) return e.v;
      throw e;
    } finally {
      autoPrint = prev;
      depth--;
    }
  };
  const callValue = (callee, args) => {
    if (callee && callee.__func) return callFunction(callee, args);
    if (callee && callee.__builtin) return callee.fn(args, callee.named || []);
    fail('tentativo di applicare una funzione non valida');
    return null;
  };
  const callByName = (name, args, named) => {
    if (root.has(name)) {
      const v = root.get(name);
      if (v && v.__func) return callFunction(v, args);
      if (v && v.__builtin) return v.fn(args, named || []);
    }
    fail(`impossibile trovare la funzione "${name}"`);
    return null;
  };
  const fn1 = (f) => (args) => withRecycle(args[0] ?? null, [1], (x) => (isNA(x) ? NA : f(toNum1(x))));
  const mapNum = (v, f) => asVecWith(v, (x) => (isNA(x) ? NA : f(toNum1(x))));
  const asVecWith = (v, f) => {
    if (isVec(v)) return v.map(f);
    return [f(v)];
  };
  const numArgs = (args, named, i, def) => {
    if (named && named[i] !== undefined) return named[i];
    if (i < args.length && args[i] !== undefined) return args[i];
    return def;
  };
  const namedArg = (args, name) => {
    for (const a of args) if (a && a.__named && a.name === name) return a.v;
    return undefined;
  };

  const applyFn = (f, args) => {
    if (f && f.__func) return callFunction(f, args);
    if (f && f.__builtin) return f.fn(args, []);
    fail('argomento FUN non valido: attesa una funzione');
    return null;
  };
  const BUILTINS = {
    c: (args) => {
      const out = [];
      const names = [];
      let hasNames = false;
      const parts = args.map((a) => (a && a.__named ? a : { v: a, name: null }));
      for (const part of parts) {
        const v = part.v;
        if (part.name) hasNames = true;
        if (v === null) continue;
        if (isList(v)) {
          const nn = v.names || v.items.map((_, i) => `[[${i + 1}]]`);
          for (let i = 0; i < v.items.length; i++) {
            out.push(Array.isArray(v.items[i]) ? v.items[i][0] : v.items[i]);
            names.push(nn[i]);
          }
          continue;
        }
        const va = asVec(v);
        const vn = getNames(v);
        if (vn) hasNames = true;
        for (let i = 0; i < va.length; i++) {
          out.push(va[i]);
          names.push(part.name || (vn ? vn[i % vn.length] : ''));
        }
      }
      if (out.length === 0) return null;
      return hasNames ? attr(out, 'names', names) : out;
    },
    list: (args) => {
      const items = [];
      const names = [];
      let hasNames = false;
      for (const a of args) {
        if (a && a.__named) {
          items.push(a.v);
          names.push(a.name);
          hasNames = true;
        } else {
          items.push(a);
          names.push('');
        }
      }
      return mkList(items, hasNames ? names : null);
    },
    length: (args) => len(args[0]),
    nchar: (args) => mapNum(args[0], (x) => String(x).length),
    sum: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      let total = 0;
      let sawNA = false;
      for (const a of args) {
        if (a && a.__named) continue;
        for (const x of asVec(a)) {
          if (isNA(x)) {
            sawNA = true;
            continue;
          }
          total += toNum1(x);
        }
      }
      return sawNA && !naRm ? NA : total;
    },
    prod: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      let total = 1;
      let sawNA = false;
      for (const a of args) {
        if (a && a.__named) continue;
        for (const x of asVec(a)) {
          if (isNA(x)) {
            sawNA = true;
            continue;
          }
          total *= toNum1(x);
        }
      }
      return sawNA && !naRm ? NA : total;
    },
    mean: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      const xs = asVec(args.find((a) => !(a && a.__named)) ?? null).map(toNum1);
      const good = naRm ? xs.filter((x) => !isNA(x)) : xs;
      if (!naRm && xs.some(isNA)) return NA;
      if (good.length === 0) return NaN;
      return good.reduce((a, b) => a + b, 0) / good.length;
    },
    median: (args) => {
      const xs = asVec(args.find((a) => !(a && a.__named)) ?? null).map(toNum1).filter((x) => !isNA(x)).sort((a, b) => a - b);
      if (!xs.length) return NA;
      const m = Math.floor(xs.length / 2);
      return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
    },
    sd: (args) => {
      const xs = asVec(args[0]).map(toNum1).filter((x) => !isNA(x));
      if (xs.length < 2) return NA;
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
    },
    var: (args) => {
      const xs = asVec(args[0]).map(toNum1).filter((x) => !isNA(x));
      if (xs.length < 2) return NA;
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      return xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1);
    },
    min: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      const xs = args.filter((a) => !(a && a.__named)).flatMap((a) => asVec(a));
      if (xs.some(isNA) && !naRm) return NA;
      const good = xs.filter((x) => !isNA(x)).map(toNum1);
      if (!good.length) return Infinity;
      return good.reduce((a, b) => (b < a ? b : a));
    },
    max: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      const xs = args.filter((a) => !(a && a.__named)).flatMap((a) => asVec(a));
      if (xs.some(isNA) && !naRm) return NA;
      const good = xs.filter((x) => !isNA(x)).map(toNum1);
      if (!good.length) return -Infinity;
      return good.reduce((a, b) => (b > a ? b : a));
    },
    range: (args) => {
      const xs = args.filter((a) => !(a && a.__named)).flatMap((a) => asVec(a)).map(toNum1);
      return [Math.min(...xs), Math.max(...xs)];
    },
    abs: (args) => mapNum(args[0], Math.abs),
    sqrt: (args) => mapNum(args[0], (x) => (x < 0 ? NaN : Math.sqrt(x))),
    exp: (args) => mapNum(args[0], Math.exp),
    log: (args) => {
      const base = args.length > 1 && !(args[1] && args[1].__named) ? toNum1(scalar(args[1])) : (namedArg(args, 'base') !== undefined ? toNum1(scalar(namedArg(args, 'base'))) : Math.E);
      return mapNum(args[0], (x) => Math.log(x) / Math.log(base));
    },
    log10: (args) => mapNum(args[0], Math.log10),
    log2: (args) => mapNum(args[0], Math.log2),
    floor: (args) => mapNum(args[0], Math.floor),
    ceiling: (args) => mapNum(args[0], Math.ceil),
    round: (args) => {
      const digits = args.length > 1 ? toNum1(scalar(args[1])) : 0;
      const f = 10 ** digits;
      return mapNum(args[0], (x) => Math.round(x * f) / f);
    },
    sign: (args) => mapNum(args[0], Math.sign),
    sin: (args) => mapNum(args[0], Math.sin),
    cos: (args) => mapNum(args[0], Math.cos),
    tan: (args) => mapNum(args[0], Math.tan),
    seq: (args) => {
      const plain = args.filter((a) => !(a && a.__named));
      const byN = namedArg(args, 'by');
      const lenN = namedArg(args, 'length.out');
      const fromN = namedArg(args, 'from');
      const toN = namedArg(args, 'to');
      let from;
      let to;
      let by;
      if (plain.length >= 2) {
        from = toNum1(scalar(plain[0]));
        to = toNum1(scalar(plain[1]));
        by = plain.length >= 3 ? toNum1(scalar(plain[2])) : byN !== undefined ? toNum1(scalar(byN)) : 1;
      } else if (plain.length === 1) {
        from = 1;
        to = toNum1(scalar(plain[0]));
        by = 1;
      } else if (fromN !== undefined || toN !== undefined) {
        from = toNum1(scalar(fromN ?? 1));
        to = toNum1(scalar(toN ?? 1));
        by = byN !== undefined ? toNum1(scalar(byN)) : 1;
      } else {
        fail('seq: argomenti non validi');
      }
      if (lenN !== undefined) {
        const lo = toNum1(scalar(lenN));
        if (lo <= 0) return [];
        if (lo === 1) return [from];
        by = (to - from) / (lo - 1);
      }
      return seqBy(from, to, by);
    },
    seq_len: (args) => {
      const n = toNum1(scalar(args[0]));
      if (isNA(n) || n < 0) fail('argomento non valido per seq_len');
      return seqOp(1, n);
    },
    seq_along: (args) => {
      const n = len(args[0]);
      return n > 0 ? seqOp(1, n) : [];
    },
    rep: (args) => {
      const x = args.find((a) => !(a && a.__named));
      const v = asVec(x);
      const timesV = namedArg(args, 'times');
      const eachV = namedArg(args, 'each');
      const lengthOut = namedArg(args, 'length.out');
      let out = [];
      if (eachV !== undefined) {
        const each = toNum1(scalar(eachV));
        for (const item of v) for (let i = 0; i < each; i++) out.push(item);
      } else out = v.slice();
      let times = 1;
      if (timesV !== undefined) times = toNum1(scalar(timesV));
      else if (args.length > 1) {
        const second = args.filter((a) => !(a && a.__named))[1];
        if (second !== undefined) times = toNum1(scalar(second));
      }
      if (args.length > 1 && (args[1] && args[1].__named && args[1].name === 'times')) times = toNum1(scalar(args[1].v));
      if (!(eachV !== undefined) || times > 1) {
        const base = out;
        if (base.length === 0) return [];
        out = [];
        const total = Math.ceil(times);
        for (let i = 0; i < total; i++) out.push(...base);
      }
      if (lengthOut !== undefined) {
        const n = toNum1(scalar(lengthOut));
        const res = [];
        for (let i = 0; i < n; i++) res.push(out[i % out.length]);
        out = res;
      }
      if (out.length > 1000000) fail('vettore troppo grande per la sandbox');
      return out;
    },
    sort: (args) => {
      const dec = namedArg(args, 'decreasing');
      const v = args.find((a) => !(a && a.__named)) ?? [];
      const decreasing = dec !== undefined ? needLgl(dec) : false;
      const out = asVec(v).slice().sort((a, b) => {
        if (isNA(a)) return 1;
        if (isNA(b)) return -1;
        if (typeof a === 'string' || typeof b === 'string') return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
        return toNum1(a) - toNum1(b);
      });
      if (decreasing) {
        const nas = out.filter(isNA);
        const rest = out.filter((x) => !isNA(x)).reverse();
        return rest.concat(nas);
      }
      return out;
    },
    order: (args) => {
      const v = asVec(args.find((a) => !(a && a.__named)) ?? []);
      const dec = namedArg(args, 'decreasing');
      const idx = v.map((x, i) => [x, i]).sort((a, b) => {
        if (isNA(a[0])) return 1;
        if (isNA(b[0])) return -1;
        if (typeof a[0] === 'string' || typeof b[0] === 'string') return String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0;
        return toNum1(a[0]) - toNum1(b[0]);
      });
      let res = idx.map((p) => p[1] + 1);
      if (dec !== undefined && needLgl(dec)) res = res.reverse();
      return res;
    },
    rev: (args) => asVec(args[0]).slice().reverse(),
    unique: (args) => {
      const out = [];
      for (const x of asVec(args[0])) if (!out.some((y) => cmpBin('==', x, y) === true || (isNA(x) && isNA(y)))) out.push(x);
      return out;
    },
    duplicated: (args) => {
      const seen = [];
      return asVec(args[0]).map((x) => {
        if (seen.some((y) => cmpBin('==', x, y) === true || (isNA(x) && isNA(y)))) return true;
        seen.push(x);
        return false;
      });
    },
    which: (args) => {
      const v = asVec(args[0]);
      const out = [];
      v.forEach((x, i) => {
        if (toLgl1(x) === true) out.push(i + 1);
      });
      return out;
    },
    which_max: () => null,
    'which.max': (args) => {
      const v = asVec(args[0]).map(toNum1);
      let bi = 0;
      for (let i = 1; i < v.length; i++) if (v[i] > v[bi]) bi = i;
      return v.length ? bi + 1 : [];
    },
    'which.min': (args) => {
      const v = asVec(args[0]).map(toNum1);
      let bi = 0;
      for (let i = 1; i < v.length; i++) if (v[i] < v[bi]) bi = i;
      return v.length ? bi + 1 : [];
    },
    any: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      const v = asVec(args.find((a) => !(a && a.__named)) ?? false).map(toLgl1);
      if (v.some((x) => x === true)) return true;
      if (!naRm && v.some(isNA)) return NA;
      return false;
    },
    all: (args) => {
      const naRm = needLgl(namedArg(args, 'na.rm') ?? false);
      const v = asVec(args.find((a) => !(a && a.__named)) ?? false).map(toLgl1);
      if (v.some((x) => x === false)) return false;
      if (!naRm && v.some(isNA)) return NA;
      return true;
    },
    head: (args) => asVec(args[0]).slice(0, args.length > 1 ? toNum1(scalar(args[1])) : 6),
    tail: (args) => {
      const n = args.length > 1 ? toNum1(scalar(args[1])) : 6;
      const v = asVec(args[0]);
      return v.slice(Math.max(0, v.length - n));
    },
    cat: (args) => {
      const sep = namedArg(args, 'sep');
      const sepS = sep === undefined ? ' ' : toStr1(scalar(sep));
      const file = namedArg(args, 'file');
      void file;
      const parts = args.filter((a) => !(a && a.__named)).map((a) => (a === null ? '' : asVec(a).map(toStr1).join(sepS)));
      rt.write(parts.join(sepS));
      return { __invisible: true };
    },
    paste: (args) => {
      const sep = namedArg(args, 'sep');
      const sepS = sep === undefined ? ' ' : toStr1(scalar(sep));
      const collapse = namedArg(args, 'collapse');
      const parts = args.filter((a) => !(a && a.__named));
      if (!parts.length) return '';
      const vs = parts.map((a) => (a === null ? [] : asVec(a).map(toStr1)));
      const out = [];
      const n = Math.max(...vs.map((v) => v.length), 0);
      for (let i = 0; i < n; i++) out.push(vs.map((v) => (v.length ? v[i % v.length] : '')).join(sepS));
      if (collapse !== undefined && collapse !== null) return out.join(toStr1(scalar(collapse)));
      return out.length === 1 ? out[0] : out;
    },
    paste0: (args) => {
      const collapse = namedArg(args, 'collapse');
      const parts = args.filter((a) => !(a && a.__named));
      if (!parts.length) return '';
      const vs = parts.map((a) => (a === null ? [] : asVec(a).map(toStr1)));
      const n = Math.max(...vs.map((v) => v.length), 0);
      const out = [];
      for (let i = 0; i < n; i++) out.push(vs.map((v) => (v.length ? v[i % v.length] : '')).join(''));
      if (collapse !== undefined) return out.join(toStr1(scalar(collapse)));
      return out.length === 1 ? out[0] : out;
    },
    sprintf: (args) => {
      const fmt = toStr1(scalar(args[0]));
      const vals = args.slice(1).flatMap((a) => (a && a.__named ? [] : asVec(a)));
      let vi = 0;
      const res = fmt.replace(/%(-)?(\d+)?(?:\.(\d+))?([sdifeEgGxX%])/g, (m, left, width, prec, conv) => {
        if (conv === '%') return '%';
        const v = vals[vi++];
        let s;
        if (conv === 's') s = toStr1(v);
        else if (conv === 'd' || conv === 'i') s = String(Math.trunc(toNum1(v)));
        else if (conv === 'x' || conv === 'X') {
          s = Math.trunc(toNum1(v)).toString(16);
          if (conv === 'X') s = s.toUpperCase();
        } else {
          const p = prec !== undefined ? Number(prec) : 6;
          s = toNum1(v).toFixed(p);
        }
        if (width) {
          const w = Number(width);
          if (left) s = s.padEnd(w);
          else if (conv === 's') s = s.padStart(w);
          else s = s.padStart(w);
        }
        return s;
      });
      return res;
    },
    format: (args) => {
      const v = args.find((a) => !(a && a.__named));
      const out = asVec(v).map((x) => (typeof x === 'number' ? fmtNum(x) : toStr1(x)));
      return out.length === 1 && !isVec(v) ? out[0] : out;
    },
    print: (args) => {
      const v = args.find((a) => !(a && a.__named));
      rt.write(printValue(v === undefined ? null : v, '') + '\n');
      return { __invisible: true };
    },
    cat_print: () => null,
    toupper: (args) => asVecWith(args[0], (x) => toStr1(x).toUpperCase()),
    tolower: (args) => asVecWith(args[0], (x) => toStr1(x).toLowerCase()),
    nchar_: () => null,
    substr: (args) => {
      const v = asVec(args[0]);
      const start = toNum1(scalar(args[1]));
      const stop = toNum1(scalar(args[2]));
      return v.map((x) => toStr1(x).slice(Math.max(0, start - 1), stop)).length === 1 ? v.map((x) => toStr1(x).slice(Math.max(0, start - 1), stop))[0] : v.map((x) => toStr1(x).slice(Math.max(0, start - 1), stop));
    },
    substring: (args) => BUILTINS.substr(args),
    strsplit: (args) => {
      const v = asVec(args[0]);
      const split = toStr1(scalar(args[1]));
      const fixed = namedArg(args, 'fixed');
      void fixed;
      const res = v.map((x) => {
        const s = toStr1(x);
        if (split === '') return s.split('');
        return s.split(split);
      });
      return res.length === 1 ? mkList(res[0]) : mkList(res);
    },
    trimws: (args) => asVecWith(args[0], (x) => toStr1(x).trim()),
    gsub: (args) => {
      const pat = toStr1(scalar(args[0]));
      const rep = toStr1(scalar(args[1]));
      const v = args.find((a, i) => i >= 2 && !(a && a.__named)) ?? '';
      const re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
      return asVec(v).map((x) => toStr1(x).replace(re, () => rep)).length === 1 ? toStr1(asVec(v)[0]).replace(re, () => rep) : asVec(v).map((x) => toStr1(x).replace(re, () => rep));
    },
    sub: (args) => {
      const pat = toStr1(scalar(args[0]));
      const rep = toStr1(scalar(args[1]));
      const v = args.find((a, i) => i >= 2 && !(a && a.__named)) ?? '';
      const re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const one = (x) => toStr1(x).replace(re, () => rep);
      return asVec(v).length === 1 ? one(asVec(v)[0]) : asVec(v).map(one);
    },
    grep: (args) => {
      const pat = toStr1(scalar(args[0]));
      const v = asVec(args[1]);
      const re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const out = [];
      v.forEach((x, i) => {
        if (re.test(toStr1(x))) out.push(i + 1);
      });
      return out;
    },
    grepl: (args) => {
      const pat = toStr1(scalar(args[0]));
      const v = asVec(args[1]);
      const re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return v.map((x) => re.test(toStr1(x)));
    },
    startsWith: (args) => asVec(args[0]).map((x) => toStr1(x).startsWith(toStr1(scalar(args[1])))),
    endsWith: (args) => asVec(args[0]).map((x) => toStr1(x).endsWith(toStr1(scalar(args[1])))),
    as_integer_placeholder: () => null,
    'as.integer': (args) => mapNum(args[0], (x) => Math.trunc(x)),
    'as.numeric': (args) => mapNum(args[0], (x) => x),
    'as.double': (args) => mapNum(args[0], (x) => x),
    'as.character': (args) => asVecWith(args[0], (x) => toStr1(x)),
    'as.logical': (args) => asVecWith(args[0], (x) => toLgl1(x)),
    'as.vector': (args) => {
      const v = args.find((a) => !(a && a.__named));
      const mode = args.find((a, i) => i > 0 && !(a && a.__named));
      let base = v;
      if (isList(base)) {
        if (v.__class === 'data.frame') fail('as.vector non supportato su data.frame in questa sandbox');
        base = v.items.map((x) => (Array.isArray(x) ? x[0] : x));
      }
      if (!mode) return isVec(base) ? base.slice() : base;
      return BUILTINS[`as.${toStr1(scalar(mode))}`] ? BUILTINS[`as.${toStr1(scalar(mode))}`]([base]) : base;
    },
    'is.na': (args) => {
      const v = args[0];
      if (v === null) return false;
      if (isList(v)) return v.items.map((x) => x === null || isNA(x) || (Array.isArray(x) && x.length === 0));
      return asVec(v).map((x) => isNA(x));
    },
    is_nan_placeholder: () => null,
    'is.nan': (args) => asVec(args[0]).map((x) => typeof x === 'number' && Number.isNaN(x)),
    'is.null': (args) => args[0] === null,
    'is.numeric': (args) => typeof args[0] === 'number' || (isVec(args[0]) && args[0].length > 0 && args[0].every((x) => typeof x === 'number' || isNA(x))),
    'is.integer': (args) => typeof args[0] === 'number' && Number.isInteger(args[0]),
    'is.character': (args) => typeof args[0] === 'string',
    'is.logical': (args) => typeof args[0] === 'boolean',
    'is.list': (args) => isList(args[0]),
    'is.data.frame': (args) => isList(args[0]) && args[0].__class === 'data.frame',
    'is.vector': (args) => isVec(args[0]) || args[0] === null || typeof args[0] === 'string' || typeof args[0] === 'number' || typeof args[0] === 'boolean',
    'is.function': (args) => !!(args[0] && (args[0].__func || args[0].__builtin)),
    'is.finite': (args) => asVec(args[0]).map((x) => typeof x === 'number' && Number.isFinite(x)),
    'is.infinite': (args) => asVec(args[0]).map((x) => typeof x === 'number' && !Number.isFinite(x) && !Number.isNaN(x)),
    typeof: (args) => {
      const v = args[0];
      if (v && v.__func) return 'closure';
      if (v && v.__builtin) return 'builtin';
      return typeName(v);
    },
    class: (args) => {
      const v = args[0];
      if (isList(v)) return v.__class || 'list';
      if (v === null) return 'NULL';
      if (v && v.__func) return 'function';
      if (isVec(v)) return typeName(v);
      return typeName(v);
    },
    names: (args) => {
      const v = args[0];
      if (isList(v)) return v.names ? v.names.slice() : null;
      const n = getNames(v);
      return n ? n.slice() : null;
    },
    setNames: (args) => {
      const v = args[0];
      const n = asVec(args[1]).map(toStr1);
      if (isList(v)) {
        v.names = n;
        return v;
      }
      const out = asVec(v).slice();
      return attr(out, 'names', n);
    },
    unname: (args) => {
      const v = args[0];
      if (isList(v)) {
        v.names = null;
        return v;
      }
      if (isVec(v)) return attr(v.slice(), 'names', null);
      return v;
    },
    unlist: (args) => {
      const v = args[0];
      if (!isList(v)) return v;
      const out = [];
      for (const it of v.items) {
        if (isList(it)) out.push(...asVec(BUILTINS.unlist([it])));
        else if (it === null) continue;
        else out.push(...asVec(it));
      }
      return out;
    },
    'names<-': () => null,
    identical: (args) => {
      const a = args[0];
      const b = args[1];
      if (a === b) return true;
      if (isVec(a) && isVec(b)) return a.length === b.length && a.every((x, i) => (isNA(x) ? isNA(b[i]) : cmpBin('==', x, b[i]) === true));
      if (typeof a === 'number' && typeof b === 'number') return a === b;
      return false;
    },
    'all.equal': (args) => (BUILTINS.identical(args) ? true : 'differenza tra i valori'),
    isTRUE: (args) => scalar(args[0]) === true,
    isFALSE: (args) => scalar(args[0]) === false,
    ifelse: (args) => {
      const test = asVec(args[0]);
      const yes = args[1];
      const no = args[2];
      const vy = asVec(yes);
      const vn = asVec(no);
      const n = Math.max(test.length, vy.length, vn.length);
      const out = [];
      for (let i = 0; i < n; i++) {
        const c = toLgl1(test[i % test.length]);
        if (isNA(c)) out.push(NA);
        else out.push(c ? vy[i % vy.length] : vn[i % vn.length]);
      }
      return out;
    },
    pmin: (args) => {
      const vs = args.filter((a) => !(a && a.__named)).map(asVec);
      const n = Math.max(...vs.map((v) => v.length));
      const out = [];
      for (let i = 0; i < n; i++) out.push(Math.min(...vs.map((v) => toNum1(v[i % v.length]))));
      return out;
    },
    pmax: (args) => {
      const vs = args.filter((a) => !(a && a.__named)).map(asVec);
      const n = Math.max(...vs.map((v) => v.length));
      const out = [];
      for (let i = 0; i < n; i++) out.push(Math.max(...vs.map((v) => toNum1(v[i % v.length]))));
      return out;
    },
    append: (args) => {
      const v = asVec(args[0]).slice();
      const values = asVec(args[1]);
      const after = args.length > 2 && !(args[2] && args[2].__named) ? toNum1(scalar(args[2])) : v.length;
      v.splice(after, 0, ...values);
      return v;
    },
    match: (args) => {
      const table = asVec(args[1]);
      return asVec(args[0]).map((x) => {
        const i = table.findIndex((t) => cmpBin('==', x, t) === true);
        return i < 0 ? NA : i + 1;
      });
    },
    '%in%_': () => null,
    rank: (args) => {
      const v = asVec(args[0]).map(toNum1);
      const sorted = v.slice().sort((a, b) => a - b);
      return v.map((x) => {
        const first = sorted.indexOf(x) + 1;
        const last = sorted.lastIndexOf(x) + 1;
        return (first + last) / 2;
      });
    },
    diff: (args) => {
      const v = asVec(args[0]).map(toNum1);
      const lag = args.length > 1 ? toNum1(scalar(args[1])) : 1;
      const out = [];
      for (let i = lag; i < v.length; i++) out.push(v[i] - v[i - lag]);
      return out;
    },
    cumsum: (args) => {
      const v = asVec(args[0]);
      let acc = 0;
      return v.map((x) => {
        if (isNA(x)) return NA;
        acc += toNum1(x);
        return acc;
      });
    },
    cumprod: (args) => {
      const v = asVec(args[0]);
      let acc = 1;
      return v.map((x) => {
        if (isNA(x)) return NA;
        acc *= toNum1(x);
        return acc;
      });
    },
    'na.omit': (args) => {
      const v = asVec(args[0]);
      return v.filter((x) => !isNA(x));
    },
    rev_: () => null,
    sample: (args) => {
      let x = args.find((a) => !(a && a.__named));
      const sizeArg = namedArg(args, 'size') ?? (args[1] && !args[1].__named ? args[1] : undefined);
      const replace = namedArg(args, 'replace') !== undefined ? needLgl(namedArg(args, 'replace')) : false;
      let pool;
      if (typeof x === 'number' && !isVec(x)) pool = seqOp(1, x);
      else pool = asVec(x).slice();
      const n = sizeArg !== undefined ? toNum1(scalar(sizeArg)) : pool.length;
      if (!replace && n > pool.length) fail('sample: dimensione maggiore del numero di elementi (replace = FALSE)');
      let seed = 123456789;
      const rnd = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
      const out = [];
      if (replace) {
        for (let i = 0; i < n; i++) out.push(pool[Math.floor(rnd() * pool.length)]);
      } else {
        for (let i = 0; i < n; i++) {
          const j = Math.floor(rnd() * pool.length);
          out.push(pool.splice(j, 1)[0]);
        }
      }
      return out.length === 1 && sizeArg === undefined && pool.length !== 1 ? out[0] : out;
    },
    '%in%': () => null,
    exists: (args) => root.has(toStr1(scalar(args[0]))),
    get: (args) => root.get(toStr1(scalar(args[0]))),
    assign: (args) => {
      root.vars.set(toStr1(scalar(args[0])), args[1]);
      return { __invisible: true };
    },
    rm: () => ({ __invisible: true }),
    invisible: (args) => ({ __invisible: true, __value: args[0] }),
    stop: (args) => {
      const parts = args.filter((a) => !(a && a.__named)).map((a) => toStr1(scalar(a)));
      fail('stop: ' + parts.join(' '));
      return null;
    },
    warning: (args) => {
      const parts = args.filter((a) => !(a && a.__named)).map((a) => toStr1(scalar(a)));
      rt.push('warn', 'Avviso: ' + parts.join(' '));
      return { __invisible: true };
    },
    message: (args) => {
      const parts = args.filter((a) => !(a && a.__named)).map((a) => toStr1(scalar(a)));
      rt.write(parts.join(' ') + '\n');
      return { __invisible: true };
    },
    lapply: (args) => {
      const X = args.find((a) => !(a && a.__named));
      const F = namedArg(args, 'FUN') ?? args.filter((a) => !(a && a.__named))[1];
      const extra = args.filter((a) => !(a && a.__named)).slice(2);
      if (isList(X)) return mkList(X.items.map((it) => applyFn(F, [it, ...extra])), X.names ? X.names.slice() : null);
      const v = X === null ? [] : asVec(X);
      return mkList(v.map((it) => applyFn(F, [it, ...extra])), getNames(X) ? getNames(X).slice() : null);
    },
    sapply: (args) => {
      const X = args.find((a) => !(a && a.__named));
      const F = namedArg(args, 'FUN') ?? args.filter((a) => !(a && a.__named))[1];
      const extra = args.filter((a) => !(a && a.__named)).slice(2);
      const simple = namedArg(args, 'simplify');
      const src = isList(X) ? X.items : X === null ? [] : asVec(X);
      const res = src.map((it) => applyFn(F, [it, ...extra]));
      const simplify = simple === undefined ? true : needLgl(simple);
      const nm = isList(X) ? X.names || null : getNames(X);
      if (simplify && res.length && res.every((r) => len(r) === 1 && !isList(r))) {
        const flat = res.map((r) => (r === null ? null : Array.isArray(r) ? r[0] : r));
        return nm ? attr(flat, 'names', nm.slice()) : flat;
      }
      if (simplify && res.length && res.every((r) => Array.isArray(r) && r.length === res[0].length) && res[0].length > 1) {
        const k = res[0].length;
        const cols = res;
        const rows = [];
        for (let i = 0; i < k; i++) rows.push(cols.map((c) => c[i]));
        const mat = rows.flat();
        attr(mat, 'dim', [k, cols.length]);
        return mat;
      }
      return mkList(res, nm ? nm.slice() : null);
    },
    Reduce: (args) => {
      let F = args.find((a) => !(a && a.__named));
      const plain = args.filter((a) => !(a && a.__named));
      F = namedArg(args, 'f') ?? plain[0];
      const x = plain[1];
      const init = namedArg(args, 'init');
      const v = asVec(x);
      let acc;
      let start = 0;
      if (init !== undefined) acc = init;
      else if (v.length) {
        acc = v[0];
        start = 1;
      } else fail('Reduce: vettore vuoto senza valore iniziale');
      for (let i = start; i < v.length; i++) acc = applyFn(F, [acc, v[i]]);
      return acc;
    },
    Filter: (args) => {
      const plain = args.filter((a) => !(a && a.__named));
      const F = namedArg(args, 'f') ?? plain[0];
      const x = isList(plain[1]) ? plain[1].items : asVec(plain[1]);
      const keep = x.filter((it) => needLgl(applyFn(F, [it])) === true);
      if (isList(plain[1])) return mkList(keep, null);
      return keep;
    },
    Map: (args) => {
      const plain = args.filter((a) => !(a && a.__named));
      const F = namedArg(args, 'f') ?? plain[0];
      const vs = plain.slice(1).map((a) => (a === null ? [] : asVec(a)));
      const n = Math.max(...vs.map((v) => v.length), 0);
      const out = [];
      for (let i = 0; i < n; i++) out.push(applyFn(F, vs.map((v) => v[i % v.length])));
      return mkList(out, null);
    },
    do_call: () => null,
    'do.call': (args) => {
      const plain = args.filter((a) => !(a && a.__named));
      const fname = plain[0];
      const argList = plain[1];
      const callArgs = isList(argList) ? argList.items.map((v, i) => (argList.names && argList.names[i] ? { __named: true, name: argList.names[i], v } : v)) : asVec(argList);
      if (typeof fname === 'string') {
        if (root.has(fname)) {
          const fv = root.get(fname);
          return applyFn(fv, callArgs);
        }
        fail(`impossibile trovare la funzione "${fname}"`);
      }
      return applyFn(fname, callArgs);
    },
    readline: (args) => {
      const prompt = args.length ? toStr1(scalar(args[0])) : '';
      if (prompt) rt.write(prompt);
      rt.flush();
      try {
        return rt.input.lineSync();
      } catch (e) {
        fail(e && e.message ? e.message : 'input non disponibile');
        return '';
      }
    },
    readLines: () => {
      const out = [];
      for (;;) {
        let line;
        try {
          line = rt.input.lineSync();
        } catch {
          break;
        }
        out.push(line);
      }
      return out;
    },
    return: (args) => {
      throw new ReturnErr(args.length ? args[0] : null);
    },
    next_: () => null,
    break_: () => null,
    library: () => ({ __invisible: true }),
    require: () => true,
    data_frame_marker: () => null,
    'data.frame': (args) => {
      const items = [];
      const names = [];
      let auto = 0;
      for (const a of args) {
        if (a && a.__named) {
          if (a.name === 'stringsAsFactors' || a.name === 'check.names') continue;
          items.push(a.v);
          names.push(a.name);
        } else {
          auto++;
          items.push(a);
          names.push(`X${auto}`);
        }
      }
      if (!items.length) fail('data.frame: nessuna colonna');
      const lens = items.map((c) => len(c));
      const maxLen = Math.max(...lens);
      if (lens.some((l) => l !== 1 && l !== maxLen)) fail('data.frame: le colonne hanno lunghezze diverse');
      const cols = items.map((c) => {
        const v = asVec(c);
        if (v.length === 1 && maxLen > 1) {
          const out = [];
          for (let i = 0; i < maxLen; i++) out.push(v[0]);
          return out;
        }
        return v.slice();
      });
      const df = mkList(cols, names);
      df.__class = 'data.frame';
      return df;
    },
    nrow: (args) => {
      const v = args[0];
      if (isList(v) && v.__class === 'data.frame') return v.items.length ? len(v.items[0]) : 0;
      if (isList(v)) return len(v.items[0] ?? null);
      return null;
    },
    ncol: (args) => {
      const v = args[0];
      if (isList(v)) return v.items.length;
      return null;
    },
    dim: (args) => {
      const v = args[0];
      if (isList(v) && v.__class === 'data.frame') return [BUILTINS.nrow([v]), v.items.length];
      return null;
    },
    colnames: (args) => {
      const v = args[0];
      if (isList(v) && v.__class === 'data.frame') return (v.names || []).slice();
      if (isList(v)) return v.names ? v.names.slice() : null;
      combineNames(args);
      return null;
    },
    rownames: (args) => {
      const v = args[0];
      if (isList(v) && v.__class === 'data.frame') return null;
      combineNames(args);
      return null;
    },
    str: (args) => {
      const v = args[0];
      if (isList(v) && v.__class === 'data.frame') {
        rt.write(`'data.frame':\t${BUILTINS.nrow([v])} obs. of  ${v.items.length} variables:\n`);
        v.items.forEach((c, i) => rt.write(` $ ${v.names[i]}: ${typeName(c)} [1:${len(c)}] ${asVec(c).slice(0, 6).map(toStr1).join(' ')} ...\n`));
        return { __invisible: true };
      }
      rt.write(printValue(v, '') + '\n');
      return { __invisible: true };
    },
    seq_by_placeholder: () => null,
  };
  const combineNames = () => null;
  const seqBy = (from, to, by) => {
    if (by === 0) fail('seq: passo by nullo');
    if ((to - from) / by > 1000000) fail('intervallo troppo grande per la sandbox');
    const out = [];
    if (by > 0) for (let v = from; v <= to + 1e-9; v += by) out.push(Math.round(v * 1e9) / 1e9);
    else for (let v = from; v >= to - 1e-9; v += by) out.push(Math.round(v * 1e9) / 1e9);
    return out;
  };
  for (const [name, fn] of Object.entries(BUILTINS)) {
    if (name.endsWith('_placeholder') || name.endsWith('_') || name === 'cat_print') continue;
    root.vars.set(name, { __builtin: true, fn });
  }
  for (const nm of ['names<-', 'colnames<-', 'rownames<-']) root.vars.set(nm, { __builtin: true, fn: () => null });
  const APPLY = (args, named) => null;
  void APPLY;

  const indexGet = (obj, args, dbl) => {
    const named = (a) => args.filter((a) => a && a.__named);
    void named;
    const idx = args.filter((a) => !(a && a.__named));
    if (idx.length === 2) {
      if (isList(obj) && obj.__class === 'data.frame') {
        const rows = idx[0] === undefined || idx[0] === null ? null : asVec(idx[0]);
        const colSpec = idx[1];
        let colIdx = [];
        let cols = obj.items;
        let names = obj.names || obj.items.map((_, i) => `X${i + 1}`);
        if (colSpec === undefined || colSpec === null) colIdx = cols.map((_, i) => i);
        else {
          const cs = asVec(colSpec);
          if (cs.every((c) => typeof c === 'string')) colIdx = cs.map((c) => names.indexOf(c)).filter((i) => i >= 0);
          else colIdx = cs.map((c) => (isNA(c) ? -1 : toNum1(c) - 1)).filter((i) => i >= 0 && i < cols.length);
        }
        if (rows === null) {
          const picked = colIdx.map((i) => asVec(cols[i]).slice());
          const singleCol = (typeof colSpec === 'string' || typeof colSpec === 'number') && !isVec(colSpec);
          if (singleCol && picked.length === 1) return picked[0];
          const df = mkList(picked, colIdx.map((i) => names[i]));
          df.__class = 'data.frame';
          return df;
        }
        const rn = rows.length;
        const full = rows.length === 1 && rows[0] === undefined;
        void full;
        const rIdx = [];
        const rv = asVec(rows);
        if (rv.every((r) => typeof r === 'boolean' || isNA(r))) rv.forEach((r, i) => { if (r === true) rIdx.push(i); });
        else rv.forEach((r) => { if (!isNA(r)) rIdx.push(toNum1(r) - 1); });
        const picked = colIdx.map((i) => {
          const c = asVec(cols[i]);
          return rIdx.map((r) => (r >= 0 && r < c.length ? c[r] : NA));
        });
        void rn;
        const df = mkList(picked, colIdx.map((i) => names[i]));
        df.__class = 'data.frame';
        return df;
      }
      fail('indicizzazione su due dimensioni non supportata per questo tipo');
    }
    if (isList(obj)) {
      const key = scalar(idx[0]);
      const names = obj.names || [];
      if (typeof key === 'string') {
        const i = names.indexOf(key);
        if (i < 0) return dbl ? null : mkList([], null);
        return dbl ? obj.items[i] : mkList([obj.items[i]], [key]);
      }
      const v = asVec(idx[0]);
      if (v.every((k) => typeof k === 'boolean' || isNA(k))) {
        const ks = [];
        v.forEach((k, i) => {
          if (k === true) ks.push(i);
        });
        return dbl ? obj.items[ks[0]] ?? null : mkList(ks.map((k) => obj.items[k]), obj.names ? ks.map((k) => obj.names[k]) : null);
      }
      const ks = v.map((k) => (isNA(k) ? -1 : toNum1(k)));
      if (dbl) {
        if (ks.length !== 1) fail('[[ ]] richiede un singolo indice');
        const i = ks[0] < 0 ? obj.items.length + ks[0] : ks[0] - 1;
        if (i < 0 || i >= obj.items.length) fail('indice fuori dai limiti');
        return obj.items[i];
      }
      if (ks.some((k) => k < 0)) {
        const drop = new Set(ks.map((k) => -k - 1));
        const keep = obj.items.map((_, i) => i).filter((i) => !drop.has(i));
        return mkList(keep.map((k) => obj.items[k]), obj.names ? keep.map((k) => obj.names[k]) : null);
      }
      return mkList(ks.map((k) => (k >= 1 && k <= obj.items.length ? obj.items[k] : null)), obj.names ? ks.map((k) => obj.names[k - 1] ?? '') : null);
    }
    if (isVec(obj) || typeof obj === 'string' || obj === null) {
      const base = obj === null ? [] : asVec(obj);
      if (idx.length === 0 || idx[0] === undefined || idx[0] === null) return base.slice();
      const v = asVec(idx[0]);
      const names = getNames(obj);
      const pick = (i) => (i >= 1 && i <= base.length ? base[i - 1] : NA);
      if (v.every((k) => typeof k === 'boolean' || isNA(k))) {
        const out = [];
        const nn = [];
        for (let i = 0; i < v.length; i++) {
          if (v[i] === true) {
            const at = i % base.length;
            out.push(base[at]);
            nn.push(names ? names[at] : '');
          }
        }
        if (dbl) return out.length ? out[0] : null;
        return names ? attr(out, 'names', nn) : out;
      }
      if (v.every((k) => typeof k === 'string')) {
        if (!names) fail('sottoinsieme con nome non valido');
        const out = v.map((k) => {
          const i = names.indexOf(k);
          return i < 0 ? NA : base[i];
        });
        if (dbl) return out[0] ?? null;
        return attr(out, 'names', v);
      }
      const ks = v.map((k) => (isNA(k) ? NA : toNum1(k)));
      if (dbl) {
        if (ks.length !== 1) fail('[[ ]] richiede un singolo indice');
        const k = ks[0];
        if (isNA(k)) fail('pedice non valido: NA');
        if (k === 0) return null;
        if (k < 0) fail('solo indici positivi in [[ ]]');
        if (k > base.length) fail('indice fuori dai limiti');
        return base[Math.trunc(k) - 1];
      }
      if (ks.some((k) => !isNA(k) && k < 0)) {
        const drop = new Set(ks.filter((k) => !isNA(k)).map((k) => Math.trunc(-k) - 1));
        const keep = base.map((_, i) => i).filter((i) => !drop.has(i));
        const out = keep.map((i) => base[i]);
        return names ? attr(out, 'names', keep.map((i) => names[i])) : out;
      }
      const out = ks.map((k) => (isNA(k) || k === 0 ? NA : pick(Math.trunc(k))));
      return names ? attr(out, 'names', ks.map((k) => (k >= 1 ? names[Math.trunc(k) - 1] ?? '' : ''))) : out;
    }
    fail('oggetto non indicizzabile');
    return null;
  };

  const assignTarget = (target, value, env, superFlag) => {
    if (target.k === 'sym') {
      const v = value && value.__invisible && 'value' in value && false ? value : value;
      if (superFlag) env.setSuper(target.name, v, true);
      else env.vars.set(target.name, v);
      return v;
    }
    if (target.k === 'member') {
      const obj = evalNode(target.obj, env);
      if (isList(obj)) {
        const names = obj.names || obj.items.map((_, i) => `[[${i + 1}]]`);
        let i = names.indexOf(target.name);
        if (i < 0) {
          obj.items.push(null);
          names.push(target.name);
          obj.names = names;
          i = obj.items.length - 1;
        }
        obj.items[i] = value;
        return value;
      }
      if (isVec(obj)) {
        const nn = getNames(obj) || obj.map(() => '');
        let arr = nn.indexOf(target.name);
        if (arr < 0) {
          obj.push(null);
          nn.push(target.name);
          arr = obj.length - 1;
        }
        obj[arr] = value;
        attr(obj, 'names', nn);
        return value;
      }
      fail('$<- non supportato su questo oggetto');
      return value;
    }
    if (target.k === 'index') {
      const obj = evalNode(target.obj, env);
      const idx = target.args.filter((a) => !(a && a.__named));
      if (idx.length === 2 && isList(obj) && obj.__class === 'data.frame') {
        const colKey = scalar(idx[1]);
        const names = obj.names || [];
        let ci = typeof colKey === 'string' ? names.indexOf(colKey) : toNum1(colKey) - 1;
        if (ci < 0) fail('colonna non trovata');
        const col = asVec(obj.items[ci]);
        const rows = asVec(idx[0]).map((r) => toNum1(r) - 1);
        const val = asVec(value);
        rows.forEach((r, k) => {
          if (r < 0 || r >= len(col)) fail('indice fuori dai limiti');
          col[r] = val[k % val.length];
        });
        return value;
      }
      if (isList(obj)) {
        const key = scalar(idx[0]);
        const names = obj.names || [];
        if (typeof key === 'string') {
          let i = names.indexOf(key);
          if (i < 0) {
            obj.items.push(value);
            names.push(key);
            obj.names = names;
            i = obj.items.length - 1;
          }
          obj.items[i] = value;
          return value;
        }
        const ks = asVec(idx[0]).map((k) => toNum1(k));
        const val = asVec(value);
        ks.forEach((k, j) => {
          if (k === 0) fail('indice zero non valido');
          const i = k < 0 ? obj.items.length + k : k - 1;
          if (i < 0 || i >= obj.items.length) fail('indice fuori dai limiti');
          obj.items[i] = val[j % val.length];
        });
        return value;
      }
      if (isVec(obj)) {
        const val = isVec(value) ? value : [value];
        const names = getNames(obj);
        const v = idx[0] === undefined ? [] : asVec(idx[0]);
        let positions = [];
        if (v.every((k) => typeof k === 'boolean')) {
          v.forEach((k, i) => {
            if (k === true) positions.push(i);
          });
        } else if (v.every((k) => typeof k === 'string')) {
          if (!names) fail('sottoinsieme con nome non valido');
          positions = v.map((k) => names.indexOf(k));
          if (positions.some((i) => i < 0)) fail('nome non trovato');
        } else if (v.length && v.every((k) => toNum1(k) < 0)) {
          const drop = new Set(v.map((k) => -toNum1(k) - 1));
          positions = obj.map((_, i) => i).filter((i) => !drop.has(i));
        } else {
          positions = v.map((k) => toNum1(k) - 1);
          if (positions.some((i) => i < 0)) fail('indice non valido');
        }
        for (let j = 0; j < positions.length; j++) {
          const pos = positions[j];
          if (positionNeedsGrow(obj, pos)) {
            while (obj.length < pos) obj.push(NA);
          }
          obj[pos] = val[j % val.length];
        }
        return value;
      }
      fail('assegnazione con indice non supportata su questo oggetto');
      return value;
    }
    fail('assegnazione non valida');
    return value;
  };
  const positionNeedsGrow = (obj, pos) => pos >= obj.length;

  const evalNode = (node, env) => {
    switch (node.k) {
      case 'lit':
        return node.v;
      case 'missing':
        return null;
      case 'const':
        if (node.name === 'TRUE') return true;
        if (node.name === 'FALSE') return false;
        if (node.name === 'NULL') return null;
        if (node.name === 'Inf') return Infinity;
        if (node.name === 'NaN') return NaN;
        return NA;
      case 'sym': {
        const name = node.name;
        if (name === 'T') return env.has('T') ? env.get('T') : true;
        if (name === 'F') return env.has('F') ? env.get('F') : false;
        if (name === 'pi') return Math.PI;
        if (name === 'letters') return 'abcdefghijklmnopqrstuvwxyz'.split('');
        if (name === 'LETTERS') return 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
        if (name === 'month.abb') return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        if (name === 'month.name') return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        return env.get(name);
      }
      case 'paren':
        return evalNode(node.e, env);
      case 'formula':
        return { __formula: true };
      case 'block': {
        const prev = autoPrint;
        autoPrint = false;
        try {
          let last = null;
          for (const st of node.body) last = evalNode(st, env);
          return last;
        } finally {
          autoPrint = prev;
        }
      }
      case 'func':
        return makeFunc(node.params, node.body, env);
      case 'assign': {
        let val = evalNode(node.e, env);
        if (val && val.__invisible) val = null;
        return assignTarget(node.target, val, env, node.super);
      }
      case 'bin': {
        if (node.op === '&&' || node.op === '||') {
          const a = scalar(evalNode(node.a, env));
          if (node.op === '&&') {
            const b1 = toLgl1(a);
            if (b1 === false) return false;
            const b = toLgl1(scalar(evalNode(node.b, env)));
            return lglBin('&&', b1, b);
          }
          const b1 = toLgl1(a);
          if (b1 === true) return true;
          return lglBin('||', b1, toLgl1(scalar(evalNode(node.b, env))));
        }
        return binOp(node.op, evalNode(node.a, env), evalNode(node.b, env));
      }
      case 'neg': {
        const v = evalNode(node.a, env);
        return withRecycle(v, [1], (x) => (isNA(x) ? NA : -toNum1(x)));
      }
      case 'not': {
        const v = evalNode(node.a, env);
        return withRecycle(v, [1], (x) => {
          const b = toLgl1(x);
          return isNA(b) ? NA : !b;
        });
      }
      case 'if': {
        const c = needLgl(evalNode(node.cond, env));
        if (c) {
          const prev = autoPrint;
          autoPrint = false;
          try {
            return evalNode(node.then, env);
          } finally {
            autoPrint = prev;
          }
        }
        if (node.else) {
          const prev = autoPrint;
          autoPrint = false;
          try {
            return evalNode(node.else, env);
          } finally {
            autoPrint = prev;
          }
        }
        return { __invisible: true, __value: null };
      }
      case 'while': {
        const prev = autoPrint;
        autoPrint = false;
        try {
          for (;;) {
            tick();
            if (!needLgl(evalNode(node.cond, env))) break;
            try {
              evalNode(node.body, env);
            } catch (e) {
              if (e instanceof BreakErr) break;
              if (!(e instanceof NextErr)) throw e;
            }
          }
        } finally {
          autoPrint = prev;
        }
        return { __invisible: true, __value: null };
      }
      case 'repeat': {
        const prev = autoPrint;
        autoPrint = false;
        try {
          for (;;) {
            tick();
            try {
              evalNode(node.body, env);
            } catch (e) {
              if (e instanceof BreakErr) break;
              if (!(e instanceof NextErr)) throw e;
            }
          }
        } finally {
          autoPrint = prev;
        }
        return { __invisible: true, __value: null };
      }
      case 'for': {
        const it = evalNode(node.it, env);
        const seq = it === null ? [] : asVec(it);
        const prev = autoPrint;
        autoPrint = false;
        try {
          for (let i = 0; i < seq.length; i++) {
            tick();
            env.vars.set(node.v, seq[i]);
            try {
              evalNode(node.body, env);
            } catch (e) {
              if (e instanceof BreakErr) break;
              if (!(e instanceof NextErr)) throw e;
            }
          }
        } finally {
          autoPrint = prev;
        }
        return { __invisible: true, __value: null };
      }
      case 'call': {
        const name = node.name;
        const args = [];
        const named = [];
        for (const a of node.args) {
          if (a.k === 'named') {
            const v = evalNode(a.e, env);
            args.push({ __named: true, name: a.name, v });
            named.push(a.name);
          } else {
            args.push(evalNode(a, env));
          }
        }
        if (name === 'break') throw new BreakErr();
        if (name === 'next') throw new NextErr();
        if (name === 'return') throw new ReturnErr(args.length ? (args[0] && args[0].__named ? args[0].v : args[0]) : null);
        if (env.has(name)) {
          const v = env.get(name);
          if (v && v.__func) return callFunction(v, args);
          if (v && v.__builtin) return v.fn(args, named);
        }
        if (root.has(name)) {
          const v = root.get(name);
          if (v && v.__builtin) return v.fn(args, named);
        }
        if (env.has(name)) {
          const v = env.get(name);
          if (v && (v.__formula || v.__func)) fail(`impossibile applicare "${name}"`);
          fail(`impossibile trovare la funzione "${name}"`);
        }
        fail(`impossibile trovare la funzione "${name}"`);
        return null;
      }
      case 'invoke': {
        const callee = evalNode(node.callee, env);
        const args = node.args.map((a) => (a.k === 'named' ? { __named: true, name: a.name, v: evalNode(a.e, env) } : evalNode(a, env)));
        return callValue(callee, args);
      }
      case 'index':
        return indexGet(evalNode(node.obj, env), node.args.map((a) => (a.k === 'named' ? { __named: true, name: a.name, v: evalNode(a.e, env) } : evalNode(a, env))), node.dbl);
      case 'member': {
        const obj = evalNode(node.obj, env);
        if (isList(obj)) {
          const names = obj.names || [];
          const i = names.indexOf(node.name);
          if (i >= 0) return obj.items[i];
          const partial = names.map((n, k) => (typeof n === 'string' && n.startsWith(node.name) ? k : -1)).filter((k) => k >= 0);
          if (partial.length === 1) return obj.items[partial[0]];
          return null;
        }
        if (isVec(obj) && getNames(obj)) {
          const names = getNames(obj);
          const i = names.indexOf(node.name);
          return i >= 0 ? obj[i] : null;
        }
        if (obj === null) return null;
        fail(`oggetto non trovato: ${node.name}`);
        return null;
      }
      default:
        fail('espressione non supportata');
        return null;
    }
  };
  const plainOf = (a) => (a && a.__named ? a.v : a);

  try {
    autoPrint = true;
    const prev = autoPrint;
    autoPrint = false;
    let last = null;
    for (let i = 0; i < program.length; i++) {
      const st = program[i];
      const visible = !(st.k === 'assign' || st.k === 'func' || st.k === 'block');
      const v = evalNode(st, env0);
      if (visible) {
        if (v && v.__invisible) {
          if (v.__value !== undefined && false) auto(v.__value);
        } else auto(v);
      }
      last = v;
    }
    autoPrint = prev;
    void last;
  } catch (e) {
    if (e instanceof LangError) {
      rt.flush();
      return { ok: false, result: null, error: e.phase === 'compile' ? e.message : `errore: ${e.message}`, phase: e.phase };
    }
    if (e instanceof BreakErr || e instanceof NextErr) {
      rt.flush();
      return { ok: false, result: null, error: 'errore: break/next fuori da un ciclo', phase: 'run' };
    }
    if (e instanceof ReturnErr) {
      rt.flush();
      return { ok: true, result: null, error: null, phase: 'run' };
    }
    throw e;
  }
  rt.flush();
  return { ok: true, result: null, error: null, phase: 'run' };
}

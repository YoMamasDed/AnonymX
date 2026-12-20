import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const FILE = 'main.rb';
const KEYWORDS = new Set([
  'def', 'end', 'if', 'elsif', 'else', 'unless', 'while', 'until', 'for', 'in', 'do', 'case', 'when', 'then',
  'return', 'break', 'next', 'true', 'false', 'nil', 'and', 'or', 'not', 'begin', 'rescue', 'ensure', 'redo', 'self', 'class', 'module',
]);
const COMMANDS = new Set([
  'puts', 'print', 'p', 'pp', 'gets', 'raise', 'fail', 'exit', 'abort', 'require', 'require_relative', 'format', 'sprintf', 'printf', 'rand', 'srand', 'sleep', 'Integer', 'Float', 'String', 'Array', 'Hash', 'loop', 'lambda', 'proc', 'warn',
]);
const VALUE_START = (t) => {
  if (!t) return false;
  if (t.t === 'num' || t.t === 'str' || t.t === 'sym') return true;
  if (t.t === 'id') return !['do', 'then', 'if', 'unless', 'while', 'until', 'and', 'or', 'not', 'end', 'else', 'elsif', 'when', 'in'].includes(t.v);
  if (t.t === 'kw') return ['true', 'false', 'nil', 'not'].includes(t.v);
  if (t.t === 'op') return ['[', '(', '-', '!', '->', '*', '&', '{'].includes(t.v);
  return false;
};

function tokenize(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  let gap = false;
  const push = (t, v, extra) => {
    const tok = { t, v, line, ...(extra || {}) };
    if (gap) tok.gap = true;
    gap = false;
    toks.push(tok);
  };
  const readString = (quote) => {
    const startLine = line;
    let j = i + 1;
    const parts = [];
    let lit = '';
    const interp = quote === '"';
    while (j < n) {
      const ch = src[j];
      if (ch === quote) {
        if (lit) parts.push(lit);
        return { parts, end: j + 1, line: startLine };
      }
      if (ch === '\\') {
        const nx = src[j + 1];
        if (nx === 'u') {
          const m = /^[0-9a-fA-F]{4}/.exec(src.slice(j + 2));
          if (m) {
            lit += String.fromCharCode(parseInt(m[0], 16));
            j += 6;
            continue;
          }
        }
        const map = { n: '\n', t: '\t', r: '\r', '0': '\0', s: ' ', e: '\x1b', a: '\x07', b: '\b', f: '\f', v: '\v' };
        if (nx === '\n') {
          j += 2;
          continue;
        }
        if (interp && nx === 'x') {
          const m = /^[0-9a-fA-F]{1,2}/.exec(src.slice(j + 2));
          if (m) {
            lit += String.fromCharCode(parseInt(m[0], 16));
            j += 2 + m[0].length;
            continue;
          }
        }
        lit += nx in map ? map[nx] : nx;
        j += 2;
        continue;
      }
      if (interp && ch === '#' && src[j + 1] === '{') {
        if (lit) parts.push(lit);
        lit = '';
        let depth = 1;
        let k = j + 2;
        let q2 = null;
        const exprStart = k;
        while (k < n && depth > 0) {
          const c = src[k];
          if (q2) {
            if (c === '\\') k++;
            else if (c === q2) q2 = null;
          } else if (c === '"' || c === "'") q2 = c;
          else if (c === '{') depth++;
          else if (c === '}') depth--;
          if (depth > 0) k++;
        }
        if (depth !== 0) throw new LangError(`${FILE}:${line}: errore: interpolazione non chiusa`, 'compile', 0);
        parts.push({ expr: src.slice(exprStart, k) });
        j = k + 1;
        continue;
      }
      if (ch === '\n') line++;
      lit += ch;
      j++;
    }
    throw new LangError(`${FILE}:${startLine}: errore: stringa non chiusa`, 'compile', 0);
  };
  while (i < n) {
    const ch = src[i];
    if (ch === '\n') {
      push('nl', '\n');
      line++;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      gap = true;
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const r = readString(ch);
      push('str', r.parts, { quote: ch });
      i = r.end;
      continue;
    }
    if (ch === '%' && /[wWiI]/.test(src[i + 1] || '') && /[(\[{<]/.test(src[i + 2] || '')) {
      const kind = src[i + 1];
      const open = src[i + 2];
      const close = { '(': ')', '[': ']', '{': '}', '<': '>' }[open];
      const end = src.indexOf(close, i + 3);
      if (end < 0) throw new LangError(`${FILE}:${line}: errore: %${kind} non chiuso`, 'compile', 0);
      const items = src.slice(i + 3, end).split(/\s+/).filter(Boolean);
      push('words', items, { sym: kind === 'i' || kind === 'I' });
      i = end + 1;
      continue;
    }
    if (ch === '@' || ch === '$') {
      const m = /^(@@|@|\$)?([A-Za-z_][A-Za-z0-9_]*)?/.exec(src.slice(i));
      const full = m[0];
      if (!m[2] && !/[&`'+~!*$?]/.test(full)) {
        const special = /^[@$][&`'+~!*$?0-9]/.exec(src.slice(i));
        if (special) {
          push('var', special[0]);
          i += special[0].length;
          continue;
        }
        throw new LangError(`${FILE}:${line}: errore: variabile non valida`, 'compile', 0);
      }
      push('var', full);
      i += full.length;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?)/.exec(src.slice(i));
      const raw = m[0].replace(/_/g, '');
      const isFloat = /[.eE]/.test(raw) && !/^0[xXbB]/.test(raw);
      push('num', isFloat ? Number(raw) : parseInt(raw, 10), { isFloat });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      let name = m[0];
      let end = i + name.length;
      const nx = src[end];
      if ((nx === '?' || nx === '!') && !(name === 'defined' && nx === '?')) {
        if (!(nx === '!' && src[end + 1] === '=') && !(nx === '!' && src[end + 1] === '~')) {
          name += nx;
          end++;
        }
      }
      const prev = toks[toks.length - 1];
      const isLabel = src[end] === ':' && src[end + 1] !== ':' && (!prev || !['var', 'id', 'num', 'str'].includes(prev.t) || prev.t === 'id') && !['nl'].includes(prev ? prev.t : '') && false;
      void isLabel;
      if (KEYWORDS.has(name)) push('kw', name);
      else push('id', name);
      i = end;
      continue;
    }
    if (ch === ':' && src[i + 1] !== ':') {
      const m = /^:([A-Za-z_][A-Za-z0-9_]*[?!]?|"[^"]*"|'[^']*')/.exec(src.slice(i));
      if (m) {
        push('sym', m[1][0] === '"' || m[1][0] === "'" ? m[1].slice(1, -1) : m[1]);
        i += m[0].length;
        continue;
      }
      const prevTok = toks[toks.length - 1];
      const opSym = /^:(?:\[\]=?|<=>|===|==|!=|<=|>=|<<|>>|\*\*|[+\-*\/%<>!&|^~])/.exec(src.slice(i));
      if (opSym && (!prevTok || (prevTok.t === 'op' && ['(', ',', '[', '{', '=', '=>', '&'].includes(prevTok.v)))) {
        push('sym', opSym[0].slice(1));
        i += opSym[0].length;
        continue;
      }
      push('op', ':');
      i++;
      continue;
    }
    const three = src.slice(i, i + 3);
    if (['...', '<=>', '===', '**=', '<<=', '||=', '&&='].includes(three)) {
      push('op', three);
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['**', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>', '+=', '-=', '*=', '/=', '%=', '=>', '..', '->', '&.', '::', '=~', '!~'].includes(two)) {
      push('op', two);
      i += 2;
      continue;
    }
    if ('+-*/%=<>!&|^~.,;()[]{}?:'.includes(ch)) {
      push('op', ch);
      i++;
      continue;
    }
    throw new LangError(`${FILE}:${line}: errore: carattere non riconosciuto '${ch}'`, 'compile', 0);
  }
  push('eof', '');
  return toks;
}

class BreakErr {}
class NextErr {}
class ReturnErr {
  constructor(v) {
    this.v = v;
  }
}

function inspect(v, depth = 0) {
  if (v === null || v === undefined) return 'nil';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Symbol) return `:${v.name}`;
  if (v instanceof RangeVal) return `${v.lo}${v.excl ? '...' : '..'}${v.hi}`;
  if (Array.isArray(v)) return '[' + v.map((x) => inspect(x, depth + 1)).join(', ') + ']';
  if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => `${inspect(k, depth + 1)}=>${inspect(x, depth + 1)}`).join(', ') + '}';
  if (v instanceof ProcVal) return '#<Proc>';
  return String(v);
}

function toS(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Symbol) return v.name;
  if (v instanceof RangeVal) return `${v.lo}${v.excl ? '...' : '..'}${v.hi}`;
  if (Array.isArray(v)) return inspect(v);
  if (v instanceof Map) return inspect(v);
  return String(v);
}

function truthy(v) {
  return v !== null && v !== undefined && v !== false;
}

const SYMBOLS = new Map();
class Symbol {
  constructor(name) {
    if (SYMBOLS.has(name)) return SYMBOLS.get(name);
    this.name = name;
    SYMBOLS.set(name, this);
  }
}

class RangeVal {
  constructor(lo, hi, excl) {
    this.lo = lo;
    this.hi = hi;
    this.excl = excl;
  }
  toArray() {
    const out = [];
    if (typeof this.lo === 'number' && typeof this.hi === 'number') {
      const end = this.excl ? this.hi - 1 : this.hi;
      if (end - this.lo > 1000000) throw new LangError('intervallo troppo grande per la sandbox', 'run', 0);
      for (let x = this.lo; x <= end; x++) out.push(x);
    } else if (typeof this.lo === 'string' && typeof this.hi === 'string' && this.lo.length === 1 && this.hi.length === 1) {
      for (let c = this.lo.charCodeAt(0); c <= this.hi.charCodeAt(0) - (this.excl ? 1 : 0); c++) out.push(String.fromCharCode(c));
    }
    return out;
  }
}

class ErrVal {
  constructor(message) {
    this.message = message;
  }
}

class ProcVal {
  constructor(params, body, env) {
    this.params = params;
    this.body = body;
    this.env = env;
  }
}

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
    throw new LangError(`variabile non definita: ${name}`, 'run', 0);
  }
  set(name, value) {
    for (let e = this; e; e = e.parent) {
      if (e.vars.has(name)) {
        e.vars.set(name, value);
        return;
      }
    }
    this.vars.set(name, value);
  }
  define(name, value) {
    this.vars.set(name, value);
  }
}

function rubyFormat(fmt, args) {
  let out = '';
  let ai = 0;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch !== '%') {
      out += ch;
      continue;
    }
    if (fmt[i + 1] === '%') {
      out += '%';
      i++;
      continue;
    }
    const m = /^%([-+ 0#]*)(\d+)?(?:\.(\d+))?([sdfiexXobgG]|p)/.exec(fmt.slice(i));
    if (!m) {
      out += ch;
      continue;
    }
    i += m[0].length - 1;
    const flags = m[1];
    const width = m[2] ? parseInt(m[2], 10) : 0;
    const prec = m[3] !== undefined ? parseInt(m[3], 10) : null;
    const conv = m[4];
    const v = args[ai++];
    let s;
    if (conv === 's') s = toS(v);
    else if (conv === 'p') s = inspect(v);
    else if (conv === 'd' || conv === 'i') s = String(Math.trunc(Number(v)));
    else if (conv === 'f') s = Number(v).toFixed(prec === null ? 6 : prec);
    else if (conv === 'e') s = Number(v).toExponential(prec === null ? 6 : prec);
    else if (conv === 'x' || conv === 'X') s = Math.trunc(Number(v)).toString(16);
    else if (conv === 'o') s = Math.trunc(Number(v)).toString(8);
    else if (conv === 'b') s = Math.trunc(Number(v)).toString(2);
    else if (conv === 'g') s = String(Number(Number(v).toPrecision(prec === null ? 6 : prec)));
    if (conv === 'X') s = s.toUpperCase();
    if (width > s.length) {
      const pad = flags.includes('0') && !flags.includes('-') ? '0' : ' ';
      if (flags.includes('-')) s = s.padEnd(width, ' ');
      else if (pad === '0' && /^[-+]/.test(s)) s = s[0] + s.slice(1).padStart(width - 1, '0');
      else s = s.padStart(width, pad);
    }
    out += s;
  }
  return out;
}

class Parser {
  constructor(src, locals) {
    this.toks = tokenize(src);
    this.p = 0;
    this.locals = locals || new Set();
    this.noBraceBlock = false;
  }
  cur() {
    return this.toks[this.p];
  }
  peek(k = 1) {
    return this.toks[Math.min(this.p + k, this.toks.length - 1)];
  }
  nextNonNl(from = this.p) {
    let k = from;
    while (this.toks[k].t === 'nl') k++;
    return this.toks[k];
  }
  skipNl() {
    while (this.cur().t === 'nl') this.p++;
  }
  fail(msg, tok) {
    const t = tok || this.cur();
    throw new LangError(`${FILE}:${t.line}: errore: ${msg}`, 'compile', 0);
  }
  isKw(v) {
    const t = this.cur();
    return t.t === 'kw' && t.v === v;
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
  eatKw(v) {
    if (this.isKw(v)) {
      this.p++;
      return true;
    }
    return false;
  }
  expectOp(v) {
    if (!this.eatOp(v)) this.fail(`atteso '${v}' ma trovato ${this.desc()}`);
  }
  expectKw(v) {
    if (!this.eatKw(v)) this.fail(`atteso '${v}' ma trovato ${this.desc()}`);
  }
  expectNl() {
    if (this.cur().t === 'nl' || this.cur().t === 'eof' || this.isKw('end') || this.isKw('else') || this.isKw('elsif') || this.isKw('when') || this.isKw('rescue') || this.isKw('ensure')) return;
    this.fail(`atteso fine riga ma trovato ${this.desc()}`);
  }
  desc() {
    const t = this.cur();
    if (t.t === 'eof') return 'fine del file';
    if (t.t === 'nl') return 'fine riga';
    if (t.t === 'str') return 'stringa';
    return `'${t.v}'`;
  }
  parseProgram(stops = []) {
    const body = [];
    for (;;) {
      while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
      if (this.cur().t === 'eof') break;
      if (this.cur().t === 'kw' && stops.includes(this.cur().v)) break;
      body.push(this.parseStatement());
      if (this.cur().t === 'nl' || this.isOp(';')) {
        this.p++;
        continue;
      }
      if (this.cur().t === 'eof') break;
      if (this.cur().t === 'kw' && stops.includes(this.cur().v)) break;
      this.fail(`fine istruzione attesa ma trovato ${this.desc()}`);
    }
    return { k: 'block', body };
  }
  parseStatement() {
    const t = this.cur();
    if (t.t === 'kw') {
      if (t.v === 'def') return this.parseDef();
      if (t.v === 'if' || t.v === 'unless') return this.parseIf(t.v === 'unless');
      if (t.v === 'while' || t.v === 'until') return this.parseWhile(t.v === 'until');
      if (t.v === 'for') return this.parseFor();
      if (t.v === 'case') return this.parseCase();
      if (t.v === 'return') {
        this.p++;
        let e = null;
        if (!this.cur().t === 'nl') void 0;
        if (this.cur().t !== 'nl' && !this.isOp(';') && this.cur().t !== 'eof' && !this.isKw('end') && !this.isKw('if') && !this.isKw('unless') && !this.isKw('while') && !this.isKw('until')) e = this.parseExpr();
        return this.applyModifiers({ k: 'return', e });
      }
      if (t.v === 'break') {
        this.p++;
        return this.applyModifiers({ k: 'break' });
      }
      if (t.v === 'next') {
        this.p++;
        return this.applyModifiers({ k: 'next' });
      }
      if (t.v === 'begin') {
        this.p++;
        const body = this.parseProgram(['rescue', 'ensure', 'end']);
        let rescueBody = null;
        let errName = null;
        if (this.eatKw('rescue')) {
          if (this.isOp('=>')) {
            this.p++;
            if (this.cur().t === 'var' || this.cur().t === 'id') {
              errName = this.cur().v;
              this.p++;
            }
          } else if (this.cur().t === 'id') {
            errName = this.cur().v;
            this.p++;
            if (this.eatOp('=>') && (this.cur().t === 'var' || this.cur().t === 'id')) {
              errName = this.cur().v;
              this.p++;
            }
          }
          if (this.isKw('then')) this.p++;
          rescueBody = this.parseProgram(['ensure', 'end']);
        }
        let ensureBody = null;
        if (this.eatKw('ensure')) ensureBody = this.parseProgram(['end']);
        this.expectKw('end');
        return { k: 'begin', body, rescueBody, errName, ensureBody };
      }
      if (t.v === 'class' || t.v === 'module') this.fail('classi e moduli non sono supportati in questa sandbox');
    }
    return this.applyModifiers(this.parseExprStmt());
  }
  applyModifiers(stmt) {
    while (this.isKw('if') || this.isKw('unless') || this.isKw('while') || this.isKw('until')) {
      const kw = this.cur().v;
      this.p++;
      const cond = this.parseExpr();
      if (kw === 'if') stmt = { k: 'if', cond, then: { k: 'block', body: [stmt] }, else: null };
      else if (kw === 'unless') stmt = { k: 'if', cond: { k: 'not', a: cond }, then: { k: 'block', body: [stmt] }, else: null };
      else if (kw === 'while') stmt = { k: 'while', cond, body: { k: 'block', body: [stmt] }, until: false };
      else stmt = { k: 'while', cond, body: { k: 'block', body: [stmt] }, until: true };
    }
    return stmt;
  }
  tryMultiAssign() {
    const save = this.p;
    const names = [];
    let sawComma = false;
    while (this.cur().t === 'id') {
      names.push(this.cur().v);
      this.p++;
      if (this.eatOp(',')) {
        sawComma = true;
        continue;
      }
      break;
    }
    if (sawComma && names.length >= 2 && this.isOp('=')) {
      this.p++;
      this.skipNl();
      const vals = [];
      do {
        vals.push(this.parseAssign());
      } while (this.eatOp(','));
      for (const n of names) this.locals.add(n);
      return { k: 'massign', names, vals };
    }
    this.p = save;
    return null;
  }
  parseExprStmt() {
    const ma = this.tryMultiAssign();
    if (ma) return ma;
    const t = this.cur();
    if (t.t === 'id' && !this.isLocal(t.v)) {
      const nx = this.peek(1);
      const nx2 = nx.t === 'op' && nx.v === '(' ? null : nx;
      if (nx2 && nx2.t !== 'nl' && nx2.t !== 'eof' && this.isCommandStart(t.v, nx2)) {
        if (COMMANDS.has(t.v) || !this.isAssignedLocal(t.v)) {
          return this.parseCallNoParen();
        }
      }
    }
    return this.parseExpr();
  }
  isAssignedLocal(name) {
    return this.locals.has(name);
  }
  isLocal(name) {
    return this.locals.has(name);
  }
  isCommandStart(name, nx) {
    if (nx.t === 'op' && ['=', '+=', '-=', '*=', '/=', '||=', '&&=', '.', '::', '?', ':', '=>', '..', '...', '&&', '||', ',', ')', ']', '}', ';', '==', '!=', '<', '>', '<=', '>=', '+', '-', '*', '/', '%', '**', '<<', '&.'].includes(nx.v)) return false;
    if (nx.t === 'id') return true;
    if (nx.t === 'num' || nx.t === 'str' || nx.t === 'sym' || nx.t === 'words') return true;
    if (nx.t === 'kw' && ['true', 'false', 'nil', 'not', 'self'].includes(nx.v)) return true;
    if (nx.t === 'var') return true;
    if (nx.t === 'op' && ['(', '[', '!', '-', '->', '*', '&', ':'].includes(nx.v)) return COMMANDS.has(name) || !this.locals.has(name) || true;
    return false;
  }
  parseCallNoParen() {
    const nameTok = this.cur();
    this.p++;
    const args = [];
    let block = null;
    if (this.cur().t !== 'nl' && !this.isKw('do') && !this.isOp(';') && this.cur().t !== 'eof' && !this.isKw('end') && !this.isKw('if') && !this.isKw('unless') && !this.isKw('while') && !this.isKw('until')) {
      do {
        args.push(this.parseArg());
      } while (this.eatOp(','));
    }
    if (this.isKw('do')) block = this.parseDoBlock();
    else if (this.isOp('{') && !this.noBraceBlock) block = this.parseBraceBlock();
    return { k: 'call', recv: null, name: nameTok.v, args, block };
  }
  parseArg() {
    if (this.isOp('&')) {
      this.p++;
      if (this.cur().t === 'sym') {
        const s = this.cur().v;
        this.p++;
        return { k: 'blockpass', sym: s };
      }
      return { k: 'blockpass', expr: this.parseExpr() };
    }
    if (this.cur().t === 'id' && this.peek().t === 'op' && this.peek().v === ':' && !this.locals.has(this.cur().v)) {
      const key = this.cur().v;
      this.p += 2;
      const t2 = this.cur();
      if (t2.t === 'nl' || (t2.t === 'op' && [',', ')', ']', '}'].includes(t2.v))) return { k: 'hash', pairs: [{ key: { k: 'sym', name: key }, val: this.locals.has(key) ? { k: 'var', name: key } : { k: 'call', recv: null, name: key, args: [], block: null } }], open: true };
      return { k: 'hash', pairs: [{ key: { k: 'sym', name: key }, val: this.parseAssign() }], open: true };
    }
    return this.parseAssign();
  }
  parseDef() {
    this.expectKw('def');
    const nameTok = this.cur();
    if (nameTok.t !== 'id' && nameTok.t !== 'kw') this.fail('nome del metodo atteso');
    let name = nameTok.v;
    this.p++;
    if (this.isOp('=') && this.peek().t === 'op' && this.peek().v === '(') {
      name += '=';
      this.p++;
    }
    const params = [];
    if (this.isOp('(')) {
      this.p++;
      while (!this.isOp(')')) {
        if (this.eatOp('*')) {
          params.push({ name: this.cur().t === 'id' ? this.cur().v : '__rest', rest: true });
          if (params[params.length - 1].name !== '__rest') this.p++;
        } else if (this.eatOp('&')) {
          params.push({ name: this.cur().v, blockParam: true });
          this.p++;
        } else {
          const pn = this.cur();
          if (pn.t !== 'id') this.fail('parametro non valido');
          this.p++;
          if (this.isOp(':') && this.peek().v !== ':') {
            this.p++;
            let kdef = null;
            if (!this.isOp(')') && !this.isOp(',') && !this.isOp('=') && this.cur().t !== 'nl') kdef = this.parseAssign();
            params.push({ name: pn.v, kw: true, def: kdef });
            if (this.eatOp('=')) params[params.length - 1].def = this.parseAssign();
          } else {
            let def = null;
            if (this.eatOp('=')) def = this.parseAssign();
            params.push({ name: pn.v, def });
          }
        }
        if (!this.eatOp(',')) break;
      }
      this.expectOp(')');
    } else if (this.cur().t === 'id') {
      do {
        const pn = this.cur();
        this.p++;
        if (this.isOp(':')) {
          this.p++;
          let def = null;
          if (this.cur().t !== 'nl' && this.cur().t !== 'eof' && !this.isOp(';')) def = this.parseAssign();
          params.push({ name: pn.v, kw: true, def });
        } else {
          let def = null;
          if (this.eatOp('=')) def = this.parseAssign();
          params.push({ name: pn.v, def });
        }
      } while (this.eatOp(','));
    }
    const savedLocals = this.locals;
    this.locals = new Set(params.filter((p) => !p.blockParam).map((p) => p.name));
    for (const p of params) this.locals.add(p.name);
    while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
    const body = this.parseProgram(['end']);
    this.expectKw('end');
    this.locals = savedLocals;
    return { k: 'def', name, params, body };
  }
  parseIf(unless) {
    this.p++;
    const cond = this.parseExpr();
    if (this.isKw('then')) this.p++;
    let thenBody;
    if (this.cur().t !== 'nl' && !this.isOp(';') && !this.isKw('then')) {
      thenBody = { k: 'block', body: [this.parseStatement()] };
    } else {
      thenBody = this.parseProgram(['elsif', 'else', 'end']);
    }
    if (thenBody.body.length === 1 && this.cur().t === 'nl') while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
    const branches = [];
    let elseBody = null;
    if (this.isKw('elsif')) {
      const sub = this.parseElsif();
      branches.push(...sub.branches);
      elseBody = sub.elseBody;
    } else if (this.eatKw('else')) {
      elseBody = this.parseProgram(['end']);
    }
    this.expectKw('end');
    void unless;
    if (unless) return { k: 'if', cond: { k: 'not', a: cond }, then: thenBody, else: elseBody ? { k: 'block', body: [{ k: 'if', cond: { k: 'lit', v: true }, then: elseBody, else: null }] } : null, branches };
    return { k: 'if', cond, then: thenBody, else: elseBody, branches };
  }
  parseElsif() {
    this.expectKw('elsif');
    const cond = this.parseExpr();
    if (this.isKw('then')) this.p++;
    const body = this.cur().t !== 'nl' && !this.isOp(';') ? { k: 'block', body: [this.parseStatement()] } : this.parseProgram(['elsif', 'else', 'end']);
    const branches = [{ cond, body }];
    let elseBody = null;
    if (this.isKw('elsif')) {
      const sub = this.parseElsif();
      branches.push(...sub.branches);
      elseBody = sub.elseBody;
    } else if (this.eatKw('else')) {
      elseBody = this.parseProgram(['end']);
    }
    return { branches, elseBody };
  }
  parseWhile(until) {
    this.p++;
    const cond = this.parseExpr();
    if (this.isKw('do')) this.p++;
    const body = this.parseProgram(['end']);
    this.expectKw('end');
    return { k: 'while', cond, body, until };
  }
  parseFor() {
    this.expectKw('for');
    const vars = [];
    do {
      const v = this.cur();
      if (v.t !== 'id') this.fail('variabile attesa dopo for');
      this.locals.add(v.v);
      vars.push(v.v);
      this.p++;
    } while (this.eatOp(','));
    this.expectKw('in');
    const iter = this.parseExpr();
    if (this.isKw('do')) this.p++;
    const body = this.parseProgram(['end']);
    this.expectKw('end');
    return { k: 'for', vars, iter, body };
  }
  parseCase() {
    this.expectKw('case');
    let subject = null;
    if (this.cur().t !== 'nl' && !this.isOp(';')) subject = this.parseExpr();
    while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
    const whens = [];
    while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
    while (this.eatKw('when')) {
      const conds = [];
      do {
        conds.push(this.parseExpr());
      } while (this.eatOp(','));
      if (this.isKw('then')) this.p++;
      const body = this.cur().t !== 'nl' && !this.isOp(';') ? { k: 'block', body: [this.parseStatement()] } : this.parseProgram(['when', 'else', 'end']);
      whens.push({ conds, body });
      while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
    }
    let elseBody = null;
    if (this.eatKw('else')) elseBody = this.parseProgram(['end']);
    this.expectKw('end');
    return { k: 'case', subject, whens, elseBody };
  }
  parseDoBlock() {
    this.expectKw('do');
    const params = this.parseBlockParams();
    const saved = this.locals;
    this.locals = new Set(saved);
    for (const p of params) if (p.name) this.locals.add(p.name);
    const body = this.parseProgram(['end']);
    this.expectKw('end');
    this.locals = saved;
    return { k: 'blocklit', params, body };
  }
  parseBraceBlock() {
    this.expectOp('{');
    const params = this.parseBlockParams();
    const saved = this.locals;
    this.locals = new Set(saved);
    for (const p of params) if (p.name) this.locals.add(p.name);
    const body = [];
    for (;;) {
      while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
      if (this.isOp('}')) break;
      body.push(this.parseStatement());
    }
    this.expectOp('}');
    this.locals = saved;
    return { k: 'blocklit', params, body: { k: 'block', body } };
  }
  parseBlockParams() {
    const params = [];
    if (this.eatOp('|')) {
      while (!this.isOp('|')) {
        if (this.eatOp('(')) {
          const names = [];
          while (!this.isOp(')')) {
            names.push(this.cur().v);
            this.p++;
            this.eatOp(',');
          }
          this.expectOp(')');
          params.push(`__tuple${params.length}`, names);
          params[params.length - 1] = { tuple: names };
          continue;
        }
        if (this.eatOp('*')) {
          params.push({ name: this.cur().v, rest: true });
          this.p++;
        } else {
          params.push({ name: this.cur().v });
          this.p++;
        }
        if (!this.eatOp(',')) break;
      }
      this.expectOp('|');
    }
    return params;
  }
  parseExpr() {
    return this.parseAssign();
  }
  parseAssign() {
    const left = this.parseTernary();
    if (left.k === 'var' || left.k === 'index' || left.k === 'attr' || left.k === 'call0') {
      const t = this.cur();
      if (t.t === 'op' && ['=', '+=', '-=', '*=', '/=', '%=', '||=', '&&=', '<<=', '**='].includes(t.v)) {
        this.p++;
        const right = this.parseAssign();
        if (left.k === 'var') {
          this.locals.add(left.name);
          return { k: 'assign', name: left.name, op: t.v, e: right };
        }
        if (left.k === 'call0') {
          this.locals.add(left.name);
          return { k: 'assign', name: left.name, op: t.v, e: right };
        }
        if (left.k === 'index') return { k: 'indexSet', obj: left.obj, idx: left.idx, op: t.v, e: right };
        this.fail('assegnazione non valida');
      }
    }
    return left;
  }
  parseTernary() {
    const cond = this.parseRange();
    if (this.eatOp('?')) {
      const a = this.parseAssign();
      this.expectOp(':');
      const b = this.parseAssign();
      return { k: 'if', cond, then: { k: 'block', body: [{ k: 'expr', e: a }] }, else: { k: 'block', body: [{ k: 'expr', e: b }] }, branches: [] };
    }
    return cond;
  }
  parseRange() {
    let left = this.parseOr();
    while (this.isOp('..') || this.isOp('...')) {
      const excl = this.cur().v === '...';
      this.p++;
      const right = this.parseOr();
      left = { k: 'range', lo: left, hi: right, excl };
    }
    return left;
  }
  parseOr() {
    let left = this.parseAnd();
    for (;;) {
      if (this.isOp('||') || this.isKw('or')) {
        this.p++;
        this.skipNl();
        left = { k: 'or', a: left, b: this.parseAnd() };
      } else return left;
    }
  }
  parseAnd() {
    let left = this.parseNot();
    for (;;) {
      if (this.isOp('&&') || this.isKw('and')) {
        this.p++;
        this.skipNl();
        left = { k: 'and', a: left, b: this.parseNot() };
      } else return left;
    }
  }
  parseNot() {
    if (this.isKw('not')) {
      this.p++;
      return { k: 'not', a: this.parseNot() };
    }
    return this.parseEquality();
  }
  parseEquality() {
    let left = this.parseCompare();
    for (;;) {
      if (this.isOp('==') || this.isOp('!=') || this.isOp('===')) {
        const op = this.cur().v;
        this.p++;
        left = { k: 'bin', op, a: left, b: this.parseCompare() };
      } else return left;
    }
  }
  parseCompare() {
    let left = this.parseBitOr();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && ['<', '>', '<=', '>=', '<=>'].includes(t.v)) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseBitOr() };
      } else return left;
    }
  }
  parseBitOr() {
    let left = this.parseShift();
    while (this.isOp('|') || this.isOp('^')) {
      const op = this.cur().v;
      this.p++;
      left = { k: 'bin', op, a: left, b: this.parseShift() };
    }
    return left;
  }
  parseShift() {
    let left = this.parseAdd();
    while (this.isOp('<<') || this.isOp('>>')) {
      const op = this.cur().v;
      this.p++;
      left = { k: 'bin', op, a: left, b: this.parseAdd() };
    }
    return left;
  }
  parseAdd() {
    let left = this.parseMul();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.cur().v;
      this.p++;
      this.skipNl();
      left = { k: 'bin', op, a: left, b: this.parseMul() };
    }
    return left;
  }
  parseMul() {
    let left = this.parseUnary();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && ['*', '/', '%'].includes(t.v)) {
        this.p++;
        this.skipNl();
        left = { k: 'bin', op: t.v, a: left, b: this.parseUnary() };
      } else return left;
    }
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
    if (this.isOp('!')) {
      this.p++;
      return { k: 'not', a: this.parseUnary() };
    }
    if (this.isOp('~')) {
      this.p++;
      return this.parseUnary();
    }
    if (this.isOp('*')) {
      this.p++;
      return this.parseUnary();
    }
    if (this.isOp('&')) {
      this.p++;
      return this.parseUnary();
    }
    return this.parsePower();
  }
  parsePower() {
    const base = this.parsePostfix(this.parsePrimary());
    if (this.isOp('**')) {
      this.p++;
      return { k: 'bin', op: '**', a: base, b: this.parseUnary() };
    }
    return base;
  }
  parsePostfix(expr) {
    for (;;) {
      if (this.isOp('.') || this.isOp('&.') || this.isOp('::')) {
        while (this.peek().t === 'nl') {
          this.p++;
        }
        this.p++;
        const nameTok = this.cur();
        if (nameTok.t !== 'id' && nameTok.t !== 'kw') this.fail('nome di metodo atteso dopo il punto');
        let name = nameTok.v;
        this.p++;
        if (!(nameTok.t === 'kw' && (name === 'class' || name === 'then' || name === 'if'))) {
        }
        if (this.isOp('(')) {
            this.p++;
            const args = [];
            this.skipNl();
            while (!this.isOp(')')) {
              args.push(this.parseArg());
              this.skipNl();
              if (!this.eatOp(',')) break;
              this.skipNl();
            }
            this.expectOp(')');
            const block = this.curBlock();
            expr = { k: 'call', recv: expr, name, args, block };
            continue;
        }
        const block = this.curBlock();
        expr = { k: 'call', recv: expr, name, args: [], block };
        continue;
      }
      if (this.isOp('[') && !this.atNlAfterOp()) {
        this.p++;
        this.parenDepthPush?.();
        const idx = [];
        this.skipNl();
        while (!this.isOp(']')) {
          idx.push(this.parseArg());
          this.skipNl();
          if (!this.eatOp(',')) break;
          this.skipNl();
        }
        this.expectOp(']');
        expr = { k: 'index', obj: expr, idx: idx.length === 1 ? idx[0] : { k: 'array', items: idx } };
        continue;
      }
      return expr;
    }
  }
  atNlAfterOp() {
    return false;
  }
  curBlock() {
    const save = this.p;
    while (this.cur().t === 'nl') this.p++;
    if (this.isKw('do')) return this.parseDoBlock();
    if (this.isOp('{') && !this.noBraceBlock) return this.parseBraceBlock();
    this.p = save;
    return null;
  }
  parsePrimary() {
    const t = this.cur();
    if (t.t === 'num') {
      this.p++;
      return { k: 'lit', v: t.v };
    }
    if (t.t === 'str') {
      this.p++;
      if (t.quote === '`') return { k: 'lit', v: t.v.map((p) => (typeof p === 'string' ? p : '')).join('') };
      if (t.v.length === 1 && typeof t.v[0] === 'string') return { k: 'lit', v: t.v[0] };
      const parts = t.v.map((p) => {
        if (typeof p === 'string') return { k: 'lit', v: p };
        const sub = new Parser(p.expr, this.locals);
        const e = sub.parseAssign();
        if (sub.cur().t !== 'eof') sub.fail('interpolazione non valida');
        return { k: 'str', e };
      });
      return { k: 'dstr', parts };
    }
    if (t.t === 'sym') {
      this.p++;
      return { k: 'sym', name: t.v };
    }
    if (t.t === 'words') {
      this.p++;
      return { k: 'array', items: t.v.map((w) => (t.sym ? { k: 'sym', name: w } : { k: 'lit', v: w })) };
    }
    if (t.t === 'var') {
      this.p++;
      return { k: 'var', name: t.v };
    }
    if (t.t === 'kw') {
      if (t.v === 'true' || t.v === 'false' || t.v === 'nil') {
        this.p++;
        return { k: 'lit', v: t.v === 'true' ? true : t.v === 'false' ? false : null };
      }
      if (t.v === 'self') {
        this.p++;
        return { k: 'lit', v: null };
      }
      if (t.v === 'not') {
        this.p++;
        return { k: 'not', a: this.parseUnary() };
      }
      if (t.v === 'if' || t.v === 'unless') {
        const st = this.parseIfExpr(t.v === 'unless');
        return st;
      }
      if (t.v === 'case') return this.parseCase();
      if (t.v === 'begin') return this.parseStatement();
      this.fail(`espressione non valida vicino a ${this.desc()}`);
    }
    if (t.t === 'op') {
      if (t.v === '(') {
        this.p++;
        this.skipNl();
        if (this.eatOp(')')) return { k: 'lit', v: null };
        const e = this.parseExpr();
        this.skipNl();
        this.expectOp(')');
        return e;
      }
      if (t.v === '[') {
        this.p++;
        const items = [];
        this.skipNl();
        while (!this.isOp(']')) {
          items.push(this.parseArg());
          this.skipNl();
          if (!this.eatOp(',')) break;
          this.skipNl();
        }
        this.expectOp(']');
        return { k: 'array', items };
      }
      if (t.v === '{') {
        this.p++;
        const pairs = [];
        this.skipNl();
        while (!this.isOp('}')) {
          let key;
          const kt = this.cur();
          if (kt.t === 'id' && this.peek().t === 'op' && this.peek().v === ':' && this.peek(2).v !== ':') {
            key = { k: 'lit', v: new Symbol(kt.v) };
            this.p += 2;
          } else {
            key = this.parseAssign();
            if (this.eatOp('=>')) {
              if (key.k === 'call0' && !this.locals.has(key.name) && key.args.length === 0) key = { k: 'call', recv: null, name: key.name, args: [], block: null };
            } else {
              this.expectOp('=>');
            }
          }
          const val = this.parseAssign();
          pairs.push({ key, val });
          this.skipNl();
          if (!this.eatOp(',')) break;
          this.skipNl();
        }
        this.expectOp('}');
        return { k: 'hash', pairs };
      }
      if (t.v === '->') {
        this.p++;
        const params = [];
        if (this.eatOp('(')) {
          while (!this.isOp(')')) {
            params.push({ name: this.cur().v });
            this.p++;
            if (!this.eatOp(',')) break;
          }
          this.expectOp(')');
        } else if (this.cur().t === 'id') {
          params.push({ name: this.cur().v });
          this.p++;
        }
        let body;
        if (this.isOp('{')) {
          const blk = this.parseBraceBlock();
          body = blk.body;
        } else {
          this.expectKw('do');
          body = this.parseProgram(['end']);
          this.expectKw('end');
        }
        return { k: 'lambda', params, body };
      }
      if (t.v === '!' || t.v === '~') {
        this.p++;
        return { k: 'not', a: this.parseUnary() };
      }
    }
    if (t.t === 'id') {
      this.p++;
      const name = t.v;
      if (this.isOp('(') && this.cur().gap && name !== 'if' && name !== 'unless' && name !== 'while' && name !== 'until' && !this.isLocal(name)) {
        const args = [this.parseArg()];
        while (this.eatOp(',')) {
          this.skipNl();
          args.push(this.parseArg());
        }
        const block = this.curBlock();
        return { k: 'call', recv: null, name, args, block };
      }
      if (this.isOp('(')) {
        this.p++;
        const args = [];
        this.skipNl();
        const savedNoBrace = this.noBraceBlock;
        while (!this.isOp(')')) {
          args.push(this.parseArg());
          this.skipNl();
          if (!this.eatOp(',')) break;
          this.skipNl();
        }
        this.noBraceBlock = savedNoBrace;
        this.expectOp(')');
        const block = this.curBlock();
        return { k: 'call', recv: null, name, args, block };
      }
      const nx = this.cur();
      if (nx.t === 'op' && ['=', '+=', '-=', '*=', '/=', '%=', '||=', '&&=', '<<=', '**='].includes(nx.v)) return { k: 'call0', name };
      if (nx.t === 'op' && (nx.v === '.' || nx.v === '&.') && !this.isLocal(name)) return { k: 'call0', name };
      if (this.isLocal(name)) return { k: 'call0', name };
      const block = this.curBlock();
      return { k: 'call', recv: null, name, args: [], block };
    }
    this.fail(`espressione non valida vicino a ${this.desc()}`);
    return null;
  }
  isLooksLikeSpaceCall() {
    return false;
  }
  parseIfExpr(unless) {
    return this.parseIf(unless);
  }
}

export async function runRuby(code, io) {
  const src = String(code == null ? '' : code).replace(/\r\n?/g, '\n');
  let ast;
  try {
    ast = new Parser(src).parseProgram();
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
  const rt = createRuntime(io, { stdin: io.stdin, syncInput: true });
  const root = new Env(null);
  const methods = new Map();
  const out = (s) => rt.write(String(s) + '\n');
  const fail = (msg) => {
    throw new LangError(msg, 'run', 0);
  };
  const num = (v) => {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') {
      const n = Number(v.trim());
      return v.trim() === '' || Number.isNaN(n) ? 0 : n;
    }
    if (v === null || v === undefined) return 0;
    fail(`impossibile convertire ${inspect(v)} in numero`);
    return 0;
  };
  const eq = (a, b) => {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    if (typeof a === 'string' && typeof b === 'string') return a === b;
    return inspect(a) === inspect(b) && typeof a === typeof b;
  };
  const cmp = (a, b) => {
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    const x = num(a);
    const y = num(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const isTruthy = truthy;

  const runBlock = (node, env) => {
    let last = null;
    for (const st of node.body) last = runStmt(st, env);
    return last;
  };
  const bindParams = (env, params, args, block) => {
    let ai = 0;
    if (args.length === 1 && Array.isArray(args[0]) && params.filter((p) => p && !p.rest && !p.blockParam && !p.kw && !p.tuple).length > 1) args = args[0];
    let kwargs = null;
    if (params.some((p) => p && p.kw) && args.length && args[args.length - 1] instanceof Map) kwargs = args.pop();
    for (const p of params) {
      if (p && p.kw) {
        if (kwargs && kwargs.has(new Symbol(p.name))) env.define(p.name, kwargs.get(new Symbol(p.name)));
        else if (kwargs && kwargs.has(p.name)) env.define(p.name, kwargs.get(p.name));
        else env.define(p.name, p.def ? evalNode(p.def, env) : null);
        continue;
      }
      if (typeof p === 'string') continue;
      if (p.tuple) {
        const v = args[ai++];
        const arr = Array.isArray(v) ? v : [v];
        p.tuple.forEach((n, i) => env.define(n, arr[i] ?? null));
        continue;
      }
      if (p.rest) {
        env.define(p.name, args.slice(ai));
        ai = args.length;
        continue;
      }
      if (p.blockParam) {
        env.define(p.name, block || null);
        continue;
      }
      let v = ai < args.length ? args[ai++] : undefined;
      if (v === undefined) v = p.def ? evalNode(p.def, env) : null;
      env.define(p.name, v);
    }
  };
  const callProc = (proc, args, block) => {
    if (proc && proc.call) return proc.call(args);
    const env = new Env(proc.env);
    bindParams(env, proc.params, args, block);
    try {
      return runBlock(proc.body, env);
    } catch (e) {
      if (e instanceof ReturnErr) return e.v;
      if (e instanceof NextErr) return null;
      throw e;
    }
  };
  const makeProc = (bl, env) => new ProcVal(bl.params, bl.body, env);

  const invoke = (recv, name, argNodes, blk, env) => {
    const args = [];
    let block = blk ? makeProc(blk, env) : null;
    for (const a of argNodes) {
      if (a.k === 'blockpass') {
        if (a.sym) {
          const sym = a.sym;
          block = new ProcVal([], null, env);
          block.call = (callArgs) => callMethod(callArgs[0], sym, [], null, env);
          continue;
        }
        const p = evalNode(a.expr, env);
        if (p instanceof Symbol) {
          block = new ProcVal([], null, env);
          block.call = (callArgs) => callMethod(callArgs[0], p.name, [], null, env);
          continue;
        }
        if (!(p instanceof ProcVal)) fail('blocco non valido');
        block = p;
        continue;
      }
      args.push(evalNode(a, env));
    }
    if (recv) return callMethod(evalNode(recv, env), name, args, block, env);
    if (methods.has(name)) {
      const m = methods.get(name);
      const menv = new Env(root);
      bindParams(menv, m.params, args, block);
      try {
        return runBlock(m.body, menv);
      } catch (e) {
        if (e instanceof ReturnErr) return e.v;
        throw e;
      }
    }
    return callBuiltin(name, args, block, env);
  };

  const callProcVal = (p, args) => {
    if (p && p.call) return p.call(args);
    return callProc(p, args, null);
  };

  const enumToArray = (v) => {
    if (Array.isArray(v)) return v;
    if (v instanceof RangeVal) return v.toArray();
    if (v instanceof Map) return [...v.entries()].map(([k, x]) => [k, x]);
    fail(`oggetto non iterabile: ${inspect(v)}`);
    return [];
  };

  const eachItem = (v, fn) => {
    if (Array.isArray(v)) v.forEach((x, i) => fn(x, i));
    else if (v instanceof RangeVal) v.toArray().forEach((x, i) => fn(x, i));
    else if (v instanceof Map) [...v.entries()].forEach(([k, x], i) => fn([k, x], i, k, x));
    else if (typeof v === 'number') {
      for (let i = 0; i < v; i++) fn(i, i);
    } else fail(`oggetto non iterabile: ${inspect(v)}`);
  };

  const callMethod = (recv, name, args, block, env) => {
    if (recv === null || recv === undefined) {
      if (name === 'nil?') return true;
      if (name === 'to_s' || name === 'inspect') return '';
      if (name === 'to_i') return 0;
      if (name === 'to_f') return 0;
      if (name === 'to_a') return [];
      if (name === 'empty?') return true;
      if (name === 'nil?') return true;
      if (name === '!') return true;
      fail(`metodo sconosciuto su nil: ${name}`);
    }
    if (name === 'class') return recv instanceof Symbol ? 'Symbol' : Array.isArray(recv) ? 'Array' : recv instanceof Map ? 'Hash' : typeof recv === 'number' ? (Number.isInteger(recv) ? 'Integer' : 'Float') : typeof recv === 'string' ? 'String' : typeof recv === 'boolean' ? 'TrueClass' : 'Object';
    if (name === 'nil?') return false;
    if (name === 'to_s') return toS(recv);
    if (name === 'inspect' || name === 'to_str' && false) return inspect(recv);
    if (name === 'frozen?') return false;
    if (name === 'dup' || name === 'clone') return Array.isArray(recv) ? recv.slice() : recv instanceof Map ? new Map(recv) : recv;
    if (name === 'tap' && block) {
      callProc(block, [recv], null);
      return recv;
    }
    if (name === 'then' || name === 'yield_self') return block ? callProc(block, [recv], null) : recv;
    if (typeof recv === 'number' && args.length === 1 && ['+', '-', '*', '/', '%', '**', '<', '>', '<=', '>=', '==', '!=', '<=>'].includes(name)) return applyOp(name, recv, args[0]);
    if (typeof recv === 'number') return numberMethod(recv, name, args, block);
    if (typeof recv === 'string') return stringMethod(recv, name, args, block);
    if (typeof recv === 'boolean') {
      if (name === '!') return !recv;
      if (name === '&') return recv && isTruthy(args[0]) ? args[0] : false;
      if (name === '|') return recv ? recv : args[0];
      fail(`metodo sconosciuto: ${name}`);
    }
    if (recv instanceof Symbol) {
      if (name === 'to_sym') return recv;
      if (name === 'to_proc' && block) return recv;
      if (name === '==') return args[0] instanceof Symbol && args[0].name === recv.name;
      fail(`metodo sconosciuto: Symbol#${name}`);
    }
    if (recv instanceof ErrVal) {
      if (name === 'message' || name === 'to_s' || name === 'full_message') return recv.message;
      if (name === 'inspect') return '#<RuntimeError: ' + recv.message + '>';
      fail('metodo sconosciuto: ' + name);
    }
    if (recv instanceof RangeVal) return rangeMethod(recv, name, args, block);
    if (recv instanceof ProcVal) {
      if (name === 'call' || name === '[]' || name === 'yield') return callProc(recv, args, block);
      if (name === 'arity') return recv.params.length;
      if (name === 'to_proc') return recv;
      fail(`metodo sconosciuto: Proc#${name}`);
    }
    if (Array.isArray(recv)) return arrayMethod(recv, name, args, block, env);
    if (recv instanceof Map) return hashMethod(recv, name, args, block, env);
    fail(`metodo sconosciuto: ${name}`);
    return null;
  };

  const numberMethod = (recv, name, args, block) => {
    switch (name) {
      case 'times':
        if (block) for (let i = 0; i < recv; i++) callProc(block, [i], null);
        return recv;
      case 'upto':
        if (block) for (let i = recv; i <= num(args[0]); i++) callProc(block, [i], null);
        return recv;
      case 'downto':
        if (block) for (let i = recv; i >= num(args[0]); i--) callProc(block, [i], null);
        return recv;
      case 'step': {
        const lim = num(args[0]);
        const st = args[1] !== undefined ? num(args[1]) : 1;
        if (block) {
          if (st === 0) fail('step zero non valido');
          for (let i = recv; st > 0 ? i <= lim : i >= lim; i += st) callProc(block, [i], null);
        }
        return recv;
      }
      case 'even?':
        return Math.trunc(recv) % 2 === 0;
      case 'odd?':
        return Math.abs(Math.trunc(recv) % 2) === 1;
      case 'zero?':
        return recv === 0;
      case 'positive?':
        return recv > 0;
      case 'negative?':
        return recv < 0;
      case 'abs':
        return Math.abs(recv);
      case 'round': {
        const d = args.length ? num(args[0]) : 0;
        const f = 10 ** d;
        return Math.round((recv + Number.EPSILON) * f) / f;
      }
      case 'floor':
        return args.length ? Math.floor(recv * 10 ** num(args[0])) / 10 ** num(args[0]) : Math.floor(recv);
      case 'ceil':
        return args.length ? Math.ceil(recv * 10 ** num(args[0])) / 10 ** num(args[0]) : Math.ceil(recv);
      case 'to_i':
        return Math.trunc(recv);
      case 'to_f':
        return recv;
      case 'to_s': {
        const base = args.length ? num(args[0]) : 10;
        return base === 10 ? String(recv) : Math.trunc(recv).toString(base);
      }
      case 'succ':
      case 'next':
        return recv + 1;
      case 'pred':
        return recv - 1;
      case 'divmod': {
        const d = num(args[0]);
        return [Math.floor(recv / d), recv - Math.floor(recv / d) * d];
      }
      case 'gcd':
        return gcd(Math.trunc(recv), Math.trunc(num(args[0])));
      case 'chr':
        return String.fromCharCode(recv);
      case 'digits':
        return String(Math.abs(Math.trunc(recv))).split('').reverse().map(Number);
      case 'clamp':
        return Math.min(Math.max(recv, num(args[0])), num(args[1]));
      default:
        fail(`metodo sconosciuto: ${recv}.${name}`);
    }
    return null;
  };
  const gcd = (a, b) => {
    a = Math.abs(a);
    b = Math.abs(b);
    while (b) {
      [a, b] = [b, a % b];
    }
    return a;
  };

  const stringMethod = (recv, name, args, block) => {
    switch (name) {
      case 'length':
      case 'size':
        return recv.length;
      case 'upcase':
        return recv.toUpperCase();
      case 'downcase':
        return recv.toLowerCase();
      case 'capitalize':
        return recv.charAt(0).toUpperCase() + recv.slice(1).toLowerCase();
      case 'swapcase':
        return recv.replace(/[a-zA-Z]/g, (c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()));
      case 'reverse':
        return Array.from(recv).reverse().join('');
      case 'strip':
        return recv.trim();
      case 'lstrip':
        return recv.trimStart();
      case 'rstrip':
        return recv.trimEnd();
      case 'chomp':
        return recv.replace(args.length ? new RegExp(args[0] + '$') : /\r?\n$/, '');
      case 'chop':
        return recv.slice(0, -1);
      case 'chars':
        return Array.from(recv);
      case 'bytes':
        return Array.from(recv).map((c) => c.charCodeAt(0));
      case 'lines':
        return recv.split(/(?<=\n)/);
      case 'empty?':
        return recv.length === 0;
      case 'include?':
        return recv.includes(toS(args[0]));
      case 'start_with?':
        return args.some((a) => recv.startsWith(toS(a)));
      case 'end_with?':
        return args.some((a) => recv.endsWith(toS(a)));
      case 'index':
        return recv.indexOf(toS(args[0]));
      case 'rindex':
        return recv.lastIndexOf(toS(args[0]));
      case 'count':
        return recv.split(toS(args[0])).length - 1;
      case 'to_i':
        return parseInt(recv.trim(), args.length ? num(args[0]) : 10) || 0;
      case 'to_f':
        return parseFloat(recv) || 0;
      case 'to_sym':
      case 'intern':
        return new Symbol(recv);
      case 'to_s':
      case 'to_str':
        return recv;
      case 'split':
        return args.length === 0 ? recv.trim().split(/\s+/) : recv.split(toS(args[0]));
      case 'sub':
        return args[1] !== undefined && args[0] instanceof RegExp ? recv.replace(args[0], toS(args[1])) : recv.replace(toS(args[0]), toS(args[1]));
      case 'gsub':
        return args[1] !== undefined && args[0] instanceof RegExp ? recv.replace(args[0], toS(args[1])) : recv.split(toS(args[0])).join(toS(args[1]));
      case 'tr': {
        const from = toS(args[0]);
        const to = toS(args[1]);
        return Array.from(recv).map((c) => {
          const i = from.indexOf(c);
          return i < 0 ? c : to[Math.min(i, to.length - 1)];
        }).join('');
      }
      case 'delete':
        return Array.from(recv).filter((c) => !toS(args[0]).includes(c)).join('');
      case 'ljust':
        return recv.padEnd(num(args[0]), args[1] !== undefined ? toS(args[1]) : ' ');
      case 'rjust':
        return recv.padStart(num(args[0]), args[1] !== undefined ? toS(args[1]) : ' ');
      case 'center': {
        const w = num(args[0]);
        const pad = args[1] !== undefined ? toS(args[1]) : ' ';
        if (recv.length >= w) return recv;
        const total = w - recv.length;
        const left = Math.floor(total / 2);
        return pad.repeat(Math.ceil(left / pad.length)).slice(0, left) + recv + pad.repeat(Math.ceil((total - left) / pad.length)).slice(0, total - left);
      }
      case 'squeeze':
        return recv.replace(/(.)\1+/g, '$1');
      case 'each_char':
        if (block) Array.from(recv).forEach((c) => callProc(block, [c], null));
        return recv;
      case '%':
        return rubyFormat(recv, Array.isArray(args[0]) ? args[0] : [args[0]]);
      case 'format':
      case 'sprintf':
        return rubyFormat(recv, args);
      case '+':
        return recv + toS(args[0]);
      case '*':
        return recv.repeat(num(args[0]));
      case '<<':
      case 'concat':
        return recv + toS(args[0]);
      case '+@':
        return recv;
      case '=~':
        return recv.indexOf(toS(args[0]));
      case 'ord':
        return recv.charCodeAt(0);
      case 'succ':
      case 'next':
        return recv + '!';
      case 'scan': {
        const re = new RegExp(toS(args[0]), 'g');
        return recv.match(re) || [];
      }
      case 'unicode_normalize':
      case 'force_encoding':
        return recv;
      case 'hash':
      case 'object_id':
        return recv.length;
      default:
        fail(`metodo sconosciuto: String#${name}`);
    }
    return null;
  };

  const arrIndex = (recv, i) => (i < 0 ? recv.length + i : i);

  const rangeMethod = (recv, name, args, block) => {
    switch (name) {
      case 'each':
        if (block) recv.toArray().forEach((x) => callProc(block, [x], null));
        return recv;
      case 'to_a':
      case 'entries':
        return recv.toArray();
      case 'include?':
      case 'cover?':
      case 'member?':
        return cmp(args[0], recv.lo) >= 0 && (recv.excl ? cmp(args[0], recv.hi) < 0 : cmp(args[0], recv.hi) <= 0) && typeof args[0] === typeof recv.lo;
      case 'size':
      case 'count':
        return recv.toArray().length;
      case 'first':
        return recv.toArray().slice(0, args.length ? num(args[0]) : 1)[args.length ? undefined : 0] ?? (args.length ? recv.toArray().slice(0, num(args[0])) : recv.lo);
      case 'last':
        return args.length ? recv.toArray().slice(-num(args[0])) : recv.hi;
      case 'min':
        return recv.lo;
      case 'max':
        return recv.excl ? null : recv.hi;
      case 'step': {
        const st = args.length ? num(args[0]) : 1;
        const arr = [];
        const all = recv.toArray();
        for (let i = 0; i < all.length; i += st) arr.push(all[i]);
        if (block) arr.forEach((x) => callProc(block, [x], null));
        return block ? recv : arr;
      }
      default:
        return arrayMethod(recv.toArray(), name, args, block);
    }
  };

  const arrayMethod = (recv, name, args, block, env) => {
    const arr = recv;
    switch (name) {
      case 'length':
      case 'size':
      case 'count':
        if (name === 'count' && args.length) return arr.filter((x) => eq(x, args[0])).length;
        if (name === 'count' && block) return arr.filter((x) => truthy(callProc(block, [x], null))).length;
        return arr.length;
      case 'empty?':
        return arr.length === 0;
      case 'push':
      case 'append':
        arr.push(...args);
        return arr;
      case '<<':
        arr.push(args[0]);
        return arr;
      case 'pop':
        return args.length ? arr.splice(-num(args[0])) : arr.pop() ?? null;
      case 'shift':
        return args.length ? arr.splice(0, num(args[0])) : arr.shift() ?? null;
      case 'unshift':
      case 'prepend':
        arr.unshift(...args);
        return arr;
      case 'first':
        return args.length ? arr.slice(0, num(args[0])) : arr[0] ?? null;
      case 'last':
        return args.length ? arr.slice(-num(args[0])) : arr[arr.length - 1] ?? null;
      case 'reverse':
        return arr.slice().reverse();
      case 'reverse!':
        arr.reverse();
        return arr;
      case 'sort':
        return arr.slice().sort(block ? (a, b) => num(callProc(block, [a, b], null)) : (a, b) => cmp(a, b));
      case 'sort!':
        arr.sort(block ? (a, b) => num(callProc(block, [a, b], null)) : (a, b) => cmp(a, b));
        return arr;
      case 'sort_by':
        return arr.map((x, i) => [callProc(block, [x], null), i, x]).sort((p, q) => cmp(p[0], q[0]) || p[1] - q[1]).map((p) => p[2]);
      case 'min_by':
        return arr.length ? arr.map((x, i) => [callProc(block, [x], null), i, x]).sort((p, q) => cmp(p[0], q[0]) || p[1] - q[1])[0][2] : null;
      case 'max_by':
        return arr.length ? arr.map((x, i) => [callProc(block, [x], null), i, x]).sort((p, q) => cmp(q[0], p[0]) || p[1] - q[1])[0][2] : null;
      case 'min':
        if (block) return arr.slice().sort((a, b) => num(callProc(block, [a, b], null)))[0] ?? null;
        return args.length ? arr.slice().sort((a, b) => cmp(a, b)).slice(0, num(args[0])) : arr.reduce((m, x) => (m === undefined || cmp(x, m) < 0 ? x : m), undefined);
      case 'max':
        if (block) return arr.slice().sort((a, b) => -num(callProc(block, [a, b], null)))[0] ?? null;
        return args.length ? arr.slice().sort((a, b) => cmp(b, a)).slice(0, num(args[0])) : arr.reduce((m, x) => (m === undefined || cmp(x, m) > 0 ? x : m), undefined);
      case 'minmax':
        return [callMethod(arr, 'min', [], null, env), callMethod(arr, 'max', [], null, env)];
      case 'sum':
        if (block) return arr.reduce((s, x) => s + num(callProc(block, [x], null)), num(args[0] ?? 0));
        let total = num(args[0] ?? 0);
        for (const x of arr) {
          if (Array.isArray(x)) total += num(callMethod(x, 'sum', [], null, env));
          else total += num(x);
        }
        return total;
      case 'join':
        return arr.map((x) => (Array.isArray(x) ? callMethod(x, 'join', args, null, env) : toS(x))).join(args.length ? toS(args[0]) : '');
      case 'include?':
        return arr.some((x) => eq(x, args[0]));
      case 'index':
        return block ? arr.findIndex((x) => truthy(callProc(block, [x], null))) : arr.findIndex((x) => eq(x, args[0]));
      case 'rindex':
        for (let i = arr.length - 1; i >= 0; i--) if (eq(arr[i], args[0])) return i;
        return -1;
      case 'delete':
        const before = arr.length;
        for (let i = arr.length - 1; i >= 0; i--) if (eq(arr[i], args[0])) arr.splice(i, 1);
        return before === arr.length ? null : args[0];
      case 'delete_at':
        return arr.splice(arrIndex(arr, num(args[0])), 1)[0] ?? null;
      case 'delete_if':
      case 'reject!':
        for (let i = arr.length - 1; i >= 0; i--) if (truthy(callProc(block, [arr[i]], null))) arr.splice(i, 1);
        return arr;
      case 'select!':
      case 'keep_if':
        for (let i = arr.length - 1; i >= 0; i--) if (!truthy(callProc(block, [arr[i]], null))) arr.splice(i, 1);
        return arr;
      case 'each':
        for (let i = 0; i < arr.length; i++) {
          try {
            callProc(block, [arr[i]], null);
          } catch (e) {
            if (e instanceof BreakErr) break;
            throw e;
          }
        }
        return arr;
      case 'each_index':
        for (let i = 0; i < arr.length; i++) callProc(block, [i], null);
        return arr;
      case 'each_with_index':
        if (!block) return arr.map((x, i) => [x, i]);
        for (let i = 0; i < arr.length; i++) {
          try {
            callProc(block, [arr[i], i], null);
          } catch (e) {
            if (e instanceof BreakErr) break;
            throw e;
          }
        }
        return arr;
      case 'each_with_object': {
        let memo = args[0];
        for (const x of arr) {
          try {
            callProc(block, [x, memo], null);
          } catch (e) {
            if (e instanceof BreakErr) return e.v ?? memo;
            throw e;
          }
        }
        return memo;
      }
      case 'map':
      case 'collect':
        return arr.map((x) => callProc(block, [x], null));
      case 'map!':
        arr.forEach((x, i) => {
          arr[i] = callProc(block, [x], null);
        });
        return arr;
      case 'flat_map':
      case 'collect_concat':
        return arr.flatMap((x) => {
          const r = callProc(block, [x], null);
          return Array.isArray(r) ? r : [r];
        });
      case 'select':
      case 'filter':
      case 'find_all':
        return arr.filter((x) => truthy(callProc(block, [x], null)));
      case 'reject':
        return arr.filter((x) => !truthy(callProc(block, [x], null)));
      case 'find':
      case 'detect': {
        for (let i = 0; i < arr.length; i++) if (truthy(callProc(block, [arr[i]], null))) return arr[i];
        return args[0] !== undefined ? callProc(args[0], [], null) : null;
      }
      case 'find_index':
        for (let i = 0; i < arr.length; i++) if (truthy(callProc(block, [arr[i]], null))) return i;
        return null;
      case 'any?':
        return block ? arr.some((x) => truthy(callProc(block, [x], null))) : arr.some((x) => truthy(x));
      case 'all?':
        return block ? arr.every((x) => truthy(callProc(block, [x], null))) : arr.every((x) => truthy(x));
      case 'none?':
        return block ? !arr.some((x) => truthy(callProc(block, [x], null))) : !arr.some((x) => truthy(x));
      case 'one?':
        return arr.filter((x) => (block ? truthy(callProc(block, [x], null)) : truthy(x))).length === 1;
      case 'reduce':
      case 'inject': {
        let acc;
        let start = 0;
        let op = null;
        if (args.length === 0 && !block) fail('reduce richiede un blocco o un operatore');
        if (args.length >= 1 && args[0] instanceof Symbol) {
          op = args[0].name;
          acc = arr[0];
          start = 1;
        } else if (args.length >= 2) {
          acc = args[0];
          op = args[1] instanceof Symbol ? args[1].name : null;
        } else if (args.length === 1) {
          acc = args[0];
        } else {
          acc = arr[0];
          start = 1;
        }
        for (let i = start; i < arr.length; i++) {
          if (op) acc = callMethod(acc, op, [arr[i]], null, env);
          else acc = callProc(block, [acc, arr[i]], null);
        }
        return acc ?? null;
      }
      case 'uniq':
        return arr.filter((x, i) => arr.findIndex((y) => eq(y, x)) === i);
      case 'uniq!':
        return arr;
      case 'compact':
        return arr.filter((x) => x !== null && x !== undefined);
      case 'compact!':
        return arr;
      case 'flatten': {
        const depth = args.length ? num(args[0]) : Infinity;
        const flat = (a, d) => a.reduce((o, x) => (Array.isArray(x) && d > 0 ? o.concat(flat(x, d - 1)) : o.concat([x])), []);
        return flat(arr, depth);
      }
      case 'zip':
        return arr.map((x, i) => [x, ...args.map((a) => enumToArray(a)[i] ?? null)]);
      case 'take':
        return arr.slice(0, num(args[0]));
      case 'drop':
        return arr.slice(num(args[0]));
      case 'take_while':
      case 'drop_while': {
        const out2 = [];
        let dropping = name === 'drop_while';
        for (const x of arr) {
          const t = truthy(callProc(block, [x], null));
          if (name === 'take_while') {
            if (!t) break;
            out2.push(x);
          } else if (dropping && t) continue;
          else {
            dropping = false;
            out2.push(x);
          }
        }
        return out2;
      }
      case 'concat':
        arr.push(...args);
        return arr;
      case 'tally': {
        const m = new Map();
        for (const x of arr) m.set(x, (m.get(x) || 0) + 1);
        return m;
      }
      case 'group_by': {
        const m = new Map();
        for (const x of arr) {
          const k = callProc(block, [x], null);
          if (!m.has(k)) m.set(k, []);
          m.get(k).push(x);
        }
        return m;
      }
      case 'partition':
        return [arr.filter((x) => truthy(callProc(block, [x], null))), arr.filter((x) => !truthy(callProc(block, [x], null)))];
      case 'each_slice': {
        const size = num(args[0]);
        const chunks = [];
        for (let i = 0; i < arr.length; i += size) {
          const ch = arr.slice(i, i + size);
          if (block) callProc(block, [ch], null);
          else chunks.push(ch);
        }
        if (!block) return chunks.map((ch) => ch);
        return arr;
      }
      case 'each_cons': {
        const size = num(args[0]);
        const res = [];
        for (let i = 0; i + size <= arr.length; i++) {
          const ch = arr.slice(i, i + size);
          if (block) callProc(block, [ch], null);
          else res.push(ch);
        }
        return block ? arr : res;
      }
      case 'to_a':
      case 'entries':
      case 'to_ary':
        return arr;
      case 'to_h':
        return new Map(arr.map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p, null])));
      case 'transpose':
        if (!arr.length) return [];
        return arr[0].map((_, i) => arr.map((r) => r[i] ?? null));
      case 'slice':
        if (args.length === 2) return arr.slice(arrIndex(arr, num(args[0])), arrIndex(arr, num(args[0])) + num(args[1]));
        if (args[0] instanceof RangeVal) {
          const a = arrIndex(arr, num(args[0].lo));
          const b = arrIndex(arr, num(args[0].hi) - (args[0].excl ? 1 : 0));
          return arr.slice(a, b + 1);
        }
        return arr[arrIndex(arr, num(args[0]))] ?? null;
      case 'values_at':
        return args.map((i) => arr[arrIndex(arr, num(i))] ?? null);
      case 'rotate':
        if (!arr.length) return [];
        const k = ((num(args[0] ?? 1) % arr.length) + arr.length) % arr.length;
        return arr.slice(k).concat(arr.slice(0, k));
      case 'product':
        return args.reduce((acc, a) => acc.flatMap((p) => enumToArray(a).map((x) => p.concat([x]))), arr.map((x) => [x]));
      case 'sample':
        return arr[Math.floor(Math.random() * arr.length)] ?? null;
      case 'shuffle':
        return arr.slice().sort(() => Math.random() - 0.5);
      case 'clear':
        arr.length = 0;
        return arr;
      case 'fill':
        arr.fill(args[0]);
        return arr;
      case '*':
        return args[0] instanceof RangeVal ? arr.join(toS(args[1] ?? '')) : arr.join(toS(args[0]));
      case '+':
        return arr.concat(enumToArray(args[0]));
      case '-':
        return arr.filter((x) => !enumToArray(args[0]).some((y) => eq(x, y)));
      case '&':
        return arr.filter((x, i) => enumToArray(args[0]).some((y) => eq(x, y)) && arr.findIndex((z) => eq(z, x)) === i);
      case '|':
        return arr.concat(enumToArray(args[0])).filter((x, i, a) => a.findIndex((z) => eq(z, x)) === i);
      case '==':
        return eq(arr, args[0]);
      case 'replace':
        arr.length = 0;
        arr.push(...args[0]);
        return arr;
      case 'lazy':
        return arr;
      case 'force':
        return arr;
      case 'dig': {
        let cur = arr;
        for (const k of args) cur = callMethod(cur, '[]', [k], null, env);
        return cur;
      }
      default:
        fail(`metodo sconosciuto: Array#${name}`);
    }
    return null;
  };

  const hashMethod = (recv, name, args, block, env) => {
    const m = recv;
    switch (name) {
      case 'keys':
        return [...m.keys()];
      case 'values':
        return [...m.values()];
      case 'length':
      case 'size':
      case 'count':
        return m.size;
      case 'empty?':
        return m.size === 0;
      case 'each':
      case 'each_pair':
      case 'each_entry':
        for (const [k, v] of [...m.entries()]) {
          try {
            callProc(block, [k, v], null);
          } catch (e) {
            if (e instanceof BreakErr) break;
            throw e;
          }
        }
        return m;
      case 'each_key':
        for (const k of [...m.keys()]) callProc(block, [k], null);
        return m;
      case 'each_value':
        for (const v of [...m.values()]) callProc(block, [v], null);
        return m;
      case 'each_with_index':
        [...m.entries()].forEach(([k, v], i) => callProc(block, [[k, v], i], null));
        return m;
      case 'each_with_object': {
        const memo = args[0];
        for (const [k, v] of m.entries()) {
          try {
            callProc(block, [[k, v], memo], null);
          } catch (e) {
            if (e instanceof BreakErr) return e.v ?? memo;
            throw e;
          }
        }
        return memo;
      }
      case 'map':
      case 'collect':
        return [...m.entries()].map(([k, v]) => callProc(block, [k, v], null));
      case 'flat_map':
        return [...m.entries()].flatMap(([k, v]) => callProc(block, [k, v], null));
      case 'select':
      case 'filter':
        return new Map([...m.entries()].filter(([k, v]) => truthy(callProc(block, [k, v], null))));
      case 'reject':
        return new Map([...m.entries()].filter(([k, v]) => !truthy(callProc(block, [k, v], null))));
      case 'sort_by':
        return [...m.entries()].map(([k, v], i) => [callProc(block, [k, v], null), i, [k, v]]).sort((p, q) => cmp(p[0], q[0]) || p[1] - q[1]).map((p) => p[2]);
      case 'min_by':
        return [...m.entries()].map(([k, v], i) => [callProc(block, [k, v], null), i, [k, v]]).sort((p, q) => cmp(p[0], q[0]) || p[1] - q[1])[0]?.[2] ?? null;
      case 'sum':
        return [...m.values()].reduce((s, v) => s + num(block ? callProc(block, [v], null) : v), num(args[0] ?? 0));
      case 'reduce':
      case 'inject': {
        let acc = args.length ? args[0] : undefined;
        for (const [k, v] of m.entries()) acc = acc === undefined ? [k, v] : callProc(block, [acc, [k, v]], null);
        return acc ?? null;
      }
      case 'any?':
        return block ? [...m.entries()].some(([k, v]) => truthy(callProc(block, [k, v], null))) : m.size > 0;
      case 'all?':
        return block ? [...m.entries()].every(([k, v]) => truthy(callProc(block, [k, v], null))) : true;
      case 'none?':
        return block ? ![...m.entries()].some(([k, v]) => truthy(callProc(block, [k, v], null))) : m.size === 0;
      case 'key?':
      case 'has_key?':
      case 'include?':
      case 'member?':
        return m.has(args[0]);
      case 'value?':
      case 'has_value?':
        return [...m.values()].some((v) => eq(v, args[0]));
      case 'fetch':
        if (m.has(args[0])) return m.get(args[0]);
        if (args.length > 1) return args[1];
        if (block) return callProc(block, [args[0]], null);
        fail(`chiave non trovata: ${inspect(args[0])}`);
        return null;
      case 'delete':
        if (m.has(args[0])) {
          const v = m.get(args[0]);
          m.delete(args[0]);
          return v;
        }
        return block ? callProc(block, [args[0]], null) : null;
      case 'merge':
        return new Map([...m.entries(), ...(args[0] instanceof Map ? args[0].entries() : [])]);
      case 'merge!':
      case 'update':
        for (const [k, v] of args[0] instanceof Map ? args[0].entries() : []) m.set(k, v);
        return m;
      case 'transform_values':
        return new Map([...m.entries()].map(([k, v]) => [k, callProc(block, [v], null)]));
      case 'transform_keys':
        return new Map([...m.entries()].map(([k, v]) => [callProc(block, [k], null), v]));
      case 'invert':
        return new Map([...m.entries()].map(([k, v]) => [v, k]));
      case 'to_a':
        return [...m.entries()].map(([k, v]) => [k, v]);
      case 'to_h':
        return m;
      case 'sort':
        return [...m.entries()].sort((a, b) => (block ? num(callProc(block, [a, b], null)) : cmp(a[0], b[0])));
      case 'min':
        return [...m.entries()].sort((a, b) => cmp(a[1], b[1]))[0] ?? null;
      case 'max':
        return [...m.entries()].sort((a, b) => cmp(b[1], a[1]))[0] ?? null;
      case 'group_by': {
        const g = new Map();
        for (const [k, v] of m.entries()) {
          const gk = callProc(block, [k, v], null);
          if (!g.has(gk)) g.set(gk, []);
          g.get(gk).push([k, v]);
        }
        return g;
      }
      case 'dig': {
        let cur = m;
        for (const k of args) cur = cur instanceof Map ? cur.get(k) ?? null : callMethod(cur, '[]', [k], null, env);
        return cur;
      }
      case 'default':
        return null;
      case 'default=':
        return args[0];
      case 'store':
        m.set(args[0], args[1]);
        return args[1];
      case 'replace':
        m.clear();
        for (const [k, v] of args[0] instanceof Map ? args[0].entries() : []) m.set(k, v);
        return m;
      case 'clear':
        m.clear();
        return m;
      case '==':
        return eq(m, args[0]);
      case 'slice':
        return new Map(args.filter((k) => m.has(k)).map((k) => [k, m.get(k)]));
      case 'except':
        return new Map([...m.entries()].filter(([k]) => !args.some((x) => eq(x, k))));
      case 'compact':
        return new Map([...m.entries()].filter(([, v]) => v !== null && v !== undefined));
      default:
        fail(`metodo sconosciuto: Hash#${name}`);
    }
    return null;
  };

  const callBuiltin = (name, args, block, env) => {
    switch (name) {
      case 'puts': {
        if (!args.length) {
          out('');
          return null;
        }
        for (const a of args) {
          if (Array.isArray(a)) {
            for (const x of a) out(toS(x));
          } else {
            let s = toS(a);
            if (!s.endsWith('\n')) s += '\n';
            rt.write(s);
          }
        }
        return null;
      }
      case 'print': {
        for (const a of args) rt.write(toS(a));
        return null;
      }
      case 'p':
      case 'pp': {
        for (const a of args) out(inspect(a));
        return args[0] ?? null;
      }
      case 'gets': {
        try {
          const line = rt.input.lineSync();
          return line + '\n';
        } catch {
          return null;
        }
      }
      case 'raise':
      case 'fail': {
        const msg = args.length ? (typeof args[0] === 'string' ? args[0] : inspect(args[0])) : 'eccezione non gestita';
        throw new LangError(msg, 'run', 0);
      }
      case 'exit':
      case 'abort': {
        const e = new Error('exit');
        e.__exit = true;
        throw e;
      }
      case 'require':
      case 'require_relative':
      case 'srand':
      case 'warn':
        return name === 'warn' ? null : false;
      case 'sleep':
        return 0;
      case 'rand':
        return args.length === 0 ? Math.random() : args[0] instanceof RangeVal ? Math.floor(Math.random() * (num(args[0].hi) - num(args[0].lo) + 1)) + num(args[0].lo) : Math.floor(Math.random() * num(args[0]));
      case 'format':
      case 'sprintf':
        return rubyFormat(toS(args[0]), args.slice(1));
      case 'printf': {
        rt.write(rubyFormat(toS(args[0]), args.slice(1)));
        return null;
      }
      case 'Integer':
        return Math.trunc(num(args[0]));
      case 'Float':
        return num(args[0]);
      case 'String':
        return toS(args[0]);
      case 'Array': {
        const v = args[0];
        if (v === null || v === undefined) return [];
        return Array.isArray(v) ? v : [v];
      }
      case 'loop': {
        if (!block) return null;
        let guard = 0;
        for (;;) {
          if (++guard > 1000000) fail('loop interrotto: superato il limite di iterazioni');
          try {
            callProc(block, [], null);
          } catch (e) {
            if (e instanceof BreakErr) return e.v ?? null;
            throw e;
          }
        }
      }
      case 'lambda':
      case 'proc':
        if (block) return block;
        fail(`${name} richiede un blocco`);
        return null;
      case 'block_given?':
        return false;
      case 'binding':
        return null;
      case 'caller':
        return [];
      default:
        if (name.endsWith('?')) return false;
        fail(`metodo non definito: ${name}`);
        return null;
    }
  };

  const runStmt = (st, env) => {
    if (!st) return null;
    switch (st.k) {
      case 'block':
        return runBlock(st, env);
      case 'expr':
        return evalNode(st.e, env);
      case 'def':
        methods.set(st.name, st);
        return new Symbol(st.name);
      case 'return':
        throw new ReturnErr(st.e ? evalNode(st.e, env) : null);
      case 'break':
        throw new BreakErr();
      case 'next':
        throw new NextErr();
      case 'if': {
        if (truthy(evalNode(st.cond, env))) return runBlock(st.then, env);
        for (const br of st.branches || []) {
          if (truthy(evalNode(br.cond, env))) return runBlock(br.body, env);
        }
        return st.else ? runBlock(st.else, env) : null;
      }
      case 'while': {
        let guard = 0;
        for (;;) {
          const c = truthy(evalNode(st.cond, env));
          if (st.until ? c : !c) break;
          if (++guard > 1000000) fail('ciclo interrotto: superato il limite di iterazioni');
          try {
            runBlock(st.body, env);
          } catch (e) {
            if (e instanceof BreakErr) break;
            if (e instanceof NextErr) continue;
            throw e;
          }
        }
        return null;
      }
      case 'for': {
        const items = enumToArray(evalNode(st.iter, env));
        for (const item of items) {
          if (st.vars.length === 1) env.set(st.vars[0], item);
          else {
            const arr = Array.isArray(item) ? item : [item];
            st.vars.forEach((v, i) => env.set(v, arr[i] ?? null));
          }
          try {
            runBlock(st.body, env);
          } catch (e) {
            if (e instanceof BreakErr) break;
            if (e instanceof NextErr) continue;
            throw e;
          }
        }
        return null;
      }
      case 'case': {
        const subj = st.subject ? evalNode(st.subject, env) : undefined;
        for (const w of st.whens) {
          for (const c of w.conds) {
            const cv = evalNode(c, env);
            let hit;
            if (!st.subject) hit = truthy(cv);
            else if (cv instanceof RangeVal) hit = cmp(subj, cv.lo) >= 0 && (cv.excl ? cmp(subj, cv.hi) < 0 : cmp(subj, cv.hi) <= 0);
            else if (typeof cv === 'boolean') hit = !!cv === truthy(subj);
            else hit = eq(cv, subj);
            if (hit) return runBlock(w.body, env);
          }
        }
        return st.elseBody ? runBlock(st.elseBody, env) : null;
      }
      case 'begin': {
        try {
          return runBlock(st.body, env);
        } catch (e) {
          if (e instanceof LangError && st.rescueBody) {
            const resEnv = new Env(env);
            resEnv.define(st.errName || '__err', new ErrVal(e.message));
            return runBlock(st.rescueBody, resEnv);
          }
          throw e;
        } finally {
          if (st.ensureBody) runBlock(st.ensureBody, env);
        }
      }
      case 'assign':
      case 'massign':
      case 'call':
      case 'call0':
      case 'index':
      case 'indexSet':
      case 'lit':
      case 'bin':
      case 'unary':
        return evalNode(st, env);
      default:
        return evalNode(st, env);
    }
  };

  const applyOp = (op, a, b) => {
    switch (op) {
      case '+':
        if (typeof a === 'string' || typeof b === 'string') {
          if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
          if (typeof a === 'string') return a + toS(b);
          if (typeof b === 'string') return toS(a) + b;
        }
        if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
        return num(a) + num(b);
      case '-':
        if (Array.isArray(a) && Array.isArray(b)) return a.filter((x) => !b.some((y) => eq(x, y)));
        return num(a) - num(b);
      case '*':
        if (typeof a === 'string') return a.repeat(num(b));
        if (Array.isArray(a)) return b instanceof RangeVal ? a.join(toS(a)) : Array.isArray(b) ? a.flatMap((x) => b.map((y) => [x, y])) : fail('moltiplicazione non valida');
        return num(a) * num(b);
      case '/':
        if (typeof a === 'string' && typeof b === 'string') {
          const n = Number(b);
          return n === 0 ? fail('divisione per zero') : a.split(b).join(toS(a));
        }
        if (num(b) === 0) fail('divisione per zero');
        return num(a) / num(b);
      case '%': {
        if (typeof a === 'string') return rubyFormat(a, Array.isArray(b) ? b : [b]);
        const y = num(b);
        if (y === 0) fail('divisione per zero');
        const x = num(a);
        return ((x % y) + y) % y;
      }
      case '**':
        return num(a) ** num(b);
      case '==':
        return eq(a, b);
      case '!=':
        return !eq(a, b);
      case '===':
        if (a instanceof RangeVal) return cmp(b, a.lo) >= 0 && (a.excl ? cmp(b, a.hi) < 0 : cmp(b, a.hi) <= 0);
        if (typeof a === 'boolean') return a === truthy(b);
        return eq(a, b);
      case '<':
        return cmp(a, b) < 0;
      case '>':
        return cmp(a, b) > 0;
      case '<=':
        return cmp(a, b) <= 0;
      case '>=':
        return cmp(a, b) >= 0;
      case '<=>':
        return cmp(a, b);
      case '<<':
        if (Array.isArray(a)) {
          a.push(b);
          return a;
        }
        if (typeof a === 'string') return a + toS(b);
        return num(a) * 2 ** num(b) | 0;
      case '>>':
        return num(a) >> num(b);
      case '&':
        if (typeof a === 'boolean') return a ? b : false;
        if (Array.isArray(a) && Array.isArray(b)) return a.filter((x) => b.some((y) => eq(x, y)));
        return num(a) & num(b);
      case '|':
        if (typeof a === 'boolean') return a ? a : b;
        if (Array.isArray(a) && Array.isArray(b)) return a.concat(b).filter((x, i, arr) => arr.findIndex((z) => eq(z, x)) === i);
        return num(a) | num(b);
      case '^':
        return num(a) ^ num(b);
      case '=~':
        return typeof a === 'string' && typeof b === 'string' ? a.indexOf(b) : null;
      default:
        fail(`operatore non supportato: ${op}`);
    }
    return null;
  };

  const assignOp = (op, cur, val) => {
    if (op === '=') return val;
    if (op === '||=') return truthy(cur) && cur !== undefined ? cur : val;
    if (op === '&&=') return truthy(cur) ? val : cur;
    if (op === '+=' && Array.isArray(cur)) {
      cur.push(val);
      return cur;
    }
    return applyOp(op.slice(0, -1), cur, val);
  };

  const evalNode = (node, env) => {
    if (!node) return null;
    switch (node.k) {
      case 'lit':
        return node.v;
      case 'block':
        return runBlock(node, env);
      case 'expr':
        return evalNode(node.e, env);
      case 'dstr':
        return node.parts.map((p) => (p.k === 'lit' ? p.v : toS(evalNode(p.e, env)))).join('');
      case 'sym':
        return new Symbol(node.name);
      case 'str':
        return toS(evalNode(node.e, env));
      case 'array': {
        const arr = [];
        for (const it of node.items) arr.push(...(it.k === 'splat' ? enumToArray(evalNode(it.e, env)) : [evalNode(it, env)]));
        return arr;
      }
      case 'hash': {
        const m = new Map();
        for (const p of node.pairs) m.set(evalNode(p.key, env), evalNode(p.val, env));
        return m;
      }
      case 'range':
        return new RangeVal(evalNode(node.lo, env), evalNode(node.hi, env), node.excl);
      case 'lambda':
        return new ProcVal(node.params, node.body, env);
      case 'var':
        if (!env.has(node.name)) {
          if (node.name === '$stdin' || node.name === 'STDIN') return new Symbol('STDIN');
          if (node.name === '$0' || node.name === '$PROGRAM_NAME') return FILE;
          if (node.name === '$!') return null;
          fail(`variabile non definita: ${node.name}`);
        }
        return env.get(node.name);
      case 'massign': {
        const flat = [];
        for (const vn of node.vals) {
          const v = evalNode(vn, env);
          if (node.vals.length === 1 && Array.isArray(v)) flat.push(...v);
          else flat.push(v);
        }
        node.names.forEach((n, i) => env.set(n, flat[i] === undefined ? null : flat[i]));
        return flat[0] === undefined ? null : flat[0];
      }
      case 'assign': {
        const cur = node.op === '=' ? undefined : (() => {
          try {
            return env.get(node.name);
          } catch {
            return null;
          }
        })();
        const val = evalNode(node.e, env);
        env.set(node.name, assignOp(node.op, cur, val));
        return env.get(node.name);
      }
      case 'indexSet': {
        const obj = evalNode(node.obj, env);
        const idx = evalNode(node.idx, env);
        const val = evalNode(node.e, env);
        if (obj instanceof Map) {
          const cur = node.op === '=' ? undefined : obj.get(idx);
          const nv = assignOp(node.op, cur, val);
          obj.set(idx, nv);
          return nv;
        }
        if (Array.isArray(obj)) {
          const i = arrIndex(obj, num(idx));
          const cur = node.op === '=' ? undefined : obj[i];
          const nv = assignOp(node.op, cur, val);
          obj[i] = nv;
          return nv;
        }
        fail('assegnazione su indice non valida');
        return null;
      }
      case 'not':
        return !truthy(evalNode(node.a, env));
      case 'neg':
        return -num(evalNode(node.a, env));
      case 'and': {
        const a = evalNode(node.a, env);
        return truthy(a) ? evalNode(node.b, env) : a;
      }
      case 'or': {
        const a = evalNode(node.a, env);
        return truthy(a) ? a : evalNode(node.b, env);
      }
      case 'bin': {
        if (node.op === '&&' || node.op === '||') {
          const a = evalNode(node.a, env);
          if (node.op === '&&') return truthy(a) ? evalNode(node.b, env) : a;
          return truthy(a) ? a : evalNode(node.b, env);
        }
        return applyOp(node.op, evalNode(node.a, env), evalNode(node.b, env));
      }
      case 'if': {
        if (truthy(evalNode(node.cond, env))) return evalNode(node.then, env);
        for (const br of node.branches || []) if (truthy(evalNode(br.cond, env))) return evalNode(br.body, env);
        return node.else ? evalNode(node.else, env) : null;
      }
      case 'case':
        return runStmt(node, env);
      case 'while':
        return runStmt(node, env);
      case 'begin':
        return runStmt(node, env);
      case 'for':
        return runStmt(node, env);
      case 'call': {
        let recv = null;
        if (node.recv) recv = evalNode(node.recv, env);
        if (!recv && node.recv === null && node.name === 'lambda') return null;
        return invoke(node.recv ? { k: 'lit', v: recv } : null, node.name, node.args, node.block, env);
      }
      case 'call0': {
        if (env.has(node.name)) return env.get(node.name);
        return invoke(null, node.name, [], null, env);
      }
      case 'index': {
        const obj = evalNode(node.obj, env);
        const idx = evalNode(node.idx, env);
        if (obj instanceof Map) return obj.has(idx) ? obj.get(idx) : null;
        if (Array.isArray(obj)) {
          if (idx instanceof RangeVal) {
            const a = arrIndex(obj, num(idx.lo));
            const b = arrIndex(obj, num(idx.hi) - (idx.excl ? 1 : 0));
            return obj.slice(a, b + 1);
          }
          if (Array.isArray(idx)) return idx.map((i) => obj[arrIndex(obj, num(i))] ?? null);
          return obj[arrIndex(obj, num(idx))] ?? null;
        }
        if (typeof obj === 'string') {
          if (idx instanceof RangeVal) {
            const a = arrIndex(obj, num(idx.lo));
            const b = arrIndex(obj, num(idx.hi) - (idx.excl ? 1 : 0));
            return obj.slice(a, b + 1);
          }
          if (typeof idx === 'string') return obj.includes(idx) ? idx : null;
          return obj[arrIndex(obj, num(idx))] ?? null;
        }
        if (typeof obj === 'number') return num(idx) === 0 ? (obj >> 0) & 1 : (obj >> num(idx)) & 1;
        fail(`indicizzazione non valida su ${inspect(obj)}`);
        return null;
      }
      default:
        fail('espressione non supportata');
        return null;
    }
  };

  try {
    runBlock(ast, root);
    rt.flush();
  } catch (e) {
    rt.flush();
    if (e && (e.__exit === true || (e.message === 'exit' && !(e instanceof LangError)))) return { ok: true, result: null, error: null, phase: 'run' };
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    return { ok: false, result: null, error: e && e.message ? e.message : String(e), phase: 'run' };
  }
  return { ok: true, result: null, error: null, phase: 'run' };
}

import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const FILE = 'main.pl';
const KWS = new Set(['if', 'elsif', 'else', 'unless', 'while', 'until', 'for', 'foreach', 'do', 'last', 'next', 'redo', 'return', 'sub', 'my', 'our', 'local', 'use', 'no', 'package', 'require', 'and', 'or', 'not', 'eq', 'ne', 'lt', 'gt', 'le', 'ge', 'cmp', 'x']);
const LISTOPS = new Set(['print', 'say', 'printf', 'sprintf', 'push', 'pop', 'shift', 'unshift', 'join', 'split', 'sort', 'reverse', 'grep', 'map', 'keys', 'values', 'each', 'exists', 'delete', 'defined', 'scalar', 'length', 'uc', 'lc', 'ucfirst', 'lcfirst', 'chomp', 'chop', 'substr', 'index', 'rindex', 'abs', 'int', 'sqrt', 'rand', 'srand', 'chr', 'ord', 'die', 'warn', 'return', 'last', 'next', 'ref', 'splice', 'open', 'close', 'binmode', 'eof', 'stat', 'time']);
const UNARY_OPS = new Set(['scalar', 'defined', 'ref', 'length', 'uc', 'lc', 'ucfirst', 'lcfirst', 'chomp', 'chop', 'abs', 'int', 'sqrt', 'rand', 'srand', 'chr', 'ord', 'exists', 'delete', 'keys', 'values', 'each', 'pop', 'shift', 'time', 'eof', 'close', 'binmode', 'open', 'stat']);
const BLOCK_OPS = new Set(['sort', 'grep', 'map']);
const ASSIGN_OPS = ['=', '+=', '-=', '*=', '/=', '.=', '%=', '**=', '||=', '&&=', '//=', 'x='];
const STR_CMP = { eq: '==', ne: '!=', lt: '<', gt: '>', le: '<=', ge: '>=' };

function regexAllowed(prev) {
  if (!prev) return true;
  if (prev.t === 'op') return ![')', ']', '}', '++', '--'].includes(prev.v);
  if (prev.t === 'kw') return true;
  if (prev.t === 'id') return ['split', 'grep', 'map', 'join', 'print', 'say', 'push', 'unshift', 'sort', 'reverse', 'return', 'die', 'warn', 'if', 'unless', 'while', 'until', 'and', 'or', 'not'].includes(prev.v);
  return false;
}

function tokenize(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const push = (t, v, extra) => {
    const tok = { t, v, line, ...(extra || {}) };
    toks.push(tok);
    return tok;
  };
  const readDelim = (open) => {
    const close = { '(': ')', '[': ']', '{': '}', '<': '>' }[open] || open;
    const pairs = open !== close;
    let depth = 0;
    let j = i + 1;
    let out = '';
    while (j < n) {
      const c = src[j];
      if (c === '\\') {
        const nx = src[j + 1];
        if (nx === close || nx === '\\') {
          out += nx;
          j += 2;
          continue;
        }
        if (nx === open && pairs) {
          out += nx;
          j += 2;
          continue;
        }
        out += '\\' + (nx === undefined ? '' : nx);
        if (nx === '\n') line++;
        j += 2;
        continue;
      }
      if (pairs && c === open) depth++;
      if (c === close) {
        if (depth === 0) {
          i = j + 1;
          return out;
        }
        depth--;
      }
      if (c === '\n') line++;
      out += c;
      j++;
    }
    throw new LangError(`${FILE}:${line}: errore: delimitatore '${close}' non chiuso`, 'compile', 0);
  };
  const readFlags = () => {
    let f = '';
    while (i < n && /[a-z]/i.test(src[i])) {
      f += src[i];
      i++;
    }
    return f;
  };
  const readRegex = () => {
    const open = src[i];
    i++;
    const pat = readDelim(open);
    const flags = readFlags();
    return { pat, flags };
  };
  const readSingle = (quote) => {
    let j = i + 1;
    let out = '';
    while (j < n) {
      const c = src[j];
      if (c === '\\' && (src[j + 1] === quote || src[j + 1] === '\\')) {
        out += src[j + 1];
        j += 2;
        continue;
      }
      if (c === quote) {
        i = j + 1;
        return out;
      }
      if (c === '\n') line++;
      out += c;
      j++;
    }
    throw new LangError(`${FILE}:${line}: errore: stringa non chiusa`, 'compile', 0);
  };
  const readDStr = (quote, interp) => {
    const startLine = line;
    let j = i + 1;
    const parts = [];
    let lit = '';
    const flush = () => {
      if (lit) parts.push(lit);
      lit = '';
    };
    while (j < n) {
      const c = src[j];
      if (c === quote) {
        flush();
        i = j + 1;
        return { parts, line: startLine };
      }
      if (c === '\\') {
        const nx = src[j + 1];
        const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", $: '$', '@': '@', 0: '\0' };
        if (nx === 'x') {
          const h = /^[0-9a-fA-F]{1,2}/.exec(src.slice(j + 2));
          if (h) {
            lit += String.fromCharCode(parseInt(h[0], 16));
            j += 2 + h[0].length;
            continue;
          }
        }
        lit += Object.prototype.hasOwnProperty.call(map, nx) ? map[nx] : nx;
        if (nx === '\n') line++;
        j += 2;
        continue;
      }
      if (interp && (c === '$' || c === '@') && /[A-Za-z_{]/.test(src[j + 1] || '')) {
        if (c === '$' && src[j + 1] === '{') {
          const end = src.indexOf('}', j + 2);
          if (end > 0) {
            flush();
            parts.push({ var: c, name: src.slice(j + 2, end).trim() });
            j = end + 1;
            continue;
          }
        }
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(j + 1));
        if (m) {
          const nameEnd = j + 1 + m[0].length;
          if (c === '$' && src[nameEnd] === '{') {
            const close = src.indexOf('}', nameEnd + 1);
            if (close > 0) {
              flush();
              parts.push({ var: c, name: m[0], key: src.slice(nameEnd + 1, close).trim() });
              j = close + 1;
              continue;
            }
          }
          if (c === '$' && src[nameEnd] === '[') {
            const close = src.indexOf(']', nameEnd + 1);
            if (close > 0) {
              flush();
              parts.push({ var: c, name: m[0], idx: src.slice(nameEnd + 1, close).trim() });
              j = close + 1;
              continue;
            }
          }
          flush();
          parts.push({ var: c, name: m[0] === '_' ? '_' : m[0] });
          j += 1 + m[0].length;
          continue;
        }
      }
      if (c === '\n') line++;
      lit += c;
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
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    const prev = toks.length ? toks[toks.length - 1] : null;
    if (ch === '<' && /^<(?:STDIN)?>/.test(src.slice(i))) {
      push('stdin', '<STDIN>');
      i += /^<STDIN>/.test(src.slice(i)) ? 7 : 2;
      continue;
    }
    if (/[A-Za-z]/.test(ch) && regexAllowed(prev)) {
      const m = /^(tr|qq|qw|q|m|s|y)(?![A-Za-z0-9_])([^\w\s])/.exec(src.slice(i));
      if (m) {
        const op = m[1];
        const delim = m[2];
        if (op === 'qw') {
          i += 2;
          const body = readDelim(delim);
          push('qw', body.split(/\s+/).filter(Boolean));
          continue;
        }
        if (op === 'q') {
          i += 1;
          const body = readDelim(delim);
          push('str', body.split('\\' + delim).join(delim));
          continue;
        }
        if (op === 'qq') {
          i += 2;
          const body = readDelim(delim);
          const parts = [];
          const re = /\\([nrt\\"'])|\$([A-Za-z_]\w*)|([^\\$]+)/g;
          let mm;
          while ((mm = re.exec(body))) {
            if (mm[1] !== undefined) parts.push({ n: mm[1], t: mm[1], r: mm[1], '\\': '\\', '"': '"', "'": "'" }[mm[1]]);
            else if (mm[2] !== undefined) parts.push({ var: '$', name: mm[2] });
            else parts.push(mm[3]);
          }
          push('dstr', parts);
          continue;
        }
        if (op === 'm') {
          i += 1;
          const r = readRegex();
          push('regex', r.pat, { flags: r.flags });
          continue;
        }
        if (op === 's') {
          i += 1;
          const pat = readDelim(delim);
          let rep;
          if (!{ '(': ')', '[': ']', '{': '}', '<': '>' }[delim]) i--;
          rep = readDelim(delim);
          const flags = readFlags();
          push('subst', pat, { rep, flags });
          continue;
        }
        if (op === 'tr' || op === 'y') {
          i += 2;
          readDelim(delim);
          if ({ '(': ')', '[': ']', '{': '}', '<': '>' }[delim]) i++;
          readDelim(delim);
          readFlags();
          push('tr', '');
          continue;
        }
      }
    }
    if (ch === "'") {
      const s = readSingle(ch);
      push('str', s);
      continue;
    }
    if (ch === '"') {
      const r = readDStr(ch, true);
      push('dstr', r.parts);
      continue;
    }
    if (ch === '`') {
      throw new LangError(`${FILE}:${line}: errore: esecuzione di comandi di sistema non consentita nella sandbox`, 'compile', 0);
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || '') && !(prev && prev.t === 'op' && prev.v === '..'))) {
      const m = /^(0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
      const raw = m[0];
      push('num', /^0[xX]/.test(raw) ? parseInt(raw, 16) : Number(raw));
      i += raw.length;
      continue;
    }
    if (ch === '/' && regexAllowed(prev)) {
      i++;
      const pat = readDelim('/');
      const flags = readFlags();
      push('regex', pat, { flags });
      continue;
    }
    if ('$@'.includes(ch) || (ch === '%' && /[A-Za-z_$]/.test(src[i + 1] || ''))) {
      if (ch === '$' && src[i + 1] === '#') {
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i + 2));
        if (!m) throw new LangError(`${FILE}:${line}: errore: variabile non valida`, 'compile', 0);
        push('var', m[0], { sigil: '$#', name: m[0] });
        i += 2 + m[0].length;
        continue;
      }
      if (src[i + 1] === '$') {
        push('deref', ch);
        i++;
        continue;
      }
      if (ch === '$' && src[i + 1] === '{') {
        const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}/.exec(src.slice(i));
        if (m) {
          push('var', m[1], { sigil: '$', name: m[1] });
          i += m[0].length;
          continue;
        }
      }
      const m = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(i + 1));
      if (!m) throw new LangError(`${FILE}:${line}: errore: variabile non valida vicino a '${ch}'`, 'compile', 0);
      push('var', m[1], { sigil: ch, name: m[1] });
      i += 1 + m[1].length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      const name = m[0];
      push(KWS.has(name) ? 'kw' : 'id', name);
      i += name.length;
      continue;
    }
    const multi = ['<=>', '**=', '||=', '&&=', '//=', '<<=', '>>=', '=~', '!~', '==', '!=', '<=', '>=', '=>', '->', '::', '...', '..', '++', '--', '+=', '-=', '*=', '/=', '.=', '%=', 'x=', '**', '&&', '||', '//', '<<', '>>'];
    let hit = null;
    for (const op of multi) {
      if (src.startsWith(op, i)) {
        hit = op;
        break;
      }
    }
    if (hit) {
      push('op', hit);
      i += hit.length;
      continue;
    }
    if ('+-*/%.=<>!&|^~?:,;()[]{}\\'.includes(ch)) {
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
class ExitErr {}

class PArray {
  constructor(items = []) {
    this.items = items;
  }
}
class PHash {
  constructor(map = new Map()) {
    this.map = map;
  }
}
class ScalarRef {
  constructor(get, set) {
    this.get = get;
    this.set = set;
  }
}
class SubVal {
  constructor(name, params, body, env, isExpr) {
    this.name = name;
    this.params = params;
    this.body = body;
    this.env = env;
    this.isExpr = isExpr;
  }
}

class Parser {
  constructor(src) {
    this.toks = tokenize(src);
    this.p = 0;
  }
  cur() {
    return this.toks[this.p];
  }
  peek(k = 1) {
    return this.toks[Math.min(this.p + k, this.toks.length - 1)];
  }
  isOp(v) {
    const t = this.cur();
    return t.t === 'op' && t.v === v;
  }
  isKw(v) {
    const t = this.cur();
    return t.t === 'kw' && t.v === v;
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
  desc() {
    const t = this.cur();
    if (t.t === 'eof') return 'fine del file';
    if (t.t === 'nl') return 'fine riga';
    return `'${t.v}'`;
  }
  fail(msg) {
    throw new LangError(`${FILE}:${this.cur().line}: errore: ${msg}`, 'compile', 0);
  }
  parseProgram(stops) {
    const body = [];
    for (;;) {
      while (this.isOp(';') || this.cur().t === 'nl') this.p++;
      if (this.cur().t === 'eof') break;
      if (stops && stops(this.cur())) break;
      const st = this.parseStmt();
      if (st) body.push(st);
    }
    return body;
  }
  parseBlock() {
    this.expectOp('{');
    const body = this.parseProgram((t) => t.t === 'op' && t.v === '}');
    this.expectOp('}');
    return { k: 'block', body };
  }
  endStmt() {
    const t = this.cur();
    if (t.t === 'op' && (t.v === ';' || t.v === '}')) {
      if (t.v === ';') this.p++;
      return;
    }
    if (t.t === 'nl') {
      while (this.cur().t === 'nl') this.p++;
      return;
    }
    if (t.t === 'eof') return;
    this.fail(`atteso ';' ma trovato ${this.desc()}`);
  }
  parseStmt() {
    const t = this.cur();
    if (t.t === 'kw') {
      if (t.v === 'use' || t.v === 'no' || t.v === 'package' || t.v === 'require') {
        while (this.cur().t !== 'eof' && !this.isOp(';') && !this.isOp('}')) this.p++;
        this.eatOp(';');
        return null;
      }
      if (t.v === 'sub') return this.parseSub();
      if (t.v === 'if' || t.v === 'unless') return this.parseIf(t.v === 'unless');
      if (t.v === 'while' || t.v === 'until') return this.parseWhile(t.v === 'until');
      if (t.v === 'for' || t.v === 'foreach') return this.parseFor();
      if (t.v === 'do') {
        this.p++;
        const blk = this.parseBlock();
        return { k: 'do', body: blk.body };
      }
      if (t.v === 'return' || t.v === 'last' || t.v === 'next') {
        this.p++;
        const e = this.parsePostfixMods(this.parseListOp(t.v));
        this.endStmt();
        return e;
      }
      if (t.v === 'my' || t.v === 'our' || t.v === 'local') {
        const e = this.parsePostfixMods(this.parseDecl());
        this.endStmt();
        return e;
      }
    }
    if (this.isOp('{')) {
      const blk = this.parseBlock();
      return blk;
    }
    const e = this.parsePostfixMods(this.parseExpr());
    this.endStmt();
    return e;
  }
  parsePostfixMods(e) {
    for (;;) {
      const m = this.cur();
      if (m.t !== 'kw') break;
      if (m.v === 'if' || m.v === 'unless') {
        this.p++;
        const cond = this.parseExpr();
        e = { k: 'if', cond, then: { k: 'block', body: [{ k: 'expr', e }] }, else: null, unless: m.v === 'unless' };
        continue;
      }
      if (m.v === 'while' || m.v === 'until') {
        this.p++;
        const cond = this.parseExpr();
        e = { k: 'while', cond, body: { k: 'block', body: [{ k: 'expr', e }] }, until: m.v === 'until' };
        continue;
      }
      if (m.v === 'for' || m.v === 'foreach') {
        this.p++;
        const list = this.parseExpr();
        e = { k: 'foreach', vars: null, list, body: { k: 'block', body: [{ k: 'expr', e }] } };
        continue;
      }
      break;
    }
    return e;
  }
  parseSub() {
    this.p++;
    let name = null;
    if (this.cur().t === 'id') {
      name = this.cur().v;
      this.p++;
    }
    if (this.isOp('(')) {
      while (this.cur().t !== 'eof' && !this.isOp(')')) this.p++;
      this.expectOp(')');
    }
    const blk = this.parseBlock();
    if (!name) return { k: 'subanon', body: blk };
    return { k: 'subdef', name, body: blk };
  }
  parseIf(unless) {
    this.p++;
    this.expectOp('(');
    const cond = this.parseExpr();
    this.expectOp(')');
    const then = this.parseBlock();
    let els = null;
    if (this.isKw('elsif')) {
      els = this.parseIf(false);
      return { k: 'if', cond, then, else: els, unless };
    }
    if (this.eatKw('else')) els = this.parseBlock();
    return { k: 'if', cond, then, else: els, unless };
  }
  parseWhile(until) {
    this.p++;
    this.expectOp('(');
    const cond = this.parseExpr();
    this.expectOp(')');
    const body = this.parseBlock();
    return { k: 'while', cond, body, until };
  }
  parseFor() {
    this.p++;
    if (this.isOp('(')) {
      const save = this.p;
      this.p++;
      const init = this.isOp(';') ? null : this.parseForInit();
      if (this.isOp(';')) {
        this.p++;
        const cond = this.isOp(';') ? null : this.parseExpr();
        this.expectOp(';');
        const step = this.isOp(')') ? null : this.parseExpr();
        this.expectOp(')');
        const body = this.parseBlock();
        return { k: 'cfor', init, cond, step, body };
      }
      this.p = save;
      this.p++;
      let vars = null;
      const t = this.cur();
      if (t.t === 'kw' && (t.v === 'my' || t.v === 'our' || t.v === 'local')) {
        vars = this.parseVarList();
      } else if (t.t === 'var') {
        vars = [this.varNode()];
        while (this.eatOp(',')) vars.push(this.varNode());
      }
      const list = this.isOp(')') ? null : this.parseExpr();
      this.expectOp(')');
      const body = this.parseBlock();
      return { k: 'foreach', vars, list, body };
    }
    let vars = null;
    const t = this.cur();
    if (t.t === 'kw' && (t.v === 'my' || t.v === 'our' || t.v === 'local')) vars = this.parseVarList();
    else if (t.t === 'var') {
      vars = [this.varNode()];
      while (this.eatOp(',')) vars.push(this.varNode());
    }
    this.expectOp('(');
    const list = this.parseExpr();
    this.expectOp(')');
    const body = this.parseBlock();
    return { k: 'foreach', vars, list, body };
  }
  parseForInit() {
    const t = this.cur();
    if (t.t === 'kw' && (t.v === 'my' || t.v === 'our' || t.v === 'local')) return this.parseDecl();
    let e = this.parseAssign();
    while (this.eatOp(',')) e = { k: 'comma2', a: e, b: this.parseAssign() };
    return e;
  }
  parseVarList() {
    this.p++;
    const vars = [];
    if (this.eatOp('(')) {
      while (!this.isOp(')')) {
        vars.push(this.varNode());
        if (!this.eatOp(',')) break;
      }
      this.expectOp(')');
    } else {
      vars.push(this.varNode());
    }
    return vars;
  }
  varNode() {
    const t = this.cur();
    if (t.t !== 'var') this.fail('variabile attesa');
    this.p++;
    return { k: 'var', sigil: t.sigil, name: t.name };
  }
  parseDecl() {
    const vars = this.parseVarList();
    let e = null;
    if (this.eatOp('=')) e = this.parseAssign();
    else if (this.isOp('=~') || this.isOp('!~')) {
      const op = this.cur().v;
      this.p++;
      const rhs = this.parsePow();
      e = { k: 'match', neg: op === '!~', lhs: vars.length === 1 ? vars[0] : vars[0], rhs };
    }
    return { k: 'decl', vars, e };
  }
  parseExpr() {
    return this.parseWordOr();
  }
  parseWordOr() {
    let left = this.parseWordAnd();
    while (this.isKw('or')) {
      this.p++;
      left = { k: 'bin', op: '||', a: left, b: this.parseWordAnd(), word: true };
    }
    return left;
  }
  parseWordAnd() {
    let left = this.parseWordNot();
    while (this.isKw('and')) {
      this.p++;
      left = { k: 'bin', op: '&&', a: left, b: this.parseWordNot(), word: true };
    }
    return left;
  }
  parseWordNot() {
    if (this.isKw('not')) {
      this.p++;
      return { k: 'not', a: this.parseWordNot() };
    }
    return this.parseAssign();
  }
  parseLvalueAt() {
    const t = this.cur();
    if (t.t !== 'var') return null;
    if (t.sigil !== '$') {
      this.p++;
      return { k: 'var', sigil: t.sigil, name: t.name };
    }
    const save = this.p;
    const v = this.varNode();
    if (this.isOp('[')) {
      this.p++;
      const idx = this.parseExpr();
      this.expectOp(']');
      return { k: 'aelem', name: v.name, idx };
    }
    if (this.isOp('{')) {
      this.p++;
      const key = this.parseHashKey();
      this.expectOp('}');
      return { k: 'helem', name: v.name, key };
    }
    if (this.isOp('->')) {
      this.p = save;
      return null;
    }
    return v;
  }
  parseHashKey() {
    const t = this.cur();
    if (t.t === 'id' && this.peek().t === 'op' && this.peek().v === '}') {
      this.p++;
      return { k: 'str', v: t.v };
    }
    if (t.t === 'kw' && this.peek().t === 'op' && this.peek().v === '}') {
      this.p++;
      return { k: 'str', v: t.v };
    }
    return this.parseAssign();
  }
  tryListLvalue() {
    if (!this.isOp('(')) return null;
    const save = this.p;
    this.p++;
    const targets = [];
    let ok = true;
    for (;;) {
      if (this.cur().t === 'kw' && (this.cur().v === 'my' || this.cur().v === 'our' || this.cur().v === 'local')) {
        const d = this.parseDecl();
        targets.push(d);
      } else {
        const lv = this.parseLvalueAt();
        if (!lv) {
          ok = false;
          break;
        }
        targets.push(lv);
      }
      if (this.isOp(',')) {
        this.p++;
        continue;
      }
      break;
    }
    if (ok && this.eatOp(')') && this.isOp('=')) return targets;
    this.p = save;
    return null;
  }
  parseAssign() {
    const t = this.cur();
    if (t.t === 'kw' && (t.v === 'my' || t.v === 'our' || t.v === 'local')) return this.parseDecl();
    const targets = this.tryListLvalue();
    if (targets) {
      this.expectOp('=');
      const e = this.parseAssign();
      return { k: 'listassign', targets, e };
    }
    const left = this.parseTernary();
    const nx = this.cur();
    if (nx.t === 'op' && ASSIGN_OPS.includes(nx.v)) {
      this.p++;
      const e = this.parseAssign();
      return { k: 'assign', target: left, op: nx.v, e };
    }
    if (nx.t === 'kw' && nx.v === 'x' && false) void 0;
    if (nx.t === 'op' && (nx.v === '++' || nx.v === '--')) {
      this.p++;
      return { k: 'incdec', target: left, op: nx.v };
    }
    return left;
  }
  parseTernary() {
    const cond = this.parseRange();
    if (this.isOp('?')) {
      this.p++;
      const a = this.parseAssign();
      this.expectOp(':');
      const b = this.parseAssign();
      return { k: 'tern', cond, a, b };
    }
    return cond;
  }
  parseRange() {
    const lo = this.parseOr();
    if (this.isOp('..')) {
      this.p++;
      return { k: 'range', lo, hi: this.parseOr() };
    }
    return lo;
  }
  parseOr() {
    let left = this.parseAnd();
    while (this.isOp('||') || this.isOp('//')) {
      const op = this.cur().v;
      this.p++;
      left = { k: 'bin', op, a: left, b: this.parseAnd() };
    }
    return left;
  }
  parseAnd() {
    let left = this.parseEquality();
    while (this.isOp('&&')) {
      this.p++;
      left = { k: 'bin', op: '&&', a: left, b: this.parseEquality() };
    }
    return left;
  }
  parseEquality() {
    let left = this.parseCompare();
    for (;;) {
      const t = this.cur();
      if ((t.t === 'op' && ['==', '!=', '<=>'].includes(t.v)) || (t.t === 'kw' && ['eq', 'ne', 'cmp'].includes(t.v))) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseCompare() };
      } else return left;
    }
  }
  parseCompare() {
    let left = this.parseAdd();
    for (;;) {
      const t = this.cur();
      if ((t.t === 'op' && ['<', '>', '<=', '>='].includes(t.v)) || (t.t === 'kw' && ['lt', 'gt', 'le', 'ge'].includes(t.v))) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseAdd() };
      } else return left;
    }
  }
  parseAdd() {
    let left = this.parseMul();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && ['+', '-', '.'].includes(t.v)) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseMul() };
      } else return left;
    }
  }
  parseMul() {
    let left = this.parseMatch();
    for (;;) {
      const t = this.cur();
      if ((t.t === 'op' && ['*', '/', '%'].includes(t.v)) || (t.t === 'kw' && t.v === 'x')) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseMatch() };
      } else return left;
    }
  }
  parseMatch() {
    let left = this.parsePow();
    while (this.isOp('=~') || this.isOp('!~')) {
      const neg = this.cur().v === '!~';
      this.p++;
      left = { k: 'match', neg, lhs: left, rhs: this.parsePow() };
    }
    return left;
  }
  parsePow() {
    const base = this.parseUnary();
    if (this.isOp('**')) {
      this.p++;
      return { k: 'bin', op: '**', a: base, b: this.parsePow() };
    }
    return base;
  }
  parseUnary() {
    const t = this.cur();
    if (t.t === 'op' && (t.v === '-' || t.v === '+' || t.v === '!')) {
      this.p++;
      const a = this.parseUnary();
      if (t.v === '+') return a;
      return { k: t.v === '-' ? 'neg' : 'not', a };
    }
    if (t.t === 'op' && t.v === '\\') {
      this.p++;
      return { k: 'makeref', e: this.parseUnary() };
    }
    if (t.t === 'op' && (t.v === '++' || t.v === '--')) {
      this.p++;
      return { k: 'preinc', target: this.parseUnary(), op: t.v };
    }
    if (t.t === 'op' && t.v === '~') {
      this.p++;
      return { k: 'bitnot', a: this.parseUnary() };
    }
    return this.parsePostfix(this.parsePrimary());
  }
  parseCallArgsParen() {
    this.expectOp('(');
    const args = [];
    if (!this.isOp(')')) {
      do {
        args.push(this.parseAssign());
      } while (this.eatOp(',') || this.eatOp('=>'));
    }
    this.expectOp(')');
    return args;
  }
  parseLpArgs(allowEmpty = false) {
    const t = this.cur();
    if (t.t === 'op' && [';', ')', ']', '}', ','].includes(t.v)) return [];
    if (t.t === 'eof') return [];
    if (t.t === 'kw' && ['if', 'unless', 'while', 'until', 'for', 'foreach', 'and', 'or'].includes(t.v)) return [];
    if (!allowEmpty && t.t === 'nl') return [];
    const args = [this.parseAssign()];
    while (this.eatOp(',') || this.eatOp('=>')) args.push(this.parseAssign());
    return args;
  }
  parsePrimary() {
    const t = this.cur();
    if (t.t === 'num') {
      this.p++;
      return { k: 'num', v: t.v };
    }
    if (t.t === 'str') {
      this.p++;
      return { k: 'str', v: t.v };
    }
    if (t.t === 'dstr') {
      this.p++;
      return { k: 'interp', parts: t.v };
    }
    if (t.t === 'qw') {
      this.p++;
      return { k: 'qw', items: t.v };
    }
    if (t.t === 'regex') {
      this.p++;
      return { k: 'regex', pat: t.v, flags: t.flags || '' };
    }
    if (t.t === 'subst') {
      this.p++;
      return { k: 'subst', pat: t.v, rep: t.rep, flags: t.flags || '' };
    }
    if (t.t === 'tr') {
      this.p++;
      return { k: 'str', v: '' };
    }
    if (t.t === 'stdin') {
      this.p++;
      return { k: 'stdin' };
    }
    if (t.t === 'var') {
      if (t.sigil === '$#' || t.sigil === '@' || t.sigil === '%') {
        return this.varNode();
      }
      return this.varNode();
    }
    if (t.t === 'deref') {
      this.p++;
      const sig = t.v;
      const inner = this.parsePostfix(this.parsePrimary());
      return { k: 'deref', sigil: sig, e: inner };
    }
    if (t.t === 'op' && t.v === '(') {
      this.p++;
      if (this.eatOp(')')) return { k: 'list', items: [] };
      const items = [this.parseAssign()];
      while (this.eatOp(',') || this.eatOp('=>')) {
        if (this.isOp(')')) break;
        items.push(this.parseAssign());
      }
      this.expectOp(')');
      return items.length === 1 ? { k: 'paren', e: items[0] } : { k: 'list', items };
    }
    if (t.t === 'op' && t.v === '[') {
      this.p++;
      const items = [];
      if (!this.isOp(']')) {
        do {
          if (this.isOp(']')) break;
          items.push(this.parseAssign());
        } while (this.eatOp(',') || this.eatOp('=>'));
      }
      this.expectOp(']');
      return { k: 'aref', items };
    }
    if (t.t === 'op' && t.v === '{') {
      this.p++;
      const pairs = [];
      if (!this.isOp('}')) {
        do {
          if (this.isOp('}')) break;
          pairs.push(this.parseAssign());
        } while (this.eatOp(',') || this.eatOp('=>'));
      }
      this.expectOp('}');
      return { k: 'href', items: pairs };
    }
    if (t.t === 'kw' && t.v === 'sub') {
      this.p++;
      if (this.isOp('{')) {
        const blk = this.parseBlock();
        return { k: 'subanon', body: blk };
      }
      let name = null;
      if (this.cur().t === 'id') {
        name = this.cur().v;
        this.p++;
      }
      const blk = this.parseBlock();
      return { k: 'subexpr', name, body: blk };
    }
    if (t.t === 'kw' && t.v === 'do') {
      this.p++;
      const blk = this.parseBlock();
      return { k: 'do', body: blk.body };
    }
    if (t.t === 'id') {
      const name = t.v;
      const nx = this.peek();
      if (nx.t === 'op' && (nx.v === '=>' || nx.v === '->')) {
        this.p++;
        return { k: 'str', v: name };
      }
      if (LISTOPS.has(name)) {
        this.p++;
        return this.parseListOp(name);
      }
      this.p++;
      if (this.isOp('(')) {
        const args = this.parseCallArgsParen();
        return { k: 'call', name, args };
      }
      return { k: 'call', name, args: [] };
    }
    this.fail(`espressione non valida vicino a ${this.desc()}`);
    return null;
  }
  parseListOp(name) {
    if (BLOCK_OPS.has(name)) {
      let blk = null;
      if (this.isOp('{')) {
        const save = this.p;
        try {
          blk = this.parseBlock();
        } catch (e) {
          this.p = save;
          blk = null;
        }
      }
      if (this.isOp('(')) {
        const args = this.parseCallArgsParen();
        return { k: 'call', name, args, blk };
      }
      const args = this.parseLpArgs();
      return { k: 'call', name, args, blk };
    }
    if (name === 'last' || name === 'next') {
      if (this.cur().t === 'id' && this.cur().v !== 'if' && this.cur().v !== 'unless') this.p++;
      return { k: name };
    }
    if (this.isOp('(')) {
      const args = this.parseCallArgsParen();
      return { k: 'call', name, args };
    }
    if (UNARY_OPS.has(name)) {
      const t = this.cur();
      if (t.t === 'op' && [';', ')', ']', '}', ','].includes(t.v)) return { k: 'call', name, args: [] };
      if (t.t === 'eof') return { k: 'call', name, args: [] };
      if (t.t === 'kw' && ['if', 'unless', 'while', 'until', 'for', 'foreach', 'and', 'or'].includes(t.v)) return { k: 'call', name, args: [] };
      return { k: 'call', name, args: [this.parseUnary()] };
    }
    const args = this.parseLpArgs();
    return { k: 'call', name, args };
  }
  parsePostfix(expr) {
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && t.v === '[') {
        this.p++;
        const idx = this.parseExpr();
        this.expectOp(']');
        if (expr.k === 'var' && expr.sigil === '$') expr = { k: 'aelem', name: expr.name, idx };
        else if (expr.k === 'var' && expr.sigil === '@') expr = { k: 'aelem', name: expr.name, idx };
        else expr = { k: 'index', obj: expr, idx };
        continue;
      }
      if (t.t === 'op' && t.v === '{' && expr.k === 'var' && expr.sigil === '$') {
        this.p++;
        const key = this.parseHashKey();
        this.expectOp('}');
        expr = { k: 'helem', name: expr.name, key };
        continue;
      }
      if (t.t === 'op' && t.v === '{' && expr.k === 'var' && expr.sigil === '%') {
        this.p++;
        const key = this.parseHashKey();
        this.expectOp('}');
        expr = { k: 'helem', name: expr.name, key };
        continue;
      }
      if (t.t === 'op' && t.v === '->') {
        this.p++;
        if (this.isOp('[')) {
          this.p++;
          const idx = this.parseExpr();
          this.expectOp(']');
          expr = { k: 'index', obj: expr, idx };
          continue;
        }
        if (this.isOp('{')) {
          this.p++;
          const key = this.parseHashKey();
          this.expectOp('}');
          expr = { k: 'hindex', obj: expr, key };
          continue;
        }
        if (this.isOp('(')) {
          const args = this.parseCallArgsParen();
          expr = { k: 'invoke', callee: expr, args };
          continue;
        }
        if (this.cur().t === 'id') {
          const name = this.cur().v;
          this.p++;
          if (this.isOp('(')) {
            const args = this.parseCallArgsParen();
            expr = { k: 'mcall', obj: expr, name, args };
          } else expr = { k: 'mcall', obj: expr, name, args: [] };
          continue;
        }
        this.fail("atteso '[', '{' o '(' dopo '->'");
      }
      if (t.t === 'op' && t.v === '(' && expr.k === 'var' && expr.sigil === '&') {
        this.p++;
        const args = this.parseCallArgsParen();
        expr = { k: 'subcall', name: expr.name, args };
        continue;
      }
      return expr;
    }
  }
}

function perlNum(v) {
  if (v === undefined || v === null) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof PArray) return v.items.length;
  if (v instanceof PHash) return 1;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(String(v));
  return m ? Number(m[1]) : 0;
}
function perlStr(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') {
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
    return String(Number(v.toPrecision(15)));
  }
  if (typeof v === 'boolean') return v ? '1' : '';
  if (v instanceof PArray) return v.items.map(perlStr).join('');
  if (v instanceof PHash) {
    const out = [];
    for (const [k, x] of v.map.entries()) {
      out.push(String(k), perlStr(x));
    }
    return out.join('');
  }
  if (v instanceof SubVal) return 'CODE';
  if (v instanceof ScalarRef) return 'SCALAR';
  return String(v);
}
function perlTruthy(v) {
  if (v === undefined || v === null || v === false) return false;
  if (v === true) return true;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v !== '' && v !== '0';
  if (v instanceof PArray) return v.items.length > 0;
  if (v instanceof PHash) return v.map.size > 0;
  return true;
}
function perlScalar(v) {
  if (v instanceof PArray) return v.items.length;
  if (v instanceof PHash) return 1;
  return v;
}

export async function runPerl(code, io) {
  const src = String(code == null ? '' : code).replace(/\r\n?/g, '\n');
  let program;
  try {
    program = new Parser(src).parseProgram();
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: 'compile' };
    throw e;
  }
  const rt = createRuntime(io, { stdin: io.stdin, syncInput: true });
  const fail = (msg) => {
    throw new LangError(msg, 'run', 0);
  };
  let steps = 0;
  let depth = 0;
  const tick = () => {
    steps++;
    if (steps > 2000000) fail('esecuzione interrotta: superato il limite di iterazioni');
  };
  const stdinLines = [];
  let stdinLoaded = false;
  const loadStdin = () => {
    if (stdinLoaded) return;
    stdinLoaded = true;
    const s = String(io.stdin == null ? '' : io.stdin);
    if (s === '') return;
    const lines = s.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    for (const l of lines) stdinLines.push(l + '\n');
  };
  let stdinPos = 0;

  class Env {
    constructor(parent) {
      this.vars = new Map();
      this.parent = parent;
    }
    has(key) {
      for (let e = this; e; e = e.parent) if (e.vars.has(key)) return true;
      return false;
    }
    get(key) {
      for (let e = this; e; e = e.parent) if (e.vars.has(key)) return e.vars.get(key);
      return undefined;
    }
    set(key, v) {
      for (let e = this; e; e = e.parent) {
        if (e.vars.has(key)) {
          e.vars.set(key, v);
          return;
        }
      }
      this.vars.set(key, v);
    }
    declare(key) {
      if (!this.vars.has(key)) this.vars.set(key, undefined);
    }
  }
  const root = new Env(null);
  const subs = new Map();

  const getScalar = (env, name) => env.get('$' + name);
  const setScalar = (env, name, v) => env.set('$' + name, v);
  const getArray = (env, name) => {
    const a = env.get('@' + name);
    if (a instanceof PArray) return a;
    if (a === undefined) {
      const na = new PArray();
      env.set('@' + name, na);
      return na;
    }
    if (a instanceof ScalarRef) {
      const inner = a.get();
      if (inner instanceof PArray) return inner;
    }
    fail(`@${name} non è un array`);
    return null;
  };
  const getHash = (env, name, create = true) => {
    const h = env.get('%' + name);
    if (h instanceof PHash) return h;
    if (h === undefined && create) {
      const nh = new PHash();
      env.set('%' + name, nh);
      return nh;
    }
    if (h === undefined) return null;
    if (h instanceof ScalarRef) {
      const inner = h.get();
      if (inner instanceof PHash) return inner;
    }
    fail(`%${name} non è un hash`);
    return null;
  };

  const toStr = perlStr;
  const toNum = perlNum;
  const truthy = perlTruthy;
  const toList = (v) => {
    if (v === undefined || v === null) return [];
    if (v instanceof PArray) return v.items.slice();
    if (v instanceof PHash) {
      const out = [];
      for (const [k, x] of v.map.entries()) out.push(k, x);
      return out;
    }
    return [v];
  };

  const regexOf = (node, env) => {
    if (node.k === 'regex') return new RegExp(node.pat, (node.flags || '').replace(/g/g, (m, off) => m));
    if (node.k === 'str') return new RegExp(String(node.v), '');
    const v = ev(node, env);
    if (v && v.__regex) return new RegExp(v.pat, v.flags || '');
    return new RegExp(String(v), '');
  };

  class LoopCtl {
    constructor(kind) {
      this.kind = kind;
    }
  }

  const interpPiece = (env, raw) => {
    const t = String(raw).trim();
    const m = /^\$([A-Za-z_]\w*)$/.exec(t);
    if (m) return toStr(getScalar(env, m[1]));
    if (/^-?\d+$/.test(t)) return t;
    if (/^'.*'$/.test(t) || /^".*"$/.test(t)) return t.slice(1, -1);
    return t;
  };
  const ev = (node, env) => {
    switch (node.k) {
      case 'num':
        return node.v;
      case 'str':
        return node.v;
      case 'interp': {
        let out = '';
        for (const part of node.parts) {
          if (typeof part === 'string') out += part;
          else if (part.var === '$') {
            if (part.key !== undefined) {
              const h = env.get('%' + part.name);
              const key = interpPiece(env, part.key);
              out += h instanceof PHash ? toStr(h.map.get(key)) : '';
            } else if (part.idx !== undefined) {
              const arr = env.get('@' + part.name);
              const idx = Math.trunc(toNum(interpPiece(env, part.idx)));
              out += arr instanceof PArray ? toStr(arr.items[idx < 0 ? arr.items.length + idx : idx]) : '';
            } else out += toStr(getScalar(env, part.name));
          }
          else if (part.var === '@') {
            const arr = env.get('@' + part.name);
            out += arr instanceof PArray ? arr.items.map(toStr).join(' ') : '';
          }
        }
        return out;
      }
      case 'qw':
        return new PArray(node.items.slice());
      case 'regex':
        return { __regex: true, pat: node.pat, flags: node.flags };
      case 'subst':
        return { __subst: true, pat: node.pat, rep: node.rep, flags: node.flags };
      case 'paren':
        return ev(node.e, env);
      case 'list': {
        const out = [];
        for (const it of node.items) {
          const v = ev(it, env);
          if (v instanceof PArray) out.push(...v.items);
          else if (v instanceof PHash) out.push(...toList(v));
          else out.push(v);
        }
        return new PArray(out);
      }
      case 'aref': {
        const out = [];
        for (const it of node.items) {
          const v = ev(it, env);
          if (v instanceof PArray) out.push(...v.items);
          else if (v instanceof PHash) out.push(...toList(v));
          else out.push(v);
        }
        const arr = new PArray(out);
        arr.__ref = true;
        return arr;
      }
      case 'href': {
        const h = new PHash();
        let pending;
        let havePending = false;
        for (const it of node.items) {
          const v = ev(it, env);
          if (havePending) {
            h.map.set(toStr(pending), v);
            havePending = false;
          } else {
            pending = v;
            havePending = true;
          }
        }
        if (havePending) h.map.set(toStr(pending), undefined);
        h.__ref = true;
        return h;
      }
      case 'range': {
        const a = toNum(ev(node.lo, env));
        const b = toNum(ev(node.hi, env));
        if (Math.abs(b - a) > 1000000) fail('intervallo troppo grande per la sandbox');
        const out = [];
        if (a <= b) for (let x = a; x <= b; x++) out.push(x);
        else for (let x = a; x >= b; x--) out.push(x);
        return new PArray(out);
      }
      case 'var': {
        const node2 = node;
        if (node2.sigil === '$#') return getArray(env, node2.name).items.length - 1;
        const key = node2.sigil + node2.name;
        if (node2.sigil === '@') {
          const a = env.get(key);
          if (a === undefined) return getArray(env, node2.name);
          return a;
        }
        if (node2.sigil === '%') {
          const h = env.get(key);
          if (h === undefined) return new PHash();
          return h;
        }
        return env.get(key);
      }
      case 'aelem': {
        const arr = getArray(env, node.name);
        const i = Math.trunc(toNum(ev(node.idx, env)));
        if (i < 0) return arr.items[arr.items.length + i];
        return arr.items[i];
      }
      case 'helem': {
        const h = getHash(env, node.name, false);
        const k = toStr(ev(node.key, env));
        return h ? h.map.get(k) : undefined;
      }
      case 'index': {
        const obj = ev(node.obj, env);
        const idx = Math.trunc(toNum(ev(node.idx, env)));
        if (obj instanceof PArray) return idx < 0 ? obj.items[obj.items.length + idx] : obj.items[idx];
        if (typeof obj === 'string') return idx < 0 ? obj[obj.length + idx] : obj[idx];
        if (obj instanceof ScalarRef) {
          const inner = obj.get();
          if (inner instanceof PArray) return idx < 0 ? inner.items[inner.items.length + idx] : inner.items[idx];
        }
        fail('tentativo di indicizzare un valore che non è un array');
        return null;
      }
      case 'hindex': {
        const obj = ev(node.obj, env);
        const k = toStr(ev(node.key, env));
        if (obj instanceof PHash) return obj.map.get(k);
        if (obj instanceof ScalarRef) {
          const inner = obj.get();
          if (inner instanceof PHash) return inner.map.get(k);
        }
        if (obj === undefined) return undefined;
        fail('tentativo di usare un valore che non è un hash');
        return null;
      }
      case 'deref': {
        const v = ev(node.e, env);
        if (!(v instanceof ScalarRef)) fail('tentativo di dereferenziare un valore non valido');
        const inner = v.get();
        if (node.sigil === '@') {
          if (inner instanceof PArray) return inner;
          fail('tentativo di usare un riferimento che non è un array');
        }
        if (node.sigil === '%') {
          if (inner instanceof PHash) return inner;
          fail('tentativo di usare un riferimento che non è un hash');
        }
        return inner;
      }
      case 'makeref': {
        if (node.e.k === 'var') {
          const v = node.e;
          if (v.sigil === '@') return new ScalarRef(() => getArray(env, v.name), null);
          if (v.sigil === '%') return new ScalarRef(() => getHash(env, v.name), null);
          return new ScalarRef(() => env.get('$' + v.name), (val) => env.set('$' + v.name, val));
        }
        return ev(node.e, env);
      }
      case 'bin':
        return binOp(node.op, node.a, node.b, env);
      case 'neg': {
        const v = ev(node.a, env);
        if (v instanceof PArray) return -v.items.length;
        return -toNum(v);
      }
      case 'bitnot':
        return ~Math.trunc(toNum(ev(node.a, env)));
      case 'not':
        return !truthy(ev(node.a, env)) ? 1 : '';
      case 'tern':
        return truthy(ev(node.cond, env)) ? ev(node.a, env) : ev(node.b, env);
      case 'match':
        return doMatch(node, env);
      case 'assign':
        return doAssign(node, env);
      case 'decl': {
        let val;
        if (node.e) val = ev(node.e, env);
        for (let i = 0; i < node.vars.length; i++) {
          const v = node.vars[i];
          if (node.vars.length === 1) {
            if (v.sigil === '$') env.declare('$' + v.name);
            else if (v.sigil === '@') env.declare('@' + v.name);
            else env.declare('%' + v.name);
          } else if (v.sigil === '$') env.declare('$' + v.name);
          else if (v.sigil === '@') env.declare('@' + v.name);
          else env.declare('%' + v.name);
        }
        if (node.e) {
          if (node.vars.length === 1) {
            let one = val;
            if (node.vars[0].sigil === '$' && val instanceof PArray && !val.__ref) one = val.items[0];
            assignTo(node.vars[0], one, env, '=');
          }
          else assignList(node.vars, val, env);
        }
        return node.vars.length === 1 && node.vars[0].sigil === '$' ? env.get('$' + node.vars[0].name) : val;
      }
      case 'listassign':
        return assignList(node.targets, ev(node.e, env), env);
      case 'incdec': {
        const cur = toNum(ev(node.target, env));
        const nv = node.op === '++' ? cur + 1 : cur - 1;
        assignTo(node.target, nv, env, '=');
        return nv;
      }
      case 'preinc': {
        const cur = toNum(ev(node.target, env));
        const nv = node.op === '++' ? cur + 1 : cur - 1;
        assignTo(node.target, nv, env, '=');
        return nv;
      }
      case 'stdin':
        return readStdinLine();
      case 'subanon':
        return new SubVal(null, null, node.body, env, false);
      case 'subexpr':
        return new SubVal(node.name, null, node.body, env, false);
      case 'do': {
        const e2 = new Env(env);
        let last;
        for (const st of node.body) last = runStmt(st, e2);
        return last;
      }
      case 'invoke': {
        const f = ev(node.callee, env);
        if (!(f instanceof SubVal)) fail('tentativo di chiamare un valore che non è una subroutine');
        return callSub(f, node.args.map((a) => ev(a, env)));
      }
      case 'mcall': {
        const obj = ev(node.obj, env);
        if (obj instanceof ScalarRef) {
          const inner = obj.get();
          if (inner instanceof SubVal) return callSub(inner, node.args.map((a) => ev(a, env)));
        }
        if (obj instanceof SubVal) return callSub(obj, node.args.map((a) => ev(a, env)));
        fail(`metodo sconosciuto: ${node.name}`);
        return null;
      }
      case 'call':
        return callNamedFull(node, env);
      default:
        fail('espressione non supportata');
        return null;
    }
  };

  const readStdinAll = () => {
    loadStdin();
    const rest = stdinLines.slice(stdinPos);
    stdinPos = stdinLines.length;
    return new PArray(rest);
  };
  const readStdinLine = () => {
    loadStdin();
    if (stdinPos >= stdinLines.length) return undefined;
    return stdinLines[stdinPos++];
  };

  const assignTo = (target, val, env, op) => {
    const cur = op === '=' ? undefined : ev(target, env);
    const compute = (c) => {
      if (op === '=') return val;
      const base = op.slice(0, -1);
      if (op === '.=') return toStr(c) + toStr(val);
      if (op === 'x=') return toStr(c).repeat(Math.max(0, Math.trunc(toNum(val))));
      if (op === '||=') return truthy(c) ? c : val;
      if (op === '&&=') return truthy(c) ? val : c;
      if (op === '//=') return c === undefined ? val : c;
      if (base === '+') return toNum(c) + toNum(val);
      if (base === '-') return toNum(c) - toNum(val);
      if (base === '*') return toNum(c) * toNum(val);
      if (base === '/') {
        const d = toNum(val);
        if (d === 0) fail('divisione per zero');
        return toNum(c) / d;
      }
      if (base === '%') return toNum(c) % toNum(val);
      if (base === '**') return Math.pow(toNum(c), toNum(val));
      fail(`operatore di assegnazione non supportato: ${op}`);
      return val;
    };
    if (target.k === 'var') {
      if (target.sigil === '$#') {
        const arr = getArray(env, target.name);
        const n = Math.trunc(toNum(val));
        arr.items.length = n + 1;
        return n;
      }
      if (target.sigil === '$') {
        setScalar(env, target.name, compute(cur));
        return env.get('$' + target.name);
      }
      if (target.sigil === '@') {
        let items;
        if (op === '=') items = toList(val);
        else {
          const arr = getArray(env, target.name);
          if (op === '.=' || op === 'x=') items = toList(compute(arr));
          else fail('operatore non supportato su array');
        }
        if (val instanceof PArray && items.length === val.items.length && op === '=') env.set('@' + target.name, val);
        else env.set('@' + target.name, new PArray(items));
        return env.get('@' + target.name);
      }
      if (target.sigil === '%') {
        const h = new PHash();
        const items = toList(val);
        for (let i = 0; i + 1 < items.length; i += 2) h.map.set(toStr(items[i]), items[i + 1]);
        env.set('%' + target.name, h);
        return h;
      }
    }
    if (target.k === 'aelem') {
      const arr = getArray(env, target.name);
      const i = Math.trunc(toNum(ev(target.idx, env)));
      const pos = i < 0 ? arr.items.length + i : i;
      if (op === '=' && pos >= arr.items.length) arr.items.length = pos + 1;
      arr.items[pos] = compute(cur);
      return arr.items[pos];
    }
    if (target.k === 'helem') {
      const h = getHash(env, target.name);
      const k = toStr(ev(target.key, env));
      const nv = compute(cur);
      h.map.set(k, nv);
      return nv;
    }
    if (target.k === 'index' || target.k === 'hindex') {
      const setter = assignThroughRef(target, env);
      if (setter) return setter(compute(cur === undefined && op !== '=' ? ev(target, env) : cur));
      return null;
    }
    if (target.k === 'paren' || target.k === 'deref') {
      const setter = assignThroughRef(target, env);
      if (setter) return setter(compute(cur));
    }
    fail('assegnazione non valida');
    return val;
  };
  const assignThroughRef = (target, env) => {
    if (target.k === 'deref' && target.sigil === '$') {
      const ref = ev(target.e, env);
      if (ref instanceof ScalarRef && ref.set) return (v) => {
        ref.set(v);
        return v;
      };
    }
    if (target.k === 'index' && target.obj.k === 'var') {
      const arr = getArray(env, target.obj.name);
      const idxN = target.idx;
      return (v) => {
        const i = Math.trunc(toNum(ev(idxN, env)));
        const pos = i < 0 ? arr.items.length + i : i;
        if (pos >= arr.items.length) arr.items.length = pos + 1;
        arr.items[pos] = v;
        return v;
      };
    }
    if (target.k === 'index' && (target.obj.k === 'deref' || target.obj.k === 'var')) {
      const arr = ev(target.obj, env);
      const idxN = target.idx;
      if (arr instanceof PArray) {
        return (v) => {
          const i = Math.trunc(toNum(ev(idxN, env)));
          const pos = i < 0 ? arr.items.length + i : i;
          if (pos >= arr.items.length) arr.items.length = pos + 1;
          arr.items[pos] = v;
          return v;
        };
      }
    }
    if (target.k === 'hindex') {
      const h = ev(target.obj, env);
      const keyN = target.key;
      if (h instanceof PHash) {
        return (v) => {
          h.map.set(toStr(ev(keyN, env)), v);
          return v;
        };
      }
    }
    if (target.k === 'deref' && target.sigil === '@') {
      const arr = ev(target.e, env);
      if (arr instanceof ScalarRef) {
        const inner = arr.get();
        if (inner instanceof PArray) return (v) => {
          inner.items = toList(v);
          return v;
        };
      }
    }
    void env;
    return null;
  };
  const assignList = (targets, val, env) => {
    const items = toList(val);
    let ai = 0;
    for (const t of targets) {
      if (t.k === 'decl') {
        const d = t;
        if (d.vars.length === 1) {
          assignList(d.vars, new PArray(items.slice(ai)), env);
          ai = items.length;
        } else {
          assignList(d.vars, new PArray(items.slice(ai)), env);
          ai = items.length;
        }
        continue;
      }
      if (t.k === 'var' && t.sigil === '@') {
        env.set('@' + t.name, new PArray(items.slice(ai)));
        ai = items.length;
        continue;
      }
      if (t.k === 'var' && t.sigil === '%') {
        const h = new PHash();
        const rest = items.slice(ai);
        for (let i = 0; i + 1 < rest.length; i += 2) h.map.set(toStr(rest[i]), rest[i + 1]);
        env.set('%' + t.name, h);
        ai = items.length;
        continue;
      }
      const v = ai < items.length ? items[ai++] : undefined;
      if (t.k === 'var' && t.sigil === '$') {
        setScalar(env, t.name, v);
      } else assignTo(t, v, env, '=');
    }
    return targets.length === 1 && targets[0].k === 'var' ? env.get('$' + targets[0].name) : new PArray(items);
  };
  const doAssign = (node, env) => {
    const val = ev(node.e, env);
    return assignTo(node.target, val, env, node.op);
  };
  const doMatch = (node, env) => {
    const rhsNode = node.rhs;
    const getTarget = () => {
      if (node.lhs.k === 'var' && node.lhs.name === '') return env.get('$_');
      return ev(node.lhs, env);
    };
    const targetStr = toStr(getTarget());
    if (rhsNode.k === 'subst') {
      let flags = rhsNode.flags || '';
      const re = new RegExp(rhsNode.pat, flags.replace(/g/g, '') + (flags.includes('g') ? 'g' : ''));
      let count = 0;
      const rep = rhsNode.rep;
      const out = targetStr.replace(re, (...m) => {
        count++;
        let r = rep;
        r = r.replace(/\$(\d+)/g, (mm, n) => (m[Number(n)] === undefined ? '' : m[Number(n)]));
        r = r.replace(/\$\{(\w+)\}|\$([A-Za-z_]\w*)/g, (mm, a, b) => {
          const name = a || b;
          const val = env.get('$' + name);
          return val === undefined ? '' : toStr(val);
        });
        return r;
      });
      if (count > 0 || flags.includes('g')) {
        if (node.lhs.k === 'var' && node.lhs.name === '') env.set('$_', out);
        else assignTo(node.lhs, out, env, '=');
      }
      return flags.includes('g') ? count : count > 0 ? 1 : '';
    }
    if (rhsNode.k === 'tr') return 0;
    const re = regexOf(rhsNode, env);
    const matched = re.test(targetStr);
    return node.neg ? (matched ? '' : 1) : matched ? 1 : '';
  };
  const binOp = (op, aNode, bNode, env) => {
    if (op === '&&') {
      const a = ev(aNode, env);
      return truthy(a) ? ev(bNode, env) : a;
    }
    if (op === '||') {
      const a = ev(aNode, env);
      return truthy(a) ? a : ev(bNode, env);
    }
    if (op === '//') {
      const a = ev(aNode, env);
      return a === undefined ? ev(bNode, env) : a;
    }
    const a = ev(aNode, env);
    const b = ev(bNode, env);
    if (op === '.') return toStr(a) + toStr(b);
    if (op === 'x') {
      const s = toStr(a);
      const n = Math.max(0, Math.trunc(toNum(b)));
      if (s.length * n > 10000000) fail('ripetizione troppo grande per la sandbox');
      return s.repeat(n);
    }
    if (op === '+') return toNum(a) + toNum(b);
    if (op === '-') return toNum(a) - toNum(b);
    if (op === '*') return toNum(a) * toNum(b);
    if (op === '/') {
      const d = toNum(b);
      if (d === 0) fail('divisione per zero');
      return toNum(a) / d;
    }
    if (op === '%') {
      const d = toNum(b);
      if (d === 0) fail('divisione per zero');
      return toNum(a) % d;
    }
    if (op === '**') return Math.pow(toNum(a), toNum(b));
    if (op === '==') return toNum(a) === toNum(b) ? 1 : '';
    if (op === '!=') return toNum(a) !== toNum(b) ? 1 : '';
    if (op === '<=>') return toNum(a) < toNum(b) ? -1 : toNum(a) > toNum(b) ? 1 : 0;
    if (op === '<') return toNum(a) < toNum(b) ? 1 : '';
    if (op === '>') return toNum(a) > toNum(b) ? 1 : '';
    if (op === '<=') return toNum(a) <= toNum(b) ? 1 : '';
    if (op === '>=') return toNum(a) >= toNum(b) ? 1 : '';
    if (op === 'eq' || STR_CMP[op] === '==') return toStr(a) === toStr(b) ? 1 : '';
    if (op === 'ne') return toStr(a) !== toStr(b) ? 1 : '';
    if (op === 'lt') return toStr(a) < toStr(b) ? 1 : '';
    if (op === 'gt') return toStr(a) > toStr(b) ? 1 : '';
    if (op === 'le') return toStr(a) <= toStr(b) ? 1 : '';
    if (op === 'ge') return toStr(a) >= toStr(b) ? 1 : '';
    if (op === 'cmp') return toStr(a) < toStr(b) ? -1 : toStr(a) > toStr(b) ? 1 : 0;
    fail(`operatore non supportato: ${op}`);
    return undefined;
  };

  const runSubBody = (sub, args, env) => {
    depth++;
    if (depth > 400) fail('esecuzione interrotta: ricorsione troppo profonda');
    const fenv = new Env(sub.env || root);
    fenv.vars.set('@_', new PArray(args));
    fenv.vars.set('$_', env.get('$_'));
    try {
      if (sub.body && sub.body.k === 'block') {
        let last;
        for (const st of sub.body.body) last = runStmt(st, fenv);
        return last;
      }
      if (sub.body && sub.body.k === 'expr') return ev(sub.body.e, fenv);
      return undefined;
    } catch (e) {
      if (e instanceof ReturnErr) return e.v;
      throw e;
    } finally {
      depth--;
    }
  };
  const callSub = (sub, args) => runSubBody(sub, args, root);

  const callNamed = (name, argNodes, blkNode, env) => {
    if (name === 'return') {
      const args = argNodes.map((a) => ev(a, env));
      throw new ReturnErr(args.length === 0 ? undefined : args.length === 1 ? args[0] : new PArray(args.flatMap(toList)));
    }
    if (name === 'print' || name === 'say') {
      const args = argNodes.length ? argNodes.map((a) => ev(a, env)) : [env.get('$_')];
      let out = '';
      for (const a of args) out += a instanceof PArray ? a.items.map(toStr).join('') : toStr(a);
      if (name === 'say') out += '\n';
      rt.write(out);
      return 1;
    }
    if (name === 'printf') {
      const args = argNodes.map((a) => ev(a, env));
      const fmt = toStr(args[0]);
      let vi = 1;
      rt.write(fmt.replace(/%%|%(-)?(\d+)?(?:\.(\d+))?([sdifgeExXo])/g, (m, left, width, prec, conv) => {
        if (m === '%%') return '%';
        const v = args[vi++];
        let s;
        if (conv === 's') s = toStr(v);
        else if (conv === 'd' || conv === 'i') s = String(Math.trunc(toNum(v)));
        else if (conv === 'x' || conv === 'X') {
          s = Math.trunc(toNum(v)).toString(16);
          if (conv === 'X') s = s.toUpperCase();
        } else if (conv === 'o') s = Math.trunc(toNum(v)).toString(8);
        else s = toNum(v).toFixed(prec !== undefined ? Number(prec) : 6);
        if (width) {
          const w = Number(width);
          s = left ? s.padEnd(w) : s.padStart(w);
        }
        return s;
      }));
      return 1;
    }
    if (name === 'sprintf') {
      const args = argNodes.map((a) => ev(a, env));
      const fmt = args[0];
      return rt.formatPrintf(toStr(fmt), args.slice(1).map((v) => (v instanceof PArray ? v.items : v)));
    }
    if (name === 'die' || name === 'warn') {
      const args = argNodes.map((a) => toStr(ev(a, env)));
      const msg = args.join('') || 'Died';
      if (name === 'warn') {
        rt.push('warn', msg);
        return 1;
      }
      fail(msg + ' at main.pl line ' + (argNodes[0] ? 1 : 1) + '.');
    }
    if (name === 'push' || name === 'unshift') {
      const args = argNodes.map((a) => ev(a, env));
      const arr = args[0] instanceof ScalarRef ? args[0].get() : args[0];
      if (!(arr instanceof PArray)) fail(`${name}: il primo argomento deve essere un array`);
      const vals = args.slice(1).flatMap(toList);
      if (name === 'push') arr.items.push(...vals);
      else arr.items.unshift(...vals);
      return arr.items.length;
    }
    if (name === 'pop' || name === 'shift') {
      const args = argNodes.map((a) => ev(a, env));
      let arr;
      if (!args.length) {
        arr = getArray(env, '_');
      } else arr = args[0] instanceof ScalarRef ? args[0].get() : args[0];
      if (!(arr instanceof PArray)) fail(`${name}: argomento deve essere un array`);
      const v = name === 'pop' ? arr.items.pop() : arr.items.shift();
      return v;
    }
    if (name === 'splice') {
      const args = argNodes.map((a) => ev(a, env));
      const arr = args[0];
      if (!(arr instanceof PArray)) fail('splice: argomento deve essere un array');
      const off = args.length > 1 ? toNum(args[1]) : 0;
      const start = off < 0 ? Math.max(0, arr.items.length + off) : off;
      const removed = args.length > 2 ? arr.items.splice(start, toNum(args[2]), ...args.slice(3).flatMap(toList)) : arr.items.splice(start);
      return new PArray(removed);
    }
    const args = argNodes.map((a) => ev(a, env));
    const ctx = { name, env, blkNode, blk: null };
    return builtin(name, args, ctx);
  };

  const parseRegexNode = (blkNode, env) => {
    const body = blkNode.k === 'block' ? blkNode.body : blkNode.body;
    if (body.length === 1 && body[0].k === 'expr' && body[0].e.k === 'match') return body[0].e;
    if (body.length === 1 && body[0].k === 'expr' && body[0].e.k === 'regex') {
      const reNode = body[0].e;
      return { k: 'match', neg: false, lhs: { k: 'var', sigil: '$', name: '_' }, rhs: reNode };
    }
    if (body.length === 1 && body[0].k === 'expr' && body[0].e.k === 'str') {
      return { k: 'match', neg: false, lhs: { k: 'var', sigil: '$', name: '_' }, rhs: body[0].e };
    }
    return null;
  };

  const runBlk = (blkNode, env, item, itemKey) => {
    if (!blkNode) fail('blocco richiesto');
    const benv = new Env(env);
    benv.vars.set('$_', item);
    benv.vars.set('$a', benv.vars.get('$a'));
    if (itemKey !== undefined) benv.vars.set('$b', itemKey);
    let last;
    for (const st of blkNode.body) last = runStmt(st, benv);
    return last;
  };

  const callBuiltinWithBlock = (name, argNodes, blkNode, env) => {
    if (name === 'grep' || name === 'map') {
      const items = argNodes.flatMap((a) => toList(ev(a, env)));
      const reNode = blkNode ? parseRegexNode(blkNode, env) : null;
      const out = [];
      items.forEach((it, idx) => {
        benvSet(env, it);
        const benv = new Env(env);
        benv.vars.set('$_', it);
        let keep;
        if (reNode) keep = truthy(doMatch(reNode, benv));
        else {
          let last;
          for (const st of blkNode.body) last = runStmt(st, benv);
          keep = last;
        }
        if (name === 'grep') {
          if (truthy(keep)) out.push(it);
        } else {
          if (keep instanceof PArray) out.push(...keep.items);
          else out.push(keep);
        }
        void idx;
      });
      return new PArray(out);
    }
    if (name === 'sort') {
      let cmp = blkNode;
      let items;
      if (cmp) {
        items = argNodes.length ? argNodes.flatMap((a) => toList(ev(a, env))) : getArray(env, '_').items.slice();
      } else if (argNodes.length) {
        items = argNodes.flatMap((a) => toList(ev(a, env)));
      } else items = getArray(env, '_').items.slice();
      if (!cmp) return new PArray(items.map(toStr).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)).map((s, i) => s));
      const wrapped = items.map((v) => ({ v }));
      wrapped.sort((A, B) => {
        const benv = new Env(env);
        benv.vars.set('$a', A.v);
        benv.vars.set('$b', B.v);
        let last;
        for (const st of cmp.body) last = runStmt(st, benv);
        return toNum(last);
      });
      return new PArray(wrapped.map((w) => w.v));
    }
    return null;
  };
  const benvSet = () => undefined;

  const builtin = (name, args, ctx) => {
    const env = ctx.env;
    switch (name) {
      case 'scalar':
        return perlScalar(args[0]);
      case 'defined':
        return args[0] !== undefined ? 1 : '';
      case 'ref':
        return '';
      case 'length': {
        const v = args.length ? args[0] : env.get('$_');
        if (v instanceof PArray) return v.items.length;
        if (v instanceof PHash) return v.map.size;
        return toStr(v).length;
      }
      case 'uc':
        return toStr(args[0]).toUpperCase();
      case 'lc':
        return toStr(args[0]).toLowerCase();
      case 'ucfirst':
        return toStr(args[0]).replace(/^./, (c) => c.toUpperCase());
      case 'lcfirst':
        return toStr(args[0]).replace(/^./, (c) => c.toLowerCase());
      case 'chomp':
      case 'chop': {
        const hint = args.length ? args[0] : undefined;
        if (args.length === 0) {
          const cur = env.get('$_');
          const s = toStr(cur);
          const nv = name === 'chomp' ? s.replace(/\r?\n$/, '') : s.slice(0, -1);
          env.set('$_', nv);
          return nv === '' && cur === undefined ? 0 : name === 'chomp' ? (nv.length < s.length ? 1 : 0) : (s.length ? 1 : 0);
        }
        const s = toStr(hint);
        const nv = name === 'chomp' ? s.replace(/\r?\n$/, '') : s.slice(0, -1);
        if (args[0] !== nv) {
          assignTo(ctx.matchTarget || { k: 'var', sigil: '$', name: '_' }, nv, env, '=');
        }
        return name === 'chomp' ? (nv.length < s.length ? 1 : 0) : (s.length ? 1 : 0);
      }
      case 'substr': {
        const s = toStr(args[0]);
        const off = toNum(args[1]);
        const start = off < 0 ? Math.max(0, s.length + off) : off;
        if (args.length >= 3) {
          const l = toNum(args[2]);
          return l < 0 ? s.slice(start, s.length + l) : s.slice(start, start + l);
        }
        return s.slice(start);
      }
      case 'index': {
        const i = toStr(args[0]).indexOf(toStr(args[1]), args.length > 2 ? toNum(args[2]) : 0);
        return i < 0 ? -1 : i;
      }
      case 'rindex': {
        const i = toStr(args[0]).lastIndexOf(toStr(args[1]));
        return i;
      }
      case 'abs':
        return Math.abs(toNum(args[0]));
      case 'int':
        return Math.trunc(toNum(args[0]));
      case 'sqrt':
        return Math.sqrt(toNum(args[0]));
      case 'rand': {
        const r = seededRand();
        return args.length ? r * toNum(args[0]) : r;
      }
      case 'srand':
        seededRand(args.length ? toNum(args[0]) : 1);
        return 1;
      case 'chr':
        return String.fromCharCode(Math.trunc(toNum(args[0])));
      case 'ord':
        return toStr(args[0]).charCodeAt(0) || 0;
      case 'join': {
        const sep = toStr(args[0]);
        const rest = args.slice(1).flatMap(toList);
        return rest.map(toStr).join(sep);
      }
      case 'split': {
        const sep = args[0];
        const s = toStr(args.length > 1 ? args[1] : env.get('$_'));
        if (sep && sep.__regex) {
          const re = new RegExp(sep.pat, sep.flags || '');
          return new PArray(s.split(re));
        }
        if (sep instanceof PArray) {
          const items = [];
          let cur = s;
          for (let i = 0; i < sep.items.length; i++) {
            const d = toStr(sep.items[i]);
            const at = cur.indexOf(d);
            if (at < 0) break;
            items.push(cur.slice(0, at));
            cur = cur.slice(at + d.length);
          }
          items.push(cur);
          return new PArray(items);
        }
        const d = toStr(sep);
        if (d === ' ') return new PArray(s.trim().split(/\s+/).filter(Boolean));
        if (d === '') return new PArray(s.split(''));
        return new PArray(s.split(d));
      }
      case 'reverse': {
        if (!args.length) return new PArray(getArray(env, '_').items.slice().reverse());
        const v = args[0];
        if (v instanceof PArray) return new PArray(v.items.slice().reverse());
        return toStr(v).split('').reverse().join('');
      }
      case 'keys': {
        const h = args[0];
        if (!(h instanceof PHash)) fail('keys: argomento deve essere un hash');
        return new PArray([...h.map.keys()]);
      }
      case 'values': {
        const h = args[0];
        if (!(h instanceof PHash)) fail('values: argomento deve essere un hash');
        return new PArray([...h.map.values()]);
      }
      case 'each': {
        const h = args[0];
        if (!(h instanceof PHash)) fail('each: argomento deve essere un hash');
        if (h.__iter === undefined) h.__iter = 0;
        const entries = [...h.map.entries()];
        if (h.__iter >= entries.length) {
          h.__iter = 0;
          return new PArray([]);
        }
        const e = entries[h.__iter++];
        return new PArray([e[0], e[1]]);
      }
      case 'exists': {
        if (args[0] instanceof PHash) return args.length > 1 ? (args[0].map.has(toStr(args[1])) ? 1 : '') : 1;
        return '';
      }
      case 'delete': {
        if (args[0] instanceof PHash) return 1;
        return args[args.length - 1];
      }
      case 'wantarray':
        return '';
      case 'time':
        return Math.floor(Date.now() / 1000);
      case 'open':
      case 'close':
      case 'binmode':
      case 'stat':
      case 'eof':
        return '';
      default:
        if (subs.has(name)) return callSub(subs.get(name), args);
        fail(`funzione non definita: ${name}`);
        return undefined;
    }
  };
  let randState = 123456789;
  const seededRand = (seed) => {
    if (seed !== undefined) randState = Math.trunc(seed) || 1;
    randState = (randState * 1103515245 + 12345) & 0x7fffffff;
    return randState / 0x80000000;
  };
  let lastChompTarget = null;
  void lastChompTarget;

  const callNamedFull = (node, env) => {
    const name = node.name;
    if (BLOCK_OPS.has(name) || node.blk) return callBuiltinWithBlock(name, node.args, node.blk, env);
    if (name === 'chomp' || name === 'chop') {
      if (node.args.length === 1) {
        const arg = node.args[0];
        const cur = ev(arg, env);
        const s = toStr(cur);
        const nv = name === 'chomp' ? s.replace(/\r?\n$/, '') : s.slice(0, -1);
        if (nv !== s) assignTo(arg, nv, env, '=');
        return name === 'chomp' ? (nv.length < s.length ? 1 : 0) : (s.length ? 1 : 0);
      }
      if (node.args.length === 0) {
        const cur = env.get('$_');
        const s = toStr(cur);
        const nv = name === 'chomp' ? s.replace(/\r?\n$/, '') : s.slice(0, -1);
        env.set('$_', nv);
        return name === 'chomp' ? (nv.length < s.length ? 1 : 0) : (s.length ? 1 : 0);
      }
    }
    if (name === 'delete' && node.args.length === 1) {
      const arg = node.args[0];
      if (arg.k === 'helem') {
        const h = getHash(env, arg.name, false);
        const k = toStr(ev(arg.key, env));
        if (h) h.map.delete(k);
        return undefined;
      }
    }
    if (name === 'exists' && node.args.length === 1) {
      const arg = node.args[0];
      if (arg.k === 'helem') {
        const h = getHash(env, arg.name, false);
        const k = toStr(ev(arg.key, env));
        return h && h.map.has(k) ? 1 : '';
      }
    }
    return callNamed(name, node.args, node.blk, env);
  };

  const origEv = ev;
  void origEv;
  const evNode = (node, env) => {
    if (node.k === 'call' && (node.blk || BLOCK_OPS.has(node.name) || node.name === 'chomp' || node.name === 'chop' || node.name === 'delete' || node.name === 'exists')) return callNamedFull(node, env);
    return ev(node, env);
  };
  void evNode;

  const runStmt = (st, env) => {
    switch (st.k) {
      case 'expr':
        return ev(st.e, env);
      case 'block': {
        const benv = new Env(env);
        let last;
        for (const s2 of st.body) last = runStmt(s2, benv);
        return last;
      }
      case 'if': {
        const c = truthy(evalAny(st.cond, env));
        if (st.unless ? !c : c) return runStmt(st.then, env);
        if (st.else) return runStmt(st.else, env);
        return undefined;
      }
      case 'while': {
        let last;
        for (;;) {
          tick();
          const c = truthy(evalAny(st.cond, env));
          if (st.until ? c : !c) break;
          try {
            last = runStmt(st.body, env);
          } catch (e) {
            if (e instanceof LoopCtl && e.kind === 'next') continue;
            if (e instanceof LoopCtl && e.kind === 'last') break;
            throw e;
          }
        }
        return last;
      }
      case 'cfor': {
        const fenv = new Env(env);
        if (st.init) {
          if (st.init.k === 'comma2' || st.init.k === 'decl' || st.init.k === 'assign' || st.init.k === 'listassign' || st.init.k === 'expr') runStmtOrExpr(st.init, fenv);
          else ev(st.init, fenv);
        }
        let last;
        for (;;) {
          tick();
          if (st.cond && !truthy(evalAny(st.cond, fenv))) break;
          try {
            last = runStmt(st.body, fenv);
          } catch (e) {
            if (e instanceof LoopCtl && e.kind === 'next') {
              if (st.step) evalAny(st.step, fenv);
              continue;
            }
            if (e instanceof LoopCtl && e.kind === 'last') break;
            throw e;
          }
          if (st.step) evalAny(st.step, fenv);
        }
        return last;
      }
      case 'foreach': {
        const lnode = st.list;
        const listVal = lnode === null ? new PArray([env.get('$_')]) : evalAny(lnode, env);
        const items = lnode === null ? [env.get('$_')] : toList(listVal);
        let last;
        for (const it of items) {
          tick();
          if (!st.vars) env.set('$_', it);
          else if (st.vars.length === 1) assignTo(st.vars[0], it, env, '=');
          else assignList(st.vars, it instanceof PArray ? it : new PArray([it]), env);
          try {
            last = runStmt(st.body, env);
          } catch (e) {
            if (e instanceof LoopCtl && e.kind === 'next') continue;
            if (e instanceof LoopCtl && e.kind === 'last') break;
            throw e;
          }
        }
        return last;
      }
      case 'for2':
        return undefined;
      case 'subdef': {
        const sub = new SubVal(st.name, null, st.body, env, false);
        subs.set(st.name, sub);
        env.set('&' + st.name, sub);
        return sub;
      }
      case 'last':
        throw new LoopCtl('last');
      case 'next':
        throw new LoopCtl('next');
      case 'do': {
        const denv = new Env(env);
        let last;
        for (const s2 of st.body) last = runStmt(s2, denv);
        return last;
      }
      default:
        return evalAny(st, env);
    }
  };
  const runStmtOrExpr = (node, env) => {
    if (node.k === 'decl' || node.k === 'assign' || node.k === 'listassign') return ev(node, env);
    if (node.k === 'comma2') {
      runStmtOrExpr(node.a, env);
      return ev(node.b, env);
    }
    return ev(node, env);
  };
  const evalAny = (node, env) => (node.k === 'call' && (node.blk || BLOCK_OPS.has(node.name) || node.name === 'chomp' || node.name === 'chop' || node.name === 'delete' || node.name === 'exists') ? callNamedFull(node, env) : ev(node, env));

  try {
    for (const st of program) runStmt(st, root);
  } catch (e) {
    rt.flush();
    if (e instanceof ReturnErr) return { ok: true, result: null, error: null, phase: 'run' };
    if (e instanceof LoopCtl) return { ok: false, result: null, error: 'errore: last/next fuori da un ciclo', phase: 'run' };
    if (e instanceof LangError) return { ok: false, result: null, error: e.phase === 'compile' ? e.message : `errore: ${e.message}`, phase: e.phase };
    if (e instanceof RangeError && /call stack/.test(e.message)) return { ok: false, result: null, error: 'errore: esecuzione interrotta: ricorsione troppo profonda', phase: 'run' };
    throw e;
  }
  rt.flush();
  return { ok: true, result: null, error: null, phase: 'run' };
}

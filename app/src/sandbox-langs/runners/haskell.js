import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const FILE = 'Main.hs';
const KWS = new Set(['module', 'where', 'import', 'qualified', 'as', 'hiding', 'data', 'newtype', 'type', 'deriving', 'class', 'instance', 'let', 'in', 'if', 'then', 'else', 'case', 'of', 'do', 'infix', 'infixl', 'infixr', 'default', 'foreign']);
const OPCHARS = '!#$%&*+./<=>?@\\^|-~:';
const RESERVED_OP = new Set(['..', '::', '=', '\\', '|', '<-', '->', '@', '~', '=>']);

function tokenize(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const n = src.length;
  const push = (t, v, start) => toks.push({ t, v, line, col: start - lineStart + 1 });
  const readString = (start) => {
    const startLine = line;
    let j = i + 1;
    let out = '';
    while (j < n) {
      const c = src[j];
      if (c === '"') {
        i = j + 1;
        return out;
      }
      if (c === '\\') {
        const nx = src[j + 1];
        const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", 0: '\0', a: '\x07', b: '\b', f: '\f', v: '\v' };
        if (nx === 'x') {
          const h = /^[0-9a-fA-F]+/.exec(src.slice(j + 2));
          if (h) {
            out += String.fromCharCode(parseInt(h[0], 16));
            j += 2 + h[0].length;
            continue;
          }
        }
        if (nx === '&') {
          const m = /^&([A-Za-z]+);/.exec(src.slice(j + 1));
          if (m) {
            const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
            out += named[m[1]] || '';
            j += 1 + m[0].length;
            continue;
          }
        }
        if (/\s/.test(nx || '')) {
          const m = /^\s+\\/.exec(src.slice(j));
          if (m) {
            j += m[0].length + 1;
            continue;
          }
        }
        out += Object.prototype.hasOwnProperty.call(map, nx) ? map[nx] : nx === undefined ? '' : nx;
        if (nx === '\n') line++;
        j += 2;
        continue;
      }
      if (c === '\n') line++;
      out += c;
      j++;
    }
    throw new LangError(`${FILE}:${startLine}: errore: stringa non chiusa`, 'compile', 0);
  };
  while (i < n) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      i++;
      lineStart = i;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '-' && src[i + 1] === '-' && !(src[i + 2] && OPCHARS.includes(src[i + 2]) && src[i + 2] !== '-')) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '{' && src[i + 1] === '-') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === '{' && src[i + 1] === '-') {
          depth++;
          i += 2;
        } else if (src[i] === '-' && src[i + 1] === '}') {
          depth--;
          i += 2;
        } else {
          if (src[i] === '\n') {
            line++;
            lineStart = i + 1;
          }
          i++;
        }
      }
      if (depth > 0) throw new LangError(`${FILE}:${line}: errore: commento a blocchi non chiuso`, 'compile', 0);
      continue;
    }
    if (ch === '`') {
      const start = i;
      const end = src.indexOf('`', i + 1);
      if (end < 0) throw new LangError(`${FILE}:${line}: errore: backtick non chiuso`, 'compile', 0);
      const fname = src.slice(i + 1, end).trim();
      push('op', '`' + fname + '`', start);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      const s = readString(start);
      toks.push({ t: 'str', v: s, line, col: start - lineStart + 1 });
      continue;
    }
    if (ch === "'" && /^'(\\.|[^'\\])'/.test(src.slice(i))) {
      const start = i;
      const m = /^'(\\.|[^'\\])'/.exec(src.slice(i));
      const raw = m[1];
      const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', 0: '\0' };
      push('char', raw.length === 2 ? Object.prototype.hasOwnProperty.call(map, raw[1]) ? map[raw[1]] : raw[1] : raw, start);
      i += m[0].length;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      const m = /^(0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+|\d+\.\d+(?:[eE][+-]?\d+)?|\d+(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
      const raw = m[0];
      let v;
      if (/^0x/i.test(raw)) v = parseInt(raw.slice(2), 16);
      else if (/^0o/i.test(raw)) v = parseInt(raw.slice(2), 8);
      else if (/^0b/i.test(raw)) v = parseInt(raw.slice(2), 2);
      else v = /[.eE]/.test(raw) ? parseFloat(raw) : parseInt(raw, 10);
      push('num', v, start);
      i += raw.length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      const m = /^[A-Za-z_][A-Za-z0-9_']*/.exec(src.slice(i));
      const name = m[0];
      if (name === '_') push('wild', '_', start);
      else if (KWS.has(name)) push('kw', name, start);
      else if (/^[A-Z]/.test(name)) push('con', name, start);
      else push('id', name, start);
      i += name.length;
      continue;
    }
    if (OPCHARS.includes(ch)) {
      const start = i;
      let j = i;
      while (j < n && OPCHARS.includes(src[j])) j++;
      push('op', src.slice(i, j), start);
      i = j;
      continue;
    }
    if ('()[]{},;'.includes(ch)) {
      push('op', ch, i);
      i++;
      continue;
    }
    throw new LangError(`${FILE}:${line}: errore: carattere non riconosciuto '${ch}'`, 'compile', 0);
  }
  return toks;
}

function layout(toks) {
  const out = [];
  const stack = [];
  let lastTokLine = 1;
  const open = (kind, ln) => {
    out.push({ t: 'op', v: '{', line: ln || 1 });
    stack.push({ col: 0, kind, started: false });
  };
  const close = () => {
    stack.pop();
    out.push({ t: 'op', v: '}', line: lastTokLine });
  };
  if (!toks.length) return out;
  open('top', toks[0].line);
  stack[0].col = toks[0].col;
  stack[0].started = true;
  let lastLine = toks[0].line;
  let prevIdx = -1;
  let moduleHeader = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    lastTokLine = t.line;
    if (t.t === 'kw' && t.v === 'in') {
      while (stack.length > 1 && stack[stack.length - 1].kind === 'let' && !stack[stack.length - 1].started) close();
    }
    if (t.t === 'kw' && t.v === 'where' && stack.length > 1) {
      const topK = stack[stack.length - 1];
      if ((topK.kind === 'do' || topK.kind === 'of') && t.col === topK.col && topK.started) close();
    }
    if (t.line !== lastLine) {
      lastLine = t.line;
      while (stack.length && t.col < stack[stack.length - 1].col) close();
      const top = stack[stack.length - 1];
      if (top && t.col === top.col) {
        if (top.started) out.push({ t: 'op', v: ';', line: t.line });
        else top.started = true;
      }
    }
    if (t.t === 'kw' && t.v === 'in') {
      if (stack.length > 1 && stack[stack.length - 1].kind === 'let' && stack[stack.length - 1].started) close();
    }
    out.push(t);
    prevIdx = i;
    if (t.t === 'kw' && t.v === 'module') moduleHeader = true;
    if (t.t === 'kw' && moduleHeader && t.v === 'where') {
      moduleHeader = false;
      continue;
    }
    if (t.t === 'kw' && ['where', 'let', 'do', 'of'].includes(t.v)) {
      let j = i + 1;
      if (j < toks.length) {
        const nt = toks[j];
        if (nt.t === 'op' && nt.v === '{') continue;
        const enclosing = stack.length ? stack[stack.length - 1].col : 0;
        if (nt.col > enclosing) {
          open(t.v, nt.line);
          stack[stack.length - 1].col = nt.col;
          stack[stack.length - 1].started = nt.line === t.line;
        } else {
          out.push({ t: 'op', v: '{', line: t.line }, { t: 'op', v: '}', line: t.line });
        }
      }
    }
  }
  void prevIdx;
  while (stack.length) close();
  return out;
}

function mergeLocalBinds(binds) {
  const out = [];
  for (const b of binds) {
    if (b.kind === 'localdef') {
      const prev = out.find((x) => x.kind === 'localdef' && x.name === b.name);
      if (prev) {
        prev.clauses.push(...b.clauses);
        continue;
      }
    }
    out.push(b);
  }
  return out;
}
function tup(items) {
  return { __tuple: true, items };
}
function isTuple(v) {
  return !!v && typeof v === 'object' && v.__tuple === true;
}

function inspectValue(v, nested = false) {
  if (v === null || v === undefined) return '[]';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'string') {
    if (!nested) return v;
    return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"';
  }
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'function') return '<fun>';
  if (v && v.__fn) return '<fun>';
  if (v && v.__ctor) {
    if (!v.fields) return v.name;
    if (!v.fields.length) return v.name;
    const inner = v.name + ' ' + v.fields.map((x) => inspectValue(x, true)).join(' ');
    return nested ? '(' + inner + ')' : inner;
  }
  if (isTuple(v)) return '(' + v.items.map((x) => inspectValue(x, true)).join(', ') + ')';
  if (Array.isArray(v)) return '[' + v.map((x) => inspectValue(x, true)).join(', ') + ']';
  if (v && v.__io) return '<IO>';
  return String(v);
}
function showValue(v) {
  if (typeof v === 'string') return inspectValue(v, true);
  return inspectValue(v, false);
}
function toStr(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'string' && x.length === 1)) return v.join('');
    return inspectValue(v, true);
  }
  return inspectValue(v, true);
}
function eq(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (isTuple(a) && isTuple(b)) return a.items.length === b.items.length && a.items.every((x, i) => eq(x, b.items[i]));
  if (a && b && a.__ctor && b.__ctor) {
    if (a.name !== b.name) return false;
    const fa = a.fields || [];
    const fb = b.fields || [];
    return fa.length === fb.length && fa.every((x, i) => eq(x, fb[i]));
  }
  return false;
}
function compareValues(a, b) {
  const rank = (v) => {
    if (typeof v === 'number') return 1;
    if (typeof v === 'string') return 2;
    if (Array.isArray(v)) return 3;
    if (isTuple(v)) return 4;
    if (v && v.__ctor) return 5;
    return 6;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 1) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 2) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 3) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compareValues(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (ra === 4) {
    for (let i = 0; i < Math.min(a.items.length, b.items.length); i++) {
      const c = compareValues(a.items[i], b.items[i]);
      if (c !== 0) return c;
    }
    return a.items.length - b.items.length;
  }
  if (ra === 5) {
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return compareValues(a.fields || [], b.fields || []);
  }
  return 0;
}
function isCharList(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length === 1);
}

class Parser {
  constructor(toks) {
    this.toks = toks;
    this.p = 0;
  }
  cur() {
    return this.toks[this.p];
  }
  peek(k = 1) {
    return this.toks[Math.min(this.p + k, this.toks.length - 1)];
  }
  next() {
    return this.toks[this.p++];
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
  expectKw(v) {
    if (!this.eatKw(v)) this.fail(`atteso '${v}' ma trovato ${this.desc()}`);
  }
  desc() {
    const t = this.cur();
    if (!t) return 'fine del file';
    return `'${t.v}'`;
  }
  fail(msg) {
    throw new LangError(`${FILE}:${this.cur() ? this.cur().line : 0}: errore: ${msg}`, 'compile', 0);
  }
  parseProgram(stop) {
    if (!stop) stop = (tk) => tk.t === 'op' && tk.v === '}';
    const items = [];
    for (;;) {
      while (this.eatOp(';')) void 0;
      if (stop === undefined || this.isOp('{')) {
        if (this.isOp('{')) {
          this.p++;
          continue;
        }
      }
      const t = this.cur();
      if (!t) break;
      if (stop && stop(t)) break;
      const it = this.parseTopItem();
      if (it) items.push(it);
      this.eatOp(';');
    }
    return items;
  }
  skipToDeclEnd() {
    let depth = 0;
    while (this.cur()) {
      if (this.isOp('(') || this.isOp('[') || this.isOp('{')) depth++;
      else if (this.isOp(')') || this.isOp(']')) depth--;
      else if (this.isOp('}')) {
        if (depth === 0) break;
        depth--;
      } else if (this.isOp(';') && depth === 0) break;
      this.p++;
    }
  }
  parseTopItem() {
    const t = this.cur();
    if (t.t === 'kw') {
      if (t.v === 'module') {
        while (this.cur() && !this.isOp('}') && !this.isOp(';')) this.p++;
        return null;
      }
      if (t.v === 'import') {
        this.p++;
        while (this.cur() && !this.isOp(';') && !this.isOp('}')) this.p++;
        return null;
      }
      if (t.v === 'data' || t.v === 'newtype') return this.parseData();
      if (t.v === 'type' || t.v === 'class' || t.v === 'instance' || t.v === 'infix' || t.v === 'infixl' || t.v === 'infixr' || t.v === 'default' || t.v === 'foreign') {
        this.skipToDeclEnd();
        return null;
      }
    }
    const save = this.p;
    if ((t.t === 'id' || this.isOp('(')) && this.looksLikeSignature()) {
      this.skipToDeclEnd();
      return null;
    }
    this.p = save;
    return this.parseEquation();
  }
  looksLikeSignature() {
    if (this.isOp('(')) {
      let d = 0;
      while (this.cur()) {
        if (this.isOp('(')) d++;
        else if (this.isOp(')')) {
          d--;
          if (d === 0) {
            this.p++;
            break;
          }
        }
        this.p++;
      }
      return this.isOp('::');
    }
    if (this.cur().t === 'id') {
      this.p++;
      return this.isOp('::');
    }
    return false;
  }
  parseData() {
    const kind = this.next().v;
    const name = this.cur().t === 'con' ? this.next().v : this.fail('nome tipo atteso');
    while (this.cur() && this.cur().t === 'id') this.p++;
    const cons = [];
    if (this.eatOp('=')) {
      for (;;) {
        if (this.cur().t !== 'con') break;
        const cname = this.next().v;
        let arity = 0;
        while (this.cur() && (this.cur().t === 'con' || this.cur().t === 'id' || this.isOp('(') || this.isOp('['))) {
          if (this.isOp('(')) {
            let d = 0;
            do {
              if (this.isOp('(')) d++;
              else if (this.isOp(')')) d--;
              this.p++;
            } while (this.cur() && d > 0);
          } else if (this.isOp('[')) {
            let d = 0;
            do {
              if (this.isOp('[')) d++;
              else if (this.isOp(']')) d--;
              this.p++;
            } while (this.cur() && d > 0);
          } else this.p++;
          arity++;
        }
        cons.push({ name: cname, arity });
        if (!this.eatOp('|')) break;
      }
    }
    this.skipToDeclEnd();
    if (this.isKw('deriving')) {
      this.p++;
      while (this.cur() && !this.isOp(';') && !this.isOp('}')) this.p++;
    }
    return { kind: 'data', name, cons, isNew: kind === 'newtype' };
  }
  parseEquation() {
    const lhs = [];
    let name = null;
    if (this.isOp('(')) {
      this.p++;
      if (this.cur().t === 'op') {
        name = this.next().v;
      } else if (this.cur().t === 'id') {
        name = this.next().v;
      } else this.fail('nome funzione atteso');
      while (this.cur() && !this.isOp(')')) lhs.push(this.parseAtomPattern());
      this.expectOp(')');
    } else if (this.cur().t === 'id') {
      name = this.next().v;
    } else this.fail(`dichiarazione non valida vicino a ${this.desc()}`);
    while (this.cur() && !this.isOp('=') && !this.isOp('|') && !this.isOp(';') && !this.isOp('}')) {
      lhs.push(this.parseAtomPattern());
    }
    const clauses = [];
    if (this.isOp('|')) {
      while (this.eatOp('|')) {
        const guard = this.parseExpr();
        this.expectOp('=');
        const body = this.parseExpr();
        let whereBinds = null;
        if (this.isKw('where')) {
          this.p++;
          whereBinds = this.parseLocalBinds();
        }
        clauses.push({ params: lhs, name, guard, body, whereBinds });
      }
      const lastWhere = clauses.length ? clauses[clauses.length - 1].whereBinds : null;
      if (lastWhere) for (const c of clauses) if (!c.whereBinds) c.whereBinds = lastWhere;
    } else {
      this.expectOp('=');
      const body = this.parseExpr();
      let whereBinds = null;
      if (this.isKw('where')) {
        this.p++;
        whereBinds = this.parseLocalBinds();
      }
      clauses.push({ params: lhs, name, guard: null, body, whereBinds });
    }
    return { kind: 'def', name, clauses };
  }
  parseLocalBinds() {
    const binds = [];
    if (this.isOp('{')) {
      this.p++;
      const inner = [];
      for (;;) {
        if (this.isOp('}')) break;
        if (this.cur() && !this.isOp(';')) {
          const st = this.parseLocalBind();
          if (st) inner.push(st);
        }
        this.eatOp(';');
      }
      this.expectOp('}');
      return mergeLocalBinds(inner);
    }
    const st = this.parseLocalBind();
    if (st) binds.push(st);
    return binds;
  }
  parseLocalBind() {
    const t = this.cur();
    if (t.t === 'id' || this.isOp('(')) {
      const save = this.p;
      if (this.looksLikeSignature()) {
        this.skipToDeclEnd();
        return null;
      }
      this.p = save;
      const eq = this.parseEquation();
      return { kind: 'localdef', name: eq.name, clauses: eq.clauses };
    }
    const pat = this.parsePattern();
    this.expectOp('=');
    const e = this.parseExpr();
    return { kind: 'localpat', pat, e };
  }
  parsePattern() {
    const first = this.parsePatternApp();
    if (this.isOp(':')) {
      this.p++;
      const rest = this.parsePattern();
      return { k: 'pcons', h: first, t: rest };
    }
    return first;
  }
  parsePatternApp() {
    const t = this.cur();
    if (t.t === 'con') {
      const name = this.next().v;
      const args = [];
      while (this.cur() && this.startsAtomPattern(this.cur())) args.push(this.parseAtomPattern());
      if (!args.length) return { k: 'pcon', name, args: [] };
      return { k: 'pcon', name, args };
    }
    if (t.t === 'op' && t.v === '!') {
      this.p++;
      return this.parseAtomPattern();
    }
    return this.parseAtomPattern();
  }
  startsAtomPattern(t) {
    if (t.t === 'wild' || t.t === 'id' || t.t === 'num' || t.t === 'str' || t.t === 'char' || t.t === 'con') return true;
    if (t.t === 'op' && (t.v === '(' || t.v === '[' || t.v === '_' || t.v === '~')) return true;
    return false;
  }
  parseAtomPattern() {
    const t = this.cur();
    if (t.t === 'wild' || (t.t === 'id' && t.v === '_')) {
      this.p++;
      return { k: 'pwild' };
    }
    if (t.t === 'num') {
      this.p++;
      return { k: 'pnum', v: t.v };
    }
    if (t.t === 'str' || t.t === 'char') {
      this.p++;
      return { k: 'pstr', v: t.v };
    }
    if (t.t === 'id') {
      this.p++;
      return { k: 'pvar', name: t.v };
    }
    if (t.t === 'con') {
      let name = this.next().v;
      while (this.isOp('.') && (this.peek().t === 'id' || this.peek().t === 'con')) {
        this.p++;
        name += '.' + this.next().v;
      }
      return { k: 'pcon', name, args: [] };
    }
    if (t.t === 'op' && t.v === '~') {
      this.p++;
      return this.parseAtomPattern();
    }
    if (t.t === 'op' && t.v === '(') {
      this.p++;
      if (this.eatOp(')')) return { k: 'pnil' };
      const items = [this.parsePattern()];
      while (this.eatOp(',')) items.push(this.parsePattern());
      this.expectOp(')');
      if (items.length === 1) return items[0];
      return { k: 'ptuple', items };
    }
    if (t.t === 'op' && t.v === '[') {
      this.p++;
      if (this.eatOp(']')) return { k: 'pnil' };
      const items = [this.parsePattern()];
      while (this.eatOp(',')) items.push(this.parsePattern());
      this.expectOp(']');
      return { k: 'plist', items };
    }
    this.fail(`pattern non valido vicino a ${this.desc()}`);
    return null;
  }
  parseExpr() {
    const t = this.cur();
    if (t.t === 'op' && t.v === '\\') {
      this.p++;
      const params = [];
      while (this.cur() && !this.isOp('->')) params.push(this.parseAtomPattern());
      this.expectOp('->');
      const body = this.parseExpr();
      return { k: 'lambda', params, body };
    }
    if (t.t === 'kw' && t.v === 'let') {
      this.p++;
      const binds = this.parseLocalBinds();
      this.expectKw('in');
      const body = this.parseExpr();
      return { k: 'letin', binds, body };
    }
    if (t.t === 'kw' && (t.v === 'if')) {
      this.p++;
      const cond = this.parseExpr();
      this.expectKw('then');
      const a = this.parseExpr();
      this.expectKw('else');
      const b = this.parseExpr();
      return { k: 'if', cond, a, b };
    }
    if (t.t === 'kw' && t.v === 'case') {
      this.p++;
      const subject = this.parseExpr();
      this.expectKw('of');
      this.expectOp('{');
      const alts = [];
      for (;;) {
        while (this.eatOp(';')) void 0;
        if (this.isOp('}')) break;
        const pat = this.parsePattern();
        let guard = null;
        if (this.eatOp('|')) guard = this.parseExpr();
        this.expectOp('->');
        const body = this.parseExpr();
        alts.push({ pat, guard, body });
        if (!this.isOp(';') && !this.isOp('}')) this.fail("atteso ';' o '}' in case");
      }
      this.expectOp('}');
      return { k: 'case', subject, alts };
    }
    if (t.t === 'kw' && t.v === 'do') {
      this.p++;
      this.expectOp('{');
      const stmts = [];
      for (;;) {
        while (this.eatOp(';')) void 0;
        if (this.isOp('}')) break;
        stmts.push(this.parseDoStmt());
        if (!this.isOp(';') && !this.isOp('}')) this.fail("atteso ';' o '}' in do");
      }
      this.expectOp('}');
      return { k: 'do', stmts };
    }
    const e = this.parseOpExpr(0);
    if (this.isOp('::')) {
      this.skipTypeSig();
      return e;
    }
    return e;
  }
  skipTypeSig() {
    let depth = 0;
    while (this.cur()) {
      const t = this.cur();
      if (t.t === 'op' && ['(', '['].includes(t.v)) depth++;
      else if (t.t === 'op' && [')', ']'].includes(t.v)) {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && t.t === 'op' && [';', '}', ',', '='].includes(t.v)) break;
      else if (depth === 0 && t.t === 'kw' && ['then', 'else', 'in', 'of', 'where'].includes(t.v)) break;
      this.p++;
    }
  }
  parseDoStmt() {
    const t = this.cur();
    if (t.t === 'kw' && t.v === 'let') {
      this.p++;
      const binds = this.parseLocalBinds();
      if (this.eatKw('in')) {
        const body = this.parseExpr();
        return { k: 'dostatement', e: { k: 'letin', binds, body } };
      }
      return { k: 'dolet', binds };
    }
    const save = this.p;
    const isBind = (() => {
      try {
        const pat = this.parsePattern();
        if (this.isOp('<-')) {
          this.p++;
          const e = this.parseExpr();
          return { k: 'dobind', pat, e };
        }
      } catch (e) {
        void e;
      }
      this.p = save;
      return null;
    })();
    if (isBind) return isBind;
    const e = this.parseExpr();
    return { k: 'dostatement', e };
  }
  parseOpExpr(minPrec) {
    let left = this.parseUnary();
    for (;;) {
      const t = this.cur();
      if (!t || t.t !== 'op') break;
      const op = t.v;
      let prec = opPrec[op];
      if (RESERVED_OP.has(op)) break;
      if (prec === undefined) {
        if (/^`.+`$/.test(op)) prec = 7;
        else break;
      }
      if (prec < minPrec) break;
      this.p++;
      const right = this.parseOpExpr(opRight[op] || prec);
      left = { k: 'bin', op, a: left, b: right };
    }
    return left;
  }
  parseUnary() {
    const t = this.cur();
    if (t.t === 'op' && t.v === '-') {
      this.p++;
      return { k: 'neg', a: this.parseUnary() };
    }
    if (t.t === 'op' && t.v === '!') {
      this.p++;
      return { k: 'app', f: { k: 'var', name: 'not' }, args: [this.parseUnary()] };
    }
    return this.parseApp();
  }
  parseApp() {
    let f = this.parseAtom();
    for (;;) {
      const t = this.cur();
      if (!t) break;
      if (t.t === 'op' && t.v === '.') {
        this.p++;
        const g = this.parseApp();
        f = { k: 'bin', op: '.', a: f, b: g };
        continue;
      }
      if (t.t === 'op' && t.v === '$') {
        this.p++;
        f = { k: 'app', f, args: [this.parseOpExpr(0)] };
        return f;
      }
      if (this.startsAtom(t)) {
        const arg = this.parseAtom();
        if (f.k === 'app') f.args.push(arg);
        else f = { k: 'app', f, args: [arg] };
        continue;
      }
      break;
    }
    return f;
  }
  startsAtom(t) {
    if (t.t === 'num' || t.t === 'str' || t.t === 'char' || t.t === 'id' || t.t === 'con' || t.t === 'wild') return true;
    if (t.t === 'op' && t.v === '(') return true;
    if (t.t === 'op' && t.v === '[') return true;
    if (t.t === 'kw' && t.v === 'if') return false;
    if (t.t === 'kw' && (t.v === 'let' || t.v === 'case' || t.v === 'do')) return false;
    return false;
  }
  parseAtom() {
    const t = this.cur();
    if (!t) this.fail('espressione attesa');
    if (t.t === 'num') {
      this.p++;
      return { k: 'num', v: t.v };
    }
    if (t.t === 'str' || t.t === 'char') {
      this.p++;
      return { k: 'str', v: t.v };
    }
    if (t.t === 'id') {
      this.p++;
      return { k: 'var', name: t.v };
    }
    if (t.t === 'con') {
      this.p++;
      let name = t.v;
      while (this.isOp('.') && (this.peek().t === 'id' || this.peek().t === 'con')) {
        this.p++;
        name += '.' + this.next().v;
      }
      return { k: 'con', name };
    }
    if (t.t === 'op' && t.v === '(') {
      this.p++;
      if (this.eatOp(')')) return { k: 'unit' };
      const ops = this.cur().t === 'op' && this.peek().t === 'op' && this.peek().v === ')' ? this.next().v : null;
      if (ops) {
        this.p++;
        return { k: 'var', name: ops };
      }
      if (this.cur().t === 'op' && [',', '..'].includes(this.cur().v)) {
        const items = [null];
        while (this.eatOp(',')) {
          if (this.isOp(')')) items.push(null);
          else items.push(this.parseExpr());
        }
        this.expectOp(')');
        return { k: 'tuple', items, section: true };
      }
      const first = this.parseExpr();
      if (this.eatOp(',')) {
        const items = [first];
        for (;;) {
          if (this.isOp(')')) {
            items.push(null);
            break;
          }
          items.push(this.parseExpr());
          if (!this.eatOp(',')) break;
        }
        this.expectOp(')');
        return { k: 'tuple', items };
      }
      this.expectOp(')');
      return first;
    }
    if (t.t === 'op' && t.v === '[') {
      this.p++;
      if (this.eatOp(']')) return { k: 'list', items: [] };
      const first = this.parseExpr();
      if (this.isOp('|')) {
        this.p++;
        const quals = [];
        for (;;) {
          const save = this.p;
          let gen = null;
          try {
            const pat = this.parsePattern();
            if (this.eatOp('<-')) {
              const src = this.parseExpr();
              gen = { pat, src };
            }
          } catch (e) {
            void e;
            gen = null;
          }
          if (gen) quals.push(gen);
          else {
            this.p = save;
            quals.push({ filter: this.parseExpr() });
          }
          if (!this.eatOp(',')) break;
        }
        this.expectOp(']');
        return { k: 'comp', body: first, quals };
      }
      if (this.isOp('..')) {
        this.p++;
        const hi = this.parseExpr();
        this.expectOp(']');
        return { k: 'range', lo: first, hi };
      }
      if (this.isOp(',')) {
        const save = this.p;
        this.p++;
        const second = this.parseExpr();
        if (this.isOp('..')) {
          this.p++;
          const hi = this.parseExpr();
          this.expectOp(']');
          return { k: 'range', lo: first, hi, next: second };
        }
        this.p = save;
      }
      const items = [first];
      while (this.eatOp(',')) items.push(this.parseExpr());
      this.expectOp(']');
      return { k: 'list', items };
    }
    if (t.t === 'op' && t.v === '\\') return this.parseExpr();
    if (t.t === 'kw' && ['if', 'let', 'case', 'do'].includes(t.v)) return this.parseExpr();
    this.fail(`espressione non valida vicino a ${this.desc()}`);
    return null;
  }
}

const opPrec = {
  '||': 2,
  '&&': 3,
  '==': 4,
  '/=': 4,
  '<': 4,
  '>': 4,
  '<=': 4,
  '>=': 4,
  '`elem`': 4,
  '`notElem`': 4,
  ':': 5,
  '++': 5,
  '+': 6,
  '-': 6,
  '*': 7,
  '/': 7,
  '`div`': 7,
  '`mod`': 7,
  '`rem`': 7,
  '`quot`': 7,
  '^': 8,
  '!!': 9,
  '^^': 8,
  '**': 8,
  '.': 9,
  '>>=': 1,
  '>>': 1,
  '=<<': 1,
  '<$>': 4,
  '<*>': 4,
  '<*': 4,
  '*>': 4,
  '$': 0,
  '$!': 0,
  '<|>': 4,
  '<>': 6,
};
const opRight = { ':': 5, '++': 5, '.': 9, '^': 8, '^^': 8, '**': 8, '>>=': 1, '>>': 1, '=<<': 1, '$': 0, '$!': 0 };

export async function runHaskell(code, io) {
  const src = String(code == null ? '' : code).replace(/\r\n?/g, '\n');
  let program;
  try {
    const toks = layout(tokenize(src));
    program = new Parser(toks).parseProgram();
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
  let stdinLoaded = false;
  const stdinLines = [];
  let stdinPos = 0;
  const loadStdin = () => {
    if (stdinLoaded) return;
    stdinLoaded = true;
    const s = String(io.stdin == null ? '' : io.stdin);
    if (s === '') return;
    const lines = s.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    for (const l of lines) stdinLines.push(l);
  };
  const readLine = () => {
    loadStdin();
    if (stdinPos >= stdinLines.length) return '';
    return stdinLines[stdinPos++];
  };

  const defs = new Map();
  const ctors = new Map();
  const top = new Map();
  const root = { vars: top, parent: null };

  const registerDef = (name, clauses) => {
    if (!defs.has(name)) defs.set(name, []);
    defs.get(name).push(...clauses);
  };

  const builtinNames = new Set(['putStrLn', 'putStr', 'print', 'getLine', 'getContents', 'readLn', 'error', 'undefined', 'not', 'otherwise', 'map', 'filter', 'foldr', 'foldl', 'foldl1', 'foldr1', 'sum', 'product', 'length', 'reverse', 'take', 'drop', 'takeWhile', 'dropWhile', 'head', 'tail', 'last', 'init', 'null', 'elem', 'notElem', 'concat', 'concatMap', 'zip', 'zipWith', 'zip3', 'unzip', 'replicate', 'cycle', 'repeat', 'iterate', 'scanl', 'scanr', 'lines', 'words', 'unlines', 'unwords', 'show', 'read', 'div', 'mod', 'rem', 'quot', 'even', 'odd', 'gcd', 'lcm', 'abs', 'signum', 'negate', 'min', 'max', 'compare', 'succ', 'pred', 'fromIntegral', 'round', 'floor', 'ceiling', 'truncate', 'sqrt', 'id', 'const', 'flip', 'curry', 'uncurry', 'fst', 'snd', 'and', 'or', 'any', 'all', 'sequence', 'sequence_', 'mapM', 'mapM_', 'when', 'unless', 'return', 'pure', 'fmap', 'print', 'readFile', 'writeFile', 'appendFile', 'interact', 'lookup', 'span', 'break', 'splitAt', 'partition', 'find', 'sort', 'sortBy', 'nub', 'group', 'intersperse', 'transpose', 'maximum', 'minimum', 'maximumBy', 'minimumBy', 'iterate', 'enumFromTo', 'showString', 'shows', 'readMaybe', 'chr', 'ord', 'isDigit', 'isAlpha', 'isSpace', 'isUpper', 'isLower', 'toUpper', 'toLower', 'digitToInt', 'intToDigit', 'fromEnum', 'toEnum', 'Just', 'Nothing', 'Left', 'Right', 'True', 'False']);
  for (const c of ['Just', 'Nothing', 'Left', 'Right', 'True', 'False']) ctors.set(c, { name: c, arity: c === 'Just' || c === 'Left' || c === 'Right' ? 1 : 0 });

  const ctorValue = (c) => {
    const fields = c.fields || [];
    if (!c.arity && !fields.length) return { __ctor: true, name: c.name, arity: 0, fields: [] };
    if (fields.length >= c.arity) return { __ctor: true, name: c.name, arity: 0, fields };
    return makeFn(c.arity - fields.length, (args) => ({ __ctor: true, name: c.name, arity: 0, fields: fields.concat(args) }));
  };
  const makeFn = (arity, impl) => {
    const mk = (collected) => {
      if (arity - collected.length <= 1) {
        return { __fn: true, arity: 1, impl, fn: (args) => impl(collected.concat(args)) };
      }
      return { __fn: true, arity: arity - collected.length, impl, fn: (args) => mk(collected.concat(args)) };
    };
    return mk([]);
  };
  const applyFn = (f, ...args) => {
    let cur = f;
    for (const a of args) {
      if (typeof cur === 'function') cur = cur(a);
      else if (cur && cur.__fn) {
        cur = cur.fn([a]);
        if (cur && cur.__partial) cur = cur.__partial;
      } else fail('tentativo di applicare un valore che non è una funzione');
    }
    return cur;
  };

  let env0 = null;
  const lookupVar = (name, env) => {
    for (let e = env; e; e = e.parent) if (e.vars.has(name)) return { found: true, v: e.vars.get(name) };
    if (defs.has(name)) return { found: true, v: makeDefFn(name, []) };
    if (ctors.has(name)) return { found: true, v: ctorValue(ctors.get(name)) };
    return { found: false };
  };
  const makeDefFn = (name, collected) => {
    const clauses = defs.get(name) || [];
    const arity = clauses.length ? clauses[0].params.length : 0;
    if (collected.length >= arity) {
      return evalDefCall(name, clauses, collected);
    }
    return makeFn(arity - collected.length, (args) => {
      const all = collected.concat(args);
      if (all.length >= arity) return evalDefCall(name, clauses, all);
      return makeDefFn(name, all);
    });
  };
  const evalDefCall = (name, clauses, args) => {
    for (const cl of clauses) {
      if (cl.params.length !== args.length) continue;
      let benv = newEnv(null);
      benv.vars = new Map();
      const ok = cl.params.every((p, i) => matchPattern(p, args[i], benv));
      if (!ok) continue;
      if (cl.whereBinds) {
        benv = withLocalBinds(cl.whereBinds, benv);
      }
      if (cl.guard) {
        const g = evalWithEnv(cl.guard, benv);
        if (g !== true) continue;
      }
      return evalWithEnv(cl.body, benv);
    }
    fail(`nessuna equazione di ${name} corrisponde agli argomenti`);
    return null;
  };
  const newEnv = (parent) => ({ vars: new Map(), parent });
  const withLocalBinds = (binds, env) => {
    const nenv = newEnv(env);
    for (const b of binds) {
      if (b.kind === 'localdef') {
        const fnName = b.name;
        const clauses = b.clauses;
        const arity = clauses[0].params.length;
        const make = (collected) => {
          if (collected.length >= arity) {
            for (const cl of clauses) {
              let cenv = newEnv(nenv);
              const ok = cl.params.every((p, i) => matchPattern(p, collected[i], cenv));
              if (!ok) continue;
              if (cl.whereBinds) cenv = newEnv(withLocalBinds(cl.whereBinds, cenv));
              if (cl.guard && evalWithEnv(cl.guard, cenv) !== true) continue;
              return evalWithEnv(cl.body, cenv);
            }
            fail(`nessuna equazione locale di ${fnName} corrisponde`);
          }
          return makeFn(arity - collected.length, (args) => make(collected.concat(args)));
        };
        nenv.vars.set(fnName, make([]));
      } else if (b.kind === 'localpat') {
        const v = evalWithEnv(b.e, nenv);
        matchPattern(b.pat, v, nenv);
      }
    }
    return nenv;
  };
  const matchPattern = (pat, val, env) => {
    switch (pat.k) {
      case 'pwild':
        return true;
      case 'pvar':
        env.vars.set(pat.name, val);
        return true;
      case 'pnum':
        return typeof val === 'number' && val === pat.v;
      case 'pstr':
        return typeof val === 'string' && val === pat.v;
      case 'pnil':
        return Array.isArray(val) && val.length === 0;
      case 'pcons':
        if (typeof val === 'string' && val.length >= 1) return matchStringCons(pat, val, env);
        if (!Array.isArray(val) || val.length < 1) return false;
        return matchPattern(pat.h, val[0], env) && matchPattern(pat.t, val.slice(1), env);
      case 'ptuple':
        if (!isTuple(val) || val.items.length !== pat.items.length) return false;
        return pat.items.every((p, i) => matchPattern(p, val.items[i], env));
      case 'plist': {
        if (typeof val === 'string') {
          const arr = [...val];
          return matchListPat(pat, arr, env);
        }
        if (!Array.isArray(val) || val.length !== pat.items.length) return false;
        return pat.items.every((p, i) => matchPattern(p, val[i], env));
      }
      case 'pcon': {
        if (pat.name === 'True') return val === true;
        if (pat.name === 'False') return val === false;
        if (pat.name === '[]') return Array.isArray(val) && val.length === 0;
        if (pat.name === '()') return val && isTuple(val) && val.items.length === 0;
        if (!val || !val.__ctor || val.name !== pat.name) return false;
        const fields = val.fields || [];
        if (fields.length !== pat.args.length) return false;
        return pat.args.every((p, i) => matchPattern(p, fields[i], env));
      }
      default:
        return false;
    }
  };
  const matchStringCons = (pat, s, env) => {
    const ch = s[0];
    if (pat.h.k === 'pvar') env.vars.set(pat.h.name, ch);
    else if (pat.h.k === 'pstr') {
      if (pat.h.v !== ch) return false;
    } else return false;
    return matchPattern(pat.t, s.slice(1), env);
  };
  const matchListPat = (pat, arr, env) => {
    if (arr.length !== pat.items.length) return false;
    return pat.items.every((p, i) => matchPattern(p, arr[i], env));
  };

  const ioAct = (fn) => ({ __io: true, run: fn });
  const runIO = (v) => {
    if (v && v.__io) {
      depth++;
      if (depth > 400) fail('esecuzione interrotta: ricorsione troppo profonda');
      try {
        return v.run();
      } finally {
        depth--;
      }
    }
    return v;
  };

  const evalWithEnv = (node, env) => {
    tick();
    env0 = env;
    switch (node.k) {
      case 'num':
        return node.v;
      case 'str':
        return node.v;
      case 'unit':
        return tup([]);
      case 'var': {
        if (node.name === 'otherwise') return true;
        const r = lookupVar(node.name, env);
        if (r.found) return r.v;
        if (Object.prototype.hasOwnProperty.call(opPrec, node.name)) {
          return makeFn(2, (args) => binOp(node.name, args[0], args[1]));
        }
        const bi = curriedBuiltin(node.name, 0, []);
        if (bi !== undefined) return bi;
        fail(`nome non definito: ${node.name}`);
        return null;
      }
      case 'con': {
        if (node.name === 'True') return true;
        if (node.name === 'False') return false;
        if (ctors.has(node.name)) return ctorValue(ctors.get(node.name));
        const bi = curriedBuiltin(node.name, 0, []);
        if (bi !== undefined) return bi;
        fail(`costruttore sconosciuto: ${node.name}`);
        return null;
      }
      case 'tuple':
        return tup(node.items.map((x) => (x === null ? null : evalWithEnv(x, env))));
      case 'list': {
        if (!node.items.length) return [];
        const out = [];
        for (const it of node.items) {
          const v = evalWithEnv(it, env);
          if (Array.isArray(v)) out.push(...v);
          else out.push(v);
        }
        return out;
      }
      case 'comp': {
        const out = [];
        const go = (idx, cenv) => {
          tick();
          if (idx >= node.quals.length) {
            out.push(evalWithEnv(node.body, cenv));
            return;
          }
          const q = node.quals[idx];
          if (q.filter) {
            if (evalWithEnv(q.filter, cenv) === true) go(idx + 1, cenv);
            return;
          }
          for (const x of toList(evalWithEnv(q.src, cenv))) {
            const ienv = newEnv(cenv);
            if (!matchPattern(q.pat, x, ienv)) continue;
            go(idx + 1, ienv);
          }
        };
        go(0, env);
        return out;
      }
      case 'range': {
        const a = evalWithEnv(node.lo, env);
        const b = evalWithEnv(node.hi, env);
        const isChar = typeof a === 'string' && a.length === 1 && typeof b === 'string' && b.length === 1;
        const lo = isChar ? a.charCodeAt(0) : a;
        const hi = isChar ? b.charCodeAt(0) : b;
        const step = node.next ? (evalWithEnv(node.next, env) - a) || 1 : lo <= hi ? 1 : -1;
        const out = [];
        if (step > 0) for (let x = lo; x <= hi; x += step) out.push(isChar ? String.fromCharCode(x) : x);
        else for (let x = lo; x >= hi; x += step) out.push(isChar ? String.fromCharCode(x) : x);
        if (out.length > 1000000) fail('intervallo troppo grande per la sandbox');
        return out;
      }
      case 'neg':
        return -evalWithEnv(node.a, env);
      case 'lambda': {
        const mk = (collected) => {
          if (collected.length >= node.params.length) {
            const lenv = newEnv(env);
            node.params.forEach((p, i) => {
              if (!matchPattern(p, collected[i], lenv)) fail('pattern lambda non corrispondente');
            });
            return evalWithEnv(node.body, lenv);
          }
          return makeFn(node.params.length - collected.length, (args) => mk(collected.concat(args)));
        };
        return mk([]);
      }
      case 'app': {
        const f = evalWithEnv(node.f, env);
        const args = node.args.map((a) => evalWithEnv(a, env));
        return applyFn(f, ...args);
      }
      case 'bin':
        return evalBin(node, env);
      case 'if':
        return evalWithEnv(node.cond, env) === true ? evalWithEnv(node.a, env) : evalWithEnv(node.b, env);
      case 'letin': {
        const nenv = withLocalBinds(node.binds, env);
        return evalWithEnv(node.body, nenv);
      }
      case 'case': {
        const subj = evalWithEnv(node.subject, env);
        for (const alt of node.alts) {
          const aenv = newEnv(env);
          if (!matchPattern(alt.pat, subj, aenv)) continue;
          if (alt.guard && evalWithEnv(alt.guard, aenv) !== true) continue;
          return evalWithEnv(alt.body, aenv);
        }
        fail('nessuna alternativa di case corrisponde');
        return null;
      }
      case 'do': {
        let last = ioAct(() => tup([]));
        for (const st of node.stmts) {
          if (st.k === 'dobind') {
            const act = evalWithEnv(st.e, env);
            const v = runIO(act);
            if (!matchPattern(st.pat, v, env)) fail('pattern non corrispondente in <-');
          } else if (st.k === 'dolet') {
            const nenv = { vars: env.vars, parent: env.parent };
            void nenv;
            for (const b of st.binds) {
              if (b.kind === 'localpat') {
                const v = evalWithEnv(b.e, env);
                matchPattern(b.pat, v, env);
              } else if (b.kind === 'localdef') {
                const tmp = withLocalBinds([b], env);
                for (const [k, v] of tmp.vars) env.vars.set(k, v);
              }
            }
          } else {
            const v = evalWithEnv(st.e, env);
            if (v && v.__io) runIO(v);
            last = v;
          }
        }
        return last;
      }
      default:
        fail(`espressione non supportata: ${node.k}`);
        return null;
    }
  };

  const applyBuiltinCurried = (name, arity, impl) => {
    const mk = (collected) => {
      if (collected.length >= arity) return impl(...collected);
      return makeFn(arity - collected.length, (args) => mk(collected.concat(args)));
    };
    return mk([]);
  };
  const builtinArity = (name) => {
    const table = {
      not: 1,
      map: 2,
      filter: 2,
      foldr: 3,
      foldl: 3,
      foldl1: 2,
      foldr1: 2,
      sum: 1,
      product: 1,
      length: 1,
      reverse: 1,
      take: 2,
      drop: 2,
      takeWhile: 2,
      dropWhile: 2,
      head: 1,
      tail: 1,
      last: 1,
      init: 1,
      null: 1,
      elem: 2,
      notElem: 2,
      concat: 1,
      concatMap: 2,
      zip: 2,
      zipWith: 3,
      zip3: 3,
      unzip: 1,
      replicate: 2,
      repeat: 1,
      iterate: 2,
      scanl: 3,
      scanr: 3,
      lines: 1,
      words: 1,
      unlines: 1,
      unwords: 1,
      show: 1,
      read: 1,
      div: 2,
      mod: 2,
      rem: 2,
      quot: 2,
      even: 1,
      odd: 1,
      gcd: 2,
      lcm: 2,
      abs: 1,
      signum: 1,
      negate: 1,
      min: 2,
      max: 2,
      compare: 2,
      succ: 1,
      pred: 1,
      fromIntegral: 1,
      round: 1,
      floor: 1,
      ceiling: 1,
      truncate: 1,
      sqrt: 1,
      id: 1,
      const: 2,
      flip: 3,
      curry: 3,
      uncurry: 2,
      fst: 1,
      snd: 1,
      and: 1,
      or: 1,
      any: 2,
      all: 2,
      lookup: 2,
      span: 2,
      break: 2,
      splitAt: 2,
      partition: 2,
      find: 2,
      sort: 1,
      sortBy: 2,
      nub: 1,
      group: 1,
      intersperse: 2,
      maximum: 1,
      minimum: 1,
    };
    return table[name] === undefined ? null : table[name];
  };
  const curriedBuiltin = (name, collected, args) => {
    void collected;
    if (name === 'putStrLn' || name === 'putStr' || name === 'print') {
      return makeFn(1, (a) => ioAct(() => {
        const v = a[0];
        if (name === 'putStrLn') rt.writeln(toStr(v));
        else if (name === 'putStr') rt.write(toStr(v));
        else rt.writeln(showValue(v));
        return tup([]);
      }));
    }
    if (name === 'getLine') return ioAct(() => readLine());
    if (name === 'getContents') return ioAct(() => { loadStdin(); const rest = stdinLines.slice(stdinPos).join('\n'); stdinPos = stdinLines.length; return rest; });
    if (name === 'readLn') return ioAct(() => parseRead(readLine()));
    if (name === 'error') return makeFn(1, (a) => fail(toStr(a[0])));
    if (name === 'return' || name === 'pure') return makeFn(1, (a) => ioAct(() => a[0]));
    if (name === 'when' || name === 'unless') {
      return makeFn(2, (a) => ioAct(() => {
        const cond = name === 'when' ? a[0] === true : a[0] !== true;
        if (cond) runIO(a[1]);
        return tup([]);
      }));
    }
    if (name === 'mapM' || name === 'mapM_') {
      return makeFn(2, (a) => ioAct(() => {
        const out = [];
        for (const x of toList(a[1])) {
          const r = runIO(applyFn(a[0], x));
          out.push(r);
        }
        return name === 'mapM' ? out : tup([]);
      }));
    }
    if (name === 'sequence' || name === 'sequence_') {
      return makeFn(1, (a) => ioAct(() => {
        const out = [];
        for (const act of toList(a[0])) out.push(runIO(act));
        return name === 'sequence' ? out : tup([]);
      }));
    }
    if (name === 'show') return makeFn(1, (a) => showValue(a[0]));
    if (name === 'read') return makeFn(1, (a) => parseRead(toStr(a[0])));
    if (name === 'fmap') return makeFn(2, (a) => {
      const fn = a[0];
      const box = a[1];
      if (box === null || box === undefined) return { __ctor: true, name: 'Nothing', fields: [] };
      if (Array.isArray(box)) return box.map((x) => applyFn(fn, x));
      if (box && box.__io) return ioAct(() => applyFn(fn, runIO(box)));
      if (box && box.__ctor) {
        if (box.name === 'Nothing') return box;
        if (box.fields && box.fields.length === 1) return { __ctor: true, name: box.name, arity: 0, fields: [applyFn(fn, box.fields[0])] };
      }
      fail('fmap non supportato su questo valore');
      return null;
    });
    const table = {
      not: (x) => x !== true,
      map: (f, xs) => toList(xs).map((x) => applyFn(f, x)),
      filter: (f, xs) => toList(xs).filter((x) => applyFn(f, x) === true),
      foldr: (f, z, xs) => toList(xs).reduceRight((acc, x) => applyFn(f, x, acc), z),
      foldl: (f, z, xs) => toList(xs).reduce((acc, x) => applyFn(f, acc, x), z),
      foldl1: (f, xs) => { const arr = toList(xs); if (!arr.length) fail('foldl1 su lista vuota'); return arr.slice(1).reduce((acc, x) => applyFn(f, acc, x), arr[0]); },
      foldr1: (f, xs) => { const arr = toList(xs); if (!arr.length) fail('foldr1 su lista vuota'); return arr.slice(0, -1).reduceRight((acc, x) => applyFn(f, x, acc), arr[arr.length - 1]); },
      sum: (xs) => toList(xs).reduce((a, x) => a + x, 0),
      product: (xs) => toList(xs).reduce((a, x) => a * x, 1),
      length: (xs) => (typeof xs === 'string' ? [...xs].length : toList(xs).length),
      reverse: (xs) => (typeof xs === 'string' ? [...xs].reverse().join('') : toList(xs).slice().reverse()),
      take: (n, xs) => (typeof xs === 'string' ? [...xs].slice(0, Math.max(0, n)).join('') : toList(xs).slice(0, Math.max(0, n))),
      drop: (n, xs) => (typeof xs === 'string' ? [...xs].slice(Math.max(0, n)).join('') : toList(xs).slice(Math.max(0, n))),
      takeWhile: (f, xs) => {
        const arr = toList(xs);
        const out = [];
        for (const x of arr) {
          if (applyFn(f, x) !== true) break;
          out.push(x);
        }
        return typeof xs === 'string' ? out.join('') : out;
      },
      dropWhile: (f, xs) => {
        const arr = toList(xs);
        let i = 0;
        while (i < arr.length && applyFn(f, arr[i]) === true) i++;
        return typeof xs === 'string' ? arr.slice(i).join('') : arr.slice(i);
      },
      head: (xs) => { const arr = toList(xs); if (!arr.length) fail('head su lista vuota'); return arr[0]; },
      tail: (xs) => { const arr = toList(xs); if (!arr.length) fail('tail su lista vuota'); return typeof xs === 'string' ? arr.slice(1).join('') : arr.slice(1); },
      last: (xs) => { const arr = toList(xs); if (!arr.length) fail('last su lista vuota'); return arr[arr.length - 1]; },
      init: (xs) => { const arr = toList(xs); if (!arr.length) fail('init su lista vuota'); return typeof xs === 'string' ? arr.slice(0, -1).join('') : arr.slice(0, -1); },
      null: (xs) => toList(xs).length === 0,
      elem: (x, xs) => toList(xs).some((y) => eq(x, y)),
      notElem: (x, xs) => !toList(xs).some((y) => eq(x, y)),
      concat: (xs) => {
        if (typeof xs === 'string') return xs;
        const out = [];
        for (const x of toList(xs)) {
          if (Array.isArray(x)) out.push(...x);
          else out.push(x);
        }
        return out;
      },
      concatMap: (f, xs) => {
        const out = [];
        for (const x of toList(xs)) {
          const r = applyFn(f, x);
          if (Array.isArray(r)) out.push(...r);
          else out.push(r);
        }
        return out;
      },
      zip: (a, b) => {
        const x = toList(a);
        const y = toList(b);
        const out = [];
        for (let i = 0; i < Math.min(x.length, y.length); i++) out.push(tup([x[i], y[i]]));
        return out;
      },
      zipWith: (f, a, b) => {
        const x = toList(a);
        const y = toList(b);
        const out = [];
        for (let i = 0; i < Math.min(x.length, y.length); i++) out.push(applyFn(f, x[i], y[i]));
        return out;
      },
      zip3: (a, b, c) => {
        const x = toList(a);
        const y = toList(b);
        const z = toList(c);
        const out = [];
        for (let i = 0; i < Math.min(x.length, y.length, z.length); i++) out.push(tup([x[i], y[i], z[i]]));
        return out;
      },
      unzip: (xs) => {
        const a = [];
        const b = [];
        for (const t of toList(xs)) {
          a.push(t.items[0]);
          b.push(t.items[1]);
        }
        return tup([a, b]);
      },
      replicate: (n, x) => Array.from({ length: Math.max(0, n) }, () => x),
      repeat: (x) => { fail('repeat non supportato nella sandbox'); return []; },
      iterate: (f, x) => {
        const out = [x];
        let cur = x;
        for (let i = 0; i < 20000; i++) {
          cur = applyFn(f, cur);
          out.push(cur);
        }
        return out;
      },
      scanl: (f, z, xs) => {
        const out = [z];
        let acc = z;
        for (const x of toList(xs)) {
          acc = applyFn(f, acc, x);
          out.push(acc);
        }
        return out;
      },
      scanr: (f, z, xs) => {
        const arr = toList(xs);
        const out = new Array(arr.length + 1);
        out[arr.length] = z;
        for (let i = arr.length - 1; i >= 0; i--) out[i] = applyFn(f, arr[i], out[i + 1]);
        return out;
      },
      lines: (s) => (s === '' ? [] : String(s).split('\n')),
      words: (s) => String(s).trim().split(/\s+/).filter(Boolean),
      unlines: (xs) => toList(xs).map((s) => toStr(s) + '\n').join(''),
      unwords: (xs) => toList(xs).map(toStr).join(' '),
      div: (a, b) => { if (b === 0) fail('divisione per zero'); return Math.floor(a / b); },
      mod: (a, b) => { if (b === 0) fail('divisione per zero'); return a - Math.floor(a / b) * b; },
      rem: (a, b) => { if (b === 0) fail('divisione per zero'); return a % b; },
      quot: (a, b) => { if (b === 0) fail('divisione per zero'); return Math.trunc(a / b); },
      even: (n) => n % 2 === 0,
      odd: (n) => Math.abs(n % 2) === 1,
      gcd: (a, b) => { const g = (x, y) => (y === 0 ? Math.abs(x) : g(y, x % y)); return g(a, b); },
      lcm: (a, b) => { const g = (x, y) => (y === 0 ? Math.abs(x) : g(y, x % y)); return Math.abs(a * b) / g(a, b); },
      abs: (x) => Math.abs(x),
      signum: (x) => (x > 0 ? 1 : x < 0 ? -1 : 0),
      negate: (x) => -x,
      min: (a, b) => (compareValues(a, b) <= 0 ? a : b),
      max: (a, b) => (compareValues(a, b) >= 0 ? a : b),
      compare: (a, b) => {
        const c = compareValues(a, b);
        return c < 0 ? { __ctor: true, name: 'LT', fields: [] } : c > 0 ? { __ctor: true, name: 'GT', fields: [] } : { __ctor: true, name: 'EQ', fields: [] };
      },
      succ: (x) => (typeof x === 'string' ? String.fromCharCode(x.charCodeAt(0) + 1) : x + 1),
      pred: (x) => (typeof x === 'string' ? String.fromCharCode(x.charCodeAt(0) - 1) : x - 1),
      fromIntegral: (x) => x,
      round: (x) => Math.round(x),
      floor: (x) => Math.floor(x),
      ceiling: (x) => Math.ceil(x),
      truncate: (x) => Math.trunc(x),
      sqrt: (x) => Math.sqrt(x),
      id: (x) => x,
      const: (x, y) => x,
      flip: (f, a, b) => applyFn(f, b, a),
      curry: (f, a, b) => applyFn(f, tup([a, b])),
      uncurry: (f, t) => applyFn(f, ...t.items),
      fst: (t) => t.items[0],
      snd: (t) => t.items[1],
      and: (xs) => toList(xs).every((x) => x === true),
      or: (xs) => toList(xs).some((x) => x === true),
      any: (f, xs) => toList(xs).some((x) => applyFn(f, x) === true),
      all: (f, xs) => toList(xs).every((x) => applyFn(f, x) === true),
      lookup: (key, xs) => {
        for (const t of toList(xs)) {
          if (isTuple(t) && eq(t.items[0], key)) return { __ctor: true, name: 'Just', fields: [t.items[1]] };
        }
        return { __ctor: true, name: 'Nothing', fields: [] };
      },
      span: (f, xs) => {
        const arr = toList(xs);
        let i = 0;
        while (i < arr.length && applyFn(f, arr[i]) === true) i++;
        return tup([arr.slice(0, i), arr.slice(i)]);
      },
      break: (f, xs) => {
        const arr = toList(xs);
        let i = 0;
        while (i < arr.length && applyFn(f, arr[i]) !== true) i++;
        return tup([arr.slice(0, i), arr.slice(i)]);
      },
      splitAt: (n, xs) => tup([toList(xs).slice(0, n), toList(xs).slice(n)]),
      partition: (f, xs) => tup([toList(xs).filter((x) => applyFn(f, x) === true), toList(xs).filter((x) => applyFn(f, x) !== true)]),
      find: (f, xs) => {
        for (const x of toList(xs)) if (applyFn(f, x) === true) return { __ctor: true, name: 'Just', fields: [x] };
        return { __ctor: true, name: 'Nothing', fields: [] };
      },
      sort: (xs) => toList(xs).slice().sort(compareValues),
      sortBy: (f, xs) => toList(xs).slice().sort((a, b) => { const r = applyFn(f, a, b); return r && r.__ctor ? (r.name === 'GT' ? 1 : r.name === 'LT' ? -1 : 0) : 0; }),
      nub: (xs) => { const out = []; for (const x of toList(xs)) if (!out.some((y) => eq(x, y))) out.push(x); return out; },
      group: (xs) => { const arr = toList(xs); const out = []; for (const x of arr) { if (out.length && eq(out[out.length - 1][0], x)) out[out.length - 1].push(x); else out.push([x]); } return out; },
      intersperse: (sep, xs) => { const out = []; toList(xs).forEach((x, i) => { if (i) out.push(sep); out.push(x); }); return out; },
      maximum: (xs) => { const arr = toList(xs); if (!arr.length) fail('maximum su lista vuota'); return arr.reduce((a, x) => (compareValues(x, a) > 0 ? x : a)); },
      minimum: (xs) => { const arr = toList(xs); if (!arr.length) fail('minimum su lista vuota'); return arr.reduce((a, x) => (compareValues(x, a) < 0 ? x : a)); },
    };
    if (!Object.prototype.hasOwnProperty.call(table, name)) return undefined;
    const arity = builtinArity(name);
    return applyBuiltinCurried(name, arity, table[name]);
  };
  const toList = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') return [...v];
    if (v === null || v === undefined) return [];
    if (v && v.__ctor && ['Nothing', 'Nothing'].includes(v.name)) return [];
    fail('lista attesa');
    return [];
  };
  const parseRead = (s) => {
    const t = s.trim();
    if (t === 'True') return true;
    if (t === 'False') return false;
    if (/^-?\d+$/.test(t)) return parseInt(t, 10);
    if (/^-?\d+\.\d+$/.test(t)) return parseFloat(t);
    if (/^".*"$/.test(t)) return t.slice(1, -1);
    fail(`read non supportato per: ${s}`);
    return null;
  };

  const evalBin = (node, env) => {
    const op = node.op;
    if (op === '&&') return evalWithEnv(node.a, env) === true ? evalWithEnv(node.b, env) : false;
    if (op === '||') return evalWithEnv(node.a, env) === true ? true : evalWithEnv(node.b, env);
    if (op === '$') return applyFn(evalWithEnv(node.a, env), evalWithEnv(node.b, env));
    if (op === '$!') return applyFn(evalWithEnv(node.a, env), evalWithEnv(node.b, env));
    if (op === '.') {
      const f = evalWithEnv(node.a, env);
      const g = evalWithEnv(node.b, env);
      return makeFn(1, (args) => applyFn(f, applyFn(g, args[0])));
    }
    if (op === '>>' || op === '>>=') {
      const act = evalWithEnv(node.a, env);
      return ioAct(() => {
        const v = runIO(act);
        if (op === '>>') return runIO(evalWithEnv(node.b, env));
        const f = evalWithEnv(node.b, env);
        return runIO(applyFn(f, v));
      });
    }
    if (op === '=<<') {
      const f = evalWithEnv(node.a, env);
      const act = evalWithEnv(node.b, env);
      return ioAct(() => runIO(applyFn(f, runIO(act))));
    }
    if (op === '<$>') {
      const f = evalWithEnv(node.a, env);
      const act = evalWithEnv(node.b, env);
      return ioAct(() => applyFn(f, runIO(act)));
    }
    if (op === '<*>' || op === '<*' || op === '*>') {
      const fa = evalWithEnv(node.a, env);
      const fb = evalWithEnv(node.b, env);
      return ioAct(() => {
        const f = runIO(fa);
        const v = runIO(fb);
        if (op === '<*>') return applyFn(f, v);
        if (op === '<*') return f;
        return v;
      });
    }
    const a = evalWithEnv(node.a, env);
    const b = evalWithEnv(node.b, env);
    return binOp(op, a, b);
  };
  const binOp = (op, a, b) => {
    if (/^`.+`$/.test(op)) {
      const fname = op.slice(1, -1);
      const r = lookupVar(fname, env0);
      if (r.found) return applyFn(r.v, a, b);
      const bi = curriedBuiltin(fname, 0, []);
      if (bi !== undefined) return applyFn(bi, a, b);
      fail(`funzione non definita: ${fname}`);
    }
    if (op === ':') {
      if (typeof b === 'string') return String(a) + b;
      return [a, ...toList(b)];
    }
    if (op === '++') {
      if (typeof a === 'string' && typeof b === 'string') return a + b;
      return toList(a).concat(toList(b));
    }
    if (op === '<>') return toStr(a) + toStr(b);
    if (op === '==') return eq(a, b);
    if (op === '/=') return !eq(a, b);
    if (op === '<') return compareValues(a, b) < 0;
    if (op === '>') return compareValues(a, b) > 0;
    if (op === '<=') return compareValues(a, b) <= 0;
    if (op === '>=') return compareValues(a, b) >= 0;
    if (op === '+') return a + b;
    if (op === '-') return a - b;
    if (op === '*') return a * b;
    if (op === '/') {
      if (b === 0) fail('divisione per zero');
      return a / b;
    }
    if (op === '^') return Math.pow(a, b);
    if (op === '**') return Math.pow(a, b);
    if (op === '^^') return Math.pow(a, b);
    if (op === '!!') {
      const arr = toList(a);
      const i = b < 0 ? arr.length + b : b;
      if (i < 0 || i >= arr.length) fail('indice fuori dalla lista');
      return arr[i];
    }
    fail(`operatore non supportato: ${op}`);
    return null;
  };

  const collectData = (items) => {
    for (const it of items) {
      if (it.kind === 'data') {
        for (const c of it.cons) {
          ctors.set(c.name, { name: c.name, arity: c.arity });
        }
      }
    }
  };
  const defItems = program.filter((it) => it.kind === 'def');
  collectData(program);
  for (const it of defItems) registerDef(it.name, it.clauses);

  try {
    const main = top.get('main') || lookupVar('main', root);
    if (!main.found) {
      return { ok: false, result: null, error: `${FILE}: errore: manca la definizione di main`, phase: 'compile' };
    }
    let mv = main.v;
    if (mv && mv.__fn) mv = applyFn(mv);
    if (mv && mv.__io) runIO(mv);
  } catch (e) {
    rt.flush();
    if (e instanceof LangError) return { ok: false, result: null, error: e.phase === 'compile' ? e.message : `errore: ${e.message}`, phase: e.phase };
    if (e instanceof RangeError && /call stack/.test(e.message)) return { ok: false, result: null, error: 'errore: esecuzione interrotta: ricorsione troppo profonda', phase: 'run' };
    throw e;
  }
  rt.flush();
  return { ok: true, result: null, error: null, phase: 'run' };
}

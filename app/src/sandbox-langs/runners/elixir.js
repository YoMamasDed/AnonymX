import { LangError } from '../clike.js';
import { createRuntime } from '../runtime.js';

const FILE = 'main.ex';
const KWS = new Set(['defmodule', 'do', 'end', 'def', 'defp', 'fn', 'if', 'unless', 'else', 'case', 'cond', 'when', 'for', 'in', 'and', 'or', 'not', 'true', 'false', 'nil', 'after', 'rescue', 'catch', 'try', 'raise', 'with', 'alias', 'import', 'require', 'use', 'module', '__MODULE__', '__ENV__', '__DIR__', 'defstruct', 'defmacro', 'defdelegate', 'defguard', 'defprotocol', 'defimpl', 'receive', 'quote', 'unquote', 'throw', 'exit', 'else']);
const KW_KEYS = new Set(['do', 'else', 'rescue', 'after', 'catch']);

function atom(name) {
  return { __atom: name };
}
function isAtom(v, name) {
  if (!v || typeof v !== 'object' || !('__atom' in v)) return false;
  return name === undefined ? true : v.__atom === name;
}
function tup(items) {
  return { __tuple: true, items };
}
function isTuple(v) {
  return !!v && typeof v === 'object' && v.__tuple === true;
}

function tokenize(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  const push = (t, v, extra) => toks.push({ t, v, line, ...(extra || {}) });
  const identRe = /^[A-Za-z_][A-Za-z0-9_]*[?!]?/;
  const readQuoted = (q) => {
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
      if (c === '\\') {
        const nx = src[j + 1];
        const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'", 0: '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' };
        if (nx === 'x') {
          const h = /^[0-9a-fA-F]{1,2}/.exec(src.slice(j + 2));
          if (h) {
            lit += String.fromCharCode(parseInt(h[0], 16));
            j += 2 + h[0].length;
            continue;
          }
        }
        if (nx === 'u') {
          const h = /^\{([0-9a-fA-F]+)\}|^([0-9a-fA-F]{4})/.exec(src.slice(j + 2));
          if (h) {
            lit += String.fromCodePoint(parseInt(h[1] || h[2], 16));
            j += 2 + h[0].length;
            continue;
          }
        }
        lit += Object.prototype.hasOwnProperty.call(map, nx) ? map[nx] : nx === undefined ? '' : nx;
        if (nx === '\n') line++;
        j += 2;
        continue;
      }
      if (c === q) {
        flush();
        i = j + 1;
        return parts;
      }
      if (q === '"' && c === '#' && src[j + 1] === '{') {
        flush();
        let depth = 1;
        let k = j + 2;
        const start = k;
        while (k < n && depth > 0) {
          const ck = src[k];
          if (ck === '"' || ck === "'") {
            const qq = ck;
            k++;
            while (k < n && src[k] !== qq) {
              if (src[k] === '\\') k++;
              k++;
            }
          } else if (ck === '{') depth++;
          else if (ck === '}') {
            depth--;
            if (depth === 0) break;
          }
          k++;
        }
        if (k >= n) throw new LangError(`${FILE}:${startLine}: errore: interpolazione non chiusa`, 'compile', 0);
        parts.push({ expr: src.slice(start, k) });
        j = k + 1;
        continue;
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
    if (ch === '"' || ch === "'") {
      const parts = readQuoted(ch);
      if (parts.length === 1 && typeof parts[0] === 'string') push('str', parts[0]);
      else push('dstr', parts);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const m = /^(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
      const raw = m[0].replace(/_/g, '');
      let v;
      if (/^0x/i.test(raw)) v = parseInt(raw.slice(2), 16);
      else if (/^0b/i.test(raw)) v = parseInt(raw.slice(2), 2);
      else if (/^0o/i.test(raw)) v = parseInt(raw.slice(2), 8);
      else v = /[.eE]/.test(raw) ? parseFloat(raw) : parseInt(raw, 10);
      push('num', v);
      i += m[0].length;
      continue;
    }
    if (ch === ':' && /[A-Za-z_]/.test(src[i + 1] || '')) {
      const m = identRe.exec(src.slice(i + 1));
      const name = m[0];
      push('atom', name);
      i += 1 + name.length;
      continue;
    }
    if (ch === ':' && src[i + 1] === ':') {
      push('op', '::');
      i += 2;
      continue;
    }
    if (ch === '&' && /[0-9]/.test(src[i + 1] || '')) {
      const m = /^\d+/.exec(src.slice(i + 1));
      push('cap', Number(m[0]));
      i += 1 + m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = identRe.exec(src.slice(i));
      const name = m[0];
      const end = i + name.length;
      if (src[end] === ':' && src[end + 1] !== ':') {
        push('atom', name, { kw: true });
        i = end + 1;
        continue;
      }
      if (KWS.has(name)) push('kw', name);
      else if (/^[A-Z]/.test(name)) push('alias', name);
      else push('id', name);
      i = end;
      continue;
    }
    const multi = ['===', '!==', '|>', '<-', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '<>', '..', '=~', '**', '<<<', '>>>', '&&&', '|||', '~~~', '<<', '>>', '\\', '::'];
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
    if ('+-*/%=<>!&|^.,;:()[]{}@'.includes(ch)) {
      push('op', ch);
      i++;
      continue;
    }
    throw new LangError(`${FILE}:${line}: errore: carattere non riconosciuto '${ch}'`, 'compile', 0);
  }
  push('eof', '');
  return toks;
}

function inspectValue(v, nested = false) {
  if (v === null || v === undefined) return 'nil';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return String(v);
    return String(v);
  }
  if (typeof v === 'string') {
    if (!nested) return v;
    return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"';
  }
  if (isAtom(v)) return ':' + v.__atom;
  if (isTuple(v)) return '{' + v.items.map((x) => inspectValue(x, true)).join(', ') + '}';
  if (Array.isArray(v)) return '[' + v.map((x) => inspectValue(x, true)).join(', ') + ']';
  if (v instanceof Map) {
    const entries = [...v.entries()].map(([k, x]) => `${inspectValue(k, true)} => ${inspectValue(x, true)}`);
    return '%{' + entries.join(', ') + '}';
  }
  if (v && v.__range) return v.__range[0] + '..' + v.__range[1];
  if (v && v.__fn) return '#Function<anon>';
  if (v && v.__regex) return '~r/' + v.pat + '/' + (v.flags || '');
  if (v && v.__builtin) return '&' + v.__builtin;
  return String(v);
}

function toStr(v) {
  if (v === null || v === undefined) return '';
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (isAtom(v)) return v.__atom;
  if (v && v.__range) return inspectValue(v);
  if (isTuple(v)) return v.items.map(toStr).join('');
  if (Array.isArray(v)) return v.map(toStr).join('');
  return inspectValue(v, false);
}

function eq(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (isAtom(a) && isAtom(b)) return a.__atom === b.__atom;
  if (isTuple(a) && isTuple(b)) return a.items.length === b.items.length && a.items.every((x, i) => eq(x, b.items[i]));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
      let found = false;
      for (const [k2, v2] of b) {
        if (eq(k, k2)) {
          if (!eq(v, v2)) return false;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  }
  return false;
}

function mapFind(map, key) {
  for (const [k, v] of map) if (eq(k, key)) return { k, v };
  return null;
}
function mapSet(map, key, val) {
  const hit = mapFind(map, key);
  if (hit) map.set(hit.k, val);
  else map.set(key, val);
  return map;
}
function mapDelete(map, key) {
  const hit = mapFind(map, key);
  if (hit) map.delete(hit.k);
  return map;
}

function compareValues(a, b) {
  const rank = (v) => {
    if (typeof v === 'number') return 1;
    if (isAtom(v)) return 2;
    if (typeof v === 'string') return 3;
    if (Array.isArray(v)) return 4;
    if (isTuple(v)) return 5;
    if (v instanceof Map) return 6;
    return 7;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 1) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 2) return a.__atom < b.__atom ? -1 : a.__atom > b.__atom ? 1 : 0;
  if (ra === 3) return a < b ? -1 : a > b ? 1 : 0;
  if (ra === 4) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = compareValues(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  if (ra === 5) {
    for (let i = 0; i < Math.min(a.items.length, b.items.length); i++) {
      const c = compareValues(a.items[i], b.items[i]);
      if (c !== 0) return c;
    }
    return a.items.length - b.items.length;
  }
  return inspectValue(a).localeCompare(inspectValue(b));
}

function truthy(v) {
  return v !== false && v !== null && v !== undefined;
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
  next() {
    return this.toks[this.p++];
  }
  skipNl() {
    while (this.cur().t === 'nl') this.p++;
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
    if (t.t === 'eof') return 'fine del file';
    if (t.t === 'nl') return 'fine riga';
    return `'${t.v}'`;
  }
  fail(msg) {
    throw new LangError(`${FILE}:${this.cur().line}: errore: ${msg}`, 'compile', 0);
  }
  parseProgram(stop) {
    const body = [];
    for (;;) {
      while (this.cur().t === 'nl' || this.isOp(';')) this.p++;
      const t = this.cur();
      if (t.t === 'eof') break;
      if (stop && stop(t)) break;
      const st = this.parseStmt();
      if (st) body.push(st);
    }
    return body;
  }
  parseStmt() {
    const t = this.cur();
    if (t.t === 'kw') {
      if (t.v === 'defmodule') return this.parseDefmodule();
      if (t.v === 'def' || t.v === 'defp') return this.parseDef(t.v === 'defp');
      if (t.v === 'alias' || t.v === 'import' || t.v === 'require' || t.v === 'use' || t.v === 'defstruct' || t.v === 'defmacro' || t.v === 'defdelegate' || t.v === 'defguard' || t.v === 'module') {
        while (this.cur().t !== 'eof' && this.cur().t !== 'nl') this.p++;
        return null;
      }
      if ((t.v === 'else' || t.v === 'rescue' || t.v === 'after' || t.v === 'catch') && false) void 0;
    }
    if (this.isOp('@')) {
      while (this.cur().t !== 'eof' && this.cur().t !== 'nl') this.p++;
      return null;
    }
    return this.parseExpr();
  }
  parseDefmodule() {
    this.p++;
    this.skipNl();
    let name = '';
    if (this.cur().t === 'alias') {
      name = this.next().v;
      while (this.cur().t === 'op' && this.cur().v === '.') {
        this.p++;
        this.skipNl();
        if (this.cur().t !== 'alias') this.fail('nome modulo atteso');
        name += '.' + this.next().v;
      }
    } else this.fail('nome modulo atteso');
    this.skipNl();
    this.expectKw('do');
    const body = this.parseProgram((tk) => tk.t === 'kw' && tk.v === 'end');
    this.expectKw('end');
    return { k: 'defmodule', name, body };
  }
  parseDef(priv) {
    this.p++;
    this.skipNl();
    const nt = this.cur();
    if (nt.t !== 'id' && nt.t !== 'kw') this.fail('nome funzione atteso');
    const name = this.next().v;
    const params = [];
    if (this.isOp('(')) {
      this.p++;
      this.skipNl();
      if (!this.isOp(')')) {
        for (;;) {
          params.push(this.parsePattern());
          this.skipNl();
          if (this.eatOp(',')) {
            this.skipNl();
            if (this.isOp(')')) break;
            continue;
          }
          break;
        }
      }
      this.skipNl();
      this.expectOp(')');
    }
    let guard = null;
    this.skipNl();
    if (this.eatKw('when')) {
      guard = this.parseExpr();
    }
    this.skipNl();
    let body;
    if (this.eatKw('do')) {
      body = this.parseProgram((tk) => tk.t === 'kw' && (tk.v === 'end' || tk.v === 'rescue' || tk.v === 'after' || tk.v === 'catch'));
      if (this.isKw('rescue')) {
        while (this.cur().t !== 'eof' && !this.isKw('end')) this.p++;
      }
      this.expectKw('end');
    } else {
      if (this.isOp(',')) {
        this.p++;
        this.skipNl();
      }
      const d = this.cur();
      if (d.t === 'atom' && d.v === 'do' && d.kw) {
        this.p++;
        body = [this.parseExpr()];
      } else this.fail("atteso 'do' nella definizione di funzione");
    }
    return { k: 'def', name, params, guard, body, priv };
  }
  parseDoBlock() {
    this.expectKw('do');
    return this.parseProgram((tk) => tk.t === 'kw' && ['end', 'else', 'rescue', 'after', 'catch'].includes(tk.v));
  }
  parseIf(unless) {
    this.p++;
    const cond = this.parseExpr();
    this.skipNl();
    let thenBody;
    let elseBody = [];
    if (this.eatKw('do')) {
      thenBody = this.parseProgram((tk) => tk.t === 'kw' && (tk.v === 'end' || tk.v === 'else'));
      if (this.eatKw('else')) {
        if (this.isKw('if') || this.isKw('unless')) {
          this.skipNl();
          this.eatKw('do');
          elseBody = this.parseProgram((tk) => tk.t === 'kw' && tk.v === 'end');
        } else elseBody = this.parseProgram((tk) => tk.t === 'kw' && tk.v === 'end');
      }
      this.expectKw('end');
    } else {
      thenBody = this.parseKeywordDo();
      this.skipNl();
      if (this.isOp(',')) {
        this.p++;
        this.skipNl();
      }
      if (this.cur().t === 'atom' && this.cur().v === 'else' && this.cur().kw) {
        this.p++;
        elseBody = [this.parseExpr()];
      }
    }
    return { k: 'if', cond, then: thenBody, else: elseBody, unless };
  }
  parseKeywordDo() {
    this.skipNl();
    if (this.isOp(',')) {
      this.p++;
      this.skipNl();
    }
    const d = this.cur();
    if (!(d.t === 'atom' && d.v === 'do' && d.kw)) this.fail("atteso 'do'");
    this.p++;
    return [this.parseExpr()];
  }
  parseFn() {
    this.p++;
    const clauses = [];
    for (;;) {
      this.skipNl();
      if (this.isKw('end')) break;
      const params = [];
      if (!this.isOp('->')) {
        for (;;) {
          params.push(this.parsePattern());
          this.skipNl();
          if (this.eatOp(',')) {
            this.skipNl();
            continue;
          }
          break;
        }
      }
      this.expectOp('->');
      const body = [this.parseExpr()];
      clauses.push({ params, guard: null, body });
      this.skipNl();
      if (this.eatOp(';')) continue;
      if (this.isKw('end')) break;
    }
    this.expectKw('end');
    return { k: 'fn', clauses };
  }
  parseCase() {
    this.p++;
    const subject = this.parseExpr();
    this.skipNl();
    this.expectKw('do');
    const clauses = [];
    for (;;) {
      this.skipNl();
      if (this.isKw('end')) break;
      const pat = this.parsePattern();
      let guard = null;
      if (this.eatKw('when')) guard = this.parseExpr();
      this.skipNl();
      this.expectOp('->');
      const body = [this.parseExpr()];
      clauses.push({ params: [pat], guard, body });
    }
    this.expectKw('end');
    return { k: 'case', subject, clauses };
  }
  parseCond() {
    this.p++;
    this.skipNl();
    this.expectKw('do');
    const clauses = [];
    for (;;) {
      this.skipNl();
      if (this.isKw('end')) break;
      const cond = this.parseExpr();
      this.skipNl();
      this.expectOp('->');
      const body = [this.parseExpr()];
      clauses.push({ cond, body });
    }
    this.expectKw('end');
    return { k: 'cond', clauses };
  }
  parseFor() {
    this.p++;
    const gens = [];
    let body = null;
    let into = null;
    for (;;) {
      this.skipNl();
      if (this.isKw('do')) {
        this.p++;
        body = this.parseProgram((tk) => tk.t === 'kw' && tk.v === 'end');
        this.expectKw('end');
        break;
      }
      if (this.cur().t === 'atom' && this.cur().kw && (this.cur().v === 'do' || this.cur().v === 'into' || this.cur().v === 'reduce')) {
        const key = this.next().v;
        const val = this.parseExpr();
        if (key === 'do') body = [val];
        else if (key === 'into') into = val;
        this.skipNl();
        if (this.eatOp(',')) continue;
        if (this.isKw('do')) continue;
        break;
      }
      const save = this.p;
      let isGen = false;
      if (this.isOp('(')) {
        this.p++;
        try {
          const pat = this.parsePattern();
          this.skipNl();
          if (this.eatOp('<-')) {
            const list = this.parseExpr();
            this.expectOp(')');
            gens.push({ pat, list });
            isGen = true;
          }
        } catch (e) {
          void e;
        }
        if (!isGen) {
          this.p = save;
        }
      }
      if (!isGen) {
        const pat = this.parsePattern();
        this.skipNl();
        if (this.eatOp('<-')) {
          const list = this.parseExpr();
          gens.push({ pat, list });
          isGen = true;
        } else {
          this.p = save;
        }
      }
      if (!isGen) {
        const filter = this.parseExpr();
        gens.push({ filter });
      }
      this.skipNl();
      if (this.eatOp(',')) continue;
      if (this.isKw('do')) {
        this.p++;
        body = this.parseProgram((tk) => tk.t === 'kw' && tk.v === 'end');
        this.expectKw('end');
        break;
      }
      if (this.cur().t === 'atom' && this.cur().kw && (this.cur().v === 'do' || this.cur().v === 'into')) continue;
      break;
    }
    return { k: 'for', gens, body: body || [], into };
  }
  parsePattern() {
    this.skipNl();
    const left = this.parsePatternAtom();
    if (this.isOp('|')) {
      this.p++;
      const tail = this.parsePattern();
      return { k: 'pcons', h: left, t: tail };
    }
    if (this.isOp('=')) {
      this.p++;
      const right = this.parsePattern();
      return { k: 'palias', pat: left, var: right };
    }
    return left;
  }
  parsePatternAtom() {
    this.skipNl();
    const t = this.cur();
    if (t.t === 'num') {
      this.p++;
      return { k: 'num', v: t.v };
    }
    if (t.t === 'str' || t.t === 'dstr') return this.parsePrimary();
    if (t.t === 'atom') {
      this.p++;
      return { k: 'atom', v: t.v };
    }
    if (t.t === 'kw' && (t.v === 'true' || t.v === 'false' || t.v === 'nil')) {
      this.p++;
      return { k: 'lit', v: t.v === 'true' ? true : t.v === 'false' ? false : null };
    }
    if (t.t === 'id') {
      this.p++;
      return { k: 'pvar', name: t.v };
    }
    if (t.t === 'op' && t.v === '^') {
      this.p++;
      const vt = this.next();
      return { k: 'ppin', name: vt.v };
    }
    if (t.t === 'op' && t.v === '-') {
      this.p++;
      const nt = this.next();
      if (nt.t === 'num') return { k: 'num', v: -nt.v };
      this.fail('numero atteso dopo -');
    }
    if (t.t === 'op' && t.v === '(') {
      this.p++;
      const inner = this.parsePattern();
      this.skipNl();
      this.expectOp(')');
      return inner;
    }
    if (t.t === 'op' && t.v === '[') {
      this.p++;
      const items = [];
      this.skipNl();
      if (!this.isOp(']')) {
        for (;;) {
          const it = this.parsePattern();
          if (it.k === 'pcons') {
            items.push(it);
            this.skipNl();
            break;
          }
          items.push(it);
          this.skipNl();
          if (this.eatOp(',')) {
            this.skipNl();
            if (this.isOp(']')) break;
            continue;
          }
          break;
        }
      }
      this.expectOp(']');
      return { k: 'plist', items };
    }
    if (t.t === 'op' && t.v === '{') {
      this.p++;
      const items = [];
      this.skipNl();
      if (!this.isOp('}')) {
        for (;;) {
          items.push(this.parsePattern());
          this.skipNl();
          if (this.eatOp(',')) {
            this.skipNl();
            if (this.isOp('}')) break;
            continue;
          }
          break;
        }
      }
      this.expectOp('}');
      return { k: 'ptuple', items };
    }
    if (t.t === 'op' && t.v === '%') {
      this.p++;
      this.skipNl();
      if (this.cur().t === 'alias') this.fail('struct non supportati nella sandbox');
      this.expectOp('{');
      const entries = [];
      this.skipNl();
      if (!this.isOp('}')) {
        for (;;) {
          const kt = this.cur();
          let key;
          if (kt.t === 'atom' && kt.kw) {
            this.p++;
            key = { k: 'atom', v: kt.v };
          } else {
            key = this.parsePatternAtom();
            this.skipNl();
            this.expectOp('=>');
          }
          const val = this.parsePattern();
          entries.push([key, val]);
          this.skipNl();
          if (this.eatOp(',')) {
            this.skipNl();
            if (this.isOp('}')) break;
            continue;
          }
          break;
        }
      }
      this.expectOp('}');
      return { k: 'pmap', entries };
    }
    if (t.t === 'op' && t.v === '+' && this.peek().t === 'num') {
      this.p++;
      return { k: 'num', v: this.next().v };
    }
    this.fail(`pattern non valido vicino a ${this.desc()}`);
    return null;
  }
  parseExpr() {
    return this.parseMatch();
  }
  parseMatch() {
    this.skipNl();
    const left = this.parsePipe();
    this.skipNl();
    if (this.isOp('=')) {
      this.p++;
      const val = this.parseMatch();
      return { k: 'match', pat: left, val };
    }
    return left;
  }
  parsePipe() {
    let left = this.parseOr();
    for (;;) {
      this.skipNl();
      if (!this.isOp('|>')) break;
      this.p++;
      const right = this.parseOr();
      left = { k: 'pipe', a: left, b: right };
    }
    return left;
  }
  parseOr() {
    let left = this.parseAnd();
    for (;;) {
      this.skipNl();
      const t = this.cur();
      if ((t.t === 'op' && t.v === '||') || (t.t === 'kw' && t.v === 'or')) {
        this.p++;
        left = { k: 'bin', op: '||', a: left, b: this.parseAnd() };
      } else break;
    }
    return left;
  }
  parseAnd() {
    let left = this.parseCompare();
    for (;;) {
      this.skipNl();
      const t = this.cur();
      if ((t.t === 'op' && t.v === '&&') || (t.t === 'kw' && t.v === 'and')) {
        this.p++;
        left = { k: 'bin', op: '&&', a: left, b: this.parseCompare() };
      } else break;
    }
    return left;
  }
  parseCompare() {
    let left = this.parseConcat();
    for (;;) {
      this.skipNl();
      const t = this.cur();
      if ((t.t === 'op' && ['==', '!=', '===', '!==', '=~', '<', '>', '<=', '>='].includes(t.v)) || (t.t === 'kw' && t.v === 'in')) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseConcat() };
      } else break;
    }
    return left;
  }
  parseConcat() {
    let left = this.parseRange();
    for (;;) {
      this.skipNl();
      const t = this.cur();
      if (t.t === 'op' && ['<>', '++', '--'].includes(t.v)) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseRange() };
      } else break;
    }
    return left;
  }
  parseRange() {
    let left = this.parseAdd();
    this.skipNl();
    if (this.isOp('..')) {
      this.p++;
      left = { k: 'range', a: left, b: this.parseAdd() };
    }
    return left;
  }
  parseAdd() {
    let left = this.parseMul();
    for (;;) {
      this.skipNl();
      const t = this.cur();
      if (t.t === 'op' && (t.v === '+' || t.v === '-')) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseMul() };
      } else break;
    }
    return left;
  }
  parseMul() {
    let left = this.parseUnary();
    for (;;) {
      this.skipNl();
      const t = this.cur();
      if (t.t === 'op' && ['*', '/'].includes(t.v)) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.parseUnary() };
      } else break;
    }
    return left;
  }
  parseUnary() {
    this.skipNl();
    const t = this.cur();
    if (t.t === 'op' && (t.v === '!' || t.v === '-' || t.v === '+')) {
      this.p++;
      return { k: 'unary', op: t.v, a: this.parseUnary() };
    }
    if (t.t === 'kw' && t.v === 'not') {
      this.p++;
      return { k: 'unary', op: '!', a: this.parseUnary() };
    }
    if (t.t === 'op' && t.v === '&') {
      this.p++;
      return { k: 'capture', e: this.parseExpr() };
    }
    if (t.t === 'op' && t.v === '^') {
      this.p++;
      return { k: 'pin', e: this.parseUnary() };
    }
    return this.parsePostfix(this.parsePrimary());
  }
  parsePostfix(expr) {
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && t.v === '.') {
        this.p++;
        this.skipNl();
        if (this.isOp('(')) {
          const args = this.parseArgs();
          expr = { k: 'anoncall', callee: expr, args };
          continue;
        }
        const nt = this.cur();
        if (nt.t === 'id' || nt.t === 'kw' || nt.t === 'alias') {
          this.p++;
          expr = { k: 'dot', obj: expr, name: nt.v };
          continue;
        }
        this.fail("atteso nome dopo '.'");
      }
      if (t.t === 'op' && t.v === '(') {
        const args = this.parseArgs();
        expr = { k: 'call', callee: expr, args };
        continue;
      }
      break;
    }
    return expr;
  }
  parseArgs() {
    this.expectOp('(');
    this.skipNl();
    const args = [];
    const kw = [];
    if (!this.isOp(')')) {
      for (;;) {
        this.skipNl();
        if (this.isOp(')')) break;
        const t = this.cur();
        if (t.t === 'atom' && t.kw) {
          this.p++;
          this.skipNl();
          kw.push(tup([atom(t.v), this.parseExpr()]));
        } else {
          args.push(this.parseExpr());
        }
        this.skipNl();
        if (this.eatOp(',')) {
          this.skipNl();
          continue;
        }
        break;
      }
    }
    this.skipNl();
    this.expectOp(')');
    if (kw.length) args.push(kw);
    return args;
  }
  parsePrimary() {
    this.skipNl();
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
      return { k: 'dstr', parts: t.v };
    }
    if (t.t === 'atom') {
      this.p++;
      return { k: 'atom', v: t.v };
    }
    if (t.t === 'cap') {
      this.p++;
      return { k: 'cap', n: t.v };
    }
    if (t.t === 'alias') {
      this.p++;
      return { k: 'alias', name: t.v };
    }
    if (t.t === 'kw') {
      if (t.v === 'true' || t.v === 'false' || t.v === 'nil') {
        this.p++;
        return { k: 'lit', v: t.v === 'true' ? true : t.v === 'false' ? false : null };
      }
      if (t.v === 'fn') return this.parseFn();
      if (t.v === 'if' || t.v === 'unless') return this.parseIf(t.v === 'unless');
      if (t.v === 'case') return this.parseCase();
      if (t.v === 'cond') return this.parseCond();
      if (t.v === 'for') return this.parseFor();
      if (t.v === '__MODULE__') {
        this.p++;
        return { k: 'module' };
      }
      if (t.v === 'raise') {
        this.p++;
        let msg = null;
        if (!this.curIsExprEnd()) msg = this.parseExpr();
        return { k: 'raise', msg };
      }
      if (t.v === 'do') {
        this.p++;
        const body = this.parseProgram((tk) => tk.t === 'kw' && tk.v === 'end');
        this.expectKw('end');
        return { k: 'doblock', body };
      }
      this.fail(`espressione non valida vicino a ${this.desc()}`);
    }
    if (t.t === 'id') {
      this.p++;
      if (t.v === 'puts' || t.v === 'inspect' || t.v === 'raise') void 0;
      return { k: 'var', name: t.v };
    }
    if (t.t === 'op' && t.v === '(') {
      this.p++;
      this.skipNl();
      if (this.eatOp(')')) return { k: 'lit', v: null };
      const e = this.parseExpr();
      this.skipNl();
      this.expectOp(')');
      if (this.isOp(',')) this.fail('tuple senza parentesi non supportate');
      return e;
    }
    if (t.t === 'op' && t.v === '[') {
      this.p++;
      this.skipNl();
      const items = [];
      if (!this.isOp(']')) {
        for (;;) {
          this.skipNl();
          if (this.isOp(']')) break;
          const ct = this.cur();
          if (ct.t === 'atom' && ct.kw) {
            this.p++;
            this.skipNl();
            const val = this.parseExpr();
            items.push({ k: 'kwpair', key: ct.v, val });
          } else {
            const it = this.parseExpr();
            if (this.isOp('|')) {
              this.p++;
              this.skipNl();
              const tail = this.parseExpr();
              items.push({ k: 'cons', h: it, t: tail });
              this.skipNl();
              break;
            }
            items.push(it);
          }
          this.skipNl();
          if (this.eatOp(',')) continue;
          break;
        }
      }
      this.skipNl();
      this.expectOp(']');
      return { k: 'list', items };
    }
    if (t.t === 'op' && t.v === '{') {
      this.p++;
      this.skipNl();
      const items = [];
      if (!this.isOp('}')) {
        for (;;) {
          this.skipNl();
          if (this.isOp('}')) break;
          const ct = this.cur();
          if (ct.t === 'atom' && ct.kw) {
            this.p++;
            this.skipNl();
            items.push({ k: 'kwpair', key: ct.v, val: this.parseExpr() });
          } else items.push(this.parseExpr());
          this.skipNl();
          if (this.eatOp(',')) continue;
          break;
        }
      }
      this.skipNl();
      this.expectOp('}');
      return { k: 'tuple', items };
    }
    if (t.t === 'op' && t.v === '%') {
      this.p++;
      this.skipNl();
      if (this.cur().t === 'alias') this.fail('struct non supportati nella sandbox');
      this.expectOp('{');
      this.skipNl();
      const entries = [];
      if (!this.isOp('}')) {
        for (;;) {
          this.skipNl();
          if (this.isOp('}')) break;
          const ct = this.cur();
          let key;
          if (ct.t === 'atom' && ct.kw) {
            this.p++;
            key = { k: 'atom', v: ct.v };
          } else {
            key = this.parseExpr();
            this.skipNl();
            this.expectOp('=>');
          }
          this.skipNl();
          const val = this.parseExpr();
          entries.push([key, val]);
          this.skipNl();
          if (this.eatOp(',')) continue;
          break;
        }
      }
      this.skipNl();
      this.expectOp('}');
      return { k: 'map', entries };
    }
    if (t.t === 'op' && t.v === '~') {
      this.p++;
      if (this.cur().t === 'str') {
        const pat = this.next().v;
        let flags = '';
        while (this.cur().t === 'id') flags += this.next().v;
        return { k: 'regex', pat, flags };
      }
      this.fail('sigliatura non supportata');
    }
    this.fail(`espressione non valida vicino a ${this.desc()}`);
    return null;
  }
  curIsExprEnd() {
    const t = this.cur();
    return t.t === 'eof' || t.t === 'nl' || (t.t === 'op' && [';', ')', ']', '}', ','].includes(t.v));
  }
}

class Env {
  constructor(parent, mod) {
    this.vars = new Map();
    this.parent = parent || null;
    this.mod = mod !== undefined ? mod : parent ? parent.mod : '';
  }
  has(name) {
    for (let e = this; e; e = e.parent) if (e.vars.has(name)) return true;
    return false;
  }
  get(name) {
    for (let e = this; e; e = e.parent) if (e.vars.has(name)) return e.vars.get(name);
    return undefined;
  }
  set(name, v) {
    this.vars.set(name, v);
  }
}

export async function runElixir(code, io) {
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
    for (const l of lines) stdinLines.push(l + '\n');
  };

  const modules = new Map();
  const moduleTable = (name) => {
    if (!modules.has(name)) modules.set(name, new Map());
    return modules.get(name);
  };
  const keyOf = (name, arity) => `${name}/${arity}`;

  const ev = (node, env) => {
    switch (node.k) {
      case 'num':
        return node.v;
      case 'str':
        return node.v;
      case 'lit':
        return node.v;
      case 'atom':
        return atom(node.v);
      case 'regex':
        return { __regex: true, pat: node.pat, flags: node.flags };
      case 'dstr': {
        let out = '';
        for (const part of node.parts) {
          if (typeof part === 'string') out += part;
          else {
            const sub = new Parser(part.expr).parseProgram();
            let val;
            for (const st of sub) val = ev(st, env);
            out += toStr(val);
          }
        }
        return out;
      }
      case 'var': {
        if (env.has(node.name)) return env.get(node.name);
        if (node.name === '__MODULE__') return atom('Elixir.' + env.mod);
        return callBare(node.name, [], env);
      }
      case 'alias':
        return atom('Elixir.' + node.name);
      case 'module':
        return atom('Elixir.' + env.mod);
      case 'kwpair':
        return tup([atom(node.key), ev(node.val, env)]);
      case 'list': {
        const out = [];
        for (const it of node.items) {
          if (it.k === 'cons') {
            const h = ev(it.h, env);
            if (Array.isArray(h)) out.push(...h);
            else out.push(h);
            const t = ev(it.t, env);
            if (Array.isArray(t)) out.push(...t);
            else if (t !== null && t !== undefined) fail('coda di lista non valida');
            else out.push(t);
          } else {
            const v = ev(it, env);
            if (it.k === 'kwpair') out.push(v);
            else out.push(v);
          }
        }
        return out;
      }
      case 'cons': {
        const h = ev(node.h, env);
        const t = ev(node.t, env);
        const out = Array.isArray(h) ? h.slice() : [h];
        if (Array.isArray(t)) out.push(...t);
        else if (t === null || t === undefined) out.push(t);
        else fail('coda di lista non valida');
        return out;
      }
      case 'tuple':
        return tup(node.items.map((x) => ev(x, env)));
      case 'map': {
        const m = new Map();
        for (const [kn, vn] of node.entries) m.set(ev(kn, env), ev(vn, env));
        return m;
      }
      case 'range': {
        const a = ev(node.a, env);
        const b = ev(node.b, env);
        if (typeof a !== 'number' || typeof b !== 'number') fail('intervallo non valido');
        const out = [];
        if (a <= b) for (let x = a; x <= b; x++) out.push(x);
        else for (let x = a; x >= b; x--) out.push(x);
        if (out.length > 1000000) fail('intervallo troppo grande per la sandbox');
        return out;
      }
      case 'unary': {
        if (node.op === '!') return !truthy(ev(node.a, env));
        const v = ev(node.a, env);
        return node.op === '-' ? -v : +v;
      }
      case 'bin':
        return evalBin(node, env);
      case 'pipe': {
        const left = ev(node.a, env);
        const r = node.b;
        if (r.k === 'call') {
          const args = [left, ...r.args.map((a) => ev(a, env))];
          return evalCall(r.callee, args, env);
        }
        return evalCall(r, [left], env);
      }
      case 'match': {
        const val = ev(node.val, env);
        matchPattern(node.pat, val, env);
        return val;
      }
      case 'capture': {
        const e = node.e;
        const caps = [];
        const scan = (n) => {
          if (!n || typeof n !== 'object') return;
          if (n.k === 'cap') {
            if (caps.indexOf(n.n) < 0) caps.push(n.n);
            return;
          }
          for (const key of Object.keys(n)) {
            const v = n[key];
            if (Array.isArray(v)) v.forEach(scan);
            else if (v && typeof v === 'object') scan(v);
          }
        };
        scan(e);
        const max = caps.length ? Math.max(...caps) : 0;
        if (max === 0) return callableFromExpr(e, env);
        return { __fn: true, arity: max, fn: (args) => evalWithCaps(e, env, args) };
      }
      case 'cap':
        fail('&1 usato fuori da una cattura');
        return null;
      case 'fn': {
        return {
          __fn: true,
          arity: node.clauses[0].params.length,
          clauses: node.clauses,
          env,
          fn: (args) => callFn({ __fn: true, clauses: node.clauses, env }, args),
        };
      }
      case 'call':
        return evalCall(node.callee, node.args.map((a) => ev(a, env)), env);
      case 'anoncall': {
        const f = ev(node.callee, env);
        const args = node.args.map((a) => ev(a, env));
        return invokeFn(f, args);
      }
      case 'dot': {
        const obj = ev(node.obj, env);
        if (isAtom(obj) && typeof obj.__atom === 'string' && obj.__atom.startsWith('Elixir.')) {
          return { __modfun: obj.__atom.slice(7), name: node.name };
        }
        if (obj instanceof Map) {
          for (const [k, v] of obj) if (isAtom(k) && k.__atom === node.name) return v;
          return null;
        }
        if (isTuple(obj)) {
          if (node.name === 'elem') return obj.items[0];
          fail(`campo sconosciuto: ${node.name}`);
        }
        if (isAtom(obj)) return atom(`${obj.__atom}.${node.name}`);
        fail(`accesso non supportato a .${node.name}`);
        return null;
      }
      case 'if': {
        const c = truthy(ev(node.cond, env));
        const branch = node.unless ? !c : c;
        return runBody(branch ? node.then : node.else, new Env(env));
      }
      case 'case': {
        const subj = ev(node.subject, env);
        for (const cl of node.clauses) {
          const cenv = new Env(env);
          if (tryMatch(cl.params[0], subj, cenv) && (!cl.guard || truthy(ev(cl.guard, cenv)))) return runBody(cl.body, cenv);
        }
        fail('nessuna clausola case corrisponde al valore');
        return null;
      }
      case 'cond': {
        for (const cl of node.clauses) {
          if (truthy(ev(cl.cond, env))) return runBody(cl.body, new Env(env));
        }
        fail('nessuna condizione di cond è vera');
        return null;
      }
      case 'for': {
        const results = [];
        const loop = (idx, lenv) => {
          tick();
          if (idx >= node.gens.length) {
            results.push(runBody(node.body, new Env(lenv)));
            return;
          }
          const g = node.gens[idx];
          if (g.filter) {
            if (truthy(ev(g.filter, lenv))) loop(idx + 1, lenv);
            return;
          }
          const listVal = ev(g.list, lenv);
          const items = Array.isArray(listVal) ? listVal : listVal && listVal.__range ? listVal.__range : fail('generatore for richiede una lista');
          for (const it of items) {
            const ienv = new Env(lenv);
            matchPattern(g.pat, it, ienv);
            loop(idx + 1, ienv);
          }
        };
        loop(0, new Env(env));
        if (node.into) {
          const target = ev(node.into, env);
          if (target instanceof Map) {
            const m = new Map(target);
            for (const r of results) if (isTuple(r) && r.items.length === 2) mapSet(m, r.items[0], r.items[1]);
            return m;
          }
          return results;
        }
        return results;
      }
      case 'doblock':
        return runBody(node.body, new Env(env));
      case 'raise': {
        const msg = node.msg ? toStr(ev(node.msg, env)) : 'errore';
        fail(msg);
        return null;
      }
      case 'defmodule': {
        moduleTable(node.name);
        const menv = new Env(env, node.name);
        runBody(node.body, menv);
        return atom('Elixir.' + node.name);
      }
      case 'def': {
        const table = moduleTable(env.mod);
        const key = keyOf(node.name, node.params.length);
        if (!table.has(key)) table.set(key, { clauses: [] });
        table.get(key).clauses.push({ params: node.params, guard: node.guard, body: node.body });
        return atom('Elixir.' + (env.mod || ''));
      }
      case 'pin': {
        const v = env.get(node.e.name);
        if (v === undefined) fail(`variabile non definita: ${node.e.name}`);
        return v;
      }
      default:
        fail(`espressione non supportata: ${node.k}`);
        return null;
    }
  };

  const evalWithCaps = (node, env, args) => {
    const cenv = new Env(env);
    const scan = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.k === 'cap') {
        cenv.set('__cap' + n.n, args[n.n - 1]);
        return;
      }
      for (const key of Object.keys(n)) {
        const v = n[key];
        if (Array.isArray(v)) v.forEach(scan);
        else if (v && typeof v === 'object') scan(v);
      }
    };
    scan(node);
    const rewrite = (n) => {
      if (!n || typeof n !== 'object') return n;
      if (n.k === 'cap' && n.n === 1) return { k: 'var', name: '__cap1' };
      if (n.k === 'cap') return n;
      const out = Array.isArray(n) ? [] : { ...n };
      for (const key of Object.keys(n)) {
        const v = n[key];
        if (Array.isArray(v)) out[key] = v.map(rewrite);
        else if (v && typeof v === 'object') out[key] = rewrite(v);
        else out[key] = v;
      }
      return out;
    };
    let target = node;
    if (node.k === 'bin' && ['+', '-', '*', '/', '<', '>', '<=', '>=', '==', '!=', '<>', '++'].includes(node.op) && node.a.k === 'cap' && node.b.k === 'cap') {
      const fn = (a, b) => evalBin({ k: 'bin', op: node.op, a, b }, env);
      const wrap = (n) => (n.k === 'cap' ? { k: 'bound', v: args[n.n - 1] } : rewrite(n));
      return fn(wrap(node.a), wrap(node.b));
    }
    cenv.set('__cap1', args[0]);
    cenv.set('__cap2', args[1]);
    if (node.k === 'cap') return args[node.n - 1];
    target = rewrite(node);
    return ev(target, cenv);
  };

  const callableFromExpr = (node, env) => {
    if (node.k === 'var') {
      return { __fn: true, arity: 1, fn: (args) => resolveCall(node.name, args, env) };
    }
    if (node.k === 'dot') {
      return { __fn: true, arity: 1, fn: (args) => evalCall(node, args, env) };
    }
    return ev(node, env);
  };

  const runBody = (stmts, env) => {
    let last = null;
    for (const st of stmts) last = ev(st, env);
    return last;
  };

  const bindPattern = (pat, val, binds, env) => {
    switch (pat.k) {
      case 'pvar':
        if (pat.name === '_') return true;
        if (binds.has(pat.name)) return eq(binds.get(pat.name), val);
        binds.set(pat.name, val);
        return true;
      case 'num':
        return typeof val === 'number' && val === pat.v;
      case 'str':
        return typeof val === 'string' && val === pat.v;
      case 'atom':
        return isAtom(val, pat.v);
      case 'lit':
        return val === pat.v;
      case 'ppin': {
        const v = env.get(pat.name);
        return eq(v, val);
      }
      case 'pcons': {
        if (!Array.isArray(val)) return false;
        const hlen = pat.h.k === 'plist' ? pat.h.items.length : 1;
        if (val.length < hlen) return false;
        if (pat.h.k === 'plist') {
          for (let i = 0; i < pat.h.items.length; i++) if (!bindPattern(pat.h.items[i], val[i], binds, env)) return false;
        } else if (!bindPattern(pat.h, val[0], binds, env)) return false;
        const tail = Array.isArray(pat.t.items) ? pat.t : pat.t;
        if (pat.t.k === 'plist') return bindPattern(pat.t, val.slice(hlen), binds, env);
        return bindPattern(tail, val.slice(hlen), binds, env);
      }
      case 'palias':
        return bindPattern(pat.pat, val, binds, env) && bindPattern(pat.var, val, binds, env);
      case 'plist': {
        if (!Array.isArray(val)) return false;
        const items = pat.items;
        let hasCons = false;
        let fixed = items.length;
        for (const it of items) if (it.k === 'pcons') hasCons = true;
        if (!hasCons && val.length !== fixed) return false;
        for (let i = 0; i < items.length; i++) {
          if (items[i].k === 'pcons') {
            return bindPattern(items[i], val.slice(i), binds, env);
          }
          if (i >= val.length || !bindPattern(items[i], val[i], binds, env)) return false;
        }
        return true;
      }
      case 'ptuple': {
        if (!isTuple(val) || val.items.length !== pat.items.length) return false;
        for (let i = 0; i < pat.items.length; i++) if (!bindPattern(pat.items[i], val.items[i], binds, env)) return false;
        return true;
      }
      case 'pmap': {
        if (!(val instanceof Map)) return false;
        for (const [k, v] of pat.entries) {
          const key = k.k === 'atom' ? atom(k.v) : ev(k, env);
          let found = false;
          let fv;
          for (const [rk, rv] of val) if (eq(rk, key)) { found = true; fv = rv; break; }
          if (!found || !bindPattern(v, fv, binds, env)) return false;
        }
        return true;
      }
      case 'var': {
        return bindPattern({ k: 'pvar', name: pat.name }, val, binds, env);
      }
      case 'pin': {
        const v = env.get(pat.e.name);
        return eq(v, val);
      }
      case 'tuple': {
        if (!isTuple(val) || val.items.length !== pat.items.length) return false;
        for (let i = 0; i < pat.items.length; i++) if (!bindPattern(pat.items[i], val.items[i], binds, env)) return false;
        return true;
      }
      case 'cons': {
        if (!Array.isArray(val) || val.length < 1) return false;
        if (pat.h && pat.h.k === 'list') {
          if (!bindPattern({ k: 'plist', items: pat.h.items }, val.slice(0, val.length - (Array.isArray(pat.t) ? 0 : 1)), binds, env)) return false;
        } else if (!bindPattern(pat.h, val[0], binds, env)) return false;
        if (pat.h && pat.h.k === 'list') {
          if (!bindPattern(pat.t, [], binds, env)) return false;
          return true;
        }
        return bindPattern(pat.t, val.slice(1), binds, env);
      }
      case 'kwpair': {
        if (!isTuple(val) || val.items.length !== 2 || !isAtom(val.items[0], pat.key)) return false;
        return bindPattern(pat.val, val.items[1], binds, env);
      }
      case 'list': {
        if (!Array.isArray(val)) return false;
        let vi = 0;
        for (let i = 0; i < pat.items.length; i++) {
          const it = pat.items[i];
          if (it.k === 'cons') {
            return bindPattern(it, val.slice(vi), binds, env);
          }
          if (vi >= val.length) return false;
          if (!bindPattern(it, val[vi], binds, env)) return false;
          vi++;
        }
        return vi === val.length;
      }
      case 'map': {
        if (!(val instanceof Map)) return false;
        for (const [kn, vn] of pat.entries) {
          const key = ev(kn, env);
          let found = false;
          let fv;
          for (const [rk, rv] of val) if (eq(rk, key)) { found = true; fv = rv; break; }
          if (!found || !bindPattern(vn, fv, binds, env)) return false;
        }
        return true;
      }
      default:
        return eq(ev(pat, env), val);
    }
  };
  const tryMatch = (pat, val, env) => {
    const binds = new Map();
    if (!bindPattern(pat, val, binds, env)) return false;
    for (const [k, v] of binds) env.set(k, v);
    return true;
  };
  const matchPattern = (pat, val, env) => {
    if (!tryMatch(pat, val, env)) fail('pattern non corrispondente');
  };

  const evalBin = (node, env) => {
    const op = node.op;
    if (op === '&&') {
      const a = ev(node.a, env);
      return truthy(a) ? ev(node.b, env) : a;
    }
    if (op === '||') {
      const a = ev(node.a, env);
      return truthy(a) ? a : ev(node.b, env);
    }
    if (node.a && node.a.k === 'bound') {
      const a = node.a.v;
      const b = node.b.k === 'bound' ? node.b.v : ev(node.b, env);
      return applyBinOp(op, a, b);
    }
    const a = ev(node.a, env);
    const b = ev(node.b, env);
    return applyBinOp(op, a, b);
  };
  const applyBinOp = (op, a, b) => {
    switch (op) {
      case '+':
        if (typeof a === 'number' && typeof b === 'number') return a + b;
        fail('operazione + non valida');
        break;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/': {
        if (b === 0) fail('divisione per zero');
        const r = a / b;
        return Number.isInteger(r) && typeof a === 'number' ? r : r;
      }
      case '<>':
        return toStr(a) + toStr(b);
      case '++':
        if (!Array.isArray(a) || !Array.isArray(b)) fail('++ richiede due liste');
        return a.concat(b);
      case '--': {
        if (!Array.isArray(a) || !Array.isArray(b)) fail('-- richiede due liste');
        const out = a.slice();
        for (const x of b) {
          const idx = out.findIndex((y) => eq(x, y));
          if (idx >= 0) out.splice(idx, 1);
        }
        return out;
      }
      case '==':
      case '===':
        return eq(a, b);
      case '!=':
      case '!==':
        return !eq(a, b);
      case '<':
        return compareValues(a, b) < 0;
      case '>':
        return compareValues(a, b) > 0;
      case '<=':
        return compareValues(a, b) <= 0;
      case '>=':
        return compareValues(a, b) >= 0;
      case '=~': {
        if (b && b.__regex) return new RegExp(b.pat, b.flags || '').test(toStr(a));
        return toStr(a).includes(toStr(b));
      }
      case 'in': {
        if (Array.isArray(b)) return b.some((x) => eq(x, a));
        if (b && b.__range) return a >= b.__range[0] && a <= b.__range[1];
        fail('in richiede una lista o un intervallo');
        break;
      }
      default:
        fail(`operatore non supportato: ${op}`);
    }
    return null;
  };

  const invokeFn = (f, args) => {
    if (!f) fail('tentativo di chiamare un valore che non è una funzione');
    if (f.__builtin) return f.__builtin(args);
    if (f.__fn) {
      depth++;
      if (depth > 400) fail('esecuzione interrotta: ricorsione troppo profonda');
      try {
        return callFn(f, args);
      } finally {
        depth--;
      }
    }
    fail('tentativo di chiamare un valore che non è una funzione');
    return null;
  };
  const callFn = (f, args) => {
    if (f.clauses) {
      for (const cl of f.clauses) {
        if (cl.params.length !== args.length) continue;
        const cenv = new Env(f.env);
        const binds = new Map();
        let ok = true;
        for (let i = 0; i < cl.params.length; i++) {
          if (!bindPattern(cl.params[i], args[i], binds, cenv)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        for (const [k, v] of binds) cenv.set(k, v);
        if (cl.guard && !truthy(ev(cl.guard, cenv))) continue;
        return runBody(cl.body, cenv);
      }
      fail('nessuna clausola della funzione corrisponde agli argomenti');
    }
    return f.fn(args);
  };

  const callModule = (mod, name, args) => {
    const table = modules.get(mod);
    if (table) {
      const entry = table.get(keyOf(name, args.length));
      if (entry) {
        return callFn({ clauses: entry.clauses, env: new Env(null, mod) }, args);
      }
      fail(`funzione non definita: ${mod}.${name}/${args.length}`);
    }
    const built = builtinModule(mod, name, args);
    if (built !== undefined) return built;
    fail(`modulo sconosciuto: ${mod}`);
    return null;
  };

  const evalCall = (callee, args, env) => {
    if (callee.k === 'var') return resolveCall(callee.name, args, env);
    if (callee.k === 'dot') {
      const obj = ev(callee.obj, env);
      if (isAtom(obj) && typeof obj.__atom === 'string' && obj.__atom.startsWith('Elixir.')) {
        return callModule(obj.__atom.slice(7), callee.name, args);
      }
      if (obj instanceof Map) {
        for (const [k, v] of obj) if (isAtom(k) && k.__atom === callee.name) return invokeFn(v, args);
        fail(`chiave non trovata: ${callee.name}`);
      }
      fail(`chiamata non supportata su .${callee.name}`);
    }
    if (callee.k === 'anoncall' || callee.k === 'var' || callee.k === 'fn') {
      return invokeFn(ev(callee, env), args);
    }
    const f = ev(callee, env);
    if (f && (f.__modfun || f.__fn || f.__builtin)) {
      if (f.__modfun) return callModule(f.__modfun, f.name, args);
      return invokeFn(f, args);
    }
    fail('tentativo di chiamare un valore che non è una funzione');
    return null;
  };

  const resolveCall = (name, args, env) => {
    const table = modules.get(env.mod);
    if (table) {
      const entry = table.get(keyOf(name, args.length));
      if (entry) return callFn({ clauses: entry.clauses, env: new Env(null, env.mod) }, args);
    }
    const rootTable = modules.get('');
    if (rootTable && env.mod) {
      const entry = rootTable.get(keyOf(name, args.length));
      if (entry) return callFn({ clauses: entry.clauses, env: new Env(null, '') }, args);
    }
    const built = builtinBare(name, args, env);
    if (built !== undefined) return built;
    fail(`funzione non definita: ${name}/${args.length}`);
    return null;
  };
  const callBare = (name, args, env) => resolveCall(name, args, env);

  const iterable = (v) => {
    if (Array.isArray(v)) return v;
    if (v && v.__range) return v.__range;
    if (v instanceof Map) return [...v.entries()].map(([k, x]) => tup([k, x]));
    fail('valore non enumerabile');
    return [];
  };
  const fnArg = (f) => {
    if (!f || (!f.__fn && !f.__builtin)) fail('funzione attesa');
    return (a, b) => invokeFn(f, [a, b]);
  };

  const builtinModule = (mod, name, args) => {
    if (mod === 'IO') {
      if (name === 'puts') {
        rt.writeln(toStr(args.length ? args[0] : ''));
        return atom('ok');
      }
      if (name === 'write') {
        rt.write(toStr(args.length ? args[0] : ''));
        return atom('ok');
      }
      if (name === 'inspect') {
        const opts = args[1];
        let label = '';
        if (Array.isArray(opts)) {
          for (const t of opts) if (isTuple(t) && t.items.length === 2 && isAtom(t.items[0], 'label')) label = toStr(t.items[1]) + ': ';
        }
        rt.writeln(label + inspectValue(args[0], false));
        return atom('ok');
      }
      if (name === 'gets') {
        if (args.length) rt.write(toStr(args[0]));
        loadStdin();
        if (stdinPos >= stdinLines.length) return atom('eof');
        return stdinLines[stdinPos++];
      }
      return undefined;
    }
    if (mod === 'Enum') {
      switch (name) {
        case 'map': {
          const f = args[1];
          return iterable(args[0]).map((x) => { tick(); return invokeFn(f, [x]); });
        }
        case 'each': {
          const f = args[1];
          for (const x of iterable(args[0])) { tick(); invokeFn(f, [x]); }
          return atom('ok');
        }
        case 'filter':
          return iterable(args[0]).filter((x) => { tick(); return truthy(invokeFn(args[1], [x])); });
        case 'reject':
          return iterable(args[0]).filter((x) => { tick(); return !truthy(invokeFn(args[1], [x])); });
        case 'reduce': {
          const f = args[2];
          let acc = args[1];
          if (acc === undefined || (args.length === 2 && false)) acc = null;
          for (const x of iterable(args[0])) { tick(); acc = invokeFn(f, [x, acc]); }
          return acc;
        }
        case 'sum':
          return iterable(args[0]).reduce((a, x) => a + x, 0);
        case 'count': {
          if (args.length === 1) return iterable(args[0]).length;
          return iterable(args[0]).filter((x) => truthy(invokeFn(args[1], [x]))).length;
        }
        case 'any?': {
          if (args.length === 1) return iterable(args[0]).some(truthy);
          return iterable(args[0]).some((x) => truthy(invokeFn(args[1], [x])));
        }
        case 'all?': {
          if (args.length === 1) return iterable(args[0]).every(truthy);
          return iterable(args[0]).every((x) => truthy(invokeFn(args[1], [x])));
        }
        case 'find': {
          for (const x of iterable(args[0])) if (truthy(invokeFn(args[1], [x]))) return x;
          return args.length > 2 ? args[2] : null;
        }
        case 'find_index': {
          const arr = iterable(args[0]);
          for (let i = 0; i < arr.length; i++) if (truthy(invokeFn(args[1], [arr[i]]))) return i;
          return null;
        }
        case 'sort': {
          const arr = iterable(args[0]).slice();
          if (args.length > 1) {
            const cmp = fnArg(args[1]);
            arr.sort((x, y) => {
              const r = cmp(x, y);
              return r === true ? -1 : r === false ? 1 : 0;
            });
          } else arr.sort((x, y) => compareValues(x, y));
          return arr;
        }
        case 'sort_by': {
          const arr = iterable(args[0]).slice();
          const f = args[1];
          arr.sort((x, y) => compareValues(invokeFn(f, [x]), invokeFn(f, [y])));
          return arr;
        }
        case 'reverse':
          return iterable(args[0]).slice().reverse();
        case 'uniq': {
          const out = [];
          for (const x of iterable(args[0])) if (!out.some((y) => eq(x, y))) out.push(x);
          return out;
        }
        case 'uniq_by': {
          const out = [];
          const seen = [];
          for (const x of iterable(args[0])) {
            const k = invokeFn(args[1], [x]);
            if (!seen.some((y) => eq(y, k))) {
              seen.push(k);
              out.push(x);
            }
          }
          return out;
        }
        case 'concat':
          return iterable(args[0]).concat(iterable(args[1]));
        case 'flat_map': {
          const out = [];
          for (const x of iterable(args[0])) {
            const r = invokeFn(args[1], [x]);
            if (Array.isArray(r)) out.push(...r);
            else out.push(r);
          }
          return out;
        }
        case 'join': {
          const sep = args.length > 1 ? toStr(args[1]) : '';
          return iterable(args[0]).map(toStr).join(sep);
        }
        case 'at': {
          const arr = iterable(args[0]);
          const i = args[1];
          const idx = i < 0 ? arr.length + i : i;
          return idx >= 0 && idx < arr.length ? arr[idx] : null;
        }
        case 'take':
          return iterable(args[0]).slice(0, Math.max(0, args[1]));
        case 'drop': {
          const n = Math.max(0, args[1]);
          return iterable(args[0]).slice(n);
        }
        case 'take_while': {
          const out = [];
          for (const x of iterable(args[0])) {
            if (!truthy(invokeFn(args[1], [x]))) break;
            out.push(x);
          }
          return out;
        }
        case 'drop_while': {
          const arr = iterable(args[0]);
          let i = 0;
          while (i < arr.length && truthy(invokeFn(args[1], [arr[i]]))) i++;
          return arr.slice(i);
        }
        case 'min':
          return iterable(args[0]).reduce((a, x) => (compareValues(x, a) < 0 ? x : a));
        case 'max':
          return iterable(args[0]).reduce((a, x) => (compareValues(x, a) > 0 ? x : a));
        case 'min_by': {
          const arr = iterable(args[0]);
          const f = args[1];
          return arr.reduce((a, x) => (compareValues(invokeFn(f, [x]), invokeFn(f, [a])) < 0 ? x : a));
        }
        case 'max_by': {
          const arr = iterable(args[0]);
          const f = args[1];
          return arr.reduce((a, x) => (compareValues(invokeFn(f, [x]), invokeFn(f, [a])) > 0 ? x : a));
        }
        case 'member?':
          return iterable(args[0]).some((x) => eq(x, args[1]));
        case 'empty?':
          return iterable(args[0]).length === 0;
        case 'frequencies': {
          const m = new Map();
          for (const x of iterable(args[0])) {
            let hit = null;
            for (const k of m.keys()) if (eq(k, x)) { hit = k; break; }
            if (hit) m.set(hit, m.get(hit) + 1);
            else m.set(x, 1);
          }
          return m;
        }
        case 'group_by': {
          const m = new Map();
          for (const x of iterable(args[0])) {
            const k = invokeFn(args[1], [x]);
            let hit = null;
            for (const kk of m.keys()) if (eq(kk, k)) { hit = kk; break; }
            if (hit) m.get(hit).push(x);
            else m.set(k, [x]);
          }
          return m;
        }
        case 'with_index': {
          const arr = iterable(args[0]);
          return arr.map((x, i) => tup([x, args.length > 1 ? i + args[1] : i]));
        }
        case 'zip': {
          const a = iterable(args[0]);
          const b = iterable(args[1]);
          const out = [];
          for (let i = 0; i < Math.min(a.length, b.length); i++) out.push(tup([a[i], b[i]]));
          return out;
        }
        case 'chunk_every': {
          const arr = iterable(args[0]);
          const n = Math.max(1, args[1]);
          const out = [];
          for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
          return out;
        }
        case 'intersperse': {
          const out = [];
          const arr = iterable(args[0]);
          arr.forEach((x, i) => {
            if (i) out.push(args[1]);
            out.push(x);
          });
          return out;
        }
        case 'scan': {
          const out = [];
          let acc = args[1];
          for (const x of iterable(args[0])) {
            acc = invokeFn(args[2], [x, acc]);
            out.push(acc);
          }
          return out;
        }
        case 'into': {
          const out = [];
          for (const x of iterable(args[0])) out.push(x);
          return out;
        }
        case 'to_list':
          return iterable(args[0]).slice();
        default:
          return undefined;
      }
    }
    if (mod === 'String') {
      const s = args.length ? toStr(args[0]) : '';
      switch (name) {
        case 'upcase':
          return s.toUpperCase();
        case 'downcase':
          return s.toLowerCase();
        case 'capitalize': {
          const low = s.toLowerCase();
          return low.charAt(0).toUpperCase() + low.slice(1);
        }
        case 'length':
          return [...s].length;
        case 'reverse':
          return [...s].reverse().join('');
        case 'trim':
          return s.trim();
        case 'trim_leading':
          return s.replace(/^\s+/, '');
        case 'trim_trailing':
          return s.replace(/\s+$/, '');
        case 'split': {
          const sep = args.length > 1 ? toStr(args[1]) : ' ';
          if (sep === '') return [...s];
          return s.split(sep);
        }
        case 'replace': {
          const pat = toStr(args[1]);
          const rep = toStr(args[2]);
          let out = s;
          let from = 0;
          if (pat === '') return s;
          for (;;) {
            const at = out.indexOf(pat, from);
            if (at < 0) break;
            out = out.slice(0, at) + rep + out.slice(at + pat.length);
            from = at + rep.length;
          }
          return out;
        }
        case 'contains?':
          return s.includes(toStr(args[1]));
        case 'starts_with?':
          return s.startsWith(toStr(args[1]));
        case 'ends_with?':
          return s.endsWith(toStr(args[1]));
        case 'at': {
          const chars = [...s];
          const i = args[1];
          const idx = i < 0 ? chars.length + i : i;
          return chars[idx];
        }
        case 'slice': {
          const chars = [...s];
          const a = args[1];
          if (args.length > 2) return chars.slice(a, a + args[2]).join('');
          return chars.slice(a).join('');
        }
        case 'first':
          return [...s].slice(0, args.length > 1 ? args[1] : 1).join('');
        case 'last':
          return [...s].slice(-(args.length > 1 ? args[1] : 1)).join('');
        case 'pad_leading': {
          const n = args[1];
          const pad = args.length > 2 ? toStr(args[2]) : ' ';
          let fill = '';
          while (fill.length < n - s.length) fill += pad;
          return (fill + s).slice(-Math.max(n, s.length));
        }
        case 'pad_trailing': {
          const n = args[1];
          const pad = args.length > 2 ? toStr(args[2]) : ' ';
          let out = s;
          while (out.length < n) out += pad;
          return out.slice(0, Math.max(n, s.length));
        }
        case 'to_integer':
          return parseInt(s, 10);
        case 'to_float':
          return parseFloat(s);
        case 'to_atom':
          return atom(s);
        case 'to_charlist':
          return [...s].map((c) => c.codePointAt(0));
        case 'duplicate':
          return s.repeat(Math.max(0, args[1]));
        case 'graphemes':
          return [...s];
        case 'codepoints':
          return [...s].map((c) => c.codePointAt(0));
        case 'valid?':
          return true;
        case 'join':
          return iterable(args[0]).map(toStr).join(args.length > 1 ? toStr(args[1]) : '');
        default:
          return undefined;
      }
    }
    if (mod === 'Integer') {
      if (name === 'to_string') {
        const base = args.length > 1 ? args[1] : 10;
        return Math.trunc(args[0]).toString(base);
      }
      if (name === 'digits') {
        const base = args.length > 1 ? args[1] : 10;
        const out = [];
        let n = Math.abs(Math.trunc(args[0]));
        if (n === 0) return [0];
        while (n > 0) {
          out.unshift(n % base);
          n = Math.floor(n / base);
        }
        return out;
      }
      if (name === 'gcd') {
        const gcd = (a, b) => (b === 0 ? Math.abs(a) : gcd(b, a % b));
        return gcd(args[0], args[1]);
      }
      if (name === 'parse') return parseInt(toStr(args[0]), args.length > 1 ? args[1] : 10);
      return undefined;
    }
    if (mod === 'Float') {
      if (name === 'to_string') {
        const prec = args.length > 1 ? args[1] : null;
        return prec === null ? String(args[0]) : Number(args[0]).toFixed(prec);
      }
      if (name === 'round') return Math.round(args[0]);
      if (name === 'floor') return Math.floor(args[0]);
      if (name === 'ceil') return Math.ceil(args[0]);
      if (name === 'parse') return parseFloat(toStr(args[0]));
      return undefined;
    }
    if (mod === 'Map') {
      const m = args[0];
      if (!(m instanceof Map)) fail(`${mod}.${name} richiede una mappa`);
      switch (name) {
        case 'new':
          return new Map();
        case 'put': {
          const out = new Map(m);
          mapSet(out, args[1], args[2]);
          return out;
        }
        case 'get': {
          const hit = mapFind(m, args[1]);
          return hit ? hit.v : args.length > 2 ? args[2] : null;
        }
        case 'has_key?':
          return !!mapFind(m, args[1]);
        case 'delete': {
          const out = new Map(m);
          mapDelete(out, args[1]);
          return out;
        }
        case 'keys':
          return [...m.keys()];
        case 'values':
          return [...m.values()];
        case 'size':
          return m.size;
        case 'merge': {
          const out = new Map(m);
          for (const [k, v] of args[1]) mapSet(out, k, v);
          return out;
        }
        case 'update': {
          const out = new Map(m);
          const hit = mapFind(m, args[1]);
          if (hit) mapSet(out, hit.k, invokeFn(args[2], [hit.v]));
          return out;
        }
        case 'update!': {
          const out = new Map(m);
          const hit = mapFind(m, args[1]);
          if (!hit) {
            fail(`chiave non trovata nella mappa: ${inspectValue(args[1], true)}`);
          }
          mapSet(out, hit.k, invokeFn(args[2], [hit.v]));
          return out;
        }
        case 'get!': {
          const hit = mapFind(m, args[1]);
          if (!hit) fail(`chiave non trovata nella mappa: ${inspectValue(args[1], true)}`);
          return hit.v;
        }
        case 'drop': {
          const out = new Map(m);
          for (const k of [...out.keys()]) if (args[1].some((x) => eq(x, k))) out.delete(k);
          return out;
        }
        case 'take': {
          const out = new Map();
          for (const [k, v] of m) if (args[1].some((x) => eq(x, k))) out.set(k, v);
          return out;
        }
        case 'to_list':
          return [...m.entries()].map(([k, v]) => tup([k, v]));
        case 'filter': {
          const out = new Map();
          for (const [k, v] of m) if (truthy(invokeFn(args[1], [k, v]))) out.set(k, v);
          return out;
        }
        case 'reject': {
          const out = new Map();
          for (const [k, v] of m) if (!truthy(invokeFn(args[1], [k, v]))) out.set(k, v);
          return out;
        }
        default:
          return undefined;
      }
    }
    if (mod === 'Keyword') {
      const kw = Array.isArray(args[0]) ? args[0] : [];
      const pair = (t) => (isTuple(t) && t.items.length === 2 && isAtom(t.items[0]) ? t.items : null);
      switch (name) {
        case 'get': {
          for (const t of kw) {
            const p = pair(t);
            if (p && p[0].__atom === toStr(args[1])) return p[1];
          }
          return args.length > 2 ? args[2] : null;
        }
        case 'get!': {
          for (const t of kw) {
            const p = pair(t);
            if (p && p[0].__atom === toStr(args[1])) return p[1];
          }
          fail(`chiave non trovata: ${toStr(args[1])}`);
          break;
        }
        case 'put': {
          const out = [];
          let done = false;
          for (const t of kw) {
            const p = pair(t);
            if (p && p[0].__atom === toStr(args[1])) {
              if (!done) out.push(tup([p[0], args[2]]));
              done = true;
            } else out.push(t);
          }
          if (!done) out.push(tup([atom(toStr(args[1])), args[2]]));
          return out;
        }
        case 'keys':
          return kw.map(pair).filter(Boolean).map((p) => p[0]);
        case 'values':
          return kw.map(pair).filter(Boolean).map((p) => p[1]);
        case 'has_key?':
          return kw.map(pair).some((p) => p && p[0].__atom === toStr(args[1]));
        case 'delete': {
          const out = [];
          for (const t of kw) {
            const p = pair(t);
            if (p && p[0].__atom === toStr(args[1])) continue;
            out.push(t);
          }
          return out;
        }
        case 'merge': {
          let out = kw.slice();
          const table = modules.get('Keyword');
          void table;
          for (const t of args[1]) {
            const p = pair(t);
            if (!p) continue;
            let found = false;
            const next = [];
            for (const o of out) {
              const q = pair(o);
              if (q && q[0].__atom === p[0].__atom) {
                if (!found) next.push(t);
                found = true;
              } else next.push(o);
            }
            if (!found) next.push(t);
            out = next;
          }
          return out;
        }
        case 'take': {
          const names = args[1].map(toStr);
          return kw.filter((t) => {
            const p = pair(t);
            return p && names.includes(p[0].__atom);
          });
        }
        case 'keyword?':
          return kw.every((t) => !!pair(t));
        case 'new':
          return [];
        default:
          return undefined;
      }
    }
    if (mod === 'List') {
      const arr = Array.isArray(args[0]) ? args[0] : fail(`${mod}.${name} richiede una lista`);
      switch (name) {
        case 'first':
          return arr.length ? arr[0] : null;
        case 'last':
          return arr.length ? arr[arr.length - 1] : null;
        case 'delete':
          return arr.filter((x) => !eq(x, args[1]));
        case 'flatten':
          return arr.flat(Infinity);
        case 'wrap':
          return Array.isArray(arr) ? arr : [arr];
        case 'duplicate':
          return Array.from({ length: Math.max(0, args[1]) }, () => arr);
        case 'repeat':
          return Array.from({ length: Math.max(0, args[1]) }, () => arr);
        case 'insert_at': {
          const out = arr.slice();
          out.splice(args[1], 0, args[2]);
          return out;
        }
        case 'replace_at': {
          const out = arr.slice();
          out.splice(args[1], 1, args[2]);
          return out;
        }
        case 'starts_with?': {
          const pre = args[1];
          return pre.length <= arr.length && pre.every((x, i) => eq(x, arr[i]));
        }
        case 'ends_with?': {
          const suf = args[1];
          return suf.length <= arr.length && suf.every((x, i) => eq(x, arr[arr.length - suf.length + i]));
        }
        case 'to_tuple':
          return tup(arr.slice());
        case 'myers_difference':
          return [];
        default:
          return undefined;
      }
    }
    if (mod === 'Range') {
      if (name === 'new') {
        const out = [];
        if (args[0] <= args[1]) for (let x = args[0]; x <= args[1]; x++) out.push(x);
        else for (let x = args[0]; x >= args[1]; x--) out.push(x);
        return out;
      }
      return undefined;
    }
    if (mod === 'Tuple') {
      const t = args[0];
      if (!isTuple(t)) fail(`${mod}.${name} richiede una tupla`);
      if (name === 'to_list') return t.items.slice();
      if (name === 'elem') return t.items[args[1]];
      if (name === 'tuple_size') return t.items.length;
      if (name === 'append') return tup([...t.items, args[1]]);
      if (name === 'put_elem') {
        const out = t.items.slice();
        out[args[1]] = args[2];
        return tup(out);
      }
      if (name === 'delete_at') {
        const out = t.items.slice();
        out.splice(args[1], 1);
        return tup(out);
      }
      return undefined;
    }
    if (mod === 'Kernel') {
      const b = builtinBare(name, args, new Env(null, ''));
      if (b !== undefined) return b;
      return undefined;
    }
    if (mod === 'Task') return undefined;
    if (mod === 'Regex') {
      if (name === 'run') return toStr(args[1]).match(new RegExp(args[0].pat, args[0].flags || ''));
      if (name === 'match?') return new RegExp(args[0].pat, args[0].flags || '').test(toStr(args[1]));
      return undefined;
    }
    if (mod === 'Float') return undefined;
    return undefined;
  };

  const builtinBare = (name, args, env) => {
    switch (name) {
      case 'puts':
        rt.writeln(toStr(args[0]));
        return atom('ok');
      case 'print':
        rt.write(toStr(args[0]));
        return atom('ok');
      case 'inspect':
        return inspectValue(args[0], false);
      case 'length': {
        const v = args[0];
        if (typeof v === 'string') return [...v].length;
        if (Array.isArray(v)) return v.length;
        if (v instanceof Map) return v.size;
        if (isTuple(v)) return v.items.length;
        fail('length non supportato su questo valore');
        break;
      }
      case 'size': {
        const v = args[0];
        if (typeof v === 'string') return v.length;
        if (Array.isArray(v)) return v.length;
        if (v instanceof Map) return v.size;
        if (isTuple(v)) return v.items.length;
        fail('size non supportato su questo valore');
        break;
      }
      case 'byte_size':
        return Buffer.byteLength(toStr(args[0]), 'utf8');
      case 'hd': {
        const a = args[0];
        if (!Array.isArray(a) || !a.length) fail('hd su lista vuota');
        return a[0];
      }
      case 'tl': {
        const a = args[0];
        if (!Array.isArray(a) || !a.length) fail('tl su lista vuota');
        return a.slice(1);
      }
      case 'elem': {
        const t = args[0];
        if (!isTuple(t)) fail('elem richiede una tupla');
        return t.items[args[1]];
      }
      case 'put_elem': {
        const out = args[0].items.slice();
        out[args[1]] = args[2];
        return tup(out);
      }
      case 'tuple_size':
        return isTuple(args[0]) ? args[0].items.length : fail('tuple_size richiede una tupla');
      case 'map_size':
        return args[0] instanceof Map ? args[0].size : fail('map_size richiede una mappa');
      case 'abs':
        return Math.abs(args[0]);
      case 'div':
        if (args[1] === 0) fail('divisione per zero');
        return Math.trunc(args[0] / args[1]);
      case 'rem':
        if (args[1] === 0) fail('divisione per zero');
        return args[0] % args[1];
      case 'max':
        return compareValues(args[0], args[1]) >= 0 ? args[0] : args[1];
      case 'min':
        return compareValues(args[0], args[1]) <= 0 ? args[0] : args[1];
      case 'round':
        return Math.round(args[0]);
      case 'trunc':
        return Math.trunc(args[0]);
      case 'floor':
        return Math.floor(args[0]);
      case 'ceil':
        return Math.ceil(args[0]);
      case 'is_integer':
        return typeof args[0] === 'number' && Number.isInteger(args[0]);
      case 'is_float':
        return typeof args[0] === 'number' && !Number.isInteger(args[0]);
      case 'is_number':
        return typeof args[0] === 'number';
      case 'is_binary':
        return typeof args[0] === 'string';
      case 'is_boolean':
        return typeof args[0] === 'boolean';
      case 'is_nil':
        return args[0] === null || args[0] === undefined;
      case 'is_atom':
        return typeof args[0] === 'boolean' || args[0] === null || isAtom(args[0]);
      case 'is_list':
        return Array.isArray(args[0]);
      case 'is_map':
        return args[0] instanceof Map;
      case 'is_tuple':
        return isTuple(args[0]);
      case 'is_function':
        return !!(args[0] && (args[0].__fn || args[0].__builtin));
      case 'to_string':
        return toStr(args[0]);
      case 'to_charlist':
        return [...toStr(args[0])].map((c) => c.codePointAt(0));
      case 'to_integer':
        return typeof args[0] === 'number' ? Math.trunc(args[0]) : parseInt(toStr(args[0]), 10);
      case 'to_float':
        return typeof args[0] === 'number' ? args[0] : parseFloat(toStr(args[0]));
      case 'integer_to_string':
        return String(args[0]);
      case 'String':
        return undefined;
      case 'and':
      case 'or':
        return undefined;
      case 'if':
        return undefined;
      case 'apply': {
        const m = args[0];
        const f = args[1];
        const a = Array.isArray(args[2]) ? args[2] : [];
        if (isAtom(m)) return callModule(m.__atom.replace(/^Elixir\./, ''), f.__atom || toStr(f), a);
        return invokeFn(f, a);
      }
      case 'throw':
      case 'exit':
        fail(toStr(args[0]));
        break;
      case 'binding':
        return [];
      default:
        return undefined;
    }
  };

  try {
    const rootEnv = new Env(null, '');
    for (const st of program) ev(st, rootEnv);
  } catch (e) {
    rt.flush();
    if (e instanceof LangError) return { ok: false, result: null, error: e.phase === 'compile' ? e.message : `errore: ${e.message}`, phase: e.phase };
    if (e instanceof RangeError && /call stack/.test(e.message)) return { ok: false, result: null, error: 'errore: esecuzione interrotta: ricorsione troppo profonda', phase: 'run' };
    throw e;
  }
  rt.flush();
  return { ok: true, result: null, error: null, phase: 'run' };
}

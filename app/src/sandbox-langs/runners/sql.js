import { LangError } from '../clike.js';

const FILE = 'main.sql';

function sqlError(line, col, message) {
  return new LangError(`${FILE}:${line}:${col} errore: ${message}`, 'compile', 0);
}

function runError(message) {
  return new LangError(message, 'run', 0);
}

const KEYWORDS = new Set(['select', 'from', 'where', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table', 'drop', 'primary', 'key', 'not', 'null', 'unique', 'default', 'foreign', 'references', 'order', 'by', 'asc', 'desc', 'limit', 'offset', 'and', 'or', 'is', 'in', 'like', 'between', 'as', 'distinct', 'group', 'having', 'join', 'inner', 'left', 'on', 'true', 'false', 'if', 'exists', 'auto_increment', 'integer', 'int', 'text']);

function tokenizeSql(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const n = src.length;
  const push = (t, v, l, c, extra) => toks.push({ t, v, line: l, col: c, ...(extra || {}) });
  while (i < n) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      col = 1;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      col++;
      i++;
      continue;
    }
    if (ch === '-' && src[i + 1] === '-') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const l = line;
      const c = col;
      i += 2;
      col += 2;
      let closed = false;
      while (i < n) {
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          col += 2;
          closed = true;
          break;
        }
        if (src[i] === '\n') {
          line++;
          col = 1;
        } else col++;
        i++;
      }
      if (!closed) throw sqlError(l, c, 'commento non chiuso');
      continue;
    }
    if (ch === "'") {
      const l = line;
      const c = col;
      let j = i + 1;
      let val = '';
      let closed = false;
      while (j < n) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            val += "'";
            j += 2;
            continue;
          }
          closed = true;
          j++;
          break;
        }
        if (src[j] === '\n') {
          line++;
          col = 0;
        }
        val += src[j];
        j++;
      }
      if (!closed) throw sqlError(l, c, 'stringa non chiusa');
      push('str', val, l, c);
      col += j - i;
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      push('num', m[0], line, col, { num: Number(m[0]) });
      i += m[0].length;
      col += m[0].length;
      continue;
    }
    if (/[A-Za-z_\u00C0-\u024F]/.test(ch)) {
      const m = /^[A-Za-z_\u00C0-\u024F][\w\u00C0-\u024F$]*/.exec(src.slice(i));
      push('id', m[0], line, col, { low: m[0].toLowerCase() });
      i += m[0].length;
      col += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '<>', '!=', '||'].includes(two)) {
      push('op', two, line, col);
      i += 2;
      col += 2;
      continue;
    }
    if ('=<>+-*/%(),;.'.includes(ch)) {
      push('op', ch, line, col);
      i++;
      col++;
      continue;
    }
    throw sqlError(line, col, `carattere non riconosciuto '${ch}'`);
  }
  push('eof', '', line, col);
  return toks;
}

class SqlParser {
  constructor(src) {
    this.toks = tokenizeSql(src);
    this.p = 0;
    this.ast = [];
  }
  cur() {
    return this.toks[this.p];
  }
  peek(k = 1) {
    return this.toks[Math.min(this.p + k, this.toks.length - 1)];
  }
  isKw(word, k = 0) {
    const t = this.peek(k);
    return t.t === 'id' && t.low === word;
  }
  atOp(v) {
    return this.cur().t === 'op' && this.cur().v === v;
  }
  eatKw(word) {
    if (this.isKw(word)) {
      this.p++;
      return true;
    }
    return false;
  }
  eatOp(v) {
    if (this.atOp(v)) {
      this.p++;
      return true;
    }
    return false;
  }
  fail(message, tok) {
    const t = tok || this.cur();
    throw sqlError(t.line, t.col, message);
  }
  expectOp(v) {
    if (!this.eatOp(v)) this.fail(`atteso '${v}' ma trovato ${this.describe()}`);
  }
  expectKw(word) {
    if (!this.eatKw(word)) this.fail(`atteso ${word.toUpperCase()} ma trovato ${this.describe()}`);
  }
  describe() {
    const t = this.cur();
    if (t.t === 'eof') return 'fine del codice';
    return `'${t.t === 'str' ? `'${t.v}'` : t.v}'`;
  }
  name() {
    const t = this.cur();
    if (t.t !== 'id' || KEYWORDS.has(t.low)) this.fail(`nome atteso ma trovato ${this.describe()}`);
    this.p++;
    return t.v;
  }
  parseAll() {
    while (this.cur().t !== 'eof') {
      if (this.eatOp(';')) continue;
      this.ast.push(this.statement());
      if (this.cur().t !== 'eof') this.expectOp(';');
    }
    if (!this.ast.length) this.fail('nessuna istruzione SQL trovata');
    return this.ast;
  }
  statement() {
    if (this.isKw('select')) return this.select();
    if (this.isKw('insert')) return this.insert();
    if (this.isKw('update')) return this.update();
    if (this.isKw('delete')) return this.del();
    if (this.isKw('create')) return this.create();
    if (this.isKw('drop')) return this.drop();
    this.fail(`istruzione non riconosciuta ${this.describe()}`);
    return null;
  }
  drop() {
    this.expectKw('drop');
    this.expectKw('table');
    let ifExists = false;
    if (this.eatKw('if')) {
      this.expectKw('exists');
      ifExists = true;
    }
    const name = this.name();
    return { kind: 'drop', name, ifExists };
  }
  create() {
    const start = this.cur();
    this.expectKw('create');
    this.expectKw('table');
    let ifNotExists = false;
    if (this.eatKw('if')) {
      this.expectKw('not');
      this.expectKw('exists');
      ifNotExists = true;
    }
    const name = this.name();
    this.expectOp('(');
    const columns = [];
    const primaryKeys = [];
    for (;;) {
      if (this.isKw('primary')) {
        this.p++;
        this.expectKw('key');
        this.expectOp('(');
        do {
          primaryKeys.push(this.name().toLowerCase());
        } while (this.eatOp(','));
        this.expectOp(')');
      } else if (this.isKw('foreign')) {
        this.p++;
        this.expectKw('key');
        this.expectOp('(');
        do {
          this.name();
        } while (this.eatOp(','));
        this.expectOp(')');
        this.expectKw('references');
        this.name();
        this.expectOp('(');
        do {
          this.name();
        } while (this.eatOp(','));
        this.expectOp(')');
      } else if (this.isKw('unique') || this.isKw('check')) {
        this.p++;
        if (this.isKw('key') || this.isKw('index')) this.p++;
        if (this.atOp('(')) this.skipParens();
      } else if (this.isKw('constraint')) {
        this.p++;
        this.name();
        if (this.atOp('(')) this.skipParens();
      } else {
        const colName = this.name();
        const typeTok = this.cur();
        if (typeTok.t !== 'id') this.fail(`tipo atteso per la colonna '${colName}'`);
        this.p++;
        if (this.atOp('(')) this.skipParens();
        const col = { name: colName, type: typeTok.v.toLowerCase(), notNull: false, primary: false, unique: false, autoInc: false, hasDefault: false, defaultValue: null };
        for (;;) {
          if (this.eatKw('primary')) {
            this.expectKw('key');
            col.primary = true;
            col.notNull = true;
            this.eatKw('auto_increment');
            if (this.isKw('autoincrement')) this.p++;
          } else if (this.eatKw('not')) {
            this.expectKw('null');
            col.notNull = true;
          } else if (this.eatKw('null')) {
            continue;
          } else if (this.eatKw('unique')) {
            col.unique = true;
          } else if (this.eatKw('default')) {
            col.hasDefault = true;
            col.defaultValue = this.unary();
          } else if (this.eatKw('references')) {
            this.name();
            if (this.atOp('(')) this.skipParens();
          } else if (this.eatKw('auto_increment')) {
            col.autoInc = true;
          } else if (this.isKw('autoincrement')) {
            this.p++;
            col.autoInc = true;
          } else if (this.eatKw('check')) {
            if (this.atOp('(')) this.skipParens();
          } else if (this.eatKw('collate')) {
            this.name();
          } else break;
        }
        if (columns.some((c) => c.name.toLowerCase() === colName.toLowerCase())) this.fail(`colonna duplicata '${colName}'`, start);
        columns.push(col);
      }
      if (this.eatOp(',')) continue;
      break;
    }
    this.expectOp(')');
    if (this.atOp(';') || this.cur().t === 'eof' || this.cur().t === 'op') {
      if (!this.atOp(';') && this.cur().t !== 'eof' && !this.atOp(')')) this.fail(`caratteri inattesi dopo la definizione della tabella: ${this.describe()}`);
    }
    return { kind: 'create', name, columns, primaryKeys, ifNotExists };
  }
  skipParens() {
    let depth = 0;
    do {
      const t = this.cur();
      if (t.t === 'eof') this.fail("atteso ')'");
      if (t.t === 'op' && t.v === '(') depth++;
      else if (t.t === 'op' && t.v === ')') depth--;
      this.p++;
    } while (depth > 0);
  }
  insert() {
    this.expectKw('insert');
    this.expectKw('into');
    const table = this.name();
    let cols = null;
    if (this.atOp('(')) {
      this.p++;
      cols = [];
      do {
        cols.push(this.name());
      } while (this.eatOp(','));
      this.expectOp(')');
    }
    if (!this.eatKw('values')) {
      if (this.isKw('default')) {
        this.p++;
        this.eatKw('values');
        return { kind: 'insert', table, cols, rows: [[]], isDefault: true };
      }
      this.fail("atteso VALUES");
    }
    const rows = [];
    do {
      this.expectOp('(');
      const vals = [];
      if (!this.atOp(')')) {
        do {
          if (this.eatKw('default')) vals.push({ k: 'default' });
          else vals.push(this.expr());
        } while (this.eatOp(','));
      }
      this.expectOp(')');
      rows.push(vals);
    } while (this.eatOp(','));
    return { kind: 'insert', table, cols, rows };
  }
  update() {
    this.expectKw('update');
    const table = this.name();
    this.expectKw('set');
    const sets = [];
    do {
      const col = this.name();
      this.expectOp('=');
      const val = this.expr();
      sets.push({ col, val });
    } while (this.eatOp(','));
    let where = null;
    if (this.eatKw('where')) where = this.expr();
    return { kind: 'update', table, sets, where };
  }
  del() {
    this.expectKw('delete');
    this.expectKw('from');
    const table = this.name();
    let where = null;
    if (this.eatKw('where')) where = this.expr();
    return { kind: 'delete', table, where };
  }
  select() {
    const startTok = this.cur();
    this.expectKw('select');
    const distinct = this.eatKw('distinct');
    const items = [];
    do {
      const itemStart = this.p;
      if (this.atOp('*')) {
        this.p++;
        items.push({ star: true, table: null });
      } else if (this.cur().t === 'id' && this.peek().t === 'op' && this.peek().v === '.' && this.peek(2).t === 'op' && this.peek(2).v === '*') {
        const table = this.cur().v;
        this.p += 3;
        items.push({ star: true, table });
      } else {
        const expr = this.expr();
        let alias = null;
        if (this.eatKw('as')) alias = this.name();
        else if (this.cur().t === 'id' && !KEYWORDS.has(this.cur().low)) alias = this.name();
        const src = this.toks.slice(itemStart, this.p);
        const text = src.map((t) => (t.t === 'str' ? `'${t.v}'` : t.v)).join(' ').replace(/\s*\.\s*/g, '.').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s*,\s*/g, ', ');
        items.push({ star: false, expr, alias, text: alias ? null : text });
      }
    } while (this.eatOp(','));
    let from = null;
    const joins = [];
    if (this.eatKw('from')) {
      from = this.tableRef();
      for (;;) {
        let type = null;
        const save = this.p;
        if (this.eatKw('inner')) {
          type = 'inner';
          if (!this.eatKw('join')) this.fail("atteso JOIN");
        } else if (this.eatKw('left')) {
          type = 'left';
          this.eatKw('outer');
          if (!this.eatKw('join')) this.fail("atteso JOIN");
        } else if (this.eatKw('join')) {
          type = 'inner';
        } else if (this.eatOp(',')) {
          type = 'inner';
        } else {
          this.p = save;
          break;
        }
        const ref = this.tableRef();
        let on = null;
        if (this.eatKw('on')) on = this.expr();
        else if (type === 'inner' && !this.eatOp(',')) this.fail("atteso ON nella JOIN");
        joins.push({ type, ref, on });
      }
    }
    let where = null;
    if (this.eatKw('where')) where = this.expr();
    let groupBy = null;
    if (this.eatKw('group')) {
      this.expectKw('by');
      groupBy = [];
      do {
        groupBy.push(this.expr());
      } while (this.eatOp(','));
    }
    let having = null;
    if (this.eatKw('having')) having = this.expr();
    let orderBy = null;
    if (this.eatKw('order')) {
      this.expectKw('by');
      orderBy = [];
      do {
        const e = this.expr();
        let dir = 'asc';
        if (this.eatKw('desc')) dir = 'desc';
        else this.eatKw('asc');
        orderBy.push({ expr: e, dir });
      } while (this.eatOp(','));
    }
    let limit = null;
    let offset = 0;
    if (this.eatKw('limit')) {
      const a = this.expr();
      if (this.eatOp(',')) {
        offset = a;
        limit = this.expr();
      } else {
        limit = a;
        if (this.eatKw('offset')) offset = this.expr();
      }
    }
    void startTok;
    return { kind: 'select', distinct, items, from, joins, where, groupBy, having, orderBy, limit, offset };
  }
  tableRef() {
    const table = this.name();
    if (this.atOp('(')) this.fail('sottoselect non supportate in questa sandbox');
    let alias = null;
    if (this.eatKw('as')) alias = this.name();
    else if (this.cur().t === 'id' && !KEYWORDS.has(this.cur().low)) alias = this.name();
    return { table, alias };
  }
  expr() {
    return this.orExpr();
  }
  orExpr() {
    let left = this.andExpr();
    while (this.eatKw('or')) left = { k: 'bin', op: 'or', a: left, b: this.andExpr() };
    return left;
  }
  andExpr() {
    let left = this.notExpr();
    while (this.eatKw('and')) left = { k: 'bin', op: 'and', a: left, b: this.notExpr() };
    return left;
  }
  notExpr() {
    if (this.eatKw('not')) return { k: 'not', a: this.notExpr() };
    return this.compare();
  }
  compare() {
    let left = this.additive();
    for (;;) {
      if (this.isKw('is')) {
        this.p++;
        let neg = false;
        if (this.eatKw('not')) neg = true;
        if (this.eatKw('null')) {
          left = { k: 'isnull', a: left, neg };
          continue;
        }
        if (this.eatKw('true')) {
          left = { k: 'bin', op: neg ? '!=' : '=', a: left, b: { k: 'lit', v: 1 } };
          continue;
        }
        if (this.eatKw('false')) {
          left = { k: 'bin', op: neg ? '!=' : '=', a: left, b: { k: 'lit', v: 0 } };
          continue;
        }
        this.fail("atteso NULL dopo IS");
      }
      const save = this.p;
      let neg = false;
      if (this.isKw('not') && (this.isKw('like', 1) || this.isKw('in', 1) || this.isKw('between', 1))) {
        this.p++;
        neg = true;
      }
      if (this.eatKw('like')) {
        const pat = this.additive();
        left = { k: 'like', a: left, b: pat, neg };
        continue;
      }
      if (this.eatKw('in')) {
        this.expectOp('(');
        const list = [];
        if (this.isKw('select')) this.fail('sottoselect non supportate in questa sandbox');
        if (!this.atOp(')')) {
          do {
            list.push(this.expr());
          } while (this.eatOp(','));
        }
        this.expectOp(')');
        left = { k: 'in', a: left, list, neg };
        continue;
      }
      if (this.eatKw('between')) {
        const lo = this.additive();
        this.expectKw('and');
        const hi = this.additive();
        left = { k: 'between', a: left, lo, hi, neg };
        continue;
      }
      this.p = save;
      const op = this.cur();
      if (op.t === 'op' && ['=', '<', '>', '<=', '>=', '<>', '!='].includes(op.v)) {
        this.p++;
        left = { k: 'bin', op: op.v === '<>' ? '!=' : op.v, a: left, b: this.additive() };
        continue;
      }
      return left;
    }
  }
  additive() {
    let left = this.multiplicative();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && (t.v === '+' || t.v === '-' || t.v === '||')) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.multiplicative() };
        continue;
      }
      return left;
    }
  }
  multiplicative() {
    let left = this.unary();
    for (;;) {
      const t = this.cur();
      if (t.t === 'op' && (t.v === '*' || t.v === '/' || t.v === '%')) {
        this.p++;
        left = { k: 'bin', op: t.v, a: left, b: this.unary() };
        continue;
      }
      return left;
    }
  }
  unary() {
    if (this.eatOp('-')) return { k: 'neg', a: this.unary() };
    if (this.eatOp('+')) return this.unary();
    return this.primary();
  }
  primary() {
    const t = this.cur();
    if (t.t === 'num') {
      this.p++;
      return { k: 'lit', v: t.num };
    }
    if (t.t === 'str') {
      this.p++;
      return { k: 'lit', v: t.v };
    }
    if (this.eatOp('(')) {
      const e = this.expr();
      this.expectOp(')');
      return e;
    }
    if (t.t === 'id') {
      if (t.low === 'null') {
        this.p++;
        return { k: 'lit', v: null };
      }
      if (t.low === 'true') {
        this.p++;
        return { k: 'lit', v: 1 };
      }
      if (t.low === 'false') {
        this.p++;
        return { k: 'lit', v: 0 };
      }
      if (t.low === 'case') this.fail('CASE non supportato in questa sandbox');
      this.p++;
      if (this.atOp('(')) {
        this.p++;
        const args = [];
        if (this.atOp('*')) {
          this.p++;
          args.push({ k: 'star' });
        } else if (!this.atOp(')')) {
          do {
            if (this.isKw('distinct')) this.p++;
            args.push(this.expr());
          } while (this.eatOp(','));
        }
        this.expectOp(')');
        return { k: 'call', name: t.low, args };
      }
      if (this.atOp('.')) {
        this.p++;
        const colTok = this.cur();
        if (colTok.t !== 'id') this.fail('nome di colonna atteso dopo il punto');
        this.p++;
        return { k: 'col', table: t.v.toLowerCase(), name: colTok.low, label: colTok.v };
      }
      return { k: 'col', table: null, name: t.low, label: t.v };
    }
    this.fail(`espressione non valida vicino a ${this.describe()}`);
    return null;
  }
}

function asNumber(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

function truthy(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'number') return v !== 0;
  const n = asNumber(v);
  if (n !== null && String(v).trim() !== '') return n !== 0;
  return String(v).length > 0;
}

function compareVals(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const na = typeof a === 'number' || (typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a)));
  const nb = typeof b === 'number' || (typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b)));
  if (na && nb) {
    const x = Number(a);
    const y = Number(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function likeMatch(value, pattern) {
  if (value === null || pattern === null) return false;
  const src = String(pattern).replace(/[.*+?^${}()|[\]\\]/g, (m) => (m === '%' || m === '_' ? m : '\\' + m));
  const re = new RegExp('^' + src.replace(/%/g, '[\\s\\S]*').replace(/_/g, '[\\s\\S]') + '$', 'i');
  return re.test(String(value));
}

const AGGREGATES = new Set(['count', 'sum', 'avg', 'min', 'max']);

function hasAggregate(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.k === 'call') {
    if (AGGREGATES.has(node.name)) return true;
    return node.args.some(hasAggregate);
  }
  if (node.k === 'bin') return hasAggregate(node.a) || hasAggregate(node.b);
  if (node.k === 'not' || node.k === 'neg' || node.k === 'isnull') return hasAggregate(node.a);
  if (node.k === 'like') return hasAggregate(node.a) || hasAggregate(node.b);
  if (node.k === 'in') return hasAggregate(node.a) || node.list.some(hasAggregate);
  if (node.k === 'between') return hasAggregate(node.a) || hasAggregate(node.lo) || hasAggregate(node.hi);
  return false;
}

function formatCell(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
  return String(v);
}

function evalExpr(node, row, group) {
  switch (node.k) {
    case 'lit':
      return node.v;
    case 'neg': {
      const n = asNumber(evalExpr(node.a, row, group));
      return n === null ? null : -n;
    }
    case 'col': {
      if (!row) throw runError(`la colonna '${node.label || node.name}' non è disponibile fuori da una query con FROM`);
      if (node.table) {
        const key = `${node.table}.${node.name}`;
        if (Object.prototype.hasOwnProperty.call(row, key)) return row[key];
        throw runError(`colonna sconosciuta: '${node.table}.${node.label || node.name}'`);
      }
      if (Object.prototype.hasOwnProperty.call(row, node.name)) return row[node.name];
      const suffix = `.${node.name}`;
      const keys = Object.keys(row).filter((k) => k.endsWith(suffix));
      if (keys.length === 1) return row[keys[0]];
      if (keys.length > 1) throw runError(`colonna ambigua: '${node.label || node.name}' (specifica il nome della tabella)`);
      throw runError(`colonna sconosciuta: '${node.label || node.name}'`);
    }
    case 'not':
      return truthy(evalExpr(node.a, row, group)) ? 0 : 1;
    case 'isnull': {
      const v = evalExpr(node.a, row, group);
      const isNull = v === null || v === undefined;
      return (node.neg ? !isNull : isNull) ? 1 : 0;
    }
    case 'like': {
      const v = evalExpr(node.a, row, group);
      const p = evalExpr(node.b, row, group);
      const r = likeMatch(v, p);
      return (node.neg ? !r : r) ? 1 : 0;
    }
    case 'in': {
      const v = evalExpr(node.a, row, group);
      const found = node.list.some((e) => {
        const x = evalExpr(e, row, group);
        return v !== null && x !== null && compareVals(v, x) === 0;
      });
      return (node.neg ? !found : found) ? 1 : 0;
    }
    case 'between': {
      const v = evalExpr(node.a, row, group);
      const lo = evalExpr(node.lo, row, group);
      const hi = evalExpr(node.hi, row, group);
      const c1 = compareVals(v, lo);
      const c2 = compareVals(v, hi);
      const r = c1 !== null && c2 !== null && c1 >= 0 && c2 <= 0;
      return (node.neg ? !r : r) ? 1 : 0;
    }
    case 'bin': {
      if (node.op === 'and') {
        if (!truthy(evalExpr(node.a, row, group))) return 0;
        return truthy(evalExpr(node.b, row, group)) ? 1 : 0;
      }
      if (node.op === 'or') {
        if (truthy(evalExpr(node.a, row, group))) return 1;
        return truthy(evalExpr(node.b, row, group)) ? 1 : 0;
      }
      const a = evalExpr(node.a, row, group);
      const b = evalExpr(node.b, row, group);
      if (node.op === '||') {
        if (a === null && b === null) return null;
        return formatCell(a === null ? '' : a) + formatCell(b === null ? '' : b);
      }
      if (node.op === '+' || node.op === '-' || node.op === '*' || node.op === '/' || node.op === '%') {
        const x = asNumber(a);
        const y = asNumber(b);
        if (x === null || y === null) return null;
        if (node.op === '+') return x + y;
        if (node.op === '-') return x - y;
        if (node.op === '*') return x * y;
        if (y === 0) return null;
        if (node.op === '/') return x / y;
        return x % y;
      }
      const c = compareVals(a, b);
      if (c === null) return 0;
      if (node.op === '=') return c === 0 ? 1 : 0;
      if (node.op === '!=') return c !== 0 ? 1 : 0;
      if (node.op === '<') return c < 0 ? 1 : 0;
      if (node.op === '<=') return c <= 0 ? 1 : 0;
      if (node.op === '>') return c > 0 ? 1 : 0;
      if (node.op === '>=') return c >= 0 ? 1 : 0;
      throw runError(`operatore non supportato: ${node.op}`);
    }
    case 'call': {
      const name = node.name;
      if (AGGREGATES.has(name)) {
        if (!group) throw runError(`la funzione ${name.toUpperCase()} non è ammessa qui`);
        const rows = group.rows;
        if (name === 'count') {
          if (node.args.length === 1 && node.args[0].k === 'star') return rows.length;
          const vals = rows.map((r) => evalExpr(node.args[0], r, null)).filter((v) => v !== null && v !== undefined);
          return vals.length;
        }
        const vals = rows.map((r) => evalExpr(node.args[0], r, null)).filter((v) => v !== null && v !== undefined);
        if (!vals.length) return null;
        if (name === 'sum' || name === 'avg') {
          const nums = vals.map(asNumber).filter((v) => v !== null);
          if (!nums.length) return null;
          const total = nums.reduce((s, v) => s + v, 0);
          return name === 'sum' ? total : total / nums.length;
        }
        return vals.reduce((best, v) => {
          const c = compareVals(v, best);
          return c === null ? best : name === 'min' ? (c < 0 ? v : best) : c > 0 ? v : best;
        });
      }
      const args = node.args.map((a) => evalExpr(a, row, group));
      switch (name) {
        case 'upper':
          return args[0] === null || args[0] === undefined ? null : String(args[0]).toUpperCase();
        case 'lower':
          return args[0] === null || args[0] === undefined ? null : String(args[0]).toLowerCase();
        case 'length':
        case 'char_length':
          return args[0] === null || args[0] === undefined ? null : String(args[0]).length;
        case 'coalesce':
        case 'ifnull': {
          for (const a of args) if (a !== null && a !== undefined) return a;
          return null;
        }
        case 'nullif':
          return args[0] !== null && args[1] !== null && compareVals(args[0], args[1]) === 0 ? null : args[0];
        case 'abs': {
          const n = asNumber(args[0]);
          return n === null ? null : Math.abs(n);
        }
        case 'round': {
          const n = asNumber(args[0]);
          if (n === null) return null;
          const d = args.length > 1 ? Number(asNumber(args[1]) || 0) : 0;
          const f = 10 ** d;
          return Math.round(n * f) / f;
        }
        case 'substr':
        case 'substring': {
          if (args[0] === null || args[0] === undefined) return null;
          const s = String(args[0]);
          const start = Math.max(0, Number(asNumber(args[1]) || 1) - 1);
          if (args.length > 2) return s.substr(start, Number(asNumber(args[2]) || 0));
          return s.slice(start);
        }
        case 'trim':
          return args[0] === null || args[0] === undefined ? null : String(args[0]).trim();
        case 'replace':
          if (args[0] === null) return null;
          return String(args[0]).split(String(args[1] ?? '')).join(String(args[2] ?? ''));
        case 'concat':
          return args.map((a) => (a === null || a === undefined ? '' : String(a))).join('');
        case 'typeof':
          if (args[0] === null || args[0] === undefined) return 'null';
          return typeof args[0] === 'number' ? (Number.isInteger(args[0]) ? 'integer' : 'real') : typeof args[0] === 'string' ? 'text' : 'blob';
        default:
          throw runError(`funzione sconosciuta: ${name.toUpperCase()}`);
      }
    }
    default:
      throw runError('espressione non valida');
  }
}

function labelsForItem(item) {
  if (item.alias) return [item.alias];
  if (item.star) return null;
  if (item.expr.k === 'col') return [item.label || item.expr.label || item.expr.name];
  return [item.text || 'espressione'];
}

function runProgram(ast, io) {
  const tables = new Map();
  const out = (text) => io.push('log', text);
  for (const st of ast) {
    if (st.kind === 'create') {
      const key = st.name.toLowerCase();
      if (tables.has(key)) {
        if (st.ifNotExists) continue;
        throw runError(`la tabella '${st.name}' esiste già`);
      }
      const columns = st.columns.map((c) => ({ ...c, name: c.name }));
      for (const pk of st.primaryKeys) {
        const col = columns.find((c) => c.name.toLowerCase() === pk);
        if (!col) throw runError(`chiave primaria su colonna inesistente: '${pk}'`);
        col.primary = true;
        col.notNull = true;
      }
      tables.set(key, { name: st.name, columns, rows: [] });
      out(`Tabella '${st.name}' creata (${columns.length} ${columns.length === 1 ? 'colonna' : 'colonne'}).`);
      continue;
    }
    if (st.kind === 'drop') {
      const key = st.name.toLowerCase();
      if (!tables.has(key)) {
        if (st.ifExists) continue;
        throw runError(`la tabella '${st.name}' non esiste`);
      }
      tables.delete(key);
      out(`Tabella '${st.name}' eliminata.`);
      continue;
    }
    if (st.kind === 'insert') {
      const t = tables.get(st.table.toLowerCase());
      if (!t) throw runError(`la tabella '${st.table}' non esiste: creala prima con CREATE TABLE`);
      const cols = st.cols ? st.cols.map((c) => {
        const col = t.columns.find((x) => x.name.toLowerCase() === c.toLowerCase());
        if (!col) throw runError(`colonna sconosciuta '${c}' nella tabella '${t.name}'`);
        return col;
      }) : t.columns;
      let count = 0;
      for (const valExprs of st.rows) {
        if (valExprs.length !== cols.length) throw runError(`INSERT: ${valExprs.length} valori per ${cols.length} colonne`);
        const row = {};
        for (const c of t.columns) row[c.name.toLowerCase()] = c.hasDefault ? evalExpr(c.defaultValue, null, null) : null;
        cols.forEach((c, i) => {
          const e = valExprs[i];
          if (e && e.k === 'default') return;
          row[c.name.toLowerCase()] = evalExpr(e, null, null);
        });
        for (const c of t.columns) {
          const k = c.name.toLowerCase();
          if (row[k] === undefined) row[k] = c.hasDefault ? evalExpr(c.defaultValue, null, null) : null;
          const missing = row[k] === null;
          if (c.autoInc && missing) {
            row[k] = t.rows.reduce((m, r) => Math.max(m, Number(r[k]) || 0), 0) + 1;
          } else if (c.primary && missing) {
            const inferred = c.type.toLowerCase() === 'integer';
            if (inferred) row[k] = t.rows.reduce((m, r) => Math.max(m, Number(r[k]) || 0), 0) + 1;
          }
          if (c.notNull && (row[k] === null || row[k] === undefined)) throw runError(`vincolo NOT NULL violato per la colonna '${c.name}'`);
          if ((c.primary || c.unique) && row[k] !== null) {
            if (t.rows.some((r) => r[k] !== null && compareVals(r[k], row[k]) === 0)) throw runError(`valore duplicato per la colonna unica '${c.name}': ${formatCell(row[k])}`);
          }
        }
        t.rows.push(row);
        count++;
      }
      out(`${count} ${count === 1 ? 'riga inserita' : 'righe inserite'}.`);
      continue;
    }
    if (st.kind === 'update') {
      const t = tables.get(st.table.toLowerCase());
      if (!t) throw runError(`la tabella '${st.table}' non esiste`);
      const sets = st.sets.map((s) => {
        const col = t.columns.find((x) => x.name.toLowerCase() === s.col.toLowerCase());
        if (!col) throw runError(`colonna sconosciuta '${s.col}' nella tabella '${t.name}'`);
        return { col, val: s.val };
      });
      let count = 0;
      for (const row of t.rows) {
        if (st.where && !truthy(evalExpr(st.where, row, null))) continue;
        for (const s of sets) {
          const k = s.col.name.toLowerCase();
          const v = evalExpr(s.val, row, null);
          if (s.col.notNull && (v === null || v === undefined)) throw runError(`vincolo NOT NULL violato per la colonna '${s.col.name}'`);
          row[k] = v;
        }
        count++;
      }
      out(`${count} ${count === 1 ? 'riga aggiornata' : 'righe aggiornate'}.`);
      continue;
    }
    if (st.kind === 'delete') {
      const t = tables.get(st.table.toLowerCase());
      if (!t) throw runError(`la tabella '${st.table}' non esiste`);
      const keep = [];
      let count = 0;
      for (const row of t.rows) {
        if (!st.where || truthy(evalExpr(st.where, row, null))) count++;
        else keep.push(row);
      }
      t.rows = keep;
      out(`${count} ${count === 1 ? 'riga eliminata' : 'righe eliminate'}.`);
      continue;
    }
    if (st.kind === 'select') {
      const result = execSelect(st, tables, out);
      void result;
    }
  }
}

function execSelect(st, tables, out) {
  let cols = null;
  let rows = [];
  if (!st.from) {
    cols = [];
    for (const item of st.items) {
      if (item.star) throw runError("'*' non valido in una SELECT senza FROM");
      const lb = labelsForItem(item);
      const label = lb[0];
      cols.push(label);
      void label;
    }
    const row = {};
    const values = st.items.map((item) => evalExpr(item.expr, null, null));
    if (st.where && !truthy(evalExpr(st.where, null, null))) {
      rows = [];
    } else {
      rows = [{ __values: values }];
    }
    if (st.orderBy && rows.length) {
      const keysOf = (row) =>
        st.orderBy.map((o) => {
          const e = o.expr;
          if (e.k === 'lit' && typeof e.v === 'number') {
            const idx = Math.trunc(e.v) - 1;
            if (idx < 0 || idx >= values.length) throw runError(`ORDER BY ${e.v}: posizione fuori dall'elenco delle colonne`);
            return row.__values[idx];
          }
          return evalExpr(e, null, null);
        });
      const keyed = rows.map((row, i) => ({ row, i, keys: keysOf(row) }));
      keyed.sort((a, b) => {
        for (let k = 0; k < st.orderBy.length; k++) {
          const c = compareVals(a.keys[k], b.keys[k]);
          if (c === null || c === 0) continue;
          return st.orderBy[k].dir === 'desc' ? -c : c;
        }
        return a.i - b.i;
      });
      rows = keyed.map((x) => x.row);
    }
    if (st.distinct) {
      const seen = new Set();
      rows = rows.filter((r) => {
        const key = JSON.stringify(r.__values);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    const labels = cols;
    printTable(out, labels, rows.map((r) => r.__values));
    return { labels, rows };
  }
  const base = tables.get(st.from.table.toLowerCase());
  let missingTable = null;
  const tableCols = (t, alias) => (t ? t.columns.map((c) => ({ label: c.name, key: `${(alias || t.name).toLowerCase()}.${c.name.toLowerCase()}`, short: c.name.toLowerCase() })) : []);
  let schema;
  const combined = [];
  if (!base) {
    missingTable = st.from.table;
    const alias = (st.from.alias || st.from.table).toLowerCase();
    for (const j of st.joins) {
      const jt = tables.get(j.ref.table.toLowerCase());
      if (!jt && !missingTable) missingTable = j.ref.table;
      for (const c of jt ? jt.columns : []) combined.push({ label: c.name, key: `${(j.ref.alias || j.ref.table).toLowerCase()}.${c.name.toLowerCase()}`, short: c.name.toLowerCase() });
    }
    schema = combined;
  } else {
    const alias = (st.from.alias || base.name).toLowerCase();
    for (const c of base.columns) combined.push({ label: c.name, key: `${alias}.${c.name.toLowerCase()}`, short: c.name.toLowerCase() });
    let current = base.rows.map((r) => {
      const o = {};
      for (const c of base.columns) o[`${alias}.${c.name.toLowerCase()}`] = r[c.name.toLowerCase()];
      return o;
    });
    for (const j of st.joins) {
      const jt = tables.get(j.ref.table.toLowerCase());
      if (!jt) {
        missingTable = missingTable || j.ref.table;
        continue;
      }
      const ja = (j.ref.alias || jt.name).toLowerCase();
      for (const c of jt.columns) combined.push({ label: c.name, key: `${ja}.${c.name.toLowerCase()}`, short: c.name.toLowerCase() });
      const next = [];
      for (const left of current) {
        let matched = false;
        for (const r of jt.rows) {
          const o = { ...left };
          for (const c of jt.columns) o[`${ja}.${c.name.toLowerCase()}`] = r[c.name.toLowerCase()];
          if (!j.on || truthy(evalExpr(j.on, o, null))) {
            next.push(o);
            matched = true;
          }
        }
        if (!matched && j.type === 'left') {
          const o = { ...left };
          for (const c of jt.columns) o[`${ja}.${c.name.toLowerCase()}`] = null;
          next.push(o);
        }
      }
      current = next;
    }
    schema = combined;
    const filtered = st.where ? current.filter((r) => truthy(evalExpr(st.where, r, null))) : current;
    const selected = st.items.some((it) => it.star);
    if (st.groupBy || st.items.some((it) => !it.star && hasAggregate(it.expr)) || (st.having && hasAggregate(st.having))) {
      const groups = new Map();
      if (st.groupBy) {
        for (const r of filtered) {
          const keyParts = st.groupBy.map((g) => formatCell(evalExpr(g, r, null)));
          const key = JSON.stringify(keyParts);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(r);
        }
      } else {
        groups.set('__all', filtered);
      }
      for (const grp of groups.values()) {
        const group = { rows: grp };
        const row = grp[0] || {};
        if (st.having && !truthy(evalExpr(st.having, row, group))) continue;
        const outRow = {};
        st.items.forEach((it, i) => {
          if (it.star) return;
          outRow[`__c${i}`] = evalExpr(it.expr, row, group);
        });
        const extra = {};
        for (const g of st.groupBy || []) {
          if (g.k === 'col') {
            extra[`${g.table ? g.table + '.' : ''}${g.name}`] = grp.length ? evalExpr(g, grp[0], null) : null;
            extra[g.name] = grp.length ? evalExpr(g, grp[0], null) : null;
          }
        }
        rows.push({ __values: outRow, __src: { ...row, ...extra }, __group: group });
      }
    } else {
      for (const r of filtered) {
        const outRow = {};
        st.items.forEach((it, i) => {
          if (it.star) return;
          outRow[`__c${i}`] = evalExpr(it.expr, r, null);
        });
        rows.push({ __values: outRow, __src: r, __group: { rows: [r] } });
      }
    }
    if (st.distinct) {
      const seen = new Set();
      const hasStar = st.items.some((it) => it.star);
      rows = rows.filter((r) => {
        const vals = hasStar ? schema.map((s) => r.__src[s.key]) : st.items.map((it, i) => r.__values[`__c${i}`]);
        const key = JSON.stringify(vals);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (st.orderBy) {
      const aliases = new Map();
      st.items.forEach((it, i) => {
        if (it.alias) aliases.set(it.alias.toLowerCase(), i);
      });
      const evalOrder = (row, o) => {
        const e = o.expr;
        if (e.k === 'lit' && typeof e.v === 'number') {
          const idx = Math.trunc(e.v) - 1;
          if (idx < 0 || idx >= st.items.length) throw runError(`ORDER BY ${e.v}: posizione fuori dall'elenco delle colonne`);
          const it = st.items[idx];
          return it.star ? row.__src[schema[0].key] : row.__values[`__c${idx}`];
        }
        if (e.k === 'col' && !e.table && aliases.has(e.name)) {
          return row.__values[`__c${aliases.get(e.name)}`];
        }
        return evalExpr(e, row.__src, row.__group);
      };
      rows = rows.map((row, i) => ({ row, i, keys: st.orderBy.map((o) => evalOrder(row, o)) }));
      rows.sort((a, b) => {
        for (let k = 0; k < st.orderBy.length; k++) {
          const c = compareVals(a.keys[k], b.keys[k]);
          if (c === null) continue;
          if (c !== 0) return st.orderBy[k].dir === 'desc' ? -c : c;
        }
        return a.i - b.i;
      });
      rows = rows.map((x) => x.row);
    }
    if (st.limit) {
      const lim = asNumber(evalExpr(st.limit, null, null));
      const off = st.offset ? asNumber(evalExpr(st.offset, null, null)) || 0 : 0;
      if (lim === null || lim < 0) throw runError('LIMIT non valido');
      rows = rows.slice(off, off + Math.trunc(lim));
    }
  }
  let labels = [];
  let dataRows = [];
  if (st.items.some((it) => it.star)) {
    if (!schema || !schema.length) {
      labels = ['?'];
      dataRows = rows.map(() => ['?']);
    } else {
      labels = schema.map((s) => s.label);
      dataRows = rows.map((r) => schema.map((s) => r.__src[s.key]));
    }
  } else {
    labels = st.items.map((it) => labelsForItem(it)[0]);
    dataRows = rows.map((r) => st.items.map((it, i) => r.__values[`__c${i}`]));
  }
  if (missingTable) {
    out(`Nota: la tabella '${missingTable}' non è definita in questa sandbox. Creala con CREATE TABLE e popolala con INSERT per eseguire davvero la query.`);
  }
  printTable(out, labels, dataRows);
  return { labels, rows: dataRows };
}

function printTable(out, labels, rows) {
  const cells = rows.map((r) => r.map(formatCell));
  const widths = labels.map((l, i) => Math.max(String(l).length, ...cells.map((r) => String(r[i] ?? '').length), 1));
  const fmtRow = (arr) => arr.map((v, i) => String(v).padEnd(widths[i], ' ')).join(' | ').replace(/\s+$/, '');
  out(fmtRow(labels));
  out(widths.map((w) => '-'.repeat(w)).join('-+-'));
  for (const r of cells) out(fmtRow(r));
  out(`(${rows.length} ${rows.length === 1 ? 'riga' : 'righe'})`);
}

export async function runSql(code, io) {
  try {
    let ast;
    try {
      ast = new SqlParser(String(code).replace(/\r\n?/g, '\n')).parseAll();
    } catch (e) {
      if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
      throw e;
    }
    try {
      runProgram(ast, io);
    } catch (e) {
      if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
      throw e;
    }
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    return { ok: false, result: null, error: e && e.message ? e.message : String(e), phase: 'run' };
  }
}

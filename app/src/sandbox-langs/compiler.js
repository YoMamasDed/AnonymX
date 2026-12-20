import { compileFail, runFail, tokenize, LangError, lineCol, located } from './clike.js';

const PREC = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '|': 4,
  '^': 5,
  '&': 6,
  '==': 7,
  '!=': 7,
  '===': 7,
  '!==': 7,
  '<': 8,
  '>': 8,
  '<=': 8,
  '>=': 8,
  '<=>': 8,
  '<<': 9,
  '>>': 9,
  '>>>': 9,
  '+': 10,
  '-': 10,
  '...': 10,
  '..': 10,
  '..=': 10,
  '..<': 10,
  '*': 11,
  '/': 11,
  '%': 11,
  '**': 13,
};

export function unifyType(a, b) {
  if (a === b) return a;
  if (!a || a === 'void') return b || 'any';
  if (!b || b === 'void') return a;
  if ((a === 'int' && b === 'float') || (a === 'float' && b === 'int')) return 'float';
  if ((a === 'int' && b === 'str') || (a === 'str' && b === 'int')) return 'str';
  if ((a === 'int' && b === 'bool') || (a === 'bool' && b === 'int')) return 'int';
  if (a === 'any' || b === 'any') return 'any';
  return a;
}

function combineBinaryCode(op, a, b) {
  if (op === '/') return `__idiv(${a}, ${b})`;
  return `(${a} ${op} ${b})`;
}

export function baseKind(typeName) {
  const t = String(typeName)
    .replace(/^const\s+/, '')
    .replace(/^mut\s+/, '')
    .replace(/^&\s*(mut\s+)?/, '')
    .replace(/^mut\s+/, '')
    .replace(/^[*&]+/, '')
    .replace(/\?$/, '')
    .replace(/\[\]$/, '')
    .trim();
  const tc = t.replace(/\s+/g, '').replace(/^(struct|enum|class|record|interface|typedef)/, '').replace(/^(unsigned|signed|volatile|static|readonly|final|late|const)+/, '');
  if (/^(i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize|int|long|short|byte|sbyte|uint|ulong|ushort|int8|int16|int32|int64|uint8|uint16|uint32|uint64|rune|size_t|ssize_t|word|dword|Integer|Long|Short|Byte|BigInteger|number|Number|atomic_int|undefined|auto|var)$/.test(tc)) return 'int';
  if (/^(longlong|ulonglong|longint|unsignedint|unsignedlong|unsignedshort|unsignedchar|signedint|signedlong|unsignedlonglong|shortint)$/.test(tc)) return 'int';
  if (/^(f32|f64|float|double|Float|Double|CGFloat|real|decimal|BigDecimal)$/.test(tc)) return 'float';
  if (/^(bool|boolean|Boolean)$/.test(tc)) return 'bool';
  if (/^(void|Void|Unit)$/.test(tc) || tc === '()') return 'void';
  if (/^(str|String|string|char|Char|char\*|CString|string_view|StringBuilder|&str|&String|&char\*|char\[\]|char\*\[\]|System\.String)/.test(tc)) return 'str';
  return 'any';
}

export class Compiler {
  constructor(dialect, src) {
    this.d = dialect;
    this.src = src;
    this.file = dialect.file || 'main';
    this.toks = dialect.preTokenize ? dialect.preTokenize(src) : tokenize(src, { file: this.file, ...(dialect.tokenize || {}) });
    this.p = 0;
    this.scopes = [new Map()];
    this.functions = new Map();
    this.types = new Map();
    this.lines = [];
    this.parenDepth = 0;
    this.tmpId = 0;
    this.currentType = null;
    this.topFunctions = new Set();
    this.currentReturn = 'any';
    this.loopDepth = 0;
    this.sawMain = false;
    this.tailTarget = false;
    this.lastStmtTail = null;
    this.blockTail = false;
    this.noTrailingLambda = false;
    this.setupBuiltins();
  }

  setupBuiltins() {
    const d = this.d;
    if (d.constants) {
      for (const [name, [value, type]] of Object.entries(d.constants)) {
        this.scopes[0].set(name, { type: typeof type === 'string' ? type : 'int', constValue: value });
      }
    }
  }

  cur() {
    return this.toks[this.p];
  }

  peek(k = 1) {
    return this.toks[Math.min(this.p + k, this.toks.length - 1)];
  }

  advance() {
    const t = this.toks[this.p];
    if (this.p < this.toks.length - 1) this.p++;
    return t;
  }

  at(v) {
    const t = this.cur();
    return t.t !== 'eof' && t.v === v;
  }

  atId(v) {
    const t = this.cur();
    return t.t === 'id' && (v === undefined || t.v === v);
  }

  eat(v) {
    if (this.at(v)) {
      this.advance();
      return true;
    }
    return false;
  }

  eatId(v) {
    if (this.atId(v)) {
      this.advance();
      return true;
    }
    return false;
  }

  expect(v) {
    if (!this.eat(v)) this.fail(`atteso '${v}' ma trovato ${this.describe(this.cur())}`);
  }

  expectAny(set) {
    const t = this.cur();
    if (t.t !== 'id' || !set.has(t.v)) {
      const names = [...set].slice(0, 3).map((x) => `'${x}'`).join(' o ');
      this.fail(`atteso ${names} ma trovato ${this.describe(t)}`);
    }
    return this.advance();
  }

  describe(t) {
    if (t.t === 'eof') return 'fine del codice';
    return `'${String(t.v).slice(0, 24)}'`;
  }

  fail(msg, tok) {
    throw compileFail(this.file, this.src, (tok || this.cur()).i, msg);
  }

  pushScope() {
    this.scopes.push(new Map());
  }

  popScope() {
    this.scopes.pop();
  }

  declare(name, type) {
    this.scopes[this.scopes.length - 1].set(name, { type: type || 'any' });
  }

  lookup(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const v = this.scopes[i].get(name);
      if (v) return v;
    }
    return null;
  }

  parseEmbeddedExpr(src) {
    const saveToks = this.toks;
    const saveP = this.p;
    const saveParen = this.parenDepth;
    const saveScopes = this.scopes;
    const inner = tokenize(src, { file: this.file, ...(this.d.tokenize || {}) });
    this.toks = inner;
    this.p = 0;
    this.parenDepth = 0;
    this.scopes = [this.scopes[this.scopes.length - 1] || new Map()];
    try {
      if (this.cur().t === 'eof') this.fail('espressione vuota nella stringa');
      const e = this.parseExpr();
      if (this.cur().t !== 'eof') this.fail('espressione non valida nella stringa');
      return e;
    } finally {
      this.toks = saveToks;
      this.p = saveP;
      this.parenDepth = saveParen;
      this.scopes = saveScopes;
    }
  }

  newlineStops() {
    return this.d.newlineStatements === true && this.parenDepth === 0;
  }

  endStmt() {
    if (this.eat(';')) return true;
    const t = this.cur();
    if (t.t === 'eof' || (t.t === 'op' && t.v === '}')) return false;
    if (this.d.newlineStatements && (t.nl || (t.t === 'id' && (t.v === 'else' || t.v === 'catch' || t.v === 'finally')))) return false;
    this.fail(`atteso ';' ma trovato ${this.describe(t)}`);
  }

  parseTypeDecl(mods) {
    if (this.d.parseTypeDecl) return this.d.parseTypeDecl.call(this, mods);
    this.fail(`dichiarazione di tipo non supportata vicino a ${this.describe(this.cur())}`);
  }

  atStmtEnd() {
    const t = this.cur();
    if (t.t === 'eof' || (t.t === 'op' && (t.v === '}' || t.v === ';'))) return true;
    return this.d.newlineStatements === true && t.nl;
  }

  parseType() {
    const start = this.cur().i;
    let text = '';
    const parts = [];
    const d = this.d;
    if (d.genericsArrow === true) {
    }
    let guard = 0;
    let more = false;
    const readOne = () => {
      if (d.cStyleDecls && this.cur().t === 'id' && ['struct', 'union', 'enum'].includes(this.cur().v) && this.peek().t === 'id') {
        parts.push(this.advance().v);
        parts.push(this.advance().v);
        return;
      }
      if (d.goTypes && (this.at('*'))) {
        parts.push('*');
        this.advance();
        more = true;
        return;
      }
      if (d.goTypes && this.at('[') && this.peek().v === ']') {
        this.advance();
        this.advance();
        parts.push('[]');
        more = true;
        return;
      }
      if (d.goTypes && this.at('[')) {
        const save = this.p;
        this.advance();
        try {
          while (!this.at(']') && this.cur().t !== 'eof') this.advance();
          this.expect(']');
          parts.push('[]');
          more = true;
        } catch {
          this.p = save;
          parts.push('[');
          this.advance();
        }
        return;
      }
      if (d.goTypes && this.atId('map')) {
        this.advance();
        parts.push('map');
        this.expect('[');
        this.parseType();
        this.expect(']');
        this.parseType();
        parts.push('map');
        return;
      }
      if ((d.cStyleDecls || d.pointerTypes) && this.at('*')) {
        this.advance();
        parts.push('*');
        return;
      }
      if (d.fnTypes && (this.atId('impl') || this.atId('dyn'))) {
        this.advance();
        if (this.cur().t === 'id') this.advance();
        if (this.at('<')) this.skipBalanced('<', '>');
        if (this.at('(')) this.skipParens();
        if (this.eat('->')) this.parseType();
        parts.push('()');
        return;
      }
      if (d.arrayTypes && this.at('[')) {
        let depth = 0;
        do {
          const k = this.advance();
          if (k.v === '[') depth++;
          else if (k.v === ']') depth--;
          if (k.t === 'eof') this.fail("atteso ']'");
        } while (depth > 0);
        parts.push('[]');
        return;
      }
      if (this.atId('const') || this.atId('mut')) {
        this.advance();
        return;
      }
      if (this.at('&') || this.at('&&')) {
        this.advance();
        parts.push('&');
        return;
      }
      if (d.lifetimes && this.cur().t === 'id' && this.cur().v.startsWith("'")) {
        this.advance();
        return;
      }
      if (this.at('(')) {
        this.advance();
        const close = this.toks[this.p] && this.findClose(this.p - 1);
        this.p = close + 1;
        parts.push('()');
        return;
      }
      const t = this.cur();
      if (t.t !== 'id') this.fail(`tipo atteso ma trovato ${this.describe(t)}`);
      this.advance();
      parts.push(t.v);
      if (d.dotTypes) {
        while (this.at('.') && this.peek().t === 'id') {
          this.advance();
          parts.push(this.advance().v);
        }
      }
      if (this.at('<>') && d.generics !== false) {
        this.advance();
      } else if (this.at('<') && d.generics !== false) {
        let depth = 0;
        do {
          const k = this.advance();
          if (k.v === '<') depth++;
          else if (k.v === '>') depth--;
          else if (k.v === '>>') depth -= 2;
          if (k.t === 'eof') this.fail("atteso '>' nella chiusura del tipo generico");
        } while (depth > 0);
      }
      if (this.at('?') && d.nullableTypes) this.advance();
      if (d.explicitArrayTypes) {
        while (this.at('[') && this.peek().v === ']') {
          this.advance();
          this.advance();
        }
      }
      if (d.goTypes && this.at('[') && this.peek().v === ']') {
        this.advance();
        this.advance();
      }
    };
    while (guard++ < 12) {
      const before = this.p;
      const hadMore = more;
      more = false;
      readOne();
      if (this.p === before) break;
      if (d.goTypes) {
        if (more || (hadMore && this.cur().t === 'id') || this.at('*') || this.at('[') || this.atId('map')) continue;
      }
      if ((d.cStyleDecls || d.pointerTypes) && this.at('*')) continue;
      if (d.cStyleDecls && this.cur().t === 'id' && ['const', 'unsigned', 'signed', 'long', 'short', 'struct', 'enum', 'volatile', 'static', 'final', 'readonly', 'class'].includes(this.cur().v)) continue;
      break;
    }
    text = parts.join(' ');
    let structName = null;
    if (d.structTypes) {
      for (const p of parts) {
        if (d.structTypes.has(p)) {
          structName = p;
          break;
        }
      }
    }
    return { text, kind: baseKind(parts.join('')), start, structName };
  }

  findClose(openIdx) {
    let depth = 1;
    let i = openIdx + 1;
    while (i < this.toks.length) {
      const v = this.toks[i].v;
      if (v === '(' || v === '[' || v === '{') depth++;
      else if (v === ')' || v === ']' || v === '}') {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return this.toks.length - 1;
  }

  isTypeStart() {
    const d = this.d;
    const t = this.cur();
    if (d.typeStart) {
      const r = d.typeStart(t, this);
      if (r !== undefined) return r;
    }
    if (t.t !== 'id') {
      if (d.goTypes && (t.v === '*' || t.v === '[')) return true;
      return false;
    }
    const name = t.v;
    if (d.typeNames && d.typeNames.has(name)) return true;
    if (d.goTypes && (name === 'map' || name === 'chan' || name === 'func')) return true;
    const next = this.peek();
    if (d.explicitArrayTypes && next.t === 'op' && next.v === '[') return true;
    if (next.t === 'id' && (d.nullableTypes || d.cStyleDecls || d.explicitArrayTypes || d.goTypes)) {
      if (name === 'const' || name === 'mut' || name === 'unsigned' || name === 'signed' || name === 'long' || name === 'short') return true;
      return true;
    }
    if (next.t === 'id' && (name === 'const' || name === 'unsigned' || name === 'signed' || name === 'long' || name === 'short' || name === 'unsigned' || name === 'static' || name === 'final')) return true;
    if (next.v === '*' && next.t === 'op' && this.peek(2).t === 'id') return true;
    if (next.v === '&' && d.refTypes) return true;
    if (next.v === '<' && d.generics !== false) {
      let depth = 0;
      let k = 1;
      for (; k < 24; k++) {
        const tk = this.peek(k);
        if (tk.t === 'eof') return false;
        if (tk.v === '<') depth++;
        else if (tk.v === '>') {
          depth--;
          if (depth === 0) break;
        } else if (tk.v === '>>') {
          depth -= 2;
          if (depth <= 0) break;
        } else if (tk.v === ';' || tk.v === '{' || tk.v === '}') return false;
      }
      const after = this.peek(k + 1);
      return after.t === 'id' || after.v === '[' || after.v === '(';
    }
    return false;
  }

  compile() {
    const d = this.d;
    let pre = this.src;
    if (d.preprocess) {
      pre = pre
        .split(/\r?\n/)
        .map((line) => (/^\s*#/.test(line) ? ' '.repeat(line.length) : line))
        .join('\n');
      this.p = 0;
      this.toks = tokenize(pre, { file: this.file, ...(d.tokenize || {}) });
    }
    const body = [];
    while (this.cur().t !== 'eof') {
      const item = this.parseTopItem();
      if (item) body.push(item);
    }
    if (!this.sawMain && d.needMain) this.fail(d.missingMain || 'manca la funzione main()');
    if (this.sawMain && d.callMain) body.push(typeof d.mainCallCode === 'function' ? d.mainCallCode.call(this) : d.mainCallCode || 'await main();');
    return { pre, js: body.join('\n') };
  }

  parseTopItem() {
    const d = this.d;
    let item = '';
    const mods = [];
    while (this.cur().t === 'id' && d.modifiers && d.modifiers.has(this.cur().v)) {
      mods.push(this.advance().v);
      if (this.at('(') && d.modParens) this.skipParens();
    }
    const t = this.cur();
    if (t.t === 'op' && t.v === ';') {
      this.advance();
      return '';
    }
    if (t.t === 'op' && t.v === '#') {
      this.advance();
      if (this.at('!')) this.advance();
      let depth = 0;
      do {
        const k = this.advance();
        if (k.v === '[') depth++;
        else if (k.v === ']') depth--;
        if (k.t === 'eof') this.fail('attributo non chiuso');
      } while (depth > 0);
      return '';
    }
    if (t.t === 'id' && d.attributes && d.attributes.has(t.v)) {
      this.advance();
      let depth = 0;
      do {
        const k = this.advance();
        if (k.v === '[') depth++;
        else if (k.v === ']') depth--;
        if (k.t === 'eof') this.fail('attributo non chiuso');
      } while (depth > 0);
      return '';
    }
    if (t.t === 'id' && d.tagAttributes && this.peek().v === '[') {
      this.advance();
      let depth = 0;
      do {
        const k = this.advance();
        if (k.v === '[') depth++;
        else if (k.v === ']') depth--;
        if (k.t === 'eof') this.fail('attributo non chiuso');
      } while (depth > 0);
      return '';
    }
    if (t.t === 'id' && d.atAttributes && t.v === '@' ) {
    }
    if (t.t === 'op' && t.v === '@' && d.atAttributes) {
      this.advance();
      this.advance();
      if (this.at('(')) this.skipParens();
      return '';
    }
    if (t.t === 'id' && d.skipTop && d.skipTop.has(t.v)) {
      this.skipToSemiOrBrace();
      return '';
    }
    if (t.t === 'id' && d.importLine && (t.v === d.importLine || (d.importAlso && d.importAlso.has(t.v)))) {
      item = this.parseImport();
      return item;
    }
    if (t.t === 'id' && d.typeDeclKeywords && d.typeDeclKeywords.has(t.v)) {
      return this.parseTypeDecl(mods);
    }
    if (t.t === 'id' && d.fnKeywords && d.fnKeywords.has(t.v)) {
      return this.parseFunction(mods);
    }
    if (t.t === 'id' && d.fnKeywordAt && d.fnKeywordAt.has(t.v)) {
      return this.parseFunction(mods);
    }
    if (t.t === 'id' && d.specialTop && d.specialTop.has(t.v)) {
      return d.parseSpecialTop.call(this, mods, t.v);
    }
    if (d.allowTopLevelStatements) {
      return this.parseStatement();
    }
    if (d.cStyleDecls || d.isTypeStart()) {
      if (this.isTypeStart() && !(this.peek().v === '(' )) {
        const save = this.p;
        const maybe = this.tryCFunctionOrGlobal(mods);
        if (maybe !== null) return maybe;
        this.p = save;
      }
    }
    if (d.allowTopLevelStatements) return this.parseStatement();
    this.fail(`istruzione non riconosciuta vicino a ${this.describe(t)}`);
  }

  skipParens() {
    this.expect('(');
    let depth = 1;
    while (depth > 0) {
      const k = this.advance();
      if (k.t === 'eof') this.fail("atteso ')'");
      if (k.v === '(') depth++;
      else if (k.v === ')') depth--;
    }
  }

  skipToSemiOrBrace() {
    let depth = 0;
    while (this.cur().t !== 'eof') {
      const k = this.cur();
      if (k.v === '{') depth++;
      else if (k.v === '}') {
        if (depth === 0) return;
        depth--;
        if (depth === 0) {
          this.advance();
          if (this.d.newlineStatements) return;
          this.eat(';');
          return;
        }
      } else if (k.v === ';' && depth === 0) {
        this.advance();
        return;
      }
      this.advance();
    }
  }

  parseImport() {
    const d = this.d;
    const v = this.cur().v;
    if (d.goImport === v) {
      this.advance();
      let text = '';
      if (this.at('(')) {
        let depth = 0;
        const names = [];
        do {
          const k = this.advance();
          if (k.t === 'str') names.push(k.v);
          if (k.v === '(') depth++;
          else if (k.v === ')') depth--;
          if (k.t === 'eof') this.fail("atteso ')'");
        } while (depth > 0);
        this.eat(';');
        text = names.join(',');
      } else {
        const k = this.advance();
        text = k.t === 'str' ? k.v : k.v;
        this.eat(';');
      }
      if (d.onImport) d.onImport.call(this, text);
      return '';
    }
    let depth = 0;
    while (this.cur().t !== 'eof') {
      const k = this.cur();
      if (k.v === '{') depth++;
      else if (k.v === '}') depth--;
      else if ((k.v === ';' || (this.d.newlineStatements && k.nl && depth === 0)) && depth <= 0) {
        if (k.v === ';') this.advance();
        break;
      }
      if (depth === 0 && k.v === ';') break;
      this.advance();
      if (depth === 0 && k.nl && !this.d.newlineStatements && k.t === 'str') break;
    }
    this.eat(';');
    return '';
  }

  tryCFunctionOrGlobal(mods) {
    const save = this.p;
    try {
      this.parseType();
      if (this.cur().t !== 'id') {
        this.p = save;
        return null;
      }
      this.advance();
    } catch {
      this.p = save;
      return null;
    }
    if (this.at('(')) {
      this.p = save;
      return this.parseFunction(mods);
    }
    this.p = save;
    return this.parseCDecl(mods);
  }

  defaultReturn() {
    return this.d.defaultReturnType || 'any';
  }

  parseFunctionHeader(mods) {
    const d = this.d;
    if (d.fnHeader) return d.fnHeader.call(this, mods);
    this.expectAny(d.fnKeywords);
    let ret = 'void';
    let name = '';
    const params = [];
    const isCtor = d.ctorNames && d.ctorNames.has(this.cur().v) && this.peek().v === '(' && this.currentType;
    if (d.swiftFunc) {
      if (this.atId('init')) {
        name = 'constructor';
      } else {
        name = this.cur().t === 'id' || this.isOperatorName() ? this.advance().v : '';
      }
      if (name === 'constructor') {
        this.expect('(');
        this.parseParams(params, '()');
        this.expect(')');
        ret = 'void';
      } else {
        this.expect('(');
        this.parseParams(params, d.swiftLabeledParams ? 'swift' : '()');
        this.expect(')');
      }
      if (this.eat('->')) {
        const ty = this.parseType();
        ret = ty.kind;
      } else ret = 'void';
      name = d.fnNamePrefix ? d.fnNamePrefix(name) : name;
    } else {
      name = this.advance().v;
      if (d.generics !== false && this.eat('<')) this.skipBalanced('<', '>');
      this.expect('(');
      this.parseParams(params, d.paramStyle || '()');
      this.expect(')');
      if (this.eat('->')) {
        if (this.at('(') && (d.unitType || d.fnTypes)) {
          const close = this.findClose(this.p);
          const after = this.toks[close + 1];
          if (after && after.v === '{') {
            this.skipParens();
            ret = 'void';
          } else {
            const ty = this.parseType();
            ret = ty.kind;
          }
        } else if (!d.newlineStatements && this.at('{')) {
          ret = 'void';
        } else {
          const ty = this.parseType();
          ret = ty.kind;
        }
      } else if (this.eat(':')) {
        const ty = this.parseType();
        ret = ty.kind;
      }
      if (this.atId('throws')) {
        this.advance();
        const ids = [];
        while (this.cur().t === 'id' && !this.at('{') && !this.at(';')) {
          ids.push(this.cur().v);
          this.advance();
          if (!this.eat(',')) break;
        }
        this.throwsTypes = ids;
      }
      if (this.atId('where') || this.atId('async') || this.atId('const')) this.skipUntilBraceOrAssign();
      if (ret === 'void' && d.defaultReturnType) ret = d.defaultReturnType;
      if (d.fnNamePrefix) name = d.fnNamePrefix(name);
    }
    return { name, params, ret };
  }

  skipBalanced(open, close) {
    let depth = 1;
    while (depth > 0) {
      const k = this.advance();
      if (k.t === 'eof') this.fail(`atteso '${close}'`);
      if (k.v === open) depth++;
      else if (k.v === close) depth--;
      else if (open === '<' && k.v === '>>') depth -= 2;
    }
  }

  skipUntilBraceOrAssign() {
    while (this.cur().t !== 'eof' && !this.at('{') && !this.at('=')) this.advance();
  }

  isOperatorName() {
    return false;
  }

  parseParams(params, style) {
    const d = this.d;
    if (this.at(')')) return;
    if (d.goTypes && this.atId('void')) {
      this.advance();
      return;
    }
    if (d.cStyleDecls && this.atId('void') && this.peek().v === ')') {
      this.advance();
      return;
    }
    let index = 0;
    for (;;) {
      if (this.at(')') || this.cur().t === 'eof') break;
      if (style === 'swift' && this.atId('_')) this.advance();
      const mod = [];
      while (this.cur().t === 'id' && (this.atId('final') || this.atId('const') || this.atId('mut') || this.atId('var') || this.atId('val') || this.atId('readonly') || this.atId('params') || this.atId('out') || this.atId('ref') || this.atId('in'))) {
        if (d.swiftFunc && (this.atId('in') || this.atId('var'))) break;
        mod.push(this.advance().v);
      }
      if (d.rustFn) {
        if (this.at('&')) {
          this.advance();
          if (this.atId('mut')) this.advance();
        }
        if (this.atId('self')) {
          this.advance();
          params.push({ name: 'this', type: 'any', self: true });
          index++;
          if (this.eat(',')) continue;
          break;
        }
        if (this.atId('mut')) this.advance();
      }
      if (d.arrayTypeAfterName && this.cur().t === 'id' && this.peek().v === '[' && this.peek(2).v === ']') {
        const ty = this.parseType();
        const pn = this.advance();
        this.advance();
        this.advance();
        params.push({ name: pn.v, type: ty.kind });
        index++;
        if (this.eat(',')) continue;
        break;
      }
      if (d.swiftFunc) {
        let label = null;
        if (this.cur().t === 'id' && this.peek().t === 'id') {
          label = this.advance().v;
          void label;
        }
        const pname = this.advance();
        if (pname.t !== 'id') this.fail('nome del parametro atteso');
        let ptype = 'any';
        if (this.eat(':')) ptype = this.parseType().kind;
        if (this.eat('=')) this.parseAssign();
        params.push({ name: pname.v, type: ptype });
        index++;
        if (this.eat(',')) continue;
        break;
      }
      if (d.goTypes) {
        const pn = this.advance();
        if (pn.t !== 'id' && pn.v !== '_') this.fail(`parametro non valido ${this.describe(pn)}`);
        if (pn.v === '_') {
          params.push({ name: `__blank${index}`, type: 'any' });
          index++;
          if (this.eat(',')) continue;
          break;
        }
        if (this.eat(',')) {
          params.push({ name: pn.v, type: 'any', goGroup: true });
          continue;
        }
        if (this.at(')')) {
          params.push({ name: pn.v, type: 'any' });
          index++;
          break;
        }
        const ty = this.parseType();
        params.push({ name: pn.v, type: ty.kind, goTyped: true });
        index++;
        if (this.eat(',')) continue;
        break;
      }
      if (this.isTypeStart() && (d.cStyleDecls || d.isZigLike || d.goTypes || (this.peek().t === 'id' || (this.peek().t === 'op' && ['*', '&', '<'].includes(this.peek().v)) || (d.goTypes && ['[', 'map'].includes(this.peek().v))))) {
        const save = this.p;
        const ty = this.parseType();
        if (this.cur().t === 'id' || this.atId('self') || this.at('_')) {
          let pname = this.advance().v;
          if (pname === 'self' || pname === 'this') pname = 'this';
          if (this.eat('=')) this.parseAssign();
          if (d.arrayTypeAfterName) {
            while (this.at('[')) {
              this.advance();
              if (!this.at(']')) this.parseExpr();
              this.expect(']');
            }
          }
          params.push({ name: pname, type: ty.kind });
          index++;
          if (this.eat(',')) continue;
          break;
        }
        this.p = save;
      }
      const pname = this.advance();
      if (pname.t !== 'id') this.fail(`parametro non valido ${this.describe(pname)}`);
      let ptype = 'any';
      if (this.eat(':')) ptype = this.parseType().kind;
      if (this.at('(') && d.fnTypes) {
        this.skipParens();
        if (this.eat('->')) this.parseType();
      }
      if (this.eat('=')) this.parseAssign();
      params.push({ name: pname.v, type: ptype, ...(mod.includes('val') || mod.includes('var') ? { prop: true } : {}) });
      index++;
      if (this.eat(',')) continue;
      break;
    }
    if (d.goTypes) {
      let lastType = 'any';
      for (let i = params.length - 1; i >= 0; i--) {
        const p = params[i];
        if (p.goTyped) lastType = p.type;
        else if (p.goGroup) p.type = lastType;
        else lastType = 'any';
      }
    }
    void index;
  }

  parseFunction(mods, fnKeyword) {
    const d = this.d;
    const save = this.p;
    const prevType = this.currentType;
    if (fnKeyword) {
      this.advance();
    }
    let header;
    if (d.fnKeywords && !fnKeyword) {
      header = this.parseFunctionHeader(mods);
    } else {
      this.p = save;
      while (this.cur().t === 'id' && ['fun', 'func', 'function'].includes(this.cur().v)) this.advance();
      header = this.parseFunctionHeader(mods);
    }
    let { name, params, ret } = header;
    if (d.fnNamePrefix) name = d.fnNamePrefix(name);
    const ann = `${name}(${params.map((p) => p.name).join(', ')})`;
    const exists = this.functions.has(name);
    if (d.scalaBlockBody && this.at('=') && this.peek().v === '{') this.advance();
    const isPlain = this.at('{');
    const isArrow = !isPlain && this.at('=>') && !!d.arrowMethods;
    if (!isPlain && !isArrow && !d.exprBodyArrow) {
      this.fail(`'{' atteso dopo l'intestazione della funzione`);
    }
    const prevScope = this.scopes;
    const prevRet = this.currentReturn;
    this.scopes = [new Map(prevScope[0])];
    this.currentReturn = ret === 'void' ? 'any' : ret;
    for (const p of params) {
      if (p.alias) this.scopes[0].set(p.name, { type: p.type, c: p.alias });
      else if (p.name !== 'this') this.scopes[0].set(p.name, { type: p.type });
    }
    let bodyJs = '';
    let exprBody = false;
    if (isPlain) {
      const prevTail = this.tailTarget;
      this.tailTarget = !!d.tailExpr;
      bodyJs = this.parseBlock();
      this.tailTarget = prevTail;
    } else if (d.exprBodyArrow || isArrow) {
      this.advance();
      const e = this.parseExpr();
      bodyJs = e.c;
      ret = unifyType(ret, e.t);
      exprBody = true;
      if (isArrow) this.eat(';');
    }
    if (d.goTypes && ret === 'void' && !d.defaultReturnType) ret = 'any';
    const prev = this.functions.get(name);
    if (!this.currentType) this.topFunctions.add(name);
    if (!exists || (d.overloads !== true)) this.functions.set(name, { ret: ret === 'void' ? 'any' : ret, params: params.map((p) => p.type) });
    const isMain = name === 'main' || (d.mainNames && d.mainNames.includes(name));
    if (isMain) this.sawMain = true;
    this.scopes = prevScope;
    this.currentReturn = prevRet;
    const paramList = params.filter((p) => !p.self && p.alias !== 'this').map((p) => p.alias || p.name).join(', ');
    const head = this.currentType ? `${this.currentType.name}.${name} = function(${paramList})` : `function ${name}(${paramList})`;
    this.currentType = prevType;
    if (isPlain || exprBody) {
      if (exprBody) return `${head} {\nreturn ${bodyJs};\n}`;
      return `${head} ${bodyJs}`;
    }
  }

  parseBlock() {
    this.expect('{');
    this.pushScope();
    const out = [];
    const allowTail = this.tailTarget;
    const prevLastTail = this.lastStmtTail;
    const prevBlockTail = this.blockTail;
    this.tailTarget = false;
    this.blockTail = allowTail;
    while (!this.at('}')) {
      if (this.cur().t === 'eof') this.fail("attesa '}'");
      this.lastStmtTail = null;
      let st = this.parseStatement();
      const tail = this.lastStmtTail;
      if (allowTail && this.at('}') && tail) st = `return ${tail};`;
      if (st) out.push(st);
    }
    this.expect('}');
    this.popScope();
    this.lastStmtTail = prevLastTail;
    this.blockTail = prevBlockTail;
    this.tailTarget = allowTail;
    if (out.length === 0) return '{}';
    return `{\n${out.join('\n')}\n}`;
  }

  parseStatement() {
    const d = this.d;
    const t = this.cur();
    if (t.t === 'op' && t.v === '{') return this.parseBlock();
    if (t.t === 'op' && t.v === ';') {
      this.advance();
      return '';
    }
    if (t.t === 'op' && t.v === '@' && d.atAttributes) {
      this.advance();
      this.advance();
      if (this.at('(')) this.skipParens();
      return this.parseStatement();
    }
    if (t.t === 'id') {
      const v = t.v;
      if (v === 'if') return this.parseIf();
      if (v === 'while') return this.parseWhile();
      if (v === 'do') return this.parseDoWhile();
      if (v === 'for' || (v === 'foreach' && d.foreachKw)) return this.parseFor();
      if (v === 'loop' && d.rustLoop) return this.parseRustLoop();
      if (v === 'return') return this.parseReturn();
      if (v === 'break') {
        this.advance();
        if (this.cur().t === 'id' && !this.atStmtEnd() && d.loopLabels) this.advance();
        this.endStmt();
        return 'break;';
      }
      if (v === 'continue') {
        this.advance();
        this.endStmt();
        return 'continue;';
      }
      if (v === 'switch' && (d.parseSwitch || d.allowSwitch)) return this.parseSwitch();
      if (v === 'throw') {
        this.advance();
        const e = this.parseExpr();
        this.endStmt();
        return `throw ${e.c};`;
      }
      if (v === 'try' && d.tryStmt) return this.parseTry();
      if (v === 'else') this.fail("'else' senza un if");
      if (v === 'fallthrough' && d.goTypes) {
        this.advance();
        this.endStmt();
        return '/* fallthrough */';
      }
      if (d.varKeywords && d.varKeywords.has(v)) return this.parseKeywordDecl(null, t);
      if ((v === 'final' || v === 'late' || v === 'static' || v === 'readonly' || v === 'public' || v === 'private' || v === 'const') && this.wouldBeTypedDecl()) {
        if (d.plainConst && v === 'const' && !this.wouldBeTypedDecl(true)) {
        } else {
          return this.parseTypedDeclWithMods();
        }
      }
      if (d.cStyleDecls && this.isTypeStart() && this.looksLikeTypedDecl()) return this.parseCDecl([]);
      if (d.shortDecl && this.cur().t === 'id' && (this.peek().v === ':=' || (this.peek().v === ',' && this.shortDeclList(this.p)))) {
        return this.parseShortDecl();
      }
      if (d.goTypes && this.peek().v === ',' && this.goAssignAhead()) return this.parseGoAssign();
      if (d.specialStmt && d.specialStmt.has(v)) {
        const r = d.parseSpecialStmt.call(this, v);
        if (r !== undefined) return r;
      }
    }
    const e = this.parseExpr();
    if (this.d.flexSemi && e.blockLike && !this.at(';')) {
      if (this.at('}') && e.t !== 'void') this.lastStmtTail = e.c;
      return `${e.c};`;
    }
    if (!this.endStmt() && e.t !== 'void') this.lastStmtTail = e.c;
    return `${e.c};`;
  }

  parseTry() {
    this.expect('try');
    if (this.at('(')) this.skipParens();
    const body = this.parseBlock();
    let tail = '';
    while (this.atId('catch')) {
      this.advance();
      let name = null;
      if (this.eat('(')) {
        const parts = [];
        let hadColon = false;
        while (!this.at(')') && this.cur().t !== 'eof') {
          const tk = this.advance();
          if (tk.t === 'id') parts.push(tk.v);
          else if (tk.v === ':') hadColon = true;
        }
        this.expect(')');
        name = parts.length ? (hadColon ? parts[0] : parts[parts.length - 1]) : null;
      } else if (this.cur().t === 'id' && !this.at('{')) {
        name = this.advance().v;
      }
      this.pushScope();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) this.declare(name, 'any');
      const cb = this.parseBlock();
      this.popScope();
      tail += ` catch (${name && /^[A-Za-z_$][\w$]*$/.test(name) ? name : '__e'}) ${cb}`;
    }
    if (this.atId('finally')) {
      this.advance();
      tail += ` finally ${this.parseBlock()}`;
    }
    return `try ${body}${tail}`;
  }

  wouldBeTypedDecl(peekOnly) {
    const save = this.p;
    try {
      const mods = [];
      while (this.cur().t === 'id' && ['final', 'late', 'static', 'readonly', 'const', 'public', 'private', 'protected'].includes(this.cur().v)) {
        mods.push(this.advance().v);
      }
      if (this.cur().t !== 'id') return false;
      if (this.d.varKeywords && this.d.varKeywords.has(this.cur().v)) return true;
      if (!this.isTypeStart()) return false;
      this.parseType();
      return this.cur().t === 'id' && this.peek().v !== '(';
    } catch {
      return false;
    } finally {
      this.p = save;
    }
  }

  looksLikeTypedDecl() {
    const save = this.p;
    try {
      this.parseType();
      if (this.at('[') && this.peek().v === ']') {
        this.advance();
        this.advance();
      }
      return this.cur().t === 'id' && this.peek().v !== '(';
    } catch {
      return false;
    } finally {
      this.p = save;
    }
  }

  shortDeclList(index) {
    let i = index;
    for (;;) {
      if (this.toks[i].t !== 'id') return false;
      if (this.toks[i + 1].v === ':=') return true;
      if (this.toks[i + 1].v === ',') {
        i += 2;
        continue;
      }
      return false;
    }
  }

  parseTypedDeclWithMods() {
    const mods = [];
    while (this.cur().t === 'id' && ['final', 'late', 'static', 'readonly', 'const', 'public', 'private', 'protected'].includes(this.cur().v)) {
      mods.push(this.advance().v);
      if (this.d.varKeywords && this.d.varKeywords.has(this.cur().v)) return this.parseKeywordDecl(mods);
    }
    if (this.d.varKeywords && this.d.varKeywords.has(this.cur().v)) return this.parseKeywordDecl(mods);
    if (this.d.cStyleDecls) return this.parseCDecl(mods);
    this.fail(`dichiarazione non valida vicino a ${this.describe(this.cur())}`);
  }

  parseKeywordDecl(mods, kwTok) {
    const d = this.d;
    const t = this.advance();
    const kw = t.v;
    if (d.typedVarKeywords && d.typedVarKeywords.has(kw) && this.isTypeStart() && this.looksLikeTypedDecl()) return this.parseCDecl(mods || []);
    if (d.declMods) {
      while (this.cur().t === 'id' && d.declMods.has(this.cur().v)) this.advance();
    }
    const style = d.declStyle || 'let';
    const isConst = kw === 'const' || kw === 'val' || kw === 'let' && d.letIsConst === true;
    void isConst;
    void mods;
    const decls = [];
    if (d.goTypes) {
      for (;;) {
        const names = [];
        do {
          const nt = this.advance();
          if (nt.t !== 'id') this.fail('nome della variabile atteso');
          names.push(nt.v);
        } while (this.eat(','));
        let type = 'any';
        if (!this.at('=') && !this.atStmtEnd() && !this.at(',')) type = this.parseType().kind;
        if (this.eat('=')) {
          const vals = [];
          do {
            vals.push(this.parseExpr());
          } while (this.eat(','));
          names.forEach((n, i) => {
            const v = vals[i] || vals[vals.length - 1];
            const t = type === 'any' ? (v ? v.t : 'any') : type;
            this.declare(n, t === 'void' ? 'any' : t);
            decls.push(`${n} = ${v ? v.c : 'undefined'}`);
          });
        } else {
          const fill = d.defaultFor ? d.defaultFor(type) : 'undefined';
          names.forEach((n) => {
            this.declare(n, type);
            decls.push(`${n} = ${fill}`);
          });
        }
        break;
      }
      this.endStmt();
      return `let ${decls.join(', ')};`;
    }
    if (d.patternDecls && this.at('(')) {
      this.advance();
      const names = [];
      do {
        const p = this.advance();
        if (p.t !== 'id') this.fail('nome atteso nella destrutturazione');
        names.push(p.v);
        this.declare(p.v, 'any');
      } while (this.eat(','));
      this.expect(')');
      if (this.eat(':')) this.parseType();
      this.expect('=');
      const e = this.parseExpr();
      this.endStmt();
      return `let [${names.join(', ')}] = ${e.c};`;
    }
    for (;;) {
      if (this.at('[')) {
        this.advance();
        const names = [];
        do {
          const p = this.advance();
          if (p.t !== 'id') this.fail('nome atteso nella destrutturazione');
          names.push(p.v);
          this.declare(p.v, 'any');
        } while (this.eat(','));
        this.expect(']');
        if (this.eat(':')) this.parseType();
        this.expect('=');
        const e = this.parseExpr();
        decls.push(`[${names.join(', ')}] = ${e.c}`);
        if (this.eat(',')) continue;
        break;
      }
      if (this.at('_')) {
        this.advance();
        if (this.eat(':')) this.parseType();
        this.expect('=');
        const e = this.parseExpr();
        decls.push(`_ = ${e.c}`);
        if (this.eat(',')) continue;
        break;
      }
      if (this.cur().t !== 'id') this.fail(`nome della variabile atteso ma trovato ${this.describe(this.cur())}`);
      const nameTok = this.advance();
      const name = nameTok.v;
      let type = 'any';
      let typeText = '';
      if (this.eat(':')) {
        const ty = this.parseType();
        type = ty.kind;
        typeText = ty.text;
      } else if (d.inferTypes && this.peek().v === '=') {
      }
      if (this.at('=')) {
        this.expect('=');
        let e;
        if (this.at('{') && d.braceArrays) {
          this.advance();
          const items = [];
          while (!this.at('}')) {
            items.push(this.parseAssign().c);
            if (!this.eat(',')) break;
          }
          this.expect('}');
          e = { c: `[${items.join(', ')}]`, t: 'any' };
        } else e = this.parseExpr();
        if (type === 'any' && !typeText) type = e.t === 'void' ? 'any' : e.t;
        if (d.inferArrayType && this.at('[') && this.peek().v === ']') {
          this.advance();
          this.advance();
        }
        this.declare(name, type);
        decls.push(`${name} = ${e.c}`);
        if (d.arrayTypeAfterName) {
        }
      } else {
        if (d.requireInit) this.fail(`la variabile '${name}' deve avere un valore iniziale`);
        this.declare(name, type);
        decls.push(`${name} = ${d.defaultFor ? d.defaultFor(type) : 'undefined'}`);
      }
      if (this.eat(',')) continue;
      break;
    }
    this.endStmt();
    return `let ${decls.join(', ')};`;
  }

  goAssignAhead() {
    let i = this.p;
    for (;;) {
      if (!this.toks[i] || this.toks[i].t !== 'id') return false;
      i++;
      if (this.toks[i] && this.toks[i].v === ',') {
        i++;
        continue;
      }
      break;
    }
    const op = this.toks[i];
    return !!op && op.t === 'op' && ['=', '+=', '-=', '*=', '/=', '%='].includes(op.v);
  }

  parseGoAssign() {
    const names = [];
    do {
      const nt = this.advance();
      names.push(nt.v);
    } while (this.eat(','));
    const op = this.advance().v;
    if (op !== '=') this.fail('operatore di assegnamento multiplo non supportato');
    const values = [];
    do {
      values.push(this.parseExpr());
    } while (this.eat(','));
    this.endStmt();
    const pattern = names.map((n) => (n === '_' ? '' : n)).join(', ');
    if (values.length === 1) return `[${pattern}] = __asTuple(${values[0].c});`;
    return `[${pattern}] = [${values.map((v) => v.c).join(', ')}];`;
  }

  parseShortDecl() {
    const d = this.d;
    const names = [];
    do {
      const nameTok = this.advance();
      if (nameTok.t !== 'id') this.fail('nome della variabile atteso');
      names.push(nameTok.v);
    } while (this.eat(','));
    this.expect(':=');
    const values = [];
    do {
      const e = this.parseExpr();
      values.push(e);
    } while (this.eat(','));
    if (d.goTypes && (names.length > 1 || names[0] === '_')) {
      this.endStmt();
      const cur = this.scopes[this.scopes.length - 1];
      const existing = names.some((n) => n !== '_' && cur.has(n));
      if (!existing) {
        names.forEach((n, i) => {
          if (n !== '_') this.declare(n, values.length === names.length ? (values[i].t === 'void' ? 'any' : values[i].t) : 'any');
        });
        if (values.length === 1) {
          const pattern = names.map((n) => (n === '_' ? '' : n)).join(', ');
          return `let [${pattern}] = __asTuple(${values[0].c});`;
        }
        if (values.length === names.length) {
          return `let ${names.map((n, i) => (n === '_' ? `__g${this.tmpId++}` : n) + ' = ' + values[i].c).join(', ')};`;
        }
      } else {
        const tmp = `__g${this.tmpId++}`;
        const decls = [values.length === 1 ? `${tmp} = __asTuple(${values[0].c})` : `${tmp} = [${values.map((v) => v.c).join(', ')}]`];
        const sets = [];
        names.forEach((n, i) => {
          if (n === '_') return;
          if (cur.has(n)) sets.push(`${n} = ${tmp}[${i}]`);
          else {
            cur.set(n, { type: 'any' });
            decls.push(`${n} = ${tmp}[${i}]`);
          }
        });
        return `let ${decls.join(', ')};\n${sets.join(';\n')};`;
      }
    }
    const parts = names.map((n, i) => {
      const v = values[i] || values[values.length - 1];
      const t = names.length === values.length ? (v ? v.t : 'any') : 'any';
      this.declare(n, t === 'void' ? 'any' : t);
      return `${n} = ${v ? v.c : 'undefined'}`;
    });
    this.endStmt();
    return `let ${parts.join(', ')};`;
  }

  parseCDecl(mods) {
    const d = this.d;
    const ty = d.parseDeclType ? d.parseDeclType.call(this) : this.parseType();
    const out = [];
    for (;;) {
      if (d.arrayTypeAfterName && this.at('[')) {
        this.advance();
        if (this.at(']')) this.advance();
        else {
          this.parseExpr();
          this.expect(']');
        }
        if (this.at('[')) {
          this.advance();
          this.expect(']');
        }
      }
      if (this.cur().t !== 'id') this.fail('nome della variabile atteso');
      const name = this.advance().v;
      let arrayDims = null;
      if (d.arrayTypeAfterName && this.at('[')) {
        this.advance();
        if (this.at(']')) this.advance();
        else {
          arrayDims = this.parseExpr().c;
          this.expect(']');
        }
      }
      let type = ty.kind;
      if (this.eat('=')) {
        let e;
        if (this.at('{') && d.braceArrays) {
          this.advance();
          const items = [];
          while (!this.at('}')) {
            items.push(this.parseAssign().c);
            if (!this.eat(',')) break;
          }
          this.expect('}');
          const isStruct = ty.structName && d.structTypes && d.structTypes.has(ty.structName);
          e = { c: isStruct ? `__ctor(${JSON.stringify(ty.structName)}, [${items.join(', ')}])` : `[${items.join(', ')}]`, t: 'any' };
        } else if (this.atId('new')) {
          e = this.parseNew(ty);
        } else e = this.parseAssign();
        if (type === 'any' && e.t !== 'void') type = e.t;
        this.declare(name, type);
        out.push(`${name} = ${e.c}`);
      } else if (this.at('[') && d.braceArrays && ty.kind === 'any') {
        this.advance();
        const items = [];
        while (!this.at(']')) {
          items.push(this.parseAssign().c);
          if (!this.eat(',')) break;
        }
        this.expect(']');
        this.declare(name, type);
        out.push(`${name} = [${items.join(', ')}]`);
      } else if (this.at('(') && d.cppInit) {
        this.advance();
        let init = d.defaultFor ? d.defaultFor(type) : 'undefined';
        if (!this.at(')')) init = this.parseAssign().c;
        this.expect(')');
        this.declare(name, type);
        out.push(`${name} = ${init}`);
      } else if (ty.structName && d.structTypes && d.structTypes.has(ty.structName)) {
        this.declare(name, type);
        out.push(`${name} = __ctor(${JSON.stringify(ty.structName)}, [])`);
      } else {
        if (d.requireInit && !d.allowUninitialized) this.fail(`la variabile '${name}' deve avere un valore iniziale`);
        this.declare(name, type);
        const fill = d.defaultFor ? d.defaultFor(type) : 'undefined';
        if (arrayDims) out.push(`${name} = ${fill === "''" ? "''" : `new Array(${arrayDims}).fill(${fill})`}`);
        else out.push(`${name} = ${fill}`);
      }
      if (this.eat(',')) continue;
      break;
    }
    this.endStmt();
    return `let ${out.join(', ')};`;
  }

  parseNew(declType) {
    this.expect('new');
    const ty = this.parseType();
    let text = ty.text;
    if (this.at('[')) {
      this.advance();
      const empty = this.at(']');
      const size = empty ? null : this.parseExpr();
      this.expect(']');
      while (this.at('[')) {
        this.advance();
        this.expect(']');
      }
      if (empty && this.at('{') && this.d.braceArrays) {
        this.advance();
        const items = [];
        while (!this.at('}')) {
          items.push(this.parseAssign().c);
          if (!this.eat(',')) break;
        }
        this.expect('}');
        return { c: `[${items.join(', ')}]`, t: 'any' };
      }
      const fill = this.d.defaultFor ? this.d.defaultFor(declType && declType.kind !== 'any' ? declType.kind : 'any') : '0';
      return { c: `new Array(${size ? size.c : '0'}).fill(${fill})`, t: 'any' };
    }
    this.expect('(');
    const args = [];
    while (!this.at(')')) {
      args.push(this.parseExpr().c);
      if (!this.eat(',')) break;
    }
    this.expect(')');
    const mapped = this.d.newMap ? this.d.newMap[text] : null;
    if (mapped) return { c: mapped(args), t: 'any' };
    if (this.d.newExpr) return { c: `__ctor(${JSON.stringify(text)}, [${args.join(', ')}])`, t: 'any' };
    return { c: `new ${text}(${args.join(', ')})`, t: 'any' };
  }

  parseReturn() {
    this.expect('return');
    if (this.atStmtEnd()) {
      this.endStmt();
      return 'return;';
    }
    const e = this.parseExpr();
    if (this.d.goTypes && this.at(',')) {
      const parts = [e.c];
      while (this.eat(',')) parts.push(this.parseExpr().c);
      this.endStmt();
      return `return [${parts.join(', ')}];`;
    }
    this.endStmt();
    if (this.d.returnAsExpr) return `return ${e.c};`;
    return `return ${e.t === 'void' ? 'undefined' : e.c};`;
  }

  parseValueExpr() {
    const prev = this.noTrailingLambda;
    this.noTrailingLambda = true;
    try {
      return this.parseExpr();
    } finally {
      this.noTrailingLambda = prev;
    }
  }

  parseCond() {
    if (this.eat('(')) {
      this.parenDepth++;
      const e = this.parseValueExpr();
      this.parenDepth--;
      this.expect(')');
      return e;
    }
    return this.parseValueExpr();
  }

  parseIf() {
    this.expect('if');
    if (this.d.ifLet && this.atId('let')) {
      this.advance();
      let bind = null;
      let wrap = '';
      let unwrap = '';
      if ((this.atId('Some') || this.atId('Ok') || this.atId('Err')) && this.peek().v === '(') {
        wrap = this.advance().v;
        this.expect('(');
        if (this.atId('_')) this.advance();
        else bind = this.advance().v;
        this.expect(')');
      } else {
        bind = this.advance().v;
      }
      this.expect('=');
      const e = this.parseValueExpr();
      const tmp = `__t${this.tmpId++}`;
      const thenCode = (() => {
        this.pushScope();
        if (bind) this.declare(bind, e.t);
        const code = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
        this.popScope();
        return code;
      })();
      let elseCode = '';
      if (this.eat('else')) {
        if (this.atId('if')) elseCode = ` else ${this.parseIf()}`;
        else elseCode = ` else ${this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`}`;
      }
      let test;
      if (wrap === 'Some') {
        test = `${tmp} !== null && ${tmp} !== undefined && ${tmp}.__some === true`;
        unwrap = `${tmp}.v`;
      } else if (wrap === 'Ok') {
        test = `${tmp} !== null && ${tmp} !== undefined && ${tmp}.__ok === true`;
        unwrap = `${tmp}.v`;
      } else if (wrap === 'Err') {
        test = `${tmp} !== null && ${tmp} !== undefined && ${tmp}.__err === true`;
        unwrap = `${tmp}.e`;
      } else {
        test = `${tmp} !== null && ${tmp} !== undefined`;
        unwrap = tmp;
      }
      const bindCode = bind ? ` const ${bind} = ${unwrap};` : '';
      return `{ const ${tmp} = ${e.c}; if (${test}) {${bindCode} ${thenCode.slice(1, -1)} }${elseCode} }`;
    }
    let initCode = '';
    let hasInit = false;
    if (this.d.goTypes) {
      let depth = 0;
      for (let i = this.p; i < this.toks.length; i++) {
        const tk = this.toks[i];
        if (tk.t === 'eof') break;
        if (tk.v === '(' || tk.v === '[') depth++;
        else if (tk.v === ')' || tk.v === ']') depth--;
        else if (tk.v === '{' && depth === 0) break;
        else if (depth === 0 && (tk.v === ':=' || tk.v === ';')) {
          hasInit = true;
          break;
        }
      }
      if (hasInit) {
        this.pushScope();
        if (this.cur().t === 'id' && (this.peek().v === ':=' || (this.peek().v === ',' && this.shortDeclList(this.p)))) initCode = this.parseShortDecl();
        else if (this.atId('var')) initCode = this.parseKeywordDecl(null, this.cur());
        else {
          const e = this.parseExpr();
          this.eat(';');
          initCode = `${e.c};`;
        }
      }
    }
    const tailIf = this.d.tailExpr && this.blockTail;
    const cond = this.parseCond();
    const prevTT = this.tailTarget;
    if (tailIf) this.tailTarget = true;
    const thenCode = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
    let result = `if (__truthy(${cond.c})) ${thenCode}`;
    if (this.eat('else')) {
      if (this.atId('if')) result += ` else ${this.parseIf()}`;
      else result += ` else ${this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`}`;
    }
    this.tailTarget = prevTT;
    if (hasInit) {
      this.popScope();
      return `{\n${initCode}\n${result}\n}`;
    }
    return result;
  }

  parseWhile() {
    this.expect('while');
    if (this.d.ifLet && this.atId('let')) {
      this.advance();
      let bind = null;
      let wrap = '';
      if ((this.atId('Some') || this.atId('Ok') || this.atId('Err')) && this.peek().v === '(') {
        wrap = this.advance().v;
        this.expect('(');
        if (this.atId('_')) this.advance();
        else bind = this.advance().v;
        this.expect(')');
      } else bind = this.advance().v;
      this.expect('=');
      const e = this.parseExpr();
      const tmp = `__t${this.tmpId++}`;
      let test;
      let unwrapExpr;
      if (wrap === 'Some') {
        test = `${tmp} !== null && ${tmp} !== undefined && ${tmp}.__some === true`;
        unwrapExpr = `${tmp}.v`;
      } else if (wrap === 'Ok') {
        test = `${tmp} !== null && ${tmp} !== undefined && ${tmp}.__ok === true`;
        unwrapExpr = `${tmp}.v`;
      } else if (wrap === 'Err') {
        test = `${tmp} !== null && ${tmp} !== undefined && ${tmp}.__err === true`;
        unwrapExpr = `${tmp}.e`;
      } else {
        test = `${tmp} !== null && ${tmp} !== undefined`;
        unwrapExpr = tmp;
      }
      this.pushScope();
      if (bind) this.declare(bind, e.t);
      const prevLoop = this.loopDepth;
      this.loopDepth++;
      const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
      this.loopDepth = prevLoop;
      this.popScope();
      const bindCode = bind ? ` const ${bind} = ${unwrapExpr};` : '';
      return `while (true) { const ${tmp} = ${e.c}; if (!(${test})) break;${bindCode} ${body.slice(1, -1)} }`;
    }
    const cond = this.parseCond();
    const prevLoop = this.loopDepth;
    this.loopDepth++;
    const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
    this.loopDepth = prevLoop;
    return `while (__truthy(${cond.c})) ${body}`;
  }

  parseRustLoop() {
    this.expect('loop');
    const prevLoop = this.loopDepth;
    this.loopDepth++;
    const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
    this.loopDepth = prevLoop;
    return `while (true) ${body}`;
  }

  parseDoWhile() {
    this.expect('do');
    const prevLoop = this.loopDepth;
    this.loopDepth++;
    const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
    this.loopDepth = prevLoop;
    this.expect('while');
    const cond = this.parseCond();
    this.eat(';');
    return `do ${body} while (__truthy(${cond.c}));`;
  }

  parseGoFor() {
    this.expect('for');
    if (this.at('{')) {
      const prevLoop = this.loopDepth;
      this.loopDepth++;
      const body = this.parseBlock();
      this.loopDepth = prevLoop;
      return `while (true) ${body}`;
    }
    let depth = 0;
    let hasSemi = false;
    let hasRange = false;
    for (let i = this.p; i < this.toks.length; i++) {
      const tk = this.toks[i];
      if (tk.t === 'eof') break;
      if (tk.v === '(' || tk.v === '[' || tk.v === '{') {
        if (tk.v === '{' && depth === 0) break;
        depth++;
      } else if (tk.v === ')' || tk.v === ']' || tk.v === '}') depth--;
      else if (depth === 0) {
        if (tk.v === ';') hasSemi = true;
        if (tk.t === 'id' && tk.v === 'range') hasRange = true;
      }
    }
    if (hasRange && !hasSemi) return this.finishForEach(false);
    if (!hasSemi) {
      const cond = this.parseExpr();
      const prevLoop = this.loopDepth;
      this.loopDepth++;
      const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
      this.loopDepth = prevLoop;
      return `while (__truthy(${cond.c})) ${body}`;
    }
    this.pushScope();
    let init = '';
    if (!this.at(';')) {
      if (this.cur().t === 'id' && (this.peek().v === ':=' || (this.peek().v === ',' && this.shortDeclList(this.p)))) init = this.parseShortDecl();
      else if (this.atId('var')) init = this.parseKeywordDecl(null, this.cur());
      else {
        const e = this.parseExpr();
        this.expect(';');
        init = `${e.c};`;
      }
    } else this.advance();
    if (init && !init.endsWith(';')) init += ';';
    let cond = '';
    if (!this.at(';')) cond = this.parseExpr().c;
    this.expect(';');
    let step = '';
    if (!this.at('{')) step = this.parseExpr().c;
    const prevLoop = this.loopDepth;
    this.loopDepth++;
    const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
    this.loopDepth = prevLoop;
    this.popScope();
    const initPart = init.replace(/^let\s+/, '').replace(/;$/, '');
    return `for (let ${initPart}; __truthy(${cond || 'true'}); ${step}) ${body}`;
  }

  parseFor() {
    const d = this.d;
    if (d.goFor && this.atId('for')) return this.parseGoFor();
    if (d.zigFor && this.atId('for') && this.peek().v === '(') {
      const saveZ = this.p;
      this.advance();
      this.advance();
      const closeZ = this.findClose(this.p - 1);
      const afterZ = this.toks[closeZ + 1];
      if (afterZ && afterZ.v === '|') {
        this.parenDepth++;
        const iter = this.parseValueExpr();
        this.parenDepth--;
        this.expect(')');
        this.expect('|');
        const names = [];
        while (!this.at('|')) {
          const nm = this.advance();
          if (nm.t !== 'id') this.fail('nome del ciclo atteso');
          names.push(nm.v);
          if (!this.eat(',')) break;
        }
        this.expect('|');
        this.pushScope();
        for (const n of names) this.declare(n, 'any');
        const prevLoop = this.loopDepth;
        this.loopDepth++;
        const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
        this.loopDepth = prevLoop;
        this.popScope();
        const target = names.length === 1 ? names[0] : `[${names.join(', ')}]`;
        return `for (const ${target} of __iter(${iter.c})) ${body}`;
      }
      this.p = saveZ;
    }
    const kw = this.advance().v;
    const isForeach = kw === 'foreach';
    if (this.at('(')) {
      const close = this.findClose(this.p);
      const after = this.toks[close + 1] || { t: 'eof' };
      const inAfter = after.t === 'id' && (after.v === d.forInKeyword || after.v === 'in' || after.v === 'range');
      let colonIn = false;
      if (d.forInKeyword === ':') {
        let depth = 0;
        for (let i = this.p + 1; i < close; i++) {
          const tk = this.toks[i];
          if (tk.v === '(' || tk.v === '[' || tk.v === '{') depth++;
          else if (tk.v === ')' || tk.v === ']' || tk.v === '}') depth--;
          else if (depth === 0 && tk.v === ':') {
            colonIn = true;
            break;
          }
        }
      }
      let inInside = false;
      if (d.forInInside && d.forInKeyword && close > this.p) {
        let d2 = 0;
        let semi = false;
        for (let i = this.p + 1; i < close; i++) {
          const tk = this.toks[i];
          if (tk.v === '(' || tk.v === '[' || tk.v === '{') d2++;
          else if (tk.v === ')' || tk.v === ']' || tk.v === '}') d2--;
          else if (d2 === 0) {
            if (tk.v === ';') semi = true;
            if (tk.t === 'id' && tk.v === d.forInKeyword) inInside = true;
          }
        }
        if (semi) inInside = false;
      }
      const inBefore = isForeach || colonIn || inInside || (d.forInBefore && this.toks[close - 1] && this.toks[close - 1].v === d.forInKeyword);
      if (inAfter) {
        this.advance();
        const names = [];
        for (;;) {
          if (this.at('&')) {
            this.advance();
            if (this.atId('mut')) this.advance();
          }
          if (this.at('_')) {
            this.advance();
            names.push('_');
          } else if (this.at('(')) {
            this.advance();
            const inner = [];
            do {
              if (this.at('&')) this.advance();
              const p = this.advance();
              if (p.t !== 'id') this.fail('nome atteso nella destrutturazione');
              inner.push(p.v);
            } while (this.eat(','));
            this.expect(')');
            names.push(`[${inner.join(', ')}]`);
          } else {
            const p = this.advance();
            if (p.t !== 'id') this.fail('nome della variabile atteso');
            names.push(p.v);
          }
          if (!this.eat(',')) break;
        }
        this.expect(')');
        this.expect(after.v);
        const iter = this.parseValueExpr();
        this.pushScope();
        for (const n of names) {
          if (n === '_') continue;
          if (n.startsWith('[')) for (const inner of n.slice(1, -1).split(', ')) this.declare(inner, 'any');
          else this.declare(n, 'any');
        }
        const prevLoop = this.loopDepth;
        this.loopDepth++;
        const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
        this.loopDepth = prevLoop;
        this.popScope();
        const target = names.length === 1 ? names[0] : `[${names.join(', ')}]`;
        const iterCode = d.foreachIter ? d.foreachIter(iter.c) : `__iter(${iter.c})`;
        return `for (const ${target} of ${iterCode}) ${body}`;
      }
      if (inBefore) {
        this.advance();
        return this.finishForEach(true);
      }
    }
    if (d.forInStyle) return this.parseForInNoParen();
    if (this.at('(')) {
      const save = this.p;
      this.advance();
      this.parenDepth++;
      if (this.atId('let') || this.atId('val') || this.atId('var') || this.atId('final') || this.isTypeStart()) {
        const names = [];
        let declCode = '';
        const kind = this.atId('var') || this.atId('let') || this.atId('val') || this.atId('final') ? this.advance().v : null;
        if (kind && (this.atId('var') || this.atId('val') || this.atId('let') || this.atId('final'))) {
          return this.parseForInParen(kind);
        }
      }
      this.p = save;
    }
    if (d.forInStyle) return this.parseForInNoParen();
    if (this.at('(')) {
      this.advance();
      this.parenDepth++;
      this.pushScope();
      let init = '';
      if (!this.at(';')) {
        if (this.atId('let') || this.atId('val') || this.atId('var') || this.atId('final') || (this.d.varKeywords && this.d.varKeywords.has(this.cur().v))) {
          init = this.parseForInit(false);
        } else if (this.isTypeStart() && this.looksLikeTypedDecl()) {
          init = this.parseForInit(false);
        } else {
          const e = this.parseExpr();
          init = `${e.c};`;
        }
      }
      if (init && !init.endsWith(';')) init += ';';
      if (!init.endsWith(';')) this.expect(';');
      let cond = '';
      if (!this.at(';')) cond = this.parseExpr().c;
      this.expect(';');
      let step = '';
      if (!this.at(')')) {
        const e = this.parseExpr();
        step = e.c;
      }
      this.parenDepth--;
      this.expect(')');
      const prevLoop = this.loopDepth;
      this.loopDepth++;
      const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
      this.loopDepth = prevLoop;
      this.popScope();
      const initPart = init.replace(/^let\s+/, '').replace(/;$/, '');
      return `for (let ${initPart}; __truthy(${cond || 'true'}); ${step}) ${body}`;
    }
    return this.parseForInNoParen();
  }

  parseForInit(endStmt) {
    const t = this.cur().v;
    const mods = [];
    if (['final', 'var', 'val', 'let'].includes(t)) {
      this.advance();
      if (this.atId('var') || this.atId('val') || this.atId('let')) this.advance();
      if (this.at('[') || this.at('(')) {
        if (this.at('[')) this.advance();
        else this.advance();
        const names = [];
        do {
          const p = this.advance();
          if (p.t !== 'id') this.fail('nome atteso');
          names.push(p.v);
          this.declare(p.v, 'any');
        } while (this.eat(','));
        this.expect(this.toks[this.p - 1].v === ']' ? '=' : ')');
        this.expect('=');
        const e = this.parseExpr();
        if (endStmt) this.endStmt();
        return `let [${names.join(', ')}] = ${e.c};`;
      }
      if (this.cur().t === 'id' && this.peek().v !== ':' && this.peek().v !== '=' && this.peek().v !== ',' && this.peek().v !== ';' && this.isTypeStart()) {
        return this.parseCDecl(mods);
      }
      const name = this.advance();
      if (name.t !== 'id') this.fail('nome della variabile atteso');
      let type = 'any';
      if (this.eat(':')) type = this.parseType().kind;
      let val = 'undefined';
      if (this.eat('=')) {
        const e = this.parseExpr();
        val = e.c;
        if (type === 'any') type = e.t;
      }
      this.declare(name.v, type);
      if (endStmt) this.endStmt();
      return `let ${name.v} = ${val};`;
    }
    if (this.d.cStyleDecls && this.isTypeStart()) return this.parseCDecl(mods);
    if (this.d.shortDecl && this.peek().v === ':=') return this.parseShortDecl();
    const e = this.parseExpr();
    if (endStmt) this.endStmt();
    return `${e.c};`;
  }

  parseForInParen(kind) {
    void kind;
    this.parenDepth--;
    this.expect('(');
    return this.finishForEach(true);
  }

  parseForInNoParen() {
    return this.finishForEach(false);
  }

  finishForEach(paren) {
    const d = this.d;
    const hasParen = paren || this.eat('(');
    if (hasParen) this.parenDepth++;
    const names = [];
    if (!d.goRange) {
      if (!d.forInStyle && (d.explicitArrayTypes || d.cStyleDecls || d.goTypes)) {
        const saveTy = this.p;
        try {
          if (d.varKeywords && d.varKeywords.has(this.cur().v)) this.advance();
          else this.parseType();
          if (this.cur().t !== 'id') this.p = saveTy;
        } catch {
          this.p = saveTy;
        }
      }
      for (;;) {
        if (this.at('&')) {
          this.advance();
          if (this.atId('mut')) this.advance();
        }
        if (this.at('(')) {
          this.advance();
          const inner = [];
          do {
            if (this.at('&')) this.advance();
            const p = this.advance();
            if (p.t !== 'id') this.fail('nome atteso');
            inner.push(p.v);
          } while (this.eat(','));
          this.expect(')');
          names.push(`[${inner.join(', ')}]`);
          break;
        }
        const p = this.advance();
        if (p.t !== 'id') this.fail('nome della variabile atteso');
        if (d.swiftFunc && this.cur().t === 'id' && this.peek().v === 'in') {
          this.advance();
        }
        if (d.zigFor && this.at('|')) {
          names.push(p.v);
          break;
        }
        names.push(p.v);
        if (this.eat(',')) {
          if (d.goRange && this.atId('_')) {
            this.advance();
            names.pop();
            names.push('_');
          }
          continue;
        }
        break;
      }
    } else {
      const first = this.advance();
      names.push(first.v);
      if (this.eat(',')) names.push(this.advance().v);
    }
    if (d.goRange) {
      this.eat(':=');
      this.eat('=');
      this.expect('range');
    } else if (d.forInKeyword === 'in') this.expect('in');
    else if (d.forInKeyword === ':') this.expect(':');
    else if (d.forInKeyword === '<-') this.expect('<-');
    else if (d.forInKeyword === 'range') {
      this.expect('range');
    } else this.expect('in');
    if (d.zigFor && this.at('|')) {
      this.advance();
      this.expect('|');
    }
    const iter = this.parseValueExpr();
    if (hasParen) {
      this.expect(')');
      this.parenDepth--;
    }
    this.pushScope();
    for (const n of names) {
      if (n === '_') continue;
      if (n.startsWith('[')) {
        for (const inner of n.slice(1, -1).split(', ')) this.declare(inner, 'any');
      } else this.declare(n, 'any');
    }
    const prevLoop = this.loopDepth;
    this.loopDepth++;
    const body = this.at('{') ? this.parseBlock() : `{\n${this.parseStatement()}\n}`;
    this.loopDepth = prevLoop;
    this.popScope();
    const target = names.length === 1 ? names[0] : `[${names.join(', ')}]`;
    if (d.goRange) {
      if (names.length === 1) return `for (const ${names[0]} of __go_keys(${iter.c})) ${body}`;
      return `for (const ${target} of __go_range(${iter.c})) ${body}`;
    }
    const iterCode = d.foreachIter ? d.foreachIter(iter.c) : `__iter(${iter.c})`;
    return `for (const ${target} of ${iterCode}) ${body}`;
  }

  parseSwitch() {
    this.expect('switch');
    const hasParen = this.eat('(');
    let disc;
    if (this.d.coverlessSwitch && (this.at('{') || (hasParen && this.peek().v === ')'))) disc = { c: 'true', t: 'bool' };
    else disc = this.parseExpr();
    if (hasParen) this.expect(')');
    this.expect('{');
    const prevLoop = this.loopDepth;
    this.loopDepth++;
    const cases = [];
    while (!this.at('}')) {
      if (this.cur().t === 'eof') this.fail("attesa '}'");
      if (this.eatId('case')) {
        const val = this.parseAssign();
        this.expect(':');
        const stmts = [];
        while (!this.at('}') && !this.atId('case') && !this.atId('default')) {
          const st = this.parseStatement();
          if (st) stmts.push(st);
        }
        cases.push({ val, stmts });
      } else if (this.eatId('default')) {
        this.expect(':');
        const stmts = [];
        while (!this.at('}') && !this.atId('case') && !this.atId('default')) {
          const st = this.parseStatement();
          if (st) stmts.push(st);
        }
        cases.push({ val: null, stmts });
      } else {
        this.fail('atteso case o default');
      }
    }
    this.expect('}');
    this.loopDepth = prevLoop;
    if (this.d.noFallthrough) {
      const parts = cases
        .map((c) => {
          const stmts = c.stmts.slice();
          const last = [...stmts].reverse().map((s) => s.trim()).find((s) => s) || '';
          if (this.d.implicitBreak && !/^(break|return|continue|throw)\b/.test(last) && !/fallthrough/.test(last)) {
            stmts.push(this.d.implicitBreak);
          }
          return c.val === null ? `default: ${stmts.join('\n')}` : `case ${c.val.c}: ${stmts.join('\n')}`;
        })
        .join('\n');
      return `switch (${disc.c}) {\n${parts}\n}`;
    }
    const tmp = `__sw${this.tmpId++}`;
    const parts = cases
      .map((c) => (c.val === null ? `default: ${c.stmts.join('\n')}` : `case ${c.val.c}: ${c.stmts.join('\n')}`))
      .join('\n');
    void tmp;
    return `switch (${disc.c}) {\n${parts}\n}`;
  }

  parseExpr() {
    return this.parseAssign();
  }

  parseAssign() {
    const d = this.d;
    if (d.rustClosures && (this.at('|') || this.at('||'))) return this.parseRustClosure(false);
    if (d.rustClosures && this.atId('move')) {
      this.advance();
      return this.parseRustClosure(false);
    }
    const left = this.parseTernary();
    const t = this.cur();
    const assignOps = ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '**='];
    if (d.concatAssign && t.v === '.=') {
      this.advance();
      const r = this.parseAssign();
      return { c: `(${left.c} = __concat(${left.c}, ${r.c}))`, t: 'str' };
    }
    if (t.t === 'op' && assignOps.includes(t.v)) {
      if (t.v === '=' && left.t === 'void') this.fail('assegnamento non valido');
      this.advance();
      const right = this.parseAssign();
      if (left.refOf) {
        if (t.v === '=') return { c: `${left.refOf}.set(${right.c})`, t: right.t };
        const bin = combineBinaryCode(t.v.slice(0, -1), `${left.refOf}.get()`, right.c);
        return { c: `${left.refOf}.set(${bin})`, t: 'any' };
      }
      if (left.indexed && (this.d.indexSet || (left.mapRef && this.d.mapSet))) {
        const { obj, idx } = left.indexed;
        if (left.mapRef && this.d.mapGet && this.d.mapSet) {
          if (t.v === '=') return { c: this.d.mapSet(obj, idx, right.c), t: right.t };
          const binM = combineBinaryCode(t.v.slice(0, -1), this.d.mapGet(obj, idx), right.c);
          return { c: this.d.mapSet(obj, idx, binM), t: 'any' };
        }
        if (t.v === '=') return { c: this.d.indexSet(obj, idx, right.c), t: right.t };
        const bin = combineBinaryCode(t.v.slice(0, -1), this.d.indexGet(obj, idx), right.c);
        return { c: this.d.indexSet(obj, idx, bin), t: 'any' };
      }
      if (left.kind === 'prop' && t.v === '=') {
      }
      if (t.v === '/=' && left.t === 'int' && right.t === 'int' && d.intDivision) {
        return { c: `(${left.c} = __idiv(${left.c}, ${right.c}))`, t: 'int' };
      }
      if (d.assignmentIsExpr === false) {
        return { c: `${left.c} ${t.v} ${right.c}`, t: unifyType(left.t, right.t), stmt: true };
      }
      return { c: `${left.c} ${t.v} ${right.c}`, t: left.t === 'any' ? right.t : left.t };
    }
    return left;
  }

  parseRustClosure(alreadyOpen) {
    const params = [];
    if (this.at('||')) this.advance();
    else if (this.at('|')) {
      this.advance();
      while (!this.at('|')) {
        if (this.atId('mut')) this.advance();
        const p = this.advance();
        if (p.t !== 'id') this.fail('parametro della closure atteso');
        if (this.eat(':')) this.parseType();
        params.push(p.v);
        if (!this.eat(',')) break;
      }
      this.expect('|');
    }
    void alreadyOpen;
    let ret = null;
    if (this.eat('->')) ret = this.parseType().kind;
    this.pushScope();
    for (const p of params) this.declare(p, 'any');
    let body;
    const prevTT = this.tailTarget;
    this.tailTarget = true;
    if (this.at('{')) body = this.parseBlock();
    else {
      const e = this.parseExpr();
      body = `{ return ${e.c}; }`;
    }
    this.tailTarget = prevTT;
    this.popScope();
    void ret;
    return { c: `((${params.join(', ')}) => ${body})`, t: 'any' };
  }

  parseTernary() {
    const cond = this.parseBinary(0);
    if (this.d.ternary !== false && this.at('?')) {
      this.advance();
      const a = this.parseAssign();
      this.expect(':');
      const b = this.parseAssign();
      return { c: `(${cond.c} ? ${a.c} : ${b.c})`, t: unifyType(a.t, b.t) };
    }
    return cond;
  }

  binaryOpInfo(tok) {
    const d = this.d;
    if (tok.t === 'id') {
      if (tok.v === 'and') return { op: '&&', prec: 3 };
      if (tok.v === 'or') return { op: '||', prec: 2 };
      if (tok.v === 'as' && d.casts) return { op: 'as', prec: 11, right: true };
      if (tok.v === 'instanceof') return { op: 'instanceof', prec: 8 };
      if (tok.v === 'in' && d.inOperator) return { op: 'in', prec: 8 };
      if (d.infixOps && Object.prototype.hasOwnProperty.call(d.infixOps, tok.v)) {
        const inf = d.infixOps[tok.v];
        return { op: 'infix', prec: inf.prec || 7, right: !!inf.right, infix: inf };
      }
      return null;
    }
    if (tok.t !== 'op') return null;
    if (d.infixOps && Object.prototype.hasOwnProperty.call(d.infixOps, tok.v)) {
      const infOp = d.infixOps[tok.v];
      return { op: 'infix', prec: infOp.prec || 7, right: !!infOp.right, infix: infOp };
    }
    let v = tok.v;
    if (v === '.' && d.concatOp === '.') v = '+';
    if (v === '<>') v = '+';
    const prec = PREC[v];
    if (prec === undefined) return null;
    return { op: v, prec, right: v === '**' || v === '??' };
  }

  parseBinary(minPrec) {
    let left = this.parseUnary();
    for (;;) {
      const tok = this.cur();
      if (tok.t === 'eof') break;
      if (this.newlineStops() && tok.nl) break;
      const info = this.binaryOpInfo(tok);
      if (!info || info.prec < minPrec) break;
      this.advance();
      if (info.op === 'as') {
        const ty = this.parseType();
        left = { c: this.castCode(left, ty.kind), t: ty.kind, raw: true };
        continue;
      }
      const nextMin = info.right ? info.prec : info.prec + 1;
      this.parenDepth += 0;
      const right = this.parseBinary(nextMin);
      if (info.infix) {
        left = info.infix.fn.call(this, left, right);
        continue;
      }
      left = this.combineBinary(info.op, left, right, tok);
    }
    return left;
  }

  castCode(left, kind) {
    if (kind === 'int') return `Math.trunc(Number(${left.c}))`;
    if (kind === 'float') return `Number(${left.c})`;
    if (kind === 'str') return `String(${left.c})`;
    if (kind === 'bool') return `Boolean(${left.c})`;
    return left.c;
  }

  combineBinary(op, a, b, tok) {
    const d = this.d;
    if (op === '+' && d.concatOp === '.' && tok && tok.v === '.') return { c: `__concat(${a.c}, ${b.c})`, t: 'str' };
    const jsOp = op === '==' || op === '!=' ? op + '=' : op === '===' || op === '!==' ? op : op;
    let code;
    let type;
    if (op === '..' || op === '..=' || op === '..<' || op === '...') {
      const incl = op === '..=' || op === '...' || (op === '..' && d.inclusiveRange);
      return { c: `__range(${a.c}, ${b.c}, ${incl ? 'true' : 'false'})`, t: 'any' };
    }
    if (op === '+' && d.stringConcatPlus !== false && (a.t === 'str' || b.t === 'str')) {
      return { c: `__concat(${a.c}, ${b.c})`, t: 'str' };
    }
    if (op === '/' && a.t === 'int' && b.t === 'int' && d.intDivision) {
      return { c: `__idiv(${a.c}, ${b.c})`, t: 'int' };
    }
    if (op === '/' && a.t === 'int' && b.t === 'int' && !d.intDivision) {
      return { c: `(${a.c} / ${b.c})`, t: 'float' };
    }
    if (op === '%' && d.modSemantics === 'euclid') {
      return { c: `__mod(${a.c}, ${b.c})`, t: 'int' };
    }
    if (op === '&&' || op === '||') {
      if (d.strictBool && (a.t !== 'bool' || b.t !== 'bool')) {
        code = `(__bool(${a.c}) ${op} __bool(${b.c}))`;
      } else code = `(${a.c} ${op} ${b.c})`;
      return { c: code, t: 'bool' };
    }
    if (['==', '!=', '===', '!==', '<', '>', '<=', '>=', '<=>'].includes(op)) {
      if (op === '<=>') return { c: `__cmp(${a.c}, ${b.c})`, t: 'int' };
      code = `(${d.looseEquals || op === '===' || op === '!==' ? op : '==='})`;
      return { c: `(${a.c} ${op === '==' || op === '===' ? '===' : op === '!=' || op === '!==' ? '!==' : op} ${b.c})`, t: 'bool' };
    }
    if (op === '<<' || op === '>>' || op === '>>>') {
      type = unifyType(a.t, b.t);
      if (type === 'any') type = 'int';
      return { c: `(${a.c} ${op} ${b.c})`, t: type };
    }
    type = unifyType(a.t, b.t);
    if (op === '**') type = 'float';
    return { c: `(${a.c} ${jsOp} ${b.c})`, t: type };
  }

  parseUnary() {
    const d = this.d;
    const t = this.cur();
    if (t.t === 'op') {
      if (t.v === '!' || t.v === '-' || t.v === '+' || t.v === '~') {
        this.advance();
        const inner = this.parseUnary();
        if (t.v === '!' && d.negationIsNot) return { c: `(!__truthy(${inner.c}))`, t: 'bool' };
        if (t.v === '!') return { c: `(!__truthy(${inner.c}))`, t: 'bool' };
        return { c: `(${t.v}${inner.c})`, t: t.v === '-' || t.v === '+' ? inner.t : 'int' };
      }
      if (t.v === '++' || t.v === '--') {
        this.advance();
        const inner = this.parseUnary();
        return { c: `(${t.v}${inner.c})`, t: 'int' };
      }
      if (d.refObjs && t.v === '&') {
        this.advance();
        const inner = this.parseUnary();
        return { c: `__ref(() => (${inner.c}), (__v) => { ${inner.c} = __v; })`, t: 'ptr', addrOf: inner.c };
      }
      if (d.refObjs && t.v === '*') {
        this.advance();
        const inner = this.parseUnary();
        return { c: `${inner.c}.get()`, t: 'any', refOf: inner.c };
      }
      if (t.v === '&' || t.v === '*' || t.v === '&&') {
        if (d.refs === 'strip') {
          this.advance();
          if (t.v === '&' && this.atId('mut')) this.advance();
          if (t.v === '&&' && this.atId('mut')) this.advance();
          const inner = this.parseUnary();
          if (t.v === '&' && d.addrOf) return { c: inner.c, t: inner.t, addrOf: inner.c };
          return { c: inner.c, t: inner.t };
        }
      }
    }
    if (t.t === 'id') {
      if (t.v === 'not' && d.wordNot) {
        this.advance();
        const inner = this.parseUnary();
        return { c: `(!__truthy(${inner.c}))`, t: 'bool' };
      }
      if (t.v === 'move' && d.rustClosures) {
        this.advance();
        return this.parseUnary();
      }
      if (t.v === 'await') {
        this.advance();
        return this.parseUnary();
      }
      if ((t.v === 'sizeof' || t.v === 'alignof') && d.cLike) {
        if (!d.sizeof) this.fail(`'${t.v}' non è supportato nella sandbox`);
        this.advance();
        if (this.eat('(')) {
          let kind = 'any';
          if (this.isTypeStart()) kind = this.parseType().kind;
          else {
            const e = this.parseExpr();
            kind = e.t;
          }
          this.expect(')');
          return { c: d.sizeof(kind), t: 'int' };
        }
        const e2 = this.parseUnary();
        return { c: d.sizeof(e2.t), t: 'int' };
      }
    }
    if (d.javaLambdas && t.t === 'id' && (this.peek().v === '->' || (d.arrowLambda && this.peek().v === d.arrowLambda))) {
      this.advance();
      this.advance();
      const body = this.at('{') ? this.parseLambdaBlock() : `{ return ${this.parseAssign().c}; }`;
      return { c: `((${t.v}) => ${body})`, t: 'any' };
    }
    if (d.javaLambdas && t.v === '(') {
      const save = this.p;
      const closeIdx = this.findClose(this.p);
      const after = this.toks[closeIdx + 1];
      if (after && (after.v === '->' || (d.arrowLambda && after.v === d.arrowLambda))) {
        this.advance();
        const params = [];
        while (!this.at(')')) {
          if (this.cur().t === 'id' && d.varKeywords && d.varKeywords.has(this.cur().v)) this.advance();
          const first = this.advance();
          let pname = first.v;
          if (this.cur().t === 'id') pname = this.advance().v;
          params.push(pname);
          if (!this.eat(',')) break;
        }
        this.expect(')');
        this.expect(after.v);
        this.pushScope();
        for (const p of params) this.declare(p, 'any');
        const body = this.at('{') ? this.parseLambdaBlock() : `{ return ${this.parseAssign().c}; }`;
        this.popScope();
        return { c: `((${params.join(', ')}) => ${body})`, t: 'any' };
      }
      this.p = save;
    }
    if (d.swiftClosures && t.v === '{') {
      return this.parseSwiftClosure();
    }
    return this.parsePostfix();
  }

  parseLambdaBlock() {
    this.expect('{');
    this.pushScope();
    const out = [];
    while (!this.at('}')) {
      if (this.cur().t === 'eof') this.fail("attesa '}'");
      const st = this.parseStatement();
      if (st) out.push(st);
    }
    this.expect('}');
    this.popScope();
    return `{\n${out.join('\n')}\n}`;
  }

  parseSwiftClosure() {
    this.expect('{');
    this.pushScope();
    const params = [];
    const save = this.p;
    let hasIn = false;
    let depth = 0;
    for (let i = this.p; i < this.toks.length; i++) {
      const tk = this.toks[i];
      if (depth === 0 && tk.t === 'id' && tk.v === 'in') {
        hasIn = true;
        break;
      }
      if (tk.v === '{' || tk.v === '(' || tk.v === '[') depth++;
      else if (tk.v === '}' || tk.v === ')' || tk.v === ']') {
        if (depth === 0) break;
        depth--;
      }
      if (depth === 0 && (tk.v === ';' || tk.v === '}')) break;
      if (depth > 1) break;
    }
    if (hasIn) {
      let header = '';
      while (!this.atId('in')) {
        const tk = this.advance();
        if (tk.v !== '(' && tk.v !== ')' && tk.v !== '->' && tk.t !== 'str') header += ` ${tk.v}`;
      }
      this.advance();
      for (const raw of header.split(',')) {
        const part = raw.trim().replace(/\s+/g, ' ');
        if (!part) continue;
        const nm = part.replace(/^_ /, '').split(/[: ]/)[0];
        if (/^[A-Za-z_$][\w$]*$/.test(nm)) {
          params.push(nm);
          if (part.includes(':')) {
            const tyName = part.split(':')[1].trim().split(' ')[0];
            this.declare(nm, baseKind(tyName || ''));
          } else this.declare(nm, 'any');
        }
      }
      void save;
    } else {
      let maxArg = -1;
      let depth = 0;
      for (let i = this.p; i < this.toks.length; i++) {
        const tk = this.toks[i];
        if (tk.t === 'eof') break;
        if (tk.v === '{' || tk.v === '(' || tk.v === '[') depth++;
        else if (tk.v === '}' || tk.v === ')' || tk.v === ']') {
          if (depth === 0) break;
          depth--;
        }
        if (tk.t === 'id' && /^\$\d+$/.test(tk.v)) maxArg = Math.max(maxArg, Number(tk.v.slice(1)));
        if (tk.t === 'str' && tk.text) {
          const re = /\$(\d+)/g;
          let m;
          while ((m = re.exec(tk.text))) maxArg = Math.max(maxArg, Number(m[1]));
        }
      }
      for (let k = 0; k <= maxArg; k++) {
        params.push(`$${k}`);
        this.declare(`$${k}`, 'any');
      }
    }
    const out = [];
    while (!this.at('}')) {
      if (this.cur().t === 'eof') this.fail("attesa '}'");
      const st = this.cur().t === 'id' && this.cur().v === 'return' ? this.parseReturn() : this.parseStatement();
      if (st) out.push(st);
      if (this.d.swiftImplicitReturn && this.at('}') && out.length > 0) {
        const last = out[out.length - 1];
        if (!/^(let|if|for|while|return|switch)/.test(last)) out[out.length - 1] = `return ${last.replace(/;$/, '')};`;
      }
    }
    this.expect('}');
    this.popScope();
    return { c: `((${params.join(', ')}) => {\n${out.join('\n')}\n})`, t: 'any' };
  }

  parsePostfix() {
    let base = this.parsePrimary();
    const d = this.d;
    for (;;) {
      const t = this.cur();
      if (this.newlineStops() && t.nl && (t.v === '(' || t.v === '[' || t.v === '.' || t.v === '-' || t.v === '+' || t.v === '{' || t.v === '?')) break;
      if (t.t === 'op' && t.v === '{' && d.structLiterals && base.kind === 'type' && !base.staticName) {
        this.advance();
        if (this.at('}')) {
          this.advance();
          base = { c: `__ctor(${JSON.stringify(base.typeName)}, [])`, t: base.typeName };
          continue;
        }
        const keyed = this.cur().t === 'id' && this.peek().v === ':';
        if (d.structLiterals === 'go' && !keyed) {
          const items = [];
          while (!this.at('}')) {
            items.push(this.parseExpr());
            if (!this.eat(',')) break;
          }
          this.expect('}');
          base = { c: `__ctor(${JSON.stringify(base.typeName)}, [${items.map((a) => a.c).join(', ')}])`, t: base.typeName };
          continue;
        }
        const fields = [];
        while (!this.at('}')) {
          if (this.cur().t !== 'id') this.fail('nome del campo atteso');
          const fname = this.advance().v;
          if (this.eat(':')) {
            const val = this.parseExpr();
            fields.push(`${JSON.stringify(fname)}: ${val.c}`);
          } else {
            fields.push(`${JSON.stringify(fname)}: ${fname}`);
          }
          if (!this.eat(',')) break;
        }
        this.expect('}');
        base = { c: `__mk(${JSON.stringify(base.typeName)}, {${fields.join(', ')}})`, t: base.typeName };
        continue;
      }
      if (t.t === 'op' && t.v === '::' && base.kind === 'type') {
        this.advance();
        if (d.generics !== false && this.eat('<')) this.skipBalanced('<', '>');
        const member = this.advance();
        if (member.t !== 'id') this.fail('nome del membro atteso dopo ::');
        base = { kind: 'type', typeName: base.typeName, staticName: member.v, c: `__types.${base.typeName}.${member.v}`, t: 'any' };
        continue;
      }
      if (t.t === 'op' && t.v === '(') {
        const args = this.parseArgs();
        if (d.trailingLambda && !this.noTrailingLambda && this.at('{') && !this.cur().nl) args.push(d.trailingLambda.call(this, base, args));
        base = this.applyCall(base, args, t);
        continue;
      }
      if (t.t === 'op' && t.v === '[') {
        this.advance();
        this.parenDepth++;
        const idx = this.parseExpr();
        if (this.at(',')) {
          this.fail('indici multipli non supportati nella sandbox');
        }
        this.parenDepth--;
        this.expect(']');
        if (d.indexGet) base = { c: d.indexGet(base.c, idx.c), t: 'any', indexed: { obj: base.c, idx: idx.c }, mapRef: base.mapRef === true };
        else if (d.mapGet && base.mapRef) base = { c: d.mapGet(base.c, idx.c), t: 'any', indexed: { obj: base.c, idx: idx.c }, mapRef: true };
        else base = { c: `${base.c}[${idx.c}]`, t: base.t === 'str' ? 'str' : 'any' };
        continue;
      }
      if (t.t === 'op' && ((t.v === '.' && !d.noDotMember) || t.v === '?.' || (t.v === '->' && d.arrowOp))) {
        if (t.v === '?.') {
          if (base.t === 'str') {
            this.advance();
            const name = this.advance().v;
            base = this.applyMethod(base, name, []);
            continue;
          }
        }
        this.advance();
        if (this.cur().t === 'num') {
          const idx = this.advance().v;
          base = { c: `${base.c}[${idx}]`, t: 'any' };
          continue;
        }
        if (this.cur().t !== 'id') this.fail('nome del campo o metodo atteso');
        const name = this.advance().v;
        let genericArgs = null;
        if (d.turbofish && this.at('::') && this.peek().v === '<') {
          this.advance();
          this.advance();
          const startIdx = this.p;
          this.skipBalanced('<', '>');
          genericArgs = this.toks.slice(startIdx, this.p - 1).map((tk) => tk.v).join('');
        }
        if (d.generics !== false && this.at('<') && this.looksLikeGenericCall()) {
          this.advance();
          const startIdx = this.p;
          this.skipBalanced('<', '>');
          genericArgs = this.toks.slice(startIdx, this.p - 1).map((tk) => tk.v).join('');
        }
        if (this.at('(')) {
          const args = this.parseArgs();
          if (d.trailingLambda && !this.noTrailingLambda && this.at('{') && !this.cur().nl) args.push(d.trailingLambda.call(this, base, args));
          base = this.applyMethod(base, name, args, t, genericArgs);
        } else if (d.trailingLambda && !this.noTrailingLambda && this.at('{') && !this.cur().nl) {
          base = this.applyMethod(base, name, [d.trailingLambda.call(this, base, [])], t, genericArgs);
        } else if (d.memberHooks && d.memberHooks[name]) {
          const r = d.memberHooks[name].call(this, base);
          if (r) base = r;
          else base = { c: `${base.c}.${name}`, t: 'any' };
        } else if (d.lenProperty && name === d.lenProperty) {
          base = { c: `__len(${base.c})`, t: 'int' };
        } else {
          const isNullish = d.optionalChaining ? '?.' : '.';
          base = { c: `${base.c}${isNullish}${name}`, t: 'any' };
        }
        continue;
      }
      if (d.notNullAssert && t.v === '!' && this.peek().v === '!') {
        this.advance();
        this.advance();
        base = { c: `__nn(${base.c})`, t: base.t, kind: base.kind, name: base.name, bare: base.bare, builtin: base.builtin };
        continue;
      }
      if (t.t === 'op' && (t.v === '++' || t.v === '--')) {
        if (this.newlineStops() && t.nl) break;
        this.advance();
        base = { c: `(${base.c}${t.v})`, t: 'int' };
        continue;
      }
      if (t.t === 'op' && t.v === '!' && d.macros && this.peek().v !== '=' && this.peek().v !== '!') {
        const next = this.peek();
        if (next.v === '(' || next.v === '[' || next.v === '{') {
          this.advance();
          const open = this.advance().v;
          let args;
          if (open === '{') {
            const src = this.sliceTokens(this.p - 1, this.findClose(this.p - 1));
            args = [{ c: JSON.stringify(src), t: 'str', rawText: src }];
            this.p = this.findClose(this.p - 1) + 1;
          } else {
            this.parenDepth++;
            const close = open === '(' ? ')' : ']';
            args = [];
            while (!this.at(close)) {
              const first = this.parseExpr();
              if (this.eat(';')) {
                const count = this.parseExpr();
                args.push({ c: `Array(${count.c}).fill(${first.c})`, t: 'any', repeat: true });
              } else args.push(first);
              if (!this.eat(',')) break;
            }
            this.parenDepth--;
            this.expect(close);
          }
          base = d.macros.call(this, base, args, t);
          continue;
        }
      }
      if (t.t === 'op' && t.v === '?' && d.rustTry) {
        this.advance();
        base = { c: `__try(${base.c})`, t: base.t };
        continue;
      }
      if (t.t === 'op' && t.v === '!' && d.nullAssertAll && !t.nl) {
        this.advance();
        base = { c: `__nn(${base.c})`, t: base.t };
        continue;
      }
      if (t.t === 'op' && (t.v === '!' || t.v === '?') && d.nullAssert && !t.nl) {
        const nx = this.peek();
        if (nx.t !== 'op' || [')', ';', ',', '.', ']', '}', ':'].includes(nx.v) || nx.t === 'eof' || nx.nl) {
          if (t.v === '!') {
            this.advance();
            base = { c: `__nn(${base.c})`, t: base.t };
            continue;
          }
          if (t.v === '?' && d.optionalChaining && (nx.v === '.' || nx.v === ';' || nx.v === ')' || nx.v === ',' || nx.t === 'eof' || nx.nl)) {
            this.advance();
            base = { c: base.c, t: base.t };
            continue;
          }
        }
      }
      break;
    }
    return base;
  }

  looksLikeGenericCall() {
    let depth = 0;
    for (let k = 0; k < 16; k++) {
      const tk = this.peek(k);
      if (tk.t === 'eof') return false;
      if (tk.v === '<') depth++;
      else if (tk.v === '>') {
        depth--;
        if (depth === 0) {
          const after = this.peek(k + 1);
          return after.v === '(' || after.v === '::' || after.v === '{' || after.v === '.' || after.v === '!';
        }
      } else if (tk.v === '>>') {
        depth -= 2;
        if (depth <= 0) return false;
      } else if (tk.v === ';' || tk.v === '{' || tk.v === '}' || tk.v === ')' || tk.t === 'str') return false;
    }
    return false;
  }

  sliceTokens(fromIdx, toIdx) {
    let out = '';
    let last = -1;
    for (let i = fromIdx; i < toIdx; i++) {
      const tk = this.toks[i];
      if (last >= 0 && tk.i > last + 1) out += ' ';
      out += tk.t === 'str' ? JSON.stringify(tk.v) : tk.v;
      last = tk.i + String(tk.v).length - 1;
    }
    return out;
  }

  parseArgs() {
    this.expect('(');
    this.parenDepth++;
    const args = [];
    while (!this.at(')')) {
      let label = null;
      if (this.d.labelArgs && this.cur().t === 'id' && this.peek().v === ':') {
        label = this.advance().v;
        this.advance();
      }
      if (this.at('{') && this.d.braceArrays) {
        this.advance();
        const items = [];
        while (!this.at('}')) {
          items.push(this.parseExpr().c);
          if (!this.eat(',')) break;
        }
        this.expect('}');
        args.push({ c: `[${items.join(', ')}]`, t: 'any' });
      } else if (this.at('*') && this.d.spreadArgs) {
        this.advance();
        const e = this.parseExpr();
        args.push({ c: `...__iter(${e.c})`, t: 'any', ...(label ? { label } : {}) });
      } else {
        const arg = this.parseExpr();
        if (label) arg.label = label;
        args.push(arg);
      }
      if (!this.eat(',')) break;
    }
    this.parenDepth--;
    this.expect(')');
    return args;
  }

  applyCall(base, args, tok) {
    const d = this.d;
    if (base.kind === 'macro') return base;
    const name = base.path || base.name;
    if (base.builtin) return base.builtin.call(this, args, base);
    if (base.kind === 'ns') return base.resolve.call(this, args);
    if (base.kind === 'type') {
      if (base.staticName && base.staticName !== 'new') {
        return { c: `__types.${base.typeName}.${base.staticName}(${args.map((a) => a.c).join(', ')})`, t: 'any' };
      }
      return { c: `__ctor(${JSON.stringify(base.typeName)}, [${args.map((a) => a.c).join(', ')}])`, t: 'any' };
    }
    if (d.builtins && name && Object.prototype.hasOwnProperty.call(d.builtins, name)) {
      const spec = d.builtins[name];
      return spec.call(this, args, base);
    }
    if (d.classScopeCalls && base.bare && this.currentType && this.currentType.className && !this.topFunctions.has(name)) {
      return { c: `__jcall(__types.${this.currentType.className}, this, ${JSON.stringify(name)}, [${args.map((a) => a.c).join(', ')}])`, t: 'any' };
    }
    if (base.kind === 'plainfn') {
      return { c: `${base.c}(${args.map((a) => a.c).join(', ')})`, t: base.t === 'void' ? 'void' : 'any' };
    }
    if (d.callHook) {
      const r = d.callHook.call(this, base, args, tok);
      if (r) return r;
    }
    void tok;
    return { c: `${base.c}(${args.map((a) => a.c).join(', ')})`, t: 'any' };
  }

  applyMethod(base, name, args, tok, genericArgs) {
    const d = this.d;
    if (base.kind === 'type' && base.typeName) {
      return { c: `__types.${base.typeName}.${name}(${args.map((a) => a.c).join(', ')})`, t: 'any' };
    }
    if (d.methods && Object.prototype.hasOwnProperty.call(d.methods, name)) {
      const spec = d.methods[name];
      const r = spec.call(this, base, args, name, genericArgs);
      if (r) return r;
    }
    if (base.builtinMethods && Object.prototype.hasOwnProperty.call(base.builtinMethods, name)) {
      return base.builtinMethods[name].call(this, args, base);
    }
    void tok;
    return { c: `${base.c}.${name}(${args.map((a) => a.c).join(', ')})`, t: 'any' };
  }

  parsePrimary() {
    const d = this.d;
    const t = this.cur();
    if (d.parseBraceLiteral && t.t === 'op' && t.v === '{') {
      const r = d.parseBraceLiteral.call(this);
      if (r) return r;
    }
    if (t.t === 'num') {
      this.advance();
      const raw = t.num.replace(/_/g, '');
      const isFloat = /[.eE]/.test(raw.replace(/^0[xXbBoO]/, '')) || /[fF]/.test(t.suffix) || /^f(32|64)$/.test(t.suffix) || /^[fF]\d*$/.test(t.suffix);
      let value = raw;
      if (/^0[xX]/.test(raw)) value = String(parseInt(raw.slice(2), 16));
      else if (/^0[bB]/.test(raw)) value = String(parseInt(raw.slice(2), 2));
      else if (/^0[oO]/.test(raw)) value = String(parseInt(raw.slice(2), 8));
      if (isFloat && !/[.eE]/.test(value.replace(/^0[xX]/, ''))) {
        if (/[fF]/.test(t.suffix) && !/^f(32|64)$/.test(t.suffix)) value += '';
      }
      return { c: value, t: isFloat ? 'float' : 'int', literal: true };
    }
    if (t.t === 'str' || t.t === 'char') {
      this.advance();
      if (d.interp) {
        const r = d.interp.call(this, t);
        if (r) return r;
      }
      return { c: JSON.stringify(t.v), t: 'str', strLit: true, value: t.v };
    }
    if (t.t === 'op' && t.v === '(') {
      if (d.cCasts) {
        const saveCast = this.p;
        let castKind = null;
        this.advance();
        try {
          if (this.isTypeStart() || (this.cur().t === 'id' && d.knownTypes && d.knownTypes.has(this.cur().v))) {
            const ty = this.parseType();
            const nx = this.peek();
            if (this.at(')') && nx.t !== 'eof' && (nx.t !== 'op' || ['(', '-', '+', '!', '~', '*', '&'].includes(nx.v))) {
              this.advance();
              castKind = ty.kind;
            }
          }
        } catch {
          castKind = null;
        }
        if (castKind) {
          const inner = this.parseUnary();
          return { c: this.castCode(inner, castKind), t: castKind, raw: true };
        }
        this.p = saveCast;
      }
      this.advance();
      this.parenDepth++;
      if (this.at(')')) {
        this.parenDepth--;
        this.expect(')');
        if (this.eat('=>') || this.eat('->')) {
          const body = this.at('{') ? this.parseLambdaBlock() : `{ return ${this.parseAssign().c}; }`;
          return { c: `(() => ${body})`, t: 'any' };
        }
        return { c: 'undefined', t: 'void' };
      }
      const e = this.parseExpr();
      this.parenDepth--;
      if (!this.at(')')) {
        this.fail(`atteso ')' ma trovato ${this.describe(this.cur())}`);
      }
      this.advance();
      if ((this.at('=>') || this.at('->')) && d.arrowLambdas) {
        return { c: e.c, t: 'any' };
      }
      return e;
    }
    if (t.t === 'op' && t.v === '[' && d.parseBracketLiteral) {
      const r = d.parseBracketLiteral.call(this);
      if (r) return r;
    }
    if (t.t === 'op' && t.v === '[' && d.goTypes) {
      const saveLit = this.p;
      try {
        const ty = this.parseType();
        if (ty.text.startsWith('[') && this.at('{')) {
          this.advance();
          const items = [];
          while (!this.at('}')) {
            items.push(this.parseExpr());
            if (!this.eat(',')) break;
            if (this.at('}')) break;
          }
          this.expect('}');
          return { c: `[${items.map((i) => i.c).join(', ')}]`, t: 'any', array: true };
        }
      } catch {
      }
      this.p = saveLit;
    }
    if (t.t === 'op' && t.v === '[') {
      this.advance();
      this.parenDepth++;
      const items = [];
      if (!this.at(']')) {
        const first = this.parseExpr();
        if (this.eat(';')) {
          const count = this.parseExpr();
          this.parenDepth--;
          this.expect(']');
          return { c: `Array(${count.c}).fill(${first.c})`, t: 'any' };
        }
        items.push(first);
        while (this.eat(',')) {
          if (this.at(']')) break;
          items.push(this.parseExpr());
        }
      }
      this.parenDepth--;
      this.expect(']');
      return { c: `[${items.map((i) => i.c).join(', ')}]`, t: 'any', array: true, elemType: items.length ? items[0].t : 'any' };
    }
    if (t.t === 'op' && t.v === '!' && d.negationIsNot) {
      this.advance();
      const inner = this.parseUnary();
      return { c: `(!__truthy(${inner.c}))`, t: 'bool' };
    }
    if (t.t === 'op' && t.v === '.' && d.dotShorthand) {
      this.advance();
      const name = this.advance().v;
      return { c: `(${this.d.dotShorthandBase || '_'}.${name})`, t: 'any' };
    }
    if (t.t === 'id') {
      if (d.goTypes && t.v === 'map' && this.peek().v === '[') {
        const ty = this.parseType();
        if (ty.text.startsWith('map') && this.at('{')) {
          this.advance();
          const entries = [];
          while (!this.at('}')) {
            const k = this.parseExpr();
            this.expect(':');
            const val = this.parseExpr();
            entries.push(`[${k.c}]: ${val.c}`);
            if (!this.eat(',')) break;
          }
          this.expect('}');
          return { c: `({${entries.join(', ')}})`, t: 'any' };
        }
      }
      if (t.v === 'new' && d.newExpr) {
        return this.parseNew(null);
      }
      if (d.rustClosures && (t.v === 'move') && (this.peek().v === '|' || this.peek().v === '||')) {
        this.advance();
        return this.parseRustClosure(false);
      }
      if (d.parseSpecialPrimary) {
        const r = d.parseSpecialPrimary.call(this, t);
        if (r) return r;
      }
      if (d.bools && Object.prototype.hasOwnProperty.call(d.bools, t.v)) {
        this.advance();
        return { c: d.bools[t.v], t: 'bool' };
      }
      if (d.nulls && d.nulls.includes(t.v)) {
        this.advance();
        return { c: d.nullValue || 'null', t: 'any', literal: true };
      }
      if (d.thisNames && d.thisNames.has(t.v)) {
        this.advance();
        return { c: 'this', t: 'any' };
      }
      this.advance();
      const v = t.v;
      if (d.idAlias && Object.prototype.hasOwnProperty.call(d.idAlias, v)) {
        const r = d.idAlias[v];
        if (typeof r === 'function') return r.call(this, t);
        return { ...r };
      }
      if (d.nsNames && Object.prototype.hasOwnProperty.call(d.nsNames, v)) {
        return { kind: 'ns', name: v, c: v, ns: d.nsNames[v] };
      }
      if (d.knownNamespaces && d.nsNames && this.at('.') && Object.prototype.hasOwnProperty.call(d.nsNames, v)) {
        return { kind: 'ns', name: v, c: v };
      }
      if ((this.types.has(v) || (d.knownTypes && d.knownTypes.has(v))) && (this.at('{') || this.at('(') || this.at('::') || this.at('.'))) {
        return { kind: 'type', name: v, typeName: v, c: v };
      }
      if (this.functions.has(v)) {
        return { kind: 'plainfn', name: v, c: v, t: this.functions.get(v).ret, bare: !this.topFunctions.has(v) };
      }
      const sc = this.lookup(v);
      if (sc) {
        if (sc.constValue !== undefined) return { c: sc.constValue, t: sc.type, literal: true };
        return { name: v, c: sc.c || v, t: sc.type };
      }
      if (d.builtins && Object.prototype.hasOwnProperty.call(d.builtins, v)) {
        return { kind: 'plainfn', name: v, c: v, builtin: d.builtins[v], t: 'any' };
      }
      if (d.bareProps && this.currentType && this.propScope && this.propScope.has(v)) {
        return { c: `this.${v}`, t: 'any' };
      }
      if (this.at('(')) return { kind: 'plainfn', name: v, c: v, t: 'any', bare: true };
      return { name: v, c: v, t: 'any' };
    }
    this.fail(`espressione non valida vicino a ${this.describe(t)}`);
  }
}

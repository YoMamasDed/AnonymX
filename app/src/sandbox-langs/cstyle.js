function cFnHeader(mods) {
  const d = this.d;
  let ret = 'any';
  let name = '';
  const params = [];
  const cur = this.cur();
  if (this.currentType && this.currentType.ctorName && cur.t === 'id' && cur.v === this.currentType.ctorName && this.peek().v === '(') {
    name = this.advance().v;
    this.expect('(');
    this.parseParams(params, d.paramStyle || '()');
    this.expect(')');
    if (this.atId('throws') || this.atId('where') || this.at(':')) this.skipThrows();
    return { name, params, ret: 'void', isCtor: true };
  }
  if (d.defaultReturnType && this.cur().t === 'id' && (this.cur().v === 'constructor' || this.cur().v === 'init') && this.peek().v === '(') {
    name = this.advance().v;
    this.expect('(');
    this.parseParams(params, d.paramStyle || '()');
    this.expect(')');
    if (this.at('{')) return { name, params, ret: 'void' };
  }
  if (d.ctorKeyword && this.atId(d.ctorKeyword) && this.peek().v === '(' && this.currentType) {
    name = this.advance().v;
    this.expect('(');
    this.parseParams(params, d.paramStyle || '()');
    this.expect(')');
    if (this.eat(':')) this.skipInitializers();
    return { name, params, ret: 'void' };
  }
  const ty = this.parseType();
  ret = ty.kind === 'void' ? 'void' : ty.kind;
  if (this.cur().t !== 'id') this.fail(`nome della funzione atteso ma trovato ${this.describe(this.cur())}`);
  name = this.advance().v;
  if (d.javaTypes && this.at('(')) {
  }
  this.expect('(');
  this.parseParams(params, d.paramStyle || '()');
  this.expect(')');
  if (this.atId('throws')) this.skipThrows();
  if (d.javaTypes) {
    while (this.at('[') && this.peek().v === ']') {
      this.advance();
      this.advance();
    }
  }
  return { name, params, ret };
}

function skipThrows() {
  while (this.cur().t === 'id' && (this.atId('throws') || this.atId('where') || this.at(':')) === false) this.advance();
  if (this.atId('throws')) {
    this.advance();
    while (this.cur().t === 'id' && !this.at('{') && !this.at(';')) {
      this.advance();
      if (!this.eat(',')) break;
    }
  }
  while (this.atId('where') || this.atId('throws')) {
    this.advance();
    let depth = 0;
    while (this.cur().t !== 'eof') {
      const k = this.cur();
      if (k.v === '{' && depth === 0) break;
      if (k.v === '(' || k.v === '<' || k.v === '[') depth++;
      else if (k.v === ')' || k.v === '>' || k.v === ']') depth--;
      if (depth <= 0 && (k.v === ';' || k.v === '{')) break;
      this.advance();
    }
  }
}

function skipInitializers() {
  let depth = 0;
  while (this.cur().t !== 'eof') {
    const k = this.cur();
    if (k.v === '{' && depth === 0) break;
    if (k.v === '(' || k.v === '[') depth++;
    else if (k.v === ')' || k.v === ']') depth--;
    this.advance();
  }
}

function skipMemberModifiers(c) {
  c.lastMemberStatic = false;
  for (;;) {
    const t = c.cur();
    if (t.t === 'op' && t.v === '@') {
      c.advance();
      c.advance();
      c.advance();
      if (c.at('(')) c.skipParens();
      continue;
    }
    if (t.t === 'op' && t.v === '[') {
      let depth = 0;
      do {
        const k = c.advance();
        if (k.v === '[') depth++;
        else if (k.v === ']') depth--;
        if (k.t === 'eof') break;
      } while (depth > 0);
      continue;
    }
    if (t.t === 'id' && c.d.memberModifiers && c.d.memberModifiers.has(t.v)) {
      c.advance();
      if (t.v === 'static') c.lastMemberStatic = true;
      if (t.v === 'public' || t.v === 'private' || t.v === 'protected') {
        if (c.at('(')) c.skipParens();
      }
      if (t.v === 'companion') {
        c.eatId('object');
        c.lastMemberStatic = true;
      }
      continue;
    }
    break;
  }
}

function memberIsMethod(c, className) {
  const save = c.p;
  let result = null;
  try {
    const cur = c.cur();
    if (cur.t === 'id' && cur.v === className && c.peek().v === '(') result = 'ctor';
    else if (c.d.ctorKeyword && cur.t === 'id' && cur.v === c.d.ctorKeyword && c.peek().v === '(') result = 'ctor';
    else if (cur.t === 'id' && c.d.emptyClassKeyword && (cur.v === 'constructor' || cur.v === 'init') && c.peek().v === '(') result = 'ctor';
    else {
      c.parseType();
      if (c.cur().t === 'id' && c.peek().v === '(') result = 'method';
      else if (c.cur().t === 'id' && c.d.getters && c.peek().v === '{') {
        const nx = c.toks[c.p + 2] || {};
        if (nx.t === 'id' && (nx.v === 'get' || nx.v === 'set' || nx.v === 'init')) result = 'property';
        else if (nx.t === 'op' && nx.v === '=>') result = 'property';
      }
    }
  } catch {
    result = null;
  }
  c.p = save;
  return result;
}

function parseClassBody(c, className, opts = {}) {
  const d = c.d;
  const full = `__types.${className}`;
  c.types.set(className, { class: true });
  const ctorParams = opts.ctorParams || [];
  const fieldInits = [];
  const members = [];
  let ctor = null;
  const prevProps = c.propScope;
  if (d.bareProps) {
    const props = new Set(ctorParams.filter((p) => p.prop).map((p) => p.name));
    let depth = 0;
    for (let i = c.p; i < c.toks.length; i++) {
      const tk = c.toks[i];
      if (tk.t === 'eof') break;
      if (tk.v === '{') {
        depth++;
        continue;
      }
      if (tk.v === '}') {
        depth--;
        if (depth === 0) break;
        continue;
      }
      if (depth !== 1) continue;
      const prev = c.toks[i - 1] || {};
      const startOk = !prev.v || prev.v === ';' || prev.v === '{' || prev.v === '}' || (d.memberModifiers && d.memberModifiers.has(prev.v)) || (d.varKeywords && d.varKeywords.has(prev.v));
      if (tk.t === 'id' && startOk) {
        const nx = c.toks[i + 1] || {};
        if (nx.v === ':' || nx.v === '=') props.add(tk.v);
        if (d.cStyleDecls && nx.t === 'id') {
          const nx2 = c.toks[i + 2] || {};
          if (nx2.v === ';' || nx2.v === '=') props.add(nx.v);
        }
      }
    }
    c.propScope = props;
  }
  c.expect('{');
  while (!c.at('}')) {
    if (c.cur().t === 'eof') c.fail("attesa '}'");
    if (c.eat(';')) continue;
    skipMemberModifiers(c);
    if (c.at('}')) break;
    const isStatic = c.lastMemberStatic === true;
    const cur = c.cur();
    if (cur.t === 'id' && cur.v === className && c.peek().v === '(') {
      c.advance();
      c.expect('(');
      const params = [];
      c.parseParams(params, '()');
      c.expect(')');
      if (c.atId('throws')) skipThrows();
      if (c.at(':') && d.colonCtorCall) {
        c.advance();
        while (!c.at('{') && c.cur().t !== 'eof') c.advance();
      }
      const prevScope = c.scopes;
      const prevRet = c.currentReturn;
      c.scopes = [new Map(prevScope[0])];
      for (const p of params) c.scopes[0].set(p.name, { type: p.type });
      c.currentReturn = 'any';
      const body = c.parseBlock();
      c.scopes = prevScope;
      c.currentReturn = prevRet;
      ctor = { params: params.map((p) => p.name), body };
      continue;
    }
    const kind = memberIsMethod(c, className);
    if (kind === 'method') {
      const prevType = c.currentType;
      c.currentType = { name: isStatic ? full : `${full}.prototype`, className, full, isStatic };
      const line = c.parseFunction([]);
      c.currentType = prevType;
      if (line) {
        members.push(line + ';');
        if (isStatic && (line.startsWith(`${full}.main = `) || line.startsWith(`${full}.Main = `))) {
          c.mainClass = className;
          c.mainClassStatic = true;
        } else if (d.kotlinClass && line.startsWith(`${full}.prototype.main = `)) {
          c.mainClass = className;
          c.mainClassStatic = false;
        }
      }
      continue;
    }
    const ty = c.parseType();
    let first = true;
    for (;;) {
      const nameTok = c.cur();
      if (nameTok.t !== 'id') c.fail('nome del campo o metodo atteso');
      const fname = c.advance().v;
      if (c.at('(')) {
        c.fail(`metodo '${fname}' con tipo di ritorno non riconosciuto`);
      }
      if (c.at('{') && d.getters) {
        let depth = 0;
        do {
          const k = c.advance();
          if (k.v === '{') depth++;
          else if (k.v === '}') depth--;
          if (k.t === 'eof') break;
        } while (depth > 0);
        if (c.eat('=') && c.at('{')) {
          let d2 = 0;
          do {
            const k2 = c.advance();
            if (k2.v === '{') d2++;
            else if (k2.v === '}') d2--;
            if (k2.t === 'eof') break;
          } while (d2 > 0);
        }
        if (c.eat('=>')) {
          while (!c.at(';') && !c.at('}') && c.cur().t !== 'eof') c.advance();
        }
        first = false;
        if (!c.eat(',')) break;
        continue;
      }
      let def = d.defaultFor ? d.defaultFor(ty.kind) : 'undefined';
      if (c.eat('=')) {
        if (c.at('{') && d.braceArrays) {
          c.advance();
          const items = [];
          while (!c.at('}')) {
            items.push(c.parseAssign().c);
            if (!c.eat(',')) break;
          }
          c.expect('}');
          def = `[${items.join(', ')}]`;
        } else if (c.atId('new')) {
          def = c.parseNew(null).c;
        } else {
          const e = c.parseAssign();
          def = e.c;
        }
      } else if (c.at('(') && d.cppInit) {
        c.advance();
        if (!c.at(')')) def = c.parseAssign().c;
        c.expect(')');
      }
      if (isStatic) members.unshift(`${full}.${fname} = ${def};`);
      else fieldInits.push(`this.${fname} = ${def};`);
      first = false;
      if (c.eat(',')) continue;
      break;
    }
    void first;
    c.eat(';');
  }
  c.expect('}');
  c.propScope = prevProps;
  const propInits = ctorParams.filter((p) => p.prop).map((p) => `this.${p.name} = ${p.name};`);
  const ctorLine = ctor
    ? `${full} = function(${ctor.params.join(', ')}) {\n${propInits.join('\n')}\n${fieldInits.join('\n')}\n${ctor.body.slice(1, -1)}\n};`
    : `${full} = function(${ctorParams.map((p) => p.name).join(', ')}) {\n${propInits.join('\n')}\n${fieldInits.join('\n')}\n};`;
  return [ctorLine, ...members].join('\n');
}

function parseClassDecl(mods) {
  const c = this;
  const d = c.d;
  const kwTok = c.advance();
  const kw = kwTok.v;
  if (kw === 'enum' && d.enumAsClass) return parseEnumClass(c);
  if (kw === 'interface' || kw === 'record' || kw === 'trait') {
    const nameTok = c.advance();
    c.skipToSemiOrBrace();
    if (kw === 'interface') c.types.set(nameTok.v, { class: true });
    return '';
  }
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome della classe atteso', nameTok);
  const className = nameTok.v;
  if (c.eat('<')) c.skipBalanced('<', '>');
  let ctorParams = [];
  let superCall = '';
  if (d.kotlinClass && c.at('(')) {
    c.advance();
    c.parseParams(ctorParams, '()');
    c.expect(')');
    superCall = ctorParams.slice(0, 0).map((p) => p.name).join(', ');
  }
  for (;;) {
    if (c.eat('extends') || c.eat(':')) {
      const base = c.advance();
      if (c.eat('<')) c.skipBalanced('<', '>');
      if (c.at('(')) {
        c.advance();
        const a = [];
        while (!c.at(')')) {
          a.push(c.parseExpr().c);
          if (!c.eat(',')) break;
        }
        c.expect(')');
        superCall = a.join(', ');
      }
      if (base.t === 'id') superCall = superCall || '';
      continue;
    }
    if (c.eat('implements') || c.eat('with')) {
      while (c.cur().t === 'id') {
        c.advance();
        if (c.eat('<')) c.skipBalanced('<', '>');
        if (!c.eat(',')) break;
      }
      continue;
    }
    break;
  }
  if (c.atId('where')) c.skipUntilBraceOrAssign();
  let body;
  if (c.at('{')) {
    body = parseClassBody(c, className, { ctorParams });
  } else {
    c.eat(';');
    c.types.set(className, { class: true });
    body = `__types.${className} = function(${ctorParams.map((p) => p.name).join(', ')}) {};`;
  }
  if (c.pendingStaticInits && c.pendingStaticInits.length > 0) {
    body = c.pendingStaticInits.join('\n');
    c.pendingStaticInits = [];
  }
  return body;
}

function parseEnumClass(c) {
  const nameTok = c.advance();
  if (nameTok.t !== 'id') c.fail('nome enum atteso', nameTok);
  const name = nameTok.v;
  c.types.set(name, { class: true });
  const members = [];
  let anon = 0;
  if (c.eat('{')) {
    while (!c.at('}')) {
      if (c.cur().t === 'eof') c.fail("attesa '}'");
      const t = c.cur();
      if (t.t === 'op' && t.v === ';') {
        c.advance();
        c.skipToSemiOrBrace();
        continue;
      }
      if (t.t === 'op' && t.v === '@') {
        skipMemberModifiers(c);
        continue;
      }
      if (t.t !== 'id') c.fail('nome della costante enum atteso');
      c.advance();
      if (c.at('(')) {
        c.advance();
        const args = [];
        while (!c.at(')')) {
          args.push(c.parseExpr().c);
          if (!c.eat(',')) break;
        }
        c.expect(')');
        if (c.at('{')) {
          let depth = 0;
          do {
            const k = c.advance();
            if (k.v === '{') depth++;
            else if (k.v === '}') depth--;
          } while (depth > 0);
        }
        members.push(`${t.v}: { name: ${JSON.stringify(t.v)}, ordinal: ${anon}, __ctorArgs: [${args.join(', ')}] }`);
      } else {
        members.push(`${t.v}: { name: ${JSON.stringify(t.v)}, ordinal: ${anon} }`);
      }
      anon++;
      if (!c.eat(',')) {
        if (c.at(';')) {
          c.advance();
          c.skipToSemiOrBrace();
        }
      }
    }
    c.expect('}');
  }
  return `__types.${name} = { ${members.join(', ')} };`;
}

export { cFnHeader, parseClassDecl, parseClassBody, skipMemberModifiers, skipThrows, skipInitializers };

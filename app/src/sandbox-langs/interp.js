function topLevelColon(text) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0) {
      if (ch === ':' && text[i + 1] !== ':') return i;
      if (ch === '?' && text[i + 1] === ':') return -1;
    }
  }
  return -1;
}

function findClose(text, from) {
  let depth = 1;
  let quote = null;
  let i = from;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

function findParenClose(text, from) {
  let depth = 1;
  let quote = null;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        if (text[i + 1] === '(') {
          const end = findParenClose(text, i + 2);
          i = end;
          continue;
        }
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

function unescapeChar(nx) {
  if (nx === 'n') return '\n';
  if (nx === 't') return '\t';
  if (nx === 'r') return '\r';
  if (nx === '0') return '\0';
  return nx;
}

export function interpolate(c, rawText, opts = {}) {
  const text = String(rawText);
  const sf = opts.strFn || '__toStr';
  const parts = [];
  let lit = '';
  const flush = () => {
    if (lit) {
      parts.push(`${sf}(${JSON.stringify(lit)})`);
      lit = '';
    }
  };
  const pushExpr = (src, spec) => {
    let code = `${sf}(${c.parseEmbeddedExpr(src).c})`;
    if (spec && spec.code) {
      if (spec.code.length === 1 && /[dDfFsS]/.test(spec.code)) {
        if (/[dD]/.test(spec.code)) code = `${sf}(Math.trunc(Number(${c.parseEmbeddedExpr(src).c})))`;
        else if (/[fF]/.test(spec.code)) code = `Number(${c.parseEmbeddedExpr(src).c}).toFixed(${spec.prec === undefined ? 6 : spec.prec})`;
      }
    }
    parts.push(code);
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (opts.parenInterp && ch === '\\' && text[i + 1] === '(') {
      const end = findParenClose(text, i + 2);
      const inner = text.slice(i + 2, end);
      flush();
      pushExpr(inner, null);
      i = end + 1;
      continue;
    }
    if (ch === '\\' && opts.escapes !== false && i + 1 < text.length) {
      const nx = text[i + 1];
      if (nx === '$' || nx === '{' || nx === '}' || nx === '"' || nx === "'" || nx === '\\') lit += nx;
      else lit += unescapeChar(nx);
      i += 2;
      continue;
    }
    if (opts.doubleBrace && ch === '{' && text[i + 1] === '{') {
      lit += '{';
      i += 2;
      continue;
    }
    if (opts.doubleBrace && ch === '}' && text[i + 1] === '}') {
      lit += '}';
      i += 2;
      continue;
    }
    if (ch === '{' && opts.brace !== false) {
      const end = findClose(text, i + 1);
      const inner = text.slice(i + 1, end);
      flush();
      if (opts.csharp && /^\d+(?:\s*,\s*-?\d+)?(?::[^}]*)?$/.test(inner)) {
        const m = /^(\d+)(?:\s*,\s*(-?\d+))?(?::(.+))?$/.exec(inner);
        const e = c.parseEmbeddedExpr(m[1]);
        parts.push(`__csfmt1(${e.c}, ${m[2] === undefined ? 'null' : JSON.stringify(m[2].trim())}, ${m[3] === undefined ? 'null' : JSON.stringify(m[3].trim())})`);
      } else {
        const colon = topLevelColon(inner);
        let src = inner;
        let spec = null;
        if (colon >= 0) {
          src = inner.slice(0, colon);
          const raw = inner.slice(colon + 1).trim();
          const m = /^\.(\d+)?([fFeEgGdDxXsS])$/.exec(raw);
          spec = m ? { prec: m[1] === undefined ? undefined : Number(m[1]), code: m[2] } : { code: raw };
        }
        pushExpr(src, spec);
      }
      i = end + 1;
      continue;
    }
    if (ch === '$' && text[i + 1] === '{') {
      const end = findClose(text, i + 2);
      const inner = text.slice(i + 2, end);
      flush();
      const colon = topLevelColon(inner);
      let src = inner;
      let spec = null;
      if (colon >= 0) {
        src = inner.slice(0, colon);
        const raw = inner.slice(colon + 1).trim();
        const m = /^\.(\d+)?([fFeEgGdDxXsS])$/.exec(raw);
        spec = m ? { prec: m[1] === undefined ? undefined : Number(m[1]), code: m[2] } : { code: raw };
      }
      pushExpr(src, spec);
      i = end + 1;
      continue;
    }
    if (ch === '$' && opts.dollarName && /[A-Za-z_]/.test(text[i + 1] || '')) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      while (text[j] === '.' && /[A-Za-z_]/.test(text[j + 1] || '')) {
        j++;
        while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
      }
      flush();
      pushExpr(text.slice(i + 1, j), null);
      i = j;
      continue;
    }
    lit += ch;
    i++;
  }
  flush();
  if (!parts.length) return { c: '""', t: 'str' };
  return { c: parts.reduce((a, b) => `__concat(${a}, ${b})`), t: 'str' };
}

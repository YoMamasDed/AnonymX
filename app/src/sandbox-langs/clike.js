export class LangError extends Error {
  constructor(message, phase, index) {
    super(message);
    this.phase = phase;
    this.index = index;
  }
}

export function lineCol(src, index) {
  let line = 1;
  let col = 1;
  const end = Math.max(0, Math.min(index, src.length));
  for (let i = 0; i < end; i++) {
    if (src[i] === '\n') {
      line++;
      col = 1;
    } else col++;
  }
  return { line, col };
}

export function located(file, src, index, message) {
  const { line, col } = lineCol(src, index);
  return `${file}:${line}:${col} errore: ${message}`;
}

export function compileFail(file, src, index, message) {
  return new LangError(located(file, src, index, message), 'compile', index);
}

export function runFail(message) {
  return new LangError(message, 'run', 0);
}

const OPS = [
  '>>>=', '<<=', '>>=', '...', '===', '!==', '**=', '..=', '..<', '::', '=>', '->', ':=', '<-', '..', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>', '**', '??', '?.', '|>', '<>', '=~', '<<',
];

export function tokenize(src, options = {}) {
  const hashComment = options.hashComment === true;
  const backtick = options.backtick === true;
  const singleIsString = options.singleIsString === true;
  const stringPrefixes = options.stringPrefixes || [];
  const tokens = [];
  let i = 0;
  const n = src.length;
  let sawNewline = false;
  const push = (t, v, at, extra) => {
    tokens.push({ t, v, i: at, nl: sawNewline, ...(extra || {}) });
    sawNewline = false;
  };
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      if (ch === '\n') sawNewline = true;
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw compileFail(options.file || 'main', src, i, 'commento non chiuso');
      for (let k = i; k < end; k++) if (src[k] === '\n') sawNewline = true;
      i = end + 2;
      continue;
    }
    if (hashComment && ch === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    let prefix = '';
    if (/[A-Za-z_$]/.test(ch) || ch === '@') {
      let matched = '';
      for (const p of stringPrefixes) {
        if (src.startsWith(p, i)) {
          const after = src[i + p.length];
          if (after === '"' || after === "'" || after === '`') {
            matched = p;
            break;
          }
        }
      }
      if (matched) prefix = matched;
    }
    const qAt = i + prefix.length;
    const q = src[qAt];
    if (q === '"' || q === "'" || (q === '`' && backtick)) {
      const raw = prefix.includes('r') || prefix.includes('@') && q === '"';
      let j = qAt + 1;
      let val = '';
      while (j < n && src[j] !== q) {
        if (options.parenExpr && q === '"' && !raw && src[j] === '\\' && src[j + 1] === '(') {
          let depth = 1;
          let k = j + 2;
          let q2 = null;
          while (k < n && depth > 0) {
            const c2 = src[k];
            if (q2) {
              if (c2 === '\\') {
                if (src[k + 1] === '(') {
                  let d2 = 1;
                  let m = k + 2;
                  while (m < n && d2 > 0) {
                    if (src[m] === '(') d2++;
                    else if (src[m] === ')') d2--;
                    m++;
                  }
                  k = m;
                  continue;
                }
                k += 2;
                continue;
              }
              if (c2 === q2) q2 = null;
              k++;
              continue;
            }
            if (c2 === '"') {
              q2 = c2;
              k++;
              continue;
            }
            if (c2 === '(') depth++;
            else if (c2 === ')') {
              depth--;
              if (depth === 0) {
                k++;
                break;
              }
            }
            k++;
          }
          val += src.slice(j, k);
          j = k;
          continue;
        }
        if (src[j] === '\\' && !raw) {
          const nx = src[j + 1];
          const map = { n: '\n', t: '\t', r: '\r', '0': '\0', '\\': '\\', '"': '"', "'": "'", '`': '`', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b' };
          if (nx === 'u' && src[j + 2] === '{') {
            const close = src.indexOf('}', j + 3);
            if (close > 0) {
              val += String.fromCodePoint(parseInt(src.slice(j + 3, close), 16));
              j = close + 1;
              continue;
            }
          }
          if (nx === 'u') {
            val += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
            continue;
          }
          if (nx === 'x') {
            val += String.fromCharCode(parseInt(src.slice(j + 2, j + 4), 16));
            j += 4;
            continue;
          }
          if (nx === '\n') {
            j += 2;
            continue;
          }
          val += Object.prototype.hasOwnProperty.call(map, nx) ? map[nx] : nx;
          j += 2;
          continue;
        }
        if (q === '`' && src[j] === '$' && src[j + 1] === '{') {
          val += '\\${';
          j += 2;
          continue;
        }
        if (options.templateExpr && (q === '"' || singleIsString) && src[j] === '$' && src[j + 1] === '{') {
          let depth = 1;
          let k = j + 2;
          let q2 = null;
          while (k < n && depth > 0) {
            const c2 = src[k];
            if (q2) {
              if (c2 === '\\' && q2 !== '`') {
                k += 2;
                continue;
              }
              if (c2 === q2) q2 = null;
              k++;
              continue;
            }
            if (c2 === '"' || c2 === "'") {
              q2 = c2;
              k++;
              continue;
            }
            if (c2 === '{') depth++;
            else if (c2 === '}') {
              depth--;
              if (depth === 0) {
                k++;
                break;
              }
            }
            k++;
          }
          val += src.slice(j, k);
          j = k;
          continue;
        }
        val += src[j];
        j++;
      }
      if (j >= n) throw compileFail(options.file || 'main', src, i, 'stringa non chiusa');
      const isChar = q === "'" && !singleIsString && prefix === '' && options.charIsLiteral !== false;
      push(isChar ? 'char' : 'str', val, i, { prefix, quote: q, raw, text: src.slice(qAt + 1, j) });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.(?!\.)[\d_]*)?(?:[eE][+-]?\d+)?|\.\d[\d_]*(?:[eE][+-]?\d+)?)([A-Za-z][A-Za-z0-9]*)?/.exec(src.slice(i));
      push('num', m[0], i, { num: m[1], suffix: m[2] || '' });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch) || (ch === '#' && options.hashAttr === true)) {
      const m = /^[A-Za-z_$#][A-Za-z0-9_$]*/.exec(src.slice(i));
      push('id', m[0], i);
      i += m[0].length;
      continue;
    }
    let op = '';
    for (const cand of OPS) {
      if (src.startsWith(cand, i)) {
        op = cand;
        break;
      }
    }
    if (!op && '{}()[];,.<>+-*/%=!&|^~?:@#'.includes(ch)) op = ch;
    if (!op) throw compileFail(options.file || 'main', src, i, `carattere non riconosciuto '${ch}'`);
    push('op', op, i);
    i += op.length;
  }
  push('eof', '', n);
  return tokens;
}

export function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

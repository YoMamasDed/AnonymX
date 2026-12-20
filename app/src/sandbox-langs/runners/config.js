import { LangError } from '../clike.js';

function compileErr(file, line, message) {
  return new LangError(`${file}:${line}: errore: ${message}`, 'compile', 0);
}

function readQuoted(src, start, line, file) {
  const q = src[start];
  let out = '';
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (q === "'" && file === 'yaml') {
      if (ch === "'" && src[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      if (ch === "'") return { value: out, end: i + 1 };
      out += ch;
      i++;
      continue;
    }
    if (ch === '\\') {
      const nx = src[i + 1];
      if (nx === undefined) throw compileErr(file, line, 'stringa non chiusa');
      const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/', "'": "'", '0': '\0' };
      if (nx === 'u') {
        const hex = src.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw compileErr(file, line, 'sequenza di escape \\u non valida');
        out += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      if (nx === 'U') {
        const hex = src.slice(i + 2, i + 10);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) throw compileErr(file, line, 'sequenza di escape \\U non valida');
        out += String.fromCodePoint(parseInt(hex, 16));
        i += 10;
        continue;
      }
      if (nx in map) {
        out += map[nx];
        i += 2;
        continue;
      }
      throw compileErr(file, line, `sequenza di escape non valida '\\${nx}'`);
    }
    if (ch === q) return { value: out, end: i + 1 };
    out += ch;
    i++;
  }
  throw compileErr(file, line, 'stringa non chiusa');
}

function stripYamlComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i++;
      else if (quote === "'" && ch === "'" && text[i + 1] === "'") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i);
  }
  return text;
}

function yamlPlain(text, line) {
  const s = text.trim();
  if (s === '' || /^(null|Null|NULL|~)$/.test(s)) return null;
  if (/^(true|True|TRUE)$/.test(s)) return true;
  if (/^(false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?\d+$/.test(s)) return parseInt(s, 10);
  if (/^0x[0-9a-fA-F]+$/.test(s)) return parseInt(s.slice(2), 16);
  if (/^0o[0-7]+$/.test(s)) return parseInt(s.slice(2), 8);
  if (/^[-+]?(\d+\.\d*|\.\d+|\d+)([eE][-+]?\d+)?$/.test(s)) return Number(s);
  if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s.startsWith('-') ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
  void line;
  return s;
}

function yamlFlow(text, line) {
  let p = 0;
  const fail = (msg) => {
    throw compileErr('main.yaml', line, msg);
  };
  const ws = () => {
    while (p < text.length && /\s/.test(text[p])) p++;
  };
  const value = () => {
    ws();
    const ch = text[p];
    if (ch === '[') {
      p++;
      const arr = [];
      ws();
      if (text[p] === ']') {
        p++;
        return arr;
      }
      for (;;) {
        arr.push(value());
        ws();
        if (text[p] === ',') {
          p++;
          ws();
          if (text[p] === ']') {
            p++;
            return arr;
          }
          continue;
        }
        if (text[p] === ']') {
          p++;
          return arr;
        }
        fail("lista non valida: attesa ',' o ']'");
      }
    }
    if (ch === '{') {
      p++;
      const obj = {};
      ws();
      if (text[p] === '}') {
        p++;
        return obj;
      }
      for (;;) {
        ws();
        let key;
        if (text[p] === '"' || text[p] === "'") {
          const q = readQuoted(text, p, line, 'yaml');
          key = q.value;
          p = q.end;
        } else {
          const start = p;
          while (p < text.length && !/[:,}]/.test(text[p])) p++;
          key = text.slice(start, p).trim();
        }
        ws();
        if (text[p] !== ':') fail("mappa non valida: atteso ':'");
        p++;
        obj[key] = value();
        ws();
        if (text[p] === ',') {
          p++;
          ws();
          if (text[p] === '}') {
            p++;
            return obj;
          }
          continue;
        }
        if (text[p] === '}') {
          p++;
          return obj;
        }
        fail("mappa non valida: attesa ',' o '}'");
      }
    }
    if (ch === '"' || ch === "'") {
      const q = readQuoted(text, p, line, 'yaml');
      p = q.end;
      return q.value;
    }
    const start = p;
    while (p < text.length && !/[,\]}]/.test(text[p])) p++;
    return yamlPlain(text.slice(start, p), line);
  };
  const v = value();
  ws();
  if (p < text.length) fail(`caratteri inattesi '${text.slice(p)}'`);
  return v;
}

function yamlScalar(text, line) {
  const s = text.trim();
  if (s[0] === '"' || s[0] === "'") {
    const q = readQuoted(s, 0, line, 'yaml');
    if (s.slice(q.end).trim() !== '') throw compileErr('main.yaml', line, `caratteri inattesi dopo la stringa: '${s.slice(q.end).trim()}'`);
    return q.value;
  }
  if (s[0] === '[' || s[0] === '{') return yamlFlow(s, line);
  if (/^[|>]/.test(s)) throw compileErr('main.yaml', line, 'i blocchi di testo (| e >) non sono supportati in questa sandbox');
  if (/^[*&!]/.test(s)) throw compileErr('main.yaml', line, `alias, ancore e tag ('${s[0]}') non sono supportati in questa sandbox`);
  return yamlPlain(s, line);
}

function yamlSplitKey(text) {
  if (text[0] === '"' || text[0] === "'") {
    let q = text[0];
    let i = 1;
    while (i < text.length) {
      if (q === '"' && text[i] === '\\') {
        i += 2;
        continue;
      }
      if (q === "'" && text[i] === "'" && text[i + 1] === "'") {
        i += 2;
        continue;
      }
      if (text[i] === q) break;
      i++;
    }
    if (i >= text.length) return null;
    const rawKey = text.slice(0, i + 1);
    const rest = text.slice(i + 1).trimStart();
    if (rest[0] === ':' && (rest.length === 1 || /\s/.test(rest[1]))) return { rawKey, rest: rest.slice(1).trim() };
    return null;
  }
  const m = /^([^:#]+?)\s*:(?:\s+(.*)|$)/.exec(text);
  if (!m) return null;
  const key = m[1].trim();
  if (!key) return null;
  return { rawKey: key, rest: (m[2] || '').trim() };
}

export function parseYaml(src) {
  const rawLines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const queue = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const no = idx + 1;
    const m = /^([ \t]*)(.*)$/.exec(rawLines[idx]);
    const ind = m[1];
    if (ind.includes('\t')) throw compileErr('main.yaml', no, "le tabulazioni non sono ammesse per l'indentazione: usa gli spazi");
    let content = stripYamlComment(m[2]).replace(/\s+$/, '').trimStart();
    if (!content) continue;
    if (ind.length === 0 && /^(---|\.\.\.)\s*$/.test(content)) continue;
    const dm = /^-(\s+(.*))?$/.exec(content);
    if (dm) {
      const rest = dm[2] === undefined ? '' : dm[2].trimStart();
      const isMapItem = rest !== '' && !/^[\[{]/.test(rest) && yamlSplitKey(rest) !== null;
      if (isMapItem) {
        queue.push({ no, indent: ind.length, text: '-' });
        queue.push({ no, indent: ind.length + 2, text: rest });
      } else {
        queue.push({ no, indent: ind.length, text: '-', rest });
      }
    } else {
      queue.push({ no, indent: ind.length, text: content });
    }
  }
  let i = 0;
  const fail = (ln, msg) => {
    throw compileErr('main.yaml', ln ? ln.no : 1, msg);
  };
  const lines = queue;
  const parseMap = (indent) => {
    const obj = {};
    while (i < lines.length && lines[i].indent === indent && lines[i].text !== '-') {
      const ln = lines[i];
      const kv = yamlSplitKey(ln.text);
      if (!kv) fail(ln, `atteso 'chiave: valore' ma trovato '${ln.text}'`);
      let key;
      if (kv.rawKey[0] === '"' || kv.rawKey[0] === "'") key = readQuoted(kv.rawKey, 0, ln.no, 'yaml').value;
      else key = kv.rawKey;
      if (Object.prototype.hasOwnProperty.call(obj, key)) fail(ln, `chiave duplicata '${key}'`);
      i++;
      if (kv.rest === '') {
        if (i < lines.length && lines[i].indent > indent) obj[key] = parseNode(lines[i].indent);
        else if (i < lines.length && lines[i].indent === indent && lines[i].text === '-') obj[key] = parseSeq(indent);
        else obj[key] = null;
      } else {
        obj[key] = yamlScalar(kv.rest, ln.no);
      }
    }
    if (i < lines.length && lines[i].indent === indent && lines[i].text !== '-') {
      fail(lines[i], 'indentazione non valida');
    }
    return obj;
  };
  const parseSeq = (indent) => {
    const arr = [];
    while (i < lines.length && lines[i].indent === indent && lines[i].text === '-') {
      const ln = lines[i];
      i++;
      if (ln.rest !== undefined && ln.rest !== '') arr.push(yamlScalar(ln.rest, ln.no));
      else if (i < lines.length && lines[i].indent > indent) arr.push(parseNode(lines[i].indent));
      else if (i < lines.length && lines[i].indent === indent && lines[i].text !== '-') {
        fail(lines[i], `indentazione non valida: atteso '-' oppure un blocco rientrato`);
      } else arr.push(null);
    }
    return arr;
  };
  const parseNode = (indent) => (lines[i].text === '-' ? parseSeq(indent) : parseMap(indent));
  if (!lines.length) return null;
  const value = parseNode(lines[0].indent);
  if (i < lines.length) fail(lines[i], 'indentazione non valida: il blocco non è allineato con i precedenti');
  return value;
}

function stripTomlComment(text) {
  let quote = null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === '#') return text.slice(0, i);
    i++;
  }
  return text;
}

function tomlKeyParts(text, line) {
  const parts = [];
  let p = 0;
  while (p < text.length) {
    while (p < text.length && /\s/.test(text[p])) p++;
    if (p >= text.length) break;
    if (text[p] === '"' || text[p] === "'") {
      const q = readQuoted(text, p, line, 'main.toml');
      if (file_check_single(q.value)) failToml(line, 'chiave vuota');
      parts.push(q.value);
      p = q.end;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(text.slice(p));
      if (!m) throw compileErr('main.toml', line, `chiave non valida vicino a '${text.slice(p).trim()}'`);
      parts.push(m[0]);
      p += m[0].length;
    }
    while (p < text.length && /\s/.test(text[p])) p++;
    if (p < text.length) {
      if (text[p] !== '.') throw compileErr('main.toml', line, `atteso '.' tra le parti della chiave`);
      p++;
      let k = p;
      while (k < text.length && /\s/.test(text[k])) k++;
      if (k >= text.length) throw compileErr('main.toml', line, 'chiave non valida: manca il nome dopo il punto');
    }
  }
  if (!parts.length) throw compileErr('main.toml', line, 'chiave mancante');
  return parts;
}

function file_check_single(s) {
  return s.length === 0;
}

function failToml(line, msg) {
  throw compileErr('main.toml', line, msg);
}

function tomlValueParser(text, line) {
  let p = 0;
  const fail = (msg) => failToml(line, msg);
  const ws = () => {
    while (p < text.length && /[\s]/.test(text[p])) p++;
  };
  const parseValue = () => {
    ws();
    if (p >= text.length) fail('valore mancante');
    const rest3 = text.slice(p, p + 3);
    if (rest3 === '"""' || rest3 === "'''") {
      const q = rest3;
      let j = text.indexOf(q, p + 3);
      if (j < 0) fail('stringa su più righe non chiusa');
      let body = text.slice(p + 3, j);
      if (body.startsWith('\n')) body = body.slice(1);
      while (j + 3 < text.length && text[j + 3] === q[0]) {
        body += q[0];
        j++;
      }
      p = j + 3;
      if (q === '"""') {
        body = body.replace(/\\\r?\n\s*/g, '').replace(/\\(["\\nrtbf])/g, (m, c) => ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\' }[c]));
      }
      return body;
    }
    const ch = text[p];
    if (ch === '"' || ch === "'") {
      const q = readQuoted(text, p, line, 'main.toml');
      p = q.end;
      return q.value;
    }
    if (ch === '[') {
      p++;
      const arr = [];
      for (;;) {
        ws();
        if (p >= text.length) fail("lista non chiusa: manca ']'");
        if (text[p] === ']') {
          p++;
          return arr;
        }
        arr.push(parseValue());
        ws();
        if (text[p] === ',') {
          p++;
          continue;
        }
        if (text[p] === ']') {
          p++;
          return arr;
        }
        fail("lista non valida: attesa ',' o ']'");
      }
    }
    if (ch === '{') {
      p++;
      const obj = {};
      ws();
      if (text[p] === '}') {
        p++;
        return obj;
      }
      for (;;) {
        ws();
        const keyStart = p;
        let depth = 0;
        while (p < text.length) {
          const c = text[p];
          if (c === '"' || c === "'") {
            const q = readQuoted(text, p, line, 'main.toml');
            p = q.end;
            continue;
          }
          if (c === '.' && depth === 0) {
            p++;
            continue;
          }
          if (c === '=' && depth === 0) break;
          if (c === '[' || c === '{') depth++;
          else if (c === ']' || c === '}') depth--;
          if (depth < 0) fail("tabella inline non valida: manca '}'");
          p++;
        }
        if (text[p] !== '=') fail("tabella inline non valida: atteso '='");
        const keyText = text.slice(keyStart, p).trim();
        if (!keyText) fail('chiave mancante nella tabella inline');
        p++;
        const val = parseValue();
        setTomlPath(obj, tomlKeyParts(keyText, line), val, line);
        ws();
        if (text[p] === ',') {
          p++;
          ws();
          if (text[p] === '}') {
            p++;
            return obj;
          }
          continue;
        }
        if (text[p] === '}') {
          p++;
          return obj;
        }
        fail("tabella inline non valida: attesa ',' o '}'");
      }
    }
    const start = p;
    while (p < text.length && !/[\s,\]}]/.test(text[p])) p++;
    const tok = text.slice(start, p);
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (/^[+-]?(inf|nan)$/.test(tok)) return tok.includes('nan') ? NaN : tok.startsWith('-') ? -Infinity : Infinity;
    const clean = tok.replace(/_/g, '');
    if (/^0x[0-9a-fA-F]+$/.test(clean)) return parseInt(clean.slice(2), 16);
    if (/^0o[0-7]+$/.test(clean)) return parseInt(clean.slice(2), 8);
    if (/^0b[01]+$/.test(clean)) return parseInt(clean.slice(2), 2);
    if (/^[+-]?\d+$/.test(clean)) return parseInt(clean, 10);
    if (/^[+-]?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(clean)) return Number(clean);
    if (/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(tok) || /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(tok)) return tok;
    fail(`valore non valido '${tok}'`);
    return undefined;
  };
  const value = parseValue();
  ws();
  if (p < text.length) fail(`caratteri inattesi dopo il valore: '${text.slice(p).trim()}'`);
  return value;
}

function setTomlPath(table, parts, value, line) {
  let cur = table;
  for (let k = 0; k < parts.length - 1; k++) {
    const key = parts[k];
    if (!Object.prototype.hasOwnProperty.call(cur, key)) cur[key] = {};
    const next = cur[key];
    if (Array.isArray(next)) cur = next[next.length - 1];
    else if (next && typeof next === 'object') cur = next;
    else failToml(line, `la chiave '${key}' è già definita come valore e non può contenere altre chiavi`);
  }
  const last = parts[parts.length - 1];
  if (Object.prototype.hasOwnProperty.call(cur, last)) failToml(line, `chiave '${parts.join('.')}' già definita`);
  cur[last] = value;
}

function tomlNeedsMore(text) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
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
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return quote !== null || depth > 0;
}

export function parseToml(src) {
  const rawLines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const root = {};
  let current = root;
  const declared = new Set();
  const arrayTables = new Set();
  let i = 0;
  while (i < rawLines.length) {
    const no = i + 1;
    const line = stripTomlComment(rawLines[i]).trim();
    if (!line) {
      i++;
      continue;
    }
    if (line[0] === '[') {
      const isArr = line.startsWith('[[');
      const m = isArr ? /^\[\[\s*(.+?)\s*\]\]$/.exec(line) : /^\[\s*(.+?)\s*\]$/.exec(line);
      if (!m) failToml(no, isArr ? 'intestazione di tabella [[...]] non valida' : 'intestazione di tabella [...] non valida');
      if (isArr && !line.endsWith(']]')) failToml(no, 'intestazione di tabella [[...]] non valida');
      const parts = tomlKeyParts(m[1], no);
      let cur = root;
      for (let k = 0; k < parts.length - 1; k++) {
        const key = parts[k];
        if (!Object.prototype.hasOwnProperty.call(cur, key)) cur[key] = {};
        const next = cur[key];
        if (Array.isArray(next)) cur = next[next.length - 1];
        else if (next && typeof next === 'object') cur = next;
        else failToml(no, `'${key}' è già definita come valore e non può essere una tabella`);
      }
      const last = parts[parts.length - 1];
      const full = parts.join('.');
      if (isArr) {
        if (!Object.prototype.hasOwnProperty.call(cur, last)) cur[last] = [];
        if (!Array.isArray(cur[last])) failToml(no, `'${last}' è già definita come tabella e non come lista di tabelle`);
        const fresh = {};
        cur[last].push(fresh);
        current = fresh;
        arrayTables.add(full);
      } else {
        if (Object.prototype.hasOwnProperty.call(cur, last)) {
          const existing = cur[last];
          if (Array.isArray(existing)) failToml(no, `'${last}' è una lista di tabelle: usa [[${full}]]`);
          if (declared.has(full)) failToml(no, `tabella [${full}] già definita`);
          current = existing;
        } else {
          cur[last] = {};
          current = cur[last];
        }
        declared.add(full);
      }
      i++;
      continue;
    }
    const eq = (() => {
      let quote = null;
      for (let k = 0; k < line.length; k++) {
        const ch = line[k];
        if (quote) {
          if (quote === '"' && ch === '\\') k++;
          else if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '=') return k;
      }
      return -1;
    })();
    if (eq < 0) failToml(no, `atteso 'chiave = valore' ma trovato '${line}'`);
    const keyText = line.slice(0, eq).trim();
    if (!keyText) failToml(no, "chiave mancante prima di '='");
    const parts = tomlKeyParts(keyText, no);
    let valueText = line.slice(eq + 1).trim();
    if (!valueText) failToml(no, "valore mancante dopo '='");
    while (tomlNeedsMore(valueText) && i + 1 < rawLines.length) {
      i++;
      valueText += '\n' + stripTomlComment(rawLines[i]);
    }
    if (tomlNeedsMore(valueText)) failToml(no, 'valore non chiuso (stringa o parentesi mancante)');
    const value = tomlValueParser(valueText, no);
    setTomlPath(current, parts, value, no);
    i++;
  }
  return root;
}

export async function runYaml(code, io) {
  try {
    const value = parseYaml(code);
    const json = JSON.stringify(value === undefined ? null : value, null, 2);
    for (const line of json.split('\n')) io.push('log', line);
    io.push('log', '');
    io.push('log', 'YAML valido: conversione in JSON riuscita.');
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
}

export async function runToml(code, io) {
  try {
    const value = parseToml(code);
    const json = JSON.stringify(value, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v), 2);
    for (const line of json.split('\n')) io.push('log', line);
    io.push('log', '');
    io.push('log', 'TOML valido: conversione in JSON riuscita.');
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
}

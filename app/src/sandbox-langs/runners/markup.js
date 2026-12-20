import { LangError } from '../clike.js';

function compileErr(file, line, message) {
  return new LangError(`${file}:${line}: errore: ${message}`, 'compile', 0);
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function mdInline(text) {
  const codes = [];
  let s = String(text).replace(/`([^`]+)`/g, (m, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1">');
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_([^_\s][^_]*)_(?![A-Za-z0-9])/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
  return s;
}

function renderMarkdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const isBlank = (l) => /^\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const size = fence[1].length;
      const lang = fence[2];
      const startLine = i + 1;
      const closeRe = new RegExp(`^\\s*${marker}{${size},}\\s*$`);
      const body = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        if (closeRe.test(lines[i])) {
          closed = true;
          i++;
          break;
        }
        body.push(lines[i]);
        i++;
      }
      if (!closed) throw compileErr('main.md', startLine, 'blocco di codice non chiuso');
      const cls = lang ? ` class="language-${lang}"` : '';
      out.push(`<pre><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (isBlank(line)) {
      i++;
      continue;
    }
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${mdInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted = [];
      while (i < lines.length && !isBlank(lines[i]) && /^\s*>/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote><p>${mdInline(quoted.join(' '))}</p></blockquote>`);
      continue;
    }
    const ul = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s{0,3}\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const ordered = !!ol;
      const re = ordered ? /^\s{0,3}\d+[.)]\s+(.*)$/ : /^\s{0,3}[-*+]\s+(.*)$/;
      const items = [];
      while (i < lines.length) {
        const m = re.exec(lines[i]);
        if (m) {
          items.push(m[1]);
          i++;
          continue;
        }
        if (isBlank(lines[i])) break;
        if (/^\s{2,}\S/.test(lines[i]) && items.length) {
          items[items.length - 1] += ' ' + lines[i].trim();
          i++;
          continue;
        }
        break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>`);
      for (const it of items) out.push(`  <li>${mdInline(it.trim())}</li>`);
      out.push(`</${tag}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && !isBlank(lines[i])) {
      const l = lines[i];
      if (para.length && (/^\s*(```+|~~~+)/.test(l) || /^\s*#{1,6}\s/.test(l) || /^\s*>/.test(l) || /^\s{0,3}[-*+]\s+/.test(l) || /^\s{0,3}\d+[.)]\s+/.test(l) || /^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l))) break;
      para.push(l.trim());
      i++;
    }
    out.push(`<p>${mdInline(para.join(' '))}</p>`);
  }
  return out;
}

export async function runMarkdown(code, io) {
  try {
    const html = renderMarkdown(code);
    for (const line of html) io.push('log', line);
    io.push('log', `Markdown convertito in HTML: ${html.length} righe.`);
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
}

function stripCssComments(src) {
  let out = '';
  let line = 1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\n') line++;
    if (ch === '/' && src[i + 1] === '*') {
      const start = line;
      let j = i + 2;
      let closed = false;
      while (j < src.length) {
        if (src[j] === '\n') line++;
        if (src[j] === '*' && src[j + 1] === '/') {
          closed = true;
          j += 2;
          break;
        }
        j++;
      }
      if (!closed) throw compileErr('main.css', start, 'commento non chiuso');
      out += ' ';
      i = j - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function parseCss(src) {
  const text = stripCssComments(String(src).replace(/\r\n?/g, '\n'));
  let pos = 0;
  const lineAt = (p) => {
    let n = 1;
    for (let i = 0; i < p && i < text.length; i++) if (text[i] === '\n') n++;
    return n;
  };
  const fail = (p, msg) => {
    throw compileErr('main.css', lineAt(p), msg);
  };
  const skipWs = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  };
  const readUntil = (stops) => {
    const start = pos;
    let quote = null;
    let paren = 0;
    while (pos < text.length) {
      const ch = text[pos];
      if (quote) {
        if (ch === '\\') pos++;
        else if (ch === quote) quote = null;
        pos++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        pos++;
        continue;
      }
      if (ch === '(') paren++;
      else if (ch === ')') paren = Math.max(0, paren - 1);
      if (paren === 0 && stops.includes(ch)) break;
      pos++;
    }
    return text.slice(start, pos).trim();
  };
  const stats = { rules: 0, decls: 0 };
  const out = [];
  const parseBlock = (depth, top) => {
    for (;;) {
      skipWs();
      if (pos >= text.length) {
        if (!top) fail(pos, "atteso '}'");
        return;
      }
      if (text[pos] === '}') {
        if (top) fail(pos, "'} ' inatteso");
        return;
      }
      if (text[pos] === ';') {
        pos++;
        continue;
      }
      const start = pos;
      const prelude = readUntil(['{', '}', ';', '\n']);
      if (!prelude) {
        if (text[pos] === ';') {
          pos++;
          continue;
        }
        fail(pos, 'selettore o proprietà attesa');
      }
      skipWs();
      if (text[pos] === '{') {
        pos++;
        const isAt = prelude.startsWith('@');
        out.push(`${'  '.repeat(depth)}${prelude.replace(/\s+/g, ' ')} {`);
        if (isAt && /^@(media|supports|document|layer|container|keyframes)\b/i.test(prelude)) {
          parseBlock(depth + 1, false);
        } else {
          parseDecls(depth + 1);
        }
        skipWs();
        if (text[pos] !== '}') fail(pos, "atteso '}' per chiudere il blocco");
        pos++;
        out.push(`${'  '.repeat(depth)}}`);
        if (!isAt) stats.rules++;
        continue;
      }
      if (text[pos] === ';' && prelude.startsWith('@')) {
        pos++;
        out.push(`${'  '.repeat(depth)}${prelude.replace(/\s+/g, ' ')};`);
        continue;
      }
      if (text[pos] === ';' || text[pos] === '}') {
        fail(start, `dichiarazione non valida '${prelude}': manca ':' o il blocco '{'`);
      }
      if (!top) {
        fail(start, `dichiarazione non valida '${prelude}': manca ':'`);
      }
      fail(start, `regola non valida '${prelude}': manca '{'`);
    }
  };
  const parseDecls = (depth) => {
    for (;;) {
      skipWs();
      if (pos >= text.length) fail(pos, "atteso '}'");
      if (text[pos] === '}') return;
      if (text[pos] === ';') {
        pos++;
        continue;
      }
      const start = pos;
      const prop = readUntil([':', '{', '}', ';', '\n']);
      skipWs();
      if (text[pos] !== ':') {
        if (text[pos] === '{') fail(start, `selettore annidato non supportato in questa sandbox ('${prop}')`);
        fail(start, `proprietà '${prop}' senza ':'`);
      }
      if (!/^(--[\w-]+|-?[A-Za-z_][\w-]*)$/.test(prop)) fail(start, `nome di proprietà non valido '${prop}'`);
      pos++;
      const value = readUntil([';', '}', '{']);
      if (text[pos] === '{') fail(pos, `valore non valido per '${prop}'`);
      if (!value) fail(start, `valore mancante per '${prop}'`);
      if (!/^['"]/.test(value) && !/^url\(/i.test(value) && /[{}]/.test(value)) fail(start, `valore non valido per '${prop}'`);
      const semi = text[pos] === ';';
      if (semi) pos++;
      out.push(`${'  '.repeat(depth)}${prop}: ${value.replace(/\s+/g, ' ')};`);
      stats.decls++;
      if (!semi) {
        skipWs();
        if (text[pos] === '}') return;
        if (pos < text.length) fail(pos, `atteso ';' dopo '${prop}: ${value}'`);
      }
    }
  };
  parseBlock(0, true);
  return { out, stats };
}

export async function runCss(code, io) {
  try {
    const { out, stats } = parseCss(code);
    for (const line of out) io.push('log', line);
    io.push('log', '');
    io.push('log', `CSS valido: ${stats.rules} ${stats.rules === 1 ? 'regola' : 'regole'}, ${stats.decls} ${stats.decls === 1 ? 'dichiarazione' : 'dichiarazioni'}.`);
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function parseHtml(src) {
  const text = String(src).replace(/\r\n?/g, '\n');
  const stack = [];
  const texts = [];
  let opens = 0;
  let comments = 0;
  let pos = 0;
  const lineAt = (p) => {
    let n = 1;
    for (let i = 0; i < p && i < text.length; i++) if (text[i] === '\n') n++;
    return n;
  };
  const fail = (p, msg) => {
    throw compileErr('main.html', lineAt(p), msg);
  };
  let pending = '';
  const flushText = () => {
    const t = pending.replace(/\s+/g, ' ').trim();
    if (t) texts.push(t);
    pending = '';
  };
  const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var']);
  while (pos < text.length) {
    const lt = text.indexOf('<', pos);
    if (lt < 0) {
      pending += text.slice(pos);
      break;
    }
    if (lt > pos) pending += text.slice(pos, lt);
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) fail(lt, 'commento non chiuso');
      comments++;
      pos = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end < 0) fail(lt, 'sezione CDATA non chiusa');
      pos = end + 3;
      continue;
    }
    if (text[lt + 1] === '!' || text[lt + 1] === '?') {
      const end = text.indexOf('>', lt + 2);
      if (end < 0) fail(lt, 'dichiarazione non chiusa');
      pos = end + 1;
      continue;
    }
    const close = text.indexOf('>', lt + 1);
    const quoteCheck = /^<\/?[A-Za-z][^>]*$/;
    if (close < 0) {
      fail(lt, text[lt + 1] === '/' ? 'tag di chiusura non terminato' : 'tag non terminato');
    }
    const inner = text.slice(lt + 1, close);
    if (quoteCheck.test(text.slice(lt, close)) && /=\s*["'][^"']*$/.test(inner) && !/=\s*("[^"]*"|'[^']*')\s*$/.test(inner)) {
      fail(lt, 'virgolette non chiuse in un attributo');
    }
    if (inner.startsWith('/')) {
      const m = /^\/\s*([A-Za-z][\w:-]*)\s*$/.exec(inner);
      if (!m) fail(lt, 'tag di chiusura non valido');
      const name = m[1].toLowerCase();
      if (VOID_TAGS.has(name)) fail(lt, `il tag <${name}> è vuoto e non va chiuso`);
      if (!stack.length) fail(lt, `tag di chiusura </${name}> senza tag aperto`);
      const top = stack[stack.length - 1];
      if (top.name !== name) fail(lt, `tag di chiusura </${name}> inatteso: il tag aperto è <${top.name}> (riga ${top.line})`);
      stack.pop();
      if (!INLINE_TAGS.has(name)) flushText();
      pos = close + 1;
      continue;
    }
    const nameMatch = /^([A-Za-z][\w:-]*)/.exec(inner);
    if (!nameMatch) fail(lt, 'tag non valido');
    const name = nameMatch[1].toLowerCase();
    let rest = inner.slice(nameMatch[0].length);
    let selfClose = false;
    rest = rest.replace(/\/\s*$/, () => {
      selfClose = true;
      return '';
    });
    let p = 0;
    while (p < rest.length) {
      while (p < rest.length && /\s/.test(rest[p])) p++;
      if (p >= rest.length) break;
      const am = /^([^\s=/>"']+)/.exec(rest.slice(p));
      if (!am) fail(lt, `attributo non valido in <${name}>`);
      const an = am[1];
      p += an.length;
      while (p < rest.length && /\s/.test(rest[p])) p++;
      if (rest[p] === '=') {
        p++;
        while (p < rest.length && /\s/.test(rest[p])) p++;
        const q = rest[p];
        if (q === '"' || q === "'") {
          const endQ = rest.indexOf(q, p + 1);
          if (endQ < 0) fail(lt, `virgolette non chiuse nell'attributo ${an} di <${name}>`);
          p = endQ + 1;
        } else {
          const vm = /^[^\s>"'=<>`]+/.exec(rest.slice(p));
          if (!vm) fail(lt, `valore mancante per l'attributo ${an} di <${name}>`);
          p += vm[0].length;
        }
      }
    }
    opens++;
    pos = close + 1;
    if (!INLINE_TAGS.has(name)) flushText();
    if (name === 'br') pending += ' ';
    if (selfClose || VOID_TAGS.has(name)) continue;
    if (name === 'script' || name === 'style') {
      const closeRe = new RegExp(`</${name}\\s*>`, 'i');
      const m = closeRe.exec(text.slice(pos));
      if (!m) fail(lt, `tag <${name}> non chiuso`);
      if (name === 'style') {
        const css = text.slice(pos, pos + m.index).replace(/\s+/g, ' ').trim();
        if (css) texts.push(css);
      }
      pos = pos + m.index + m[0].length;
      continue;
    }
    stack.push({ name, line: lineAt(lt) });
  }
  flushText();
  if (stack.length) {
    const top = stack[stack.length - 1];
    fail(0, `tag <${top.name}> aperto alla riga ${top.line} e mai chiuso`);
  }
  return { texts, opens, comments };
}

export async function runHtml(code, io) {
  try {
    const { texts, opens } = parseHtml(code);
    for (const t of texts) io.push('log', t);
    io.push('log', '');
    io.push('log', `HTML valido: ${opens} ${opens === 1 ? 'tag' : 'tag'} aperti, struttura bilanciata.`);
    return { ok: true, result: null, error: null, phase: 'run' };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    throw e;
  }
}

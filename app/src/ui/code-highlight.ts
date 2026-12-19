import { languageForFile, specForLang, type LangSpec } from './code-languages';

export type TokenKind = 'kw' | 'type' | 'lit' | 'str' | 'com' | 'num' | 'meta' | 'fn' | 'plain';

export interface Token {
  kind: TokenKind;
  text: string;
}

export const MAX_HIGHLIGHT_CHARS = 160_000;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MARKUP_SOURCE = [
  '(?<com><!--[\\s\\S]*?-->)',
  '(?<meta><!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<!DOCTYPE[^>]*>|<\\?[\\s\\S]*?\\?>)',
  '(?<str>"[^"]*"|\'[^\']*\')',
  '(?<kw><\\/?[A-Za-z][\\w:.-]*|\\/?>)',
  '(?<type>[A-Za-z_:][\\w:.-]*(?=\\s*=))',
].join('|');

const CSS_SOURCE = [
  '(?<com>\\/\\*[\\s\\S]*?\\*\\/)',
  '(?<str>"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\')',
  '(?<meta>@[a-z-]+|!important)',
  '(?<type>--[A-Za-z][\\w-]*|[A-Za-z-][\\w-]*(?=\\s*:))',
  '(?<num>#[0-9a-fA-F]{3,8}\\b|\\b\\d+(?:\\.\\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch|ex|pt|cm|mm|in)?\\b)',
].join('|');

const MARKDOWN_SOURCE = [
  '(?<str>^```[^\\n]*\\n[\\s\\S]*?^```[ \\t]*$|`[^`\\n]+`)',
  '(?<kw>^#{1,6}[ \\t][^\\n]*)',
  '(?<meta>^[ \\t]*>[^\\n]*|^[ \\t]*[-*+][ \\t]+|^[ \\t]*\\d+\\.[ \\t]+)',
  '(?<type>\\[[^\\]\\n]*\\]\\([^)\\n]*\\)|\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__)',
].join('|');

function stringSource(q: string): string {
  const c = esc(q);
  if (q.length === 3) return `${c}[\\s\\S]*?(?:${c}|$)`;
  if (q === '`') return '`(?:\\\\[\\s\\S]|[^`\\\\])*`?';
  return `${c}(?:\\\\[\\s\\S]|[^${c}\\\\])*${c}?`;
}

interface Compiled {
  re: RegExp;
  spec: LangSpec;
  keywords: Set<string>;
  types: Set<string>;
  literals: Set<string>;
}

const CACHE = new Map<string, Compiled | null>();

function compile(spec: LangSpec): Compiled | null {
  const cached = CACHE.get(spec.id);
  if (cached !== undefined) return cached;

  let source: string;
  let flags = 'g';
  if (spec.grammar === 'markup') source = MARKUP_SOURCE;
  else if (spec.grammar === 'css') source = CSS_SOURCE;
  else if (spec.grammar === 'markdown') {
    source = MARKDOWN_SOURCE;
    flags += 'm';
  } else {
    const parts: string[] = [];
    const com: string[] = [];
    for (const [open, close] of spec.blocks) com.push(`${esc(open)}[\\s\\S]*?(?:${esc(close)}|$)`);
    if (spec.lineComments.length > 0) com.push(`(?:${spec.lineComments.map(esc).join('|')})[^\\n]*`);
    if (com.length > 0) parts.push(`(?<com>${com.join('|')})`);
    if (spec.preprocessor) {
      parts.push('(?<pre>^[ \\t]*#[ \\t]*[A-Za-z_]+)');
      flags += 'm';
    }
    if (spec.strings.length > 0) parts.push(`(?<str>${spec.strings.map(stringSource).join('|')})`);
    parts.push('(?<num>\\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)(?:[iu](?:8|16|32|64|128|size)|f(?:32|64)|[uUlLfF]+)?\\b)');
    parts.push('(?<ident>[A-Za-z_$][\\w$]*)');
    source = parts.join('|');
    if (spec.caseInsensitive) flags += 'i';
  }

  let re: RegExp;
  try {
    re = new RegExp(source, flags);
  } catch {
    CACHE.set(spec.id, null);
    return null;
  }
  const lower = spec.caseInsensitive ? (s: string) => s.toLowerCase() : (s: string) => s;
  const built: Compiled = {
    re,
    spec,
    keywords: new Set(spec.keywords.map(lower)),
    types: new Set(spec.types.map(lower)),
    literals: new Set(spec.literals.map(lower)),
  };
  CACHE.set(spec.id, built);
  return built;
}

function nextNonSpace(code: string, from: number): string {
  let i = from;
  while (i < code.length && (code[i] === ' ' || code[i] === '\t')) i++;
  return code[i] ?? '';
}

export function highlightCode(code: string, lang: string): Token[] {
  if (code.length === 0) return [];
  if (code.length > MAX_HIGHLIGHT_CHARS) return [{ kind: 'plain', text: code }];
  const spec = specForLang(lang);
  if (!spec) return [{ kind: 'plain', text: code }];
  const compiled = compile(spec);
  if (!compiled) return [{ kind: 'plain', text: code }];

  const out: Token[] = [];
  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind && kind === 'plain') last.text += text;
    else out.push({ kind, text });
  };

  let last = 0;
  compiled.re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = compiled.re.exec(code)) !== null) {
    if (m[0].length === 0) {
      compiled.re.lastIndex += 1;
      continue;
    }
    if (m.index > last) push('plain', code.slice(last, m.index));
    const groups = m.groups ?? {};
    const raw = m[0];
    let kind: TokenKind = 'plain';
    if (groups.com !== undefined) kind = 'com';
    else if (groups.str !== undefined) kind = 'str';
    else if (groups.num !== undefined) kind = 'num';
    else if (groups.meta !== undefined) kind = 'meta';
    else if (groups.kw !== undefined) kind = 'kw';
    else if (groups.type !== undefined) kind = 'type';
    else if (groups.pre !== undefined) kind = 'meta';
    else if (groups.ident !== undefined) {
      const lw = spec.caseInsensitive ? raw.toLowerCase() : raw;
      if (compiled.keywords.has(lw)) kind = 'kw';
      else if (compiled.literals.has(lw)) kind = 'lit';
      else if (compiled.types.has(lw)) kind = 'type';
      else if (nextNonSpace(code, m.index + raw.length) === '(') kind = 'fn';
      else kind = 'plain';
    }
    push(kind, raw);
    last = m.index + raw.length;
  }
  if (last < code.length) push('plain', code.slice(last));
  return out;
}

export function langForPath(path: string): string {
  return languageForFile(path)?.id ?? 'text';
}

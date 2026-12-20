import { runCompiledDialect } from './runtime.js';
import { LangError } from './clike.js';
import { rust } from './rust.js';
import { c } from './c.js';
import { java } from './java.js';
import { csharp } from './csharp.js';
import { go } from './go.js';
import { kotlin } from './kotlin.js';
import { swift } from './swift.js';
import { dart } from './dart.js';
import { scala } from './scala.js';
import { zig } from './zig.js';
import { php } from './php.js';
import { runLua } from './runners/lua.js';
import { runMarkdown, runCss, runHtml } from './runners/markup.js';
import { runYaml, runToml } from './runners/config.js';
import { runSql } from './runners/sql.js';
import { runAsm } from './runners/asm.js';
import { runRuby } from './runners/ruby.js';
import { runR } from './runners/r.js';
import { runPerl } from './runners/perl.js';
import { runElixir } from './runners/elixir.js';
import { runHaskell } from './runners/haskell.js';

const DIALECTS = { rust, c, java, csharp, go, kotlin, swift, dart, scala, zig, php };
const RUNNERS = { lua: runLua, markdown: runMarkdown, css: runCss, html: runHtml, yaml: runYaml, toml: runToml, sql: runSql, asm: runAsm, ruby: runRuby, r: runR, perl: runPerl, elixir: runElixir, haskell: runHaskell };

export function normalizeId(lang) {
  const id = String(lang || '').toLowerCase().trim();
  if (id === 'python' || id === 'python3') return 'py';
  if (id === 'javascript') return 'js';
  if (id === 'typescript') return 'ts';
  if (id === 'c++') return 'cpp';
  if (id === 'c#' || id === 'cs') return 'csharp';
  if (id === 'golang') return 'go';
  if (id === 'md') return 'markdown';
  if (id === 'yml') return 'yaml';
  if (id === 'sh' || id === 'shell') return 'bash';
  if (id === 'htm') return 'html';
  if (id === 'rs') return 'rust';
  return id;
}

export function getDialect(lang) {
  return DIALECTS[normalizeId(lang)] || null;
}

export function langIds() {
  return [...Object.keys(DIALECTS), ...Object.keys(RUNNERS)];
}

export function hasLang(lang) {
  const id = normalizeId(lang);
  return Object.prototype.hasOwnProperty.call(DIALECTS, id) || Object.prototype.hasOwnProperty.call(RUNNERS, id);
}

export async function runLang(lang, code, io) {
  const id = normalizeId(lang);
  const safeIo = {
    push: (level, text) => io && io.push ? io.push(level, text) : undefined,
    input: (kind, prompt) => (io && io.input ? io.input(kind, prompt) : Promise.resolve(null)),
    stdin: io && io.stdin ? io.stdin : '',
  };
  try {
    if (Object.prototype.hasOwnProperty.call(RUNNERS, id)) {
      const runner = RUNNERS[id];
      return await runner(String(code == null ? '' : code), safeIo);
    }
    const dialect = DIALECTS[id];
    if (!dialect) {
      return { ok: false, result: null, error: `Linguaggio non supportato nella sandbox: ${lang}`, phase: 'compile' };
    }
    const res = await runCompiledDialect(dialect, String(code == null ? '' : code), safeIo);
    return { ok: res.ok, result: res.result, error: res.error, phase: res.phase };
  } catch (e) {
    if (e instanceof LangError) return { ok: false, result: null, error: e.message, phase: e.phase };
    return { ok: false, result: null, error: e && e.message ? e.message : String(e), phase: 'run' };
  }
}

export const run = runLang;

/**
 * Genera src/i18n_data.rs dal file TypeScript ../app/src/ui/i18n.ts.
 * Uso: node tools/gen-i18n.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
const tsPath = path.resolve(here, '..', '..', 'app', 'src', 'ui', 'i18n.ts');
const outPath = path.resolve(here, '..', 'src', 'i18n_data.rs');

const ts = readFileSync(tsPath, 'utf8');
const tsPkg = await import(pathToFileURL(path.resolve(here, '..', '..', 'app', 'node_modules', 'typescript', 'lib', 'typescript.js')).href);
const mod = tsPkg.default ?? tsPkg;
const { outputText } = mod.transpileModule(ts, {
  compilerOptions: { module: mod.ModuleKind.ESNext, target: mod.ScriptTarget.ES2020 },
});
const code = outputText.replace(/^export\s+/gm, '');
const sandbox = {};
vm.runInNewContext(`${code}\n;globalThis.__out = { WORLD_LANGUAGES, FEATURED_LANGUAGE_CODES, IT, EN, PARTIAL_DICTS };`, sandbox);
const { WORLD_LANGUAGES, FEATURED_LANGUAGE_CODES, IT, EN, PARTIAL_DICTS } = sandbox.__out;

const RTL_BASES = new Set(['ar', 'dv', 'fa', 'he', 'iw', 'ku', 'ps', 'sd', 'ug', 'ur', 'yi']);
const rtlOf = (c) => RTL_BASES.has(c.toLowerCase().split('-')[0]);

/** Stringa letterale Rust valida */
function rs(s) {
  return JSON.stringify(String(s)).replace(/\\u([0-9a-fA-F]{4})/g, '\\u{$1}');
}

const keys = Object.keys(EN);
const lines = [];
lines.push('// File generato automaticamente da tools/gen-i18n.mjs — non modificare a mano.');
lines.push('// Sorgente: app/src/ui/i18n.ts');
lines.push('');
lines.push('pub struct Lang {');
lines.push("    pub code: &'static str,");
lines.push("    pub native: &'static str,");
lines.push("    pub english: &'static str,");
lines.push('    pub rtl: bool,');
lines.push('}');
lines.push('');
lines.push('pub static WORLD_LANGUAGES: &[Lang] = &[');
for (const l of WORLD_LANGUAGES) {
  lines.push(`    Lang { code: ${rs(l.code)}, native: ${rs(l.native)}, english: ${rs(l.english)}, rtl: ${rtlOf(l.code)} },`);
}
lines.push('];');
lines.push('');
lines.push("pub static FEATURED_LANGUAGE_CODES: &[&str] = &[");
for (const c of FEATURED_LANGUAGE_CODES) lines.push(`    ${rs(c)},`);
lines.push('];');
lines.push('');
lines.push("#[allow(dead_code)] // elenco completo delle chiavi, utile per controlli e strumenti esterni");
lines.push("pub static I18N_KEYS: &[&str] = &[");
for (const k of keys) lines.push(`    ${rs(k)},`);
lines.push('];');
lines.push('');
lines.push("pub static IT: &[(&str, &str)] = &[");
for (const k of keys) lines.push(`    (${rs(k)}, ${rs(IT[k] ?? '')}),`);
lines.push('];');
lines.push('');
lines.push("pub static EN: &[(&str, &str)] = &[");
for (const k of keys) lines.push(`    (${rs(k)}, ${rs(EN[k] ?? '')}),`);
lines.push('];');
lines.push('');
lines.push("pub static PARTIAL_DICTS: &[(&str, &[(&str, &str)])] = &[");
for (const [lang, dict] of Object.entries(PARTIAL_DICTS)) {
  lines.push(`    (${rs(lang)}, &[`);
  for (const [k, v] of Object.entries(dict)) lines.push(`        (${rs(k)}, ${rs(v)}),`);
  lines.push('    ]),');
}
lines.push('];');
lines.push('');

writeFileSync(outPath, lines.join('\n'), 'utf8');
console.log(`Generato ${outPath}: ${WORLD_LANGUAGES.length} lingue, ${keys.length} chiavi, ${Object.keys(PARTIAL_DICTS).length} dizionari parziali`);

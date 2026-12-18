#!/usr/bin/env node
/**
 * Costruisce un file `.axplugin` da una cartella di sorgenti:
 *
 *   node tools/build-plugin.mjs plugins/examples/oscura-numeri [--out plugins/dist]
 *
 * La cartella contiene `plugin.json` (i metadati, senza il campo «wasm») e, per i filtri,
 * `module.wat` (WebAssembly in forma testuale) oppure `module.wasm` già compilato.
 * Per i temi basta `plugin.json`. Il WAT si compila con `wabt` (dipendenza di sviluppo di app/).
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function buildPlugin(dir) {
  const meta = JSON.parse(await readFile(path.join(dir, 'plugin.json'), 'utf8'));
  if (meta.kind !== 'filter') return { id: meta.id, text: `${JSON.stringify(meta, null, 2)}\n` };
  let wasm;
  const wat = await readFile(path.join(dir, 'module.wat'), 'utf8').catch(() => null);
  if (wat !== null) {
    const require = createRequire(path.join(here, '..', 'app', 'package.json'));
    const wabt = await (await import(require.resolve('wabt'))).default();
    const module = wabt.parseWat('module.wat', wat);
    module.validate();
    wasm = Buffer.from(module.toBinary({ log: false, write_debug_names: false }).buffer);
  } else {
    wasm = await readFile(path.join(dir, 'module.wasm'));
  }
  const out = { ...meta, wasm: wasm.toString('base64') };
  // Il campo «wasm» in coda: il resto del file si legge a occhio.
  const { wasm: w, ...rest } = out;
  return { id: meta.id, text: `${JSON.stringify({ ...rest, wasm: w }, null, 2)}\n`, wasm };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  const outIndex = args.indexOf('--out');
  const outDir = outIndex >= 0 ? args[outIndex + 1] : path.join(here, '..', 'plugins', 'dist');
  if (!dir) {
    console.error('Uso: node tools/build-plugin.mjs <cartella-del-plugin> [--out <cartella>]');
    process.exit(2);
  }
  const { id, text, wasm } = await buildPlugin(path.resolve(dir));
  await mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `${id}.axplugin`);
  await writeFile(file, text);
  console.log(`${file}${wasm ? ` (modulo: ${wasm.length} byte)` : ' (tema)'}`);
}

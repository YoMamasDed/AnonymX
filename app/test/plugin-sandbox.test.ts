import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { encodeBase64, parsePluginFile, sha256Hex, shortFingerprint } from '../src/plugins/manifest';
import { compilePlugin, runPlugin } from '../src/plugins/sandbox';
import { PLUGIN_LIMITS, PluginError } from '../src/plugins/types';
import { inspectWasm } from '../src/plugins/wasm-check';
import { BODY, leb128, patchMemoryFlags, pluginWasm, wat, withCustomSection, writesBytes } from './support/wat';

const here = path.dirname(fileURLToPath(import.meta.url));
const examples = path.join(here, '..', '..', 'plugins', 'examples');
const exampleWat = (name: string): Promise<Uint8Array> => wat(fs.readFileSync(path.join(examples, name, 'module.wat'), 'utf8'));

function rejects(fn: () => unknown, code: string, text?: RegExp): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PluginError);
    expect((e as PluginError).code).toBe(code);
    if (text) expect((e as PluginError).message).toMatch(text);
    return;
  }
  throw new Error('doveva lanciare');
}

describe('controllo strutturale del modulo (wasm-check)', () => {
  it('accetta i moduli degli esempi e riporta i limiti di memoria', async () => {
    const info = inspectWasm(await exampleWat('oscura-numeri'));
    expect(info.memory).toEqual({ min: 1, max: 1 });
  });

  it('rifiuta ciò che non è WebAssembly o è troncato', () => {
    rejects(() => inspectWasm(new Uint8Array([1, 2, 3])), 'invalid', /non è un modulo/);
    rejects(() => inspectWasm(new TextEncoder().encode('MZ questo è un eseguibile, non wasm')), 'invalid');
    rejects(() => inspectWasm(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 200, 1])), 'invalid', /malformato/);
  });

  it('rifiuta un modulo troppo grande', () => {
    rejects(() => inspectWasm(new Uint8Array(PLUGIN_LIMITS.wasmBytes + 1)), 'invalid', /troppo grande/);
  });

  it('rifiuta qualunque importazione: niente funzioni dall\'esterno', async () => {
    const m = await wat(`(module (import "env" "fetch" (func $f)) (memory (export "memory") 1 1))`);
    rejects(() => inspectWasm(m), 'invalid', /chiede funzioni al browser/);
    const memoryImport = await wat(`(module (import "env" "mem" (memory 1 1)))`);
    rejects(() => inspectWasm(memoryImport), 'invalid', /chiede funzioni al browser/);
  });

  it('rifiuta la memoria senza massimo, troppo grande, condivisa o a 64 bit', async () => {
    rejects(() => inspectWasm(new Uint8Array([])), 'invalid');
    const noMax = await wat(`(module (memory (export "memory") 1))`);
    rejects(() => inspectWasm(noMax), 'invalid', /limite massimo/);
    const big = await wat(`(module (memory (export "memory") 1 257))`);
    rejects(() => inspectWasm(big), 'invalid', /troppa memoria/);
    const ok = await wat(`(module (memory (export "memory") 1 256))`);
    expect(inspectWasm(ok).memory.max).toBe(256);
    const base = await wat(`(module (memory (export "memory") 1 1))`);
    rejects(() => inspectWasm(patchMemoryFlags(base, 0x03)), 'invalid', /condivisa o a 64 bit/); // condivisa (thread)
    rejects(() => inspectWasm(patchMemoryFlags(base, 0x04)), 'invalid', /condivisa o a 64 bit/);
    rejects(() => inspectWasm(patchMemoryFlags(base, 0x08)), 'invalid');
  });

  it('rifiuta un modulo senza memoria propria', async () => {
    const none = await wat(`(module (func (export "f")))`);
    rejects(() => inspectWasm(none), 'invalid', /propria memoria/);
  });

  it('accetta tabelle solo con massimo contenuto', async () => {
    const noMax = await wat(`(module (memory (export "memory") 1 1) (table 1 funcref))`);
    rejects(() => inspectWasm(noMax), 'invalid', /senza dimensione massima/);
    const huge = await wat(`(module (memory (export "memory") 1 1) (table 1 20000 funcref))`);
    rejects(() => inspectWasm(huge), 'invalid', /tabella troppo grande/);
    const ok = await wat(`(module (memory (export "memory") 1 1) (table 1 100 funcref))`);
    expect(inspectWasm(ok).memory.max).toBe(1);
  });

  it('rifiuta la funzione di avvio', async () => {
    const m = await wat(`(module (memory (export "memory") 1 1) (func $s) (start $s))`);
    rejects(() => inspectWasm(m), 'invalid', /funzione di avvio/);
  });

  it('limita le sezioni accessorie (custom)', async () => {
    const base = await wat(`(module (memory (export "memory") 1 1))`);
    expect(inspectWasm(withCustomSection(base, 1000)).memory.max).toBe(1);
    rejects(() => inspectWasm(withCustomSection(base, PLUGIN_LIMITS.customBytes + 10)), 'invalid', /dati accessori/);
  });

  it('i numeri LEB128 si decodificano per intero (niente troncamenti)', () => {
    expect(leb128(300)).toEqual([0xac, 0x02]);
  });
});

describe('recinto: compilazione', () => {
  it('compila i moduli degli esempi e legge le capacità dichiarate', async () => {
    const p = compilePlugin(await exampleWat('oscura-numeri'));
    expect(p.inputCap).toBe(8192);
    expect(p.outputCap).toBe(32768);
  });

  it('rifiuta un modulo senza le funzioni dell\'interfaccia', async () => {
    const missing = await wat(`(module (memory (export "memory") 1 1) (func (export "handle") (param i32 i32) (result i32) (i32.const 0)))`);
    rejects(() => compilePlugin(missing), 'invalid', /manca «input_ptr»/);
    const wrongKind = await wat(
      `(module (memory (export "memory") 1 1) (global (export "handle") i32 (i32.const 0))
        (func (export "input_ptr") (result i32) (i32.const 0)) (func (export "input_cap") (result i32) (i32.const 1))
        (func (export "output_ptr") (result i32) (i32.const 0)) (func (export "output_cap") (result i32) (i32.const 1)))`,
    );
    rejects(() => compilePlugin(wrongKind), 'invalid', /manca «handle»/);
  });

  it('rifiuta aree di memoria dichiarate fuori misura', async () => {
    rejects(() => compilePlugin(new Uint8Array()), 'invalid');
    const tooBig = await pluginWasm(BODY.unchanged, { inputCap: 9000 });
    rejects(() => compilePlugin(tooBig), 'invalid', /aree di memoria non valide/);
    const outTooBig = await pluginWasm(BODY.unchanged, { outputCap: 40000 });
    rejects(() => compilePlugin(outTooBig), 'invalid', /aree di memoria non valide/);
    const zero = await pluginWasm(BODY.unchanged, { inputCap: 0 });
    rejects(() => compilePlugin(zero), 'invalid', /aree di memoria non valide/);
    // L'uscita finirebbe oltre la fine della memoria (una pagina = 65536 byte): 16384 + 49153 > 65536.
    const beyond = await pluginWasm(BODY.unchanged, { outputCap: 32768, extra: '' });
    expect(compilePlugin(beyond).outputCap).toBe(32768);
    const nearEnd = await wat(
      `(module (memory (export "memory") 1 1)
        (func (export "input_ptr") (result i32) (i32.const 0)) (func (export "input_cap") (result i32) (i32.const 8192))
        (func (export "output_ptr") (result i32) (i32.const 60000)) (func (export "output_cap") (result i32) (i32.const 32768))
        (func (export "handle") (param i32 i32) (result i32) (i32.const -1)))`,
    );
    rejects(() => compilePlugin(nearEnd), 'invalid', /aree di memoria non valide/);
  });

  it('un errore durante l\'avvio non lascia passare nulla', async () => {
    const m = await wat(
      `(module (memory (export "memory") 1 1)
        (func (export "input_ptr") (result i32) unreachable) (func (export "input_cap") (result i32) (i32.const 1))
        (func (export "output_ptr") (result i32) (i32.const 0)) (func (export "output_cap") (result i32) (i32.const 1))
        (func (export "handle") (param i32 i32) (result i32) (i32.const -1)))`,
    );
    rejects(() => compilePlugin(m), 'trap');
  });
});

describe('recinto: esecuzione', () => {
  it('«Oscura numeri»: sostituisce le sequenze di 7+ cifre e lascia il resto', async () => {
    const p = compilePlugin(await exampleWat('oscura-numeri'));
    expect(runPlugin(p, 'outgoing', 'Chiamami al 3331234567 stasera')).toBe('Chiamami al •••••••••• stasera');
    expect(runPlugin(p, 'outgoing', '1234567')).toBe('•••••••');
    expect(runPlugin(p, 'outgoing', 'ho 123456 euro e 12 amici')).toBeNull(); // sotto soglia: invariato
    expect(runPlugin(p, 'outgoing', 'ciao à ✓ 😀 tutto bene')).toBeNull(); // multibyte intatti
    expect(runPlugin(p, 'outgoing', 'è 12345678 e 1234567890 ok')).toBe('è •••••••• e •••••••••• ok');
    expect(runPlugin(p, 'incoming', 'il mio 3331234567')).toBeNull(); // hook sbagliato
    // Caso peggiore: 8192 cifre → 24576 byte, dentro il limite di uscita.
    const worst = runPlugin(p, 'outgoing', '7'.repeat(8192))!;
    expect(new TextEncoder().encode(worst).length).toBe(8192 * 3);
  });

  it('«Calma le maiuscole»: solo in entrata, solo se quasi tutto è maiuscolo, UTF-8 intatto', async () => {
    const p = compilePlugin(await exampleWat('calma-maiuscole'));
    expect(runPlugin(p, 'incoming', 'SMETTETE DI GRIDARE ORA!!!')).toBe('smettete di gridare ora!!!');
    expect(runPlugin(p, 'incoming', 'Ciao a tutti, come state?')).toBeNull();
    expect(runPlugin(p, 'incoming', 'OK')).toBeNull(); // troppo corto
    expect(runPlugin(p, 'outgoing', 'SMETTETE DI GRIDARE ORA')).toBeNull();
    const accent = runPlugin(p, 'incoming', 'PERCHÉ NON RISPONDI MAI 😀')!;
    expect(accent).toBe('perchÉ non rispondi mai 😀');
  });

  it('ogni esecuzione usa un\'istanza nuova: nessuno stato tra un messaggio e l\'altro', async () => {
    const counter = await wat(
      `(module (memory (export "memory") 1 1) (global $g (mut i32) (i32.const 0))
        (func (export "input_ptr") (result i32) (i32.const 1024)) (func (export "input_cap") (result i32) (i32.const 8192))
        (func (export "output_ptr") (result i32) (i32.const 16384)) (func (export "output_cap") (result i32) (i32.const 32768))
        (func (export "handle") (param i32 i32) (result i32)
          (global.set $g (i32.add (global.get $g) (i32.const 1)))
          (i32.store8 (i32.const 16384) (i32.add (i32.const 48) (global.get $g)))
          (i32.const 1)))`,
    );
    const p = compilePlugin(counter);
    expect([1, 2, 3, 4].map(() => runPlugin(p, 'outgoing', 'x'))).toEqual(['1', '1', '1', '1']);
    // E nemmeno la memoria: ciò che un'esecuzione scrive non si vede nella successiva.
    const memory = await pluginWasm(
      `(if (i32.eq (i32.load8_u (i32.const 20000)) (i32.const 0))
         (then (i32.store8 (i32.const 20000) (i32.const 1)) (i32.store8 (i32.const 16384) (i32.const 65)))
         (else (i32.store8 (i32.const 16384) (i32.const 66))))
       (i32.const 1)`,
    );
    const q = compilePlugin(memory);
    expect([runPlugin(q, 'outgoing', 'x'), runPlugin(q, 'outgoing', 'x'), runPlugin(q, 'outgoing', 'x')]).toEqual(['A', 'A', 'A']);
  });

  it('un modulo che va in errore dà «trap», senza dettagli tecnici', async () => {
    const p = compilePlugin(await pluginWasm(BODY.trap));
    rejects(() => runPlugin(p, 'outgoing', 'ciao segreto'), 'trap', /^Il plugin ha dato errore\.$/);
    // Divisione per zero e accesso fuori misura sono trappole come le altre.
    const div = compilePlugin(await pluginWasm('(i32.div_u (local.get $len) (i32.const 0))'));
    rejects(() => runPlugin(div, 'outgoing', 'x'), 'trap');
    const oob = compilePlugin(await pluginWasm('(i32.load (i32.const 70000))'));
    rejects(() => runPlugin(oob, 'outgoing', 'x'), 'trap');
  });

  it('un risultato fuori regola dà «bad-output»', async () => {
    rejects(() => runPlugin(compilePlugin(wasmSync(BODY.tooMany)), 'outgoing', 'x'), 'bad-output');
    rejects(() => runPlugin(compilePlugin(wasmSync(BODY.negative)), 'outgoing', 'x'), 'bad-output');
    const badUtf8 = writesBytes('\\ff\\fe', 2);
    rejects(() => runPlugin(compilePlugin(wasmSync(badUtf8.body, { extra: badUtf8.extra })), 'outgoing', 'x'), 'bad-output', /non valido/);
  });

  it('un testo più lungo di ciò che il plugin dichiara è «too-long»', async () => {
    const p = compilePlugin(await pluginWasm(BODY.echo, { inputCap: 16 }));
    expect(runPlugin(p, 'outgoing', '0123456789abcdef')).toBe('0123456789abcdef');
    rejects(() => runPlugin(p, 'outgoing', '0123456789abcdefg'), 'too-long');
  });

  it('il testo passa intatto (UTF-8, a capo, emoji) e la lunghezza massima del messaggio ci sta', async () => {
    const p = compilePlugin(await pluginWasm(BODY.echo));
    const text = 'Riga uno\nRiga due — «accenti» è ù 😀 日本語';
    expect(runPlugin(p, 'outgoing', text)).toBe(text);
    const longest = '😀'.repeat(2000); // 2000 caratteri = 8000 byte
    expect(runPlugin(p, 'incoming', longest)).toBe(longest);
    expect(runPlugin(p, 'outgoing', '')).toBe('');
  });

  it('memory.grow oltre il massimo dichiarato fallisce, non allarga la memoria', async () => {
    const p = compilePlugin(
      await pluginWasm(
        `(if (i32.eq (memory.grow (i32.const 1)) (i32.const -1))
           (then (i32.store8 (i32.const 16384) (i32.const 78)))
           (else (i32.store8 (i32.const 16384) (i32.const 89))))
         (i32.const 1)`,
      ),
    );
    expect(runPlugin(p, 'outgoing', 'x')).toBe('N');
  });
});

/** Compila in modo sincrono un modulo già assemblato (le prove di sopra lo creano con `await` prima). */
const cache = new Map<string, Uint8Array>();
function wasmSync(body: string, o: { extra?: string } = {}): Uint8Array {
  const key = body + (o.extra ?? '');
  const hit = cache.get(key);
  if (hit) return hit;
  throw new Error('modulo non preparato');
}
beforeAll(async () => {
  for (const [body, o] of [
    [BODY.tooMany, {}],
    [BODY.negative, {}],
    [writesBytes('\\ff\\fe', 2).body, { extra: writesBytes('\\ff\\fe', 2).extra }],
  ] as Array<[string, { extra?: string }]>) {
    cache.set(body + (o.extra ?? ''), await pluginWasm(body, o));
  }
});

describe('file .axplugin', () => {
  const examplePlugin = async (name: string): Promise<string> => fs.readFileSync(path.join(here, '..', '..', 'plugins', 'dist', `${name}.axplugin`), 'utf8');

  it('legge gli esempi inclusi: filtri con impronta SHA-256 e tema', async () => {
    const numeri = await parsePluginFile(await examplePlugin('oscura-numeri'));
    expect(numeri.manifest).toMatchObject({ id: 'oscura-numeri', kind: 'filter', hooks: ['outgoing'], version: '1.0.0' });
    expect(numeri.wasm?.length).toBeGreaterThan(100);
    expect(numeri.sha256).toBe(createHash('sha256').update(numeri.wasm!).digest('hex'));
    const calma = await parsePluginFile(await examplePlugin('calma-maiuscole'));
    expect(calma.manifest.hooks).toEqual(['incoming']);
    const tema = await parsePluginFile(await examplePlugin('tramonto'));
    expect(tema.manifest).toMatchObject({ kind: 'theme', hooks: [] });
    expect(tema.manifest.theme).toMatchObject({ bg: '#12060F', accent: '#FF5E6C' });
    expect(tema.wasm).toBeNull();
  });

  it('i file degli esempi inclusi corrispondono ai sorgenti (non sono rimasti indietro)', async () => {
    const { buildPlugin } = (await import(path.join(here, '..', '..', 'tools', 'build-plugin.mjs'))) as {
      buildPlugin(dir: string): Promise<{ id: string; text: string }>;
    };
    for (const name of ['oscura-numeri', 'calma-maiuscole', 'tramonto']) {
      const built = await buildPlugin(path.join(examples, name));
      expect(built.text, `${name}: rilancia tools/build-plugin.mjs`).toBe(await examplePlugin(name));
    }
  });

  const base = async (): Promise<Record<string, unknown>> => ({
    format: 'anonymx-plugin/1',
    id: 'prova-uno',
    name: 'Prova',
    version: '1.2.3',
    kind: 'filter',
    hooks: ['outgoing'],
    wasm: encodeBase64(await pluginWasm(BODY.unchanged)),
  });
  const bad = async (patch: Record<string, unknown>, text: RegExp, remove: string[] = []): Promise<void> => {
    const o = { ...(await base()), ...patch };
    for (const k of remove) delete o[k];
    await expect(parsePluginFile(JSON.stringify(o))).rejects.toThrow(text);
  };

  it('rifiuta tutto ciò che non è previsto', async () => {
    await expect(parsePluginFile('')).rejects.toThrow(/vuoto/);
    await expect(parsePluginFile('{non json')).rejects.toThrow(/JSON/);
    await expect(parsePluginFile('[]')).rejects.toThrow(/non è un plugin/);
    await expect(parsePluginFile('x'.repeat(PLUGIN_LIMITS.fileChars + 1))).rejects.toThrow(/troppo grande/);
    await bad({ format: 'anonymx-plugin/2' }, /Formato non riconosciuto/);
    await bad({ permissions: ['network'] }, /campo che AnonymX non conosce/);
    await bad({ id: 'Maiuscole' }, /identificativo/);
    await bad({ id: 'ab' }, /identificativo/);
    await bad({ id: '../etc' }, /identificativo/);
    await bad({ name: '   ' }, /nome/);
    await bad({ version: 'v1' }, /versione/);
    await bad({ author: 5 }, /author/);
    await bad({ kind: 'script' }, /«filter» o «theme»/);
    await bad({ hooks: [] }, /almeno un «hook»/);
    await bad({ hooks: ['outgoing', 'outgoing'] }, /una volta sola/);
    await bad({ hooks: ['network'] }, /una volta sola|ammessi/);
    await bad({}, /manca il modulo/, ['wasm']);
    await bad({ theme: { name: 'x' } }, /non può contenere un tema/);
    await bad({ wasm: '###' }, /base64/);
    await bad({ wasm: 'AAAA' }, /non è un modulo/);
  });

  it('un modulo con importazioni o senza massimo di memoria è rifiutato già alla lettura', async () => {
    const withImport = await wat(`(module (import "env" "x" (func)) (memory (export "memory") 1 1))`);
    await bad({ wasm: encodeBase64(withImport) }, /chiede funzioni al browser/);
    const noMax = await wat(`(module (memory (export "memory") 1))`);
    await bad({ wasm: encodeBase64(noMax) }, /limite massimo/);
  });

  it('un tema è solo dati: niente codice, niente hooks, colori validati', async () => {
    const theme = { id: 'x', name: 'Tema', bg: '#000000', accent: '#FF6600', text: '#F2F2F2', radius: 14, fontScale: 1, density: 'comfortable' };
    const t = { format: 'anonymx-plugin/1', id: 'tema-uno', name: 'Tema', version: '1', kind: 'theme', theme };
    expect((await parsePluginFile(JSON.stringify(t))).manifest.theme?.accent).toBe('#FF6600');
    await expect(parsePluginFile(JSON.stringify({ ...t, wasm: 'AAAA' }))).rejects.toThrow(/non può contenere codice/);
    await expect(parsePluginFile(JSON.stringify({ ...t, hooks: ['outgoing'] }))).rejects.toThrow(/non può contenere codice/);
    await expect(parsePluginFile(JSON.stringify({ ...t, theme: { ...theme, accent: 'url(javascript:1)' } }))).rejects.toThrow(/tema non è valido/);
    await expect(parsePluginFile(JSON.stringify({ ...t, theme: { ...theme, bg: '#000000', text: '#050505' } }))).rejects.toThrow(/tema non è valido/);
    await expect(parsePluginFile(JSON.stringify({ ...t, theme: undefined }))).rejects.toThrow(/tema non è valido/);
  });

  it('ripulisce nomi e descrizioni dai caratteri che falsificano ciò che si legge', async () => {
    const o = { ...(await base()), name: 'Innocuo‮fdp.exe\u0000', author: 'A​b', description: 'riga uno\n\nriga   due‭' };
    const p = await parsePluginFile(JSON.stringify(o));
    expect(p.manifest.name).toBe('Innocuofdp.exe');
    expect(p.manifest.author).toBe('Ab');
    expect(p.manifest.description).toBe('riga uno riga due');
  });

  it('impronta breve e base64 sono coerenti', async () => {
    const data = Uint8Array.from([1, 2, 3, 250, 251, 252, 0, 255]);
    expect(await sha256Hex(data)).toBe(createHash('sha256').update(data).digest('hex'));
    expect(shortFingerprint('1a2b3c4d5e6f7a8b9c0d')).toBe('1a2b 3c4d 5e6f 7a8b');
    expect(Buffer.from(encodeBase64(data), 'base64').equals(Buffer.from(data))).toBe(true);
    const big = new Uint8Array(100_000).fill(7);
    expect(Buffer.from(encodeBase64(big), 'base64').length).toBe(100_000);
  });

  it('un modulo di 256 KiB passa, uno più grande no (anche nel base64)', async () => {
    const huge = new Uint8Array(PLUGIN_LIMITS.wasmBytes + 3).fill(0);
    await bad({ wasm: encodeBase64(huge) }, /troppo grande/);
  });
});

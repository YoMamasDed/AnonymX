import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { MemoryStorage } from '../src/core/storage';
import { LIMITS } from '../src/domain/types';
import { PluginHost, type PluginHostOptions } from '../src/plugins/host';
import { encodeBase64, parsePluginFile, type ParsedPlugin } from '../src/plugins/manifest';
import { WorkerRunner, type RunnerBudgets, type WorkerFactory } from '../src/plugins/runner';
import { StoragePluginStore, type PluginStore } from '../src/plugins/store';
import { PluginError, type PluginHook } from '../src/plugins/types';
import { nodeWorkers, type NodeWorkers } from './support/plugin-runner';
import { BODY, pluginWasm, wat, writesBytes } from './support/wat';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = (name: string): string => fs.readFileSync(path.join(here, '..', '..', 'plugins', 'dist', `${name}.axplugin`), 'utf8');

let workers: NodeWorkers;
const hosts: PluginHost[] = [];
beforeAll(async () => {
  workers = await nodeWorkers();
});
afterEach(() => {
  while (hosts.length) hosts.pop()!.dispose();
});
afterAll(() => undefined);

async function filter(id: string, hooks: PluginHook[], wasm: Uint8Array, name = id): Promise<ParsedPlugin> {
  return parsePluginFile(JSON.stringify({ format: 'anonymx-plugin/1', id, name, version: '1', kind: 'filter', hooks, wasm: encodeBase64(wasm) }));
}

function make(store: PluginStore | null, extra: Partial<PluginHostOptions> = {}, budgets: RunnerBudgets = { runMs: 400, loadMs: 8000 }) {
  let t = 1000;
  const trouble: Array<[string, string]> = [];
  const changes = { n: 0 };
  const host = new PluginHost({
    store,
    createRunner: () => new WorkerRunner(workers.factory, budgets),
    now: () => t++,
    onChange: () => changes.n++,
    onTrouble: (info, reason) => trouble.push([info.id, reason]),
    ...extra,
  });
  hosts.push(host);
  return { host, trouble, changes };
}
const newStore = (): { storage: MemoryStorage; store: StoragePluginStore } => {
  const storage = new MemoryStorage();
  return { storage, store: new StoragePluginStore(storage) };
};

async function rejection(p: Promise<unknown>): Promise<PluginError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(PluginError);
    return e as PluginError;
  }
  throw new Error('doveva fallire');
}

describe('WorkerRunner con un Worker vero', () => {
  it('esegue e fa rispettare il tempo: un ciclo infinito viene fermato e il Worker ricreato', async () => {
    const runner = new WorkerRunner(workers.factory, { runMs: 250, loadMs: 8000 });
    try {
      await runner.load('eco', await pluginWasm(BODY.echo));
      await runner.load('loop', await pluginWasm(BODY.forever));
      const before = workers.created();
      expect(await runner.run('eco', 'outgoing', 'ciao')).toBe('ciao');
      const started = Date.now();
      const e = await rejection(runner.run('loop', 'outgoing', 'x'));
      expect(e.code).toBe('timeout');
      expect(Date.now() - started).toBeLessThan(2000);
      // Il Worker del ciclo infinito è stato davvero terminato...
      await new Promise((r) => setTimeout(r, 100));
      // ...e il successivo lavoro riparte da uno nuovo, ricaricando il modulo da solo.
      expect(await runner.run('eco', 'outgoing', 'di nuovo')).toBe('di nuovo');
      expect(workers.created()).toBe(before + 1);
    } finally {
      runner.dispose();
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(workers.alive()).toBe(0);
  });

  it('i lavori vanno uno alla volta, nell\'ordine', async () => {
    const runner = new WorkerRunner(workers.factory);
    try {
      await runner.load('eco', await pluginWasm(BODY.echo));
      const out = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((t) => runner.run('eco', 'incoming', t)));
      expect(out).toEqual(['a', 'b', 'c', 'd', 'e']);
    } finally {
      runner.dispose();
    }
  });

  it('un modulo non valido è rifiutato al caricamento e non resta tra quelli noti', async () => {
    const runner = new WorkerRunner(workers.factory);
    try {
      const imp = await wat(`(module (import "env" "f" (func)) (memory (export "memory") 1 1))`);
      expect((await rejection(runner.load('x', imp))).code).toBe('invalid');
      expect((await rejection(runner.run('x', 'outgoing', 'a'))).code).toBe('unavailable');
    } finally {
      runner.dispose();
    }
  });

  it('senza Worker (la fabbrica fallisce) il risultato è «unavailable»; dopo dispose pure', async () => {
    const broken: WorkerFactory = () => {
      throw new Error('niente worker');
    };
    const a = new WorkerRunner(broken);
    expect((await rejection(a.load('x', await pluginWasm(BODY.echo)))).code).toBe('unavailable');
    const b = new WorkerRunner(workers.factory);
    b.dispose();
    expect((await rejection(b.run('x', 'outgoing', 'a'))).code).toBe('unavailable');
  });

  it('i risultati dei plugin non passano da un altro plugin: ogni id ha il suo modulo', async () => {
    const runner = new WorkerRunner(workers.factory);
    try {
      await runner.load('a', await pluginWasm('(i32.store8 (i32.const 16384) (i32.const 65)) (i32.const 1)'));
      await runner.load('b', await pluginWasm('(i32.store8 (i32.const 16384) (i32.const 66)) (i32.const 1)'));
      expect(await runner.run('a', 'outgoing', 'x')).toBe('A');
      expect(await runner.run('b', 'outgoing', 'x')).toBe('B');
      runner.unload('a');
      expect((await rejection(runner.run('a', 'outgoing', 'x'))).code).toBe('unavailable');
      expect(await runner.run('b', 'outgoing', 'x')).toBe('B');
    } finally {
      runner.dispose();
    }
  });
});

describe('PluginHost: installazione e uso', () => {
  it('installa gli esempi, li applica, e dopo una riapertura sono ancora lì (archivio)', async () => {
    const { store } = newStore();
    const first = make(store);
    await first.host.init();
    const numeri = await first.host.install(await parsePluginFile(dist('oscura-numeri')));
    const calma = await first.host.install(await parsePluginFile(dist('calma-maiuscole')));
    expect(numeri).toMatchObject({ id: 'oscura-numeri', enabled: true, kind: 'filter' });
    expect(calma.hooks).toEqual(['incoming']);
    expect(await first.host.outgoing('Il mio numero è 3331234567.')).toBe('Il mio numero è ••••••••••.');
    expect(await first.host.outgoing('niente da oscurare')).toBe('niente da oscurare');
    expect(await first.host.incoming('SMETTETE DI GRIDARE ORA')).toBe('smettete di gridare ora');
    expect(await first.host.incoming('Va tutto bene')).toBe('Va tutto bene');
    expect(first.host.activeCount('outgoing')).toBe(1);
    expect(first.host.activeCount('incoming')).toBe(1);
    first.host.dispose();

    // Nuova «sessione» sullo stesso archivio.
    const second = make(store);
    await second.host.init();
    expect(second.host.list().map((p) => p.id)).toEqual(['oscura-numeri', 'calma-maiuscole']);
    expect(await second.host.outgoing('chiama 12345678')).toBe('chiama ••••••••');
    expect(await second.host.incoming('BASTA CON QUESTO RUMORE')).toBe('basta con questo rumore');
  });

  it('spegnere un filtro lo esclude, riaccenderlo lo riporta; rimuoverlo cancella record e modulo', async () => {
    const { storage, store } = newStore();
    const { host, changes } = make(store);
    await host.init();
    await host.install(await parsePluginFile(dist('oscura-numeri')));
    await host.setEnabled('oscura-numeri', false);
    expect(host.list()[0]!.enabled).toBe(false);
    expect(await host.outgoing('12345678')).toBe('12345678');
    await host.setEnabled('oscura-numeri', true);
    expect(await host.outgoing('12345678')).toBe('••••••••');
    const n = changes.n;
    await host.remove('oscura-numeri');
    expect(changes.n).toBeGreaterThan(n);
    expect(host.list()).toEqual([]);
    expect(await host.outgoing('12345678')).toBe('12345678');
    expect(await storage.count('plugins')).toBe(0);
    expect(await storage.count('plugin-wasm')).toBe(0);
  });

  it('i temi si installano e si elencano; non hanno codice né interruttore', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    const info = await host.install(await parsePluginFile(dist('tramonto')));
    expect(info).toMatchObject({ kind: 'theme', size: 0, theme: { accent: '#FF5E6C' } });
    await expect(host.setEnabled('tramonto', false)).rejects.toThrow(/non trovato/);
    expect(await host.outgoing('ciao')).toBe('ciao');
  });

  it('un aggiornamento (stesso id) sostituisce il modulo e mantiene lo stato acceso/spento', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    await host.install(await filter('lettera', ['outgoing'], await pluginWasm('(i32.store8 (i32.const 16384) (i32.const 65)) (i32.const 1)')));
    expect(await host.outgoing('x')).toBe('A');
    await host.setEnabled('lettera', false);
    await host.install(await filter('lettera', ['outgoing'], await pluginWasm('(i32.store8 (i32.const 16384) (i32.const 66)) (i32.const 1)')));
    expect(host.list()).toHaveLength(1);
    expect(host.list()[0]!.enabled).toBe(false); // era spento: resta spento
    expect(await host.outgoing('x')).toBe('x');
    await host.setEnabled('lettera', true);
    expect(await host.outgoing('x')).toBe('B');
  });

  it('i filtri si applicano in ordine di installazione', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    const append = (ch: number): Promise<Uint8Array> =>
      pluginWasm(`(local $i i32)
        (block $d (loop $c (br_if $d (i32.ge_u (local.get $i) (local.get $len)))
          (i32.store8 (i32.add (i32.const 16384) (local.get $i)) (i32.load8_u (i32.add (i32.const 1024) (local.get $i))))
          (local.set $i (i32.add (local.get $i) (i32.const 1))) (br $c)))
        (i32.store8 (i32.add (i32.const 16384) (local.get $len)) (i32.const ${ch}))
        (i32.add (local.get $len) (i32.const 1))`);
    await host.install(await filter('primo', ['outgoing'], await append(49)));
    await host.install(await filter('secondo', ['outgoing'], await append(50)));
    expect(await host.outgoing('x')).toBe('x12');
  });

  it('si possono installare al massimo 8 plugin; sostituirne uno è sempre possibile', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    const wasm = await pluginWasm(BODY.unchanged);
    for (let i = 0; i < 8; i++) await host.install(await filter(`plugin-${i}`, ['outgoing'], wasm));
    const e = await rejection(host.install(await filter('plugin-9', ['outgoing'], wasm)));
    expect(e.message).toMatch(/Hai già 8 plugin/);
    await host.install(await filter('plugin-3', ['incoming'], wasm));
    expect(host.list()).toHaveLength(8);
    await host.remove('plugin-0');
    await host.install(await filter('plugin-9', ['outgoing'], wasm));
    expect(host.list()).toHaveLength(8);
  });

  it('un modulo che il Worker non accetta non viene salvato', async () => {
    const { storage, store } = newStore();
    const { host } = make(store);
    await host.init();
    // Passa il controllo strutturale ma ha una funzione dell'interfaccia mancante: lo scopre il Worker.
    const incomplete = await wat(`(module (memory (export "memory") 1 1) (func (export "handle") (param i32 i32) (result i32) (i32.const 0)))`);
    const e = await rejection(host.install(await filter('incompleto', ['outgoing'], incomplete)));
    expect(e.code).toBe('invalid');
    expect(host.list()).toEqual([]);
    expect(await storage.count('plugins')).toBe(0);
  });
});

describe('PluginHost: ospiti', () => {
  it('senza archivio (ospite) i plugin non esistono: installare è vietato e tutto passa invariato', async () => {
    const before = workers.created();
    const { host } = make(null);
    await host.init();
    expect(host.available).toBe(false);
    expect(host.list()).toEqual([]);
    const e = await rejection(host.install(await parsePluginFile(dist('oscura-numeri'))));
    expect(e.code).toBe('unavailable');
    expect(e.message).toMatch(/ospite/);
    expect(await host.outgoing('3331234567')).toBe('3331234567');
    expect(await host.incoming('URLO URLO URLO URLO')).toBe('URLO URLO URLO URLO');
    expect((await rejection(host.setEnabled('x', true))).code).toBe('unavailable');
    expect(workers.created()).toBe(before); // nessun Worker, nemmeno per provare
  });

  it('nemmeno un Worker viene creato finché non serve davvero', async () => {
    const before = workers.created();
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    expect(await host.outgoing('niente plugin')).toBe('niente plugin');
    expect(workers.created()).toBe(before);
  });
});

describe('PluginHost: guasti', () => {
  it('in uscita un filtro che non risponde ferma l\'invio e RESTA acceso: il tentativo successivo non esce senza di lui', async () => {
    const { store } = newStore();
    const { host, trouble } = make(store, {}, { runMs: 250, loadMs: 8000 });
    await host.init();
    await host.install(await filter('inchiodato', ['outgoing'], await pluginWasm(BODY.forever), 'Inchiodato'));
    await host.install(await parsePluginFile(dist('oscura-numeri')));
    for (let i = 0; i < 3; i++) {
      const e = await rejection(host.outgoing('il mio 3331234567'));
      expect(e.code).toBe('timeout');
      expect(e.message).toMatch(/«Inchiodato» non è riuscito a elaborare il messaggio, che quindi non è stato inviato/);
    }
    await new Promise((r) => setTimeout(r, 100));
    // Nessun guasto cambia da solo lo stato: né in memoria né nell'archivio.
    expect(trouble).toEqual([]);
    expect(host.list().find((p) => p.id === 'inchiodato')!.enabled).toBe(true);
    expect((await store.list()).find((p) => p.id === 'inchiodato')!.enabled).toBe(true);
    // Solo l'utente, spegnendolo, fa ripartire i messaggi; gli altri filtri lavorano ancora.
    await host.setEnabled('inchiodato', false);
    expect(await host.outgoing('il mio 3331234567')).toBe('il mio ••••••••••');
    expect(host.list().find((p) => p.id === 'oscura-numeri')!.enabled).toBe(true);
  });

  it('in uscita ogni errore del modulo ferma quel messaggio e basta: il filtro non si spegne mai da solo', async () => {
    const { store } = newStore();
    const { host, trouble } = make(store);
    await host.init();
    await host.install(await filter('rotto', ['outgoing'], await pluginWasm(BODY.trap), 'Rotto'));
    for (let i = 0; i < 10; i++) {
      const e = await rejection(host.outgoing('ciao'));
      expect(e.code).toBe('trap');
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(trouble).toEqual([]);
    expect(host.list()[0]!.enabled).toBe(true);
    await rejection(host.outgoing('ciao'));
  });

  it('in entrata un successo azzera il conteggio degli errori', async () => {
    const { store } = newStore();
    const { host, trouble } = make(store);
    await host.init();
    // Va in errore solo se il testo comincia per «E».
    const flaky = await pluginWasm(`(if (i32.eq (i32.load8_u (i32.const 1024)) (i32.const 69)) (then unreachable)) (i32.const -1)`);
    await host.install(await filter('instabile', ['incoming'], flaky));
    for (let i = 0; i < 5; i++) {
      expect(await host.incoming(`Errore ${i}`)).toBe(`Errore ${i}`);
      expect(await host.incoming(`Errore ancora ${i}`)).toBe(`Errore ancora ${i}`);
      expect(await host.incoming(`bene ${i}`)).toBe(`bene ${i}`);
    }
    expect(trouble).toEqual([]);
    expect(host.list()[0]!.problem).toBeUndefined();
  });

  it('un guasto in ENTRATA non tocca il filtro in USCITA dello stesso plugin (nessun messaggio avvelenato può spegnerlo)', async () => {
    // hook 1 = entrata. In entrata il modulo dà errore o non finisce mai; in uscita risponde «X».
    const poisoned = async (inBody: string) =>
      pluginWasm(`(if (i32.eq (local.get $hook) (i32.const 1)) (then ${inBody})) (i32.store8 (i32.const 16384) (i32.const 88)) (i32.const 1)`);
    for (const [label, body, budget] of [
      ['errore', 'unreachable', { runMs: 400, loadMs: 8000 }],
      ['tempo scaduto', '(loop $l (br $l))', { runMs: 250, loadMs: 8000 }],
    ] as const) {
      const { store } = newStore();
      const { host, trouble } = make(store, {}, budget);
      await host.init();
      await host.install(await filter('doppio', ['outgoing', 'incoming'], await poisoned(body), 'Doppio'));
      expect(await host.outgoing('qualunque'), label).toBe('X');
      for (let i = 0; i < 4; i++) expect(await host.incoming(`messaggio avvelenato ${i}`), label).toBe(`messaggio avvelenato ${i}`);
      await new Promise((r) => setTimeout(r, 50));
      const info = host.list()[0]!;
      expect(trouble.length, label).toBe(1);
      expect(info.enabled, label).toBe(true);
      expect(info.problem, label).toMatch(/Sospeso per i messaggi in entrata/);
      expect(info.blocksSending, label).toBe(false);
      expect((await store.list())[0]!.enabled, label).toBe(true);
      // L'uscita continua a passare dal filtro, esattamente come prima...
      expect(await host.outgoing('di nuovo'), label).toBe('X');
      // ...e «Riprova» rimette in funzione anche l'entrata.
      await host.setEnabled('doppio', true);
      expect(host.list()[0]!.problem, label).toBeUndefined();
      expect(host.activeCount('incoming'), label).toBe(1);
    }
  });

  it('l\'avvio non è una scappatoia: finché i plugin salvati non sono pronti, in uscita non passa nulla senza filtro', async () => {
    const { store } = newStore();
    const first = make(store);
    await first.host.init();
    await first.host.install(await parsePluginFile(dist('oscura-numeri')));
    first.host.dispose();
    // Un archivio lento: la lettura dei plugin finisce dopo che l'utente ha già premuto «Invia».
    const slow: PluginStore = {
      list: async () => {
        await new Promise((r) => setTimeout(r, 120));
        return store.list();
      },
      getWasm: (id) => store.getWasm(id),
      put: (r, w) => store.put(r, w),
      remove: (id) => store.remove(id),
    };
    const { host } = make(slow);
    const starting = host.init();
    const early = host.outgoing('il mio 3331234567'); // senza aspettare l'avvio
    expect(await early).toBe('il mio ••••••••••');
    await starting;
  });

  it('se i plugin salvati non si riescono nemmeno leggere, in uscita non parte nulla', async () => {
    const broken: PluginStore = {
      list: () => Promise.reject(new Error('archivio guasto')),
      getWasm: async () => undefined,
      put: async () => undefined,
      remove: async () => undefined,
    };
    const { host } = make(broken);
    await host.init();
    const e = await rejection(host.outgoing('ciao'));
    expect(e.code).toBe('unavailable');
    expect(e.message).toMatch(/non è stato inviato/);
    // In entrata non cambia nulla: si legge com'è.
    expect(await host.incoming('ciao')).toBe('ciao');
  });

  it('in entrata un filtro guasto non si nota: si vede il testo originale; al terzo errore di fila è sospeso', async () => {
    const { store } = newStore();
    const { host, trouble } = make(store);
    await host.init();
    await host.install(await filter('rotto-in', ['incoming'], await pluginWasm(BODY.trap)));
    expect(await host.incoming('messaggio ricevuto')).toBe('messaggio ricevuto');
    expect(trouble).toEqual([]);
    await host.incoming('un altro');
    await host.incoming('ancora uno');
    await new Promise((r) => setTimeout(r, 30));
    expect(trouble).toEqual([['rotto-in', 'continua a dare errori']]);
    const info = host.list()[0]!;
    expect(info).toMatchObject({ enabled: true, blocksSending: false });
    expect(info.problem).toMatch(/Sospeso per i messaggi in entrata/);
    expect(host.activeCount('incoming')).toBe(0);
  });

  it('un filtro che non risponde in entrata viene fermato e sospeso, e non blocca la chat', async () => {
    const { store } = newStore();
    const { host, trouble } = make(store, {}, { runMs: 250, loadMs: 8000 });
    await host.init();
    await host.install(await filter('lento', ['incoming'], await pluginWasm(BODY.forever)));
    expect(await host.incoming('testo')).toBe('testo');
    await new Promise((r) => setTimeout(r, 50));
    expect(trouble).toEqual([['lento', 'non ha risposto in tempo']]);
    expect(await host.incoming('testo due')).toBe('testo due');
  });

  it('un testo più lungo di ciò che il plugin gestisce blocca l\'invio ma non conta come colpa del plugin', async () => {
    const { store } = newStore();
    const { host, trouble } = make(store);
    await host.init();
    await host.install(await filter('corto', ['outgoing'], await pluginWasm(BODY.echo, { inputCap: 16 }), 'Corto'));
    for (let i = 0; i < 5; i++) {
      const e = await rejection(host.outgoing('x'.repeat(50)));
      expect(e.code).toBe('too-long');
    }
    expect(trouble).toEqual([]);
    expect(host.list()[0]!.enabled).toBe(true);
    expect(await host.outgoing('breve')).toBe('breve');
  });

  it('un filtro che cancella tutto il testo ferma l\'invio', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    await host.install(await filter('cancella', ['outgoing'], await pluginWasm(BODY.empty), 'Cancella'));
    const e = await rejection(host.outgoing('messaggio importante'));
    expect(e.message).toMatch(/cancellato tutto il testo/);
    expect((await host.outgoing('   ')).trim()).toBe(''); // niente da cancellare: non è colpa del filtro
  });

  it('l\'uscita dei plugin è ripulita come ogni altro testo (bidi, controlli) e limitata nella lunghezza', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    const w = writesBytes('\\e2\\80\\aeabc\\01x', 8);
    await host.install(await filter('sporco', ['outgoing'], await pluginWasm(w.body, { extra: w.extra })));
    expect(await host.outgoing('qualunque')).toBe('abcx');
    // Un eco su ingressi lunghi non può superare la lunghezza di un messaggio.
    await host.remove('sporco');
    await host.install(await filter('lungo', ['incoming'], await pluginWasm(BODY.echo)));
    const huge = 'a'.repeat(8000);
    expect([...(await host.incoming(huge))].length).toBeLessThanOrEqual(LIMITS.messageChars);
  });

  it('se i Worker non ci sono un filtro in uscita acceso BLOCCA l\'invio (non lo lascia passare), con il motivo', async () => {
    const { store } = newStore();
    const first = make(store);
    await first.host.init();
    await first.host.install(await parsePluginFile(dist('oscura-numeri')));
    first.host.dispose();
    const { host, trouble } = make(store, { createRunner: () => null });
    await host.init();
    const info = host.list()[0]!;
    expect(info.enabled).toBe(true);
    expect(info.problem).toMatch(/non sono disponibili/);
    expect(info.blocksSending).toBe(true);
    expect(trouble).toHaveLength(1);
    const e = await rejection(host.outgoing('3331234567'));
    expect(e.code).toBe('unavailable');
    expect(e.message).toMatch(/«Oscura numeri lunghi» non funziona.*il messaggio non è stato inviato/s);
    // L'unico modo di inviare senza il filtro è spegnerlo, di proposito.
    await host.setEnabled('oscura-numeri', false);
    expect(await host.outgoing('3331234567')).toBe('3331234567');
    expect((await store.list())[0]!.enabled).toBe(false);
    // Un'altra sessione, dove i Worker ci sono, lo trova spento come l'utente l'ha lasciato.
    const again = make(store);
    await again.host.init();
    expect(again.host.list()[0]!.problem).toBeUndefined();
    await again.host.setEnabled('oscura-numeri', true);
    expect(await again.host.outgoing('3331234567')).toBe('••••••••••');
  });

  it('se riparte con i Worker, un filtro che non girava riprende da solo al riavvio', async () => {
    const { store } = newStore();
    const first = make(store);
    await first.host.init();
    await first.host.install(await parsePluginFile(dist('oscura-numeri')));
    first.host.dispose();
    const blocked = make(store, { createRunner: () => null });
    await blocked.host.init();
    expect(blocked.host.list()[0]!.blocksSending).toBe(true);
    blocked.host.dispose();
    const again = make(store);
    await again.host.init();
    expect(again.host.list()[0]!.problem).toBeUndefined();
    expect(await again.host.outgoing('3331234567')).toBe('••••••••••');
  });

  it('un modulo salvato che non si carica più NON viene spento: blocca l\'invio finché l\'utente non lo ripara o lo spegne', async () => {
    const { storage, store } = newStore();
    const first = make(store);
    await first.host.init();
    await first.host.install(await parsePluginFile(dist('oscura-numeri')));
    first.host.dispose();
    await storage.putBlob('plugin-wasm', 'oscura-numeri', new Uint8Array([1, 2, 3, 4]));
    const { host, trouble } = make(store);
    await host.init();
    expect(trouble).toHaveLength(1);
    expect(trouble[0]![0]).toBe('oscura-numeri');
    expect(host.list()[0]).toMatchObject({ enabled: true, blocksSending: true });
    expect((await store.list())[0]!.enabled).toBe(true);
    expect((await rejection(host.outgoing('3331234567'))).code).toBe('unavailable');
    // «Riprova» con il modulo ancora rotto fallisce con una frase chiara e lascia tutto com'era.
    await rejection(host.setEnabled('oscura-numeri', true));
    expect(host.list()[0]!.blocksSending).toBe(true);
    await host.setEnabled('oscura-numeri', false);
    expect(host.list()[0]).toMatchObject({ enabled: false, blocksSending: false });
    expect(await host.outgoing('3331234567')).toBe('3331234567');
  });

  it('la cache dei risultati in entrata si svuota quando cambiano i plugin', async () => {
    const { store } = newStore();
    const { host } = make(store);
    await host.init();
    await host.install(await parsePluginFile(dist('calma-maiuscole')));
    const text = 'URLO URLO URLO URLO';
    expect(await host.incoming(text)).toBe('urlo urlo urlo urlo');
    expect(await host.incoming(text)).toBe('urlo urlo urlo urlo'); // dalla cache
    const rev = host.revision;
    await host.setEnabled('calma-maiuscole', false);
    expect(host.revision).toBeGreaterThan(rev);
    expect(await host.incoming(text)).toBe(text);
  });
});

describe('i file del Worker non nominano rete, DOM né archivi', () => {
  const root = path.join(here, '..', 'src', 'plugins');
  const files = ['sandbox.ts', 'wasm-check.ts', 'worker-core.ts', 'types.ts', path.join('worker', 'worker.ts')];
  const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const FORBIDDEN = [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'EventSource',
    'RTCPeerConnection',
    'importScripts',
    'indexedDB',
    'localStorage',
    'sessionStorage',
    'caches',
    'navigator',
    'document',
    'window',
    'sendBeacon',
    'BroadcastChannel',
    'SharedWorker',
    'eval',
    'Function',
    'import(',
  ];

  it.each(files)('%s', (file) => {
    const code = strip(fs.readFileSync(path.join(root, file), 'utf8'));
    for (const word of FORBIDDEN) {
      expect(new RegExp(`\\b${word.replace('(', '\\(')}`).test(code), `${file} contiene «${word}»`).toBe(false);
    }
  });

  it('il Worker compilato non contiene riferimenti alla rete (controllo sul file finale, se la build esiste)', () => {
    const built = path.join(here, '..', 'dist', 'plugin-worker.js');
    if (!fs.existsSync(built)) return;
    const code = fs.readFileSync(built, 'utf8');
    for (const word of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'indexedDB', 'localStorage']) {
      expect(code.includes(word), `plugin-worker.js contiene «${word}»`).toBe(false);
    }
  });
});

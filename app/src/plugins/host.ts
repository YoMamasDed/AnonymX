/**
 * Il gestore dei plugin: sa quali sono installati e attivi, li installa/rimuove e li fa girare nella
 * catena dei messaggi. È l'unico punto in cui un plugin tocca un messaggio, e solo come TESTO:
 *
 *  - in uscita (`outgoing`): trasforma ciò che l'utente ha scritto PRIMA che il motore lo cifri e lo
 *    spedisca. È CHIUSO IN CASO DI GUASTO: se un filtro acceso non può girare (errore, tempo scaduto,
 *    modulo che non si carica, browser che non lo permette, avvio non ancora finito) il messaggio NON
 *    parte, e continua a non partire finché l'utente non spegne il filtro o lo ripara: nessun guasto
 *    cambia da solo lo stato «acceso» (un nuovo invio dopo l'errore non deve uscire in chiaro per
 *    colpa del tentativo precedente). Chi scrive vede nella sua chat il testo effettivamente inviato;
 *  - in entrata (`incoming`): trasforma soltanto ciò che viene MOSTRATO; il messaggio salvato resta
 *    quello ricevuto. È APERTO IN CASO DI GUASTO: se un filtro fallisce si mostra il testo originale, e
 *    un filtro che non risponde (o sbaglia tre volte) viene SOSPESO per l'entrata fino a «Riprova» o al
 *    riavvio. La sospensione riguarda solo l'entrata: un messaggio avvelenato mandato da un altro non
 *    può quindi spegnere il filtro in uscita dello stesso plugin.
 *
 * Gli ospiti non hanno un archivio dove installarli: `available` è falso e tutto passa invariato.
 */

import { Mutex } from '../core/mutex';
import { cleanText } from '../domain/sanitize';
import { LIMITS } from '../domain/types';
import type { Theme } from '../ui/theme';
import type { ParsedPlugin } from './manifest';
import type { PluginRunner } from './runner';
import type { PluginRecord, PluginStore } from './store';
import { PLUGIN_LIMITS, PluginError, type PluginHook, type PluginKind } from './types';

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  kind: PluginKind;
  hooks: PluginHook[];
  enabled: boolean;
  installedAt: number;
  sha256: string;
  size: number;
  theme?: Theme;
  /** Se è acceso ma al momento non gira (modulo che non si carica, browser che non lo permette, sospeso in entrata…). */
  problem?: string;
  /** Vero se, a causa del problema, i messaggi che l'utente scrive NON vengono inviati finché non lo ripara o lo spegne. */
  blocksSending: boolean;
}

export interface PluginHostOptions {
  /** `null` per gli ospiti: nessun archivio, nessun plugin. */
  store: PluginStore | null;
  /** Crea il gestore dei Worker, solo quando serve davvero. `null` se il browser non può eseguirli. */
  createRunner: () => PluginRunner | null;
  now?: () => number;
  /** Cambia l'elenco o lo stato dei plugin (per ridisegnare la schermata). */
  onChange?: () => void;
  /** Un filtro acceso ha smesso di funzionare (si veda `PluginInfo.blocksSending` per capire cosa comporta). */
  onTrouble?: (info: PluginInfo, reason: string) => void;
}

const MAX_STRIKES = 3;
const CACHE_MAX = 400;
const GUEST_TEXT = 'I plugin non sono disponibili per gli account ospite.';

export class PluginHost {
  private records = new Map<string, PluginRecord>();
  /** Errori di fila in ENTRATA (in uscita ogni errore ferma già quel messaggio e basta). */
  private readonly strikes = new Map<string, number>();
  /** Filtri accesi che non girano per niente (modulo, browser…), con il motivo. In memoria: al riavvio si riprova. */
  private readonly problems = new Map<string, string>();
  /** Filtri sospesi solo per l'ENTRATA. In memoria: al riavvio si riprova. */
  private readonly incomingOff = new Map<string, string>();
  /** Finisce quando i plugin salvati sono stati letti e preparati. Nulla passa dai filtri prima di allora. */
  private ready: Promise<void> = Promise.resolve();
  private initError = false;
  private runner: PluginRunner | null = null;
  private readonly lock = new Mutex();
  private readonly cache = new Map<string, string>();
  private revisionNo = 0;
  private disposed = false;

  constructor(private readonly options: PluginHostOptions) {}

  get available(): boolean {
    return this.options.store !== null;
  }

  /** Cambia quando cambia l'insieme dei plugin attivi: serve a invalidare ciò che è già stato mostrato. */
  get revision(): number {
    return this.revisionNo;
  }

  list(): PluginInfo[] {
    return [...this.records.values()].sort((a, b) => a.installedAt - b.installedAt || a.id.localeCompare(b.id)).map((r) => this.info(r));
  }

  /** Quanti filtri attivi gestiscono questo hook (sincrono: serve a decidere come disegnare). */
  activeCount(hook: PluginHook): number {
    return this.activeFor(hook).length;
  }

  // ───────────── ciclo di vita ─────────────

  /** Legge i plugin salvati e prepara quelli attivi. Da chiamare una volta, all'ingresso. */
  init(): Promise<void> {
    const store = this.options.store;
    if (!store) return Promise.resolve();
    this.ready = (async () => {
      const records = await store.list();
      await this.lock.run(async () => {
        this.records = new Map(records.map((r) => [r.id, r]));
        for (const r of records) {
          if (r.kind === 'filter' && r.enabled) await this.prepare(r);
        }
        this.changed();
      });
    })().catch(() => {
      // Non so quali filtri siano accesi: per prudenza nulla viene inviato finché non si riapre l'account.
      this.initError = true;
    });
    return this.ready;
  }

  dispose(): void {
    this.disposed = true;
    this.runner?.dispose();
    this.runner = null;
    this.cache.clear();
  }

  // ───────────── installazione ─────────────

  async install(parsed: ParsedPlugin): Promise<PluginInfo> {
    await this.ready;
    return this.lock.run(async () => {
      const store = this.requireStore();
      const m = parsed.manifest;
      const existing = this.records.get(m.id);
      if (!existing && this.records.size >= PLUGIN_LIMITS.maxInstalled) {
        throw new PluginError('invalid', `Hai già ${PLUGIN_LIMITS.maxInstalled} plugin: rimuovine uno prima di installarne altri.`);
      }
      if (m.kind === 'filter') {
        if (!parsed.wasm) throw new PluginError('invalid', 'Al filtro manca il modulo.');
        // Il modulo viene verificato e compilato davvero, nel Worker, PRIMA di salvare qualunque cosa.
        await this.getRunner().load(m.id, parsed.wasm);
      }
      const record: PluginRecord = {
        v: 1,
        id: m.id,
        name: m.name,
        version: m.version,
        author: m.author,
        description: m.description,
        kind: m.kind,
        hooks: m.hooks,
        // Un aggiornamento mantiene lo stato di prima; un'installazione nuova nasce attiva (l'utente ha appena confermato).
        enabled: existing ? existing.enabled : true,
        installedAt: existing ? existing.installedAt : this.now(),
        sha256: parsed.sha256,
        size: parsed.wasm?.length ?? 0,
        ...(m.theme ? { theme: m.theme } : {}),
      };
      try {
        await store.put(record, parsed.wasm);
      } catch (e) {
        // Il Worker ha già il modulo nuovo ma l'archivio no: si torna allo stato di prima.
        this.runner?.unload(m.id);
        if (existing?.kind === 'filter' && existing.enabled) await this.prepare(existing);
        throw e;
      }
      this.records.set(record.id, record);
      this.clearTrouble(record.id);
      // Un filtro disattivato (aggiornamento di uno spento) non resta in memoria nel Worker.
      if (record.kind === 'filter' && !record.enabled) this.runner?.unload(record.id);
      this.changed();
      return this.info(record);
    });
  }

  /**
   * Accende, spegne o — se c'è un problema e `enabled` è vero — RIPROVA un filtro. Solo l'utente cambia lo stato
   * «acceso»: è l'unico modo di far ripartire i messaggi dopo un guasto di un filtro in uscita.
   */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.ready;
    return this.lock.run(async () => {
      const store = this.requireStore();
      const record = this.records.get(id);
      if (!record || record.kind !== 'filter') throw new PluginError('invalid', 'Plugin non trovato.');
      if (record.enabled === enabled && !this.problems.has(id) && !this.incomingOff.has(id)) return;
      if (enabled) {
        const wasm = await store.getWasm(id);
        if (!wasm) throw new PluginError('invalid', 'Il modulo del plugin non si trova più: installalo di nuovo.');
        await this.getRunner().load(id, wasm);
        this.clearTrouble(id);
      } else {
        this.runner?.unload(id);
        this.clearTrouble(id);
      }
      const next: PluginRecord = { ...record, enabled };
      await store.put(next, null);
      this.records.set(id, next);
      this.changed();
    });
  }

  async remove(id: string): Promise<void> {
    await this.ready;
    return this.lock.run(async () => {
      const store = this.requireStore();
      if (!this.records.has(id)) return;
      this.runner?.unload(id);
      await store.remove(id);
      this.records.delete(id);
      this.clearTrouble(id);
      this.changed();
    });
  }

  // ───────────── sulla catena dei messaggi ─────────────

  /** Il testo da inviare dopo i filtri in uscita. Lancia se UN QUALSIASI filtro acceso non può girare: il messaggio non deve partire. */
  async outgoing(text: string): Promise<string> {
    await this.ready;
    if (this.initError) {
      throw new PluginError('unavailable', 'Non riesco a leggere i plugin installati, quindi il messaggio non è stato inviato. Chiudi e riapri l\'account.');
    }
    return this.pipeline('outgoing', text, true);
  }

  /** Il testo da MOSTRARE dopo i filtri in entrata. Non lancia mai: in caso di problemi mostra l'originale. */
  async incoming(text: string): Promise<string> {
    await this.ready;
    if (this.activeCount('incoming') === 0) return text;
    const hit = this.cache.get(text);
    if (hit !== undefined) return hit;
    const revision = this.revisionNo;
    const shown = await this.pipeline('incoming', text, false);
    // Se nel frattempo l'insieme dei plugin è cambiato, il risultato non vale più per la cache.
    if (revision === this.revisionNo) {
      this.cache.set(text, shown);
      if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    }
    return shown;
  }

  // ───────────── interno ─────────────

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private requireStore(): PluginStore {
    if (!this.options.store) throw new PluginError('unavailable', GUEST_TEXT);
    return this.options.store;
  }

  private getRunner(): PluginRunner {
    if (this.disposed) throw new PluginError('unavailable', 'I plugin non sono più attivi.');
    if (!this.runner) {
      const runner = this.options.createRunner();
      if (!runner) throw new PluginError('unavailable', 'I plugin non sono disponibili qui: il browser o il server non permettono di eseguirli.');
      this.runner = runner;
    }
    return this.runner;
  }

  /** I filtri ACCESI per questo hook, in ordine di installazione, funzionino o no. */
  private enabledFor(hook: PluginHook): PluginRecord[] {
    return [...this.records.values()]
      .filter((r) => r.kind === 'filter' && r.enabled && r.hooks.includes(hook))
      .sort((a, b) => a.installedAt - b.installedAt || a.id.localeCompare(b.id));
  }

  /** Quelli che girano davvero: in uscita non esiste «saltare» un filtro rotto (vedi `pipeline`), in entrata sì. */
  private activeFor(hook: PluginHook): PluginRecord[] {
    return this.enabledFor(hook).filter((r) => !this.problems.has(r.id) && (hook === 'outgoing' || !this.incomingOff.has(r.id)));
  }

  private clearTrouble(id: string): void {
    this.strikes.delete(id);
    this.problems.delete(id);
    this.incomingOff.delete(id);
  }

  private info(r: PluginRecord): PluginInfo {
    const broken = this.problems.get(r.id);
    const suspended = this.incomingOff.get(r.id);
    const problem = broken ?? (suspended ? `Sospeso per i messaggi in entrata: ${suspended}.` : undefined);
    return {
      id: r.id,
      name: r.name,
      version: r.version,
      author: r.author,
      description: r.description,
      kind: r.kind,
      hooks: [...r.hooks],
      enabled: r.enabled,
      installedAt: r.installedAt,
      sha256: r.sha256,
      size: r.size,
      ...(r.theme ? { theme: r.theme } : {}),
      ...(problem ? { problem } : {}),
      blocksSending: r.kind === 'filter' && r.enabled && r.hooks.includes('outgoing') && broken !== undefined,
    };
  }

  private changed(): void {
    this.revisionNo++;
    this.cache.clear();
    this.options.onChange?.();
  }

  /**
   * Carica nel Worker un filtro acceso all'avvio. Se non si carica NON lo si spegne: resta acceso con un problema
   * (in uscita i messaggi non partono finché l'utente non lo ripara o lo spegne) e a ogni avvio si riprova.
   */
  private async prepare(record: PluginRecord): Promise<void> {
    const store = this.options.store;
    if (!store) return;
    try {
      const wasm = await store.getWasm(record.id);
      if (!wasm) throw new PluginError('invalid', 'Il modulo del plugin non si trova più.');
      await this.getRunner().load(record.id, wasm);
    } catch (e) {
      const reason = e instanceof PluginError ? e.message : 'Errore imprevisto durante il caricamento.';
      this.problems.set(record.id, reason);
      this.options.onTrouble?.(this.info(record), reason);
    }
  }

  /** Un errore del filtro in ENTRATA: lo si salta; se non risponde, o sbaglia di continuo, lo si sospende per l'entrata. */
  private noteIncomingFailure(record: PluginRecord, error: unknown): void {
    const code = error instanceof PluginError ? error.code : 'crashed';
    // Non sono colpe del plugin: un testo troppo lungo per lui, o un ambiente che non lo esegue.
    if (code === 'too-long' || code === 'unavailable') return;
    if (code === 'timeout') {
      this.suspendIncoming(record, 'non ha risposto in tempo');
      return;
    }
    const n = (this.strikes.get(record.id) ?? 0) + 1;
    this.strikes.set(record.id, n);
    if (n >= MAX_STRIKES) this.suspendIncoming(record, 'continua a dare errori');
  }

  private suspendIncoming(record: PluginRecord, reason: string): void {
    if (this.incomingOff.has(record.id) || !this.records.get(record.id)?.enabled) return;
    this.incomingOff.set(record.id, reason);
    this.changed();
    this.options.onTrouble?.(this.info(record), reason);
  }

  private async pipeline(hook: PluginHook, text: string, strict: boolean): Promise<string> {
    // In uscita contano TUTTI i filtri accesi: se uno non gira, il messaggio non parte (chiuso in caso di guasto).
    const chain = strict ? this.enabledFor(hook) : this.activeFor(hook);
    if (chain.length === 0) return text;
    if (strict) {
      for (const record of chain) {
        const broken = this.problems.get(record.id);
        if (broken !== undefined) {
          throw new PluginError(
            'unavailable',
            `Il plugin «${record.name}» non funziona (${broken.replace(/[.\s]+$/, '')}), quindi il messaggio non è stato inviato. Riprova il plugin o spegnilo dalle Impostazioni.`,
          );
        }
      }
    }
    let current = text;
    for (const record of chain) {
      try {
        const out = await this.getRunner().run(record.id, hook, current);
        if (out === null) {
          if (!strict) this.strikes.delete(record.id);
          continue;
        }
        const clean = cleanText(out, LIMITS.messageChars);
        if (clean.trim() === '' && current.trim() !== '') throw new PluginError('bad-output', 'Il plugin ha cancellato tutto il testo.');
        current = clean;
        if (!strict) this.strikes.delete(record.id);
      } catch (e) {
        if (!strict) {
          this.noteIncomingFailure(record, e);
          continue;
        }
        // Un guasto in uscita ferma QUESTO messaggio e basta: non cambia lo stato del filtro, così il tentativo
        // successivo non può uscire senza di lui.
        const reason = e instanceof PluginError ? e.message : 'Errore imprevisto.';
        const code = e instanceof PluginError ? e.code : 'crashed';
        throw new PluginError(code, `Il plugin «${record.name}» non è riuscito a elaborare il messaggio, che quindi non è stato inviato. ${reason}`);
      }
    }
    return current;
  }
}

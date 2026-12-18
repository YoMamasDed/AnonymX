/**
 * Plugin locali: tipi e limiti comuni.
 *
 * Un plugin è un file `.axplugin` (JSON) di uno di due tipi:
 *  - `theme`: solo dati (colori e numeri), già validati dalla stessa funzione dei temi dell'app;
 *  - `filter`: un piccolo modulo WebAssembly che trasforma il TESTO di un messaggio, in uscita
 *    (prima dell'invio) e/o in entrata (solo per mostrarlo). Gira isolato (vedi sandbox.ts).
 *
 * Un plugin NON può: usare la rete (WebSocket, WebRTC, fetch), vedere contatti, chat o file, ricordare
 * qualcosa tra un messaggio e l'altro. Gli account ospite non possono usarli affatto.
 */

import { UserError } from '../domain/errors';

export type PluginKind = 'filter' | 'theme';
export type PluginHook = 'outgoing' | 'incoming';

export const PLUGIN_FORMAT = 'anonymx-plugin/1';
export const PLUGIN_HOOKS: readonly PluginHook[] = ['outgoing', 'incoming'];

export const PLUGIN_LIMITS = {
  /** Dimensione massima del file `.axplugin` (testo JSON), in caratteri. */
  fileChars: 400_000,
  /** Dimensione massima del modulo WebAssembly. */
  wasmBytes: 256 * 1024,
  /** Quanti plugin si possono installare. */
  maxInstalled: 8,
  /** Testo che il plugin può ricevere/restituire, in byte UTF-8 (un messaggio è al massimo 2000 caratteri). */
  inputBytes: 8192,
  outputBytes: 32_768,
  /** Memoria massima del modulo: 256 pagine da 64 KiB = 16 MiB. */
  memoryPages: 256,
  /** Elementi massimi di una tabella (le tabelle senza massimo sono rifiutate). */
  tableElements: 10_000,
  /** Sezioni "custom" (nomi di debug, ecc.): servono solo a chi sviluppa. */
  customBytes: 64 * 1024,
  descriptionChars: 200,
  /** Tempo massimo di una singola esecuzione, oltre il quale il Worker viene fermato. */
  runBudgetMs: 250,
  /** Tempo massimo per verificare/compilare un modulo. */
  loadBudgetMs: 3000,
} as const;

export type PluginErrorCode =
  /** Il file o il modulo non rispetta le regole. */
  | 'invalid'
  /** Ha superato il tempo concesso (il Worker è stato fermato). */
  | 'timeout'
  /** Il modulo ha dato errore durante l'esecuzione. */
  | 'trap'
  /** Ha restituito qualcosa di non valido (puntatori fuori misura, testo non UTF-8…). */
  | 'bad-output'
  /** Il testo è più lungo di quanto il plugin dichiara di poter ricevere. */
  | 'too-long'
  /** Il Worker si è interrotto da solo. */
  | 'crashed'
  /** Non disponibile (browser senza Worker/WebAssembly, ospite, CSP). */
  | 'unavailable';

/** Errore dei plugin: il messaggio è già in italiano e pronto per l'utente. */
export class PluginError extends UserError {
  constructor(
    readonly code: PluginErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PluginError';
  }
}

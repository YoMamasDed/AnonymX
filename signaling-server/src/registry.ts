/**
 * Registro delle sessioni attive.
 *
 * È l'UNICO stato del server, e vive esclusivamente in RAM. Non esiste codice
 * di serializzazione, non esiste un percorso di persistenza, non esiste una
 * funzione di dump. Un riavvio del processo cancella tutto: è il comportamento
 * voluto, non un limite.
 */

import type { AccountKind } from './protocol.js';

export interface SessionHandle {
  readonly sessionId: string;
  readonly fingerprint: string;
  readonly kind: AccountKind;
  /** Filtro Anti-Guest: se false, i RELAY provenienti da guest non vengono consegnati. */
  readonly acceptsGuests: boolean;
  /** Consegna una busta opaca a questa sessione. Ritorna false se il socket è chiuso. */
  deliver(payload: string): boolean;
  /** Chiude la sessione con un motivo. */
  close(reason: 'REPLACED' | 'SERVER_SHUTDOWN' | 'IDLE_TIMEOUT' | 'PROTOCOL_ERROR'): void;
}

export type RouteOutcome =
  | { status: 'delivered' }
  /**
   * Non consegnata: destinatario offline, guest rifiutato o fingerprint
   * inesistente. Il chiamante non risponde al mittente in nessuno di questi
   * casi, così il server non diventa un oracolo di presenza.
   */
  | { status: 'unreachable' };

export class SessionRegistry {
  private readonly byFingerprint = new Map<string, SessionHandle>();

  /**
   * Registra una sessione. Se il fingerprint è già presente la sessione
   * precedente viene chiusa: una identità ha una connessione alla volta.
   *
   * Nota di design: questo rende banale per chi possiede la chiave privata
   * disconnettere i propri altri dispositivi. Il supporto multi-device richiede
   * identità per-dispositivo sotto la stessa identità (come fa Signal).
   */
  register(handle: SessionHandle): void {
    const existing = this.byFingerprint.get(handle.fingerprint);
    if (existing !== undefined && existing.sessionId !== handle.sessionId) {
      existing.close('REPLACED');
    }
    this.byFingerprint.set(handle.fingerprint, handle);
  }

  /** Rimuove la sessione solo se è ancora quella registrata (evita race sul replace). */
  unregister(fingerprint: string, sessionId: string): void {
    const current = this.byFingerprint.get(fingerprint);
    if (current !== undefined && current.sessionId === sessionId) {
      this.byFingerprint.delete(fingerprint);
    }
  }

  /**
   * Instrada una busta.
   *
   * Applica il Filtro Anti-Guest lato server come ottimizzazione: risparmia
   * banda e impedisce che il destinatario debba nemmeno vedere il traffico.
   * NON è il controllo autorevole — quello sta sul client ricevente, perché
   * il server non può verificare che un mittente sia davvero `standard`.
   */
  route(to: string, senderKind: AccountKind, payload: string): RouteOutcome {
    const target = this.byFingerprint.get(to);
    if (target === undefined) return { status: 'unreachable' };
    if (senderKind === 'guest' && !target.acceptsGuests) return { status: 'unreachable' };
    if (!target.deliver(payload)) return { status: 'unreachable' };
    return { status: 'delivered' };
  }

  /** Solo per metriche aggregate. Non espone MAI l'elenco dei fingerprint. */
  get activeSessions(): number {
    return this.byFingerprint.size;
  }

  closeAll(reason: 'SERVER_SHUTDOWN'): void {
    for (const handle of [...this.byFingerprint.values()]) {
      handle.close(reason);
    }
    this.byFingerprint.clear();
  }
}

/**
 * Ciò che i servizi WebRTC (allegati, chiamate) chiedono al motore. Un'interfaccia stretta:
 * i servizi non vedono le code, le sessioni Signal o le mappe interne del `Messenger`.
 */

import type { RtcFactory, IceConfig } from './rtc.js';
import type { Contact, Kind, Level } from './types.js';
import type { RtcMessage } from './wire.js';

export type RtcEvent =
  | { type: 'transfer'; contactId: string; blobId: string }
  | { type: 'call' }
  | { type: 'messages'; contactId: string }
  | { type: 'contacts' }
  | { type: 'notice'; level: 'info' | 'warn'; text: string };

export interface RtcHost {
  readonly selfKind: Kind;
  readonly now: () => number;
  readonly rtc: RtcFactory | null;
  contact(id: string): Contact | undefined;
  /** Configurazione ICE per un contatto a cui concediamo `level`. Lancia UserError se non è possibile. */
  iceConfig(level: Level): Promise<IceConfig>;
  /**
   * Cifra e invia UNA volta un messaggio `rtc` (scade dopo `ttlMs` se non parte). `onFailure` è
   * chiamato se il server dice che il destinatario non è raggiungibile.
   */
  sendRtc(contactId: string, msg: RtcMessage, ttlMs: number, onFailure?: (code: string) => void): Promise<void>;
  emit(e: RtcEvent): void;
}

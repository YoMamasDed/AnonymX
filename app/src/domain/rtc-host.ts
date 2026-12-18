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
  iceConfig(level: Level): Promise<IceConfig>;
  sendRtc(contactId: string, msg: RtcMessage, ttlMs: number, onFailure?: (code: string) => void): Promise<void>;
  emit(e: RtcEvent): void;
}

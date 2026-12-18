/**
 * Punto unico di importazione della libreria Signal.
 *
 * Il port TypeScript è CommonJS compilato. Node (ESM) e i bundler lo espongono
 * in modo diverso (a volte gli export stanno sotto `default`): normalizziamo qui,
 * così il resto del codice importa nomi normali.
 *
 * Licenza: il port è GPL-3.0-only, quindi l'app è AGPL-3.0-or-later (compatibile
 * con GPL-3.0 tramite la clausola di combinazione dell'AGPL v3, §13).
 * NON è la libreria ufficiale libsignal né è stata sottoposta ad audit
 * indipendente: l'intero accesso passa da `signal.ts`, dietro un'interfaccia
 * sostituibile.
 */

import * as lib from '@privacyresearch/libsignal-protocol-typescript';

type Lib = typeof lib;
const L: Lib = ((lib as unknown as { KeyHelper?: unknown }).KeyHelper
  ? lib
  : (lib as unknown as { default: Lib }).default) as Lib;

export const KeyHelper = L.KeyHelper;
export const SessionBuilder = L.SessionBuilder;
export const SessionCipher = L.SessionCipher;
export const SignalProtocolAddress = L.SignalProtocolAddress;

export { PreKeyWhisperMessage } from '@privacyresearch/libsignal-protocol-protobuf-ts';

export type {
  DeviceType,
  KeyPairType,
  StorageType,
  SessionRecordType,
} from '@privacyresearch/libsignal-protocol-typescript';

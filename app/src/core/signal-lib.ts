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

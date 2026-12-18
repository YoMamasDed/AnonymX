import { MAX_SDP_CHARS } from './wire.js';

export type SdpPurpose = 'xfer' | 'call';
export type IcePolicy = 'relay' | 'all';

const MAX_LINE = 1024;
const MAX_CANDIDATES = 40;
const PRINTABLE = /^[\x20-\x7e]*$/;

interface Parsed {
  mLines: string[];
  candidates: string[];
  hasFingerprint: boolean;
}

function parse(sdp: string): Parsed | string {
  if (typeof sdp !== 'string') return 'sdp non è testo';
  if (sdp.length < 20 || sdp.length > MAX_SDP_CHARS) return 'sdp di dimensione anomala';
  const lines = sdp.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines[0] !== 'v=0') return 'sdp non inizia con v=0';
  const mLines: string[] = [];
  const candidates: string[] = [];
  let hasFingerprint = false;
  for (const line of lines) {
    if (line.length > MAX_LINE) return 'riga troppo lunga';
    if (!PRINTABLE.test(line)) return 'caratteri non ammessi';
    if (line.startsWith('m=')) mLines.push(line);
    else if (line.startsWith('a=candidate:')) candidates.push(line);
    else if (line.startsWith('a=fingerprint:')) hasFingerprint = true;
  }
  return { mLines, candidates, hasFingerprint };
}

export function candidateTypes(sdp: string): string[] {
  const p = parse(sdp);
  if (typeof p === 'string') return [];
  return p.candidates.map((c) => /\styp\s+(\w+)/.exec(c)?.[1] ?? 'unknown');
}

export function checkRemoteSdp(sdp: string, purpose: SdpPurpose): string | null {
  const p = parse(sdp);
  if (typeof p === 'string') return p;
  if (!p.hasFingerprint) return 'manca l\'impronta DTLS';
  if (p.mLines.length !== 1) return 'deve esserci una sola sezione media';
  const m = p.mLines[0]!;
  if (purpose === 'xfer') {
    if (!/^m=application \d+ \S*SCTP\S*( |$)/.test(m)) return 'un trasferimento ammette solo un canale dati';
  } else if (!/^m=audio \d+ \S*RTP\S*( |$)/.test(m)) {
    return 'una chiamata ammette solo audio';
  }
  if (p.candidates.length > MAX_CANDIDATES) return 'troppi candidati';
  return null;
}

export function checkLocalSdp(sdp: string, policy: IcePolicy): string | null {
  const p = parse(sdp);
  if (typeof p === 'string') return p;
  if (p.candidates.length === 0) {
    return policy === 'relay'
      ? 'nessun candidato relay: il server TURN non risponde o le credenziali non sono valide'
      : 'nessun candidato di rete disponibile';
  }
  if (policy === 'relay') {
    for (const c of p.candidates) {
      if (!/\styp\s+relay(\s|$)/.test(c)) return 'candidato non-relay con policy relay: invio annullato per proteggere l\'indirizzo IP';
    }
  }
  return null;
}

/**
 * Regole sugli allegati: quali tipi, quanto grandi, cosa serve per riceverli.
 *
 * Valgono IN RICEZIONE (un client modificato può annunciare ciò che vuole) e, con gli stessi
 * numeri, in invio. Di un allegato non ci si fida mai del tipo dichiarato: a trasferimento
 * iniziato si controllano i primi byte ("magic number") e devono corrispondere.
 *
 * Cosa NON si fa mai: aprire un file ricevuto con un'applicazione, mostrare SVG o HTML,
 * interpretare formati ricchi. Le immagini sono solo JPEG/PNG/WebP, l'audio solo WebM/Ogg/MP4,
 * il video solo MP4/WebM; qualunque altra cosa è un "file" e si può solo salvare.
 */

import { cleanText } from './sanitize.js';
import type { Capability } from './permissions.js';
import { MEDIA_LIMITS, type MediaType } from './types.js';
import type { MediaOffer } from './wire.js';

export const MEDIA_TYPES: readonly MediaType[] = ['image', 'voice', 'video', 'file'];

/** Quale capacità del livello di relazione serve per ricevere questo tipo. */
export function capabilityOf(type: MediaType): Capability {
  return type === 'file' ? 'files' : 'media';
}

export function limitFor(type: MediaType): number {
  switch (type) {
    case 'image':
      return MEDIA_LIMITS.imageBytes;
    case 'voice':
      return MEDIA_LIMITS.voiceBytes;
    case 'video':
      return MEDIA_LIMITS.videoBytes;
    case 'file':
      return MEDIA_LIMITS.fileBytes;
  }
}

const IMAGE = ['image/jpeg', 'image/png', 'image/webp'] as const;
const VOICE = ['audio/webm', 'audio/ogg', 'audio/mp4'] as const;
const VIDEO = ['video/mp4', 'video/webm'] as const;

/** Toglie parametri e maiuscole: "Audio/WebM; codecs=opus" → "audio/webm". */
export function baseMime(mime: string): string {
  return (mime.split(';')[0] ?? '').trim().toLowerCase();
}

/** Il tipo MIME che memorizziamo, o `null` se per questo tipo di allegato non è ammesso. */
export function acceptedMime(type: MediaType, declared: string): string | null {
  const m = baseMime(declared);
  switch (type) {
    case 'image':
      return (IMAGE as readonly string[]).includes(m) ? m : null;
    case 'voice':
      return (VOICE as readonly string[]).includes(m) ? m : null;
    case 'video':
      return (VIDEO as readonly string[]).includes(m) ? m : null;
    case 'file':
      // Un file non viene mai interpretato: il tipo dichiarato è solo un'etichetta.
      return /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,60}$/.test(m) ? m : 'application/octet-stream';
  }
}

const startsWith = (b: Uint8Array, ...bytes: number[]) => b.length >= bytes.length && bytes.every((x, i) => b[i] === x);
const asciiAt = (b: Uint8Array, at: number, text: string) => b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/**
 * Tipo reale dedotto dai primi byte, per i formati che accettiamo; `null` se non lo riconosciamo.
 * Per i formati audio/video non distingue webm di un tipo o dell'altro (stesso contenitore).
 */
export function sniffMime(bytes: Uint8Array): string | null {
  if (startsWith(bytes, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) return 'image/webp';
  if (startsWith(bytes, 0x1a, 0x45, 0xdf, 0xa3)) return 'webm'; // EBML: WebM/Matroska
  if (asciiAt(bytes, 0, 'OggS')) return 'audio/ogg';
  if (asciiAt(bytes, 4, 'ftyp')) return 'mp4';
  return null;
}

/** Il contenuto (visto dai primi byte) è compatibile col tipo dichiarato? I file non si controllano. */
export function contentMatches(type: MediaType, mime: string, head: Uint8Array): boolean {
  if (type === 'file') return true;
  const real = sniffMime(head);
  if (real === null) return false;
  if (type === 'image') return real === mime;
  if (type === 'voice') return (mime === 'audio/webm' && real === 'webm') || (mime === 'audio/mp4' && real === 'mp4') || (mime === 'audio/ogg' && real === 'audio/ogg');
  // video
  return (mime === 'video/webm' && real === 'webm') || (mime === 'video/mp4' && real === 'mp4');
}

// Estensioni che il sistema operativo può eseguire con un doppio clic: l'app non le blocca (è un
// file di un amico fidato), ma l'interfaccia avvisa prima di salvarle.
const RISKY_EXT = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'jar', 'apk', 'xapk', 'dmg', 'pkg', 'app', 'deb', 'rpm', 'sh', 'run', 'bin', 'lnk', 'reg', 'cpl', 'dll', 'iso', 'img', 'appimage', 'command',
]);

export function isRiskyFileName(name: string): boolean {
  const ext = /\.([A-Za-z0-9]{1,12})$/.exec(name)?.[1]?.toLowerCase();
  return ext !== undefined && RISKY_EXT.has(ext);
}

// Caratteri che non devono comparire in un nome di file: separatori di percorso e quelli vietati da Windows.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g;

/**
 * Nome di file sicuro da mostrare e da proporre al salvataggio: una riga, senza percorsi, senza
 * caratteri bidi, senza punti iniziali, al massimo `MEDIA_LIMITS.nameChars` caratteri
 * (l'estensione si conserva).
 */
export function cleanFileName(raw: string, fallback: string): string {
  let name = cleanText(raw.normalize('NFC'), 400).replace(FORBIDDEN_NAME_CHARS, ' ').replace(/\s+/g, ' ').trim();
  name = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  const chars = [...name];
  if (chars.length > MEDIA_LIMITS.nameChars) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(name)?.[0] ?? '';
    const keep = MEDIA_LIMITS.nameChars - [...ext].length;
    name = [...name].slice(0, Math.max(1, keep)).join('').trimEnd() + ext;
  }
  // Nomi riservati di Windows: aggiungere un trattino basso evita di creare file che il sistema non apre.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) name = `_${name}`;
  return name.length > 0 ? name : fallback;
}

export type OfferCheck =
  | { ok: true; mime: string; name: string; size: number; w?: number; h?: number; ms?: number; once?: boolean }
  | { ok: false; reason: string };

/** Controlli sull'offerta ricevuta (oltre alla forma già verificata da `parseAppMessage`). */
export function checkOffer(offer: MediaOffer): OfferCheck {
  const mime = acceptedMime(offer.t, offer.mime);
  if (mime === null) return { ok: false, reason: 'tipo non ammesso' };
  if (offer.size < 1 || offer.size > limitFor(offer.t)) return { ok: false, reason: 'dimensione fuori limite' };
  if (offer.t === 'voice' || offer.t === 'video') {
    // La durata dichiarata serve solo a mostrarla: non deve essere assurda.
    if (offer.t === 'voice' && offer.ms !== undefined && offer.ms > MEDIA_LIMITS.voiceMs) return { ok: false, reason: 'nota vocale troppo lunga' };
  }
  if (offer.t === 'image' && (offer.w === undefined || offer.h === undefined)) {
    // Le dimensioni non sono obbligatorie ma servono a riservare lo spazio: senza, le omettiamo.
  }
  const fallback = offer.t === 'image' ? 'Foto' : offer.t === 'voice' ? 'Nota vocale' : offer.t === 'video' ? 'Video' : 'File';
  const name = offer.t === 'file' ? cleanFileName(offer.name, fallback) : fallback;
  return {
    ok: true,
    mime,
    name,
    size: offer.size,
    ...(offer.w !== undefined && offer.h !== undefined && offer.t === 'image' ? { w: offer.w, h: offer.h } : {}),
    ...(offer.ms !== undefined && (offer.t === 'voice' || offer.t === 'video') ? { ms: offer.ms } : {}),
    ...(offer.once === true && offer.t === 'image' ? { once: true } : {}),
  };
}

/** Etichetta breve per l'anteprima nella lista chat. */
export function mediaLabel(type: MediaType, name: string): string {
  switch (type) {
    case 'image':
      return 'Foto';
    case 'voice':
      return 'Nota vocale';
    case 'video':
      return 'Video';
    case 'file':
      return `File: ${name}`;
  }
}

/**
 * Registrazione di una nota vocale con MediaRecorder.
 *
 * Il microfono si apre solo mentre si registra e si rilascia SEMPRE alla fine (invio, annullo,
 * limite raggiunto, cambio di chat): la spia del dispositivo non deve restare accesa.
 */

import { UserError } from '../domain/engine';
import { MEDIA_LIMITS } from '../domain/types';
import { openMicrophone } from '../net/rtc';

export interface VoiceNote {
  blob: Blob;
  /** Tipo senza parametri (es. «audio/webm»). */
  mime: string;
  durationMs: number;
}

/** Limite di registrazione: 2 minuti (il protocollo ne accetta fino a ~2:05). */
export const VOICE_MAX_MS = 120_000;
const CANDIDATES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4'];

export function pickVoiceMime(): string | null {
  if (typeof MediaRecorder !== 'function') return null;
  return CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

export class VoiceRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private readonly chunks: Blob[] = [];
  private startedAt = 0;
  private endedAt = 0;
  private cancelled = false;
  private limitTimer: ReturnType<typeof setTimeout> | null = null;
  private finished: Promise<VoiceNote> | null = null;

  /** `onLimit` scatta se si arriva al tempo massimo: la registrazione si ferma da sola e resta da inviare. */
  constructor(private readonly onLimit: () => void = () => undefined) {}

  static supported(): boolean {
    return pickVoiceMime() !== null;
  }

  async start(): Promise<void> {
    const mimeType = pickVoiceMime();
    if (!mimeType) throw new UserError('Questo browser non sa registrare note vocali.');
    const stream = await openMicrophone();
    this.stream = stream;
    try {
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
      this.recorder = recorder;
      recorder.addEventListener('dataavailable', (ev: BlobEvent) => {
        if (ev.data.size > 0) this.chunks.push(ev.data);
      });
      this.finished = new Promise<VoiceNote>((resolve, reject) => {
        recorder.addEventListener('stop', () => {
          this.release();
          if (this.cancelled) return reject(new UserError('Registrazione annullata.'));
          const mime = (recorder.mimeType || mimeType).split(';')[0]!.trim().toLowerCase();
          const blob = new Blob(this.chunks, { type: mime });
          const durationMs = Math.min(Math.max(0, this.endedAt - this.startedAt), MEDIA_LIMITS.voiceMs);
          resolve({ blob, mime, durationMs });
        });
        recorder.addEventListener('error', () => {
          this.release();
          reject(new UserError('La registrazione si è interrotta.'));
        });
      });
      this.finished.catch(() => undefined);
      this.startedAt = performance.now();
      recorder.start(1000);
      this.limitTimer = setTimeout(() => {
        this.endedAt = performance.now();
        this.stopRecorder();
        this.onLimit();
      }, VOICE_MAX_MS);
    } catch (e) {
      this.release();
      throw e instanceof UserError ? e : new UserError('Impossibile avviare la registrazione.');
    }
  }

  /** Millisecondi registrati finora (o in tutto, a registrazione chiusa). */
  elapsed(): number {
    if (this.startedAt === 0) return 0;
    return (this.endedAt || performance.now()) - this.startedAt;
  }

  /** Chiude la registrazione e consegna la nota. */
  stop(): Promise<VoiceNote> {
    if (!this.finished) return Promise.reject(new UserError('Nessuna registrazione in corso.'));
    if (this.endedAt === 0) this.endedAt = performance.now();
    this.stopRecorder();
    return this.finished;
  }

  /** Butta via ciò che è stato registrato. */
  cancel(): void {
    this.cancelled = true;
    this.stopRecorder();
    this.release();
  }

  private stopRecorder(): void {
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = null;
    const r = this.recorder;
    if (r && r.state !== 'inactive') {
      try {
        r.stop();
      } catch {
        // già fermo
      }
    }
  }

  private release(): void {
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = null;
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
  }
}

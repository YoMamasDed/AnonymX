/**
 * Prepara una foto da mandare in chat: ridimensiona (lato massimo 1600 px) e ricodifica da zero.
 *
 * Passare dal canvas ha un effetto utile per la privacy: la foto viene ricodificata, quindi si
 * perdono tutti i metadati (posizione GPS, data e ora, modello del telefono, miniature incorporate).
 * Chi vuole mandare l'originale lo invia come «File» (richiede il livello Amico Fidato).
 */

import { UserError } from '../domain/engine';
import { MEDIA_LIMITS } from '../domain/types';

export interface PreparedChatImage {
  blob: Blob;
  mime: 'image/webp' | 'image/jpeg';
  w: number;
  h: number;
}

const MAX_SIDE = 1600;
const MAX_INPUT_BYTES = 40 * 1024 * 1024;

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareChatImage(file: File): Promise<PreparedChatImage> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new UserError('Formato non supportato: usa JPEG, PNG o WebP (altri formati si possono inviare come «File»).');
  if (file.size > MAX_INPUT_BYTES) throw new UserError('Immagine troppo pesante da elaborare.');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new UserError("Non riesco a leggere l'immagine.");
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    for (const type of ['image/webp', 'image/jpeg'] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new UserError('Elaborazione delle immagini non disponibile.');
      // Il JPEG non ha trasparenza: lo sfondo diventerebbe nero.
      if (type === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, w, h);
      for (const quality of [0.84, 0.7, 0.55]) {
        const blob = await toBlob(canvas, type, quality);
        // Se il browser non sa codificare quel formato restituisce un PNG: si passa al successivo.
        if (!blob || blob.type !== type) break;
        if (blob.size <= MEDIA_LIMITS.imageBytes) return { blob, mime: type, w, h };
      }
    }
    throw new UserError("Non riesco a ridurre abbastanza l'immagine. Prova con un'altra.");
  } finally {
    bitmap.close();
  }
}

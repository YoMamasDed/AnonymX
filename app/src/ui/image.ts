/**
 * Prepara una foto per il profilo: ritaglio, ridimensionamento e ricompressione
 * fino a stare nel limite del protocollo (30 KB).
 *
 * Passare dal canvas ha un effetto utile per la privacy: l'immagine viene
 * ricodificata da zero, quindi si perdono tutti i metadati (posizione GPS,
 * data, modello del telefono, miniature incorporate).
 */

import { UserError } from '../domain/engine';
import { LIMITS } from '../domain/types';

export type PreparedImage = { data: Uint8Array; mime: 'image/webp' | 'image/jpeg' };

const SIZES = { pfp: [256, 256], banner: [600, 200] } as const;

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareImage(file: File, slot: 'pfp' | 'banner'): Promise<PreparedImage> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new UserError('Formato non supportato: usa JPEG, PNG o WebP.');
  if (file.size > 25 * 1024 * 1024) throw new UserError('Immagine troppo pesante da elaborare.');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new UserError("Non riesco a leggere l'immagine.");
  }
  try {
    const [tw, th] = SIZES[slot];
    for (let scale = 1; scale >= 0.3; scale *= 0.8) {
      const w = Math.max(16, Math.round(tw * scale));
      const h = Math.max(16, Math.round(th * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new UserError('Elaborazione delle immagini non disponibile.');
      // "cover": riempie l'area ritagliando al centro.
      const ratio = Math.max(w / bitmap.width, h / bitmap.height);
      const sw = w / ratio;
      const sh = h / ratio;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, w, h);
      for (const type of ['image/webp', 'image/jpeg'] as const) {
        for (const quality of [0.86, 0.72, 0.58, 0.44, 0.3]) {
          const blob = await toBlob(canvas, type, quality);
          // Se il browser non sa codificare quel formato restituisce un PNG: si passa al successivo.
          if (!blob || blob.type !== type) break;
          if (blob.size <= LIMITS.imageBytes - 256) return { data: new Uint8Array(await blob.arrayBuffer()), mime: type };
        }
      }
    }
    throw new UserError("Non riesco a ridurre l'immagine abbastanza. Prova con un'altra.");
  } finally {
    bitmap.close();
  }
}

import { encodeGif } from '../core/gif';
import { UserError } from '../domain/engine';
import { GROUP_LIMITS } from '../domain/groups';
import { LIMITS } from '../domain/types';
import {
  SLOT_ASPECT,
  animPlans,
  clampClip,
  cropHeight,
  delayForFps,
  sampleTimes,
  sourceRect,
  type Clip,
  type Crop,
  type EditSlot,
} from './media-edit';

export type PreparedImage = { data: Uint8Array; mime: 'image/webp' | 'image/jpeg' };
export type PreparedAnimation = { data: Uint8Array; mime: 'image/gif' };

export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

const SIZES = { pfp: [256, 256], banner: [600, 200], group: [256, 256] } as const;

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function prepareImage(file: File, slot: 'pfp' | 'banner' | 'group'): Promise<PreparedImage> {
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
    const cap = slot === 'group' ? GROUP_LIMITS.maxPicBytes : LIMITS.imageBytes;
    for (let scale = 1; scale >= 0.3; scale *= 0.8) {
      const w = Math.max(16, Math.round(tw * scale));
      const h = Math.max(16, Math.round(th * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new UserError('Elaborazione delle immagini non disponibile.');
      const ratio = Math.max(w / bitmap.width, h / bitmap.height);
      const sw = w / ratio;
      const sh = h / ratio;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, w, h);
      for (const type of ['image/webp', 'image/jpeg'] as const) {
        for (const quality of [0.86, 0.72, 0.58, 0.44, 0.3]) {
          const blob = await toBlob(canvas, type, quality);
          if (!blob || blob.type !== type) break;
          if (blob.size <= cap - 256) return { data: new Uint8Array(await blob.arrayBuffer()), mime: type };
        }
      }
    }
    throw new UserError("Non riesco a ridurre l'immagine abbastanza. Prova con un'altra.");
  } finally {
    bitmap.close();
  }
}

function loadVideo(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new UserError('Formato video non supportato dal browser.'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', ok);
      video.removeEventListener('error', fail);
    };
    video.addEventListener('loadeddata', ok);
    video.addEventListener('error', fail);
    video.load();
  });
}

function seekVideo(video: HTMLVideoElement, seconds: number, fallbackMs: number): Promise<void> {
  if (Math.abs(video.currentTime - seconds) < 0.005 && video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, fallbackMs);
    video.addEventListener('seeked', finish);
    try {
      video.currentTime = seconds;
    } catch {
      finish();
    }
  });
}

export async function prepareVideoAnimation(
  file: File,
  slot: EditSlot,
  crop: Crop,
  clip: Clip,
  onProgress?: (fraction: number) => void,
): Promise<PreparedAnimation> {
  if (file.size > MAX_VIDEO_BYTES) throw new UserError('Video troppo pesante da elaborare.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('playsinline', '');
  video.src = url;
  try {
    await loadVideo(video);
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) throw new UserError("Non riesco a leggere il video.");
    const rawTotal = Number.isFinite(video.duration) ? video.duration * 1000 : clip.startMs + clip.durationMs;
    const total = Math.max(clip.startMs + clip.durationMs, rawTotal);
    const chosen = clampClip(clip.startMs, clip.durationMs, total);
    const aspect = SLOT_ASPECT[slot];
    const rect = sourceRect(crop, aspect, vw, vh);
    const plans = animPlans(slot);
    const canvas = document.createElement('canvas');
    for (let p = 0; p < plans.length; p++) {
      const plan = plans[p]!;
      canvas.width = plan.width;
      canvas.height = plan.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new UserError('Elaborazione delle immagini non disponibile.');
      const times = sampleTimes(chosen, plan.fps);
      const frames: ImageData[] = [];
      for (let i = 0; i < times.length; i++) {
        await seekVideo(video, times[i]! / 1000, 1500);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, plan.width, plan.height);
        frames.push(ctx.getImageData(0, 0, plan.width, plan.height));
        onProgress?.((p + (i + 1) / times.length) / plans.length);
      }
      const delayCs = delayForFps(plan.fps);
      const gif = encodeGif(plan.width, plan.height, frames.map((f) => ({ data: f.data, delayCs })), { colors: plan.colors });
      if (gif.length <= LIMITS.animatedBytes - 256) return { data: gif, mime: 'image/gif' };
    }
    throw new UserError('Non riesco a ridurre il video abbastanza. Prova con una clip più corta o un ritaglio più piccolo.');
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export function aspectOfSlot(slot: EditSlot): number {
  return SLOT_ASPECT[slot];
}

export function cropFractionHeight(crop: Crop, slot: EditSlot, vw: number, vh: number): number {
  return cropHeight(crop, SLOT_ASPECT[slot], vw, vh);
}

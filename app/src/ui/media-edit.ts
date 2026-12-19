export type EditSlot = 'pfp' | 'banner';

export type Crop = { x: number; y: number; w: number };

export interface Clip {
  startMs: number;
  durationMs: number;
}

export interface AnimPlan {
  width: number;
  height: number;
  fps: number;
  colors: number;
}

export const SLOT_ASPECT: Record<EditSlot, number> = { pfp: 1, banner: 3 };

export const MAX_CLIP_MS = 3000;
export const MIN_CLIP_MS = 400;
export const MIN_CROP_FRACTION = 0.2;
export const BASE_FPS: Record<EditSlot, number> = { pfp: 12, banner: 10 };

const PLANS: Record<EditSlot, readonly AnimPlan[]> = {
  pfp: [
    { width: 160, height: 160, fps: 12, colors: 256 },
    { width: 160, height: 160, fps: 10, colors: 128 },
    { width: 144, height: 144, fps: 10, colors: 128 },
    { width: 128, height: 128, fps: 8, colors: 128 },
    { width: 112, height: 112, fps: 8, colors: 64 },
    { width: 96, height: 96, fps: 6, colors: 64 },
    { width: 80, height: 80, fps: 5, colors: 64 },
  ],
  banner: [
    { width: 480, height: 160, fps: 10, colors: 256 },
    { width: 420, height: 140, fps: 10, colors: 128 },
    { width: 360, height: 120, fps: 8, colors: 128 },
    { width: 300, height: 100, fps: 8, colors: 64 },
    { width: 240, height: 80, fps: 6, colors: 64 },
    { width: 210, height: 70, fps: 5, colors: 64 },
    { width: 180, height: 60, fps: 4, colors: 32 },
  ],
};

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|mkv)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

export function isVideoFile(file: { type: string; name: string }): boolean {
  if (file.type.startsWith('video/')) return true;
  if (file.type.startsWith('image/')) return false;
  return VIDEO_EXT.test(file.name);
}

export function isStillImageFile(file: { type: string; name: string }): boolean {
  if (/^image\/(jpeg|png|webp)$/.test(file.type)) return true;
  return (file.type === '' || file.type === 'application/octet-stream') && IMAGE_EXT.test(file.name);
}

export function animPlans(slot: EditSlot): readonly AnimPlan[] {
  return PLANS[slot];
}

export function delayForFps(fps: number): number {
  return Math.max(2, Math.round(100 / fps));
}

export function maxCropWidth(aspect: number, vw: number, vh: number): number {
  return Math.min(1, (aspect * vh) / vw);
}

export function cropHeight(crop: Crop, aspect: number, vw: number, vh: number): number {
  return (crop.w * vw) / (aspect * vh);
}

export function clampCrop(crop: Crop, aspect: number, vw: number, vh: number): Crop {
  const max = maxCropWidth(aspect, vw, vh);
  const w = Math.min(max, Math.max(max * MIN_CROP_FRACTION, crop.w));
  const h = (w * vw) / (aspect * vh);
  return { w, x: Math.min(1 - w, Math.max(0, crop.x)), y: Math.min(1 - h, Math.max(0, crop.y)) };
}

export function defaultCrop(aspect: number, vw: number, vh: number): Crop {
  const w = maxCropWidth(aspect, vw, vh);
  const h = (w * vw) / (aspect * vh);
  return { w, x: (1 - w) / 2, y: (1 - h) / 2 };
}

export function moveCrop(crop: Crop, dx: number, dy: number, aspect: number, vw: number, vh: number): Crop {
  return clampCrop({ x: crop.x + dx, y: crop.y + dy, w: crop.w }, aspect, vw, vh);
}

export function resizeCrop(crop: Crop, widthFraction: number, aspect: number, vw: number, vh: number): Crop {
  const max = maxCropWidth(aspect, vw, vh);
  const w = Math.min(max, Math.max(max * MIN_CROP_FRACTION, widthFraction));
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + cropHeight(crop, aspect, vw, vh) / 2;
  const h = (w * vw) / (aspect * vh);
  return clampCrop({ x: cx - w / 2, y: cy - h / 2, w }, aspect, vw, vh);
}

export function sourceRect(crop: Crop, aspect: number, vw: number, vh: number): { sx: number; sy: number; sw: number; sh: number } {
  const c = clampCrop(crop, aspect, vw, vh);
  return { sx: c.x * vw, sy: c.y * vh, sw: c.w * vw, sh: cropHeight(c, aspect, vw, vh) * vh };
}

export function clampClip(startMs: number, durationMs: number, totalMs: number): Clip {
  const maxDur = Math.max(1, Math.min(MAX_CLIP_MS, totalMs));
  const duration = Math.min(maxDur, Math.max(Math.min(MIN_CLIP_MS, maxDur), durationMs));
  const start = Math.min(Math.max(0, startMs), Math.max(0, totalMs - duration));
  return { startMs: start, durationMs: duration };
}

export function defaultClip(totalMs: number): Clip {
  return clampClip(0, Math.min(MAX_CLIP_MS, totalMs), totalMs);
}

export function frameCount(durationMs: number, fps: number): number {
  return Math.max(2, Math.round((durationMs / 1000) * fps));
}

export function sampleTimes(clip: Clip, fps: number): number[] {
  const n = frameCount(clip.durationMs, fps);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(Math.min(clip.startMs + clip.durationMs, clip.startMs + (i / n) * clip.durationMs));
  }
  return out;
}

export function fitRect(stageW: number, stageH: number, vw: number, vh: number): { left: number; top: number; width: number; height: number } {
  const scale = Math.min(stageW / vw, stageH / vh);
  const width = vw * scale;
  const height = vh * scale;
  return { left: (stageW - width) / 2, top: (stageH - height) / 2, width, height };
}

export function formatClipTime(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100));
  const whole = Math.floor(tenths / 10);
  const min = Math.floor(whole / 60);
  const sec = whole % 60;
  return `${min}:${String(sec).padStart(2, '0')}.${tenths % 10}`;
}

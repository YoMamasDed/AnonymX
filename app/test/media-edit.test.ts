import { describe, expect, it } from 'vitest';

import {
  BASE_FPS,
  MAX_CLIP_MS,
  MIN_CROP_FRACTION,
  MIN_CLIP_MS,
  SLOT_ASPECT,
  animPlans,
  clampClip,
  clampCrop,
  cropHeight,
  defaultClip,
  defaultCrop,
  delayForFps,
  fitRect,
  formatClipTime,
  frameCount,
  isStillImageFile,
  isVideoFile,
  maxCropWidth,
  moveCrop,
  resizeCrop,
  sampleTimes,
  sourceRect,
} from '../src/ui/media-edit';

const MIN_CROP = MIN_CROP_FRACTION;

describe('ritaglio', () => {
  it('il ritaglio predefinito è centrato e rispetta le proporzioni dello slot', () => {
    const pfp = defaultCrop(SLOT_ASPECT.pfp, 1920, 1080);
    expect(pfp.w).toBeCloseTo(1080 / 1920, 5);
    expect(pfp.x).toBeCloseTo((1 - 1080 / 1920) / 2, 5);
    expect(pfp.y).toBeCloseTo(0, 5);
    expect(cropHeight(pfp, SLOT_ASPECT.pfp, 1920, 1080)).toBeCloseTo(1, 5);

    const banner = defaultCrop(SLOT_ASPECT.banner, 800, 1200);
    expect(banner.w).toBeCloseTo(1, 5);
    expect(banner.y).toBeCloseTo((1 - (800 / 3) / 1200) / 2, 5);
    expect(maxCropWidth(SLOT_ASPECT.banner, 800, 1200)).toBeCloseTo(1, 5);
    expect(maxCropWidth(SLOT_ASPECT.banner, 1600, 600)).toBeCloseTo(1, 5);
    expect(maxCropWidth(SLOT_ASPECT.banner, 3000, 600)).toBeCloseTo(0.6, 5);
  });

  it('clampCrop limita larghezza minima e posizione dentro il fotogramma', () => {
    const aspect = 1;
    const tiny = clampCrop({ x: 0.9, y: 0.9, w: 0.01 }, aspect, 1000, 500);
    const max = maxCropWidth(aspect, 1000, 500);
    expect(tiny.w).toBeCloseTo(max * MIN_CROP, 5);
    expect(tiny.x).toBeLessThanOrEqual(1 - tiny.w + 1e-9);
    expect(tiny.y).toBeLessThanOrEqual(1 - cropHeight(tiny, aspect, 1000, 500) + 1e-9);
    const big = clampCrop({ x: -2, y: -3, w: 5 }, aspect, 1000, 500);
    expect(big.w).toBeCloseTo(max, 5);
    expect(big.x).toBe(0);
    expect(big.y).toBe(0);
  });

  it('moveCrop e resizeCrop restano dentro i bordi', () => {
    const aspect = 3;
    const vw = 1600;
    const vh = 900;
    const start = defaultCrop(aspect, vw, vh);
    const moved = moveCrop(start, 5, 5, aspect, vw, vh);
    expect(moved.x).toBeCloseTo(1 - start.w, 5);
    expect(moved.y).toBeCloseTo(1 - cropHeight(start, aspect, vw, vh), 5);
    expect(moved.w).toBeCloseTo(start.w, 5);
    const back = moveCrop(start, -5, -5, aspect, vw, vh);
    expect(back.x).toBe(0);
    expect(back.y).toBe(0);

    const shrunk = resizeCrop(start, 0.01, aspect, vw, vh);
    const max = maxCropWidth(aspect, vw, vh);
    expect(shrunk.w).toBeCloseTo(max * MIN_CROP, 5);
    expect(shrunk.x + shrunk.w / 2).toBeCloseTo(start.x + start.w / 2, 1);
    const grown = resizeCrop(start, 9, aspect, vw, vh);
    expect(grown.w).toBeCloseTo(max, 5);
    expect(grown.x).toBeCloseTo(0, 5);
  });

  it('sourceRect converte le frazioni in pixel del video', () => {
    const r = sourceRect({ x: 0.25, y: 0.5, w: 0.5 }, 1, 400, 400);
    expect(r.sx).toBeCloseTo(100, 5);
    expect(r.sy).toBeCloseTo(200, 5);
    expect(r.sw).toBeCloseTo(200, 5);
    expect(r.sh).toBeCloseTo(200, 5);
    const r2 = sourceRect({ x: 0, y: 0, w: 0.6 }, 3, 1200, 900);
    expect(r2.sw).toBeCloseTo(720, 5);
    expect(r2.sh).toBeCloseTo(240, 5);
  });
});

describe('clip e piano di esportazione', () => {
  it('clampClip rispetta durata minima, massima e i limiti del video', () => {
    expect(clampClip(0, 10000, 10000)).toEqual({ startMs: 0, durationMs: MAX_CLIP_MS });
    expect(clampClip(0, 10, 5000)).toEqual({ startMs: 0, durationMs: MIN_CLIP_MS });
    expect(clampClip(9000, 1000, 5000)).toEqual({ startMs: 4000, durationMs: 1000 });
    expect(clampClip(-5, 500, 300)).toEqual({ startMs: 0, durationMs: 300 });
    expect(defaultClip(2000)).toEqual({ startMs: 0, durationMs: 2000 });
    expect(defaultClip(0).durationMs).toBeGreaterThan(0);
  });

  it('sampleTimes genera il numero di fotogrammi atteso dentro l\u2019intervallo', () => {
    const clip = { startMs: 1000, durationMs: 2000 };
    const times = sampleTimes(clip, 10);
    expect(times).toHaveLength(frameCount(2000, 10));
    expect(times[0]).toBe(1000);
    expect(times[times.length - 1]).toBeLessThan(3000);
    expect(times[times.length - 1]).toBeCloseTo(2900, 5);
    expect(frameCount(400, 12)).toBe(5);
    expect(frameCount(10, 4)).toBe(2);
    expect(delayForFps(10)).toBe(10);
    expect(delayForFps(12)).toBe(8);
    expect(delayForFps(4)).toBe(25);
  });

  it('i piani di esportazione sono in ordine decrescente di dimensione e qualità', () => {
    for (const slot of ['pfp', 'banner'] as const) {
      const plans = animPlans(slot);
      expect(plans.length).toBeGreaterThanOrEqual(5);
      for (let i = 1; i < plans.length; i++) {
        const prev = plans[i - 1]!;
        const cur = plans[i]!;
        expect(cur.width).toBeLessThanOrEqual(prev.width);
        expect(cur.colors).toBeLessThanOrEqual(prev.colors);
        expect(cur.fps).toBeLessThanOrEqual(prev.fps);
      }
      for (const p of plans) expect(p.width / p.height).toBeCloseTo(SLOT_ASPECT[slot], 5);
      expect(plans[0]!.fps).toBe(BASE_FPS[slot]);
    }
  });

  it('fitRect centra il video nello stage mantenendo le proporzioni', () => {
    const r = fitRect(300, 300, 1600, 800);
    expect(r.width).toBeCloseTo(300, 5);
    expect(r.height).toBeCloseTo(150, 5);
    expect(r.left).toBeCloseTo(0, 5);
    expect(r.top).toBeCloseTo(75, 5);
    const b = fitRect(400, 200, 800, 1200);
    expect(b.height).toBeCloseTo(200, 5);
    expect(b.width).toBeCloseTo(400 / 3, 5);
    expect(b.left).toBeCloseTo((400 - 400 / 3) / 2, 5);
  });

  it('formatta i tempi in minuti:secondi.decimi', () => {
    expect(formatClipTime(0)).toBe('0:00.0');
    expect(formatClipTime(1500)).toBe('0:01.5');
    expect(formatClipTime(61000)).toBe('1:01.0');
  });
});

describe('riconoscimento del file', () => {
  it('distingue video, immagini ferme e altri file', () => {
    expect(isVideoFile({ type: 'video/mp4', name: 'clip.mp4' })).toBe(true);
    expect(isVideoFile({ type: 'video/webm', name: 'clip' })).toBe(true);
    expect(isVideoFile({ type: '', name: 'clip.MOV' })).toBe(true);
    expect(isVideoFile({ type: 'image/png', name: 'clip.mp4' })).toBe(false);
    expect(isVideoFile({ type: 'application/pdf', name: 'doc.pdf' })).toBe(false);

    expect(isStillImageFile({ type: 'image/jpeg', name: 'a.jpg' })).toBe(true);
    expect(isStillImageFile({ type: 'image/webp', name: 'a' })).toBe(true);
    expect(isStillImageFile({ type: '', name: 'a.PNG' })).toBe(true);
    expect(isStillImageFile({ type: 'image/gif', name: 'a.gif' })).toBe(false);
    expect(isStillImageFile({ type: 'video/mp4', name: 'a.mp4' })).toBe(false);
  });
});

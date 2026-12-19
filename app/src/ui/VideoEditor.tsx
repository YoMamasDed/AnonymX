import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { Button, Modal } from './components';
import { Icon } from './icons';
import {
  MAX_CLIP_MS,
  MIN_CLIP_MS,
  SLOT_ASPECT,
  clampClip,
  cropHeight,
  defaultClip,
  defaultCrop,
  formatClipTime,
  moveCrop,
  resizeCrop,
  type Clip,
  type Crop,
  type EditSlot,
} from './media-edit';

interface VideoEditorProps {
  slot: EditSlot;
  file: File;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (crop: Crop, clip: Clip) => void;
}

export function VideoEditor({ slot, file, busy, onCancel, onConfirm }: VideoEditorProps) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [totalMs, setTotalMs] = useState(0);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [clip, setClip] = useState<Clip>({ startMs: 0, durationMs: MIN_CLIP_MS });
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  const aspect = SLOT_ASPECT[slot];

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    setDims(null);
    setError(null);
  }, [file]);

  const onLoaded = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    const ms = Number.isFinite(v.duration) ? v.duration * 1000 : 0;
    const total = ms > 0 ? ms : MAX_CLIP_MS;
    setDims({ w: v.videoWidth, h: v.videoHeight });
    setTotalMs(total);
    setClip(defaultClip(total));
    setCrop(defaultCrop(aspect, v.videoWidth, v.videoHeight));
    try {
      v.currentTime = 0;
    } catch {
    }
  };

  const onTime = () => {
    const v = videoRef.current;
    if (!v) return;
    const start = clip.startMs / 1000;
    const end = (clip.startMs + clip.durationMs) / 1000;
    if (!playing) return;
    if (v.currentTime >= end - 0.03 || v.currentTime < start - 0.05) {
      try {
        v.currentTime = start;
      } catch {
      }
    }
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (playing) {
      v.pause();
      setPlaying(false);
      return;
    }
    try {
      v.currentTime = clip.startMs / 1000;
    } catch {
    }
    setPlaying(true);
    void v.play().catch(() => setPlaying(false));
  };

  const updateClip = (startMs: number, durationMs: number) => {
    const next = clampClip(startMs, durationMs, totalMs);
    setClip(next);
    const v = videoRef.current;
    if (v) {
      try {
        v.currentTime = next.startMs / 1000;
      } catch {
      }
    }
  };

  const dragCrop = (e: PointerEvent) => {
    const v = videoRef.current;
    if (!v || !dims) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const box = el.parentElement!.getBoundingClientRect();
    const from = crop!;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / box.width;
      const dy = (ev.clientY - startY) / box.height;
      setCrop(moveCrop(from, dx, dy, aspect, dims.w, dims.h));
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  const dragCropHandle = (e: PointerEvent) => {
    e.stopPropagation();
    const v = videoRef.current;
    if (!v || !dims) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const box = (el.parentElement!.parentElement as HTMLElement).getBoundingClientRect();
    const from = crop!;
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / box.width;
      setCrop(resizeCrop(from, from.w + dx, aspect, dims.w, dims.h));
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  };

  const ready = dims !== null && crop !== null;
  const maxDur = Math.max(1, Math.min(MAX_CLIP_MS, totalMs));
  const minDur = Math.min(MIN_CLIP_MS, maxDur);
  const startFrac = totalMs > 0 ? clip.startMs / totalMs : 0;
  const endFrac = totalMs > 0 ? (clip.startMs + clip.durationMs) / totalMs : 1;
  const cropTop = crop && dims ? crop.y * 100 : 0;
  const cropLeft = crop && dims ? crop.x * 100 : 0;
  const cropW = crop ? crop.w * 100 : 100;
  const cropH = crop && dims ? cropHeight(crop, aspect, dims.w, dims.h) * 100 : 100;

  return (
    <Modal
      title={slot === 'pfp' ? 'Ritaglia la foto profilo' : 'Ritaglia il banner'}
      onClose={onCancel}
      dismissable={!busy}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Annulla
          </Button>
          <Button variant="primary" busy={busy} disabled={!ready} onClick={() => crop && onConfirm(crop, clip)}>
            Usa questo ritaglio
          </Button>
        </>
      }
    >
      <div class="editor">
        <div class="editor-stage">
          <div class="editor-video-wrap">
            <video
              ref={videoRef}
              src={url}
              muted
              playsInline
              preload="auto"
              onLoadedData={onLoaded}
              onError={() => setError('Formato video non supportato dal browser.')}
              onTimeUpdate={onTime}
              onEnded={() => setPlaying(false)}
            />
            {crop && dims ? (
              <div
                class="editor-crop"
                role="slider"
                aria-label="Sposta il ritaglio"
                aria-valuetext={`Ritaglio ${Math.round(crop.w * 100)}%`}
                tabIndex={0}
                style={{ left: `${cropLeft}%`, top: `${cropTop}%`, width: `${cropW}%`, height: `${cropH}%` }}
                onPointerDown={dragCrop}
                onKeyDown={(e) => {
                  const step = e.shiftKey ? 0.01 : 0.04;
                  if (e.key === 'ArrowLeft') setCrop(moveCrop(crop, -step, 0, aspect, dims.w, dims.h));
                  else if (e.key === 'ArrowRight') setCrop(moveCrop(crop, step, 0, aspect, dims.w, dims.h));
                  else if (e.key === 'ArrowUp') setCrop(moveCrop(crop, 0, -step, aspect, dims.w, dims.h));
                  else if (e.key === 'ArrowDown') setCrop(moveCrop(crop, 0, step, aspect, dims.w, dims.h));
                  else if (e.key === '+' || e.key === '=') setCrop(resizeCrop(crop, crop.w + step, aspect, dims.w, dims.h));
                  else if (e.key === '-') setCrop(resizeCrop(crop, crop.w - step, aspect, dims.w, dims.h));
                  else return;
                  e.preventDefault();
                }}
              >
                <button
                  type="button"
                  class="editor-crop-handle"
                  aria-label="Ridimensiona il ritaglio"
                  onPointerDown={dragCropHandle}
                />
              </div>
            ) : null}
          </div>
        </div>

        {error ? (
          <div class="callout callout-danger" role="alert">
            <Icon name="alert" size={18} />
            <div>{error}</div>
          </div>
        ) : null}

        {ready ? (
          <>
            <div class="editor-row">
              <Button size="sm" icon={playing ? 'pause' : 'play'} onClick={togglePlay}>
                {playing ? 'Pausa' : 'Anteprima'}
              </Button>
              <span class="small muted mono">
                {formatClipTime(clip.startMs)} – {formatClipTime(clip.startMs + clip.durationMs)}
              </span>
              <span class="grow" />
              <span class="small muted">
                {dims.w}×{dims.h} · {Math.round(clip.durationMs / 100) / 10}s
              </span>
            </div>

            <div class="editor-timeline" aria-hidden="true">
              <div class="editor-timeline-track">
                <div class="editor-timeline-sel" style={{ left: `${startFrac * 100}%`, width: `${Math.max(0, endFrac - startFrac) * 100}%` }} />
              </div>
            </div>

            <label class="editor-field">
              <span class="small muted">Inizio</span>
              <input
                type="range"
                min={0}
                max={Math.max(1, Math.round(totalMs))}
                step={10}
                value={Math.round(clip.startMs)}
                onInput={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  updateClip(Math.min(v, Math.max(0, totalMs - clip.durationMs)), clip.durationMs);
                }}
              />
              <span class="small mono">{formatClipTime(clip.startMs)}</span>
            </label>
            <label class="editor-field">
              <span class="small muted">Durata</span>
              <input
                type="range"
                min={Math.round(minDur)}
                max={Math.round(maxDur)}
                step={10}
                value={Math.round(clip.durationMs)}
                onInput={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  updateClip(Math.min(clip.startMs, Math.max(0, totalMs - v)), v);
                }}
              />
              <span class="small mono">{(clip.durationMs / 1000).toFixed(1)}s</span>
            </label>
            <p class="small muted">
              Trascina il riquadro per scegliere il pezzo di video da usare; usa la maniglia in basso a destra per rimpicciolirlo (al massimo {Math.round(MAX_CLIP_MS / 1000)} secondi, almeno{' '}
              {(Math.min(MIN_CLIP_MS, totalMs) / 1000).toFixed(1)}). Il video viene trasformato in una GIF animata e i metadati vengono rimossi.
            </p>
          </>
        ) : !error ? (
          <p class="small muted">Caricamento del video…</p>
        ) : null}
      </div>
    </Modal>
  );
}

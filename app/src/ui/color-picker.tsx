import { useEffect, useId, useRef, useState } from 'preact/hooks';

import { clamp01, hexToHsv, hsvToHex, normalizeHex, type Hsv } from './color';
import { IconButton } from './components';

export function ColorField({
  label,
  value,
  open,
  panelId,
  onToggle,
  onClose,
  buttonRef,
}: {
  label: string;
  value: string;
  open: boolean;
  panelId: string;
  onToggle: () => void;
  onClose: () => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}) {
  const labelId = useId();
  return (
    <div class="cp-field">
      <span class="field-label" id={labelId}>
        {label}
      </span>
      <button
        ref={buttonRef}
        type="button"
        class={`cp-trigger${open ? ' is-open' : ''}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-labelledby={labelId}
        aria-haspopup="dialog"
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <span class="cp-trigger-chip" style={{ background: value }} aria-hidden="true" />
        <span class="cp-trigger-hex">{value}</span>
      </button>
    </div>
  );
}

export function ColorPanel({
  id,
  label,
  value,
  onChange,
  onClose,
  swatches = [],
}: {
  id: string;
  label: string;
  value: string;
  onChange: (hex: string) => void;
  onClose: () => void;
  swatches?: readonly string[];
}) {
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;
  const emitted = useRef(value.toUpperCase());
  const [hexText, setHexText] = useState(value);
  const [hexBad, setHexBad] = useState(false);
  const svRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  useEffect(() => {
    if (value.toUpperCase() === emitted.current) return;
    emitted.current = value.toUpperCase();
    setHsv(hexToHsv(value));
    setHexText(value);
    setHexBad(false);
  }, [value]);

  const emit = (next: Hsv) => {
    setHsv(next);
    const hex = hsvToHex(next.h, next.s, next.v);
    emitted.current = hex;
    setHexText(hex);
    setHexBad(false);
    onChange(hex);
  };

  const pick = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const s = clamp01((clientX - r.left) / r.width);
    const v = 1 - clamp01((clientY - r.top) / r.height);
    const cur = hsvRef.current;
    if (Math.abs(cur.s - s) < 0.002 && Math.abs(cur.v - v) < 0.002) return;
    emit({ ...cur, s, v });
  };

  const nudge = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const cur = hsvRef.current;
    let s = cur.s;
    let v = cur.v;
    if (e.key === 'ArrowLeft') s -= step;
    else if (e.key === 'ArrowRight') s += step;
    else if (e.key === 'ArrowUp') v += step;
    else if (e.key === 'ArrowDown') v -= step;
    else return;
    e.preventDefault();
    emit({ ...cur, s: clamp01(s), v: clamp01(v) });
  };

  const hue = Math.round(hsv.h) % 360;
  const sPct = Math.round(hsv.s * 100);
  const vPct = Math.round(hsv.v * 100);

  return (
    <div
      id={id}
      class="cp-panel"
      role="dialog"
      aria-label={`Selettore colori: ${label}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div class="cp-head">
        <span class="cp-preview" style={{ background: value }} aria-hidden="true" />
        <div class="cp-head-text">
          <span class="cp-title">{label}</span>
          <span class="cp-code">{value}</span>
        </div>
        <IconButton icon="x" label="Chiudi selettore colori" size={16} onClick={onClose} />
      </div>

      <div class="cp-body">
        <div
          ref={svRef}
          class="cp-sv"
          role="slider"
          tabIndex={0}
          aria-label={`Saturazione e luminosità di ${label}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={vPct}
          aria-valuetext={`Saturazione ${sPct}%, luminosità ${vPct}%`}
          style={{
            background: `linear-gradient(to top, #000, rgba(0, 0, 0, 0)), linear-gradient(to right, #fff, hsl(${hue}, 100%, 50%))`,
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            const el = e.currentTarget as HTMLDivElement;
            el.setPointerCapture(e.pointerId);
            el.focus({ preventScroll: true });
            dragging.current = true;
            pick(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (dragging.current) pick(e.clientX, e.clientY);
          }}
          onPointerUp={(e) => {
            dragging.current = false;
            const el = e.currentTarget as HTMLDivElement;
            if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
          onKeyDown={nudge}
        >
          <span
            class="cp-sv-knob"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: value }}
            aria-hidden="true"
          />
        </div>

        <div class="cp-side">
          <label class={`cp-hex${hexBad ? ' is-invalid' : ''}`}>
            <span class="sr-only">Codice esadecimale</span>
            <span class="cp-hex-hash" aria-hidden="true">
              #
            </span>
            <input
              class="cp-hex-input"
              value={hexText.replace(/^#/, '')}
              maxLength={6}
              spellcheck={false}
              autocomplete="off"
              autocapitalize="characters"
              aria-invalid={hexBad ? 'true' : undefined}
              onInput={(e) => {
                const raw = (e.target as HTMLInputElement).value;
                setHexText(raw);
                const norm = normalizeHex(raw);
                if (!norm) {
                  setHexBad(raw.trim() !== '');
                  return;
                }
                const next = hexToHsv(norm);
                emit(next);
              }}
              onBlur={() => {
                if (hexBad) {
                  setHexText(value);
                  setHexBad(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          </label>
          {swatches.length > 0 ? (
            <div class="cp-swatches" role="group" aria-label="Colori rapidi">
              {swatches.map((c) => {
                const on = value.toUpperCase() === c.toUpperCase();
                return (
                  <button
                    key={c}
                    type="button"
                    class={`cp-swatch${on ? ' is-active' : ''}`}
                    style={{ background: c }}
                    title={c}
                    aria-label={`Usa ${c}`}
                    aria-pressed={on}
                    onClick={() => emit(hexToHsv(c))}
                  />
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      <input
        type="range"
        class="cp-hue"
        min={0}
        max={360}
        step={1}
        value={hue}
        aria-label={`Tonalità di ${label}`}
        onInput={(e) => emit({ ...hsvRef.current, h: Number((e.target as HTMLInputElement).value) })}
      />
    </div>
  );
}

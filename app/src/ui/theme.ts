/**
 * Tema: pochi valori scelti dall'utente (sfondo, accento, testo, forme) da cui
 * si ricavano tutti i colori dell'interfaccia. Un tema è SOLO DATI: colori
 * esadecimali e numeri limitati, validati in modo rigido, così anche un tema
 * importato da un file non può contenere nulla di eseguibile.
 *
 * Predefinito: Nero Deep #000000 come colore primario, Cyber Orange #FF6600
 * come accento.
 */

import { cleanName } from '../domain/sanitize';

export interface Theme {
  id: string;
  name: string;
  /** Colore primario: lo sfondo dell'app. */
  bg: string;
  /** Colore d'accento: pulsanti, selezioni, messaggi in uscita. */
  accent: string;
  /** Colore del testo. */
  text: string;
  /** Arrotondamento degli angoli, in pixel. */
  radius: number;
  /** Scala del testo (1 = normale). */
  fontScale: number;
  density: 'comfortable' | 'compact';
}

export const DEFAULT_THEME: Theme = {
  id: 'nero-deep',
  name: 'Nero Deep + Cyber Orange',
  bg: '#000000',
  accent: '#FF6600',
  text: '#F2F2F2',
  radius: 14,
  fontScale: 1,
  density: 'comfortable',
};

export const PRESETS: readonly Theme[] = [
  DEFAULT_THEME,
  { id: 'grafite', name: 'Grafite', bg: '#121315', accent: '#FF8A3D', text: '#ECECEC', radius: 12, fontScale: 1, density: 'comfortable' },
  { id: 'notte', name: 'Notte blu', bg: '#050A16', accent: '#4DA3FF', text: '#E8EEF9', radius: 16, fontScale: 1, density: 'comfortable' },
  { id: 'foresta', name: 'Foresta', bg: '#04100A', accent: '#3DDC84', text: '#E6F2EA', radius: 10, fontScale: 1, density: 'comfortable' },
  { id: 'carta', name: 'Carta (chiaro)', bg: '#FAF7F2', accent: '#E85D04', text: '#1B1B1B', radius: 14, fontScale: 1, density: 'comfortable' },
  { id: 'contrasto', name: 'Alto contrasto', bg: '#000000', accent: '#FFD400', text: '#FFFFFF', radius: 6, fontScale: 1.1, density: 'comfortable' },
];

// ───────────────────────────── Colori ─────────────────────────────

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHex(v: unknown): v is string {
  return typeof v === 'string' && HEX.test(v);
}

type RGB = [number, number, number];

function toRgb(hex: string): RGB {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function toHex([r, g, b]: RGB): string {
  const h = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** Mescola `a` verso `b` della frazione `t` (0..1). */
export function mix(a: string, b: string, t: number): string {
  const x = toRgb(a);
  const y = toRgb(b);
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Nero o bianco, quello che si legge meglio sopra `bg`. */
export function readableOn(bg: string): string {
  return contrastRatio(bg, '#000000') >= contrastRatio(bg, '#FFFFFF') ? '#000000' : '#FFFFFF';
}

// ───────────────────────────── Derivazione ─────────────────────────────

export function isLight(t: Theme): boolean {
  return luminance(t.bg) > 0.4;
}

/** Un colore intermedio tra sfondo e testo che si legge (≥ `min`:1) anche sulle superfici più chiare/scure dello sfondo. */
export function mutedText(bg: string, text: string, min = 4.6): string {
  const worstSurface = mix(bg, text, 0.15);
  for (let t = 0.55; t <= 1.0001; t += 0.03) {
    const c = mix(bg, text, t);
    if (contrastRatio(c, bg) >= min && contrastRatio(c, worstSurface) >= min) return c;
  }
  return text;
}

/** L'accento usato COME TESTO: se non contrasta abbastanza con lo sfondo lo si scurisce/schiarisce quanto basta. */
export function accentText(bg: string, accent: string, text: string, min = 4.6): string {
  const worstSurface = mix(bg, text, 0.15);
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const c = mix(accent, text, t);
    if (contrastRatio(c, bg) >= min && contrastRatio(c, worstSurface) >= min) return c;
  }
  return text;
}

export function deriveTokens(t: Theme): Record<string, string> {
  const compact = t.density === 'compact';
  return {
    '--bg': t.bg,
    '--surface': mix(t.bg, t.text, 0.05),
    '--surface-2': mix(t.bg, t.text, 0.1),
    '--surface-3': mix(t.bg, t.text, 0.15),
    '--border': mix(t.bg, t.text, 0.16),
    '--text': t.text,
    '--muted': mutedText(t.bg, t.text),
    '--accent': t.accent,
    '--accent-text': accentText(t.bg, t.accent, t.text),
    '--accent-strong': mix(t.accent, isLight(t) ? '#000000' : '#FFFFFF', 0.14),
    '--accent-soft': mix(t.bg, t.accent, 0.18),
    '--on-accent': readableOn(t.accent),
    '--danger': isLight(t) ? '#C62828' : '#FF5A5F',
    '--ok': isLight(t) ? '#2E7D32' : '#3DDC84',
    '--warn': isLight(t) ? '#B26A00' : '#FFC247',
    '--radius': `${t.radius}px`,
    '--radius-sm': `${Math.max(2, Math.round(t.radius * 0.55))}px`,
    '--font-scale': String(t.fontScale),
    '--gap': compact ? '8px' : '12px',
    '--row-pad': compact ? '8px' : '12px',
    '--scheme': isLight(t) ? 'light' : 'dark',
  };
}

export function applyTheme(t: Theme, root: HTMLElement = document.documentElement): void {
  const tokens = deriveTokens(t);
  for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, v);
  root.style.setProperty('color-scheme', tokens['--scheme']!);
  root.dataset.scheme = tokens['--scheme']!;
  // Colore della barra del titolo della PWA / del browser.
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t.bg);
}

// ───────────────────────────── Validazione e salvataggio ─────────────────────────────

/** Accetta soltanto un tema ben formato; qualunque altra cosa è scartata. Nessun campo extra passa. */
export function parseTheme(raw: unknown): Theme | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  // Stessa ripulitura dei nomi che arrivano dagli altri: via controlli e caratteri bidirezionali (che falsificano ciò che si legge).
  const name = typeof o.name === 'string' ? cleanName(o.name, '') : '';
  const id = typeof o.id === 'string' && /^[a-z0-9-]{1,40}$/.test(o.id) ? o.id : 'personalizzato';
  if (!name || !isHex(o.bg) || !isHex(o.accent) || !isHex(o.text)) return null;
  if (typeof o.radius !== 'number' || !Number.isFinite(o.radius) || o.radius < 0 || o.radius > 28) return null;
  if (typeof o.fontScale !== 'number' || !Number.isFinite(o.fontScale) || o.fontScale < 0.85 || o.fontScale > 1.4) return null;
  if (o.density !== 'comfortable' && o.density !== 'compact') return null;
  // Un tema illeggibile non si applica: il testo deve contrastare con lo sfondo.
  if (contrastRatio(o.bg, o.text) < 3) return null;
  return {
    id,
    name,
    bg: o.bg.toUpperCase(),
    accent: o.accent.toUpperCase(),
    text: o.text.toUpperCase(),
    radius: Math.round(o.radius),
    fontScale: Math.round(o.fontScale * 100) / 100,
    density: o.density,
  };
}

const KEY = 'ax.theme.v1';

export function loadTheme(): Theme {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = parseTheme(JSON.parse(raw));
      if (parsed) return parsed;
    }
  } catch {
    // storage non disponibile o dati corrotti: tema predefinito
  }
  return DEFAULT_THEME;
}

export function saveTheme(t: Theme): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
  } catch {
    // il tema vale comunque per questa sessione
  }
}

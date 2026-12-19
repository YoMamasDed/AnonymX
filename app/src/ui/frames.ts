export interface ProfileFrame {
  id: string;
  name: string;
  animated: boolean;
}

const COLORS = ['#FF6600', '#FFB020', '#FF3D81', '#7C5CFF', '#22D3EE', '#34D399', '#F43F5E', '#FACC15', '#A3E635', '#FB7185'] as const;
const COLOR_NAMES = ['Arancio', 'Ambra', 'Magenta', 'Viola', 'Ciano', 'Verde', 'Corallo', 'Giallo', 'Lime', 'Rosa'] as const;

const C43 = 2 * Math.PI * 43;

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function polar(r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [r2(50 + r * Math.cos(rad)), r2(50 + r * Math.sin(rad))];
}

function ring(color: string, r: number, w: number, attrs = ''): string {
  return `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"${attrs}/>`;
}

function star(x: number, y: number, outer: number, inner: number, fill: string, attrs = ''): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rad = ((i * 36 - 90) * Math.PI) / 180;
    const rr = i % 2 === 0 ? outer : inner;
    pts.push(`${r2(x + rr * Math.cos(rad))},${r2(y + rr * Math.sin(rad))}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="${fill}"${attrs}/>`;
}

function arc(r: number, from: number, to: number, color: string, w: number, attrs = ''): string {
  const [x1, y1] = polar(r, from);
  const [x2, y2] = polar(r, to);
  const large = to - from > 180 ? 1 : 0;
  return `<path d="M${x1} ${y1}A${r} ${r} 0 ${large} 1 ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"${attrs}/>`;
}

function dots(count: number, radius: number, dotR: number, c: string, a: string, attrs = ''): string {
  let s = '';
  for (let i = 0; i < count; i++) {
    const [x, y] = polar(radius, (i * 360) / count);
    s += `<circle cx="${x}" cy="${y}" r="${dotR}" fill="${i % 2 === 0 ? c : a}"${attrs}/>`;
  }
  return s;
}

type Builder = (c: string, a: string, b: string, dur: number) => string;

const NORMAL: Builder[] = [
  (c, a) => ring(c, 43, 12) + ring(a, 48.2, 2.2) + ring(a, 37.4, 1.6, ' opacity="0.9"'),
  (c, a, b) => ring(c, 46.6, 5.6) + ring(a, 40.2, 5.6) + dots(4, 43.4, 1.9, b, b).replace(/r="1\.9"/g, 'r="1.9"'),
  (c, a) => ring(c, 43, 12, ' stroke-dasharray="11 5.89" stroke-linecap="round"') + ring(a, 37.2, 1.8),
  (c, a) => ring(c, 43, 12, ' stroke-dasharray="56.3 11.245"') + ring(a, 38.2, 3),
  (c, a) => dots(12, 43, 3.6, c, a),
  (c, a) => {
    let s = '';
    for (let i = 0; i < 16; i++) s += `<rect x="47.4" y="3.2" width="5.2" height="9.2" rx="1.6" fill="${i % 2 === 0 ? c : a}" transform="rotate(${i * 22.5} 50 50)"/>`;
    return s;
  },
  (c, a) => {
    let s = '';
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(43, i * 45);
      s += star(x, y, 6, 2.6, i % 2 === 0 ? c : a);
    }
    return s;
  },
  (c, a, b) => {
    let s = ring(b, 37.5, 1.8, ' opacity="0.85"');
    for (let i = 0; i < 12; i++) {
      const [x, y] = polar(43, i * 30);
      s += `<rect x="-2.8" y="-2.8" width="5.6" height="5.6" rx="1" fill="${i % 2 === 0 ? c : a}" transform="translate(${x} ${y}) rotate(45)"/>`;
    }
    return s;
  },
  (c, a) => {
    let s = ring(a, 37.3, 1.6);
    for (let i = 0; i < 12; i++) {
      const deg = i * 30;
      const [x, y] = polar(43.2, deg);
      s += `<path d="M0 -4.6 L4 3.2 L-4 3.2 Z" fill="${i % 2 === 0 ? c : a}" transform="translate(${x} ${y}) rotate(${deg + 90})"/>`;
    }
    return s;
  },
  (c, a, b) => {
    const d = r2(C43 / 24);
    return ring(b, 37.4, 1.6) + ring(c, 43, 12, ` stroke-dasharray="${d} ${d}"`) + ring(a, 43, 12, ` stroke-dasharray="${d} ${d}" stroke-dashoffset="${d}"`);
  },
];

const O_A = (dur: number) => `<animateTransform attributeName="transform" type="rotate" from="0 50 50" to="360 50 50" dur="${dur}s" repeatCount="indefinite"/>`;
const O_B = (dur: number) => `<animateTransform attributeName="transform" type="rotate" from="360 50 50" to="0 50 50" dur="${dur}s" repeatCount="indefinite"/>`;

const ANIMATED: Builder[] = [
  (c, a, _b, dur) => ring(a, 37.4, 2, ' opacity="0.85"') + `<g>${O_A(dur)}${ring(c, 43, 12, ' stroke-dasharray="11 5.89" stroke-linecap="round"')}<circle cx="${polar(43, 0)[0]}" cy="${polar(43, 0)[1]}" r="3.4" fill="${a}"/></g>`,
  (c, a, _b, dur) =>
    `<circle cx="50" cy="50" r="43" fill="none" stroke="${c}" stroke-width="11"><animate attributeName="stroke-width" values="8;14;8" dur="${dur}s" repeatCount="indefinite"/></circle>` +
    `<circle cx="50" cy="50" r="48.3" fill="none" stroke="${a}" stroke-width="2.2"><animate attributeName="opacity" values="0.25;1;0.25" dur="${dur}s" repeatCount="indefinite"/></circle>` +
    `<circle cx="50" cy="50" r="37.3" fill="none" stroke="${a}" stroke-width="1.8"><animate attributeName="opacity" values="1;0.25;1" dur="${dur}s" repeatCount="indefinite"/></circle>`,
  (c, a, b, dur) => {
    let s = ring('#0b0b0f', 43, 7, ' opacity="0.45"') + ring(a, 37.3, 1.6) + `<g>${O_A(dur)}`;
    [c, a, b].forEach((col, i) => {
      const [x, y] = polar(43, i * 120);
      s += `<circle cx="${x}" cy="${y}" r="4.4" fill="${col}"/>`;
    });
    return s + '</g>';
  },
  (c, a, b, dur) =>
    `<circle cx="50" cy="50" r="43" fill="none" stroke="${c}" stroke-width="12"><animate attributeName="stroke" values="${c};${a};${b};${c}" dur="${dur}s" repeatCount="indefinite"/></circle>` +
    `<circle cx="50" cy="50" r="48.2" fill="none" stroke="${a}" stroke-width="2.2"><animate attributeName="stroke" values="${a};${b};${c};${a}" dur="${dur}s" repeatCount="indefinite"/></circle>` +
    `<circle cx="50" cy="50" r="37.4" fill="none" stroke="${a}" stroke-width="1.8"><animate attributeName="opacity" values="0.35;1;0.35" dur="${dur}s" repeatCount="indefinite"/></circle>`,
  (c, a, b) => {
    let s = ring(b, 38, 1.4, ' opacity="0.7"');
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(43, i * 45);
      s += star(x, y, 6.2, 2.7, i % 2 === 0 ? c : a, `<animate attributeName="opacity" values="1;0.15;1" dur="1.6s" begin="${r2(i * 0.2)}s" repeatCount="indefinite"/>`);
    }
    return s;
  },
  (c, a, _b, dur) => {
    const d = r2(C43 / 4);
    return (
      `<g>${O_A(dur)}${ring(c, 43, 10, ` stroke-dasharray="${d} ${r2(d + 0.05)}" stroke-linecap="round"`)}</g>` +
      `<g>${O_B(dur)}${ring(a, 43, 10, ` stroke-dasharray="${d} ${r2(d + 0.05)}" stroke-dashoffset="${d}" stroke-linecap="round"`)}</g>`
    );
  },
  (c, a) => {
    let s = ring(a, 37.4, 1.5, ' opacity="0.7"');
    for (let i = 0; i < 12; i++) {
      const [x, y] = polar(43, i * 30);
      s += `<circle cx="${x}" cy="${y}" r="3" fill="${i % 2 === 0 ? c : a}"><animate attributeName="r" values="2;4.2;2" dur="1.8s" begin="${r2(i * 0.15)}s" repeatCount="indefinite"/></circle>`;
    }
    return s;
  },
  (c, a) => {
    let s = '';
    for (let i = 0; i < 6; i++) {
      s += arc(44.5, i * 60 + 7, (i + 1) * 60 - 7, i % 2 === 0 ? c : a, 8.5, `<animate attributeName="opacity" values="1;0.15;1" dur="1.8s" begin="${r2(i * 0.3)}s" repeatCount="indefinite"/>`);
    }
    return s;
  },
  (c, a, _b, dur) => {
    const c1 = 2 * Math.PI * 47.2;
    const c2 = 2 * Math.PI * 40.4;
    const d1 = r2(c1 / 50);
    const d2 = r2(c2 / 40);
    return (
      `<g>${O_A(dur)}${ring(c, 47.2, 5.4, ` stroke-dasharray="${d1} ${d1}"`)}</g>` +
      `<g>${O_B(dur)}${ring(a, 40.4, 5.4, ` stroke-dasharray="${d2} ${d2}"`)}</g>` +
      `<circle cx="${polar(46, 0)[0]}" cy="${polar(46, 0)[1]}" r="1.6" fill="#ffffff" opacity="0.9"/>`
    );
  },
  (c, a, b, dur) => {
    const p = r2(C43 / 12);
    const dash = r2(p / 2);
    const c3 = 2 * Math.PI * 48.3;
    const d3 = r2(c3 / 38);
    return (
      ring(b, 37.4, 1.6, ' opacity="0.85"') +
      `<circle cx="50" cy="50" r="43" fill="none" stroke="${c}" stroke-width="12" stroke-dasharray="${dash} ${r2(p - dash)}"><animate attributeName="stroke-dashoffset" from="0" to="${-p * 2}" dur="${dur}s" repeatCount="indefinite"/></circle>` +
      `<circle cx="50" cy="50" r="48.3" fill="none" stroke="${a}" stroke-width="2.2" stroke-dasharray="${d3} ${d3}"><animate attributeName="stroke-dashoffset" from="0" to="${-d3 * 4}" dur="${r2(dur / 2)}s" repeatCount="indefinite"/></circle>`
    );
  },
];

const NORMAL_NAMES = [
  'Anello',
  'Anello doppio',
  'Anello tratteggiato',
  'Anello a spicchi',
  'Anello a punti',
  'Anello borchiato',
  'Anello di stelle',
  'Anello di rombi',
  'Anello a punte',
  'Anello intrecciato',
] as const;

const ANIMATED_NAMES = [
  'Anello rotante',
  'Anello pulsante',
  'Anello orbitante',
  'Anello cangiante',
  'Anello scintillante',
  'Anello a doppia rotazione',
  'Anello respirante',
  'Anello lampeggiante',
  'Anello controrotante',
  'Anello in marcia',
] as const;

const ANIM_DURATIONS = [6, 1.6, 5, 6, 2.4, 8, 2.2, 2.4, 7, 2.4] as const;

function buildFrames(): ProfileFrame[] {
  const list: ProfileFrame[] = [];
  for (let f = 0; f < NORMAL_NAMES.length; f++) {
    for (let v = 0; v < 5; v++) {
      const ci = (f * 2 + v) % COLORS.length;
      list.push({ id: `f-${String(f * 5 + v + 1).padStart(2, '0')}`, name: `${NORMAL_NAMES[f]} ${COLOR_NAMES[ci]}`, animated: false });
    }
  }
  for (let f = 0; f < ANIMATED_NAMES.length; f++) {
    for (let v = 0; v < 5; v++) {
      const ci = (f * 2 + v + 5) % COLORS.length;
      list.push({ id: `a-${String(f * 5 + v + 1).padStart(2, '0')}`, name: `${ANIMATED_NAMES[f]} ${COLOR_NAMES[ci]}`, animated: true });
    }
  }
  return list;
}

export const FRAMES: readonly ProfileFrame[] = buildFrames();

const BY_ID = new Map(FRAMES.map((f) => [f.id, f]));

export function findFrame(id: string | null | undefined): ProfileFrame | undefined {
  return id ? BY_ID.get(id) : undefined;
}

function colorsFor(index: number): [string, string, string] {
  return [COLORS[index % COLORS.length]!, COLORS[(index + 3) % COLORS.length]!, COLORS[(index + 6) % COLORS.length]!];
}

export function frameMarkup(id: string): string {
  const n = Number(id.slice(2));
  if (!Number.isInteger(n) || n < 1 || n > 50) return '';
  const family = Math.floor((n - 1) / 5);
  const variant = (n - 1) % 5;
  if (id.startsWith('f-')) {
    const ci = (family * 2 + variant) % COLORS.length;
    const [c, a, b] = colorsFor(ci);
    return NORMAL[family]!(c, a, b, 0);
  }
  if (id.startsWith('a-')) {
    const ci = (family * 2 + variant + 5) % COLORS.length;
    const [c, a, b] = colorsFor(ci);
    return ANIMATED[family]!(c, a, b, ANIM_DURATIONS[family]!);
  }
  return '';
}

export function frameSvg(def: Pick<ProfileFrame, 'id'>): string {
  return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${frameMarkup(def.id)}</svg>`;
}

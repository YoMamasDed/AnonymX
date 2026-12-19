export interface ProfileFrame {
  id: string;
  name: string;
  animated: boolean;
}

interface Palette {
  c0: string;
  c1: string;
  c2: string;
}

const PALETTES: ReadonlyArray<{ name: string; cols: readonly [string, string, string] }> = [
  { name: 'Fuoco', cols: ['#FFE08A', '#FF7A1A', '#C81E1E'] },
  { name: 'Ghiaccio', cols: ['#E0F7FF', '#38BDF8', '#4F46E5'] },
  { name: 'Smeraldo', cols: ['#D9F99D', '#34D399', '#0F766E'] },
  { name: 'Tramonto', cols: ['#FDE68A', '#FB7185', '#7C3AED'] },
  { name: 'Neon', cols: ['#67E8F9', '#A855F7', '#F472B6'] },
  { name: 'Oro', cols: ['#FFF7CC', '#F5C542', '#B45309'] },
  { name: 'Veleno', cols: ['#ECFCCB', '#A3E635', '#3F6212'] },
  { name: 'Tempesta', cols: ['#F1F5F9', '#94A3B8', '#1E3A5F'] },
  { name: 'Sakura', cols: ['#FFE4E6', '#FB7185', '#BE185D'] },
  { name: 'Oceano', cols: ['#CFFAFE', '#22D3EE', '#1D4ED8'] },
];

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function polar(r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [r2(50 + r * Math.cos(a)), r2(50 + r * Math.sin(a))];
}

function hex2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function mix(a: string, b: string, t: number): string {
  const A = rgb(a);
  const B = rgb(b);
  return `#${hex2(A[0] + (B[0] - A[0]) * t)}${hex2(A[1] + (B[1] - A[1]) * t)}${hex2(A[2] + (B[2] - A[2]) * t)}`;
}

function sample(cols: readonly string[], t: number): string {
  const x = (((t % 1) + 1) % 1) * cols.length;
  const i = Math.floor(x);
  return mix(cols[i % cols.length]!, cols[(i + 1) % cols.length]!, x - i);
}

function gradRing(r: number, w: number, cols: readonly string[], steps = 54, opacity = 1): string {
  const C = 2 * Math.PI * r;
  const seg = C / steps;
  const dash = r3(seg + 0.45);
  let s = '';
  for (let i = 0; i < steps; i++) {
    const col = sample(cols, i / steps);
    s += `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${col}" stroke-width="${w}" stroke-dasharray="${dash} ${r3(C)}" stroke-dashoffset="${r3(-i * seg)}"${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`;
  }
  return s;
}

function ring(r: number, w: number, color: string, extra = ''): string {
  return `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"${extra}/>`;
}

function glow(r: number, w: number, color: string, opacity: number): string {
  return `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="${w}" opacity="${opacity}"/>`;
}

function sparkle(x: number, y: number, s: number, fill: string): string {
  const d = `M0 ${-s} Q 0 0 ${s} 0 Q 0 0 0 ${s} Q 0 0 ${-s} 0 Q 0 0 0 ${-s}Z`;
  return `<path d="${d}" transform="translate(${x} ${y})" fill="${fill}"/>`;
}

function wavePath(base: number, amp: number, freq: number, phase: number, steps = 96): string {
  let d = '';
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const r = base + amp * Math.sin(freq * a + phase);
    d += `${i === 0 ? 'M' : 'L'}${r2(50 + r * Math.cos(a))} ${r2(50 + r * Math.sin(a))}`;
  }
  return `${d}Z`;
}

function ecgOffset(t: number): number {
  if (t < 0.26) return 0;
  if (t < 0.32) return (1.6 * (t - 0.26)) / 0.06;
  if (t < 0.36) return 1.6 - (2.8 * (t - 0.32)) / 0.04;
  if (t < 0.44) return -1.2 + (9.2 * (t - 0.36)) / 0.08;
  if (t < 0.48) return 8 - (10.5 * (t - 0.44)) / 0.04;
  if (t < 0.54) return -2.5 + (2.5 * (t - 0.48)) / 0.06;
  return 0;
}

function ecgPath(cycles: number, stepsPer = 48): { d: string; len: number } {
  const total = cycles * stepsPer;
  let d = '';
  let len = 0;
  let px = 0;
  let py = 0;
  let fx = 0;
  let fy = 0;
  for (let i = 0; i < total; i++) {
    const a = (i / total) * Math.PI * 2;
    const cyc = (i / total) * cycles;
    const t = cyc - Math.floor(cyc);
    const r = 43 + ecgOffset(t);
    const x = r2(50 + r * Math.cos(a));
    const y = r2(50 + r * Math.sin(a));
    if (i === 0) {
      d = `M${x} ${y}`;
      fx = x;
      fy = y;
    } else {
      d += `L${x} ${y}`;
      len += Math.hypot(x - px, y - py);
    }
    px = x;
    py = y;
  }
  len += Math.hypot(fx - px, fy - py);
  return { d: `${d}Z`, len: Math.round(len) };
}

const ROT = (dur: number, from = 0, to = 360) =>
  `<animateTransform attributeName="transform" type="rotate" from="${from} 50 50" to="${to} 50 50" dur="${dur}s" repeatCount="indefinite"/>`;

const FLAME_OUT = 'M50 14 C 57.2 9.4 57.2 4.4 50 0 C 42.8 4.4 42.8 9.4 50 14 Z';
const FLAME_OUT_SMALL = 'M50 12.6 C 55.2 8.8 55.2 4.8 50 1.8 C 44.8 4.8 44.8 8.8 50 12.6 Z';
const FLAME_IN = 'M50 13 C 53.6 9.6 53.6 6.2 50 3.4 C 46.4 6.2 46.4 9.6 50 13 Z';
const BOLT = 'M46.4 14 L53.6 14 L48.6 7.8 L53.4 7.8 L50 0.8 L44.6 6 L49.4 6 Z';
const BOLT_SMALL = 'M47.2 12.4 L52.8 12.4 L49 7.6 L52.4 7.6 L50 2.4 L46 6.2 L49.2 6.2 Z';

const STATIC: ReadonlyArray<(p: Palette) => string> = [
  (p) => {
    const cols = [p.c0, p.c1, p.c2, p.c0];
    let s = glow(43, 17, p.c1, 0.16) + gradRing(43, 9, cols, 60);
    s += ring(48.6, 0.9, p.c0, ' opacity="0.7"') + ring(37.2, 1.4, p.c2, ' opacity="0.9"');
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(43, i * 45 + 12);
      s += sparkle(x, y, i % 2 === 0 ? 2.8 : 1.7, i % 2 === 0 ? '#ffffff' : p.c0);
    }
    return s;
  },
  (p) => {
    let s = ring(36.8, 1.2, p.c2, ' opacity="0.8"') + ring(48.4, 1, p.c1, ' opacity="0.35"');
    const n = 26;
    for (let i = 0; i < n; i++) {
      const deg = (i * 360) / n;
      const outer = i % 2 === 0;
      const [x, y] = polar(outer ? 42 : 45, deg);
      s += `<ellipse cx="${x}" cy="${y}" rx="${outer ? 2.5 : 1.9}" ry="${outer ? 6 : 4.6}" fill="${outer ? p.c0 : p.c1}" transform="rotate(${r2(deg + 90)} ${x} ${y})"/>`;
    }
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(43.6, i * 60 + 30);
      s += `<circle cx="${x}" cy="${y}" r="2" fill="${p.c2}"/><circle cx="${r2(x - 0.55)}" cy="${r2(y - 0.55)}" r="0.65" fill="#ffffff" opacity="0.75"/>`;
    }
    return s;
  },
  (p) => {
    let s = glow(43, 6, p.c1, 0.3) + ring(37.2, 1.4, p.c0, ' opacity="0.85"');
    const n = 12;
    for (let i = 0; i < n; i++) {
      const deg = (i * 360) / n;
      const big = i % 2 === 0;
      s += `<g transform="rotate(${r2(deg)} 50 50)"><path d="${big ? FLAME_OUT : FLAME_OUT_SMALL}" fill="${big ? p.c1 : p.c2}"/><path d="${FLAME_IN}" fill="${big ? p.c0 : p.c1}"/></g>`;
    }
    return s;
  },
  (p) => {
    let s = glow(43, 10, p.c2, 0.35) + ring(36.6, 1.5, p.c0, ' opacity="0.8"');
    const n = 12;
    for (let i = 0; i < n; i++) {
      const big = i % 2 === 0;
      const w = big ? 4.2 : 3.1;
      const tip = big ? 0.4 : 3;
      s += `<g transform="rotate(${i * 30} 50 50)">`;
      s += `<path d="M50 14.2 L${r2(50 - w)} 7.8 L50 ${tip} Z" fill="${p.c0}"/>`;
      s += `<path d="M50 14.2 L${r2(50 + w)} 7.8 L50 ${tip} Z" fill="${p.c1}"/>`;
      s += `<path d="M${r2(50 - w)} 7.8 L${r2(50 + w)} 7.8 L50 ${tip} Z" fill="${p.c2}" opacity="0.75"/>`;
      s += '</g>';
    }
    return s;
  },
  (p) => {
    let s = glow(43, 8, p.c1, 0.18) + ring(43, 2.4, p.c2, ' opacity="0.55"') + ring(37, 1.2, p.c1, ' opacity="0.75"');
    for (let i = 0; i < 10; i++) {
      s += `<g transform="rotate(${i * 36 + 8} 50 50)">`;
      for (let k = 0; k < 5; k++) {
        s += `<ellipse cx="50" cy="${i % 2 === 0 ? 4.6 : 5.4}" rx="2" ry="3.4" transform="rotate(${k * 72} 50 8)" fill="${k % 2 === 0 ? p.c0 : p.c1}"/>`;
      }
      s += `<circle cx="50" cy="8" r="2" fill="${p.c2}"/><circle cx="49.3" cy="7.3" r="0.6" fill="#ffffff" opacity="0.8"/></g>`;
    }
    for (let i = 0; i < 10; i++) {
      const [x, y] = polar(38.6, i * 36 + 26);
      s += `<circle cx="${x}" cy="${y}" r="1.1" fill="${p.c2}"/>`;
    }
    return s;
  },
  (p) => {
    const cols = [p.c0, p.c1, p.c2, p.c1];
    let s = ring(43, 11, p.c2, ' opacity="0.28"');
    for (let i = 0; i < 18; i++) {
      const h = i % 2 === 0 ? 1.6 : 4.6;
      s += `<g transform="rotate(${i * 20} 50 50)"><path d="M46.6 11 L53.4 11 L50 ${h} Z" fill="${cols[i % 4]}"/></g>`;
    }
    for (let i = 0; i < 18; i++) {
      const [x, y] = polar(42, i * 20 + 10);
      s += `<circle cx="${x}" cy="${y}" r="1.1" fill="${p.c0}" opacity="0.9"/>`;
    }
    return s + ring(47.6, 1.6, p.c0, ' opacity="0.9"') + ring(38.6, 1.4, p.c2, ' opacity="0.9"');
  },
  (p) => {
    let s = ring(43, 12, p.c2) + ring(48.9, 1, p.c0, ' opacity="0.7"') + ring(37.1, 1, p.c1, ' opacity="0.7"');
    for (let i = 0; i < 16; i++) {
      const outer = i % 2 === 0;
      const yEnd = outer ? 3.4 : 6.4;
      const trace = outer ? p.c0 : p.c1;
      const w = outer ? 3 : 2.4;
      s += `<g transform="rotate(${i * 22.5} 50 50)">`;
      s += `<path d="M50 10.4 V ${yEnd}" stroke="${trace}" stroke-width="2.2" fill="none"/>`;
      s += `<circle cx="50" cy="${yEnd}" r="${w}" fill="${trace}"/><circle cx="50" cy="${yEnd}" r="${r2(w * 0.42)}" fill="${p.c2}"/>`;
      s += `<circle cx="50" cy="11.6" r="1.7" fill="${p.c2}" stroke="${trace}" stroke-width="0.8"/>`;
      s += '</g>';
    }
    return s;
  },
  (p) => {
    let s = ring(43, 11, p.c2, ' opacity="0.35"');
    s += `<path d="${wavePath(43, 2.6, 6, 0)}" fill="none" stroke="${p.c1}" stroke-width="5.6"/>`;
    s += `<path d="${wavePath(43, 2.6, 6, 0.9)}" fill="none" stroke="${p.c0}" stroke-width="1.4" opacity="0.8"/>`;
    for (let i = 0; i < 12; i++) {
      const [x, y] = polar(i % 2 === 0 ? 48 : 37.8, i * 30 + (i % 2 ? 15 : 0));
      s += `<circle cx="${x}" cy="${y}" r="${i % 2 === 0 ? 1.9 : 1.3}" fill="${i % 2 === 0 ? p.c0 : p.c1}" opacity="0.9"/>`;
    }
    return s;
  },
  (p) => {
    let s = glow(43, 12, p.c1, 0.16) + ring(43, 11, '#0B1020') + gradRing(43, 1.6, [p.c1, p.c2, p.c1], 40);
    for (let i = 0; i < 18; i++) {
      const r = 38.6 + ((i * 7) % 5) * 2;
      const [x, y] = polar(r, i * 137.5);
      s += `<circle cx="${x}" cy="${y}" r="${i % 4 === 0 ? 1.1 : 0.6}" fill="${i % 3 === 0 ? p.c1 : p.c0}" opacity="${i % 2 === 0 ? 0.95 : 0.7}"/>`;
    }
    for (let i = 0; i < 8; i++) {
      const even = i % 2 === 0;
      s += `<g transform="rotate(${i * 45 + 22} 50 50)"><circle cx="50" cy="6.8" r="3.9" fill="${p.c0}"/><circle cx="${even ? 51.8 : 51.4}" cy="${even ? 5.3 : 6}" r="3.2" fill="#0B1020"/></g>`;
    }
    return s;
  },
  (p) => {
    const cols = [p.c0, p.c1, p.c2];
    let s = glow(43, 8, p.c1, 0.18) + ring(43, 1.4, p.c2) + ring(37, 1.2, p.c2, ' opacity="0.8"');
    for (let i = 0; i < 12; i++) {
      const big = i % 2 === 0;
      s += `<g transform="rotate(${i * 30} 50 50)"><path d="${big ? BOLT : BOLT_SMALL}" fill="${big ? cols[(i / 2) % 3]! : cols[(i + 1) % 3]!}"/></g>`;
    }
    for (let i = 0; i < 12; i++) {
      const [x, y] = polar(43.4, i * 30 + 15);
      s += `<circle cx="${x}" cy="${y}" r="1.3" fill="${p.c0}" opacity="0.85"/>`;
    }
    return s;
  },
];

const ANIMATED: ReadonlyArray<(p: Palette, dur: number) => string> = [
  (p, dur) => {
    let s = glow(43, 13, p.c1, 0.14) + ring(37.2, 1.4, p.c0, ' opacity="0.85"') + ring(49, 1, p.c1, ' opacity="0.35"');
    s += `<g>${ROT(dur)}${gradRing(43, 7, [p.c0, p.c1, p.c2, p.c0], 48)}`;
    const planets: ReadonlyArray<readonly [number, number, string]> = [
      [0, 3.4, p.c0],
      [128, 2.6, p.c1],
      [236, 2.1, '#ffffff'],
    ];
    for (const [deg, rad, col] of planets) {
      const [x, y] = polar(46.8, deg);
      s += `<circle cx="${x}" cy="${y}" r="${rad}" fill="${col}"/>`;
    }
    s += '</g>';
    return s;
  },
  (p, dur) => {
    let s = `<circle cx="50" cy="50" r="43" fill="none" stroke="${p.c1}" stroke-width="6" opacity="0.3"><animate attributeName="stroke-width" values="3;10;3" dur="${r2(dur / 2)}s" repeatCount="indefinite"/></circle>`;
    s += ring(37.2, 1.4, p.c0, ' opacity="0.85"');
    const n = 12;
    for (let i = 0; i < n; i++) {
      const big = i % 2 === 0;
      const begin = r2(-(i * dur) / n);
      s += `<g transform="rotate(${r2((i * 360) / n)} 50 50)">`;
      s += `<path d="${big ? FLAME_OUT : FLAME_OUT_SMALL}" fill="${big ? p.c1 : p.c2}"><animate attributeName="opacity" values="1;0.4;1" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/></path>`;
      s += `<path d="${FLAME_IN}" fill="${big ? p.c0 : p.c1}"><animate attributeName="opacity" values="0.5;1;0.5" dur="${dur}s" begin="${begin}s" repeatCount="indefinite"/></path>`;
      s += '</g>';
    }
    return s;
  },
  (p, dur) => {
    let s = glow(43, 12, p.c1, 0.12) + gradRing(43, 7, [p.c0, p.c1, p.c2, p.c0], 50) + ring(37.2, 1.6, p.c0, ' opacity="0.9"');
    for (let k = 0; k < 2; k++) {
      const begin = k === 0 ? 0 : r2(-dur / 4);
      s += `<circle cx="50" cy="50" r="43" fill="none" stroke="${k === 0 ? p.c0 : p.c1}" stroke-width="2" opacity="0.8"><animate attributeName="stroke-width" values="1;15" dur="${r2(dur / 2)}s" begin="${begin}s" repeatCount="indefinite"/><animate attributeName="opacity" values="0.85;0" dur="${r2(dur / 2)}s" begin="${begin}s" repeatCount="indefinite"/></circle>`;
    }
    return s;
  },
  (p, dur) => {
    const r = 43;
    const C = 2 * Math.PI * r;
    const trail = 39;
    const gap = r3(C - trail);
    let s = glow(43, 16, p.c1, 0.1) + ring(r, 2, p.c2, ' opacity="0.35"') + ring(37.2, 1.2, p.c2, ' opacity="0.6"');
    const cols = [p.c0, p.c1, p.c2, '#ffffff', p.c0, p.c1];
    for (let i = 0; i < 6; i++) {
      s += `<g>${ROT(r2(dur + i * 0.45), i * 60, i * 60 + 360)}<circle cx="50" cy="50" r="${r}" fill="none" stroke="${cols[i]}" stroke-width="${i % 2 === 0 ? 8.4 : 6.4}" stroke-linecap="round" stroke-dasharray="${trail} ${gap}" opacity="${i % 2 === 0 ? 1 : 0.85}"/></g>`;
    }
    return s;
  },
  (p, dur) => {
    let s = glow(43, 10, p.c1, 0.16) + gradRing(43, 6, [p.c0, p.c1, p.c2, p.c0], 54) + ring(48.2, 0.9, p.c0, ' opacity="0.45"');
    const n = 16;
    for (let i = 0; i < n; i++) {
      const outer = i % 2 === 0;
      const [x, y] = polar(outer ? 43 : 37.8, i * 22.5 + 11);
      const rad = outer ? 3.2 : 2.1;
      const d = r2(0.9 + (i % 3) * 0.35);
      const begin = r2(-(i * dur) / n);
      s += `<path d="M0 ${-rad} Q 0 0 ${rad} 0 Q 0 0 0 ${rad} Q 0 0 ${-rad} 0 Q 0 0 0 ${-rad}Z" transform="translate(${x} ${y})" fill="${i % 3 === 0 ? '#ffffff' : p.c0}"><animate attributeName="opacity" values="1;0.1;1" dur="${d}s" begin="${begin}s" repeatCount="indefinite"/></path>`;
    }
    return s;
  },
  (p, dur) => {
    const cols = [p.c0, p.c1, p.c2];
    const steps = 36;
    const r = 43;
    const C = 2 * Math.PI * r;
    const seg = C / steps;
    const dash = r3(seg + 0.5);
    let s = glow(43, 15, p.c1, 0.14);
    for (let i = 0; i < steps; i++) {
      const a = cols[i % 3]!;
      const b = cols[(i + 1) % 3]!;
      const c = cols[(i + 2) % 3]!;
      s += `<circle cx="50" cy="50" r="${r}" fill="none" stroke="${a}" stroke-width="10" stroke-dasharray="${dash} ${r3(C)}" stroke-dashoffset="${r3(-i * seg)}"><animate attributeName="stroke" values="${a};${b};${c};${a}" dur="${dur}s" begin="${r2(-(i * dur) / steps)}s" repeatCount="indefinite"/></circle>`;
    }
    return s + ring(48.4, 1, p.c0, ' opacity="0.35"') + ring(37.2, 1.6, p.c0, ' opacity="0.9"');
  },
  (p, dur) => {
    let s = glow(43, 9, p.c1, 0.12) + ring(43, 2.2, p.c1, ' opacity="0.55"') + ring(37.2, 1.2, p.c2, ' opacity="0.7"');
    const n = 14;
    const cycle = r2(dur / 2);
    for (let i = 0; i < n; i++) {
      const rad = i % 3 === 0 ? 2.4 : i % 3 === 1 ? 1.6 : 1.1;
      const y0 = i % 2 === 0 ? 10.5 : 8;
      const to = i % 2 === 0 ? 3 : 1.2;
      const col = i % 3 === 0 ? p.c0 : i % 3 === 1 ? p.c1 : '#ffffff';
      const begin = r2(-(i * dur * 1.5) / n);
      s += `<g transform="rotate(${r2((i * 360) / n)} 50 50)"><circle cx="50" cy="${y0}" r="${rad}" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-width="0.8"><animate attributeName="cy" values="${y0};${to}" dur="${cycle}s" begin="${begin}s" repeatCount="indefinite"/><animate attributeName="opacity" values="0;0.95;0" dur="${cycle}s" begin="${begin}s" repeatCount="indefinite"/></circle></g>`;
    }
    return s;
  },
  (p, dur) => {
    const { d, len } = ecgPath(4);
    const anim = `<animate attributeName="stroke-dashoffset" from="${len}" to="0" dur="${dur}s" repeatCount="indefinite"/>`;
    let s = glow(43, 11, p.c2, 0.35) + ring(49.2, 0.9, p.c0, ' opacity="0.35"') + ring(36.8, 1, p.c0, ' opacity="0.4"');
    s += `<path d="${d}" fill="none" stroke="${p.c2}" stroke-width="2.2" opacity="0.55" stroke-linejoin="round"/>`;
    s += `<path d="${d}" fill="none" stroke="${p.c1}" stroke-width="5.6" opacity="0.35" stroke-linejoin="round" stroke-dasharray="${len}" stroke-dashoffset="${len}">${anim}</path>`;
    s += `<path d="${d}" fill="none" stroke="${p.c0}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${len}" stroke-dashoffset="${len}">${anim}</path>`;
    return s;
  },
  (p, dur) => {
    let s = glow(43, 12, p.c1, 0.16) + ring(48.6, 1, p.c0, ' opacity="0.4"') + ring(37.4, 1.8, p.c1, ' opacity="0.95"');
    s += `<g>${ROT(dur)}`;
    const n = 32;
    for (let i = 0; i < n; i++) {
      const long = i % 2 === 0;
      const rOut = long ? 50 : 48.2;
      const w = long ? 2.2 : 1.4;
      s += `<rect x="${r2(50 - w / 2)}" y="${r2(50 - rOut)}" width="${w}" height="${r2(rOut - 39)}" rx="${r2(w / 2)}" fill="${i % 4 === 0 ? p.c0 : i % 4 === 2 ? p.c2 : p.c1}" transform="rotate(${(i * 360) / n} 50 50)"/>`;
    }
    s += '</g>';
    return s;
  },
  (p, dur) => {
    const r = 43.6;
    const C = 2 * Math.PI * r;
    const trail = 26;
    const gap = r3(C - trail);
    const cols = [p.c0, '#ffffff', p.c1, p.c2, p.c0];
    let s = glow(43, 9, p.c1, 0.14) + gradRing(r, 2.2, [p.c0, p.c1, p.c2, p.c0], 48) + ring(37.3, 1.2, p.c2, ' opacity="0.7"');
    const [hx, hy] = polar(r, 0);
    for (let i = 0; i < 5; i++) {
      const d = r2(dur * (0.7 + (i % 3) * 0.15));
      s += `<g>${ROT(d, i * 72, i * 72 + 360)}<circle cx="50" cy="50" r="${r}" fill="none" stroke="${cols[i]}" stroke-width="${i % 2 === 0 ? 3.2 : 2.4}" stroke-linecap="round" stroke-dasharray="${trail} ${gap}"/>${sparkle(hx, hy, i % 2 === 0 ? 2.6 : 1.9, cols[i]!)}</g>`;
    }
    return s;
  },
];

const STATIC_NAMES = ['Aurora', 'Alloro', 'Fiamme', 'Cristallo', 'Fiori', 'Decò', 'Circuiti', 'Marea', 'Luna', 'Fulmini'];
const ANIMATED_NAMES = ['Orbita', 'Fiamma viva', 'Battito', 'Comete', 'Scintille', 'Prisma', 'Bollicine', 'Elettro', 'Raggi', 'Stelle cadenti'];
const ANIMATED_DURATIONS = [14, 2.8, 3.2, 6, 2.4, 6, 2.4, 2.8, 10, 5];

function paletteAt(index: number): Palette {
  const [c0, c1, c2] = PALETTES[index % PALETTES.length]!.cols;
  return { c0, c1, c2 };
}

function buildFrames(): ProfileFrame[] {
  const list: ProfileFrame[] = [];
  for (let f = 0; f < STATIC_NAMES.length; f++) {
    for (let v = 0; v < 5; v++) {
      const pi = (f * 2 + v) % PALETTES.length;
      list.push({ id: `f-${String(f * 5 + v + 1).padStart(2, '0')}`, name: `${STATIC_NAMES[f]} ${PALETTES[pi]!.name}`, animated: false });
    }
  }
  for (let f = 0; f < ANIMATED_NAMES.length; f++) {
    for (let v = 0; v < 5; v++) {
      const pi = (f * 2 + v + 5) % PALETTES.length;
      list.push({ id: `a-${String(f * 5 + v + 1).padStart(2, '0')}`, name: `${ANIMATED_NAMES[f]} ${PALETTES[pi]!.name}`, animated: true });
    }
  }
  return list;
}

export const FRAMES: readonly ProfileFrame[] = buildFrames();

const BY_ID = new Map(FRAMES.map((f) => [f.id, f]));

export function findFrame(id: string | null | undefined): ProfileFrame | undefined {
  return id ? BY_ID.get(id) : undefined;
}

export function frameMarkup(id: string): string {
  if (!/^[fa]-\d\d$/.test(id)) return '';
  const n = Number(id.slice(2));
  if (!Number.isInteger(n) || n < 1 || n > 50) return '';
  const family = Math.floor((n - 1) / 5);
  const variant = (n - 1) % 5;
  if (id.startsWith('f-')) return STATIC[family]!(paletteAt(family * 2 + variant));
  return ANIMATED[family]!(paletteAt(family * 2 + variant + 5), ANIMATED_DURATIONS[family]!);
}

export function frameSvg(def: Pick<ProfileFrame, 'id'>): string {
  return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${frameMarkup(def.id)}</svg>`;
}

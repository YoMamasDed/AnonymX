import { describe, expect, it } from 'vitest';

import { hexToHsv, hsvToHex, normalizeHex, rgbToHex } from '../src/ui/color';
import { dayLabel, formatTime, groups, listTime, plural, relative, sameDay, shortFp } from '../src/ui/format';
import { parseHash, toHash, type Route } from '../src/ui/route';
import { DEFAULT_THEME, PRESETS, accentText, contrastRatio, deriveTokens, isHex, isLight, mix, mutedText, parseTheme, readableOn } from '../src/ui/theme';

const FP = 'A'.repeat(43);

describe('tema', () => {
  it('il predefinito è Nero Deep #000000 con accento Cyber Orange #FF6600', () => {
    expect(DEFAULT_THEME.bg).toBe('#000000');
    expect(DEFAULT_THEME.accent).toBe('#FF6600');
  });

  it('tutti i preset sono validi e leggibili', () => {
    for (const p of PRESETS) {
      expect(parseTheme(p), p.name).not.toBeNull();
      expect(contrastRatio(p.bg, p.text), p.name).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.bg, p.accent), `${p.name} accento`).toBeGreaterThanOrEqual(3);
    }
  });

  it('il testo sull\'accento è sempre leggibile (nero o bianco, il migliore)', () => {
    for (const p of PRESETS) {
      const on = readableOn(p.accent);
      expect(contrastRatio(p.accent, on), p.name).toBeGreaterThanOrEqual(4.5);
    }
    expect(readableOn('#FF6600')).toBe('#000000');
    expect(readableOn('#0000FF')).toBe('#FFFFFF');
  });

  it('rifiuta qualunque cosa non sia un tema ben formato', () => {
    const ok = { ...DEFAULT_THEME };
    expect(parseTheme(ok)).toEqual(DEFAULT_THEME);
    const bad: unknown[] = [
      null,
      'x',
      [],
      { ...ok, bg: 'red' },
      { ...ok, bg: '#FFF' },
      { ...ok, bg: 'url(javascript:alert(1))' },
      { ...ok, accent: '#GG0000' },
 { ...ok, text: '#000000' },
      { ...ok, radius: -1 },
      { ...ok, radius: 29 },
      { ...ok, radius: Number.NaN },
      { ...ok, fontScale: 0.5 },
      { ...ok, fontScale: 2 },
      { ...ok, density: 'enorme' },
      { ...ok, name: '' },
      { ...ok, name: '   ' },
    ];
    for (const b of bad) expect(parseTheme(b), JSON.stringify(b)).toBeNull();
  });

  it('un tema importato non può portare campi in più, né testo di controllo nel nome', () => {
    const t = parseTheme({ ...DEFAULT_THEME, name: 'Mio\u0000‮tema', extra: '<script>', onload: 'x', id: 'Not Valid!' });
    expect(t).not.toBeNull();
    expect(Object.keys(t!).sort()).toEqual(['accent', 'bg', 'density', 'fontScale', 'id', 'name', 'radius', 'text']);
    expect(t!.name).not.toMatch(/[\u0000‮]/);
    expect(t!.id).toBe('personalizzato');
  });

  it('normalizza i colori in maiuscolo e arrotonda i numeri', () => {
    const t = parseTheme({ ...DEFAULT_THEME, bg: '#0a0a0a', radius: 13.6, fontScale: 1.0449 })!;
    expect(t.bg).toBe('#0A0A0A');
    expect(t.radius).toBe(14);
    expect(t.fontScale).toBe(1.04);
  });

  it('deriva i colori dello schema e li adatta al tema chiaro', () => {
    const dark = deriveTokens(DEFAULT_THEME);
    expect(dark['--bg']).toBe('#000000');
    expect(dark['--accent']).toBe('#FF6600');
    expect(dark['--scheme']).toBe('dark');
    const light = PRESETS.find((p) => p.id === 'carta')!;
    expect(isLight(light)).toBe(true);
    expect(deriveTokens(light)['--scheme']).toBe('light');
    for (const v of Object.values(dark)) expect(v).not.toMatch(/undefined|NaN/);
  });

  it('il testo attenuato e l\'accento usato come testo restano leggibili (≥ 4,5:1) su sfondo e superfici, in ogni preset', () => {
    for (const p of PRESETS) {
      const tokens = deriveTokens(p);
      const worst = mix(p.bg, p.text, 0.15);
      for (const key of ['--muted', '--accent-text'] as const) {
        expect(contrastRatio(tokens[key]!, p.bg), `${p.name} ${key} su sfondo`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(tokens[key]!, worst), `${p.name} ${key} su superficie`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrastRatio(accentText('#000000', '#050505', '#F2F2F2'), '#000000')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(mutedText('#FAF7F2', '#1B1B1B'), '#FAF7F2')).toBeGreaterThanOrEqual(4.5);
  });

  it('mix e isHex', () => {
    expect(mix('#000000', '#FFFFFF', 0)).toBe('#000000');
    expect(mix('#000000', '#FFFFFF', 1)).toBe('#ffffff');
    expect(mix('#000000', '#FFFFFF', 0.5)).toBe('#808080');
    expect(isHex('#abcdef')).toBe(true);
    expect(isHex('#abcde')).toBe(false);
    expect(isHex(5)).toBe(false);
  });
});

describe('selettore colore', () => {
  it('converte tra esadecimale e HSV senza perdite', () => {
    for (const hex of ['#000000', '#FFFFFF', '#FF6600', '#4DA3FF', '#3DDC84', '#FAF7F2', '#12060F', '#808080', '#FF0000', '#00FF00', '#0000FF', '#1B1B1B']) {
      const { h, s, v } = hexToHsv(hex);
      expect(hsvToHex(h, s, v), hex).toBe(hex);
    }
  });

  it('calcola tonalità, saturazione e valore attesi', () => {
    expect(hexToHsv('#FF0000')).toEqual({ h: 0, s: 1, v: 1 });
    const c = hexToHsv('#FF6600');
    expect(Math.round(c.h)).toBe(24);
    expect(c.s).toBe(1);
    expect(c.v).toBe(1);
    expect(hexToHsv('#808080').s).toBe(0);
    expect(hexToHsv('non-valido')).toEqual({ h: 0, s: 0, v: 0 });
  });

  it('limita i valori fuori intervallo e normalizza l’esadecimale', () => {
    expect(hsvToHex(360, 1, 1)).toBe('#FF0000');
    expect(hsvToHex(-60, 2, 1.5)).toBe('#FF00FF');
    expect(hsvToHex(120, 1, 0)).toBe('#000000');
    expect(rgbToHex(255, 102, 0)).toBe('#FF6600');
    expect(rgbToHex(-5, 300, 12.6)).toBe('#00FF0D');
  });

  it('accetta esadecimale con o senza cancelletto e rifiuta il resto', () => {
    expect(normalizeHex('#ff6600')).toBe('#FF6600');
    expect(normalizeHex(' ff6600 ')).toBe('#FF6600');
    expect(normalizeHex('ff660')).toBeNull();
    expect(normalizeHex('#GG0000')).toBeNull();
    expect(normalizeHex('red')).toBeNull();
  });
});

describe('percorsi', () => {
  const cases: Array<[string, Route]> = [
    ['', { name: 'chats' }],
    ['#', { name: 'chats' }],
    ['#/', { name: 'chats' }],
    ['#/requests', { name: 'requests' }],
    ['#/add', { name: 'add' }],
    ['#/settings', { name: 'settings', section: 'menu' }],
    ['#/settings/privacy', { name: 'settings', section: 'privacy' }],
    [`#/chat/${FP}`, { name: 'chat', id: FP }],
    [`#/contact/${FP}`, { name: 'contact', id: FP }],
  ];
  const UID_FMT = 'A'.repeat(58).match(/.{1,5}/g)!.join('-');
  const withInvite: Array<[string, Route]> = [...cases, [`#/add/${UID_FMT}`, { name: 'add', id: UID_FMT }]];
  it.each(cases)('%s', (hash, route) => {
    expect(parseHash(hash)).toEqual(route);
  });

  it('un percorso malformato o ostile ricade sull\'elenco', () => {
    for (const h of ['#/chat/corto', '#/chat/' + 'é'.repeat(43), '#/chat/../../etc', '#/settings/../x', '#/%3Cscript%3E', '#/chat/' + FP + 'x']) {
      const r = parseHash(h);
      expect(['chats', 'settings']).toContain(r.name);
      if (r.name === 'settings') expect(r.section).toBe('menu');
    }
  });

  it('toHash e parseHash sono l\'uno l\'inverso dell\'altro', () => {
    for (const [, route] of withInvite) expect(parseHash(toHash(route))).toEqual(route);
  });

  it('il link d\'invito porta l\'ID nella rotta add, anche senza trattini o in minuscolo', () => {
    expect(parseHash(`#/add/${'A'.repeat(58)}`)).toEqual({ name: 'add', id: UID_FMT });
    expect(parseHash(`#/add/${'a'.repeat(58).toLowerCase()}`)).toEqual({ name: 'add', id: UID_FMT });
    expect(parseHash(`#/add/${UID_FMT}`)).toEqual({ name: 'add', id: UID_FMT });
    expect(parseHash(`#add=${UID_FMT}`)).toEqual({ name: 'add', id: UID_FMT });
    expect(parseHash(`#/add=${'A'.repeat(58)}`)).toEqual({ name: 'add', id: UID_FMT });
    expect(toHash({ name: 'add', id: UID_FMT })).toBe(`#/add/${UID_FMT}`);
    expect(parseHash('#/add/AAAA')).toEqual({ name: 'add' });
    expect(parseHash(`#/add/${'A'.repeat(59)}`)).toEqual({ name: 'add' });
    expect(parseHash(`#/add/${'A'.repeat(58)}/x`)).toEqual({ name: 'add', id: UID_FMT });
  });
});

describe('formati', () => {
  const now = new Date(2026, 9, 10, 15, 30).getTime();
  it('etichette dei giorni', () => {
    expect(dayLabel(now, now)).toBe('Oggi');
    expect(dayLabel(now - 86_400_000, now)).toBe('Ieri');
    expect(dayLabel(now - 3 * 86_400_000, now)).toMatch(/^[A-Z]/);
    expect(dayLabel(now - 40 * 86_400_000, now)).toMatch(/\d/);
  });
  it('elenco chat: ora oggi, "Ieri" poi data', () => {
    expect(listTime(now, now)).toBe(formatTime(now));
    expect(listTime(now - 86_400_000, now)).toBe('Ieri');
  });
  it('sameDay', () => {
    expect(sameDay(now, now + 60_000)).toBe(true);
    expect(sameDay(now, now + 86_400_000)).toBe(false);
  });
  it('relative', () => {
    expect(relative(now + 2_000, now)).toBe('adesso');
    expect(relative(now - 5_000, now)).toBe('adesso');
    expect(relative(now - 120_000, now)).toBe('2 minuti fa');
    expect(relative(now + 3 * 3600_000, now)).toBe('tra 3 ore');
    expect(relative(now - 86_400_000, now)).toBe('1 giorno fa');
  });
  it('groups, shortFp, plural', () => {
    expect(groups('ABCDEFGHIJ', 4)).toBe('ABCD EFGH IJ');
    expect(shortFp(FP)).toBe('AAAAAA');
    expect(plural(1, 'messaggio', 'messaggi')).toBe('messaggio');
    expect(plural(2, 'messaggio', 'messaggi')).toBe('messaggi');
  });
});

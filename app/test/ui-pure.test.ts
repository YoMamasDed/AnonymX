/** Parti dell'interfaccia che non toccano il browser: tema, percorsi, formati. */

import { describe, expect, it } from 'vitest';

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
      { ...ok, text: '#000000' }, // nero su nero: illeggibile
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
    // Anche con colori scelti male dall'utente (accento quasi uguale allo sfondo) il testo resta leggibile.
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
    for (const [, route] of cases) expect(parseHash(toHash(route))).toEqual(route);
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

import { describe, expect, it } from 'vitest';

import { isFrameId } from '../src/domain/wire';
import { FRAMES, findFrame, frameMarkup, frameSvg } from '../src/ui/frames';

describe('catalogo cornici', () => {
  it('contiene 50 cornici normali e 50 animate con id unici e validi', () => {
    expect(FRAMES).toHaveLength(100);
    const normal = FRAMES.filter((f) => !f.animated);
    const animated = FRAMES.filter((f) => f.animated);
    expect(normal).toHaveLength(50);
    expect(animated).toHaveLength(50);
    expect(new Set(FRAMES.map((f) => f.id)).size).toBe(100);
    for (const f of FRAMES) {
      expect(isFrameId(f.id)).toBe(true);
      expect(f.name.length).toBeGreaterThan(2);
      expect(findFrame(f.id)).toBe(f);
    }
    expect(findFrame('') ).toBeUndefined();
    expect(findFrame('a-99')).toBeUndefined();
    expect(findFrame('x-01')).toBeUndefined();
  });

  it('gli id seguono il prefisso dello slot (f- normali, a- animate)', () => {
    for (const f of FRAMES) expect(f.id.startsWith(f.animated ? 'a-' : 'f-')).toBe(true);
  });

  it('ogni cornice produce un SVG con viewBox, senza id interni né script', () => {
    const ids = new Set<string>();
    for (const f of FRAMES) {
      const svg = frameSvg(f);
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg).toContain('viewBox="0 0 100 100"');
      expect(svg.endsWith('</svg>')).toBe(true);
      expect(svg).not.toMatch(/\sid="/i);
      expect(svg).not.toMatch(/<script|on\w+=|href=/i);
      const markup = frameMarkup(f.id);
      expect(markup.length).toBeGreaterThan(40);
      expect(markup).not.toMatch(/NaN|undefined/);
      ids.add(markup);
    }
    expect(ids.size).toBe(100);
  });

  it('solo le cornici animate contengono animazioni SMIL', () => {
    for (const f of FRAMES) {
      const markup = frameMarkup(f.id);
      const hasSmil = /<animate(Transform)?\s/.test(markup);
      expect(hasSmil).toBe(f.animated);
      if (f.animated) expect(markup).toMatch(/repeatCount="indefinite"/);
    }
  });

  it('ignora id sconosciuti o malformati', () => {
    expect(frameMarkup('')).toBe('');
    expect(frameMarkup('f-00')).toBe('');
    expect(frameMarkup('f-51')).toBe('');
    expect(frameMarkup('z-01')).toBe('');
    expect(frameMarkup('f-1x')).toBe('');
  });
});

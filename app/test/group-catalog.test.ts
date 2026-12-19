import { describe, expect, it } from 'vitest';

import { GROUP_COLORS, GROUP_ICONS, GROUP_PIC_B64_MAX, parseGroupPacket } from '../src/domain/groups';
import { isIconName } from '../src/ui/icons';

function syncPacket(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    op: 'sync',
    gid: 'grp_12345678',
    rev: 1,
    name: 'Team',
    description: '',
    icon: 'chat',
    color: GROUP_COLORS[0],
    createdAt: 1,
    defaultChannelId: 'ch_12345678',
    members: [{ id: 'A'.repeat(43), name: 'Alice', role: 'owner', joinedAt: 1 }],
    channels: [{ id: 'ch_12345678', name: 'generale', topic: '', kind: 'text', slowmodeSec: 0, ttlSec: 0 }],
    ...extra,
  };
}

describe('aspetto dei gruppi', () => {
  it('ogni icona del catalogo esiste nel set SVG e sta nel limite salvato', () => {
    expect(new Set(GROUP_ICONS).size).toBe(GROUP_ICONS.length);
    for (const name of GROUP_ICONS) {
      expect(isIconName(name), name).toBe(true);
      expect(name.length, name).toBeLessThanOrEqual(8);
    }
  });

  it('la palette usa colori esadecimali distinti, scuri e poco saturi', () => {
    expect(new Set(GROUP_COLORS).size).toBe(GROUP_COLORS.length);
    for (const c of GROUP_COLORS) {
      expect(c).toMatch(/^#[0-9a-f]{6}$/);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      expect(max, c).toBeLessThan(0.8);
      expect(max === 0 ? 0 : (max - min) / max, c).toBeLessThan(0.82);
    }
  });

  it('emoji e nomi estranei non vengono scambiati per icone del set', () => {
    expect(isIconName('💬')).toBe(false);
    expect(isIconName('toString')).toBe(false);
    expect(isIconName('chat')).toBe(true);
  });

  it('il pacchetto sync accetta immagine o rimozione, mai entrambe né formati estranei', () => {
    const withPic = parseGroupPacket(syncPacket({ pic: 'iVBORw0KGgo=', picMime: 'image/png' }));
    expect(withPic).toMatchObject({ op: 'sync', pic: 'iVBORw0KGgo=', picMime: 'image/png' });

    const cleared = parseGroupPacket(syncPacket({ clearPic: true }));
    expect(cleared).toMatchObject({ op: 'sync', clearPic: true });

    const legacy = parseGroupPacket(syncPacket());
    expect(legacy).not.toBeNull();
    expect(legacy && 'pic' in legacy).toBe(false);
    expect(legacy && 'clearPic' in legacy).toBe(false);

    const bad: Array<Record<string, unknown>> = [
      { pic: 'iVBORw0KGgo=', picMime: 'image/png', clearPic: true },
      { pic: '', picMime: 'image/png' },
      { pic: 'iVBORw0KGgo=' },
      { pic: 'iVBORw0KGgo=', picMime: 'image/gif' },
      { pic: 'a'.repeat(GROUP_PIC_B64_MAX + 1), picMime: 'image/png' },
      { pic: 123, picMime: 'image/png' },
      { clearPic: false },
      { clearPic: 'yes' },
      { picMime: 'image/png' },
      { pic: 'iVBORw0KGgo=', picMime: ['image/png'] },
    ];
    for (const extra of bad) expect(parseGroupPacket(syncPacket(extra)), JSON.stringify(extra).slice(0, 80)).toBeNull();

    expect(parseGroupPacket(syncPacket({ pic: 'a'.repeat(GROUP_PIC_B64_MAX), picMime: 'image/webp' }))).not.toBeNull();
  });
});

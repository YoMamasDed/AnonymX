import { useEffect, useState } from 'preact/hooks';

import type { Bytes } from '../core/bytes';
import type { ImageSlot } from '../domain/wire';
import { contacts, ownProfile, session } from './state';

type LoadedImage = { mime: string; data: Bytes } | undefined;

export function useObjectUrl(load: () => Promise<LoadedImage>, deps: readonly unknown[]): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let made: string | null = null;
    load()
      .then((img) => {
        if (cancelled) return;
        if (!img) {
          setUrl(null);
          return;
        }
        made = URL.createObjectURL(new Blob([img.data], { type: img.mime }));
        setUrl(made);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return url;
}

export function useContactImage(contactId: string, slot: ImageSlot): string | null {
  const c = contacts.value.find((x) => x.id === contactId);
  const has = !!c && (slot === 'pfp' ? c.hasPfp : c.hasBanner);
  const s = session.value;
  return useObjectUrl(async () => (has && s ? s.messenger.getContactImage(contactId, slot) : undefined), [
    contactId,
    slot,
    has,
    c?.profRev,
    c?.levelIGive,
    c?.levelTheyGive,
    s,
  ]);
}

export function useOwnImage(slot: ImageSlot): string | null {
  const p = ownProfile.value;
  const has = !!p && (slot === 'pfp' ? p.hasPfp : p.hasBanner);
  const s = session.value;
  return useObjectUrl(async () => (has && s ? s.messenger.getOwnImage(slot) : undefined), [slot, has, p?.rev, s]);
}

export function useGroupImage(groupId: string, hasPic: boolean, rev: number): string | null {
  const s = session.value;
  return useObjectUrl(async () => (hasPic && s ? s.messenger.getGroupImage(groupId) : undefined), [groupId, hasPic, rev, s]);
}

export function useBytesUrl(img: { mime: string; data: Bytes } | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!img) {
      setUrl(null);
      return;
    }
    const made = URL.createObjectURL(new Blob([img.data], { type: img.mime }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img?.mime, img?.data]);
  return url;
}

export function useContactFrame(contactId: string): string {
  const c = contacts.value.find((x) => x.id === contactId);
  const s = session.value;
  if (!c || !s || !c.frame) return '';
  return s.messenger.getContactFrame(contactId);
}

export function useOwnFrame(): string {
  return ownProfile.value?.frame ?? '';
}

export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

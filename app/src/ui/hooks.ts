/** Hook di supporto alle viste. */

import { useEffect, useState } from 'preact/hooks';

import type { Bytes } from '../core/bytes';
import type { ImageSlot } from '../domain/wire';
import { contacts, ownProfile, session } from './state';

type LoadedImage = { mime: string; data: Bytes } | undefined;

/**
 * Trasforma un'immagine caricata in un URL `blob:` e lo revoca quando non serve più.
 * (Con la CSP `img-src 'self' blob: data:` è l'unica via per mostrare immagini locali.)
 */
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

/** Foto profilo o banner di un contatto, solo se i livelli di entrambi lo consentono (lo decide il motore). */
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

/** Le mie immagini di profilo (non escono mai dal dispositivo se non verso chi ne ha diritto). */
export function useOwnImage(slot: ImageSlot): string | null {
  const p = ownProfile.value;
  const has = !!p && (slot === 'pfp' ? p.hasPfp : p.hasBanner);
  const s = session.value;
  return useObjectUrl(async () => (has && s ? s.messenger.getOwnImage(slot) : undefined), [slot, has, p?.rev, s]);
}

/** Un orologio che si aggiorna ogni tanto (per le etichette relative). */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

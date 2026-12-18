/**
 * Origine di rete "normalizzata" per i limiti.
 *
 * Un singolo abbonato IPv6 riceve di norma un intero prefisso /64 (2^64 indirizzi): se il limite fosse per
 * indirizzo basterebbe ruotarlo per aggirare sia il tetto di connessioni sia il limite di AUTH. Per questo
 * gli indirizzi IPv6 vengono ridotti al prefisso /64, e gli indirizzi IPv4 "mappati" in IPv6
 * (::ffff:a.b.c.d, tipici di un socket dual-stack) tornano IPv4 così com'è.
 *
 * Il risultato è usato solo come materia prima di un HMAC con sale casuale (vedi server.ts): non viene mai
 * conservato né scritto da nessuna parte.
 */

import { isIP } from 'node:net';

export function networkOrigin(address: string): string {
  const base = address.split('%')[0]!.trim().toLowerCase(); // senza l'eventuale zona (fe80::1%eth0)
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(base);
  if (mapped !== null) return mapped[1]!;
  if (isIP(base) !== 6) return base;

  const [headRaw, tailRaw] = base.split('::') as [string, string | undefined];
  const toGroups = (part: string): string[] => (part === '' ? [] : part.split(':'));
  let groups: string[];
  if (tailRaw === undefined) {
    groups = toGroups(headRaw);
  } else {
    const left = toGroups(headRaw);
    const right = toGroups(tailRaw);
    groups = [...left, ...new Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  }
  // Un IPv4 incorporato nella parte bassa (64:ff9b::1.2.3.4) occupa due gruppi: sta oltre i primi quattro.
  return `${groups
    .slice(0, 4)
    .map((g) => (Number.parseInt(g, 16) || 0).toString(16))
    .join(':')}::/64`;
}

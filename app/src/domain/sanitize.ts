/**
 * Ripulitura del testo che arriva dagli altri.
 *
 * L'interfaccia mostra tutto come testo (mai HTML), quindi non c'è rischio di
 * iniezione; qui si tolgono i caratteri che permettono di FALSIFICARE ciò che si
 * vede: controlli bidirezionali (che invertono l'ordine di lettura e mascherano
 * un nome o un'estensione), caratteri di controllo e invisibili che rendono due
 * nomi diversi graficamente identici.
 */

// Controlli bidi (LRE..RLO, LRI..PDI) e LRM/RLM/ALM; spazi a larghezza zero (tranne ZWJ/ZWNJ, usati nelle emoji e in alcune scritture).
const BIDI_AND_INVISIBLE = /[‪-‮⁦-⁩​‎‏؜⁠﻿­᠎]/g;
// Controlli C0/C1 salvo tab e a capo.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function cleanText(input: string, maxChars: number): string {
  const cleaned = input.replace(BIDI_AND_INVISIBLE, '').replace(CONTROL, '').replace(/\r\n?/g, '\n');
  return [...cleaned].slice(0, maxChars).join('');
}

/** Un nome su una riga, senza spazi multipli. Mai vuoto. */
export function cleanName(input: string, fallback: string): string {
  const oneLine = cleanText(input, 200).replace(/\s+/g, ' ').trim();
  const clipped = [...oneLine].slice(0, 40).join('').trim();
  return clipped.length > 0 ? clipped : fallback;
}

export function shortId(fingerprint: string): string {
  return fingerprint.slice(0, 6);
}

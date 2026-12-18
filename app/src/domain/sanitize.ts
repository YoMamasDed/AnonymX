const BIDI_AND_INVISIBLE = /[‪-‮⁦-⁩​‎‏؜⁠﻿­᠎]/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

export function cleanText(input: string, maxChars: number): string {
  const cleaned = input.replace(BIDI_AND_INVISIBLE, '').replace(CONTROL, '').replace(/\r\n?/g, '\n');
  return [...cleaned].slice(0, maxChars).join('');
}

export function cleanName(input: string, fallback: string): string {
  const oneLine = cleanText(input, 200).replace(/\s+/g, ' ').trim();
  const clipped = [...oneLine].slice(0, 40).join('').trim();
  return clipped.length > 0 ? clipped : fallback;
}

export function shortId(fingerprint: string): string {
  return fingerprint.slice(0, 6);
}

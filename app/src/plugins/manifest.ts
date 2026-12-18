/**
 * Il file `.axplugin`: lettura e validazione RIGIDA. Tutto ciò che non è previsto viene rifiutato
 * (anche i campi in più: un file che dichiara permessi che l'app non conosce non deve sembrare
 * più o meno innocuo di quel che è).
 *
 *   {
 *     "format": "anonymx-plugin/1",
 *     "id": "oscura-numeri",           minuscole, cifre, trattini (3–40)
 *     "name": "Oscura numeri lunghi",
 *     "version": "1.0.0",
 *     "author": "…",                   facoltativo
 *     "description": "…",              facoltativo, 200 caratteri
 *     "kind": "filter" | "theme",
 *     "hooks": ["outgoing", "incoming"],   solo filter
 *     "wasm": "<base64>",                  solo filter
 *     "theme": { …come i temi dell'app… }  solo theme
 *   }
 */

import { type Bytes, bs } from '../core/bytes';
import { cleanName, cleanText } from '../domain/sanitize';
import { parseTheme, type Theme } from '../ui/theme';
import { PLUGIN_FORMAT, PLUGIN_HOOKS, PLUGIN_LIMITS, PluginError, type PluginHook, type PluginKind } from './types';
import { inspectWasm } from './wasm-check';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  kind: PluginKind;
  hooks: PluginHook[];
  theme?: Theme;
}

export interface ParsedPlugin {
  manifest: PluginManifest;
  /** Il modulo WebAssembly (solo `filter`). */
  wasm: Bytes | null;
  /** SHA-256 esadecimale: del modulo per i filtri, dei dati del tema per i temi. */
  sha256: string;
}

const ALLOWED_KEYS = new Set(['format', 'id', 'name', 'version', 'author', 'description', 'kind', 'hooks', 'wasm', 'theme']);
const ID_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
const VERSION_RE = /^\d{1,4}(\.\d{1,4}){0,2}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const invalid = (text: string): PluginError => new PluginError('invalid', text);

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bs(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** «1a2b 3c4d 5e6f 7a8b»: l'impronta in forma breve, da confrontare a occhio con quella dell'autore. */
export function shortFingerprint(hex: string): string {
  return (hex.slice(0, 16).match(/.{4}/g) ?? []).join(' ');
}

function decodeBase64(text: string): Bytes {
  if (text.length === 0 || text.length % 4 !== 0 || !BASE64_RE.test(text)) throw invalid('Il modulo non è codificato correttamente (base64).');
  // Dimensione decodificata calcolata prima di allocare nulla.
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const size = (text.length / 4) * 3 - padding;
  if (size > PLUGIN_LIMITS.wasmBytes) throw invalid(`Il modulo è troppo grande (massimo ${PLUGIN_LIMITS.wasmBytes / 1024} KiB).`);
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Legge un file `.axplugin`. Lancia `PluginError('invalid')` con una frase chiara in caso di problemi. */
export async function parsePluginFile(text: string): Promise<ParsedPlugin> {
  if (typeof text !== 'string' || text.length === 0) throw invalid('Il file è vuoto.');
  if (text.length > PLUGIN_LIMITS.fileChars) throw invalid('Il file è troppo grande per essere un plugin.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw invalid('Il file non è un plugin AnonymX: non è un JSON valido.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid('Il file non è un plugin AnonymX.');
  const o = raw as Record<string, unknown>;
  if (o.format !== PLUGIN_FORMAT) throw invalid(`Formato non riconosciuto: serve «${PLUGIN_FORMAT}».`);
  for (const key of Object.keys(o)) {
    if (!ALLOWED_KEYS.has(key)) throw invalid(`Il file contiene un campo che AnonymX non conosce («${cleanText(key, 24)}»): lo rifiuto.`);
  }

  if (typeof o.id !== 'string' || !ID_RE.test(o.id)) throw invalid('L\'identificativo del plugin non è valido (3–40 caratteri: minuscole, cifre e trattini).');
  const name = typeof o.name === 'string' ? cleanName(o.name, '') : '';
  if (name === '') throw invalid('Il plugin non ha un nome.');
  if (typeof o.version !== 'string' || !VERSION_RE.test(o.version)) throw invalid('La versione deve avere la forma 1, 1.2 o 1.2.3.');
  if (o.author !== undefined && typeof o.author !== 'string') throw invalid('Il campo «author» non è valido.');
  if (o.description !== undefined && typeof o.description !== 'string') throw invalid('Il campo «description» non è valido.');
  const author = typeof o.author === 'string' ? cleanName(o.author, '') : '';
  const description = typeof o.description === 'string' ? cleanText(o.description, PLUGIN_LIMITS.descriptionChars).replace(/\s+/g, ' ').trim() : '';

  if (o.kind === 'theme') {
    if (o.hooks !== undefined || o.wasm !== undefined) throw invalid('Un tema non può contenere codice né «hooks».');
    const theme = parseTheme(o.theme);
    if (!theme) {
      throw invalid('Il tema non è valido: servono nome, tre colori esadecimali (#RRGGBB), angoli 0–28, testo 0,85–1,4, densità e un contrasto sufficiente.');
    }
    return {
      manifest: { id: o.id, name, version: o.version, author, description, kind: 'theme', hooks: [], theme },
      wasm: null,
      sha256: await sha256Hex(new TextEncoder().encode(JSON.stringify(theme))),
    };
  }

  if (o.kind !== 'filter') throw invalid('Il tipo di plugin deve essere «filter» o «theme».');
  if (o.theme !== undefined) throw invalid('Un filtro non può contenere un tema.');
  if (!Array.isArray(o.hooks) || o.hooks.length === 0 || o.hooks.length > PLUGIN_HOOKS.length) {
    throw invalid('Un filtro deve dichiarare almeno un «hook»: outgoing (testo in uscita) e/o incoming (testo in entrata).');
  }
  const hooks: PluginHook[] = [];
  for (const h of o.hooks) {
    if (!PLUGIN_HOOKS.includes(h as PluginHook) || hooks.includes(h as PluginHook)) throw invalid('Gli «hooks» ammessi sono outgoing e incoming, una volta sola ciascuno.');
    hooks.push(h as PluginHook);
  }
  if (typeof o.wasm !== 'string') throw invalid('Al filtro manca il modulo WebAssembly («wasm»).');
  const wasm = decodeBase64(o.wasm);
  inspectWasm(wasm); // limiti di memoria, nessuna importazione…: rifiuto subito, prima di chiedere conferma
  return {
    manifest: { id: o.id, name, version: o.version, author, description, kind: 'filter', hooks },
    wasm,
    sha256: await sha256Hex(wasm),
  };
}

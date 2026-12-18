/**
 * Controllo STRUTTURALE di un modulo WebAssembly, prima ancora di compilarlo.
 *
 * Il browser verifica che il modulo sia valido, ma non pone limiti a ciò che dichiara: una memoria
 * senza massimo può crescere fino a 4 GiB, una tabella senza massimo fino a milioni di voci. Qui si
 * leggono (con un lettore minimale e rigido) le sezioni che contano per la sicurezza e si rifiuta
 * tutto ciò che non rientra nei limiti. Se qualcosa non si riesce a leggere con certezza, si rifiuta.
 *
 * Regole:
 *  - nessuna importazione: il modulo non può chiamare nulla dall'esterno (né rete, né DOM, né storage);
 *  - esattamente una memoria, con massimo dichiarato ≤ 256 pagine (16 MiB), non condivisa, a 32 bit;
 *  - tabelle solo con massimo dichiarato ≤ 10.000 elementi;
 *  - nessuna funzione di avvio (`start`): il modulo si limita a esportare funzioni;
 *  - al più 64 KiB di sezioni "custom" e 256 KiB in totale.
 *
 * Questo controllo NON sostituisce la validazione del browser: i due si sommano.
 */

import { PLUGIN_LIMITS, PluginError } from './types';

const MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

const SECTION = { custom: 0, import: 2, table: 4, memory: 5, start: 8 } as const;

const reject = (text: string): PluginError => new PluginError('invalid', text);
const unreadable = (): PluginError => reject('Il modulo WebAssembly è malformato.');

class Cursor {
  constructor(
    private readonly bytes: Uint8Array,
    public pos: number,
    readonly end: number,
  ) {}

  u8(): number {
    if (this.pos >= this.end) throw unreadable();
    return this.bytes[this.pos++]!;
  }

  /** LEB128 senza segno a 32 bit, al massimo 5 byte. */
  u32(): number {
    let result = 0;
    for (let i = 0; i < 5; i++) {
      const byte = this.u8();
      result += (byte & 0x7f) * 2 ** (7 * i);
      if ((byte & 0x80) === 0) {
        if (i === 4 && (byte & 0xf0) !== 0) throw unreadable();
        return result;
      }
    }
    throw unreadable();
  }

  get atEnd(): boolean {
    return this.pos === this.end;
  }
}

export interface WasmInfo {
  /** Pagine (da 64 KiB) iniziali e massime della memoria. */
  memory: { min: number; max: number };
}

export function inspectWasm(bytes: Uint8Array): WasmInfo {
  if (bytes.length > PLUGIN_LIMITS.wasmBytes) {
    throw reject(`Il modulo è troppo grande (massimo ${PLUGIN_LIMITS.wasmBytes / 1024} KiB).`);
  }
  if (bytes.length < MAGIC.length || MAGIC.some((b, i) => bytes[i] !== b)) {
    throw reject('Il contenuto non è un modulo WebAssembly (versione 1).');
  }

  let memory: WasmInfo['memory'] | null = null;
  let memorySections = 0;
  let customBytes = 0;
  let pos = MAGIC.length;

  while (pos < bytes.length) {
    const header = new Cursor(bytes, pos, bytes.length);
    const id = header.u8();
    const size = header.u32();
    const start = header.pos;
    const end = start + size;
    if (end > bytes.length) throw unreadable();
    pos = end;
    const body = new Cursor(bytes, start, end);

    switch (id) {
      case SECTION.custom:
        customBytes += size;
        if (customBytes > PLUGIN_LIMITS.customBytes) throw reject('Il modulo contiene troppi dati accessori (sezioni custom).');
        break;

      case SECTION.import:
        if (body.u32() > 0) {
          throw reject('Il modulo chiede funzioni al browser: non è ammesso. Un plugin non può usare rete, contatti, file né altro dall\'esterno.');
        }
        break;

      case SECTION.table: {
        const count = body.u32();
        for (let i = 0; i < count; i++) {
          const refType = body.u8();
          if (refType !== 0x70 && refType !== 0x6f) throw reject('Il modulo usa un tipo di tabella non ammesso.');
          const flags = body.u8();
          if (flags !== 0x00 && flags !== 0x01) throw reject('Il modulo usa una tabella con proprietà non ammesse.');
          const min = body.u32();
          if (flags === 0x00) throw reject('Il modulo ha una tabella senza dimensione massima.');
          const max = body.u32();
          if (min > max || max > PLUGIN_LIMITS.tableElements) {
            throw reject(`Il modulo ha una tabella troppo grande (massimo ${PLUGIN_LIMITS.tableElements} elementi).`);
          }
        }
        if (!body.atEnd) throw unreadable();
        break;
      }

      case SECTION.memory: {
        memorySections++;
        if (body.u32() !== 1) throw reject('Il modulo deve avere una sola memoria.');
        const flags = body.u8();
        // 0x00 = senza massimo, 0x02/0x03 = condivisa (thread), 0x04+ = 64 bit o altre varianti.
        if (flags === 0x00) throw reject('Il modulo non dichiara un limite massimo di memoria.');
        if (flags !== 0x01) throw reject('Il modulo usa una memoria condivisa o a 64 bit: non è ammesso.');
        const min = body.u32();
        const max = body.u32();
        if (min > max || max > PLUGIN_LIMITS.memoryPages) {
          throw reject(`Il modulo chiede troppa memoria (massimo ${(PLUGIN_LIMITS.memoryPages * 64) / 1024} MiB).`);
        }
        if (!body.atEnd) throw unreadable();
        memory = { min, max };
        break;
      }

      case SECTION.start:
        throw reject('Il modulo ha una funzione di avvio: non è ammessa. Deve solo esportare funzioni.');

      default:
        // Le altre sezioni (tipi, funzioni, globali, esportazioni, codice, dati…) le valida il browser.
        break;
    }
  }

  if (memorySections !== 1 || !memory) throw reject('Il modulo deve definire la propria memoria.');
  return { memory };
}

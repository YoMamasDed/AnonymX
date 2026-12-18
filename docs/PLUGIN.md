# Plugin di AnonymX

I plugin sono **locali**: vivono e girano sul tuo dispositivo, nell'archivio cifrato del tuo account. **Non hanno accesso alla rete** (nessun WebSocket, nessun WebRTC, nessuna richiesta), non vedono contatti, chat né file, e non ricordano nulla da un messaggio all'altro. **Gli account ospite non possono usarli.**

Un plugin è un file `.axplugin` (JSON) di uno di due tipi:

| Tipo | Che cos'è | Che cosa può fare |
|---|---|---|
| `theme` | solo dati: colori e proporzioni | cambiare l'aspetto dell'app |
| `filter` | un piccolo modulo **WebAssembly** | trasformare il **testo** di un messaggio, in uscita (prima dell'invio) e/o in entrata (solo per mostrarlo) |

Si installano da **Impostazioni → Plugin**. Prima dell'installazione l'app mostra nome, autore, versione e l'**impronta** del modulo (SHA-256, in forma breve): confrontala con quella pubblicata dall'autore. Se non coincide, non è lo stesso plugin. Si possono installare al massimo 8 plugin.

---

## Formato del file

```json
{
  "format": "anonymx-plugin/1",
  "id": "oscura-numeri",
  "name": "Oscura numeri lunghi",
  "version": "1.0.0",
  "author": "…",
  "description": "…",
  "kind": "filter",
  "hooks": ["outgoing"],
  "wasm": "<modulo in base64>"
}
```

La lettura è **rigida**: ogni campo non previsto fa rifiutare il file (un file che dichiara permessi che l'app non conosce non deve sembrare più o meno innocuo di quel che è).

| Campo | Regola |
|---|---|
| `format` | esattamente `anonymx-plugin/1` |
| `id` | 3–40 caratteri: minuscole, cifre, trattini; comincia con minuscola o cifra |
| `name` | obbligatorio |
| `version` | `1`, `1.2` o `1.2.3` |
| `author`, `description` | facoltativi; descrizione al massimo 200 caratteri |
| `kind` | `filter` o `theme` |
| `hooks` | solo `filter`: `outgoing` e/o `incoming`, una volta ciascuno |
| `wasm` | solo `filter`: il modulo, base64, al massimo 256 KiB |
| `theme` | solo `theme`: lo stesso formato dei temi dell'app (nome, tre colori `#RRGGBB`, angoli 0–28, testo 0,85–1,4, densità, contrasto sufficiente) |

Il file intero non può superare 400.000 caratteri. Un tema non può contenere codice né `hooks`; un filtro non può contenere un tema.

---

## Scrivere un filtro (ABI v1)

Un filtro è una funzione pura da testo a testo. Il modulo WebAssembly deve **esportare**:

| Esportazione | Significato |
|---|---|
| `memory` | la memoria del modulo |
| `input_ptr() → i32` | dove l'host scrive il testo in ingresso |
| `input_cap() → i32` | quanti byte può ricevere (1–8192) |
| `output_ptr() → i32` | dove l'host legge il testo in uscita |
| `output_cap() → i32` | quanti byte può produrre (1–32768) |
| `handle(hook: i32, len: i32) → i32` | `hook`: 0 = in uscita, 1 = in entrata · `len`: byte in ingresso. Ritorna i byte scritti in uscita, oppure **−1 = «lascia il testo com'è»** |

Il testo è UTF-8; un messaggio è al massimo 2000 caratteri. Se il testo supera `input_cap` il plugin non viene chiamato e l'host segnala l'errore. Il risultato dev'essere UTF-8 valido e non più lungo di `output_cap`, altrimenti è un errore.

### Scheletro minimo

```wat
;; Lascia ogni testo com'è.
(module
  (memory (export "memory") 1 1)
  (func (export "input_ptr")  (result i32) (i32.const 1024))
  (func (export "input_cap")  (result i32) (i32.const 8192))
  (func (export "output_ptr") (result i32) (i32.const 16384))
  (func (export "output_cap") (result i32) (i32.const 32768))
  (func (export "handle") (param $hook i32) (param $len i32) (result i32)
    (i32.const -1)))
```

Per vedere un filtro che fa qualcosa, leggi `plugins/examples/oscura-numeri/module.wat` (in uscita: sostituisce con «•» le sequenze di 7 o più cifre consecutive) e `plugins/examples/calma-maiuscole` (in entrata: mostra in minuscolo un messaggio scritto quasi tutto in maiuscolo). Esempio di tema: `plugins/examples/tramonto`.

### Compilare un `.axplugin`

Da una cartella con `plugin.json` (i metadati, senza il campo `wasm`) e `module.wat` oppure `module.wasm`:

```
cd app && npm ci          # una volta sola: installa wabt
cd ..
node tools/build-plugin.mjs plugins/examples/oscura-numeri --out plugins/dist
```

Per un tema basta `plugin.json`.

---

## Le regole che il modulo deve rispettare

L'app le controlla leggendo il modulo **prima ancora di compilarlo**, e di nuovo dopo (il controllo non sostituisce quello del browser: si sommano). Se qualcosa non si riesce a leggere con certezza, il modulo è rifiutato.

- **Nessuna importazione.** Un modulo che chiede anche una sola funzione all'esterno è rifiutato: non può chiamare rete, DOM, storage né altro. Si istanzia con un oggetto di importazione vuoto.
- **Una sola memoria**, con **massimo dichiarato** di al più 256 pagine (16 MiB), non condivisa, a 32 bit.
- **Tabelle** solo con massimo dichiarato, al più 10.000 elementi.
- **Nessuna funzione di avvio** (`start`): il modulo si limita a esportare funzioni.
- Al più 64 KiB di sezioni `custom` e 256 KiB in totale.

### Come viene eseguito

- In un **Worker dedicato**, il cui file è servito con una CSP tutta sua (`default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'none'`): niente rete di nessun tipo, e `'wasm-unsafe-eval'` serve soltanto lì (la pagina principale non ha il permesso di compilare WebAssembly).
- **Un'istanza nuova a ogni chiamata**: il plugin non ha stato tra un messaggio e il successivo, quindi non può accumulare ciò che vede per riversarlo altrove.
- **Tempo massimo**: 250 ms per chiamata, 3 s per caricare un modulo. Oltre, il Worker viene **terminato** (un ciclo infinito non si interrompe dall'interno) e ricreato, ricaricando i moduli.
- Il risultato è **ripulito di nuovo** da chi lo riceve: si tolgono i controlli bidirezionali, i caratteri invisibili e di controllo (restano a capo e tabulazione) e si taglia a 2000 caratteri. Un plugin che cancella *tutto* il testo di un messaggio non vuoto è trattato come un errore, non come un messaggio vuoto.
- I plugin sono salvati **cifrati** nell'archivio dell'account, come tutto il resto.

---

## Che cosa succede quando un filtro non funziona

Qui le due direzioni sono trattate in modo **opposto**, di proposito.

**Messaggi in uscita — a prova di fallimento (*fail-closed*).** Un filtro in uscita serve a *impedire* che qualcosa esca (per esempio i numeri di telefono). Se un filtro in uscita acceso non riesce a girare — timeout, errore, modulo corrotto, Worker non disponibile, archivio illeggibile all'avvio — **il messaggio non viene inviato**. L'app lo dice: «non è stato inviato». Nessun errore cambia lo stato «acceso» salvato: il filtro resta acceso, e l'invio resta bloccato, finché non premi **Riprova** o **Spegni** in Impostazioni → Plugin. Se i filtri in uscita sono più d'uno, vale per tutti: se anche uno solo non gira, non parte nulla.

**Messaggi in entrata — *fail-open* con sospensione.** Un filtro in entrata cambia solo ciò che *vedi* (il messaggio salvato resta com'è). Se va in timeout viene **sospeso** subito; se sbaglia tre volte di fila, anche. La sospensione riguarda **solo i messaggi in entrata**, è **solo in memoria** (con «Riprova» o riaprendo l'app torna attivo) e il messaggio arriva comunque, non filtrato. Un guasto in entrata non blocca mai l'invio.

---

## Limiti dei filtri

- Agiscono sul **testo delle chat**. Non cambiano l'anteprima nell'elenco delle chat, né il testo di presentazione e il profilo di una richiesta di contatto.
- Un filtro sa fare una cosa sola: trasformare un testo. Non conosce il mittente, il destinatario, l'ora né il resto della conversazione.
- **Gli esempi sono esempi.** *Oscura numeri lunghi* maschera solo sequenze di 7 o più cifre **consecutive**: «333 123 4567» (con spazi o trattini) non viene toccato. Non è una protezione completa; è un esempio didattico.
- Un filtro in uscita dà all'utente la sicurezza che il suo codice è passato dal filtro, **non** che il risultato sia sicuro: la correttezza del filtro è responsabilità di chi lo scrive.
- Chi installa un plugin si fida di chi l'ha scritto per quel che fa al *testo*, non per ciò che fa alla rete (non può farlo). Ma un filtro in entrata può mostrarti un testo diverso da quello ricevuto: installa solo plugin di cui puoi controllare l'impronta.
- La difesa dipende dal browser: un difetto nell'isolamento di WebAssembly o dei Worker di quel browser vanificherebbe le protezioni descritte.

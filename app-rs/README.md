# AnonymX — frontend Rust/WASM (anteprima, versione 0.4.0)

Riscrittura del frontend dell'app in **Rust + WebAssembly** (`wasm-bindgen` + `web-sys`, nessun framework JavaScript). È un porting incrementale: questa tappa mette in Rust la parte di accesso e impostazioni, mentre il motore di messaggistica resta nel frontend TypeScript 0.3.0 (`../app`).

## Cosa funziona davvero in questa tappa

- **Lingua**: scelta all'avvio tra tutte le 185 lingue del mondo (default inglese, `dir="rtl"` automatico per le lingue che lo richiedono), ricerca, lingue in evidenza, dizionari completi IT/EN e dizionari parziali con fallback onesto all'inglese; cambio lingua in qualsiasi momento da Impostazioni → Lingua.
- **Avvertenza iniziale** con i cinque fatti importanti e presa d'atto esplicita.
- **Accesso**: creazione e sblocco di un **archivio locale cifrato** (Argon2id, 64 MiB, 3 passaggi, 1 thread → KEK; AES-256-GCM con nonce di 12 byte e AAD che lega parametri e nome utente). Password sbagliata e utente inesistente danno lo stesso errore. Niente recupero della password.
- **Modalità ospite**: identità casuale, token di 75 caratteri mostrato una sola volta (a gruppi di 5), nulla salvato su disco; rientro con lo stesso token.
- **Tema**: 6 preset, personalizzazione di colori/angoli/scala testo/densità con controllo del contrasto ≥ 3:1, import/export JSON validato.
- **Tenda di privacy** (mai / in secondo piano / anche senza focus) e **blocco automatico** (0/1/5/15/60 minuti) per gli account standard.
- **Pulsante «Copia password»** nella creazione account, con avviso se gli appunti non sono disponibili.

## Cosa non è ancora portato

Richieste di contatto, aggiungi contatto, nuovo gruppo, elenco chat, messaggistica (rete Signal/WebRTC, Double Ratchet, allegati, chiamate, foto «una sola volta», gruppi E2EE), plugin, service worker/offline, cambio password, autodistruzione e cancellazione account. Le schermate corrispondenti lo dichiarano apertamente («non ancora portato in Rust»): nessuna funzione finta.

## Come si compila

Serve [Rust](https://rustup.rs) con il target WASM e [Trunk](https://trunkrs.dev):

```
rustup target add wasm32-unknown-unknown
cargo install trunk --locked
trunk build --release
```

L'output va in `dist/` (già presente nello zip). Poi, dalla cartella principale del progetto:

```
node tools/local.mjs            # serve app-rs/dist se esiste (altrimenti app/dist)
node tools/local.mjs --dist app/dist   # forza il vecchio frontend TypeScript
```

## Note di sicurezza

- La CSP della pagina è quella dell'app TypeScript con l'unica aggiunta di `'wasm-unsafe-eval'` in `script-src`; restano vietati `'unsafe-inline'`, `'unsafe-eval'` e qualsiasi script remoto.
- Trunk di default inietta uno script modulo inline: qui è disattivato (`inject_scripts = false`, `filehash = false` in `Trunk.toml`) e il caricamento passa dal modulo esterno `public/boot.js`, servito dalla stessa origine.
- La CSP della sandbox terminale chiusa (`anonymx-terminal-sandbox-csp`) è conservata e il gateway la applica a `terminal-sandbox.html`.

## Struttura

| Percorso | Contenuto |
|---|---|
| `src/main.rs` | Stato `App`, avvio, listener per delega (`data-action`), navigazione, rendere |
| `src/dom.rs` | Costruttore DOM minimale su `web-sys` |
| `src/vault.rs` | Archivio locale cifrato (Argon2id + AES-256-GCM) |
| `src/theme.rs` | Temi, token CSS derivati, validazione contrasto |
| `src/store.rs` | Preferenze del dispositivo (`localStorage`) e CSPRNG |
| `src/i18n.rs` + `src/i18n_data.rs` | Traduzioni (quest'ultimo generato da `tools/gen-i18n.mjs` leggendo `../app/src/ui/i18n.ts`) |
| `src/icons.rs` | Icone SVG, logo, avatar identicon |
| `src/widgets.rs` | Componenti riutilizzabili (stesse classi CSS dell'app TypeScript) |
| `src/screens/` | Lingua, disclaimer, accesso, guscio, impostazioni |
| `styles/` | Fogli di stile copiati dall'app TypeScript |
| `public/` | `boot.js`, manifest, icone, sandbox terminale |

## Testi non tradotti

Le stringhe delle nuove schermate e delle sezioni Impostazioni sono per ora in italiano fisso (come nel resto del porting); le chiavi `lang.*`, `auth.*`, `disclaimer.*` del selettore lingua e dell'avvertenza usano i dizionari. La traduzione completa delle schermate restanti è un lavoro aperto.

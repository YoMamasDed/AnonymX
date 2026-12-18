# AnonymX — l'app (PWA)

TypeScript strict, Preact + signals, Vite. Nessun framework di terze parti per la cifratura oltre a `@noble/*` e al port TypeScript di Signal (`@privacyresearch/libsignal-protocol-typescript`, **non ufficiale e non verificato**: vedi `../docs/ARCHITETTURA.md` §4). Licenza AGPL-3.0-or-later.

## Comandi

```
npm ci               # installa le dipendenze (versioni fissate)
npm run dev          # Vite in sviluppo (il service worker è attivo solo nella build)
npm run build        # controllo dei tipi + build in dist/ (con service worker e CSP)
npm run typecheck    # tsc sull'app, sul service worker e sul Worker dei plugin
npm test             # Vitest: unitari e di integrazione
npm run e2e          # prove nel browser (vedi sotto)
```

In sviluppo l'app parla con il server di segnalazione su `ws://<host>/ws`: la via più semplice per provarla è `node ../tools/local.mjs` dopo `npm run build` (vedi `../deploy/README.md`).

## Prove nel browser

`npm run e2e` esegue, in sequenza, con **Chromium vero** (Playwright) contro la build in `dist/`, un server di segnalazione reale e, dove serve, **coturn reale**:

| Prova | Che cosa verifica |
|---|---|
| `e2e/pwa.mjs`, `pwa-update.mjs` | installabilità, offline, aggiornamento con avviso e applicazione al riavvio |
| `e2e/a11y.mjs` | accessibilità (axe-core): nessuna violazione, anche su telefono |
| `e2e/rtc.mjs` | WebRTC tra due browser (dati e audio) |
| `e2e/media.mjs` | foto, nota vocale, video, file, chiamata; relay contro collegamento diretto |
| `e2e/plugins.mjs` | plugin: installazione, filtri in uscita/entrata, blocco dell'invio, sospensione, vincoli del Worker (desktop; `VIEWPORT=390x844` per il telefono) |
| `e2e/tabs.mjs` | un solo apritore per account |
| `e2e/launcher.mjs` | l'avvio locale `tools/local.mjs` con due browser |

Servono Chromium (`CHROMIUM_PATH`, di norma già presente nell'ambiente di prova) e, per `media.mjs`, il programma `turnserver` di coturn. Sono prove su **Chromium headless e `localhost`**: non sostituiscono la prova su telefoni e PC reali.

## Struttura di `src/`

```
core/       cifratura e archivio: identità, busta sigillata, Signal, vault cifrato, KDF, scadenza, ospiti
domain/     il motore (Messenger): contatti, richieste, livelli, messaggi, allegati, chiamate, cancellazione reciproca
net/        client di segnalazione (WebSocket con backoff), WebRTC del browser, audience
plugins/    manifest, controllo del modulo WASM, recinto di esecuzione, Worker, host (fail-closed in uscita)
sw/         service worker
ui/         interfaccia (Preact): schermate, componenti, tema, privacy, PWA
```

Regole che il codice si impone:

- **Il livello di relazione si applica in ricezione**: ciò che non è permesso viene scartato dal destinatario.
- **Nulla di ciò che arriva dalla rete è fidato**: ogni campo è validato e ogni testo ripulito; gli errori verso il mittente sono silenziosi.
- **Ogni operazione Signal è transazionale** con le scritture dell'app (nemmeno il ratchet cambia se qualcosa fallisce).
- **Nessuno script o stile in linea**: la CSP è `app/csp.ts` ed è la stessa che pubblica il proxy (`../deploy/Caddyfile`; un test li confronta).
- **Un solo apritore per account** (Web Locks).

## Dipendenze

`npm audit --omit=dev` non segnala vulnerabilità nelle dipendenze incluse nell'app. Gli strumenti di sviluppo (Vitest/tinypool) hanno avvisi noti che non finiscono nella build.

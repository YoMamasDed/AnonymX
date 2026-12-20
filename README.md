# AnonymX

Messenger con cifratura end-to-end che cerca di sapere il meno possibile di chi lo usa. È una **app web installabile (PWA)**: si usa su **PC** (Windows, macOS, Linux con Chrome o Edge) e su **telefono** (Android con Chrome, iPhone e iPad con Safari), con un'unica base di codice.

**Provala ora:** <https://yomamasded.github.io/AnonymX/>
**Backend (server di segnalazione):** `wss://anonymx-signaling.robloxhunter70.workers.dev`

> **Stato: sperimentale, versione 0.3.** Nessun audit di terze parti. La cifratura usa un port TypeScript **non ufficiale e non verificato** del protocollo Signal. Va bene per provare e per un uso tra amici; non per proteggere chi rischia molto. I limiti sono elencati più sotto e, per intero, in [`docs/ARCHITETTURA.md`](docs/ARCHITETTURA.md) §15.

## Installare l'app

AnonymX non si scarica da un app store: si apre l'indirizzo nel browser e si aggiunge come app. Dopo l'installazione si apre in una finestra propria con la sua icona, come qualunque altra applicazione; l'interfaccia resta disponibile anche offline (per ricevere i messaggi serve la connessione).

| Sistema | Browser | Come installarla |
|---|---|---|
| **Android** | Chrome (anche Edge e Samsung Internet) | Apri <https://yomamasded.github.io/AnonymX/> → menu **⋮** → **Installa app** → **Installa**. In alcune versioni la voce è **Aggiungi alla schermata Home**. |
| **iPhone / iPad** | Safari | Apri l'indirizzo → pulsante **Condividi** (il quadrato con la freccia) → **Aggiungi a Home** → **Aggiungi**. L'icona compare nella schermata Home. |
| **Windows** | Chrome o Edge | Chrome: icona di installazione nella barra degli indirizzi (un monitor con una freccia) → **Installa**; oppure menu **⋮** → **Installa AnonymX**. Edge: menu **⋯** → **App** → **Installa questo sito come app**. |
| **macOS** | Chrome, Edge o Safari | Chrome: icona di installazione nella barra degli indirizzi → **Installa**. Edge: **⋯** → **App** → **Installa questo sito come app**. Safari (macOS 14 Sonoma o successivo): **File** → **Aggiungi al Dock**. |
| **Linux** | Chrome, Chromium o Edge | Chrome e Chromium: icona di installazione nella barra degli indirizzi → **Installa**. Edge: **⋯** → **App** → **Installa questo sito come app**. |

Note:

- **Firefox** apre l'app in una normale scheda del browser ma non la installa come applicazione: per avere l'icona usa Chrome, Edge o Safari.
- Su **Android** e **iPhone/iPad** non ci sono notifiche push: l'app deve restare aperta per ricevere i messaggi.
- Su **iPhone/iPad** l'app aggiunta alla schermata Home ha un archivio separato da Safari; su **Android** l'archivio è legato al browser usato per installarla. Togliendo l'icona o cancellando i dati del sito si perdono account e chat su quel dispositivo.
- **Aggiornamenti**: all'apertura l'app avvisa con «C'è una versione nuova» e li applica al riavvio successivo.
- **Permessi**: microfono, fotocamera (solo per leggere i codici QR) e allegati vengono chiesti solo quando servono, non all'installazione.

## Primo avvio

1. Compare un'avvertenza con i limiti principali: leggila e accetta per continuare.
2. Scegli la lingua: all'avvio è già selezionata quella del browser (se disponibile, altrimenti l'inglese) e si può cambiare in qualsiasi momento tra 185 lingue (quelle da destra a sinistra vengono disposte automaticamente).
3. Crea un **account standard** (nome utente, password di almeno 10 caratteri, nome visibile) oppure entra come **ospite** (ricevi un token di 75 caratteri: conservalo, è l'unico modo per rientrare). La password non si può recuperare.
4. Un account standard vive solo sul dispositivo in cui è stato creato: non si sincronizza tra PC e telefono. Un account ospite, invece, si ritrova su un altro dispositivo inserendo lo stesso token.

Per scrivere a qualcuno serve il suo **ID utente**, il suo **link d'invito** o il suo **codice QR**: in «Aggiungi un contatto» trovi il tuo invito da condividere e puoi scansionare quello dell'altra persona. Per provare la chat da soli si possono aprire due profili del browser, oppure due dispositivi diversi.

## Che cosa fa

- **Messaggi cifrati end-to-end** (Double Ratchet di Signal + una busta sigillata AES-256-GCM). Il server inoltra buste che non sa aprire e non conserva niente.
- **Nessun numero di telefono, nessuna email.** Account standard (nome utente + password + nome visibile) con archivio locale cifrato (Argon2id) e **nessun recupero della password**; oppure **ospite** (token di 75 caratteri, solo testo, tutto in memoria). In accesso o in creazione account si può spuntare **«Ricordami su questo dispositivo»**: l'accesso viene salvato cifrato solo in quel browser (chiave non estraibile) e all'avvio l'archivio si riapre da solo, senza digitare la password. «Esci» cancella il ricordo, il blocco automatico per inattività lo sospende fino al prossimo accesso manuale.
- **Livelli di relazione** unici e reciproci per contatto: *Sconosciuto* (testo), *Amico* (foto, note vocali, video, chiamate vocali), *Amico Fidato* (file non compressi, dopo aver confrontato il numero di sicurezza). **Per salire** di livello parte una richiesta all'altro (avviso nella scheda del contatto, banner in chat e anteprima nell'elenco) e il livello cambia per entrambi solo se accetta; la richiesta si può annullare. **Per scendere** basta uno dei due: il livello cala subito per entrambi e allegati e chiamate in corso si fermano. Di default allegati e chiamate vanno direttamente da dispositivo a dispositivo senza passare da server relay (l'altra persona può vedere il tuo IP). Se il server offre un relay TURN e vuoi nascondere il tuo IP agli Amici, puoi attivare «Nascondi il tuo IP con un relay» in Impostazioni → Privacy.
- **Gruppi E2EE multi-canale** (canali di testo, annunci, forum) con **sondaggi**, icona a simbolo o immagine personalizzata (JPEG, PNG o WebP) e cifratura per canale.
- **Chiamate vocali** uno a uno (solo audio, niente video), dirette o via TURN.
- **Foto «una sola volta»**, stile WhatsApp: non si scaricano da sole, si aprono una volta e poi spariscono dal tuo dispositivo e, tramite una ricevuta, anche da quello di chi le ha inviate. È una cortesia, non una protezione: non blocca gli screenshot (se non nell'app nativa) né un client modificato.
- **Profilo personalizzabile**: foto profilo e banner con immagine statica (fino a 30 KB) oppure con una GIF animata ricavata da un video, fino a 300 KB, scegliendo il ritaglio e l'intervallo da usare; 50 cornici statiche e 50 animate attorno all'avatar, visibili agli Amici reciproci insieme a foto e banner.
- **Richieste di contatto «cieche»**, filtro anti-ospite, cancellazione reciproca delle chat, autodistruzione dell'account per inattività (15/30/90 giorni). Il server scarta in silenzio gli invii non consegnabili, così un invio non serve più a scoprire se qualcuno è online.
- **Terminale chiuso**: i blocchi di codice condivisi in chat hanno l'evidenziazione per oltre 30 linguaggi e si aprono in una sandbox isolata nel browser: tutte le lingue proposte dalla finestra «Condividi codice» si possono eseguire con «Prova nella sandbox», tranne il testo semplice: JavaScript e la shell virtuale (che non esegue nulla sul sistema), TypeScript con il compilatore ufficiale, C++ tradotto in JavaScript, Python con Skulpt, Rust, C, Java, C#, Go, Kotlin, Swift, Dart, Scala, Zig e PHP compilati nel browser, JSON validato e formattato, YAML e TOML validati e convertiti in JSON, HTML, CSS e Markdown analizzati, SQL, Assembly, Ruby, R, Perl, Elixir, Haskell e Lua con l'interprete Fengari. Gli strumenti sono caricati solo al bisogno dallo stesso sito, senza rete; quando il programma chiede un dato (`cin`, `getline`, `input()`, `gets`, `io.read`, `std::io::stdin().read_line`) lo chiede nel riquadro di output, oppure — per Rust, C++ e gli altri linguaggi compilati o interpretati con input sincrono — lo prende dal campo **«Input del programma»** (una riga per ogni richiesta, nell'ordine). È un traduttore didattico, non il compilatore ufficiale: copre un sottoinsieme ampio ma non tutto di Rust (per esempio `std::io::stdin`/`stdout`/`stderr`, `read_line`, `read_to_string`, `lines`, `write_all`, `flush`, `std::collections::HashMap`).
- **Codice come file**: dalla finestra «Condividi codice» si può inviare lo snippet come allegato (per gli Amici Fidati). Chi lo riceve lo apre nel **visualizzatore codice** a schermo intero: numeri di riga, colori per linguaggio, copia, salvataggio e, per i file `.zip`, l'albero dei file con la lettura di ciascuno. L'archivio viene letto nel browser, senza estrarre nulla sul disco.
- **Anteprime in chat**: immagini, video e file video mostrano un'anteprima direttamente nel messaggio (per i video basta un tocco su «Riproduci»); i file di codice e gli archivi `.zip` hanno il pulsante per aprirli nel visualizzatore.
- **Plugin locali** (temi e filtri WebAssembly isolati, senza rete): [`docs/PLUGIN.md`](docs/PLUGIN.md).
- **Inviti con link e QR, verifica con QR**: in «Aggiungi un contatto» il tuo invito è un link `…#/add/<ID>` (con «Copia link» e «Condividi» dove il browser lo offre) e un codice QR; chi lo apre o lo inquadra trova l'ID già compilato e deve solo inviare la richiesta. Il link funziona anche da non connessi: dopo accesso o registrazione si arriva direttamente alla richiesta di contatto. Lo stesso QR serve per la verifica: nella scheda del contatto «Inquadra il codice di …» legge il codice dell'altra persona e, se la chiave corrisponde a quella della chat, permette di segnarla come verificata senza confrontare a voce le 60 cifre; «Mostra il tuo codice» fa vedere il tuo. La lettura dalla fotocamera funziona dove il browser offre `BarcodeDetector` (Chrome, Edge, Chrome su Android); altrove l'app lo dice e resta il confronto del numero.
- **Più dispositivi e più schede**: in **Impostazioni → Dispositivi** vedi questo dispositivo e quelli collegati, puoi rinominarli, **rimuoverli** (il dispositivo rimosso cancella i propri dati appena torna online) e scegliere quale è il **principale** con «Rendi principale». Per collegarne un altro genera un link con codice QR (o un codice da copiare), aprilo sul nuovo dispositivo, scegli **Collega** (anche inquadrando il QR) e conferma sul principale: riceve una copia cifrata di messaggi, contatti e impostazioni e resta **collegato in attesa**. Ogni dispositivo collegato ha una propria identità sul server, separata da quella dell'account. Lo stesso account aperto in una seconda scheda o finestra dello stesso browser non viene duplicato: la nuova scheda avvisa che l'account è già aperto altrove e offre «Apri qui» per spostarlo (la scheda precedente passa in attesa).
- **185 lingue** (RTL automatico): all'avvio viene preselezionata la lingua del browser se disponibile, altrimenti l'inglese, e si cambia in qualsiasi momento.
- **Interfaccia minimalista** nera con accento arancione `#FF6600`, tutta personalizzabile con un selettore colori integrato; tenda di privacy sulla vista multitasking; blocco automatico.
- **Server di segnalazione** senza log, con lo stato solo in RAM.

## Com'è pubblicata

| Pezzo | Dove | Note |
|---|---|---|
| App (PWA) | **GitHub Pages** — <https://yomamasded.github.io/AnonymX/> | compilata e pubblicata dal workflow [`.github/workflows/pages.yml`](.github/workflows/pages.yml) a ogni push su `main` |
| Server di segnalazione | **Cloudflare Workers + Durable Objects** — `wss://anonymx-signaling.robloxhunter70.workers.dev` | sorgenti in [`signaling-worker/`](signaling-worker/README.md); una sola stanza in RAM, stesso protocollo v2 |
| Alternativa self-hosted | Node.js + Caddy/coturn | sorgenti in [`signaling-server/`](signaling-server/README.md), guida in [`deploy/README.md`](deploy/README.md) |
| Installer nativi | **GitHub Releases** (guscio Tauri in [`desktop/`](desktop)) | Windows `.exe`, Linux `.AppImage`/`.deb`, macOS `.dmg`, Android `.apk`; si costruiscono da un tag `v*` con [`.github/workflows/release.yml`](.github/workflows/release.yml) e su desktop si aggiornano da soli. Guida in [`docs/INSTALLER.md`](docs/INSTALLER.md) |

L'app pubblicata è la **PWA TypeScript completa** (`app/`), con l'indirizzo del Worker Cloudflare come server predefinito (`VITE_ANONYMX_SERVER` in fase di build). Il server di segnalazione accetta l'upgrade WebSocket solo dall'origine `https://yomamasded.github.io` (`ANONYMX_ALLOWED_ORIGINS` in [`signaling-worker/wrangler.toml`](signaling-worker/wrangler.toml)).

Per usare un altro server: nella schermata di accesso apri **«Server di segnalazione»** e inserisci il tuo indirizzo `wss://…` (oppure `ws://` in locale). La scelta resta solo su quel dispositivo.

## Provalo in locale (PC)

Serve [Node.js 22](https://nodejs.org). Dalla cartella del progetto:

```
cd signaling-server && npm ci --omit=dev && npm run build && cd ..
cd app && npm ci && npm run build && cd ..
node tools/local.mjs
```

Se parti dal pacchetto zip (le cartelle `dist` sono già compilate) bastano:

```
cd signaling-server && npm ci --omit=dev && cd ..
node tools/local.mjs
```

Apri **http://localhost:8080** e installala dal menu del browser («Installa AnonymX»). Per provare la chat tra due persone usa due browser o profili diversi. Il gateway locale serve `app-rs/dist` (la build Rust) se presente, altrimenti `app/dist`; per forzare la versione TypeScript: `node tools/local.mjs --dist app/dist`. Dettagli e messa online con dominio tuo (HTTPS, Android, TURN): [`deploy/README.md`](deploy/README.md).

## Frontend Rust/WASM (anteprima)

In [`app-rs/`](app-rs/README.md) è in corso il porting del frontend in **Rust + WebAssembly** (`wasm-bindgen` + `web-sys`, nessun framework JavaScript). La versione 0.4.0 copre: scelta della lingua all'avvio (185 lingue, default inglese, RTL), avvertenza iniziale, archivio locale cifrato (Argon2id + AES-256-GCM), modalità ospite con token, «Copia password», tema con personalizzazione e import/export, tenda di privacy, blocco automatico, impostazioni lingua. Messaggistica (rete Signal/WebRTC, gruppi, plugin), service worker e terminale chiuso sono ancora nel frontend TypeScript e saranno portati nelle versioni successive; le schermate corrispondenti indicano «non ancora disponibile in questa versione». L'app pubblicata su GitHub Pages è la PWA TypeScript completa.

## Com'è fatto

| Cartella | Contenuto |
|---|---|
| [`app/`](app/README.md) | La PWA TypeScript: motore, cifratura, archivio, interfaccia, plugin, service worker, test |
| [`app-rs/`](app-rs/README.md) | Frontend Rust/WASM: onboarding, archivio locale cifrato, tema, privacy, impostazioni |
| [`signaling-server/`](signaling-server/README.md) | Server di segnalazione per Node.js (WebSocket, solo RAM, dietro reverse proxy TLS) |
| [`signaling-worker/`](signaling-worker/README.md) | Port del server di segnalazione su Cloudflare Workers + Durable Objects |
| [`deploy/`](deploy/README.md) | Caddy, coturn, unità systemd, esempio di configurazione, guida di installazione |
| [`desktop/`](desktop) | Guscio nativo Tauri v2 per Windows, Linux, macOS e Android: apre la PWA pubblicata e, su desktop, si aggiorna da GitHub Releases |
| [`plugins/`](docs/PLUGIN.md) | Plugin di esempio (sorgenti e `.axplugin` già compilati) |
| [`tools/`](tools) | Avvio locale, gateway di prova, compilatore di plugin, generatore di icone |
| [`docs/`](docs) | [Architettura e limiti](docs/ARCHITETTURA.md), [guida dei plugin](docs/PLUGIN.md), [installer nativi](docs/INSTALLER.md) |
| [`.github/workflows/`](.github/workflows) | Pubblicazione automatica dell'app su GitHub Pages e rilascio degli installer su tag `v*` |

### Protocollo di segnalazione (v2, in breve)

- Il server invia `HELLO{ver, challenge}` (32 byte casuali); il client risponde `AUTH{fp, pub, sig, kind, acceptsGuests, aud}` firmando con **Ed25519** il blob `"ANONYMX-AUTH-v2" ‖ kind ‖ acceptsGuests ‖ pub ‖ challenge ‖ u16be(len(aud)) ‖ aud`.
- `aud` è l'**audience** (schema+host+porta del server): una firma prodotta per un server non vale su un altro. In produzione è obbligatoria e deve usare `wss://`.
- Dopo `AUTH_OK` il client invia `RELAY{to, payload}`: `payload` è una busta cifrata opaca; il server la consegna se il destinatario è connesso (e accetta ospiti, se il mittente è ospite), altrimenti la scarta **in silenzio** — nessun oracolo di presenza.
- Limiti per origine (pseudonimizzata con HMAC e sale casuale), per sessione e globali; challenge a scadenza; nessun log di identificatori; niente persistenza.

## Sviluppo e verifica

```
cd app && npm test                 # test unitari e di integrazione (Vitest)
cd app && npm run e2e              # prove nel browser (Chromium + Playwright), server e coturn veri
cd signaling-server && npm test    # test del server Node
cd signaling-worker && npm run typecheck && npm test   # port Cloudflare (unit)
cd signaling-worker && npm run smoke -- --url wss://anonymx-signaling.robloxhunter70.workers.dev \
    --origin https://yomamasded.github.io --audience wss://anonymx-signaling.robloxhunter70.workers.dev
```

- `signaling-worker/scripts/smoke.mjs` parla il protocollo vero contro il Worker (locale con `npx wrangler dev` oppure pubblicato): 426 su HTTP semplice, 403 con Origin sbagliata, `HELLO → AUTH → AUTH_OK`, `PING → PONG`, `RELAY → DELIVER`, destinatario inesistente scartato in silenzio, `BAD_AUDIENCE`, `BAD_SIGNATURE`, JSON non valido.
- `signaling-worker` riusa `protocol.ts`, `registry.ts`, `ratelimit.ts` e `logger.ts` del server Node: le due implementazioni condividono le stesse regole e gli stessi vettori di test.
- Le prove nel browser girano su **Chromium headless e `localhost`**: telefoni e PC reali non sono coperti dalla suite automatica.

### Pubblicare l'app su GitHub Pages

Il workflow [`.github/workflows/pages.yml`](.github/workflows/pages.yml) compila `app/` con Node 22 ed esegue i test; poi pubblica `app/dist` con `actions/deploy-pages`. In GitHub: *Settings → Pages → Source: GitHub Actions*. L'indirizzo del server predefinito è la variabile `VITE_ANONYMX_SERVER` nel workflow.

### Pubblicare il server di segnalazione su Cloudflare

```
cd signaling-worker
npm install
npx wrangler login        # oppure: --scopes account:read user:read workers:write workers_scripts:write
npx wrangler deploy
```

`wrangler.toml` contiene già `ANONYMX_AUDIENCE` (l'URL `wss://…workers.dev` del Worker), `ANONYMX_ALLOWED_ORIGINS` e il binding del Durable Object. Dopo il primo deploy, se Cloudflare assegna un indirizzo diverso, aggiorna `ANONYMX_AUDIENCE` e ridepubblica. Dettagli e differenze rispetto al server Node: [`signaling-worker/README.md`](signaling-worker/README.md).

## I limiti principali, in breve

- **Niente notifiche push**: l'app deve essere aperta per ricevere; i messaggi per un contatto offline restano in coda sul tuo dispositivo.
- **Il server vede** chi è connesso, quando e quanto traffico passa (gli invii a chi non è raggiungibile vengono scartati in silenzio, quindi non rivelano se una persona è online). Allegati e chiamate richiedono entrambi online; il relay TURN vede gli IP di entrambi. Senza TURN, foto/video/chiamate con un semplice «Amico» non partono, salvo attivare il collegamento diretto (l'altro vede il tuo IP).
- **Il backend pubblicato non offre TURN**: le chiamate e gli allegati tra «Amici» usano il collegamento diretto (P2P) oppure un TURN configurato a parte. Su Cloudflare lo stato del server è in un'unica istanza del Durable Object: se viene riavviata, le sessioni si riconnettono da sole. La «zero-log» vale per il codice dell'applicazione (nessuna persistenza, osservabilità disattivata); l'infrastruttura Cloudflare vede comunque i metadati di rete.
- **Blocco degli screenshot solo negli installer nativi**: l'app nativa per Android (`FLAG_SECURE`) e gli installer desktop per Windows e macOS (`contentProtected` di Tauri) proteggono lo schermo da screenshot e registrazioni; da browser una PWA non può, restano la tenda di privacy e le foto «una sola volta», che sono una cortesia. Su Linux il blocco non è supportato.
- **Più dispositivi, un solo principale alla volta**: il dispositivo collegato riceve i dati e resta in attesa; i messaggi nuovi arrivano solo al principale e vengono copiati sugli altri **quando** ne prendi il ruolo con «Rendi principale» (servono entrambi online e la password del principale sul dispositivo che riceve; il vecchio principale diventa collegato in attesa). Non c'è uso simultaneo dello stesso account su più dispositivi e non c'è fusione di due copie divergenti: la copia del nuovo principale sostituisce quella precedente. «Rimuovi» avvisa il dispositivo collegato perché cancelli i propri dati **se è online**; se è offline, la rimozione diventa effettiva quando torna online con il principale raggiungibile (riceve l'avviso e cancella i dati) e fino ad allora i dati già presenti lì non si possono cancellare a distanza. Gli allegati già scaricati restano solo sul dispositivo che li ha scaricati: non fanno parte della copia trasferita, quindi sul nuovo principale vanno scaricati di nuovo dai contatti originali (se ancora disponibili). Il pairing richiede che il principale sia online; il codice vale 10 minuti e una volta sola. Se il principale non è disponibile, il dispositivo collegato non può entrare da solo.
- **Niente videochiamate**: solo chiamate vocali.
- **Port non ufficiale e non verificato** di Signal.
- **Chi pubblica l'app può servirne una alterata** (vale per ogni app web). La CSP dell'app vieta script inline, `eval` e script remoti.
- **Frontend Rust/WASM incompleto**: copre accesso e impostazioni, non ancora la messaggistica.

## Licenza

[AGPL-3.0-or-later](LICENSE).

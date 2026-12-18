# AnonymX — server di signaling (protocollo v2)

Server WebSocket che fa due cose sole: **autentica** un'identità (sfida firmata
Ed25519) e **inoltra buste opache** da un fingerprint a un altro. Non vede i
contenuti (sono cifrati end-to-end), non conosce le rubriche né le relazioni e
non conserva nulla: tiene tutto in RAM e non scrive su disco.

**Che cosa vede, però.** Mentre inoltra una busta, il server sa da quale
connessione autenticata arriva, a quale fingerprint va e di che tipo di account è
il mittente (standard o ospite: serve al filtro anti-ospite). Il «sealed sender»
toglie il mittente dalla busta consegnata al destinatario, non rende il server
cieco al traffico in tempo reale. Il codice non lo registra (vedi «Cosa significa
zero-log»), ma chi controlla il processo potrebbe osservarlo.

Licenza: AGPL-3.0-or-later.

## Avvio

```bash
npm install
npm test            # compila ed esegue i test (node:test)
npm run build
ANONYMX_AUDIENCE=wss://signal.tuodominio.example \
ANONYMX_TRUST_PROXY=true \
NODE_ENV=production npm start
```

Il server ascolta di default su `127.0.0.1:8443` **in chiaro**. In produzione va
messo dietro un reverse proxy che termina il TLS (vedi `../deploy/Caddyfile`; la
guida di installazione completa, con systemd e coturn, è `../deploy/README.md`).
Per provare tutto sul proprio computer: `node ../tools/local.mjs`.
Non c'è TLS in-process: documentarlo come se ci fosse sarebbe stato un errore
della v0.1, corretto qui.

## Protocollo (JSON su WebSocket)

Server → client: `HELLO{ver,challenge,serverTime,minVer}`, `AUTH_OK{sessionId,turn}`,
`AUTH_ERR{code}`, `DELIVER{payload}`, `RELAY_ERR{code,cid?}`, `PONG`, `BYE{reason}`.

Client → server: `AUTH{fp,pub,sig,kind,acceptsGuests,aud}`, `RELAY{to,payload,cid?}`, `PING`.

`cid` è un identificativo di correlazione facoltativo (1–24 caratteri base64url) scelto dal
client: il server lo restituisce identico in `RELAY_ERR`, senza interpretarlo né conservarlo,
per far sapere al client QUALE invio è fallito (rate limit o richiesta non autenticata). Il
server non comunica l'esito della consegna: la consegna si verifica con un ack applicativo
cifrato dal destinatario.

Il blob firmato in `AUTH` è, in questo ordine:

```
"ANONYMX-AUTH-v2" ‖ 0x00 ‖ kind(1=standard,2=guest) ‖ acceptsGuests(0/1)
  ‖ pubKey(32) ‖ challenge(32) ‖ u16be(len(aud)) ‖ aud
```

`aud` è l'**audience**: schema+host+porta del server a cui il client crede di
parlare, normalizzata (`normalizeAudience`). È dentro la firma: una firma prodotta
per il server A non vale sul server B. Un browser non può leggere il certificato
TLS, quindi il channel binding non è disponibile; l'audience protegge dal relay
fra server diversi, **non** da un intermediario che termina TLS al posto del
server giusto e inoltra allo stesso server (impatto limitato dalla cifratura E2E:
vede metadati, non contenuti).

`DELIVER` contiene solo `payload`. Il mittente non compare mai nel frame: sta
dentro la busta, cifrato per il destinatario (sealed sender, lato client).

**Gli invii non consegnabili non producono risposta.** Destinatario offline,
destinatario che rifiuta i guest, fingerprint mai visto e auto-instradamento
vengono scartati in silenzio, senza `RELAY_ERR` e senza alcuna differenza di
tempo osservabile: il relay non può essere usato come oracolo di presenza, e un
ospite non scopre se qualcuno ha attivato il filtro anti-ospite. Gli unici
`RELAY_ERR` rimasti (`RATE_LIMITED`, `NOT_AUTHENTICATED`) dipendono solo dal
comportamento del mittente. La consegna si verifica con l'ack applicativo cifrato:
il mittente onesto ritrasmette finché non lo riceve. Vedi
`../docs/ARCHITETTURA.md` §10.3.

## Configurazione (variabili d'ambiente)

| Variabile | Default | Note |
|---|---|---|
| `ANONYMX_PORT` | `8443` | |
| `ANONYMX_HOST` | `127.0.0.1` | bind su loopback di default |
| `ANONYMX_AUDIENCE` | — | **obbligatoria e `wss://` con `NODE_ENV=production`**; già normalizzata (`schema://host[:porta]`) |
| `ANONYMX_TRUST_PROXY` | `false` | `true` solo dietro proxy: usa l'**ultimo** hop di `X-Forwarded-For` come origine; altrimenti tutti i client condividono il rate limit del proxy |
| `ANONYMX_ALLOWED_ORIGINS` | vuota (tutti) | allowlist dell'header `Origin`, separata da virgole |
| `ANONYMX_MAX_FRAME_BYTES` | `98304` | oltre, il socket è chiuso (1009) |
| `ANONYMX_MAX_PAYLOAD_BYTES` | `65536` | oltre, `RELAY_ERR TOO_LARGE` |
| `ANONYMX_CHALLENGE_TTL_SEC` | `30` | anche timeout per chi non si autentica |
| `ANONYMX_HEARTBEAT_INTERVAL_SEC` / `_TIMEOUT_SEC` | `30` / `90` | |
| `ANONYMX_RELAY_BURST` / `_REFILL_PER_SEC` | `40` / `10` | token bucket per sessione |
| `ANONYMX_AUTH_BURST` / `_REFILL_PER_SEC` | `10` / `1` | token bucket per origine di rete, prima dell'autenticazione |
| `ANONYMX_AUTH_GLOBAL_BURST` / `_REFILL_PER_SEC` | `200` / `100` | token bucket GLOBALE sulle verifiche di `AUTH` (ciascuna costa una verifica Ed25519): vale per tutte le origini insieme |
| `ANONYMX_MAX_CONN_PER_ORIGIN` | `16` | oltre, chiusura 1013. L'origine è l'IP; per gli IPv6 il prefisso /64 |
| `ANONYMX_MAX_CONNECTIONS` | `20000` | tetto GLOBALE di connessioni (autenticate o no): protegge memoria e descrittori |
| `ANONYMX_MAX_PREAUTH_FRAMES` | `4` | frame ammessi prima di autenticarsi (AUTH, qualche PING); oltre, la connessione è chiusa |
| `ANONYMX_MAX_BUFFERED_BYTES` | `1048576` | byte in coda verso un client che non legge; oltre, la connessione è **troncata** (senza, la memoria crescerebbe senza limite). Almeno il doppio di `MAX_FRAME_BYTES` |
| `ANONYMX_LOG_LEVEL` | `info` | `error` · `warn` · `info` · `debug`, su stderr |
| `ANONYMX_TURN_SECRET` / `_TURN_URIS` / `_TURN_TTL_SEC` | — / — / `3600` | credenziali TURN effimere (schema REST, HMAC-SHA1), id opaco casuale |

## Cosa significa "zero-log" qui

* Il codice in `src/` non importa `fs` né usa `console` (analisi statica nei test).
* Il logger redige IP, fingerprint e blob base64 prima dell'output, e scrive solo
  su stderr.
* Nessuna scrittura su disco e nessun file nuovo in cwd o `/tmp` durante una
  sessione (verificato a runtime nei test).
* L'origine di rete è usata solo come chiave di rate limit, in forma di HMAC con
  sale casuale rigenerato a ogni avvio.

**Non garantito dal codice**: swap del sistema operativo, stderr rediretto su file
dall'operatore, access log del reverse proxy. Vedi `../deploy/` e
`../docs/ARCHITETTURA.md` §8.

## Struttura

```
src/protocol.ts   frame, validazione, normalizeAudience
src/crypto.ts     blob di auth, verifica Ed25519, credenziali TURN
src/server.ts     SignalingServer (handshake, relay, heartbeat, cap)
src/registry.ts   fingerprint → sessione, routing; invii non consegnabili scartati in silenzio
src/ratelimit.ts  token bucket per sessione, per origine e globale
src/origin.ts     origine di rete normalizzata (IPv6 ridotto al prefisso /64)
src/logger.ts     logger che redige
src/config.ts     configurazione da ambiente, con validazione
test/             test unitari e di integrazione contro il server reale (inclusi abusi/DoS e controllo delle configurazioni di deploy)
```

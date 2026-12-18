# AnonymX — server di segnalazione su Cloudflare Workers

Port del server di segnalazione (`../signaling-server`, Node.js + `ws`) su **Cloudflare Workers + Durable Objects**. Parla lo stesso protocollo v2 e applica le stesse regole di sicurezza; cambia solo il runtime.

**Deployment pubblico:** `wss://anonymx-signaling.robloxhunter70.workers.dev`
(accetta upgrade WebSocket solo dall'origine `https://yomamasded.github.io`).

## Com'è fatto

```
src/index.ts       Worker: filtra HTTP (426) e Origin (403), inoltra l'upgrade all'unica stanza
src/room.ts        SignalingRoomDO → SignalingRoom: ciclo di vita, AUTH Ed25519, relay, limiti
src/crypto-web.ts  primitive con Web Crypto: SHA-256, HMAC, Ed25519, credenziali TURN (HMAC-SHA1)
src/config.ts      configurazione da variabili ANONYMX_* (audience wss:// obbligatoria)
src/origin.ts      normalizzazione IPv4 / IPv6 → /64 per i limiti per origine
src/globals.d.ts   dichiarazione minima per il file condiviso logger.ts
scripts/smoke.mjs  prova end-to-end del protocollo contro un Worker locale o pubblicato
```

Da `../signaling-server/src` sono riusati **senza modifiche** `protocol.ts` (frame e validazione), `registry.ts` (registro sessioni), `ratelimit.ts` (token bucket) e `logger.ts` (redazione). Le due implementazioni condividono quindi le stesse regole e gli stessi vettori di test.

### Perché un Durable Object

Il registro delle sessioni deve essere unico: due client connessi allo stesso servizio devono trovarsi. Un Worker senza stato non può tenerlo in memoria, quindi tutto il traffico dell'upgrade viene inoltrato a **una sola istanza** (`idFromName('global')`) di `SignalingRoomDO`, che vive in una stanza a thread singolo — lo stesso modello di concorrenza del server Node, con la coda `enqueue` che serializza i messaggi.

Tutto lo stato (sessioni, challenge, limiti, sale HMAC) è **solo in memoria** del Durable Object: nessuna scrittura su storage, nessun dump, nessun log persistente (`[observability] enabled = false` in `wrangler.toml`; i log compaiono solo con `wrangler tail` e sono già redatti).

### Differenze rispetto al server Node

| Aspetto | Node (`../signaling-server`) | Workers (`signaling-worker`) |
|---|---|---|
| Trasporto WebSocket | `ws` su `node:http` | `WebSocketPair` dei Durable Objects |
| Crittografia | `node:crypto` (sincrono) | Web Crypto (asincrono, coda per connessione) |
| Indirizzo del client | `socket.remoteAddress` o ultimo hop di `X-Forwarded-For` con `ANONYMX_TRUST_PROXY` | header `CF-Connecting-IP` impostato da Cloudflare |
| Origini ammesse | `verifyClient` di `ws` → 403 | controllo nel Worker prima dell'upgrade → 403 |
| Tetto frame | `maxPayload` di `ws` | controllo sulla lunghezza in byte in `room.ts` |
| Client che non legge | taglio con `bufferedAmount > maxBufferedBytes` | non disponibile nella API WebSocket dei Worker: resta al runtime |
| TLS | terminato da un reverse proxy (Caddy) | terminato da Cloudflare; `wss://` sempre |
| TURN | `ANONYMX_TURN_SECRET` + `ANONYMX_TURN_URIS` | identico, ma serve un coturn tuo: il Worker non ne offre uno |
| Configurazione | variabili d'ambiente | `[vars]` in `wrangler.toml` e `wrangler secret put` |

Restano identici: sfida Ed25519 con dominio `ANONYMX-AUTH-v2`, controllo dell'audience prima della firma, verifica che il fingerprint derivi dalla chiave, `RELAY` opaco, consegna silenziosa (nessun oracolo di presenza), filtro anti-ospite, limiti per origine/sessione/globali, chiusura per inattività, redazione dei log.

## Sviluppo e deploy

```bash
npm install
npm run typecheck
npx wrangler dev          # runtime locale (workerd) su http://127.0.0.1:8787
npx wrangler deploy       # pubblica su Cloudflare (workers.dev)
```

`wrangler login` di default chiede molti permessi OAuth, alcuni dei quali Cloudflare rifiuta (`invalid_scope`). Funziona con quelli minimi:

```bash
npx wrangler login --scopes account:read user:read workers:write workers_scripts:write
```

### Verifica

```bash
# contro il Worker locale
npx wrangler dev &
node scripts/smoke.mjs --url ws://127.0.0.1:8787 \
  --origin https://yomamasded.github.io \
  --audience wss://anonymx-signaling.example.workers.dev

# contro il Worker pubblicato
node scripts/smoke.mjs \
  --url wss://anonymx-signaling.robloxhunter70.workers.dev \
  --origin https://yomamasded.github.io \
  --audience wss://anonymx-signaling.robloxhunter70.workers.dev
```

Lo smoke test usa `ws` (dipendenza di sviluppo) e verifica: 426 su HTTP semplice e su `GET /`, 403 con Origin non ammessa, `HELLO → AUTH → AUTH_OK`, `PING → PONG`, `RELAY → DELIVER`, destinatario inesistente scartato senza risposta, `BAD_AUDIENCE`, `BAD_SIGNATURE`, JSON non valido.

### Configurazione (`wrangler.toml`)

| Variabile | Default | Note |
|---|---|---|
| `ANONYMX_AUDIENCE` | — | **obbligatoria**, `wss://host[:porta]` senza percorso: l'URL pubblico del Worker |
| `ANONYMX_ALLOWED_ORIGINS` | — | elenco separato da virgole di Origin ammesse all'upgrade (es. `https://yomamasded.github.io`) |
| `ANONYMX_MAX_FRAME_BYTES` / `ANONYMX_MAX_PAYLOAD_BYTES` | 96 KiB / 64 KiB | tetti su frame e busta |
| `ANONYMX_CHALLENGE_TTL_SEC` / `HEARTBEAT_TIMEOUT_SEC` / `HEARTBEAT_INTERVAL_SEC` | 30 / 90 / 30 | autenticazione e inattività |
| `ANONYMX_RELAY_BURST` / `ANONYMX_RELAY_REFILL_PER_SEC` | 40 / 10 | token bucket per sessione |
| `ANONYMX_AUTH_BURST` / `ANONYMX_AUTH_REFILL_PER_SEC` | 10 / 1 | tentativi di AUTH per origine |
| `ANONYMX_MAX_CONN_PER_ORIGIN` / `ANONYMX_MAX_CONNECTIONS` | 16 / 20000 | tetti di connessioni |
| `ANONYMX_AUTH_GLOBAL_BURST` / `ANONYMX_AUTH_GLOBAL_REFILL_PER_SEC` | 200 / 100 | tetto globale sulle verifiche Ed25519 |
| `ANONYMX_MAX_PREAUTH_FRAMES` | 4 | frame ammessi prima dell'autenticazione |
| `ANONYMX_TURN_URIS` + `ANONYMX_TURN_SECRET` | assenti | TURN REST API verso un coturn esterno; il secret va messo con `npx wrangler secret put ANONYMX_TURN_SECRET` |
| `ANONYMX_LOG_LEVEL` | `info` | visibile solo con `wrangler tail` |

## Limiti noti

- **Una sola istanza**: tutte le connessioni passano da un unico Durable Object (in una regione Cloudflare). È il prezzo per avere un registro unico; per un uso tra amici basta e avanza, per migliaia di utenti simultanei servirebbero più stanze con routing per fingerprint.
- **Riavvio della stanza**: se il Durable Object viene riavviato (deploy, inattività, manutenzione) le sessioni cadono; il client si riconnette da solo con backoff.
- **Niente taglio dei client lenti** basato su `bufferedAmount`: su Workers non esiste; la memoria è comunque limitata dal runtime (128 MB per isolate).
- **Niente TURN integrato**: senza `ANONYMX_TURN_*` il campo `turn` di `AUTH_OK` è `null` e l'app usa il P2P diretto (o un TURN configurato dall'utente).
- **Zero-log**: il codice non scrive né persiste identificatori; l'infrastruttura Cloudflare può comunque vedere IP e metadati di connessione, come qualunque proxy TLS.

Licenza: AGPL-3.0-or-later.

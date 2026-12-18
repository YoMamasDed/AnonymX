# Mettere online AnonymX (self-hosting)

Due strade: **provarla sul tuo PC** (cinque minuti, nessun dominio) oppure **metterla online** con un tuo server, per usarla da più dispositivi e con altre persone. Per installare l'app pubblicata (<https://yomamasded.github.io/AnonymX/>) su Android, iPhone, Windows, Linux e macOS, vedi **«Installare l'app»** nel [README principale](../README.md#installare-lapp); i passaggi sono gli stessi anche per un indirizzo tuo (sezione 3).

Il server di segnalazione non vede mai il contenuto dei messaggi, ma chi lo gestisce è comunque un anello della catena di privacy: leggi «Cosa questa guida NON protegge» prima di invitare altre persone.

---

## 1. Provarla subito sul PC (Windows, macOS, Linux)

Serve [Node.js 22](https://nodejs.org) o più recente. Da una cartella con il progetto, **se contiene già le cartelle `dist`** (come nel pacchetto zip):

```
cd signaling-server
npm ci --omit=dev

cd ..
node tools/local.mjs
```

Se invece parti dai soli sorgenti, compila prima:

```
cd signaling-server
npm ci
npm run build

cd ../app
npm ci
npm run build

cd ..
node tools/local.mjs
```

Poi apri **http://localhost:8080** in Chrome o Edge. Dal menu del browser (o dall'icona nella barra degli indirizzi) scegli **«Installa AnonymX»**: l'app si apre in una finestra sua, con la sua icona.

Cosa c'è e cosa no, in questa modalità:

- Il server gira nello stesso processo, solo su questo computer (non è raggiungibile da altri dispositivi), senza TLS, senza disco e senza log. Chiudendo il programma (Ctrl+C) dimentica tutto.
- Per provare la chat tra due persone apri l'indirizzo in **due profili o browser diversi** (due schede dello stesso browser non bastano: un account standard si apre in una sola scheda alla volta).
- Non c'è il relay TURN: **foto, video e chiamate con un semplice «Amico» non partono** (l'app lo dice), a meno di attivare «Collegamento diretto senza relay» in Impostazioni → Privacy: in quel caso funzionano, ma l'altra persona vede il tuo indirizzo IP. Tra due «Amici Fidati» sullo stesso computer il collegamento diretto funziona. Per provare anche il TURN imposta `ANONYMX_TURN_SECRET` e `ANONYMX_TURN_URIS` nell'ambiente prima di avviare `tools/local.mjs`.
- Dal telefono Android `http://localhost` non è il tuo PC. Per usarla da Android serve la strada online (sezione 2).

Per cambiare porta: `node tools/local.mjs --port 9000`.

---

## 2. Metterla online

### Cosa serve

- Un server Linux (una piccola macchina virtuale basta) con **Node.js 22**, `systemd`, Caddy 2.8+ e coturn 4.6+.
- Un **nome di dominio** (qui `app.example.com`) che punta a quel server. L'app e il WebSocket stanno sullo stesso indirizzo; Caddy ottiene e rinnova da solo il certificato HTTPS.
- Le porte aperte nel firewall: **80/tcp** e **443/tcp** (Caddy), **3478/udp** (STUN/TURN), **5349/tcp** (TURN su TLS, facoltativa), **49160–49999/udp** (i relay del TURN). La porta del server di segnalazione (8443) resta chiusa: ascolta solo su loopback.

HTTPS non è facoltativo: senza, il browser non offre crittografia, installazione né microfono.

### Passo 1 — compilare

Sulla tua macchina di sviluppo (o sul server):

```
cd app && npm ci && npm run build          # genera app/dist
cd ../signaling-server && npm ci && npm run build
```

### Passo 2 — copiare sul server

```
# L'app (file statici):
sudo mkdir -p /srv/anonymx/app
sudo rsync -a --delete app/dist/ /srv/anonymx/app/

# Il server di segnalazione:
sudo mkdir -p /opt/anonymx/signaling-server
sudo rsync -a signaling-server/dist signaling-server/package.json signaling-server/package-lock.json /opt/anonymx/signaling-server/
cd /opt/anonymx/signaling-server && sudo npm ci --omit=dev
```

### Passo 3 — configurare il server di segnalazione

```
sudo mkdir -p /etc/anonymx
sudo install -m 0640 -o root -g root deploy/anonymx-signaling.env.example /etc/anonymx/signaling.env
sudo nano /etc/anonymx/signaling.env
```

Sostituisci `app.example.com` con il tuo dominio (audience e origine) e il segreto TURN con un valore casuale lungo (`openssl rand -base64 48`). **Lo stesso segreto va in `coturn.conf`.** Il server si rifiuta di partire con una configurazione incoerente: meglio che partire protetto a metà.

```
sudo install -m 0644 deploy/anonymx-signaling.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now anonymx-signaling
systemctl status anonymx-signaling
```

L'unità è chiusa a chiave: utente temporaneo senza privilegi, nessun disco in scrittura, rete solo su loopback, nessun core dump, nessuno swap, **nessun log** (`StandardError=null`).

**Se non parte**, il messaggio di errore non si vede (è proprio il punto del «nessun log»). Lancialo a mano per leggerlo:

```
cd /opt/anonymx/signaling-server
sudo sh -c 'set -a; . /etc/anonymx/signaling.env; set +a; node dist/src/index.js'
```

Un errore tipico è `Configurazione non valida: …` e dice cosa correggere.

### Passo 4 — Caddy (HTTPS e intestazioni di sicurezza)

```
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo sed -i 's/app.example.com/IL-TUO-DOMINIO/g' /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Il Caddyfile fa quattro cose che non vanno perse se lo adatti:

1. **Nessun log**, né di accesso né di esecuzione (`log { output discard }`, `admin off`). Anche gli errori di Caddy riportano l'IP del client.
2. Invia la **CSP** della pagina (con `frame-ancestors 'none'`, che in un `<meta>` non funziona) e una **CSP diversa e più stretta per `plugin-worker.js`**: niente rete, e `'wasm-unsafe-eval'` solo lì. Le due stringhe devono restare identiche a quelle di `app/csp.ts`: un test (`app/test/deploy.test.ts`) fallisce se divergono.
3. Fa passare `/ws` al server di segnalazione, che legge l'IP vero del client solo per i limiti di frequenza (`ANONYMX_TRUST_PROXY=true`); l'IP viene ridotto a un HMAC con sale casuale e non viene mai scritto.
4. Non mette in cache il service worker (`sw.js`) né `index.html`: se lo facessi, gli aggiornamenti non arriverebbero mai.

### Passo 5 — coturn (il relay per gli «Amici»)

Verso chi **non** è «Amico Fidato» l'app usa solo il relay, così l'altra parte non vede il tuo IP. Senza TURN, foto, video e chiamate con un semplice «Amico» non partono (salvo attivare «Collegamento diretto senza relay» in Impostazioni → Privacy, accettando che l'altra persona veda il proprio IP); i messaggi di testo funzionano comunque.

```
sudo apt install coturn
sudo cp deploy/coturn.conf /etc/turnserver.conf
sudo nano /etc/turnserver.conf          # realm, static-auth-secret (uguale a ANONYMX_TURN_SECRET), external-ip se sei dietro NAT
sudo systemctl enable --now coturn
```

Il file è già impostato per: credenziali a tempo (le emette il server di segnalazione; nessuna password da custodire), **nessun log** (`log-file=/dev/null`, `no-stdout-log`: in esecuzione coturn non crea file né scrive su `/var/log`), **divieto di raggiungere reti private e metadata del cloud** (senza, chiunque abbia credenziali potrebbe usare il relay per arrivare a servizi interni) e quote per allocazione.

Per **`turns:` (TURN su TLS, porta 5349)** servono certificato e chiave leggibili da coturn: decommenta `cert=` e `pkey=` nella configurazione. Se non vuoi gestire il certificato, togli l'indirizzo `turns:` da `ANONYMX_TURN_URIS` e la porta 5349 dal firewall: il TURN su UDP funziona lo stesso, ma dietro alcune reti aziendali o di hotel non passa.

### Passo 6 — controllare

```
# Il sito risponde con le intestazioni giuste?
curl -sI https://IL-TUO-DOMINIO/ | grep -iE 'content-security-policy|strict-transport|x-content-type|permissions-policy'
curl -sI https://IL-TUO-DOMINIO/plugin-worker.js | grep -i content-security-policy   # deve contenere connect-src 'none'
curl -sI https://IL-TUO-DOMINIO/sw.js | grep -i cache-control                          # deve essere no-cache

# Nessun log di accesso:
sudo journalctl -u caddy --since "10 minutes ago" | grep -ci "request\|remote_ip"      # atteso: 0
sudo ls /var/log/caddy /var/log/turn_* 2>&1                                             # atteso: nessun file

# Il server di segnalazione è su loopback e non dall'esterno:
ss -ltnp | grep 8443                                                                    # atteso: 127.0.0.1:8443
```

Poi apri `https://IL-TUO-DOMINIO` in un browser: se il sito risponde e la CSP è quella giusta, l'app è pronta per l'installazione (sezione 3).

### Aggiornare

Rifai `npm run build` in `app/` e `rsync` verso `/srv/anonymx/app`. Gli utenti ricevono un avviso «C'è una versione nuova» e l'app si aggiorna al riavvio. Per il server: copia `dist/`, poi `sudo systemctl restart anonymx-signaling` (le sessioni in corso cadono e i client si ricollegano da soli; i messaggi non consegnati restano in coda sui loro dispositivi).

---

## 3. Installare l'app sui dispositivi

AnonymX non passa da un app store: si apre l'indirizzo nel browser e si aggiunge come app. Con un server tuo, l'indirizzo è `https://IL-TUO-DOMINIO`; con il backend Cloudflare pubblico è <https://yomamasded.github.io/AnonymX/>. Dopo l'installazione l'app si apre in una finestra propria con la sua icona e l'interfaccia resta disponibile anche offline (per ricevere i messaggi serve la connessione).

| Sistema | Browser | Come installarla |
|---|---|---|
| **Android** | Chrome (anche Edge e Samsung Internet) | Apri l'indirizzo → menu **⋮** → **Installa app** → **Installa**. In alcune versioni la voce è **Aggiungi alla schermata Home**. |
| **iPhone / iPad** | Safari | Apri l'indirizzo → pulsante **Condividi** (il quadrato con la freccia) → **Aggiungi a Home** → **Aggiungi**. |
| **Windows** | Chrome o Edge | Chrome: icona di installazione nella barra degli indirizzi (un monitor con una freccia) → **Installa**; oppure menu **⋮** → **Installa AnonymX**. Edge: menu **⋯** → **App** → **Installa questo sito come app**. |
| **macOS** | Chrome, Edge o Safari | Chrome: icona di installazione nella barra degli indirizzi → **Installa**. Edge: **⋯** → **App** → **Installa questo sito come app**. Safari (macOS 14 Sonoma o successivo): **File** → **Aggiungi al Dock**. |
| **Linux** | Chrome, Chromium o Edge | Chrome e Chromium: icona di installazione nella barra degli indirizzi → **Installa**. Edge: **⋯** → **App** → **Installa questo sito come app**. |

Note:

- **Firefox** apre l'app in una normale scheda del browser ma non la installa come applicazione: per avere l'icona usa Chrome, Edge o Safari.
- Su **Android** e **iPhone/iPad** non ci sono notifiche push: l'app deve restare aperta per ricevere i messaggi.
- Su **iPhone/iPad** l'app aggiunta alla schermata Home ha un archivio separato da Safari; su **Android** l'archivio è legato al browser usato per installarla. Togliendo l'icona o cancellando i dati del sito si perdono account e chat su quel dispositivo.
- **Aggiornamenti**: all'apertura l'app avvisa con «C'è una versione nuova» e li applica al riavvio successivo.
- **Permessi**: microfono e allegati vengono chiesti solo quando servono, non all'installazione.

---

## Cosa questa guida NON protegge

Il server è fatto per sapere il meno possibile, ma «il meno possibile» non è «niente». Quello che resta, in chiaro, a chi gestisce l'infrastruttura:

- **Chi è connesso, quando e quanto traffico passa.** Il server di segnalazione vede gli identificativi (impronte di chiavi, non nomi) delle connessioni attive e la dimensione delle buste. Non riferisce però l'esito degli invii: quelli a un contatto non raggiungibile vengono scartati in silenzio, quindi chi conosce l'ID di una persona non può dedurne dall'invio se è online (il server stesso, però, lo vede).
- **Gli indirizzi IP**, per forza di cose, passano da chi ospita la macchina (il fornitore di hosting, la rete). Il server li usa solo per i limiti di frequenza e non li scrive; ma il fornitore o la rete davanti alla macchina possono registrarli per conto loro, e il progetto non può impedirlo.
- **Il relay TURN vede gli IP di entrambe le parti e quanto traffico passa** (non il contenuto: è cifrato da una parte all'altra). Chi lo gestisce è nella stessa posizione del fornitore di hosting.
- **Il proxy (Caddy) vede in chiaro il traffico di segnalazione**, cioè buste che non sa aprire: metadati sì, contenuto no. Va gestito con la stessa cura del server.
- **Il nome di dominio è pubblico** (registri DNS e *Certificate Transparency* dei certificati HTTPS). Non esiste un modo di avere un certificato valido senza che il dominio venga registrato.
- **Memoria, swap e snapshot.** Il server tiene le sessioni in RAM. Se il sistema usa swap su disco, o se il fornitore fa snapshot della macchina viva, quella memoria può finire altrove. L'unità systemd impedisce al *processo* di usare lo swap (`MemorySwapMax=0`) e vieta i core dump, ma non può controllare gli snapshot dell'host. Disattiva lo swap o cifralo.
- **I log che tu aggiungi.** Basta rimettere un `log` in Caddy, `StandardError=journal` nell'unità, o un `syslog` in coturn, e la promessa «zero log» non vale più. Se lo fai per diagnosticare un guasto, rimettilo com'era dopo.
- **I backup.** Non c'è niente di utile da salvare nel server (nessun database), tranne la configurazione, che contiene il segreto TURN.
- **Chi controlla il dominio o il server può servire un'app modificata.** Una PWA si fida dell'indirizzo da cui arriva: se un attaccante o un amministratore compromesso pubblica una versione alterata, gli utenti che la ricevono la eseguono. Chi vuole la massima garanzia deve gestire il proprio server e verificare ciò che pubblica.

Tutto questo, e le altre limitazioni dell'app, è spiegato anche dentro l'app, in **Impostazioni → Informazioni**, e in `docs/ARCHITETTURA.md`.

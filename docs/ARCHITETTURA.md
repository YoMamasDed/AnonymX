# AnonymX — Architettura (v0.3)

AnonymX è un messenger con cifratura end-to-end pensato per sapere il meno possibile di chi lo usa. Questo documento descrive **come è fatto** il codice di questa versione e dice chiaramente dove la protezione finisce. Dove una frase sembra più ottimista del codice, vale il codice.

Indice: 1 Obiettivi · 2 Visione d'insieme · 3 Rete e identità · 4 Cifratura dei messaggi · 5 Account e archivio locale · 6 Contatti, richieste, livelli · 7 Allegati e chiamate · 8 Zero-log · 9 Plugin · 10 Minacce e limiti · 11 Interfaccia di privacy · 12 PWA e deploy · 13 Scelte di progetto · 14 Verifica e test · 15 Elenco dei limiti noti

---

## 1. Obiettivi e non-obiettivi

**Obiettivi.** I messaggi si leggono solo sui due dispositivi. Il server non li può leggere, non li conserva e non tiene un registro di chi è connesso. Un account non richiede numero di telefono né email. Chi riceve decide che cosa un contatto può inviargli, e quella decisione è applicata dal ricevente (un client modificato non la aggira). Le chiavi nascono e restano sul dispositivo.

**Non-obiettivi.** Non nascondere ai gestori dell'infrastruttura *che* un indirizzo IP si collega (vedi §10.3 e `deploy/README.md`). Non sostituire un audit: la libreria di cifratura è un port non ufficiale e non verificato (§4). Non funzionare con tutti i dispositivi spenti: non ci sono notifiche push né archivio sul server (§15). Non proteggere da chi ha già il controllo del dispositivo sbloccato.

---

## 2. Visione d'insieme

```
  Dispositivo A (PWA)                                              Dispositivo B (PWA)
 ┌───────────────────────────┐                                   ┌───────────────────────────┐
 │ Interfaccia (Preact)       │                                   │ Interfaccia (Preact)       │
 │ Motore (Messenger)         │                                   │ Motore (Messenger)         │
 │  ├ Double Ratchet (port)   │                                   │  ├ Double Ratchet (port)   │
 │  ├ busta sigillata AES-GCM │                                   │  ├ busta sigillata AES-GCM │
 │  ├ archivio cifrato (IDB)  │                                   │  ├ archivio cifrato (IDB)  │
 │  └ plugin (Worker + WASM)  │                                   │  └ plugin (Worker + WASM)  │
 └──────┬──────────────┬──────┘                                   └──────┬──────────────┬──────┘
        │ WebSocket    │ WebRTC (dati / voce)                            │              │
        │ (buste)      └─────────────────────────────────────────────────┘              │
        ▼                       diretto, oppure via relay TURN                          ▼
 ┌─────────────────────────────────────────────────────────────────────────────────────────────┐
 │ Caddy (TLS, intestazioni)  →  server di segnalazione Node.js (solo RAM)    coturn (TURN/STUN) │
 └─────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **App** (`app/`): PWA installabile (Android e PC), TypeScript strict, Preact. Contiene motore, cifratura, archivio, interfaccia, plugin.
- **Server di segnalazione** (`signaling-server/`): Node.js, WebSocket, solo RAM. Autentica un'identità con una sfida firmata e inoltra buste opache da un'impronta a un'altra. Non c'è database né file.
- **coturn** (`deploy/coturn.conf`): STUN/TURN, con credenziali a tempo emesse dal server di segnalazione.
- **Caddy** (`deploy/Caddyfile`): HTTPS, intestazioni di sicurezza, nessun log.

Allegati e chiamate non passano dal server di segnalazione: vanno da dispositivo a dispositivo (WebRTC). Il server serve solo a far incontrare i due dispositivi e a consegnare i messaggi di testo e di controllo.

---

## 3. Rete e identità

### 3.1 Identità e ID utente

Ogni account ha un'**identità di rete Ed25519**. L'**impronta** (*fingerprint*) è `base64url(SHA-256(chiave pubblica))`, 43 caratteri: è l'indirizzo che il server conosce. L'**ID utente** che si condivide (testo, con controllo d'errore) contiene la chiave pubblica intera: chi lo riceve può quindi cifrare per te senza altri scambi.

L'identità di rete è distinta dalla chiave d'identità del protocollo Signal (Curve25519). Le due sono legate da una firma scambiata nelle richieste di contatto (§6). Il **numero di sicurezza** (60 cifre, 12 gruppi da 5) è un hash simmetrico delle due chiavi di rete: due persone che lo confrontano a voce o di persona escludono un intermediario sulla richiesta iniziale.

**Link d'invito e QR.** L'ID utente si condivide anche come link `https://<origine><percorso>#/add/<ID con i trattini>` o come codice QR che contiene lo stesso link (`core/invite.ts`, `core/qr.ts`, `ui/qr.tsx`). Il frammento (`#/add/…`) non viene mai inviato al server; la rotta accetta l'ID con o senza trattini e anche il vecchio formato `#add=<ID>`. Il QR viene generato in locale nel browser (dipendenza `qrcode-generator`, nessuna richiesta di rete) e disegnato come SVG con bordo bianco. La lettura dalla fotocamera usa `BarcodeDetector` con `getUserMedia`: dove il browser non li offre, l'app lo dice e resta il campo manuale (ID o link incollato).

### 3.2 Percorsi di rete e politica ICE per livello

Le chiamate e gli allegati usano WebRTC. Un collegamento diretto rivela il proprio indirizzo IP all'altra parte; passando dal relay TURN, l'altra parte vede solo l'IP del relay. La regola è applicata **da ciascun lato** in base al livello del contatto (`levelIGive`, uguale a `levelTheyGive` dopo ogni cambio: §6):

| Livello del contatto | Politica ICE | Conseguenza |
|---|---|---|
| Sconosciuto | — | solo testo: nessun collegamento WebRTC |
| Amico | `relay` | l'altro non vede il mio IP; serve un TURN |
| Amico Fidato | `all` | collegamento diretto; ognuno vede l'IP dell'altro |

Di default (`Settings.useTurnRelay: false`) allegati e chiamate usano sempre il collegamento diretto da dispositivo a dispositivo (`policy: 'all'`, `servers: []`), senza passare da server relay TURN. Chi vuole nascondere il proprio IP agli Amici può attivare l'interruttore «Nascondi il tuo IP con un relay» in Impostazioni → Privacy (`Settings.useTurnRelay: true`): in quel caso verso chi non è Amico Fidato si applica `policy: 'relay'` e, se il server non offre un relay TURN, `Messenger.iceConfig` lo dice chiaramente invece di ripiegare in silenzio. Il server di segnalazione emette credenziali TURN a qualunque identità autenticata, anche agli ospiti.

Il relay vede indirizzi IP e quantità di traffico di entrambi, non il contenuto (DTLS e SRTP sono cifrati da una parte all'altra).

### 3.3 La busta sigillata (*sealed sender*)

Ogni cosa che passa dal server è una **busta**:

```
payload = ver(1) ‖ ephPub(32) ‖ nonce(12) ‖ AES-256-GCM( pad256( tipo ‖ chiaveMittente(32) ‖ corpo ) )
chiave  = HKDF-SHA256( X25519(ephSecret, destinatarioMontgomery), salt = ephPub ‖ destPub )
```

La chiave del destinatario è la sua chiave Ed25519 convertita in Montgomery. Il contenuto è riempito a multipli di 256 byte, così la lunghezza osservabile non rivela quella del messaggio al byte. Il mittente sta **dentro** la busta, cifrato per il destinatario; nel frame `DELIVER` c'è solo il `payload`.

Che cosa questo garantisce e che cosa no:

- Il frame consegnato al destinatario non contiene il mittente, e ciò che il server inoltra non porta con sé un'identità in chiaro.
- **Non** rende il server cieco al traffico in tempo reale. Per accettare un `RELAY` il server deve aver autenticato la connessione che lo invia: mentre inoltra, sa da quale sessione arriva la busta, a quale impronta va e di che tipo di account è il mittente (standard o ospite; serve per il filtro anti-ospite). Non lo scrive da nessuna parte (§8), ma *potrebbe* osservarlo chi controlla il processo.
- Non autentica il mittente: chiunque conosca la tua chiave pubblica può costruire una busta con scritto dentro un mittente qualunque. L'autenticità viene dal contenuto interno: la firma Ed25519 di una richiesta, oppure il MAC del Double Ratchet. Una busta il cui interno non si autentica è scartata.

### 3.4 Autenticazione e *audience binding*

All'apertura il server manda una sfida casuale (`HELLO`). Il client risponde con `AUTH`: la sua chiave pubblica e la firma Ed25519 di questo blob:

```
"ANONYMX-AUTH-v2" ‖ 0x00 ‖ kind(1=standard,2=guest) ‖ acceptsGuests(0/1)
  ‖ pubKey(32) ‖ challenge(32) ‖ u16be(len(aud)) ‖ aud
```

`aud` è l'**audience**: schema, host e porta del server con cui il client crede di parlare, normalizzati (`wss://app.example.com`). È dentro la firma, quindi **una firma prodotta per il server A non vale sul server B**: un server ostile non può riusare ciò che riceve per impersonare l'utente altrove. In produzione il server richiede `ANONYMX_AUDIENCE` e accetta solo `wss://`.

Un browser non può leggere il certificato TLS del server a cui si collega, quindi il *channel binding* non è disponibile. L'audience protegge dal rilancio tra server diversi; **non** protegge da chi termina TLS al posto del server giusto e inoltra allo stesso server (un intermediario del genere vedrebbe i metadati ma, grazie alla cifratura end-to-end, non i contenuti).

### 3.5 Il protocollo di segnalazione

Server → client: `HELLO{ver,challenge,serverTime,minVer}`, `AUTH_OK{sessionId,turn}`, `AUTH_ERR{code}`, `DELIVER{payload}`, `RELAY_ERR{code,cid?}`, `PONG`, `BYE{reason}`, e le credenziali TURN rinnovate. Client → server: `AUTH`, `RELAY{to,payload,cid?}`, `PING`, richiesta di credenziali TURN nuove.

`cid` è un identificativo di correlazione scelto dal client (1–24 caratteri): il server lo restituisce identico in un `RELAY_ERR`, senza interpretarlo, per far sapere al client *quale* invio è fallito. Il server **non conferma** gli invii riusciti: la consegna si verifica con un conferma applicativa (`ack`) cifrata dal destinatario. Limiti: frame 96 KiB, payload 64 KiB.

---

## 4. Cifratura dei messaggi

Per ogni chat c'è una sessione **Signal**: X3DH per l'avvio e **Double Ratchet** per ogni messaggio (chiavi nuove a ogni messaggio, *forward secrecy* e recupero dopo una compromissione). La libreria cifra con AES-256-CBC e HMAC-SHA-256; sopra, la busta sigillata aggiunge un secondo strato AES-256-GCM.

**Importante: la libreria è un port TypeScript non ufficiale e non sottoposto ad audit** (`@privacyresearch/libsignal-protocol-typescript`), non la libreria ufficiale libsignal. È stata scelta perché libsignal ufficiale richiederebbe, da una PWA, un lavoro di compilazione e di *binding* molto più grande; non offre le stesse garanzie della libreria ufficiale. Il modulo `core/signal.ts` è l'unico punto che la tocca, così da poterla sostituire. Va bene per sperimentare; non è adatta a proteggere chi rischia molto.

Due decisioni di progetto in `core/signal.ts`:

1. **Transazionalità.** Ogni operazione Signal gira dentro una transazione che conferma *insieme* lo stato del ratchet e le scritture dell'app (messaggio, coda, contatto) in un unico `batch` atomico. Se l'app si chiudesse tra la decifratura e il salvataggio, nulla cambia, nemmeno il ratchet: niente chiavi di messaggio consumate e messaggio perso.
2. **Fiducia esplicita.** Le chiavi d'identità Signal dei contatti non si accettano mai «al primo contatto» dentro la libreria: sono registrate prima, a partire da una firma Ed25519 già verificata, e una chiave diversa è rifiutata. Una chiave cambiata non viene accettata in silenzio.

Formato sul filo, sopra la busta: `tipo(1) ‖ chiaveEd25519Mittente(32) ‖ corpo`, con tre tipi: `REQ` (richiesta di contatto, **firmata** perché precede la sessione), `SIG` (messaggio del ratchet; `mid` fuori dal ciphertext per riconoscere i duplicati e rinviare l'`ack`), `ACC` (accettazione: contiene la chiave Signal di chi accetta firmata insieme all'hash del primo ciphertext). Le firme coprono valori tipizzati in forma binaria canonica, non testo JSON.

---

## 5. Account e archivio locale

### 5.1 Account standard

Nome utente, password, nome visibile. Niente telefono né email. Il nome utente serve solo a trovare l'archivio sul dispositivo; non esiste su nessun server.

Tutto ciò che l'app ricorda sta in un database IndexedDB per account, con ogni riga cifrata AES-256-GCM:

```
password ──Argon2id(sale, 64 MiB, 3 passate)──▶ KEK ──AES-GCM──▶ DEK (casuale, 256 bit)
DEK ──HKDF "rows"──▶ chiave AES-GCM delle righe      DEK ──HKDF "ids"──▶ chiave HMAC degli identificativi opachi
```

In chiaro restano solo: il nome del database (un hash del nome utente), l'intestazione (parametri Argon2, sale, DEK avvolta), la **policy di auto-distruzione** (giorni e ultimo accesso, perché deve essere leggibile senza password) e il numero e la dimensione delle righe per tabella (etichette opache).

**Non esiste recupero della password.** Senza, la DEK non si ricostruisce e i dati sono persi. Un nome utente inesistente e una password sbagliata danno lo stesso errore. La password ha un minimo di 10 caratteri e alcuni controlli banali.

Limiti dichiarati dall'archivio: cancellare da IndexedDB non garantisce la sovrascrittura fisica (il browser può lasciare residui); chi può scrivere sul disco può riportare una riga a una versione precedente (*rollback*: nel browser non c'è un contatore monotono affidabile); le chiavi nel processo sono `CryptoKey` non esportabili, che il codice non può azzerare esplicitamente. La difesa reale è la password.

**Un solo apritore per account.** Due schede con lo stesso archivio avrebbero ciascuna il proprio stato del ratchet e si farebbero perdere la sincronia. L'archivio si apre con un *Web Lock* (`anonymx-vault:<db>`), preso solo dopo che la password è risultata corretta (così un intruso non scopre che l'account è aperto): la seconda apertura riceve `VaultBusyError` e una frase chiara. Dove il browser non offre i Web Locks, la protezione non c'è.

**«Ricordami su questo dispositivo».** È una spunta facoltativa (spenta di default, presente sia in «Accedi» sia in «Crea account»): salvando l'accesso, l'app ritrova le credenziali in un database IndexedDB a parte (`anonymx.remember.v1`, `core/remember.ts`) e all'avvio, dopo lingua e avvertenza, riapre l'archivio da sola senza chiedere la password. Le credenziali sono cifrate con AES-256-GCM (vettore casuale di 12 byte, `additionalData` fisso `ANONYMX-REMEMBER-v1`) e la chiave è una `CryptoKey` AES-GCM **non estraibile** conservata nello stesso database: nel database non c'è nulla in chiaro, ma chi può eseguire codice nella pagina può usare la chiave per decifrare. Non è quindi una protezione contro chi controlla il dispositivo sbloccato: è un modo per non digitare la password a ogni avvio. Per questo:

- un accesso esplicito («Esci») o la cancellazione dell'account dimenticano il dispositivo e cancellano il database;
- il cambio password aggiorna le credenziali ricordate;
- il **blocco automatico** per inattività non cancella il ricordo ma alza un contrassegno (`ax.remember.locked`): al ricaricamento l'accesso automatico viene saltato e serve la password, finché non si accede di nuovo a mano;
- se la decifratura non riesce (dati manomessi, password cambiata altrove) o l'archivio rifiuta le credenziali, il ricordo viene eliminato e si torna al modulo di accesso.

Il ricordo vale solo per gli account standard (gli ospiti non hanno password) e solo nel browser in cui è stato attivato: non si sincronizza tra dispositivi.

### 5.2 Account ospite

Un ospite non ha password né archivio: ha un **token di 75 caratteri** alfanumerici (circa 446 bit). Dal token si derivano, in modo deterministico, le due identità (rete Ed25519 e Signal Curve25519) e il nome. Rientrando con lo stesso token si riappare con la stessa impronta; senza token non c'è recupero. Lo stato vive solo in RAM.

Gli ospiti sono **solo testo**, in entrambe le direzioni, qualunque sia il livello, e non possono usare i plugin. Il nome, `AggettivoAnimale0000`, è derivato dall'impronta e **non personalizzabile**: chi riceve una richiesta lo ricalcola, quindi un ospite non può spacciarsi per un altro nome. Con circa 25 bit di spazio per i nomi, chi voglia un nome «sosia» di un altro può cercarlo a forza: confronta il numero di sicurezza prima di fidarti.

### 5.3 Autodistruzione, blocco, cancellazione

- **Inattività** (15, 30 o 90 giorni, o mai): `core/expiry.ts` legge solo la policy in chiaro e, se il tempo è scaduto, cancella il database. Scatta quando l'app (o il service worker, dove il browser lo consente) viene eseguita dopo la scadenza, **non allo scadere esatto**: un'app web non è un demone, e chi ha il dispositivo e non apre mai l'app non fa scattare nulla.
- **Blocco automatico** dopo N minuti in secondo piano: l'account standard si chiude e serve di nuovo la password (anche se il dispositivo è ricordato: §5.1).
- **Cancellazione reciproca della chat**: una richiesta `wipe` con `req`/`ack`/`nack`. Si cancella per entrambi solo se l'altra parte conferma; se entrambi la chiedono, vale come consenso. Dopo la cancellazione si ruotano le chiavi dell'archivio. Non c'è modo di costringere l'altro a cancellare: un client modificato può rifiutare.

---

## 6. Contatti, richieste, livelli

**Richiesta «cieca».** Per entrare in contatto si invia una richiesta che contiene solo nome, un breve testo (200 caratteri) e il materiale per la sessione cifrata, tutto firmato. Foto profilo, banner e cornice **non** viaggiano: arrivano, se i livelli lo consentono, solo dopo l'accettazione. Il destinatario può ignorarla senza che il mittente lo sappia. La richiesta si lega al destinatario (la firma include la sua impronta) e scade dopo 30 giorni.

**Invitare e verificare con link o QR.** In «Aggiungi un contatto» il proprio invito (link e QR) si copia o si condivide con il foglio di condivisione del sistema, dove c'è; chi apre il link, anche da non connesso, dopo l'accesso arriva alla richiesta di contatto con l'ID già compilato. Lo stesso QR funge da verifica: nella scheda del contatto la scansione del codice dell'altra persona estrae l'ID, lo risolve nella chiave pubblica e lo confronta con l'impronta del contatto; solo se coincide (e dopo conferma) il contatto viene segnato come verificato. Un codice di un'altra persona viene rifiutato. Il numero di sicurezza essendo un hash simmetrico non può stare da solo in un QR, quindi il QR porta il link d'invito. La verifica via QR dimostra che il codice mostrato appartiene alla chiave con cui si sta chattando; il confronto a voce del numero resta disponibile.

**Foto profilo, banner, cornici.** Ogni profilo ha una foto profilo (quadrata), un banner (3:1) e una cornice scelta tra 50 statiche e 50 animate (`ui/frames.ts`, SVG con animazioni SMIL senza id interni, così più avatar convivono nella stessa pagina). Le immagini ferme (JPEG, PNG, WebP) stanno entro 30 KB e viaggiano nel messaggio `img`; le GIF animate stanno entro 300 KB e vengono ricavate nel browser da un video dell'utente: l'editor permette di ritagliare l'area e scegliere un intervallo fino a 3 secondi, poi il codificatore `core/gif.ts` (senza dipendenze) riduce risoluzione, fotogrammi e colori finché il file entra nel tetto. Le GIF fino a 26 KiB viaggiano in un solo messaggio `img`, quelle più grandi a blocchi (`part`/`parts`, al massimo 12) riassemblati per contatto e slot solo se revisione, tipo e magic bytes coincidono; un blocco mancante o manomesso lascia l'immagine precedente. La cornice è un messaggio `frame` separato da `prof` (`id` vuoto = nessuna cornice), viene accettata solo tra Amici reciproci e viene scartata insieme a foto e banner quando la fiducia scende. L'esportazione GIF elimina i metadati del video sorgente, che non lascia il dispositivo.

**Livelli di relazione.** Il livello è **unico e reciproco** per contatto: dopo ogni cambio `levelIGive` e `levelTheyGive` coincidono, e vale per entrambi.

| Livello | Che cosa possono scambiarsi i due contatti |
|---|---|
| Sconosciuto | testo |
| Amico | + foto, note vocali e brevi video (compressi/limitati), foto profilo, banner, cornici, chiamate vocali |
| Amico Fidato | + file e documenti non compressi (fino a 64 MiB) |

- **Salire di livello richiede il consenso dell'altro.** `setLevel` verso un livello più alto invia `lvlreq` e segna `pendingLevel = { level, initiator: 'me' }`; nulla cambia finché l'altro non risponde `lvlres accept: true` (`respondLevel`), momento in cui il livello viene impostato per entrambi (e partono foto profilo, banner e cornici se ora permessi). Un rifiuto (`accept: false`) lascia tutto com'era e avvisa chi aveva chiesto; la richiesta si può annullare (`cancelLevelRequest`), una sola richiesta per volta può restare in attesa e `pendingLevel` sopravvive al riavvio (la consegna la garantisce la coda dei messaggi con le sue ritrasmissioni). Se arrivano richieste incrociate, quella che trova una mia richiesta già in attesa viene declinata.
- **Scendere di livello è immediato e unilaterale.** `setLevel` verso un livello più basso o uguale invia `lvl` e abbassa il livello per entrambi (`dropOwnLevel`): azzera ogni richiesta in attesa (rispondendo `accept: false`), scarta foto profilo, banner e cornici non più permessi, interrompe allegati e chiamate in corso. Anche `setVerified(false)` su un contatto «Amico Fidato» fa scendere subito ad «Amico». Alla ricezione di un `lvl` più basso di una richiesta in attesa, la richiesta viene annullata.
- **Amico Fidato** richiede che chi propone il livello abbia confrontato il numero di sicurezza (`verified`); chi riceve la richiesta dà il consenso esplicito con «Accetta» (o «Rifiuta»). Togliendo la verifica, il livello scende ad Amico.
- I contatti creati prima di questo modello possono avere ancora `levelIGive ≠ levelTheyGive` finché non cambiano livello; al primo cambio si allineano.

L'**applicazione è in ricezione**: ciò che non è permesso viene scartato dal destinatario, qualunque cosa faccia il mittente (`domain/permissions.ts`), e un `lvl` o `lvlres` che non rispetta i prerequisiti viene ignorato o declinato. L'interfaccia usa il livello corrente solo per non offrire azioni destinate a fallire; la richiesta in arrivo compare come avviso nella scheda del contatto, come banner in chat e come anteprima nell'elenco chat, con i pulsanti Accetta/Rifiuta (per chi riceve) o Annulla richiesta (per chi l'ha inviata).

**Filtro anti-ospite.** Un interruttore comunica al server, nell'`AUTH`, che non si vogliono messaggi dagli ospiti; il server non li inoltra, con lo stesso silenzio di un destinatario offline (§10.3). Il filtro è **cooperativo**: il tuo client scarta comunque le richieste degli ospiti, ma non può obbligare un server ostile a farlo.

**Blocco e rubrica.** Un contatto bloccato non può riscrivere; la rubrica ha tetti (100 richieste in arrivo, 20 in uscita). Se la casella è piena arriva un solo avviso, e «Ignora tutte» svuota le richieste in arrivo.

---

## 7. Allegati e chiamate

Il mittente annuncia un allegato con un messaggio `media` nella chat cifrata (con dimensione e SHA-256). Il contenuto viaggia a parte, su un **canale dati WebRTC** che *il destinatario* apre: chi riceve decide quando spendere banda e disco, e il mittente non spinge mai nulla a chi non l'ha voluto. A fine corsa il destinatario verifica dimensione e hash.

Le impronte DTLS della connessione stanno nell'SDP, che viaggia **dentro la chat cifrata**: un intruso non può inserirsi nel collegamento senza rompere prima la cifratura della chat. Il destinatario controlla l'SDP (lunghezza, forma, nessuna sezione media inattesa) prima di usarlo; il mittente controlla che l'allegato esista, sia suo e che il livello lo consenta.

Tetti: immagini 8 MiB (ricodificate e **ripulite dai metadati**), note vocali 4 MiB / circa 2 minuti, video 32 MiB, file 64 MiB. I video e i file **non** sono ripuliti dai metadati: un video può contenere posizione GPS e modello del dispositivo. Foto e note vocali piccole degli Amici si scaricano da sole, a meno che l'utente non lo disattivi. Le code dei fotogrammi hanno un tetto di byte: un'altra parte che manda più dati del previsto fa fallire il trasferimento.

Le **chiamate** sono solo vocali (DTLS-SRTP), una alla volta, richiedono almeno il livello Amico. L'IP di chi risponde non lascia il suo dispositivo finché non accetta; il microfono si chiede solo in quel momento. Non c'è video: un SDP con altre sezioni media è scartato.

Limiti: servono entrambi i dispositivi online con l'app aperta; un trasferimento interrotto riparte da capo; sul telefono il sistema può spegnere il microfono se l'app va in secondo piano.

### 7.1 Codice, archivi e anteprime

Il codice condiviso in chat passa dal **terminale chiuso**: un tokenizer proprio (`code-highlight.ts` + `code-languages.ts`, nessuna dipendenza esterna) assegna classi CSS a parole chiave, tipi, stringhe, commenti, numeri, metadati e funzioni per una trentina di linguaggi; oltre 160 000 caratteri il testo resta semplice. Si può eseguire codice solo dentro la sandbox chiusa già descritta (iframe `sandbox` senza `allow-same-origin`, CSP con `connect-src 'none'`): JavaScript, la shell virtuale e, dal 2026, anche TypeScript, C++, Python e JSON. Python viene interpretato con Skulpt (`py/skulpt.min.js` e `py/skulpt-stdlib.js`, pubblicati in `dist/py/` dallo stesso plugin di build e tenuti fuori dal precache, in cache runtime); `input()` sospende l'esecuzione e chiede il valore nel riquadro di output, come `cin`/`getline` per il C++. TypeScript viene compilato nel browser con il compilatore ufficiale (`typescript.js` e le librerie `lib.*.d.ts` pubblicate in `dist/ts/` da un plugin di `vite.config.ts`, caricate con `<script>` solo quando serve e tenute fuori dal precache del service worker, in una cache runtime a parte); gli errori di tipo sono mostrati come `file:riga:colonna TSxxxx messaggio` e il JavaScript prodotto gira con `require` bloccato. JSON viene controllato con `JSON.parse` e riproposto formattato.

Dal 2026 sono eseguibili tutte le 31 lingue della finestra «Condividi codice» tranne il testo semplice. Oltre ai motori principali (JavaScript, shell virtuale, TypeScript, C++, Python, JSON) intervengono due pacchetti: `dist/sandbox-langs.js` (bundle esbuild, IIFE `window.__ANONYMX_SANDBOX_LANGS__`, sorgenti in `src/sandbox-langs/`) e `dist/lua/fengari-web.js` (interprete Lua Fengari, caricato con `<script>` solo quando si esegue Lua, come TypeScript e Skulpt; è nella cache runtime `ax-ts-*` del service worker e fuori dal precache). `sandbox-langs` contiene 11 dialetti compilati (Rust, C, Java, C#, Go, Kotlin, Swift, Dart, Scala, Zig, PHP), tradotti in JavaScript e fatti girare nello stesso contesto isolato di `terminal-sandbox.js`, e 13 runner (Lua, Markdown, CSS, HTML, YAML, TOML, SQL, Assembly, Ruby, R, Perl, Elixir, Haskell); l'input sincrono arriva dallo `stdin` già raccolto, gli interpreti possono sospendersi con `io.input` come Python. `sandbox.ts` decide etichette e intestazioni (`Compila ed esegui`, `Valida JSON`, `Esegui`; `YAML/TOML valido`, `Errore di sintassi`, `Errore in esecuzione`) e `terminal-sandbox.js` inoltra le lingue extra al bundle. La sandbox resta nel browser del dispositivo: nessun servizio esterno, nessuna rete. Poiché l'iframe ha origine opaca, in `deploy/Caddyfile` (e nel gateway di sviluppo) gli script della sandbox e i compilatori hanno `Cross-Origin-Resource-Policy: cross-origin`, altrimenti verrebbero bloccati dal `same-origin` generale. Dalla stessa finestra il testo può partire come **file di codice** allegato (`type: 'file'`, stesso percorso P2P degli altri file, quindi richiede il livello Amico Fidato); nessun nuovo campo nel protocollo `media`.

Chi riceve un file di codice o un `.zip` lo apre in un visualizzatore a schermo intero (`CodeViewer.tsx`), di sola lettura, con numeri di riga, copia, salvataggio e pulsante «Esegui» per i soli linguaggi eseguibili. I `.zip` vengono scompattati **in memoria** (`ui/zip.ts`): il lettore gestisce metodi 0 e 8 (`DecompressionStream('deflate-raw')`), rifiuta percorsi assoluti o con `..`, ignora `__MACOSX/` e `.DS_Store`, rifiuta gli archivi ZIP64 e applica tetti propri (500 voci, 24 MB totali, 2 MB per voce, 40 MB per archivio) prima di mostrare l'albero dei file. I file troppo grandi o binari non vengono aperti nel visualizzatore.

Nelle bolle degli allegati (`ChatMedia.tsx`) immagini e video hanno un'anteprima inline (l'immagine si apre nell'ingranditore, il video parte con un tocco su «Riproduci»), mentre un file video può mostrare la stessa anteprima sopra la scheda del file. Le anteprime usano l'URL temporaneo del blob già scaricato dal destinatario: non cambiano il momento in cui un allegato viene scaricato.

---

## 8. Zero-log

**Che cosa garantisce il codice del server di segnalazione.**

- `src/` non importa `fs` e non usa `console` (analisi statica nei test).
- Il logger scrive solo su stderr e **redige** indirizzi IP, impronte e blocchi base64 prima dell'output.
- Nessuna scrittura su disco né file nuovi in `cwd` o `/tmp` durante una sessione (verificato a runtime nei test).
- L'origine di rete serve solo come chiave dei limiti di frequenza, ridotta a un HMAC con sale casuale rigenerato a ogni avvio (per gli IPv6, sul prefisso /64). Non viene mai scritta.
- Tutto lo stato (sessioni, registro delle impronte, contatori) è in RAM e sparisce al riavvio.

**Che cosa NON garantisce il codice.**

- Lo **swap** del sistema operativo e gli **snapshot** della macchina da parte del fornitore.
- Lo **stderr** rediretto su file dall'operatore, o `StandardError=journal` nell'unità systemd.
- I **log di accesso del reverse proxy** (nel `Caddyfile` forniti sono spenti; se li riaccendi, contengono gli IP) e quelli di coturn (spenti nella configurazione fornita; verificato che in esecuzione non crea file né scrive in `/var/log`).
- Il **fornitore di hosting e la rete davanti alla macchina**, che vedono gli IP per conto loro.
- Chi **controlla il processo** può osservare in tempo reale quello che il server vede (§3.3): «zero-log» è una proprietà del software come distribuito, non una prova crittografica che nessuno possa registrare.

`deploy/README.md` elenca i controlli da fare dopo l'installazione.

---

## 9. Plugin

I plugin sono **solo locali** e non hanno accesso alla rete: nessun WebSocket, nessun WebRTC, nessuna richiesta, nemmeno per segnalare un errore. Gli ospiti non possono usarli. Ci sono due tipi: **temi** (JSON, solo colori e proporzioni, validati) ed **estensioni** (moduli WebAssembly che filtrano il testo dei messaggi). Dettagli, formato e garanzie in `docs/PLUGIN.md`.

Punti che contano per il modello di sicurezza:

- Un'estensione gira in un **Worker dedicato** con una CSP tutta sua (`connect-src 'none'`; `'wasm-unsafe-eval'` solo per quel file), senza alcun *import* WebAssembly (quindi nessuna funzione dell'host), con **tempo massimo** (250 ms per chiamata, 3 s per caricarsi) e un'istanza nuova a ogni chiamata. Allo scadere il Worker viene terminato e ricreato.
- Il codice dei plugin sta nell'archivio cifrato dell'account, non altrove.
- **Il filtro sui messaggi in uscita è «a prova di fallimento»** (*fail-closed*): se un filtro attivo non riesce a girare, il messaggio **non viene inviato** finché l'utente non lo ripara o lo spegne. Nessun errore cambia mai lo stato «acceso» salvato. Un filtro che, per un guasto, lasciasse passare il testo originale tradirebbe proprio lo scopo per cui è stato acceso (oscurare qualcosa prima che esca).
- **I filtri sui messaggi in entrata** invece sono *fail-open* con sospensione: se uno va in timeout o sbaglia tre volte di fila, viene sospeso (solo per l'entrata, solo in memoria) e il messaggio arriva comunque. Un errore in entrata non influenza mai l'uscita.
- I filtri riguardano il testo delle chat; **non** l'anteprima nell'elenco delle chat, né il testo di presentazione e il profilo di una richiesta di contatto.

---

## 10. Minacce e limiti

### 10.1 Chi è l'avversario

Consideriamo: (a) chi **intercetta la rete**; (b) chi **gestisce il server di segnalazione, il proxy o il relay** (onesto-ma-curioso, o compromesso); (c) un **utente malevolo** che conosce l'ID di qualcuno; (d) chi ottiene il **dispositivo spento o bloccato**. Non consideriamo: chi controlla il dispositivo sbloccato, malware sul dispositivo, un browser compromesso, una libreria crittografica con difetti non ancora scoperti (§4).

### 10.2 Che cosa protegge cosa

| Minaccia | Difesa | Resta aperto |
|---|---|---|
| Lettura dei messaggi in rete o dal server | E2EE (Double Ratchet + busta sigillata), TLS | metadati (chi è online, volumi, orari) |
| Server che riusa la firma altrove | audience dentro la firma (§3.4) | intermediario che termina TLS e inoltra al server giusto |
| Un contatto «sconosciuto» che vuole il tuo IP | relay-only per i livelli bassi (§3.2) | il TURN vede gli IP; servono un TURN e una sua gestione onesta |
| Un client modificato che ti manda ciò che non vuoi | applicazione dei livelli in ricezione (§6) | — |
| Furto del dispositivo (spento/bloccato) | archivio cifrato con Argon2id, blocco automatico, tenda | password debole; app sbloccata |
| Dispositivo sbloccato con «Ricordami» attivo | ricordo spento di default; si cancella con «Esci»; il blocco automatico salta l'accesso automatico (§5.1) | chi usa il dispositivo aperto entra senza password, come con una sessione già aperta |
| Livello di fiducia alzato da un client modificato o di nascosto | `lvlreq` non cambia nulla senza `lvlres accept: true` dell'altro; applicazione in ricezione (§6) | chi accetta senza leggere; confronto del numero di sicurezza per l'Amico Fidato |
| Plugin che fa uscire dati | Worker senza rete, nessun import, CSP propria (§9) | difetto del browser |
| Pagina compromessa da HTML iniettato | CSP rigida: nessuno script in linea, niente `eval` | chi pubblica l'app può servirne una alterata |

### 10.3 Presenza: il relay non risponde sugli invii

Il server **non comunica l'esito di un invio**: una busta `RELAY` che non può essere consegnata (destinatario offline, destinatario che rifiuta gli ospiti, impronta mai vista, auto-instadramento del mittente) viene **scartata in silenzio**, senza frame di risposta e senza ritardo artificiale. Per il mittente un invio verso un contatto online e uno verso un contatto offline danno lo stesso risultato: nessun `RELAY_ERR`. **Usare il relay non permette quindi di capire se una persona è connessa**: non esiste una risposta che riveli la presenza.

Il mittente onesto non ha bisogno di quell'errore: il messaggio resta in coda (`sent` al primo invio, `queued` alle ritrasmissioni senza conferma) e viene ritrasmesso finché non arriva l'ack applicativo cifrato dal destinatario, con attese crescenti (15 s fino a 5 min per i messaggi, 5 min fino a un'ora per le richieste). Chiamate e scaricamenti non hanno un rifiuto immediato: restano in attesa finché non scade il timeout o l'utente annulla.

`RELAY_ERR UNREACHABLE` resta nel protocollo per compatibilità con i server di versioni precedenti; il client lo gestisce ancora (ritenta), ma i server attuali non lo emettono.

**Cosa resta visibile.** Il server di segnalazione vede comunque chi è connesso, quando e quanto traffico passa (§3.3, §15): quello che non può più fare è riferirlo a un terzo tramite l'esito di un invio. Il destinatario, se è online e ha accettato il mittente, manda l'ack applicativo cifrato (e la ricevuta `viewed` per le foto «una sola volta»); un mittente che non è tra i suoi contatti non riceve nulla, che sia online o no.

### 10.4 Abusi e *denial of service*

Il server è RAM-only e senza archivio, quindi gli attacchi a risorse sono il rischio principale. Difese presenti (con test in `signaling-server/test/abuse.test.ts` e `hardening.test.ts`):

- tetto globale di connessioni e per origine di rete (IPv6 raggruppati per /64, perché un utente ne controlla milioni);
- budget globale di tentativi di `AUTH` (ciascuno costa una verifica Ed25519) oltre a quello per origine;
- tetto di frame prima dell'autenticazione e limitazione dei `PING`;
- una connessione che non legge viene **troncata** quando la coda supera una soglia (altrimenti la memoria crescerebbe senza limite);
- token bucket per sessione sui `RELAY`, tetto di dimensione dei frame e dei payload, scarto silenzioso degli invii non consegnabili.

Sul client: coda massima di buste in elaborazione (256; oltre, si scartano e il mittente rinvia, perché non c'è `ack`), tetti su richieste, trasferimenti e code di fotogrammi, e «Ignora tutte» per le richieste.

**Non risolto.** (1) Una busta contraffatta (forgiabile da chiunque conosca la tua chiave pubblica) costa una decifratura GCM e una verifica: l'unica mitigazione è il tetto di coda, non c'è un blocco per mittente. (2) Chi conosce il tuo ID può riempire la casella delle richieste (limitato a 100, poi «Ignora tutte»). (3) Le credenziali TURN sono emesse a qualunque chiave autenticata: la difesa è nelle quote di coturn e nel divieto di raggiungere reti private.

---

## 11. Interfaccia di privacy

- **Tenda di privacy**: copre l'interfaccia quando l'app esce dal primo piano (modalità: mai, quando va in secondo piano, anche quando la finestra perde il focus), così l'anteprima nelle app recenti non mostra le chat.
- **Blocco degli screenshot**: **non è possibile** da una PWA (non esiste l'equivalente di `FLAG_SECURE`): lì la tenda riduce l'esposizione, non la elimina. Negli installer nativi (cartella `desktop/`, guscio Tauri) lo schermo è protetto: `contentProtected` nella finestra Tauri su Windows e macOS, `FLAG_SECURE` aggiunto a `MainActivity` su Android dallo script `desktop/scripts/patch-android-secure.mjs` durante la build. Su Linux il blocco non è supportato. Il guscio non è stato provato su dispositivi reali: la protezione effettiva va verificata sul campo.
- **Foto «una sola volta»** (stile WhatsApp): si inviano dal menu allegati scegliendo «Foto una sola volta» (solo immagini, una per volta, flag `once` nell'offerta). Non si scaricano né si mostrano da sole: partono solo con un tocco esplicito su «Apri una sola volta»; alla chiusura dell'anteprima il contenuto viene cancellato dall'archivio locale (`state: 'viewed'`), non si può più riaprire né salvare, e una ricevuta cifrata `{k:'viewed'}` dice al mittente di cancellare la sua copia (ritrasmessa finché non viene confermata). È una **cortesia**, non una protezione DRM: un client modificato può salvare il contenuto prima di eliminarlo, gli screenshot di sistema non sono bloccati e chi apre la foto può comunque fotografare lo schermo con un altro apparecchio.
- **Tema**: nero con accento arancione `#FF6600` per impostazione, interamente personalizzabile (colori con selettore HSV integrato e campioni rapidi, raggio, scala dei caratteri, densità).
- **Primo avvio**: un avviso con i limiti principali, da accettare prima di usare l'app.
- **Informazioni**: elenca i limiti in modo esplicito.

---

## 12. PWA e deploy

L'app è una PWA installabile: manifest, service worker con cache dei file dell'app (funziona offline per l'interfaccia; i messaggi richiedono comunque la rete), aggiornamento con avviso «C'è una versione nuova» e applicazione al riavvio. Richiede **HTTPS** (`localhost` è un'eccezione): senza contesto sicuro il browser non offre crittografia, installazione né microfono.

La **CSP** è in `app/csp.ts` (una sola fonte): `default-src 'none'`, `script-src 'self'`, nessuno stile o script in linea, `connect-src` solo verso il proprio server (`wss:`), e una CSP **separata** per `plugin-worker.js`. `frame-ancestors 'none'` è inviato come intestazione dal proxy (in un `<meta>` non funziona). `deploy/Caddyfile` ripete le due stringhe parola per parola e un test fallisce se divergono.

`deploy/Caddyfile` e `tools/dev-gateway.mjs` inviano anche `Permissions-Policy` con `camera=(self)` (serve a leggere i QR senza concedere la fotocamera ad altri), `microphone=(self)` e geolocalizzazione, pagamenti e USB disattivati; un test controlla queste direttive. I QR sono generati nel browser e non lasciano il dispositivo.

Per installare e verificare: `deploy/README.md`. Per provare in locale con un comando: `node tools/local.mjs`.

---

## 13. Scelte di progetto

| Alternativa | Scelta | Motivo |
|---|---|---|
| App nativa (Flutter o Kotlin) | **PWA installabile** | un'unica base di codice per Android e PC, senza SDK né emulatori |
| libsignal ufficiale | **Port TypeScript non ufficiale** | utilizzabile da una PWA senza binding nativi; **senza audit**, vedi §4 |
| Blocco screenshot e vista multitasking oscurata | **Tenda di privacy** nella PWA; `contentProtected` (Windows/macOS) e `FLAG_SECURE` (Android) negli installer nativi Tauri | un'app web non può impostare `FLAG_SECURE`; su Linux il blocco nativo non è supportato |
| Foto «visualizzabili una volta» | **Foto «una sola volta»**: niente auto-scaricamento, apertura singola, cancellazione locale e ricevuta al mittente | è una cortesia, non un blocco tecnico |
| Presenza deducibile dall'esito di un invio | **Scarto silenzioso** degli invii non consegnabili; il mittente ritrasmette fino all'ack cifrato | il server vede comunque le connessioni |
| Foto, video e chiamate verso un «Amico» senza TURN | **Errore esplicito** di default; **collegamento diretto facoltativo** (Impostazioni → Privacy) | l'utente decide se accettare che l'altro veda il proprio IP |
| Notifiche push | **Nessuna** | richiederebbero un servizio esterno che vedrebbe chi scrive a chi |
| Chiamate | **Solo vocali** | perimetro della versione |
| Server di segnalazione zero-log | **Sì, con i limiti di §8** | |

Il blocco reale degli screenshot nella PWA richiederebbe un contenitore nativo: AnonymX lo offre solo tramite il guscio Tauri in `desktop/` (non nella PWA da browser), con `FLAG_SECURE` su Android e `contentProtected` su Windows e macOS.

---

## 14. Verifica e test

**Test automatici.** App: Vitest, con archivio e rete simulati e contro il server vero. Inviti, QR e lingua dal browser hanno test dedicati (`test/invite.test.ts`): costruzione e lettura del link, ID ostili o spezzati, matrice e tracciato SVG del QR, scelta della lingua del browser con ripiego sull'inglese; la rotta `#/add/<ID>` è coperta in `test/ui-pure.test.ts`. La fotocamera e `BarcodeDetector` veri non sono coperti dalle prove automatiche (in Chromium headless la lettura da fotocamera non è disponibile): la scansione è stata provata con rilevatore simulato e un decodificatore indipendente legge il QR generato. Server di segnalazione: `node:test` (unitari e di integrazione). **Prove nel browser** con Chromium vero (Playwright): installabilità e aggiornamento della PWA, accessibilità (axe-core, nessuna violazione), due browser con server reale e **coturn reale** (foto, note vocali, video, file, chiamata, relay contro collegamento diretto), plugin (desktop e telefono), esclusione di scheda, avvio locale. Le prove girano su Chromium *headless* e `localhost`: non coprono telefoni né PC reali.

**Revisione.** Il codice e le configurazioni di deploy sono stati riesaminati e provati contro Caddy e coturn veri; non si tratta di un audit professionale. I difetti trovati sono stati corretti (con test dove il codice lo permette):

- *Plugin in uscita «fail-open»*: un filtro di uscita che andava in errore veniva disattivato e il messaggio partiva in chiaro. Ora è *fail-closed* (§9).
- *Server*: memoria non limitata verso un client che non legge; nessun tetto globale di connessioni né di verifiche di `AUTH`; rotazione di indirizzi IPv6 per aggirare i limiti; frame illimitati prima dell'autenticazione; nessun limite sui `PING`.
- *Doppia apertura dello stesso account* in due schede (stati del ratchet divergenti): ora c'è un solo apritore.
- *Code dei trasferimenti non limitate* e coda delle buste in arrivo non limitata.
- *Configurazione di deploy*: CSP del Worker che si sommava a quella della pagina (e toglieva a un Worker il permesso di compilare WebAssembly), intestazione `X-Forwarded-For` spoofabile, credenziali TURN senza divieto verso reti private.
- Testi e commenti troppo ottimistici rispetto al codice, riscritti; in particolare un commento di deploy e un testo dell'app scambiavano «Amico» e «Amico Fidato» riguardo al relay, e il README del server prometteva che il server «non conosce i mittenti» più di quanto sia vero (§3.3).

**Non corretto, per scelta o per limite del progetto** (§10.4 e §15): nessun blocco per mittente contro buste contraffatte; casella richieste riempibile da chi conosce l'ID; credenziali TURN a ogni identità autenticata; spazio dei nomi ospite di circa 25 bit; lo stato dell'archivio non è protetto da *rollback*.

---

## 15. Elenco dei limiti noti

1. **Nessuna notifica push**: l'app deve essere aperta per ricevere. Un messaggio a un contatto offline resta in coda sul dispositivo del mittente (fino a 7 giorni) e riparte solo finché l'app è aperta.
2. **Entrambi online** per allegati e chiamate; un trasferimento interrotto riparte da capo; sul telefono il sistema può spegnere il microfono in secondo piano.
3. **La presenza non è deducibile dagli invii** (il relay scarta in silenzio, §10.3), ma il server di segnalazione vede comunque chi è connesso; l'ack di consegna arriva solo a chi il destinatario ha tra i contatti.
4. **Il server vede** chi è connesso, quando e quanto traffico passa; mentre inoltra sa da quale sessione arriva ogni busta (§3.3).
5. **Collegamento diretto P2P di default**: allegati e chiamate non passano da server relay, ma in diretto l'altra persona può vedere il tuo IP. Se attivi «Nascondi il tuo IP con un relay» in Impostazioni → Privacy, il traffico con gli Amici passa dal relay TURN del server (se configurato), che vede gli IP di entrambi ma non il contenuto.
6. Tra **Amici Fidati** il collegamento è diretto e ognuno vede l'IP dell'altro; il browser può esporre indirizzi locali (mDNS/STUN).
7. **Nessun gruppo**, nessun video, nessun QR.
8. **Blocco degli screenshot solo negli installer nativi** (Android, Windows e macOS; non da browser né su Linux) e non verificato su dispositivi reali; nella PWA resta solo la tenda di privacy. Le foto «una sola volta» spariscono dopo l'apertura ma non impediscono screenshot, salvataggi da client modificati o foto con un altro apparecchio.
9. **Port non ufficiale e non verificato** del protocollo Signal (§4).
10. **Il browser non permette il *channel binding* TLS**: l'audience non protegge da chi termina TLS al posto del server giusto.
11. **HTTPS obbligatorio** (tranne `localhost`); il proxy non deve registrare gli IP e deve essere configurato con `ANONYMX_TRUST_PROXY=true`.
12. **Non provata su telefoni o PC reali**: solo Chromium *headless* su `localhost`.
13. **Argon2id in JavaScript** è più lento sui telefoni: la creazione e lo sblocco di un account possono richiedere diversi secondi.
14. **L'autodistruzione** scatta solo quando l'app o il service worker vengono eseguiti.
15. **Filtro anti-ospite cooperativo**; i nomi degli ospiti hanno ~25 bit.
16. **Una scheda per account** solo dove esistono i Web Locks; le `CryptoKey` dell'archivio non si possono azzerare.
17. **I video e i file non sono ripuliti dai metadati.**
18. **Plugin**: i filtri valgono per il testo delle chat (non anteprima, non presentazione delle richieste); l'esempio *oscura-numeri* oscura solo 7 o più cifre consecutive; un filtro in uscita guasto blocca l'invio finché non è riparato.
19. **Dipendenze**: `npm audit --omit=dev` non segnala vulnerabilità; gli strumenti di sviluppo (Vitest/tinypool) hanno avvisi noti, non inclusi nell'app.
20. **Chi pubblica l'app può servirne una alterata** (vale per ogni app web).

# Installer nativi (guscio Tauri)

AnonymX resta una PWA: gli installer non contengono l'app, sono un **guscio nativo** (Tauri v2, cartella [`desktop/`](../desktop)) che apre l'app pubblicata su <https://yomamasded.github.io/AnonymX/> in una finestra sua, con icona, nome e aggiornamenti automatici. Dentro vale tutto quello che vale per la PWA: cifratura end-to-end, archivio locale nel webview, service worker, e le stesse limitazioni, con un'eccezione: gli installer proteggono lo schermo da screenshot e registrazioni (`contentProtected` nella finestra Tauri su Windows e macOS, `FLAG_SECURE` su Android); su Linux il blocco non è supportato.

| Sistema | File prodotto | Aggiornamento automatico |
|---|---|---|
| Windows 10/11 x64 | `AnonymX_<versione>_x64-setup.exe` (NSIS, per utente, senza privilegi di amministratore) | sì, con avviso e riavvio |
| Linux x64 | `.AppImage` (portatile) e `.deb` | sì per l'AppImage, con avviso e riavvio; il `.deb` si aggiorna a mano |
| macOS 10.15+ | `.dmg` per Apple Silicon (`aarch64`) e per Intel (`x64`) | sì per la copia in `/Applications`, con avviso e riavvio |
| Android | `AnonymX-<versione>-android.apk` (universale) | no: si installa il nuovo APK sopra il vecchio; l'app dentro si aggiorna da sola |
| iOS | non prodotto | — (serve la firma Apple, vedi sotto) |

## Come funziona l'aggiornamento automatico

Ogni build desktop firmata produce, oltre all'installer, gli artefatti per l'updater Tauri (`.sig`) e il workflow aggiorna `latest.json` nella release GitHub. All'avvio, dopo 12 secondi, e poi ogni 6 ore il guscio legge:

```
https://github.com/YoMamasDed/AnonymX/releases/latest/download/latest.json
```

Se c'è una versione più nuova **pubblicata** (non bozza, non prerelease) chiede con una finestra di sistema: «Aggiorna e riavvia» oppure «Più tardi». Se accetti scarica, verifica la firma, installa e riavvia. Un account ospite perde la sessione al riavvio (lo dice la finestra stessa). Su Windows l'installer NSIS parte in modalità passiva, sostituisce i file ed esce; su macOS e Linux il guscio sostituisce il bundle/AppImage e si riavvia.

Il controllo verifica la firma minisign dell'artefatto con la chiave pubblica scritta in `desktop/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`): senza la chiave privata corrispondente nessuno può pubblicare un aggiornamento valido.

La PWA invece si aggiorna già da sola con il service worker: quando cambia solo il codice dentro `app/`, non serve una nuova release degli installer.

## Configurazione una tantum

Servono [Node.js 22](https://nodejs.org) e, sul tuo PC, la [GitHub CLI](https://cli.github.com) già autenticata (`gh auth login`).

### 1. Chiave di firma dell'updater

Dalla cartella `desktop/`:

```
mkdir -p $HOME/.tauri
npx tauri signer generate -w $HOME/.tauri/anonymx.key
```

Vengono creati `anonymx.key` (privata, non condividerla) e `anonymx.key.pub` (pubblica). Scegli una password quando richiesta (può anche essere vuota, ma con password la chiave è cifrata). Poi:

- copia il contenuto di `anonymx.key.pub` (una sola riga base64) in `desktop/src-tauri/tauri.conf.json` → `plugins.updater.pubkey`, al posto del segnaposto `SOSTITUISCI_CON_LA_CHIAVE_PUBBLICA_DI_TAURI_SIGNER`;
- carica i due segreti nel repository:

```
gh secret set TAURI_SIGNING_PRIVATE_KEY < $HOME/.tauri/anonymx.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

Conserva `anonymx.key` e la password in un posto sicuro: senza la chiave privata non si possono più pubblicare aggiornamenti che le installazioni esistenti accettino (bisognerebbe cambiare chiave e far reinstallare l'app a tutti).

Fai commit e push del solo `tauri.conf.json` aggiornato (la chiave pubblica non è un segreto).

### 2. Firma dell'APK Android (facoltativa ma consigliata)

Senza questa configurazione il workflow compila un APK di **debug**, installabile ma con una chiave che cambia a ogni esecuzione: per aggiornare bisogna disinstallare e reinstallare. Con un keystore tuo l'APK è di rilascio e si installa sopra il precedente.

```
keytool -genkeypair -v -keystore anonymx-release.jks -alias anonymx -keyalg RSA -keysize 2048 -validity 10000
```

Poi carica i segreti (la password del keystore e quella della chiave sono le stesse se le hai messe uguali):

```
# Git Bash / macOS / Linux
base64 -w0 anonymx-release.jks | gh secret set ANDROID_KEYSTORE_BASE64
# PowerShell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("anonymx-release.jks")) | gh secret set ANDROID_KEYSTORE_BASE64

gh secret set ANDROID_KEYSTORE_PASSWORD
gh secret set ANDROID_KEY_ALIAS      # anonymx
gh secret set ANDROID_KEY_PASSWORD
```

Conserva anche `anonymx-release.jks`: se lo perdi non potrai più aggiornare l'app installata. Il workflow (`desktop/scripts/patch-android-signing.mjs`) aggiunge la configurazione di firma al progetto Android generato al volo; il keystore viene decodificato in `$RUNNER_TEMP` e passato a Gradle tramite variabili d'ambiente, mai scritto nel repository.

### 3. Firma Windows e macOS (facoltativa, a pagamento)

Senza certificati gli installer funzionano ma il sistema mostra un avviso («Windows ha protetto il PC» / «Impossibile verificare lo sviluppatore»). Per toglierlo servono:

- **Windows**: un certificato di code signing (EV o OV) e il relativo `signCommand` in `bundle.windows` di Tauri, con le credenziali come secret;
- **macOS**: un account Apple Developer, un certificato *Developer ID Application* e la notarizzazione (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` come secret; tauri-action li usa da solo).

Queste due configurazioni non sono incluse nel workflow: vanno aggiunte quando avrai i certificati.

## Pubblicare una versione

1. Allinea il numero di versione in `desktop/src-tauri/tauri.conf.json` (e, per coerenza, in `desktop/src-tauri/Cargo.toml` e `desktop/package.json`).
2. Commit e push su `main`; aspetta che i test della PWA siano verdi.
3. Crea e spingi il tag:

```
git tag v0.3.0
git push origin v0.3.0
```

4. Il workflow [`.github/workflows/release.yml`](../.github/workflows/release.yml) controlla che il tag corrisponda alla versione e che la chiave pubblica sia stata sostituita, poi in parallelo compila Windows, Linux, macOS (Apple Silicon e Intel) e infine Android.
5. Alla fine trovi una **bozza di release** su GitHub → Releases, con installer, `.sig`, `latest.json` e l'APK. Prova gli installer, poi premi **Publish release**: da quel momento `releases/latest/download/latest.json` la vede e le app installate si aggiornano.

`latest.json` viene creato da `tauri-action`; i job desktop girano in parallelo e aggiornano lo stesso file: se un job dovesse fallire dopo che un altro ha già pubblicato gli asset, rilancia il workflow (workflow_dispatch) o ripeti il tag dopo la correzione.

Si può lanciare a mano anche da Actions → «Rilascia gli installer» → Run workflow: in quel caso il tag è `v<versione>` ricavato da `tauri.conf.json` e il controllo sul tag viene saltato.

## iOS

Non è incluso: Tauri può produrre un `.ipa` solo su macOS con un certificato Apple Developer (profilo di provisioning, team e dispositivo registrato). Quando avrai l'account, si aggiunge con `npx tauri ios init` (da un Mac) e i secret Apple usati da `tauri-action`; lo stesso vale per App Store e Play Store, che richiedono account sviluppatore e revisione.

## Provare o compilare in locale

Con Rust stabile, i prerequisiti di sistema di Tauri (su Windows i Microsoft C++ Build Tools e WebView2; su Linux `libwebkit2gtk-4.1-dev`, `build-essential`, `librsvg2-dev`, `patchelf` e gli altri pacchetti del workflow; su macOS Xcode) si può compilare senza aspettare la CI:

```
cd desktop
npm ci
npm run tauri dev     # avvia il guscio con la finestra
npm run tauri build   # produce gli installer nella cartella target/release/bundle
```

La build locale senza `TAURI_SIGNING_PRIVATE_KEY` non firma gli artefatti dell'updater: va bene per una prova, non per pubblicare. Le icone si rigenerano da quella della PWA con `npm run icons`.

## Limiti noti

- **Primo avvio con internet**: il guscio carica la PWA da GitHub Pages; dopo la prima visita il service worker la tiene anche offline. La pagina locale di avvio rimanda subito all'indirizzo pubblicato.
- **Microfono**: le chiamate vocali usano il microfono del webview. Su Windows e macOS il sistema chiede il permesso; su Linux il permesso dipende dalla versione di WebKitGTK. Se il permesso non arriva, la chiamata resta senza audio.
- **Android non si auto-aggiorna**: l'updater di Tauri non supporta i dispositivi mobili. Si scarica il nuovo APK dalla release; se è firmato con lo stesso keystore si installa sopra, altrimenti bisogna disinstallare (e un account ospite va perso).
- **Nessun test su dispositivi reali in questo repository**: gli installer sono costruiti dalla CI; il collaudo su PC e telefoni veri spetta a chi pubblica la release. Il blocco screenshot nativo (`contentProtected` su Windows e macOS, `FLAG_SECURE` su Android, aggiunto dallo script `desktop/scripts/patch-android-secure.mjs`) non è stato verificato su dispositivi reali: controlla che screenshot e registrazioni risultino neri o rifiutati prima di considerarlo affidabile.

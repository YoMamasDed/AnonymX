import { Button, Card, confirmDialog } from '../../components';
import { Icon } from '../../icons';
import { ConnectionStatus } from '../../parts';
import { applyUpdate, installPrompt, installed, promptInstall, updateWaiting } from '../../pwa';
import { engine, notify, serverUrl, session } from '../../state';

export const APP_VERSION = '0.3.0';

const LIMITS_TEXT: string[] = [
  'Per consegnare i messaggi dovete essere entrambi online: il server non salva nulla. Se l\'altro è offline il messaggio aspetta qui finché l\'app resta aperta.',
  'Niente notifiche push: richiederebbero un servizio esterno.',
  'Il server vede solo chi è connesso e la dimensione del traffico, mai il contenuto. Un invio a un contatto offline viene scartato senza risposte.',
  'Allegati e chiamate vanno direttamente da dispositivo a dispositivo, senza passare da server relay. L\'altra persona può vedere il tuo IP (se vuoi nasconderlo agli Amici puoi attivare il relay in Impostazioni → Privacy).',
  'Chiamate solo vocali. Su telefono il microfono può spegnersi se l\'app va in secondo piano.',
  'Le foto vengono ripulite dai metadati prima dell\'invio; video e file no.',
  'Da browser non si possono bloccare gli screenshot; nell\'app nativa per Android e negli installer desktop per Windows e macOS lo schermo è protetto da screenshot e registrazioni. Le foto «una sola volta» spariscono dopo l\'apertura, ma non impediscono di salvare lo schermo.',
  'I gruppi cifrati funzionano con canali multipli, ruoli, sondaggi, reazioni e risposte. Tutto viene cifrato direttamente verso ogni membro: il server non sa nemmeno che il gruppo esiste.',
  'La cifratura usa un\'implementazione non ufficiale del protocollo Signal senza audit esterno: progetto sperimentale, non adatto a dati critici.',
  'Non c\'è recupero della password: se la perdi, account e chat non si possono recuperare.',
  'Un account standard si può aprire in una sola scheda alla volta.',
];

function AppCard() {
  const s = session.value;
  const waiting = updateWaiting.value;
  const update = async () => {
    const yes = await confirmDialog({
      title: 'Aggiornare AnonymX?',
      text: s?.isGuest ? (
        <>L'app si riavvia e un account <strong>ospite perde subito contatti e messaggi</strong> (potrai rientrare solo con il token). Meglio farlo quando non stai usando l'app.</>
      ) : (
        <>L'app si riavvia e la sessione si chiude: dovrai reinserire la password. I messaggi in coda ripartiranno al rientro.</>
      ),
      confirmLabel: 'Aggiorna e riavvia',
    });
    if (yes) applyUpdate();
  };
  return (
    <Card>
      <div class="card-title">
        <Icon name="download" size={16} /> App
      </div>
      <div class="stack">
        {installed.value ? (
          <p class="small muted">Stai usando l'app installata su questo dispositivo.</p>
        ) : installPrompt.value ? (
          <>
            <p class="small muted">Installala per aprirla come una vera app, con la sua finestra e la sua icona, anche senza rete.</p>
            <div class="row">
              <Button icon="download" variant="primary" onClick={() => void promptInstall().then((r) => r === 'accepted' && notify('AnonymX è stata installata.', 'ok'))}>
                Installa AnonymX
              </Button>
            </div>
          </>
        ) : (
          <p class="small muted">
            Per installarla: in Chrome o Edge apri il menu e scegli «Installa AnonymX» (PC) oppure «Installa app» (Android). Se la voce non compare, l'app è già installata o il
            browser non la offre per questo indirizzo.
          </p>
        )}
        {waiting ? (
          <div class="callout">
            <Icon name="refresh" size={18} />
            <div class="grow">
              <b>C'è una versione nuova.</b> È già scaricata: si applica quando riavvii l'app.
              <div style={{ marginTop: '8px' }}>
                <Button size="sm" variant="primary" onClick={() => void update()}>
                  Aggiorna ora
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function AboutSettings() {
  const s = session.value;
  return (
    <>
      <AppCard />

      <Card>
        <div class="card-title">
          <Icon name="info" size={16} /> AnonymX
        </div>
        <dl class="kv">
          <div class="kv-row">
            <dt>Versione</dt>
            <dd>{APP_VERSION}</dd>
          </div>
          <div class="kv-row">
            <dt>Licenza</dt>
            <dd>AGPL-3.0-or-later</dd>
          </div>
          <div class="kv-row">
            <dt>Account</dt>
            <dd>{s?.isGuest ? 'Ospite (solo memoria)' : 'Standard (archivio cifrato)'}</dd>
          </div>
          <div class="kv-row">
            <dt>Server</dt>
            <dd class="mono small">{serverUrl.value}</dd>
          </div>
          <div class="kv-row">
            <dt>Connessione</dt>
            <dd>
              <ConnectionStatus />
            </dd>
          </div>
          <div class="kv-row">
            <dt>Impronta di rete</dt>
            <dd class="mono small">{s ? engine().fingerprint : ''}</dd>
          </div>
        </dl>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="shield" size={16} /> Come funziona
        </div>
        <ul class="stack small" style={{ gap: '8px' }}>
          <li>Messaggi cifrati end-to-end (protocollo Signal): il server inoltra senza poter leggere.</li>
          <li>Chiavi e chat restano solo su questo dispositivo, protette dalla tua password.</li>
          <li>Il server tiene le connessioni solo in memoria e non salva log né messaggi.</li>
          <li>Allegati e chiamate viaggiano cifrati direttamente tra i due dispositivi.</li>
          <li>Per alzare il livello di fiducia serve che anche l'altro accetti la richiesta; per abbassarlo basta uno dei due.</li>
        </ul>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="alert" size={16} /> Cose da sapere
        </div>
        <ul class="stack small" style={{ gap: '8px' }}>
          {LIMITS_TEXT.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </Card>
    </>
  );
}

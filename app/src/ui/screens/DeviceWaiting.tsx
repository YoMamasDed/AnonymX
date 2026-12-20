import { useState } from 'preact/hooks';

import { Button, Card, Logo, Spinner, confirmDialog } from '../components';
import { Icon } from '../icons';
import {
  cancelLinkAttempt,
  cancelTabBusy,
  linkAttempt,
  navigate,
  retakeAccount,
  retryLinkAttempt,
  retryTabBusy,
  retryWaitingLink,
  route,
  session,
  signOut,
  tabBusy,
  tabTakeBusy,
  takeAccountHere,
  unlinkThisDevice,
  waitingDevice,
} from '../state';

function Brand({ sub }: { sub?: string }) {
  return (
    <div class="brand">
      <Logo />
      <div>
        <h1 class="brand-name">
          Anonym<b>X</b>
        </h1>
        {sub ? <p class="tagline">{sub}</p> : null}
      </div>
    </div>
  );
}

export function DeviceWaiting() {
  const wd = waitingDevice.value;
  const attempt = linkAttempt.value;
  const [busy, setBusy] = useState(false);
  if (!wd) return null;

  const unlink = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const yes = await confirmDialog({
        title: 'Scollegare questo dispositivo?',
        text: <>I dati dell’account vengono cancellati da questo dispositivo. Per usarlo di nuovo dovrai collegarlo dal dispositivo principale.</>,
        confirmLabel: 'Scollega',
        danger: true,
      });
      if (yes) await unlinkThisDevice();
    } finally {
      setBusy(false);
    }
  };

  const sub = wd.username ? `@${wd.username}` : undefined;
  const linking = attempt !== null && attempt.status !== 'error';
  const linkError = attempt !== null && attempt.status === 'error';

  return (
    <main class="splash">
      <div class="panel">
        <Brand sub={sub} />
        <Card>
          {linking ? (
            <>
              <div class="card-title">
                <Icon name="link" size={16} /> Collegamento in corso
              </div>
              <div class="row device-status" role="status" aria-live="polite">
                <Spinner size={18} />
                <span>
                  {attempt.status === 'receiving'
                    ? 'Ricezione dei dati dal dispositivo principale… Non chiudere questa finestra.'
                    : 'Invio della richiesta al dispositivo principale…'}
                </span>
              </div>
              <p class="form-note">Se sul dispositivo principale compare una richiesta, scegli «Consenti» per completare il collegamento.</p>
              <Button variant="ghost" onClick={() => cancelLinkAttempt()}>
                Annulla
              </Button>
            </>
          ) : linkError ? (
            <>
              <div class="card-title">
                <Icon name="alert" size={16} /> Collegamento non riuscito
              </div>
              <p class="field-error" role="alert">
                {attempt.error}
              </p>
              <div class="row device-buttons">
                <Button variant="primary" onClick={() => retryLinkAttempt()}>
                  Riprova
                </Button>
                <Button variant="ghost" onClick={() => cancelLinkAttempt()}>
                  Usa un altro codice
                </Button>
              </div>
            </>
          ) : wd.status === 'opening' ? (
            <>
              <div class="card-title">
                <Icon name="cpu" size={16} /> Apertura dell’account
              </div>
              <div class="row device-status" role="status" aria-live="polite">
                <Spinner size={18} />
                <span>Questo dispositivo sta diventando il principale: apro l’account…</span>
              </div>
            </>
          ) : wd.status === 'error' ? (
            <>
              <div class="card-title">
                <Icon name="alert" size={16} /> Dispositivo in attesa
              </div>
              <p class="field-error" role="alert">
                {wd.error ?? 'Si è verificato un problema con il collegamento.'}
              </p>
              <div class="row device-buttons">
                <Button variant="primary" onClick={() => retryWaitingLink()}>
                  Riprova
                </Button>
              </div>
            </>
          ) : wd.status === 'replaced' ? (
            <>
              <div class="card-title">
                <Icon name="alert" size={16} /> Connessione interrotta
              </div>
              <div class="callout callout-warn">
                <Icon name="alert" size={18} />
                <div>La connessione di questo dispositivo è stata presa da un’altra scheda o finestra con la stessa identità.</div>
              </div>
              <div class="row device-buttons">
                <Button variant="primary" onClick={() => retryWaitingLink()}>
                  Riconnetti
                </Button>
              </div>
            </>
          ) : wd.status === 'waiting' ? (
            <>
              <div class="card-title">
                <Icon name="cpu" size={16} /> Dispositivo collegato
              </div>
              <div class="callout">
                <Icon name="info" size={18} />
                <div>
                  <b>Questo dispositivo è collegato e resta in attesa.</b> AnonymX usa un solo dispositivo principale alla volta: qui i dati sono già copiati e li potrai usare quando questo dispositivo diventerà il principale.
                </div>
              </div>
              <p class="muted small device-note">
                Per usare l’account qui, sul dispositivo principale apri <b>Impostazioni → Dispositivi</b> e scegli <b>Rendi principale</b> accanto a questo dispositivo. Finché è in attesa, i messaggi nuovi non arrivano qui: restano sul principale.
              </p>
            </>
          ) : (
            <>
              <div class="card-title">
                <Icon name="cpu" size={16} /> Connessione in corso
              </div>
              <div class="row device-status" role="status" aria-live="polite">
                <Spinner size={18} />
                <span>Mi collego al dispositivo principale…</span>
              </div>
            </>
          )}
        </Card>
        {linking ? null : (
          <Button variant="ghost" icon="logout" block disabled={busy} busy={busy} onClick={() => void unlink()}>
            Scollega questo dispositivo
          </Button>
        )}
      </div>
    </main>
  );
}

export function TabBusyScreen() {
  const b = tabBusy.value;
  const taking = tabTakeBusy.value;
  if (!b) return null;
  const yielded = b.mode === 'yielded';
  return (
    <main class="splash">
      <div class="panel">
        <Brand sub={b.username ? `@${b.username}` : undefined} />
        <Card>
          <div class="card-title">
            <Icon name="alert" size={16} /> {yielded ? 'Account lasciato a un’altra scheda' : 'Account già aperto'}
          </div>
          <p class="device-alert" role="alert">
            Questo account è già aperto in un’altra scheda o finestra.
          </p>
          <p class="muted small">
            {yielded
              ? 'Hai ceduto l’account a un’altra scheda. Puoi riportarlo qui quando vuoi: l’altra scheda lo lascerà libero.'
              : 'AnonymX tiene un account aperto in una sola scheda alla volta, per non rovinare i dati. Chiudi l’altra scheda e premi «Riprova», oppure porta qui l’account: l’altra scheda verrà messa in pausa.'}
          </p>
          <div class="row device-buttons">
            {yielded ? (
              <Button variant="primary" busy={taking} onClick={() => void retakeAccount()}>
                Riporta qui l’account
              </Button>
            ) : (
              <>
                <Button variant="primary" busy={taking} onClick={() => void takeAccountHere()}>
                  Porta qui l’account
                </Button>
                <Button busy={taking} onClick={() => void retryTabBusy()}>
                  Riprova
                </Button>
              </>
            )}
            <Button variant="ghost" disabled={taking} onClick={() => cancelTabBusy()}>
              Annulla
            </Button>
          </div>
        </Card>
      </div>
    </main>
  );
}

export function LinkBlocked() {
  const payload = route.value.name === 'link' ? route.value.payload : '';
  const s = session.value;
  const [busy, setBusy] = useState(false);
  const leave = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await signOut({ keepRemembered: false });
      if (payload) navigate({ name: 'link', payload }, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main class="splash">
      <div class="panel">
        <Brand sub={s?.username ? `@${s.username}` : undefined} />
        <Card>
          <div class="card-title">
            <Icon name="cpu" size={16} /> Collegare questo dispositivo
          </div>
          <p class="device-alert">
            Questo dispositivo sta già usando AnonymX con l’account <b>@{s?.username}</b>.
          </p>
          <p class="muted small">
            Per collegarlo come dispositivo secondario devi prima uscire da questo account. I dati dell’account attuale restano su questo dispositivo: potrai rientrare facendo l’accesso con la password.
          </p>
          <div class="row device-buttons">
            <Button variant="primary" busy={busy} onClick={() => void leave()}>
              Esci e continua
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => navigate({ name: 'chats' }, true)}>
              Annulla
            </Button>
          </div>
        </Card>
      </div>
    </main>
  );
}

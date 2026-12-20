import { useEffect, useState } from 'preact/hooks';

import { credentialProblems, type DestructDays } from '../../../app/session';
import { Button, Card, Modal, Progress, Segmented, TextInput, promptDialog } from '../../components';
import { Icon } from '../../icons';
import { GuestTokenModal } from '../GuestToken';
import { attempt, describeError, notify, session, signOut, updateRememberedPassword } from '../../state';

function ChangePassword({ onClose }: { onClose: () => void }) {
  const s = session.value!;
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [again, setAgain] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const problems = s.username ? credentialProblems(s.username, newPw).filter((p) => !p.startsWith('Il nome utente')) : [];
  const mismatch = again !== '' && again !== newPw;
  const ready = oldPw !== '' && newPw !== '' && problems.length === 0 && again === newPw && progress === null;

  const submit = async () => {
    if (!ready) return;
    setError(null);
    setProgress(0);
    try {
      await s.changePassword(oldPw, newPw, setProgress);
      await updateRememberedPassword(newPw);
      notify('Password cambiata.', 'ok');
      onClose();
    } catch (e) {
      setError(describeError(e));
      setProgress(null);
    }
  };

  return (
    <Modal
      title="Cambia password"
      onClose={onClose}
      dismissable={progress === null}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={progress !== null}>
            Annulla
          </Button>
          <Button variant="primary" busy={progress !== null} disabled={!ready} onClick={() => void submit()}>
            Cambia
          </Button>
        </>
      }
    >
      <form
        class="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextInput label="Password attuale" type="password" reveal value={oldPw} onInput={(e) => setOldPw((e.target as HTMLInputElement).value)} autocomplete="current-password" data-autofocus error={error} />
        <TextInput
          label="Nuova password"
          type="password"
          reveal
          value={newPw}
          onInput={(e) => setNewPw((e.target as HTMLInputElement).value)}
          autocomplete="new-password"
          error={newPw !== '' ? (problems[0] ?? null) : null}
        />
        <TextInput label="Ripeti la nuova password" type="password" reveal value={again} onInput={(e) => setAgain((e.target as HTMLInputElement).value)} autocomplete="new-password" error={mismatch ? 'Le due password sono diverse.' : null} />
        {progress !== null ? (
          <div class="stack" style={{ gap: '6px' }}>
            <Progress value={progress} label="Ricifratura" />
            <p class="form-note">Ricifro le chiavi dell'archivio…</p>
          </div>
        ) : null}
        <button type="submit" class="sr-only" tabIndex={-1}>
          Cambia
        </button>
      </form>
    </Modal>
  );
}

export function SecuritySettings() {
  const s = session.value!;
  const guest = s.isGuest;
  const [days, setDays] = useState<DestructDays | null>(null);
  const [changing, setChanging] = useState(false);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    let alive = true;
    void s.getDestructDays().then((d) => alive && setDays(d));
    return () => {
      alive = false;
    };
  }, [s]);

  const deleteAccount = async () => {
    const pw = await promptDialog({
      title: 'Eliminare l\'account?',
      text: (
        <>
          Spariscono da questo dispositivo <strong>chiavi, contatti e messaggi</strong>. Non c'è modo di recuperarli, nemmeno per noi. Per confermare inserisci la password.
        </>
      ),
      label: 'Password',
      password: true,
      confirmLabel: 'Elimina per sempre',
      danger: true,
    });
    if (pw === null) return;
    if (await attempt(() => s.deleteAccount(pw))) {
      notify('Account eliminato da questo dispositivo.', 'ok');
      await signOut();
    }
  };

  if (guest) {
    return (
      <>
        <Card>
          <div class="card-title">
            <Icon name="key" size={16} /> Token ospite
          </div>
          <Button icon="eye" onClick={() => setShowToken(true)}>
            Mostra il token
          </Button>
        </Card>
        {showToken && s.guestToken ? <GuestTokenModal token={s.guestToken} first={false} onClose={() => setShowToken(false)} /> : null}
      </>
    );
  }

  return (
    <>
      <Card>
        <div class="card-title">
          <Icon name="timer" size={16} /> Autodistruzione per inattività
        </div>
        <div class="stack">
          <Segmented<DestructDays>
            label="Autodistruzione per inattività"
            value={days ?? 0}
            onChange={(d) => void attempt(() => s.setDestructDays(d)).then((ok) => ok && setDays(d))}
            options={[
              { value: 0, label: 'Mai', disabled: days === null },
              { value: 15, label: '15 giorni', disabled: days === null },
              { value: 30, label: '30 giorni', disabled: days === null },
              { value: 90, label: '90 giorni', disabled: days === null },
            ]}
          />
        </div>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="lock" size={16} /> Password
        </div>
        <Button icon="key" onClick={() => setChanging(true)}>
          Cambia password
        </Button>
      </Card>

      <Card>
        <div class="card-title danger-text">
          <Icon name="trash" size={16} /> Zona pericolosa
        </div>
        <Button variant="danger" icon="trash" onClick={() => void deleteAccount()}>
          Elimina account
        </Button>
      </Card>

      {changing ? <ChangePassword onClose={() => setChanging(false)} /> : null}
    </>
  );
}

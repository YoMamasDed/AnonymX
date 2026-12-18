import { useState } from 'preact/hooks';

import { decodeUserId } from '../../core/identity';
import { LIMITS } from '../../domain/types';
import { Button, Card, PageBar, TextArea, copyText } from '../components';
import { Icon } from '../icons';
import { attempt, contactName, contacts, engine, navigate, notify, session } from '../state';

export function AddContact() {
  const m = engine();
  const guest = session.value?.isGuest ?? false;
  const [idText, setIdText] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const decoded = idText.trim() === '' ? null : decodeUserId(idText);
  const known = decoded ? contacts.value.find((c) => c.id === decoded.fingerprint) : undefined;
  const self = decoded?.fingerprint === m.fingerprint;
  const problem =
    idText.trim() === '' ? null : !decoded ? 'ID non valido: controlla di averlo copiato per intero (58 caratteri).' : self ? 'Questo è il tuo stesso ID.' : null;

  const submit = async () => {
    if (!decoded || self || known) return;
    setBusy(true);
    const ok = await attempt(() => m.requestContact(idText, text));
    setBusy(false);
    if (ok) {
      notify('Richiesta inviata. Parte appena l\'altra persona è online.', 'ok');
      setIdText('');
      setText('');
      navigate({ name: 'requests' });
    }
  };

  return (
    <>
      <PageBar title="Aggiungi un contatto" onBack={() => navigate({ name: 'chats' })} />
      <div class="page" tabIndex={0}>
        <div class="page-inner">
          <Card>
            <div class="card-title">
              <Icon name="key" size={16} /> Il tuo ID
            </div>
            <div class="userid" aria-label="Il tuo ID utente">
              {m.userId}
            </div>
            <div class="row" style={{ marginTop: '12px', flexWrap: 'wrap' }}>
              <Button
                icon="copy"
                onClick={async () => notify((await copyText(m.userId)) ? 'ID copiato.' : 'Impossibile copiare.', 'info', 2500)}
              >
                Copia ID
              </Button>
            </div>
            <p class="small muted" style={{ marginTop: '12px' }}>
              Condividi questo ID con chi vuoi aggiungere: potrà mandarti una richiesta di contatto.
            </p>
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="send" size={16} /> Scrivi a qualcuno
            </div>
            <form
              class="form"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <TextArea
                label="ID della persona"
                rows={2}
                value={idText}
                onInput={(e) => setIdText((e.target as HTMLTextAreaElement).value)}
                placeholder="XXXXX-XXXXX-XXXXX-…"
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                error={problem}
                hint="Maiuscole, spazi e trattini non contano."
              />
              {known ? (
                <div class="callout">
                  <Icon name="info" size={18} />
                  <div>
                    È già tra i tuoi contatti ({contactName(known)}).{' '}
                    <button type="button" class="link-btn" onClick={() => navigate({ name: 'chat', id: known.id })}>
                      Apri la chat
                    </button>
                  </div>
                </div>
              ) : null}
              <TextArea
                label="Messaggio di presentazione (facoltativo)"
                rows={3}
                value={text}
                maxLength={LIMITS.requestTextChars}
                onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
                hint={`${LIMITS.requestTextChars - text.length} caratteri rimasti.`}
              />
              {guest ? (
                <div class="callout callout-warn">
                  <Icon name="alert" size={18} />
                  <div>Sei un ospite: potrai scambiare solo testo e chi riceve può aver disattivato la ricezione dagli ospiti.</div>
                </div>
              ) : null}
              <Button type="submit" variant="primary" block icon="send" busy={busy} disabled={!decoded || self || !!known}>
                Invia richiesta
              </Button>
            </form>
          </Card>
        </div>
      </div>
    </>
  );
}

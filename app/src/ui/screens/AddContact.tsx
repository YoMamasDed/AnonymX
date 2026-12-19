import { useState } from 'preact/hooks';

import { decodeUserId } from '../../core/identity';
import { parseInviteId } from '../../core/invite';
import { LIMITS } from '../../domain/types';
import { Button, Card, PageBar, TextArea, copyText } from '../components';
import { Icon } from '../icons';
import { QrCode, QrScanner, appInviteLink } from '../qr';
import { attempt, contactName, contacts, engine, navigate, notify, session } from '../state';

export function AddContact({ initialId }: { initialId?: string }) {
  const m = engine();
  const guest = session.value?.isGuest ?? false;
  const [idText, setIdText] = useState(initialId ?? '');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);

  const link = appInviteLink(m.userId);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const normalized = parseInviteId(idText);
  const decoded = normalized ? decodeUserId(normalized) : null;
  const known = decoded ? contacts.value.find((c) => c.id === decoded.fingerprint) : undefined;
  const self = decoded?.fingerprint === m.fingerprint;
  const problem =
    idText.trim() === '' ? null : !decoded ? 'ID o link non valido: controlla di averlo copiato per intero.' : self ? 'Questo è il tuo stesso ID.' : null;

  const copy = async (value: string, ok: string) =>
    notify((await copyText(value)) ? ok : 'Impossibile copiare.', 'info', 2500);

  const share = async () => {
    try {
      await navigator.share({ title: 'AnonymX', text: 'Aggiungimi su AnonymX', url: link });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) notify('Impossibile condividere: copia il link.', 'warn');
    }
  };

  const onDetected = (raw: string): boolean => {
    const id = parseInviteId(raw);
    if (!id) return false;
    setIdText(id);
    setScanning(false);
    notify("Codice letto. Controlla l'ID e invia la richiesta.", 'ok');
    return true;
  };

  const submit = async () => {
    if (!normalized || !decoded || self || known) return;
    setBusy(true);
    const ok = await attempt(() => m.requestContact(normalized, text));
    setBusy(false);
    if (ok) {
      notify("Richiesta inviata. Parte appena l'altra persona è online.", 'ok');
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
              <Icon name="qr" size={16} /> Il tuo invito
            </div>
            <div class="invite-grid">
              <div class="qr-box">
                <QrCode text={link} size={168} label="Codice QR del tuo invito AnonymX" />
              </div>
              <div class="invite-side stack">
                <p class="small muted">
                  Fai inquadrare questo codice o manda il link: chi ti vuole aggiungere arriva alla richiesta di contatto con il tuo ID già compilato.
                </p>
                <div class="invite-link" aria-label="Il tuo link d'invito">
                  {link}
                </div>
                <div class="row" style={{ flexWrap: 'wrap' }}>
                  <Button type="button" icon="link" onClick={() => void copy(link, 'Link copiato.')}>
                    Copia link
                  </Button>
                  {canShare ? (
                    <Button type="button" icon="share" onClick={() => void share()}>
                      Condividi
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>

            <div class="card-title" style={{ marginTop: '18px' }}>
              <Icon name="key" size={16} /> Il tuo ID
            </div>
            <div class="userid" aria-label="Il tuo ID utente">
              {m.userId}
            </div>
            <div class="row" style={{ marginTop: '12px', flexWrap: 'wrap' }}>
              <Button type="button" icon="copy" onClick={() => void copy(m.userId, 'ID copiato.')}>
                Copia ID
              </Button>
            </div>
            <p class="small muted" style={{ marginTop: '12px' }}>
              In alternativa al link puoi condividere questo ID: chi lo riceve può mandarti una richiesta di contatto.
            </p>
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="send" size={16} /> Scrivi a qualcuno
            </div>
            <p class="small muted" style={{ marginBottom: '10px' }}>
              Inquadra il codice QR dell'altra persona, oppure incolla qui il suo ID o il link d'invito che ti ha mandato.
            </p>
            <div class="row" style={{ marginBottom: '12px' }}>
              <Button type="button" icon="camera" onClick={() => setScanning(true)}>
                Scansiona un codice QR
              </Button>
            </div>
            <form
              class="form"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <TextArea
                label="ID o link d'invito della persona"
                rows={2}
                value={idText}
                onInput={(e) => setIdText((e.target as HTMLTextAreaElement).value)}
                placeholder="XXXXX-XXXXX-XXXXX-… oppure https://…/#/add/…"
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                error={problem}
                hint="Maiuscole, spazi e trattini non contano. Va bene anche il link d'invito o il codice QR."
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
      {scanning ? <QrScanner title="Scansiona un invito" onClose={() => setScanning(false)} onDetected={onDetected} /> : null}
    </>
  );
}

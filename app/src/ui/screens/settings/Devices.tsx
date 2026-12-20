import { useEffect, useRef, useState } from 'preact/hooks';

import type { DeviceRecord } from '../../../core/devices';
import { Badge, Button, Card, Modal, Spinner, confirmDialog, copyText, promptDialog } from '../../components';
import { useNow } from '../../hooks';
import { Icon } from '../../icons';
import { QrCode } from '../../qr';
import {
  acceptPairRequest,
  cancelPairingOffer,
  deviceOp,
  devicesLinkState,
  devicesList,
  devicesOnline,
  devicesSelfId,
  notify,
  pairCompleted,
  pairRequests,
  pairingOffer,
  promoteToPrimary,
  rejectPairRequest,
  renameDevice,
  revokeDevice,
  startPairingOffer,
} from '../../state';

function timeLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m >= 1) return `${m} min ${s.toString().padStart(2, '0')} s`;
  return `${s} s`;
}

function clock(at: number): string {
  try {
    return new Date(at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

async function copyValue(value: string, ok: string): Promise<void> {
  notify((await copyText(value)) ? ok : 'Impossibile copiare automaticamente: seleziona il testo e copialo a mano.', 'info', 3000);
}

function PairingModal({ onClose }: { onClose: () => void }) {
  const offer = pairingOffer.value;
  const reqs = pairRequests.value;
  const op = deviceOp.value;
  const now = useNow(1000);
  const sending = op === 'pair-send';
  const expired = offer !== null && now >= offer.expiresAt;
  const done = pairCompleted.value;
  const doneAtOpen = useRef(done).current;

  const close = () => {
    if (sending) return;
    cancelPairingOffer();
    onClose();
  };

  useEffect(() => {
    if (done !== doneAtOpen) onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  const allow = async (r: (typeof reqs)[number]) => {
    if (sending) return;
    const yes = await confirmDialog({
      title: `Collegare «${r.device.name}»?`,
      text: (
        <>
          Il dispositivo riceverà una copia di <strong>messaggi, contatti e impostazioni</strong> dell’account. I dati restano anche qui e potrai rimuoverlo quando vuoi.
        </>
      ),
      confirmLabel: 'Collega',
    });
    if (yes) await acceptPairRequest(r.reqId);
  };

  return (
    <Modal
      title="Collega un dispositivo"
      onClose={close}
      dismissable={!sending}
      wide
      footer={
        sending ? undefined : (
          <Button variant="ghost" onClick={close}>
            Chiudi
          </Button>
        )
      }
    >
      {sending ? (
        <div class="row device-status" role="status" aria-live="polite">
          <Spinner size={18} />
          <span>Invio dei dati al dispositivo… Non chiudere questa finestra.</span>
        </div>
      ) : null}
      {offer && !expired ? (
        <div class="invite-grid">
          <div class="qr-box">
            <QrCode text={offer.link} size={196} label="Codice QR per collegare un altro dispositivo" />
          </div>
          <div class="invite-side stack">
            <p class="small muted">
              Sul nuovo dispositivo apri AnonymX, scegli <b>Collega</b> e inquadra questo codice, oppure copia qui il link o il codice.
            </p>
            <div class="invite-link" aria-label="Link di collegamento">
              {offer.link}
            </div>
            <div class="row device-buttons">
              <Button type="button" size="sm" icon="link" disabled={sending} onClick={() => void copyValue(offer.link, 'Link copiato.')}>
                Copia link
              </Button>
              <Button type="button" size="sm" icon="copy" disabled={sending} onClick={() => void copyValue(offer.code, 'Codice copiato.')}>
                Copia codice
              </Button>
            </div>
            <p class="form-note" role="status">
              Il codice scade tra {timeLeft(offer.expiresAt - now)}
              {clock(offer.expiresAt) ? ` (alle ${clock(offer.expiresAt)})` : ''}. Vale solo per un dispositivo.
            </p>
          </div>
        </div>
      ) : (
        <div class="stack">
          <div class="callout callout-warn">
            <Icon name="alert" size={18} />
            <div>
              {offer ? 'Il codice è scaduto.' : 'Questo codice non è più attivo: è già stato usato o annullato.'} Per collegare un altro dispositivo generane uno nuovo e usalo subito.
            </div>
          </div>
          <div>
            <Button type="button" variant="primary" icon="qr" disabled={sending} onClick={() => startPairingOffer()}>
              Genera un nuovo codice
            </Button>
          </div>
        </div>
      )}

      {reqs.length > 0 ? (
        <>
          <div class="section-title">Richieste in attesa</div>
          <div class="list-group">
            {reqs.map((r) => (
              <div class="device-entry" key={r.reqId}>
                <div class="list-item">
                  <span class="list-item-icon">
                    <Icon name="phone" size={18} />
                  </span>
                  <span class="list-item-text">
                    <span class="list-item-title">{r.device.name}</span>
                    <span class="list-item-sub">{r.device.platform} · ha inserito il tuo codice</span>
                  </span>
                </div>
                <div class="device-actions">
                  <Button type="button" size="sm" variant="primary" icon="check" disabled={sending} onClick={() => void allow(r)}>
                    Consenti
                  </Button>
                  <Button type="button" size="sm" variant="ghost" icon="x" disabled={sending} onClick={() => void rejectPairRequest(r.reqId)}>
                    Rifiuta
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p class="small muted">Quando un dispositivo inserisce il codice, qui compare la sua richiesta: potrai consentirla o rifiutarla.</p>
      )}
    </Modal>
  );
}

function PromoteModal({ target }: { target: DeviceRecord }) {
  return (
    <Modal title="Cambio del dispositivo principale" onClose={() => undefined} dismissable={false}>
      <div class="row device-status" role="status" aria-live="polite">
        <Spinner size={18} />
        <span>
          Copio i dati su <b>{target.name}</b> e lo rendo il principale. Non chiudere questa finestra: a fine copia questo dispositivo resterà collegato in attesa.
        </span>
      </div>
    </Modal>
  );
}

export function DevicesSettings() {
  const list = devicesList.value;
  const online = devicesOnline.value;
  const selfId = devicesSelfId.value;
  const linkState = devicesLinkState.value;
  const op = deviceOp.value;
  const [pairing, setPairing] = useState(false);
  const [promoteTarget, setPromoteTarget] = useState<DeviceRecord | null>(null);
  const self = list.find((d) => d.id === selfId) ?? null;
  const others = list.filter((d) => d.id !== selfId);
  const onlineSet = new Set(online);
  const connected = linkState === 'online';

  const openPairing = () => {
    startPairingOffer();
    setPairing(true);
  };

  const rename = async (d: DeviceRecord) => {
    const name = await promptDialog({
      title: 'Rinomina dispositivo',
      text: <>Il nome serve solo a riconoscerlo nella lista dei tuoi dispositivi.</>,
      label: 'Nome del dispositivo',
      confirmLabel: 'Salva',
    });
    if (name === null) return;
    const ok = await renameDevice(d.id, name);
    if (!ok) notify('Nome non valido: usa da 1 a 40 caratteri.', 'warn');
  };

  const remove = async (d: DeviceRecord) => {
    const yes = await confirmDialog({
      title: `Rimuovere «${d.name}»?`,
      text: (
        <>
          Il dispositivo non potrà più accedere all’account. I dati vengono cancellati da lì appena si collega; se nel frattempo resta offline, i dati già presenti su quel dispositivo non vengono cancellati a distanza.
        </>
      ),
      confirmLabel: 'Rimuovi',
      danger: true,
    });
    if (!yes) return;
    const ok = await revokeDevice(d.id);
    notify(ok ? 'Dispositivo rimosso.' : 'Non riesco a rimuovere il dispositivo. Riprova.', ok ? 'ok' : 'error');
  };

  const promote = async (d: DeviceRecord) => {
    if (op) return;
    const yes = await confirmDialog({
      title: `Rendere «${d.name}» il principale?`,
      text: (
        <>
          I dati dell’account vengono copiati su <strong>{d.name}</strong>, che diventa il dispositivo principale. Questo dispositivo resta collegato in attesa e potrai riprendere il ruolo quando vuoi da lì.
        </>
      ),
      confirmLabel: 'Rendi principale',
    });
    if (!yes) return;
    setPromoteTarget(d);
    try {
      await promoteToPrimary(d.id);
    } finally {
      setPromoteTarget(null);
    }
  };

  return (
    <>
      {!connected ? (
        <div class="callout callout-warn">
          <Icon name="alert" size={18} />
          <div>Questo dispositivo non è connesso al server: per collegare o gestire gli altri dispositivi deve essere online.</div>
        </div>
      ) : null}

      <Card>
        <div class="card-title">
          <Icon name="cpu" size={16} /> Questo dispositivo
        </div>
        <div class="device-self">
          <span class="list-item-icon">
            <Icon name="cpu" size={18} />
          </span>
          <div class="list-item-text">
            <span class="list-item-title">{self?.name ?? 'Dispositivo'}</span>
            <span class="list-item-sub">{self?.platform ?? ''} · principale</span>
          </div>
          {self ? (
            <Button type="button" size="sm" icon="edit" onClick={() => void rename(self)}>
              Rinomina
            </Button>
          ) : null}
        </div>
        <p class="muted small device-note">Da qui controlli tutti i dispositivi collegati all’account: puoi rinominarli, rimuoverli o scegliere quale è il principale.</p>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="link" size={16} /> Collega un dispositivo
        </div>
        <p class="muted small device-note">
          Aggiungi un altro telefono, tablet o computer: riceverà una copia dei dati e resterà in attesa finché non lo renderai il principale. Ogni dispositivo collegato ha una propria identità sul server.
        </p>
        <div>
          <Button type="button" variant="primary" icon="qr" disabled={!connected || op !== null} onClick={openPairing}>
            Collega un dispositivo
          </Button>
        </div>
      </Card>

      <div class="section-title">Dispositivi collegati</div>
      {others.length === 0 ? (
        <Card>
          <p class="muted small device-note">Nessun altro dispositivo collegato. Quando ne colleghi uno compare qui, con il suo stato.</p>
        </Card>
      ) : (
        <div class="list-group">
          {others.map((d) => {
            const isOnline = onlineSet.has(d.id);
            const isPrimary = d.role === 'primary';
            return (
              <div class="device-entry" key={d.id}>
                <div class="list-item">
                  <span class="list-item-icon">
                    <Icon name={isPrimary ? 'cpu' : 'phone'} size={18} />
                  </span>
                  <span class="list-item-text">
                    <span class="list-item-title">
                      {d.name}{' '}
                      {isPrimary ? <Badge tone="accent">Principale</Badge> : <Badge tone={isOnline ? 'ok' : 'neutral'}>{isOnline ? 'Online' : 'Non raggiungibile'}</Badge>}
                    </span>
                    <span class="list-item-sub">
                      {d.platform} · {isPrimary ? 'in uso' : isOnline ? 'collegato, in attesa' : 'collegato, offline'}
                    </span>
                  </span>
                </div>
                <div class="device-actions">
                  {!isPrimary ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      icon="check"
                      disabled={!isOnline || op !== null}
                      title={!isOnline ? 'Il dispositivo deve essere online per diventare principale.' : undefined}
                      onClick={() => void promote(d)}
                    >
                      Rendi principale
                    </Button>
                  ) : null}
                  <Button type="button" size="sm" icon="edit" disabled={op !== null} onClick={() => void rename(d)}>
                    Rinomina
                  </Button>
                  <Button type="button" size="sm" variant="ghost" icon="trash" disabled={op !== null} onClick={() => void remove(d)}>
                    Rimuovi
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div class="callout">
        <Icon name="info" size={18} />
        <div>
          <b>Un dispositivo principale alla volta.</b> Gli altri restano collegati in attesa: i messaggi nuovi arrivano solo sul principale e vengono copiati sugli altri quando ne prendi il ruolo. I file e i media già scaricati restano sul dispositivo che li ha scaricati e non vengono copiati. Un dispositivo rimosso mentre è offline perde i dati appena torna online.
        </div>
      </div>

      {pairing ? <PairingModal onClose={() => setPairing(false)} /> : null}
      {promoteTarget && op === 'promote' ? <PromoteModal target={promoteTarget} /> : null}
    </>
  );
}

import { useState } from 'preact/hooks';

import { formatGuestToken } from '../../core/guest';
import { Button, Modal, Switch, copyText } from '../components';
import { Icon } from '../icons';
import { notify } from '../state';

/**
 * Il token ospite è il solo modo di rientrare con la stessa identità: la prima volta
 * non si può chiudere senza averlo salvato.
 */
export function GuestTokenModal({ token, first, onClose }: { token: string; first: boolean; onClose: () => void }) {
  const [saved, setSaved] = useState(!first);
  const groups = formatGuestToken(token).split('-');
  return (
    <Modal
      title="Il tuo token ospite"
      onClose={onClose}
      dismissable={saved}
      footer={
        <Button variant="primary" disabled={!saved} onClick={onClose}>
          {first ? 'L\'ho salvato' : 'Chiudi'}
        </Button>
      }
    >
      <p class="modal-text">
        È l'unico modo di rientrare con <strong>la stessa identità</strong> (stesso nome e stesso ID). Non è salvato da nessuna parte: chi lo ha può spacciarsi per te,
        quindi tienilo come una password.
      </p>
      <div class="token-grid" aria-label="Token ospite">
        {groups.map((g, i) => (
          <span key={i}>{g}</span>
        ))}
      </div>
      <div class="row">
        <Button icon="copy" onClick={async () => notify((await copyText(token)) ? 'Token copiato.' : 'Impossibile copiare.', 'info', 2500)}>
          Copia
        </Button>
      </div>
      <div class="callout callout-warn">
        <Icon name="alert" size={18} />
        <div>Chiudendo la scheda i contatti e le chat di un ospite spariscono: non resta nulla sul dispositivo. Con il token riavrai solo l'identità.</div>
      </div>
      {first ? <Switch checked={saved} onChange={setSaved} label="Ho salvato il token" /> : null}
    </Modal>
  );
}

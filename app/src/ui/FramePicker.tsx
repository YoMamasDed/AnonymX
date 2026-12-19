import { useMemo, useState } from 'preact/hooks';

import { Avatar, Button, FrameArt, Modal, Segmented } from './components';
import { FRAMES, findFrame, type ProfileFrame } from './frames';
import { Icon } from './icons';

type Tab = 'normal' | 'animated';

export function FramePicker({
  current,
  pfp,
  avatarId,
  busy,
  onCancel,
  onSave,
}: {
  current: string;
  pfp: string | null;
  avatarId: string;
  busy: boolean;
  onCancel: () => void;
  onSave: (id: string | null) => void;
}) {
  const [tab, setTab] = useState<Tab>(() => (current.startsWith('a-') ? 'animated' : 'normal'));
  const [selected, setSelected] = useState<string>(current);
  const list = useMemo<readonly ProfileFrame[]>(() => FRAMES.filter((f) => f.animated === (tab === 'animated')), [tab]);
  const def = findFrame(selected);
  const changed = selected !== current;

  return (
    <Modal
      title="Scegli una cornice"
      onClose={onCancel}
      dismissable={!busy}
      wide
      footer={
        <>
          <Button variant="ghost" disabled={busy || current === ''} onClick={() => onSave(null)}>
            Nessuna cornice
          </Button>
          <span class="grow" />
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Annulla
          </Button>
          <Button variant="primary" busy={busy} disabled={!changed || selected === ''} onClick={() => onSave(selected || null)}>
            Applica
          </Button>
        </>
      }
    >
      <div class="frame-picker">
        <div class="frame-picker-top">
          <Avatar id={avatarId} size={104} src={pfp} frame={selected || null} />
          <div class="frame-picker-info">
            <div class="frame-picker-name">{def ? def.name : 'Nessuna cornice'}</div>
            <p class="small muted">
              {def ? (def.animated ? 'Cornice animata.' : 'Cornice statica.') : 'Il tuo avatar senza decorazioni.'}
            </p>
            <Segmented<Tab>
              label="Tipo di cornice"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'normal', label: 'Normali' },
                { value: 'animated', label: 'Animate' },
              ]}
            />
          </div>
        </div>

        <div class="frame-grid" role="radiogroup" aria-label={tab === 'animated' ? 'Cornici animate' : 'Cornici normali'}>
          {list.map((f) => (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={selected === f.id}
              aria-label={f.name}
              title={f.name}
              class={`frame-tile${selected === f.id ? ' is-active' : ''}`}
              onClick={() => setSelected(f.id)}
            >
              <span class="frame-tile-art">
                <span class="frame-tile-face" />
                <FrameArt id={f.id} />
              </span>
              <span class="frame-tile-name">{f.name}</span>
            </button>
          ))}
        </div>

        <p class="small muted">
          <Icon name="info" size={13} /> Le cornici sono visibili solo agli Amici reciproci, insieme a foto profilo e banner.
        </p>
      </div>
    </Modal>
  );
}

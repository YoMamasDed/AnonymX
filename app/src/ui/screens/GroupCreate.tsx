import { useState } from 'preact/hooks';

import { bs, type Bytes } from '../../core/bytes';
import { GROUP_COLORS, GROUP_ICONS, GROUP_LIMITS, type GroupChannelKind } from '../../domain/groups';
import { Badge, Button, Card, IconButton, Switch, TextArea, TextInput } from '../components';
import { GroupAvatar, GroupColorPicker, GroupIconPicker } from '../group-ui';
import { useBytesUrl } from '../hooks';
import { Icon } from '../icons';
import { prepareImage } from '../image';
import { ContactAvatar } from '../parts';
import { attempt, contactName, contacts, engine, navigate, notify } from '../state';

type Picture = { mime: string; data: Bytes };

export function GroupCreate() {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<string>(GROUP_ICONS[0]);
  const [color, setColor] = useState<string>(GROUP_COLORS[0]);
  const [pic, setPic] = useState<Picture | null>(null);
  const [busyPic, setBusyPic] = useState(false);
  const [includeAnnouncements, setIncludeAnnouncements] = useState(true);
  const [includeIdeas, setIncludeIdeas] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const picUrl = useBytesUrl(pic);
  const eligible = contacts.value.filter((c) => c.state === 'active' && c.kind !== 'guest');

  async function pickImage(file: File) {
    if (busyPic) return;
    setBusyPic(true);
    await attempt(async () => {
      const img = await prepareImage(file, 'group');
      setPic({ mime: img.mime, data: bs(img.data) });
    });
    setBusyPic(false);
  }

  function toggleMember(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onSubmit(e: Event) {
    e.preventDefault();
    if (!name.trim()) {
      notify('Inserisci un nome per il gruppo.', 'warn');
      return;
    }
    setBusy(true);
    const initialChannels: Array<{ name: string; topic?: string; kind?: GroupChannelKind }> = [
      { name: 'generale', topic: 'Chat principale del gruppo', kind: 'text' },
    ];
    if (includeAnnouncements) {
      initialChannels.push({ name: 'annunci', topic: 'Solo proprietario e admin possono scrivere qui', kind: 'announcements' });
    }
    if (includeIdeas) {
      initialChannels.push({ name: 'idee', topic: 'Proposte, sondaggi e discussioni', kind: 'forum' });
    }
    let createdId = '';
    const ok = await attempt(async () => {
      const g = await engine().createGroup({
        name: name.trim(),
        description: description.trim(),
        icon,
        color,
        pic: pic ? { mime: pic.mime, data: pic.data } : null,
        memberIds: [...selected],
        initialChannels,
      });
      createdId = g.id;
    });
    setBusy(false);
    if (ok && createdId) {
      notify('Gruppo creato.', 'ok');
      navigate({ name: 'group', id: createdId });
    }
  }

  return (
    <div class="page">
      <header class="topbar">
        <IconButton icon="back" label="Indietro" onClick={() => navigate({ name: 'chats' })} />
        <h2 class="topbar-title">Nuovo gruppo</h2>
      </header>

      <div class="page-scroll">
        <form class="stack" style={{ gap: '16px', maxWidth: '580px', margin: '0 auto' }} onSubmit={onSubmit}>
          <Card>
            <div class="grp-preview">
              <GroupAvatar icon={icon} color={color} src={picUrl} large />
              <div class="grp-preview-text">
                <div class="grp-preview-name">{name.trim() || 'Nome del gruppo'}</div>
                <div class="small muted truncate">{description.trim() || 'Gruppo cifrato end-to-end'}</div>
              </div>
            </div>

            <div class="stack" style={{ gap: '14px' }}>
              <TextInput
                label="Nome"
                placeholder="Es. Team Progetto, Amici, Circolo..."
                maxLength={GROUP_LIMITS.maxNameChars}
                value={name}
                onInput={(e) => setName((e.target as HTMLInputElement).value)}
                required
              />
              <TextArea
                label="Descrizione (opzionale)"
                placeholder="Di cosa parla questo gruppo?"
                rows={2}
                maxLength={GROUP_LIMITS.maxDescChars}
                value={description}
                onInput={(e) => setDescription((e.target as HTMLTextAreaElement).value)}
              />

              <div class="field">
                <span class="field-label">Icona</span>
                <GroupIconPicker
                  value={icon}
                  onChange={(next) => {
                    setIcon(next);
                    setPic(null);
                  }}
                  picUrl={picUrl}
                  onPickImage={(file) => void pickImage(file)}
                  onClearImage={() => setPic(null)}
                  busy={busyPic}
                />
              </div>

              <div class="field">
                <span class="field-label">Colore</span>
                <GroupColorPicker value={color} onChange={setColor} />
              </div>
            </div>
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="hash" size={16} /> Canali iniziali
            </div>
            <div class="stack" style={{ gap: '10px' }}>
              <div class="row" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 500 }}>#generale</div>
                  <div class="small muted">Chat principale aperta a tutti i membri.</div>
                </div>
                <Badge tone="accent">Sempre attivo</Badge>
              </div>
              <Switch
                checked={includeAnnouncements}
                onChange={setIncludeAnnouncements}
                label="#annunci"
                description="Canale in sola lettura per comunicazioni importanti (scrivono solo admin e proprietario)."
              />
              <Switch
                checked={includeIdeas}
                onChange={setIncludeIdeas}
                label="#idee"
                description="Spazio dedicato a proposte, discussioni e sondaggi."
              />
            </div>
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="users" size={16} /> Membri ({selected.size} selezionati)
            </div>
            {eligible.length === 0 ? (
              <p class="small muted">
                Non hai ancora contatti standard in rubrica. Puoi comunque creare il gruppo ora e aggiungere persone in seguito dalle impostazioni del gruppo.
              </p>
            ) : (
              <div class="stack" style={{ gap: '6px' }}>
                {eligible.map((c) => {
                  const on = selected.has(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      class={`grp-member-pick${on ? ' is-selected' : ''}`}
                      onClick={() => toggleMember(c.id)}
                    >
                      <ContactAvatar contact={c} size={34} />
                      <span class="truncate" style={{ flex: 1, textAlign: 'left', fontWeight: 500 }}>
                        {contactName(c)}
                      </span>
                      <span class={`grp-check${on ? ' is-on' : ''}`} aria-hidden="true">
                        {on ? <Icon name="check" size={14} /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          <Button type="submit" variant="primary" block busy={busy} disabled={!name.trim()}>
            <Icon name="users" size={18} /> Crea gruppo cifrato
          </Button>
        </form>
      </div>
    </div>
  );
}

import { useState } from 'preact/hooks';

import { GROUP_COLORS, GROUP_ICONS, GROUP_LIMITS, type GroupChannelKind } from '../../domain/groups';
import { Badge, Button, Card, IconButton, Switch, TextArea, TextInput } from '../components';
import { Icon } from '../icons';
import { ContactAvatar } from '../parts';
import { attempt, contactName, contacts, engine, navigate, notify } from '../state';

export function GroupCreate() {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<string>(GROUP_ICONS[0]);
  const [color, setColor] = useState<string>(GROUP_COLORS[0]);
  const [includeAnnouncements, setIncludeAnnouncements] = useState(true);
  const [includeIdeas, setIncludeIdeas] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const eligible = contacts.value.filter((c) => c.state === 'active' && c.kind !== 'guest');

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
            <div class="row" style={{ gap: '14px', alignItems: 'center', marginBottom: '14px' }}>
              <span class="grp-avatar grp-avatar-lg" style={{ background: color }} aria-hidden="true">
                {icon}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{name.trim() || 'Nome del gruppo'}</div>
                <div class="small muted truncate">{description.trim() || 'Gruppo cifrato end-to-end con canali, ruoli e sondaggi.'}</div>
              </div>
            </div>

            <div class="stack" style={{ gap: '12px' }}>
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

              <div>
                <div class="field-label" style={{ marginBottom: '6px' }}>Icona</div>
                <div class="grp-picker">
                  {GROUP_ICONS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      class={`grp-pick-btn${icon === em ? ' is-selected' : ''}`}
                      onClick={() => setIcon(em)}
                      aria-label={`Scegli icona ${em}`}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div class="field-label" style={{ marginBottom: '6px' }}>Colore</div>
                <div class="grp-picker">
                  {GROUP_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      class={`grp-color-btn${color === c ? ' is-selected' : ''}`}
                      style={{ background: c }}
                      onClick={() => setColor(c)}
                      aria-label={`Scegli colore ${c}`}
                    />
                  ))}
                </div>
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

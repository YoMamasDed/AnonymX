import { useState } from 'preact/hooks';

import { bs, type Bytes } from '../../core/bytes';
import {
  GROUP_COLORS,
  GROUP_ICONS,
  GROUP_LIMITS,
  ROLE_LABEL,
  canManageGroup,
  type GroupChannelKind,
  type GroupRole,
} from '../../domain/groups';
import { Badge, Button, Card, Empty, IconButton, Switch, TextArea, TextInput, confirmDialog } from '../components';
import { GroupAvatar, GroupColorPicker, GroupIconPicker } from '../group-ui';
import { useBytesUrl, useGroupImage } from '../hooks';
import { Icon } from '../icons';
import { prepareImage } from '../image';
import { ContactAvatar } from '../parts';
import { attempt, contactName, contacts, engine, groups, navigate, notify, session } from '../state';

type Picture = { mime: string; data: Bytes };

const TTL_OPTIONS = [
  { label: 'Mai', value: 0 },
  { label: '5 minuti', value: 300 },
  { label: '1 ora', value: 3600 },
  { label: '24 ore', value: 86_400 },
  { label: '7 giorni', value: 7 * 86_400 },
] as const;

const SLOWMODE_OPTIONS = [
  { label: 'Spenta', value: 0 },
  { label: '5 secondi', value: 5 },
  { label: '15 secondi', value: 15 },
  { label: '30 secondi', value: 30 },
  { label: '1 minuto', value: 60 },
] as const;

export function GroupInfo({ id }: { id: string }) {
  const g = groups.value.find((x) => x.id === id);
  const selfId = session.value?.messenger.fingerprint ?? '';
  const me = g?.members.find((m) => m.id === selfId);
  const isAdmin = canManageGroup(me?.role);
  const isOwner = me?.role === 'owner';

  const [name, setName] = useState(g?.name ?? '');
  const [description, setDescription] = useState(g?.description ?? '');
  const [icon, setIcon] = useState(g?.icon ?? GROUP_ICONS[0]);
  const [color, setColor] = useState(g?.color ?? GROUP_COLORS[0]);
  const [picDraft, setPicDraft] = useState<Picture | null | undefined>(undefined);
  const [busyPic, setBusyPic] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const storedPic = useGroupImage(id, !!g?.hasPic, g?.rev ?? 0);
  const draftPicUrl = useBytesUrl(picDraft === undefined ? undefined : picDraft);
  const previewPic = picDraft === undefined ? storedPic : draftPicUrl;

  const [newChName, setNewChName] = useState('');
  const [newChTopic, setNewChTopic] = useState('');
  const [newChKind, setNewChKind] = useState<GroupChannelKind>('text');
  const [newChSlow, setNewChSlow] = useState(0);
  const [newChTtl, setNewChTtl] = useState(0);
  const [creatingCh, setCreatingCh] = useState(false);

  const [customRoleEdit, setCustomRoleEdit] = useState<Record<string, string>>({});

  if (!g) {
    return (
      <div class="page">
        <header class="topbar">
          <IconButton icon="back" label="Indietro" onClick={() => navigate({ name: 'chats' })} />
          <h2 class="topbar-title">Gruppo</h2>
        </header>
        <Empty icon="users" title="Gruppo non trovato" />
      </div>
    );
  }

  const memberIds = new Set(g.members.map((m) => m.id));
  const addableContacts = contacts.value.filter((c) => c.state === 'active' && c.kind !== 'guest' && !memberIds.has(c.id));

  async function saveMeta(e: Event) {
    e.preventDefault();
    setSavingMeta(true);
    const ok = await attempt(() =>
      engine().updateGroup(id, {
        name: name.trim(),
        description: description.trim(),
        icon,
        color,
        ...(picDraft !== undefined ? { pic: picDraft } : {}),
      }),
    );
    setSavingMeta(false);
    if (ok) {
      setPicDraft(undefined);
      notify('Gruppo aggiornato.', 'ok');
    }
  }

  async function pickImage(file: File) {
    if (busyPic) return;
    setBusyPic(true);
    await attempt(async () => {
      const img = await prepareImage(file, 'group');
      setPicDraft({ mime: img.mime, data: bs(img.data) });
    });
    setBusyPic(false);
  }

  async function handleCreateChannel(e: Event) {
    e.preventDefault();
    if (!newChName.trim()) return;
    setCreatingCh(true);
    const ok = await attempt(() =>
      engine().createGroupChannel(id, {
        name: newChName.trim(),
        topic: newChTopic.trim(),
        kind: newChKind,
        slowmodeSec: newChSlow,
        ttlSec: newChTtl,
      }),
    );
    setCreatingCh(false);
    if (ok) {
      setNewChName('');
      setNewChTopic('');
      setNewChKind('text');
      setNewChSlow(0);
      setNewChTtl(0);
      notify('Canale creato.', 'ok');
    }
  }

  async function handleLeave() {
    const ok = await confirmDialog({
      title: `Uscire da «${g!.name}»?`,
      text: 'I messaggi del gruppo verranno rimossi da questo dispositivo e gli altri membri verranno avvisati.',
      confirmLabel: 'Esci dal gruppo',
      danger: true,
    });
    if (!ok) return;
    const done = await attempt(() => engine().leaveGroup(id));
    if (done) {
      notify('Hai lasciato il gruppo.', 'info');
      navigate({ name: 'chats' }, true);
    }
  }

  return (
    <div class="page">
      <header class="topbar">
        <IconButton icon="back" label="Torna al gruppo" onClick={() => navigate({ name: 'group', id })} />
        <h2 class="topbar-title truncate">Impostazioni gruppo</h2>
      </header>

      <div class="page-scroll">
        <div class="stack" style={{ gap: '16px', maxWidth: '640px', margin: '0 auto' }}>
          <Card>
            <div class="row" style={{ gap: '14px', alignItems: 'center' }}>
              <GroupAvatar icon={isAdmin ? icon : g.icon} color={isAdmin ? color : g.color} src={isAdmin ? previewPic : storedPic} large />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '18px', fontWeight: 700 }}>{g.name}</div>
                <div class="small muted">
                  {g.members.length} {g.members.length === 1 ? 'membro' : 'membri'} · {g.channels.length} {g.channels.length === 1 ? 'canale' : 'canali'}
                </div>
                {g.description ? <p class="small" style={{ marginTop: '6px' }}>{g.description}</p> : null}
              </div>
            </div>

            {isAdmin ? (
              <form class="stack" style={{ gap: '10px', marginTop: '14px', paddingTop: '14px', borderTop: '1px solid var(--border)' }} onSubmit={saveMeta}>
                <TextInput
                  label="Nome del gruppo"
                  maxLength={GROUP_LIMITS.maxNameChars}
                  value={name}
                  onInput={(e) => setName((e.target as HTMLInputElement).value)}
                />
                <TextArea
                  label="Descrizione"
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
                      setPicDraft(null);
                    }}
                    picUrl={previewPic}
                    onPickImage={(file) => void pickImage(file)}
                    onClearImage={() => setPicDraft(null)}
                    busy={busyPic}
                  />
                </div>
                <div class="field">
                  <span class="field-label">Colore</span>
                  <GroupColorPicker value={color} onChange={setColor} />
                </div>
                <Button type="submit" variant="primary" size="sm" busy={savingMeta}>
                  Salva modifiche
                </Button>
              </form>
            ) : null}
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="hash" size={16} /> Canali ({g.channels.length})
            </div>
            <div class="stack" style={{ gap: '8px' }}>
              {g.channels.map((ch) => (
                <div key={ch.id} class="grp-ch-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div class="row" style={{ gap: '6px', alignItems: 'center' }}>
                      <Icon name={ch.kind === 'announcements' ? 'megaphone' : 'hash'} size={15} />
                      <span style={{ fontWeight: 600 }}>{ch.name}</span>
                      {ch.kind === 'announcements' ? <Badge tone="warn">Annunci</Badge> : null}
                      {ch.kind === 'forum' ? <Badge tone="accent">Forum</Badge> : null}
                      {ch.slowmodeSec > 0 ? <Badge>{ch.slowmodeSec}s lento</Badge> : null}
                      {ch.ttlSec > 0 ? <Badge>TTL</Badge> : null}
                    </div>
                    {ch.topic ? <div class="small muted truncate">{ch.topic}</div> : null}
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'group', id, channelId: ch.id })}>
                    Apri
                  </Button>
                  {isAdmin && g.channels.length > 1 ? (
                    <IconButton
                      icon="trash"
                      label={`Elimina #${ch.name}`}
                      onClick={() =>
                        void (async () => {
                          const ok = await confirmDialog({
                            title: `Eliminare #${ch.name}?`,
                            text: 'Il canale verrà rimosso per tutti i membri del gruppo.',
                            confirmLabel: 'Elimina',
                            danger: true,
                          });
                          if (ok) await attempt(() => engine().deleteGroupChannel(id, ch.id));
                        })()
                      }
                    />
                  ) : null}
                </div>
              ))}
            </div>

            {isAdmin ? (
              <form class="stack" style={{ gap: '10px', marginTop: '14px', paddingTop: '14px', borderTop: '1px solid var(--border)' }} onSubmit={handleCreateChannel}>
                <div style={{ fontWeight: 600, fontSize: '14px' }}>Aggiungi un canale</div>
                <TextInput
                  label="Nome canale"
                  placeholder="es. musica, progetti, regole"
                  maxLength={GROUP_LIMITS.maxChannelNameChars}
                  value={newChName}
                  onInput={(e) => setNewChName((e.target as HTMLInputElement).value)}
                />
                <TextInput
                  label="Argomento (opzionale)"
                  placeholder="Breve descrizione del canale"
                  maxLength={GROUP_LIMITS.maxTopicChars}
                  value={newChTopic}
                  onInput={(e) => setNewChTopic((e.target as HTMLInputElement).value)}
                />
                <div class="grp-grid-3">
                  <label class="field">
                    <span class="field-label">Tipo</span>
                    <select class="input" value={newChKind} onChange={(e) => setNewChKind((e.target as HTMLSelectElement).value as GroupChannelKind)}>
                      <option value="text">Testo</option>
                      <option value="announcements">Annunci (solo admin)</option>
                      <option value="forum">Discussioni</option>
                    </select>
                  </label>
                  <label class="field">
                    <span class="field-label">Modalità lenta</span>
                    <select class="input" value={String(newChSlow)} onChange={(e) => setNewChSlow(Number((e.target as HTMLSelectElement).value))}>
                      {SLOWMODE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </label>
                  <label class="field">
                    <span class="field-label">Scomparsa messaggi</span>
                    <select class="input" value={String(newChTtl)} onChange={(e) => setNewChTtl(Number((e.target as HTMLSelectElement).value))}>
                      {TTL_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <Button type="submit" variant="primary" size="sm" busy={creatingCh} disabled={!newChName.trim()}>
                  <Icon name="plus" size={16} /> Crea canale
                </Button>
              </form>
            ) : null}
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="users" size={16} /> Membri e ruoli ({g.members.length})
            </div>
            <div class="stack" style={{ gap: '10px' }}>
              {g.members.map((m) => {
                const isMe = m.id === selfId;
                const canEditRole = isAdmin && m.role !== 'owner' && (isOwner || m.role !== 'admin');
                const draftTag = customRoleEdit[m.id] ?? m.customRole ?? '';
                return (
                  <div key={m.id} class="grp-member-row">
                    <div class="row" style={{ gap: '10px', alignItems: 'center', flex: 1, minWidth: 0 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div class="row" style={{ gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600 }}>{m.name}{isMe ? ' (tu)' : ''}</span>
                          <Badge tone={m.role === 'owner' ? 'accent' : m.role === 'admin' ? 'ok' : m.role === 'mod' ? 'warn' : 'neutral'}>
                            {ROLE_LABEL[m.role]}
                          </Badge>
                          {m.customRole ? <Badge>{m.customRole}</Badge> : null}
                        </div>
                      </div>
                    </div>

                    {canEditRole || (isOwner && isMe) ? (
                      <div class="row" style={{ gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                        {canEditRole ? (
                          <select
                            class="input grp-role-select"
                            aria-label={`Ruolo di ${m.name}`}
                            value={m.role}
                            onChange={(e) => {
                              const nextRole = (e.target as HTMLSelectElement).value as GroupRole;
                              void attempt(() => engine().setGroupMemberRole(id, m.id, nextRole, m.customRole));
                            }}
                          >
                            {isOwner ? <option value="admin">Admin</option> : null}
                            <option value="mod">Mod</option>
                            <option value="member">Membro</option>
                          </select>
                        ) : null}
                        <input
                          class="input grp-tag-input"
                          placeholder="Etichetta (es. Dev)"
                          maxLength={GROUP_LIMITS.maxCustomRoleChars}
                          value={draftTag}
                          onInput={(e) => setCustomRoleEdit((prev) => ({ ...prev, [m.id]: (e.target as HTMLInputElement).value }))}
                          onBlur={() => {
                            if (draftTag.trim() !== (m.customRole ?? '')) {
                              void attempt(() => engine().setGroupMemberRole(id, m.id, m.role, draftTag.trim()));
                            }
                          }}
                        />
                        {canEditRole && !isMe ? (
                          <IconButton
                            icon="x"
                            label={`Rimuovi ${m.name}`}
                            onClick={() => void attempt(() => engine().removeGroupMember(id, m.id))}
                          />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {isAdmin && addableContacts.length > 0 ? (
              <div class="stack" style={{ gap: '8px', marginTop: '14px', paddingTop: '14px', borderTop: '1px solid var(--border)' }}>
                <div style={{ fontWeight: 600, fontSize: '14px' }}>Aggiungi contatti</div>
                {addableContacts.map((c) => (
                  <div key={c.id} class="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <div class="row" style={{ gap: '8px', alignItems: 'center', minWidth: 0 }}>
                      <ContactAvatar contact={c} size={30} />
                      <span class="truncate">{contactName(c)}</span>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => void attempt(() => engine().addGroupMember(id, c.id))}>
                      <Icon name="plus" size={14} /> Aggiungi
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </Card>

          <Card>
            <div class="stack" style={{ gap: '12px' }}>
              <Switch
                checked={g.muted}
                onChange={(v) => void attempt(() => engine().setGroupMuted(id, v))}
                label="Silenzia gruppo"
                description="I messaggi continuano ad arrivare, ma non aumentano il contatore globale."
              />
              <Button variant="danger" onClick={handleLeave}>
                <Icon name="logout" size={16} /> Esci dal gruppo
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

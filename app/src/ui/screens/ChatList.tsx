import { useMemo, useState } from 'preact/hooks';

import type { Group } from '../../domain/groups';
import type { Contact } from '../../domain/types';
import { Avatar, Badge, Button, Empty, IconButton } from '../components';
import { listTime } from '../format';
import { GroupAvatar } from '../group-ui';
import { useGroupImage, useOwnFrame, useOwnImage } from '../hooks';
import { Icon } from '../icons';
import { ConnectionStatus, ContactAvatar, LevelBadge } from '../parts';
import { contactName, contacts, groups, incoming, navigate, ownProfile, route, session, t } from '../state';

type ListTab = 'all' | 'chats' | 'groups';

function matchesContact(c: Contact, q: string): boolean {
  if (q === '') return true;
  const needle = q.toLocaleLowerCase();
  return contactName(c).toLocaleLowerCase().includes(needle) || c.name.toLocaleLowerCase().includes(needle);
}

function matchesGroup(g: Group, q: string): boolean {
  if (q === '') return true;
  const needle = q.toLocaleLowerCase();
  return (
    g.name.toLocaleLowerCase().includes(needle) ||
    g.description.toLocaleLowerCase().includes(needle) ||
    g.channels.some((ch) => ch.name.toLocaleLowerCase().includes(needle))
  );
}

function ContactRow({ c, active }: { c: Contact; active: boolean }) {
  const unread = c.unread > 0 && c.state === 'active';
  return (
    <button
      type="button"
      class={`chat-row${active ? ' is-active' : ''}${unread ? ' is-unread' : ''}`}
      onClick={() => navigate({ name: 'chat', id: c.id })}
      aria-current={active ? 'true' : undefined}
    >
      <ContactAvatar contact={c} />
      <span class="chat-row-body">
        <span class="chat-row-top">
          <span class="chat-row-name truncate">{contactName(c)}</span>
          {c.verified ? <Icon name="shieldCheck" size={15} class="ok-icon" /> : null}
          <span class="chat-row-time">{c.lastActivityAt > 0 ? listTime(c.lastActivityAt) : ''}</span>
        </span>
        <span class="chat-row-bottom">
          <span class="chat-row-preview truncate">
            {c.state === 'blocked'
              ? 'Bloccato'
              : c.pendingWipe?.initiator === 'them'
                ? 'Chiede di cancellare la chat'
                : c.pendingLevel?.initiator === 'them'
                  ? 'Chiede di aumentare il livello di fiducia'
                  : c.lastPreview || 'Nessun messaggio'}
          </span>
          {c.state === 'blocked' ? (
            <Badge tone="danger">Bloccato</Badge>
          ) : unread ? (
            <span class="count" aria-label={`${c.unread} non letti`}>
              {c.unread > 99 ? '99+' : c.unread}
            </span>
          ) : c.kind === 'guest' || c.levelIGive !== 'unknown' ? (
            <LevelBadge contact={c} />
          ) : null}
        </span>
      </span>
    </button>
  );
}

function GroupRow({ g, active }: { g: Group; active: boolean }) {
  const unread = g.unread > 0;
  const pic = useGroupImage(g.id, !!g.hasPic, g.rev);
  return (
    <button
      type="button"
      class={`chat-row${active ? ' is-active' : ''}${unread && !g.muted ? ' is-unread' : ''}`}
      onClick={() => navigate({ name: 'group', id: g.id })}
      aria-current={active ? 'true' : undefined}
    >
      <GroupAvatar icon={g.icon} color={g.color} src={pic} />
      <span class="chat-row-body">
        <span class="chat-row-top">
          <span class="chat-row-name truncate">{g.name}</span>
          {g.muted ? <Icon name="bellOff" size={14} class="muted" /> : null}
          <span class="chat-row-time">{g.lastActivityAt > 0 ? listTime(g.lastActivityAt) : ''}</span>
        </span>
        <span class="chat-row-bottom">
          <span class="chat-row-preview truncate">{g.lastPreview || `${g.channels.length} canali · ${g.members.length} membri`}</span>
          {unread ? (
            <span class={`count${g.muted ? ' is-muted' : ''}`} aria-label={`${g.unread} non letti`}>
              {g.unread > 99 ? '99+' : g.unread}
            </span>
          ) : (
            <Badge>{g.channels.length} ch</Badge>
          )}
        </span>
      </span>
    </button>
  );
}

type FeedItem =
  | { kind: 'contact'; c: Contact; at: number; blocked: boolean }
  | { kind: 'group'; g: Group; at: number; blocked: false };

export function ChatList() {
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<ListTab>('all');
  const r = route.value;
  const activeContactId = r.name === 'chat' || r.name === 'contact' ? r.id : null;
  const activeGroupId = r.name === 'group' || r.name === 'group-info' ? r.id : null;
  const profile = ownProfile.value;
  const s = session.value;
  const isGuest = s?.kind === 'guest';
  const mePfp = useOwnImage('pfp');
  const meFrame = useOwnFrame();
  const requestCount = incoming.value.length;

  const items = useMemo<FeedItem[]>(() => {
    const q = filter.trim();
    const out: FeedItem[] = [];
    if (tab === 'all' || tab === 'chats') {
      for (const c of contacts.value) {
        if (matchesContact(c, q)) out.push({ kind: 'contact', c, at: c.lastActivityAt, blocked: c.state === 'blocked' });
      }
    }
    if (!isGuest && (tab === 'all' || tab === 'groups')) {
      for (const g of groups.value) {
        if (matchesGroup(g, q)) out.push({ kind: 'group', g, at: g.lastActivityAt, blocked: false });
      }
    }
    out.sort((a, b) => Number(a.blocked) - Number(b.blocked) || b.at - a.at);
    return out;
  }, [contacts.value, groups.value, filter, tab, isGuest]);

  const totalCount = contacts.value.length + (isGuest ? 0 : groups.value.length);

  return (
    <>
      <header class="topbar">
        <button type="button" class="me" onClick={() => navigate({ name: 'settings', section: 'profile' })} aria-label="Il mio profilo e le impostazioni">
          <Avatar id={s?.messenger.fingerprint ?? 'me'} size={40} src={mePfp} frame={meFrame} />
          <span class="me-text">
            <span class="me-name truncate">{profile?.name ?? ''}</span>
            <ConnectionStatus />
          </span>
        </button>
        <div class="row" style={{ gap: '0' }}>
          <IconButton icon="inbox" label={requestCount > 0 ? `${t('nav.requests')} (${requestCount})` : t('nav.requests')} onClick={() => navigate({ name: 'requests' })}>
            {requestCount > 0 ? <span class="dot">{requestCount}</span> : null}
          </IconButton>
          {!isGuest ? <IconButton icon="users" label={t('nav.newGroup')} onClick={() => navigate({ name: 'group-new' })} /> : null}
          <IconButton icon="plus" label={t('nav.addContact')} onClick={() => navigate({ name: 'add' })} />
          <IconButton icon="sliders" label={t('nav.settings')} onClick={() => navigate({ name: 'settings', section: 'menu' })} />
        </div>
      </header>

      {!isGuest && totalCount > 0 ? (
        <div class="list-tabs" role="tablist" aria-label="Filtra conversazioni">
          <button type="button" role="tab" aria-selected={tab === 'all'} class={`list-tab${tab === 'all' ? ' is-active' : ''}`} onClick={() => setTab('all')}>
            {t('nav.all')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'chats'} class={`list-tab${tab === 'chats' ? ' is-active' : ''}`} onClick={() => setTab('chats')}>
            {t('nav.chats')} ({contacts.value.length})
          </button>
          <button type="button" role="tab" aria-selected={tab === 'groups'} class={`list-tab${tab === 'groups' ? ' is-active' : ''}`} onClick={() => setTab('groups')}>
            {t('nav.groups')} ({groups.value.length})
          </button>
        </div>
      ) : null}

      {totalCount > 3 ? (
        <div class="search">
          <input
            class="input"
            type="search"
            placeholder={t('nav.search')}
            aria-label={t('nav.search')}
            value={filter}
            onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
            autocomplete="off"
            spellcheck={false}
          />
        </div>
      ) : null}

      <nav class="chat-list" aria-label="Conversazioni">
        {totalCount === 0 ? (
          <Empty icon="users" title="Nessuna conversazione">
            <div class="stack" style={{ gap: '10px', alignItems: 'center' }}>
              <span>Aggiungi un contatto con il suo ID oppure crea il tuo primo gruppo cifrato.</span>
              {!isGuest ? (
                <Button variant="primary" size="sm" onClick={() => navigate({ name: 'group-new' })}>
                  <Icon name="users" size={16} /> Crea un gruppo
                </Button>
              ) : null}
            </div>
          </Empty>
        ) : items.length === 0 ? (
          <Empty icon="search" title={tab === 'groups' ? 'Nessun gruppo' : 'Nessun risultato'}>
            {tab === 'groups' && !isGuest ? (
              <Button variant="primary" size="sm" onClick={() => navigate({ name: 'group-new' })}>
                <Icon name="plus" size={16} /> Crea un gruppo
              </Button>
            ) : null}
          </Empty>
        ) : (
          items.map((item) =>
            item.kind === 'contact' ? (
              <ContactRow key={`c:${item.c.id}`} c={item.c} active={item.c.id === activeContactId} />
            ) : (
              <GroupRow key={`g:${item.g.id}`} g={item.g} active={item.g.id === activeGroupId} />
            ),
          )
        )}
      </nav>
    </>
  );
}

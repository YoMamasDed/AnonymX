import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import {
  GROUP_LIMITS,
  QUICK_REACTIONS,
  ROLE_LABEL,
  canManageGroup,
  canModerate,
  canPostInChannel,
  type Group,
  type GroupChannel,
  type GroupMessage,
} from '../../domain/groups';
import { Badge, Button, Empty, IconButton, Switch } from '../components';
import { formatTime } from '../format';
import { GroupAvatar } from '../group-ui';
import { useGroupImage } from '../hooks';
import { Icon } from '../icons';
import { attempt, engine, groupMessagesChanged, groups, navigate, notify, session } from '../state';
import { CodeShareModal, RichMessageText } from './CodeSandbox';

function renderHighlightedText(text: string) {
  const parts = text.split(/(@[A-Za-z0-9_àèéìòù.-]{2,32})/g);
  return parts.map((p, i) =>
    p.startsWith('@') ? (
      <span key={i} class="grp-mention">
        {p}
      </span>
    ) : (
      p
    ),
  );
}

function PollCard({
  msg,
  groupId,
  channelId,
  selfId,
  canClose,
}: {
  msg: GroupMessage;
  groupId: string;
  channelId: string;
  selfId: string;
  canClose: boolean;
}) {
  const poll = msg.poll!;
  const voters = new Set<string>();
  for (const o of poll.options) for (const v of o.votes) voters.add(v);
  const totalVoters = voters.size;
  const myChoices = poll.options.filter((o) => o.votes.includes(selfId)).map((o) => o.id);

  function onToggleOption(optId: string) {
    if (poll.closed) return;
    let next: string[];
    if (poll.multiple) {
      next = myChoices.includes(optId) ? myChoices.filter((x) => x !== optId) : [...myChoices, optId];
    } else {
      next = myChoices.includes(optId) ? [] : [optId];
    }
    void attempt(() => engine().voteGroupPoll(groupId, channelId, msg.id, next));
  }

  return (
    <div class="grp-poll">
      <div class="grp-poll-head">
        <span class="grp-poll-q">{poll.question}</span>
        <div class="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
          {poll.multiple ? <Badge>Scelta multipla</Badge> : null}
          {poll.anonymous ? <Badge>Anonimo</Badge> : null}
          {poll.closed ? <Badge tone="warn">Chiuso</Badge> : null}
        </div>
      </div>

      <div class="stack" style={{ gap: '6px' }}>
        {poll.options.map((opt) => {
          const picked = myChoices.includes(opt.id);
          const count = opt.votes.length;
          const pct = totalVoters > 0 ? Math.round((count / totalVoters) * 100) : 0;
          return (
            <button
              key={opt.id}
              type="button"
              class={`grp-poll-opt${picked ? ' is-picked' : ''}`}
              disabled={poll.closed}
              onClick={() => onToggleOption(opt.id)}
            >
              <span class="grp-poll-bar" style={{ width: `${pct}%` }} aria-hidden="true" />
              <span class="grp-poll-opt-inner">
                <span class="row" style={{ gap: '6px', alignItems: 'center' }}>
                  {picked ? <Icon name="check" size={14} /> : null}
                  <span>{opt.text}</span>
                </span>
                <span class="small muted">
                  {count} ({pct}%)
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div class="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: '8px' }}>
        <span class="small muted">
          {totalVoters} {totalVoters === 1 ? 'voto' : 'voti'}
        </span>
        {!poll.closed && canClose ? (
          <Button size="sm" variant="ghost" onClick={() => void attempt(() => engine().closeGroupPoll(groupId, channelId, msg.id))}>
            Chiudi sondaggio
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function MessageItem({
  msg,
  group,
  channel,
  selfId,
  isMod,
  isAdmin,
  isPinned,
  onReply,
  onEdit,
}: {
  msg: GroupMessage;
  group: Group;
  channel: GroupChannel;
  selfId: string;
  isMod: boolean;
  isAdmin: boolean;
  isPinned: boolean;
  onReply: (m: GroupMessage) => void;
  onEdit: (m: GroupMessage) => void;
}) {
  const [showReact, setShowReact] = useState(false);

  if (msg.kind === 'system') {
    return (
      <div class="grp-sys">
        <span>{msg.text}</span>
      </div>
    );
  }

  const mine = msg.authorId === selfId;
  const authorMember = group.members.find((m) => m.id === msg.authorId);
  const canDelete = mine || isMod;
  const canEdit = mine && msg.kind === 'text' && !msg.deleted;
  const reactionEntries = Object.entries(msg.reactions).filter(([, ids]) => ids.length > 0);

  return (
    <article class={`grp-msg${mine ? ' is-mine' : ''}${isPinned ? ' is-pinned' : ''}`}>
      <div class="grp-msg-head">
        <span class="grp-msg-author">{msg.authorName}</span>
        {authorMember && authorMember.role !== 'member' ? (
          <Badge tone={authorMember.role === 'owner' ? 'accent' : authorMember.role === 'admin' ? 'ok' : 'warn'}>
            {ROLE_LABEL[authorMember.role]}
          </Badge>
        ) : null}
        {authorMember?.customRole ? <Badge>{authorMember.customRole}</Badge> : null}
        <span class="small muted">{formatTime(msg.ts)}</span>
        {msg.editedAt ? <span class="small muted">(modificato)</span> : null}
        {msg.expiresAt ? <Icon name="timer" size={13} class="muted" /> : null}
        {isPinned ? <Icon name="pin" size={13} class="ok-icon" /> : null}
      </div>

      {msg.deleted ? (
        <div class="small muted" style={{ fontStyle: 'italic' }}>
          Messaggio eliminato
        </div>
      ) : (
        <>
          {msg.replyTo ? (
            <div class="grp-reply-quote">
              <span class="grp-reply-author">{msg.replyTo.authorName}</span>
              <span class="truncate">{msg.replyTo.text}</span>
            </div>
          ) : null}

          {msg.kind === 'poll' && msg.poll ? (
            <PollCard
              msg={msg}
              groupId={group.id}
              channelId={channel.id}
              selfId={selfId}
              canClose={mine || isAdmin}
            />
          ) : (
            <div class="grp-msg-text">
              <RichMessageText text={msg.text} renderText={renderHighlightedText} />
            </div>
          )}

          {reactionEntries.length > 0 ? (
            <div class="grp-reactions">
              {reactionEntries.map(([emoji, ids]) => {
                const picked = ids.includes(selfId);
                return (
                  <button
                    key={emoji}
                    type="button"
                    class={`grp-react-pill${picked ? ' is-picked' : ''}`}
                    onClick={() => void attempt(() => engine().toggleGroupReaction(group.id, channel.id, msg.id, emoji))}
                  >
                    <span>{emoji}</span>
                    <span>{ids.length}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          <div class="grp-msg-actions">
            <button type="button" class="grp-act-btn" onClick={() => setShowReact((v) => !v)} title="Reagisci">
              <Icon name="smile" size={14} />
            </button>
            <button type="button" class="grp-act-btn" onClick={() => onReply(msg)} title="Rispondi">
              <Icon name="reply" size={14} />
            </button>
            {isMod ? (
              <button
                type="button"
                class="grp-act-btn"
                onClick={() => void attempt(() => engine().toggleGroupPin(group.id, channel.id, msg.id))}
                title={isPinned ? 'Rimuovi dai fissati' : 'Fissa nel canale'}
              >
                <Icon name="pin" size={14} />
              </button>
            ) : null}
            {canEdit ? (
              <button type="button" class="grp-act-btn" onClick={() => onEdit(msg)} title="Modifica">
                <Icon name="edit" size={14} />
              </button>
            ) : null}
            {canDelete ? (
              <button
                type="button"
                class="grp-act-btn"
                onClick={() => void attempt(() => engine().deleteGroupMessage(group.id, channel.id, msg.id))}
                title="Elimina"
              >
                <Icon name="trash" size={14} />
              </button>
            ) : null}
          </div>

          {showReact ? (
            <div class="grp-quick-reacts">
              {QUICK_REACTIONS.map((em) => (
                <button
                  key={em}
                  type="button"
                  class="grp-pick-btn"
                  onClick={() => {
                    setShowReact(false);
                    void attempt(() => engine().toggleGroupReaction(group.id, channel.id, msg.id, em));
                  }}
                >
                  {em}
                </button>
              ))}
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}

export function GroupView({ id, channelId }: { id: string; channelId?: string }) {
  const g = groups.value.find((x) => x.id === id);
  const selfId = session.value?.messenger.fingerprint ?? '';
  const me = g?.members.find((m) => m.id === selfId);
  const isAdmin = canManageGroup(me?.role);
  const isMod = canModerate(me?.role);

  const activeChannel = useMemo(() => {
    if (!g) return undefined;
    if (channelId) {
      const found = g.channels.find((c) => c.id === channelId);
      if (found) return found;
    }
    return g.channels.find((c) => c.id === g.defaultChannelId) ?? g.channels[0];
  }, [g, channelId]);

  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<GroupMessage | null>(null);
  const [editing, setEditing] = useState<GroupMessage | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showPins, setShowPins] = useState(false);
  const [showPollForm, setShowPollForm] = useState(false);
  const [showCodeModal, setShowCodeModal] = useState(false);
  const [pollQ, setPollQ] = useState('');
  const [pollOpts, setPollOpts] = useState<string[]>(['', '']);
  const [pollMulti, setPollMulti] = useState(false);
  const [pollAnon, setPollAnon] = useState(false);

  const endRef = useRef<HTMLDivElement>(null);
  const tick = groupMessagesChanged.value;
  const picUrl = useGroupImage(id, !!g?.hasPic, g?.rev ?? 0);

  useEffect(() => {
    if (!g || !activeChannel) return;
    let alive = true;
    void engine()
      .getGroupMessages(g.id, activeChannel.id)
      .then((list) => {
        if (alive) setMessages(list);
      });
    void engine().markGroupChannelRead(g.id, activeChannel.id);
    return () => {
      alive = false;
    };
  }, [g?.id, activeChannel?.id, tick.groupId === id ? tick.n : 0]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeChannel?.id]);

  if (!g || !activeChannel) {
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

  const canPost = canPostInChannel(me?.role, activeChannel);
  const pinnedSet = new Set(activeChannel.pinnedIds);
  const pinnedMessages = messages.filter((m) => pinnedSet.has(m.id) && !m.deleted);

  const visibleMessages = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) =>
        m.text.toLocaleLowerCase().includes(q) ||
        m.authorName.toLocaleLowerCase().includes(q) ||
        m.poll?.question.toLocaleLowerCase().includes(q),
    );
  }, [messages, searchQuery]);

  async function onSend(e: Event) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    if (editing) {
      const ok = await attempt(() => engine().editGroupMessage(g!.id, activeChannel!.id, editing.id, text));
      if (ok) {
        setEditing(null);
        setDraft('');
      }
      return;
    }
    const ok = await attempt(() => engine().sendGroupMessage(g!.id, activeChannel!.id, text, replyTo?.id));
    if (ok) {
      setDraft('');
      setReplyTo(null);
    }
  }

  async function onSendPoll(e: Event) {
    e.preventDefault();
    const cleanOpts = pollOpts.map((o) => o.trim()).filter(Boolean);
    if (!pollQ.trim() || cleanOpts.length < 2) {
      notify('Inserisci domanda e almeno 2 opzioni.', 'warn');
      return;
    }
    const ok = await attempt(() =>
      engine().sendGroupPoll(g!.id, activeChannel!.id, {
        question: pollQ.trim(),
        options: cleanOpts,
        multiple: pollMulti,
        anonymous: pollAnon,
      }),
    );
    if (ok) {
      setShowPollForm(false);
      setPollQ('');
      setPollOpts(['', '']);
      setPollMulti(false);
      setPollAnon(false);
    }
  }

  return (
    <div class="chat">
      <header class="topbar">
        <IconButton icon="back" label="Torna all'elenco" class="mobile-only" onClick={() => navigate({ name: 'chats' })} />
        <button type="button" class="chat-peer" onClick={() => navigate({ name: 'group-info', id: g.id })}>
          <GroupAvatar icon={g.icon} color={g.color} src={picUrl} />
          <span class="chat-peer-text">
            <span class="chat-peer-name truncate">{g.name}</span>
            <span class="small muted truncate">
              #{activeChannel.name}
              {activeChannel.topic ? ` · ${activeChannel.topic}` : ` · ${g.members.length} membri`}
            </span>
          </span>
        </button>
        <div class="row" style={{ gap: '0' }}>
          {pinnedMessages.length > 0 ? (
            <IconButton
              icon="pin"
              label={`Messaggi fissati (${pinnedMessages.length})`}
              onClick={() => setShowPins((v) => !v)}
            >
              <span class="dot">{pinnedMessages.length}</span>
            </IconButton>
          ) : null}
          <IconButton icon="search" label="Cerca nel canale" onClick={() => setShowSearch((v) => !v)} />
          <IconButton icon="info" label="Impostazioni del gruppo" onClick={() => navigate({ name: 'group-info', id: g.id })} />
        </div>
      </header>

      <div class="grp-ch-bar" role="tablist" aria-label="Canali del gruppo">
        {g.channels.map((ch) => {
          const active = ch.id === activeChannel.id;
          return (
            <button
              key={ch.id}
              type="button"
              role="tab"
              aria-selected={active}
              class={`grp-ch-pill${active ? ' is-active' : ''}`}
              onClick={() => {
                setReplyTo(null);
                setEditing(null);
                setShowPins(false);
                navigate({ name: 'group', id: g.id, channelId: ch.id }, true);
              }}
            >
              <Icon name={ch.kind === 'announcements' ? 'megaphone' : 'hash'} size={13} />
              <span>{ch.name}</span>
              {ch.unread > 0 && !active ? <span class="grp-ch-unread">{ch.unread}</span> : null}
            </button>
          );
        })}
        {isAdmin ? (
          <button
            type="button"
            class="grp-ch-pill grp-ch-add"
            onClick={() => navigate({ name: 'group-info', id: g.id })}
            title="Gestisci o crea canali"
          >
            <Icon name="plus" size={13} />
          </button>
        ) : null}
      </div>

      {showSearch ? (
        <div class="grp-subbar">
          <input
            class="input"
            type="search"
            placeholder={`Cerca in #${activeChannel.name}...`}
            value={searchQuery}
            onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
            autoFocus
          />
          <IconButton
            icon="x"
            label="Chiudi ricerca"
            onClick={() => {
              setShowSearch(false);
              setSearchQuery('');
            }}
          />
        </div>
      ) : null}

      {showPins && pinnedMessages.length > 0 ? (
        <div class="grp-pins-panel">
          <div class="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span class="small" style={{ fontWeight: 600 }}>
              <Icon name="pin" size={13} /> Messaggi fissati in #{activeChannel.name}
            </span>
            <IconButton icon="x" label="Chiudi fissati" size={16} onClick={() => setShowPins(false)} />
          </div>
          <div class="stack" style={{ gap: '6px' }}>
            {pinnedMessages.map((pm) => (
              <div key={pm.id} class="grp-pin-item">
                <span class="small" style={{ fontWeight: 600 }}>{pm.authorName}:</span>{' '}
                <span class="small muted">{pm.kind === 'poll' && pm.poll ? `📊 ${pm.poll.question}` : pm.text}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div class="messages grp-messages">
        {visibleMessages.length === 0 ? (
          <Empty
            icon={activeChannel.kind === 'announcements' ? 'megaphone' : 'hash'}
            title={searchQuery ? 'Nessun risultato' : `Benvenuto in #${activeChannel.name}`}
          >
            {searchQuery
              ? 'Prova con un’altra parola.'
              : activeChannel.topic || 'I messaggi, le reazioni e i sondaggi di questo canale sono cifrati end-to-end tra i membri.'}
          </Empty>
        ) : (
          visibleMessages.map((m) => (
            <MessageItem
              key={m.id}
              msg={m}
              group={g}
              channel={activeChannel}
              selfId={selfId}
              isMod={isMod}
              isAdmin={isAdmin}
              isPinned={pinnedSet.has(m.id)}
              onReply={(target) => {
                setEditing(null);
                setReplyTo(target);
              }}
              onEdit={(target) => {
                setReplyTo(null);
                setEditing(target);
                setDraft(target.text);
              }}
            />
          ))
        )}
        <div ref={endRef} />
      </div>

      {showPollForm && canPost ? (
        <form class="grp-poll-form" onSubmit={onSendPoll}>
          <div class="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, fontSize: '14px' }}>Nuovo sondaggio in #{activeChannel.name}</span>
            <IconButton icon="x" label="Chiudi" size={16} onClick={() => setShowPollForm(false)} />
          </div>
          <input
            class="input"
            placeholder="Domanda del sondaggio"
            maxLength={GROUP_LIMITS.maxPollQuestionChars}
            value={pollQ}
            onInput={(e) => setPollQ((e.target as HTMLInputElement).value)}
            required
          />
          <div class="stack" style={{ gap: '6px' }}>
            {pollOpts.map((opt, idx) => (
              <div key={idx} class="row" style={{ gap: '6px' }}>
                <input
                  class="input"
                  placeholder={`Opzione ${idx + 1}`}
                  maxLength={GROUP_LIMITS.maxPollOptionChars}
                  value={opt}
                  onInput={(e) => {
                    const v = (e.target as HTMLInputElement).value;
                    setPollOpts((prev) => prev.map((x, i) => (i === idx ? v : x)));
                  }}
                />
                {pollOpts.length > 2 ? (
                  <IconButton
                    icon="x"
                    label="Rimuovi opzione"
                    size={16}
                    onClick={() => setPollOpts((prev) => prev.filter((_, i) => i !== idx))}
                  />
                ) : null}
              </div>
            ))}
          </div>
          <div class="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            {pollOpts.length < GROUP_LIMITS.maxPollOptions ? (
              <Button size="sm" variant="ghost" onClick={() => setPollOpts((prev) => [...prev, ''])}>
                <Icon name="plus" size={14} /> Aggiungi opzione
              </Button>
            ) : <span />}
            <div class="row" style={{ gap: '12px' }}>
              <Switch checked={pollMulti} onChange={setPollMulti} label="Multipla" />
              <Switch checked={pollAnon} onChange={setPollAnon} label="Anonimo" />
            </div>
          </div>
          <Button type="submit" variant="primary" size="sm">
            <Icon name="poll" size={15} /> Pubblica sondaggio
          </Button>
        </form>
      ) : null}

      {replyTo || editing ? (
        <div class="grp-context-bar">
          <div class="truncate small">
            {editing ? (
              <>
                <b>Modifica messaggio:</b> {editing.text}
              </>
            ) : (
              <>
                <b>Rispondi a {replyTo!.authorName}:</b> {replyTo!.text}
              </>
            )}
          </div>
          <IconButton
            icon="x"
            label="Annulla"
            size={16}
            onClick={() => {
              setReplyTo(null);
              setEditing(null);
              setDraft('');
            }}
          />
        </div>
      ) : null}

      {canPost ? (
        <form class="composer" onSubmit={onSend}>
          <IconButton
            icon="poll"
            label="Crea un sondaggio"
            onClick={() => setShowPollForm((v) => !v)}
          />
          <IconButton
            icon="terminal"
            label="Closed Terminal Code"
            onClick={() => setShowCodeModal(true)}
          />
          <input
            class="input"
            style={{ flex: 1 }}
            placeholder={editing ? 'Modifica il messaggio...' : `Scrivi in #${activeChannel.name}...`}
            maxLength={GROUP_LIMITS.maxMessageChars}
            value={draft}
            onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          />
          <IconButton
            type="submit"
            icon="send"
            label={editing ? 'Salva modifica' : 'Invia'}
            disabled={!draft.trim()}
          />
        </form>
      ) : (
        <div class="grp-readonly-bar small muted">
          <Icon name="megaphone" size={15} /> Solo proprietario e admin possono scrivere in #{activeChannel.name}.
        </div>
      )}
      {showCodeModal ? (
        <CodeShareModal
          onClose={() => setShowCodeModal(false)}
          onSend={(formatted) => {
            void attempt(() => engine().sendGroupMessage(g.id, activeChannel.id, formatted, replyTo?.id));
            setReplyTo(null);
          }}
        />
      ) : null}
    </div>
  );
}

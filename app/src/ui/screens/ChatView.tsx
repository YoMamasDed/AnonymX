import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

import { allowed } from '../../domain/permissions';
import { LEVEL_LABEL, type StoredMessage } from '../../domain/types';
import { Button, IconButton, confirmDialog, copyText } from '../components';
import { dayLabel, sameDay } from '../format';
import { Icon } from '../icons';
import { ContactAvatar, MessageMeta } from '../parts';
import { attempt, callInfo, connection, contactName, contacts, engine, filterIncoming, incomingFilterCount, messagesChanged, navigate, notify, pluginRevision, session } from '../state';
import { Composer } from './Composer';
import { MediaBubble } from './ChatMedia';
import { RichMessageText } from './CodeSandbox';

const PAGE = 60;

function MessageText({ m }: { m: StoredMessage }) {
  const filtered = m.dir === 'in' && incomingFilterCount() > 0;
  const revision = pluginRevision.value;
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!filtered) {
      setShown(null);
      return;
    }
    let live = true;
    setShown(null);
    void filterIncoming(m.text).then((t) => {
      if (live) setShown(t);
    });
    return () => {
      live = false;
    };
  }, [filtered, m.text, revision]);
  if (!filtered) return <RichMessageText text={m.text} />;
  if (shown === null) {
    return (
      <span class="text-pending" aria-hidden="true">
        {m.text}
      </span>
    );
  }
  return <RichMessageText text={shown} />;
}

function Bubble({ m, selected, onToggle, onDelete }: { m: StoredMessage; selected: boolean; onToggle: () => void; onDelete: () => void }) {
  const out = m.dir === 'out';
  const toggle = () => {
    if (window.getSelection()?.toString()) return;
    onToggle();
  };
  return (
    <div class={`msg ${out ? 'msg-out' : 'msg-in'}${m.status === 'failed' ? ' msg-failed' : ''}`}>
      <div
        class="bubble"
        role="button"
        tabIndex={0}
        aria-expanded={selected}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <MessageText m={m} />
        <MessageMeta m={m} />
      </div>
      {selected ? (
        <div class="msg-actions">
          <Button
            size="sm"
            variant="ghost"
            icon="copy"
            onClick={async () => {
              notify((await copyText(m.text)) ? 'Copiato negli appunti.' : 'Impossibile copiare.', 'info', 2500);
              onToggle();
            }}
          >
            Copia
          </Button>
          <Button size="sm" variant="ghost" icon="trash" onClick={onDelete}>
            Elimina da qui
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function ChatView({ id }: { id: string }) {
  const contact = contacts.value.find((c) => c.id === id);
  const changed = messagesChanged.value;
  const conn = connection.value;

  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const prepend = useRef<number | null>(null);
  const count = useRef(0);

  const reload = async () => {
    const limit = Math.max(PAGE, count.current + 10);
    const list = await engine().getMessages(id, { limit });
    count.current = list.length;
    setMessages(list);
    setHasMore(list.length >= limit);
  };

  useEffect(() => {
    count.current = 0;
    stick.current = true;
    setSelected(null);
    void reload();
  }, [id]);

  useEffect(() => {
    if (changed.contactId === id) void reload();
  }, [changed.n]);

  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  const unread = contact?.unread ?? 0;
  useEffect(() => {
    if (unread > 0 && visible) void engine().markRead(id);
  }, [unread, visible, id]);

  useEffect(() => {
    if (!contact) navigate({ name: 'chats' }, true);
  }, [!contact]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (prepend.current !== null) {
      el.scrollTop += el.scrollHeight - prepend.current;
      prepend.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  if (!contact) return null;

  const loadOlder = async () => {
    const first = messages[0];
    const el = scroller.current;
    if (!first || !el) return;
    const older = await engine().getMessages(id, { beforeSeq: first.seq, limit: PAGE });
    prepend.current = el.scrollHeight;
    count.current += older.length;
    setHasMore(older.length >= PAGE);
    setMessages((cur) => [...older, ...cur]);
  };

  const respondWipe = async (accept: boolean) => {
    if (accept) {
      const yes = await confirmDialog({
        title: 'Cancellare la chat per entrambi?',
        text: <>I messaggi di questa conversazione spariranno sia da qui sia dal dispositivo di <strong>{contactName(contact)}</strong>. Non si può annullare.</>,
        confirmLabel: 'Cancella per entrambi',
        danger: true,
      });
      if (!yes) return;
    }
    await attempt(() => engine().respondWipe(id, accept));
  };

  const respondLevel = async (accept: boolean) => {
    await attempt(() => engine().respondLevel(id, accept));
  };
  const cancelLevel = async () => {
    await attempt(() => engine().cancelLevelRequest(id));
  };

  const blocked = contact.state === 'blocked';
  const selfKind = session.value?.kind ?? 'standard';
  const callable = !blocked && contact.kind !== 'guest' && selfKind !== 'guest';
  const canCall = callable && allowed('voiceCall', contact.levelTheyGive, contact.kind, selfKind);
  const wipe = contact.pendingWipe;
  const levelReq = contact.pendingLevel;
  const sub = blocked
    ? 'Bloccato'
    : contact.kind === 'guest'
      ? 'Ospite · solo testo'
      : `${LEVEL_LABEL[contact.levelIGive]}${contact.verified ? ' · verificato' : ''}`;

  return (
    <section class="chat" aria-label={`Chat con ${contactName(contact)}`}>
      <header class="topbar chat-head">
        <IconButton icon="back" label="Torna alle chat" class="back" onClick={() => navigate({ name: 'chats' })} />
        <button type="button" class="who" onClick={() => navigate({ name: 'contact', id })} aria-label={`Scheda di ${contactName(contact)}`}>
          <ContactAvatar contact={contact} size={40} />
          <span class="me-text">
            <span class="me-name truncate">{contactName(contact)}</span>
            <span class="topbar-sub truncate">{sub}</span>
          </span>
        </button>
        {callable ? (
          <IconButton
            icon="phone"
            label={canCall ? 'Chiamata vocale' : `Chiamata non disponibile: ${contactName(contact)} deve darti almeno il livello ${LEVEL_LABEL.friend}`}
            disabled={!canCall || callInfo.value !== null}
            onClick={() => void attempt(() => engine().startCall(id))}
          />
        ) : null}
        <IconButton icon="info" label="Scheda del contatto" onClick={() => navigate({ name: 'contact', id })} />
      </header>

      {wipe?.initiator === 'them' ? (
        <div class="chat-banner chat-banner-warn" role="alert">
          <Icon name="trash" size={18} />
          <span>{contactName(contact)} chiede di cancellare questa chat per entrambi.</span>
          <Button size="sm" variant="danger" onClick={() => void respondWipe(true)}>
            Conferma
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void respondWipe(false)}>
            Rifiuta
          </Button>
        </div>
      ) : wipe?.initiator === 'me' ? (
        <div class="chat-banner" role="status">
          <Icon name="clock" size={18} />
          <span>In attesa che {contactName(contact)} confermi la cancellazione della chat.</span>
        </div>
      ) : null}

      {levelReq?.initiator === 'them' ? (
        <div class="chat-banner chat-banner-warn" role="alert">
          <Icon name="users" size={18} />
          <span>
            {contactName(contact)} chiede di portare il livello di fiducia ad <b>{LEVEL_LABEL[levelReq.level]}</b> per entrambi.
          </span>
          <Button size="sm" variant="primary" onClick={() => void respondLevel(true)}>
            Accetta
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void respondLevel(false)}>
            Rifiuta
          </Button>
        </div>
      ) : levelReq?.initiator === 'me' ? (
        <div class="chat-banner" role="status">
          <Icon name="clock" size={18} />
          <span>
            In attesa che {contactName(contact)} accetti la richiesta per il livello <b>{LEVEL_LABEL[levelReq.level]}</b>.
          </span>
          <Button size="sm" variant="ghost" onClick={() => void cancelLevel()}>
            Annulla
          </Button>
        </div>
      ) : null}

      {!blocked && (conn === 'offline' || conn === 'replaced' || conn === 'rejected') ? (
        <div class="chat-banner chat-banner-warn" role="status">
          <Icon name="wifiOff" size={18} />
          <span>Non sei connesso al server: i messaggi restano in coda su questo dispositivo.</span>
        </div>
      ) : null}

      <div
        class="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {hasMore ? (
          <Button class="load-more" size="sm" variant="ghost" onClick={() => void loadOlder()}>
            Messaggi precedenti
          </Button>
        ) : null}
        {messages.length === 0 ? <div class="sys-msg">Cifrata da un capo all'altro. Il server non vede i messaggi.</div> : null}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          return (
            <Fragment key={m.seq}>
              {!prev || !sameDay(prev.ts, m.ts) ? <div class="day-sep">{dayLabel(m.ts)}</div> : null}
              {m.kind === 'system' || m.dir === 'sys' ? (
                <div class="sys-msg" role="note">
                  {m.text}
                </div>
              ) : m.kind === 'media' ? (
                <MediaBubble
                  contact={contact}
                  m={m}
                  selected={selected === m.seq}
                  onToggle={() => setSelected(selected === m.seq ? null : m.seq)}
                  onDelete={async () => {
                    setSelected(null);
                    await attempt(() => engine().deleteMessage(id, m.seq));
                  }}
                />
              ) : (
                <Bubble
                  m={m}
                  selected={selected === m.seq}
                  onToggle={() => setSelected(selected === m.seq ? null : m.seq)}
                  onDelete={async () => {
                    setSelected(null);
                    await attempt(() => engine().deleteMessage(id, m.seq));
                  }}
                />
              )}
            </Fragment>
          );
        })}
      </div>

      {blocked ? (
        <div class="chat-banner">
          <Icon name="ban" size={18} />
          <span>Hai bloccato questo contatto: non riceverai né invierai messaggi.</span>
          <Button size="sm" onClick={() => void attempt(() => engine().unblockContact(id))}>
            Sblocca
          </Button>
        </div>
      ) : (
        <Composer
          contact={contact}
          onSending={() => {
            stick.current = true;
          }}
        />
      )}
    </section>
  );
}

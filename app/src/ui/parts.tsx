/** Pezzi di interfaccia condivisi da più schermate. */

import type { ComponentChildren } from 'preact';

import { LEVEL_LABEL, type Contact, type Level, type MessageStatus, type StoredMessage } from '../domain/types';
import type { ConnectionState } from '../net/signaling';
import { Avatar, Badge } from './components';
import { formatTime } from './format';
import { useContactImage } from './hooks';
import { Icon, type IconName } from './icons';
import { connection } from './state';

export const MESSAGE_STATUS: Record<MessageStatus, { icon: IconName; label: string }> = {
  queued: { icon: 'clock', label: 'In coda' },
  sent: { icon: 'check', label: 'Inviato' },
  delivered: { icon: 'checks', label: 'Consegnato' },
  failed: { icon: 'alert', label: 'Non consegnato' },
};

/** Orario e stato di consegna in fondo a una bolla. */
export function MessageMeta({ m, children }: { m: Pick<StoredMessage, 'ts' | 'dir' | 'status'>; children?: ComponentChildren }) {
  const st = m.dir === 'out' && m.status ? MESSAGE_STATUS[m.status] : null;
  return (
    <span class="bubble-meta">
      {formatTime(m.ts)}
      {st ? (
        <span title={st.label} role="img" aria-label={st.label}>
          <Icon name={st.icon} size={13} />
        </span>
      ) : null}
      {children}
    </span>
  );
}

export function ContactAvatar({ contact, size = 46 }: { contact: Pick<Contact, 'id' | 'name'>; size?: number }) {
  const src = useContactImage(contact.id, 'pfp');
  return <Avatar id={contact.id} size={size} src={src} alt="" />;
}

export function statusOf(state: ConnectionState): { tone: 'ok' | 'wait' | 'off'; label: string } {
  switch (state) {
    case 'online':
      return { tone: 'ok', label: 'Online' };
    case 'connecting':
    case 'authenticating':
      return { tone: 'wait', label: 'Connessione…' };
    case 'offline':
      return { tone: 'off', label: 'Offline, riprovo' };
    case 'replaced':
      return { tone: 'off', label: 'Aperto su un altro dispositivo' };
    case 'rejected':
      return { tone: 'off', label: 'Server non accettato' };
    default:
      return { tone: 'off', label: 'Non connesso' };
  }
}

export function ConnectionStatus() {
  const s = statusOf(connection.value);
  return (
    <span class={`status status-${s.tone}`} role="status">
      <span class="status-dot" />
      {s.label}
    </span>
  );
}

export function levelTone(level: Level): 'neutral' | 'accent' | 'ok' {
  return level === 'trusted' ? 'ok' : level === 'friend' ? 'accent' : 'neutral';
}

export function LevelBadge({ contact }: { contact: Pick<Contact, 'kind' | 'levelIGive'> }) {
  if (contact.kind === 'guest') {
    return (
      <Badge tone="warn" title="Account ospite: solo testo">
        Ospite
      </Badge>
    );
  }
  return <Badge tone={levelTone(contact.levelIGive)}>{LEVEL_LABEL[contact.levelIGive]}</Badge>;
}

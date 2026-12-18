/**
 * Chiamate vocali: la barra della chiamata in corso e la schermata di «chiamata in arrivo».
 *
 * Il microfono non si tocca finché non si risponde (lo garantisce il motore); qui si mostra
 * chiaramente cosa succede e, per trasparenza, come viaggia l'audio: attraverso un server di
 * inoltro (l'altro non vede il tuo indirizzo IP) oppure in modo diretto (lo vede).
 */

import { useEffect, useRef } from 'preact/hooks';

import type { CallInfo } from '../../domain/call-service';
import type { Contact } from '../../domain/types';
import { Button, IconButton, Modal } from '../components';
import { formatClock } from '../format';
import { useNow } from '../hooks';
import { ContactAvatar } from '../parts';
import { Ringtone } from '../ring';
import { attempt, callInfo, contactName, contacts, engine } from '../state';

function contactOf(info: CallInfo | null): Contact | undefined {
  return info ? contacts.value.find((c) => c.id === info.contactId) : undefined;
}

/** Come passa l'audio, in parole: dipende da quanto ci si fida dell'altro. */
export function routeNote(contact: Pick<Contact, 'levelIGive'>): string {
  return contact.levelIGive === 'trusted'
    ? 'Collegamento diretto: questa persona vedrà il tuo indirizzo IP.'
    : 'L’audio passa da un server di inoltro: il tuo indirizzo IP resta nascosto.';
}

function Elapsed({ since }: { since: number }) {
  const now = useNow(1000);
  return <span class="call-timer">{formatClock(now - since)}</span>;
}

function stateText(info: CallInfo): string {
  switch (info.state) {
    case 'starting':
      return 'Preparo la chiamata…';
    case 'calling':
      return 'Chiamo…';
    case 'ringing':
      return info.dir === 'out' ? 'Squilla…' : 'In arrivo';
    case 'connecting':
      return 'Mi collego…';
    case 'active':
      return 'In chiamata';
  }
}

/** Barra in cima all'app durante una chiamata (non quando sta solo squillando a noi). */
export function CallBar() {
  const info = callInfo.value;
  const contact = contactOf(info);
  const audio = useRef<HTMLAudioElement>(null);

  // L'audio dell'altro: il flusso arriva (o cambia) con gli eventi di chiamata.
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const stream = info ? engine().callStream() : null;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) void el.play().catch(() => undefined);
  }, [info]);

  if (!info || !contact || (info.dir === 'in' && info.state === 'ringing')) return null;
  const name = contactName(contact);
  return (
    <div class="call-bar" role="region" aria-label="Chiamata vocale">
      <ContactAvatar contact={contact} size={34} />
      <div class="call-text" role="status" aria-live="polite">
        <span class="call-name truncate">{name}</span>
        <span class="call-state">
          {info.state === 'active' && info.activeSince !== undefined ? <Elapsed since={info.activeSince} /> : stateText(info)}
          {info.muted ? ' · microfono spento' : ''}
        </span>
      </div>
      <IconButton
        icon={info.muted ? 'micOff' : 'mic'}
        label={info.muted ? 'Riattiva il microfono' : 'Spegni il microfono'}
        class="call-btn"
        aria-pressed={info.muted}
        onClick={() => engine().setCallMuted(!info.muted)}
      />
      <IconButton icon="phoneOff" label="Termina la chiamata" class="call-btn call-hangup" onClick={() => engine().hangupCall()} />
      <audio ref={audio} autoPlay />
    </div>
  );
}

/** La schermata che compare quando qualcuno ci chiama. */
export function IncomingCall() {
  const info = callInfo.value;
  const contact = contactOf(info);
  const incoming = !!info && !!contact && info.dir === 'in' && info.state === 'ringing';
  const sid = info?.sid;

  useEffect(() => {
    if (!incoming) return;
    const ring = new Ringtone();
    ring.start();
    return () => ring.stop();
  }, [incoming, sid]);

  if (!incoming || !contact) return null;
  return (
    <Modal
      title="Chiamata in arrivo"
      dismissable={false}
      onClose={() => undefined}
      footer={
        <>
          <Button variant="danger" icon="phoneOff" onClick={() => engine().declineCall()}>
            Rifiuta
          </Button>
          <Button variant="primary" icon="phone" data-autofocus onClick={() => void attempt(() => engine().acceptCall())}>
            Rispondi
          </Button>
        </>
      }
    >
      <div class="call-hero">
        <ContactAvatar contact={contact} size={96} />
        <div class="hero-name">{contactName(contact)}</div>
        <p class="small muted">Chiamata vocale. Il microfono si accende solo se rispondi.</p>
        <p class="small muted">{routeNote(contact)}</p>
      </div>
    </Modal>
  );
}

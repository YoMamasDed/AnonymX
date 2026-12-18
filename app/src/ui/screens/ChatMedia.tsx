/**
 * Allegati dentro la chat: foto, note vocali, video e file.
 *
 * Il contenuto sta cifrato nell'archivio del dispositivo; qui lo si decifra solo quando serve
 * (foto vicina allo schermo, riproduzione richiesta, «Salva»), lo si mostra con un URL `blob:` e
 * lo si revoca appena la bolla scompare. Un allegato in arrivo mostra solo ciò che è stato
 * ANNUNCIATO (tipo e dimensione) finché non viene scaricato: niente viene pescato a nostra insaputa
 * oltre alla soglia automatica che l'utente può spegnere.
 */

import { useEffect, useRef, useState } from 'preact/hooks';

import { isRiskyFileName } from '../../domain/media';
import type { Contact, MediaRef, StoredMessage } from '../../domain/types';
import { Badge, Button, Modal, Progress, Spinner } from '../components';
import { formatBytes, formatClock } from '../format';
import { Icon } from '../icons';
import { MessageMeta } from '../parts';
import { describeError, engine, notify, transferTick } from '../state';

// ───────────────────────────── utilità ─────────────────────────────

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

function saveName(media: MediaRef, ts: number): string {
  if (media.type === 'file') return media.name;
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  const kind = media.type === 'image' ? 'Foto' : media.type === 'voice' ? 'Nota-vocale' : 'Video';
  return `${kind}-${stamp}.${EXT[media.mime] ?? 'bin'}`;
}

/** Salva un allegato come file scaricato dal browser. */
async function saveMedia(contactId: string, m: StoredMessage): Promise<void> {
  // Una foto «una sola volta» non si salva: sparisce dopo la visualizzazione (per cortesia, non per forza).
  if (m.media?.once) return;
  try {
    const r = await engine().getMediaBlob(contactId, m.seq);
    if (!r) {
      notify("L'allegato non è più disponibile.", 'warn');
      return;
    }
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = saveName(r.media, m.ts);
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (e) {
    notify(describeError(e), 'error');
  }
}

/** Vero quando l'elemento è (quasi) a schermo; resta vero poi, per non ricaricare. */
function useNear(ref: { current: HTMLElement | null }): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: '300px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return near;
}

/** URL `blob:` del contenuto, creato solo se `enabled` e revocato quando non serve più. */
function useBlobUrl(contactId: string, m: StoredMessage, enabled: boolean): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const blobId = m.media?.blobId;
  useEffect(() => {
    if (!enabled) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    let made: string | null = null;
    engine()
      .getMediaBlob(contactId, m.seq)
      .then((r) => {
        if (cancelled || !r) return;
        made = URL.createObjectURL(r.blob);
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [contactId, m.seq, blobId, enabled]);
  return url;
}

// ───────────────────────────── scaricamento ─────────────────────────────

/** Stato di un allegato in arrivo: pulsante «Scarica», avanzamento, errore e «Riprova». */
function Fetch({ contact, m, once = false, onReady }: { contact: Contact; m: StoredMessage; once?: boolean; onReady?: () => void }) {
  void transferTick.value; // si ridisegna a ogni avanzamento
  const media = m.media!;
  const e = engine();
  const info = e.mediaTransfer(media.blobId);
  const error = media.state === 'failed' ? e.mediaError(media.blobId) : undefined;

  const start = async () => {
    try {
      await e.fetchMedia(contact.id, m.seq);
      onReady?.();
    } catch (err) {
      // Gli errori del trasferimento restano scritti nella bolla; gli altri (livello, offline…) si dicono con un avviso.
      if (!e.mediaError(media.blobId)) notify(describeError(err), 'error');
    }
  };

  if (info) {
    const pct = info.total > 0 ? info.loaded / info.total : 0;
    return (
      <div class="media-fetch" role="status">
        <span class="media-fetch-text">{info.phase === 'connecting' ? 'Mi collego…' : `Ricevo… ${Math.round(pct * 100)}%`}</span>
        {info.phase === 'transferring' ? <Progress value={pct} label="Avanzamento del download" /> : null}
        <Button size="sm" variant="ghost" onClick={() => e.cancelMedia(media.blobId)}>
          Annulla
        </Button>
      </div>
    );
  }
  return (
    <div class="media-fetch">
      {error ? <p class="media-error">{error}</p> : null}
      <Button size="sm" icon={media.state === 'failed' ? 'refresh' : once ? 'eye' : 'download'} onClick={() => void start()}>
        {media.state === 'failed' ? 'Riprova' : once ? `Apri una sola volta · ${formatBytes(media.size)}` : `Scarica · ${formatBytes(media.size)}`}
      </Button>
    </div>
  );
}

// ───────────────────────────── i quattro tipi ─────────────────────────────

function Lightbox({
  url,
  title = 'Foto',
  note,
  onSave,
  onClose,
}: {
  url: string;
  title?: string;
  note?: string;
  onSave?: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={title}
      wide
      onClose={onClose}
      footer={
        <>
          {onSave ? (
            <Button variant="ghost" icon="download" onClick={onSave}>
              Salva
            </Button>
          ) : null}
          <Button onClick={onClose}>Chiudi</Button>
        </>
      }
    >
      <img class="lightbox-img" src={url} alt="Foto a schermo intero" />
      {note ? <p class="small muted">{note}</p> : null}
    </Modal>
  );
}

function ImageBody({ contact, m }: { contact: Contact; m: StoredMessage }) {
  const media = m.media!;
  const ref = useRef<HTMLDivElement>(null);
  const near = useNear(ref);
  const ready = media.state === 'ready';
  const url = useBlobUrl(contact.id, m, ready && near);
  const [open, setOpen] = useState(false);
  const ratio = media.w && media.h ? `${media.w} / ${media.h}` : '4 / 3';
  const label = m.dir === 'out' ? 'Foto inviata' : 'Foto ricevuta';
  return (
    <div class="media-box" ref={ref} style={{ aspectRatio: ratio }}>
      {url ? (
        <button type="button" class="media-img-btn" aria-label={`${label}: apri a schermo intero`} onClick={() => setOpen(true)}>
          <img src={url} alt={label} draggable={false} />
        </button>
      ) : ready ? (
        <div class="media-ph">
          <Spinner />
        </div>
      ) : (
        <div class="media-ph">
          <Icon name="image" size={28} />
          <span>Foto · {formatBytes(media.size)}</span>
          <Fetch contact={contact} m={m} />
        </div>
      )}
      {open && url ? <Lightbox url={url} onSave={() => void saveMedia(contact.id, m)} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/**
 * Foto «a visualizzazione singola»: il contenuto non si scarica né si vede da solo.
 * Si scarica solo toccando «Apri una sola volta» e, alla chiusura dell'anteprima, viene
 * cancellato da questo dispositivo (e, se ricevuta, anche da quello di chi l'ha inviata).
 * Non blocca gli screenshot né un client modificato: è una cortesia, non una protezione.
 */
function OnceImageBody({ contact, m }: { contact: Contact; m: StoredMessage }) {
  const media = m.media!;
  const ready = media.state === 'ready';
  const [open, setOpen] = useState(false);
  const opened = useRef(false);
  const url = useBlobUrl(contact.id, m, ready && open && !media.viewed);
  const ratio = media.w && media.h ? `${media.w} / ${media.h}` : '4 / 3';

  const close = () => {
    setOpen(false);
    if (!opened.current) return;
    opened.current = false;
    void engine().consumeOnceMedia(contact.id, m.seq);
  };
  // Se si lascia la chat con l'anteprima aperta, la foto si considera comunque vista.
  useEffect(
    () => () => {
      if (!opened.current) return;
      opened.current = false;
      void engine().consumeOnceMedia(contact.id, m.seq);
    },
    [],
  );

  if (media.viewed) {
    return (
      <div class="media-box media-once" style={{ aspectRatio: ratio }}>
        <div class="media-ph media-once-ph">
          <Icon name="eyeOff" size={26} />
          <span>Foto visualizzata</span>
        </div>
      </div>
    );
  }
  if (!ready) {
    return (
      <div class="media-box media-once" style={{ aspectRatio: ratio }}>
        <div class="media-ph media-once-ph">
          <Icon name="eyeOff" size={26} />
          <span>Foto una sola volta · {formatBytes(media.size)}</span>
          <Fetch
            contact={contact}
            m={m}
            once
            onReady={() => {
              opened.current = true;
              setOpen(true);
            }}
          />
        </div>
      </div>
    );
  }
  return (
    <div class="media-box media-once" style={{ aspectRatio: ratio }}>
      <div class="media-ph media-once-ph">
        <Icon name="eyeOff" size={26} />
        <span>Foto una sola volta</span>
        <small>Si apre una volta e poi sparisce.</small>
        <Button
          size="sm"
          icon="eye"
          onClick={() => {
            opened.current = true;
            setOpen(true);
          }}
        >
          Apri una sola volta
        </Button>
      </div>
      {open && url ? (
        <Lightbox
          url={url}
          title="Foto una sola volta"
          note={
            m.dir === 'in'
              ? 'Alla chiusura la foto verrà eliminata.'
              : 'Alla chiusura la foto verrà eliminata da qui.'
          }
          onClose={close}
        />
      ) : null}
      {open && !url ? (
        <Modal
          title="Foto una sola volta"
          onClose={close}
          footer={
            <Button variant="ghost" onClick={close}>
              Annulla
            </Button>
          }
        >
          <div class="media-ph">
            <Spinner />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function VoiceBody({ contact, m }: { contact: Contact; m: StoredMessage }) {
  const media = m.media!;
  const ready = media.state === 'ready';
  const audio = useRef<HTMLAudioElement>(null);
  const urlRef = useRef<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [busy, setBusy] = useState(false);
  const total = media.durationMs ?? 0;

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    },
    [],
  );

  const toggle = async () => {
    const el = audio.current;
    if (!el || busy) return;
    if (!urlRef.current) {
      setBusy(true);
      try {
        const r = await engine().getMediaBlob(contact.id, m.seq);
        if (!r) return;
        urlRef.current = URL.createObjectURL(r.blob);
        el.src = urlRef.current;
      } finally {
        setBusy(false);
      }
    }
    if (el.paused) await el.play().catch(() => notify('Non riesco a riprodurre la nota vocale.', 'warn'));
    else el.pause();
  };

  if (!ready) {
    return (
      <div class="voice-card">
        <Icon name="mic" size={22} />
        <div class="voice-meta">
          <span>Nota vocale{total > 0 ? ` · ${formatClock(total)}` : ''}</span>
          <Fetch contact={contact} m={m} />
        </div>
      </div>
    );
  }
  const pct = total > 0 ? Math.min(100, (pos / total) * 100) : 0;
  return (
    <div class="voice-card">
      <button type="button" class="voice-play" aria-label={playing ? 'Metti in pausa la nota vocale' : 'Riproduci la nota vocale'} onClick={() => void toggle()}>
        {busy ? <Spinner size={18} /> : <Icon name={playing ? 'pause' : 'play'} size={18} />}
      </button>
      <div class="voice-meta">
        <div class="voice-track" role="progressbar" aria-label="Avanzamento" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
          <div class="voice-fill" style={{ width: `${pct}%` }} />
        </div>
        <span class="voice-time">{formatClock(playing || pos > 0 ? pos : total)}</span>
      </div>
      <audio
        ref={audio}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPos(0);
        }}
        onTimeUpdate={(e) => setPos((e.currentTarget as HTMLAudioElement).currentTime * 1000)}
      />
    </div>
  );
}

function VideoBody({ contact, m }: { contact: Contact; m: StoredMessage }) {
  const media = m.media!;
  const ready = media.state === 'ready';
  const [started, setStarted] = useState(false);
  const url = useBlobUrl(contact.id, m, ready && started);
  if (ready && started && url) {
    return <video class="media-video" src={url} controls autoPlay playsInline preload="metadata" aria-label="Video" />;
  }
  return (
    <div class="video-card">
      <Icon name="video" size={26} />
      <div class="voice-meta">
        <span>Video · {formatBytes(media.size)}</span>
        {ready ? (
          <Button size="sm" icon="play" busy={started} onClick={() => setStarted(true)}>
            Riproduci
          </Button>
        ) : (
          <Fetch contact={contact} m={m} />
        )}
      </div>
    </div>
  );
}

function FileBody({ contact, m }: { contact: Contact; m: StoredMessage }) {
  const media = m.media!;
  const ready = media.state === 'ready';
  // L'avviso serve a chi RICEVE: chi invia sa cosa sta mandando (e sul fondo arancione non si leggerebbe).
  const risky = m.dir === 'in' && isRiskyFileName(media.name);
  return (
    <div class="file-wrap">
      <div class="file-card">
        <span class="file-icon">
          <Icon name="file" size={22} />
        </span>
        <div class="file-meta">
          <div class="file-name" title={media.name}>
            {media.name}
          </div>
          <div class="file-sub">{formatBytes(media.size)}</div>
        </div>
        {ready && m.dir === 'in' ? (
          <Button size="sm" icon="download" onClick={() => void saveMedia(contact.id, m)}>
            Salva
          </Button>
        ) : null}
      </div>
      {!ready ? <Fetch contact={contact} m={m} /> : null}
      {risky ? (
        <p class="file-warn">
          <Badge tone="warn">Attenzione</Badge> Questo tipo di file può essere eseguito sul dispositivo. Aprilo solo se ti fidi di chi te lo ha mandato e sai cosa contiene.
        </p>
      ) : null}
    </div>
  );
}

// ───────────────────────────── la bolla ─────────────────────────────

export function MediaBubble({
  contact,
  m,
  selected,
  onToggle,
  onDelete,
}: {
  contact: Contact;
  m: StoredMessage;
  selected: boolean;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const media = m.media;
  if (!media) return null;
  const out = m.dir === 'out';
  const ready = media.state === 'ready';
  return (
    <div class={`msg ${out ? 'msg-out' : 'msg-in'}${m.status === 'failed' ? ' msg-failed' : ''}`}>
      <div class={`bubble bubble-media bubble-${media.type}`}>
        {media.type === 'image' ? media.once ? <OnceImageBody contact={contact} m={m} /> : <ImageBody contact={contact} m={m} /> : null}
        {media.type === 'voice' ? <VoiceBody contact={contact} m={m} /> : null}
        {media.type === 'video' ? <VideoBody contact={contact} m={m} /> : null}
        {media.type === 'file' ? <FileBody contact={contact} m={m} /> : null}
        <MessageMeta m={m}>
          <button type="button" class="bubble-more" aria-label="Azioni sull'allegato" aria-expanded={selected} onClick={onToggle}>
            <Icon name="dots" size={14} />
          </button>
        </MessageMeta>
      </div>
      {selected ? (
        <div class="msg-actions">
          {ready && !media.once ? (
            <Button size="sm" variant="ghost" icon="download" onClick={() => void saveMedia(contact.id, m)}>
              Salva
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" icon="trash" onClick={onDelete}>
            Elimina da qui
          </Button>
        </div>
      ) : null}
    </div>
  );
}

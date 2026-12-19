import { useEffect, useRef, useState } from 'preact/hooks';

import { isRiskyFileName } from '../../domain/media';
import type { Contact, MediaRef, StoredMessage } from '../../domain/types';
import { fileActionKind } from '../file-kind';
import { Badge, Button, Modal, Progress, Spinner } from '../components';
import { formatBytes, formatClock } from '../format';
import { Icon, type IconName } from '../icons';
import { MessageMeta } from '../parts';
import { describeError, engine, notify, transferTick } from '../state';
import { ZIP_LIMITS, ZipError, decodeText, isBinaryFileName, looksBinary, readZip } from '../zip';
import { CodeViewer, type ViewerEntry } from './CodeViewer';

const MAX_TEXT_BYTES = 2 * 1024 * 1024;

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

async function saveMedia(contactId: string, m: StoredMessage): Promise<void> {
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

function Fetch({ contact, m, once = false, onReady }: { contact: Contact; m: StoredMessage; once?: boolean; onReady?: () => void }) {
 void transferTick.value;
  const media = m.media!;
  const e = engine();
  const info = e.mediaTransfer(media.blobId);
  const error = media.state === 'failed' ? e.mediaError(media.blobId) : undefined;

  const start = async () => {
    try {
      await e.fetchMedia(contact.id, m.seq);
      onReady?.();
    } catch (err) {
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
  const url = useBlobUrl(contact.id, m, ready);
  if (ready && started && url) {
    return <video class="media-video" src={url} controls autoPlay playsInline preload="metadata" aria-label="Video" />;
  }
  if (ready && url) {
    return (
      <div class="video-card video-preview">
        <video class="video-thumb" src={`${url}#t=0.1`} muted playsInline preload="metadata" aria-hidden="true" tabIndex={-1} />
        <button type="button" class="video-play" aria-label="Riproduci" title="Riproduci il video" onClick={() => setStarted(true)}>
          <Icon name="play" size={22} />
        </button>
        <span class="video-badge">
          <Icon name="video" size={13} /> Video · {formatBytes(media.size)}
        </span>
      </div>
    );
  }
  return (
    <div class="video-card">
      <Icon name="video" size={26} />
      <div class="voice-meta">
        <span>Video · {formatBytes(media.size)}</span>
        {ready ? (
          <Button size="sm" icon="play" busy onClick={() => setStarted(true)}>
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
  const risky = m.dir === 'in' && isRiskyFileName(media.name);
  const action = fileActionKind(media.name, media.mime);
  const preview = action === 'image' || action === 'video' ? action : null;
  const url = useBlobUrl(contact.id, m, ready && preview !== null);
  const [openImage, setOpenImage] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewer, setViewer] = useState<{ title: string; entries: ViewerEntry[] } | null>(null);

  const openCode = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await engine().getMediaBlob(contact.id, m.seq);
      if (!r) {
        notify("L'allegato non è più disponibile.", 'warn');
        return;
      }
      const raw = new Uint8Array(await r.blob.slice(0, MAX_TEXT_BYTES + 1).arrayBuffer());
      if (looksBinary(raw.subarray(0, Math.min(raw.length, MAX_TEXT_BYTES)))) {
        notify('Questo file non sembra testo: non posso mostrarlo nel visualizzatore.', 'warn', 4000);
        return;
      }
      const text = decodeText(raw.subarray(0, Math.max(0, Math.min(raw.length, MAX_TEXT_BYTES))));
      setViewer({ title: media.name, entries: [{ path: media.name, size: media.size, load: async () => text }] });
    } catch (e) {
      notify(describeError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openZip = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await engine().getMediaBlob(contact.id, m.seq);
      if (!r) {
        notify("L'allegato non è più disponibile.", 'warn');
        return;
      }
      if (r.blob.size > ZIP_LIMITS.maxArchiveBytes) {
        notify('Archivio troppo grande da sfogliare (massimo 40 MB). Puoi comunque salvarlo.', 'warn', 5000);
        return;
      }
      let zip;
      try {
        zip = readZip(new Uint8Array(await r.blob.arrayBuffer()));
      } catch (e) {
        notify(e instanceof ZipError ? e.message : 'Archivio non valido o danneggiato.', 'warn', 5000);
        return;
      }
      const entries: ViewerEntry[] = zip.map((z) => {
        const binary = isBinaryFileName(z.path);
        return {
          path: z.path,
          size: z.size,
          binary,
          load: async () => {
            if (binary) return null;
            try {
              const bytes = await z.read();
              if (looksBinary(bytes)) return null;
              return decodeText(bytes);
            } catch {
              return null;
            }
          },
        };
      });
      setViewer({ title: media.name, entries });
    } catch (e) {
      notify(describeError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const icon: IconName = action === 'code' ? 'code' : action === 'zip' ? 'folder' : preview === 'image' ? 'image' : preview === 'video' ? 'video' : 'file';
  return (
    <div class="file-wrap">
      {ready && preview === 'image' && url ? (
        <div class="file-preview">
          <button type="button" class="file-thumb-btn" aria-label={`Anteprima di ${media.name}: apri a schermo intero`} onClick={() => setOpenImage(true)}>
            <img src={url} alt={`Anteprima di ${media.name}`} draggable={false} />
          </button>
        </div>
      ) : null}
      {ready && preview === 'video' && url ? (
        playing ? (
          <video class="media-video" src={url} controls autoPlay playsInline preload="metadata" aria-label={`Video: ${media.name}`} />
        ) : (
          <div class="video-card video-preview">
            <video class="video-thumb" src={`${url}#t=0.1`} muted playsInline preload="metadata" aria-hidden="true" tabIndex={-1} />
            <button type="button" class="video-play" aria-label={`Riproduci ${media.name}`} title="Riproduci il video" onClick={() => setPlaying(true)}>
              <Icon name="play" size={22} />
            </button>
            <span class="video-badge">
              <Icon name="video" size={13} /> Video · {formatBytes(media.size)}
            </span>
          </div>
        )
      ) : null}
      <div class="file-card">
        <span class="file-icon">
          <Icon name={icon} size={22} />
        </span>
        <div class="file-meta">
          <div class="file-name" title={media.name}>
            {media.name}
          </div>
          <div class="file-sub">{formatBytes(media.size)}</div>
        </div>
        <div class="file-actions">
          {ready && action === 'code' ? (
            <Button size="sm" icon="code" busy={busy} onClick={() => void openCode()}>
              Codice
            </Button>
          ) : null}
          {ready && action === 'zip' ? (
            <Button size="sm" icon="folder" busy={busy} onClick={() => void openZip()}>
              Sfoglia
            </Button>
          ) : null}
          {ready && m.dir === 'in' ? (
            <Button size="sm" icon="download" onClick={() => void saveMedia(contact.id, m)}>
              Salva
            </Button>
          ) : null}
        </div>
      </div>
      {!ready ? <Fetch contact={contact} m={m} /> : null}
      {risky ? (
        <p class="file-warn">
          <Badge tone="warn">Attenzione</Badge> Questo tipo di file può essere eseguito sul dispositivo. Aprilo solo se ti fidi di chi te lo ha mandato e sai cosa contiene.
        </p>
      ) : null}
      {openImage && url ? (
        <Lightbox url={url} title={media.name} onSave={() => void saveMedia(contact.id, m)} onClose={() => setOpenImage(false)} />
      ) : null}
      {viewer ? (
        <CodeViewer title={viewer.title} entries={viewer.entries} onSave={() => void saveMedia(contact.id, m)} onClose={() => setViewer(null)} />
      ) : null}
    </div>
  );
}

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

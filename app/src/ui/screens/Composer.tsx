/**
 * La barra di scrittura: testo, allegati (foto, video, file) e note vocali.
 *
 * I pulsanti seguono i livelli di relazione, ma sono solo un aiuto: a decidere è sempre chi
 * RICEVE (un allegato non consentito viene scartato dall'altro lato). Qui si evita di offrire
 * azioni destinate a fallire e si spiega perché.
 */

import { useEffect, useRef, useState } from 'preact/hooks';

import { allowed, requiredLevel, type Capability } from '../../domain/permissions';
import { LEVEL_LABEL, LIMITS, type Contact } from '../../domain/types';
import { prepareChatImage } from '../chat-image';
import { Spinner, confirmDialog } from '../components';
import { formatClock } from '../format';
import { Icon, type IconName } from '../icons';
import { attempt, describeError, engine, filterOutgoing, notify, session } from '../state';
import { VoiceRecorder } from '../voice';
import { CodeShareModal } from './CodeSandbox';

type PickKind = 'image' | 'video' | 'file' | 'once';

const MAX_PER_BATCH = 10;
let videoWarned = false;

async function confirmVideo(): Promise<boolean> {
  if (videoWarned) return true;
  const yes = await confirmDialog({
    title: "Inviare il video così com'è?",
    text: (
      <>
        Le foto vengono ripulite dai dati nascosti, i <strong>video no</strong>: possono contenere la posizione GPS, la data e il modello del telefono. Invia solo video che puoi
        condividere con questa persona.
      </>
    ),
    confirmLabel: 'Invia il video',
  });
  if (yes) videoWarned = true;
  return yes;
}

function classify(file: File): PickKind {
  if (/^image\/(jpeg|png|webp)$/.test(file.type)) return 'image';
  if (/^video\/(mp4|webm)$/.test(file.type)) return 'video';
  return 'file';
}

const ITEMS: Array<{ kind: PickKind; icon: IconName; title: string; sub: string; cap: Capability; accept: string }> = [
  { kind: 'image', icon: 'image', title: 'Foto', sub: 'Compressa e senza metadati', cap: 'media', accept: 'image/jpeg,image/png,image/webp' },
  { kind: 'once', icon: 'eyeOff', title: 'Foto una sola volta', sub: 'Sparisce dopo l’apertura', cap: 'media', accept: 'image/jpeg,image/png,image/webp' },
  { kind: 'video', icon: 'video', title: 'Video', sub: 'Qualità originale', cap: 'media', accept: 'video/mp4,video/webm' },
  { kind: 'file', icon: 'file', title: 'File', sub: 'Documenti non compressi', cap: 'files', accept: '' },
];

export function Composer({ contact, onSending }: { contact: Contact; onSending: () => void }) {
  const selfKind = session.value?.kind ?? 'standard';
  const rich = contact.kind !== 'guest' && selfKind !== 'guest';
  const can = (cap: Capability) => allowed(cap, contact.levelTheyGive, contact.kind, selfKind);
  const canMedia = can('media');

  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState(false);
  const [codeModal, setCodeModal] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [limited, setLimited] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const recorder = useRef<VoiceRecorder | null>(null);
  const pickers = useRef<Record<PickKind, HTMLInputElement | null>>({ image: null, video: null, file: null, once: null });
  const coarse = useRef(window.matchMedia('(pointer: coarse)').matches);
  const id = contact.id;

  const resize = () => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  const send = async () => {
    const text = draft.trim();
    if (text === '') return;
    onSending();
    setDraft('');
    requestAnimationFrame(resize);
    const ok = await attempt(async () => engine().sendText(id, await filterOutgoing(text)));
    if (!ok) setDraft(text);
    input.current?.focus();
  };

  // ───────── allegati ─────────

  const sendFiles = async (files: File[], hint?: PickKind) => {
    if (files.length === 0 || busy) return;
    if (hint === 'once') files = files.filter((f) => classify(f) === 'image').slice(0, 1);
    if (files.length === 0) {
      if (hint === 'once') notify('La visualizzazione singola vale solo per le foto (JPEG, PNG, WebP).', 'warn');
      return;
    }
    if (files.length > MAX_PER_BATCH) {
      notify(`Puoi inviare fino a ${MAX_PER_BATCH} allegati alla volta.`, 'warn');
      files = files.slice(0, MAX_PER_BATCH);
    }
    onSending();
    try {
      for (const file of files) {
        const kind = hint ?? classify(file);
        setBusy(kind === 'image' || kind === 'once' ? 'Preparo la foto…' : 'Preparo l’invio…');
        const ok = await attempt(async () => {
          if (kind === 'image' || kind === 'once') {
            const img = await prepareChatImage(file);
            await engine().sendMedia(id, { type: 'image', blob: img.blob, mime: img.mime, w: img.w, h: img.h, ...(kind === 'once' ? { once: true } : {}) });
          } else if (kind === 'video') {
            if (!(await confirmVideo())) return;
            await engine().sendMedia(id, { type: 'video', blob: file, mime: file.type });
          } else {
            await engine().sendMedia(id, { type: 'file', blob: file, mime: file.type || 'application/octet-stream', name: file.name });
          }
        });
        if (!ok) break;
      }
    } finally {
      setBusy(null);
    }
  };
  const sendFilesRef = useRef(sendFiles);
  sendFilesRef.current = sendFiles;

  // Trascinare file sulla chat (PC).
  useEffect(() => {
    const chat = root.current?.closest('.chat');
    if (!chat || !rich) return;
    const over = (e: Event) => {
      const dt = (e as DragEvent).dataTransfer;
      if (dt && [...dt.types].includes('Files')) e.preventDefault();
    };
    const drop = (e: Event) => {
      const dt = (e as DragEvent).dataTransfer;
      if (!dt || dt.files.length === 0) return;
      e.preventDefault();
      void sendFilesRef.current([...dt.files]);
    };
    chat.addEventListener('dragover', over);
    chat.addEventListener('drop', drop);
    return () => {
      chat.removeEventListener('dragover', over);
      chat.removeEventListener('drop', drop);
    };
  }, [rich, id]);

  // Il menu si chiude con un tocco fuori o con Esc.
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: Event) => {
      if (!root.current?.querySelector('.attach-menu')?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('[data-attach-toggle]')) setMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  // ───────── note vocali ─────────

  useEffect(
    () => () => {
      // Cambiando chat o chiudendo la sessione il microfono si rilascia sempre.
      recorder.current?.cancel();
      recorder.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setElapsed(recorder.current?.elapsed() ?? 0), 250);
    return () => clearInterval(t);
  }, [recording]);

  const startRecording = async () => {
    if (recording || busy) return;
    const r = new VoiceRecorder(() => setLimited(true));
    try {
      await r.start();
    } catch (e) {
      notify(describeError(e), 'error');
      return;
    }
    recorder.current = r;
    setLimited(false);
    setElapsed(0);
    setRecording(true);
  };

  const cancelRecording = () => {
    recorder.current?.cancel();
    recorder.current = null;
    setRecording(false);
  };

  const sendRecording = async () => {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    setRecording(false);
    setBusy('Invio la nota vocale…');
    try {
      const note = await r.stop();
      if (note.durationMs < 600) {
        notify('Registrazione troppo breve.', 'info', 2500);
        return;
      }
      onSending();
      await attempt(() => engine().sendMedia(id, { type: 'voice', blob: note.blob, mime: note.mime, durationMs: note.durationMs }));
    } catch (e) {
      notify(describeError(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  // ───────── disegno ─────────

  const showMic = rich && canMedia && draft.trim() === '' && VoiceRecorder.supported();

  if (recording) {
    return (
      <div class="composer-wrap" ref={root}>
        <div class="composer rec-bar" role="group" aria-label="Registrazione di una nota vocale">
          <button type="button" class="composer-btn" aria-label="Annulla la registrazione" title="Annulla" onClick={cancelRecording}>
            <Icon name="trash" size={22} />
          </button>
          <div class="rec-info" role="status">
            <span class="rec-dot" aria-hidden="true" />
            <span class="rec-time">{formatClock(elapsed)}</span>
            <span class="rec-hint">{limited ? 'Limite di 2 minuti raggiunto' : 'Sto registrando…'}</span>
          </div>
          <button type="button" class="send-btn" aria-label="Invia la nota vocale" title="Invia" onClick={() => void sendRecording()}>
            <Icon name="send" size={20} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div class="composer-wrap" ref={root}>
      {menu ? (
        <div class="attach-menu" role="menu" aria-label="Allega">
          {ITEMS.map((it) => {
            const ok = can(it.cap);
            return (
              <button
                key={it.kind}
                type="button"
                role="menuitem"
                class="attach-item"
                aria-disabled={!ok}
                onClick={() => {
                  if (!ok) {
                    notify(`Serve il livello «${LEVEL_LABEL[requiredLevel(it.cap)]}» con questo contatto, deciso da lui.`, 'info', 5000);
                    return;
                  }
                  setMenu(false);
                  pickers.current[it.kind]?.click();
                }}
              >
                <Icon name={it.icon} size={20} />
                <span>
                  <span class="attach-title">{it.title}</span>
                  <small>{ok ? it.sub : `Serve il livello ${LEVEL_LABEL[requiredLevel(it.cap)]}`}</small>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {ITEMS.map((it) => (
        <input
          key={it.kind}
          ref={(el) => {
            pickers.current[it.kind] = el;
          }}
          type="file"
          class="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          multiple={it.kind !== 'video' && it.kind !== 'once'}
          {...(it.accept ? { accept: it.accept } : {})}
          onChange={(e) => {
            const el = e.currentTarget as HTMLInputElement;
            const files = [...(el.files ?? [])];
            el.value = '';
            void sendFiles(files, it.kind);
          }}
        />
      ))}
      {busy ? (
        <div class="composer-busy" role="status">
          <Spinner size={14} /> {busy}
        </div>
      ) : null}
      <form
        class="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {rich ? (
          <button
            type="button"
            class="composer-btn"
            data-attach-toggle
            aria-label="Allega"
            aria-haspopup="menu"
            aria-expanded={menu}
            title="Allega una foto, un video o un file"
            onClick={() => setMenu(!menu)}
          >
            <Icon name="paperclip" size={22} />
          </button>
        ) : null}
        <button
          type="button"
          class="composer-btn"
          aria-label="Share code in closed terminal"
          title="Closed Terminal Code"
          onClick={() => setCodeModal(true)}
        >
          <Icon name="terminal" size={20} />
        </button>
        <textarea
          ref={input}
          class="composer-input"
          rows={1}
          placeholder="Scrivi un messaggio"
          aria-label="Messaggio"
          value={draft}
          maxLength={LIMITS.messageChars}
          onInput={(e) => {
            setDraft((e.target as HTMLTextAreaElement).value);
            resize();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse.current) {
              e.preventDefault();
              void send();
            }
          }}
          onPaste={(e) => {
            const files = [...(e.clipboardData?.files ?? [])];
            if (rich && files.length > 0) {
              e.preventDefault();
              void sendFiles(files);
            }
          }}
          autocomplete="off"
          autocapitalize="sentences"
          enterkeyhint="send"
        />
        {showMic ? (
          <button type="button" class="send-btn" aria-label="Registra una nota vocale" title="Nota vocale" onClick={() => void startRecording()}>
            <Icon name="mic" size={20} />
          </button>
        ) : (
          <button type="submit" class="send-btn" aria-label="Invia" disabled={draft.trim() === ''}>
            <Icon name="send" size={20} />
          </button>
        )}
      </form>
      {draft.length > LIMITS.messageChars - 200 ? <span class="composer-count">{LIMITS.messageChars - draft.length}</span> : null}
      {codeModal ? (
        <CodeShareModal
          onClose={() => setCodeModal(false)}
          onSend={(formatted) => {
            onSending();
            void attempt(async () => engine().sendText(id, await filterOutgoing(formatted)));
          }}
        />
      ) : null}
    </div>
  );
}

import { useRef, useState } from 'preact/hooks';

import { LIMITS } from '../../../domain/types';
import { Avatar, Button, Card, TextArea, TextInput, copyText } from '../../components';
import { FramePicker } from '../../FramePicker';
import { useOwnFrame, useOwnImage } from '../../hooks';
import { prepareImage, prepareVideoAnimation } from '../../image';
import { Icon } from '../../icons';
import { isVideoFile, type Clip, type Crop } from '../../media-edit';
import { attempt, engine, notify, ownProfile, session } from '../../state';
import { VideoEditor } from '../../VideoEditor';

type Slot = 'pfp' | 'banner';

export function ProfileSettings() {
  const m = engine();
  const p = ownProfile.value;
  const guest = session.value?.isGuest ?? false;
  const [name, setName] = useState(p?.name ?? '');
  const [bio, setBio] = useState(p?.bio ?? '');
  const [busyImage, setBusyImage] = useState<Slot | null>(null);
  const [editor, setEditor] = useState<{ slot: Slot; file: File } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [pickingFrame, setPickingFrame] = useState(false);
  const [busyFrame, setBusyFrame] = useState(false);
  const pfp = useOwnImage('pfp');
  const banner = useOwnImage('banner');
  const frame = useOwnFrame();
  const pfpInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);

  if (!p) return null;

  const upload = async (slot: Slot, file: File | undefined) => {
    if (!file) return;
    if (isVideoFile(file)) {
      setEditor({ slot, file });
      return;
    }
    setBusyImage(slot);
    const ok = await attempt(async () => {
      const img = await prepareImage(file, slot);
      await m.setOwnImage(slot, img.data, img.mime);
    });
    setBusyImage(null);
    if (ok) notify('Immagine aggiornata.', 'ok', 2500);
  };

  const confirmEditor = async (crop: Crop, clip: Clip) => {
    if (!editor) return;
    setExporting(true);
    const ok = await attempt(async () => {
      const gif = await prepareVideoAnimation(editor.file, editor.slot, crop, clip);
      await m.setOwnImage(editor.slot, gif.data, gif.mime);
    });
    setExporting(false);
    if (ok) {
      const slot = editor.slot;
      setEditor(null);
      notify(slot === 'pfp' ? 'Foto profilo animata aggiornata.' : 'Banner animato aggiornato.', 'ok', 2500);
    }
  };

  const saveFrame = async (id: string | null) => {
    setBusyFrame(true);
    const ok = await attempt(() => m.setOwnFrame(id));
    setBusyFrame(false);
    if (ok) {
      setPickingFrame(false);
      notify(id ? 'Cornice aggiornata.' : 'Cornice rimossa.', 'ok', 2500);
    }
  };

  const dirty = name.trim() !== p.name || bio !== p.bio;

  return (
    <>
      {guest ? (
        <div class="callout">
          <Icon name="info" size={18} />
          <div>
            Gli ospiti hanno un nome casuale che non si può cambiare, e nessuna foto o biografia. Per un profilo completo crea un account standard.
          </div>
        </div>
      ) : null}

      <Card>
        <div class="card-title">
          <Icon name="user" size={16} /> Come ti vedono
        </div>
        <form
          class="form"
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(() => m.setProfile({ name, bio })).then((ok) => ok && notify('Profilo aggiornato.', 'ok', 2500));
          }}
        >
          <TextInput
            label="Nome visibile"
            value={name}
            maxLength={LIMITS.nameChars}
            disabled={guest}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
            hint={guest ? 'Assegnato automaticamente dalla tua chiave.' : 'Puoi cambiarlo quando vuoi.'}
          />
          {!guest ? (
            <TextArea
              label="Biografia"
              rows={3}
              value={bio}
              maxLength={LIMITS.bioChars}
              onInput={(e) => setBio((e.target as HTMLTextAreaElement).value)}
              hint={`${LIMITS.bioChars - bio.length} caratteri rimasti.`}
            />
          ) : null}
          {!guest ? (
            <Button type="submit" variant="primary" disabled={!dirty}>
              Salva
            </Button>
          ) : null}
        </form>
      </Card>

      {!guest ? (
        <Card>
          <div class="card-title">
            <Icon name="image" size={16} /> Immagini
          </div>
          <div class="profile-images">
            <div class="image-row">
              <Avatar id={m.fingerprint} size={64} src={pfp} frame={frame} />
              <div class="grow">
                <b>Foto profilo</b>
                <div class="small muted">Quadrata, fino a 30 KB. Con un video puoi creare una GIF animata (fino a 300 KB).</div>
              </div>
              <Button size="sm" busy={busyImage === 'pfp'} onClick={() => pfpInput.current?.click()}>
                Scegli
              </Button>
              {p.hasPfp ? (
                <Button size="sm" variant="ghost" onClick={() => void attempt(() => m.removeOwnImage('pfp'))}>
                  Rimuovi
                </Button>
              ) : null}
              <input ref={pfpInput} aria-label="Scegli la foto profilo" type="file" accept="image/jpeg,image/png,image/webp,video/*" class="sr-only" tabIndex={-1} onChange={(e) => {
                const input = e.target as HTMLInputElement;
                void upload('pfp', input.files?.[0]).then(() => (input.value = ''));
              }} />
            </div>
            <div class="image-row">
              {banner ? <img class="image-preview-banner" src={banner} alt="" /> : <div class="image-preview-banner" />}
              <div class="grow">
                <b>Banner</b>
                <div class="small muted">Largo 3:1, fino a 30 KB. Con un video puoi creare una GIF animata (fino a 300 KB).</div>
              </div>
              <Button size="sm" busy={busyImage === 'banner'} onClick={() => bannerInput.current?.click()}>
                Scegli
              </Button>
              {p.hasBanner ? (
                <Button size="sm" variant="ghost" onClick={() => void attempt(() => m.removeOwnImage('banner'))}>
                  Rimuovi
                </Button>
              ) : null}
              <input ref={bannerInput} aria-label="Scegli il banner" type="file" accept="image/jpeg,image/png,image/webp,video/*" class="sr-only" tabIndex={-1} onChange={(e) => {
                const input = e.target as HTMLInputElement;
                void upload('banner', input.files?.[0]).then(() => (input.value = ''));
              }} />
            </div>
            <div class="image-row">
              <Avatar id={m.fingerprint} size={64} frame={frame} />
              <div class="grow">
                <b>Cornice profilo</b>
                <div class="small muted">50 cornici statiche e 50 animate.</div>
              </div>
              <Button size="sm" onClick={() => setPickingFrame(true)}>
                {frame ? 'Cambia' : 'Scegli'}
              </Button>
              {frame ? (
                <Button size="sm" variant="ghost" onClick={() => void saveFrame(null)} disabled={busyFrame}>
                  Rimuovi
                </Button>
              ) : null}
            </div>
          </div>
          <p class="small muted" style={{ marginTop: '12px' }}>
            I metadati (posizione, data) vengono rimossi automaticamente. Foto, banner e cornice sono visibili solo agli Amici reciproci.
          </p>
        </Card>
      ) : null}

      <Card>
        <div class="card-title">
          <Icon name="key" size={16} /> Il tuo ID
        </div>
        <div class="userid">{m.userId}</div>
        <div class="row" style={{ marginTop: '12px' }}>
          <Button icon="copy" onClick={async () => notify((await copyText(m.userId)) ? 'ID copiato.' : 'Impossibile copiare.', 'info', 2500)}>
            Copia ID
          </Button>
        </div>
      </Card>

      {editor ? (
        <VideoEditor
          slot={editor.slot}
          file={editor.file}
          busy={exporting}
          onCancel={() => !exporting && setEditor(null)}
          onConfirm={(crop, clip) => void confirmEditor(crop, clip)}
        />
      ) : null}

      {pickingFrame ? (
        <FramePicker
          current={frame}
          pfp={pfp}
          avatarId={m.fingerprint}
          busy={busyFrame}
          onCancel={() => !busyFrame && setPickingFrame(false)}
          onSave={(id) => void saveFrame(id)}
        />
      ) : null}
    </>
  );
}

import { useRef, useState } from 'preact/hooks';

import { LIMITS } from '../../../domain/types';
import { Avatar, Button, Card, TextArea, TextInput, copyText } from '../../components';
import { useOwnImage } from '../../hooks';
import { prepareImage } from '../../image';
import { Icon } from '../../icons';
import { attempt, engine, notify, ownProfile, session } from '../../state';

type Slot = 'pfp' | 'banner';

export function ProfileSettings() {
  const m = engine();
  const p = ownProfile.value;
  const guest = session.value?.isGuest ?? false;
  const [name, setName] = useState(p?.name ?? '');
  const [bio, setBio] = useState(p?.bio ?? '');
  const [busyImage, setBusyImage] = useState<Slot | null>(null);
  const pfp = useOwnImage('pfp');
  const banner = useOwnImage('banner');
  const pfpInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);

  if (!p) return null;

  const upload = async (slot: Slot, file: File | undefined) => {
    if (!file) return;
    setBusyImage(slot);
    const ok = await attempt(async () => {
      const img = await prepareImage(file, slot);
      await m.setOwnImage(slot, img.data, img.mime);
    });
    setBusyImage(null);
    if (ok) notify('Immagine aggiornata.', 'ok', 2500);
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
              <Avatar id={m.fingerprint} size={64} src={pfp} />
              <div class="grow">
                <b>Foto profilo</b>
                <div class="small muted">Quadrata, fino a 30 KB.</div>
              </div>
              <Button size="sm" busy={busyImage === 'pfp'} onClick={() => pfpInput.current?.click()}>
                Scegli
              </Button>
              {p.hasPfp ? (
                <Button size="sm" variant="ghost" onClick={() => void attempt(() => m.removeOwnImage('pfp'))}>
                  Rimuovi
                </Button>
              ) : null}
              <input ref={pfpInput} aria-label="Scegli la foto profilo" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabIndex={-1} onChange={(e) => {
                const input = e.target as HTMLInputElement;
                void upload('pfp', input.files?.[0]).then(() => (input.value = ''));
              }} />
            </div>
            <div class="image-row">
              {banner ? <img class="image-preview-banner" src={banner} alt="" /> : <div class="image-preview-banner" />}
              <div class="grow">
                <b>Banner</b>
                <div class="small muted">Largo 3:1, fino a 30 KB.</div>
              </div>
              <Button size="sm" busy={busyImage === 'banner'} onClick={() => bannerInput.current?.click()}>
                Scegli
              </Button>
              {p.hasBanner ? (
                <Button size="sm" variant="ghost" onClick={() => void attempt(() => m.removeOwnImage('banner'))}>
                  Rimuovi
                </Button>
              ) : null}
              <input ref={bannerInput} aria-label="Scegli il banner" type="file" accept="image/jpeg,image/png,image/webp" class="sr-only" tabIndex={-1} onChange={(e) => {
                const input = e.target as HTMLInputElement;
                void upload('banner', input.files?.[0]).then(() => (input.value = ''));
              }} />
            </div>
          </div>
          <p class="small muted" style={{ marginTop: '12px' }}>
            I metadati (posizione, data) vengono rimossi automaticamente. Visibili solo agli Amici reciproci.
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
    </>
  );
}

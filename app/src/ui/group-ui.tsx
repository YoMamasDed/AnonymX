import { GROUP_COLORS, GROUP_ICONS } from '../domain/groups';
import { Icon, isIconName, type IconName } from './icons';

const ICON_LABELS: Record<string, string> = {
  chat: 'Chat',
  rocket: 'Razzo',
  shield: 'Scudo',
  bolt: 'Fulmine',
  target: 'Obiettivo',
  flame: 'Fiamma',
  gamepad: 'Giochi',
  book: 'Lettura',
  music: 'Musica',
  globe: 'Globo',
  cpu: 'Tecnologia',
  sparkle: 'Magia',
};

const COLOR_LABELS: Record<string, string> = {
  '#c2542b': 'Brace',
  '#a87a2c': 'Ocra',
  '#9c3d3d': 'Mattone',
  '#8a3f66': 'Prugna',
  '#5f4b9e': 'Viola',
  '#3c62a8': 'Blu',
  '#2e7885': 'Petrolio',
  '#3d7a58': 'Bosco',
};

function groupIconName(icon: string): IconName | null {
  return isIconName(icon) && (GROUP_ICONS as readonly string[]).includes(icon) ? icon : null;
}

export function GroupAvatar({
  icon,
  color,
  src,
  large = false,
}: {
  icon: string;
  color: string;
  src?: string | null;
  large?: boolean;
}) {
  const name = groupIconName(icon);
  return (
    <span
      class={`grp-avatar${large ? ' grp-avatar-lg' : ''}${src ? ' has-pic' : ''}`}
      style={{ ['--grp' as string]: color }}
      aria-hidden="true"
    >
      {src ? (
        <img class="grp-avatar-img" src={src} alt="" draggable={false} />
      ) : name ? (
        <Icon name={name} size={large ? 28 : 20} />
      ) : (
        <span class="grp-avatar-glyph">{icon.slice(0, 4)}</span>
      )}
    </span>
  );
}

export function GroupIconPicker({
  value,
  onChange,
  picUrl,
  onPickImage,
  onClearImage,
  busy = false,
}: {
  value: string;
  onChange: (icon: string) => void;
  picUrl?: string | null;
  onPickImage?: (file: File) => void;
  onClearImage?: () => void;
  busy?: boolean;
}) {
  const hasPic = !!picUrl;
  return (
    <>
      <div class="grp-icon-grid" role="radiogroup" aria-label="Icona del gruppo">
        {GROUP_ICONS.map((name) => {
          const on = !hasPic && value === name;
          return (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={ICON_LABELS[name] ?? name}
              title={ICON_LABELS[name] ?? name}
              class={`grp-icon-btn${on ? ' is-selected' : ''}`}
              onClick={() => onChange(name)}
            >
              <Icon name={name} size={20} />
            </button>
          );
        })}
      </div>
      {onPickImage ? (
        <div class="grp-pic-row">
          <label class={`grp-pic-btn${hasPic ? ' is-set' : ''}${busy ? ' is-busy' : ''}`}>
            <input
              type="file"
              class="sr-only"
              accept="image/jpeg,image/png,image/webp"
              disabled={busy}
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                input.value = '';
                if (file) onPickImage(file);
              }}
            />
            <Icon name="image" size={16} />
            <span>{busy ? 'Elaboro…' : hasPic ? 'Cambia immagine' : 'Usa un’immagine'}</span>
          </label>
          {hasPic && onClearImage ? (
            <button type="button" class="grp-pic-clear" onClick={onClearImage}>
              Rimuovi
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function GroupColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div class="grp-color-grid" role="radiogroup" aria-label="Colore del gruppo">
      {GROUP_COLORS.map((c) => {
        const on = value === c;
        return (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={COLOR_LABELS[c] ?? c}
            title={COLOR_LABELS[c] ?? c}
            class={`grp-color-btn${on ? ' is-selected' : ''}`}
            style={{ ['--grp' as string]: c }}
            onClick={() => onChange(c)}
          >
            {on ? <Icon name="check" size={15} /> : null}
          </button>
        );
      })}
    </div>
  );
}

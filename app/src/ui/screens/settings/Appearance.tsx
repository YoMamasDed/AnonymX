import { useEffect, useId, useRef, useState } from 'preact/hooks';

import { ColorField, ColorPanel } from '../../color-picker';
import { Button, Card, Field, Segmented, TextArea, TextInput, copyText } from '../../components';
import { Icon } from '../../icons';
import { DEFAULT_THEME, PRESETS, contrastRatio, parseTheme, type Theme } from '../../theme';
import { notify, setTheme, theme } from '../../state';

type ColorKey = 'bg' | 'accent' | 'text';

const COLOR_FIELDS: ReadonlyArray<{ key: ColorKey; label: string }> = [
  { key: 'bg', label: 'Sfondo' },
  { key: 'accent', label: 'Accento' },
  { key: 'text', label: 'Testo' },
];

const SWATCHES: Record<ColorKey, readonly string[]> = {
  bg: ['#000000', '#0B0F14', '#050A16', '#04100A', '#1A1410', '#12060F', '#1F1F1F', '#262626', '#FAF7F2', '#FFF8EE', '#F5F1EA', '#FFFFFF'],
  accent: ['#FF6600', '#FF8A3D', '#FFD400', '#E85D04', '#FF5E6C', '#F472B6', '#A78BFA', '#4DA3FF', '#22D3EE', '#3DDC84'],
  text: ['#FFFFFF', '#F2F2F2', '#ECECEC', '#E8EEF9', '#D4D4D4', '#A3A3A3', '#71717A', '#1B1B1B', '#111827', '#000000'],
};

function ThemeCard({ t, active }: { t: Theme; active: boolean }) {
  return (
    <button type="button" class={`theme-card${active ? ' is-active' : ''}`} onClick={() => setTheme(t)} aria-pressed={active}>
      <div class="theme-preview" style={{ background: t.bg }}>
        <i style={{ background: t.accent }} />
        <i style={{ background: t.text, opacity: '0.35' }} />
      </div>
      <span>{t.name}</span>
    </button>
  );
}

export function AppearanceSettings() {
  const current = theme.value;
  const [draft, setDraft] = useState<Theme>(current);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [openColor, setOpenColor] = useState<ColorKey | null>(null);
  const triggers = useRef<Partial<Record<ColorKey, HTMLButtonElement | null>>>({});
  const panelId = useId();

  useEffect(() => setDraft(current), [current]);

  const contrast = contrastRatio(draft.bg, draft.text);
  const readable = contrast >= 3;

  const closeColor = () => {
    const key = openColor;
    setOpenColor(null);
    if (key) requestAnimationFrame(() => triggers.current[key]?.focus());
  };

  const edit = (patch: Partial<Theme>) => {
    const next = { ...draft, ...patch, id: 'personalizzato', name: patch.name ?? (draft.id === 'personalizzato' ? draft.name : 'Personalizzato') };
    setDraft(next);
    const parsed = parseTheme(next);
    if (parsed) setTheme(parsed);
  };

  const json = JSON.stringify(current, null, 2);

  return (
    <>
      <Card>
        <div class="card-title">
          <Icon name="palette" size={16} /> Temi
        </div>
        <div class="theme-grid">
          {PRESETS.map((t) => (
            <ThemeCard key={t.id} t={t} active={current.id === t.id} />
          ))}
        </div>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="sliders" size={16} /> Personalizza
        </div>
        <div class="form">
          <TextInput label="Nome del tema" value={draft.name} maxLength={40} onInput={(e) => edit({ name: (e.target as HTMLInputElement).value })} />
          <div class="color-row">
            {COLOR_FIELDS.map((f) => (
              <ColorField
                key={f.key}
                label={f.label}
                value={draft[f.key]}
                open={openColor === f.key}
                panelId={panelId}
                buttonRef={(el) => {
                  triggers.current[f.key] = el;
                }}
                onToggle={() => setOpenColor((cur) => (cur === f.key ? null : f.key))}
                onClose={closeColor}
              />
            ))}
          </div>
          {openColor ? (
            <ColorPanel
              id={panelId}
              label={COLOR_FIELDS.find((f) => f.key === openColor)!.label}
              value={draft[openColor]}
              swatches={SWATCHES[openColor]}
              onChange={(hex) => {
                const patch: Partial<Theme> = {};
                patch[openColor] = hex;
                edit(patch);
              }}
              onClose={closeColor}
            />
          ) : null}
          {!readable ? (
            <p class="field-error" role="alert">
              Il testo non contrasta abbastanza con lo sfondo ({contrast.toFixed(1)}:1, ne servono almeno 3:1): non lo applico.
            </p>
          ) : null}
          <Field label={`Angoli arrotondati: ${draft.radius}px`}>
            <input type="range" min={0} max={28} step={1} value={draft.radius} onInput={(e) => edit({ radius: Number((e.target as HTMLInputElement).value) })} aria-label="Arrotondamento" />
          </Field>
          <Field label={`Dimensione del testo: ${Math.round(draft.fontScale * 100)}%`}>
            <input type="range" min={0.85} max={1.4} step={0.05} value={draft.fontScale} onInput={(e) => edit({ fontScale: Number((e.target as HTMLInputElement).value) })} aria-label="Dimensione del testo" />
          </Field>
          <Segmented<Theme['density']>
            label="Densità"
            value={draft.density}
            onChange={(density) => edit({ density })}
            options={[
              { value: 'comfortable', label: 'Comoda' },
              { value: 'compact', label: 'Compatta' },
            ]}
          />
          <Button variant="ghost" icon="refresh" onClick={() => setTheme(DEFAULT_THEME)}>
            Ripristina Nero Deep + Cyber Orange
          </Button>
        </div>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="download" size={16} /> Esporta e importa
        </div>
        <div class="form">
          <p class="small muted">
            Copia il codice qui sotto per condividere il tema, oppure incollane uno per applicarlo.
          </p>
          <TextArea class="code" label="Tema attuale" readOnly value={json} rows={9} spellcheck={false} />
          <div class="row">
            <Button icon="copy" onClick={async () => notify((await copyText(json)) ? 'Tema copiato.' : 'Impossibile copiare.', 'info', 2500)}>
              Copia
            </Button>
          </div>
          <TextArea
            class="code"
            label="Importa un tema"
            value={importText}
            rows={6}
            spellcheck={false}
            placeholder='{"name":"…","bg":"#000000","accent":"#FF6600","text":"#F2F2F2","radius":14,"fontScale":1,"density":"comfortable"}'
            error={importError}
            onInput={(e) => {
              setImportText((e.target as HTMLTextAreaElement).value);
              setImportError(null);
            }}
          />
          <Button
            disabled={importText.trim() === ''}
            onClick={() => {
              let parsed: Theme | null = null;
              try {
                parsed = parseTheme(JSON.parse(importText));
              } catch {
                parsed = null;
              }
              if (!parsed) {
                setImportError('Tema non valido: servono nome, tre colori esadecimali (#RRGGBB), angoli 0–28, testo 0,85–1,4, densità e un contrasto sufficiente.');
                return;
              }
              setTheme(parsed);
              setImportText('');
              notify(`Tema «${parsed.name}» applicato.`, 'ok');
            }}
          >
            Importa e applica
          </Button>
        </div>
      </Card>
    </>
  );
}

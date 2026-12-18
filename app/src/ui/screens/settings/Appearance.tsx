import { useEffect, useState } from 'preact/hooks';

import { Button, Card, Field, Segmented, TextArea, TextInput, copyText } from '../../components';
import { Icon } from '../../icons';
import { DEFAULT_THEME, PRESETS, contrastRatio, parseTheme, type Theme } from '../../theme';
import { notify, setTheme, theme } from '../../state';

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

  // Se il tema cambia dall'esterno (preset, importazione) la bozza lo segue.
  useEffect(() => setDraft(current), [current]);

  const contrast = contrastRatio(draft.bg, draft.text);
  const readable = contrast >= 3;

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
            <Field label="Primario (sfondo)">
              <input class="input" type="color" value={draft.bg.toLowerCase()} onInput={(e) => edit({ bg: (e.target as HTMLInputElement).value.toUpperCase() })} aria-label="Colore primario" />
            </Field>
            <Field label="Accento">
              <input class="input" type="color" value={draft.accent.toLowerCase()} onInput={(e) => edit({ accent: (e.target as HTMLInputElement).value.toUpperCase() })} aria-label="Colore d'accento" />
            </Field>
            <Field label="Testo">
              <input class="input" type="color" value={draft.text.toLowerCase()} onInput={(e) => edit({ text: (e.target as HTMLInputElement).value.toUpperCase() })} aria-label="Colore del testo" />
            </Field>
          </div>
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

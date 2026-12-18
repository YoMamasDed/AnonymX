/**
 * Plugin locali: temi (solo dati) e filtri di testo in WebAssembly isolato.
 *
 * Qui si installano, si accendono e spengono, si rimuovono e si provano. Prima di installare si
 * mostra chiaramente COSA farebbe il plugin e cosa NON può fare, con l'impronta SHA-256 del
 * modulo da confrontare con quella dell'autore.
 */

import { useRef, useState } from 'preact/hooks';

import type { PluginInfo } from '../../../plugins/host';
import { parsePluginFile, shortFingerprint, type ParsedPlugin } from '../../../plugins/manifest';
import { PLUGIN_LIMITS, PluginError } from '../../../plugins/types';
import { Badge, Button, Card, Empty, Switch, TextArea, TextInput, confirmDialog } from '../../components';
import { Icon } from '../../icons';
import { attempt, describeError, notify, pluginList, plugins, pluginsAvailable, setTheme, theme } from '../../state';

const HOOK_TEXT = {
  outgoing: 'testo in uscita',
  incoming: 'testo in entrata',
} as const;

function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} byte` : `${(bytes / 1024).toFixed(1).replace('.', ',')} KiB`;
}

/** Ciò che il plugin farebbe e, subito sotto, ciò che non può fare in nessun caso. */
function Capabilities({ parsed }: { parsed: ParsedPlugin }) {
  const m = parsed.manifest;
  if (m.kind === 'theme') {
    return <p class="small">Cambia soltanto i colori e le forme dell'app. È un elenco di valori: non contiene codice.</p>;
  }
  return (
    <>
      <ul class="stack small" style={{ gap: '6px' }}>
        {m.hooks.includes('outgoing') ? (
          <li>
            Legge e può modificare il testo di ogni messaggio che scrivi, <b>prima</b> dell'invio.
          </li>
        ) : null}
        {m.hooks.includes('incoming') ? (
          <li>
            Legge e può modificare il testo dei messaggi che ricevi, <b>solo per mostrarli</b>.
          </li>
        ) : null}
      </ul>
      <p class="small muted" style={{ marginTop: '8px' }}>
        Non può: usare la rete, vedere i tuoi contatti o le altre chat, leggere file o chiavi, né ricordare qualcosa tra un messaggio e l'altro. Se si blocca viene fermato; se dà
        errori viene spento.
      </p>
    </>
  );
}

function InstallSummary({ parsed, replacing }: { parsed: ParsedPlugin; replacing: PluginInfo | undefined }) {
  const m = parsed.manifest;
  return (
    <div class="stack" style={{ gap: '10px' }}>
      <dl class="kv">
        <div class="kv-row">
          <dt>Nome</dt>
          <dd>
            {m.name} <span class="muted">v{m.version}</span>
          </dd>
        </div>
        <div class="kv-row">
          <dt>Autore</dt>
          <dd>{m.author || 'non indicato'}</dd>
        </div>
        <div class="kv-row">
          <dt>Tipo</dt>
          <dd>{m.kind === 'theme' ? 'Tema' : `Filtro di testo (${m.hooks.map((h) => HOOK_TEXT[h]).join(' e ')})`}</dd>
        </div>
        <div class="kv-row">
          <dt>Impronta SHA-256</dt>
          <dd class="mono small" style={{ wordBreak: 'break-all' }}>
            {parsed.sha256}
          </dd>
        </div>
        {parsed.wasm ? (
          <div class="kv-row">
            <dt>Dimensione</dt>
            <dd>{formatSize(parsed.wasm.length)}</dd>
          </div>
        ) : null}
      </dl>
      {m.description ? <p class="small">{m.description}</p> : null}
      <Capabilities parsed={parsed} />
      {m.kind === 'filter' ? <p class="small muted">Confronta l'impronta con quella pubblicata dall'autore: se non coincide, non è lo stesso plugin.</p> : null}
      {replacing ? (
        <p class="small">
          <b>Sostituisce</b> la versione {replacing.version} già installata
          {replacing.enabled || replacing.kind === 'theme' ? '' : ' (che è spenta e resterà spenta)'}.
        </p>
      ) : null}
    </div>
  );
}

function PluginRow({ p }: { p: PluginInfo }) {
  const [busy, setBusy] = useState(false);
  const host = plugins();
  const isTheme = p.kind === 'theme';
  const applied = isTheme && p.theme !== undefined && theme.value.bg === p.theme.bg && theme.value.accent === p.theme.accent && theme.value.text === p.theme.text;
  return (
    <li class="plugin-row">
      <div class="plugin-body" role="group" aria-label={p.name}>
        <div class="plugin-head">
          <span class="plugin-name">{p.name}</span>
          <span class="muted small">v{p.version}</span>
          <Badge tone={isTheme ? 'accent' : 'neutral'}>{isTheme ? 'Tema' : 'Filtro'}</Badge>
          {p.problem ? <Badge tone="warn">{p.blocksSending ? 'Blocca l’invio' : 'Sospeso'}</Badge> : null}
        </div>
        {p.author ? <div class="small muted">{p.author}</div> : null}
        {p.description ? <p class="small">{p.description}</p> : null}
        <div class="small muted">
          {isTheme ? 'Cambia solo colori e forme' : `Agisce su: ${p.hooks.map((h) => HOOK_TEXT[h]).join(' e ')}`} · impronta{' '}
          <span class="mono plugin-fp" title={p.sha256}>
            {shortFingerprint(p.sha256)}
          </span>
          {p.size > 0 ? ` · ${formatSize(p.size)}` : ''}
        </div>
        {p.problem ? (
          <div class="callout callout-warn" role="note">
            <Icon name="alert" size={18} />
            <div class="grow">
              {p.problem}
              {p.blocksSending ? <> Finché non lo ripari o lo spegni, i messaggi che scrivi <b>non vengono inviati</b>.</> : null}
            </div>
          </div>
        ) : null}
        <div class="plugin-actions">
          {isTheme ? (
            <Button size="sm" icon="palette" disabled={applied} onClick={() => p.theme && setTheme(p.theme)}>
              {applied ? 'In uso' : 'Applica'}
            </Button>
          ) : p.problem ? (
            <div class="row">
              <Button
                size="sm"
                icon="refresh"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void attempt(() => host.setEnabled(p.id, true)).finally(() => setBusy(false));
                }}
              >
                Riprova
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void attempt(() => host.setEnabled(p.id, false)).finally(() => setBusy(false));
                }}
              >
                Spegni
              </Button>
            </div>
          ) : (
            <Switch
              checked={p.enabled}
              disabled={busy}
              label="Attivo"
              onChange={(on) => {
                setBusy(true);
                void attempt(() => host.setEnabled(p.id, on)).finally(() => setBusy(false));
              }}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            disabled={busy}
            onClick={async () => {
              const yes = await confirmDialog({
                title: `Rimuovere «${p.name}»?`,
                text: 'Il plugin e il suo modulo vengono cancellati da questo dispositivo. I messaggi già scritti o ricevuti non cambiano.',
                confirmLabel: 'Rimuovi',
                danger: true,
              });
              if (yes) await attempt(() => host.remove(p.id));
            }}
          >
            Rimuovi
          </Button>
        </div>
      </div>
    </li>
  );
}

function Tester() {
  const [text, setText] = useState('Chiamami al 3331234567 SUBITO SUBITO SUBITO');
  const [result, setResult] = useState<{ out: string; inn: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const host = plugins();
    let out: string;
    try {
      out = await host.outgoing(text);
    } catch (e) {
      out = `✗ ${describeError(e)}`;
    }
    const inn = await host.incoming(text);
    setResult({ out, inn });
    setBusy(false);
  };
  return (
    <Card>
      <div class="card-title">
        <Icon name="play" size={16} /> Prova i filtri attivi
      </div>
      <div class="form">
        <TextInput label="Testo di prova" value={text} maxLength={500} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        <div class="row">
          <Button icon="play" busy={busy} onClick={() => void run()} disabled={text.trim() === ''}>
            Prova
          </Button>
        </div>
        {result ? (
          <dl class="kv" aria-live="polite">
            <div class="kv-row">
              <dt>Verrebbe inviato</dt>
              <dd class="plugin-result" data-testid="plugin-out">
                {result.out}
              </dd>
            </div>
            <div class="kv-row">
              <dt>Lo vedresti così</dt>
              <dd class="plugin-result" data-testid="plugin-in">
                {result.inn}
              </dd>
            </div>
          </dl>
        ) : null}
        <p class="small muted">La prova non invia nulla a nessuno.</p>
      </div>
    </Card>
  );
}

export function PluginsSettings() {
  const available = pluginsAvailable.value;
  const list = pluginList.value;
  const picker = useRef<HTMLInputElement>(null);
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!available) {
    return (
      <Card>
        <div class="card-title">
          <Icon name="box" size={16} /> Plugin locali
        </div>
        <Empty icon="lock" title="Non disponibili per gli ospiti">
          Un account ospite vive solo in memoria e non ha un archivio cifrato dove tenere i plugin: per prudenza non li può usare. Entra con un account standard per installarli. I
          temi si cambiano comunque da Aspetto.
        </Empty>
      </Card>
    );
  }

  const install = async (text: string): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const parsed = await parsePluginFile(text);
      const replacing = list.find((p) => p.id === parsed.manifest.id);
      const yes = await confirmDialog({
        title: `${replacing ? 'Aggiornare' : 'Installare'} «${parsed.manifest.name}»?`,
        text: <InstallSummary parsed={parsed} replacing={replacing} />,
        confirmLabel: replacing ? 'Aggiorna' : 'Installa e attiva',
      });
      if (!yes) return;
      await plugins().install(parsed);
      setPasted('');
      notify(`«${parsed.manifest.name}» installato.`, 'ok');
    } catch (e) {
      // I problemi del file si scrivono accanto al campo; gli altri (archivio pieno, Worker assente…) in un avviso.
      if (e instanceof PluginError && (e.code === 'invalid' || e.code === 'unavailable')) setError(e.message);
      else notify(describeError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const onPick = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    if (file.size > PLUGIN_LIMITS.fileChars * 2) {
      setError('Il file è troppo grande per essere un plugin.');
      return;
    }
    await install(await file.text());
  };

  const hasActiveFilter = list.some((p) => p.kind === 'filter' && p.enabled);

  return (
    <>
      <Card>
        <div class="card-title">
          <Icon name="box" size={16} /> Plugin locali
        </div>
        <div class="stack small" style={{ gap: '8px' }}>
          <p>
            I file <span class="mono">.axplugin</span> aggiungono <b>temi</b> o <b>filtri di testo</b> e girano solo sul tuo dispositivo, senza accesso alla rete né ai contatti.
          </p>
          <p class="muted">
            Installa solo plugin di cui ti fidi. Se un filtro in uscita va in errore, l'invio resta fermo finché non lo spegni.
          </p>
        </div>
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="check" size={16} /> Installati
        </div>
        {list.length === 0 ? (
          <Empty icon="box" title="Nessun plugin installato">
            Scegli un file qui sotto per installarne uno.
          </Empty>
        ) : (
          <ul class="plugin-list">
            {list.map((p) => (
              <PluginRow key={p.id} p={p} />
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <div class="card-title">
          <Icon name="upload" size={16} /> Installa un plugin
        </div>
        <div class="form">
          <input
            ref={picker}
            type="file"
            class="sr-only"
            accept=".axplugin,application/json"
            aria-label="File del plugin"
            tabIndex={-1}
            onChange={(e) => {
              const input = e.currentTarget as HTMLInputElement;
              const file = input.files?.[0];
              input.value = '';
              void onPick(file);
            }}
          />
          <div class="row">
            <Button icon="upload" variant="primary" busy={busy} onClick={() => picker.current?.click()}>
              Scegli un file…
            </Button>
          </div>
          <TextArea
            class="code"
            label="Oppure incolla il contenuto del file"
            value={pasted}
            rows={5}
            spellcheck={false}
            placeholder='{"format":"anonymx-plugin/1", …}'
            error={error}
            onInput={(e) => {
              setPasted((e.target as HTMLTextAreaElement).value);
              setError(null);
            }}
          />
          {error && pasted.trim() === '' ? (
            <p class="field-error" role="alert">
              {error}
            </p>
          ) : null}
          <div class="row">
            <Button disabled={pasted.trim() === '' || busy} onClick={() => void install(pasted)}>
              Leggi e installa
            </Button>
          </div>
          <p class="small muted">
            Prima di installare vedrai cosa fa il plugin e la sua impronta. Al massimo {PLUGIN_LIMITS.maxInstalled} plugin, ciascuno fino a {PLUGIN_LIMITS.wasmBytes / 1024} KiB.
          </p>
        </div>
      </Card>

      {hasActiveFilter ? <Tester /> : null}
    </>
  );
}

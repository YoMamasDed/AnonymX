import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

import { FENCE_LANG_CHOICES, fileNameFor, languageLabel, sanitizeCodeFileName, specForLang } from '../code-languages';
import { Badge, Button, copyText } from '../components';
import { Icon } from '../icons';
import {
  formatCodeFence,
  isCppLanguage,
  isJsonLanguage,
  isRunnableLanguage,
  isTsLanguage,
  parseMessageSegments,
} from '../sandbox';
import { SandboxOutput, useSandboxRun } from '../sandbox-view';
import { notify } from '../state';
import { HighlightedCode } from './CodeViewer';

export interface CodeFileDraft {
  name: string;
  mime: string;
  content: string;
}

function sendModeHint(lang: string): string {
  if (lang === 'text') return 'Testo semplice';
  const label = languageLabel(lang);
  return isRunnableLanguage(lang) ? `${label} · eseguibile nella sandbox` : label;
}

function runLabel(lang: string): string {
  if (isTsLanguage(lang) || isCppLanguage(lang)) return 'Compila ed esegui';
  if (isJsonLanguage(lang)) return 'Valida JSON';
  return 'Esegui';
}

function busyLabel(lang: string): string {
  if (isTsLanguage(lang) || isCppLanguage(lang)) return 'Compilo…';
  if (isJsonLanguage(lang)) return 'Controllo…';
  return 'Eseguo…';
}

export function TerminalBlock({ lang, code }: { lang: string; code: string }) {
  const sb = useSandboxRun();
  const runnable = isRunnableLanguage(lang);

  const run = async (e: Event) => {
    e.stopPropagation();
    await sb.run(code, lang);
  };

  return (
    <div class="term-card" onClick={(e) => e.stopPropagation()}>
      <div class="term-head">
        <span class="term-head-left">
          <Icon name="terminal" size={14} />
          <span class="term-lang">{lang}</span>
          <Badge tone="ok">Sandbox isolata</Badge>
        </span>
        <span class="term-head-actions">
          <button
            type="button"
            class="term-btn"
            onClick={(e) => {
              e.stopPropagation();
              void copyText(code).then((ok) => notify(ok ? 'Codice copiato.' : 'Copia non riuscita.', 'info', 2000));
            }}
          >
            <Icon name="copy" size={13} /> Copia
          </button>
          {runnable ? (
            <button type="button" class="term-btn term-btn-run" disabled={sb.running} onClick={(e) => void run(e)}>
              <Icon name="play" size={13} /> {sb.running ? busyLabel(lang) : runLabel(lang)}
            </button>
          ) : null}
        </span>
      </div>

      <pre class="term-code"><code><HighlightedCode code={code} lang={lang} /></code></pre>

      <SandboxOutput
        result={sb.output}
        live={sb.live}
        running={sb.running}
        lang={lang}
        prompt={sb.prompt}
        promptValue={sb.promptValue}
        onPromptInput={sb.setPromptValue}
        onPromptSubmit={sb.submitPrompt}
        onPromptCancel={sb.cancelPrompt}
        onClose={sb.dismiss}
      />
    </div>
  );
}

export function RichMessageText({
  text,
  renderText,
}: {
  text: string;
  renderText?: (chunk: string) => ComponentChildren;
}) {
  const segments = parseMessageSegments(text);
  if (segments.length === 1 && segments[0]!.kind === 'text') {
    return <>{renderText ? renderText(text) : text}</>;
  }
  return (
    <div class="rich-msg">
      {segments.map((seg, i) =>
        seg.kind === 'text' ? (
          seg.text.trim() ? (
            <div key={i} class="rich-msg-text">
              {renderText ? renderText(seg.text) : seg.text}
            </div>
          ) : null
        ) : (
          <TerminalBlock key={i} lang={seg.lang} code={seg.code} />
        ),
      )}
    </div>
  );
}

export function CodeShareModal({
  onSend,
  onSendFile,
  canFiles = false,
  onClose,
}: {
  onSend: (formattedMessage: string) => void;
  onSendFile?: (file: CodeFileDraft) => void;
  canFiles?: boolean;
  onClose: () => void;
}) {
  const [lang, setLang] = useState<string>('js');
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'message' | 'file'>('message');
  const [fileName, setFileName] = useState('main.js');
  const [fileTouched, setFileTouched] = useState(false);
  const sb = useSandboxRun();

  const canFile = Boolean(onSendFile) && canFiles;
  const fileMode = mode === 'file' && canFile;
  const effectiveName = sanitizeCodeFileName(fileName, lang);

  const changeLang = (value: string) => {
    setLang(value);
    sb.reset();
    if (!fileTouched) setFileName(fileNameFor(value));
  };

  const testRun = async () => {
    if (!code.trim() || sb.running) return;
    await sb.run(code, lang);
  };

  const submit = () => {
    if (!code.trim()) return;
    if (fileMode && onSendFile) {
      onSendFile({ name: effectiveName, mime: specForLang(lang)?.mime ?? 'text/plain', content: code });
    } else {
      onSend(formatCodeFence(lang, code));
    }
    onClose();
  };

  return (
    <div class="backdrop" role="dialog" aria-modal="true" aria-label="Condividi codice" onClick={onClose}>
      <div class="dialog term-dialog" onClick={(e) => e.stopPropagation()}>
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <div class="row" style={{ gap: '8px' }}>
            <Icon name="code" size={18} />
            <h2 style={{ fontSize: '1.05rem', margin: 0 }}>Condividi codice</h2>
          </div>
          <Badge tone="ok">Isolato</Badge>
        </div>
        <p class="small muted">
          Il codice non esce mai in chiaro e non viene eseguito qui. Come messaggio apre un riquadro colorato: JavaScript, TypeScript, C++, Python e JSON
          vengono compilati, interpretati o controllati nella sandbox isolata del browser, senza rete né accesso al dispositivo, e anche la Shell gira
          in una sandbox chiusa; come file arriva come allegato e chi lo riceve lo legge nel visualizzatore.
        </p>

        <div class="code-mode" role="group" aria-label="Come inviare il codice">
          <button
            type="button"
            class={`code-mode-btn${!fileMode ? ' is-active' : ''}`}
            aria-pressed={!fileMode}
            onClick={() => setMode('message')}
          >
            <Icon name="terminal" size={15} /> Messaggio
          </button>
          <button
            type="button"
            class={`code-mode-btn${fileMode ? ' is-active' : ''}`}
            aria-pressed={fileMode}
            disabled={!canFile}
            onClick={() => setMode('file')}
          >
            <Icon name="file" size={15} /> File di codice
          </button>
        </div>
        {!canFile ? (
          <p class="small muted">
            {onSendFile
              ? 'Per inviare il codice come file serve il livello «Amico Fidato» con questo contatto, deciso da lui.'
              : 'Qui puoi condividere il codice solo come messaggio.'}
          </p>
        ) : null}

        <div class="field">
          <label class="field-label" htmlFor="code-lang">
            Linguaggio
          </label>
          <select id="code-lang" class="input" value={lang} onChange={(e) => changeLang((e.target as HTMLSelectElement).value)}>
            {FENCE_LANG_CHOICES.map((id) => (
              <option key={id} value={id}>
                {sendModeHint(id)}
              </option>
            ))}
          </select>
        </div>

        {fileMode ? (
          <div class="field">
            <label class="field-label" htmlFor="code-filename">
              Nome del file
            </label>
            <input
              id="code-filename"
              class="input"
              type="text"
              maxLength={80}
              value={fileName}
              spellcheck={false}
              autocapitalize="off"
              autocomplete="off"
              onInput={(e) => {
                setFileName((e.target as HTMLInputElement).value);
                setFileTouched(true);
              }}
            />
            <p class="small muted">
              Arriva come allegato «{effectiveName}».
            </p>
          </div>
        ) : null}

        <div class="field">
          <label class="field-label" htmlFor="code-body">
            {fileMode ? 'Contenuto del file' : 'Codice o comando'}
          </label>
          <textarea
            id="code-body"
            class="input term-editor"
            rows={8}
            value={code}
            onInput={(e) => setCode((e.target as HTMLTextAreaElement).value)}
            placeholder={specForLang(lang)?.sample ?? 'Scrivi qui il testo…'}
            spellcheck={false}
            autocapitalize="off"
          />
        </div>


        <SandboxOutput
          result={sb.output}
          live={sb.live}
          running={sb.running}
          lang={lang}
          prompt={sb.prompt}
          promptValue={sb.promptValue}
          onPromptInput={sb.setPromptValue}
          onPromptSubmit={sb.submitPrompt}
          onPromptCancel={sb.cancelPrompt}
          onClose={sb.dismiss}
        />

        <div class="dialog-actions">
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          {!fileMode && isRunnableLanguage(lang) ? (
            <Button variant="secondary" icon="play" disabled={!code.trim() || sb.running} onClick={() => void testRun()}>
              {sb.running ? busyLabel(lang) : 'Prova nella sandbox'}
            </Button>
          ) : null}
          <Button variant="primary" icon={fileMode ? 'file' : 'send'} disabled={!code.trim()} onClick={submit}>
            {fileMode ? 'Invia come file' : 'Invia'}
          </Button>
        </div>
      </div>
    </div>
  );
}

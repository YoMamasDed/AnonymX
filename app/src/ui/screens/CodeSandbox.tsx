import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

import { Badge, Button, copyText } from '../components';
import { Icon } from '../icons';
import {
  formatCodeFence,
  isJsLanguage,
  isRunnableLanguage,
  parseMessageSegments,
  runClosedJsSandbox,
  runClosedShellSandbox,
  type SandboxResult,
} from '../sandbox';
import { notify } from '../state';

const LANGUAGES = [
  { id: 'js', label: 'JavaScript (closed sandbox)' },
  { id: 'bash', label: 'Terminal / Shell (virtual sandbox)' },
  { id: 'json', label: 'JSON' },
  { id: 'python', label: 'Python (read-only)' },
  { id: 'sql', label: 'SQL (read-only)' },
  { id: 'text', label: 'Plain terminal output' },
] as const;

export function TerminalBlock({ lang, code }: { lang: string; code: string }) {
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<SandboxResult | null>(null);
  const runnable = isRunnableLanguage(lang);

  const run = async (e: Event) => {
    e.stopPropagation();
    if (running) return;
    setRunning(true);
    try {
      const res = isJsLanguage(lang) ? await runClosedJsSandbox(code, 2000) : runClosedShellSandbox(code);
      setOutput(res);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div class="term-card" onClick={(e) => e.stopPropagation()}>
      <div class="term-head">
        <span class="term-head-left">
          <Icon name="terminal" size={14} />
          <span class="term-lang">{lang}</span>
          <Badge tone="ok">Closed Sandbox</Badge>
        </span>
        <span class="term-head-actions">
          <button
            type="button"
            class="term-btn"
            onClick={(e) => {
              e.stopPropagation();
              void copyText(code).then((ok) => notify(ok ? 'Code copied.' : 'Copy failed.', 'info', 2000));
            }}
          >
            <Icon name="copy" size={13} /> Copy
          </button>
          {runnable ? (
            <button type="button" class="term-btn term-btn-run" disabled={running} onClick={(e) => void run(e)}>
              <Icon name="play" size={13} /> {running ? 'Running…' : 'Run'}
            </button>
          ) : null}
        </span>
      </div>

      <pre class="term-code">
        <code>{code}</code>
      </pre>

      {output ? (
        <div class="term-out">
          <div class="term-out-head">
            <span>
              {output.ok ? 'Sandbox output' : 'Sandbox error'} · {output.durationMs}ms · no network / no host access
            </span>
            <button
              type="button"
              class="term-btn"
              onClick={(e) => {
                e.stopPropagation();
                setOutput(null);
              }}
            >
              Clear
            </button>
          </div>
          <div class="term-out-body">
            {output.lines.map((l, idx) => (
              <div key={idx} class={`term-line term-line-${l.level}`}>
                {l.text}
              </div>
            ))}
            {output.result !== null ? <div class="term-line term-line-res">← {output.result}</div> : null}
            {output.error ? <div class="term-line term-line-error">{output.error}</div> : null}
            {output.lines.length === 0 && output.result === null && !output.error ? (
              <div class="term-line muted">(no output)</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Renderizza testo di un messaggio con eventuali blocchi ```lang ... ``` in stile terminale chiuso. */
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

/** Modale per scrivere, testare in sandbox chiusa e condividere codice in chat/gruppo. */
export function CodeShareModal({
  onSend,
  onClose,
}: {
  onSend: (formattedMessage: string) => void;
  onClose: () => void;
}) {
  const [lang, setLang] = useState<string>('js');
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState<SandboxResult | null>(null);
  const [running, setRunning] = useState(false);

  const testRun = async () => {
    if (!code.trim() || running) return;
    setRunning(true);
    try {
      const res = isJsLanguage(lang) ? await runClosedJsSandbox(code, 2000) : runClosedShellSandbox(code);
      setPreview(res);
    } finally {
      setRunning(false);
    }
  };

  const submit = () => {
    if (!code.trim()) return;
    onSend(formatCodeFence(lang, code));
    onClose();
  };

  return (
    <div class="backdrop" role="dialog" aria-modal="true" aria-label="Share code in closed terminal" onClick={onClose}>
      <div class="dialog term-dialog" onClick={(e) => e.stopPropagation()}>
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <div class="row" style={{ gap: '8px' }}>
            <Icon name="terminal" size={18} />
            <h2 style={{ fontSize: '1.05rem', margin: 0 }}>Closed Terminal Code</h2>
          </div>
          <Badge tone="ok">Isolated</Badge>
        </div>
        <p class="small muted">
          Code shared here runs only inside a sealed iframe sandbox (no network, no cookies, no vault access, 2s timeout).
        </p>

        <div class="field">
          <label class="field-label" htmlFor="code-lang">
            Language
          </label>
          <select id="code-lang" class="input" value={lang} onChange={(e) => { setLang((e.target as HTMLSelectElement).value); setPreview(null); }}>
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>

        <div class="field">
          <label class="field-label" htmlFor="code-body">
            Code / Terminal snippet
          </label>
          <textarea
            id="code-body"
            class="input term-editor"
            rows={8}
            value={code}
            onInput={(e) => setCode((e.target as HTMLTextAreaElement).value)}
            placeholder={lang === 'js' ? 'console.log("Hello from sealed sandbox!");' : 'echo "Hello from virtual terminal"'}
            spellcheck={false}
            autocapitalize="off"
          />
        </div>

        {preview ? (
          <div class="term-out">
            <div class="term-out-head">
              <span>{preview.ok ? 'Preview output' : 'Error'} · {preview.durationMs}ms</span>
            </div>
            <div class="term-out-body">
              {preview.lines.map((l, idx) => (
                <div key={idx} class={`term-line term-line-${l.level}`}>
                  {l.text}
                </div>
              ))}
              {preview.result !== null ? <div class="term-line term-line-res">← {preview.result}</div> : null}
              {preview.error ? <div class="term-line term-line-error">{preview.error}</div> : null}
            </div>
          </div>
        ) : null}

        <div class="dialog-actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {isRunnableLanguage(lang) ? (
            <Button variant="secondary" icon="play" disabled={!code.trim() || running} onClick={() => void testRun()}>
              {running ? 'Running…' : 'Test in sandbox'}
            </Button>
          ) : null}
          <Button variant="primary" icon="send" disabled={!code.trim()} onClick={submit}>
            Send
          </Button>
        </div>
      </div>
    </div>
  );
}

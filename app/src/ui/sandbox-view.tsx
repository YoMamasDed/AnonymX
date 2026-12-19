import { useEffect, useRef, useState } from 'preact/hooks';

import {
  runClosedCodeSandbox,
  sandboxHeadline,
  type SandboxInputKind,
  type SandboxLine,
  type SandboxResult,
} from './sandbox';

export interface StdinPromptState {
  kind: SandboxInputKind;
  resolve: (value: string | null) => void;
}

export function useSandboxRun() {
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<SandboxResult | null>(null);
  const [live, setLive] = useState<SandboxLine[]>([]);
  const [prompt, setPrompt] = useState<StdinPromptState | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const runId = useRef(0);
  const promptRef = useRef<StdinPromptState | null>(null);

  const resolvePrompt = (value: string | null) => {
    const current = promptRef.current;
    promptRef.current = null;
    setPrompt(null);
    setPromptValue('');
    current?.resolve(value);
  };

  useEffect(
    () => () => {
      const current = promptRef.current;
      promptRef.current = null;
      current?.resolve(null);
    },
    [],
  );

  const reset = () => {
    runId.current++;
    resolvePrompt(null);
    setRunning(false);
    setOutput(null);
    setLive([]);
  };

  const run = async (code: string, lang: string, stdin = '') => {
    if (running) return;
    const id = ++runId.current;
    resolvePrompt(null);
    setRunning(true);
    setOutput(null);
    setLive([]);
    try {
      const res = await runClosedCodeSandbox(code, lang, stdin, {
        onProgress: (lines) => {
          if (runId.current === id) setLive(lines);
        },
        onInput: (kind) =>
          new Promise<string | null>((resolve) => {
            if (runId.current !== id) {
              resolve(null);
              return;
            }
            const next: StdinPromptState = { kind, resolve };
            promptRef.current = next;
            setPromptValue('');
            setPrompt(next);
          }),
      });
      if (runId.current === id) setOutput(res);
    } finally {
      if (runId.current === id) {
        resolvePrompt(null);
        setRunning(false);
        setLive([]);
      }
    }
  };

  const submitPrompt = () => {
    const current = promptRef.current;
    if (!current) return;
    const value = current.kind === 'line' ? promptValue : promptValue.trim();
    if (current.kind === 'token' && value === '') return;
    resolvePrompt(value);
  };

  const dismiss = () => {
    if (!running) setOutput(null);
  };

  return {
    running,
    output,
    live,
    prompt,
    promptValue,
    setPromptValue,
    submitPrompt,
    cancelPrompt: () => resolvePrompt(null),
    reset,
    dismiss,
    run,
  };
}

export function SandboxOutput({
  result,
  live,
  running,
  lang,
  prompt,
  promptValue,
  onPromptInput,
  onPromptSubmit,
  onPromptCancel,
  onClose,
  className,
}: {
  result: SandboxResult | null;
  live: SandboxLine[];
  running: boolean;
  lang: string;
  prompt: StdinPromptState | null;
  promptValue: string;
  onPromptInput: (value: string) => void;
  onPromptSubmit: () => void;
  onPromptCancel: () => void;
  onClose?: () => void;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const asking = !!prompt && !result;
  useEffect(() => {
    if (asking) inputRef.current?.focus();
  }, [asking, prompt]);

  if (!result && !running) return null;
  const lines = result ? result.lines : live;
  return (
    <div class={`term-out${className ? ` ${className}` : ''}`} role="status">
      <div class="term-out-head">
        <span>
          {result
            ? `${sandboxHeadline(result, lang)} · ${result.durationMs}ms · nessuna rete, nessun accesso al dispositivo`
            : prompt
              ? 'Il programma aspetta un dato da cin'
              : 'Esecuzione nella sandbox…'}
        </span>
        {result && onClose ? (
          <button
            type="button"
            class="term-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            Chiudi
          </button>
        ) : null}
      </div>
      <div class="term-out-body">
        {lines.map((l, idx) => (
          <div key={idx} class={`term-line term-line-${l.level}`}>
            {l.text}
          </div>
        ))}
        {asking && prompt ? (
          <form
            class="term-prompt"
            onSubmit={(e) => {
              e.preventDefault();
              onPromptSubmit();
            }}
          >
            <span class="term-prompt-label">{prompt.kind === 'line' ? 'getline' : 'cin'} ›</span>
            <input
              ref={inputRef}
              class="term-prompt-input"
              type="text"
              value={promptValue}
              maxLength={4000}
              placeholder={prompt.kind === 'line' ? 'Riga da consegnare a getline, poi Invio' : 'Valore da dare a cin, poi Invio'}
              spellcheck={false}
              autocapitalize="off"
              autocomplete="off"
              autocorrect="off"
              aria-label={prompt.kind === 'line' ? 'Riga di input per getline' : 'Valore di input per cin'}
              onInput={(e) => onPromptInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  onPromptCancel();
                }
              }}
            />
            <button type="submit" class="term-btn term-btn-run" disabled={prompt.kind === 'token' && promptValue.trim() === ''}>
              Invia
            </button>
            <button
              type="button"
              class="term-btn"
              onClick={(e) => {
                e.stopPropagation();
                onPromptCancel();
              }}
            >
              Annulla
            </button>
          </form>
        ) : null}
        {!result && running && !prompt ? <div class="term-line muted">…</div> : null}
        {result ? (
          <>
            {result.result !== null ? <div class="term-line term-line-res">← {result.result}</div> : null}
            {result.error ? <div class="term-line term-line-error">{result.error}</div> : null}
            {result.lines.length === 0 && result.result === null && !result.error ? (
              <div class="term-line muted">(nessun output)</div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

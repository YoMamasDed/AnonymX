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
  label: string;
  resolve: (value: string | null) => void;
}

function promptLabel(kind: SandboxInputKind, asked: string): string {
  if (kind === 'line') return 'getline';
  if (kind === 'prompt') return asked.trim() || 'input';
  return 'cin';
}

function promptPlaceholder(kind: SandboxInputKind): string {
  if (kind === 'line') return 'Riga da consegnare a getline, poi Invio';
  if (kind === 'prompt') return 'Risposta per input(), poi Invio';
  return 'Valore da dare a cin, poi Invio';
}

function promptAria(kind: SandboxInputKind): string {
  if (kind === 'line') return 'Riga di input per getline';
  if (kind === 'prompt') return 'Risposta di input per Python';
  return 'Valore di input per cin';
}

function waitingLabel(kind: SandboxInputKind): string {
  if (kind === 'line') return 'Il programma aspetta una riga da getline';
  if (kind === 'prompt') return 'Il programma aspetta un dato da input()';
  return 'Il programma aspetta un dato da cin';
}

export function useSandboxRun() {
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<SandboxResult | null>(null);
  const [live, setLive] = useState<SandboxLine[]>([]);
  const [prompt, setPrompt] = useState<StdinPromptState | null>(null);
  const [promptValue, setPromptValue] = useState('');
  const [stdin, setStdin] = useState('');
  const [needsStdin, setNeedsStdin] = useState(false);
  const [stdinFocusTick, setStdinFocusTick] = useState(0);
  const runId = useRef(0);
  const promptRef = useRef<StdinPromptState | null>(null);
  const stdinRef = useRef('');
  const changeStdin = (value: string) => {
    stdinRef.current = value;
    setStdin(value);
    if (value.trim() !== '') setNeedsStdin(false);
  };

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
    stdinRef.current = '';
    setStdin('');
    setNeedsStdin(false);
  };

  const run = async (code: string, lang: string) => {
    if (running) return;
    const id = ++runId.current;
    resolvePrompt(null);
    setRunning(true);
    setOutput(null);
    setLive([]);
    setNeedsStdin(false);
    try {
      const res = await runClosedCodeSandbox(code, lang, stdinRef.current, {
        onProgress: (lines) => {
          if (runId.current === id) setLive(lines);
        },
        onInput: (kind, asked) =>
          new Promise<string | null>((resolve) => {
            if (runId.current !== id) {
              resolve(null);
              return;
            }
            const next: StdinPromptState = { kind, label: promptLabel(kind, asked ?? ''), resolve };
            promptRef.current = next;
            setPromptValue('');
            setPrompt(next);
          }),
      });
      if (runId.current === id) {
        setOutput(res);
        const missing = !res.ok && [res.error ?? '', ...res.lines.map((l) => l.text)].some((t) => t.includes('Input esaurito'));
        setNeedsStdin(missing);
        if (missing) setStdinFocusTick((n) => n + 1);
      }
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
    const value = current.kind === 'token' ? promptValue.trim() : promptValue;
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
    stdin,
    setStdin: changeStdin,
    needsStdin,
    stdinFocusTick,
    submitPrompt,
    cancelPrompt: () => resolvePrompt(null),
    reset,
    dismiss,
    run,
  };
}

export function SandboxInput({
  id,
  value,
  onInput,
  disabled,
  focusTick = 0,
  highlight = false,
}: {
  id: string;
  value: string;
  onInput: (value: string) => void;
  disabled?: boolean;
  focusTick?: number;
  highlight?: boolean;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusTick > 0) {
      inputRef.current?.focus();
      inputRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [focusTick]);
  return (
    <div class={`field sandbox-stdin${highlight ? ' is-needed' : ''}`}>
      <label class="field-label" htmlFor={id}>
        Input del programma (facoltativo)
      </label>
      <textarea
        ref={inputRef}
        id={id}
        class="input"
        rows={2}
        value={value}
        maxLength={4000}
        placeholder={'Una riga per ogni richiesta, nell’ordine.\nPer esempio: prima↵seconda'}
        spellcheck={false}
        autocapitalize="off"
        autocorrect="off"
        autocomplete="off"
        disabled={disabled}
        onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
      />
    </div>
  );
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
              ? waitingLabel(prompt.kind)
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
            <span class="term-prompt-label">{prompt.label} ›</span>
            <input
              ref={inputRef}
              class="term-prompt-input"
              type="text"
              value={promptValue}
              maxLength={4000}
              placeholder={promptPlaceholder(prompt.kind)}
              spellcheck={false}
              autocapitalize="off"
              autocomplete="off"
              autocorrect="off"
              aria-label={promptAria(prompt.kind)}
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

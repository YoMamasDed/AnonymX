import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import { highlightCode } from '../code-highlight';
import { languageForFile, languageLabel } from '../code-languages';
import { Badge, Spinner, copyText } from '../components';
import { formatBytes } from '../format';
import { Icon } from '../icons';
import { isCppLanguage, isRunnableLanguage, runClosedCodeSandbox, sandboxHeadline, type SandboxResult } from '../sandbox';
import { notify } from '../state';
import { buildFileTree, type TreeNode } from '../zip';

export interface ViewerEntry {
  path: string;
  size: number;
  binary?: boolean;
  load: () => Promise<string | null>;
}

const VIEW_MAX_CHARS = 300_000;

export function HighlightedCode({ code, lang }: { code: string; lang: string }) {
  const tokens = useMemo(() => highlightCode(code, lang), [code, lang]);
  return (
    <>
      {tokens.map((t, i) =>
        t.kind === 'plain' ? (
          t.text
        ) : (
          <span key={i} class={`tok tok-${t.kind}`}>
            {t.text}
          </span>
        ),
      )}
    </>
  );
}

export function needsCppStdin(code: string, lang: string): boolean {
  return isCppLanguage(lang) && /\bcin\b/.test(code);
}

export function CppStdinField({ value, onInput }: { value: string; onInput: (value: string) => void }) {
  return (
    <label class="term-stdin">
      <span class="term-stdin-label">Dati per cin</span>
      <input
        class="term-stdin-input"
        type="text"
        value={value}
        maxLength={4000}
        placeholder="Valori separati da spazio, nell'ordine in cui li chiede il programma"
        spellcheck={false}
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
        onInput={(e) => onInput((e.target as HTMLInputElement).value)}
      />
    </label>
  );
}

function TreeBranch({
  nodes,
  active,
  collapsed,
  onToggle,
  onPick,
}: {
  nodes: TreeNode[];
  active: string;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onPick: (path: string) => void;
}) {
  return (
    <ul class="code-tree-list">
      {nodes.map((n) =>
        n.dir ? (
          <li key={n.path}>
            <button type="button" class="code-tree-dir" aria-expanded={!collapsed.has(n.path)} onClick={() => onToggle(n.path)} title={n.path}>
              <Icon name="chevron" size={13} class={`code-tree-caret${collapsed.has(n.path) ? '' : ' is-open'}`} />
              <Icon name="folder" size={15} />
              <span class="truncate">{n.name}</span>
            </button>
            {!collapsed.has(n.path) ? <TreeBranch nodes={n.children} active={active} collapsed={collapsed} onToggle={onToggle} onPick={onPick} /> : null}
          </li>
        ) : (
          <li key={n.path}>
            <button
              type="button"
              class={`code-tree-file${active === n.path ? ' is-active' : ''}`}
              aria-current={active === n.path ? 'true' : undefined}
              onClick={() => onPick(n.path)}
              title={n.path}
            >
              <Icon name="file" size={14} />
              <span class="truncate">{n.name}</span>
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

export function CodeViewer({
  title,
  entries,
  initialPath,
  onClose,
  onSave,
}: {
  title: string;
  entries: ViewerEntry[];
  initialPath?: string;
  onClose: () => void;
  onSave?: () => void;
}) {
  const [activePath, setActivePath] = useState(() =>
    initialPath && entries.some((e) => e.path === initialPath) ? initialPath : (entries[0]?.path ?? ''),
  );
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [file, setFile] = useState<{ loading: boolean; text: string | null; failed: boolean }>({ loading: true, text: null, failed: false });
  const [output, setOutput] = useState<SandboxResult | null>(null);
  const [running, setRunning] = useState(false);
  const [stdin, setStdin] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const showTree = entries.length > 1;
  const tree = useMemo(() => (showTree ? buildFileTree(entries.map((e) => e.path)) : []), [entries, showTree]);
  const active = useMemo(() => entries.find((e) => e.path === activePath) ?? null, [entries, activePath]);
  const lang = active ? (languageForFile(active.path)?.id ?? 'text') : 'text';
  const text = file.text;
  const truncated = text !== null && text.length > VIEW_MAX_CHARS;
  const shown = text === null ? '' : truncated ? text.slice(0, VIEW_MAX_CHARS) : text;
  const lineCount = useMemo(() => (shown ? shown.split('\n').length : 0), [shown]);
  const gutter = useMemo(() => Array.from({ length: lineCount }, (_, i) => i + 1).join('\n'), [lineCount]);
  const runnable = text !== null && isRunnableLanguage(lang);

  useEffect(() => {
    let cancelled = false;
    const target = entries.find((e) => e.path === activePath) ?? null;
    setOutput(null);
    if (!target || target.binary) {
      setFile({ loading: false, text: null, failed: false });
      return;
    }
    setFile({ loading: true, text: null, failed: false });
    target
      .load()
      .then((value) => {
        if (!cancelled) setFile({ loading: false, text: value, failed: value === null });
      })
      .catch(() => {
        if (!cancelled) setFile({ loading: false, text: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [activePath, entries]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const root = rootRef.current;
      if (!root) return;
      const items = [...root.querySelectorAll<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])')].filter(
        (el) => !el.hasAttribute('disabled') && el.tabIndex >= 0,
      );
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = prevOverflow;
      previous?.focus?.();
    };
  }, []);

  const run = async () => {
    if (text === null || running || !runnable) return;
    setRunning(true);
    try {
      setOutput(await runClosedCodeSandbox(text, lang, stdin));
    } finally {
      setRunning(false);
    }
  };
  const asksStdin = text !== null && needsCppStdin(text, lang);

  const toggleDir = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div ref={rootRef} class="code-screen" role="dialog" aria-modal="true" aria-label={`Visualizzatore codice: ${title}`}>
      <header class="code-top">
        <button ref={closeRef} type="button" class="term-btn code-back" onClick={onClose} aria-label="Chiudi il visualizzatore">
          <Icon name="back" size={15} />
          <span class="code-back-label">Chiudi</span>
        </button>
        <div class="code-heading">
          <Icon name="code" size={17} />
          <span class="code-title truncate" title={title}>
            {title}
          </span>
        </div>
        <Badge tone="ok">Solo lettura</Badge>
        <div class="code-actions">
          {runnable ? (
            <button type="button" class="term-btn term-btn-run" disabled={running} onClick={() => void run()}>
              <Icon name="play" size={13} /> {running ? 'Esecuzione…' : 'Esegui'}
            </button>
          ) : null}
          {text !== null ? (
            <button
              type="button"
              class="term-btn"
              onClick={() =>
                void copyText(shown).then((ok) => notify(ok ? 'Codice copiato.' : 'Copia non riuscita.', 'info', 2000))
              }
            >
              <Icon name="copy" size={13} /> Copia
            </button>
          ) : null}
          {onSave ? (
            <button type="button" class="term-btn" onClick={onSave}>
              <Icon name="download" size={13} /> Salva
            </button>
          ) : null}
        </div>
      </header>

      <div class="code-body">
        {showTree ? (
          <nav class="code-tree" aria-label="File dell’archivio">
            <div class="code-tree-head">{entries.length} file</div>
            <TreeBranch nodes={tree} active={activePath} collapsed={collapsed} onToggle={toggleDir} onPick={setActivePath} />
          </nav>
        ) : null}

        <section class="code-main" aria-label="Contenuto del file">
          <div class="code-filebar">
            {active ? (
              <span class="code-path truncate" title={active.path}>
                {active.path}
              </span>
            ) : null}
            {active ? (
              <span class="code-meta">
                {lang !== 'text' ? languageLabel(lang) : 'Testo'} · {formatBytes(active.size)}
                {text !== null ? ` · ${text.split('\n').length} righe` : ''}
              </span>
            ) : null}
          </div>

          {asksStdin ? <CppStdinField value={stdin} onInput={setStdin} /> : null}

          {file.loading ? (
            <div class="code-state" role="status">
              <Spinner />
              <span>Carico il file…</span>
            </div>
          ) : text === null ? (
            <div class="code-state">
              <Icon name="file" size={30} />
              <span>
                {active?.binary
                  ? 'File binario: non c’è codice da mostrare.'
                  : 'Non riesco a mostrare questo file: è binario, troppo grande oppure compresso in un formato non supportato.'}
              </span>
              <small>Puoi comunque salvarlo sul dispositivo con «Salva».</small>
            </div>
          ) : (
            <>
              {truncated ? (
                <div class="code-note">
                  <Icon name="info" size={14} />
                  <span>File molto grande: mostrati i primi {Math.round(VIEW_MAX_CHARS / 1000)} mila caratteri. Salvalo per vederlo tutto.</span>
                </div>
              ) : null}
              <div class="code-scroll" tabIndex={0} role="region" aria-label={`Codice di ${activePath}`}>
                <pre class="code-gutter" aria-hidden="true">{gutter}</pre>
                <pre class="code-pre"><code>{shown ? <HighlightedCode code={shown} lang={lang} /> : '(file vuoto)'}</code></pre>
              </div>
            </>
          )}
        </section>
      </div>

      {output ? (
        <div class="term-out code-out" role="status">
          <div class="term-out-head">
            <span>
              {sandboxHeadline(output, lang)} · {output.durationMs}ms · nessuna rete, nessun accesso al dispositivo
            </span>
            <button type="button" class="term-btn" onClick={() => setOutput(null)}>
              Chiudi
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
            {output.lines.length === 0 && output.result === null && !output.error ? <div class="term-line muted">(nessun output)</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

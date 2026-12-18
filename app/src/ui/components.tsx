import { signal } from '@preact/signals';
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';

import { Icon, type IconName } from './icons';
import { dismissToast, toasts } from './state';

// ───────────────────────────── Pulsanti ─────────────────────────────

type ButtonProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'size'> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
  icon?: IconName;
  busy?: boolean;
  block?: boolean;
};

export function Button({ variant = 'secondary', size = 'md', icon, busy, block, children, class: cls, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      class={`btn btn-${variant} btn-${size}${block ? ' btn-block' : ''}${busy ? ' is-busy' : ''}${cls ? ` ${cls}` : ''}`}
      disabled={disabled || busy}
      {...rest}
    >
      {busy ? <span class="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === 'sm' ? 16 : 18} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  size = 20,
  class: cls,
  children,
  ...rest
}: { icon: IconName; label: string; size?: number } & JSX.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" class={`icon-btn${cls ? ` ${cls}` : ''}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
      {children}
    </button>
  );
}

// ───────────────────────────── Campi ─────────────────────────────

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label?: string;
  hint?: ComponentChildren;
  error?: string | null;
  children: ComponentChildren;
  htmlFor?: string;
}) {
  return (
    <div class={`field${error ? ' has-error' : ''}`}>
      {label ? (
        <label class="field-label" for={htmlFor}>
          {label}
        </label>
      ) : null}
      {children}
      {error ? (
        <p class="field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p class="field-hint">{hint}</p>
      ) : null}
    </div>
  );
}

type InputProps = JSX.InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  hint?: ComponentChildren;
  error?: string | null;
  /** Mostra il pulsante occhio per scoprire/nascondere (campi password). */
  reveal?: boolean;
};

export function TextInput({ label, hint, error, reveal, type = 'text', class: cls, id, ...rest }: InputProps) {
  const auto = useId();
  const fieldId = typeof id === 'string' ? id : auto;
  const [shown, setShown] = useState(false);
  const effective = reveal && shown ? 'text' : type;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={fieldId}>
      <div class="input-wrap">
        <input id={fieldId} class={`input${cls ? ` ${cls}` : ''}`} type={effective} aria-invalid={error ? 'true' : undefined} {...rest} />
        {reveal ? (
          <button type="button" class="input-reveal" aria-label={shown ? 'Nascondi' : 'Mostra'} onClick={() => setShown(!shown)}>
            <Icon name={shown ? 'eyeOff' : 'eye'} size={18} />
          </button>
        ) : null}
      </div>
    </Field>
  );
}

type TextAreaProps = JSX.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; hint?: ComponentChildren; error?: string | null };

export function TextArea({ label, hint, error, class: cls, id, ...rest }: TextAreaProps) {
  const auto = useId();
  const fieldId = typeof id === 'string' ? id : auto;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={fieldId}>
      <textarea id={fieldId} class={`input textarea${cls ? ` ${cls}` : ''}`} aria-invalid={error ? 'true' : undefined} {...rest} />
    </Field>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: ComponentChildren;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div class={`switch-row${disabled ? ' is-disabled' : ''}`}>
      <div class="switch-text">
        <label for={id} class="switch-label">
          {label}
        </label>
        {description ? <p class="switch-desc">{description}</p> : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        class={`switch${checked ? ' is-on' : ''}`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span class="switch-knob" />
      </button>
    </div>
  );
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean; title?: string }>;
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          class={`seg${o.value === value ? ' is-active' : ''}`}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────── Piccoli elementi ─────────────────────────────

export function Badge({ tone = 'neutral', children, title }: { tone?: 'neutral' | 'accent' | 'warn' | 'ok' | 'danger'; children: ComponentChildren; title?: string }) {
  return (
    <span class={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Spinner({ size = 20 }: { size?: number }) {
  return <span class="spinner" style={{ width: `${size}px`, height: `${size}px` }} role="status" aria-label="Caricamento" />;
}

export function Progress({ value, label }: { value: number; label?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div class="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
      <div class="progress-bar" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <div class="empty-icon">
        <Icon name={icon} size={30} />
      </div>
      <p class="empty-title">{title}</p>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Card({ children, class: cls }: { children: ComponentChildren; class?: string }) {
  return <section class={`card${cls ? ` ${cls}` : ''}`}>{children}</section>;
}

// ───────────────────────────── Avatar (identicon) ─────────────────────────────

function hashString(text: string): number[] {
  // FNV-1a ripetuto con sali diversi: ci servono ~20 bit stabili, non crittografia.
  const out: number[] = [];
  for (let round = 0; round < 3; round++) {
    let h = 0x811c9dc5 ^ (round * 0x9e3779b1);
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    out.push(h >>> 0);
  }
  return out;
}

/** Avatar di default: un motivo geometrico simmetrico, ricavato dall'identificativo. Non rivela nulla della persona. */
export function Avatar({ id, size = 44, src, alt = '' }: { id: string; size?: number; src?: string | null; alt?: string }) {
  if (src) return <img class="avatar" src={src} width={size} height={size} alt={alt} style={{ width: `${size}px`, height: `${size}px` }} />;
  const [a, b, c] = hashString(id);
  const hue = (a! >>> 4) % 360;
  // Un solo tracciato per tutte le celle: così non restano cuciture tra quadrati adiacenti.
  let d = '';
  let bits = b! ^ (c! << 3);
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 3; col++) {
      if ((bits & 1) === 1) {
        d += `M${col} ${row}h1v1h-1z`;
        if (col < 2) d += `M${4 - col} ${row}h1v1h-1z`;
      }
      bits = (bits >>> 1) | (bits << 31);
    }
  }
  return (
    <svg
      class="avatar avatar-identicon"
      viewBox="-1.1 -1.1 7.2 7.2"
      width={size}
      height={size}
      {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': 'true' })}
      style={{ width: `${size}px`, height: `${size}px`, ['--hue' as string]: String(hue) }}
    >
      <path d={d} />
    </svg>
  );
}

// ───────────────────────────── Dialoghi ─────────────────────────────

export function Modal({
  title,
  onClose,
  children,
  footer,
  dismissable = true,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
  footer?: ComponentChildren;
  dismissable?: boolean;
  wide?: boolean;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current!;
    const focusables = () =>
      [...root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.hasAttribute('disabled'));
    (root.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0] ?? root).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissable) {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab') {
        const items = focusables();
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, []);

  return (
    <div class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && dismissable && onClose()}>
      <div ref={ref} class={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        {/* div e non header/footer: dentro un dialogo non devono diventare punti di riferimento (banner/contentinfo) della pagina. */}
        <div class="modal-head">
          <h2 id={titleId}>{title}</h2>
          {dismissable ? <IconButton icon="x" label="Chiudi" onClick={onClose} /> : null}
        </div>
        <div class="modal-body">{children}</div>
        {footer ? <div class="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

interface ConfirmRequest {
  kind: 'confirm';
  title: string;
  text: ComponentChildren;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}
interface PromptRequest {
  kind: 'prompt';
  title: string;
  text: ComponentChildren;
  label: string;
  confirmLabel: string;
  password: boolean;
  danger: boolean;
  resolve: (value: string | null) => void;
}
type DialogRequest = ConfirmRequest | PromptRequest;

const dialog = signal<DialogRequest | null>(null);

export function confirmDialog(options: {
  title: string;
  text: ComponentChildren;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    dialog.value = {
      kind: 'confirm',
      title: options.title,
      text: options.text,
      confirmLabel: options.confirmLabel ?? 'Conferma',
      cancelLabel: options.cancelLabel ?? 'Annulla',
      danger: options.danger ?? false,
      resolve,
    };
  });
}

export function promptDialog(options: {
  title: string;
  text: ComponentChildren;
  label: string;
  confirmLabel?: string;
  password?: boolean;
  danger?: boolean;
}): Promise<string | null> {
  return new Promise((resolve) => {
    dialog.value = {
      kind: 'prompt',
      title: options.title,
      text: options.text,
      label: options.label,
      confirmLabel: options.confirmLabel ?? 'Conferma',
      password: options.password ?? false,
      danger: options.danger ?? false,
      resolve,
    };
  });
}

function PromptBody({ req }: { req: PromptRequest }) {
  const [value, setValue] = useState('');
  const close = (v: string | null) => {
    dialog.value = null;
    req.resolve(v);
  };
  return (
    <Modal
      title={req.title}
      onClose={() => close(null)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(null)}>
            Annulla
          </Button>
          <Button variant={req.danger ? 'danger' : 'primary'} onClick={() => close(value)} disabled={value.length === 0}>
            {req.confirmLabel}
          </Button>
        </>
      }
    >
      <div class="modal-text">{req.text}</div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.length > 0) close(value);
        }}
      >
        <TextInput
          label={req.label}
          type={req.password ? 'password' : 'text'}
          reveal={req.password}
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          autocomplete="off"
          data-autofocus
        />
      </form>
    </Modal>
  );
}

export function DialogHost() {
  const req = dialog.value;
  if (!req) return null;
  if (req.kind === 'prompt') return <PromptBody req={req} />;
  const close = (ok: boolean) => {
    dialog.value = null;
    req.resolve(ok);
  };
  return (
    <Modal
      title={req.title}
      onClose={() => close(false)}
      footer={
        <>
          <Button variant="ghost" onClick={() => close(false)}>
            {req.cancelLabel}
          </Button>
          <Button variant={req.danger ? 'danger' : 'primary'} onClick={() => close(true)} data-autofocus>
            {req.confirmLabel}
          </Button>
        </>
      }
    >
      <div class="modal-text">{req.text}</div>
    </Modal>
  );
}

// ───────────────────────────── Avvisi ─────────────────────────────

export function ToastHost() {
  return (
    <div class="toasts" aria-live="polite" aria-atomic="false">
      {toasts.value.map((t) => (
        <div key={t.id} class={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span>{t.text}</span>
          <button type="button" class="toast-x" aria-label="Chiudi avviso" onClick={() => dismissToast(t.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────────── Utilità ─────────────────────────────

function execCopyFallback(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Copia negli appunti. Gli appunti sono visibili ad altre app: lo diciamo dove serve. */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return execCopyFallback(text);
    }
  }
  return execCopyFallback(text);
}

// ───────────────────────────── Marchio e barre ─────────────────────────────

/** Il marchio: un riquadro con una X. Solo tratti, nessun testo. */
export function Logo({ size = 44 }: { size?: number }) {
  return (
    <svg class="brand-mark" viewBox="0 0 48 48" width={size} height={size} fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="5" y="5" width="38" height="38" rx="11" />
      <path d="M16.5 16.5l15 15" />
      <path d="M31.5 16.5l-15 15" />
    </svg>
  );
}

/** Barra in alto di una pagina: indietro, titolo, azioni. */
export function PageBar({
  title,
  sub,
  onBack,
  backLabel = 'Indietro',
  alwaysBack,
  children,
}: {
  title: string;
  sub?: string;
  onBack?: () => void;
  backLabel?: string;
  /** Mostra "indietro" anche sul PC (di norma serve solo con un pannello alla volta). */
  alwaysBack?: boolean;
  children?: ComponentChildren;
}) {
  return (
    <header class="topbar">
      {onBack ? <IconButton icon="back" label={backLabel} class={alwaysBack ? '' : 'back'} onClick={onBack} /> : null}
      <div class="topbar-title">
        <h2 class="truncate">{title}</h2>
        {sub ? <span class="topbar-sub truncate">{sub}</span> : null}
      </div>
      {children}
    </header>
  );
}

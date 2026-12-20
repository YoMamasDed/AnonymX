import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

import { credentialProblems } from '../../app/session';
import { decodePairOffer } from '../../core/devices';
import { Button, Logo, Progress, Segmented, Switch, TextArea, TextInput, copyText } from '../components';
import { findLanguage } from '../i18n';
import { Icon } from '../icons';
import { installPrompt, installed, promptInstall } from '../pwa';
import { QrScanner } from '../qr';
import {
  createStandard,
  defaultServerUrl,
  describeError,
  deviceRemembered,
  language,
  linkAttempt,
  linkThisDevice,
  navigate,
  notify,
  openLanguagePicker,
  rememberUsername,
  rememberedUsername,
  route,
  serverUrl,
  setServerUrl,
  signInGuest,
  signInStandard,
  t,
} from '../state';

type Tab = 'login' | 'create' | 'guest' | 'link';

export function serverUrlProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'Indirizzo non valido. Esempio: wss://esempio.org/ws';
  }
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return 'Deve iniziare con wss:// (oppure ws:// solo in locale).';
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol === 'ws:' && !local) return 'Fuori dal tuo computer serve una connessione cifrata: usa wss://.';
  return null;
}

function Busy({ progress, label }: { progress: number | null; label: string }) {
  if (progress === null) return null;
  return (
    <div class="stack" style={{ gap: '6px' }}>
      <Progress value={progress} label={label} />
      <p class="form-note">{label}</p>
    </div>
  );
}

function ServerField() {
  const [value, setValue] = useState(serverUrl.value);
  const problem = value === serverUrl.value ? null : serverUrlProblem(value);
  const commit = () => {
    const v = value.trim();
    if (v !== serverUrl.value && !serverUrlProblem(v)) setServerUrl(v);
  };
  return (
    <details class="advanced">
      <summary>
        <Icon name="chevron" size={14} /> Server di segnalazione
      </summary>
      <div class="stack">
        <TextInput
          label="Indirizzo del server"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          onBlur={commit}
          error={problem}
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
        />
        {value !== defaultServerUrl() ? (
          <Button size="sm" variant="ghost" onClick={() => { setValue(defaultServerUrl()); setServerUrl(defaultServerUrl()); }}>
            Ripristina l'indirizzo predefinito
          </Button>
        ) : null}
      </div>
    </details>
  );
}

function LoginForm() {
  const [username, setUsername] = useState(rememberedUsername.value);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(rememberedUsername.value !== '');
  const [rememberOnDevice, setRememberOnDevice] = useState(deviceRemembered.value);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  const submit = async (e: JSX.TargetedEvent<HTMLFormElement, Event>) => {
    e.preventDefault();
    if (progress !== null) return;
    setError(null);
    setProgress(0);
    try {
      await signInStandard(username, password, setProgress, { rememberDevice: rememberOnDevice });
      rememberUsername(remember ? username.trim() : null);
    } catch (err) {
      setError(describeError(err));
      setProgress(null);
      setPassword('');
    }
  };

  return (
    <form class="form" onSubmit={submit}>
      <TextInput
        label={t('auth.username')}
        value={username}
        onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
        autocomplete="username"
        autocapitalize="off"
        autocorrect="off"
        spellcheck={false}
        required
        disabled={progress !== null}
      />
      <TextInput
        label={t('auth.password')}
        type="password"
        reveal
        value={password}
        onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
        autocomplete="current-password"
        required
        disabled={progress !== null}
        error={error}
      />
      <Switch
        checked={rememberOnDevice}
        onChange={setRememberOnDevice}
        label={t('auth.rememberDevice')}
      />
      <Switch
        checked={remember}
        onChange={setRemember}
        label={t('auth.rememberUser')}
      />
      <Busy progress={progress} label="Sblocco dell'archivio cifrato…" />
      <Button type="submit" variant="primary" block busy={progress !== null} disabled={username.trim() === '' || password === ''}>
        {t('auth.loginBtn')}
      </Button>
    </form>
  );
}

function CreateForm() {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [rememberOnDevice, setRememberOnDevice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  const problems = credentialProblems(username, password);
  const mismatch = again !== '' && again !== password;
  const ready = username.trim() !== '' && password !== '' && problems.length === 0 && again === password && understood;

  const submit = async (e: JSX.TargetedEvent<HTMLFormElement, Event>) => {
    e.preventDefault();
    if (!ready || progress !== null) return;
    setError(null);
    setProgress(0);
    try {
      await createStandard({ username, password, displayName }, setProgress, { rememberDevice: rememberOnDevice });
    } catch (err) {
      setError(describeError(err));
      setProgress(null);
    }
  };

  return (
    <form class="form" onSubmit={submit}>
      <TextInput
        label={t('auth.username')}
        value={username}
        onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
        autocomplete="username"
        autocapitalize="off"
        autocorrect="off"
        spellcheck={false}
        disabled={progress !== null}
      />
      <TextInput
        label={t('auth.displayName')}
        value={displayName}
        onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)}
        maxLength={40}
        autocomplete="off"
        disabled={progress !== null}
      />
      <TextInput
        label={t('auth.password')}
        type="password"
        reveal
        value={password}
        onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
        autocomplete="new-password"
        error={password !== '' ? (problems.find((p) => p.startsWith('La password')) ?? null) : null}
        disabled={progress !== null}
      />
      {password !== '' ? (
        <div class="row" style={{ justifyContent: 'flex-end', marginTop: '-6px' }}>
          <Button
            size="sm"
            variant="ghost"
            icon="copy"
            disabled={progress !== null}
            onClick={() =>
              void copyText(password).then((ok) =>
                notify(ok ? 'Password copiata negli appunti.' : 'Impossibile copiare automaticamente: mostra la password con l’occhio e copiala.', ok ? 'ok' : 'warn', 3500),
              )
            }
          >
            {t('auth.copyPassword')}
          </Button>
        </div>
      ) : null}
      <TextInput
        label={t('auth.repeatPassword')}
        type="password"
        reveal
        value={again}
        onInput={(e) => setAgain((e.target as HTMLInputElement).value)}
        autocomplete="new-password"
        error={mismatch ? 'Le due password sono diverse.' : null}
        disabled={progress !== null}
      />
      {username !== '' && problems.find((p) => p.startsWith('Il nome utente')) ? (
        <p class="field-error" role="alert">
          {problems.find((p) => p.startsWith('Il nome utente'))}
        </p>
      ) : null}
      <div class="callout callout-warn">
        <Icon name="alert" size={18} />
        <div>
          <b>Nessun recupero.</b> Se dimentichi la password, l'account e le chat sono persi. Non c'è e-mail né numero a cui chiedere un ripristino.
        </div>
      </div>
      <Switch
        checked={rememberOnDevice}
        onChange={setRememberOnDevice}
        label={t('auth.rememberDevice')}
      />
      <Switch checked={understood} onChange={setUnderstood} label="Ho capito, ricorderò la password" />
      {error ? (
        <p class="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <Busy progress={progress} label="Creazione dell'archivio cifrato…" />
      <Button type="submit" variant="primary" block busy={progress !== null} disabled={!ready}>
        {t('auth.createBtn')}
      </Button>
    </form>
  );
}

function GuestForm() {
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);

  const enter = async (existing?: string) => {
    setError(null);
    setBusy(true);
    try {
      await signInGuest(existing);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  };

  return (
    <div class="form">
      <Button variant="primary" block busy={busy} onClick={() => void enter()}>
        {t('auth.guestBtn')}
      </Button>
      <details class="advanced">
        <summary>
          <Icon name="chevron" size={14} /> Ho già un token
        </summary>
        <div class="stack">
          <TextArea
            label="Token ospite"
            value={token}
            onInput={(e) => setToken((e.target as HTMLTextAreaElement).value)}
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            rows={3}
            error={error}
          />
          <Button block busy={busy} disabled={token.trim() === ''} onClick={() => void enter(token)}>
            Rientra con il token
          </Button>
        </div>
      </details>
      {error && token.trim() === '' ? (
        <p class="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function LinkForm({ initial }: { initial: string | null }) {
  const [text, setText] = useState(initial ?? '');
  const [scanning, setScanning] = useState(false);
  const attempt = linkAttempt.value;
  const busy = attempt !== null && attempt.status !== 'error';
  const error = attempt !== null && attempt.status === 'error' ? (attempt.error ?? null) : null;
  const started = useRef(false);

  useEffect(() => {
    if (initial && !started.current) {
      started.current = true;
      void linkThisDevice(initial);
    }
  }, []);

  const submit = (e: JSX.TargetedEvent<HTMLFormElement, Event>) => {
    e.preventDefault();
    const code = text.trim();
    if (code === '' || busy) return;
    void linkThisDevice(code);
  };

  const onDetected = (raw: string): boolean => {
    if (busy) return true;
    if (!decodePairOffer(raw)) return false;
    setScanning(false);
    setText(raw);
    void linkThisDevice(raw);
    return true;
  };

  return (
    <form class="form" onSubmit={submit}>
      <div class="callout">
        <Icon name="info" size={18} />
        <div>
          Sul <b>dispositivo principale</b> apri <b>Impostazioni → Dispositivi → Collega un dispositivo</b>, poi inquadra il codice QR o incolla qui il codice. Dovrai consentire la richiesta sul principale: i dati vengono copiati su questo dispositivo, che resta in attesa finché non lo rendi il principale.
        </div>
      </div>
      <div class="row">
        <Button type="button" icon="camera" disabled={busy} onClick={() => setScanning(true)}>
          Scansiona un codice QR
        </Button>
      </div>
      <TextArea
        label="Codice o link di collegamento"
        rows={3}
        value={text}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        placeholder="https://…/#/link/… oppure il solo codice"
        spellcheck={false}
        autocomplete="off"
        autocapitalize="off"
        disabled={busy}
        error={error}
      />
      <Button type="submit" variant="primary" block icon="link" busy={busy} disabled={text.trim() === '' || busy}>
        Collega questo dispositivo
      </Button>
      <p class="form-note">Il codice vale 10 minuti e serve per un solo dispositivo. Ogni dispositivo collegato ha una propria identità sul server, separata da quella dell’account.</p>
      {scanning ? (
        <QrScanner
          title="Scansiona il codice di collegamento"
          onClose={() => setScanning(false)}
          onDetected={onDetected}
          fallback="Puoi comunque incollare il codice o il link nel campo qui sotto."
        />
      ) : null}
    </form>
  );
}

export function Auth() {
  const [initial] = useState<string | null>(() => (route.value.name === 'link' ? route.value.payload : null));
  const [tab, setTab] = useState<Tab>(initial ? 'link' : 'login');
  useEffect(() => {
    if (initial) navigate({ name: 'chats' }, true);
  }, []);
  const currentLang = findLanguage(language.value);
  return (
    <main class="splash">
      <div class="panel">
        <div class="brand" style={{ justifyContent: 'space-between' }}>
          <div class="row" style={{ gap: '12px' }}>
            <Logo />
            <div>
              <h1 class="brand-name">
                Anonym<b>X</b>
              </h1>
              <p class="tagline">{t('auth.tagline')}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" icon="globe" onClick={openLanguagePicker}>
            {currentLang.native}
          </Button>
        </div>
        <div class="auth-tabs">
          <Segmented<Tab>
            label="Modalità di accesso"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'login', label: t('auth.login') },
              { value: 'create', label: t('auth.create') },
              { value: 'guest', label: t('auth.guest') },
              { value: 'link', label: 'Collega' },
            ]}
          />
        </div>
        {tab === 'login' ? <LoginForm /> : tab === 'create' ? <CreateForm /> : tab === 'guest' ? <GuestForm /> : <LinkForm initial={initial} />}
        <ServerField />
        {installPrompt.value && !installed.value ? (
          <Button variant="ghost" size="sm" icon="download" onClick={() => void promptInstall()}>
            Installa AnonymX
          </Button>
        ) : null}
      </div>
    </main>
  );
}

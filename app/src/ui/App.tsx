import { useEffect } from 'preact/hooks';

import { DialogHost, Logo, Spinner, ToastHost } from './components';
import { Auth } from './screens/Auth';
import { DeviceWaiting, LinkBlocked, TabBusyScreen } from './screens/DeviceWaiting';
import { Disclaimer } from './screens/Disclaimer';
import { GuestTokenModal } from './screens/GuestToken';
import { LanguagePicker } from './screens/LanguagePicker';
import { CallBar, IncomingCall } from './screens/Calls';
import { Shell } from './screens/Shell';
import {
  authResuming,
  callInfo,
  curtainVisible,
  disclaimerAccepted,
  guestTokenNotice,
  language,
  languagePickerOpen,
  resumeRememberedSession,
  route,
  session,
  t,
  tabBusy,
  waitingDevice,
} from './state';

function Curtain() {
  return (
    <div
      class="curtain"
      role="presentation"
      onPointerDown={() => {
        if (document.visibilityState === 'visible') curtainVisible.value = false;
      }}
    >
      <div class="curtain-inner">
        <Logo size={64} />
        <span>AnonymX</span>
      </div>
    </div>
  );
}

function Resuming() {
  return (
    <main class="splash">
      <div class="panel" style={{ alignItems: 'center', textAlign: 'center' }}>
        <Logo size={64} />
        <div class="brand-name">
          Anonym<b>X</b>
        </div>
        <div class="row" style={{ gap: '10px', justifyContent: 'center' }} role="status">
          <Spinner size={18} />
          <span class="muted">{t('auth.resuming')}</span>
        </div>
      </div>
    </main>
  );
}

export function App() {
  const lang = language.value;
  const accepted = disclaimerAccepted.value;
  useEffect(() => {
    if (lang && accepted && !session.value) void resumeRememberedSession();
  }, [lang, accepted]);
  const linkRoute = route.value.name === 'link';
  const phase =
    !lang || languagePickerOpen.value
      ? 'language'
      : !accepted
        ? 'disclaimer'
        : waitingDevice.value
          ? 'waiting'
          : tabBusy.value
            ? 'tab-busy'
            : session.value
              ? linkRoute
                ? 'link-blocked'
                : 'main'
              : authResuming.value
                ? 'resume'
                : 'auth';
  const covered = curtainVisible.value;
  const token = guestTokenNotice.value;
  const call = callInfo.value;
  const callBar = phase === 'main' && !!call && !(call.dir === 'in' && call.state === 'ringing');
  return (
    <>
      <div class={`app-root${callBar ? ' has-call' : ''}`} inert={covered} aria-hidden={covered ? 'true' : undefined}>
        {phase === 'main' ? <CallBar /> : null}
        {phase === 'language' ? (
          <LanguagePicker />
        ) : phase === 'disclaimer' ? (
          <Disclaimer />
        ) : phase === 'waiting' ? (
          <DeviceWaiting />
        ) : phase === 'tab-busy' ? (
          <TabBusyScreen />
        ) : phase === 'link-blocked' ? (
          <LinkBlocked />
        ) : phase === 'auth' ? (
          <Auth />
        ) : phase === 'resume' ? (
          <Resuming />
        ) : (
          <Shell />
        )}
      </div>
      {token && session.value ? <GuestTokenModal token={token} first onClose={() => (guestTokenNotice.value = null)} /> : null}
      {phase === 'main' ? <IncomingCall /> : null}
      <DialogHost />
      <ToastHost />
      {covered ? <Curtain /> : null}
    </>
  );
}

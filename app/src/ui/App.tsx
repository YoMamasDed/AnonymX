import { DialogHost, Logo, ToastHost } from './components';
import { Auth } from './screens/Auth';
import { Disclaimer } from './screens/Disclaimer';
import { GuestTokenModal } from './screens/GuestToken';
import { LanguagePicker } from './screens/LanguagePicker';
import { CallBar, IncomingCall } from './screens/Calls';
import { Shell } from './screens/Shell';
import { callInfo, curtainVisible, disclaimerAccepted, guestTokenNotice, language, languagePickerOpen, session } from './state';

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

export function App() {
  const phase =
    !language.value || languagePickerOpen.value
      ? 'language'
      : !disclaimerAccepted.value
        ? 'disclaimer'
        : session.value
          ? 'main'
          : 'auth';
  const covered = curtainVisible.value;
  const token = guestTokenNotice.value;
  const call = callInfo.value;
  const callBar = phase === 'main' && !!call && !(call.dir === 'in' && call.state === 'ringing');
  return (
    <>
      <div class={`app-root${callBar ? ' has-call' : ''}`} inert={covered} aria-hidden={covered ? 'true' : undefined}>
        {phase === 'main' ? <CallBar /> : null}
        {phase === 'language' ? <LanguagePicker /> : phase === 'disclaimer' ? <Disclaimer /> : phase === 'auth' ? <Auth /> : <Shell />}
      </div>
      {token && session.value ? <GuestTokenModal token={token} first onClose={() => (guestTokenNotice.value = null)} /> : null}
      {phase === 'main' ? <IncomingCall /> : null}
      <DialogHost />
      <ToastHost />
      {covered ? <Curtain /> : null}
    </>
  );
}

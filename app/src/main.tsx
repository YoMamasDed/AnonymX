import './ui/styles/base.css';
import './ui/styles/components.css';
import './ui/styles/screens.css';

import { render } from 'preact';

import { App } from './ui/App';
import { installPrivacyGuards } from './ui/privacy';
import { installRingUnlock } from './ui/ring';
import { askServiceWorkerToPurge, setupPwa } from './ui/pwa';
import { notify, purgeExpiredAccounts, theme } from './ui/state';
import { applyTheme } from './ui/theme';

applyTheme(theme.value);
installPrivacyGuards();
installRingUnlock();
const purge = () => void purgeExpiredAccounts().catch(() => undefined);
purge();
setInterval(purge, 3600_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    purge();
    askServiceWorkerToPurge();
  }
});

setupPwa(() => notify('È disponibile una nuova versione: la trovi in Impostazioni → Informazioni.', 'info', 12_000));

render(<App />, document.getElementById('app')!);

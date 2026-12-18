import { useState } from 'preact/hooks';

import { Button, Logo, Switch } from '../components';
import { findLanguage, type I18nKey } from '../i18n';
import { Icon, type IconName } from '../icons';
import { acceptDisclaimer, language, openLanguagePicker, t } from '../state';

const FACTS: Array<{ icon: IconName; titleKey: I18nKey; textKey: I18nKey }> = [
  { icon: 'key', titleKey: 'disclaimer.f1.t', textKey: 'disclaimer.f1.p' },
  { icon: 'alert', titleKey: 'disclaimer.f2.t', textKey: 'disclaimer.f2.p' },
  { icon: 'wifi', titleKey: 'disclaimer.f3.t', textKey: 'disclaimer.f3.p' },
  { icon: 'eyeOff', titleKey: 'disclaimer.f4.t', textKey: 'disclaimer.f4.p' },
  { icon: 'shield', titleKey: 'disclaimer.f5.t', textKey: 'disclaimer.f5.p' },
];

export function Disclaimer() {
  const [understood, setUnderstood] = useState(false);
  const currentLang = findLanguage(language.value);
  return (
    <main class="splash">
      <div class="panel">
        <div class="brand" style={{ justifyContent: 'space-between' }}>
          <div class="row" style={{ gap: '12px' }}>
            <Logo />
            <div>
              <div class="brand-name">
                Anonym<b>X</b>
              </div>
              <p class="tagline">{t('disclaimer.tagline')}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" icon="globe" onClick={openLanguagePicker}>
            {currentLang.native}
          </Button>
        </div>

        <div>
          <h1>{t('disclaimer.title')}</h1>
          <p class="muted" style={{ marginTop: '6px' }}>
            {t('disclaimer.sub')}
          </p>
        </div>

        <div class="facts">
          {FACTS.map((f) => (
            <div class="fact" key={f.titleKey}>
              <div class="fact-icon">
                <Icon name={f.icon} size={20} />
              </div>
              <div>
                <h2>{t(f.titleKey)}</h2>
                <p>{t(f.textKey)}</p>
              </div>
            </div>
          ))}
        </div>

        <Switch checked={understood} onChange={setUnderstood} label={t('disclaimer.understood')} description={t('disclaimer.understoodDesc')} />
        <Button variant="primary" block disabled={!understood} onClick={acceptDisclaimer}>
          {t('disclaimer.accept')}
        </Button>
      </div>
    </main>
  );
}

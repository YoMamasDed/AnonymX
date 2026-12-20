import { Avatar, Badge, Button, PageBar, confirmDialog } from '../components';
import { useOwnFrame, useOwnImage } from '../hooks';
import { findLanguage, type I18nKey } from '../i18n';
import { Icon, type IconName } from '../icons';
import { ConnectionStatus } from '../parts';
import { engine, language, navigate, ownProfile, session, signOut, t, type SettingsSection } from '../state';
import { LanguageSettings } from './LanguagePicker';
import { AboutSettings } from './settings/About';
import { AppearanceSettings } from './settings/Appearance';
import { DevicesSettings } from './settings/Devices';
import { PluginsSettings } from './settings/Plugins';
import { PrivacySettings } from './settings/Privacy';
import { ProfileSettings } from './settings/Profile';
import { SecuritySettings } from './settings/Security';

const SECTIONS: Array<{ id: Exclude<SettingsSection, 'menu'>; titleKey: I18nKey; subKey: I18nKey; icon: IconName }> = [
  { id: 'profile', titleKey: 'settings.profile', subKey: 'settings.profileSub', icon: 'user' },
  { id: 'privacy', titleKey: 'settings.privacy', subKey: 'settings.privacySub', icon: 'eyeOff' },
  { id: 'security', titleKey: 'settings.security', subKey: 'settings.securitySub', icon: 'lock' },
  { id: 'devices', titleKey: 'settings.devices', subKey: 'settings.devicesSub', icon: 'cpu' },
  { id: 'appearance', titleKey: 'settings.appearance', subKey: 'settings.appearanceSub', icon: 'palette' },
  { id: 'language', titleKey: 'settings.language', subKey: 'settings.languageSub', icon: 'globe' },
  { id: 'plugins', titleKey: 'settings.plugins', subKey: 'settings.pluginsSub', icon: 'box' },
  { id: 'about', titleKey: 'settings.about', subKey: 'settings.aboutSub', icon: 'info' },
];

function Menu() {
  const s = session.value;
  const p = ownProfile.value;
  const pfp = useOwnImage('pfp');
  const frame = useOwnFrame();
  if (!s || !p) return null;

  const logout = async () => {
    if (s.isGuest) {
      const yes = await confirmDialog({
        title: 'Uscire dall\'account ospite?',
        text: <>Contatti e messaggi spariscono subito. Potrai rientrare con la stessa identità solo con il <strong>token ospite</strong>.</>,
        confirmLabel: 'Esci',
        danger: true,
      });
      if (!yes) return;
    }
    await signOut();
  };

  const currentLang = findLanguage(language.value);

  return (
    <>
      <PageBar title={t('settings.title')} onBack={() => navigate({ name: 'chats' })} />
      <div class="page" tabIndex={0}>
        <div class="page-inner">
          <div class="list-group">
            <button type="button" class="list-item" onClick={() => navigate({ name: 'settings', section: 'profile' })}>
              <Avatar id={engine().fingerprint} size={52} src={pfp} frame={frame} />
              <span class="list-item-text">
                <span class="list-item-title">{p.name}</span>
                <span class="list-item-sub">
                  {s.isGuest ? 'Account ospite' : `@${s.username}`} · <ConnectionStatus />
                </span>
              </span>
              <span class="list-item-end">{s.isGuest ? <Badge tone="warn">Ospite</Badge> : null}</span>
            </button>
          </div>

          <div class="list-group">
            {SECTIONS.map((sec) => (
              <button type="button" class="list-item" key={sec.id} onClick={() => navigate({ name: 'settings', section: sec.id })}>
                <span class="list-item-icon">
                  <Icon name={sec.icon} size={18} />
                </span>
                <span class="list-item-text">
                  <span class="list-item-title">{t(sec.titleKey)}</span>
                  {sec.id === 'language' ? <span class="list-item-sub">{currentLang.native}</span> : null}
                </span>
                <span class="list-item-end">
                  <Icon name="chevron" size={18} />
                </span>
              </button>
            ))}
          </div>

          <Button variant="secondary" icon="logout" block onClick={() => void logout()}>
            {s.isGuest ? t('settings.logoutGuest') : t('settings.logout')}
          </Button>
        </div>
      </div>
    </>
  );
}

function Section({ section }: { section: Exclude<SettingsSection, 'menu'> }) {
  const meta = SECTIONS.find((x) => x.id === section)!;
  return (
    <>
      <PageBar title={t(meta.titleKey)} onBack={() => navigate({ name: 'settings', section: 'menu' })} backLabel={t('settings.title')} alwaysBack />
      <div class="page" tabIndex={0}>
        <div class="page-inner">
          {section === 'profile' ? <ProfileSettings /> : null}
          {section === 'privacy' ? <PrivacySettings /> : null}
          {section === 'security' ? <SecuritySettings /> : null}
          {section === 'devices' ? <DevicesSettings /> : null}
          {section === 'appearance' ? <AppearanceSettings /> : null}
          {section === 'language' ? <LanguageSettings /> : null}
          {section === 'plugins' ? <PluginsSettings /> : null}
          {section === 'about' ? <AboutSettings /> : null}
        </div>
      </div>
    </>
  );
}

export function Settings({ section }: { section: SettingsSection }) {
  return section === 'menu' ? <Menu /> : <Section section={section} />;
}

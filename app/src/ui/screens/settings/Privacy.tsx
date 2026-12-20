import { Card, Segmented, Switch } from '../../components';
import { Icon } from '../../icons';
import {
  attempt,
  autoLockMinutes,
  curtainMode,
  engine,
  ownSettings,
  session,
  setAutoLockEnabled,
  setAutoLockMinutes,
  setCurtainMode,
  type CurtainMode,
} from '../../state';

export function PrivacySettings() {
  const m = engine();
  const s = ownSettings.value;
  const guest = session.value?.isGuest ?? false;
  if (!s) return null;
  return (
    <>
      <Card>
        <div class="card-title">
          <Icon name="inbox" size={16} /> Chi può scriverti
        </div>
        <div class="stack">
          <Switch
            checked={s.acceptRequests}
            onChange={(v) => void attempt(() => m.setSettings({ acceptRequests: v }))}
            label="Accetta nuove richieste di contatto"
          />
          <Switch
            checked={s.acceptsGuests}
            onChange={(v) => void attempt(() => m.setSettings({ acceptsGuests: v }))}
            label="Accetta account ospite"
          />
        </div>
      </Card>

      {!guest ? (
        <Card>
          <div class="card-title">
            <Icon name="paperclip" size={16} /> Allegati e chiamate
          </div>
          <div class="stack">
            <Switch
              checked={s.autoDownload}
              onChange={(v) => void attempt(() => m.setSettings({ autoDownload: v }))}
              label="Scarica da solo foto e note vocali"
            />
            <Switch
              checked={s.useTurnRelay}
              onChange={(v) => void attempt(() => m.setSettings({ useTurnRelay: v }))}
              label="Nascondi il tuo IP con un relay"
            />
          </div>
        </Card>
      ) : null}

      <Card>
        <div class="card-title">
          <Icon name="eyeOff" size={16} /> Copertura dello schermo
        </div>
        <div class="stack">
          <Segmented<CurtainMode>
            label="Tenda di privacy"
            value={curtainMode.value}
            onChange={setCurtainMode}
            options={[
              { value: 'off', label: 'Mai' },
              { value: 'hidden', label: 'In secondo piano' },
              { value: 'blur', label: 'Anche senza focus' },
            ]}
          />
          <div class="callout callout-warn">
            <Icon name="alert" size={18} />
            <div>
              Da browser non è possibile bloccare gli screenshot: questa opzione copre solo le anteprime. Nell'app nativa per Android e negli installer desktop per Windows e macOS lo schermo è protetto da screenshot e registrazioni.
            </div>
          </div>
        </div>
      </Card>

      {!guest ? (
        <Card>
          <div class="card-title">
            <Icon name="lock" size={16} /> Blocco automatico
          </div>
          <div class="stack">
            <Switch
              checked={autoLockMinutes.value > 0}
              onChange={setAutoLockEnabled}
              label="Blocco automatico"
            />
            {autoLockMinutes.value > 0 ? (
              <Segmented<number>
                label="Dopo quanto tempo"
                value={autoLockMinutes.value}
                onChange={setAutoLockMinutes}
                options={[
                  { value: 1, label: '1 min' },
                  { value: 5, label: '5 min' },
                  { value: 15, label: '15 min' },
                  { value: 60, label: '1 ora' },
                ]}
              />
            ) : null}
          </div>
        </Card>
      ) : null}
    </>
  );
}

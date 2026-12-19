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
            description="Se spento, le richieste di chi non conosci vengono ignorate senza avvisi."
          />
          <Switch
            checked={s.acceptsGuests}
            onChange={(v) => void attempt(() => m.setSettings({ acceptsGuests: v }))}
            label="Accetta account ospite"
            description="Se spento, blocca messaggi e richieste dagli ospiti."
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
              description="Fino a 4 MB dagli Amici. Se spento, scarichi solo quando tocchi l'allegato."
            />
            <Switch
              checked={s.useTurnRelay}
              onChange={(v) => void attempt(() => m.setSettings({ useTurnRelay: v }))}
              label="Nascondi il tuo IP con un relay"
              description="Se acceso, foto, video e chiamate con gli Amici passano da un server relay (se disponibile) invece che direttamente."
            />
            <p class="small muted">
              Di default allegati e chiamate vanno direttamente da dispositivo a dispositivo, senza passare da server relay. Per inviare o chiamare serve l'app aperta da entrambi i lati.
            </p>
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
          <p class="small muted">
            Nasconde le chat quando cambi app o passi a un'altra finestra.
          </p>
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
              description="Se acceso, dopo il tempo scelto in secondo piano l'app esce e richiede di nuovo la password. Se spento, la sessione resta aperta finché non esci tu."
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
            <p class="small muted">
              {autoLockMinutes.value > 0
                ? 'Il timer parte quando l’app va in secondo piano; se torni prima del tempo scelto non serve rifare l’accesso.'
                : 'Il blocco automatico è spento: nessun logout da solo. Puoi riattivarlo quando vuoi e riprende il tempo che avevi scelto.'}
            </p>
          </div>
        </Card>
      ) : null}
    </>
  );
}

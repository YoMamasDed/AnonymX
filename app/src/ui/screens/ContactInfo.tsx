import { useEffect, useState } from 'preact/hooks';

import { decodeUserId } from '../../core/identity';
import { parseInviteId } from '../../core/invite';
import { allowed, canSetLevel, levelRank, type Capability } from '../../domain/permissions';
import { LEVEL_LABEL, LEVELS, type Level } from '../../domain/types';
import { Badge, Button, Card, Modal, Segmented, Switch, TextInput, PageBar, confirmDialog } from '../components';
import { useContactImage } from '../hooks';
import { Icon } from '../icons';
import { QrCode, QrScanner, appInviteLink } from '../qr';
import { ContactAvatar, LevelBadge } from '../parts';
import { attempt, contactName, contacts, engine, navigate, notify, ownSettings, session } from '../state';

const CAPS: Array<{ cap: Capability; label: string }> = [
  { cap: 'text', label: 'Testo' },
  { cap: 'profileImages', label: 'Foto profilo' },
  { cap: 'media', label: 'Foto, note vocali e video' },
  { cap: 'voiceCall', label: 'Chiamate vocali' },
  { cap: 'files', label: 'File e documenti' },
];

const LEVEL_TEXT: Record<Level, string> = {
  unknown: 'Può scriverti solo testo. Non vede la tua foto profilo e non può chiamarti.',
  friend: 'Può inviarti foto, note vocali e video, chiamarti con la voce e vedere la tua foto profilo e il banner.',
  trusted: 'Come Amico, e in più può inviarti file e documenti non compressi. Richiede il confronto del numero di sicurezza.',
};

function routeText(level: Level, useRelay: boolean): string {
  if (!useRelay || level === 'trusted') return 'Chiamate e allegati vanno direttamente tra i due dispositivi.';
  return 'Chiamate e allegati passano dal server relay per nascondere il tuo IP.';
}

export function ContactInfo({ id }: { id: string }) {
  const c = contacts.value.find((x) => x.id === id);
  const banner = useContactImage(id, 'banner');
  const [alias, setAlias] = useState(c?.alias ?? '');
  const [scanning, setScanning] = useState(false);
  const [showOwnQr, setShowOwnQr] = useState(false);
  const selfKind = session.value?.kind ?? 'standard';

  useEffect(() => {
    if (!c) navigate({ name: 'chats' }, true);
  }, [!c]);
  useEffect(() => setAlias(c?.alias ?? ''), [id, c?.alias]);

  if (!c) return null;
  const m = engine();
  const name = contactName(c);
  const safety = m.safetyNumberFor(id);
  const guest = c.kind === 'guest';
  const blocked = c.state === 'blocked';

  const confirmVerify = async () => {
    const yes = await confirmDialog({
      title: 'Segnare la chat come verificata?',
      text: (
        <>
          Il codice QR di <strong>{name}</strong> corrisponde alla chiave di questa chat. Puoi segnarla come verificata.
        </>
      ),
      confirmLabel: 'Sì, è verificata',
    });
    if (yes && (await attempt(() => m.setVerified(id, true)))) notify('Chat verificata.', 'ok');
  };

  const onScanned = (raw: string): boolean => {
    const target = parseInviteId(raw);
    const decoded = target ? decodeUserId(target) : null;
    if (!decoded) return false;
    setScanning(false);
    if (decoded.fingerprint !== c.id) {
      notify(`Il codice è di un'altra persona: non corrisponde a ${name}.`, 'error', 7000);
    } else if (c.verified) {
      notify('Questa chat è già verificata.', 'info');
    } else {
      void confirmVerify();
    }
    return true;
  };

  const wipe = async () => {
    const yes = await confirmDialog({
      title: 'Chiedere di cancellare la chat?',
      text: <>Serve la conferma di <strong>{name}</strong>: solo se accetta i messaggi spariranno da entrambi i dispositivi. Non si può annullare.</>,
      confirmLabel: 'Invia richiesta',
      danger: true,
    });
    if (yes && (await attempt(() => m.requestWipe(id)))) {
      notify('Richiesta inviata. Resta in attesa della conferma.', 'ok');
      navigate({ name: 'chat', id });
    }
  };

  const resync = async () => {
    const yes = await confirmDialog({
      title: 'Ripristinare la connessione cifrata?',
      text: <>Invia a <strong>{name}</strong> una nuova richiesta firmata per ricreare le chiavi della sessione. Usalo se i messaggi non si decifrano più. Le chat restano dove sono.</>,
      confirmLabel: 'Ripristina',
    });
    if (yes && (await attempt(() => m.resyncContact(id)))) notify('Richiesta di ripristino inviata.', 'ok');
  };

  const remove = async () => {
    const yes = await confirmDialog({
      title: 'Eliminare il contatto?',
      text: <>Spariscono da questo dispositivo la chat con <strong>{name}</strong>, le sue immagini e le chiavi della sessione. L'altra persona non viene avvisata e potrà riscriverti con una nuova richiesta.</>,
      confirmLabel: 'Elimina',
      danger: true,
    });
    if (yes && (await attempt(() => m.deleteContact(id)))) navigate({ name: 'chats' });
  };

  const levelReason = (level: Level): string | null => {
    const r = canSetLevel(level, c.verified, c.kind);
    return r.ok ? null : (r.reason ?? null);
  };
  const reason = levelReason('trusted') ?? levelReason('friend');
  const pending = c.pendingLevel;

  const changeLevel = async (level: Level) => {
    const raising = levelRank(level) > levelRank(c.levelIGive);
    if (await attempt(() => m.setLevel(id, level))) {
      if (raising) notify(`Richiesta inviata a ${name} per il livello ${LEVEL_LABEL[level]}. Il livello cambia per entrambi solo se accetta.`, 'ok', 7000);
    }
  };
  const respondLevel = async (accept: boolean) => {
    const target = pending?.level ?? c.levelIGive;
    if (await attempt(() => m.respondLevel(id, accept))) {
      notify(
        accept ? `Livello impostato su ${LEVEL_LABEL[target]} per entrambi.` : "Richiesta rifiutata: il livello resta com'è.",
        accept ? 'ok' : 'info',
      );
    }
  };
  const cancelLevel = async () => {
    if (await attempt(() => m.cancelLevelRequest(id))) notify('Richiesta di livello annullata.', 'info');
  };
  const levelDisabled = (level: Level): boolean =>
    blocked || (level !== c.levelIGive && (levelReason(level) !== null || (pending !== null && levelRank(level) > levelRank(c.levelIGive))));
  const levelTitle = (level: Level): string | undefined => {
    if (pending !== null && levelRank(level) > levelRank(c.levelIGive)) {
      return pending.initiator === 'them' ? "C'è una richiesta di livello da confermare." : "C'è già una richiesta di livello in attesa di risposta.";
    }
    return levelReason(level) ?? undefined;
  };

  return (
    <>
      <PageBar title="Scheda contatto" onBack={() => navigate({ name: 'chat', id })} alwaysBack />
      <div class="page" tabIndex={0}>
        <div class="page-inner">
          <div class="hero">
            {banner ? <img class="hero-banner has-image" src={banner} alt="" /> : <div class="hero-banner" />}
            <div class="hero-avatar">
              <ContactAvatar contact={c} size={96} />
            </div>
            <div class="hero-name">{name}</div>
            {c.alias ? <div class="small muted">Si presenta come «{c.name}»</div> : null}
            <div class="badges">
              <LevelBadge contact={c} />
              {c.verified ? (
                <Badge tone="ok">
                  <Icon name="shieldCheck" size={12} /> Verificato
                </Badge>
              ) : (
                <Badge>Non verificato</Badge>
              )}
              {blocked ? <Badge tone="danger">Bloccato</Badge> : null}
            </div>
            {c.bio ? <p class="hero-bio">{c.bio}</p> : null}
            <p class="small muted mono">Impronta {c.id.slice(0, 12)}…</p>
          </div>

          <Card>
            <div class="card-title">
              <Icon name="edit" size={16} /> Soprannome
            </div>
            <form
              class="row"
              onSubmit={(e) => {
                e.preventDefault();
                void attempt(() => m.setAlias(id, alias));
              }}
            >
              <div class="grow">
                <TextInput value={alias} maxLength={40} placeholder={c.name} aria-label="Soprannome" onInput={(e) => setAlias((e.target as HTMLInputElement).value)} />
              </div>
              <Button type="submit" disabled={alias.trim() === c.alias}>
                Salva
              </Button>
            </form>
            <p class="small muted" style={{ marginTop: '8px' }}>
              Lo vedi solo tu.
            </p>
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="users" size={16} /> Livello di fiducia
            </div>
            <div class="levels">
              <Segmented<Level>
                label="Livello di fiducia"
                value={c.levelIGive}
                onChange={(level) => void changeLevel(level)}
                options={LEVELS.map((level) => ({
                  value: level,
                  label: LEVEL_LABEL[level],
                  disabled: levelDisabled(level),
                  title: levelTitle(level),
                }))}
              />
              {pending?.initiator === 'them' ? (
                <div class="callout callout-warn" role="alert">
                  <Icon name="clock" size={18} />
                  <div class="grow stack" style={{ gap: '8px' }}>
                    <div>
                      <b>{name}</b> chiede di portare il livello di fiducia ad <b>{LEVEL_LABEL[pending.level]}</b> per entrambi.
                    </div>
                    <div class="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                      <Button size="sm" variant="primary" onClick={() => void respondLevel(true)}>
                        Accetta
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void respondLevel(false)}>
                        Rifiuta
                      </Button>
                    </div>
                  </div>
                </div>
              ) : pending?.initiator === 'me' ? (
                <div class="callout" role="status">
                  <Icon name="clock" size={18} />
                  <div class="grow stack" style={{ gap: '8px' }}>
                    <div>
                      Hai chiesto a <b>{name}</b> di portare il livello ad <b>{LEVEL_LABEL[pending.level]}</b>. Il livello cambia per entrambi solo se accetta.
                    </div>
                    <div class="row">
                      <Button size="sm" variant="ghost" onClick={() => void cancelLevel()}>
                        Annulla richiesta
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
              <div class="level-note">
                <b>{LEVEL_LABEL[c.levelIGive]}.</b> {guest ? 'Gli ospiti restano sempre al livello Sconosciuto: solo testo, in entrambe le direzioni.' : LEVEL_TEXT[c.levelIGive]}
              </div>
              <div class="caps" aria-label="Cosa gli consenti">
                {CAPS.map(({ cap, label }) => (
                  <span key={cap} class={`cap${allowed(cap, c.levelIGive, c.kind, selfKind) ? ' is-on' : ''}`}>
                    <Icon name={allowed(cap, c.levelIGive, c.kind, selfKind) ? 'check' : 'x'} size={12} /> {label}
                  </span>
                ))}
              </div>
              {reason && !guest ? <p class="small muted">{reason}</p> : null}
              {!guest ? <p class="small muted">{routeText(c.levelIGive, ownSettings.value?.useTurnRelay ?? false)}</p> : null}
              <p class="small muted">
                Scegli cosa <b>ricevi</b> da {name}. Per salire di livello serve che anche {name} accetti la richiesta; per scendere basta la tua scelta. Lui ha impostato per te:{' '}
                {guest ? 'solo testo' : LEVEL_LABEL[c.levelTheyGive]}.
              </p>
            </div>
          </Card>

          <Card>
            <div class="card-title">
              <Icon name="shieldCheck" size={16} /> Numero di sicurezza
            </div>
            {safety ? (
              <div class="safety-grid" aria-label="Numero di sicurezza">
                {safety.split(' ').map((g, i) => (
                  <span key={i}>{g}</span>
                ))}
              </div>
            ) : null}
            <p class="small muted" style={{ margin: '10px 0' }}>
              Confrontalo con {name} di persona o a voce, oppure inquadra il suo codice QR: se corrisponde alla chiave di questa chat, puoi
              segnarla come verificata.
            </p>
            <div class="row" style={{ margin: '10px 0', flexWrap: 'wrap' }}>
              <Button type="button" icon="camera" onClick={() => setScanning(true)}>
                Inquadra il codice di {name}
              </Button>
              <Button type="button" icon="qr" onClick={() => setShowOwnQr(true)}>
                Mostra il tuo codice
              </Button>
            </div>
            <Switch
              checked={c.verified}
              onChange={(v) => void attempt(() => m.setVerified(id, v))}
              label="Ho confrontato il numero"
              description={c.verified ? 'Se lo togli, il livello Amico Fidato decade.' : 'Sblocca la possibilità di impostare l\'Amico Fidato.'}
            />
          </Card>

          <div class="list-group">
            <button type="button" class="list-item" disabled={blocked} onClick={() => void wipe()}>
              <span class="list-item-icon">
                <Icon name="trash" size={18} />
              </span>
              <span class="list-item-text">
                <span class="list-item-title">Cancella la chat per entrambi</span>
                <span class="list-item-sub">Serve la conferma dell'altra persona.</span>
              </span>
              <Icon name="chevron" size={18} />
            </button>
            <button type="button" class="list-item" disabled={blocked} onClick={() => void resync()}>
              <span class="list-item-icon">
                <Icon name="refresh" size={18} />
              </span>
              <span class="list-item-text">
                <span class="list-item-title">Ripristina la connessione cifrata</span>
                <span class="list-item-sub">Se i messaggi non si decifrano più.</span>
              </span>
              <Icon name="chevron" size={18} />
            </button>
            <button
              type="button"
              class="list-item"
              onClick={() => void attempt(() => (blocked ? m.unblockContact(id) : m.blockContact(id)))}
            >
              <span class="list-item-icon">
                <Icon name={blocked ? 'unlock' : 'ban'} size={18} />
              </span>
              <span class="list-item-text">
                <span class="list-item-title">{blocked ? 'Sblocca contatto' : 'Blocca contatto'}</span>
                <span class="list-item-sub">{blocked ? 'Tornerai a ricevere i suoi messaggi.' : 'Smetti di ricevere e di inviare. Lui non viene avvisato.'}</span>
              </span>
              <Icon name="chevron" size={18} />
            </button>
            <button type="button" class="list-item danger-text" onClick={() => void remove()}>
              <span class="list-item-icon">
                <Icon name="trash" size={18} />
              </span>
              <span class="list-item-text">
                <span class="list-item-title">Elimina contatto</span>
                <span class="list-item-sub">Via chat, immagini e chiavi da questo dispositivo.</span>
              </span>
            </button>
          </div>
        </div>
      </div>
      {scanning ? (
        <QrScanner
          title={`Inquadra il codice di ${name}`}
          onClose={() => setScanning(false)}
          onDetected={onScanned}
          fallback="Puoi comunque confrontare il numero di sicurezza a voce e attivare «Ho confrontato il numero»."
        />
      ) : null}
      {showOwnQr ? (
        <Modal title="Il tuo codice QR" onClose={() => setShowOwnQr(false)}>
          <div class="stack" style={{ alignItems: 'center', gap: '12px' }}>
            <div class="qr-box">
              <QrCode text={appInviteLink(m.userId)} size={220} label="Il tuo codice QR AnonymX" />
            </div>
            <p class="small muted" style={{ textAlign: 'center', margin: 0 }}>
              Fai inquadrare questo codice a <strong>{name}</strong> dalla scheda contatto: se corrisponde alla tua chiave, la chat risulterà
              verificata anche per lui.
            </p>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

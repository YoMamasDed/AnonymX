import { Avatar, Badge, Button, Card, Empty, PageBar, confirmDialog } from '../components';
import { relative } from '../format';
import { Icon } from '../icons';
import { attempt, blockedIds, engine, incoming, navigate, notify, outgoing } from '../state';
import type { IncomingRequest, OutgoingRequest } from '../../domain/types';

const idTail = (fp: string) => `${fp.slice(0, 8)}…`;

function Incoming({ r }: { r: IncomingRequest }) {
  const accept = async () => {
    if (await attempt(() => engine().acceptRequest(r.id))) {
      notify(`${r.name} è tra i tuoi contatti. Livello iniziale: Sconosciuto (solo testo).`, 'ok');
      navigate({ name: 'chat', id: r.id });
    }
  };
  const block = async () => {
    const yes = await confirmDialog({
      title: 'Bloccare questo mittente?',
      text: <>Non vedrai più richieste né messaggi da <strong>{r.name}</strong>. Lui non riceve alcun avviso.</>,
      confirmLabel: 'Blocca',
      danger: true,
    });
    if (yes) await attempt(() => engine().blockRequest(r.id));
  };
  return (
    <Card class="req-card">
      <div class="req-head">
        <Avatar id={r.id} size={46} />
        <div class="grow">
          <div class="req-name">{r.name}</div>
          <div class="small muted">
            Impronta {idTail(r.id)} · {relative(r.receivedAt)}
          </div>
        </div>
        {r.kind === 'guest' ? (
          <Badge tone="warn" title="Account ospite: solo testo">
            Ospite
          </Badge>
        ) : null}
      </div>
      {r.text ? <div class="req-text">{r.text}</div> : <p class="small muted">Nessun messaggio allegato.</p>}
      {r.kind === 'guest' ? <p class="small muted">Gli ospiti restano sempre al livello «Sconosciuto»: solo testo, in entrambe le direzioni.</p> : null}
      <div class="req-actions">
        <Button variant="primary" icon="check" onClick={() => void accept()}>
          Accetta
        </Button>
        <Button variant="ghost" onClick={() => void attempt(() => engine().ignoreRequest(r.id))}>
          Ignora
        </Button>
        <Button variant="danger" icon="ban" onClick={() => void block()}>
          Blocca
        </Button>
      </div>
    </Card>
  );
}

function Outgoing({ r }: { r: OutgoingRequest }) {
  return (
    <div class="list-item">
      <div class="list-item-icon">
        <Icon name={r.resync ? 'refresh' : 'send'} size={18} />
      </div>
      <div class="list-item-text">
        <span class="list-item-title">
          A impronta {idTail(r.to)} {r.resync ? <Badge tone="accent">Ri-sincronizzazione</Badge> : null}
        </span>
        <span class="list-item-sub truncate">{r.text || 'Senza messaggio'}</span>
        <span class="list-item-sub">Inviata {relative(r.createdAt)}. Parte quando l'altro è online.</span>
      </div>
      <div class="list-item-end">
        <Button size="sm" variant="ghost" onClick={() => void attempt(() => engine().cancelRequest(r.reqId))}>
          Annulla
        </Button>
      </div>
    </div>
  );
}

export function Requests() {
  const inc = incoming.value;
  const out = outgoing.value;
  const blocked = blockedIds.value;
  return (
    <>
      <PageBar title="Richieste di contatto" onBack={() => navigate({ name: 'chats' })} />
      <div class="page" tabIndex={0}>
        <div class="page-inner">
          <div class="callout">
            <Icon name="eyeOff" size={18} />
            <div>
              Vedi solo nome e messaggio finché non accetti. Ignorare o bloccare non avvisa chi ti scrive.
            </div>
          </div>

          <div class="section-title">Ricevute{inc.length > 0 ? ` (${inc.length})` : ''}</div>
          {inc.length === 0 ? (
            <Card>
              <Empty icon="inbox" title="Nessuna richiesta">
                Quando qualcuno ti scrive per la prima volta la trovi qui.
              </Empty>
            </Card>
          ) : (
            <>
              {inc.length >= 3 ? (
                <div class="row">
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      const yes = await confirmDialog({
                        title: `Ignorare tutte le ${inc.length} richieste?`,
                        text: 'Spariscono dall\'elenco senza bloccare nessuno e senza avvisare i mittenti. Chi vuole può riscriverti.',
                        confirmLabel: 'Ignora tutte',
                      });
                      if (yes) await attempt(() => engine().ignoreAllRequests());
                    }}
                  >
                    Ignora tutte ({inc.length})
                  </Button>
                </div>
              ) : null}
              {inc.map((r) => (
                <Incoming key={r.id} r={r} />
              ))}
            </>
          )}

          {out.length > 0 ? (
            <>
              <div class="section-title">Inviate ({out.length})</div>
              <div class="list-group">
                {out.map((r) => (
                  <Outgoing key={r.reqId} r={r} />
                ))}
              </div>
            </>
          ) : null}

          {blocked.length > 0 ? (
            <>
              <div class="section-title">Mittenti bloccati ({blocked.length})</div>
              <div class="list-group">
                {blocked.map((fp) => (
                  <div class="list-item" key={fp}>
                    <div class="list-item-icon">
                      <Icon name="ban" size={18} />
                    </div>
                    <div class="list-item-text">
                      <span class="list-item-title mono">{idTail(fp)}</span>
                      <span class="list-item-sub">Le sue richieste vengono scartate in silenzio.</span>
                    </div>
                    <div class="list-item-end">
                      <Button size="sm" variant="ghost" onClick={() => void attempt(() => engine().unblockFingerprint(fp))}>
                        Sblocca
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}

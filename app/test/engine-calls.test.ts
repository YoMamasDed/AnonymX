import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { UserError } from '../src/domain/engine';
import { newId16 } from '../src/domain/wire';
import { befriend, forgeSend, makePeer, quiet, type Peer, type PeerOptions } from './support/peers';
import { FakeNet, fakeSdp } from './support/rtc';
import { startRealServer, waitUntil, type RunningServer } from './support/server';

const TURN = {
  ANONYMX_TURN_SECRET: 't'.repeat(48),
  ANONYMX_TURN_URIS: 'turn:127.0.0.1:3478?transport=udp,turns:127.0.0.1:5349?transport=tcp',
  ANONYMX_TURN_TTL_SEC: '3600',
};

let server: RunningServer;
let net: FakeNet;
const peers: Peer[] = [];

beforeEach(async () => {
  server = await startRealServer(TURN);
  net = new FakeNet();
});

afterEach(async () => {
  for (const p of peers.splice(0)) p.m.stop();
  await server.stop();
});

const mk = async (name: string, options: PeerOptions = {}): Promise<Peer> => {
  const p = await makePeer(server, name, { rtc: net.factory(), ...options });
  peers.push(p);
  return p;
};

type Level = 'unknown' | 'friend' | 'trusted';

/** Due utenti che si concedono a vicenda `level` (e lo sanno). */
async function pair(level: Level, a: PeerOptions = {}, b: PeerOptions = {}): Promise<{ alice: Peer; bob: Peer }> {
  const alice = await mk('Alice', a);
  const bob = await mk('Bob', b);
  await befriend(alice, bob);
  await grant(alice, bob, level);
  return { alice, bob };
}

async function grant(a: Peer, b: Peer, level: Level): Promise<void> {
  if (level === 'unknown') return;
  if (level === 'trusted') {
    await a.m.setVerified(b.m.fingerprint, true);
    await b.m.setVerified(a.m.fingerprint, true);
  }
  await a.m.setLevel(b.m.fingerprint, level);
  await b.m.setLevel(a.m.fingerprint, level);
  await waitUntil(() => a.m.getContact(b.m.fingerprint)!.levelTheyGive === level && b.m.getContact(a.m.fingerprint)!.levelTheyGive === level, 'livelli noti a entrambi');
}

/** Le righe di sistema della chat che riguardano le chiamate (es. «Chiamata vocale · 0:03»). */
const lines = async (p: Peer, withFp: string): Promise<string[]> =>
  (await p.m.getMessages(withFp, { limit: 100 })).filter((m) => m.kind === 'system' && /hiamata/.test(m.text)).map((m) => m.text);
const waitCall = (p: Peer, state: string | null, what: string, timeoutMs = 8000) => waitUntil(() => (p.m.callInfo()?.state ?? null) === state, what, timeoutMs);
const audio = () => net.created.filter((c) => c.kind === 'audio');

/** Una chiamata già in corso tra due Amici. */
async function activeCall(level: Level = 'friend', a: PeerOptions = {}, b: PeerOptions = {}): Promise<{ alice: Peer; bob: Peer }> {
  const { alice, bob } = await pair(level, a, b);
  await alice.m.startCall(bob.m.fingerprint);
  await waitCall(bob, 'ringing', 'Bob sente squillare');
  await bob.m.acceptCall();
  await waitCall(alice, 'active', 'Alice in chiamata');
  await waitCall(bob, 'active', 'Bob in chiamata');
  return { alice, bob };
}

const callOffer = (sdp: string) => ({ k: 'rtc' as const, sid: newId16().text, p: 'call' as const, op: 'offer' as const, sdp });

describe('chiamate vocali: il percorso normale', () => {
  it('squilla, si risponde, si parla, si riaggancia; entrambi hanno la riga con la durata', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    expect(bob.m.callInfo()).toMatchObject({ dir: 'in', contactId: alice.m.fingerprint, muted: false });
    await waitCall(alice, 'ringing', 'Alice vede che squilla');
    expect(alice.m.callInfo()).toMatchObject({ dir: 'out', contactId: bob.m.fingerprint });
    // Prima di rispondere Bob non ha toccato né il microfono né la rete: esiste solo la sessione di chi chiama.
    expect(audio().map((c) => c.role)).toEqual(['offerer']);

    await bob.m.acceptCall();
    await waitCall(alice, 'active', 'Alice in chiamata');
    expect(bob.m.callInfo()?.state).toBe('active');
    expect(bob.m.callInfo()?.activeSince).toBeTypeOf('number');

    // Di default la chiamata è diretta tra i due dispositivi (nessun relay TURN).
    expect(audio().map((c) => c.role).sort()).toEqual(['answerer', 'offerer']);
    for (const c of audio()) {
      expect(c.config.policy).toBe('all');
      expect(c.config.servers).toEqual([]);
    }

    // Silenzia: lo stato lo dice e la sessione muta il microfono.
    bob.m.setCallMuted(true);
    expect(bob.m.callInfo()?.muted).toBe(true);
    expect(audio().find((c) => c.role === 'answerer')!.session.muted).toBe(true);
    bob.m.setCallMuted(false);
    expect(audio().find((c) => c.role === 'answerer')!.session.muted).toBe(false);

    alice.m.hangupCall();
    await waitCall(alice, null, 'Alice ha chiuso');
    await waitCall(bob, null, 'Bob vede la fine');
    for (const [p, other] of [[alice, bob], [bob, alice]] as const) {
      await waitUntil(async () => (await lines(p, other.m.fingerprint)).length === 1, `${p.name} ha la riga di sistema`);
      expect((await lines(p, other.m.fingerprint))[0]).toMatch(/^Chiamata vocale · \d+:\d{2}$/);
      expect(p.m.getContact(other.m.fingerprint)!.unread).toBe(0);
    }
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });

  it('chi riceve può chiudere la chiamata attiva; una seconda chiamata mentre si è in linea viene respinta', async () => {
    const { alice, bob } = await activeCall();
    await expect(alice.m.startCall(bob.m.fingerprint)).rejects.toThrow(/già in una chiamata/);
    await expect(bob.m.startCall(alice.m.fingerprint)).rejects.toThrow(UserError);
    // Rifiutare/accettare senza nulla che squilli non fa niente di strano.
    bob.m.declineCall();
    expect(bob.m.callInfo()?.state).toBe('active');
    await expect(bob.m.acceptCall()).rejects.toThrow(/Nessuna chiamata/);
    bob.m.hangupCall();
    await waitCall(alice, null, 'Alice vede la fine');
    expect(bob.m.callInfo()).toBeNull();
    // Riagganciare quando non c'è nulla è innocuo.
    bob.m.hangupCall();
  });

  it('se uno dei due sparisce (rete, app chiusa) la chiamata si chiude anche per l\'altro', async () => {
    const { alice, bob } = await activeCall();
    // La sessione dell'altro cade senza alcun messaggio: lo scopre solo il collegamento audio.
    audio().find((c) => c.role === 'offerer')!.session.close();
    await waitCall(bob, null, 'Bob si accorge che il collegamento è caduto');
    await waitUntil(async () => (await lines(bob, alice.m.fingerprint)).some((l) => /^Chiamata vocale/.test(l)), 'riga di chiusura');
    await waitCall(alice, null, 'anche Alice ha chiuso');
  });
});

describe('chiamate vocali: esiti diversi da una conversazione', () => {
  it('se Bob rifiuta, Alice lo sa e Bob non ha mai toccato microfono né rete', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    bob.m.declineCall();
    expect(bob.m.callInfo()).toBeNull();
    await waitCall(alice, null, 'Alice vede il rifiuto');
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1, 'riga di Alice');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata rifiutata dal contatto']);
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata rifiutata']);
    expect(audio().map((c) => c.role)).toEqual(['offerer']);
    expect(audio()[0]!.session.wasClosed).toBe(true);
    expect(alice.events.some((e) => e.type === 'notice' && /rifiutato/.test(e.text))).toBe(true);
    expect(alice.m.getContact(bob.m.fingerprint)!.unread).toBe(0);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(0);
  });

  it('senza risposta lo squillo scade: chi chiama lo vede, chi doveva rispondere trova una chiamata persa (non letta)', async () => {
    const { alice, bob } = await pair('friend', { callRingMs: 400 }, { callRingMs: 20_000 });
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    await waitCall(alice, null, 'lo squillo di Alice scade');
    await waitCall(bob, null, 'Bob smette di squillare');
    await waitUntil(async () => (await lines(bob, alice.m.fingerprint)).length === 1, 'riga di Bob');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata senza risposta']);
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata persa']);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(1);
    expect(alice.m.getContact(bob.m.fingerprint)!.unread).toBe(0);
  });

  it('se è Bob a far scadere lo squillo per primo, l\'esito è lo stesso su entrambi i lati', async () => {
    const { alice, bob } = await pair('friend', { callRingMs: 20_000 }, { callRingMs: 400 });
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    await waitCall(bob, null, 'lo squillo di Bob scade');
    await waitCall(alice, null, 'Alice vede che non risponde');
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1, 'riga di Alice');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata senza risposta']);
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata persa']);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(1);
  });

  it('chi riaggancia mentre squilla: «annullata» per lui, «persa» per l\'altro', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    alice.m.hangupCall();
    expect(alice.m.callInfo()).toBeNull();
    await waitCall(bob, null, 'Bob smette di squillare');
    await waitUntil(async () => (await lines(bob, alice.m.fingerprint)).length === 1, 'riga di Bob');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata annullata']);
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata persa']);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(1);
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });

  it('se l\'altro non ha l\'app aperta la chiamata squilla fino allo scadere, senza rivelarlo prima', async () => {
    // Il server non dice se il destinatario è online: l'esito arriva solo dal timeout dello squillo.
    const { alice, bob } = await pair('friend', { callRingMs: 400 });
    bob.m.stop();
    await quiet(200);
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(alice, null, 'lo squillo di Alice scade', 4000);
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1, 'riga di Alice');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata senza risposta']);
    expect(alice.events.some((e) => e.type === 'notice' && /raggiungibile/.test(e.text))).toBe(false);
    expect(audio()[0]!.session.wasClosed).toBe(true);
  });

  it('se si è già in chiamata, la seconda chiamata riceve «occupato» e la prima non viene toccata', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    const carol = await mk('Carol');
    await befriend(alice, bob);
    await befriend(carol, bob);
    await grant(alice, bob, 'friend');
    await grant(carol, bob, 'friend');
    await carol.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente Carol');
    await bob.m.acceptCall();
    await waitCall(carol, 'active', 'Carol in chiamata');

    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(alice, null, 'Alice sente «occupato»');
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1, 'riga di Alice');
    expect((await lines(alice, bob.m.fingerprint))[0]).toMatch(/in un.altra chiamata/);
    // La chiamata in corso è intatta, e Bob trova traccia del tentativo di Alice.
    expect(bob.m.callInfo()).toMatchObject({ state: 'active', contactId: carol.m.fingerprint });
    await waitUntil(async () => (await lines(bob, alice.m.fingerprint)).length === 1, 'riga di Bob');
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata persa']);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(1);
    // Bob non ha aperto alcuna sessione audio per Alice: solo quella con Carol.
    expect(audio().filter((c) => c.role === 'answerer')).toHaveLength(1);
  });

  it('se si chiamano nello stesso istante ne resta una sola, e la decide il fingerprint minore', async () => {
    const { alice, bob } = await pair('friend');
    net.latencyMs = 40;
    const [winner, loser] = alice.m.fingerprint < bob.m.fingerprint ? [alice, bob] : [bob, alice];
    await Promise.all([alice.m.startCall(bob.m.fingerprint), bob.m.startCall(alice.m.fingerprint)]);
    await waitUntil(
      () => winner.m.callInfo()?.dir === 'out' && loser.m.callInfo()?.dir === 'in' && loser.m.callInfo()?.state === 'ringing',
      'resta una sola chiamata, quella di chi ha il fingerprint minore',
    );
    await loser.m.acceptCall();
    await waitCall(winner, 'active', 'il vincitore è in chiamata');
    await waitCall(loser, 'active', 'chi ha perso è in chiamata');
    winner.m.hangupCall();
    await waitCall(loser, null, 'fine');
    await waitUntil(async () => (await lines(winner, loser.m.fingerprint)).length === 1 && (await lines(loser, winner.m.fingerprint)).length === 1, 'una sola riga per lato');
    expect((await lines(winner, loser.m.fingerprint))[0]).toMatch(/^Chiamata vocale/);
    expect((await lines(loser, winner.m.fingerprint))[0]).toMatch(/^Chiamata vocale/);
    expect(winner.m.getContact(loser.m.fingerprint)!.unread + loser.m.getContact(winner.m.fingerprint)!.unread).toBe(0);
  });
});

describe('chiamate vocali: guasti', () => {
  it('microfono negato: chi chiama non avvia nulla; chi risponde lo dice e l\'altro viene avvisato', async () => {
    const { alice, bob } = await pair('friend');
    net.micError = 'Per telefonare serve il permesso di usare il microfono.';
    await expect(alice.m.startCall(bob.m.fingerprint)).rejects.toThrow(/microfono/);
    expect(alice.m.callInfo()).toBeNull();
    await quiet(300);
    expect(bob.m.callInfo()).toBeNull(); // nessuna offerta è partita
    expect(await lines(alice, bob.m.fingerprint)).toEqual([]);
    net.micError = null;

    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    net.micError = 'Per telefonare serve il permesso di usare il microfono.';
    await expect(bob.m.acceptCall()).rejects.toThrow(/microfono/);
    expect(bob.m.callInfo()).toBeNull();
    await waitCall(alice, null, 'Alice vede che è fallita');
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1, 'riga di Alice');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata non riuscita']);
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata non riuscita']);
  });

  it('se l\'audio non si collega entro il tempo massimo la chiamata si chiude da sola su entrambi i lati', async () => {
    const { alice, bob } = await pair('friend', { callConnectMs: 400 }, { callConnectMs: 400 });
    net.neverConnect = true;
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    await expect(bob.m.acceptCall()).rejects.toThrow(UserError);
    await waitCall(alice, null, 'anche Alice ha chiuso', 6000);
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1 && (await lines(bob, alice.m.fingerprint)).length === 1, 'una riga per lato');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata non riuscita']);
    expect(await lines(bob, alice.m.fingerprint)).toEqual(['Chiamata non riuscita']);
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });

  it('una risposta con una sezione video viene scartata da chi chiama e la chiamata fallisce', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    net.nextMedia = 'm=video 9 UDP/TLS/RTP/SAVPF 96'; // la prossima SDP prodotta (la risposta di Bob) ha un video
    await expect(bob.m.acceptCall()).rejects.toThrow(UserError);
    await waitCall(alice, null, 'Alice ha chiuso');
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).length === 1, 'riga di Alice');
    expect(await lines(alice, bob.m.fingerprint)).toEqual(['Chiamata non riuscita']);
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });

  it('senza WebRTC sul dispositivo lo dice chiaramente; e un\'offerta ricevuta non fa squillare nulla', async () => {
    const alice = await mk('Alice');
    const bob = await makePeer(server, 'Bob'); // nessun `rtc`
    peers.push(bob);
    await befriend(alice, bob);
    await grant(alice, bob, 'friend');
    await expect(bob.m.startCall(alice.m.fingerprint)).rejects.toThrow(/non sono supportate/);
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(alice, null, 'Alice riceve «non riuscita»');
    expect(bob.m.callInfo()).toBeNull();
  });
});

describe('chiamate vocali: livelli, politica ICE e offerte non valide', () => {
  it('tra Sconosciuti le chiamate non esistono: chi prova viene fermato subito e un\'offerta forzata non fa squillare nulla', async () => {
    const { alice, bob } = await pair('unknown');
    await expect(alice.m.startCall(bob.m.fingerprint)).rejects.toThrow(/Amico/);
    expect(alice.m.callInfo()).toBeNull();
    await forgeSend(alice, bob.m.fingerprint, callOffer(fakeSdp('audio', 'zz', 'relay')));
    await quiet(500);
    expect(bob.m.callInfo()).toBeNull();
    expect(audio()).toHaveLength(0);
    expect(await lines(bob, alice.m.fingerprint)).toEqual([]);
    expect(bob.m.getContact(alice.m.fingerprint)!.unread).toBe(0);
  });

  it('i livelli sono per direzione: chi non ti concede le chiamate non può essere chiamato, ma può chiamare chi gliele concede', async () => {
    const { alice, bob } = await pair('unknown');
    // Bob considera Alice un'Amica; Alice considera Bob solo un Conoscente.
    await bob.m.setLevel(alice.m.fingerprint, 'friend');
    await waitUntil(() => alice.m.getContact(bob.m.fingerprint)!.levelTheyGive === 'friend', 'Alice sa che Bob la considera Amica');
    await expect(bob.m.startCall(alice.m.fingerprint)).rejects.toThrow(/Amico/); // Alice non concede nulla a Bob
    await alice.m.startCall(bob.m.fingerprint); // Bob concede le chiamate ad Alice
    await waitCall(bob, 'ringing', 'Bob sente squillare');
    bob.m.declineCall();
    await waitCall(alice, null, 'Alice vede il rifiuto');
  });

  it('gli ospiti non chiamano e non ricevono chiamate', async () => {
    const bob = await mk('Bob');
    const guest = await mk('Ospite', { kind: 'guest' });
    await befriend(guest, bob);
    await expect(bob.m.startCall(guest.m.fingerprint)).rejects.toThrow(UserError);
    await expect(guest.m.startCall(bob.m.fingerprint)).rejects.toThrow(UserError);
    await forgeSend(guest, bob.m.fingerprint, callOffer(fakeSdp('audio', 'gg', 'relay')));
    await quiet(500);
    expect(bob.m.callInfo()).toBeNull();
    expect(audio()).toHaveLength(0);
  });

  it('un\'offerta che non è solo-audio (video, più sezioni, canale dati, senza impronta) non fa squillare', async () => {
    const { alice, bob } = await pair('friend');
    const forged = [
      fakeSdp('audio', 'x1', 'relay', { media: 'm=video 9 UDP/TLS/RTP/SAVPF 96' }),
      fakeSdp('audio', 'x2', 'relay') + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n',
      fakeSdp('data', 'x3', 'relay'),
      fakeSdp('audio', 'x4', 'relay').replace('a=fingerprint:', 'a=nofingerprint:'),
    ];
    for (const sdp of forged) await forgeSend(alice, bob.m.fingerprint, callOffer(sdp));
    await quiet(700);
    expect(bob.m.callInfo()).toBeNull();
    expect(await lines(bob, alice.m.fingerprint)).toEqual([]);
    expect(audio()).toHaveLength(0);
  });

  it('una sessione di chiamata non si pilota da un altro contatto', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    const carol = await mk('Carol');
    await befriend(alice, bob);
    await befriend(carol, bob);
    await grant(alice, bob, 'friend');
    await grant(carol, bob, 'friend');
    await alice.m.startCall(bob.m.fingerprint);
    await waitCall(bob, 'ringing', 'Bob sente Alice');
    const sid = bob.m.callInfo()!.sid;
    // Carol conosce (per ipotesi) l'identificativo e prova a chiudere la chiamata di Alice.
    await forgeSend(carol, bob.m.fingerprint, { k: 'rtc', sid, p: 'call', op: 'end', why: 'hangup' });
    await quiet(500);
    expect(bob.m.callInfo()).toMatchObject({ state: 'ringing', contactId: alice.m.fingerprint });
    bob.m.declineCall();
  });

  it('tra Amici Fidati si chiama in modo diretto (policy «all»), anche senza server TURN', async () => {
    await server.stop();
    server = await startRealServer();
    const { alice, bob } = await activeCall('trusted');
    expect(audio()).toHaveLength(2);
    expect(audio().every((c) => c.config.policy === 'all' && c.config.servers.length === 0)).toBe(true);
    alice.m.hangupCall();
    await waitCall(bob, null, 'fine');
  });

  it('con «Nascondi IP con relay» attivo e senza server TURN, lo dice chiaramente invece di collegarsi in diretto', async () => {
    await server.stop();
    server = await startRealServer();
    const { alice, bob } = await pair('friend');
    await alice.m.setSettings({ useTurnRelay: true });
    await expect(alice.m.startCall(bob.m.fingerprint)).rejects.toThrow(/TURN/);
    expect(alice.m.callInfo()).toBeNull();
    expect(audio()).toHaveLength(0);
    expect(await lines(alice, bob.m.fingerprint)).toEqual([]);
  });

  it('con «Nascondi IP con relay» attivo, un browser che lascia passare candidati diretti blocca la chiamata prima che parta l\'offerta', async () => {
    const { alice, bob } = await pair('friend');
    await alice.m.setSettings({ useTurnRelay: true });
    net.leakHostCandidates = true;
    await expect(alice.m.startCall(bob.m.fingerprint)).rejects.toThrow(/indirizzo IP/);
    expect(alice.m.callInfo()).toBeNull();
    await quiet(300);
    expect(bob.m.callInfo()).toBeNull();
    expect(audio()[0]!.session.wasClosed).toBe(true);
  });
});

describe('chiamate vocali: la chat cambia mentre si parla', () => {
  it('abbassare il livello dell\'altro chiude la chiamata in corso', async () => {
    const { alice, bob } = await activeCall();
    await bob.m.setLevel(alice.m.fingerprint, 'unknown');
    expect(bob.m.callInfo()).toBeNull();
    await waitCall(alice, null, 'Alice vede la fine');
    await waitUntil(async () => (await lines(alice, bob.m.fingerprint)).some((l) => /^Chiamata vocale/.test(l)), 'riga di Alice');
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });

  it('bloccare il contatto chiude la chiamata in corso e il microfono viene rilasciato', async () => {
    const { alice, bob } = await activeCall();
    await bob.m.blockContact(alice.m.fingerprint);
    expect(bob.m.callInfo()).toBeNull();
    await waitCall(alice, null, 'Alice vede cadere il collegamento');
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });

  it('spegnere l\'app chiude la chiamata per l\'altro', async () => {
    const { alice, bob } = await activeCall();
    alice.m.stop();
    await waitCall(bob, null, 'Bob vede cadere la chiamata');
    expect(audio().every((c) => c.session.wasClosed)).toBe(true);
  });
});

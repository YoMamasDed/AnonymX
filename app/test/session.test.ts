import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AccountService, Session, VaultAuthError, credentialProblems, type AccountServiceOptions } from '../src/app/session';
import { DAY_MS } from '../src/core/expiry';
import { GUEST_TOKEN_LENGTH, formatGuestToken, normalizeGuestToken } from '../src/core/guest';
import { UserError } from '../src/domain/engine';
import { Clock, quiet } from './support/peers';
import { startRealServer, waitUntil, type RunningServer } from './support/server';

const FAST = { m: 8, t: 1, p: 1 };
const PASSWORD = 'una password lunga 2026';

let server: RunningServer;
const open: Session[] = [];
let counter = 0;
const uname = () => `utente.${Date.now()}.${counter++}`;

beforeEach(async () => {
  server = await startRealServer();
});

afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
  await server.stop();
});

function service(extra: Partial<AccountServiceOptions> = {}): AccountService {
  return new AccountService({
    serverUrl: server.url,
    argon2: FAST,
    messenger: { tickMs: 40, ackDelayMs: 5, signaling: { backoffMinMs: 30, backoffMaxMs: 120 } },
    ...extra,
  });
}

const track = <T extends Session>(s: T): T => {
  open.push(s);
  return s;
};

describe('credenziali', () => {
  it('segnala nomi utente e password inadatti', () => {
    expect(credentialProblems('mario.rossi', 'una password lunga 2026')).toEqual([]);
    expect(credentialProblems('ab', 'una password lunga 2026')).toHaveLength(1);
    expect(credentialProblems('con spazi', 'una password lunga 2026')).toHaveLength(1);
    expect(credentialProblems('mario', 'corta')).toHaveLength(1);
    expect(credentialProblems('mario.rossi', 'mario.rossi')).toHaveLength(1);
    expect(credentialProblems('mario', 'aaaaaaaaaaaa').length).toBeGreaterThan(0);
  });
});

describe('account standard', () => {
  it('crea, chiude, riapre: stessa identità; password sbagliata e nome inesistente sono indistinguibili', async () => {
    const svc = service();
    const username = uname();
    const s1 = track(await svc.createStandard({ username, password: PASSWORD, displayName: 'Mario Rossi' }));
    expect(s1.kind).toBe('standard');
    expect(s1.username).toBe(username);
    expect(s1.messenger.getProfile().name).toBe('Mario Rossi');
    const userId = s1.userId;
    await s1.close();

    expect(await svc.exists(username)).toBe(true);
    await expect(svc.login({ username, password: 'password sbagliata' })).rejects.toBeInstanceOf(VaultAuthError);
    await expect(svc.login({ username: 'nessuno.qui', password: PASSWORD })).rejects.toBeInstanceOf(VaultAuthError);

    // Il nome utente non distingue maiuscole/minuscole né forme Unicode equivalenti.
    const s2 = track(await svc.login({ username: username.toUpperCase(), password: PASSWORD }));
    expect(s2.userId).toBe(userId);
    expect(s2.messenger.getProfile().name).toBe('Mario Rossi');
  });

  it('non permette di creare due volte lo stesso account, né account con credenziali deboli', async () => {
    const svc = service();
    const username = uname();
    track(await svc.createStandard({ username, password: PASSWORD, displayName: 'A' }));
    await expect(svc.createStandard({ username, password: PASSWORD, displayName: 'B' })).rejects.toThrow(/Esiste già/);
    await expect(svc.createStandard({ username: uname(), password: 'corta', displayName: 'C' })).rejects.toBeInstanceOf(UserError);
    await expect(svc.createStandard({ username: 'x', password: PASSWORD, displayName: 'C' })).rejects.toBeInstanceOf(UserError);
  });

  it('l\'identità è la stessa dopo il login e due account hanno identità diverse', async () => {
    const svc = service();
    const a = track(await svc.createStandard({ username: uname(), password: PASSWORD, displayName: 'A' }));
    const b = track(await svc.createStandard({ username: uname(), password: PASSWORD, displayName: 'B' }));
    expect(a.userId).not.toBe(b.userId);
    expect(a.messenger.fingerprint).not.toBe(b.messenger.fingerprint);
  });

  it('due account su server si parlano; dopo la riapertura la conversazione continua', async () => {
    const svc = service();
    const ua = uname();
    const a = track(await svc.createStandard({ username: ua, password: PASSWORD, displayName: 'Anna' }));
    const b = track(await svc.createStandard({ username: uname(), password: PASSWORD, displayName: 'Bruno' }));
    await waitUntil(() => a.messenger.status === 'online' && b.messenger.status === 'online', 'online');

    await a.messenger.requestContact(b.userId, 'ciao Bruno');
    await waitUntil(() => b.messenger.listIncoming().length === 1, 'richiesta');
    await b.messenger.acceptRequest(a.messenger.fingerprint);
    await waitUntil(() => a.messenger.getContact(b.messenger.fingerprint)?.state === 'active', 'contatto');
    await a.messenger.sendText(b.messenger.fingerprint, 'primo messaggio');
    await waitUntil(async () => (await b.messenger.getMessages(a.messenger.fingerprint)).some((m) => m.text === 'primo messaggio'), 'primo messaggio');
    await waitUntil(() => a.messenger.pendingOutbox === 0 && b.messenger.pendingOutbox === 0, 'code vuote');

    // Anna chiude e riapre l'app.
    await a.close();
    const a2 = track(await svc.login({ username: ua, password: PASSWORD }));
    expect(a2.messenger.listContacts()).toHaveLength(1);
    await b.messenger.sendText(a2.messenger.fingerprint, 'bentornata');
    await a2.messenger.sendText(b.messenger.fingerprint, 'grazie');
    await waitUntil(async () => (await a2.messenger.getMessages(b.messenger.fingerprint)).some((m) => m.text === 'bentornata'), 'bentornata');
    await waitUntil(async () => (await b.messenger.getMessages(a.messenger.fingerprint)).some((m) => m.text === 'grazie'), 'grazie');
  });

  it('cambio password: la vecchia non vale più, la nuova sì, i dati restano', async () => {
    const svc = service();
    const username = uname();
    const s = track(await svc.createStandard({ username, password: PASSWORD, displayName: 'Luca' }));
    const userId = s.userId;
    await expect(s.changePassword('sbagliata sbagliata', 'nuova password lunga')).rejects.toBeInstanceOf(VaultAuthError);
    await expect(s.changePassword(PASSWORD, 'corta')).rejects.toBeInstanceOf(UserError);
    await s.changePassword(PASSWORD, 'nuova password lunga');
    await s.close();

    await expect(svc.login({ username, password: PASSWORD })).rejects.toBeInstanceOf(VaultAuthError);
    const again = track(await svc.login({ username, password: 'nuova password lunga' }));
    expect(again.userId).toBe(userId);
  });

  it('eliminare l\'account chiede la password e cancella tutto dal dispositivo', async () => {
    const svc = service();
    const username = uname();
    const s = await svc.createStandard({ username, password: PASSWORD, displayName: 'Eva' });
    await expect(s.deleteAccount('password errata errata')).rejects.toBeInstanceOf(VaultAuthError);
    expect(await svc.exists(username)).toBe(true);
    await s.deleteAccount(PASSWORD);
    expect(await svc.exists(username)).toBe(false);
    await expect(svc.login({ username, password: PASSWORD })).rejects.toBeInstanceOf(VaultAuthError);
  });
});

describe('auto-distruzione per inattività', () => {
  it('scatta solo dopo il limite scelto e solo senza accessi nel frattempo', async () => {
    const clock = new Clock();
    const svc = service({ now: clock.now });
    const username = uname();
    const s = await svc.createStandard({ username, password: PASSWORD, displayName: 'Ada' });
    expect(await s.getDestructDays()).toBe(0);
    await s.setDestructDays(15);
    expect(await s.getDestructDays()).toBe(15);
    await s.close();

    clock.advance(14 * DAY_MS);
    expect(await svc.purgeExpired()).toBe(0);
    expect(await svc.exists(username)).toBe(true);

    // Un accesso azzera il conto.
    const s2 = await svc.login({ username, password: PASSWORD });
    await s2.close();
    clock.advance(14 * DAY_MS);
    expect(await svc.purgeExpired()).toBe(0);
    expect(await svc.exists(username)).toBe(true);

    clock.advance(2 * DAY_MS);
    expect(await svc.purgeExpired()).toBe(1);
    expect(await svc.exists(username)).toBe(false);
  });

  it('un account già scaduto non si apre nemmeno con la password giusta', async () => {
    const clock = new Clock();
    const svc = service({ now: clock.now });
    const username = uname();
    const s = await svc.createStandard({ username, password: PASSWORD, displayName: 'Ugo' });
    await s.setDestructDays(30);
    await s.close();
    clock.advance(31 * DAY_MS);
    await expect(svc.login({ username, password: PASSWORD })).rejects.toBeInstanceOf(VaultAuthError);
    expect(await svc.exists(username)).toBe(false);
  });

  it('senza limite impostato non si cancella mai; il limite si può togliere', async () => {
    const clock = new Clock();
    const svc = service({ now: clock.now });
    const username = uname();
    const s = await svc.createStandard({ username, password: PASSWORD, displayName: 'Noa' });
    await s.setDestructDays(90);
    await s.setDestructDays(0);
    await s.close();
    clock.advance(400 * DAY_MS);
    expect(await svc.purgeExpired()).toBe(0);
    expect(await svc.exists(username)).toBe(true);
  });

  it('il timer non può essere impostato su valori arbitrari', async () => {
    const svc = service();
    const s = track(await svc.createStandard({ username: uname(), password: PASSWORD, displayName: 'Ivo' }));
    await expect(s.setDestructDays(7 as never)).rejects.toBeInstanceOf(UserError);
  });
});

describe('ospiti', () => {
  it('genera un token da 75 caratteri e un nome non personalizzabile; lo stesso token riporta la stessa identità', async () => {
    const svc = service();
    const g1 = track(await svc.enterGuest());
    expect(g1.kind).toBe('guest');
    expect(g1.guestToken).toHaveLength(GUEST_TOKEN_LENGTH);
    expect(g1.messenger.getProfile().name).toMatch(/^[A-Z][a-z]+[A-Z][a-z]+\d{4}$/);
    expect(await g1.getDestructDays()).toBe(0);
    await expect(g1.setDestructDays(15)).rejects.toBeInstanceOf(UserError);
    await expect(g1.changePassword('a', 'b')).rejects.toBeInstanceOf(UserError);
    const token = g1.guestToken!;
    const userId = g1.userId;
    const name = g1.messenger.getProfile().name;
    await g1.close();

    // Il token si può incollare formattato.
    const g2 = track(await svc.enterGuest(formatGuestToken(token)));
    expect(g2.userId).toBe(userId);
    expect(g2.messenger.getProfile().name).toBe(name);
    expect(normalizeGuestToken(formatGuestToken(token))).toBe(token);
  });

  it('rifiuta token malformati', async () => {
    const svc = service();
    await expect(svc.enterGuest('troppo corto')).rejects.toBeInstanceOf(UserError);
    await expect(svc.enterGuest('x'.repeat(74))).rejects.toBeInstanceOf(UserError);
    await expect(svc.enterGuest('!'.repeat(75))).rejects.toBeInstanceOf(UserError);
  });

  it('un ospite non lascia nulla su disco', async () => {
    const svc = service();
    const before = (await indexedDB.databases()).length;
    const g = track(await svc.enterGuest());
    await g.messenger.setSettings({ acceptsGuests: false });
    await g.close();
    expect((await indexedDB.databases()).length).toBe(before);
  });

  it('un ospite scrive a un utente standard; il filtro anti-guest lo blocca', async () => {
    const svc = service();
    const std = track(await svc.createStandard({ username: uname(), password: PASSWORD, displayName: 'Standard' }));
    const guest = track(await svc.enterGuest());
    await waitUntil(() => std.messenger.status === 'online' && guest.messenger.status === 'online', 'online');

    await std.messenger.setSettings({ acceptsGuests: false });
    await guest.messenger.requestContact(std.userId, 'posso?');
    await quiet(400);
    expect(std.messenger.listIncoming()).toHaveLength(0);

    await std.messenger.setSettings({ acceptsGuests: true });
    // Cambiare il filtro richiede una nuova autenticazione: aspettiamo che il server abbia la policy aggiornata.
    await waitUntil(() => std.messenger.status === 'online', 'di nuovo online');
    const second = guest.messenger.listOutgoing()[0]!;
    await guest.messenger.cancelRequest(second.reqId);
    await guest.messenger.requestContact(std.userId, 'e adesso?');
    await waitUntil(() => std.messenger.listIncoming().length === 1, 'richiesta dell\'ospite');
    expect(std.messenger.listIncoming()[0]!.kind).toBe('guest');
  });
});

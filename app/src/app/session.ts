/**
 * Account e sessioni: crea/apre un account standard (archivio cifrato con la
 * password), entra come ospite (solo RAM) e tiene i timer di auto-distruzione.
 *
 * Sopra questo livello c'è solo l'interfaccia; sotto, il motore dei messaggi.
 */

import type { Bytes } from '../core/bytes.js';
import { DESTRUCT_CHOICES, destroyExpiredVaults } from '../core/expiry.js';
import { generateGuestToken, guestMaterial, normalizeGuestToken } from '../core/guest.js';
import { generateIdentity, identityFromSeed, type Identity } from '../core/identity.js';
import type { Argon2Params } from '../core/kdf.js';
import { MemoryStorage, type Storage } from '../core/storage.js';
import { Vault, VaultAuthError, VaultCorruptError, VaultExistsError } from '../core/vault.js';
import { Messenger, UserError, type MessengerInit } from '../domain/engine.js';
import { cleanName } from '../domain/sanitize.js';
import type { Kind } from '../domain/types.js';
import { StoragePluginStore, type PluginStore } from '../plugins/store.js';

export { VaultAuthError, VaultBusyError } from '../core/vault.js';

export const USERNAME_RE = /^[\p{L}\p{N}._-]{3,32}$/u;
export const MIN_PASSWORD_LENGTH = 10;
/** Ogni quanto si aggiorna "ultimo accesso" mentre l'app è aperta. */
export const TOUCH_EVERY_MS = 10 * 60_000;

export type DestructDays = (typeof DESTRUCT_CHOICES)[number];

export interface Credentials {
  username: string;
  password: string;
}

/** Problemi di una coppia nome utente/password per un NUOVO account (vuota = ok). */
export function credentialProblems(username: string, password: string): string[] {
  const problems: string[] = [];
  const u = username.normalize('NFKC').trim();
  if (!USERNAME_RE.test(u)) {
    problems.push('Il nome utente deve avere da 3 a 32 caratteri: lettere, numeri, punto, trattino o trattino basso.');
  }
  if ([...password].length < MIN_PASSWORD_LENGTH) {
    problems.push(`La password deve avere almeno ${MIN_PASSWORD_LENGTH} caratteri. Non esiste recupero: scegline una che ricorderai.`);
  }
  if (password.length > 0 && u.length > 0 && password.normalize('NFKC').toLowerCase() === u.toLowerCase()) {
    problems.push('La password non può essere uguale al nome utente.');
  }
  if (password.length > 0 && new Set(password).size < 4) {
    problems.push('La password è troppo ripetitiva.');
  }
  return problems;
}

interface AccountRecord {
  v: 1;
  /** Seme dell'identità di rete Ed25519. Sta solo dentro l'archivio cifrato. */
  seed: Bytes;
  createdAt: number;
}

export interface AccountServiceOptions {
  serverUrl: string;
  /** Costo di Argon2id (di norma il predefinito; i test lo abbassano). */
  argon2?: Argon2Params;
  now?: () => number;
  /** Passati così come sono al motore (WebSocket di prova, cadenze, ecc.). */
  messenger?: Partial<Pick<MessengerInit, 'WebSocketImpl' | 'signaling' | 'tickMs' | 'ackDelayMs' | 'rtc' | 'callRingMs' | 'callConnectMs'>>;
  /** Avvia subito la connessione al server (predefinito: sì). */
  autoStart?: boolean;
}

export class AccountService {
  constructor(private readonly options: AccountServiceOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Da chiamare all'avvio dell'app: cancella gli account locali inattivi oltre il loro limite. */
  async purgeExpired(): Promise<number> {
    return destroyExpiredVaults(this.now());
  }

  async exists(username: string): Promise<boolean> {
    return Vault.exists(username);
  }

  async createStandard(input: Credentials & { displayName: string }, onProgress?: (fraction: number) => void): Promise<Session> {
    const problems = credentialProblems(input.username, input.password);
    if (problems.length > 0) throw new UserError(problems[0]!);
    const displayName = cleanName(input.displayName, input.username.trim());
    let vault: Vault;
    try {
      vault = await Vault.create(input.username, input.password, {
        ...(this.options.argon2 ? { argon2: this.options.argon2 } : {}),
        ...(onProgress ? { onProgress } : {}),
      });
    } catch (e) {
      if (e instanceof VaultExistsError) throw new UserError('Esiste già un account con questo nome utente su questo dispositivo.');
      throw e;
    }
    try {
      const identity = generateIdentity();
      const record: AccountRecord = { v: 1, seed: identity.seed as Bytes, createdAt: this.now() };
      await vault.put('account', 'main', record);
      return await this.open('standard', vault, identity, displayName, input.username, null, null);
    } catch (e) {
      vault.lock();
      await Vault.destroy(input.username); // niente account a metà
      throw e;
    }
  }

  /** Nome utente inesistente e password sbagliata danno lo stesso errore (`VaultAuthError`). */
  async login(input: Credentials, onProgress?: (fraction: number) => void): Promise<Session> {
    await this.purgeExpired();
    const vault = await Vault.unlock(input.username, input.password, {
      ...(this.options.argon2 ? { argon2: this.options.argon2 } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
    try {
      const record = await vault.get<AccountRecord>('account', 'main');
      if (!record || record.v !== 1 || record.seed.length !== 32) throw new VaultCorruptError('record account assente');
      const identity = identityFromSeed(record.seed);
      await vault.touch(this.now());
      return await this.open('standard', vault, identity, input.username.trim(), input.username, null, null);
    } catch (e) {
      vault.lock();
      throw e;
    }
  }

  /**
   * Entra come ospite. Senza token ne genera uno nuovo (da mostrare all'utente:
   * è l'unico modo di rientrare con la stessa identità). Con un token lo riusa.
   */
  async enterGuest(token?: string): Promise<Session> {
    let normalized: string;
    if (token === undefined) normalized = generateGuestToken();
    else {
      const n = normalizeGuestToken(token);
      if (!n) throw new UserError('Il token ospite non è valido: sono 75 caratteri tra lettere e numeri.');
      normalized = n;
    }
    const material = guestMaterial(normalized);
    return this.open('guest', new MemoryStorage(), material.identity, material.name, null, normalized, material.signalPrivateKey);
  }

  private async open(
    kind: Kind,
    storage: Storage,
    identity: Identity,
    displayName: string,
    username: string | null,
    guestToken: string | null,
    signalPrivateKey: Uint8Array | null,
  ): Promise<Session> {
    const messenger = await Messenger.open({
      storage,
      identity,
      kind,
      displayName,
      ...(signalPrivateKey ? { signalPrivateKey } : {}),
      serverUrl: this.options.serverUrl,
      ...(this.options.now ? { now: this.options.now } : {}),
      ...this.options.messenger,
    });
    const session = new Session(kind, messenger, storage instanceof Vault ? storage : null, username, guestToken, this.options);
    if (this.options.autoStart !== false) messenger.start();
    return session;
  }
}

export class Session {
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(
    readonly kind: Kind,
    readonly messenger: Messenger,
    private readonly vault: Vault | null,
    /** Solo account standard. */
    readonly username: string | null,
    /** Solo ospiti: il segreto che permette di rientrare. Vive solo in RAM. */
    readonly guestToken: string | null,
    private readonly options: AccountServiceOptions,
  ) {
    if (vault) {
      this.timer = setInterval(() => void this.touch(), TOUCH_EVERY_MS);
    }
  }

  get isGuest(): boolean {
    return this.kind === 'guest';
  }

  /**
   * Dove stanno i plugin di questo account: nell'archivio cifrato. Gli ospiti non hanno un archivio
   * persistente e i plugin sono loro vietati: per loro non esiste (`null`).
   */
  pluginStore(): PluginStore | null {
    return this.vault ? new StoragePluginStore(this.vault) : null;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** L'ID da dare agli altri per farsi trovare. */
  get userId(): string {
    return this.messenger.userId;
  }

  async touch(): Promise<void> {
    if (this.vault && !this.closed && !this.vault.isLocked) await this.vault.touch(this.now()).catch(() => undefined);
  }

  /** Giorni di inattività dopo i quali l'account si autodistrugge (0 = mai). Gli ospiti non hanno archivio. */
  async getDestructDays(): Promise<DestructDays> {
    if (!this.vault) return 0;
    const p = await this.vault.getPolicy();
    return (DESTRUCT_CHOICES as readonly number[]).includes(p.destructDays) ? (p.destructDays as DestructDays) : 0;
  }

  async setDestructDays(days: DestructDays): Promise<void> {
    if (!this.vault) throw new UserError('Un account ospite non ha dati salvati: vive solo finché la scheda è aperta.');
    if (!(DESTRUCT_CHOICES as readonly number[]).includes(days)) throw new UserError('Valore non ammesso.');
    await this.vault.setPolicy({ destructDays: days, lastActiveAt: this.now() });
  }

  async changePassword(oldPassword: string, newPassword: string, onProgress?: (fraction: number) => void): Promise<void> {
    if (!this.vault || !this.username) throw new UserError('Un account ospite non ha password.');
    const problems = credentialProblems(this.username, newPassword);
    const passwordOnly = problems.filter((p) => !p.startsWith('Il nome utente'));
    if (passwordOnly.length > 0) throw new UserError(passwordOnly[0]!);
    await this.vault.changePassword(oldPassword, newPassword, {
      ...(this.options.argon2 ? { argon2: this.options.argon2 } : {}),
      ...(onProgress ? { onProgress } : {}),
    });
  }

  /** Controlla la password prima di un'azione distruttiva. */
  async verifyPassword(password: string): Promise<boolean> {
    return this.vault ? this.vault.verifyPassword(password) : true;
  }

  /** Cancella l'account da questo dispositivo: chiavi, contatti, messaggi. Irreversibile. */
  async deleteAccount(password: string): Promise<void> {
    if (!this.vault || !this.username) {
      await this.close();
      return;
    }
    if (!(await this.vault.verifyPassword(password))) throw new VaultAuthError();
    const username = this.username;
    await this.close({ keepData: true });
    await Vault.destroy(username);
  }

  /** Ferma tutto, dimentica le chiavi. Per gli ospiti equivale a perdere ogni dato. */
  async close(options: { keepData?: boolean } = {}): Promise<void> {
    if (this.closed) return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.messenger.stop();
    if (this.vault && !options.keepData && !this.vault.isLocked) await this.vault.touch(this.now()).catch(() => undefined);
    this.closed = true;
    this.vault?.lock();
  }
}

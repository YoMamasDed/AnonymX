/** Piccole utilità per attese con scadenza e annullamento. */

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Una promessa respinta ma non ancora attesa non deve diventare un errore "non gestito".
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

export class TimeoutError extends Error {
  constructor(what: string) {
    super(`${what}: tempo scaduto`);
    this.name = 'TimeoutError';
  }
}

export class AbortedError extends Error {
  constructor() {
    super('annullato');
    this.name = 'AbortedError';
  }
}

/** Attende `p` al massimo `ms`; si interrompe subito se `signal` scatta. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const timer = setTimeout(() => {
      cleanup();
      reject(new TimeoutError(what));
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(new AbortedError());
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        cleanup();
        resolve(v);
      },
      (e: unknown) => {
        cleanup();
        reject(e);
      },
    );
  });
}

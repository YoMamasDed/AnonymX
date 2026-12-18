/** Mutex minimale basato su catena di promesse: le sezioni critiche girano una alla volta, in ordine. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    // Una sezione fallita non deve bloccare quelle successive.
    this.tail = result.catch(() => undefined);
    return result;
  }
}

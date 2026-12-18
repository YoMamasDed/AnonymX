/** Errore con un messaggio pensato per essere mostrato all'utente (in italiano, senza gergo tecnico). */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

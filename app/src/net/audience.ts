/**
 * Audience: l'origine del server di signaling a cui il client crede di parlare.
 * Entra nella firma di autenticazione (vedi signaling-server/src/protocol.ts):
 * una firma prodotta per un server non vale su un altro.
 *
 * DEVE restare identica alla `normalizeAudience` del server. I vettori di test
 * sono gli stessi (test/audience.test.ts ↔ signaling-server/test/protocol.test.ts).
 */
export function normalizeAudience(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.hostname === '') return null;
  const port = url.port === '' ? '' : `:${url.port}`;
  return `${url.protocol}//${url.hostname.toLowerCase()}${port}`;
}

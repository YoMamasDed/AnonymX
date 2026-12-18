/**
 * Content-Security-Policy dell'app.
 *
 * Perché è così stretta:
 *  - `script-src 'self'`: nessuno script in linea, niente eval. Un'eventuale iniezione di HTML non può eseguire codice.
 *  - `style-src 'self'`: gli stili del tema si applicano via CSSOM (`element.style.setProperty`), che la CSP non blocca.
 *  - `connect-src`: l'app parla solo con il proprio server e con il server di segnalazione scelto (wss://; ws:// solo in locale).
 *  - `img-src ... blob: data:`: le immagini dei contatti sono mostrate da URL `blob:` creati sul dispositivo.
 *
 * `frame-ancestors` (anti-clickjacking) non si può dichiarare in un <meta>: va inviata come intestazione HTTP dal server
 * che serve l'app (vedi deploy/Caddyfile).
 *
 * Il Worker dei plugin (`plugin-worker.js`) ha una CSP TUTTA SUA, da inviare come intestazione HTTP di quel solo file
 * (un Worker non eredita il <meta> della pagina): niente rete di nessun tipo (`connect-src 'none'`: anche per un errore,
 * da lì non può uscire alcuna richiesta) e `'wasm-unsafe-eval'` soltanto per poter compilare WebAssembly, non JavaScript.
 * La pagina principale, invece, NON ha `'wasm-unsafe-eval'`: non compila mai moduli.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self' wss: ws://localhost:* ws://127.0.0.1:*",
  "media-src 'self' blob:",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** File del Worker dei plugin, alla radice dell'app. */
export const PLUGIN_WORKER_FILE = 'plugin-worker.js';

export const PLUGIN_WORKER_CSP = [
  "default-src 'none'",
  "script-src 'wasm-unsafe-eval'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * File della sandbox terminale isolata: servito in <iframe sandbox="allow-scripts">
 * (origin opaco `null`, senza allow-same-origin) e con CSP HTTP dedicata senza rete,
 * senza DOM esterno, senza worker e senza immagini/media.
 */
export const TERMINAL_SANDBOX_FILE = 'terminal-sandbox.html';

export const TERMINAL_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval'",
  "connect-src 'none'",
  "img-src 'none'",
  "media-src 'none'",
  "font-src 'none'",
  "style-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

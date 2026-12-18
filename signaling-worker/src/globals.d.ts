// `logger.ts` (condiviso con il server Node) usa `process.stderr.write` solo come
// sink predefinito; qui passiamo sempre un sink esplicito. Nel runtime dei Worker
// `process` esiste con nodejs_compat, ma qui non includiamo i tipi Node: basta la
// dichiarazione minima per far passare il controllo dei tipi sul file condiviso.
declare const process: { stderr: { write(chunk: string): unknown } };

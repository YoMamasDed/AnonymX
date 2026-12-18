// Caricatore dell'app Rust/WASM.
//
// È un modulo ES esterno (servito da questa stessa origine) invece dello
// script inline che Trunk inietterebbe di default: la CSP dell'app vieta
// qualunque script inline e consente solo 'self' + 'wasm-unsafe-eval'.
//
// I nomi dei file non hanno hash (filehash = false in Trunk.toml), così questo
// file resta fisso e non va rigenerato a ogni build.

import init from '/anonymx-app.js';

try {
  await init({ module_or_path: '/anonymx-app_bg.wasm' });
} catch (err) {
  const root = document.getElementById('app');
  if (root) {
    root.textContent = 'Impossibile avviare AnonymX (WebAssembly): ' + (err && err.message ? err.message : err);
  }
  throw err;
}

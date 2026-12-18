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

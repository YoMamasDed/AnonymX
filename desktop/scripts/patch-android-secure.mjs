import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2] || 'src-tauri/gen/android';
const javaRoot = path.join(root, 'app', 'src', 'main', 'java');

function findActivity(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findActivity(full);
      if (nested) return nested;
    } else if (entry.name === 'MainActivity.kt' || entry.name === 'MainActivity.java') {
      return full;
    }
  }
  return null;
}

const file = findActivity(javaRoot);
if (!file) {
  console.error('MainActivity.kt non trovato sotto ' + javaRoot + ': esegui prima "tauri android init".');
  process.exit(1);
}

let src = fs.readFileSync(file, 'utf8');
if (src.includes('FLAG_SECURE')) {
  console.log('Blocco screenshot Android già attivo in ' + file);
  process.exit(0);
}

const kotlin = file.endsWith('.kt');
const flagLine = 'window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)' + (kotlin ? '' : ';');

if (kotlin) {
  if (!/^import android\.view\.WindowManager$/m.test(src)) {
    if (/^import android\.os\.Bundle$/m.test(src)) {
      src = src.replace(/^import android\.os\.Bundle$/m, 'import android.os.Bundle\nimport android.view.WindowManager');
    } else {
      src = src.replace(/^(package [^\n]+\n)/m, '$1\nimport android.view.WindowManager\n');
    }
  }
} else {
  if (!/^import android\.view\.WindowManager;$/m.test(src)) {
    if (/^import android\.os\.Bundle;$/m.test(src)) {
      src = src.replace(/^import android\.os\.Bundle;$/m, 'import android.os.Bundle;\nimport android.view.WindowManager;');
    } else {
      src = src.replace(/^(package [^\n]+\n)/m, '$1\nimport android.view.WindowManager;\n');
    }
  }
}

const onCreate = kotlin
  ? /override\s+fun\s+onCreate\s*\([^)]*\)\s*\{/
  : /(?:protected\s+)?void\s+onCreate\s*\([^)]*\)\s*\{/;

const match = onCreate.exec(src);
if (match) {
  const at = match.index + match[0].length;
  src = src.slice(0, at) + '\n    ' + flagLine + src.slice(at);
} else {
  const close = src.lastIndexOf('}');
  if (close < 0) {
    console.error('Fine della classe MainActivity non trovata in ' + file);
    process.exit(1);
  }
  const extra = kotlin
    ? `\n\n  override fun onCreate(savedInstanceState: Bundle?) {\n    ${flagLine}\n    super.onCreate(savedInstanceState)\n  }\n`
    : `\n\n  @Override\n  protected void onCreate(Bundle savedInstanceState) {\n    ${flagLine}\n    super.onCreate(savedInstanceState);\n  }\n`;
  src = src.slice(0, close) + extra + src.slice(close);
}

fs.writeFileSync(file, src);
console.log('Blocco screenshot Android (FLAG_SECURE) aggiunto a ' + file);

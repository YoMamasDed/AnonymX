import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

import { FENCE_LANG_CHOICES, LANG_SPECS } from '../src/ui/code-languages';
import { closedSandboxLang, isRunnableLanguage, isShellLanguage } from '../src/ui/sandbox';
import { hasLang, langIds, normalizeId, runLang } from '../src/sandbox-langs/index.js';

const require = createRequire(import.meta.url);
const CORE = ['js', 'ts', 'py', 'json', 'cpp', 'bash'];

function loadFengari(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.fengari) return;
  const source = readFileSync(
    path.join(path.dirname(require.resolve('fengari-web/package.json')), 'dist', 'fengari-web.js'),
    'utf8',
  );
  const mini: Record<string, unknown> = {};
  const miniContext = vm.createContext(mini);
  mini.window = mini;
  mini.self = mini;
  mini.console = console;
  vm.runInContext(source, miniContext, { filename: 'fengari-web.js' });
  g.fengari = mini.fengari;
}

async function runSample(lang: string, code: string, stdin = '') {
  const lines: string[] = [];
  const res = await runLang(lang, code, {
    push: (_level: string, text: string) => lines.push(String(text)),
    input: async () => stdin,
    stdin,
  });
  return { res, out: lines.join('\n') };
}

describe('sandbox multilingua (bundle sandbox-langs)', () => {
  beforeAll(() => {
    loadFengari();
  });

  it('copre tutte le lingue condivisibili tranne text', () => {
    const extra = new Set(langIds());
    expect(extra.size).toBe(24);
    for (const lang of FENCE_LANG_CHOICES) {
      const id = normalizeId(lang);
      if (lang === 'text') {
        expect(extra.has(id)).toBe(false);
        expect(closedSandboxLang(lang)).toBeNull();
        expect(isRunnableLanguage(lang)).toBe(false);
        continue;
      }
      expect(extra.has(id) || CORE.includes(id), lang).toBe(true);
      expect(hasLang(lang) || closedSandboxLang(lang) !== null || isShellLanguage(lang), lang).toBe(true);
      expect(isRunnableLanguage(lang), lang).toBe(true);
    }
    for (const core of CORE) expect(hasLang(core), core).toBe(false);
    expect(normalizeId('Python')).toBe('py');
    expect(normalizeId('RS')).toBe('rust');
    expect(normalizeId('golang')).toBe('go');
    expect(normalizeId('C#')).toBe('csharp');
    expect(normalizeId('md')).toBe('markdown');
    expect(normalizeId('yml')).toBe('yaml');
    expect(normalizeId('htm')).toBe('html');
  });

  it('rifiuta text e lingue sconosciute', async () => {
    const text = await runLang('text', 'ciao', {});
    expect(text.ok).toBe(false);
    expect(text.error).toContain('non supportato');
    const unknown = await runLang('cobol', 'DISPLAY "x".', {});
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain('non supportato');
  });

  it('esegue i sample ufficiali di tutte le 24 lingue extra', async () => {
    const specs = LANG_SPECS.filter((s) => hasLang(s.id));
    expect(specs).toHaveLength(24);
    for (const spec of specs) {
      const { res, out } = await runSample(spec.id, spec.sample);
      expect(res.ok, `${spec.id}: ${res.error ?? ''}\n${out}`).toBe(true);
      expect(res.phase, spec.id).toBe('run');
      expect(res.error, spec.id).toBeNull();
    }
  });

  it('Rust: esegue, accetta alias rs e riporta errori di compilazione', async () => {
    const ok = await runSample(
      'rs',
      'fn main() {\n    let numeri = vec![1, 2, 3, 4];\n    let somma: i32 = numeri.iter().sum();\n    println!("somma={}", somma);\n}',
    );
    expect(ok.res.ok).toBe(true);
    expect(ok.out).toContain('somma=10');
    const bad = await runSample('rust', 'fn main( { println!("x"); }');
    expect(bad.res.ok).toBe(false);
    expect(bad.res.phase).toBe('compile');
    expect(bad.res.error).toBeTruthy();
  });

  it('Rust: legge stdin con std::io::stdin (read_line, read_to_string, lock, lines) e scrive su stdout/stderr', async () => {
    const prog = await runSample(
      'rust',
      [
        'use std::io;',
        'fn main() {',
        '    loop {',
        '        let mut input = String::new();',
        '        io::stdin().read_line(&mut input).expect("leggi");',
        '        let password1 = input.trim();',
        '        if password1.len() < 8 { println!("corta"); continue; }',
        '        let mut input2 = String::new();',
        '        std::io::stdin().read_line(&mut input2).unwrap();',
        '        if password1 == input2.trim() { println!("ok {}", password1); break; }',
        '        println!("diverse");',
        '    }',
        '    let mut resto = String::new();',
        '    io::stdin().read_to_string(&mut resto).unwrap();',
        '    io::stdout().write_all(resto.as_bytes()).unwrap();',
        '    io::stdout().flush().unwrap();',
        '    io::stderr().write_all(b"avviso\\n").unwrap();',
        '}',
      ].join('\n'),
      'breve\npasswordlunga\nsbagliata\npasswordlunga\npasswordlunga\nresto uno\nresto due\n',
    );
    expect(prog.res.ok, prog.res.error ?? '').toBe(true);
    expect(prog.out).toContain('corta');
    expect(prog.out).toContain('diverse');
    expect(prog.out).toContain('ok passwordlunga');
    expect(prog.out).toContain('resto uno\nresto due');
    expect(prog.out).toContain('avviso');

    const righe = await runSample(
      'rust',
      'use std::io::BufRead;\nfn main() { for riga in io::stdin().lock().lines() { println!("riga={}", riga.unwrap()); } }',
      'una\ndue\n',
    );
    expect(righe.res.ok, righe.res.error ?? '').toBe(true);
    expect(righe.out).toContain('riga=una');
    expect(righe.out).toContain('riga=due');

    const senzaInput = await runSample('rust', 'fn main() { let mut s = String::new(); std::io::stdin().read_line(&mut s).unwrap(); println!("{}", s); }');
    expect(senzaInput.res.ok).toBe(false);
    expect(senzaInput.res.error).toContain('Input esaurito');

    const mappa = await runSample('rust', 'fn main() { let mut m = std::collections::HashMap::new(); m.insert("a", 1); println!("{}", m.contains_key("a")); }');
    expect(mappa.res.ok, mappa.res.error ?? '').toBe(true);
    expect(mappa.out).toContain('true');
  });

  it('Lua, Haskell, Ruby, YAML, SQL e Markdown funzionano con input e output', async () => {
    const lua = await runSample('lua', 'local somma = 0\nfor i = 1, 5 do somma = somma + i end\nprint("somma=" .. somma)');
    expect(lua.res.ok, lua.res.error ?? '').toBe(true);
    expect(lua.out).toContain('somma=15');

    const luaBad = await runSample('lua', 'local x = = 1');
    expect(luaBad.res.ok).toBe(false);
    expect(luaBad.res.phase).toBe('compile');

    const haskell = await runSample(
      'haskell',
      'main :: IO ()\nmain = putStrLn ("doppio=" ++ show (map (\\x -> x * 2) [1, 2, 3]))',
    );
    expect(haskell.res.ok, haskell.res.error ?? '').toBe(true);
    expect(haskell.out).toContain('doppio=[2, 4, 6]');

    const haskellBad = await runSample('haskell', 'x = 1');
    expect(haskellBad.res.ok).toBe(false);
    expect(haskellBad.res.error).toContain('main');

    const ruby = await runSample('ruby', 'nome = gets.chomp\nputs "Ciao, #{nome}!"', 'Marco\n');
    expect(ruby.res.ok, ruby.res.error ?? '').toBe(true);
    expect(ruby.out).toContain('Ciao, Marco!');

    const rubyBad = await runSample('ruby', 'def rotto(\n');
    expect(rubyBad.res.ok).toBe(false);

    const yaml = await runSample('yaml', 'nome: AnonymX\nvalori:\n  - 1\n  - 2\n');
    expect(yaml.res.ok, yaml.res.error ?? '').toBe(true);
    expect(yaml.out).toContain('"nome": "AnonymX"');
    const yamlBad = await runSample('yaml', 'nome: [1, 2\n');
    expect(yamlBad.res.ok).toBe(false);

    const toml = await runSample('toml', '[pacchetto]\nnome = "AnonymX"\n');
    expect(toml.res.ok, toml.res.error ?? '').toBe(true);
    expect(toml.out).toContain('"nome": "AnonymX"');

    const sql = await runSample(
      'sql',
      "CREATE TABLE utenti (id INT, nome TEXT);\nINSERT INTO utenti VALUES (1, 'Ada');\nSELECT nome FROM utenti WHERE id = 1;",
    );
    expect(sql.res.ok, sql.res.error ?? '').toBe(true);
    expect(sql.out).toContain('Ada');

    const md = await runSample('markdown', '# Titolo\n\nTesto con **grassetto**.');
    expect(md.res.ok, md.res.error ?? '').toBe(true);
    expect(md.out).toContain('<h1>Titolo</h1>');
    expect(md.out).toContain('<strong>grassetto</strong>');
  });
});

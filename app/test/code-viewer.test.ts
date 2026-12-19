import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { highlightCode } from '../src/ui/code-highlight';
import { fileNameFor, languageForFile, sanitizeCodeFileName } from '../src/ui/code-languages';
import { fileActionKind, filePreviewKind } from '../src/ui/file-kind';
import { ZipError, buildFileTree, decodeText, isBinaryFileName, looksBinary, readZip } from '../src/ui/zip';

function makeZip(files: Array<{ name: string; content?: string; deflate?: boolean }>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const raw = enc.encode(f.content ?? '');
    const comp = f.deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const method = f.deflate ? 8 : 0;
    const local = new Uint8Array(30 + name.length + comp.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(comp, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const l of locals) {
    out.set(l, at);
    at += l.length;
  }
  for (const c of centrals) {
    out.set(c, at);
    at += c.length;
  }
  out.set(eocd, at);
  return out;
}

describe('linguaggi del visualizzatore codice', () => {
  it('riconosce i file di codice dall’estensione', () => {
    expect(languageForFile('src/main.rs')?.id).toBe('rust');
    expect(languageForFile('main.py')?.id).toBe('python');
    expect(languageForFile('interfaccia.cpp')?.id).toBe('cpp');
    expect(languageForFile('Main.java')?.id).toBe('java');
    expect(languageForFile('index.tsx')?.id).toBe('ts');
    expect(languageForFile('README.md')?.id).toBe('markdown');
    expect(languageForFile('a/b/Makefile')).toBeNull();
    expect(languageForFile('.env')).toBeNull();
    expect(languageForFile('relazione.pdf')).toBeNull();
  });

  it('propone un nome di file coerente con il linguaggio e lo ripulisce', () => {
    expect(fileNameFor('rust')).toBe('main.rs');
    expect(fileNameFor('bash')).toBe('script.sh');
    expect(fileNameFor('java')).toBe('Main.java');
    expect(sanitizeCodeFileName('', 'python')).toBe('main.py');
    expect(sanitizeCodeFileName('  ../brutto:nome ', 'python')).toBe('brutto nome.py');
    expect(sanitizeCodeFileName('senza_estensione', 'rust')).toBe('senza_estensione.rs');
    expect(sanitizeCodeFileName('gia.py', 'rust')).toBe('gia.py');
  });

  it('evidenzia parole chiave, tipi, stringhe, commenti e numeri in Rust', () => {
    const code = '// nota\nfn main() {\n    let x: i32 = 42;\n    println!("ciao");\n}';
    const tokens = highlightCode(code, 'rust');
    const kindOf = (text: string) => tokens.filter((t) => t.text === text).map((t) => t.kind);
    expect(kindOf('fn')).toEqual(['kw']);
    expect(kindOf('let')).toEqual(['kw']);
    expect(kindOf('i32')).toEqual(['type']);
    expect(kindOf('42')).toEqual(['num']);
    expect(kindOf('main')).toEqual(['fn']);
    expect(kindOf('"ciao"')).toEqual(['str']);
    expect(kindOf('// nota')).toEqual(['com']);
    expect(tokens.map((t) => t.text).join('')).toBe(code);
  });

  it('evidenzia Python, C, SQL, HTML e Markdown', () => {
    const py = highlightCode('def saluta():\n    """doc\n    lungo"""\n    # nota\n    return 3.14', 'python');
    expect(py.find((t) => t.text === 'def')?.kind).toBe('kw');
    expect(py.find((t) => t.text === 'saluta')?.kind).toBe('fn');
    expect(py.find((t) => t.text.startsWith('"""doc'))?.kind).toBe('str');
    expect(py.find((t) => t.text === '# nota')?.kind).toBe('com');
    expect(py.find((t) => t.text === '3.14')?.kind).toBe('num');

    const c = highlightCode('#include <stdio.h>\nint main(void) { return 0; }', 'c');
    expect(c.find((t) => t.text === '#include')?.kind).toBe('meta');
    expect(c.find((t) => t.text === 'int')?.kind).toBe('type');
    expect(c.find((t) => t.text === 'return')?.kind).toBe('kw');

    const sql = highlightCode('SELECT nome FROM utenti -- tutti', 'sql');
    expect(sql.find((t) => t.text === 'SELECT')?.kind).toBe('kw');
    expect(sql.find((t) => t.text === 'FROM')?.kind).toBe('kw');
    expect(sql.find((t) => t.text === '-- tutti')?.kind).toBe('com');

    const html = highlightCode('<div class="box">ciao</div>', 'html');
    expect(html.find((t) => t.text === '<div')?.kind).toBe('kw');
    expect(html.find((t) => t.text === 'class')?.kind).toBe('type');
    expect(html.find((t) => t.text === '"box"')?.kind).toBe('str');

    const md = highlightCode('# Titolo\n\n**forte** e `codice`', 'markdown');
    expect(md.find((t) => t.text === '# Titolo')?.kind).toBe('kw');
    expect(md.find((t) => t.text === '**forte**')?.kind).toBe('type');
    expect(md.find((t) => t.text === '`codice`')?.kind).toBe('str');
  });

  it('lascia il testo semplice senza token colorati', () => {
    const tokens = highlightCode('solo testo', 'text');
    expect(tokens).toEqual([{ kind: 'plain', text: 'solo testo' }]);
    const unknown = highlightCode('ciao', 'linguaggio-inventato');
    expect(unknown.every((t) => t.kind === 'plain')).toBe(true);
  });
});

describe('archivi ZIP nel visualizzatore', () => {
  it('legge file compressi e non compressi e ignora cartelle e residui di macOS', async () => {
    const zip = makeZip([
      { name: 'progetto/' },
      { name: 'progetto/README.md', content: '# Progetto\n', deflate: true },
      { name: 'progetto/src/main.rs', content: 'fn main() {}\n', deflate: true },
      { name: 'progetto/dati.txt', content: 'contenuto semplice' },
      { name: '__MACOSX/progetto/._README.md', content: 'spazzatura' },
      { name: 'progetto/.DS_Store', content: 'spazzatura' },
    ]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.path)).toEqual(['progetto/README.md', 'progetto/src/main.rs', 'progetto/dati.txt']);
    const readme = entries[0]!;
    expect(readme.compressed).toBe(true);
    expect(decodeText(await readme.read())).toBe('# Progetto\n');
    expect(new TextDecoder().decode(await entries[1]!.read())).toBe('fn main() {}\n');
    expect(new TextDecoder().decode(await entries[2]!.read())).toBe('contenuto semplice');
  });

  it('rifiuta archivi non validi o con percorsi che escono dalla cartella', () => {
    expect(() => readZip(new Uint8Array(8))).toThrow(ZipError);
    expect(() => readZip(new Uint8Array(64))).toThrow(ZipError);
    const evil = makeZip([{ name: '../../fuori.txt', content: 'x' }]);
    expect(() => readZip(evil)).toThrow(ZipError);
  });

  it('costruisce l’albero dei file con cartelle prima dei file', () => {
    const tree = buildFileTree(['README.md', 'src/main.rs', 'src/util/mod.rs', 'docs/guida.md']);
    expect(tree.map((n) => `${n.dir ? 'd' : 'f'}:${n.name}`)).toEqual(['d:docs', 'd:src', 'f:README.md']);
    const src = tree.find((n) => n.name === 'src')!;
    expect(src.children.map((n) => n.name)).toEqual(['util', 'main.rs']);
    expect(src.children[1]!.path).toBe('src/main.rs');
  });

  it('riconosce file binari e testo', () => {
    expect(isBinaryFileName('logo.png')).toBe(true);
    expect(isBinaryFileName('main.rs')).toBe(false);
    expect(looksBinary(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]))).toBe(true);
    expect(looksBinary(new TextEncoder().encode('fn main() {}'))).toBe(false);
  });
});

describe('tipo dei file allegati', () => {
  it('distingue codice, archivio, immagine, video e file generici', () => {
    expect(fileActionKind('main.rs', 'text/plain')).toBe('code');
    expect(fileActionKind('index.js', 'text/javascript')).toBe('code');
    expect(fileActionKind('progetto.zip', 'application/zip')).toBe('zip');
    expect(fileActionKind('foto.gif', 'image/gif')).toBe('image');
    expect(fileActionKind('clip.webm', 'video/webm')).toBe('video');
    expect(fileActionKind('senza-estensione', 'video/mp4')).toBe('video');
    expect(fileActionKind('relazione.pdf', 'application/pdf')).toBe('none');
    expect(fileActionKind('setup.exe', 'application/octet-stream')).toBe('none');
    expect(filePreviewKind('pagina.html', 'text/html')).toBeNull();
  });
});

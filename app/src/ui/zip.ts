export const ZIP_LIMITS = {
  maxEntries: 500,
  maxTotalBytes: 24 * 1024 * 1024,
  maxEntryBytes: 2 * 1024 * 1024,
  maxArchiveBytes: 40 * 1024 * 1024,
} as const;

export interface ZipEntry {
  path: string;
  size: number;
  compressedSize: number;
  compressed: boolean;
  read: () => Promise<Uint8Array>;
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

export function isZipFile(name: string, mime = ''): boolean {
  if (/\.zip$/i.test(name.trim())) return true;
  const m = (mime.split(';')[0] ?? '').trim().toLowerCase();
  return m === 'application/zip' || m === 'application/x-zip-compressed' || m === 'application/x-zip';
}

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif', 'tif', 'tiff', 'psd', 'heic',
  'mp3', 'ogg', 'wav', 'flac', 'm4a', 'aac', 'opus', 'mid',
  'mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v', 'ogv',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'tar', 'jar', 'war', 'apk', 'ipa', 'dmg', 'iso', 'deb', 'rpm', 'aab',
  'exe', 'dll', 'so', 'dylib', 'o', 'obj', 'lib', 'a', 'class', 'pyc', 'pyo', 'wasm', 'bin', 'dat', 'db', 'sqlite', 'sqlite3',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'ttf', 'otf', 'woff', 'woff2', 'eot', 'swf', 'lockb', 'node', 'pak', 'msi', 'pdb',
]);

export function isBinaryFileName(name: string): boolean {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name.trim());
  return m !== null && BINARY_EXT.has(m[1]!.toLowerCase());
}

export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  let control = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i]!;
    if (b === 0) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) control++;
  }
  return n > 0 && control / n > 0.05;
}

export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
}

function cleanPath(raw: string): string | null {
  const p = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = p.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.length === 0) return null;
  if (parts.some((s) => s === '..' || /^[A-Za-z]:$/.test(s))) return null;
  return parts.join('/');
}

async function inflateRaw(data: Uint8Array, expected: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ZipError('Formato compresso non supportato da questo browser.');
  const stream = new Blob([data as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buf = await new Response(stream).arrayBuffer();
  if (buf.byteLength > ZIP_LIMITS.maxEntryBytes) throw new ZipError('File troppo grande per l’anteprima.');
  if (expected >= 0 && buf.byteLength !== expected) throw new ZipError('Archivio danneggiato.');
  return new Uint8Array(buf);
}

export function readZip(bytes: Uint8Array): ZipEntry[] {
  if (bytes.length > ZIP_LIMITS.maxArchiveBytes) throw new ZipError('Archivio troppo grande per l’anteprima (massimo 40 MB).');
  if (bytes.length < 22) throw new ZipError('Archivio non valido.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.length;

  let eocd = -1;
  const min = Math.max(0, len - 22 - 0xffff);
  for (let i = len - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('Archivio non valido o danneggiato.');

  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('Archivio ZIP64 non supportato.');
  if (cdOffset + cdSize > len) throw new ZipError('Archivio non valido o danneggiato.');

  const entries: ZipEntry[] = [];
  let total = 0;
  let at = cdOffset;
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < count; i++) {
    if (at + 46 > len || view.getUint32(at, true) !== 0x02014b50) throw new ZipError('Archivio non valido o danneggiato.');
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    if (at + 46 + nameLen > len) throw new ZipError('Archivio non valido o danneggiato.');
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || name.endsWith('\\')) continue;
    if ((flags & 1) !== 0) continue;
    const path = cleanPath(name);
    if (!path) continue;
    if (path.startsWith('__MACOSX/') || path.split('/').pop() === '.DS_Store') continue;
    if (method !== 0 && method !== 8) continue;
    if (entries.length >= ZIP_LIMITS.maxEntries) throw new ZipError(`Troppi file nell’archivio (massimo ${ZIP_LIMITS.maxEntries}).`);
    total += size;
    if (total > ZIP_LIMITS.maxTotalBytes) throw new ZipError('Archivio troppo grande da sfogliare (contenuto oltre 24 MB).');

    entries.push({
      path,
      size,
      compressedSize,
      compressed: method === 8,
      read: async () => {
        if (size > ZIP_LIMITS.maxEntryBytes) throw new ZipError('File troppo grande per l’anteprima.');
        if (localOffset + 30 > len || view.getUint32(localOffset, true) !== 0x04034b50) throw new ZipError('Archivio non valido o danneggiato.');
        const lName = view.getUint16(localOffset + 26, true);
        const lExtra = view.getUint16(localOffset + 28, true);
        const start = localOffset + 30 + lName + lExtra;
        const end = start + compressedSize;
        if (end > len) throw new ZipError('Archivio non valido o danneggiato.');
        const data = bytes.subarray(start, end);
        if (method === 0) {
          if (size > ZIP_LIMITS.maxEntryBytes) throw new ZipError('File troppo grande per l’anteprima.');
          return data.slice();
        }
        return inflateRaw(data, size);
      },
    });
  }
  if (entries.length === 0) throw new ZipError('L’archivio non contiene file leggibili.');
  return entries;
}

export interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  children: TreeNode[];
}

export function buildFileTree(paths: readonly string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] };
  const dirs = new Map<string, TreeNode>([['', root]]);
  const ensureDir = (path: string): TreeNode => {
    const found = dirs.get(path);
    if (found) return found;
    const idx = path.lastIndexOf('/');
    const parent = ensureDir(idx === -1 ? '' : path.slice(0, idx));
    const node: TreeNode = { name: idx === -1 ? path : path.slice(idx + 1), path, dir: true, children: [] };
    parent.children.push(node);
    dirs.set(path, node);
    return node;
  };
  for (const p of paths) {
    const idx = p.lastIndexOf('/');
    const parent = ensureDir(idx === -1 ? '' : p.slice(0, idx));
    parent.children.push({ name: idx === -1 ? p : p.slice(idx + 1), path: p, dir: false, children: [] });
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    for (const n of nodes) if (n.dir) sort(n.children);
  };
  sort(root.children);
  return root.children;
}

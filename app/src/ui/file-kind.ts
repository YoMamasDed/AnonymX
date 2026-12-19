import { languageForFile } from './code-languages';
import { isZipFile } from './zip';

export type FilePreviewKind = 'image' | 'video';

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp']);
const VIDEO_EXT = new Set(['mp4', 'm4v', 'webm', 'ogv']);
const IMAGE_MIME = /^image\/(jpeg|png|webp|gif|avif|bmp)$/;
const VIDEO_MIME = /^video\/(mp4|webm|ogg)$/;

function baseMime(mime: string): string {
  return (mime.split(';')[0] ?? '').trim().toLowerCase();
}

function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim());
  return m?.[1]?.toLowerCase() ?? '';
}

export function filePreviewKind(name: string, mime: string): FilePreviewKind | null {
  const ext = extOf(name);
  const m = baseMime(mime);
  if (IMAGE_EXT.has(ext) || IMAGE_MIME.test(m)) return 'image';
  if (VIDEO_EXT.has(ext) || VIDEO_MIME.test(m)) return 'video';
  return null;
}

export type FileActionKind = 'code' | 'zip' | 'image' | 'video' | 'none';

export function fileActionKind(name: string, mime: string): FileActionKind {
  if (isZipFile(name, mime)) return 'zip';
  if (languageForFile(name)) return 'code';
  const preview = filePreviewKind(name, mime);
  return preview ?? 'none';
}

import { isIP } from 'node:net';

export function networkOrigin(address: string): string {
 const base = address.split('%')[0]!.trim().toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(base);
  if (mapped !== null) return mapped[1]!;
  if (isIP(base) !== 6) return base;

  const [headRaw, tailRaw] = base.split('::') as [string, string | undefined];
  const toGroups = (part: string): string[] => (part === '' ? [] : part.split(':'));
  let groups: string[];
  if (tailRaw === undefined) {
    groups = toGroups(headRaw);
  } else {
    const left = toGroups(headRaw);
    const right = toGroups(tailRaw);
    groups = [...left, ...new Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  }
  return `${groups
    .slice(0, 4)
    .map((g) => (Number.parseInt(g, 16) || 0).toString(16))
    .join(':')}::/64`;
}

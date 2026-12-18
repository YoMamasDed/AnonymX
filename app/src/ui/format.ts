/** Formattazione di date, orari e identificativi per l'interfaccia. */

let activeLocale = 'it-IT';
let timeFmt = new Intl.DateTimeFormat(activeLocale, { hour: '2-digit', minute: '2-digit' });
let dateFmt = new Intl.DateTimeFormat(activeLocale, { day: 'numeric', month: 'short' });
let dateYearFmt = new Intl.DateTimeFormat(activeLocale, { day: 'numeric', month: 'short', year: 'numeric' });
let weekdayFmt = new Intl.DateTimeFormat(activeLocale, { weekday: 'long' });

export function setFormatLocale(code: string | null): void {
  const next = code || 'it-IT';
  if (next === activeLocale) return;
  try {
    timeFmt = new Intl.DateTimeFormat(next, { hour: '2-digit', minute: '2-digit' });
    dateFmt = new Intl.DateTimeFormat(next, { day: 'numeric', month: 'short' });
    dateYearFmt = new Intl.DateTimeFormat(next, { day: 'numeric', month: 'short', year: 'numeric' });
    weekdayFmt = new Intl.DateTimeFormat(next, { weekday: 'long' });
    activeLocale = next;
  } catch {
    // Fallback silenzioso se il tag lingua non è riconosciuto da Intl
  }
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

const DAY = 86_400_000;

export function formatTime(ts: number): string {
  return timeFmt.format(ts);
}

/** Etichetta del separatore di giorno nella chat. */
export function dayLabel(ts: number, now = Date.now()): string {
  const diff = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (diff <= 0) return 'Oggi';
  if (diff === 1) return 'Ieri';
  if (diff < 7) return weekdayFmt.format(ts).replace(/^./, (c) => c.toUpperCase());
  return new Date(ts).getFullYear() === new Date(now).getFullYear() ? dateFmt.format(ts) : dateYearFmt.format(ts);
}

/** Etichetta breve per l'elenco delle chat. */
export function listTime(ts: number, now = Date.now()): string {
  const diff = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (diff <= 0) return formatTime(ts);
  if (diff === 1) return 'Ieri';
  if (diff < 7) return weekdayFmt.format(ts).slice(0, 3);
  return dateFmt.format(ts);
}

export function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

/** "Tra 3 giorni", "2 ore fa": per scadenze e attese. */
export function relative(ts: number, now = Date.now()): string {
  const s = Math.round((ts - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 10) return 'adesso';
  const unit = abs < 60 ? ['secondo', 'secondi', 1] : abs < 3600 ? ['minuto', 'minuti', 60] : abs < 86400 ? ['ora', 'ore', 3600] : ['giorno', 'giorni', 86400];
  const n = Math.max(1, Math.round(abs / (unit[2] as number)));
  const text = `${n} ${n === 1 ? unit[0] : unit[1]}`;
  return s >= 0 ? `tra ${text}` : `${text} fa`;
}

/** Spezza una stringa in gruppi per leggerla/dettarla meglio. */
export function groups(text: string, size = 4, sep = ' '): string {
  return (text.match(new RegExp(`.{1,${size}}`, 'g')) ?? [text]).join(sep);
}

/** Una porzione breve e stabile del fingerprint, per distinguere due "Mario". */
export function shortFp(fingerprint: string): string {
  return fingerprint.slice(0, 6);
}

export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** "230 KB", "3,4 MB": dimensioni di allegati, in decimale come le mostrano i telefoni. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return `${Math.round(n)} B`;
  const kb = n / 1000;
  if (kb < 1000) return `${kb < 10 ? kb.toFixed(1).replace('.', ',') : Math.round(kb)} KB`;
  const mb = kb / 1000;
  return `${mb < 10 ? mb.toFixed(1).replace('.', ',') : Math.round(mb)} MB`;
}

/** "0:07", "12:03": durata di una nota vocale o di una chiamata. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

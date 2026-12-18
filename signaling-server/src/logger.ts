export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LEVEL_ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const IPV6 = /\b(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}\b/g;
const LONG_B64 = /\b[A-Za-z0-9+/_-]{24,}={0,2}\b/g;

export function redact(input: string): string {
  return input.replace(IPV4, '[ip]').replace(IPV6, '[ip]').replace(LONG_B64, '[opaque]');
}

export interface Logger {
  error(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  debug(msg: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  level?: LogLevel;
  sink?: (line: string) => void;
  timestamps?: boolean;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = options.level ?? 'info';
  const threshold = LEVEL_ORDER[level];
  const sink = options.sink ?? ((line: string) => process.stderr.write(line + '\n'));
  const timestamps = options.timestamps ?? true;

  function emit(lvl: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_ORDER[lvl] > threshold) return;

    let line = `${lvl.toUpperCase()} ${redact(msg)}`;
    if (fields !== undefined) {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(fields)) {
        parts.push(`${k}=${redact(formatValue(v))}`);
      }
      if (parts.length > 0) line += ' ' + parts.join(' ');
    }
    if (timestamps) line = `${new Date().toISOString()} ${line}`;

    sink(line);
  }

  return {
    error: (m, f) => emit('error', m, f),
    warn: (m, f) => emit('warn', m, f),
    info: (m, f) => emit('info', m, f),
    debug: (m, f) => emit('debug', m, f),
  };
}

function formatValue(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return String(v);
  if (v === undefined) return 'undefined';
  try {
    return JSON.stringify(v);
  } catch {
    return '[unserializable]';
  }
}

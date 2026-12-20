export interface LangIo {
  push?: (level: string, text: string) => void;
  input?: (kind: string, prompt: string) => Promise<string | null> | string | null;
  stdin?: string;
}

export interface LangResult {
  ok: boolean;
  result: string | null;
  error: string | null;
  phase: 'compile' | 'run';
}

export function getDialect(lang: string): unknown;
export function langIds(): string[];
export function hasLang(lang: string): boolean;
export function normalizeId(lang: string): string;
export function runLang(lang: string, code: string, io: LangIo): Promise<LangResult>;
export const run: typeof runLang;

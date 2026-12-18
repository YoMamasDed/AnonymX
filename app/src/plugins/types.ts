import { UserError } from '../domain/errors';

export type PluginKind = 'filter' | 'theme';
export type PluginHook = 'outgoing' | 'incoming';

export const PLUGIN_FORMAT = 'anonymx-plugin/1';
export const PLUGIN_HOOKS: readonly PluginHook[] = ['outgoing', 'incoming'];

export const PLUGIN_LIMITS = {
  fileChars: 400_000,
  wasmBytes: 256 * 1024,
  maxInstalled: 8,
  inputBytes: 8192,
  outputBytes: 32_768,
  memoryPages: 256,
  tableElements: 10_000,
  customBytes: 64 * 1024,
  descriptionChars: 200,
  runBudgetMs: 250,
  loadBudgetMs: 3000,
} as const;

export type PluginErrorCode =
  | 'invalid'
  | 'timeout'
  | 'trap'
  | 'bad-output'
  | 'too-long'
  | 'crashed'
  | 'unavailable';

export class PluginError extends UserError {
  constructor(
    readonly code: PluginErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PluginError';
  }
}

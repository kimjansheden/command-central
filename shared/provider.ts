import { extraNames } from './extraSources';
import type { Chat } from '../types';

export type Provider = Exclude<Chat['source'], 'claude-cli'>;

/** The provider behind a chat: both kinds of Claude chat share its label, filter, models, skills and usage report. */
export function chatProvider(source: Chat['source']): Provider {
  return source === 'claude-cli' ? 'claude' : source;
}

export const PROVIDER_NAMES: Record<Provider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
  ...extraNames,
};

/** The name a chat's rows, headings and texts use for its provider. */
export function providerName(source: Chat['source']): string {
  return PROVIDER_NAMES[chatProvider(source)];
}

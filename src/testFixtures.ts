import type { ChatKey, RawChat } from '../chat-core/shared/contracts.ts';
const first = 'codex:10000000-0000-4000-8000-000000000001' as ChatKey;
// All fixture fields are invented.
export function syntheticChat(): RawChat {
  return {
    key: first,
    source: 'codex',
    nativeId: first.slice(6),
    title: 'Synthetic work',
    cwd: null,
    createdAtMs: 10,
    touchedAtMs: 20,
    codexProjectId: null,
    codexProjectless: true,
    signals: {
      turnState: 'finished',
      transcriptMtimeMs: 20,
      needsAction: false,
      unread: false,
    },
  };
}

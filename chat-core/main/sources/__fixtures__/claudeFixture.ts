import * as fsp from 'node:fs/promises';
import path from 'node:path';

import { PRIVATE_MARKER } from './codexFixture';

/** Synthetic Claude Desktop stores for tests. */

export interface FixtureSession {
  readonly sessionId: string;
  readonly cliSessionId?: string;
  readonly cwd?: string;
  readonly originCwd?: string;
  readonly title?: string;
  readonly isArchived?: boolean;
  readonly createdAt?: number;
  readonly lastActivityAt?: number;
  readonly lastFocusedAt?: number;
  readonly postTurnSummary?: {
    readonly status_category?: string;
    readonly needs_action?: unknown;
  };
  readonly account?: string;
  readonly org?: string;
}

/** Writes `<root>/<account>/<org>/<sessionId>.json`, with private extras that must never surface. */
export async function writeClaudeSession(
  root: string,
  session: FixtureSession,
): Promise<string> {
  const { account = 'acct', org = 'org', ...fields } = session;
  const dir = path.join(root, account, org);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${session.sessionId}.json`);
  await fsp.writeFile(
    file,
    JSON.stringify({
      ...fields,
      privateConfig: { apiKey: PRIVATE_MARKER },
      wslConfig: { distro: PRIVATE_MARKER },
    }),
  );
  return file;
}

export function transcriptLines(
  ...entries: readonly Record<string, unknown>[]
): string {
  return entries
    .map((entry) => JSON.stringify(entry))
    .join('\n')
    .concat('\n');
}

export const assistantEndTurn = {
  type: 'assistant',
  message: {
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'done' }],
  },
};
export const assistantToolUse = {
  type: 'assistant',
  message: { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] },
};
export const userToolResult = {
  type: 'user',
  message: { content: [{ type: 'tool_result' }] },
};
/** Synthetic reset time, in epoch seconds as Claude Code records it. */
export const USAGE_LIMIT_RESETS_AT_S = 2_000_000_000;
export const assistantUsageLimit = {
  type: 'assistant',
  isApiErrorMessage: true,
  error: 'rate_limit',
  apiError: 'usage_limit_reached',
  quotaLimits: { status: 'rejected', resetsAt: USAGE_LIMIT_RESETS_AT_S },
  message: {
    model: '<synthetic>',
    stop_reason: 'stop_sequence',
    content: [{ type: 'text', text: 'Usage limit reached' }],
  },
};
export const systemHook = { type: 'system', subtype: 'stop_hook_summary' };
export const userInterrupt = {
  type: 'user',
  message: {
    content: [{ type: 'text', text: '[Request interrupted by user]' }],
  },
};

import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { isRecord } from '../conversation';

import type {
  CodexTurnReader,
  RecordedTurn,
  TurnState,
} from '../../../shared/contracts';

/**
 * Reads each thread's latest turn from Codex's history database
 * (`thread_history_1.sqlite`). Threads with paginated history record their
 * turns there rather than in the rollout file. Turn state uses the turn index;
 * structured question cards and replies use only the latest turn's item range.
 * A later turn or accepted regular user input retires earlier cards. Codex can
 * retain several user interactions inside one turn while the agent keeps working.
 */

const TURN_STATES: Readonly<Record<string, TurnState>> = {
  inProgress: 'running',
  completed: 'finished',
  interrupted: 'aborted',
  failed: 'aborted',
};

// Codex stores turn times in whole seconds.
const LATEST_TURN_SQL =
  'SELECT status, COALESCE(completed_at, started_at, 0) AS at FROM thread_turns ' +
  'WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1';

// Use the (thread_id, turn_id, rollout_ordinal) index, independently of item-id format.
const QUESTIONS_SQL =
  'SELECT item_json FROM thread_items WHERE thread_id = ? AND turn_id = ? AND (' +
  "(item_type = 'agentMessage' AND json_array_length(item_json, '$.questions') > 0) " +
  "OR item_type IN ('userMessage', 'steeringUserMessage')) ORDER BY rollout_ordinal";

const QuestionReplySchema = z.object({
  questionItemId: z.string(),
  question: z.string(),
  answer: z.string(),
});
const QuestionKeySchema = z.tuple([
  z.literal('request_user_input_async'),
  z.string(),
  z.number().int().nonnegative(),
]);

/** Returns card keys for a reply envelope, or undefined when regular text resumes the conversation. */
function answeredQuestions(
  item: Record<string, unknown>,
): string[] | undefined {
  const content =
    item['type'] === 'steeringUserMessage' ? item['input'] : item['content'];
  if (!Array.isArray(content)) return [];
  const text = (content as unknown[])
    .flatMap((block) =>
      isRecord(block) &&
      block['type'] === 'text' &&
      typeof block['text'] === 'string'
        ? [block['text']]
        : [],
    )
    .join('\n');
  const envelope =
    /^\s*<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>\s*$/.exec(
      text,
    );
  if (!envelope)
    return text.trim() && !text.includes('<send_user_message_question_reply>')
      ? undefined
      : [];
  const answered: string[] = [];
  try {
    const replies: unknown = JSON.parse(envelope[1] ?? '');
    for (const reply of (Array.isArray(replies)
      ? replies
      : [replies]) as unknown[]) {
      const parsed = QuestionReplySchema.safeParse(reply);
      if (!parsed.success) continue;
      const value: unknown = JSON.parse(parsed.data.questionItemId);
      const key = QuestionKeySchema.safeParse(value);
      if (key.success) answered.push(JSON.stringify(key.data.slice(1)));
    }
  } catch {
    // Malformed or quoted reply text is not evidence that a card was answered.
  }
  return answered;
}

/**
 * Tracks waiting cards in item order. Accepted regular user text resumes the
 * dialogue; it does not imply approval or a semantic answer to any older card.
 * Card replies resolve only their keys. Final prose and pending steering do not
 * retire cards, and questions asked after resumed dialogue become pending again.
 */
export function hasPendingQuestions(items: readonly unknown[]): boolean {
  const pending = new Set<string>();
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (
      item['type'] === 'userMessage' ||
      (item['type'] === 'steeringUserMessage' &&
        (item['status'] === 'accepted' || item['steerAcknowledged'] === true))
    ) {
      const replies = answeredQuestions(item);
      if (replies === undefined) pending.clear();
      for (const key of replies ?? []) pending.delete(key);
      continue;
    }
    if (
      item['type'] !== 'agentMessage' ||
      typeof item['id'] !== 'string' ||
      !Array.isArray(item['questions'])
    )
      continue;
    (item['questions'] as unknown[]).forEach((question, index) => {
      if (
        isRecord(question) &&
        typeof question['title'] === 'string' &&
        question['title'].trim()
      )
        pending.add(JSON.stringify([item['id'], index]));
    });
  }
  return pending.size > 0;
}

type QuestionCache = Map<string, { version: string; pending: boolean }>;

/** Caches only a boolean per thread and its indexed update ordinal, never message bodies. */
function pendingQuestions(
  db: DatabaseSync,
  threadId: string,
  cache: QuestionCache,
): boolean {
  const row = db
    .prepare(
      'SELECT max(updated_at_ordinal) AS version, (SELECT turn_id FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1) AS turn_id FROM thread_items WHERE thread_id = ?',
    )
    .get(threadId, threadId);
  const turnId = row?.['turn_id'];
  if (typeof turnId !== 'string') return false;
  const version = JSON.stringify([turnId, row?.['version']]);
  const cached = cache.get(threadId);
  if (cached?.version === version) return cached.pending;
  const rows = db.prepare(QUESTIONS_SQL).all(threadId, turnId);
  const pending = hasPendingQuestions(
    rows.map((row): unknown => JSON.parse(String(row['item_json']))),
  );
  cache.set(threadId, { version, pending });
  return pending;
}

/** The thread's latest recorded turn in an open history database, if any. */
export function latestTurn(
  db: DatabaseSync,
  threadId: string,
): RecordedTurn | undefined {
  const row = db.prepare(LATEST_TURN_SQL).get(threadId);
  const status = row?.['status'];
  const at = row?.['at'];
  return typeof status === 'string' && typeof at === 'number'
    ? { state: TURN_STATES[status] ?? 'unknown', atMs: at * 1000 }
    : undefined;
}

/**
 * Whether the history describes the thread's current state: the source
 * written last wins. Paginated threads stop writing their rollout after
 * creation, while threads that keep writing it reach the history only later,
 * so a rollout written after the latest recorded turn is the newer source.
 * Compare at the history's whole-second precision. Ties favor recorded state;
 * a rollout's subsecond mtime does not establish that it is newer.
 */
export function historyIsCurrent(
  recorded: RecordedTurn | undefined,
  rolloutMtimeMs: number | null,
): boolean {
  return (
    recorded !== undefined &&
    Math.floor(recorded.atMs / 1000) >= Math.floor((rolloutMtimeMs ?? 0) / 1000)
  );
}

function readLatestTurns(
  historyDbPath: string,
  threadIds: readonly string[],
  questions: QuestionCache,
): Map<string, RecordedTurn> {
  const turns = new Map<string, RecordedTurn>();
  // A Codex version without the history database simply has no recorded turns.
  if (threadIds.length === 0 || !existsSync(historyDbPath)) return turns;
  // Read-only: this is Codex's live database.
  const db = new DatabaseSync(historyDbPath, { readOnly: true });
  try {
    const hasItems =
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thread_items'",
        )
        .get() !== undefined;
    for (const threadId of threadIds) {
      const turn = latestTurn(db, threadId);
      if (turn !== undefined)
        turns.set(
          threadId,
          hasItems &&
            turn.state !== 'aborted' &&
            pendingQuestions(db, threadId, questions)
            ? { ...turn, needsAction: true }
            : turn,
        );
    }
  } finally {
    db.close();
  }
  return turns;
}

/**
 * Reads Codex's history in place, read-only. Each reader retains one boolean and
 * update signature per observed thread for its lifetime; turn changes invalidate
 * the signature even before any items arrive. Missing history returns no turns;
 * unreadable history rejects so the adapter can retain its rollout fallback.
 */
export function createCodexTurnReader(historyDbPath: string): CodexTurnReader {
  const questions: QuestionCache = new Map();
  return {
    latestTurns: (threadIds) =>
      new Promise((resolve, reject) => {
        try {
          resolve(readLatestTurns(historyDbPath, threadIds, questions));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }),
  };
}

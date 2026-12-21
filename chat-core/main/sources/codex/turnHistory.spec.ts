import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import {
  writeTurnHistory,
  writeHistoryItems,
} from '../__fixtures__/codexFixture';
import { makeTempDir, removeTempDirs } from '../__fixtures__/tempDir';
import {
  createCodexTurnReader,
  hasPendingQuestions,
  historyIsCurrent,
} from './turnHistory';

afterEach(removeTempDirs);

// Synthetic whole-second times, as Codex stores them.
const T = 1_000_000_000_000;

describe('history source selection', () => {
  it.each([
    [null, true],
    [T - 1, true],
    [T, true],
    [T + 500, true],
    [T + 999.9, true],
    [T + 1000, false],
    [T + 1500, false],
  ])(
    'compares a whole-second turn time with rollout mtime %s',
    (mtime, expected) => {
      expect(historyIsCurrent({ state: 'running', atMs: T }, mtime)).toBe(
        expected,
      );
    },
  );

  it('requires a recorded turn even when the rollout is absent', () => {
    expect(historyIsCurrent(undefined, null)).toBe(false);
  });
});

const question = {
  type: 'agentMessage',
  id: 'synthetic-question',
  delivery: 'async',
  questions: [{ title: 'Choose a direction' }, { title: 'Choose a format' }],
};

function reply(index: number, id = question.id) {
  return {
    questionItemId: JSON.stringify(['request_user_input_async', id, index]),
    question: 'Synthetic question',
    answer: 'Synthetic answer',
  };
}

function message(value: unknown) {
  return {
    type: 'userMessage',
    id: 'synthetic-reply',
    content: [
      {
        type: 'text',
        text: `<send_user_message_question_reply>\n${JSON.stringify(value)}\n</send_user_message_question_reply>`,
      },
    ],
  };
}

it.each([
  {
    label: 'finished prose alone',
    items: [{ type: 'agentMessage', text: 'Do you approve?' }],
    pending: false,
  },
  {
    label: 'empty cards',
    items: [{ ...question, questions: [] }],
    pending: false,
  },
  { label: 'unanswered cards', items: [question], pending: true },
  {
    label: 'a later final answer',
    items: [question, { type: 'agentMessage', text: 'Finished work' }],
    pending: true,
  },
  {
    label: 'a regular user message resumes the conversation',
    items: [
      question,
      {
        type: 'userMessage',
        content: [{ type: 'text', text: 'Continue with the revised scope' }],
      },
    ],
    pending: false,
  },
  {
    label: 'a new question after regular user input',
    items: [
      question,
      { type: 'userMessage', content: [{ type: 'text', text: 'New scope' }] },
      { ...question, id: 'next-question' },
      message([reply(0, 'next-question'), reply(1, 'next-question')]),
    ],
    pending: false,
  },
  {
    label: 'a new unanswered question after regular user input',
    items: [
      question,
      { type: 'userMessage', content: [{ type: 'text', text: 'New scope' }] },
      { ...question, id: 'next-question' },
    ],
    pending: true,
  },
  {
    label: 'pending regular steering',
    items: [
      question,
      {
        type: 'steeringUserMessage',
        status: 'pending',
        input: [{ type: 'text', text: 'Revised scope' }],
      },
    ],
    pending: true,
  },
  {
    label: 'accepted regular steering',
    items: [
      question,
      {
        type: 'steeringUserMessage',
        steerAcknowledged: true,
        input: [{ type: 'text', text: 'Revised scope' }],
      },
    ],
    pending: false,
  },
  {
    label: 'an empty user message',
    items: [question, { type: 'userMessage', content: [] }],
    pending: true,
  },
  {
    label: 'one of two cards answered',
    items: [question, message(reply(0))],
    pending: true,
  },
  {
    label: 'all cards answered',
    items: [question, message([reply(0), reply(1)])],
    pending: false,
  },
  {
    label: 'a reply to another request',
    items: [question, message([reply(0, 'other'), reply(1, 'other')])],
    pending: true,
  },
  {
    label: 'a malformed reply',
    items: [question, message([{ questionItemId: 'broken-json' }])],
    pending: true,
  },
  {
    label: 'an incomplete reply envelope',
    items: [
      question,
      {
        type: 'userMessage',
        content: [{ type: 'text', text: '<send_user_message_question_reply>' }],
      },
    ],
    pending: true,
  },
  {
    label: 'accepted steering reply',
    items: [
      question,
      {
        type: 'steeringUserMessage',
        status: 'accepted',
        input: message([reply(0), reply(1)]).content,
      },
    ],
    pending: false,
  },
  {
    label: 'unaccepted steering reply',
    items: [
      question,
      {
        type: 'steeringUserMessage',
        status: 'pending',
        input: message([reply(0), reply(1)]).content,
      },
    ],
    pending: true,
  },
])('structured Codex questions: $label', ({ items, pending }) => {
  expect(hasPendingQuestions(items)).toBe(pending);
});

it('refreshes cached waiting state when regular user input arrives in the same turn', async () => {
  const dir = await makeTempDir();
  const historyPath = writeTurnHistory(dir, [
    { threadId: 'resumed', status: 'inProgress', atMs: T },
  ]);
  const card = { threadId: 'resumed', turnOrdinal: 0, item: question };
  writeHistoryItems(dir, [card]);
  const reader = createCodexTurnReader(historyPath);
  expect(
    (await reader.latestTurns(['resumed'])).get('resumed')?.needsAction,
  ).toBe(true);
  writeHistoryItems(dir, [
    card,
    {
      threadId: 'resumed',
      turnOrdinal: 0,
      item: {
        type: 'userMessage',
        id: 'resumed-input',
        content: [{ type: 'text', text: 'Use the revised scope' }],
      },
    },
  ]);
  expect((await reader.latestTurns(['resumed'])).get('resumed')).toEqual({
    state: 'running',
    atMs: T,
  });
});

it('a new turn without items retires cached cards even when the item update ordinal is unchanged', async () => {
  const dir = await makeTempDir();
  const historyPath = writeTurnHistory(dir, [
    { threadId: 'a', status: 'completed', atMs: T },
  ]);
  writeHistoryItems(dir, [{ threadId: 'a', turnOrdinal: 0, item: question }]);
  const reader = createCodexTurnReader(historyPath);
  expect((await reader.latestTurns(['a'])).get('a')?.needsAction).toBe(true);
  const db = new DatabaseSync(historyPath);
  try {
    db.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?)').run(
      'a',
      'next-turn',
      10,
      'inProgress',
      T / 1000,
      null,
    );
  } finally {
    db.close();
  }
  expect((await reader.latestTurns(['a'])).get('a')?.needsAction).not.toBe(
    true,
  );
});

it('only the latest turn owns pending cards, independently of item-id format or activity age', async () => {
  const dir = await makeTempDir();
  const historyPath = writeTurnHistory(dir, [
    { threadId: 'pending', status: 'completed', atMs: T },
    { threadId: 'replaced', status: 'completed', atMs: T },
    { threadId: 'replaced', status: 'inProgress', atMs: T + 10_000 },
    { threadId: 'answered', status: 'inProgress', atMs: T },
    { threadId: 'aborted', status: 'interrupted', atMs: T },
  ]);
  writeHistoryItems(dir, [
    { threadId: 'pending', turnOrdinal: 0, item: question },
    { threadId: 'replaced', turnOrdinal: 1, item: question },
    { threadId: 'answered', turnOrdinal: 3, item: question },
    {
      threadId: 'answered',
      turnOrdinal: 3,
      item: message([reply(0), reply(1)]),
    },
    { threadId: 'aborted', turnOrdinal: 4, item: question },
  ]);
  const reader = createCodexTurnReader(historyPath);
  const turns = await reader.latestTurns([
    'pending',
    'replaced',
    'answered',
    'aborted',
  ]);
  expect(turns.get('pending')?.needsAction).toBe(true);
  for (const id of ['replaced', 'answered', 'aborted'])
    expect(turns.get(id)?.needsAction).not.toBe(true);
  expect(await reader.latestTurns(['pending'])).toEqual(
    new Map([['pending', turns.get('pending')]]),
  );
  writeHistoryItems(dir, [
    { threadId: 'pending', turnOrdinal: 0, item: question },
    {
      threadId: 'pending',
      turnOrdinal: 0,
      item: message([reply(0), reply(1)]),
    },
  ]);
  expect(
    (await reader.latestTurns(['pending'])).get('pending')?.needsAction,
  ).not.toBe(true);
});

it("maps each thread's latest turn and omits threads without one", async () => {
  const dir = await makeTempDir();
  const historyPath = writeTurnHistory(dir, [
    { threadId: 'a', status: 'inProgress', atMs: T },
    { threadId: 'b', status: 'inProgress', atMs: T },
    { threadId: 'b', status: 'completed', atMs: T + 5_000 },
    { threadId: 'c', status: 'interrupted', atMs: T },
    { threadId: 'd', status: 'failed', atMs: T },
    { threadId: 'e', status: 'somethingNew', atMs: T },
  ]);
  const turns = await createCodexTurnReader(historyPath).latestTurns([
    'a',
    'b',
    'c',
    'd',
    'e',
    'none',
  ]);
  expect(Object.fromEntries(turns)).toEqual({
    a: { state: 'running', atMs: T },
    b: { state: 'finished', atMs: T + 5_000 },
    c: { state: 'aborted', atMs: T },
    d: { state: 'aborted', atMs: T },
    e: { state: 'unknown', atMs: T },
  });
});

it('reports no turns when the history database does not exist', async () => {
  const dir = await makeTempDir();
  const turns = await createCodexTurnReader(
    path.join(dir, 'thread_history_1.sqlite'),
  ).latestTurns(['a']);
  expect(turns.size).toBe(0);
});

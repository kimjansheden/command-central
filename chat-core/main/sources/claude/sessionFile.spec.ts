import { describe, expect, it } from 'vitest';

import { PRIVATE_MARKER } from '../__fixtures__/codexFixture';
import { parseClaudeSessionFile } from './sessionFile';

const full = {
  sessionId: 'local_1',
  cliSessionId: 'cli-1',
  cwd: 'C:\\work\\wt',
  originCwd: 'C:\\work\\repo',
  title: 'A title',
  isArchived: false,
  createdAt: 100,
  lastActivityAt: 300,
  lastFocusedAt: 200,
  postTurnSummary: {
    status_category: 'blocked',
    needs_action: ['x'],
    other: PRIVATE_MARKER,
  },
  privateConfig: { apiKey: PRIVATE_MARKER },
  wslConfig: { distro: PRIVATE_MARKER },
};

describe('parseClaudeSessionFile', () => {
  it('reads only the native parent id from spawn metadata', () => {
    const record = parseClaudeSessionFile(
      JSON.stringify({
        ...full,
        spawnedFrom: {
          sessionId: 'local_synthetic_parent',
          title: PRIVATE_MARKER,
          taskId: PRIVATE_MARKER,
        },
      }),
    );
    expect(record.parentSessionId).toBe('local_synthetic_parent');
    expect(JSON.stringify(record)).not.toContain(PRIVATE_MARKER);
  });
  it('returns exactly the listed fields and nothing else', () => {
    const record = parseClaudeSessionFile(JSON.stringify(full));
    expect(record).toEqual({
      sessionId: 'local_1',
      cliSessionId: 'cli-1',
      cwd: 'C:\\work\\wt',
      originCwd: 'C:\\work\\repo',
      title: 'A title',
      isArchived: false,
      createdAtMs: 100,
      lastActivityAtMs: 300,
      lastFocusedAtMs: 200,
      statusCategory: 'blocked',
      hasNeedsAction: true,
    });
    expect(JSON.stringify(record)).not.toContain(PRIVATE_MARKER);
  });

  it('fills defaults for a minimal file', () => {
    expect(parseClaudeSessionFile('{"sessionId":"local_2"}')).toEqual({
      sessionId: 'local_2',
      cliSessionId: null,
      cwd: null,
      originCwd: null,
      title: '',
      isArchived: false,
      createdAtMs: null,
      lastActivityAtMs: null,
      lastFocusedAtMs: null,
      statusCategory: null,
      hasNeedsAction: false,
    });
  });

  it.each([
    ['empty string', ''],
    ['whitespace string', '   '],
    ['empty list', []],
    ['empty object', {}],
    ['null', null],
    ['false', false],
    ['number', 3],
  ])('needs_action %s is not an action', (_label, value) => {
    const record = parseClaudeSessionFile(
      JSON.stringify({
        sessionId: 'local_3',
        postTurnSummary: { needs_action: value },
      }),
    );
    expect(record.hasNeedsAction).toBe(false);
  });

  it.each([
    ['text', 'review the diff'],
    ['list', ['a']],
    ['object', { a: 1 }],
    ['flag', true],
  ])('needs_action %s is an action', (_label, value) => {
    const record = parseClaudeSessionFile(
      JSON.stringify({
        sessionId: 'local_3',
        postTurnSummary: { needs_action: value },
      }),
    );
    expect(record.hasNeedsAction).toBe(true);
  });

  it('rejects invalid JSON and wrong shapes without echoing content', () => {
    for (const text of [
      `{"sessionId": "${PRIVATE_MARKER}`,
      JSON.stringify({ sessionId: 5, title: PRIVATE_MARKER }),
      JSON.stringify({ title: PRIVATE_MARKER }),
    ]) {
      let message = '';
      try {
        parseClaudeSessionFile(text);
      } catch (error) {
        message = String(error);
      }
      expect(message).not.toBe('');
      expect(message).not.toContain(PRIVATE_MARKER);
    }
  });
});

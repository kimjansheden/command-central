import { describe, expect, it } from 'vitest';

import { PRIVATE_MARKER } from '../__fixtures__/codexFixture';
import { parseCodexGlobalState } from './globalState';

const HOST = 'local:C:\\Users\\someone\\.codex';

const sample = {
  'thread-project-assignments': {
    t1: { projectKind: 'local', projectId: 'legacy-a' },
    t2: { projectId: 'already-current' },
    t3: { projectId: null },
  },
  'app-server-project-id-by-legacy-project-id-by-host': {
    [HOST]: { 'legacy-a': 'current-a' },
    'local:other': { 'legacy-a': 'wrong' },
  },
  'projectless-thread-ids': ['p1'],
  'electron-thread-read-state-v1': {
    unreadByIdentity: {
      id1: { 'local:h1': ['u1', 'u2'] },
      id2: { 'local:h2': ['u2', 'u3'], 'local:h3': ['u4'] },
    },
  },
  'unrelated-private-setting': { token: PRIVATE_MARKER },
};

describe('parseCodexGlobalState', () => {
  it('resolves assignments through the legacy map of this host', () => {
    const state = parseCodexGlobalState(JSON.stringify(sample), HOST);
    expect(state.assignedProjectId('t1')).toBe('current-a');
    expect(state.assignedProjectId('t2')).toBe('already-current');
    expect(state.assignedProjectId('t3')).toBeNull();
    expect(state.assignedProjectId('missing')).toBeNull();
    expect(state.assignedProjectId('constructor')).toBeNull();
  });

  it('matches the host key case-insensitively', () => {
    const state = parseCodexGlobalState(
      JSON.stringify(sample),
      HOST.toUpperCase(),
    );
    expect(state.assignedProjectId('t1')).toBe('current-a');
  });

  it('keeps the legacy id when this host has no mapping for it', () => {
    const state = parseCodexGlobalState(
      JSON.stringify(sample),
      'local:unknown-host',
    );
    expect(state.assignedProjectId('t1')).toBe('legacy-a');
  });

  it('flags projectless threads and unions every unread list', () => {
    const state = parseCodexGlobalState(JSON.stringify(sample), HOST);
    expect(state.isProjectless('p1')).toBe(true);
    expect(state.isProjectless('u1')).toBe(false);
    for (const id of ['u1', 'u2', 'u3', 'u4'])
      expect(state.isUnread(id)).toBe(true);
    expect(state.isUnread('t1')).toBe(false);
  });

  it('ignores unknown keys and exposes nothing but the three lookups', () => {
    const state = parseCodexGlobalState(JSON.stringify(sample), HOST);
    expect(Object.keys(state).sort()).toEqual([
      'assignedProjectId',
      'isProjectless',
      'isUnread',
    ]);
    expect(JSON.stringify(state)).not.toContain(PRIVATE_MARKER);
  });

  it('treats absent keys as empty and tolerates a byte order mark', () => {
    const state = parseCodexGlobalState(
      `${String.fromCharCode(0xfeff)}{}`,
      HOST,
    );
    expect(state.assignedProjectId('t1')).toBeNull();
    expect(state.isUnread('u1')).toBe(false);
  });

  it('rejects invalid JSON without echoing its content', () => {
    const corrupt = `{"secret": "${PRIVATE_MARKER}", `;
    expect(() => parseCodexGlobalState(corrupt, HOST)).toThrow(
      /not valid JSON/,
    );
    try {
      parseCodexGlobalState(corrupt, HOST);
    } catch (error) {
      expect(String(error)).not.toContain(PRIVATE_MARKER);
    }
  });

  it('rejects a wrong shape without echoing values', () => {
    const wrong = JSON.stringify({ 'projectless-thread-ids': PRIVATE_MARKER });
    expect(() => parseCodexGlobalState(wrong, HOST)).toThrow(
      /unexpected shape/,
    );
    try {
      parseCodexGlobalState(wrong, HOST);
    } catch (error) {
      expect(String(error)).not.toContain(PRIVATE_MARKER);
    }
  });
});

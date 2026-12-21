import { describe, expect, it } from 'vitest';
import { createDeepLinkBuilder } from './deepLinks';
import {
  CLAUDE_ID_A,
  CLAUDE_ID_B,
  CODEX_ID_A,
} from '../sources/__fixtures__/linkFixture';

const KNOWN_FOLDER = 'C:\\Workspace\\demo';

function builder(
  options: { exists?: (path: string) => boolean; folders?: string[] } = {},
) {
  return createDeepLinkBuilder({
    isExistingDirectory: options.exists ?? (() => true),
    knownProjectFolders: () => options.folders ?? [KNOWN_FOLDER],
  });
}

function linkOf(result: ReturnType<ReturnType<typeof builder>['openChat']>) {
  return result.ok ? result.link : null;
}

describe('DeepLinkBuilder accepts exactly the three link forms', () => {
  it('builds a Codex thread link', () => {
    expect(linkOf(builder().openChat('codex', CODEX_ID_A))).toBe(
      `codex://threads/${CODEX_ID_A}`,
    );
  });

  it('builds a Claude continue link', () => {
    expect(linkOf(builder().openChat('claude', CLAUDE_ID_A))).toBe(
      `claude://code/continue?session=${CLAUDE_ID_A}`,
    );
  });

  it('builds a Claude new-chat link for a known, existing folder', () => {
    const result = builder().newClaudeChat(KNOWN_FOLDER);
    expect(linkOf(result)).toBe(
      `claude://code/new?folder=${encodeURIComponent(KNOWN_FOLDER)}`,
    );
  });

  it('sends the known project spelling, not the caller spelling', () => {
    const result = builder().newClaudeChat('c:/workspace/DEMO/');
    expect(linkOf(result)).toBe(
      `claude://code/new?folder=${encodeURIComponent(KNOWN_FOLDER)}`,
    );
  });
});

describe('DeepLinkBuilder rejects ids that are not plain ids', () => {
  const badCodexIds: Record<string, string> = {
    'path separator': `${CODEX_ID_A}/x`,
    'query char': `${CODEX_ID_A}?x=1`,
    fragment: `${CODEX_ID_A}#x`,
    'encoded slash': `${CODEX_ID_A}%2F`,
    whitespace: `${CODEX_ID_A} `,
    newline: `${CODEX_ID_A}\n`,
    'upper case': CODEX_ID_A.toUpperCase(),
    'unicode lookalike': CODEX_ID_A.replace('a', '\u0430'),
    empty: '',
    'not a uuid': 'abc',
  };
  for (const [name, id] of Object.entries(badCodexIds)) {
    it(`rejects a Codex id with ${name}`, () => {
      expect(builder().openChat('codex', id).ok).toBe(false);
    });
  }

  const badClaudeIds: Record<string, string> = {
    'path separator': `${CLAUDE_ID_A}/x`,
    'query char': `${CLAUDE_ID_A}?x=1`,
    fragment: `${CLAUDE_ID_A}#x`,
    'encoded slash': `${CLAUDE_ID_A}%2F`,
    whitespace: `${CLAUDE_ID_A} x`,
    // Cyrillic "a" inside the suffix (the first "a" of the id is in "local").
    'unicode lookalike': CLAUDE_ID_A.replace('local_a', 'local_\u0430'),
    'missing prefix': 'aaaaaaaa-1111',
    'too long': `local_${'a'.repeat(60)}`,
    'way too long': `local_${'a'.repeat(200)}`,
  };
  for (const [name, id] of Object.entries(badClaudeIds)) {
    it(`rejects a Claude id with ${name}`, () => {
      expect(builder().openChat('claude', id).ok).toBe(false);
    });
  }

  it('accepts a Claude id of exactly 64 characters', () => {
    const id = `local_${'a'.repeat(58)}`;
    expect(id).toHaveLength(64);
    expect(builder().openChat('claude', id).ok).toBe(true);
  });

  it('rejects an unknown source', () => {
    // @ts-expect-error a source outside the union must still fail at runtime
    expect(builder().openChat('slack', CODEX_ID_A).ok).toBe(false);
  });
});

describe('DeepLinkBuilder.newClaudeChat folder rules', () => {
  const cases: Record<string, string> = {
    'dot-dot segment': 'C:\\Workspace\\..\\Windows',
    'dot-dot with slashes': 'C:/Workspace/../Windows',
    'relative path': 'Workspace\\demo',
    'rooted without drive': '\\Workspace\\demo',
    'UNC path': '\\\\server\\share\\demo',
    'url-like': 'file:///C:/Workspace/demo',
    empty: '',
    'control character': 'C:\\Workspace\\demo\u0000',
    'newline injected': 'C:\\Workspace\\demo\n',
    'not a known project folder': 'C:\\Elsewhere',
  };
  for (const [name, folder] of Object.entries(cases)) {
    it(`rejects ${name}`, () => {
      expect(builder().newClaudeChat(folder).ok).toBe(false);
    });
  }

  it('rejects a .. folder even when a project claims it as its folder', () => {
    const evil = 'C:\\Workspace\\..\\Windows';
    const result = builder({ folders: [evil] }).newClaudeChat(evil);
    expect(result.ok).toBe(false);
    const asString = builder({ folders: [evil] }).validate(
      `claude://code/new?folder=${encodeURIComponent(evil)}`,
    );
    expect(asString.ok).toBe(false);
  });

  it('rejects a known folder that is not an existing directory', () => {
    const result = builder({ exists: () => false }).newClaudeChat(KNOWN_FOLDER);
    expect(result).toEqual({
      ok: false,
      reason: 'folder is not an existing directory',
    });
  });

  it('asks the injected check about the known folder only', () => {
    const asked: string[] = [];
    builder({
      exists: (path) => {
        asked.push(path);
        return true;
      },
    }).newClaudeChat(KNOWN_FOLDER);
    expect(asked).toEqual([KNOWN_FOLDER]);
  });

  it('reads the known folders at call time', () => {
    const folders: string[] = [];
    const live = createDeepLinkBuilder({
      isExistingDirectory: () => true,
      knownProjectFolders: () => folders,
    });
    expect(live.newClaudeChat(KNOWN_FOLDER).ok).toBe(false);
    folders.push(KNOWN_FOLDER);
    expect(live.newClaudeChat(KNOWN_FOLDER).ok).toBe(true);
  });
});

describe('DeepLinkBuilder.validate accepts only the exact forms', () => {
  const good = encodeURIComponent(KNOWN_FOLDER);
  const rejected: Record<string, string> = {
    'wrong scheme': `claudex://code/continue?session=${CLAUDE_ID_A}`,
    'http scheme': `http://code/continue?session=${CLAUDE_ID_A}`,
    'javascript scheme': 'javascript:alert(1)',
    'file scheme': 'file:///C:/Windows/System32/calc.exe',
    'wrong host': `claude://evil/continue?session=${CLAUDE_ID_A}`,
    'wrong path': `claude://code/continue/extra?session=${CLAUDE_ID_A}`,
    'unknown action': `claude://code/delete?session=${CLAUDE_ID_A}`,
    'missing param': 'claude://code/continue',
    'extra param': `claude://code/continue?session=${CLAUDE_ID_A}&x=1`,
    'wrong param name': `claude://code/continue?id=${CLAUDE_ID_A}`,
    'duplicate param': `claude://code/continue?session=${CLAUDE_ID_A}&session=${CLAUDE_ID_B}`,
    fragment: `claude://code/continue?session=${CLAUDE_ID_A}#x`,
    credentials: `claude://user:pw@code/continue?session=${CLAUDE_ID_A}`,
    'new with extra param': `claude://code/new?folder=${good}&x=1`,
    'new without folder': 'claude://code/new',
    'new with unknown folder': `claude://code/new?folder=${encodeURIComponent('C:\\Other')}`,
    'new with dot-dot': `claude://code/new?folder=${encodeURIComponent('C:\\Workspace\\..\\x')}`,
    'codex with query': `codex://threads/${CODEX_ID_A}?x=1`,
    'codex with extra path': `codex://threads/${CODEX_ID_A}/more`,
    'codex wrong host': `codex://settings/${CODEX_ID_A}`,
    'not a url': 'not a url',
  };
  for (const [name, href] of Object.entries(rejected)) {
    it(`rejects ${name}`, () => {
      expect(builder().validate(href).ok).toBe(false);
    });
  }

  it('accepts each of the three forms exactly', () => {
    const accepted = [
      `codex://threads/${CODEX_ID_A}`,
      `claude://code/continue?session=${CLAUDE_ID_A}`,
      `claude://code/new?folder=${good}`,
    ];
    for (const href of accepted) {
      expect(linkOf(builder().validate(href))).toBe(href);
    }
  });
});

describe('DeepLinkBuilder never produces another scheme', () => {
  it('never yields javascript:, file: or http(s): links', () => {
    const inputs = [
      'javascript:alert(1)',
      'file:///C:/Windows/System32/calc.exe',
      'https://example.com',
      'http://example.com',
    ];
    for (const input of inputs) {
      expect(builder().openChat('codex', input).ok).toBe(false);
      expect(builder().openChat('claude', input).ok).toBe(false);
      expect(builder().newClaudeChat(input).ok).toBe(false);
    }
  });
});

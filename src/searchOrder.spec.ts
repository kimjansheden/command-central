import { expect, it } from 'vitest';
import type { Chat, Snapshot } from '../types';
import { filteredChats } from '../web/chatFilter';
import type { BrowserView } from '../web/render';

const chat = (id: number, title: string, touchedAtMs: number): Chat => ({
  key: `codex:10000000-0000-4000-8000-00000000000${id}`,
  source: 'codex',
  nativeId: `10000000-0000-4000-8000-00000000000${id}`,
  title,
  project: 'Example',
  status: 'idle',
  touchedAtMs,
  href: null,
});

it('keeps message hits newest first whatever their search rank', () => {
  const newest = chat(1, 'Synthetic newest', 300);
  const older = chat(2, 'Synthetic older', 200);
  const titled = chat(3, 'Gateway notes', 100);
  const view = {
    snapshot: {
      chats: [newest, older, titled],
      groups: [],
    } as unknown as Snapshot,
    selected: [],
    groupId: '',
    project: '',
    groupName: '',
    message: '',
    notice: '',
    busy: false,
    page: 0,
    open: false,
    search: 'gateway',
    source: '',
    online: true,
    selectedGroups: [],
    selectedTags: [],
    tagDrafts: {},
    tagQuery: null,
    tagError: '',
    hiddenStatuses: [],
    searchMessages: true,
    // The server lists the older chat as the better match.
    searchMatches: { [older.key]: 'gateway', [newest.key]: 'gateway' },
    semanticMatches: { [newest.key]: true },
  } satisfies BrowserView;

  expect(filteredChats(view).map((item) => item.key)).toEqual([
    titled.key,
    newest.key,
    older.key,
  ]);
});

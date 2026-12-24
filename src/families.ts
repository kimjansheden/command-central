import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  GroupSchema,
  ChatKey,
  FamilySortSchema,
  DashboardLayoutSchema,
  type CentralConfig,
  type CentralGroup,
  type CentralRequest,
} from './config';
import { reorderFamilies } from './familyOrder';
import { familyNotFound } from './refused';
import {
  clampFamilySelection,
  clampFamilySelections,
} from '../shared/familySelection';
import { readCentralGroups, writeCentralJson } from './storage';
import {
  recordFamilyHistory,
  UNKNOWN_ORIGIN,
  type FamilyOrigin,
} from './familyHistory';

const FamilyStore = z.object({
  version: z.literal(1),
  groups: z.array(GroupSchema),
  sort: FamilySortSchema.default({ by: 'manual', direction: 'asc' }),
  // Stored preferences without the message search choice read it as off.
  layout: DashboardLayoutSchema.extend({
    searchMessages: z.boolean().default(false),
  }).default({
    familiesWidth: 260,
    composerWidth: 300,
    wrapTitles: false,
    searchMessages: false,
  }),
  selections: z.record(z.string(), z.array(ChatKey).max(10000)).default({}),
});
export type FamilyRequest = Extract<
  CentralRequest,
  {
    action:
      | 'save-group'
      | 'delete-group'
      | 'delete-groups'
      | 'move-chats'
      | 'merge-groups'
      | 'rename-group'
      | 'pin-group'
      | 'sort-families'
      | 'set-dashboard-layout'
      | 'set-family-selection'
      | 'reorder-families';
  }
>;

/** Reads preferences and bounds selections to the supplied new partition, or the stored partition during ordinary reads. */
export async function readFamilyPreferences(
  config: CentralConfig,
  groups?: CentralGroup[],
) {
  const stored = FamilyStore.parse(
    JSON.parse(
      await readFile(path.join(config.dataDir, 'families.json'), 'utf8'),
    ),
  );
  return {
    sort: stored.sort,
    layout: stored.layout,
    selections: clampFamilySelections(
      groups ?? stored.groups,
      stored.selections,
    ),
  };
}

/** Persists pinned state, a complete manual order or sort preferences without touching membership. */
async function changeFamilyLayout(
  config: CentralConfig,
  groups: CentralGroup[],
  request: Extract<
    FamilyRequest,
    {
      action:
        | 'pin-group'
        | 'sort-families'
        | 'reorder-families'
        | 'set-dashboard-layout'
        | 'set-family-selection';
    }
  >,
) {
  let { sort, layout, selections } = await readFamilyPreferences(config);
  if (request.action === 'set-family-selection')
    selections = {
      ...selections,
      [request.scope]: clampFamilySelection(
        groups,
        request.scope,
        request.chatKeys,
      ),
    };
  if (request.action === 'set-dashboard-layout')
    layout = { ...layout, ...request.layout };
  if (request.action === 'sort-families') sort = request.sort;
  if (request.action === 'reorder-families') {
    groups = reorderFamilies(groups, request.ids);
    sort = { by: 'manual', direction: 'asc' };
  }
  if (request.action === 'pin-group') {
    if (!groups.some((group) => group.id === request.id))
      throw familyNotFound();
    groups = groups.map((group) =>
      group.id === request.id ? { ...group, pinned: request.pinned } : group,
    );
  }
  await writeCentralJson(config, 'families.json', {
    version: 1,
    groups,
    sort,
    layout,
    selections,
  });
  return { ok: true as const };
}

/** Loads the canonical family partition; imports legacy groups and discovered relationships only once. Caller holds the central lock. */
export async function readFamilies(
  config: CentralConfig,
  discovered: CentralGroup[],
): Promise<CentralGroup[]> {
  try {
    const stored = FamilyStore.parse(
      JSON.parse(
        await readFile(path.join(config.dataDir, 'families.json'), 'utf8'),
      ),
    );
    assertPartition(stored.groups);
    await recordFamilyHistory(config, stored.groups, {
      ...UNKNOWN_ORIGIN,
      action: 'external-change',
    });
    return stored.groups;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const legacy = await readCentralGroups(config);
  const claimed = new Set<string>();
  const groups = [...legacy, ...discovered].map((group) => {
    const chatKeys = [...new Set(group.chatKeys)].filter(
      (key) => !claimed.has(key),
    );
    chatKeys.forEach((key) => claimed.add(key));
    return { ...group, chatKeys };
  });
  assertPartition(groups);
  await writeCentralJson(config, 'families.json', { version: 1, groups });
  await recordFamilyHistory(config, groups, {
    ...UNKNOWN_ORIGIN,
    action: 'initial-import',
  });
  return groups;
}

/** Stored partitions fail closed on duplicate family ids or multiple memberships. */
function assertPartition(groups: CentralGroup[]): void {
  const ids = groups.map((group) => group.id);
  const keys = groups.flatMap((group) => group.chatKeys);
  if (new Set(ids).size !== ids.length || new Set(keys).size !== keys.length)
    throw new Error('Invalid family partition; existing data preserved');
}

/** Applies one move against the current partition, removing the selected chats from every other family. */
function moveChats(
  groups: CentralGroup[],
  groupId: string | null,
  chatKeys: string[],
): CentralGroup[] {
  if (groupId !== null && !groups.some((group) => group.id === groupId))
    throw familyNotFound();
  const moved = new Set(chatKeys);
  return groups.map((group) => ({
    ...group,
    chatKeys:
      group.id === groupId
        ? [...new Set([...group.chatKeys, ...chatKeys])]
        : group.chatKeys.filter((key) => !moved.has(key)),
  }));
}

/** Merges named existing families into the explicit destination in one atomic update. */
function mergeFamilies(
  groups: CentralGroup[],
  request: Extract<FamilyRequest, { action: 'merge-groups' }>,
): CentralGroup[] {
  const ids = new Set(request.ids);
  if (ids.size < 2 || !ids.has(request.targetId))
    throw new Error('Select families and a destination among them');
  if ([...ids].some((id) => !groups.some((group) => group.id === id)))
    throw familyNotFound();
  const members = groups
    .filter((group) => ids.has(group.id))
    .flatMap((group) => group.chatKeys);
  return groups
    .filter((group) => !ids.has(group.id) || group.id === request.targetId)
    .map((group) =>
      group.id === request.targetId
        ? {
            ...group,
            name: request.name ?? group.name,
            chatKeys: [...new Set(members)],
          }
        : group,
    );
}

/** All client mutations share this partition rule; save-group is retained for older native clients. */
export async function changeFamilies(
  config: CentralConfig,
  request: FamilyRequest,
  origin: FamilyOrigin = UNKNOWN_ORIGIN,
): Promise<{ ok: true }> {
  const groups = await readFamilies(config, []);
  if (
    request.action === 'pin-group' ||
    request.action === 'sort-families' ||
    request.action === 'set-dashboard-layout' ||
    request.action === 'set-family-selection' ||
    request.action === 'reorder-families'
  )
    return changeFamilyLayout(config, groups, request);
  let changed: CentralGroup[];
  switch (request.action) {
    case 'save-group': {
      const members = [...new Set(request.group.chatKeys)];
      const replaced = groups.map((group) =>
        group.id === request.group.id
          ? { ...group, ...request.group, chatKeys: [] }
          : group,
      );
      if (!groups.some((group) => group.id === request.group.id))
        replaced.push({ ...request.group, chatKeys: [] });
      changed = moveChats(replaced, request.group.id, members);
      break;
    }
    case 'move-chats':
      changed = moveChats(groups, request.groupId, request.chatKeys);
      break;
    case 'merge-groups':
      changed = mergeFamilies(groups, request);
      break;
    case 'delete-group':
    case 'delete-groups': {
      const doomed = new Set(
        request.action === 'delete-group' ? [request.id] : request.ids,
      );
      changed = groups.filter((group) => !doomed.has(group.id));
      break;
    }
    case 'rename-group':
      if (!groups.some((group) => group.id === request.id))
        throw familyNotFound();
      changed = groups.map((group) =>
        group.id === request.id ? { ...group, name: request.name } : group,
      );
      break;
  }
  assertPartition(changed);
  await writeCentralJson(config, 'families.json', {
    version: 1,
    groups: changed,
    ...(await readFamilyPreferences(config, changed)),
  });
  await recordFamilyHistory(config, changed, {
    ...origin,
    action: request.action,
  });
  return { ok: true };
}

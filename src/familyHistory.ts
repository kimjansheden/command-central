import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ChatKey, type CentralConfig, type CentralGroup } from './config';
import { writeCentralJson } from './storage';
import type { FamilyChange } from '../types';

export const FamilyClient = z.enum([
  'dashboard',
  'claude-panel',
  'mobile',
  'agent',
  'cli',
  'unknown',
]);
export const FamilyTrigger = z.enum([
  'command',
  'drag-drop',
  'provider-create',
]);
export type FamilyOrigin = {
  /** Issued by the phone listener or the trusted local dashboard route. */
  issueOperatorOrder?: (target: string, message: string) => string;
  client: z.infer<typeof FamilyClient>;
  trigger: z.infer<typeof FamilyTrigger>;
};
export const UNKNOWN_ORIGIN: FamilyOrigin = {
  client: 'unknown',
  trigger: 'command',
};
/** Invalid or absent interface claims remain unknown; this metadata is not caller authentication. */
export function parseFamilyOrigin(
  clientValue: unknown,
  triggerValue: unknown,
): FamilyOrigin {
  const client = FamilyClient.safeParse(clientValue);
  const trigger = FamilyTrigger.safeParse(triggerValue);
  return {
    client: client.success ? client.data : 'unknown',
    trigger: trigger.success ? trigger.data : 'command',
  };
}
const FamilyRef = z.object({ id: z.string(), name: z.string() });
const Change = z.object({
  id: z.uuid(),
  chatKey: ChatKey,
  atMs: z.number(),
  actor: z.enum(['user', 'agent', 'unknown']),
  client: FamilyClient,
  trigger: FamilyTrigger,
  action: z.string(),
  from: FamilyRef.nullable(),
  to: FamilyRef.nullable(),
});
const History = z.object({
  version: z.literal(1),
  startedAtMs: z.number(),
  observed: z.record(ChatKey, FamilyRef),
  events: z.array(Change),
});

/** Reads the persistent journal. Missing journals have no retrospective attribution; malformed ones are preserved. */
export async function readFamilyHistory(
  config: Pick<CentralConfig, 'dataDir'>,
) {
  try {
    return History.parse(
      JSON.parse(
        await readFile(
          path.join(config.dataDir, 'family-history.json'),
          'utf8',
        ),
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

/** Compares memberships and family names; sorting, pins and checkbox selections do not form changes. */
function membershipChanges(
  before: z.infer<typeof History>['observed'],
  after: z.infer<typeof History>['observed'],
) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(
    (chatKey) => {
      const from = before[chatKey] ?? null;
      const to = after[chatKey] ?? null;
      return from?.id === to?.id && from?.name === to?.name
        ? []
        : [{ chatKey, from, to }];
    },
  );
}

/**
 * Observes the partition under the central lock and atomically appends metadata-only changes.
 * The first observation is a baseline, not invented history. Reads use external-change to
 * detect direct edits or a write interrupted before journaling; their timestamp is detection time.
 * Client identity describes the caller's declared interface, not an authenticated person.
 */
export async function recordFamilyHistory(
  config: Pick<CentralConfig, 'dataDir'>,
  groups: CentralGroup[],
  cause: FamilyOrigin & { action: string },
): Promise<FamilyChange[]> {
  const observed = Object.fromEntries(
    groups.flatMap((group) =>
      group.chatKeys.map((key) => [key, { id: group.id, name: group.name }]),
    ),
  );
  const stored = await readFamilyHistory(config);
  const atMs = Date.now();
  const changes = stored ? membershipChanges(stored.observed, observed) : [];
  if (stored && !changes.length) return stored.events;
  const actor: FamilyChange['actor'] =
    cause.client === 'agent'
      ? 'agent'
      : cause.client === 'dashboard' ||
          cause.client === 'claude-panel' ||
          cause.client === 'mobile'
        ? 'user'
        : 'unknown';
  const events: FamilyChange[] = [
    ...(stored?.events ?? []),
    ...changes.map((change) => ({
      ...change,
      ...cause,
      actor,
      id: crypto.randomUUID(),
      atMs,
    })),
  ];
  await writeCentralJson(config, 'family-history.json', {
    version: 1,
    startedAtMs: stored?.startedAtMs ?? atMs,
    observed,
    events,
  });
  return events;
}

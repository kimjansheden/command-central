import type { Group } from '../types';

/** Limits saved selection to the current family partition. Global and unassigned scopes use their own membership rules. */
export function clampFamilySelection(
  groups: readonly Group[],
  scope: string,
  keys: readonly string[],
): string[] {
  let ids: unknown;
  try {
    ids = JSON.parse(scope);
  } catch {
    return [];
  }
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every((id: unknown) => typeof id === 'string')
  )
    return [];
  const unique = [...new Set(keys)];
  if (ids.length === 1 && ids[0] === '') return unique;
  const unassigned = ids.length === 1 && ids[0] === '__unassigned__';
  const members = new Set(
    groups
      .filter((group) => unassigned || ids.includes(group.id))
      .flatMap((group) => group.chatKeys),
  );
  return unique.filter((key) =>
    unassigned ? !members.has(key) : members.has(key),
  );
}

/** Sanitizes every remembered scope after membership changes without adding members to an explicitly empty selection. */
export function clampFamilySelections(
  groups: readonly Group[],
  selections: Record<string, string[]>,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(selections).map(([scope, keys]) => [
      scope,
      clampFamilySelection(groups, scope, keys),
    ]),
  );
}

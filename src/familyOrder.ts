import type { Chat, FamilySort, Group } from '../types';
import { Refused } from './refused';

/** Pins are always first. Ties preserve the stored manual order in every mode. Activity uses the latest member chat. */
export function orderFamilies(
  groups: Group[],
  chats: Chat[],
  sort: FamilySort,
): Group[] {
  const touched = new Map(chats.map((chat) => [chat.key, chat.touchedAtMs]));
  const activity = (group: Group) =>
    group.chatKeys.reduce(
      (latest, key) => Math.max(latest, touched.get(key) ?? 0),
      0,
    );
  const collator = new Intl.Collator('sv', {
    numeric: true,
    sensitivity: 'base',
  });
  const direction = sort.direction === 'asc' ? 1 : -1;
  const position = new Map(groups.map((group, index) => [group.id, index]));
  return [...groups].sort((first, second) => {
    const pinned = Number(!!second.pinned) - Number(!!first.pinned);
    if (pinned) return pinned;
    const compared =
      sort.by === 'name'
        ? collator.compare(first.name, second.name)
        : sort.by === 'activity'
          ? activity(first) - activity(second)
          : position.get(first.id)! - position.get(second.id)!;
    return (
      compared * direction || position.get(first.id)! - position.get(second.id)!
    );
  });
}

/** Reorder requests are complete permutations, so stale clients cannot silently omit newly created families. */
export function reorderFamilies(groups: Group[], ids: string[]): Group[] {
  const index = new Map(groups.map((group) => [group.id, group]));
  if (
    ids.length !== groups.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !index.has(id))
  )
    throw new Refused(
      'Familjerna har ändrats sedan listan lästes. Läs om listan och ordna dem igen.',
    );
  return ids.map((id) => index.get(id)!);
}

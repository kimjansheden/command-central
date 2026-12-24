import { expect, it } from 'vitest';
import { orderFamilies, reorderFamilies } from './familyOrder';
import { Refused } from './refused';
import type { Chat, Group } from '../types';

const groups: Group[] = [
  { id: 'z', name: 'Zulu', chatKeys: ['z'] },
  { id: 'a', name: 'Alpha', chatKeys: ['a'] },
  { id: 'empty', name: 'Empty', chatKeys: [] },
];
const chats = [
  { key: 'z', touchedAtMs: 10 },
  { key: 'a', touchedAtMs: 20 },
] as Chat[];
const ids = (values: Group[]) => values.map((group) => group.id);

it('sorts names and latest member activity in both directions without mutating the stored order', () => {
  expect(
    ids(orderFamilies(groups, chats, { by: 'name', direction: 'asc' })),
  ).toEqual(['a', 'empty', 'z']);
  expect(
    ids(orderFamilies(groups, chats, { by: 'name', direction: 'desc' })),
  ).toEqual(['z', 'empty', 'a']);
  expect(
    ids(orderFamilies(groups, chats, { by: 'activity', direction: 'desc' })),
  ).toEqual(['a', 'z', 'empty']);
  expect(
    ids(orderFamilies(groups, chats, { by: 'activity', direction: 'asc' })),
  ).toEqual(['empty', 'z', 'a']);
  expect(ids(groups)).toEqual(['z', 'a', 'empty']);
});

it('keeps pins first for either direction and validates complete manual permutations', () => {
  const pinned = groups.map((group) =>
    group.id === 'z' ? { ...group, pinned: true } : group,
  );
  expect(
    ids(orderFamilies(pinned, chats, { by: 'name', direction: 'asc' })),
  ).toEqual(['z', 'a', 'empty']);
  expect(
    ids(orderFamilies(pinned, chats, { by: 'activity', direction: 'desc' })),
  ).toEqual(['z', 'a', 'empty']);
  expect(ids(reorderFamilies(groups, ['empty', 'a', 'z']))).toEqual([
    'empty',
    'a',
    'z',
  ]);
  for (const incomplete of [
    ['z', 'a'],
    ['z', 'a', 'a'],
  ]) {
    const reorder = () => reorderFamilies(groups, incomplete);
    expect(reorder).toThrow(Refused);
    expect(reorder).toThrow(
      'Familjerna har ändrats sedan listan lästes. Läs om listan och ordna dem igen.',
    );
  }
});

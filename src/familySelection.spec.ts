import { expect, it } from 'vitest';
import {
  clampFamilySelection,
  clampFamilySelections,
} from '../shared/familySelection';

const groups = [
  { id: 'one', name: 'One', chatKeys: ['a', 'b', 'c'] },
  { id: 'two', name: 'Two', chatKeys: ['d', 'e'] },
];

it('bounds remembered selection to exact current family members, preserving order and explicit emptiness', () => {
  expect(
    clampFamilySelection(groups, '["one"]', [
      'ghost',
      'd',
      'a',
      'b',
      'e',
      'c',
      'missing',
      'gone',
      'a',
    ]),
  ).toEqual(['a', 'b', 'c']);
  expect(clampFamilySelection(groups, '["one"]', ['d', 'ghost'])).toEqual([]);
  expect(clampFamilySelection(groups, '["one"]', [])).toEqual([]);
  expect(
    clampFamilySelection(groups, '["two","one"]', ['d', 'ghost', 'b']),
  ).toEqual(['d', 'b']);
});

it('keeps global and unassigned views distinct and rejects malformed or deleted scopes', () => {
  expect(clampFamilySelection(groups, '[""]', ['a', 'ghost', 'a'])).toEqual([
    'a',
    'ghost',
  ]);
  expect(
    clampFamilySelection(groups, '["__unassigned__"]', ['a', 'ghost', 'd']),
  ).toEqual(['ghost']);
  for (const scope of ['bad-json', 'null', '{}', '[]', '[42]', '["removed"]'])
    expect(clampFamilySelection(groups, scope, ['a', 'd'])).toEqual([]);
});

it('prunes every scope after a membership move without selecting newly added members', () => {
  const selections = {
    '["one"]': ['a', 'b', 'd'],
    '["two"]': [],
    '["__unassigned__"]': ['a', 'outside'],
  };
  expect(clampFamilySelections(groups, selections)).toEqual({
    '["one"]': ['a', 'b'],
    '["two"]': [],
    '["__unassigned__"]': ['outside'],
  });
  expect(selections['["one"]']).toEqual(['a', 'b', 'd']);
});

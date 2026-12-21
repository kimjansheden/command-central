import { expect, it } from 'vitest';
import { parseTagQuery, matchesTagQuery } from '../shared/tagQuery';
import { tagId } from '../shared/tags';

const tags = new Set(['video', 'test', 'release plan']);
it.each([
  ['', true],
  ['video AND test', true],
  ['video AND NOT test', false],
  ['video OR unknown AND NOT test', true],
  ['unknown OR test AND NOT video', false],
  ['video NOT unknown', true],
  ['"release plan" AND test', true],
  ['(video OR unknown) AND NOT test', false],
  ['NOT (unknown OR missing)', true],
  ['ＶＩＤＥＯ and TEST', true],
] as const)(
  'evaluates %s with operator precedence and normalized identities',
  (query, expected) => {
    expect(matchesTagQuery(parseTagQuery(query), tags)).toBe(expected);
  },
);
it.each([
  'video AND',
  'NOT',
  '(',
  ')',
  'video OR OR test',
  '"unfinished',
  '()',
  'video )',
])('rejects incomplete expression %s', (query) => {
  expect(() => parseTagQuery(query)).toThrow();
});
it('handles quoted reserved names and escaped quotes, and bounds nesting and input length', () => {
  expect(
    matchesTagQuery(
      parseTagQuery(String.raw`"AND" OR "a\"b"`),
      new Set(['a"b']),
    ),
  ).toBe(true);
  expect(tagId('  Release   Plan  ')).toBe('release plan');
  expect(() => parseTagQuery('NOT '.repeat(51) + 'video')).toThrow();
  expect(() => parseTagQuery('a'.repeat(2001))).toThrow();
});

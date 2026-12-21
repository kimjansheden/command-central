import { tagId } from './tags';

export type TagQuery =
  | { kind: 'tag'; value: string }
  | { kind: 'not'; value: TagQuery }
  | { kind: 'and' | 'or'; left: TagQuery; right: TagQuery }
  | null;
type Token = { kind: 'tag' | 'and' | 'or' | 'not' | '(' | ')'; value: string };

/** Quotes preserve spaces and operator names; backslash escapes quotes and backslashes. */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\s*("(?:\\.|[^"\\])*"|[()]|[^\s()"]+)/guy;
  let position = 0;
  while (source.slice(position).trim()) {
    pattern.lastIndex = position;
    const match = pattern.exec(source);
    if (!match)
      throw new Error(
        'Avsluta citerade taggnamn med ett dubbelt citationstecken.',
      );
    position = pattern.lastIndex;
    const raw = match[1]!;
    if (raw.startsWith('"')) {
      const value = raw.slice(1, -1).replace(/\\(["\\])/gu, '$1');
      if (!value.trim()) throw new Error('Ett taggnamn får inte vara tomt.');
      tokens.push({ kind: 'tag', value: tagId(value) });
    } else {
      const word = raw.toLowerCase();
      const kind = ['and', 'or', 'not', '(', ')'].includes(word)
        ? (word as Token['kind'])
        : 'tag';
      tokens.push({ kind, value: kind === 'tag' ? tagId(raw) : word });
    }
  }
  return tokens;
}

/** Parses bounded expressions without eval: NOT > AND > OR. Adjacent terms imply AND. */
export function parseTagQuery(source: string): TagQuery {
  if (source.length > 2000)
    throw new Error('Taggfiltret får innehålla högst 2 000 tecken.');
  const tokens = tokenize(source);
  let position = 0;
  let depth = 0;
  const unary = (): TagQuery => {
    if (++depth > 50)
      throw new Error('Taggfiltret har för många nästlade uttryck.');
    const token = tokens[position++];
    if (!token) throw new Error('Skriv en tagg efter operatorn.');
    let result: TagQuery;
    if (token.kind === 'not') result = { kind: 'not', value: unary() };
    else if (token.kind === '(') {
      result = or();
      if (tokens[position++]?.kind !== ')')
        throw new Error('En avslutande parentes saknas.');
    } else if (token.kind === 'tag')
      result = { kind: 'tag', value: token.value };
    else
      throw new Error('En tagg, NOT eller en inledande parentes förväntades.');
    depth--;
    return result;
  };
  const and = (): TagQuery => {
    let result = unary();
    while (
      position < tokens.length &&
      tokens[position]!.kind !== 'or' &&
      tokens[position]!.kind !== ')'
    ) {
      if (tokens[position]!.kind === 'and') position++;
      result = { kind: 'and', left: result, right: unary() };
    }
    return result;
  };
  const or = (): TagQuery => {
    let result = and();
    while (tokens[position]?.kind === 'or') {
      position++;
      result = { kind: 'or', left: result, right: and() };
    }
    return result;
  };
  if (!tokens.length) return null;
  const result = or();
  if (position !== tokens.length)
    throw new Error('En parentes eller operator står på fel plats.');
  return result;
}

/** Evaluates only normalized tag identities; tag data is never interpreted as executable code. */
export function matchesTagQuery(
  query: TagQuery,
  tags: ReadonlySet<string>,
): boolean {
  if (!query) return true;
  if (query.kind === 'tag') return tags.has(query.value);
  if (query.kind === 'not') return !matchesTagQuery(query.value, tags);
  if (query.kind === 'and')
    return (
      matchesTagQuery(query.left, tags) && matchesTagQuery(query.right, tags)
    );
  return (
    matchesTagQuery(query.left, tags) || matchesTagQuery(query.right, tags)
  );
}

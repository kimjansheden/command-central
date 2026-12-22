import type { Chat } from '../types';
import type { BrowserView } from './render';
import { statusKey } from './statusFilter';
import { chatProvider } from '../shared/provider';
import { matchesTagQuery } from '../shared/tagQuery';
import {
  matchesSearch,
  searchTerms,
  metadataSearchRank,
} from '../shared/search';
/** Combines metadata and indexed content matches; selection remains independent of project filters and pages. */
export function filteredChats(view: BrowserView): Chat[] {
  const group = view.snapshot?.groups.find((item) => item.id === view.groupId);
  const membership = new Set(
    (view.snapshot?.groups ?? []).flatMap((item) => item.chatKeys),
  );
  const familyKeys = new Set(
    (view.snapshot?.groups ?? [])
      .filter((item) => view.selectedGroups.includes(item.id))
      .flatMap((item) => item.chatKeys),
  );
  const terms = searchTerms(view.search);
  let scope = group ? new Set(group.chatKeys) : null;
  if (view.selectedGroups.length > 1) scope = familyKeys;
  if (view.groupId === '__unassigned__')
    scope = new Set(
      (view.snapshot?.chats ?? [])
        .filter((chat) => !membership.has(chat.key))
        .map((chat) => chat.key),
    );
  if (terms.length) scope = null;
  const chats = (view.snapshot?.chats ?? []).filter(
    (chat) =>
      !chat.archived &&
      (!scope || scope.has(chat.key)) &&
      (!view.project || chat.project === view.project) &&
      (!view.source || chatProvider(chat.source) === view.source) &&
      !view.hiddenStatuses.includes(statusKey(chat.status)) &&
      matchesTagQuery(
        view.tagQuery,
        new Set(view.snapshot?.chatTags?.[chat.key] ?? []),
      ) &&
      matchesSearch(
        terms,
        `${chat.title} ${chat.project} ${chat.nativeId}`,
        view.searchMessages ? view.searchMatches?.[chat.key] : undefined,
      ),
  );
  // Title and metadata hits come first; within each group the list keeps its
  // newest-first order, so a hybrid search changes which chats show, not when.
  return terms.length
    ? chats.sort(
        (a, b) => metadataSearchRank(a, terms) - metadataSearchRank(b, terms),
      )
    : chats;
}

import type { SearchResults } from '../types';
import type { BrowserView } from './render';
import { api } from './transport';
import { control } from './dom';
import { layoutChoice } from './workspaceLayout';

// Search is available from every panel; closing a dialog keeps its unsent fields intact.
document.addEventListener('keydown', (event) => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.shiftKey ||
    !(event.ctrlKey || event.metaKey) ||
    event.key.toLowerCase() !== 'f'
  )
    return;
  event.preventDefault();
  for (const dialog of document.querySelectorAll<HTMLDialogElement>(
    'dialog[open]',
  ))
    dialog.close();
  const input = control<HTMLInputElement>('#search');
  input.focus();
  input.select();
});

/** Reports incomplete coverage explicitly while the first build or a retry is in progress. */
function searchStatus(result: SearchResults): string {
  if (result.pending)
    return `Söker i meddelanden · ${result.indexed} av ${result.total} chattar indexerade…`;
  if (result.failed)
    return `Sökning klar · ${result.failed} chattar kunde inte läsas. Rubriker och tidigare index finns kvar.`;
  return `Söker i rubriker, projekt och meddelanden · alla familjer${semanticStatus(result)}`;
}

/** Semantic coverage is reported beside, never instead of, the literal status. */
function semanticStatus({ semantic }: SearchResults): string {
  if (!semantic) return '';
  if (semantic.querying) return ' · liknande innehåll söks fortfarande…';
  if (semantic.unavailable) return ' · semantisk sökning otillgänglig just nu';
  if (semantic.indexed < semantic.total)
    return ` · semantiskt: ${semantic.indexed} av ${semantic.total} chattar`;
  return ' · även liknande innehåll';
}

/** Reads message hits only for an explicitly enabled scope; query generations own cancellation. */
async function readMessageMatches(
  query: string,
  signal: AbortSignal,
): Promise<SearchResults> {
  const response = await api('api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'search', query }),
    signal,
  });
  if (!response.ok) throw new Error('Search unavailable');
  return (await response.json()) as SearchResults;
}

/**
 * Metadata filters immediately; opted-in transcript matches follow after a short typing pause.
 * Each query owns its request and progress polling. Aborted or older responses
 * cannot replace newer results, and searching never invokes send or open.
 */
export function wireLiveSearch(
  view: BrowserView,
  render: () => void,
  remember: (searchMessages: boolean) => void,
): () => void {
  const input = control<HTMLInputElement>('#search');
  const messages = control<HTMLInputElement>('#search-messages');
  const status = control('#search-status');
  let timer = 0;
  let generation = 0;
  let request: AbortController | undefined;

  async function search(query: string, version: number): Promise<void> {
    request = new AbortController();
    try {
      const result = await readMessageMatches(query, request.signal);
      if (version !== generation) return;
      const matches = Object.fromEntries(
        result.matches.map((match) => [match.key, match.snippet]),
      );
      const semantic = Object.fromEntries(
        result.matches
          .filter((match) => match.semantic)
          .map((match) => [match.key, true as const]),
      );
      status.textContent = searchStatus(result);
      if (
        JSON.stringify([matches, semantic]) !==
        JSON.stringify([view.searchMatches, view.semanticMatches])
      ) {
        view.searchMatches = matches;
        view.semanticMatches = semantic;
        render();
      }
      if (result.pending || result.semantic?.querying)
        timer = window.setTimeout(() => {
          void search(query, version);
        }, 1000);
    } catch {
      if (version !== generation) return;
      status.textContent =
        'Meddelandesökningen är otillgänglig. Träffar i rubrik och projekt visas.';
    }
  }

  function refresh(): void {
    window.clearTimeout(timer);
    request?.abort();
    const version = ++generation;
    status.textContent = view.search.trim()
      ? view.searchMessages
        ? 'Söker i meddelanden…'
        : 'Söker i chattnamn och projekt'
      : '';
    if (!view.search.trim() || !view.searchMessages) return;
    timer = window.setTimeout(() => {
      void search(view.search.trim(), version);
    }, 180);
  }

  function updateQuery(): void {
    view.search = input.value;
    view.searchMessages = messages.checked;
    view.searchMatches = {};
    view.semanticMatches = {};
    view.page = 0;
    render();
    refresh();
  }
  input.oninput = updateQuery;
  messages.onchange = () => {
    updateQuery();
    remember(messages.checked);
  };
  return refresh;
}

/** Applies the remembered choice to search message content too, once the stored settings are read. */
export function restoreSearchScope(view: BrowserView): void {
  view.searchMessages = layoutChoice(
    'searchMessages',
    view.snapshot?.dashboardLayout,
  );
  control<HTMLInputElement>('#search-messages').checked = view.searchMessages;
}

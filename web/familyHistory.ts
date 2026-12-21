import type { FamilyChange } from '../types';
import { text } from './dom';

const ACTORS = { user: 'Användare', agent: 'Agent', unknown: 'Okänd' };
const ACTIONS: Record<string, string> = {
  'move-chats': 'Flytt',
  'save-group': 'Spara familj',
  'merge-groups': 'Slå ihop familjer',
  'delete-group': 'Ta bort familj',
  'delete-groups': 'Ta bort familjer',
  'rename-group': 'Byt familjenamn',
  'external-change': 'Ändring upptäckt utanför serveråtgärd',
};

/** Shows the declared client and the complete per-chat journal; missing historical evidence stays unknown. */
export function chatHistoryCell(
  chatKey: string,
  history: FamilyChange[] = [],
): HTMLTableCellElement {
  const cell = text('td', '');
  cell.className = 'family-history';
  const changes = history
    .filter((change) => change.chatKey === chatKey)
    .toReversed();
  const latest = changes[0];
  if (!latest) {
    cell.append(text('span', 'Historik saknas'));
    return cell;
  }
  const details = text('details', '');
  details.dataset.historyKey = chatKey;
  details.open =
    document.querySelector<HTMLDetailsElement>(
      `details[data-history-key="${CSS.escape(chatKey)}"]`,
    )?.open ?? false;
  const summary = text('summary', `${ACTORS[latest.actor]} · ${latest.client}`);
  summary.title = 'Visa familjens ändringshistorik för chatten';
  details.append(summary);
  const list = text('ol', '');
  for (const change of changes) {
    const action =
      change.trigger === 'drag-drop'
        ? 'Dra och släpp'
        : change.trigger === 'provider-create'
          ? 'Ny chatt'
          : (ACTIONS[change.action] ?? change.action);
    const when = new Date(change.atMs).toLocaleString('sv-SE');
    list.append(
      text(
        'li',
        `${when} · ${ACTORS[change.actor]} · ${change.client} · ${action}: ${change.from?.name ?? 'Utan familj'} → ${change.to?.name ?? 'Utan familj'}`,
      ),
    );
  }
  details.append(list);
  cell.append(
    details,
    text('small', new Date(latest.atMs).toLocaleString('sv-SE')),
  );
  return cell;
}

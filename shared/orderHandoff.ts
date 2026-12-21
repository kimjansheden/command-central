import { ORDER_LABELS, type Order, type OrdersView } from './orders';
import { redactSecrets } from './secretText';

/** What the register supplies for a handoff: the order's owners and its reminder receipts. */
export type HandoffContext = Pick<OrdersView, 'owners' | 'receipts'>;

export type OrderHandoff = {
  /** Plain text that works as the first message of a new chat. */
  text: string;
  /** One line per field that lost values to secret omission; never the values themselves. */
  omitted: string[];
};

const SOURCE_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };

/** UTC keeps the text identical wherever it is copied and lets the format be tested exactly. */
function moment(valueMs: number): string {
  return valueMs
    ? `${new Date(valueMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`
    : 'saknas';
}

/** An owner key is `source:id`; a chat that has left the inventory is still named from its key. */
function ownerLabel(key: string, owners: HandoffContext['owners']): string {
  const owner = owners.find((candidate) => candidate.key === key);
  if (owner)
    return `${owner.title} (${SOURCE_NAMES[owner.source]}-chatt, id ${owner.nativeId})`;
  const [source = '', ...id] = key.split(':');
  const name = SOURCE_NAMES[source as keyof typeof SOURCE_NAMES];
  return name ? `${name}-chatt, id ${id.join(':')}` : `chatt ${key}`;
}

/** Format the order's substantive sections and record any redactions. */
function orderContent(
  order: Order,
  clean: (field: string, value: string) => string,
): string[] {
  const lines: string[] = [
    '',
    '## Beställningen',
    clean('Beställningstext', order.request),
    '',
    '## Leveranskriterier',
    clean('Leveranskriterier', order.criteria) || 'Inte angivna.',
  ];
  if (order.requirements.length)
    lines.push(
      '',
      '## Delbeställningar',
      ...order.requirements.map(
        (part, index) => `${index + 1}. ${clean('Delbeställning', part)}`,
      ),
    );
  lines.push(
    '',
    '## Bedömning',
    clean('Bedömning', order.assessment) || 'Ingen bedömning registrerad.',
    '',
    '## Nästa steg',
    clean('Nästa steg', order.remaining) || 'Inte angivet.',
  );
  if (order.evidence.length)
    lines.push(
      '',
      '## Kvitton och leveransevidens',
      ...order.evidence.map(
        (item) =>
          `- ${item.verification}: ${clean('Evidens', item.label)} · ${clean('Evidens', item.ref)}`,
      ),
    );
  return lines;
}

/**
 * Builds a self-contained handoff text from one order's registered content.
 * Only registered order fields are copied: the order text, criteria, parts,
 * assessment, next step, evidence and the reminder history's status lines.
 * Reminder prompts and file paths, deep links and the quoted chat messages
 * behind the order are never copied, and secret-like values inside the copied
 * fields are replaced and reported in `omitted`. Pure: no registry or DOM access.
 */
export function orderHandoffText(
  order: Order,
  context: HandoffContext,
): OrderHandoff {
  const omitted: string[] = [];
  const clean = (field: string, value: string): string => {
    const result = redactSecrets(value);
    if (result.omitted.length)
      omitted.push(
        `${field}: ${result.omitted.length} värde${result.omitted.length === 1 ? '' : 'n'} (${[...new Set(result.omitted)].join(', ')})`,
      );
    return result.text;
  };
  const owners = order.owners.map((key) =>
    clean('Ägare', ownerLabel(key, context.owners)),
  );
  const lines: string[] = [
    owners.length
      ? `Den här beställningen lämnas över från en tidigare ägare: ${owners.join('; ')}. Ta över arbetet utifrån texten nedan.`
      : 'Den här beställningen lämnas över utan registrerad tidigare ägare. Ta över arbetet utifrån texten nedan.',
    '',
    `# ${clean('Titel', order.title)}`,
    '',
    `Beställnings-id: ${order.id}`,
    `Status: ${ORDER_LABELS[order.status]}`,
    `Beställd: ${moment(order.requestedAtMs)}`,
    `Senast bedömd: ${moment(order.checkedAtMs)}`,
    `Senaste leveranssignal: ${moment(order.progressAtMs)}`,
    `Senast ändrad i registret: ${moment(order.updatedAtMs)} (revision ${order.revision})`,
  ];
  const area = clean('Område', order.group || order.project);
  if (area) lines.push(`Område: ${area}`);
  lines.push(
    `Tidigare ägare: ${owners.join('; ') || 'saknas'}`,
    ...orderContent(order, clean),
  );
  const reminders = context.receipts.filter((receipt) =>
    receipt.orderIds.includes(order.id),
  );
  if (reminders.length)
    lines.push(
      '',
      '## Påminnelser till ägaren',
      ...reminders.map(
        (receipt) =>
          `- ${moment(receipt.createdAtMs)}: ${receipt.status} till ${clean('Påminnelseägare', ownerLabel(receipt.ownerKey, context.owners))}`,
      ),
    );
  if (omitted.length)
    lines.push(
      '',
      '## Utelämnat ur kopian',
      'Värden som liknar hemligheter är ersatta med markören och finns bara i registret:',
      ...omitted.map((entry) => `- ${entry}`),
    );
  return { text: `${lines.join('\n')}\n`, omitted };
}

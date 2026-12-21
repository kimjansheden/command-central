import type { Chat, ThreadUsage, UsagePart } from '../types';
import { text } from './dom';

const number = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 });
function amount(n: number | null, unit: string) {
  return n === null
    ? '– ' + unit
    : (n > 0 && n < 0.01 ? '<0,01' : number.format(n)) + ' ' + unit;
}
function when(s: number) {
  return new Date(s * 1000).toLocaleString('sv-SE', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
function line(
  parts: UsagePart[],
  codex: boolean,
  now: number,
  reset: number | null,
) {
  function sum(field: 'credits' | 'usd' | 'weekly') {
    if (parts.some((p) => p[field] === null)) return null;
    return parts.reduce((n, p) => n + (p[field] ?? 0), 0);
  }
  return [
    ...(codex ? [amount(sum('credits'), 'cr')] : []),
    amount(sum('usd'), 'USD API'),
    amount(reset && now < reset ? sum('weekly') : null, '% av veckan'),
  ].join(' · ');
}

export function usageSummary(chat: Chat) {
  const u = chat.usage;
  if (!u) return [];
  const count = u.parts.filter((p) => p.depth > 0).length;
  const label = text(
    'span',
    '≈ ' +
      line(
        u.parts,
        chat.source.startsWith('codex'),
        Date.now() / 1000,
        u.reset,
      ),
  );
  label.className = 'thread-usage';
  if (count)
    label.append(
      text(
        'span',
        ' inkl. ' + count + ' undertråd' + (count === 1 ? '' : 'ar'),
      ),
    );
  if (u.fallback) label.append(text('span', ' · reservpris'));
  label.title =
    'Uppskattning till ' + when(u.asOf) + '. Öppna läsvyn för uppdelning.';
  return [label];
}

function explanation(u: ThreadUsage, codex: boolean) {
  const window =
    u.reset && u.observed && Date.now() / 1000 < u.reset
      ? 'Veckan till ' +
        when(u.observed) +
        ', återställs ' +
        when(u.reset) +
        '. Andelen uppskattas från kontots användning viktad efter lokala ' +
        (codex ? 'credits' : 'tokens') +
        '.'
      : 'Aktuellt veckounderlag saknas.';
  return [
    'Trådens totala användning till ' +
      when(u.asOf) +
      '. USD är en uppskattning till ordinarie API-pris. Fakturering kan skilja sig.',
    window,
    u.fallback ? 'Reservpris för credits på minst en modell.' : '',
    'Streck betyder att underlag saknas.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Preserve disclosure state and selection across live message refreshes. */
export function renderThreadUsage(chat?: Chat) {
  const host = document.getElementById('reader-usage');
  if (!host) return;
  const u = chat?.usage;
  if (!u || !chat) {
    host.replaceChildren();
    host.hidden = true;
    return;
  }
  const previous = host.querySelector('details');
  const key =
    chat.key +
    '|' +
    u.asOf +
    '|' +
    Boolean(u.reset && Date.now() / 1000 < u.reset);
  if (previous?.dataset.version === key) return;
  const details = document.createElement('details');
  details.open = !!previous?.open && previous.dataset.chat === chat.key;
  details.dataset.chat = chat.key;
  details.dataset.version = key;
  const summary = text('summary', '');
  summary.append(...usageSummary(chat));
  details.append(summary);
  const codex = chat.source.startsWith('codex');
  const now = Date.now() / 1000;
  for (const p of u.parts) {
    const row = text('div', '');
    row.className = 'usage-part';
    const name = p.depth ? 'Undertråd ' + p.id.slice(-10) : 'Egen användning';
    const title = text('strong', name);
    title.title = p.id;
    title.style.paddingInlineStart = Math.min(p.depth, 4) * 0.55 + 'rem';
    row.append(
      title,
      text('span', line([p], codex, now, u.reset)),
      text('small', number.format(p.tokens) + ' tokens'),
    );
    details.append(row);
  }
  details.append(text('p', explanation(u, codex)));
  host.replaceChildren(details);
  host.hidden = false;
}

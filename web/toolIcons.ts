import type { ToolCall } from '../types';

/**
 * The icon in front of each step of an agent's activity. The outlines are
 * from the Lucide icon set (ISC licence), drawn inline so that the bundled
 * app shows them without loading anything.
 */

const FILE =
  '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>';

const ICONS = {
  activity:
    '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  edit: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  read: `${FILE}<path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>`,
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  web: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  agent:
    '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  tasks:
    '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  image:
    '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  connector:
    '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
} as const;

export type IconName = keyof typeof ICONS;

// The first rule whose pattern matches the call's name decides; names are the providers' own.
const BY_NAME: readonly (readonly [RegExp, IconName])[] = [
  [/^(kommando|bash|powershell|shell|exec)/i, 'terminal'],
  [/todo/i, 'tasks'],
  [/(edit|write|patch)|^filändring$/i, 'edit'],
  [/^(read|view)|^bild$/i, 'read'],
  [/^(web|webbsökning)/i, 'web'],
  [/(search|grep|glob|find)/i, 'search'],
  [/^(agent|task$|sendmessage|workflow)/i, 'agent'],
  [/(task|plan)/i, 'tasks'],
  [/(image|screenshot)/i, 'image'],
  [/^mcp__|\./, 'connector'],
];

/** The icon for one call: an edit by what it does, anything else by its name. */
export function toolIconName(tool: ToolCall): IconName {
  if (tool.diff) return 'edit';
  return BY_NAME.find(([pattern]) => pattern.test(tool.name))?.[1] ?? 'tool';
}

/** A decorative inline icon; the text beside it carries the meaning. */
export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('reader-icon', `reader-icon-${name}`);
  svg.innerHTML = ICONS[name];
  return svg;
}

export const extraNames = {
  grok: 'Grok Build',
  'grok-bot': 'Grok Bot',
  antigravity: 'Antigravity',
  kimi: 'Kimi Code',
  muse: 'Muse Code',
} as const;
export type ExtraSource = keyof typeof extraNames;
export function extraSource(name: string): name is ExtraSource {
  return Object.hasOwn(extraNames, name);
}

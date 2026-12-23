import { z } from 'zod';

/**
 * How the bridge and the Codex launcher take a Daybreak choice and answer for it. Codex records
 * which program each turn ran with, so they can say whether the choice was used.
 */

/** The arguments for a choice, none when none is made. */
export function daybreakArguments(daybreak: boolean | undefined): string[] {
  return daybreak === undefined ? [] : ['--daybreak', daybreak ? 'on' : 'off'];
}

export const DaybreakOutcome = z.enum([
  'applied',
  'not-applied',
  'unconfirmed',
]);

const NOTES = {
  applied: undefined,
  'not-applied': 'Codex använde inte chattens Daybreak-val.',
  unconfirmed:
    'Det gick inte att bekräfta att Codex använde chattens Daybreak-val.',
};

/** What the operator should know about a turn that ran, or undefined when it ran as chosen. */
export function daybreakNote(
  outcome: z.infer<typeof DaybreakOutcome> | undefined,
): string | undefined {
  return outcome && NOTES[outcome];
}

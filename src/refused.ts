/** A request refused before anything was done. The message is written for the operator. */
export class Refused extends Error {}

/** The refusals of a choice that the provider's catalog does not offer. */
export const choiceUnavailable = () =>
  new Refused(
    'Modellen eller nivån är inte tillgänglig. Välj på nytt och försök igen. Inget skickades.',
  );
export const daybreakUnavailable = () =>
  new Refused(
    'Modellen har inte Daybreak. Välj en annan modell eller stäng av Daybreak. Inget skickades.',
  );

/** The request names a family that has been removed. */
export const familyNotFound = () =>
  new Refused('Familjen finns inte längre. Läs om listan och försök igen.');

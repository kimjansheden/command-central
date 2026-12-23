/** The parts of a catalog entry that identify a model. */
export type CatalogModel = {
  id: string;
  /** The full model id that a provider's alias stands for, which is what its apps store. */
  resolvesTo?: string | undefined;
};

/**
 * Finds a model by its catalog id or by the full id it stands for. A provider can
 * list the same model twice, once as its default; the entry that names it wins.
 */
export function findModel<T extends CatalogModel>(
  models: readonly T[],
  id: string | null | undefined,
): T | undefined {
  if (!id) return undefined;
  const same = models.filter((entry) => entry.resolvesTo === id);
  return (
    models.find((entry) => entry.id === id) ??
    same.find((entry) => entry.id !== 'default') ??
    same[0]
  );
}

/**
 * The Daybreak choice that goes with a message: the one made, or off when the chat has it on and
 * runs on a model without it, which Codex would refuse. Undefined leaves the chat's choice alone.
 */
export function daybreakFor(
  model: { daybreak?: boolean | undefined } | undefined,
  stored: boolean | null | undefined,
  chosen?: boolean,
): boolean | undefined {
  return chosen ?? (stored && model && !model.daybreak ? false : undefined);
}

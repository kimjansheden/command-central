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

export interface BuildingSearchItem {
  id: string;
  name: string;
  address: string;
}

/** Normalise only for comparison; the original building records stay untouched. */
export function normalizeBuildingQuery(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .toLowerCase()
    .replace(/(\d)號/g, '$1');
}

/** A street-number query must not stop in the middle of a longer number (1 號 ≠ 16 號). */
function includesWithNumberBoundaries(text: string, query: string): boolean {
  let start = 0;
  while (start <= text.length - query.length) {
    const index = text.indexOf(query, start);
    if (index < 0) return false;
    const before = text[index - 1] ?? '';
    const after = text[index + query.length] ?? '';
    const leftValid = !/^\d/.test(query) || !/\d/.test(before);
    const rightValid = !/\d$/.test(query) || !/\d/.test(after);
    if (leftValid && rightValid) return true;
    start = index + 1;
  }
  return false;
}

/**
 * Wording of the open follow-up tasks a building carries, keyed by building id.
 * The caller decides what goes in here — in the app it is only what the signed-in
 * person can already read in 待跟進, so searching cannot reveal more than that tab.
 */
export type TaskTextByBuilding = ReadonlyMap<string, readonly string[]>;

/**
 * Filter by name, address or — when the caller supplies it — the wording of the
 * building's open tasks. Buildings are never merged and their order never changes.
 */
export function filterBuildings<T extends BuildingSearchItem>(
  buildings: readonly T[],
  query: string,
  taskText?: TaskTextByBuilding,
): T[] {
  const normalizedQuery = normalizeBuildingQuery(query);
  if (!normalizedQuery) return [...buildings];

  return buildings.filter(building =>
    includesWithNumberBoundaries(normalizeBuildingQuery(building.name), normalizedQuery)
    || includesWithNumberBoundaries(normalizeBuildingQuery(building.address), normalizedQuery)
    || (taskText?.get(building.id) ?? []).some(text =>
      includesWithNumberBoundaries(normalizeBuildingQuery(text), normalizedQuery)));
}

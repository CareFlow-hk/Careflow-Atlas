import { filterBuildings, normalizeBuildingQuery } from '../domain/buildingSearch';
import type { PlaceResult } from './placeSearch';

/**
 * Local place candidates for the member trial preview, and nothing else.
 *
 * The preview switches the formal address service off, so the add-building panel there has no
 * search to offer. This list stands in for it **only in the demo**: every name and address below
 * is invented — none of them is a real building, and none is shaped like a row an address service
 * could return — and resolving a query never leaves the browser. No `fetch`, no
 * `/api/place-search`, no provider module: the formal path in `placeSearch.ts` is untouched and
 * is not even imported at run time (the import above is types only).
 *
 * A candidate is a place to look at, not a record. Picking one goes through the panel's ordinary
 * path — choose, locate on the map, confirm the name and position, press 新增大廈 — and nothing
 * is saved until the person presses that button.
 */

/** One row of the bundled list, in the shape the formal service's fields are read in. */
export interface DemoPlaceRow {
  id: string;
  name: string;
  /** An invented street; never a real one. */
  street: string;
  /** Start door number — the formal service's `BuildingNoFrom`. */
  buildingNoFrom: string;
  /** End door number of a range — the formal service's `BuildingNoTo`. Read and shown with the start number, never on its own. */
  buildingNoTo?: string;
  lng: number;
  lat: number;
}

/**
 * The bundled candidates. Fictional names and addresses in the style of the demo district
 * (`src/data/districtDemo.ts`), which is also why none of these names is one of its buildings.
 *
 * The positions are spots in that district's map area, each at least 60 m from every demo
 * building and from every other candidate, so one candidate never lands on a building already on
 * the atlas or on another candidate someone has just saved. Checked against the basemap tile the
 * app fetches on 2026-12-29: each spot sits inside a building outline of its own, so the panel
 * has a shape to offer. If the basemap changes, the panel simply falls back to its default block
 * and the person can still drag it into shape.
 */
export const DEMO_PLACES: readonly DemoPlaceRow[] = [
  // Two candidates share a name on purpose: a name is not an address, so both are real places.
  { id: 'demo-01', name: '硯星樓', street: '虛構街', buildingNoFrom: '3', lng: 114.138865, lat: 22.287893 },
  { id: 'demo-02', name: '硯星樓', street: '虛構街', buildingNoFrom: '5', lng: 114.140149, lat: 22.286585 },
  { id: 'demo-03', name: '渡蘆樓', street: '虛構街', buildingNoFrom: '7', buildingNoTo: '9', lng: 114.141067, lat: 22.285451 },
  { id: 'demo-04', name: '澄嶼樓', street: '虛構街', buildingNoFrom: '18', lng: 114.142673, lat: 22.285026 },
  { id: 'demo-05', name: '予晴樓', street: '演示里', buildingNoFrom: '2', lng: 114.139683, lat: 22.285312 },
  { id: 'demo-06', name: '嶼禾樓', street: '演示里', buildingNoFrom: '12', lng: 114.141346, lat: 22.287414 },
  { id: 'demo-07', name: '霧川樓', street: '演示里', buildingNoFrom: '20', buildingNoTo: '22', lng: 114.141625, lat: 22.285284 },
  { id: 'demo-08', name: '予晴樓', street: '演示里', buildingNoFrom: '26', lng: 114.143330, lat: 22.288302 },
];

/** What the demo search box suggests. Both examples are rows of the list above. */
export const DEMO_SEARCH_PLACEHOLDER = '例如：硯星樓、虛構街 3 號';

/**
 * The full address as the panel shows it. A range is read with its start number — `7–9 號`,
 * never `9 號` — and every address says outright that it is made up.
 */
export function demoPlaceAddress(row: DemoPlaceRow): string {
  const from = row.buildingNoFrom.trim();
  const to = row.buildingNoTo?.trim();
  return `${row.street.trim()} ${to && to !== from ? `${from}–${to}` : from} 號 · 虛構地址`;
}

/** Two rows are one candidate only when the whole address and the position are the same; the name is not part of it. */
function candidateKey(place: PlaceResult): string {
  return `${normalizeBuildingQuery(place.address)}|${place.lng},${place.lat}`;
}

/**
 * The list as candidates, in list order, without rows that repeat a full address at the same
 * position. The same name at another door number, or the same address somewhere else, are
 * different places and both stay (CLAUDE.md §4, 2026-11-03).
 */
export function demoPlaceCandidates(rows: readonly DemoPlaceRow[]): PlaceResult[] {
  const seen = new Set<string>();
  return rows
    .map(row => ({ id: row.id, name: row.name, address: demoPlaceAddress(row), lng: row.lng, lat: row.lat }))
    .filter(place => {
      const key = candidateKey(place);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * Resolve a query against the local list. An empty query offers nothing at all — no candidates,
 * and nothing for the panel to report as 「找不到」. Every other query goes through the same
 * filter the building list uses, so there is one normalisation and one door-number rule here
 * rather than a second set.
 */
export function searchDemoPlaces(rows: readonly DemoPlaceRow[], query: string): PlaceResult[] {
  if (!normalizeBuildingQuery(query)) return [];
  return filterBuildings(demoPlaceCandidates(rows), query);
}

/**
 * The search the add-building panel is handed in demo mode. Local and immediate, but it keeps
 * the request discipline of the formal one (CLAUDE.md §4, 2026-11-03): every call takes the next
 * ticket, and an answer whose ticket is no longer the newest comes back empty instead of being
 * applied to newer input. The panel's own guard still decides what the box shows; this is the
 * same rule one layer down, so a superseded answer cannot even reach it.
 */
export function createDemoPlaceSearch(rows: readonly DemoPlaceRow[] = DEMO_PLACES): (query: string) => Promise<PlaceResult[]> {
  let ticket = 0;
  return async query => {
    const mine = ++ticket;
    // Handed back on the next tick, like any answer that has to reach a caller: by then a newer
    // request may own the input.
    await Promise.resolve();
    return mine === ticket ? searchDemoPlaces(rows, query) : [];
  };
}

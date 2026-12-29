import { describe, expect, it, vi } from 'vitest';
import { districtDemo } from '../data/districtDemo';
import { filterBuildings, normalizeBuildingQuery } from '../domain/buildingSearch';
import { DEMO_PLACES, DEMO_SEARCH_PLACEHOLDER, createDemoPlaceSearch, demoPlaceAddress, demoPlaceCandidates, searchDemoPlaces, type DemoPlaceRow } from './demoPlaces';
import { nearbyBuilding } from './placeSearch';
import { CLOSED, searchBox, showsNothing } from './searchBox';

/*
 * The local candidates the member trial preview offers instead of the address service
 * (`demoPlaces.ts`). What is checked here is that the bundled list is invented and placeable,
 * that a query is filtered by the same rule the building list uses, that a candidate is only
 * dropped when its whole address and position repeat, and that an answer belongs to the request
 * it was asked for. The formal service's own boundary has its own tests in `placeSearch.test.ts`;
 * nothing here touches it.
 */

const elsewhere = { lng: 114.141067, lat: 22.285451 };
const row = (over: Partial<DemoPlaceRow> = {}): DemoPlaceRow => ({ id: 'demo-x', name: '硯星樓', street: '虛構街', buildingNoFrom: '3', lng: 114.138865, lat: 22.287893, ...over });
const ids = (rows: readonly DemoPlaceRow[], query: string) => searchDemoPlaces(rows, query).map(place => place.id);

describe('the bundled list', () => {
  it('is invented: two made-up streets, every address marked as made up', () => {
    expect([...new Set(DEMO_PLACES.map(place => place.street))]).toEqual(['虛構街', '演示里']);
    for (const place of demoPlaceCandidates(DEMO_PLACES)) expect(place.address).toContain('虛構地址');
  });

  it('reuses neither a name nor an address the demo district already has', () => {
    const names = new Set(districtDemo.buildings.map(building => normalizeBuildingQuery(building.name)));
    const addresses = new Set(districtDemo.buildings.map(building => normalizeBuildingQuery(building.address)));
    for (const place of demoPlaceCandidates(DEMO_PLACES)) {
      expect(names.has(normalizeBuildingQuery(place.name))).toBe(false);
      expect(addresses.has(normalizeBuildingQuery(place.address))).toBe(false);
    }
  });

  it('never points at a building the demo district already has', () => {
    const existing = districtDemo.buildings.map(building => ({ id: building.id, name: building.name, lng: building.coordinates.lng, lat: building.coordinates.lat }));
    for (const place of demoPlaceCandidates(DEMO_PLACES)) expect(nearbyBuilding(place, existing)).toBeUndefined();
  });

  it('is a list of complete rows, each with an id of its own', () => {
    expect(new Set(DEMO_PLACES.map(place => place.id)).size).toBe(DEMO_PLACES.length);
    for (const place of DEMO_PLACES) {
      expect(place.name.trim()).not.toBe('');
      expect(place.street.trim()).not.toBe('');
      expect(place.buildingNoFrom.trim()).not.toBe('');
      expect(Number.isFinite(place.lng)).toBe(true);
      expect(Number.isFinite(place.lat)).toBe(true);
    }
    // No row repeats a full address at the same position, so every row is its own candidate.
    expect(demoPlaceCandidates(DEMO_PLACES)).toHaveLength(DEMO_PLACES.length);
  });

  it('reads a door-number range from its start number', () => {
    for (const place of DEMO_PLACES.filter(row => row.buildingNoTo)) {
      expect(Number(place.buildingNoTo)).toBeGreaterThan(Number(place.buildingNoFrom));
      expect(demoPlaceAddress(place)).toContain(`${place.buildingNoFrom}–${place.buildingNoTo}`);
    }
  });

  it('keeps two candidates that share a name but not a door number', () => {
    const found = searchDemoPlaces(DEMO_PLACES, '硯星樓');
    expect(found.map(place => place.id)).toEqual(['demo-01', 'demo-02']);
    expect(new Set(found.map(place => place.address)).size).toBe(2);
  });

  it('suggests only examples that are rows of the list', () => {
    const [name, address] = DEMO_SEARCH_PLACEHOLDER.replace('例如：', '').split('、');
    expect(searchDemoPlaces(DEMO_PLACES, name).map(place => place.id)).toEqual(['demo-01', 'demo-02']);
    expect(searchDemoPlaces(DEMO_PLACES, address).map(place => place.id)).toEqual(['demo-01']);
  });
});

describe('filtering a query', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b', name: '渡蘆樓', buildingNoFrom: '7', buildingNoTo: '9', ...elsewhere })];

  it('matches a name or an address whatever the spacing or character width', () => {
    expect(ids(rows, '硯星樓')).toEqual(['a']);
    expect(ids(rows, ' 硯 星 樓 ')).toEqual(['a']);
    expect(ids(rows, '虛構街')).toEqual(['a', 'b']);
    expect(ids(rows, '虛構街３號')).toEqual(['a']);
  });

  it('uses the building list number rule, so 3 號 is not 13 號', () => {
    const numbered = [row({ id: 'three' }), row({ id: 'thirteen', buildingNoFrom: '13', ...elsewhere })];
    expect(ids(numbered, '3')).toEqual(['three']);
    expect(ids(numbered, '3 號')).toEqual(['three']);
    expect(ids(numbered, '13')).toEqual(['thirteen']);
    expect(ids(numbered, '虛構街 13 號')).toEqual(['thirteen']);
  });

  it('is the building list filter itself, not a second set of rules', () => {
    const candidates = demoPlaceCandidates(rows);
    for (const query of ['硯星', '虛構街', '3', '7', '13', '不存在']) {
      expect(searchDemoPlaces(rows, query)).toEqual(filterBuildings(candidates, query));
    }
  });

  it('keeps the order of the list', () => {
    expect(ids(DEMO_PLACES, '虛構街')).toEqual(['demo-01', 'demo-02', 'demo-03', 'demo-04']);
    expect(ids(DEMO_PLACES, '樓')).toHaveLength(DEMO_PLACES.length);
  });

  it('offers nothing for an empty query', () => {
    expect(searchDemoPlaces(rows, '')).toEqual([]);
    expect(searchDemoPlaces(rows, '   ')).toEqual([]);
    expect(searchDemoPlaces(rows, '　')).toEqual([]);
    // The building list would offer everything for an empty query; the demo offers nothing.
    expect(filterBuildings(demoPlaceCandidates(rows), '')).toHaveLength(rows.length);
  });

  it('offers nothing when nothing matches', () => {
    expect(ids(rows, '不存在的大廈')).toEqual([]);
  });
});

describe('a door-number range', () => {
  it('is shown with its start number', () => {
    expect(demoPlaceAddress(row({ buildingNoFrom: '7', buildingNoTo: '9' }))).toBe('虛構街 7–9 號 · 虛構地址');
    expect(ids([row({ id: 'range', buildingNoFrom: '7', buildingNoTo: '9' })], '7')).toEqual(['range']);
  });

  it('is shown as a single number when it ends where it starts', () => {
    expect(demoPlaceAddress(row({ buildingNoFrom: '7', buildingNoTo: '7' }))).toBe('虛構街 7 號 · 虛構地址');
  });
});

describe('one candidate per full address and position', () => {
  it('drops a row that repeats a full address at the same position', () => {
    const rows = [row({ id: 'first' }), row({ id: 'again' })];
    expect(demoPlaceCandidates(rows)).toEqual([{ id: 'first', name: '硯星樓', address: '虛構街 3 號 · 虛構地址', lng: 114.138865, lat: 22.287893 }]);
    expect(ids(rows, '硯星樓')).toEqual(['first']);
  });

  it('keeps the same name at another door number', () => {
    const rows = [row({ id: 'three' }), row({ id: 'five', buildingNoFrom: '5', ...elsewhere })];
    expect(ids(rows, '硯星樓')).toEqual(['three', 'five']);
  });

  it('keeps the same address at another position', () => {
    const rows = [row({ id: 'here' }), row({ id: 'there', ...elsewhere })];
    expect(ids(rows, '虛構街 3 號')).toEqual(['here', 'there']);
  });

  it('keeps the same name and address at another position', () => {
    const rows = [row({ id: 'here' }), row({ id: 'there', ...elsewhere })];
    expect(demoPlaceCandidates(rows)).toHaveLength(2);
  });

  it('does not let a different name save a repeated address and position', () => {
    const rows = [row({ id: 'first' }), row({ id: 'renamed', name: '渡蘆樓' })];
    expect(demoPlaceCandidates(rows).map(place => place.id)).toEqual(['first']);
  });
});

describe('an answer belongs to the request it was asked for', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b', name: '渡蘆樓', buildingNoFrom: '7', buildingNoTo: '9', ...elsewhere })];

  it('answers each request with its own candidates', async () => {
    const search = createDemoPlaceSearch(rows);
    expect((await search('硯星樓')).map(place => place.id)).toEqual(['a']);
    expect((await search('渡蘆樓')).map(place => place.id)).toEqual(['b']);
  });

  it('drops an answer a newer request has already superseded', async () => {
    const search = createDemoPlaceSearch(rows);
    const stale = search('硯星樓');
    const fresh = search('渡蘆樓');
    expect(await stale).toEqual([]);
    expect((await fresh).map(place => place.id)).toEqual(['b']);
  });

  it('drops a superseded answer even when the same words are asked again', async () => {
    const search = createDemoPlaceSearch(rows);
    const first = search('硯星樓');
    const second = search('硯星樓');
    expect(await first).toEqual([]);
    expect((await second).map(place => place.id)).toEqual(['a']);
  });

  it('never applies an older success to input that has been cleared', async () => {
    const search = createDemoPlaceSearch(rows);
    const stale = search('硯星樓');
    const cleared = search('');
    expect(await stale).toEqual([]);
    expect(await cleared).toEqual([]);
  });

  it('hands the search box nothing for a request the input has moved on from', async () => {
    const search = createDemoPlaceSearch(rows);
    const asked = searchBox(searchBox(CLOSED, { kind: 'typed', words: '硯星樓' }), { kind: 'asked', requestId: 1 });
    const stale = search('硯星樓');
    const retyped = searchBox(asked, { kind: 'typed', words: '渡蘆樓' });
    const fresh = search('渡蘆樓');
    const late = searchBox(retyped, { kind: 'found', requestId: 1, results: await stale });
    expect(late).toEqual(retyped);
    expect(showsNothing(late)).toBe(false);
    // The panel submits the new words before the provider answers, exactly as it does for the formal search.
    const reasked = searchBox(retyped, { kind: 'asked', requestId: 2 });
    const found = searchBox(reasked, { kind: 'found', requestId: 2, results: await fresh });
    expect(found.results.map(place => place.name)).toEqual(['渡蘆樓']);
  });

  it('resolves a query without touching the network', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      expect((await createDemoPlaceSearch()('硯星樓')).length).toBeGreaterThan(0);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

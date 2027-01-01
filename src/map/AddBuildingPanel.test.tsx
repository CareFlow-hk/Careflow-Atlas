import { overlappingBuildings } from './buildingOverlaps';
import { FootprintEditor } from './FootprintEditor';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Map as LibreMap } from 'maplibre-gl';
import { AddBuildingPanel } from './AddBuildingPanel';
import { addressFromTab, buildingInput, fillFromPlace, seedRing, shapeNote } from './addBuildingDraft';
import { defaultFootprintRing } from './mapModel';
import type { FootprintMatch } from './osmFootprint';

const point = { lng: 114.1400376, lat: 22.2867829 };
const ring = [[114.14, 22.2867], [114.1401, 22.2867], [114.1401, 22.2868], [114.14, 22.2868], [114.14, 22.2867]];
const matched: FootprintMatch = { kind: 'contains', ring, osmId: '42', area: 120, distance: 0, large: false, source: 'tile' };
const missed: FootprintMatch = { kind: 'none', reason: '附近沒有建築資料' };
const form = { name: '新大廈', address: '' };
const noop = () => undefined;

describe('adding a building on the map', () => {
  it('takes the matched outline and puts the marker at the middle of it', () => {
    const input = buildingInput(form, { point, match: matched });
    expect(input.footprint).toEqual(ring);
    expect(input.footprintSource).toMatchObject({ kind: 'osm', osmId: '42', match: 'contains' });
    expect(input.coordinates).not.toEqual(point);
  });

  it('keeps a right-clicked spot as it is, with no outline borrowed from a neighbour', () => {
    const input = buildingInput(form, { point, manual: true });
    expect(input.coordinates).toEqual(point);
    expect(input.footprint).toBeUndefined();
    expect(input.footprintSource).toBeUndefined();
  });

  it('stores a blank address as blank, and falls back to the spot when nothing was matched', () => {
    const input = buildingInput(form, { point, match: missed });
    expect(input).toMatchObject({ address: '', coordinates: point });
    expect(input.footprint).toBeUndefined();
  });

  it('starts the editor from the matched outline, the default block, or nothing while still looking', () => {
    expect(seedRing({ point, manual: true })).toEqual(defaultFootprintRing(point));
    expect(seedRing({ point, match: matched })).toEqual(ring);
    // No outline on the basemap is still a shape to draw on, unlike one not yet looked up.
    expect(seedRing({ point, match: missed })).toEqual(defaultFootprintRing(point));
    expect(seedRing({ point })).toBeUndefined();
  });

  it('stores the outline as it was left, and the marker at the middle of it', () => {
    const drawn = [[114.14, 22.2867], [114.1402, 22.2867], [114.1402, 22.2868], [114.14, 22.2868], [114.14, 22.2867]];
    const input = buildingInput(form, { point, match: matched }, { ring: drawn, edited: true });
    expect(input.footprint).toEqual(drawn);
    expect(input.coordinates.lng).toBeGreaterThan(point.lng);
  });

  it('keeps a moved outline as a person’s own reading, not the basemap’s', () => {
    // Untouched, the same ring is still OpenStreetMap's.
    expect(buildingInput(form, { point, match: matched }, { ring, edited: false }).footprintSource)
      .toMatchObject({ kind: 'osm', osmId: '42' });
    // Moved, it is recorded as manual — with the match kept, so what was offered can be traced.
    expect(buildingInput(form, { point, match: matched }, { ring: [...ring], edited: true }).footprintSource)
      .toMatchObject({ kind: 'manual', osmId: '42' });
    // A block drawn where the basemap had nothing is manual with no OSM id to name.
    const block = defaultFootprintRing(point);
    expect(buildingInput(form, { point, match: missed }, { ring: block, edited: false }).footprintSource)
      .toMatchObject({ kind: 'manual' });
    expect(buildingInput(form, { point, manual: true }, { ring: block, edited: false }).footprintSource)
      .not.toHaveProperty('osmId');
  });

  it('says which shape will be stored, so a placeholder is never mistaken for a survey', () => {
    expect(shapeNote({ point, manual: true })).toMatchObject({ check: true });
    expect(shapeNote({ point, manual: true }).text).toContain('預設方塊');
    expect(shapeNote({ point, match: matched }).text).toContain('OpenStreetMap');
    // The shape is adjusted here now, so the note no longer sends anyone to another mode.
    expect(shapeNote({ point, match: missed }).text).not.toContain('調整大廈形狀');
    expect(shapeNote({ point, manual: true }).text).not.toContain('調整大廈形狀');
    expect(shapeNote({ point, match: matched }).text).toContain('拖動');
  });

  it('takes the suggestion on Tab only from a blank naming field', () => {
    const suggestion = { text: '近福滿大廈', name: '福滿大廈', distance: 40 };
    expect(addressFromTab('name', '', suggestion)).toBe('近福滿大廈');
    expect(addressFromTab('address', '   ', suggestion)).toBe('近福滿大廈');
    // Someone typing their own address keeps it; other fields keep ordinary Tab behaviour.
    expect(addressFromTab('address', '第三街 88 號', suggestion)).toBeUndefined();
    expect(addressFromTab('other', '', suggestion)).toBeUndefined();
    expect(addressFromTab('name', '', undefined)).toBeUndefined();
  });

  it('takes a chosen search result over a name already typed', () => {
    const place = { name: '福滿大廈', address: '香港 · 中西區 · 第三街 56', lng: 114.14196, lat: 22.28554 };
    // A search after typing is the later answer, so the result wins both fields.
    expect(fillFromPlace({ name: '我打的大廈', address: '第三街 88 號' }, place)).toEqual({ name: '福滿大廈', address: '香港 · 中西區 · 第三街 56' });
    expect(fillFromPlace({ name: '  ', address: '' }, place)).toEqual({ name: '福滿大廈', address: '香港 · 中西區 · 第三街 56' });
    // A result that knows no address does not wipe one that was typed.
    expect(fillFromPlace({ name: '舊名', address: '第三街 88 號' }, { ...place, address: '' }).address).toBe('第三街 88 號');
  });

  it('offers the name-and-address search only when the server has the switch on', () => {
    const props = { map: {} as LibreMap, buildings: [], onSelectBuilding: noop, onAdd: noop, onCancel: noop };
    expect(renderToStaticMarkup(<AddBuildingPanel {...props} />)).not.toContain('大廈名稱或地址');
    const html = renderToStaticMarkup(<AddBuildingPanel {...props} search={async () => []} />);
    // At the top of the panel, before the instruction to click the map.
    expect(html).toContain('大廈名稱或地址');
    expect(html.indexOf('大廈名稱或地址')).toBeLessThan(html.indexOf('按右鍵'));
  });

  it('offers the right-click on the map in its instructions', () => {
    const props = { map: {} as LibreMap, buildings: [], onSelectBuilding: noop, onAdd: noop, onCancel: noop };
    const html = renderToStaticMarkup(<AddBuildingPanel {...props} />);
    expect(html).toContain('按右鍵');
    expect(html).toContain('地址可以留空');
    // The number is not asked for, and floors are the structure editor's job.
    expect(html).toContain('大廈編號會自動編');
    expect(html).not.toContain('樓層及單位');
  });

  it('keeps the close and add buttons in a fixed action bar, with one scrolling body and a tour slot', () => {
    const props = { map: {} as LibreMap, buildings: [], onSelectBuilding: noop, onAdd: noop, onCancel: noop };
    const html = renderToStaticMarkup(<AddBuildingPanel {...props} search={async () => []} tourDraft={{ query: '硯星樓' }} />);
    // 操作欄常駐在面板最後（標題與操作欄之間只有一個捲動區），導覽插槽也放在固定區。
    expect(html).toContain('<div class="fp-editor__actions">');
    expect(html).toContain('<div data-practice="add"></div>');
    expect(html.indexOf('add-building__body')).toBeLessThan(html.indexOf('fp-editor__actions'));
    expect(html.indexOf('fp-editor__actions')).toBeLessThan(html.indexOf('data-practice="add"'));
    // 草稿的查詢詞預填在搜尋框；名稱／地址要選了點才出現。
    expect(html).toContain('value="硯星樓"');
    expect(html).not.toContain('placeholder="例如：福滿大廈"');
  });
});

// Final-shape checks cover both picking routes; the clicked point is deliberately outside.
describe('final outline collision checks', () => {
  const existing = { id: 'old', name: '合成舊樓', longitude: point.lng, latitude: point.lat, footprint: ring };
  it('rejects an OSM outline covering an existing building even when the pick is outside it', () => {
    const outside = { lng: 114.14015, lat: point.lat };
    const larger = ring.map(([x, y]) => [x > 114.14 ? 114.1402 : x, y]);
    const outline = seedRing({ point: outside, match: { ...matched, ring: larger } });
    expect(overlappingBuildings(outline!, [existing]).map(b => b.id)).toEqual(['old']);
  });
  it('rejects a manually drawn right-click outline, including buildings without stored shapes', () => {
    const input = buildingInput(form, { point, manual: true }, { ring, edited: true });
    expect(overlappingBuildings(input.footprint!, [existing])).toHaveLength(1);
    expect(overlappingBuildings(defaultFootprintRing(point), [{ ...existing, footprint: undefined }])).toHaveLength(1);
  });
  it('allows a shared wall and excludes only the building being edited', () => {
    const adjacent = ring.map(([x, y]) => [x + .0001, y]);
    expect(overlappingBuildings(adjacent, [existing])).toEqual([]);
    expect(overlappingBuildings(ring, [existing], 'old')).toEqual([]);
    expect(overlappingBuildings(ring, [existing, { ...existing, id: 'other' }], 'old').map(b => b.id)).toEqual(['other']);
  });
  it('lists every collision and disables saving an overlapping edit', () => {
    const buildings = [existing, { ...existing, id: 'other', name: '合成第二樓' }];
    const html = renderToStaticMarkup(<FootprintEditor map={{} as LibreMap} name="合成新樓" buildingId="new" buildings={buildings} onSelectBuilding={noop} origin={point} ring={ring} onSave={noop} onCancel={noop} onRestoreOsm={async () => undefined} />);
    expect(html).toContain('去『合成舊樓』');
    expect(html).toContain('去『合成第二樓』');
    expect(html).toMatch(/disabled="">儲存形狀/);
    const own = renderToStaticMarkup(<FootprintEditor map={{} as LibreMap} name="合成舊樓" buildingId="old" buildings={[existing]} onSelectBuilding={noop} origin={point} ring={ring} onSave={noop} onCancel={noop} onRestoreOsm={async () => undefined} />);
    expect(own).not.toMatch(/disabled="">儲存形狀/);
  });
});

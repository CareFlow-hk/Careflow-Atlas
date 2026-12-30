/**
 * 員工導覽示範資料的規則測試（`tourScenario.ts`）。
 *
 * 守住六件事：重複套用等於套用一次、ID 固定、套用後 ready 而未套用不 ready、
 * 絕不改動或刪走非導覽實體、日期只來自 `options.today`、`demoSearchCandidates('硯星樓')`
 * 同時保留 demo-01 與 demo-02 兩個門牌。
 */
import { describe, expect, it } from 'vitest';
import { blankSnapshot } from '../data/blankSnapshot';
import { districtDemo } from '../data/districtDemo';
import { addBuilding } from '../data/newBuilding';
import { appendObservations } from '../domain/observations';
import { assessmentLabels, coverageLabels, sourceLabels, supportCategoryLabels } from '../domain/presentation';
import { applyStructureChange, findPaperLocation } from '../domain/structure';
import { getOpenFollowUps, recordFollowUpEvent, type Floor, type OutreachSnapshot, type SaveObservationInput } from '../domain/types';
import { overlappingBuildings, type SpatialBuilding } from '../map/buildingOverlaps';
import { DEMO_PLACES, demoPlaceCandidates } from '../map/demoPlaces';
import { outlineCentre } from '../map/footprintGeometry';
import { defaultFootprintRing } from '../map/mapModel';
import { applyTourPreset, demoSearchCandidates, TOUR_BUILDING_POINT, TOUR_IDS, tourPresetReady, type TourPreset, type WorkspaceSnapshot } from './tourScenario';

const TODAY = '2026-03-04';
const MIDNIGHT = `${TODAY}T00:00:00+08:00`;
const options = { today: TODAY };
const PRESETS: TourPreset[] = ['base', 'building', 'search', 'structure', 'split', 'record'];
/** Everything except the district demo, so every row in the result is a row a preset wrote. */
const TOUR_ONLY: TourPreset[] = ['building', 'search', 'structure', 'split', 'record'];
const COLLECTIONS = ['buildings', 'floors', 'units', 'households', 'people', 'householdMemberships', 'householdResidences', 'memberships', 'visits', 'observations'] as const;

const run = (start: WorkspaceSnapshot, presets: readonly TourPreset[], opts: { today: string } = options) =>
  presets.reduce((next, preset) => applyTourPreset(next, preset, opts), start);
const idsOf = (rows: readonly { id: string }[]) => rows.map(row => row.id).sort();
const rowIds = (snapshot: OutreachSnapshot) => Object.fromEntries(COLLECTIONS.map(key => [key, idsOf(snapshot[key])]));

/** Every string anywhere in a value, so a date cannot hide in a field nobody thought to check. */
function everyString(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => everyString(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => everyString(item, out));
  return out;
}
const datesIn = (value: unknown) => everyString(value).flatMap(text => text.match(/\d{4}-\d{2}-\d{2}/g) ?? []);
const stampsIn = (value: unknown) => everyString(value).flatMap(text => text.match(/\d{4}-\d{2}-\d{2}T[\d:.+\-Z]+/g) ?? []);

/** A colleague's own rows, written through the same domain entries the app uses. */
function practiceObservation(place: { buildingId: string; floorId: string; unitId: string }, id = 'practice-observation'): SaveObservationInput {
  return {
    id, visitId: `${id}-visit`, ...place,
    occurredAt: '2026-01-05', recordedAt: '2026-01-05T00:00:00+08:00', workerName: '練習同事',
    coverage: 'ATTEMPTED', assessment: 'UNKNOWN', sourceType: 'RESIDENT_REPORT',
    evidence: [], note: '練習記錄',
    createdBy: { accountId: 'isolated-member-preview', name: '員工試用' },
  };
}

function practiceSnapshot(): OutreachSnapshot {
  const added = addBuilding(districtDemo, { id: 'practice-building', name: '練習樓', address: '練習街 1 號', coordinates: { lng: 114.1405, lat: 22.2868 } });
  if ('error' in added) throw new Error(added.error);
  const structured = applyStructureChange(added.snapshot, { kind: 'addFloors', buildingId: 'practice-building', count: 1, unitsPerFloor: 1 }, { at: '2026-01-05T00:00:00+08:00' });
  if ('error' in structured) throw new Error(structured.error);
  const floor = structured.snapshot.floors.find(row => row.buildingId === 'practice-building');
  const unit = structured.snapshot.units.find(row => row.floorId === floor?.id);
  if (!floor || !unit) throw new Error('practice structure missing');
  const recorded = appendObservations(structured.snapshot, [practiceObservation({ buildingId: 'practice-building', floorId: floor.id, unitId: unit.id })]);
  if ('error' in recorded) throw new Error(recorded.error);
  return recorded.snapshot;
}

describe('applyTourPreset', () => {
  it('applies a preset twice to exactly what applying it once gives', () => {
    for (const preset of PRESETS) {
      const once = applyTourPreset(blankSnapshot(), preset, options);
      expect(applyTourPreset(once, preset, options)).toBe(once);
      expect(applyTourPreset(once, preset, options)).toEqual(once);
    }
    const full = run(blankSnapshot(), PRESETS);
    for (const preset of PRESETS) expect(applyTourPreset(full, preset, options)).toBe(full);
    expect(run(full, PRESETS)).toEqual(full);
    // A later run with another day must not rewrite what is already there either.
    expect(applyTourPreset(full, 'record', { today: '2027-01-31' })).toBe(full);
  });

  it('writes the fixed ids, and only those', () => {
    expect(TOUR_IDS).toEqual({
      building: 'tour-building-sunny', searchBuilding: 'tour-building-search',
      floor1: 'tour-building-search-f1', floor2: 'tour-building-search-f2',
      unit2A: 'tour-building-search-f2-u1', roomA1: 'tour-building-search-f2-u1-s1', roomA2: 'tour-building-search-f2-u1-s2',
      observation: 'tour-record-a1', followUp: 'tour-record-a1',
    });
    const snapshot = run(blankSnapshot(), TOUR_ONLY);
    expect(idsOf(snapshot.buildings)).toEqual([TOUR_IDS.building, TOUR_IDS.searchBuilding].sort());
    expect(idsOf(snapshot.floors)).toEqual([TOUR_IDS.floor1, TOUR_IDS.floor2].sort());
    expect(idsOf(snapshot.units)).toEqual([
      `${TOUR_IDS.floor1}-u1`, `${TOUR_IDS.floor1}-u2`, TOUR_IDS.unit2A, `${TOUR_IDS.floor2}-u2`, TOUR_IDS.roomA1, TOUR_IDS.roomA2,
    ].sort());
    expect(idsOf(snapshot.visits)).toEqual([`${TOUR_IDS.observation}-visit`]);
    expect(idsOf(snapshot.observations)).toEqual([TOUR_IDS.observation]);
  });

  it('keeps every row that was already there and never rewrites one', () => {
    const before = practiceSnapshot();
    const frozen = structuredClone(before);
    const after = run(before, PRESETS);
    expect(before).toEqual(frozen);
    for (const key of COLLECTIONS) {
      const original = before[key] as { id: string }[];
      const now = after[key] as { id: string }[];
      for (const row of original) expect(now.find(candidate => candidate.id === row.id)).toEqual(row);
      expect(now.length).toBeGreaterThanOrEqual(original.length);
    }
    expect(after.buildings).toHaveLength(before.buildings.length + 2);
    expect(after.floors).toHaveLength(before.floors.length + 2);
    expect(after.units).toHaveLength(before.units.length + 6);
    expect(after.visits).toHaveLength(before.visits.length + 1);
    expect(after.observations).toHaveLength(before.observations.length + 1);
    const practice = after.observations.find(row => row.id === 'practice-observation');
    expect(practice?.note).toBe('練習記錄');
    expect(practice?.deleted).toBeUndefined();
  });

  it('never overwrites a row whose fixed id is already taken by something else', () => {
    // A practice floor sits on the id the script's 2 樓 would get, under another name.
    const search = applyTourPreset(blankSnapshot(), 'search', options);
    const practiceFloor: Floor = { isSynthetic: true, provisional: true, id: TOUR_IDS.floor2, buildingId: TOUR_IDS.searchBuilding, level: 2, label: '地下' };
    const occupied: WorkspaceSnapshot = { ...search, floors: [practiceFloor] };
    const structured = applyTourPreset(occupied, 'structure', options);
    expect(structured.floors.find(row => row.id === TOUR_IDS.floor2)).toEqual(practiceFloor);
    expect(tourPresetReady(structured, 'structure')).toBe(false);
    expect(applyTourPreset(structured, 'structure', options)).toBe(structured);
    expect(tourPresetReady(applyTourPreset(structured, 'structure', options), 'structure')).toBe(false);

    // A practice record sits on the demo record's id, somewhere else.
    const ready = run(blankSnapshot(), ['search', 'structure', 'split']);
    const practice = appendObservations(ready, [practiceObservation({ buildingId: TOUR_IDS.searchBuilding, floorId: TOUR_IDS.floor2, unitId: TOUR_IDS.unit2A }, TOUR_IDS.observation)]);
    if ('error' in practice) throw new Error(practice.error);
    const recorded = applyTourPreset(practice.snapshot, 'record', options);
    expect(recorded).toBe(practice.snapshot);
    expect(recorded.observations.filter(row => row.id === TOUR_IDS.observation)).toHaveLength(1);
    expect(recorded.observations.find(row => row.id === TOUR_IDS.observation)?.note).toBe('練習記錄');
    expect(tourPresetReady(recorded, 'record')).toBe(false);

    // Somebody already split 2 樓 A 室 into three rooms: nothing is added and nothing merged back.
    const three = applyStructureChange(run(blankSnapshot(), PRESETS), { kind: 'split', unitId: TOUR_IDS.unit2A, rooms: 3 }, { at: MIDNIGHT });
    if ('error' in three) throw new Error(three.error);
    const kept = applyTourPreset(three.snapshot, 'split', options);
    expect(kept).toBe(three.snapshot);
    expect(kept.units.filter(row => row.parentUnitId === TOUR_IDS.unit2A).map(row => row.label)).toEqual(['2 樓 A1室', '2 樓 A2室', '2 樓 A3室']);
    expect(tourPresetReady(kept, 'split')).toBe(true);
  });

  it('writes only the date it was given', () => {
    const snapshot = run(blankSnapshot(), TOUR_ONLY);
    expect(datesIn(snapshot).length).toBeGreaterThan(0);
    expect(new Set(datesIn(snapshot))).toEqual(new Set([TODAY]));
    expect(new Set(stampsIn(snapshot))).toEqual(new Set([MIDNIGHT]));
    const record = snapshot.observations[0];
    expect(record.occurredAt).toBe(TODAY);
    expect(record.recordedAt).toBe(MIDNIGHT);
    expect(snapshot.visits[0]).toMatchObject({ occurredAt: TODAY, recordedAt: MIDNIGHT });
    expect(snapshot.buildings.find(row => row.id === TOUR_IDS.building)?.footprintSource).toEqual({ kind: 'manual', at: MIDNIGHT });

    const later = run(blankSnapshot(), TOUR_ONLY, { today: '2027-01-31' });
    expect(new Set(datesIn(later))).toEqual(new Set(['2027-01-31']));
    expect(new Set(stampsIn(later))).toEqual(new Set(['2027-01-31T00:00:00+08:00']));
  });

  it('adds nothing when today is not a real YYYY-MM-DD day', () => {
    const start = blankSnapshot();
    for (const today of ['', '2026-3-4', '2026-02-30', '2026-03-04T00:00:00+08:00', 'yesterday']) {
      for (const preset of PRESETS) expect(applyTourPreset(start, preset, { today })).toBe(start);
    }
    expect(tourPresetReady(start, 'record')).toBe(false);
  });

  it('adds 晴日示範樓 by hand at the tour’s fixed pick, with the panel’s own block', () => {
    // The tour puts this same point into `tourDraft.point`, so the stored outline has to be the one the panel starts from.
    expect(TOUR_BUILDING_POINT).toEqual({ lng: 114.14123, lat: 22.28635 });
    const snapshot = applyTourPreset(districtDemo, 'building', options);
    const manual = snapshot.buildings.find(row => row.id === TOUR_IDS.building);
    expect(manual?.name).toBe('晴日示範樓');
    expect(manual?.footprintSource).toEqual({ kind: 'manual', at: MIDNIGHT });
    const panelRing = defaultFootprintRing(TOUR_BUILDING_POINT);
    expect(manual?.footprint).toEqual(panelRing);
    expect(manual?.coordinates).toEqual(outlineCentre(panelRing));
    const ring = manual?.footprint ?? [];
    expect(ring).toHaveLength(5);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(new Set(ring.map(point => point.join(','))).size).toBe(4);
    const lngs = districtDemo.buildings.map(row => row.coordinates.lng);
    const lats = districtDemo.buildings.map(row => row.coordinates.lat);
    for (const [lng, lat] of ring) {
      expect(lng).toBeGreaterThan(Math.min(...lngs));
      expect(lng).toBeLessThan(Math.max(...lngs));
      expect(lat).toBeGreaterThan(Math.min(...lats));
      expect(lat).toBeLessThan(Math.max(...lats));
    }
    // The panel's own collision check, on the outline it would have stored: quiet for every district building.
    const spatial = (row: { id: string; name: string; coordinates: { lng: number; lat: number }; footprint?: number[][] }): SpatialBuilding =>
      ({ id: row.id, name: row.name, longitude: row.coordinates.lng, latitude: row.coordinates.lat, footprint: row.footprint });
    expect(overlappingBuildings(ring, districtDemo.buildings.map(spatial))).toEqual([]);
    // The candidates the search screen can add carry no outline, so the panel falls back to its block: still clear.
    const candidates: SpatialBuilding[] = demoPlaceCandidates(DEMO_PLACES)
      .map(place => ({ id: place.id, name: place.name, longitude: place.lng, latitude: place.lat, footprint: undefined }));
    expect(overlappingBuildings(ring, candidates)).toEqual([]);
  });

  it('adds 硯星樓 from demo-01, or from the candidate it was given, and never adds demo-02 on its own', () => {
    const demo01 = demoPlaceCandidates(DEMO_PLACES).find(place => place.id === 'demo-01');
    const demo02 = demoPlaceCandidates(DEMO_PLACES).find(place => place.id === 'demo-02');
    if (!demo01 || !demo02) throw new Error('demo places missing');
    const added = applyTourPreset(districtDemo, 'search', options);
    const found = added.buildings.find(row => row.id === TOUR_IDS.searchBuilding);
    expect(found?.name).toBe('硯星樓');
    expect(found?.address).toBe(demo01.address);
    expect(found?.address).toContain('3 號');
    expect(found?.coordinates).toEqual({ lng: demo01.lng, lat: demo01.lat });
    expect(added.buildings.filter(row => row.name === '硯星樓')).toHaveLength(1);

    const picked = applyTourPreset(districtDemo, 'search', { ...options, candidate: demo02 });
    expect(picked.buildings.find(row => row.id === TOUR_IDS.searchBuilding)?.address).toBe(demo02.address);
    expect(picked.buildings.filter(row => row.name === '硯星樓')).toHaveLength(1);

    const broken = applyTourPreset(districtDemo, 'search', { ...options, candidate: { ...demo01, lng: Number.NaN } });
    expect(broken).toBe(districtDemo);
  });

  it('gives 硯星樓 two floors of two units, named by structure.ts', () => {
    const snapshot = run(districtDemo, ['search', 'structure']);
    const floors = snapshot.floors.filter(row => row.buildingId === TOUR_IDS.searchBuilding);
    const units = snapshot.units.filter(row => row.buildingId === TOUR_IDS.searchBuilding);
    expect(floors.map(row => [row.id, row.label])).toEqual([[TOUR_IDS.floor1, '1 樓'], [TOUR_IDS.floor2, '2 樓']]);
    expect(units.map(row => row.label)).toEqual(['1 樓 A室', '1 樓 B室', '2 樓 A室', '2 樓 B室']);
    expect(units.filter(row => row.parentUnitId)).toHaveLength(0);
    // The paper's own wording finds each place: the floor by the number in its name, the unit by its letter.
    const places = [['1樓', 'A室', TOUR_IDS.floor1], ['1樓', 'B室', TOUR_IDS.floor1], ['2樓', 'A室', TOUR_IDS.floor2], ['2樓', 'B室', TOUR_IDS.floor2]] as const;
    for (const [floorText, unitText, floorId] of places) {
      const id = findPaperLocation(snapshot, TOUR_IDS.searchBuilding, floorText, unitText);
      expect(id).toBeTruthy();
      expect(snapshot.units.find(row => row.id === id)?.floorId).toBe(floorId);
    }
    expect(tourPresetReady(snapshot, 'structure')).toBe(true);
  });

  it('splits 2 樓 A 室 into A1 and A2 and keeps the parent unit', () => {
    const snapshot = run(districtDemo, ['search', 'structure', 'split']);
    expect(snapshot.units.find(row => row.id === TOUR_IDS.unit2A)?.parentUnitId).toBeUndefined();
    expect(snapshot.units.filter(row => row.parentUnitId === TOUR_IDS.unit2A).map(row => [row.id, row.label, row.floorId]))
      .toEqual([[TOUR_IDS.roomA1, '2 樓 A1室', TOUR_IDS.floor2], [TOUR_IDS.roomA2, '2 樓 A2室', TOUR_IDS.floor2]]);
    expect(findPaperLocation(snapshot, TOUR_IDS.searchBuilding, '2樓', 'A1室')).toBe(TOUR_IDS.roomA1);
    expect(findPaperLocation(snapshot, TOUR_IDS.searchBuilding, '2樓', 'A2室')).toBe(TOUR_IDS.roomA2);
  });

  it('records the script’s visit at A1 with its follow-up', () => {
    const snapshot = run(districtDemo, PRESETS);
    const record = snapshot.observations.find(row => row.id === TOUR_IDS.observation);
    if (!record) throw new Error('demo record missing');
    expect([record.buildingId, record.floorId, record.unitId]).toEqual([TOUR_IDS.searchBuilding, TOUR_IDS.floor2, TOUR_IDS.roomA1]);
    expect(coverageLabels[record.coverage ?? 'UNKNOWN']).toBe('已完成探訪');
    expect(assessmentLabels[record.assessment ?? 'UNKNOWN']).toBe('已確認');
    expect(sourceLabels[record.sourceType ?? 'UNKNOWN']).toBe(sourceLabels.STAFF_OBSERVATION);
    expect(record.note).toBe('已留低單張');
    expect(record.evidence).toEqual([]);
    expect(record.followUp).toEqual({ action: '再訪派單張', status: 'OPEN', category: 'GENERAL', assignee: '示範員工 A', timingNote: '下星期午後方便' });
    expect(record.followUp?.dueDate).toBeUndefined();
    expect(supportCategoryLabels[record.followUp?.category ?? 'GENERAL']).toBe('一般跟進');
    expect(record.createdBy).toEqual({ accountId: 'isolated-member-preview', name: '員工試用' });
    expect(record.deleted).toBeUndefined();
    // 紙本工作員與登入帳號是兩個角色，不互相代替。
    expect(record.workerName).not.toBe(record.createdBy?.name);
    expect(snapshot.visits.find(row => row.id === record.visitId)).toMatchObject({ occurredAt: TODAY, recordedAt: MIDNIGHT });
    const task = getOpenFollowUps(snapshot).find(row => row.observationId === TOUR_IDS.followUp);
    expect(task).toMatchObject({ buildingId: TOUR_IDS.searchBuilding, unitId: TOUR_IDS.roomA1, action: '再訪派單張', assignee: '示範員工 A', timingNote: '下星期午後方便' });
    expect(task?.dueDate).toBeUndefined();
  });

  it('reaches the same state whichever preset is applied first', () => {
    const forward = run(blankSnapshot(), PRESETS);
    const backward = run(blankSnapshot(), [...PRESETS].reverse());
    expect(rowIds(backward)).toEqual(rowIds(forward));
    expect(tourPresetReady(backward, 'record')).toBe(true);
    const recordOnly = applyTourPreset(blankSnapshot(), 'record', options);
    expect(recordOnly).toEqual(run(blankSnapshot(), ['search', 'structure', 'split', 'record']));
  });
});

describe('tourPresetReady', () => {
  it('is false before a preset is applied and true after it', () => {
    const start = blankSnapshot();
    for (const preset of PRESETS) expect(tourPresetReady(start, preset)).toBe(false);
    let snapshot = start;
    for (const preset of PRESETS) {
      snapshot = applyTourPreset(snapshot, preset, options);
      expect(tourPresetReady(snapshot, preset)).toBe(true);
    }
    expect(tourPresetReady(districtDemo, 'base')).toBe(true);
    expect(tourPresetReady({ ...districtDemo, buildings: districtDemo.buildings.slice(1) }, 'base')).toBe(false);
  });

  it('stays true after a colleague has closed the task, and is false once the record is withdrawn', () => {
    const snapshot = run(districtDemo, PRESETS);
    const closed = recordFollowUpEvent(snapshot, { id: 'practice-event', observationId: TOUR_IDS.observation, action: 'DONE', at: MIDNIGHT, operator: { accountId: 'isolated-member-preview', name: '員工試用' } });
    expect(getOpenFollowUps(closed).map(row => row.observationId)).not.toContain(TOUR_IDS.followUp);
    expect(tourPresetReady(closed, 'record')).toBe(true);
    const withdrawn: WorkspaceSnapshot = {
      ...snapshot,
      observations: snapshot.observations.map(row => row.id === TOUR_IDS.observation
        ? { ...row, deleted: { at: MIDNIGHT, by: { accountId: 'isolated-member-preview', name: '員工試用' } } }
        : row),
    };
    expect(tourPresetReady(withdrawn, 'record')).toBe(false);
    expect(applyTourPreset(withdrawn, 'record', options)).toBe(withdrawn);
  });

  it('does not call a lookalike the scripted state', () => {
    const snapshot = run(districtDemo, PRESETS);
    const edited: WorkspaceSnapshot = { ...snapshot, observations: snapshot.observations.map(row => row.id === TOUR_IDS.observation ? { ...row, note: '練習備註' } : row) };
    expect(tourPresetReady(edited, 'record')).toBe(false);
    expect(applyTourPreset(edited, 'record', options)).toBe(edited);
  });
});

describe('demoSearchCandidates', () => {
  it('keeps both doors of 硯星樓 as separate candidates', () => {
    const candidates = demoSearchCandidates('硯星樓');
    expect(candidates.map(place => place.id)).toEqual(['demo-01', 'demo-02']);
    expect(new Set(candidates.map(place => place.name))).toEqual(new Set(['硯星樓']));
    expect(new Set(candidates.map(place => place.address)).size).toBe(2);
    expect(candidates[0].address).toContain('3 號');
    expect(candidates[1].address).toContain('5 號');
    expect(demoSearchCandidates('硯星樓')).toEqual(candidates);
  });

  it('matches the bundled list only, and answers nothing for a query no demo place carries', () => {
    // The street matches every door on it, 硯星樓's two among them.
    expect(demoSearchCandidates('虛構街').map(place => place.id)).toEqual(['demo-01', 'demo-02', 'demo-03', 'demo-04']);
    // A door number picks one candidate; the other door of the same name stays a candidate of its own.
    expect(demoSearchCandidates('5 號').map(place => place.id)).toEqual(['demo-02']);
    expect(demoSearchCandidates('沒有這條街')).toEqual([]);
  });
});

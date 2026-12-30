/**
 * 員工導覽的示範資料（scenario）：把 28 屏腳本要看的樓、分間、記錄和跟進按預設放進快照。
 *
 * | 預設 | 做什麼 | 固定 ID |
 * | --- | --- | --- |
 * | base | 確保 districtDemo 的資料在（預覽已載入，通常是 no-op） | — |
 * | building | 手動新增「晴日示範樓」，選點 `TOUR_BUILDING_POINT`、輪廓是面板的預設方塊 | TOUR_IDS.building |
 * | search | 用 demo-01（虛構街 3 號）新增「硯星樓」 | TOUR_IDS.searchBuilding |
 * | structure | 硯星樓 2 層、每層 2 戶（1 樓 A/B、2 樓 A/B） | TOUR_IDS.floor1 / floor2 / unit2A |
 * | split | 2 樓 A 室拆成 A1、A2 | TOUR_IDS.roomA1 / roomA2 |
 * | record | A1 一筆到訪記錄＋一項跟進 | TOUR_IDS.observation / followUp |
 *
 * 規則（測試逐條守住）：
 * - 純函數、冪等、只增不刪：同一個 ID 已存在就原樣回傳，絕不改寫或移除傳入快照裏已有的實體。
 *   任何領域入口拒絕（找不到大廈、位置不合法、記錄格式不完整）都原樣回傳，由 `tourPresetReady` 說話。
 * - 不聯網、不寫 localStorage；日期只用 `options.today`，時分秒一律是香港當日零點，不自己造。
 *   `today` 不是真實存在的 `YYYY-MM-DD` 時整個預設是 no-op（不拋錯、不加任何東西），
 *   讓導覽按「重試」處理，而不是在準備畫面時把畫面撞壞。
 * - 實體一律經倉庫既有的領域入口建立（addBuilding / proposeLocation / applyStructureChange /
 *   appendObservations），樓層名與單位寫法沿用 structure.ts 的 unitStem／floorNumber／letterOf 口徑。
 * - 'structure'／'split'／'record' 會先補上自己的前置（search → structure → split），
 *   所以單獨套用任何一個都能收斂到 ready；前置已在時是 no-op。
 *
 * 兩個實情（簽名沒有改）：
 * - `TOUR_IDS.followUp` 沒有獨立 ID：跟進是記錄上的 followUp 物件，待跟進清單以記錄 ID 為鍵，
 *   而 followUpEvents 的任何一行（DONE／CANCELLED／REOPENED）都會把任務關掉，
 *   所以它與 `TOUR_IDS.observation` 同值。
 * - 負責人「示範員工 A」在示範資料裏不是一個實體（快照沒有員工集合，`Observation["followUp"].assignee`
 *   是自由文字），只寫名字，不加任何 `assigneeId` 之類的欄位；它是 `src/auth/managerTour.ts` 的 `PEOPLE[0]`。
 * - 「晴日示範樓」的選點 `TOUR_BUILDING_POINT` 供導覽放進 `tourDraft.point`：預設存下的輪廓就是
 *   `defaultFootprintRing(TOUR_BUILDING_POINT)`，座標是 `outlineCentre(輪廓)`，與面板存下的一致。
 */
import { districtDemo } from '../data/districtDemo';
import { addBuilding } from '../data/newBuilding';
import { appendObservations } from '../domain/observations';
import { applyStructureChange, findPaperLocation, floorNumber, proposeLocation } from '../domain/structure';
import type { OutreachSnapshot, SaveObservationInput } from '../domain/types';
import { DEMO_PLACES, demoPlaceCandidates, searchDemoPlaces } from '../map/demoPlaces';
import { outlineCentre } from '../map/footprintGeometry';
import { defaultFootprintRing } from '../map/mapModel';
import type { PlaceResult } from '../map/placeSearch';

/** The workspace document the presets read and return. The repository calls it `OutreachSnapshot`. */
export type WorkspaceSnapshot = OutreachSnapshot;
/** One candidate from the bundled demo list, in the shape the add-building panel reads. */
export type DemoPlace = PlaceResult;
export type TourPreset = 'base' | 'building' | 'search' | 'structure' | 'split' | 'record';
export interface TourPresetOptions {
  /** Hong Kong calendar day, `YYYY-MM-DD`. The only date anything here is allowed to write. */
  today: string;
  /** The picked candidate for 'search'; demo-01（虛構街 3 號）when absent. */
  candidate?: DemoPlace;
}

export const TOUR_IDS: {
  building: string; searchBuilding: string; floor1: string; floor2: string;
  unit2A: string; roomA1: string; roomA2: string; observation: string; followUp: string;
} = {
  building: 'tour-building-sunny',
  searchBuilding: 'tour-building-search',
  floor1: 'tour-building-search-f1',
  floor2: 'tour-building-search-f2',
  unit2A: 'tour-building-search-f2-u1',
  roomA1: 'tour-building-search-f2-u1-s1',
  roomA2: 'tour-building-search-f2-u1-s2',
  observation: 'tour-record-a1',
  // A task has no id of its own: the 待跟進 list keys it by the record that carries it.
  followUp: 'tour-record-a1',
};

/** `MemberPreview`'s account: new records name it, and nothing here ever writes a withdrawal mark. */
const PREVIEW_ACCOUNT = { accountId: 'isolated-member-preview', name: '員工試用' } as const;
/** The paper worker `App.tsx` writes on demo records — deliberately not the signed-in account. */
const DEMO_WORKER_NAME = '示範工作員';
/**
 * The tour's fixed manual pick (screens 07–08). The tour puts this same point into `tourDraft.point`,
 * so the outline the add panel starts from — `defaultFootprintRing(point)`, 26 m × 20 m — is exactly
 * the outline the 'building' preset stores, and the stored marker is `outlineCentre` of that outline.
 * It sits inside the demo district's map area, and its block overlaps no district outline and no
 * demo candidate's stand-in block, so the panel's own overlap notice stays quiet.
 */
export const TOUR_BUILDING_POINT: { lng: number; lat: number } = { lng: 114.14123, lat: 22.28635 };
const MANUAL_NAME = '晴日示範樓';
const MANUAL_ADDRESS = '演示街區 21 號 · 虛構地址';
const DEFAULT_CANDIDATE_ID = 'demo-01';
/** The visit the demo record belongs to; appended with the record, like any first entry of a visit. */
const RECORD_VISIT_ID = `${TOUR_IDS.observation}-visit`;
/** What the script reads out on A1. One copy, so the preset and `tourPresetReady` cannot drift apart. */
const DEMO_RECORD = {
  coverage: 'VISITED_NO_FINDING', // 已完成探訪
  assessment: 'STAFF_VERIFIED', // 已確認
  sourceType: 'STAFF_OBSERVATION', // 词表见 presentation.ts
  note: '已留低單張',
  followUp: { action: '再訪派單張', category: 'GENERAL', assignee: '示範員工 A', timingNote: '下星期午後方便' },
} as const;
/** 1 樓 A/B、2 樓 A/B, read the way the paper reads them so structure.ts owns the spelling. */
const STRUCTURE_PLACES = [['1樓', 'A室'], ['1樓', 'B室'], ['2樓', 'A室'], ['2樓', 'B室']] as const;
const DISTRICT_KEYS = ['buildings', 'floors', 'units', 'households', 'people', 'householdMemberships', 'householdResidences', 'memberships', 'visits', 'observations', 'followUpEvents'] as const;

/** What a preset may write about time: the caller's day, and that day's Hong Kong midnight. */
interface TourClock { today: string; at: string }
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Hong Kong midnight of `today`: the date comes from the caller, the clock is never invented.
 * Undefined for anything that is not a real `YYYY-MM-DD` day, so a preset can do nothing at all
 * rather than throw inside the tour's prepare step.
 */
function tourClock(today: string): TourClock | undefined {
  if (typeof today !== 'string' || !DATE.test(today)) return undefined;
  const parsed = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== today) return undefined;
  return { today, at: `${today}T00:00:00+08:00` };
}

const districtRows = (snapshot: OutreachSnapshot, key: typeof DISTRICT_KEYS[number]) =>
  (snapshot[key] ?? []) as readonly { id: string }[];

/** Add whatever rows of the district demo the snapshot is missing, by id. Nothing existing is touched. */
function withDistrictDemo(snapshot: OutreachSnapshot): OutreachSnapshot {
  let next: OutreachSnapshot | undefined;
  for (const key of DISTRICT_KEYS) {
    const existing = districtRows(snapshot, key);
    const have = new Set(existing.map(row => row.id));
    const missing = districtRows(districtDemo, key).filter(row => !have.has(row.id));
    if (!missing.length) continue;
    // `next` is this call's own copy; the snapshot handed in is never written to.
    next = next ?? { ...snapshot };
    Object.assign(next, { [key]: [...existing, ...missing] });
  }
  return next ?? snapshot;
}

function districtDemoReady(snapshot: OutreachSnapshot): boolean {
  return DISTRICT_KEYS.every(key => {
    const have = new Set(districtRows(snapshot, key).map(row => row.id));
    return districtRows(districtDemo, key).every(row => have.has(row.id));
  });
}

/**
 * 「晴日示範樓」: a manual pick at `TOUR_BUILDING_POINT` with the panel's own default block
 * (`defaultFootprintRing`, the shape `seedRing` hands the editor when the basemap matched nothing),
 * and the marker at `outlineCentre` of it — the same pair `buildingInput` writes. No outline is drawn
 * here that the panel would not have stored for that pick.
 */
function withManualBuilding(snapshot: OutreachSnapshot, clock: TourClock): OutreachSnapshot {
  if (snapshot.buildings.some(building => building.id === TOUR_IDS.building)) return snapshot;
  const ring = defaultFootprintRing(TOUR_BUILDING_POINT);
  const added = addBuilding(snapshot, {
    id: TOUR_IDS.building, name: MANUAL_NAME, address: MANUAL_ADDRESS,
    coordinates: outlineCentre(ring), footprint: ring,
    // What the panel writes for a hand-drawn outline; `at` is the only timestamp and it comes from `today`.
    footprintSource: { kind: 'manual', at: clock.at },
  });
  return 'error' in added ? snapshot : added.snapshot;
}

/** 「硯星樓」 from the picked candidate, demo-01 by default. demo-02（同名 5 號）is never added here. */
function withSearchBuilding(snapshot: OutreachSnapshot, options: TourPresetOptions): OutreachSnapshot {
  if (snapshot.buildings.some(building => building.id === TOUR_IDS.searchBuilding)) return snapshot;
  const candidate = options.candidate ?? demoPlaceCandidates(DEMO_PLACES).find(place => place.id === DEFAULT_CANDIDATE_ID);
  if (!candidate || !Number.isFinite(candidate.lng) || !Number.isFinite(candidate.lat)) return snapshot;
  const added = addBuilding(snapshot, {
    id: TOUR_IDS.searchBuilding, name: candidate.name, address: candidate.address,
    coordinates: { lng: candidate.lng, lat: candidate.lat },
  });
  return 'error' in added ? snapshot : added.snapshot;
}

/**
 * Two floors of two units on 硯星樓. `proposeLocation` finds each place by floor number and unit
 * letter and only ever adds, so a floor somebody already made is filled in rather than duplicated,
 * and a spelling it cannot read is refused instead of guessed.
 */
function withStructure(snapshot: OutreachSnapshot): OutreachSnapshot {
  if (!snapshot.buildings.some(building => building.id === TOUR_IDS.searchBuilding)) return snapshot;
  let next = snapshot;
  for (const [floorText, unitText] of STRUCTURE_PLACES) {
    if (findPaperLocation(next, TOUR_IDS.searchBuilding, floorText, unitText)) continue;
    const proposal = proposeLocation(next, TOUR_IDS.searchBuilding, floorText, unitText);
    if (!proposal) continue;
    const applied = proposal.apply(next);
    if ('error' in applied) continue;
    next = applied.snapshot;
  }
  return next;
}

/**
 * 2 樓 A 室 → A1、A2 through the structure editor's own split entry. Rooms are only ever added:
 * rooms somebody already made are left exactly as they are (never re-labelled, never merged back),
 * so the split itself runs only on a unit that has none yet.
 */
function withSplit(snapshot: OutreachSnapshot, clock: TourClock): OutreachSnapshot {
  const unit = snapshot.units.find(row => row.id === TOUR_IDS.unit2A);
  if (!unit || unit.parentUnitId) return snapshot;
  const rooms = snapshot.units.filter(row => row.parentUnitId === TOUR_IDS.unit2A);
  if (rooms.length >= 2) return snapshot;
  if (!rooms.length) {
    const done = applyStructureChange(snapshot, { kind: 'split', unitId: TOUR_IDS.unit2A, rooms: 2 }, { at: clock.at });
    return 'error' in done ? snapshot : done.snapshot;
  }
  // One room is already there (a paper row named A1, say): add the missing one by name, nothing else.
  let next = snapshot;
  for (const unitText of ['A1室', 'A2室']) {
    if (findPaperLocation(next, TOUR_IDS.searchBuilding, '2樓', unitText)) continue;
    const proposal = proposeLocation(next, TOUR_IDS.searchBuilding, '2樓', unitText);
    if (!proposal) continue;
    const applied = proposal.apply(next);
    if ('error' in applied) continue;
    next = applied.snapshot;
  }
  return next;
}

/** One demo record at A1 with its follow-up, exactly as the 28-screen script reads it out. */
function withRecord(snapshot: OutreachSnapshot, clock: TourClock): OutreachSnapshot {
  if (snapshot.observations.some(observation => observation.id === TOUR_IDS.observation)) return snapshot;
  const room = snapshot.units.find(row => row.id === TOUR_IDS.roomA1);
  if (!room) return snapshot;
  const input: SaveObservationInput = {
    id: TOUR_IDS.observation, visitId: RECORD_VISIT_ID,
    buildingId: room.buildingId, floorId: room.floorId, unitId: room.id,
    // 這筆示例只記日期：occurredAt keeps day precision, recordedAt is that day's midnight.
    occurredAt: clock.today, recordedAt: clock.at, workerName: DEMO_WORKER_NAME,
    coverage: DEMO_RECORD.coverage, assessment: DEMO_RECORD.assessment, sourceType: DEMO_RECORD.sourceType,
    evidence: [], note: DEMO_RECORD.note,
    followUp: { ...DEMO_RECORD.followUp, status: 'OPEN' },
    createdBy: { accountId: PREVIEW_ACCOUNT.accountId, name: PREVIEW_ACCOUNT.name },
  };
  const added = appendObservations(snapshot, [input]);
  return 'error' in added ? snapshot : added.snapshot;
}

export function applyTourPreset(snapshot: WorkspaceSnapshot, preset: TourPreset, options: TourPresetOptions): WorkspaceSnapshot {
  const clock = tourClock(options.today);
  // A day that is not a real YYYY-MM-DD writes nothing, so the tour shows 「重試」 instead of crashing.
  if (!clock) return snapshot;
  switch (preset) {
    case 'base': return withDistrictDemo(snapshot);
    case 'building': return withManualBuilding(snapshot, clock);
    case 'search': return withSearchBuilding(snapshot, options);
    case 'structure': return withStructure(withSearchBuilding(snapshot, options));
    case 'split': return withSplit(withStructure(withSearchBuilding(snapshot, options)), clock);
    case 'record': return withRecord(withSplit(withStructure(withSearchBuilding(snapshot, options)), clock), clock);
    // An unknown name (a preset read from somewhere else) must not turn into `undefined`.
    default: return snapshot;
  }
}

function structureReady(snapshot: OutreachSnapshot): boolean {
  const floor1 = snapshot.floors.find(floor => floor.id === TOUR_IDS.floor1);
  const floor2 = snapshot.floors.find(floor => floor.id === TOUR_IDS.floor2);
  const unit2A = snapshot.units.find(unit => unit.id === TOUR_IDS.unit2A);
  if (!floor1 || !floor2 || !unit2A) return false;
  if (floor1.buildingId !== TOUR_IDS.searchBuilding || floor2.buildingId !== TOUR_IDS.searchBuilding) return false;
  if (floorNumber(floor1.label) !== 1 || floorNumber(floor2.label) !== 2) return false;
  if (unit2A.floorId !== TOUR_IDS.floor2 || unit2A.parentUnitId) return false;
  return STRUCTURE_PLACES.every(([floorText, unitText]) => Boolean(findPaperLocation(snapshot, TOUR_IDS.searchBuilding, floorText, unitText)));
}

function splitReady(snapshot: OutreachSnapshot): boolean {
  const a1 = snapshot.units.find(unit => unit.id === TOUR_IDS.roomA1);
  const a2 = snapshot.units.find(unit => unit.id === TOUR_IDS.roomA2);
  if (!a1 || !a2) return false;
  if (a1.parentUnitId !== TOUR_IDS.unit2A || a2.parentUnitId !== TOUR_IDS.unit2A) return false;
  if (a1.floorId !== TOUR_IDS.floor2 || a2.floorId !== TOUR_IDS.floor2) return false;
  // The label has to read as A1／A2 at 2 樓 as well: an id alone would not say which room is which.
  return findPaperLocation(snapshot, TOUR_IDS.searchBuilding, '2樓', 'A1室') === TOUR_IDS.roomA1
    && findPaperLocation(snapshot, TOUR_IDS.searchBuilding, '2樓', 'A2室') === TOUR_IDS.roomA2;
}

function recordReady(snapshot: OutreachSnapshot): boolean {
  const record = snapshot.observations.find(observation => observation.id === TOUR_IDS.observation);
  if (!record || record.deleted) return false;
  if (record.buildingId !== TOUR_IDS.searchBuilding || record.floorId !== TOUR_IDS.floor2 || record.unitId !== TOUR_IDS.roomA1) return false;
  if (record.coverage !== DEMO_RECORD.coverage || record.assessment !== DEMO_RECORD.assessment || record.sourceType !== DEMO_RECORD.sourceType) return false;
  if (record.note !== DEMO_RECORD.note) return false;
  // The task's status is left out on purpose: a colleague may have closed it since, and no retry could reopen it.
  const task = record.followUp;
  if (!task || task.action !== DEMO_RECORD.followUp.action || task.category !== DEMO_RECORD.followUp.category
    || task.assignee !== DEMO_RECORD.followUp.assignee || task.timingNote !== DEMO_RECORD.followUp.timingNote) return false;
  if (task.dueDate !== undefined) return false;
  return record.createdBy?.accountId === PREVIEW_ACCOUNT.accountId;
}

/**
 * Whether the preset's own additions are already in the snapshot — the tour retries when this is
 * false. It answers 「is the scripted state there?」: the fixed ids, the places they name and the
 * words the script reads out. What a colleague may since have done to the task (closed it) is left
 * out, because no retry could undo it; a record that was withdrawn is not the scripted state.
 */
export function tourPresetReady(snapshot: WorkspaceSnapshot, preset: TourPreset): boolean {
  switch (preset) {
    case 'base': return districtDemoReady(snapshot);
    case 'building': return snapshot.buildings.some(building => building.id === TOUR_IDS.building && building.footprint?.length);
    case 'search': return snapshot.buildings.some(building => building.id === TOUR_IDS.searchBuilding);
    case 'structure': return structureReady(snapshot);
    case 'split': return splitReady(snapshot);
    case 'record': return recordReady(snapshot);
  }
}

/**
 * Local candidates for the tour's address search: the bundled demo list and nothing else, matched
 * by the same filter the building list uses. Two doors on one street stay two candidates.
 */
export function demoSearchCandidates(query: string): DemoPlace[] {
  return searchDemoPlaces(DEMO_PLACES, query);
}

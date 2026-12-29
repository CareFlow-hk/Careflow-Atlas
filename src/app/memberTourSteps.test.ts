import { describe, expect, it } from 'vitest';
import { withdrawObservation, type Building, type Floor, type Observation, type OutreachSnapshot, type Unit } from '../domain/types';
import { LAST_STEP, NO_FACTS, absorb, back, createProgress, enterStep, read, restart, sameFacts, skip, tick, type TourContext, type TourFacts, type TourProgress } from './memberTourSteps';

/*
 * The tour may only move on when the workspace shows what the step asked for.
 * These tests drive it the way the app does — a snapshot plus what is on screen —
 * and never with a click or a delay.
 */
const flags = { isSynthetic: true as const, provisional: true as const };
const operator = { accountId: 'acct-1', name: '合成操作員' };
const at = '2026-01-05T02:00:00.000Z';

function snapshotWith(parts: Partial<Pick<OutreachSnapshot, 'buildings' | 'floors' | 'units' | 'observations'>> = {}): OutreachSnapshot {
  return {
    schemaVersion: '0.1-demo', isSynthetic: true, notice: '合成示例',
    buildings: [], floors: [], units: [], households: [], people: [], householdMemberships: [], householdResidences: [], memberships: [],
    visits: [{ ...flags, id: 'v1', occurredAt: at, recordedAt: at, workerName: '合成工作員' }],
    observations: [],
    ...parts,
  };
}
const building = (id: string): Building => ({ ...flags, id, name: `${id}大廈`, address: `${id}街1號`, coordinates: { lng: 114.14, lat: 22.28 }, layoutDeclared: true });
const floor = (id: string, buildingId: string, level: number): Floor => ({ ...flags, id, buildingId, level, label: `${level}樓` });
const unit = (id: string, buildingId: string, floorId: string, parentUnitId?: string): Unit => ({ ...flags, id, buildingId, floorId, label: id, ...(parentUnitId ? { parentUnitId } : {}) });
const record = (id: string, buildingId: string, extra: Partial<Observation> = {}): Observation => ({
  ...flags, id, visitId: 'v1', buildingId, occurredAt: at, recordedAt: at, workerName: '合成工作員',
  coverage: 'VISITED_NO_FINDING', evidence: [], ...extra,
});
const facts = (over: Partial<TourFacts> = {}): TourFacts => ({ ...NO_FACTS, ...over });
const ctx = (snapshot: OutreachSnapshot, over: Partial<TourFacts> = {}): TourContext => ({ snapshot, facts: facts(over) });

/** A building with two floors of two units, the second floor's first unit split into two rooms. */
function built(): OutreachSnapshot {
  return snapshotWith({
    buildings: [building('b1')],
    floors: [floor('f1', 'b1', 1), floor('f2', 'b1', 2)],
    units: [
      unit('u1', 'b1', 'f1'), unit('u2', 'b1', 'f1'),
      unit('u3', 'b1', 'f2'), unit('u4', 'b1', 'f2'),
      unit('r1', 'b1', 'f2', 'u3'), unit('r2', 'b1', 'f2', 'u3'),
    ],
  });
}

/** What step 3 leaves behind: the practice is about b1. */
const pinned = (over: Partial<TourProgress> = {}): TourProgress => ({ ...createProgress(snapshotWith()), targetId: 'b1', ...over });
/** Entering the split step on r1 is what latches the room the practice record has to be on. */
const split = (snapshot: OutreachSnapshot, over: Partial<TourFacts> = {}): TourProgress =>
  enterStep(4, pinned(), ctx(snapshot, { selectedUnitId: 'r1', ...over }));

describe('the workbench step', () => {
  it('waits for a preview to have been on screen, then for the panel to close', () => {
    const snapshot = snapshotWith();
    let progress = createProgress(snapshot);

    progress = tick(progress, ctx(snapshot, { importOpen: true }));
    expect(progress.step).toBe(0);

    progress = tick(progress, ctx(snapshot, { importOpen: true, importPreviewed: true }));
    expect(progress.step).toBe(0);

    progress = tick(progress, ctx(snapshot));
    expect(progress.step).toBe(1);
  });

  it('does not count a preview that was never inside the workbench', () => {
    const snapshot = snapshotWith();
    let progress = tick(createProgress(snapshot), ctx(snapshot, { importPreviewed: true }));
    expect(progress.step).toBe(0);
    expect(progress.workbenchPreviewed).toBe(false);

    // The workbench was opened earlier, and closed again: a preview reported while it is
    // closed is still not a preview the person saw in it.
    progress = tick(createProgress(snapshot), ctx(snapshot, { importOpen: true }));
    progress = tick(progress, ctx(snapshot, { importPreviewed: true }));
    expect(progress.workbenchPreviewed).toBe(false);
    expect(tick(progress, ctx(snapshot)).step).toBe(0);
  });

  it('says which preview it is without letting the sample decide the row', () => {
    const snapshot = snapshotWith();
    const progress = tick(createProgress(snapshot), ctx(snapshot, { importOpen: true, importPreviewed: true, importSample: true }));

    expect(progress.workbenchPreviewed).toBe(true);
    expect(progress.step).toBe(0);
  });

  it('is done once the panel closes, even though the app still reports the last preview', () => {
    const snapshot = snapshotWith();
    let progress = createProgress(snapshot);

    progress = tick(progress, ctx(snapshot, { importOpen: true, importPreviewed: true }));
    expect(progress.workbenchPreviewed).toBe(true);
    expect(progress.step).toBe(0);

    // Closing the import dialog does not clear the parsed file, so `importPreviewed` stays
    // true after the panel is gone. The latch already required the panel to be open with a
    // preview in it, so closing it is the end of the step.
    progress = tick(progress, ctx(snapshot, { importPreviewed: true }));
    expect(progress.step).toBe(1);
  });
});

describe('advancing', () => {
  it('returns the very same progress when nothing on screen changed', () => {
    const snapshot = snapshotWith();
    const progress = createProgress(snapshot);

    expect(tick(progress, ctx(snapshot))).toBe(progress);
  });

  it('counts only buildings added since the practice began', () => {
    const before = snapshotWith({ buildings: [building('old')] });
    const progress = enterStep(1, createProgress(before), ctx(before));
    expect(progress.armed).toBe(true);

    const after = snapshotWith({ buildings: [building('old'), building('new')] });
    expect(tick(progress, ctx(after)).step).toBe(2);
    expect(tick(progress, ctx(before)).step).toBe(1);
  });

  it('asks for a second building before the search step is done', () => {
    const one = snapshotWith({ buildings: [building('new')] });
    const progress = enterStep(2, createProgress(snapshotWith()), ctx(one));

    expect(progress.armed).toBe(true);
    expect(tick(progress, ctx(one)).step).toBe(2);

    const two = snapshotWith({ buildings: [building('new'), building('newer')] });
    const entered = enterStep(2, progress, ctx(two));
    expect(entered.armed).toBe(false);
    expect(tick(entered, ctx(two)).step).toBe(2);
  });

  it('leaves a step that was already satisfied when it came up for the person to move on', () => {
    const snapshot = snapshotWith({ buildings: [building('new')] });
    const progress = enterStep(1, createProgress(snapshotWith()), ctx(snapshot));

    expect(progress.armed).toBe(false);
    expect(tick(progress, ctx(snapshot))).toBe(progress);
    expect(progress.step).toBe(1);
  });

  it('stops at both ends', () => {
    const snapshot = snapshotWith();
    const progress = createProgress(snapshot);

    expect(back(progress, ctx(snapshot))).toBe(progress);
    const last = enterStep(LAST_STEP, progress, ctx(snapshot));
    expect(skip(last, ctx(snapshot))).toBe(last);
    expect(tick(last, ctx(snapshot, { settingsOpen: true, contactHintVisible: true }))).toBe(last);
    // Even a last step armed by hand never walks off the end of the list.
    const armedLast: TourProgress = { ...last, armed: true };
    const settled = tick(armedLast, ctx(snapshot, { settingsOpen: true, contactHintVisible: true }));
    expect(settled).toBe(armedLast);
    expect(settled.step).toBe(LAST_STEP);
  });

  it('replays from the top without forgetting what was built', () => {
    const snapshot = snapshotWith({ buildings: [building('new')] });
    const progress = restart(enterStep(3, createProgress(snapshotWith()), ctx(snapshot)), ctx(snapshot));

    expect(progress.step).toBe(0);
    expect(progress.baseline.buildingIds).toEqual([]);
    expect(enterStep(1, progress, ctx(snapshot)).armed).toBe(false);
  });

  it('clears the workbench and task flags on a replay, keeping the pinned building and room', () => {
    const snapshot = { ...built(), observations: [record('o1', 'b1', { floorId: 'f2', unitId: 'r1', followUp: { action: '再次上門派發資料', status: 'OPEN' } })] };
    let progress = enterStep(6, split(snapshot), ctx(snapshot));
    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發' }));
    progress = tick(progress, ctx(snapshot, { importOpen: true }));
    expect(progress.taskFound).toBe(true);
    expect(progress.workbenchOpened).toBe(true);
    expect(progress.foundSeq).toBe(0);

    const replayed = restart(progress, ctx(snapshot));

    expect(replayed.step).toBe(0);
    expect(replayed.taskFound).toBe(false);
    expect(replayed.taskOpened).toBe(false);
    expect(replayed.workbenchOpened).toBe(false);
    expect(replayed.workbenchPreviewed).toBe(false);
    expect(replayed.targetId).toBe('b1');
    expect(replayed.roomId).toBe('r1');
    // What the search saw is gone with the flags, so a replay cannot open the task for free.
    expect(replayed.foundSelection).toBeUndefined();
    expect(replayed.foundSeq).toBeUndefined();
  });

  it('refuses a step index that is not an integer instead of freezing on a step that does not exist', () => {
    const snapshot = snapshotWith();
    const progress = createProgress(snapshot);

    expect(enterStep(Number.NaN, progress, ctx(snapshot))).toBe(progress);
    expect(enterStep(2.5, progress, ctx(snapshot))).toBe(progress);
    expect(enterStep(Number.POSITIVE_INFINITY, progress, ctx(snapshot))).toBe(progress);
  });
});

describe('the target building', () => {
  it('is pinned to the building step 3 added, and stays there when another one is selected', () => {
    const one = snapshotWith({ buildings: [building('b1')] });
    const two = snapshotWith({ buildings: [building('b1'), building('b2')] });
    let progress = enterStep(2, createProgress(snapshotWith()), ctx(one));

    expect(progress.targetId).toBeUndefined();
    progress = tick(progress, ctx(two, { addedBuildingId: 'b2' }));

    expect(progress.step).toBe(3);
    expect(progress.targetId).toBe('b2');
    expect(read(progress, ctx(two, { selectedBuildingId: 'b1' })).target?.id).toBe('b2');
  });

  it('pins the building the add panel returned, even after the person clicks back to the other one', () => {
    const two = snapshotWith({ buildings: [building('b1'), building('b2')] });
    const atStep2 = enterStep(2, createProgress(snapshotWith()), ctx(snapshotWith()));

    // b2 is the id the add panel returned for the building it saved last; clicking back to
    // b1 afterwards must not move the practice onto b1.
    expect(enterStep(3, atStep2, ctx(two, { selectedBuildingId: 'b1', addedBuildingId: 'b2' })).targetId).toBe('b2');
  });

  it('falls back to the new building that is selected, and then to the newest one', () => {
    const two = snapshotWith({ buildings: [building('b1'), building('b2')] });
    const atStep2 = enterStep(2, createProgress(snapshotWith()), ctx(snapshotWith()));

    expect(enterStep(3, atStep2, ctx(two, { selectedBuildingId: 'b1' })).targetId).toBe('b1');
    expect(enterStep(3, atStep2, ctx(two)).targetId).toBe('b2');
    // An id that is not a new building is never pinned.
    const before = snapshotWith({ buildings: [building('old')] });
    const loaded = snapshotWith({ buildings: [building('old'), building('b1'), building('b2')] });
    const withOld = { ...createProgress(before), step: 2 };
    expect(enterStep(3, withOld, ctx(loaded, { selectedBuildingId: 'old' })).targetId).toBe('b2');
  });

  it('is pinned as soon as the second new building appears, whatever row is on screen', () => {
    const one = snapshotWith({ buildings: [building('b1')] });
    const two = snapshotWith({ buildings: [building('b1'), building('b2')] });
    // Step 2 was skipped with a single new building, so nothing was pinned on the way out.
    const skipped = skip(enterStep(2, createProgress(snapshotWith()), ctx(one)), ctx(one));
    expect(skipped.step).toBe(3);
    expect(skipped.targetId).toBeUndefined();

    const after = tick(skipped, ctx(two, { addedBuildingId: 'b2' }));
    expect(after.targetId).toBe('b2');
  });
});

describe('the structure and split steps', () => {
  it('wants two floors that each carry two units of their own', () => {
    const oneFloor = snapshotWith({ buildings: [building('b1')], floors: [floor('f1', 'b1', 1)], units: [unit('u1', 'b1', 'f1'), unit('u2', 'b1', 'f1')] });
    const reading = read(pinned(), ctx(oneFloor));

    expect(reading.floors).toBe(1);
    expect(reading.wideFloors).toBe(1);
    expect(reading.structureReady).toBe(false);
    expect(read(pinned(), ctx(built())).structureReady).toBe(true);
  });

  it('does not count split rooms as units of the floor', () => {
    const snapshot = snapshotWith({
      buildings: [building('b1')],
      floors: [floor('f1', 'b1', 1), floor('f2', 'b1', 2)],
      units: [unit('u1', 'b1', 'f1'), unit('u2', 'b1', 'f1'), unit('u3', 'b1', 'f2'), unit('r1', 'b1', 'f2', 'u3'), unit('r2', 'b1', 'f2', 'u3')],
    });

    expect(read(pinned(), ctx(snapshot)).structureReady).toBe(false);
  });

  it('needs a room of a real split to be picked, not merely a unit', () => {
    const snapshot = built();
    const onStep = (over: Partial<TourFacts>) => read(enterStep(4, pinned(), ctx(snapshot, over)), ctx(snapshot, over));

    expect(onStep({}).splitReady).toBe(false);
    expect(onStep({ selectedUnitId: 'u3' }).splitReady).toBe(false);
    expect(onStep({ selectedUnitId: 'r2' }).splitReady).toBe(true);
    expect(onStep({ selectedUnitId: 'r2' }).rooms.map(room => room.id)).toEqual(['r1', 'r2']);
  });

  it('does not accept a single room, a dangling parent, or a parent on another floor', () => {
    const single = snapshotWith({
      buildings: [building('b1')],
      floors: [floor('f1', 'b1', 1), floor('f2', 'b1', 2)],
      units: [unit('u1', 'b1', 'f1'), unit('u2', 'b1', 'f1'), unit('u3', 'b1', 'f2'), unit('u4', 'b1', 'f2'), unit('r1', 'b1', 'f2', 'u3')],
    });
    const onSingle = read(enterStep(4, pinned(), ctx(single, { selectedUnitId: 'r1' })), ctx(single, { selectedUnitId: 'r1' }));
    expect(onSingle.rooms).toEqual([]);
    expect(onSingle.splitReady).toBe(false);

    const dangling = { ...built(), units: [...built().units, unit('r9', 'b1', 'f2', 'ghost')] };
    const onDangling = read(enterStep(4, pinned(), ctx(dangling, { selectedUnitId: 'r9' })), ctx(dangling, { selectedUnitId: 'r9' }));
    expect(onDangling.rooms.map(room => room.id)).toEqual(['r1', 'r2']);
    expect(onDangling.splitReady).toBe(false);

    const acrossFloors = { ...built(), units: [...built().units, unit('r8', 'b1', 'f2', 'u1')] };
    const onAcross = read(enterStep(4, pinned(), ctx(acrossFloors, { selectedUnitId: 'r8' })), ctx(acrossFloors, { selectedUnitId: 'r8' }));
    expect(onAcross.splitReady).toBe(false);
  });
});

describe('the record step', () => {
  const practice = (extra: Partial<Observation> = {}) => record('o1', 'b1', { floorId: 'f2', unitId: 'r1', followUp: { action: '再次上門派發資料', status: 'OPEN' }, ...extra });
  /** The split step latched r1, so the practice record has to be on r1. */
  const atRecord = (snapshot: OutreachSnapshot, over: Partial<TourFacts> = {}) =>
    read(enterStep(5, split(snapshot), ctx(snapshot, over)), ctx(snapshot, over));

  it('wants a new record on the room that was split', () => {
    const reading = atRecord({ ...built(), observations: [practice()] });

    expect(reading.recordReady).toBe(true);
    expect(reading.practiceRecord?.id).toBe('o1');
    expect(reading.task).toEqual({ buildingId: 'b1', unitId: 'r1', action: '再次上門派發資料', observationId: 'o1', practice: true });
  });

  it('does not accept a record on the building, or on a plain unit', () => {
    const onBuilding = atRecord({ ...built(), observations: [record('o2', 'b1', { floorId: 'f2' })] });
    expect(onBuilding.recordReady).toBe(false);
    expect(onBuilding.recordElsewhere).toBe(true);

    const onPlainUnit = atRecord({ ...built(), observations: [record('o3', 'b1', { floorId: 'f2', unitId: 'u3' })] });
    expect(onPlainUnit.recordReady).toBe(false);
    expect(onPlainUnit.recordElsewhere).toBe(true);
  });

  it('does not accept a record on the other room of the same split', () => {
    const reading = atRecord({ ...built(), observations: [record('o4', 'b1', { floorId: 'f2', unitId: 'r2' })] });

    expect(reading.recordReady).toBe(false);
    expect(reading.recordElsewhere).toBe(true);
  });

  it('does not accept a record on another building', () => {
    const elsewhere = { ...built(), buildings: [...built().buildings, building('b9')], observations: [record('o5', 'b9', { unitId: 'r1' })] };

    expect(atRecord(elsewhere).recordReady).toBe(false);
  });

  it('does not accept a record the person withdrew again', () => {
    const snapshot = { ...built(), observations: [withdrawObservation(practice(), operator, at)] };

    expect(atRecord(snapshot).recordReady).toBe(false);
  });

  it('does not accept a record a correction replaced', () => {
    const snapshot = { ...built(), observations: [practice(), record('o6', 'b1', { floorId: 'f2', unitId: 'u3', correctsObservationId: 'o1' })] };
    const reading = atRecord(snapshot);

    expect(reading.newObservations.map(item => item.id)).toEqual(['o6']);
    expect(reading.recordReady).toBe(false);
    expect(reading.recordElsewhere).toBe(true);
  });

  it('cannot be satisfied before a room was split', () => {
    const snapshot = { ...built(), observations: [practice()] };
    const reading = read(enterStep(5, pinned(), ctx(snapshot)), ctx(snapshot));

    expect(reading.recordReady).toBe(false);
    expect(reading.recordElsewhere).toBe(true);
  });

  it('falls back to an existing open task when the record carries no follow-up', () => {
    const old = record('old', 'b1', { unitId: 'u1', followUp: { action: '預設跟進', status: 'OPEN' } });
    const snapshot = { ...built(), observations: [old, record('o1', 'b1', { floorId: 'f2', unitId: 'r1' })] };
    // The task was there before the practice began; the building and the record were not.
    const reading = atRecord(snapshot);

    expect(reading.recordReady).toBe(true);
    expect(reading.practiceRecord?.id).toBe('o1');
    expect(reading.task).toEqual({ buildingId: 'b1', unitId: 'u1', action: '預設跟進', observationId: 'old', practice: false });
  });

  it('never calls a follow-up on another building the practice task', () => {
    const snapshot = {
      ...built(),
      buildings: [...built().buildings, building('b2')],
      observations: [record('o1', 'b1', { floorId: 'f2', unitId: 'r1' }), record('o9', 'b2', { followUp: { action: '其他大廈跟進', status: 'OPEN' } })],
    };
    const reading = atRecord(snapshot);

    expect(reading.recordReady).toBe(true);
    expect(reading.task).toEqual({ buildingId: 'b2', action: '其他大廈跟進', observationId: 'o9', practice: false });
  });

  it('takes the record that carries the open task, not a later one that does not', () => {
    const later = record('o2', 'b1', { floorId: 'f2', unitId: 'r1', occurredAt: '2026-01-06T02:00:00.000Z', recordedAt: '2026-01-06T02:00:00.000Z' });
    const reading = atRecord({ ...built(), observations: [practice(), later] });

    expect(reading.practiceRecord?.id).toBe('o1');
    expect(reading.task).toEqual({ buildingId: 'b1', unitId: 'r1', action: '再次上門派發資料', observationId: 'o1', practice: true });
  });

  it('takes the latest record when none of them carries a task', () => {
    const earlier = record('o1', 'b1', { floorId: 'f2', unitId: 'r1', occurredAt: '2026-01-04T02:00:00.000Z', recordedAt: '2026-01-04T02:00:00.000Z' });
    const latest = record('o2', 'b1', { floorId: 'f2', unitId: 'r1', occurredAt: '2026-01-06T02:00:00.000Z', recordedAt: '2026-01-06T02:00:00.000Z' });
    const reading = atRecord({ ...built(), observations: [latest, earlier] });

    expect(reading.practiceRecord?.id).toBe('o2');
    expect(reading.task).toBeUndefined();
  });

  it('breaks a tie between two records of the same moment by which was written last', () => {
    const reading = atRecord({ ...built(), observations: [record('o1', 'b1', { floorId: 'f2', unitId: 'r1' }), record('o2', 'b1', { floorId: 'f2', unitId: 'r1' })] });

    expect(reading.practiceRecord?.id).toBe('o2');
  });
});

describe('finding the task again', () => {
  const snapshot = { ...built(), observations: [record('o1', 'b1', { floorId: 'f2', unitId: 'r1', followUp: { action: '再次上門派發資料', status: 'OPEN' } })] };
  const start = (from: OutreachSnapshot = snapshot): TourProgress => enterStep(6, split(from), ctx(from));

  it('needs 待跟進 with a query that reaches the task, then the room opened, then the list cleared', () => {
    let progress = start();

    progress = tick(progress, ctx(snapshot, { query: '派發' }));
    expect(progress.step).toBe(6);
    expect(progress.taskFound).toBe(false);

    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發' }));
    expect(progress.step).toBe(6);
    expect(progress.taskFound).toBe(true);

    // The building alone is not the room the task sits on.
    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1' }));
    expect(progress.step).toBe(6);
    expect(progress.taskOpened).toBe(false);

    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1' }));
    expect(progress.taskOpened).toBe(true);
    expect(progress.step).toBe(6);

    progress = tick(progress, ctx(snapshot, { selectedBuildingId: 'b1', selectedUnitId: 'r1' }));
    expect(progress.step).toBe(7);
  });

  it('does not count a query typed in the full list, or a room opened from it', () => {
    const typed = tick(start(), ctx(snapshot, { query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1' }));
    expect(typed.taskFound).toBe(false);
    expect(typed.taskOpened).toBe(false);

    let progress = start();
    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發' }));
    expect(progress.taskFound).toBe(true);
    progress = tick(progress, ctx(snapshot, { selectedBuildingId: 'b1', selectedUnitId: 'r1' }));
    expect(progress.taskOpened).toBe(false);
    expect(progress.step).toBe(6);
  });

  it('does not count the building’s own name; only the task’s wording reaches it', () => {
    const progress = tick(start(), ctx(snapshot, { filter: 'FOLLOWUP', query: 'b1大廈', selectedBuildingId: 'b1', selectedUnitId: 'r1' }));

    expect(progress.taskFound).toBe(false);
    expect(progress.taskOpened).toBe(false);
    expect(progress.step).toBe(6);
  });

  it('does not count a query that only reaches another building’s task', () => {
    const other = {
      ...snapshot,
      buildings: [...snapshot.buildings, building('b2')],
      observations: [...snapshot.observations, record('o9', 'b2', { unitId: 'x1', followUp: { action: '派發單張', status: 'OPEN' } })],
    };
    const progress = tick(start(other), ctx(other, { filter: 'FOLLOWUP', query: '單張' }));

    expect(progress.taskFound).toBe(false);
    expect(progress.step).toBe(6);
  });

  it('does not count opening the room without having searched for the task', () => {
    const progress = tick(start(), ctx(snapshot, { selectedBuildingId: 'b1', selectedUnitId: 'r1' }));

    expect(progress.taskOpened).toBe(false);
    expect(progress.step).toBe(6);
  });

  it('does not count finding and opening the task in one pass', () => {
    const progress = tick(start(), ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1' }));

    expect(progress.taskFound).toBe(true);
    expect(progress.taskOpened).toBe(false);
    expect(progress.step).toBe(6);
  });

  it('does not count the room that was already selected when the search succeeded', () => {
    const found = tick(start(), ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1', selectionSeq: 1 }));

    expect(found.taskFound).toBe(true);
    expect(found.taskOpened).toBe(false);

    // Typing in the search box is not a pick: nothing was opened.
    const typed = tick(found, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1', selectionSeq: 1 }));
    expect(typed.taskOpened).toBe(false);
    expect(typed.step).toBe(6);
  });

  it('counts the room opened after the result was pressed', () => {
    let progress = tick(start(), ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1', selectionSeq: 1 }));
    expect(progress.taskFound).toBe(true);

    // Pressing the result goes through selectBuilding, which drops the room again.
    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectionSeq: 2 }));
    expect(progress.taskOpened).toBe(false);

    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1', selectionSeq: 3 }));
    expect(progress.taskOpened).toBe(true);
  });

  it('counts a building-level task pressed in the result list, even when the building was already selected', () => {
    const level = {
      ...built(),
      observations: [
        record('o1', 'b1', { floorId: 'f2', unitId: 'r1' }),
        record('o2', 'b1', { followUp: { action: '大廈層級跟進', status: 'OPEN' } }),
      ],
    };
    let progress = enterStep(6, split(level), ctx(level));
    expect(read(progress, ctx(level)).task).toEqual({ buildingId: 'b1', action: '大廈層級跟進', observationId: 'o2', practice: false });

    // The building was already selected before the search.
    progress = tick(progress, ctx(level, { filter: 'FOLLOWUP', query: '大廈層級跟進', selectedBuildingId: 'b1', selectionSeq: 4 }));
    expect(progress.taskFound).toBe(true);
    expect(progress.taskOpened).toBe(false);

    // Pressing the result does not change the selection, but it is a pick.
    progress = tick(progress, ctx(level, { filter: 'FOLLOWUP', query: '大廈層級跟進', selectedBuildingId: 'b1', selectionSeq: 5 }));
    expect(progress.taskOpened).toBe(true);
  });

  it('still counts a selection that moved onto the room without a pick', () => {
    let progress = tick(start(), ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectionSeq: 1 }));
    expect(progress.taskFound).toBe(true);
    expect(progress.taskOpened).toBe(false);

    // Something that is not a pick moved the selection onto the room.
    progress = tick(progress, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1', selectionSeq: 1 }));
    expect(progress.taskOpened).toBe(true);
  });

  it('remembers what the search saw only once, while the same task is held', () => {
    const found = tick(start(), ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectionSeq: 1 }));
    expect(found.foundSeq).toBe(1);

    // A later pick elsewhere must not rewrite what the search already had.
    const again = tick(found, ctx(snapshot, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectionSeq: 9 }));
    expect(again).toBe(found);
    expect(again.foundSeq).toBe(1);
  });

  it('is satisfied when the workspace has no open task at all', () => {
    const quiet = { ...built(), observations: [record('o1', 'b1', { floorId: 'f2', unitId: 'r1' })] };
    const progress = enterStep(6, split(quiet), ctx(quiet));
    const reading = read(progress, ctx(quiet));

    expect(reading.task).toBeUndefined();
    expect(reading.done).toBe(true);
    expect(progress.armed).toBe(false);
  });

  it('drops the flags when the practice task is closed, so a replay cannot tick the row', () => {
    const withOther = {
      ...snapshot,
      buildings: [...snapshot.buildings, building('b2')],
      observations: [...snapshot.observations, record('o9', 'b2', { unitId: 'x1', followUp: { action: '其他跟進', status: 'OPEN' } })],
    };
    let progress = start(withOther);
    progress = tick(progress, ctx(withOther, { filter: 'FOLLOWUP', query: '派發' }));
    progress = tick(progress, ctx(withOther, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1' }));
    expect(progress.taskFound && progress.taskOpened).toBe(true);

    const closed = { ...withOther, followUpEvents: [{ ...flags, id: 'e1', observationId: 'o1', action: 'DONE' as const, at, operator }] };
    const replayed = restart(progress, ctx(closed));

    expect(replayed.taskFound).toBe(false);
    expect(replayed.taskOpened).toBe(false);
    const again = enterStep(6, replayed, ctx(closed));
    expect(again.armed).toBe(true);
    expect(tick(again, ctx(closed)).step).toBe(6);
  });

  it('drops the flags when the practice record is withdrawn, even without a replay', () => {
    const withOther = {
      ...snapshot,
      buildings: [...snapshot.buildings, building('b2')],
      observations: [...snapshot.observations, record('o9', 'b2', { unitId: 'x1', followUp: { action: '其他跟進', status: 'OPEN' } })],
    };
    let progress = start(withOther);
    progress = tick(progress, ctx(withOther, { filter: 'FOLLOWUP', query: '派發' }));
    progress = tick(progress, ctx(withOther, { filter: 'FOLLOWUP', query: '派發', selectedBuildingId: 'b1', selectedUnitId: 'r1' }));
    expect(progress.taskFound && progress.taskOpened).toBe(true);

    const withdrawn = { ...withOther, observations: withOther.observations.map(item => item.id === 'o1' ? withdrawObservation(item, operator, at) : item) };
    const after = tick(progress, ctx(withdrawn, { selectedBuildingId: 'b1', selectedUnitId: 'r1' }));

    expect(after.taskFound).toBe(false);
    expect(after.taskOpened).toBe(false);
    expect(after.step).toBe(6);
  });
});

describe('the closing steps', () => {
  it('moves on once the settings page shows the contact hint, and the last caption never moves by itself', () => {
    const snapshot = snapshotWith();
    const progress = enterStep(7, createProgress(snapshot), ctx(snapshot));

    expect(tick(progress, ctx(snapshot, { settingsOpen: true })).step).toBe(7);
    const next = tick(progress, ctx(snapshot, { settingsOpen: true, contactHintVisible: true }));

    expect(next.step).toBe(LAST_STEP);
    expect(next.armed).toBe(false);
    expect(tick(next, ctx(snapshot, { settingsOpen: true, contactHintVisible: true }))).toBe(next);
  });

  it('never arms the closing caption and never calls it done', () => {
    const snapshot = snapshotWith();
    const shown = ctx(snapshot, { settingsOpen: true, contactHintVisible: true });
    const progress = enterStep(LAST_STEP, createProgress(snapshot), shown);

    expect(progress.armed).toBe(false);
    expect(read(progress, shown).done).toBe(false);
  });
});

describe('an unsaved form', () => {
  it('refuses back, skip, restart and enterStep while the editor is open', () => {
    const snapshot = built();
    const progress = enterStep(4, pinned(), ctx(snapshot));
    const editing = ctx(snapshot, { selectedUnitId: 'r1', editorOpen: true });

    expect(back(progress, editing)).toBe(progress);
    expect(skip(progress, editing)).toBe(progress);
    expect(restart(progress, editing)).toBe(progress);
    expect(enterStep(0, progress, editing)).toBe(progress);
  });

  it('still lets tick fold in what the screen shows', () => {
    const snapshot = built();
    const progress = enterStep(4, pinned(), ctx(snapshot));
    const opened = tick(progress, ctx(snapshot, { selectedUnitId: 'r1', editorOpen: true }));

    expect(opened.roomId).toBe('r1');
    expect(opened.step).toBe(5);
  });
});

describe('object identity', () => {
  it('returns the same progress after a latch flips, and again when nothing changes', () => {
    const snapshot = snapshotWith();
    const start = createProgress(snapshot);
    const latched = tick(start, ctx(snapshot, { importOpen: true }));

    expect(latched).not.toBe(start);
    expect(latched.workbenchOpened).toBe(true);
    expect(tick(latched, ctx(snapshot, { importOpen: true }))).toBe(latched);
    expect(tick(latched, ctx(snapshot))).toBe(latched);
  });

  it('returns the same progress from every transition that changes nothing', () => {
    const snapshot = snapshotWith();
    const progress = enterStep(2, createProgress(snapshot), ctx(snapshot));

    expect(tick(progress, ctx(snapshot))).toBe(progress);
    expect(enterStep(2, progress, ctx(snapshot))).toBe(progress);
    expect(absorb(progress, snapshot)).toBe(progress);
    expect(back(progress, ctx(snapshot))).not.toBe(progress);
    expect(skip(progress, ctx(snapshot))).not.toBe(progress);
    expect(restart(progress, ctx(snapshot))).not.toBe(progress);
  });
});

describe('the baseline', () => {
  it('starts from the workspace that is already loaded, so demo rows are not new', () => {
    const loaded = snapshotWith({ buildings: [building('demo')], observations: [record('old', 'demo')] });
    const reading = read(createProgress(loaded), ctx(loaded));

    expect(reading.newBuildings).toEqual([]);
    expect(reading.newObservations).toEqual([]);
  });
});

describe('rows that arrived by an import', () => {
  /** The workbook as the parser produced it: only the rows the archive carried. */
  const archive = snapshotWith({ buildings: [building('b0')], observations: [record('old', 'b0')] });
  /** The workspace after the merge: the archive rows plus what the member added themselves. */
  const workspace = {
    ...built(),
    buildings: [building('b0'), building('b1')],
    observations: [record('old', 'b0'), record('o1', 'b1', { floorId: 'f2', unitId: 'r1' })],
  };

  it('keeps the member’s own building and record new when the archive side is absorbed', () => {
    // Absorbing the workspace instead would fold the member's own rows into the baseline
    // and leave rows 2, 3 and 6 impossible to finish.
    const progress = absorb(split(workspace), archive);
    const reading = read(enterStep(5, progress, ctx(workspace)), ctx(workspace));

    expect(reading.newBuildings.map(item => item.id)).toEqual(['b1']);
    expect(reading.newObservations.map(item => item.id)).toEqual(['o1']);
    expect(reading.recordReady).toBe(true);
    expect(reading.practiceRecord?.id).toBe('o1');
  });

  it('does not count the imported building or record as the member’s own', () => {
    const absorbed = absorb(createProgress(snapshotWith()), archive);
    const reading = read(absorbed, ctx(workspace));

    expect(reading.newBuildings.map(item => item.id)).not.toContain('b0');
    expect(reading.newObservations.map(item => item.id)).not.toContain('old');
    // The imported building on its own cannot finish the first building row either.
    expect(read(enterStep(1, absorbed, ctx(archive)), ctx(archive)).done).toBe(false);
  });

  it('leave the step and the person’s own work alone', () => {
    const own = snapshotWith({ buildings: [building('b1')] });
    const progress = enterStep(2, createProgress(snapshotWith()), ctx(own));
    const after = absorb(progress, snapshotWith({ buildings: [building('b9')], observations: [record('o9', 'b9')] }));

    expect(after.step).toBe(2);
    expect(read(after, ctx(own)).newBuildings.map(item => item.id)).toEqual(['b1']);
  });
});

describe('what the screen reports', () => {
  it('treats a pick as a change even when nothing else moved', () => {
    const base = facts();

    expect(sameFacts(base, facts())).toBe(true);
    expect(sameFacts(base, facts({ selectionSeq: 0 }))).toBe(true);
    expect(sameFacts(base, facts({ selectionSeq: 1 }))).toBe(false);
    expect(sameFacts(base, facts({ addedBuildingId: 'b1' }))).toBe(false);
    expect(sameFacts(base, facts({ contactHintVisible: true }))).toBe(false);
    expect(sameFacts(base, facts({ importSample: true }))).toBe(false);
  });
});

describe('the settings row keeps its tick', () => {
  it('is done once the contact hint has been on screen, and stays done back on the workspace', () => {
    const snapshot = snapshotWith();
    const progress = enterStep(7, createProgress(snapshot), ctx(snapshot));

    expect(read(progress, ctx(snapshot)).done).toBe(false);
    // The page is open, the hint is not on screen yet.
    expect(tick(progress, ctx(snapshot, { settingsOpen: true })).step).toBe(7);

    const seen = tick(progress, ctx(snapshot, { settingsOpen: true, contactHintVisible: true }));
    expect(seen.settingsSeen).toBe(true);
    expect(seen.step).toBe(LAST_STEP);

    // Back on the workspace the row is still ticked, so the card cannot lose the tick.
    const back = enterStep(7, seen, ctx(snapshot));
    expect(read(back, ctx(snapshot)).done).toBe(true);
    expect(read(back, ctx(snapshot, { settingsOpen: true, contactHintVisible: true })).done).toBe(true);
  });

  it('only latches on its own row, so an earlier look at the hint does not tick it', () => {
    const snapshot = snapshotWith();
    const early = tick(createProgress(snapshot), ctx(snapshot, { settingsOpen: true, contactHintVisible: true }));

    expect(early.settingsSeen).toBeFalsy();
    expect(read(enterStep(7, early, ctx(snapshot)), ctx(snapshot)).done).toBe(false);
  });

  it('starts again on a replay', () => {
    const snapshot = snapshotWith();
    const seen = tick(enterStep(7, createProgress(snapshot), ctx(snapshot)), ctx(snapshot, { settingsOpen: true, contactHintVisible: true }));
    expect(seen.settingsSeen).toBe(true);

    const replayed = restart(seen, ctx(snapshot));
    expect(replayed.settingsSeen).toBe(false);
    expect(replayed.step).toBe(0);
  });
});

describe('hands-on building choices', () => {
  const start = snapshotWith();
  const one = snapshotWith({ buildings: [building('manual')] });
  const added = ctx(one, { addedBy: { manual: 'map' }, addedBuildingId: 'manual' });
  it('distinguishes a map pick from search even after two manual additions', () => {
    const map = enterStep(1, createProgress(start), ctx(start, { addedBy: {} }));
    const search = tick(map, added);
    expect(search.step).toBe(2);
    expect(search.targetId).toBeUndefined();
    const two = snapshotWith({ buildings: [...one.buildings, building('other')] });
    expect(tick(search, ctx(two, { addedBy: { manual: 'map', other: 'map' } })).step).toBe(2);
    const built = tick(search, ctx(two, { addedBy: { manual: 'map', other: 'search' }, addedBuildingId: 'other' }));
    expect(built).toMatchObject({ step: 3, targetId: 'other' });
  });
  it('can use one map building if the search exercise is skipped', () => {
    const search = enterStep(2, createProgress(start), added);
    expect(skip(search, added)).toMatchObject({ step: 3, targetId: 'manual' });
  });
  it('can recover from skipping both exercises before adding a building', () => {
    const structure = enterStep(3, createProgress(start), ctx(start, { addedBy: {} }));
    expect(tick(structure, added).targetId).toBe('manual');
  });
});

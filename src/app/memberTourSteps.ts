import { filterBuildings } from '../domain/buildingSearch';
import { floorUnitGroups } from '../domain/structure';
import { openTaskTextByBuilding } from '../domain/taskSearch';
import { effectiveObservations, getOpenFollowUps, latestObservation, type Building, type Observation, type OutreachSnapshot, type Unit } from '../domain/types';

/**
 * The hands-on practice tour for the member preview, as pure logic.
 *
 * Nothing in here touches the DOM or the clock. A step advances only when the
 * workspace itself shows the result the step asked for — a new building, a real
 * floor, a split room, a saved record, a task that can be found again — never
 * because a button was clicked or some time passed. The component reads the
 * screen to decide where the hint points; this module decides what counts as done.
 *
 * What the practice is about is pinned while it happens: the building added in step 3
 * (`targetId`) and the room split in step 5 (`roomId`). Every later row looks only at
 * those two, so selecting something else afterwards cannot move the goalposts.
 */
export const TOUR_STEPS = ['workbench', 'addManual', 'addSearch', 'structure', 'split', 'record', 'findTask', 'settings', 'finish'] as const;
export type TourStepId = (typeof TOUR_STEPS)[number];
export const LAST_STEP = TOUR_STEPS.length - 1;

/** What the screen currently shows. Reported by the app; never guessed here. */
export interface TourFacts {
  /** The 紙本與 Excel workbench is open. */
  importOpen: boolean;
  /** A parsed file is being previewed inside it. */
  importPreviewed: boolean;
  /** The preview on screen is the built-in fictional sample rather than a private upload. */
  importSample?: boolean;
  filter: 'ALL' | 'FOLLOWUP';
  query: string;
  /** The 記錄今次結果 editor is open. */
  editorOpen: boolean;
  settingsOpen: boolean;
  /** The contact hint is on screen in the settings page. */
  contactHintVisible?: boolean;
  /** Desktop layout: independent floating cards rather than the phone drawer. */
  floating: boolean;
  sheetSnap: string;
  selectedBuildingId?: string;
  selectedUnitId?: string;
  /** The id the add panel returned for the building it just saved. */
  addedBuildingId?: string;
  addedBy?: Record<string, 'map' | 'search'>;
  finderOpen?: boolean;
  /** 人在画面上主动挑选的累计次数（列表卡片、单位、楼层、地图大厦、任务）；打字不算。 */
  selectionSeq?: number;
}

export const NO_FACTS: TourFacts = {
  importOpen: false, importPreviewed: false, filter: 'ALL', query: '', editorOpen: false,
  settingsOpen: false, floating: true, sheetSnap: 'collapsed',
};

/**
 * What existed when the practice began. Replaying keeps it, so a second run never
 * asks for a second building or a second record.
 */
export interface TourBaseline { buildingIds: readonly string[]; observationIds: readonly string[] }

export interface TourProgress {
  step: number;
  /**
   * Set when a step is entered with its condition unmet. Only an armed step may
   * advance itself; a step that was already satisfied when it came up stays put
   * and shows its tick, so going back never skips ahead on its own.
   */
  armed: boolean;
  /** Seen once: the workbench was opened, and a preview was on screen in it. */
  workbenchOpened: boolean;
  workbenchPreviewed: boolean;
  /** Seen once: the task was found through 待跟進 by its own wording, and its room was opened. */
  taskFound: boolean;
  taskOpened: boolean;
  /** The building the practice is about, pinned when step 3 was left with two new buildings. */
  targetId?: string;
  /** The split room the practice record has to be on, latched on the split step. */
  roomId?: string;
  /** The task `taskFound` and `taskOpened` belong to. A different task drops both. */
  taskObservationId?: string;
  /** Seen once: the contact hint was on screen in the settings page. Walking back does not untick the row. */
  settingsSeen?: boolean;
  /**
   * Internal: what was on screen when the search succeeded — the selection and the pick
   * counter at that moment. Written once, on the pass that latches `taskFound`, and never
   * rewritten while the same task is held, so opening the task has to be a later pick or a
   * selection that is not the one the search already had.
   */
  foundSelection?: { buildingId?: string; unitId?: string };
  foundSeq?: number;
  baseline: TourBaseline;
}

export interface TourContext { snapshot: OutreachSnapshot; facts: TourFacts }

export interface TourReading {
  /** The progress with this pass's observations latched in. */
  progress: TourProgress;
  facts: TourFacts;
  done: boolean;
  newBuildings: Building[];
  newObservations: Observation[];
  /** The building the practice is about: the one pinned when step 3 was completed. */
  target?: Building;
  floors: number;
  /** Floors of the target carrying at least two units of their own. */
  wideFloors: number;
  /** The rooms of the target's verified splits: a real parent on a floor of the target, two rooms or more. */
  rooms: Unit[];
  structureReady: boolean;
  splitReady: boolean;
  recordReady: boolean;
  /** A new record exists, but not on the room the practice split. */
  recordElsewhere: boolean;
  practiceRecord?: Observation;
  /** The task the next step looks for: the practice record's own, else one on the target, else any. */
  task?: { buildingId: string; unitId?: string; action: string; observationId: string; practice: boolean };
  taskFoundNow: boolean;
  taskOpenedNow: boolean;
}

export function createProgress(snapshot: OutreachSnapshot): TourProgress {
  return {
    step: 0,
    armed: true,
    workbenchOpened: false,
    workbenchPreviewed: false,
    taskFound: false,
    taskOpened: false,
    baseline: {
      buildingIds: snapshot.buildings.map(building => building.id),
      // Every row that was already there, withdrawn ones included: a record withdrawn
      // later must not come back as something the person wrote.
      observationIds: snapshot.observations.map(observation => observation.id),
    },
  };
}

/** How many floors and how many units per floor the practice asks for. */
export const PRACTICE_FLOORS = 2;
export const PRACTICE_UNITS_PER_FLOOR = 2;

export function read(progress: TourProgress, ctx: TourContext): TourReading {
  const { snapshot, facts } = ctx;
  const newBuildings = newBuildingsOf(progress.baseline, snapshot);
  const baseObservations = new Set(progress.baseline.observationIds);
  // A record the person withdrew, or one a correction replaced, is not a saved record.
  const newObservations = effectiveObservations(snapshot).filter(observation => !baseObservations.has(observation.id));

  const target = progress.targetId === undefined ? undefined : snapshot.buildings.find(building => building.id === progress.targetId);
  const floors = target ? snapshot.floors.filter(floor => floor.buildingId === target.id) : [];
  // The app's own reading of a floor: its units, each with the rooms split from it.
  const groups = floors.map(floor => floorUnitGroups(snapshot, floor.id));
  const wideFloors = groups.filter(entries => entries.length >= PRACTICE_UNITS_PER_FLOOR).length;
  const structureReady = floors.length >= PRACTICE_FLOORS && wideFloors >= PRACTICE_FLOORS;
  // A split only counts when the parent really is a unit of a floor of the target and it
  // really was divided: a dangling `parentUnitId` or a single room proves nothing.
  const rooms = groups.flat().filter(group => group.rooms.length >= 2).flatMap(group => group.rooms);
  const roomIds = new Set(rooms.map(room => room.id));
  const roomId = TOUR_STEPS[progress.step] === 'split' && facts.selectedUnitId !== undefined && roomIds.has(facts.selectedUnitId)
    ? facts.selectedUnitId : progress.roomId;
  const splitReady = roomId !== undefined && roomIds.has(roomId);

  // On that exact room: a row that only names the room's id but belongs to another
  // building is not a record of this building's room.
  const onRoom = roomId === undefined || target === undefined
    ? []
    : newObservations.filter(observation => observation.unitId === roomId && observation.buildingId === target.id);
  const open = getOpenFollowUps(snapshot);
  // The record the row is about: the one carrying the open task, else the latest. Which is
  // latest is the domain's own call (`occurredAt`, then `recordedAt`); array order is only
  // the tie-break, so a later row wins an exact tie.
  const withTask = onRoom.filter(observation => open.some(item => item.observationId === observation.id));
  const practiceRecord = latestObservation([...withTask].reverse()) ?? latestObservation([...onRoom].reverse());
  const recordReady = practiceRecord !== undefined;
  const recordElsewhere = !recordReady && newObservations.length > 0;

  const practiceTask = practiceRecord ? open.find(item => item.observationId === practiceRecord.id) : undefined;
  const chosen = practiceTask ?? (target ? open.find(item => item.buildingId === target.id) : undefined) ?? open[0];
  const task = chosen && {
    buildingId: chosen.buildingId,
    ...(chosen.unitId !== undefined ? { unitId: chosen.unitId } : {}),
    action: chosen.action,
    observationId: chosen.observationId,
    practice: practiceTask !== undefined && chosen.observationId === practiceTask.observationId,
  };

  // The two flags belong to one task: a different task, or none, drops them.
  const sameTask = task !== undefined && progress.taskObservationId === task.observationId;
  const foundBefore = sameTask && progress.taskFound;
  const openedBefore = sameTask && progress.taskOpened;
  const taskFoundNow = foundByQuery(task, snapshot, facts);
  // Opening the task means the person picked it: the selection has to reach the task's own
  // room (or building), and it has to be a later pick or a selection that is not the one
  // the search already had. Typing in the search box is not a pick.
  const selection = { buildingId: facts.selectedBuildingId, unitId: facts.selectedUnitId };
  const moved = progress.foundSelection === undefined
    || selection.buildingId !== progress.foundSelection.buildingId
    || selection.unitId !== progress.foundSelection.unitId;
  const picked = (facts.selectionSeq ?? 0) > (progress.foundSeq ?? 0);
  const taskOpenedNow = foundBefore && task !== undefined
    && (facts.filter === 'FOLLOWUP' || facts.query.trim() !== '')
    && (task.unitId !== undefined ? facts.selectedUnitId === task.unitId : facts.selectedBuildingId === task.buildingId)
    && (moved || picked);

  const onFindTask = TOUR_STEPS[progress.step] === 'findTask';
  // The pass that latches the search is the one that remembers what was on screen and how
  // many picks had been made; while the same task is held they are never rewritten.
  const latchingFound = onFindTask && taskFoundNow && !foundBefore;
  const latched: TourProgress = {
    ...progress,
    workbenchOpened: progress.workbenchOpened || facts.importOpen,
    workbenchPreviewed: progress.workbenchPreviewed || (facts.importOpen && facts.importPreviewed),
    roomId,
    // Off this step the flags only ever fall; on it they are re-latched for whichever
    // task the row is asking for now, and opening waits for a search that already happened.
    taskObservationId: onFindTask ? task?.observationId : progress.taskObservationId,
    taskFound: onFindTask ? foundBefore || taskFoundNow : foundBefore,
    taskOpened: onFindTask ? openedBefore || taskOpenedNow : openedBefore,
    foundSelection: latchingFound ? selection : progress.foundSelection,
    foundSeq: latchingFound ? facts.selectionSeq ?? 0 : progress.foundSeq,
    // Seen once, and only on the row that asks for it: the hint has to be on screen, but
    // walking back to the workspace must not untick the row.
    settingsSeen: TOUR_STEPS[progress.step] === 'settings'
      ? progress.settingsSeen || (facts.settingsOpen && facts.contactHintVisible === true)
      : progress.settingsSeen,
  };

  const reading: Omit<TourReading, 'done'> = {
    progress: latched, facts, newBuildings, newObservations, target, floors: floors.length, wideFloors, rooms,
    structureReady, splitReady, recordReady, recordElsewhere, practiceRecord, task, taskFoundNow, taskOpenedNow,
  };
  return { ...reading, done: stepDone(TOUR_STEPS[latched.step], reading) };
}

function newBuildingsOf(baseline: TourBaseline, snapshot: OutreachSnapshot): Building[] {
  const base = new Set(baseline.buildingIds);
  return snapshot.buildings.filter(building => !base.has(building.id));
}

/**
 * Step 3 is about one building: the one the add panel returned, else the one now selected,
 * else the newest. It is pinned once — as soon as the workspace holds two new buildings —
 * and never follows the selection again. `recover` is for the passes that are not leaving
 * step 3 on purpose: a second building appearing while the person is elsewhere must not be
 * able to change what the practice is about after the fact.
 */
function pinTarget(progress: TourProgress, ctx: TourContext, recover = false): TourProgress {
  if (progress.targetId !== undefined || (!recover && TOUR_STEPS[progress.step] !== 'addSearch')) return progress;
  const newBuildings = newBuildingsOf(progress.baseline, ctx.snapshot);
  // A person may choose just one route. Leaving the search row pins that
  // building, but a later unrelated addition must never replace it.
  if (ctx.facts.addedBy) {
    if (!newBuildings.length) return progress;
    // Recover if both exercises were skipped and the first building was
    // created later, while the person was trying to edit its structure.
    if (recover && !['structure', 'split', 'record'].includes(TOUR_STEPS[progress.step])) return progress;
  } else if (newBuildings.length < 2) return progress;
  const ids = new Set(newBuildings.map(building => building.id));
  const named = [ctx.facts.addedBuildingId, ctx.facts.selectedBuildingId].find(id => id !== undefined && ids.has(id));
  return { ...progress, targetId: named ?? newBuildings[newBuildings.length - 1].id };
}

/**
 * The app's own search, asked whether the query reaches the task's own wording. Only that
 * wording counts — the row asks for the follow-up action, so the building's name or address
 * matching is not enough. `openTaskTextByBuilding` decides what a task's wording is; the
 * snapshot is narrowed to this one task so no other task's wording can answer for it.
 */
function reachesOwnWording(task: NonNullable<TourReading['task']>, snapshot: OutreachSnapshot, query: string): boolean {
  const own = openTaskTextByBuilding({ ...snapshot, observations: snapshot.observations.filter(observation => observation.id === task.observationId) });
  return filterBuildings([{ id: task.buildingId, name: '', address: '' }], query, own).length === 1;
}

/** Found means 待跟進, plus a query that reaches the task's wording and lists its building. */
function foundByQuery(task: TourReading['task'], snapshot: OutreachSnapshot, facts: TourFacts): boolean {
  if (!task || facts.filter !== 'FOLLOWUP' || facts.query.trim() === '') return false;
  if (!reachesOwnWording(task, snapshot, facts.query)) return false;
  // Built only here: the task map is not needed on a pass that is not searching for the task.
  return filterBuildings(snapshot.buildings, facts.query, openTaskTextByBuilding(snapshot)).some(building => building.id === task.buildingId);
}

function stepDone(id: TourStepId, reading: Omit<TourReading, 'done'>): boolean {
  switch (id) {
    case 'workbench':
      // The preview latch already required the panel to be open with a preview in it, so
      // closing the panel is enough: the app keeps reporting the last preview it parsed.
      return reading.progress.workbenchOpened && reading.progress.workbenchPreviewed
        && !reading.facts.importOpen;
    case 'addManual':
      return reading.facts.addedBy
        ? reading.newBuildings.some(b => reading.facts.addedBy?.[b.id] === 'map')
        : reading.newBuildings.length >= 1;
    case 'addSearch':
      return reading.facts.addedBy
        ? reading.newBuildings.some(b => reading.facts.addedBy?.[b.id] === 'search')
        : reading.newBuildings.length >= 2;
    case 'structure':
      return reading.structureReady;
    case 'split':
      return reading.splitReady;
    case 'record':
      return reading.recordReady;
    case 'findTask':
      // Nothing to look for: with no open task anywhere the row cannot stay open.
      if (!reading.task) return true;
      // Found and opened, then the list put back to every building with nothing typed.
      return reading.progress.taskFound && reading.progress.taskOpened
        && reading.facts.filter === 'ALL' && reading.facts.query.trim() === '';
    case 'settings':
      // Seen once: leaving the settings page must not untick the row.
      return reading.progress.settingsSeen === true;
    case 'finish':
      // The closing caption is a caption: it moves on when the person says so.
      return false;
  }
}

/**
 * Whether the row for `id` is satisfied on this reading. The card renders its ticks from
 * this; it must not re-derive the rule, or the two would drift apart.
 */
export function rowDone(id: TourStepId, reading: TourReading): boolean {
  return stepDone(id, reading);
}

/** Move to a step; it arms itself only if there is still something to do in it. */
function moveTo(index: number, progress: TourProgress, ctx: TourContext): TourProgress {
  const step = Math.min(Math.max(index, 0), LAST_STEP);
  const pinned = pinTarget(progress, ctx);
  const reading = read({ ...pinned, step }, ctx);
  const next: TourProgress = { ...reading.progress, step, armed: TOUR_STEPS[step] !== 'finish' && !reading.done };
  return sameProgress(next, pinned) ? pinned : next;
}

/**
 * Enter a step; it arms itself only if there is still something to do in it. An unsaved
 * form is never thrown away by a navigation, and a step index that is not an integer is
 * refused rather than freezing the tour on a step that does not exist.
 */
export function enterStep(index: number, progress: TourProgress, ctx: TourContext): TourProgress {
  if (ctx.facts.editorOpen || !Number.isInteger(index)) return progress;
  return moveTo(index, progress, ctx);
}

/**
 * Fold in what the screen now shows. Returns the very same object when nothing
 * changed, so a caller can store the result without re-rendering on every pass.
 */
export function tick(progress: TourProgress, ctx: TourContext): TourProgress {
  // A late addition may supply a missing target. Once pinned, never switch it.
  const pinned = pinTarget(progress, ctx, true);
  const reading = read(pinned, ctx);
  if (pinned.armed && reading.done && pinned.step < LAST_STEP) return moveTo(pinned.step + 1, reading.progress, ctx);
  return sameProgress(reading.progress, pinned) ? pinned : reading.progress;
}

export function skip(progress: TourProgress, ctx: TourContext): TourProgress {
  return enterStep(progress.step + 1, progress, ctx);
}

export function back(progress: TourProgress, ctx: TourContext): TourProgress {
  return enterStep(progress.step - 1, progress, ctx);
}

/**
 * Replay from the top. What the person built and wrote stays (the baseline, the pinned
 * building and the pinned room); what was only seen in passing — the workbench flags and
 * the task flags — starts again, so a replay cannot tick a row nobody looked for.
 */
export function restart(progress: TourProgress, ctx: TourContext): TourProgress {
  if (ctx.facts.editorOpen) return progress;
  const cleared: TourProgress = {
    ...progress,
    workbenchOpened: false,
    workbenchPreviewed: false,
    taskFound: false,
    taskOpened: false,
    foundSelection: undefined,
    foundSeq: undefined,
    settingsSeen: false,
  };
  const next = moveTo(0, cleared, ctx);
  return sameProgress(next, progress) ? progress : next;
}

/**
 * Rows that arrived through an import are not the person's own practice work. Folding a
 * merged workbook into the baseline keeps an imported building from counting as one the
 * person added, and an imported record from counting as one they wrote. Nothing the
 * person has done is dropped: only the baseline grows.
 *
 * 要传档案端（档案解析出来的）snapshot，不是工作区 snapshot：合并后的工作区里连成员自己
 * 新增的大厦和记录也在里面，一起吸进基线的话，那两行就不再算「新增」，第 2、3、6 行会
 * 永远做不完。合并保留原 id，所以档案端 id 和工作区 id 相同，吸档案端那一份已经足够。
 */
export function absorb(progress: TourProgress, snapshot: OutreachSnapshot): TourProgress {
  const buildingIds = new Set(progress.baseline.buildingIds);
  const observationIds = new Set(progress.baseline.observationIds);
  let grown = false;
  for (const building of snapshot.buildings) if (!buildingIds.has(building.id)) { buildingIds.add(building.id); grown = true; }
  for (const observation of snapshot.observations) if (!observationIds.has(observation.id)) { observationIds.add(observation.id); grown = true; }
  if (!grown) return progress;
  return { ...progress, baseline: { buildingIds: [...buildingIds], observationIds: [...observationIds] } };
}

function sameProgress(left: TourProgress, right: TourProgress): boolean {
  return left.step === right.step && left.armed === right.armed
    && left.workbenchOpened === right.workbenchOpened && left.workbenchPreviewed === right.workbenchPreviewed
    && left.taskFound === right.taskFound && left.taskOpened === right.taskOpened
    && left.targetId === right.targetId && left.roomId === right.roomId && left.taskObservationId === right.taskObservationId
    && left.foundSeq === right.foundSeq
    && (left.settingsSeen ?? false) === (right.settingsSeen ?? false)
    && left.foundSelection?.buildingId === right.foundSelection?.buildingId
    && left.foundSelection?.unitId === right.foundSelection?.unitId
    && left.baseline === right.baseline;
}

export function sameFacts(left: TourFacts, right: TourFacts): boolean {
  return left.importOpen === right.importOpen && left.importPreviewed === right.importPreviewed
    && (left.importSample ?? false) === (right.importSample ?? false)
    && left.filter === right.filter && left.query === right.query && left.editorOpen === right.editorOpen
    && left.settingsOpen === right.settingsOpen && (left.contactHintVisible ?? false) === (right.contactHintVisible ?? false)
    && left.floating === right.floating && left.sheetSnap === right.sheetSnap
    && left.selectedBuildingId === right.selectedBuildingId && left.selectedUnitId === right.selectedUnitId
    && left.addedBuildingId === right.addedBuildingId && left.finderOpen === right.finderOpen && left.addedBy === right.addedBy
    // A pick that changes nothing else (the building was already selected) still has to be
    // read, so the counter is part of what makes two screens different.
    && (left.selectionSeq ?? 0) === (right.selectionSeq ?? 0);
}

import { create } from 'zustand';
import { canWithdrawObservation, recordFollowUpEvent, tagNode, withdrawObservation, type FollowUpEventAction, type NodeTag, type Operator, type OutreachSnapshot, type SaveObservationInput } from '../domain/types';
import { createRecordId } from './recordId';
import type { CustomOptions } from '../domain/optionPrefs';
import { LocalStoragePersistenceAdapter, MemoryPersistenceAdapter, OutreachRepository, PersistenceError, type PersistenceAdapter } from '../data/repository';
import { ApiError } from '../auth/api';
import { RemoteWorkspaceRepository } from '../data/remoteWorkspaceRepository';
import { WorkspaceKeyError, type WorkspaceCipher } from '../data/workspaceCipher';
import { outlineCentre } from '../map/footprintGeometry';
import { OptionPrefsRepository } from '../data/optionPrefsRepository';
import { mergeWorkflow } from '../data/workflowMerge';
import { mergeSync, type SyncChoice, type SyncConflict } from '../data/syncMerge';
import { addBuilding, buildingPrefix, type NewBuildingInput } from '../data/newBuilding';
import { blankSnapshot } from '../data/blankSnapshot';
import { applyStructureChange, removesStructure, setNoSubdivision, type LocationProposal, type StructureChange } from '../domain/structure';
import { appendPhotoPages, type PhotoPage } from '../photos/model';

const disk = new LocalStoragePersistenceAdapter();
let adapter: PersistenceAdapter = disk;
let repository = new OutreachRepository(adapter);
let baseRepository = new OutreachRepository(adapter, 'careflow-field-outreach.base');
let prefsRepository = new OptionPrefsRepository(adapter);
let accountId: string | undefined;
/** The institution whose shared browser copy is in use, when there is one. */
let workspaceOrgId: string | undefined;
/*
 * The browser copy stays the working copy that every domain rule runs against; the
 * account端 is the durable copy. Only a signed-in session with the server enabled turns
 * the second one on, so the demo/test paths never depend on the network.
 */
let server: RemoteWorkspaceRepository | undefined;
let workspaceCipher: WorkspaceCipher | undefined;
/** Rejects late responses from an account or institution that is no longer on screen. */
let workspaceGeneration = 0;
/** The version this tab last read from or wrote to the server. A write names it. */
let serverVersion: number | undefined;
/** Serialises pulls and writes: one in flight, in order, never two snapshots racing. */
let writes: Promise<void> = Promise.resolve();
/** The JSON the account端 held when this tab last read or wrote it. */
let confirmed = '';
/** The JSON both sides last agreed on; written once to remember the common ancestor. */
let savedBase = '';
/** The signed-in account as the workspace needs it: who acts, and which institution it serves. */
export interface WorkspaceAccount { id: string; name: string; role?: 'ADMIN' | 'MEMBER'; orgId?: string; preview?: boolean }
/**
 * Demo caches only. Never adopt the pre-authentication shared cache.
 * `cipher` is passed only by the session gate, after the server has confirmed a session,
 * sync is switched on and this device has unlocked the institution's key. Without it the
 * workspace stays on this device: nothing is sent to the server in the clear.
 *
 * Colleagues of one institution share one working copy, so the browser copy is keyed by
 * institution — that is what makes two accounts see the same records even before the
 * server copy comes back. Without an institution (tests, demo) the key stays per account.
 */
export function setWorkspaceAccount(account?: string | WorkspaceAccount, name?: string, cipher?: WorkspaceCipher) {
  const preview = typeof account === 'object' && account?.preview === true;
  if (preview && (cipher || account.orgId || account.role !== 'MEMBER')) throw new Error('匿名試用不能使用機構工作區。');
  const id = typeof account === 'string' ? account : account?.id;
  const fullName = typeof account === 'string' ? name : account?.name;
  const role = typeof account === 'object' ? account?.role : undefined;
  const orgId = typeof account === 'object' ? account?.orgId : undefined;
  // The operator travels with the account so a closed task names who closed it.
  useWorkspace.setState({ operator: id ? { accountId: id, name: fullName ?? id } : undefined, role, orgId });
  if (id === accountId && cipher === workspaceCipher && orgId === workspaceOrgId && preview === (adapter !== disk)) return;
  adapter = preview ? new MemoryPersistenceAdapter() : disk;
  workspaceGeneration += 1;
  accountId = id;
  workspaceOrgId = orgId;
  workspaceCipher = id ? cipher : undefined;
  const suffix = orgId ? `careflow-atlas.org.${orgId}` : id ? `careflow-atlas.account.${id}` : 'careflow-atlas.signed-out';
  repository = new OutreachRepository(adapter, `${suffix}.demo`);
  baseRepository = new OutreachRepository(adapter, `${suffix}.demo.base`);
  prefsRepository = new OptionPrefsRepository(adapter, `${suffix}.options`);
  /*
   * The shared copy starts empty on the first account that adopts it. If that person's
   * browser already holds their own pre-institution copy, it becomes the shared one —
   * otherwise the work they had on screen would look erased. Older copies are never
   * deleted; they stay for export, and the server copy is merged in on load anyway.
   */
  if (orgId && id && !readRaw(`${suffix}.demo`)) {
    const legacy = readRaw(`careflow-atlas.account.${id}.demo`);
    if (legacy) { try { adapter.write(`${suffix}.demo`, legacy); } catch { /* the copy stays where it was */ } }
  }
  server = id && cipher ? new RemoteWorkspaceRepository(cipher) : undefined;
  serverVersion = undefined; confirmed = ''; savedBase = ''; writes = Promise.resolve();
  useWorkspace.setState({
    snapshot: undefined, loading: false, storageError: undefined, pendingConflicts: [], conflictsOpen: false, syncBlocked: false,
    selectedBuildingId: undefined, selectedFloorId: undefined, selectedUnitId: undefined, expanded: false, optionPrefs: prefsRepository.get(),
    syncMode: server ? 'SHARED' : 'LOCAL_ONLY', syncStatus: server ? 'PENDING' : 'LOCAL_ONLY',
    localRevision: 0, confirmedRevision: 0, lastSyncedAt: undefined,
  });
}
function isCurrentWorkspace(target: RemoteWorkspaceRepository, generation: number): boolean {
  return target === server && generation === workspaceGeneration;
}
/** A stored copy, or nothing: an unreadable store is never overwritten by this migration. */
function readRaw(key: string): string | null {
  try { return adapter.read(key); } catch { return null; }
}

/** This browser's working copy; a corrupt store is reported, not thrown at the caller. */
function workingSnapshot(): OutreachSnapshot | undefined {
  try { return repository.getSnapshot(); } catch { return undefined; }
}
/** The snapshot both sides last agreed on, when this browser remembers one. */
function readBase(): OutreachSnapshot | undefined {
  try { return baseRepository.getSnapshot(); } catch { return undefined; }
}
function rememberBase(snapshot: OutreachSnapshot) {
  const json = JSON.stringify(snapshot);
  if (json === savedBase) return;
  savedBase = json;
  try { baseRepository.replaceSnapshot(snapshot); } catch { /* merges then keep both sides rather than delete */ }
}
/**
 * Put the working copy back to what the server last held.
 *
 * Only for a write the server refused outright (a role rule), where keeping the change
 * locally would make every later write fail the same way. A snapshot the server gave us is
 * already validated, so the local copy stays a valid one; if it cannot be written, the
 * banner has already said the change was refused and nothing more is lost.
 */
function restoreConfirmed(): number | undefined {
  if (!confirmed) return undefined;
  try {
    const restored = repository.replaceSnapshot(JSON.parse(confirmed));
    rememberBase(restored);
    const { selectedUnitId, selectedFloorId } = useWorkspace.getState();
    const localWrite = localWritePartial();
    useWorkspace.setState({
      snapshot: restored,
      ...localWrite,
      ...(selectedUnitId && !restored.units.some(item => item.id === selectedUnitId) ? { selectedUnitId: undefined } : {}),
      ...(selectedFloorId && !restored.floors.some(item => item.id === selectedFloorId) ? { selectedFloorId: undefined, selectedUnitId: undefined } : {}),
    });
    return localWrite.localRevision;
  } catch { /* the working copy stays as it was; the refusal is already on screen */ return undefined; }
}
/**
 * Rows arriving from an import belong to whoever imported them, so they can be withdrawn
 * the same way a typed record can. Rows already stored keep the author they had: an import
 * must not take over someone else's record, and must not add an author to legacy rows.
 */
function stampArrivals(current: OutreachSnapshot | undefined, incoming: OutreachSnapshot, operator?: Operator): OutreachSnapshot {
  if (!operator) return incoming;
  const known = new Set((current?.observations ?? []).map(item => item.id));
  return { ...incoming, observations: incoming.observations.map(item => known.has(item.id) || item.createdBy ? item : { ...item, createdBy: operator }) };
}
/**
 * Said wherever a member is shown, or refused, a structure delete.
 *
 * Export beside the rule so the structure editor's note and the store's refusal say the
 * same thing: a member may add floors and units, but may not take one away (2026-10-19).
 */
export const MEMBER_NO_STRUCTURE_DELETE = '員工不能刪除樓層、單位或劏房，即使是自己新增的也一樣。如需刪除，請聯絡管理員。';
const conflictMessage = (count: number) =>
  `這個帳號的資料已在其他裝置更新，其中 ${count} 筆記錄兩邊都改過，未有自動決定。本機的版本仍留在這部電腦；請在視窗逐筆選擇保留哪一份，選好之前不會寫上帳號端。`;
const blockedMessage = '這個帳號的資料已在其他裝置更新，但兩邊的改動在關聯上對不上，未能自動合併。本機版本仍然保留，未寫上帳號端；請先匯出 Excel 核對。';

/** A repository write has succeeded; only now may the local revision move forward. */
function localWritePartial(): Pick<WorkspaceState, 'localRevision' | 'syncStatus'> {
  return { localRevision: useWorkspace.getState().localRevision + 1, syncStatus: server ? 'PENDING' : 'LOCAL_ONLY' };
}
/** Mark only the revision whose exact JSON the server has confirmed. */
function confirmRevision(target: RemoteWorkspaceRepository, generation: number, revision: number) {
  if (!isCurrentWorkspace(target, generation)) return;
  const state = useWorkspace.getState();
  useWorkspace.setState({
    confirmedRevision: Math.max(state.confirmedRevision, revision),
    lastSyncedAt: new Date().toISOString(),
    // A save for A finishing after edit B says nothing about B. Its queued push still has to finish.
    syncStatus: state.localRevision === revision ? 'SYNCED' : 'PENDING',
  });
}
/** Publish a snapshot the account端 has not been told about yet, then tell it. */
function publish(set: (partial: Partial<WorkspaceState>) => void, snapshot: OutreachSnapshot) {
  // An unresolved record conflict keeps its banner: the edit does not settle it.
  const localWrite = localWritePartial();
  set(useWorkspace.getState().pendingConflicts.length
    ? { snapshot, ...localWrite }
    : { snapshot, ...localWrite, storageError: undefined });
  scheduleSync();
}
/**
 * Queue a pull-then-write. The snapshot is read when the queued task runs, not when the
 * edit happened, so a later edit always carries the newest merged copy to the account端.
 */
function scheduleSync() {
  const target = server;
  if (!target) return;
  const generation = workspaceGeneration;
  writes = writes.then(() => push(target, generation));
}
/** Set while a background pull is asking the server; one at a time is enough. */
let pulling = false;
/**
 * Pick up what colleagues saved, without waiting for this browser's next edit.
 *
 * Asks only for the version first. When it moved, the usual pull-merge-write runs, so the
 * merge rules, the conflict question and the queue are the same as for a local edit. Called
 * by the session gate when the window comes back into view and every half minute while it
 * is in view. A failure is not reported here: the next pull or the next edit says so.
 */
export async function pullWorkspace(): Promise<void> {
  const target = server;
  if (!target || pulling) return;
  const generation = workspaceGeneration;
  pulling = true;
  try {
    const version = await target.version();
    if (!isCurrentWorkspace(target, generation) || version === serverVersion) return;
    scheduleSync();
    const queued = writes; // an account switch must not make this pull wait on the new queue
    await queued;
  } catch { /* reported by the next write */ } finally { pulling = false; }
}
/**
 * Read the account端 and fold in what another device wrote, keeping this browser's changes.
 *
 * Returns `conflict` when the two sides changed the same record differently; the caller must
 * then leave the working copy alone and ask. Nothing is ever written here.
 */
async function reconcile(target: RemoteWorkspaceRepository, generation: number): Promise<'ok' | 'conflict' | 'blocked'> {
  const record = await target.load();
  if (!isCurrentWorkspace(target, generation)) return 'ok';
  if (!record) {
    // Nothing on the account端: this browser's copy is the first one, and there is no
    // common ancestor to compare a future write against.
    serverVersion = undefined; confirmed = ''; savedBase = '';
    return 'ok';
  }
  if (serverVersion !== undefined && record.version === serverVersion) return 'ok';
  const local = workingSnapshot();
  // The form the working copy will take, so comparisons do not trip over alignment.
  const remoteStored = repository.prepare(record.snapshot);
  serverVersion = record.version;
  confirmed = JSON.stringify(remoteStored);
  if (!local) {
    const stored = repository.replaceSnapshot(remoteStored);
    rememberBase(stored);
    useWorkspace.setState({ snapshot: stored, ...localWritePartial() });
    return 'ok';
  }
  const result = mergeSync(remoteStored, local, readBase());
  if (!result.snapshot) {
    useWorkspace.setState({ storageError: blockedMessage, pendingConflicts: [], conflictsOpen: false, syncBlocked: true, syncStatus: 'ERROR' });
    return 'blocked';
  }
  if (result.conflicts.length) {
    // The local copy is the only place the local version exists, so it stays exactly as
    // it is until the person has chosen; the account端 version is not adopted here.
    useWorkspace.setState({ snapshot: local, pendingConflicts: result.conflicts, conflictsOpen: true, storageError: conflictMessage(result.conflicts.length), syncBlocked: false, syncStatus: 'ERROR' });
    return 'conflict';
  }
  const stored = repository.replaceSnapshot(result.snapshot);
  // From now on the local changes are relative to what the account端 holds.
  rememberBase(remoteStored);
  useWorkspace.setState({ snapshot: stored, ...localWritePartial(), pendingConflicts: [], conflictsOpen: false, syncBlocked: false, ...afterRenames(result.renamed), ...(result.keptBoth
    ? { storageError: '這個帳號的資料已在其他裝置更新。兩邊的樓層／單位改動對不上，為免刪錯，已保留兩邊的資料（帳號端刪除的結構可能重新出現），請核對。' }
    : {}) });
  return 'ok';
}
/**
 * Buildings this device added under an id a colleague's building already had were given a
 * new id in the merge. A selection that still names the old id would now open their
 * building, so it is let go.
 */
function afterRenames(renamed?: { from: string; to: string; name: string }[]): Partial<WorkspaceState> {
  const { selectedBuildingId } = useWorkspace.getState();
  return renamed?.some(r => r.from === selectedBuildingId) ? { selectedBuildingId: undefined, selectedFloorId: undefined, selectedUnitId: undefined } : {};
}
/**
 * A failed write is reported, never swallowed: the banner says the change is on this
 * machine but not yet on the account端. A 409 means another device wrote between our pull
 * and our write, so the loop pulls again and folds the two copies together instead of
 * forcing this one through.
 */
async function push(target: RemoteWorkspaceRepository, generation: number) {
  if (!isCurrentWorkspace(target, generation)) return;
  useWorkspace.setState({ syncStatus: 'SYNCING' });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await reconcile(target, generation);
      if (!isCurrentWorkspace(target, generation)) return;
      const awaitingChoice = useWorkspace.getState().pendingConflicts.length;
      if (awaitingChoice) {
        // Still undecided: pull again so a newer account端 version updates the question,
        // but never write a copy the person has not settled.
        useWorkspace.setState({ conflictsOpen: true, storageError: conflictMessage(awaitingChoice), syncStatus: 'ERROR' });
        return;
      }
      if (outcome !== 'ok') return;
      // Read through the persistence adapter so a failed local read cannot be treated as an empty, synced copy.
      const merged = repository.getSnapshot();
      const revision = useWorkspace.getState().localRevision;
      if (!merged) {
        if (!confirmed) confirmRevision(target, generation, revision);
        return;
      }
      const json = JSON.stringify(merged);
      if (json === confirmed) {
        confirmRevision(target, generation, revision);
        if (useWorkspace.getState().storageError) useWorkspace.setState({ storageError: undefined });
        return;
      }
      try {
        // `revision` and `json` describe the same read; a later publish gets its own queued push.
        useWorkspace.setState({ syncStatus: 'SYNCING' });
        const version = await target.save(merged, serverVersion);
        if (!isCurrentWorkspace(target, generation)) return;
        serverVersion = version; confirmed = json;
        rememberBase(merged);
        confirmRevision(target, generation, revision);
        if (useWorkspace.getState().storageError) useWorkspace.setState({ storageError: undefined });
        return;
      } catch (error) {
        if (!isCurrentWorkspace(target, generation)) return;
        if (error instanceof ApiError && error.status === 409) continue;
        throw error;
      }
    }
    throw new ApiError(409, '工作區同時被其他裝置更新。');
  } catch (error) {
    if (!isCurrentWorkspace(target, generation)) return;
    /*
     * A 403 is the server refusing the change itself, not a lost connection. Keeping that
     * copy here would leave the browser holding something the server will never accept, and
     * every later write would carry it and be refused again — so the working copy goes back
     * to the version the two sides last agreed on, and the banner names the permission
     * instead of sending people to check their network (2026-10-19 review).
     */
    if (error instanceof ApiError && error.status === 403) {
      const restoredRevision = restoreConfirmed();
      useWorkspace.setState({
        ...(restoredRevision === undefined ? {} : { confirmedRevision: restoredRevision, lastSyncedAt: new Date().toISOString() }),
        storageError: error.message || MEMBER_NO_STRUCTURE_DELETE,
        syncStatus: 'ERROR',
      });
      return;
    }
    // Only a request that got no answer is a network problem; any status the server or its
    // proxy sent is named, so nobody goes checking their wifi over a refused write.
    const status = error instanceof ApiError ? error.status : undefined;
    useWorkspace.setState({
      syncStatus: 'ERROR',
      storageError: error instanceof PersistenceError ? error.message : status === 409
        ? '這個帳號的資料不斷被其他裝置更新，本次改動未寫上帳號端。本機副本仍然保留，請稍後再試。'
        : status === 413
          ? '本次改動已儲存在本機，但工作區資料超過帳號服務接受的大小（HTTP 413），未能同步到帳號端。本機副本仍然保留；請通知負責部署的同事。'
          : status
            ? `本次改動已儲存在本機，但帳號服務未能接收（HTTP ${status}），未能同步到帳號端。本機副本仍然保留，稍後可再儲存。`
            : '本次改動已儲存在本機，但未能同步到帳號端。請檢查網絡；本機副本仍然保留，稍後可再儲存。',
    });
  }
}
/**
 * Read the account端 copy and make it the working copy, merging rather than replacing.
 *
 * Two copies that differ are merged record by record (see data/syncMerge.ts). Only a record
 * both sides changed differently stops the merge and asks; nothing is silently dropped.
 */
async function loadRemote(target: RemoteWorkspaceRepository, generation: number) {
  const local = workingSnapshot();
  try {
    const outcome = await reconcile(target, generation);
    if (!isCurrentWorkspace(target, generation)) return;
    // A fresh account端 copy, or a local copy whose changes were merged in, is still
    // something the account端 does not hold. Sending an unchanged copy costs no write.
    if (outcome === 'ok') scheduleSync();
    useWorkspace.setState({ loading: false, ...(outcome === 'ok' ? { storageError: undefined } : {}) });
  } catch (error) {
    if (!isCurrentWorkspace(target, generation)) return;
    /*
     * Name what actually failed. A 404 is not a network problem: it means the running
     * account service predates this interface (a process started before the upgrade, or a
     * deployment that was never rebuilt), which sends people looking at their network.
     */
    const message = error instanceof ApiError
      ? error.status === 401 ? '登入已過期，未能讀取帳號端的資料。目前顯示的是本機副本。'
        : error.status === 404 ? '帳號服務的版本較舊，未提供工作區接口。請重新啟動或重新部署帳號服務，再重新整理。目前顯示的是本機副本。'
          : `帳號服務未能讀取工作區（HTTP ${error.status}）。目前顯示的是本機副本。`
      : error instanceof WorkspaceKeyError
        ? '帳號端的資料無法用這部裝置解鎖的機構密鑰解開（機構可能換了密鑰）。請登出後重新登入，再輸入機構密語。目前顯示的是本機副本。'
      : error instanceof Error && error.name === 'ZodError'
        ? '帳號端的資料格式不完整，未有載入。目前顯示的是本機副本；請先匯出 Excel 核對。'
        : '未能連接帳號服務，目前顯示的是本機副本。恢復連線後請重新整理。';
    useWorkspace.setState({ loading: false, snapshot: local, storageError: message, syncStatus: 'ERROR' });
  }
}
interface WorkspaceState {
  snapshot?: OutreachSnapshot;
  /** True while the account端 copy is being read, so an empty start screen cannot be mistaken for an empty workspace. */
  loading: boolean;
  /** SHARED only when a real remote repository exists; LOCAL_ONLY never means server-visible. */
  syncMode: 'LOCAL_ONLY' | 'SHARED';
  /** LOCAL_ONLY saves are not uploads. SHARED distinguishes unsent, in-flight, confirmed and failed work. */
  syncStatus: 'LOCAL_ONLY' | 'PENDING' | 'SYNCING' | 'SYNCED' | 'ERROR';
  /** Advances only after this browser's working repository successfully writes a new revision. */
  localRevision: number;
  /** The latest local revision whose exact contents (or empty workspace) the server confirmed. */
  confirmedRevision: number;
  /** When that server confirmation arrived; not a promise that another device has pulled it yet. */
  lastSyncedAt?: string;
  storageError?: string;
  /** Records the account端 and this browser both changed; nothing is written until they are settled. */
  pendingConflicts: SyncConflict[];
  /** Whether the conflict dialog is showing. Closing it keeps the question for later. */
  conflictsOpen: boolean;
  /** The two copies could not be merged at all; only an explicit decision can move them on. */
  syncBlocked: boolean;
  /** Hide the banner. The underlying state is unchanged: a real failure is reported again. */
  dismissStorageError: () => void;
  openConflicts: () => void;
  /** Close the dialog without deciding. The question stays until it is settled. */
  deferConflicts: () => void;
  /** Apply the person's choice per conflicted record, then write the result to the account端. */
  resolveConflicts: (choices: Readonly<Record<string, SyncChoice>>) => void;
  /** Last resort for a merge that cannot be reconciled: this browser's copy replaces the account端's. */
  forcePushLocal: () => void;
  /** The other way out: this browser drops its unsynced changes and takes the account端's copy. */
  adoptRemote: () => void;
  /** Self-defined entry choices for this account. A shortcut list, not a record. */
  optionPrefs: CustomOptions;
  /** The signed-in account. Recorded as the operator of task actions, never as a field worker. */
  operator?: Operator;
  /** What this account may do to other people's records. Absent means the demo path. */
  role?: 'ADMIN' | 'MEMBER';
  /** The institution whose shared workspace this is. */
  orgId?: string;
  /**
   * Withdraw one record. It stays in history with who withdrew it and when; it leaves
   * coverage, summaries and follow-ups. A member may only withdraw what they saved.
   */
  deleteObservation: (observationId: string) => { error: string } | { message: string };
  selectedBuildingId?: string;
  selectedFloorId?: string;
  selectedUnitId?: string;
  expanded: boolean;
  /** Local mode resolves at once; the account端 copy is read before it resolves. */
  initialize: () => Promise<void>;
  importSnapshot: (snapshot: OutreachSnapshot) => void;
  mergeSnapshot: (snapshot: OutreachSnapshot, baseline?: OutreachSnapshot) => void;
  /** Clear locally at once, then resolve only after the shared DELETE succeeds (or reject after it fails). */
  clearWorkspace: () => Promise<void>;
  /** Replace a building's outline drawn on the map. Records stay attached; only the shape and its centre move. */
  setFootprint: (buildingId: string, ring: number[][]) => void;
  /** Add a building placed on the map. An empty workspace starts from the blank template. Returns the refusal, if any. */
  addBuilding: (input: NewBuildingInput) => { error: string; field: string } | undefined;
  /** Experimental: edit floors, units and 劏房 rooms in the UI. Returns what happened, or the refusal. */
  changeStructure: (change: StructureChange) => { error: string } | { message: string };
  /** Semi-agent: apply a structure proposal accepted in paper intake. Returns the new unit, or the refusal. */
  applyLocationProposal: (proposal: LocationProposal) => { unitId: string; snapshot: OutreachSnapshot } | { error: string };
  saveObservation: (input: SaveObservationInput) => void;
  /** The same result recorded at every unit of a selection, optionally confirming them free of 劏房 in the same write. */
  recordBatch: (inputs: readonly SaveObservationInput[], confirmNoSubdivision: boolean) => { saved: number; confirmed: number; skipped: number };
  savePhotoPages: (pages: PhotoPage[]) => { added: number; duplicates: number };
  /** Set or clear the manual mark on a building or a floor. A display change only. */
  setTag: (subject: { buildingId: string; floorId?: string }, tag?: NodeTag) => void;
  /** Writes the shortcut list for this account. Never touches the snapshot. */
  setOptionPrefs: (prefs: CustomOptions) => void;
  /** Mark a task done, cancel it with a reason, or undo either. Appends; never edits. */
  actOnFollowUp: (observationId: string, action: FollowUpEventAction, reason?: string) => void;
  selectBuilding: (id?: string) => void;
  selectFloor: (id: string) => void;
  /** Undefined clears the unit, leaving the building and floor where they are. */
  selectUnit: (id?: string) => void;
  toggleExpanded: () => void;
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  expanded: false,
  loading: false,
  syncMode: 'LOCAL_ONLY',
  syncStatus: 'LOCAL_ONLY',
  localRevision: 0,
  confirmedRevision: 0,
  lastSyncedAt: undefined,
  optionPrefs: {},
  pendingConflicts: [],
  conflictsOpen: false,
  syncBlocked: false,
  initialize: () => {
    const target = server;
    if (target) {
      const generation = workspaceGeneration;
      set({ loading: true, storageError: undefined, syncStatus: 'PENDING' });
      return loadRemote(target, generation);
    }
    try { set({ snapshot: repository.getSnapshot(), storageError: undefined, syncStatus: 'LOCAL_ONLY' }); }
    catch { set({ storageError: '本機資料未能讀取。原有資料保留；你可以重新匯入合成資料。' }); }
    return Promise.resolve();
  },
  dismissStorageError: () => set({ storageError: undefined }),
  openConflicts: () => set({ conflictsOpen: true }),
  deferConflicts: () => set(state => ({ conflictsOpen: false, ...(state.pendingConflicts.length ? { storageError: conflictMessage(state.pendingConflicts.length) } : {}) })),
  resolveConflicts: choices => {
    const target = server;
    if (!target || !workingSnapshot()) return;
    const generation = workspaceGeneration;
    writes = writes.then(async () => {
      if (!isCurrentWorkspace(target, generation)) return;
      const local = workingSnapshot();
      if (!local) return;
      try {
        const record = await target.load();
        if (!isCurrentWorkspace(target, generation)) return;
        if (!record) {
          // Nothing left on the account端: this browser's copy can be written as the first one.
          const stored = repository.replaceSnapshot(local);
          serverVersion = undefined; confirmed = ''; savedBase = '';
          set({ snapshot: stored, ...localWritePartial(), pendingConflicts: [], conflictsOpen: false, syncBlocked: false, storageError: undefined });
          scheduleSync();
          return;
        }
        const remoteStored = repository.prepare(record.snapshot);
        const result = mergeSync(remoteStored, local, readBase(), choices);
        serverVersion = record.version;
        confirmed = JSON.stringify(remoteStored);
        if (!result.snapshot) { set({ pendingConflicts: [], conflictsOpen: false, syncBlocked: true, storageError: blockedMessage, syncStatus: 'ERROR' }); return; }
        if (result.conflicts.length) {
          // The account端 moved again while the question was open; ask about the new pair.
          set({ pendingConflicts: result.conflicts, conflictsOpen: true, storageError: conflictMessage(result.conflicts.length), syncStatus: 'ERROR' });
          return;
        }
        const stored = repository.replaceSnapshot(result.snapshot);
        rememberBase(remoteStored);
        set({ snapshot: stored, ...localWritePartial(), pendingConflicts: [], conflictsOpen: false, syncBlocked: false, storageError: undefined, ...afterRenames(result.renamed) });
        scheduleSync();
      } catch (error) {
        if (!isCurrentWorkspace(target, generation)) return;
        set({
          syncStatus: 'ERROR',
          storageError: error instanceof PersistenceError ? error.message : error instanceof ApiError && error.status === 401
            ? '登入已過期，未能把選擇寫上帳號端。本機副本仍然保留。'
            : '未能讀取帳號端的資料，選擇未寫上。本機副本仍然保留，請檢查網絡後再試。',
        });
      }
    });
  },
  /*
   * The other way out of a merge that cannot be made: give up this device's unsynced changes
   * and take the account端 copy as it is. The banner downloads this device's copy as Excel
   * before offering it, so what is given up can still be read and imported back.
   */
  adoptRemote: () => {
    const target = server;
    if (!target) return;
    const generation = workspaceGeneration;
    writes = writes.then(async () => {
      if (!isCurrentWorkspace(target, generation)) return;
      set({ syncStatus: 'SYNCING' });
      try {
        const record = await target.load();
        if (!isCurrentWorkspace(target, generation)) return;
        if (!record) {
          set({ storageError: '帳號端目前沒有工作區副本可採用。本機版本仍然保留。', syncStatus: 'ERROR' });
          return;
        }
        const remoteStored = repository.prepare(record.snapshot);
        const stored = repository.replaceSnapshot(remoteStored);
        serverVersion = record.version; confirmed = JSON.stringify(remoteStored);
        rememberBase(stored);
        const localWrite = localWritePartial();
        set({ snapshot: stored, ...localWrite, storageError: undefined, syncBlocked: false, pendingConflicts: [], conflictsOpen: false, selectedBuildingId: undefined, selectedFloorId: undefined, selectedUnitId: undefined });
        confirmRevision(target, generation, localWrite.localRevision);
      } catch (error) {
        if (!isCurrentWorkspace(target, generation)) return;
        set({ storageError: error instanceof PersistenceError ? error.message : '未能讀取帳號端的資料，本機版本仍然保留。請檢查網絡後再試。', syncStatus: 'ERROR' });
      }
    });
  },
  forcePushLocal: () => {
    const target = server;
    if (!target) return;
    const generation = workspaceGeneration;
    writes = writes.then(async () => {
      if (!isCurrentWorkspace(target, generation)) return;
      set({ syncStatus: 'SYNCING' });
      try {
        const record = await target.load();
        if (!isCurrentWorkspace(target, generation)) return;
        const local = repository.getSnapshot();
        const revision = get().localRevision;
        if (!local) return;
        const version = await target.save(local, record?.version);
        if (!isCurrentWorkspace(target, generation)) return;
        serverVersion = version; confirmed = JSON.stringify(local);
        rememberBase(local);
        set({ storageError: undefined, syncBlocked: false, pendingConflicts: [], conflictsOpen: false });
        confirmRevision(target, generation, revision);
      } catch (error) {
        if (!isCurrentWorkspace(target, generation)) return;
        set({ storageError: error instanceof PersistenceError ? error.message : '未能以本機版本寫上帳號端。本機副本仍然保留，請檢查網絡後重試。', syncStatus: 'ERROR' });
      }
    });
  },
  importSnapshot: snapshot => {
    const saved = repository.replaceSnapshot(snapshot);
    set({ selectedBuildingId: undefined, selectedFloorId: undefined, selectedUnitId: undefined, expanded: false });
    publish(set, saved);
  },
  setFootprint: (buildingId, ring) => {
    const current = get().snapshot;
    if (!current) return;
    const centre = outlineCentre(ring);
    const operator = get().operator;
    const next = { ...current, buildings: current.buildings.map(b => b.id !== buildingId ? b : {
      ...b, footprint: ring, coordinates: { lng: centre.lng, lat: centre.lat },
      footprintSource: { kind: 'manual' as const, at: new Date().toISOString(), by: operator?.name, osmId: b.footprintSource?.osmId },
    }) };
    publish(set, repository.replaceSnapshot(next));
  },
  addBuilding: input => {
    const result = addBuilding(get().snapshot ?? blankSnapshot(), input, buildingPrefix(get().operator?.accountId));
    if ('error' in result) return result;
    publish(set, repository.replaceSnapshot(result.snapshot));
    get().selectBuilding(result.buildingId);
    return undefined;
  },
  changeStructure: change => {
    const current = get().snapshot;
    if (!current) return { error: '請先載入資料。' };
    /*
     * Members share the buildings but not the right to take one away: no floor, unit or
     * 劏房 room can be removed by a member, not even one they added themselves. Refused here,
     * before the local copy is touched, so the working copy never holds a change the server
     * will reject — and the refusal is a permission, not a network failure.
     */
    if (get().role === 'MEMBER' && removesStructure(current, change)) return { error: MEMBER_NO_STRUCTURE_DELETE };
    const result = applyStructureChange(current, change, { at: new Date().toISOString(), by: get().operator?.name });
    if ('error' in result) return result;
    publish(set, repository.replaceSnapshot(result.snapshot));
    // A removed unit or floor cannot stay selected.
    const { selectedUnitId, selectedFloorId } = get();
    if (selectedUnitId && !result.snapshot.units.some(u => u.id === selectedUnitId)) set({ selectedUnitId: undefined });
    if (selectedFloorId && !result.snapshot.floors.some(f => f.id === selectedFloorId)) set({ selectedFloorId: undefined, selectedUnitId: undefined });
    return { message: result.message };
  },
  applyLocationProposal: proposal => {
    const current = get().snapshot;
    if (!current) return { error: '請先載入資料。' };
    const result = proposal.apply(current);
    if ('error' in result) return result;
    const saved = repository.replaceSnapshot(result.snapshot);
    publish(set, saved);
    return { unitId: result.unitId, snapshot: saved };
  },
  clearWorkspace: async () => {
    repository.clear();
    savedBase = '';
    try { baseRepository.clear(); } catch { /* an unreadable baseline only costs a conservative merge */ }
    const target = server;
    const generation = workspaceGeneration;
    const localWrite = localWritePartial();
    serverVersion = target ? serverVersion : undefined;
    confirmed = target ? confirmed : '';
    set({
      snapshot: undefined, ...localWrite,
      storageError: undefined, pendingConflicts: [], conflictsOpen: false, syncBlocked: false,
      selectedBuildingId: undefined, selectedFloorId: undefined, selectedUnitId: undefined, expanded: false,
    });
    if (!target) return;
    /*
     * Queue behind any write still in flight, so a late PUT cannot restore what was
     * cleared. Resolve the caller only after DELETE succeeds. The queued chain itself
     * recovers from the rejection so a later save can still be attempted.
     */
    const operation = writes.then(async () => {
      if (!isCurrentWorkspace(target, generation)) return;
      set({ syncStatus: 'SYNCING' });
      // The server keeps an empty version, never deletes the org_workspaces row.
      const version = await target.clear();
      if (!isCurrentWorkspace(target, generation)) return;
      serverVersion = version; confirmed = '';
      set({ storageError: undefined });
      confirmRevision(target, generation, localWrite.localRevision);
    });
    writes = operation.catch(() => {
      if (!isCurrentWorkspace(target, generation)) return;
      set({ storageError: '本機工作區已清空，但未能清空帳號端的副本。請檢查網絡後重試。', syncStatus: 'ERROR' });
    });
    await operation;
  },
  mergeSnapshot: (incoming, baseline) => {
    const current = repository.getSnapshot();
    const result = mergeWorkflow(current, stampArrivals(current, incoming, get().operator), baseline);
    if (!result.snapshot) throw new Error(result.issues.map(i => i.message).join('\n'));
    publish(set, repository.replaceSnapshot(result.snapshot));
  },
  saveObservation: input => {
    const operator = get().operator;
    publish(set, repository.saveObservation(operator ? { ...input, createdBy: operator } : input));
  },
  deleteObservation: observationId => {
    const current = get().snapshot;
    const operator = get().operator;
    if (!current) return { error: '請先載入資料。' };
    if (!operator) return { error: '請先登入，才能撤回記錄。' };
    const record = current.observations.find(item => item.id === observationId);
    if (!record) return { error: '找不到這筆記錄，可能已由其他同事更新，請重新整理。' };
    if (!canWithdrawObservation(record, operator, get().role === 'ADMIN')) {
      return { error: record.deleted ? '這筆記錄已經撤回。' : '員工只能撤回自己建立、且內容未被改動的記錄；如需移除其他記錄，請聯絡管理員。' };
    }
    const next = { ...current, observations: current.observations.map(item => item.id === observationId ? withdrawObservation(item, operator, new Date().toISOString()) : item) };
    publish(set, repository.replaceSnapshot(next));
    return { message: '已撤回這筆記錄。記錄與撤回人仍留在歷史，覆蓋與跟進已按餘下記錄重算。' };
  },
  recordBatch: (inputs, confirmNoSubdivision) => {
    const current = get().snapshot;
    if (!current) throw new PersistenceError('請先載入資料。');
    // The observations land first and in one write; only then is 無劏房 confirmed on the
    // same units, with the same actor the rest of the structure editor records.
    const operator = get().operator;
    const written = repository.saveObservations(operator ? inputs.map(input => ({ ...input, createdBy: operator })) : inputs);
    const unitIds = inputs.map(input => input.unitId).filter((id): id is string => !!id);
    const confirmed = confirmNoSubdivision
      ? setNoSubdivision(written, unitIds, true, { at: new Date().toISOString(), by: get().operator?.name })
      : { snapshot: written, changed: 0, skipped: 0 };
    publish(set, confirmed.changed ? repository.replaceSnapshot(confirmed.snapshot) : written);
    return { saved: inputs.length, confirmed: confirmed.changed, skipped: confirmed.skipped };
  },
  setTag: (subject, tag) => {
    const current = get().snapshot;
    if (!current) return;
    publish(set, repository.replaceSnapshot(tagNode(current, subject, tag)));
  },
  savePhotoPages: pages => {
    const current = repository.getSnapshot(); const operator = get().operator;
    if (!current || !operator) throw new Error('請先登入並載入街區資料。');
    const result = appendPhotoPages(current, pages, operator);
    if (result.added) publish(set, repository.replaceSnapshot(result.snapshot));
    return { added: result.added, duplicates: result.duplicates };
  },
  setOptionPrefs: prefs => set({ optionPrefs: prefsRepository.save(prefs) }),
  actOnFollowUp: (observationId, action, reason) => {
    const current = get().snapshot;
    const operator = get().operator;
    if (!current) return;
    if (!operator) throw new Error('請先登入，才能記錄誰處理了這項跟進。');
    const next = recordFollowUpEvent(current, { id: `follow-up-event-${createRecordId()}`, observationId, action, reason, at: new Date().toISOString(), operator });
    if (next === current) return;
    publish(set, repository.replaceSnapshot(next));
  },
  selectBuilding: id => set({ selectedBuildingId: id, selectedFloorId: undefined, selectedUnitId: undefined, expanded: !!id && !!get().snapshot?.floors.some(floor => floor.buildingId === id) }),
  selectFloor: id => set({ selectedFloorId: id, selectedUnitId: undefined, expanded: true }),
  selectUnit: id => {
    if (!id) { set({ selectedUnitId: undefined }); return; }
    const unit = get().snapshot?.units.find(u => u.id === id);
    if (unit) set({ selectedBuildingId: unit.buildingId, selectedFloorId: unit.floorId, selectedUnitId: id, expanded: true });
  },
  toggleExpanded: () => set(state => ({ expanded: !state.expanded })),
}));

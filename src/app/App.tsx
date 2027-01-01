import { MemberTour } from './MemberTour';
import { openTaskTextByBuilding } from '../domain/taskSearch';
import { buildingOverlapGroups } from '../map/buildingOverlaps';
import '../map/buildingOverlaps.css';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Check, ChevronDown, ChevronRight, CircleHelp, FileSpreadsheet, Footprints, MapPin, RotateCcw, Search, Sparkles, Upload, X } from 'lucide-react';
import { useWorkspace } from './store';
import { capabilities } from './capabilities';
import { PhotoIntake } from '../photos/PhotoIntake';
import { Camera } from 'lucide-react';
import { registerWorkspaceTools } from './webmcp';
import { createRecordId } from './recordId';
import { OUTREACH_STATES, buildingState, canWithdrawObservation, currentVisitableUnits, floorState, getCoverageSummary, getOpenFollowUps, isTagged, stateBreakdown, unitState, type Observation, type OutreachSnapshot } from '../domain/types';
import type { MapBuilding } from '../map/mapModel';
import { BuildingCard } from '../components/BuildingCard';
import { MobileSheet } from '../components/MobileSheet';
import type { MobileSheetSnap } from '../components/mobileSheetState';
import { filterBuildings } from '../domain/buildingSearch';
import { BuildingDetail } from '../components/BuildingDetail';
import { ObservationEditor, type ObservationDraft, type TrialFormState } from '../components/ObservationEditor';
import { ImportDialog, type ImportReview } from '../components/ImportDialog';
import { PaperForm } from '../components/PaperForm';
import { useMemberTourSignal } from './memberTourSignal';
import { GUIDE_FLAGS_INITIAL, type GuideFlags } from './memberTourFlags';
import { SyncConflictDialog } from '../components/SyncConflictDialog';
import { AccountMenu } from '../components/AccountMenu';
import { AiAssistantDialog } from '../components/AiAssistantDialog';
import type { ReminderTask, ReminderViewer } from '../domain/reminders';
import { useHkToday } from './useHkToday';
import { features } from './features';
import { useAccount } from '../auth/accountContext';
import { useDeviceLocation } from '../location/deviceLocationContext';
import { stateColors, stateLabels, stateLegendNotes } from '../domain/presentation';
import { roomFormDefaults } from '../components/observationDefaults';
import { mergeWorkflow } from '../data/workflowMerge';
import { detectWorkbook, mergeOverride, recognitionBlocker, remapWorkbook, type MappingOverride } from '../imports/detector';
import '../components/workflow.css';
import '../styles.css';
import '../refinement.css';
import '../layout.css';
import '../mobile.css';

const MapScene = lazy(() => import('../map/MapScene'));
/*
 * The paper worker this demo writes down. It is deliberately not the signed-in
 * account: the field worker and the operator are different roles and are never
 * substituted for one another.
 */
const DEMO_WORKER_NAME = '示範工作員';
interface EditTarget {
  buildingId: string; floorId?: string; unitId?: string; label: string; visitId: string;
  /** One id per record the dialog will write: one for a single place, one per unit for a batch. */
  eventIds: string[];
  /** The picked units, when one result is being recorded at several of them at once. */
  unitIds?: string[];
  onRemoveUnit?: (unitId: string) => void;
  onComplete?: () => void;
}

/**
 * The escape hatch for a merge that cannot be reconciled at all. It overwrites the account端
 * copy, so it takes a second, explicit click; the banner has already said what that costs.
 */
function ReplaceRemoteButton() {
  const forcePushLocal = useWorkspace(state => state.forcePushLocal);
  const [confirming, setConfirming] = useState(false);
  return <button type="button" className="storage-banner__action" onClick={() => { if (!confirming) { setConfirming(true); return; } setConfirming(false); forcePushLocal(); }}>
    {confirming ? '再按一次：覆寫帳號端' : '以本機版本覆寫帳號端'}
  </button>;
}

/**
 * The way out that keeps colleagues' work: drop this device's unsynced changes and take the
 * account端 copy. Like any removal, it waits for a backup (CLAUDE.md §4): the first press
 * downloads this device's copy as Excel, and only a backup that was handed to the browser
 * unlocks the second press.
 */
function AdoptRemoteButton({ backup }: { backup: () => Promise<boolean> }) {
  const adoptRemote = useWorkspace(state => state.adoptRemote);
  const [step, setStep] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const press = async () => {
    if (step === 'saved') { setStep('idle'); adoptRemote(); return; }
    setStep('saving');
    setStep(await backup() ? 'saved' : 'failed');
  };
  return <button type="button" className="storage-banner__action" disabled={step === 'saving'} onClick={() => void press()}>
    {step === 'saved' ? '已下載本機備份。再按一次：改用帳號端版本' : step === 'failed' ? '備份下載失敗，請重試' : '下載本機備份，改用帳號端版本'}
  </button>;
}

type SaveOutcome = 'saved' | 'cancelled' | 'failed';

const workbookModule = import('../data/workflowWorkbook');
const blankModule = import('../data/blankSnapshot');

async function saveBlob(blob: Blob, name: string): Promise<SaveOutcome> {
  // iPhones treat a blob download link as a navigation, and a target="_blank" one can
  // leave the /member/ route entirely (losing the trial tab's sessionStorage). The
  // share sheet saves the workbook without moving the page and returns when the user
  // finishes or cancels. Desktop keeps the ordinary download.
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  if (coarse && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return 'saved';
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
      }
    }
  }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    (document.querySelector('dialog[open]') ?? document.body).append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return 'saved';
  } catch { return 'failed'; }
}


export default function App() {
  const workspace = useWorkspace();
  // Photo intake sends pages to Azure, so it only appears once an administrator has turned it on.
  const account = useAccount();
  const preview = account?.preview;
  const deviceLocation = useDeviceLocation();
  const photoIntake = account?.features.photoIntake === true;
  const { snapshot, selectedBuildingId, selectedFloorId, selectedUnitId, expanded } = workspace;
  const [importOpen, setImportOpen] = useState(false);
  const [importReview, setImportReview] = useState<ImportReview>();
  const importSource = useRef<{ buffer: ArrayBuffer; fileName: string } | undefined>(undefined);
  const importOverride = useRef<MappingOverride>({});
  const [pendingSnapshot, setPendingSnapshot] = useState<OutreachSnapshot>();
  const [importBaseline, setImportBaseline] = useState<OutreachSnapshot>();
  const pickBuilding = (id?: string) => workspace.selectBuilding(id);
  const pickFloor = (id: string) => workspace.selectFloor(id);
  const pickUnit = (id?: string) => workspace.selectUnit(id);
  // Whether the workbook on screen is the bundled fictional sample rather than a file the person
  // chose. The practice tour says which one it is instead of asking anyone to upload their own.
  const [importSample, setImportSample] = useState(false);
  const [paperOpen, setPaperOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const aiAssistant = account?.features.aiAssistant === true;
  // Name search asks the server, which asks the address service; off means the box is not offered.
  const placeSearch = account?.features.placeSearch === true;
  // What this account may take away; the server decides the same way (CLAUDE.md 3.5).
  const may = capabilities(workspace.role);
  const [importError, setImportError] = useState<string>();
  const [importLoading, setImportLoading] = useState(false);
  const [editTarget, setEditTarget] = useState<EditTarget>();
  const [activeVisitId] = useState(() => `visit-${createRecordId()}`);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'FOLLOWUP'>('ALL');
  const [toast, setToast] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [sheetSnap, setSheetSnap] = useState<MobileSheetSnap>('collapsed');
  // ── 員工導覽（真人操作、自動推進）────────────────────────────────────
  // 同事自己操作，導覽只觀察。下面這些旗標由真的成功動作記下；換一次導覽或結束就清空。
  const tourSignal = useMemberTourSignal();
  const guideReplay = tourSignal?.replaySeq ?? 0;
  const [guideFlags, setGuideFlags] = useState<GuideFlags>(GUIDE_FLAGS_INITIAL);
  useEffect(() => { setGuideFlags(GUIDE_FLAGS_INITIAL); }, [guideReplay]);
  /** 記下同一次導覽內真的完成的動作（不影響業務資料）。 */
  const markGuide = (key: Exclude<keyof GuideFlags, 'selectedRoom'>) => {
    if (!preview) return;
    setGuideFlags(current => (current[key] ? current : { ...current, [key]: true }));
  };
  const [guideActive, setGuideActive] = useState(false);
  const [guideStep, setGuideStep] = useState<string | null>(null);
  const guideSelectedRoom = Boolean(snapshot && selectedUnitId && snapshot.units.some(unit => unit.id === selectedUnitId && unit.parentUnitId));
  const guideFlagsWithRoom = useMemo<GuideFlags>(() => ({ ...guideFlags, selectedRoom: guideSelectedRoom }), [guideFlags, guideSelectedRoom]);
  const handleGuideActiveChange = (active: boolean) => { setGuideActive(active); };
  const guidedChoices = Boolean(preview) && guideActive;
  const [paperReturnFocus, setPaperReturnFocus] = useState<HTMLElement | null>(null);
  const trialFormRef = useRef<TrialFormState | null>(null);
  useEffect(() => { if (!editTarget) trialFormRef.current = null; }, [editTarget]);
  // Desktop floats independent cards; the phone keeps one three-stop map companion.
  const [floating, setFloating] = useState(() => typeof matchMedia === 'function' && matchMedia('(min-width: 761px)').matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia('(min-width: 761px)');
    const change = () => {
      if (!query.matches && trialFormRef.current) setSheetSnap('expanded');
      setFloating(query.matches);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  // 手機到「新增大廈」一步（包括重新載入後）時，收起大廈清單，露出地圖上的加號。
  useEffect(() => {
    if (!floating && guideStep === 'add-building') setSheetSnap('collapsed');
  }, [floating, guideStep]);
  // A phone keyboard can leave the layout viewport taller than the visible one. Only the
  // mobile shell consumes these variables; desktop sizing and all business state stay put.
  useEffect(() => {
    if (floating) return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const update = () => {
      root.style.setProperty('--app-viewport-height', `${viewport?.height ?? window.innerHeight}px`);
      root.style.setProperty('--app-viewport-offset-top', `${viewport?.offsetTop ?? 0}px`);
    };
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      root.style.removeProperty('--app-viewport-height');
      root.style.removeProperty('--app-viewport-offset-top');
    };
  }, [floating]);
  // The desktop finder closes once data arrives; a phone owns its drawer position instead.
  const [finderOpen, setFinderOpen] = useState(true);
  const hasSnapshot = Boolean(snapshot);
  // 試用導覽需要左邊清單一直開著，讓同事找得到「紙本與 Excel」；普通模式仍在有資料後收合。
  useEffect(() => { if (floating && !preview) setFinderOpen(!hasSnapshot); }, [hasSnapshot, floating, preview]);
  useEffect(() => {
    if (!floating && selectedBuildingId && !editTarget) setSheetSnap('half');
  }, [floating, selectedBuildingId, editTarget]);
  // Task questions are answered on this device, not on a server: the tasks are encrypted
  // there and never reach it in the clear. An employee is shown their own tasks only; an
  // administrator sees every open task. The same `today` is what the answer names, and it
  // changes after midnight so a page left open does not keep answering with yesterday.
  const accountName = account?.name;
  const accountRole = account?.role;
  const viewer = useMemo<ReminderViewer | undefined>(() => accountName ? { name: accountName, role: accountRole } : undefined, [accountName, accountRole]);
  const today = useHkToday();
  const openTask = (task: Pick<ReminderTask, 'buildingId' | 'unitId' | 'floorId'>) => {
    pickBuilding(task.buildingId);
    if (task.unitId) pickUnit(task.unitId);
    else if (task.floorId) pickFloor(task.floorId);
    setFinderOpen(false);
    setSheetSnap('half');
    setAiOpen(false);
  };
  /** What the floating cards cover, so the camera centres a building in the visible map.
      With a building open the map tools sit beside the panel, so the right side keeps
      their column too (panel 412 + tools 58). */
  const mapInsets = useMemo(() => ({ left: floating && finderOpen ? 356 : 0, right: floating && selectedBuildingId ? 470 : 0 }), [floating, finderOpen, selectedBuildingId]);
  // The "start with a building" hint is for a first look only; once a building has been opened it stays away.
  const [explored, setExplored] = useState(() => { if (preview) return true; try { return localStorage.getItem('careflow-atlas.explored') === '1'; } catch { return false; } });
  useEffect(() => { if (!selectedBuildingId || explored) return; setExplored(true); try { localStorage.setItem('careflow-atlas.explored', '1'); } catch { /* a hint only */ } }, [selectedBuildingId, explored]);
  const searchRef = useRef<HTMLInputElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);
  const helpButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!helpOpen) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') { setHelpOpen(false); helpButtonRef.current?.focus(); } };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !helpRef.current?.contains(event.target) && !helpButtonRef.current?.contains(event.target)) setHelpOpen(false); };
    document.addEventListener('keydown', dismiss);
    document.addEventListener('pointerdown', outside);
    return () => { document.removeEventListener('keydown', dismiss); document.removeEventListener('pointerdown', outside); };
  }, [helpOpen]);

  const temporary = Boolean(preview);
  useEffect(() => temporary ? undefined : registerWorkspaceTools(), [temporary]);
  // Resolves once the account端 copy has been read (or the local copy when there is no session).
  useEffect(() => { void workspace.initialize(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 5500); return () => clearTimeout(timer); }, [toast]);

  const mapBuildings = useMemo<MapBuilding[]>(() => snapshot?.buildings.map(building => {
    return {
      id: building.id, name: building.name, longitude: building.coordinates.lng, latitude: building.coordinates.lat,
      footprint: building.footprint, state: buildingState(snapshot, building.id), followUps: getCoverageSummary(snapshot, building.id).followUps,
      tagged: features.nodeTags && isTagged(snapshot, { buildingId: building.id }),
      floors: snapshot.floors.filter(f => f.buildingId === building.id).sort((a, b) => a.level - b.level).map(floor => {
        const scoped = getCoverageSummary(snapshot, building.id, floor.id);
        return {
          id: floor.id, label: floor.label, level: floor.level, state: floorState(snapshot, building.id, floor.id),
          hasFollowUp: scoped.followUps > 0, recorded: scoped.recorded, total: scoped.total ?? 0,
          breakdown: stateBreakdown(currentVisitableUnits(snapshot, building.id, floor.id).map(unit => unitState(snapshot, building.id, unit.id))),
          tagged: features.nodeTags && isTagged(snapshot, { buildingId: building.id, floorId: floor.id }),
        };
      }),
    };
  }) ?? [], [snapshot]);

  const overlaps = useMemo(() => buildingOverlapGroups(mapBuildings), [mapBuildings]);

  // Search synthetic tasks only. The real workspace keeps its existing visibility rules.
  const taskIndex = useMemo(() => temporary && snapshot && filter === 'FOLLOWUP'
    ? openTaskTextByBuilding(snapshot) : undefined, [temporary, snapshot, filter]);
  const shownTasks = useMemo(() => {
    if (!snapshot || !taskIndex || !query.trim()) return [];
    return getOpenFollowUps(snapshot).filter(task => {
      const building = snapshot.buildings.find(b => b.id === task.buildingId);
      if (!building) return false;
      const text = [task.action, task.assignee, task.category, task.timingNote].filter((t): t is string => !!t);
      return filterBuildings([building], query, new Map([[building.id, text]])).length > 0;
    });
  }, [taskIndex, snapshot, query]);
  const buildings = useMemo(() => filterBuildings(snapshot?.buildings ?? [], query, taskIndex)
    .filter(building => filter === 'ALL' || getCoverageSummary(snapshot!, building.id).followUps > 0), [snapshot, query, filter, taskIndex]);
  /*
   * The list consumes the search result; the map always receives every building, so
   * searching must not erase a neighbour's colour or its footprint from the click and
   * overlap layers. Only these ids are outlined, and only they stay at full weight.
   */
  const searchMatchIds = useMemo(() => (query.trim() ? new Set(buildings.map(building => building.id)) : undefined), [buildings, query]);
  // Counts buildings, the same unit the filtered list shows ("13 幢"), not tasks.
  const followupCount = snapshot?.buildings.filter(b => getCoverageSummary(snapshot, b.id).followUps > 0).length ?? 0;
  const hasDistrictDemo = snapshot?.buildings.some(building => building.id === 'district-16');

  const closeImport = () => {
    setImportOpen(false);
    // 手機導覽從 Excel 回到地圖時，收起大廈清單，露出「新增大廈」。
    if (guidedChoices && !floating && !selectedBuildingId && !editTarget
      && (guideStep === 'add-building'
        || (guideFlags.exported && guideFlags.demoLoaded && !guideFlags.buildingAdded))) {
      setSheetSnap('collapsed');
    }
  };
  const openImport = () => { setImportReview(undefined); setPendingSnapshot(undefined); setImportBaseline(undefined); setImportError(undefined); importSource.current = undefined; importOverride.current = {}; setImportOpen(true); };
  const parseFile = async (buffer: ArrayBuffer, fileName: string, override?: MappingOverride, sample = false, options: { skipOutlines?: boolean } = {}) => {
    // Read the workspace once, at the start: this function awaits several dynamic imports, and a
    // preset written in between (the practice tour prepares its own screens) must not be read
    // from a stale closure.
    const base = useWorkspace.getState().snapshot;
    const { isLegacySnapshot, parseWorkbook } = await import('../data/workbookImport');
    const { parseWorkflowWorkbook } = await import('../data/workflowWorkbook');
    const workflow = parseWorkflowWorkbook(buffer, fileName);
    // The legacy importer speaks one layout. On anything else its "required sheet is missing"
    // errors blame the person's file for a format that simply has no parser yet, so it only
    // runs where it can actually succeed; every other file is refused once, by name.
    const parsed = workflow ?? (isLegacySnapshot(buffer) ? parseWorkbook(buffer) : { counts: {}, issues: [{
      severity: 'error' as const, code: 'NO_PARSER', sheet: 'workbook',
      message: '這份表不是 CareFlow 匯出的範本，目前也沒有對應的解析器，所以不會匯入任何資料。請用上方的格式識別與 AI 建議核對欄位；要直接入帳，請按「匯出目前 Excel」用範本重新填寫，或在地圖上「記錄今次結果」。',
    }] });
    // New buildings take the OSM outline under their coordinate; shown below for checking.
    // The practice tour's built-in sample skips this on purpose: no network, same result every time.
    const outlined = parsed.snapshot && !options.skipOutlines
      ? await (await import('../data/osmOutlines')).attachOsmOutlines(parsed.snapshot, base)
      : undefined;
    const result = { ...parsed, snapshot: outlined?.snapshot ?? parsed.snapshot };
    const merged = result.snapshot ? mergeWorkflow(base, result.snapshot, workflow?.baseline) : undefined;
    importOverride.current = override ?? {};
    const recognition = detectWorkbook(buffer, importOverride.current);
    importSource.current = { buffer, fileName };
    setPendingSnapshot(result.snapshot); setImportBaseline(workflow?.baseline); setImportSample(sample);
    const preview = result.snapshot?.observations.filter(o => !base?.observations.some(current => current.id === o.id)).map(o => ({
      label: `${result.snapshot!.buildings.find(b => b.id === o.buildingId)?.name ?? o.buildingId} · ${result.snapshot!.units.find(u => u.id === o.unitId)?.label ?? result.snapshot!.floors.find(f => f.id === o.floorId)?.label ?? '大廈層面'} · ${o.occurredAt.slice(0, 10)}`,
      detail: [o.paperRef ? `紙本 ${o.paperRef}／${o.paperLine ?? '—'}` : '', o.note, o.followUp?.action, o.followUp?.timingNote].filter(Boolean).join(' · '),
    }));
    // Only layouts this workspace does not have yet; a repeat import declares nothing new.
    const layouts = workflow?.layouts?.filter(l => !base?.floors.some(f => f.buildingId === l.buildingId)).map(l => ({
      label: `${l.name} · 新建 ${l.floors} 層、${l.units} 個單位`,
      detail: result.snapshot!.floors.filter(f => f.buildingId === l.buildingId).map(f => `${f.label}：${result.snapshot!.units.filter(u => u.floorId === f.id).map(u => u.label).join('、') || '未有單位'}`).join(' ／ '),
    }));
    setImportReview({ fileName, issues: [...result.issues, ...(merged?.issues ?? [])], counts: result.counts, canReplace: !!merged?.snapshot, changes: merged?.summary, preview, layouts, outlines: outlined?.notes, recognition });
  };
  /** Re-runs recognition only: the person's corrections change the preview, never the data. */
  const remapImport = (change: MappingOverride) => {
    const source = importSource.current;
    if (!source) return;
    // The preview on screen is the format in effect; compare against that, not the
    // forced one, so confirming the detected format keeps the column choices.
    importOverride.current = mergeOverride(importOverride.current, change, importReview?.recognition?.profileId);
    const recognition = remapWorkbook(source.buffer, importOverride.current);
    // W0 mapping is a preview only: discard the payload parsed before the change.
    setPendingSnapshot(undefined);
    setImportBaseline(undefined);
    setImportReview(current => current ? { ...current, recognition, canReplace: false, changes: undefined, preview: undefined,
      issues: [...current.issues.filter(issue => issue.field !== 'mapping-preview'), { field: 'mapping-preview', severity: 'error',
        message: '欄位對應已更改，目前只更新預覽。請按對應整理原檔，再重新載入；不會合併更改前的資料。' }] } : current);
  };
  const loadFile = async (file: File) => {
    setImportLoading(true); setImportError(undefined); setPendingSnapshot(undefined); setImportReview(undefined);
    try {
      if (!file.name.toLowerCase().endsWith('.xlsx')) throw new Error('請選擇 .xlsx 活頁簿。');
      if (file.size > 5 * 1024 * 1024) throw new Error('示範匯入上限為 5 MB。');
      await parseFile(await file.arrayBuffer(), file.name);
    } catch (error) { setImportError(error instanceof Error ? error.message : '未能解析檔案。'); }
    finally { setImportLoading(false); }
  };
  /** The empty workspace's one button: load the bundled district straight in, no review screen. */
  const loadDemo = async () => {
    setImportLoading(true);
    try {
      const response = await fetch('/demo/careflow-district-demo.xlsx');
      if (!response.ok) throw new Error(`示範資料下載失敗（HTTP ${response.status}），請稍後重試。`);
      const { parseWorkflowWorkbook } = await import('../data/workflowWorkbook');
      const result = parseWorkflowWorkbook(await response.arrayBuffer(), 'CareFlow 示範資料.xlsx');
      if (!result?.snapshot) throw new Error(`示範資料檢查不通過：${result?.issues.find(i => i.severity === 'error')?.message ?? '檔案格式不正確'}`);
      workspace.mergeSnapshot(result.snapshot, result.baseline);
      setToast('已載入示範資料。');
    } catch (error) { setToast(error instanceof Error ? error.message : '示範資料未能載入，請重試。'); }
    finally { setImportLoading(false); }
  };
  const loadDistrict = async () => {
    openImport(); setImportLoading(true);
    try {
      const response = await fetch('/demo/careflow-district-demo.xlsx');
      if (!response.ok) throw new Error('街區範例未能載入，請重試。');
      if (preview) {
        // 員工試用的引導練習：按一次就合併示範資料，不再停在核對畫面。
        const { parseWorkflowWorkbook } = await import('../data/workflowWorkbook');
        const result = parseWorkflowWorkbook(await response.arrayBuffer(), 'CareFlow 示範資料.xlsx');
        if (!result?.snapshot) throw new Error(`示範資料檢查不通過：${result?.issues.find(i => i.severity === 'error')?.message ?? '檔案格式不正確'}`);
        workspace.mergeSnapshot(result.snapshot, result.baseline);
        setToast('已載入示範資料。');
        markGuide('demoLoaded');
      } else {
        await parseFile(await response.arrayBuffer(), 'CareFlow 示範資料.xlsx', undefined, true);
      }
    } catch (error) { setImportError(error instanceof Error ? error.message : '未能載入街區範例。'); }
    finally { setImportLoading(false); }
  };
  const confirmImport = () => {
    if (!pendingSnapshot || !importReview?.canReplace) throw new Error('請重新載入並核對匯入資料。');
    // The dialog disables the button too; this is the same rule for the keyboard path.
    const blocked = recognitionBlocker(importReview?.recognition);
    if (blocked) throw new Error(blocked);
    try {
      workspace.mergeSnapshot(pendingSnapshot, importBaseline);
      setImportOpen(false);
      setToast('已合併 Excel 回錄，舊記錄與到訪歷史保留。');
      // 試用引導的 Excel 步驟：同事真的把自己的 Excel 匯入並合併，也算完成「載入資料」，
      // 不要因為對話框關上就卡在下一步。
      markGuide('demoLoaded');
    }
    catch (error) { throw error instanceof Error ? error : new Error('未能儲存，原有資料未改動。'); }
  };
  const saveObservation = async (draft: ObservationDraft) => {
    if (!editTarget) return;
    const common = {
      visitId: editTarget.visitId, buildingId: editTarget.buildingId,
      occurredAt: draft.occurredAt, recordedAt: new Date().toISOString(), workerName: DEMO_WORKER_NAME,
      coverage: draft.coverage, assessment: draft.assessment,
      sourceType: draft.sourceType, optionNotes: draft.optionNotes, note: draft.note, evidence: draft.evidence, followUp: draft.followUp,
    };
    /*
     * One result at every picked unit. Each unit gets its own record id and its own floor,
     * and the whole set is written in one step: the units that cannot be confirmed free of
     * 劏房 are counted and left out rather than silently dropped.
     */
    const storageNote = preview ? ' 只在本次試用生效，重新整理後會重置。' : workspace.syncMode === 'SHARED'
      ? ' 已儲存在這部裝置，等待伺服器確認同步。'
      : ' 已存在這台設備，同事暫時看不到。';
    if (editTarget.unitIds?.length) {
      const inputs = editTarget.unitIds.map((unitId, index) => ({
        ...common, id: editTarget.eventIds[index],
        floorId: snapshot?.units.find(unit => unit.id === unitId)?.floorId, unitId,
      }));
      const result = workspace.recordBatch(inputs, Boolean(draft.confirmNoSubdivision));
      if (result.saved > 0) markGuide('saved');
      editTarget.onComplete?.();
      setEditTarget(undefined);
      if (!floating) setSheetSnap('half');
      setToast(result.skipped
        ? `已為 ${result.saved} 個單位各寫入一筆記錄；${result.skipped} 個已分拆的單位不能確認無劏房，未有改動。`
        : `已為 ${result.saved} 個單位各寫入一筆記錄${result.confirmed ? `，並確認其中 ${result.confirmed} 個無劏房` : ''}。${storageNote}`);
      return;
    }
    workspace.saveObservation({ ...common, id: editTarget.eventIds[0], floorId: editTarget.floorId, unitId: editTarget.unitId });
    markGuide('saved');
    editTarget.onComplete?.();
    setEditTarget(undefined);
    if (!floating) setSheetSnap('half');
    setToast(`已追加本次記錄，之前的觀察仍保留在時間線。${storageNote}`);
  };
  /*
   * Withdrawing one record. The store enforces the same rule the server does, so a member
   * cannot reach another person's record by another route; the result is spoken, not hidden.
   */
  const withdrawObservation = (observationId: string) => {
    const result = workspace.deleteObservation(observationId);
    setToast('error' in result ? result.error : result.message);
  };
  const canWithdraw = (observation: Observation) => Boolean(workspace.operator) && canWithdrawObservation(observation, workspace.operator!, may.mayWithdrawAnyRecord);
  /* A batch carries one id per picked unit, so every record it writes is its own record. */
  const startObservation = (target: Omit<EditTarget, 'eventIds' | 'visitId'>) => {
    trialFormRef.current = null;
    setEditTarget({
      ...target, visitId: activeVisitId,
      eventIds: Array.from({ length: target.unitIds?.length || 1 }, () => createRecordId()),
    });
    if (!floating) setSheetSnap('expanded');
  };
  /*
   * What an entry form opens with for the place it is about. A 劏房 room is answered for and
   * follows the last record that speaks for it; an ordinary unit opens unanswered. The rule
   * and its reasoning live in `roomFormDefaults`, beside the coverage mapping it uses.
   */
  const editUnit = editTarget && snapshot ? snapshot.units.find(unit => unit.id === editTarget.unitId) : undefined;
  const editDefaults = snapshot ? roomFormDefaults(snapshot, editUnit) : {};
  const removeBatchUnit = (unitId: string) => {
    if (!editTarget?.unitIds) return;
    const index = editTarget.unitIds.indexOf(unitId);
    if (index < 0) return;
    editTarget.onRemoveUnit?.(unitId);
    const unitIds = editTarget.unitIds.filter(id => id !== unitId);
    const eventIds = editTarget.eventIds.filter((_, eventIndex) => eventIndex !== index);
    if (!unitIds.length) { setEditTarget(undefined); if (!floating) setSheetSnap('half'); return; }
    if (unitIds.length === 1 && snapshot) {
      const unit = snapshot.units.find(item => item.id === unitIds[0]);
      const building = snapshot.buildings.find(item => item.id === editTarget.buildingId);
      if (unit) {
        setEditTarget({ ...editTarget, unitIds: undefined, unitId: unit.id, floorId: unit.floorId, label: `${building?.name ?? editTarget.buildingId} · ${unit.label}`, eventIds });
        return;
      }
    }
    setEditTarget({ ...editTarget, unitIds, eventIds });
  };
  const editorUnits = editTarget?.unitIds?.map(id => ({ id, label: snapshot?.units.find(unit => unit.id === id)?.label ?? id }));
  const editorTargetLabel = editTarget?.unitIds && snapshot
    ? `${snapshot.buildings.find(building => building.id === editTarget.buildingId)?.name ?? editTarget.label} · 已選 ${editTarget.unitIds.length} 個單位`
    : editTarget?.label;
  const closeEditor = () => { setEditTarget(undefined); if (!floating) setSheetSnap('half'); };

  const exportBlank = async () => {
    try {
      const [{ exportWorkflowWorkbook }, { blankSnapshot }] = await Promise.all([workbookModule, blankModule]);
      const result = await saveBlob(new Blob([exportWorkflowWorkbook(blankSnapshot())], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'CareFlow_空白範本.xlsx');
      if (result === 'saved') setToast('Excel 已準備：空白範本已交由瀏覽器下載。');
      else if (result === 'failed') setImportError('空白範本下載失敗，請重試。');
    } catch { setImportError('空白範本下載失敗，請重試。'); }
  };
  /*
   * The current workbook, handed to the browser. It answers whether the file was actually
   * taken rather than only reporting it: deleting records waits on this answer, and a
   * download that failed must not read as a backup that exists.
   */
  const downloadWorkbook = async (): Promise<SaveOutcome> => {
    if (!snapshot) return 'failed';
    try {
      const { exportWorkflowWorkbook } = await workbookModule;
      return await saveBlob(new Blob([exportWorkflowWorkbook(snapshot)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'CareFlow_紙本回錄工作簿.xlsx');
    } catch { return 'failed'; }
  };
  const exportExcel = async () => {
    if (!snapshot) return;
    const result = await downloadWorkbook();
    if (result === 'saved') { setToast('Excel 已準備，已交由瀏覽器下載。'); markGuide('exported'); }
    else if (result === 'failed') setImportError('Excel 匯出失敗，請重試。');
  };

  const finder = <aside className={`district-sidebar ${hasDistrictDemo ? 'is-expanded-demo' : ''} ${finderOpen ? 'is-open' : ''}`} aria-label="外展大廈清單">
    <button type="button" className="finder-bar" aria-expanded={floating ? finderOpen : sheetSnap !== 'collapsed'} aria-controls="finder-body" onClick={() => floating ? setFinderOpen(!finderOpen) : setSheetSnap(sheetSnap === 'collapsed' ? 'half' : 'collapsed')}>
      <MapPin size={16} /><strong>西營盤</strong>
      <span>{snapshot ? `${snapshot.buildings.length} 幢 · ${followupCount} 幢待跟進${overlaps.groups.length ? ` · ${overlaps.groups.length} 組可能重複` : ''}` : '未載入資料'}</span>
      <ChevronDown size={16} className="finder-bar__chevron" />
    </button>
    <div className="finder-body" id="finder-body">
      <div className={`sidebar-heading ${snapshot ? "has-records" : ""}`}><span className="eyebrow">FIELD OUTREACH</span><h1>{snapshot ? "街區外展" : <>每一次到訪，<br /><span>都有跡可循。</span></>}</h1><p>西營盤社區客廳 · 洗樓示範</p></div>
      {snapshot && <div className="workspace-tabs" data-filter={filter}><button aria-pressed={filter === 'ALL'} className={filter === 'ALL' ? 'active' : ''} onClick={() => setFilter('ALL')}><Building2 size={16} />大廈<span>{snapshot?.buildings.length ?? '—'}</span></button><button aria-pressed={filter === 'FOLLOWUP'} className={filter === 'FOLLOWUP' ? 'active' : ''} data-guide="followup-tab" onClick={() => setFilter('FOLLOWUP')}><RotateCcw size={15} />待跟進<span>{followupCount}</span></button></div>}
      {snapshot ? <>
        <label className="building-search"><Search size={17} /><input ref={searchRef} type="search" onKeyDown={event => { if (event.key === 'Escape') setQuery(''); }} aria-label={taskIndex ? '搜尋大廈或跟進任務' : '搜尋大廈或地址'} placeholder={taskIndex ? '樓名、跟進行動或負責人' : '搜尋大廈或地址'} value={query} onChange={e => setQuery(e.target.value)} /><button type="button" className="search-clear" aria-label="清除搜尋" disabled={!query} onClick={() => { setQuery(''); searchRef.current?.focus(); }}><X size={15} /></button></label>
        <div className="list-heading"><span className="cf-caps">Index · {filter === 'FOLLOWUP' ? '需要繼續跟進' : '街區大廈'}</span><span>{buildings.length} 幢</span></div>
        <div className="building-list">{shownTasks.map(task => {
          const building = snapshot.buildings.find(b => b.id === task.buildingId);
          const unit = snapshot.units.find(u => u.id === task.unitId);
          return <button className="practice-task" key={task.observationId} data-task={task.observationId} onClick={() => openTask(task)}>
            <strong>{task.action}</strong><span>{[building?.name, unit?.label, task.assignee, task.dueDate].filter(Boolean).join(' · ')}</span>
          </button>;
        })}{buildings.map((building, index) => {
          const summary = getCoverageSummary(snapshot, building.id);
          const state = buildingState(snapshot, building.id);
          const selected = selectedBuildingId === building.id;
          return <BuildingCard possibleDuplicate={overlaps.peers.has(building.id)} key={building.id} name={building.name} address={building.address} floorCount={building.floorCount} index={index} state={state} summary={summary} selected={selected} onSelect={() => { pickBuilding(building.id); setFinderOpen(false); setSheetSnap('half'); }} />;
        })}{!buildings.length && <div className="list-empty"><Search size={24} /><p>{query ? '找不到相符的大廈' : '暫無待跟進大廈'}</p><button onClick={() => { setQuery(''); setFilter('ALL'); }}>查看所有大廈</button></div>}</div>
      </> : workspace.loading
        ? <div className="start-import" role="status"><span className="import-file-icon"><FileSpreadsheet size={30} strokeWidth={1.4} /></span><h2>正在讀取帳號端的資料…</h2><p>稍候片刻。若長時間沒有回應，請檢查網絡後重新整理。</p></div>
        : <div className="start-import"><span className="import-file-icon"><FileSpreadsheet size={30} strokeWidth={1.4} /></span><h2>開始使用</h2><p>載入一個虛構街區試用：20 幢大廈、多次探訪和待跟進事項。也可以下載空白範本，填上你們自己的大廈再匯入。</p><button className="primary-button" disabled={importLoading} onClick={() => void loadDemo()}><Upload size={16} />{importLoading ? '載入中…' : '載入示範資料'}<ChevronRight size={16} /></button><button className="start-import__secondary" onClick={openImport}><FileSpreadsheet size={16} />匯入自己的 Excel／下載空白範本</button></div>}
      {snapshot && <div className="sidebar-footer"><button data-guide="open-workbook" onClick={openImport}><FileSpreadsheet size={16} />紙本與 Excel</button></div>}
    </div>
  </aside>;
  const detail = snapshot && selectedBuildingId ? <BuildingDetail overlapPeers={overlaps.peers.get(selectedBuildingId)} onSelectBuilding={id => { pickBuilding(id); setSheetSnap('half'); }} snapshot={snapshot} selectedBuildingId={selectedBuildingId} selectedFloorId={selectedFloorId} selectedUnitId={selectedUnitId} onBack={() => { pickBuilding(); setSheetSnap('half'); }} onSelectFloor={pickFloor} onSelectUnit={pickUnit} onToggleTag={workspace.setTag} onStructureEditingChange={editing => { if (editing) setSheetSnap('expanded'); }} onFollowUpAction={workspace.actOnFollowUp} onStartObservation={startObservation} onStructureChange={features.structureEditing ? change => { const result = workspace.changeStructure(change); if ('error' in result) return result.error; setToast(result.message); if (change.kind === 'addFloors') markGuide('floorAdded'); if (change.kind === 'split') markGuide('splitDone'); return undefined; } : undefined} onBackup={async () => (await downloadWorkbook()) === 'saved'} onWithdrawObservation={withdrawObservation} canWithdraw={canWithdraw} canDeleteStructure={may.mayRemoveStructure} /> : undefined;
  const observationEditor = editTarget && editorTargetLabel ? <ObservationEditor open variant={floating ? 'dialog' : 'sheet'} targetLabel={editorTargetLabel} subjectId={editTarget.unitIds ? undefined : editTarget.unitId ?? editTarget.buildingId} subjectType={editTarget.unitId ? 'UNIT' : 'BUILDING'} batch={editTarget.unitIds ? { units: editTarget.unitIds.length } : undefined} selectedUnits={editorUnits} onRemoveUnit={editTarget.unitIds ? removeBatchUnit : undefined} onChangeContext={() => setSheetSnap('half')} optionPrefs={workspace.optionPrefs} defaultCoverage={guidedChoices ? undefined : editDefaults.coverage} defaultAssessment={guidedChoices ? undefined : editDefaults.assessment} guidedChoices={guidedChoices} trialForm={temporary ? trialFormRef : undefined} onClose={closeEditor} onSubmit={saveObservation} /> : undefined;
  const toastNotice = toast ? <div className="toast" key={toast} role="status"><Check size={17} /><span>{toast}</span><button aria-label="關閉提示" onClick={() => setToast('')}><X size={16} /></button></div> : undefined;
  const syncLabel = preview ? '本頁暫存' : workspace.syncMode === 'LOCAL_ONLY' ? '只存在這部裝置'
    : workspace.syncStatus === 'SYNCED' ? '已同步'
      : workspace.syncStatus === 'SYNCING' ? '同步中'
        : workspace.syncStatus === 'ERROR' ? '同步未完成' : '等待同步';
  const syncTitle = preview ? '重新整理或結束試用後會重置。' : workspace.syncMode === 'LOCAL_ONLY'
    ? '資料已存在這台設備，同事暫時看不到。開啟同步、設定機構密語並解鎖後才會共享。'
    : workspace.syncStatus === 'SYNCED'
      ? `伺服器已確認目前這份資料${workspace.lastSyncedAt ? `（${new Date(workspace.lastSyncedAt).toLocaleTimeString('zh-HK', { hour: '2-digit', minute: '2-digit' })}）` : ''}；其他裝置可在下次拉取後看到。`
      : workspace.syncStatus === 'ERROR'
        ? '本機副本仍然保留，但伺服器未確認目前改動；請查看錯誤提示並重試。'
        : '改動已儲存在這部裝置，正在等待伺服器確認；尚未確認前不能當作其他裝置可見。';
  const headerStatus = <span className="demo-badge"><span />示範資料{account && <b className={`sync-place is-${workspace.syncStatus.toLowerCase()}`} title={syncTitle}>· {syncLabel}</b>}</span>;
  // 会员试用的角色标签与管理员试用页（TrialPreview）同一写法；正式账号不传，沿用账号自己的角色。
  const memberRoleLabel = preview && account?.role === 'MEMBER' ? '員工試用 · 虛構資料' : undefined;
  // 設定頁開着的時候（帳號選單 →「設定」）：工作台與各對話框收起，換成設定頁的宿主。
  // 頭部的帳號選單一併收起：手機上它會疊在設定頁右上角，遮住「返回工作台」。
  const settingsOpen = account?.settingsOpen === true;
  const headerActions = <>
    <button ref={helpButtonRef} className="help-button icon-button" aria-label="示範說明" aria-expanded={helpOpen} aria-controls="demo-help" onClick={() => setHelpOpen(!helpOpen)}><CircleHelp size={19} /></button>
    {!settingsOpen && <AccountMenu roleLabel={memberRoleLabel} />}
    {snapshot && photoIntake && <button className="photo-entry" onClick={() => setPhotoOpen(true)}><Camera size={16} />照片回錄</button>}
    {/* No switch, no entry (2026-11-02, docs/UI_PERMISSIONS.md 6.2). The task list can still
        be reached from the sidebar's 「待跟進」 tab, so hiding this loses no data — it only
        stops offering a dialog the server would refuse to answer. */}
    {snapshot && aiAssistant && <button className="photo-entry" onClick={() => setAiOpen(true)} title="AI 助手與任務提醒"><Sparkles size={16} />助手</button>}
  </>;
  const mobileAccountExtras = <>
    <div className="mobile-account-menu__meta"><span className="cf-caps">西營盤 · Sai Ying Pun · 外展工作台</span>{headerStatus}</div>
    <button ref={helpButtonRef} type="button" role="menuitem" className="mobile-account-action" aria-expanded={helpOpen} aria-controls="demo-help" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setHelpOpen(!helpOpen); }}><CircleHelp size={17} />示範說明</button>
    {snapshot && photoIntake && <button type="button" role="menuitem" className="mobile-account-action" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setPhotoOpen(true); }}><Camera size={17} />照片回錄</button>}
    {snapshot && aiAssistant && <button type="button" role="menuitem" className="mobile-account-action" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setAiOpen(true); }}><Sparkles size={17} />AI 助手與任務</button>}
  </>;

  return <div className="app-shell" data-import-sample={importSample ? 'true' : undefined}>
    <header className="app-header">
      <a className="brand" href="#" onClick={e => { e.preventDefault(); pickBuilding(); }} aria-label="CareFlow 街區總覽"><span className="brand-symbol"><Footprints size={21} strokeWidth={1.8} /></span><strong>CareFlow<span>Atlas</span></strong></a>
      {floating ? <>
        <span className="cf-caps app-header__place">西營盤 · Sai Ying Pun · 外展工作台</span>
        {headerStatus}
        {headerActions}
      </> : (!settingsOpen && <AccountMenu roleLabel={memberRoleLabel}>{mobileAccountExtras}</AccountMenu>)}
    </header>
    {settingsOpen ? <main className="workspace account-settings-host" style={{ display: 'block', overflow: 'auto' }} /> : <>
    <main className={`workspace ${selectedBuildingId ? 'has-selection' : ''}`}>
      {floating && finder}
      <section className="spatial-workspace" aria-label="街區探索">
        <div className="map-topbar"><div><MapPin size={15} /><span>西營盤</span>{selectedBuildingId && <><ChevronRight size={13} /><strong>{snapshot?.buildings.find(b => b.id === selectedBuildingId)?.name}</strong>{selectedFloorId && <><ChevronRight size={13} /><span>{snapshot?.floors.find(f => f.id === selectedFloorId)?.label}</span></>}{selectedUnitId && <><ChevronRight size={13} /><span>{snapshot?.units.find(u => u.id === selectedUnitId)?.label.replace(/^.*? /, '')}</span></>}</>}</div></div>
        <div className="spatial-content"><Suspense fallback={<div className="map-loading">正在準備地圖…</div>}><MapScene buildings={mapBuildings} searchMatchIds={searchMatchIds} insets={mapInsets} placeSearch={placeSearch} demoPlaces={Boolean(preview)} deviceLocation={deviceLocation.fix} selectedBuildingId={selectedBuildingId} selectedFloorId={selectedFloorId} expanded={expanded} onSelectBuilding={id => { pickBuilding(id); setSheetSnap('half'); }} onBlankClick={() => { if (!floating) setSheetSnap('collapsed'); }} onSelectFloor={pickFloor} onToggleExpanded={workspace.toggleExpanded} onOverview={() => { pickBuilding(); setSheetSnap('half'); }} onSaveFootprint={(id, ring) => { try { workspace.setFootprint(id, ring); setToast('已儲存大廈形狀。記錄沒有改變。'); } catch { setToast('形狀未能儲存，請重試。'); } }} onAddBuilding={input => { try { const refused = workspace.addBuilding(input); if (!refused) { markGuide('buildingAdded'); setToast(`已新增「${input.name.trim()}」。`); setFinderOpen(false); setSheetSnap('half'); } return refused; } catch { return { error: '未能儲存，請重試。', field: '' }; } }} /></Suspense></div>
        {!selectedBuildingId && snapshot && !explored && floating && <div className="map-prompt"><span><Building2 size={19} /></span><div><strong>從一幢大廈開始</strong><p>選擇地圖標記，讓每一層的記錄展開。</p></div><ChevronRight size={18} /></div>}
        {!floating && <MobileSheet temporary={temporary} title={observationEditor ? '記錄今次結果' : detail ? '大廈與單位' : '搜尋／大廈清單'} hasSelection={Boolean(detail)} snap={sheetSnap} onSnapChange={setSheetSnap} list={finder} detail={detail} editor={observationEditor} toast={toastNotice} />}
      </section>
      {floating && detail}
    </main>
    {workspace.storageError && <div className="storage-banner" role="alert">
      <span>{workspace.storageError}</span>
      {workspace.pendingConflicts.length > 0 && <button type="button" className="storage-banner__action" onClick={workspace.openConflicts}>立即處理</button>}
      {workspace.syncBlocked && !workspace.pendingConflicts.length && <><AdoptRemoteButton backup={async () => (await downloadWorkbook()) === 'saved'} /><ReplaceRemoteButton /></>}
      <button type="button" className="storage-banner__close" aria-label="關閉提示" onClick={workspace.dismissStorageError}><X size={16} /></button>
    </div>}
    {floating && toastNotice}
    {helpOpen && <div ref={helpRef} id="demo-help" className="help-popover" role="region" aria-label="示範說明"><strong>這是一個外展流程示範</strong><p>大廈、住戶及記錄全部虛構。{preview ? '本頁只供練習，重新整理或結束後會重置。若想試用管理員功能或開啟更多功能，請與 CareFlow 項目組聯絡。' : workspace.syncMode === 'LOCAL_ONLY' ? '目前資料只存在這台設備，同事暫時看不到。' : workspace.syncStatus === 'SYNCED' ? '伺服器已確認目前這份資料，其他裝置可在下次拉取後看到。' : '目前改動先存在這台設備，尚未完成同步；伺服器確認後，其他裝置才可在下次拉取時看到。'}這仍是示範資料，不是正式的機構業務資料庫。</p><h3>顏色</h3><ul className="help-legend">{OUTREACH_STATES.map(state => <li key={state}><i style={{ background: stateColors[state] }} /><b>{stateLabels[state]}</b>{stateLegendNotes[state]}</li>)}</ul><p>「沒有記錄」不等於「沒有發現」：先查看上次結果，再決定下一步。</p><p className="help-credit">地圖底圖由 OpenFreeMap / OpenStreetMap 提供。</p><button onClick={() => setHelpOpen(false)}>知道了</button></div>}
    <ImportDialog notice={toast.startsWith('Excel 已準備') ? toast : undefined} open={importOpen} review={importReview} loading={importLoading} error={importError} onClose={closeImport} onFile={loadFile} onLoadDistrict={loadDistrict} onExport={() => void (snapshot ? exportExcel() : exportBlank())} exportLabel={snapshot ? undefined : '下載空白範本'} onPrint={snapshot?.buildings.length ? () => {
      // 纸本预览叠在汇入工作台之上：工作台保持挂载（滚动位置、核对结果都在），关闭预览后焦点回到这个按钮。
      setPaperReturnFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setPaperOpen(true);
    } : undefined} onRetry={openImport} onRemap={remapImport} onConfirmReplace={confirmImport} />
    {workspace.conflictsOpen && workspace.pendingConflicts.length > 0 && <SyncConflictDialog conflicts={workspace.pendingConflicts} onResolve={workspace.resolveConflicts} onDefer={workspace.deferConflicts} />}
    {/* One door for the assistant and the task list: the list is computed on this device,
        so it stays available even when the institution has the AI switch off. */}
    {snapshot && <AiAssistantDialog open={aiOpen} onClose={() => setAiOpen(false)} snapshot={snapshot} orgId={workspace.orgId} viewer={viewer} today={today} aiEnabled={aiAssistant} onOpenTask={openTask} onApplyProposal={features.structureEditing ? workspace.applyLocationProposal : undefined} onWrite={inputs => { const result = workspace.recordBatch(inputs, false); setToast(`已寫入 ${result.saved} 筆由 AI 協助整理的記錄。`); }} />}
    {paperOpen && snapshot && <PaperForm snapshot={snapshot} buildingId={selectedBuildingId} returnFocusTo={paperReturnFocus} onClose={() => { setPaperOpen(false); setPaperReturnFocus(null); }} />}
    {snapshot && photoIntake && workspace.operator && <PhotoIntake key={workspace.operator.accountId} onApplyProposal={features.structureEditing ? workspace.applyLocationProposal : undefined} open={photoOpen} snapshot={snapshot} operator={workspace.operator} onClose={() => setPhotoOpen(false)} onSave={workspace.savePhotoPages} onView={(buildingId, unitId) => { pickBuilding(buildingId); if (unitId) pickUnit(unitId); setFinderOpen(false); }} />}
    {floating && observationEditor}
    </>}
    {/* 员工导览只在员工试用页出现；管理员试用页（src/auth/TrialPreview.tsx）有自己的导览。 */}
    {preview && account?.role === 'MEMBER' && <MemberTour guide={preview.guide} replaySeq={guideReplay} flags={guideFlagsWithRoom} onActiveChange={handleGuideActiveChange} onStepChange={setGuideStep} />}
  </div>;
}

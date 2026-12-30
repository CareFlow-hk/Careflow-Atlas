/*
 * 每一屏要准备成什么画面：导览自己动手（打开面板、套示范数据、筛选、写入示范记录），
 * 画面准备好之后才把「繼續 →」交给同事。
 *
 * 这里只有纯数据与纯函数：不碰 DOM、不碰工作区、不碰时间。App 负责把动作落到界面上，
 * 导览负责在动作做完后「看」画面是否真的到位（expect / forbid），没到位就停在原屏给「重試」。
 *
 * 每一屏的计划都是「绝对状态」：不管从哪一屏过来、按了上一步还是重试，都收敛到同一个画面，
 * 所以返回、重看、快速连按都不会留下第二份示范记录（预设本身按固定 ID 幂等）。
 */
import { getOpenFollowUps, type OutreachSnapshot } from '../domain/types';
import type { TourAddDraft } from '../map/AddBuildingPanel';
import { TOUR_SCREENS, tourScreenAt, type TourScreenId } from './memberTourSteps';
import { TOUR_BUILDING_POINT, TOUR_IDS, type TourPreset } from './tourScenario';

/** 手机工作面板的三档高度；导览自己摆好，同事不用滑。 */
export type TourSheetSnap = 'collapsed' | 'half' | 'expanded';

/** 导览替同事做的一步准备动作。全部是「摆画面」，没有任何一步会按保存、列印、下载、选文件。 */
export type TourAction =
  /** 套用一份示范数据（幂等，固定 ID）。 */
  | { kind: 'preset'; preset: TourPreset }
  /** 选中哪一幢大厦 / 哪一层 / 哪一户；三个都留空就是清空选中。 */
  | { kind: 'select'; buildingId?: string; floorId?: string; unitId?: string }
  | { kind: 'sheet'; snap: TourSheetSnap }
  | { kind: 'finder'; open: boolean }
  /** 打开或关闭纸本预览；buildingId 留空由 App 挑一幢示范大厦。 */
  | { kind: 'paper'; open: boolean; buildingId?: string; view?: 'page' | 'row'; rowIndex?: number }
  | { kind: 'workbook'; open: boolean }
  /** 工作台里是否已经有一份「核對明細」（导览自己造一份样表，不读任何档案）。 */
  | { kind: 'review'; open: boolean }
  | { kind: 'adding'; open: boolean }
  /** 新增大厦面板的示范预填；remount 要求面板重新挂载（丢掉上一屏选好的形状）。 */
  | { kind: 'add-draft'; draft?: TourAddDraft; remount?: boolean }
  | { kind: 'structure'; editing: boolean; splitUnitId?: string }
  /** 打开记录编辑器并预填示范草稿；unitId 是这次要记录的那一间。 */
  | { kind: 'record'; open: boolean; unitId?: string }
  /** 把记录编辑器滚到某一栏（只滚动，不 focus 输入框）。 */
  | { kind: 'record-scroll'; field: string }
  | { kind: 'filter'; query: string; followUp: boolean }
  | { kind: 'settings'; open: boolean }
  /** 右上角帳號選單是否展開（只擺畫面，不點選單裡的任何一項）。 */
  | { kind: 'menu'; open: boolean };

export interface TourStagePlan {
  /** 按顺序执行。 */
  actions: readonly TourAction[];
  /** 这些元素必须存在而且真的画在画面上，准备才算完成。 */
  expect: readonly string[];
  /** 这些元素必须不在画面上（例如上一屏留下的对话框）。 */
  forbid: readonly string[];
}

/** 导览「看」画面的唯一途径；测试用假的，浏览器里用真的。 */
export interface TourProbe {
  /** 至少有一个匹配元素，而且它有实际尺寸（不是 display:none、不是空盒子）。 */
  visible(selector: string): boolean;
  /** 没有任何匹配元素。 */
  absent(selector: string): boolean;
  /**
   * 「繼續」按钮已经停在原地（连续几帧位置与尺寸都没变）。对话框入场动画、卷动、图档载入
   * 都会推着它走，所以要等它不动了才算这一屏准备好——同事按下去时按钮不会从鼠标底下溜走。
   */
  settled?(): boolean;
}

export function tourStageReady(plan: TourStagePlan, probe: TourProbe): boolean {
  return plan.expect.every(selector => probe.visible(selector)) && plan.forbid.every(selector => probe.absent(selector));
}

/** 纸本预览用哪一幢大厦：第一幢有待跟進的，否则第一幢；工作区是空的就不指定。 */
export function tourPaperBuildingId(snapshot: OutreachSnapshot): string | undefined {
  const open = getOpenFollowUps(snapshot);
  const withTask = snapshot.buildings.find(building => open.some(task => task.buildingId === building.id));
  return (withTask ?? snapshot.buildings[0])?.id;
}

/* ── 画面上的关键元素（选择器与各组件的实际标记一致） ───────────────────────── */
const DIALOG = 'dialog[open]';
const PAPER = 'dialog.paper-shell[open]';
const WORKBOOK = 'dialog.cf-dialog--import[open]';
const ADD_PANEL = '.fp-editor.add-building';
const ADD_SHAPE = '.add-building__shape';
const ADD_RESULTS = 'ul.add-building__results';
const MAP_PIN = 'button[aria-label="在地圖上新增大廈"]';
const STRUCTURE_BAR = '.cf-structure';
const MATRIX = '.cf-matrix';
const ROOM_SPLIT = '.cf-room-split';
const ROOM_LIST = '.cf-room-list';
const EDITOR_FIELD = '[data-choice="coverageStatus"]';
const EDITOR_TITLE = '#observation-title';
const EVIDENCE = 'details.cf-more[open] input[name="evidence"]';
const ASSIGNEE = 'input[name="assignee"]';
const SEARCH_BOX = '.building-search input[type="search"]';
const DEMO_TASK = `button.practice-task[data-task="${TOUR_IDS.observation}"]`;
const BUILDING_ROW = 'button.building-row';
const UNIT_LEDGER = '.cf-selected-unit .cf-event';
const SETTINGS_PAGE = 'section.account-page[aria-label="設定"]';
const SETTINGS_SLOT = '[data-practice="settings"]';
/** 展開中的帳號選單（第 27 屏要讓同事看得到「設定／重看導覽／結束試用」）。 */
const ACCOUNT_MENU = 'details.account-menu[open]';
const DROPZONE = '.cf-dropzone';
const DISTRICT_DEMO = '.excel-district-demo button';
const REVIEW = '.cf-review';
const IMPORT_STAGE = '.cf-import__stage';
const PAPER_ROW = 'tr[data-tour-row="true"]';

/** 第 08 屏手动新增的示范楼名与地址；与 tourScenario 的 'building' 预设存下的那幢一致。 */
const MANUAL_NAME = '晴日示範樓';
const MANUAL_ADDRESS = '演示街區 21 號 · 虛構地址';
/** 第 09／10 屏搜的示范地址，以及要选的那个候选。 */
const SEARCH_QUERY = '硯星樓';
const CANDIDATE_ID = 'demo-01';
/** 第 24／25 屏的筛选字：先按楼名，再按跟进行动。 */
const FILTER_BY_NAME = '硯星樓';
const FILTER_BY_TASK = '再訪派單張';

/** 把面板、对话框都收起来（记录编辑器与设定页另算）。 */
const QUIET: readonly TourAction[] = [
  { kind: 'paper', open: false },
  { kind: 'workbook', open: false },
  { kind: 'review', open: false },
  { kind: 'adding', open: false },
  { kind: 'add-draft' },
  { kind: 'structure', editing: false },
  { kind: 'menu', open: false },
];

/** 记录编辑器与设定页也收起来：回到一张干净的地图与列表。 */
const ALL_CLOSED: readonly TourAction[] = [
  ...QUIET,
  { kind: 'record', open: false },
  { kind: 'settings', open: false },
];

const NO_DIALOGS: readonly string[] = [DIALOG];
const NO_IMPORT: readonly string[] = [PAPER, WORKBOOK];

/** 记录编辑器开着的那十屏（14–22）：只换滚动位置，不重开编辑器。 */
function editorScreen(field: string, expect: readonly string[] = [EDITOR_FIELD]): TourStagePlan {
  return {
    actions: [
      { kind: 'menu', open: false },
      { kind: 'record', open: true, unitId: TOUR_IDS.roomA1 },
      { kind: 'record-scroll', field },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect,
    forbid: NO_IMPORT,
  };
}

const PLANS: Record<TourScreenId, TourStagePlan> = {
  /* ── 第一章 紙本與 Excel ── */
  'workbench': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'filter', query: '', followUp: false },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: ['.district-sidebar', SEARCH_BOX, BUILDING_ROW],
    forbid: NO_DIALOGS,
  },
  'paper-page': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'half' },
      { kind: 'paper', open: true, view: 'page' },
    ],
    expect: [`${PAPER}[data-paper-view="page"]`, '.paper-views'],
    forbid: [WORKBOOK],
  },
  'paper-row': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'half' },
      { kind: 'paper', open: true, view: 'row', rowIndex: 0 },
    ],
    expect: [`${PAPER}[data-paper-view="row"]`, PAPER_ROW],
    forbid: [WORKBOOK],
  },
  'export': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'half' },
      { kind: 'workbook', open: true },
    ],
    expect: [WORKBOOK, IMPORT_STAGE, '.excel-steps'],
    forbid: [PAPER],
  },
  'choose-file': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'half' },
      { kind: 'workbook', open: true },
    ],
    expect: [WORKBOOK, DROPZONE, DISTRICT_DEMO],
    forbid: [PAPER],
  },
  'review': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'half' },
      { kind: 'workbook', open: true },
      { kind: 'review', open: true },
    ],
    expect: [WORKBOOK, REVIEW, IMPORT_STAGE],
    forbid: [PAPER],
  },

  /* ── 第二章 新增大廈 ── */
  'map-pin': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'filter', query: '', followUp: false },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'collapsed' },
    ],
    expect: [MAP_PIN],
    forbid: [...NO_DIALOGS, ADD_PANEL],
  },
  'add-manual': {
    actions: [
      { kind: 'preset', preset: 'base' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'collapsed' },
      { kind: 'adding', open: true },
      { kind: 'add-draft', draft: { name: MANUAL_NAME, address: MANUAL_ADDRESS, point: TOUR_BUILDING_POINT } },
    ],
    expect: [ADD_PANEL, ADD_SHAPE],
    forbid: NO_DIALOGS,
  },
  'address-search': {
    actions: [
      { kind: 'preset', preset: 'building' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'collapsed' },
      { kind: 'adding', open: true },
      { kind: 'add-draft', draft: { query: SEARCH_QUERY }, remount: true },
    ],
    expect: [ADD_PANEL, ADD_RESULTS],
    forbid: NO_DIALOGS,
  },
  'candidate': {
    actions: [
      { kind: 'preset', preset: 'building' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'sheet', snap: 'collapsed' },
      { kind: 'adding', open: true },
      { kind: 'add-draft', draft: { query: SEARCH_QUERY, candidateId: CANDIDATE_ID } },
    ],
    expect: [ADD_PANEL, ADD_SHAPE],
    forbid: NO_DIALOGS,
  },

  /* ── 第三章 結構與分間 ── */
  'structure': {
    actions: [
      { kind: 'preset', preset: 'structure' },
      ...ALL_CLOSED,
      { kind: 'select', buildingId: TOUR_IDS.searchBuilding },
      { kind: 'adding', open: false },
      { kind: 'structure', editing: true },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [STRUCTURE_BAR, MATRIX],
    forbid: [...NO_DIALOGS, ADD_PANEL],
  },
  'split': {
    actions: [
      { kind: 'preset', preset: 'split' },
      ...ALL_CLOSED,
      // 要选到被拆的那一户（2 樓 A 室）劏房清单才会列出来；只选大厦看不到房间。
      { kind: 'select', buildingId: TOUR_IDS.searchBuilding, floorId: TOUR_IDS.floor2, unitId: TOUR_IDS.unit2A },
      { kind: 'adding', open: false },
      { kind: 'structure', editing: true, splitUnitId: TOUR_IDS.unit2A },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [STRUCTURE_BAR, ROOM_SPLIT, ROOM_LIST],
    forbid: [...NO_DIALOGS, ADD_PANEL],
  },

  /* ── 第四章 記錄與跟進 ── */
  'record-target': {
    actions: [
      { kind: 'preset', preset: 'split' },
      ...QUIET,
      { kind: 'settings', open: false },
      { kind: 'select', buildingId: TOUR_IDS.searchBuilding, floorId: TOUR_IDS.floor2, unitId: TOUR_IDS.roomA1 },
      { kind: 'record', open: true, unitId: TOUR_IDS.roomA1 },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [EDITOR_FIELD, EDITOR_TITLE],
    forbid: NO_IMPORT,
  },
  'coverage': editorScreen('coverageStatus'),
  'assessment': editorScreen('housingAssessment'),
  'source': editorScreen('sourceType'),
  'date-time': editorScreen('occurredDate'),
  'note-evidence': editorScreen('note', [EDITOR_FIELD, EVIDENCE]),
  'follow-up-action': editorScreen('followUpReason'),
  'due-date': editorScreen('followUpDueAt'),
  'category-assignee': editorScreen('category', [EDITOR_FIELD, ASSIGNEE]),
  'timing-note': editorScreen('timingNote'),
  'saved': {
    actions: [
      { kind: 'preset', preset: 'record' },
      ...ALL_CLOSED,
      { kind: 'select', buildingId: TOUR_IDS.searchBuilding, floorId: TOUR_IDS.floor2, unitId: TOUR_IDS.roomA1 },
      { kind: 'filter', query: '', followUp: false },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [UNIT_LEDGER],
    forbid: NO_DIALOGS,
  },

  /* ── 第五章 查找任務 ── */
  'filter-building': {
    actions: [
      { kind: 'preset', preset: 'record' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'filter', query: FILTER_BY_NAME, followUp: true },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [SEARCH_BOX, DEMO_TASK],
    forbid: NO_DIALOGS,
  },
  'find-task': {
    actions: [
      { kind: 'preset', preset: 'record' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'filter', query: FILTER_BY_TASK, followUp: true },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [SEARCH_BOX, DEMO_TASK],
    forbid: NO_DIALOGS,
  },
  'back-to-room': {
    actions: [
      { kind: 'preset', preset: 'record' },
      ...ALL_CLOSED,
      { kind: 'select', buildingId: TOUR_IDS.searchBuilding, floorId: TOUR_IDS.floor2, unitId: TOUR_IDS.roomA1 },
      { kind: 'filter', query: FILTER_BY_TASK, followUp: true },
      { kind: 'finder', open: true },
      { kind: 'sheet', snap: 'expanded' },
    ],
    expect: [UNIT_LEDGER],
    forbid: NO_DIALOGS,
  },

  /* ── 第六章 設定與收尾 ── */
  'settings': {
    actions: [
      { kind: 'preset', preset: 'record' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'filter', query: '', followUp: false },
      { kind: 'sheet', snap: 'half' },
      { kind: 'settings', open: true },
      { kind: 'menu', open: true },
    ],
    expect: [SETTINGS_PAGE, SETTINGS_SLOT, ACCOUNT_MENU],
    forbid: NO_DIALOGS,
  },
  'wrap-up': {
    actions: [
      { kind: 'preset', preset: 'record' },
      ...ALL_CLOSED,
      { kind: 'select' },
      { kind: 'filter', query: '', followUp: false },
      { kind: 'sheet', snap: 'half' },
      { kind: 'settings', open: true },
      { kind: 'menu', open: false },
    ],
    expect: [SETTINGS_PAGE, SETTINGS_SLOT],
    forbid: [...NO_DIALOGS, ACCOUNT_MENU],
  },
};

export function tourStagePlan(index: number): TourStagePlan {
  const screen = tourScreenAt(index);
  const plan = PLANS[screen.id];
  if (!plan) throw new Error(`这一屏还没有准备计划：${screen.id}`);
  return plan;
}

/** 供测试与回报核对：每一屏准备了什么、期待看到什么。 */
export const TOUR_STAGE_PLANS: readonly TourStagePlan[] = TOUR_SCREENS.map((_, index) => tourStagePlan(index));

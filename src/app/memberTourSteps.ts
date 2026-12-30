/*
 * 员工导览的 28 屏模型：哪一屏属于哪一章、是说明画面还是预设动作画面、导览条该停靠在哪一个槽。
 * 纯数据与纯函数，不碰工作区、不碰 DOM，所以测试可以直接核对每一屏的文案与进度。
 * 画面怎么准备（打开哪个面板、套哪一份示范数据）在 memberTourStage.ts；
 * 同一份步骤状态同时决定画面、文案和唯一的前进动作，不存在第二套跳步逻辑。
 */
import { TOUR_SCREEN_COPY, TOUR_SCREEN_COUNT, tourProgressLabel, type TourScreenCopy } from './memberTourCopy';

/** 导览条的停靠位（见 agent-brief.md 的约定）；undefined 表示这一屏没有专用槽，退回对话框或页面。 */
export type TourSlot = 'sheet' | 'paper' | 'workbook' | 'record' | 'structure' | 'add' | 'settings';

/** 说明画面（浅绿底、资讯图示、「功能介紹」）还是预设动作画面（较深绿标记、箭头、「示範操作」）。 */
export type TourScreenKind = 'info' | 'demo';

export type TourScreenId =
  | 'workbench' | 'paper-page' | 'paper-row' | 'export' | 'choose-file' | 'review'
  | 'map-pin' | 'add-manual' | 'address-search' | 'candidate'
  | 'structure' | 'split'
  | 'record-target' | 'coverage' | 'assessment' | 'source' | 'date-time' | 'note-evidence'
  | 'follow-up-action' | 'due-date' | 'category-assignee' | 'timing-note' | 'saved'
  | 'filter-building' | 'find-task' | 'back-to-room'
  | 'settings' | 'wrap-up';

export interface TourScreen {
  id: TourScreenId;
  /** 0 起；与 TOUR_SCREEN_COPY 的下标一致。 */
  index: number;
  /** 1 起的章号。 */
  chapter: number;
  /** 1 起的章内步号。 */
  step: number;
  /** 这一章一共有几步。 */
  steps: number;
  kind: TourScreenKind;
  slot?: TourSlot;
  title: string;
  copy: TourScreenCopy;
}

export interface TourChapter {
  title: string;
  screens: readonly TourScreenId[];
}

/** 六大章；进度显示「章 / 总章数 · 第几步」。 */
export const TOUR_CHAPTERS: readonly TourChapter[] = [
  { title: '紙本與 Excel', screens: ['workbench', 'paper-page', 'paper-row', 'export', 'choose-file', 'review'] },
  { title: '新增大廈', screens: ['map-pin', 'add-manual', 'address-search', 'candidate'] },
  { title: '結構與分間', screens: ['structure', 'split'] },
  { title: '記錄與跟進', screens: ['record-target', 'coverage', 'assessment', 'source', 'date-time', 'note-evidence', 'follow-up-action', 'due-date', 'category-assignee', 'timing-note', 'saved'] },
  { title: '查找任務', screens: ['filter-building', 'find-task', 'back-to-room'] },
  { title: '設定與收尾', screens: ['settings', 'wrap-up'] },
];

/** 每一屏的标题（繁体，导览自己的导航文字）。 */
const TITLES: Record<TourScreenId, string> = {
  'workbench': '工作台',
  'paper-page': '全頁預覽',
  'paper-row': '查看一行',
  'export': '匯出',
  'choose-file': '選擇檔案',
  'review': '核對',
  'map-pin': '地圖選點',
  'add-manual': '手動新增',
  'address-search': '地址搜尋',
  'candidate': '候選與確認',
  'structure': '編輯結構',
  'split': '分間',
  'record-target': '記錄對象',
  'coverage': '覆蓋狀態',
  'assessment': '住房判斷',
  'source': '資料來源',
  'date-time': '日期與時間',
  'note-evidence': '備註與依據',
  'follow-up-action': '跟進行動',
  'due-date': '限期',
  'category-assignee': '類別與負責人',
  'timing-note': '時間原話',
  'saved': '儲存結果',
  'filter-building': '按樓名篩選',
  'find-task': '找回任務',
  'back-to-room': '回到原房間',
  'settings': '設定',
  'wrap-up': '收尾',
};

/** 预设动作画面：进入这一屏时导览替同事动了手（打开面板、载入样表、套示范数据、写入示范记录、筛选）。 */
const DEMO_SCREENS: readonly TourScreenId[] = [
  'paper-page', 'paper-row', 'review', 'map-pin', 'add-manual', 'address-search', 'candidate',
  'structure', 'split', 'record-target', 'note-evidence', 'category-assignee', 'saved',
  'filter-building', 'find-task', 'back-to-room', 'settings',
];

/**
 * 每一屏的停靠位；没有专用槽的屏（工作台首页、地图选点、储存结果、查找任务三屏）
 * 退回当前对话框、手机工作面板或页面本身——那几屏画面上没有可以挂卡片的底部栏。
 */
const SLOTS: Partial<Record<TourScreenId, TourSlot>> = {
  'paper-page': 'paper', 'paper-row': 'paper', 'export': 'workbook',
  'choose-file': 'workbook', 'review': 'workbook',
  'add-manual': 'add', 'address-search': 'add', 'candidate': 'add',
  'structure': 'structure', 'split': 'structure',
  'record-target': 'record', 'coverage': 'record', 'assessment': 'record', 'source': 'record',
  'date-time': 'record', 'note-evidence': 'record', 'follow-up-action': 'record', 'due-date': 'record',
  'category-assignee': 'record', 'timing-note': 'record',
  'settings': 'settings', 'wrap-up': 'settings',
};

const SCREENS: TourScreen[] = [];
TOUR_CHAPTERS.forEach((chapter, chapterIndex) => {
  chapter.screens.forEach((id, stepIndex) => {
    const index = SCREENS.length;
    if (index >= TOUR_SCREEN_COUNT) throw new Error(`导览屏幕多于文案：${id}`);
    SCREENS.push({
      id, index, chapter: chapterIndex + 1, step: stepIndex + 1, steps: chapter.screens.length,
      kind: DEMO_SCREENS.includes(id) ? 'demo' : 'info', slot: SLOTS[id], title: TITLES[id],
      copy: TOUR_SCREEN_COPY[index],
    });
  });
});
if (SCREENS.length !== TOUR_SCREEN_COUNT) throw new Error(`导览屏幕（${SCREENS.length}）与文案（${TOUR_SCREEN_COUNT}）不一致`);

export const TOUR_SCREENS: readonly TourScreen[] = SCREENS;

/** 最后一屏的下标；它的「繼續」进入自由探索。 */
export const LAST_SCREEN = TOUR_SCREENS.length - 1;

export function tourScreenAt(index: number): TourScreen {
  const screen = TOUR_SCREENS[index];
  if (!screen) throw new Error(`没有这一屏：${index}`);
  return screen;
}

export function tourScreenById(id: TourScreenId): TourScreen {
  const screen = TOUR_SCREENS.find(item => item.id === id);
  if (!screen) throw new Error(`没有这一屏：${id}`);
  return screen;
}

/** 下一屏的下标；最后一屏没有下一屏（它的「繼續」结束导览）。 */
export function nextScreenIndex(index: number): number | undefined {
  return index < LAST_SCREEN ? index + 1 : undefined;
}

/** 上一屏的下标；首屏没有上一屏。 */
export function previousScreenIndex(index: number): number | undefined {
  return index > 0 ? index - 1 : undefined;
}

export interface TourProgress {
  chapter: number;
  chapters: number;
  step: number;
  steps: number;
  /** 例如「1 / 6 章 · 第 2 步」。 */
  label: string;
}

export function tourProgress(index: number): TourProgress {
  const screen = tourScreenAt(index);
  const chapters = TOUR_CHAPTERS.length;
  return {
    chapter: screen.chapter, chapters, step: screen.step, steps: screen.steps,
    label: tourProgressLabel(screen.chapter, chapters, screen.step),
  };
}

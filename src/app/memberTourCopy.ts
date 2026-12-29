import type { TourReading, TourStepId } from './memberTourSteps';

interface TourStepCopy { title: string; hint: string[]; phone?: string[] }
export const TOUR_COPY: Record<TourStepId, TourStepCopy> = {
  workbench: {
    title: '紙本與 Excel',
    hint: ['點左上角的「西營盤」展開清單。先看看外出前如何準備紙本，回來怎樣核對 Excel。'],
    phone: ['點一下底部的「搜尋／大廈清單」，或向上滑動。先看看外展前後用到的表格。'],
  },
  addManual: {
    title: '手動新增大廈',
    hint: ['點地圖右邊的「＋」圖釘，再點選空白位置。滑鼠右鍵也可選點。'],
    phone: ['點地圖右邊的「＋」圖釘，再輕觸空白位置放置大廈。'],
  },
  addSearch: {
    title: '搜尋新增大廈',
    hint: ['再點「＋」圖釘。這次用虛構地址找位置，試試「硯星樓」。也可跳過，用剛才的大廈繼續。'],
    phone: ['再點「＋」圖釘，試用地址搜尋。也可跳過，用剛才的大廈繼續。'],
  },
  structure: { title: '編輯大廈結構', hint: ['點「編輯結構」，為剛新增的大廈建立樓層和單位。'] },
  split: { title: '分拆單位', hint: ['在樓層表點一個未分間的單位格，再設定劏房間數。'] },
  record: { title: '記錄今次結果', hint: ['核對分間名稱，再按「記錄今次結果」。接下來可逐欄試填一筆探訪。'] },
  findTask: { title: '回找跟進任務', hint: ['在清單選「待跟進」。可以用大廈名稱、跟進行動或負責人搜尋。'] },
  settings: { title: '帳號與設定', hint: ['點右上角的帳號，再選「設定」。可在這裏查看定位、重看導覽和了解管理員功能。'] },
  finish: { title: '試用小結', hint: ['重新整理或結束試用就會重置本頁資料。若想試用管理員功能或開啟更多功能，請與 CareFlow 項目組聯絡。'] },
};

export const TOUR_LABELS = {
  guide: '員工試用導覽',
  step: (index: number, total: number) => `第 ${index + 1} 步 · 共 ${total} 步`,
  back: '上一步', skip: '跳過', collapse: '收起', rows: '清單', hideRows: '收起清單',
  keepExploring: '繼續探索', replay: '重看導覽', endTrial: '結束試用', reopen: '繼續導覽',
} as const;

export const TOUR_NOTES = {
  editorLocked: '先儲存或關閉表單，草稿會留在本頁。',
  noTarget: '未有練習大廈。按「上一步」回到新增大廈，或跳至跟進練習。',
  noRoom: '按「上一步」回到分拆單位，選一間劏房後再記錄。',
};

export type Cue = { selector: string; detail: string };

/** Only choose the next hint. Completion always comes from the workspace. */
export function instruction(key: TourStepId, r: TourReading, has: (selector: string) => boolean): Cue {
  const { facts, progress, target } = r;
  const mobile = !facts.floating;
  const copy = TOUR_COPY[key];
  const hint = (mobile && copy.phone ? copy.phone : copy.hint)[0];
  const point = (selector: string, detail = hint) => ({ selector, detail });
  const attribute = (value: string) => typeof CSS !== 'undefined' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&');
  const back = '[aria-label="返回地圖"]';
  const drawer = '.cf-mobile-sheet__handle';
  const collapsed = mobile && facts.sheetSnap === 'collapsed';
  const list = mobile ? !collapsed : facts.finderOpen;
  const overview = () => point(back, '先點大廈名稱旁的返回箭嘴，回到街區清單。');
  if (r.done && !progress.armed) return point('', '這部分已完成，可直接繼續，毋須再新增資料。');
  if (facts.settingsOpen && key !== 'finish' && key !== 'settings') return point('.trial-settings header button', '點「返回工作台」，繼續剛才的練習。');
  if (facts.editorOpen) return point(drawer, TOUR_NOTES.editorLocked);
  if (key === 'workbench') {
    if (facts.selectedBuildingId) return overview();
    if (!list) return point(mobile ? drawer : '.finder-bar');
    return point('.sidebar-footer button', '點清單底部的「紙本與 Excel」。內有虛構樣表，毋須上載你的檔案。');
  }
  if (key === 'addManual' || key === 'addSearch') {
    if (facts.selectedBuildingId) return overview();
    if (!has('.add-building')) return point('[aria-label="在地圖上新增大廈"]');
    if (has('.add-building__results button')) return point('.add-building__results button', '點選一個搜尋結果，看看地圖位置和自動填入的地址。');
    if (has('.add-building__grid')) {
      if (has('.add-building .is-primary:disabled')) return point('.add-building .is-problem', '先檢查輪廓。若和現有大廈重疊，請在地圖另選一點，或搜尋另一個地址。');
      return point('.add-building__grid', '檢查輪廓和樓名，例如「晴日樓」。地址可留空，確認後按「新增大廈」。');
    }
    if (key === 'addSearch') return point('.add-building__search', '輸入「硯星樓」或「虛構街 3 號」，再按「搜尋」。這裏找新位置，清單只找已建大廈。');
    return point('', '點地圖上一處沒有大廈標記的空位，放置虛構大廈。可以拖動地圖再選點。');
  }
  if (key === 'structure' || key === 'split' || key === 'record') {
    if (!target) return point('', TOUR_NOTES.noTarget);
    if (facts.selectedBuildingId !== target.id) {
      if (facts.selectedBuildingId) return overview();
      return point(list ? '.building-search' : mobile ? drawer : '.finder-bar', `請在清單搜尋並打開「${target.name}」，回到你的練習大廈。`);
    }
    if (collapsed) return point(drawer, '向上滑動底部面板，查看這幢大廈。');
    const edit = '.cf-structure-toggle';
    const editing = has('.cf-structure-toggle.is-active');
    if (key === 'structure') {
      if (!editing) return point(edit);
      return point('.cf-structure__row', '試填新增 2 層、每層 2 個單位，按「新增樓層」。每行代表一層，每格是一戶。');
    }
    if (key === 'split') {
      if (!r.floors) return point(edit, '這幢大廈尚未有樓層。按「上一步」先建立樓層和單位。');
      if (!r.rooms.length && !editing) return point(edit, '點「編輯結構」再選一戶分間。');
      if (!r.rooms.length && has('.cf-room-split')) return point('.cf-room-split form', '保留 2 間，按旁邊的「建立」。分拆前的記錄會留在原單位，每間劏房可獨立記錄。');
      if (!r.rooms.length) return point('button.cf-cell');
      if (editing) return point(edit, '看到分成兩格的單位了嗎？現在按「完成」退出編輯。');
      return point('.cf-cell-split button', '點分拆後的其中一個小格，選擇今次探訪的劏房。');
    }
    if (editing) return point(edit, '先按「完成」退出編輯。');
    if (!progress.roomId) return point('', TOUR_NOTES.noRoom);
    if (progress.roomId !== facts.selectedUnitId) {
      const room = r.rooms.find(item => item.id === progress.roomId);
      return point(room ? `[data-practice-unit="${attribute(room.id)}"]` : '.cf-cell-split button', `請點回「${room?.label ?? '剛才的分間'}」再記錄。`);
    }
    return point('.cf-record-action button');
  }
  if (key === 'findTask') {
    if (!r.task) return point('', '目前沒有待跟進事項，可以繼續。');
    if (facts.selectedBuildingId && progress.taskOpened) return point(back, '已找回跟進。核對行動、負責人和限期，再點大廈名稱旁的返回箭嘴。');
    if (facts.selectedBuildingId) return overview();
    if (!list) return point(mobile ? drawer : '.finder-bar', '展開大廈清單，找回跟進任務。');
    if (progress.taskOpened) {
      if (facts.query) return point('.search-clear', '已找到任務。點搜尋欄的「×」清空關鍵字。');
      return point('.workspace-tabs button:first-child', '點「大廈」返回完整清單。');
    }
    if (facts.filter !== 'FOLLOWUP') return point('.workspace-tabs button:nth-child(2)');
    if (r.taskFoundNow) return point(`[data-task="${attribute(r.task.observationId)}"]`, '點這項跟進，回到探訪位置。核對行動、負責人和限期。');
    return point('.building-search', `${r.task.practice ? '試找回剛才的行動' : '可用現有示範任務練習'}。在搜尋欄輸入「${r.task.action.slice(0, 14)}」。`);
  }
  if (key === 'settings') return has('.account-menu[open]') ? point('.account-menu .open-settings', '點「設定」，查看定位與管理員試用說明。') : point('.account-menu summary');
  return point('');
}

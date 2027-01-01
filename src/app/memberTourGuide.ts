/*
 * 員工試用的引導練習：步驟清單與「真人操作」的完成條件。
 *
 * 導覽不再自己擺畫面，也不替同事按任何按鈕。每一步只有兩件事：
 *  1. 這個功能是甚麼（feature）；
 *  2. 同事現在要自己做的動作（instruction，桌面與手機分開寫）。
 *
 * 完成條件全部由真實畫面與真實操作推出來：
 *  - 對話框開關、欄位選擇、結構編輯等直接看 DOM；
 *  - 新增大廈、新增樓層、分間、儲存、匯出、載入示範這些動作，由 App 在真的成功後記一個旗標。
 * 導覽不會自動捲動、不會自動聚焦、不會自動前進；只有「下一步」步驟要同事自己按。
 */
import type { GuideFlags } from './memberTourFlags';

/** 卡片要停靠的位置。除了 'app' 掛在工作台底部，其餘都掛進對應的 [data-practice] 槽。 */
export type TourSlot = 'app' | 'workbook' | 'paper' | 'add' | 'structure' | 'split' | 'record' | 'settings';

export interface GuideSignals extends GuideFlags {
  workbookOpen: boolean;
  paperOpen: boolean;
  addOpen: boolean;
  searchResults: boolean;
  placePicked: boolean;
  structureOpen: boolean;
  splitOpen: boolean;
  editorOpen: boolean;
  coverageChosen: boolean;
  assessmentChosen: boolean;
  sourceChosen: boolean;
  followUpFilled: boolean;
  followUpFilter: boolean;
  settingsOpen: boolean;
}

export interface GuideStep {
  id: string;
  slot: TourSlot;
  kind: 'info' | 'action';
  /** 這個功能是甚麼。 */
  feature: string;
  /** 桌面操作指示。 */
  instruction: string;
  /** 手機操作指示；沒有寫就沿用桌面版。 */
  instructionMobile?: string;
  /** 這一步要同事自己按一個導覽按鈕（不是自動完成）。 */
  nextLabel?: string;
  done(signals: GuideSignals): boolean;
}

export const GUIDE_STEPS: readonly GuideStep[] = [
  {
    id: 'open-workbook',
    slot: 'app',
    kind: 'info',
    feature: '「紙本與 Excel」是紙本與匯入的入口：外出前列印紙本，回來把 Excel 匯入，也可以下載空白範本。',
    instruction: '左邊的清單已展開；直接按最下方的「紙本與 Excel」。',
    instructionMobile: '點下方「搜尋／大廈清單」面板（或向上滑動），拉到最底按「紙本與 Excel」。',
    done: signals => signals.workbookOpen,
  },
  {
    id: 'print-paper',
    slot: 'workbook',
    kind: 'info',
    feature: '「列印大廈紙本」會為每幢大廈列印一張通用外展記錄表，保留紙本編號與行號，方便回中心逐行回錄。',
    instruction: '按「列印大廈紙本」預覽通用模板。',
    done: signals => signals.paperOpen,
  },
  {
    id: 'paper-template',
    slot: 'paper',
    kind: 'info',
    feature: '這是通用紙本錄入模板：一幢大廈一張表。最重要是保留紙本編號與行號，回中心後把每一行原話抄回 Excel。',
    instruction: '看完後按右上角「×」關閉紙本預覽，回到 Excel 工作台。',
    done: signals => !signals.paperOpen && signals.workbookOpen,
  },
  {
    id: 'export-excel',
    slot: 'workbook',
    kind: 'action',
    feature: '「匯出目前 Excel」會把工作區內所有大廈、單位與記錄匯出成一份 Excel，可用作備份或交給同事。',
    instruction: '按「匯出目前 Excel」。',
    done: signals => signals.exported,
  },
  {
    id: 'load-demo',
    slot: 'workbook',
    kind: 'info',
    feature: '中間的「拖放 Excel 檔案到這裡」是批量錄入入口：建議把剛剛下載的 Excel 拖進來，也可以由 CareFlow 協助轉成通用格式再匯入。',
    instruction: '按「重新載入示範資料」載入示範記錄；也可以把剛剛下載的 Excel 拖進「拖放 Excel 檔案到這裡」。',
    instructionMobile: '按「重新載入示範資料」載入示範記錄；也可點中間的匯入區，選擇剛剛下載的 Excel（或由電腦拖入）。',
    done: signals => signals.demoLoaded,
  },
  {
    id: 'close-workbook',
    slot: 'workbook',
    kind: 'action',
    feature: '示範記錄已載入，地圖與清單會顯示顏色、到訪記錄和待跟進事項。',
    instruction: '按右上角「×」返回主界面。',
    done: signals => !signals.workbookOpen && signals.demoLoaded,
  },
  {
    id: 'add-building',
    slot: 'app',
    kind: 'info',
    feature: '地圖上的「＋」用來新增街區未有的大廈：先搜尋，確認名稱與地址，再把大廈加到地圖。',
    instruction: '按地圖右側的「＋」新增大廈。',
    instructionMobile: '按地圖上的「＋」新增大廈。',
    done: signals => signals.addOpen,
  },
  {
    id: 'search-building',
    slot: 'add',
    kind: 'action',
    feature: '新增大廈面板可以搜尋虛構地點；選中結果會自動填入名稱與地址。面積與地圖形狀收在下方，需要時才展開。',
    instruction: '在搜尋框輸入「硯星樓」，再按「搜尋」。',
    instructionMobile: '在搜尋框輸入「硯星樓」，再按「搜尋」。',
    done: signals => signals.searchResults,
  },
  {
    id: 'pick-building',
    slot: 'add',
    kind: 'action',
    feature: '搜尋結果會列出可用的虛構地點；選中一個，再確認新增。',
    instruction: '點選「硯星樓」的搜尋結果，再按「新增大廈」。',
    done: signals => signals.buildingAdded,
  },
  {
    id: 'edit-structure',
    slot: 'app',
    kind: 'info',
    feature: '新增大廈只有外殼；樓層、單位與劏房都在「編輯結構」新增。員工可以加結構，但不能刪除樓層、單位或劏房。',
    instruction: '在大廈資料面板按「編輯結構」。',
    instructionMobile: '在下方大廈資料面板按「編輯結構」；面板會自動展開。',
    done: signals => signals.structureOpen,
  },
  {
    id: 'add-floor',
    slot: 'structure',
    kind: 'action',
    feature: '樓層與單位是記錄的位置。預設新增 1 層、每層 4 個單位，可以按實際情況修改。',
    instruction: '在底部「新增樓層」列填好樓層名與單位數，按「新增樓層」。',
    done: signals => signals.floorAdded,
  },
  {
    id: 'split-unit',
    slot: 'structure',
    kind: 'info',
    feature: '「分間」把一個單位分成多間劏房；原單位保留，每間劏房之後可以各自記錄。',
    instruction: '點選一個單位格（例如 A室），會打開「新增劏房」面板。',
    done: signals => signals.splitOpen,
  },
  {
    id: 'do-split',
    slot: 'split',
    kind: 'action',
    feature: '分間數量預設 2 間，可以自行修改；員工只能增加劏房，不能合併減少。完成後，橙色框會移到面板右上角的「×」。',
    instruction: '確認劏房間數，按「建立」或「更新」；完成後橙色框會移到右上角的「×」，按「×」收起面板。',
    done: signals => signals.splitDone && !signals.splitOpen,
  },
  {
    id: 'pick-room',
    slot: 'structure',
    kind: 'info',
    feature: '記錄前要先離開編輯模式，並選中一間劏房或單位。',
    instruction: '按「完成」離開編輯結構，再點選剛分出的劏房（例如 A1室）。',
    done: signals => !signals.structureOpen && signals.selectedRoom,
  },
  {
    id: 'open-record',
    slot: 'app',
    kind: 'info',
    feature: '「記錄今次結果」會為選中的劏房新增一筆到訪記錄，之前的觀察仍會保留在時間線。',
    instruction: '按「記錄今次結果」。',
    instructionMobile: '在下方選中劏房後，按「記錄今次結果」。',
    done: signals => signals.editorOpen,
  },
  {
    id: 'coverage',
    slot: 'record',
    kind: 'action',
    feature: '覆蓋狀態記錄這次到訪的結果：未到訪、未能完成探訪，或已完成探訪。',
    instruction: '在「覆蓋狀態」選一項。',
    done: signals => signals.coverageChosen,
  },
  {
    id: 'assessment',
    slot: 'record',
    kind: 'action',
    feature: '住房判斷記你在現場觀察到甚麼；不確定就選「未確定」，不要猜。',
    instruction: '在「住房判斷」選一項。',
    done: signals => signals.assessmentChosen,
  },
  {
    id: 'source',
    slot: 'record',
    kind: 'action',
    feature: '資料來源分開記「現場觀察」與「街坊所述」，兩者不會混在一起。',
    instruction: '在「資料來源」選一項。',
    done: signals => signals.sourceChosen,
  },
  {
    id: 'date-time',
    slot: 'record',
    kind: 'info',
    feature: '發生日期預設今天；有實際時間可填「發生時間」，只知日期就留空。「更多」與「更多跟進資料」可以略過。',
    instruction: '檢查發生日期、需要時填時間，然後按「下一步」。',
    nextLabel: '下一步',
    done: () => false,
  },
  {
    id: 'followup',
    slot: 'record',
    kind: 'action',
    feature: '「跟進（可選）」的「跟進行動」會變成待跟進事項；不填也可以直接儲存。',
    instruction: '在「跟進行動」填一句之後要做的事；不想跟進就按「儲存記錄」直接完成。',
    done: signals => signals.followUpFilled || signals.saved,
  },
  {
    id: 'save-record',
    slot: 'record',
    kind: 'action',
    feature: '儲存後這筆記錄會立即生效，並顯示在單位的時間線。',
    instruction: '按表單底部的「儲存記錄」。',
    done: signals => signals.saved,
  },
  {
    id: 'view-followup',
    slot: 'app',
    kind: 'info',
    feature: '剛填的「跟進行動」會出現在「待跟進」列表，方便下次上門前先看。',
    instruction: '按大廈資料面板的「返回地圖」，打開左上角「西營盤」大廈清單，再按「待跟進」。',
    instructionMobile: '按大廈資料面板左上角的返回箭頭，回到「西營盤」清單，再按「待跟進」。',
    done: signals => signals.saved && signals.followUpFilter,
  },
  {
    id: 'open-settings',
    slot: 'app',
    kind: 'info',
    feature: '右上角帳號選單可以進入「設定」；員工試用可在這裡重看導覽或結束試用。',
    instruction: '打開右上角帳號選單，按「設定」。',
    done: signals => signals.settingsOpen,
  },
  {
    id: 'settings-info',
    slot: 'settings',
    kind: 'info',
    feature: '更多功能可以與 CareFlow 項目組聯絡開啟：跨裝置同步、AI 協助、照片回錄。定位預設關閉，機構可自行決定是否開啟。',
    instruction: '看完後按「返回工作台」結束導覽；也可以按「重看導覽」再試一次。',
    done: signals => !signals.settingsOpen,
  },
  {
    id: 'done',
    slot: 'app',
    kind: 'info',
    feature: '導覽完成！你已體驗紙本／Excel、新增結構、記錄與跟進。',
    instruction: '試用結束，可以自由探索示範街區；重新整理或結束試用後資料會重置。',
    nextLabel: '知道了',
    done: () => false,
  },
];


/** 每一步要在畫面上框出的控件；陣列中第一個看得見、可按的會亮起。 */
export type GuideTarget = string | readonly string[] | ((signals: GuideSignals, phone: boolean) => string | readonly string[] | null);

export const GUIDE_TARGETS: Record<string, GuideTarget> = {
  'open-workbook': ['[data-guide="open-workbook"]', '.finder-bar', '.cf-mobile-sheet__handle'],
  'print-paper': '[data-guide="print-paper"]',
  'paper-template': '[data-guide="close-paper"]',
  'export-excel': '[data-guide="export-excel"]',
  'load-demo': ['[data-guide="load-demo"]', '.cf-dropzone'],
  'close-workbook': '[data-guide="close-workbook"]',
  'add-building': ['[data-guide="map-add"]'],
  'search-building': ['[data-guide="search-building"]', '.add-building__search-row', '.add-building__search input'],
  'pick-building': signals => (signals.placePicked
    ? ['[data-guide="add-building-submit"]', 'ul.add-building__results li button']
    : ['ul.add-building__results li button', '[data-guide="search-building"]']),
  'edit-structure': ['[data-guide="edit-structure"]', '.cf-mobile-sheet__handle'],
  'add-floor': ['[data-guide="add-floor"]', '.cf-structure__row input', '.cf-mobile-sheet__handle'],
  'split-unit': ['.cf-structure .cf-cell:not(.is-room)', '.cf-matrix .cf-cell', '.cf-mobile-sheet__handle'],
  'do-split': signals => (signals.splitDone
    ? ['[data-guide="split-close"]', '[data-guide="split-submit"]']
    : ['[data-guide="split-submit"]', '.cf-room-split__form input']),
  'pick-room': signals => (signals.structureOpen
    ? ['[data-guide="edit-structure"]', '.cf-mobile-sheet__handle']
    : ['.cf-structure .cf-cell.is-room', '.cf-matrix .cf-cell.is-room', '.cf-mobile-sheet__handle']),
  'open-record': ['[data-guide="record"]', '.cf-mobile-sheet__handle'],
  coverage: ['[data-choice="coverageStatus"] .cf-choice-row__items', '[data-choice="coverageStatus"] input[type="radio"]', '[data-choice="coverageStatus"]'],
  assessment: ['[data-choice="housingAssessment"] .cf-choice-row__items', '[data-choice="housingAssessment"] input[type="radio"]', '[data-choice="housingAssessment"]'],
  source: ['[data-choice="sourceType"] .cf-choice-row__items', '[data-choice="sourceType"] input[type="radio"]', '[data-choice="sourceType"]'],
  'date-time': ['input[name="occurredDate"]', 'input[name="occurredTime"]', '.cf-editor'],
  followup: ['input[name="followUpReason"]', 'textarea[name="followUpReason"]', 'input[name="followUpDueAt"]', '[data-guide="save-record"]'],
  'save-record': '[data-guide="save-record"]',
  'view-followup': ['[data-guide="back-to-map"]', '[data-guide="followup-tab"]', '.finder-bar', '.cf-mobile-sheet__handle'],
  'open-settings': ['[data-guide="settings-menu"]', 'details.account-menu > summary'],
  'settings-info': ['[data-guide="return-workbench"]'],
};

/** 卡片只看這些 DOM 與旗標；不寫任何資料，也不觸發任何操作。 */
export function readGuideSignals(flags: GuideFlags, root?: ParentNode): GuideSignals {
  const doc = root ?? (typeof document !== 'undefined' ? document : undefined);
  const q = <T extends Element>(selector: string): T | null => doc?.querySelector<T>(selector) ?? null;
  const followUp = q<HTMLInputElement>('input[name="followUpReason"]');
  return {
    ...flags,
    workbookOpen: Boolean(q('dialog.cf-dialog--import[open]')),
    paperOpen: Boolean(q('dialog.paper-shell[open]')),
    addOpen: Boolean(q('.fp-editor.add-building')),
    searchResults: Boolean(q('ul.add-building__results')),
    placePicked: Boolean(q('.add-building__grid')),
    structureOpen: Boolean(q('.cf-structure')),
    splitOpen: Boolean(q('.cf-room-split')),
    editorOpen: Boolean(q('[data-practice="record"]')),
    coverageChosen: Boolean(q('input[name="coverageStatus"]:checked')),
    assessmentChosen: Boolean(q('input[name="housingAssessment"]:checked')),
    sourceChosen: Boolean(q('input[name="sourceType"]:checked')),
    followUpFilled: Boolean(followUp?.value.trim()),
    followUpFilter: q('.workspace-tabs')?.getAttribute('data-filter') === 'FOLLOWUP',
    settingsOpen: Boolean(q('.account-page[aria-label="設定"]')),
  };
}

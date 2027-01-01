/*
 * 員工導覽（真人操作、做對自動前進）的文字與卡片。
 * 環境是 node（沒有 jsdom），所以卡片用 renderToStaticMarkup 檢查標記。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GuideCard } from './MemberTour';
import { GUIDE_FLAGS_INITIAL } from './memberTourFlags';
import { GUIDE_STEPS, readGuideSignals, type GuideSignals } from './memberTourGuide';

const signals: GuideSignals = {
  ...GUIDE_FLAGS_INITIAL,
  workbookOpen: false,
  paperOpen: false,
  addOpen: false,
  searchResults: false,
  placePicked: false,
  structureOpen: false,
  splitOpen: false,
  editorOpen: false,
  coverageChosen: false,
  assessmentChosen: false,
  sourceChosen: false,
  followUpFilled: false,
  followUpFilter: false,
  settingsOpen: false,
};

describe('引導步驟', () => {
  it('涵蓋紙本／Excel、新增大廈、結構、記錄、跟進、設定與結束', () => {
    expect(GUIDE_STEPS.map(step => step.id)).toEqual([
      'open-workbook', 'print-paper', 'paper-template', 'export-excel', 'load-demo', 'close-workbook',
      'add-building', 'search-building', 'pick-building', 'edit-structure', 'add-floor', 'split-unit',
      'do-split', 'pick-room', 'open-record', 'coverage', 'assessment', 'source', 'date-time', 'followup',
      'save-record', 'view-followup', 'open-settings', 'settings-info', 'done',
    ]);
  });

  it('每一步都有明確的功能介紹與操作指示，兩者都有內容', () => {
    for (const step of GUIDE_STEPS) {
      expect(step.feature.trim().length, `${step.id} feature`).toBeGreaterThan(0);
      expect(step.instruction.trim().length, `${step.id} instruction`).toBeGreaterThan(0);
    }
  });

  it('新增大廈與記錄相關步驟有桌面及手機兩種指示', () => {
    for (const id of ['open-workbook', 'add-building', 'edit-structure', 'open-record', 'view-followup']) {
      const step = GUIDE_STEPS.find(item => item.id === id);
      expect(step?.instructionMobile, id).toBeTruthy();
      expect(step?.instructionMobile).not.toBe(step?.instruction);
    }
  });

  it('需要同事自己確認的步驟才會有按鈕，其餘靠真實操作自動前進', () => {
    expect(GUIDE_STEPS.filter(step => step.nextLabel).map(step => step.id)).toEqual(['date-time', 'done']);
    const save = GUIDE_STEPS.find(step => step.id === 'save-record');
    expect(save?.done({ ...signals, saved: false })).toBe(false);
    expect(save?.done({ ...signals, saved: true })).toBe(true);
  });
});

describe('導覽卡片', () => {
  const render = (index: number, phone = false, overrides: Partial<GuideSignals> = {}) => renderToStaticMarkup(
    <GuideCard
      step={GUIDE_STEPS[index]}
      index={index}
      total={GUIDE_STEPS.length}
      phone={phone}
      signals={{ ...signals, ...overrides }}
      onNext={() => undefined}
      onExit={() => undefined}
    />,
  );

  it('顯示功能介紹、操作指示與進度，不顯示自動前進按鈕', () => {
    const html = render(0);
    expect(html).toContain('試用引導');
    expect(html).toContain(`第 1 / ${GUIDE_STEPS.length} 步`);
    expect(html).toContain('現在請你：');
    expect(html).toContain('紙本與 Excel');
    expect(html).toContain('完成上面的操作後，會自動到下一步。');
    expect(html).not.toContain('member-tour__continue');
  });

  it('手機使用手機版操作指示', () => {
    const step = GUIDE_STEPS.find(item => item.id === 'open-workbook')!;
    const phone = renderToStaticMarkup(
      <GuideCard step={step} index={0} total={GUIDE_STEPS.length} phone signals={signals} onNext={() => undefined} onExit={() => undefined} />,
    );
    const text = phone.replace(/<[^>]+>/g, '');
    expect(text).toContain(step.instructionMobile!);
    expect(text).not.toContain(step.instruction);
    expect(phone).toContain('<strong>「搜尋／大廈清單」</strong>');
  });

  it('需要確認閱讀的步驟才有「下一步／知道了」', () => {
    const date = GUIDE_STEPS.findIndex(step => step.id === 'date-time');
    expect(render(date)).toContain('member-tour__continue');
    expect(render(date)).toContain('下一步');
    expect(render(GUIDE_STEPS.length - 1)).toContain('知道了');
  });

  it('對話框被關掉時，卡片說明怎樣重新打開', () => {
    const at = GUIDE_STEPS.findIndex(step => step.id === 'print-paper');
    expect(render(at, false, { workbookOpen: true })).not.toContain('member-tour__recovery');
    expect(render(at, false, { workbookOpen: false })).toContain('Excel 工作台已關閉');
  });
});

describe('真實畫面的完成信號', () => {
  it('只讀 DOM 與旗標，不改任何資料', () => {
    const flags = { ...GUIDE_FLAGS_INITIAL, saved: true, buildingAdded: true };
    const checked: string[] = [];
    const root = {
      querySelector: (selector: string) => {
        checked.push(selector);
        if (selector === 'input[name="followUpReason"]') return { value: '再訪派單張' };
        if (selector === '[data-practice="record"]') return {};
        if (selector === 'input[name="coverageStatus"]:checked') return {};
        return null;
      },
    } as unknown as ParentNode;
    const result = readGuideSignals(flags, root);
    expect(result.saved).toBe(true);
    expect(result.buildingAdded).toBe(true);
    expect(result.editorOpen).toBe(true);
    expect(result.coverageChosen).toBe(true);
    expect(result.assessmentChosen).toBe(false);
    expect(result.followUpFilled).toBe(true);
    expect(result.workbookOpen).toBe(false);
    expect(checked).toContain('dialog.cf-dialog--import[open]');
  });
});

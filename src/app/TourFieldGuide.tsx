import { useLayoutEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';

const workbook = [
  ['列印大廈紙本', '.excel-steps button', '外出前可為每幢大廈列印一張表。保留紙本編號和行號，方便回中心對照。今次毋須列印。'],
  ['匯出目前 Excel', '.excel-steps section:nth-child(2) button', '下載現有工作簿，留意原有編號。下載檔會留在裝置，練習時可略過。'],
  ['選擇檔案', '.cf-dropzone', '平日可選擇填好的 .xlsx，先檢查再合併。試用請勿上載真實資料。'],
  ['試看示範表', '.excel-district-demo button', '請按「重新載入示範資料」。先看預覽，這一步不會直接改動記錄。'],
];
const review = [
  ['核對資料', '.cf-review__summary', '先看檔名和檢查結果。新增項目將加入街區，重複內容會略過，有衝突的項目需先修正。'],
  ['更換或合併', '.cf-review .cf-dialog__footer', '選錯檔案可按「換一個檔案」。按「確認合併資料」才會套用變更。練習只需看預覽。'],
  ['返回地圖', '.cf-dialog__header button', '按右上角的關閉按鈕，保留原有示範資料。接着試建一幢大廈。'],
];
const record = [
  ['覆蓋狀態', '[name=coverageStatus]', '先核對樓名和分間，再選今次的接觸結果。這會影響單位顏色與進度。'],
  ['住房判斷', '[name=housingAssessment]', '說明現場的住房情況。留意系統帶入的判斷，沒有新資料時不要猜測。'],
  ['資料來源', '[name=sourceType]', '這個判斷從何而來？選擇最貼近今次情況的一項，分清親眼觀察和轉述。'],
  ['發生日期', '[name=occurredDate]', '填實際探訪日期。預設是今天，補錄舊資料時記得更改。'],
  ['發生時間', '[name=occurredTime]', '確定時間才填。若只知道大概時段，可以留空，在記錄內容補充。'],
  ['記錄內容', '[name=note]', '試寫「已留低單張」。記下見聞和原話，推測分開寫。請用虛構資料。'],
  ['依據', '[name=evidence]', '「更多」可補充支持判斷的具體線索，方便下一位同事理解。沒有就留空。'],
  ['跟進行動', '[name=followUpReason]', '需要再訪才開任務。試填「再訪派單張」，儲存後就能用這句話找回分間。'],
  ['限期', '[name=followUpDueAt]', '已約定日期才填。尚未確認時留空，稍後在「時間原話」保留對方的說法。'],
  ['跟進類別', '[name=category]', '「更多跟進資料」可標記支援類別，方便分工。未能判斷可留作「未分類」。'],
  ['負責人', '[name=assignee]', '填接手同事，例如「示範員工 A」。只作本頁練習，不會通知任何人。'],
  ['時間原話／待確認', '[name=timingNote]', '例如「下星期午後方便」。保留原話，日子未定就不用填限期。'],
  ['儲存記錄', '.cf-dialog__footer .cf-button--primary', '核對分間及跟進行動後按「儲存記錄」。只在這一頁生效，下一步會找回剛建立的任務。'],
];
const sections = { workbook, review, record };

/** Render inside the real dialog or sheet. A modal makes controls outside it inert. */
export function TourFieldGuide({ kind, onHide, index, setIndex }: {
  kind: keyof typeof sections; onHide: () => void; index: number; setIndex: (index: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const steps = sections[kind];
  const [title, selector, text] = steps[Math.min(index, steps.length - 1)];

  useLayoutEffect(() => {
    const container = host.current?.closest('.cf-import, .cf-editor');
    const control = container?.querySelector<HTMLElement>(selector);
    if (!container || !control) return;
    const extra = control.closest('details');
    if (extra) extra.open = true;
    const target = control.closest<HTMLElement>('.cf-choice-row') ?? control.closest('label') ?? control;
    target.classList.add('practice-focus');
    const scroller = container.closest<HTMLElement>('.cf-editor--sheet, dialog');
    // The soft keyboard may resize the sheet after the input takes focus.
    // Measure the actual scroll pane and keep its active field between the
    // sticky instructions and the save buttons. Never fight manual scrolling.
    const reveal = () => {
      const slot = host.current?.parentElement;
      if (!scroller || !slot) return;
      const box = target.getBoundingClientRect();
      const footer = container.querySelector<HTMLElement>('.cf-dialog__footer');
      const bottom = footer && getComputedStyle(footer).position === 'sticky' && !footer.contains(target) ? footer.offsetHeight : 0;
      const inset = getComputedStyle(slot).position === 'sticky' ? slot.offsetHeight + 12 : 8;
      const top = scroller.getBoundingClientRect().top + inset;
      const room = scroller.clientHeight - inset - bottom - 8;
      if (box.top < top || box.bottom > top + room) {
        scroller.scrollTop += box.top - top - Math.max(0, (room - box.height) / 2);
      }
    };
    const resize = new ResizeObserver(reveal);
    if (scroller) resize.observe(scroller);
    const frame = requestAnimationFrame(reveal);
    // Selecting a radio is itself the next action. Text fields never advance
    // mid-keystroke, and a prefilled answer can be kept with the next button.
    const choose = (e: Event) => {
      if (e.target instanceof HTMLInputElement && e.target.type === 'radio' && e.target.matches(selector)) {
        setIndex(Math.min(index + 1, steps.length - 1));
      }
    };
    container.addEventListener('change', choose);
    // A failed save takes the guide back to the missing field, too.
    const invalid = new MutationObserver(() => {
      const name = container.getAttribute('data-invalid');
      const next = steps.findIndex(([, field]) => field === '[name=' + name + ']');
      if (next >= 0) setIndex(next);
    });
    invalid.observe(container, { attributes: true, attributeFilter: ['data-invalid'] });
    return () => {
      invalid.disconnect(); resize.disconnect();
      cancelAnimationFrame(frame);
      target.classList.remove('practice-focus');
      container.removeEventListener('change', choose);
    };
  }, [selector, index, steps, setIndex]);

  return <div ref={host} className="field-guide" aria-label="操作提示">
    <div><strong>{title}</strong><span>{index + 1} / {steps.length}</span>
      <button type="button" aria-label="上一項提示" disabled={!index} onClick={() => setIndex(index - 1)}><ChevronLeft size={16} /></button>
      <button type="button" aria-label="下一項提示" disabled={index === steps.length - 1} onClick={() => setIndex(index + 1)}>下一項<ChevronRight size={15} /></button>
      <button type="button" aria-label="收起提示" onClick={onHide}><X size={16} /></button>
    </div>
    <p aria-live="polite">{text}</p>
  </div>;
}

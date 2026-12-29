import { useLayoutEffect, useRef } from 'react';
import { ArrowLeft, ArrowRight, Check, Map, Search, ChartNoAxesColumn, Grid2x2, ClipboardPenLine, RotateCcw, Compass } from 'lucide-react';
import './memberTour.css';

const steps = [
  { icon: Map, target: '', title: '一起走訪西營盤', text: '拖動地圖，放大後點選大廈。這裏的記錄全屬虛構，試填內容會在重新整理或結束試用後清除。' },
  { icon: Search, target: '.building-search', title: '找出要探訪的大廈', text: '在大廈清單輸入樓名或地址，再點選搜尋結果。接下來，我們以「裕安樓」為例。' },
  { icon: ChartNoAxesColumn, target: '.cf-plate__figures', title: '先看探訪進度', text: '從左到右查看已完成的單位數、待跟進和未能完成的數目，再決定今次要走訪哪一層。' },
  { icon: Grid2x2, target: '.cf-matrix', title: '按樓層選擇單位', text: '每一行是一個樓層。顏色代表上次探訪的結果，點選單位格就能查看過往記錄。' },
  { icon: ClipboardPenLine, target: '.cf-record-action button', title: '記下今次結果', text: '點「記錄今次結果」，選擇覆蓋狀態、住房判斷和資料來源。需要再訪時，填寫跟進行動後儲存。' },
  { icon: RotateCcw, target: '.workspace-tabs button:nth-child(2)', title: '安排下次跟進', text: '點「待跟進」只看仍有跟進事項的大廈，選一幢查看行動詳情。點「大廈」可返回完整清單。' },
  { icon: Compass, target: '.account-menu summary', title: '換你試試看', text: '從帳號選單可以重看導覽或結束試用。若想試用管理員功能，請與 CareFlow 項目組聯絡。' },
];

interface TourProps { step: number; floating: boolean; navigate: (step?: number) => void }

/** A modal keeps the highlighted workspace visible but prevents accidental edits. */
export function MemberTour({ step, floating, navigate }: TourProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  const { title, text, icon: Icon, target } = steps[step];
  const last = step === steps.length - 1;

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('.member-tour__next')?.focus({ preventScroll: true });
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    const root = dialog.current!;
    const spot = highlight.current!;
    const field = target ? document.querySelector<HTMLElement>(target) : null;
    const content = field?.closest(floating ? '.cf-building-content' : '.cf-mobile-sheet__pane');
    if (field && content) {
      content.scrollTop = step === 3
        ? content.scrollTop + field.getBoundingClientRect().top - content.getBoundingClientRect().top - 12
        : 0;
    }
    function position() {
      const { clientWidth: w, clientHeight: h } = root;
      const rect = field?.getBoundingClientRect();
      const size = Math.min(320, w * .76, h * .35);
      const box = rect?.width && rect.height ? rect : new DOMRect((w - size) / 2, h * .24, size, size * .78);
      const x = Math.max(6, box.left - 6);
      const y = Math.max(6, box.top - 6);
      const bottom = Math.min(h - 6, box.bottom + 6, content?.getBoundingClientRect().bottom ?? h, step === 3 ? y + 164 : h);
      Object.assign(spot.style, { left: x + 'px', top: y + 'px', width: Math.min(w - 6 - x, box.width + 12) + 'px', height: Math.max(0, bottom - y) + 'px' });
      // Use the opposite side on widescreens. On phones keep controls near the
      // edge furthest from the moving sheet, including after an orientation change.
      root.dataset.edge = floating && target ? (box.left < w / 2 ? 'right' : 'left')
        : y > h - bottom ? 'top' : 'bottom';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(root);
    if (field) observer.observe(field);
    // CSS transforms during the sheet's opening do not trigger ResizeObserver.
    const end = performance.now() + 600;
    let frame = 0;
    function follow() {
      position();
      if (performance.now() < end) frame = requestAnimationFrame(follow);
    }
    frame = requestAnimationFrame(follow);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [target, step, floating]);

  return <dialog className="member-tour" ref={dialog} aria-labelledby="tour-heading"
    onCancel={event => { event.preventDefault(); navigate(); }}>
    <div ref={highlight} className="member-tour__spot" aria-hidden="true" />
    <section className="member-tour__card">
      <div className="member-tour__head"><Icon size={19} aria-hidden="true" />員工導覽 {step + 1} / {steps.length}
        <button onClick={() => navigate()}>跳過導覽</button>
      </div>
      <div className="member-tour__progress" aria-hidden="true">
        {steps.map(({ title }, i) => <i key={title} data-complete={i <= step} />)}
      </div>
      <div aria-live="polite" aria-atomic="true"><h2 id="tour-heading">{title}</h2><p>{text}</p></div>
      <footer>
        {step > 0 && <button onClick={() => navigate(step - 1)}><ArrowLeft size={16} />上一步</button>}
        <button className="member-tour__next" onClick={() => navigate(last ? undefined : step + 1)}>
          {last ? <>開始試用<Check size={17} /></> : <>下一步<ArrowRight size={17} /></>}
        </button>
      </footer>
    </section>
  </dialog>;
}

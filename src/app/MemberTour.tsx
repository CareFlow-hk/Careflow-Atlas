/*
 * 員工導覽的卡片：真人操作，做對了就自動到下一步。
 *
 *  - 每一步都講清楚「這個功能是甚麼」和「同事現在要自己做的動作」；
 *  - 桌面與手機各有操作指示，卡片會依螢幕寬度選用；
 *  - 卡片只觀察畫面（DOM）與 App 記下的成功旗標，不會替同事按任何真實控件，
 *    不自動聚焦、不自動送出行動（只有手機第 14 步會把小房移到看得見的位置）；
 *  - 卡片會在目前這一步要按的控件外加一個醒目的外框；
 *  - 只有需要同事確認閱讀的步驟（下一步／知道了）才有按鈕；
 *  - 同事退出導覽後，畫面仍保留工作，並顯示「返回導覽」按鈕，可以接回剛才那一步。
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';
import { GUIDE_STEPS, GUIDE_TARGETS, readGuideSignals, type GuideSignals, type GuideStep, type TourSlot } from './memberTourGuide';
import type { GuideFlags } from './memberTourFlags';
import { resolveGuideTarget } from './memberTourDock';
import { clearTourProgress, readTourProgress, writeTourProgress } from './memberTourProgress';
import './memberTour.css';

export interface MemberTourProps {
  /** TrialGate 給的導覽信號：新掃碼＝1，同網絡刷新＝0，網絡變化時＋1。 */
  guide: number;
  /** 同事按「重看導覽」的次數。 */
  replaySeq?: number;
  /** App 在真人操作成功後記下的旗標。 */
  flags: GuideFlags;
  /** 導覽是否在畫面上（退出時為 false，但試用旗標會保留，讓同事可以返回）。 */
  onActiveChange?: (active: boolean) => void;
  /** 目前停在哪一步（退出時為 null）；給工作台配合步數收起遮擋的圖層。 */
  onStepChange?: (stepId: string | null) => void;
}

export interface GuideCardProps {
  step: GuideStep;
  index: number;
  total: number;
  phone: boolean;
  signals: GuideSignals;
  onNext: () => void;
  onExit: () => void;
}

function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(() => (
    typeof window === 'undefined' ? false : !window.matchMedia('(min-width: 761px)').matches
  ));
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const query = window.matchMedia('(min-width: 761px)');
    const change = () => setPhone(!query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
}

/** 容器被同事關掉時，告訴他怎樣回到這一步；正常操作不會看到。 */
function recoveryMessage(slot: TourSlot, signals: GuideSignals): string {
  switch (slot) {
    case 'workbook':
      return signals.workbookOpen ? '' : 'Excel 工作台已關閉。請按「紙本與 Excel」重新打開。';
    case 'paper':
      if (signals.paperOpen) return '';
      return signals.workbookOpen
        ? '紙本預覽已關閉。請按「列印大廈紙本」重新打開。'
        : 'Excel 工作台已關閉。請先按「紙本與 Excel」重新打開，再按「列印大廈紙本」。';
    case 'add':
      return signals.addOpen ? '' : '新增大廈面板已關閉。請按地圖上的「＋」重新打開。';
    case 'structure':
      return signals.structureOpen ? '' : '編輯結構已收起。請按「編輯結構」重新進入。';
    case 'split':
      return signals.splitOpen ? '' : '分間面板已收起。請點選單位打開「新增劏房」面板。';
    case 'record':
      return signals.editorOpen ? '' : '記錄表單已關閉。請按「記錄今次結果」重新打開。';
    case 'settings':
      return signals.settingsOpen ? '' : '設定頁已關閉。請從右上角帳號選單再按「設定」。';
    default:
      return '';
  }
}

function signalKey(signals: GuideSignals): string {
  return Object.keys(signals).map(key => `${key}:${signals[key as keyof GuideSignals]}`).join('|');
}

function isHitVisible(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  if (rect.bottom <= 0 || rect.top >= viewportHeight || rect.right <= 0 || rect.left >= viewportWidth) return false;
  const x = Math.min(viewportWidth - 2, Math.max(2, rect.left + rect.width / 2));
  const y = Math.min(viewportHeight - 2, Math.max(2, rect.top + rect.height / 2));
  const hit = document.elementFromPoint(x, y);
  return Boolean(hit && (hit === element || element.contains(hit)));
}

/** 找出這一步要看、要按的那個控件：只用可見、可按的第一個候選。 */
function findGuideTarget(step: GuideStep, signals: GuideSignals, phone: boolean): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const target = GUIDE_TARGETS[step.id];
  if (!target) return null;
  const selectors = typeof target === 'function' ? target(signals, phone) : target;
  if (!selectors) return null;
  for (const selector of typeof selectors === 'string' ? [selectors] : selectors) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (isHitVisible(element)) return element;
    }
  }
  return null;
}

/** 把文字中「…」的控件／欄位名稱加粗，讓同事一眼看到這一步要按甚麼。 */
function renderEmphasis(text: string): ReactNode[] {
  return text.split(/(「[^」]+」)/g).map((part, index) => (
    part.startsWith('「') && part.endsWith('」')
      ? <strong key={index}>{part}</strong>
      : <span key={index}>{part}</span>
  ));
}

interface FocusBox {
  host: HTMLElement;
  mode: 'absolute' | 'fixed';
  left: number;
  top: number;
  width: number;
  height: number;
}

function sameFocusBox(a: FocusBox | null, b: FocusBox | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.host === b.host && a.mode === b.mode
    && Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5
    && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

/** 外框畫在獨立圖層上，不會被對話框、清單或地圖工具的 overflow 剪掉；
    每次重算位置並貼近容器邊界，遇到窄螢幕或貼邊控件時向內收，仍然看得見。 */
/** 找出和控件一起捲動的容器；外框畫在這個容器裡，捲動或鍵盤推高畫面時仍然貼住輸入框。 */
function focusHostFor(target: HTMLElement): HTMLElement | null {
  const dialog = target.closest<HTMLElement>('dialog[open]');
  if (dialog) return dialog;
  // 先找最近一個會裁剪內容的祖先；外框要掛在它外面，才不會被窄小容器
  // （例如只裝兩間劏房的 cf-cell-split 或可捲動的搜尋結果清單）裁掉。
  let node = target.parentElement;
  let clipper: HTMLElement | null = null;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      clipper = node;
      break;
    }
    node = node.parentElement;
  }
  if (!clipper) {
    let positioned = target.parentElement;
    while (positioned && positioned !== document.body && positioned !== document.documentElement) {
      if (getComputedStyle(positioned).position !== 'static') return positioned;
      positioned = positioned.parentElement;
    }
    return null;
  }
  let above = clipper.parentElement;
  while (above && above !== document.body && above !== document.documentElement) {
    const style = getComputedStyle(above);
    const positioned = style.position !== 'static';
    const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible';
    if (positioned && !clips) return above;
    above = above.parentElement;
  }
  return clipper;
}

function computeFocusBox(target: HTMLElement): FocusBox | null {
  if (typeof window === 'undefined') return null;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const gap = 8;
  const margin = 5;
  const host = focusHostFor(target);
  if (host) {
    const hostRect = host.getBoundingClientRect();
    const style = getComputedStyle(host);
    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    const borderRight = parseFloat(style.borderRightWidth) || 0;
    const borderBottom = parseFloat(style.borderBottomWidth) || 0;
    const minX = hostRect.left + borderLeft + margin;
    const minY = hostRect.top + borderTop + margin;
    const maxX = hostRect.right - borderRight - margin;
    const maxY = hostRect.bottom - borderBottom - margin;
    if (maxX <= minX || maxY <= minY) return null;
    const scrollable = /(auto|scroll|overlay)/.test(style.overflowY)
      || /(auto|scroll|overlay)/.test(style.overflowX);
    let left = rect.left - gap;
    let top = rect.top - gap;
    let right = rect.right + gap;
    let bottom = rect.bottom + gap;
    const hostClips = style.overflowX !== 'visible' || style.overflowY !== 'visible';
    // 對話框與會裁剪的容器要內縮；可捲動的面板不內縮，讓外框和輸入框一起捲動。
    if (host.tagName === 'DIALOG' || (!scrollable && hostClips)) {
      left = Math.max(minX, left);
      top = Math.max(minY, top);
      right = Math.min(maxX, right);
      bottom = Math.min(maxY, bottom);
      if (right <= left || bottom <= top) return null;
    }
    return {
      host,
      mode: 'absolute',
      left: left - (hostRect.left + borderLeft) + host.scrollLeft,
      top: top - (hostRect.top + borderTop) + host.scrollTop,
      width: right - left,
      height: bottom - top,
    };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(margin, rect.left - gap);
  const top = Math.max(margin, rect.top - gap);
  const right = Math.min(vw - margin, rect.right + gap);
  const bottom = Math.min(vh - margin, rect.bottom + gap);
  if (right <= left || bottom <= top) return null;
  return { host: document.body, mode: 'fixed', left, top, width: right - left, height: bottom - top };
}

/** 退出後「返回導覽」的停靠位置：保留剛才那個區塊；找不到就退回對話框或工作台。 */
function resolveResumeTarget(slot: TourSlot): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const resolved = resolveGuideTarget(slot);
  if (resolved?.matches('dialog')) {
    const practice = resolved.querySelector<HTMLElement>('[data-practice]');
    if (practice?.isConnected) return practice;
  }
  return resolved;
}

export function GuideCard({ step, index, total, phone, signals, onNext, onExit }: GuideCardProps) {
  const instruction = phone && step.instructionMobile ? step.instructionMobile : step.instruction;
  // 「選劏房」要求離開編輯模式；不要再顯示「請按編輯結構重新進入」的提示。
  const recovery = step.id === 'pick-room' ? '' : recoveryMessage(step.slot, signals);
  const onNextClick = (event: MouseEvent<HTMLButtonElement>) => {
    // 連按只算一次：按鈕完成後就換步（或結束），第二下不會多走一步。
    if (event.detail > 1) return;
    onNext();
  };
  return (
    <section
      className={`member-tour is-guide ${phone ? 'is-phone' : 'is-desktop'}`}
      role="region"
      aria-label="員工導覽"
      data-screen={step.id}
      data-tour-index={index}
      data-tour-slot={step.slot}
    >
      <header className="member-tour__head">
        <span className="member-tour__tag is-info">
          <Info size={15} aria-hidden="true" />
          試用引導
        </span>
        <span className="member-tour__progress">第 {index + 1} / {total} 步</span>
      </header>
      <div className="member-tour__copy" aria-live="polite">
        {phone && <p className="member-tour__step-hint">請看畫面上被框出的位置。</p>}
        <p className="member-tour__feature">{renderEmphasis(step.feature)}</p>
        <p className="member-tour__next"><strong>現在請你：</strong>{renderEmphasis(instruction)}</p>
        {recovery && <p className="member-tour__recovery" role="status">{recovery}</p>}
      </div>
      <div className="member-tour__actions">
        {step.nextLabel ? (
          <button type="button" className="member-tour__continue" onClick={onNextClick}>
            {step.nextLabel}
          </button>
        ) : (
          <p className="member-tour__hint">完成上面的操作後，會自動到下一步。</p>
        )}
        <span className="member-tour__secondary">
          <button type="button" onClick={onExit}>退出導覽</button>
        </span>
      </div>
    </section>
  );
}

export function MemberTour({ guide, replaySeq = 0, flags, onActiveChange, onStepChange }: MemberTourProps) {
  const phone = usePhoneLayout();
  const [restored] = useState(() => (guide > 0 ? undefined : readTourProgress()));
  const [active, setActive] = useState(() => (guide > 0 ? true : restored?.active ?? false));
  const [exited, setExited] = useState(() => (guide > 0 ? false : restored?.exited ?? false));
  const [index, setIndex] = useState(() => (guide > 0 ? 0 : Math.min(Math.max(restored?.index ?? 0, 0), GUIDE_STEPS.length - 1)));
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [focusBox, setFocusBox] = useState<FocusBox | null>(null);
  const [signals, setSignals] = useState<GuideSignals>(() => readGuideSignals(flags));

  const flagsRef = useRef(flags);
  flagsRef.current = flags;
  const indexRef = useRef(index);
  indexRef.current = index;
  const activeRef = useRef(active);
  activeRef.current = active;
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const startedRef = useRef({ guide, replaySeq });
  const activeChangeRef = useRef(onActiveChange);
  activeChangeRef.current = onActiveChange;
  const stepChangeRef = useRef(onStepChange);
  stepChangeRef.current = onStepChange;
  const focusRef = useRef<HTMLElement | null>(null);

  // 什麼時候開始／重看：新掃碼（guide 由 0 變正），或同事按了「重看導覽」。
  useEffect(() => {
    const previous = startedRef.current;
    const restarted = replaySeq !== previous.replaySeq;
    const newlyGuided = guide > previous.guide && !activeRef.current;
    startedRef.current = { guide, replaySeq };
    if (restarted || newlyGuided) {
      setIndex(0);
      setActive(true);
      setExited(false);
    }
  }, [guide, replaySeq]);

  // 通知 App 導覽是否還在畫面上。
  useEffect(() => {
    activeChangeRef.current?.(active);
  }, [active]);

  // 重新載入（例如手機從 Excel 下載返回）後接回剛才那一步；試用資料仍然只在記憶體。
  useEffect(() => {
    if (!active && !exited) {
      clearTourProgress();
      return;
    }
    writeTourProgress({ index, active, exited });
  }, [index, active, exited]);

  // 逐幀看真實畫面：容器的開關、欄位選擇、目前選中的位置。
  // 只看不改；沒有計時器，也不會因為時間自己前進。
  useEffect(() => {
    if (!active) {
      setTarget(null);
      setFocusBox(null);
      focusRef.current?.classList.remove('is-guide-target');
      focusRef.current = null;
      return;
    }
    let raf = 0;
    const tick = () => {
      const nextSignals = readGuideSignals(flagsRef.current);
      setSignals(current => (signalKey(current) === signalKey(nextSignals) ? current : nextSignals));
      let next = indexRef.current;
      while (next < GUIDE_STEPS.length - 1 && GUIDE_STEPS[next].done(nextSignals)) next += 1;
      if (next !== indexRef.current) {
        indexRef.current = next;
        setIndex(next);
      }
      const step = GUIDE_STEPS[next] ?? GUIDE_STEPS[GUIDE_STEPS.length - 1];
      // 手機在「選劏房」這一步離開編輯後，剛分出的劏房有時被底部記錄按鈕蓋住；
      // 只在這一步把它移到看得見的位置，其他步驟不自動捲動。
      if (phoneRef.current && step.id === 'pick-room' && !nextSignals.structureOpen) {
        const room = document.querySelector<HTMLElement>('.cf-matrix .cf-cell.is-room');
        if (room && !isHitVisible(room)) room.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
      setTarget(current => {
        const resolved = resolveGuideTarget(step.slot);
        return current === resolved ? current : resolved;
      });
      // 把「現在要按的那個控件」框起來；控件還看不見或不能按時先不框。
      const nextFocus = findGuideTarget(step, nextSignals, phoneRef.current);
      if (nextFocus !== focusRef.current) {
        focusRef.current?.classList.remove('is-guide-target');
        nextFocus?.classList.add('is-guide-target');
        focusRef.current = nextFocus;
      }
      const nextBox = nextFocus ? computeFocusBox(nextFocus) : null;
      setFocusBox(current => (sameFocusBox(current, nextBox) ? current : nextBox));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      focusRef.current?.classList.remove('is-guide-target');
      focusRef.current = null;
      setFocusBox(null);
    };
  }, [active]);

  const step = GUIDE_STEPS[index] ?? GUIDE_STEPS[GUIDE_STEPS.length - 1];

  // 告訴工作台目前停在哪一步；工作台據此在「新增大廈」一步收起手機清單。
  useEffect(() => {
    stepChangeRef.current?.(active ? step.id : null);
  }, [active, step.id]);

  if (!active) {
    if (!exited) return null;
    const resumeTarget = resolveResumeTarget(step.slot);
    if (!resumeTarget) return null;
    const resume = () => {
      setExited(false);
      setActive(true);
    };
    return createPortal(
      <button type="button" className="member-tour-resume" onClick={resume}>
        返回導覽
        <small>第 {index + 1} / {GUIDE_STEPS.length} 步</small>
      </button>,
      resumeTarget,
    );
  }

  const portalTarget = target && target.isConnected ? target : resolveGuideTarget(step.slot);
  if (!portalTarget) return null;

  const advance = () => {
    const current = GUIDE_STEPS[index];
    if (!current?.nextLabel) return;
    if (index >= GUIDE_STEPS.length - 1) {
      setActive(false);
      setExited(false);
      return;
    }
    setIndex(index + 1);
  };
  const exit = () => {
    setActive(false);
    setExited(true);
  };
  return (
    <>
      {createPortal(
        <GuideCard
          step={step}
          index={index}
          total={GUIDE_STEPS.length}
          phone={phone}
          signals={signals}
          onNext={advance}
          onExit={exit}
        />,
        portalTarget,
      )}
      {focusBox && createPortal(
        <div
          className="member-tour-focus"
          aria-hidden="true"
          style={{
            position: focusBox.mode,
            left: focusBox.left,
            top: focusBox.top,
            width: focusBox.width,
            height: focusBox.height,
          }}
        />,
        focusBox.host,
      )}
    </>
  );
}

export default MemberTour;

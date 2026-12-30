/*
 * 员工导览的卡片：「只看＋按『繼續』」。
 *
 *  - 导览自己把每一屏准备好（memberTourStage 的计划），卡片只负责说两句话和给出唯一的前进动作；
 *  - 「繼續 →」带明显边框、位置稳定、可键盘聚焦；准备中不能按，失败留在原屏给「重試」；
 *  - 卡片用 portal 挂进当前活动的 [data-practice] 槽；找不到槽就挂进当前打开的 dialog（dialog 之外的
 *    内容会被 inert），再不行才退回 .app-shell；
 *  - 连按保护有两层：按钮停稳之前一律停用；按钮启用之前就按下、排队到启用后才送达的那一下不算数
 *    （memberTourPress.ts）；
 *  - 这里没有计时器、没有自动前进，也不碰任何真实控件：列印、下载、选文件、定位、通知都不由导览触发。
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Info } from 'lucide-react';
import { TOUR_LABELS } from './memberTourCopy';
import { resolveTourStagingTarget, resolveTourTarget } from './memberTourDock';
import { tourProgress } from './memberTourSteps';
import { TOUR_SETTLED_FRAMES, useMemberTour, type TourControls, type TourHost } from './memberTourHost';
import { tourPressIsStale } from './memberTourPress';
import './memberTour.css';

export interface MemberTourProps {
  /** TrialGate 给的导览信号：新扫码＝1，同网络刷新＝0，网络变化时＋1。 */
  guide: number;
  /** 同事按「重看導覽」的次数。 */
  replaySeq?: number;
  /** App 提供的四个能力：拍快照／还原、摆画面、看画面、忙不忙。 */
  controls: TourControls;
  /** 导览是否还在画面上（App 用它挡住导览期间的「確認匯入」）。 */
  onActiveChange?: (active: boolean) => void;
}

// 停靠位的身份：同一个 DOM 节点才算同一个停靠位（换槽、换对话框都要重新停稳）。
const dockKeys = new WeakMap<HTMLElement, number>();
let dockSeq = 0;
function dockKeyOf(element: HTMLElement | null | undefined): string {
  if (!element) return 'none';
  const existing = dockKeys.get(element);
  if (existing) return `#${existing}`;
  dockSeq += 1;
  dockKeys.set(element, dockSeq);
  return `#${dockSeq}`;
}

export interface TourCardProps {
  host: TourHost;
  dock?: HTMLElement | null;
  /** 测试用：静态渲染跑不了帧轮询，直接当作「已经停稳」。 */
  assumeSettled?: boolean;
}

export function TourCard({ host, dock, assumeSettled = false }: TourCardProps) {
  const { screen, state } = host;
  const continueRef = useRef<HTMLButtonElement>(null);
  const progress = tourProgress(state.index);
  const demo = screen.kind === 'demo';
  // 「繼續」搬过位置（换屏、换停靠位、换状态）之后，要等它连续几帧停在原地才让同事按：
  // 位置稳定、可按，两个条件一起成立。帧轮询，没有计时器。
  // 「停稳」用「这一帧的键」和「已经确认停稳的键」比较得出：键一换，按钮在同一次渲染里就是停用的，
  // 不存在「刚准备好、位置还没定」就能按的空档，连按不会多走一屏。
  const settleKey = `${state.index}|${state.status}|${state.attempt}|${dockKeyOf(dock)}`;
  const [settledKey, setSettledKey] = useState('');
  const settling = !assumeSettled && settledKey !== settleKey;
  useEffect(() => {
    if (!settling) return;
    let raf = 0;
    let last = '';
    let frames = 0;
    const tick = () => {
      const button = continueRef.current;
      if (!button) { raf = requestAnimationFrame(tick); return; }
      const rect = button.getBoundingClientRect();
      const key = [rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value * 2)).join(',');
      frames = key === last ? frames + 1 : 0;
      last = key;
      if (frames >= TOUR_SETTLED_FRAMES) { setSettledKey(settleKey); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [settleKey, settling]);

  // 按钮真正能按的那一刻（帧时间）；连按保护靠它分辨「排队送来的那一下」。
  const enabled = host.canAdvance && !settling;
  const enabledAt = useRef(0);
  useLayoutEffect(() => { enabledAt.current = enabled ? performance.now() : 0; }, [enabled]);

  const onContinue = (event: MouseEvent<HTMLButtonElement>) => {
    // 连按保护：按钮启用之前就按下的那一下，浏览器会排在主线程后面、等到按钮能按才送出来；
    // 事件自带的时间戳才是它真正发生的时刻，早于按钮启用的那一下不算数。
    if (tourPressIsStale(event.timeStamp, enabledAt.current)) return;
    host.advance();
  };

  // 等卡片停靠后，把本屏讲到的操作滚到阅读区，避免只看得到示范资料按钮。
  useEffect(() => {
    if (state.status !== 'ready' || settling) return;
    const targets: Record<string, string> = {
      export: '.excel-steps section:nth-child(2) button',
      'choose-file': '.cf-dropzone',
      review: '.cf-review__summary',
      'add-manual': '.add-building__grid',
      candidate: '.add-building__grid',
      structure: '.cf-matrix',
      split: '.cf-room-split',
      'filter-building': '.practice-task',
      'find-task': '.practice-task',
      saved: '.cf-selected-unit .cf-event',
      'back-to-room': '.cf-selected-unit .cf-event',
    };
    const selector = targets[screen.id];
    const target = selector && document.querySelector<HTMLElement>(selector);
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    target.classList.add('tour-reading-target');
    return () => target.classList.remove('tour-reading-target');
  }, [screen.id, state.status, settling]);

  // 画面准备好、按钮也停稳之后，键盘焦点落在唯一的前进动作上；导览从不 focus 输入框。
  useEffect(() => {
    if (state.status !== 'ready' || settling) return;
    continueRef.current?.focus({ preventScroll: true });
  }, [state.status, state.index, state.attempt, settling]);

  return (
    <section
      className={`member-tour ${demo ? 'is-demo' : 'is-info'}`}
      role="region"
      aria-label={TOUR_LABELS.region}
      data-screen={screen.id}
      data-tour-index={state.index}
      data-tour-status={state.status}
    >
      <header className="member-tour__head">
        <span className={`member-tour__tag ${demo ? 'is-demo' : 'is-info'}`}>
          {demo ? <ArrowRight size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
          {demo ? TOUR_LABELS.demoTag : TOUR_LABELS.infoTag}
        </span>
        <span className="member-tour__progress">{progress.label}</span>
      </header>
      <div className="member-tour__copy" aria-live="polite">
        <p className="member-tour__feature">{screen.copy.feature}</p>
        <p className="member-tour__next">{screen.copy.next}</p>
      </div>
      {state.status === 'failed' && <p className="member-tour__failed" role="alert">{TOUR_LABELS.failed}</p>}
      <div className="member-tour__actions">
        <button
          type="button"
          className="member-tour__continue"
          ref={continueRef}
          disabled={!enabled}
          onClick={onContinue}
        >
          {TOUR_LABELS.continue}
        </button>
        {host.canRetry && (
          <button type="button" className="member-tour__retry" onClick={host.retry}>{TOUR_LABELS.retry}</button>
        )}
        <span className="member-tour__secondary">
          <button type="button" disabled={!host.canGoBack} onClick={host.back}>{TOUR_LABELS.back}</button>
          <button type="button" onClick={host.exit}>{TOUR_LABELS.exit}</button>
          <button type="button" onClick={host.explore}>{TOUR_LABELS.explore}</button>
        </span>
      </div>
      {state.status === 'preparing' && <p className="member-tour__status" role="status">{TOUR_LABELS.preparing}</p>}
    </section>
  );
}

export function MemberTour({ guide, replaySeq = 0, controls, onActiveChange }: MemberTourProps) {
  const host = useMemberTour({ guide, replaySeq }, controls);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const slot = host.screen.slot;
  const preparing = host.state.status === 'preparing';

  useEffect(() => { onActiveChange?.(host.state.active); }, [host.state.active, onActiveChange]);

  // 每次渲染后核对一次停靠位：对话框重挂载、面板收起之后，卡片要跟着换位置。
  // 故意不写依赖清单：停靠位是 DOM 的事实，不随 React 的依赖而变；setTarget 只在目标真的换了时才改状态，
  // 所以不会来回更新。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!host.state.active) { setTarget(null); return; }
    const next = preparing ? resolveTourStagingTarget() : resolveTourTarget(slot);
    setTarget(current => (current === next ? current : next));
  });

  // 准备画面期间逐帧再看一眼：这一屏的准备动作会关掉再重开面板／对话框，卡片不能跟着它们一起消失，
  // 要立刻搬到还开着的容器里。帧轮询，没有计时器。
  useEffect(() => {
    if (!host.state.active || !preparing) return;
    let raf = 0;
    const tick = () => {
      const next = resolveTourStagingTarget();
      setTarget(current => (current === next ? current : next));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [host.state.active, preparing]);

  if (!host.state.active || !target) return null;
  return createPortal(<TourCard host={host} dock={target} />, target);
}

export default MemberTour;

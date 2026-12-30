/*
 * 导览的「主机」：把步骤状态机（memberTourRun）、每屏准备计划（memberTourStage）与 App 提供的
 * 能力（拍快照／还原、摆画面、看画面）接在一起。
 *
 * 约定：
 *  - 进入导览先拍一份快照（工作区深拷贝＋界面状态），之后所有示范数据都只是这份快照上的临时改动；
 *  - 退出導覽、自由探索、重看导览、导览结束、组件卸载，全部还原到这份快照；
 *  - 准备画面只用 requestAnimationFrame 轮询「画面到位了吗」，没有 setTimeout／setInterval，
 *    所以没有计时器、没有自动前进；一按「繼續」只前进一屏；
 *  - 导览自己从不按保存、列印、下载、选文件、定位或通知，这些只由同事在自由探索时自己做。
 */
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { TOUR_RUN_IDLE, tourRunCanAdvance, tourRunCanGoBack, tourRunCanRetry, tourRunReducer, type TourRunState } from './memberTourRun';
import { tourStagePlan, tourStageReady, type TourAction, type TourProbe, type TourStagePlan, type TourSheetSnap } from './memberTourStage';
import { LAST_SCREEN, tourScreenAt, type TourScreen } from './memberTourSteps';
import type { WorkspaceSnapshot } from './tourScenario';

/** 导览开始前的界面状态；App 负责把它拍下来、还原回去。 */
export interface TourUiState {
  selectedBuildingId?: string;
  selectedFloorId?: string;
  selectedUnitId?: string;
  expanded: boolean;
  query: string;
  followUp: boolean;
  sheetSnap: TourSheetSnap;
  finderOpen: boolean;
  importOpen: boolean;
  paperOpen: boolean;
  settingsOpen: boolean;
  /** 纸本预览停在哪一幢大厦、放大到哪一行（导览自己摆的，退出时清掉）。 */
  paperBuildingId?: string;
  paperFocus?: { view?: 'page' | 'row'; rowIndex?: number };
  /** 新增大厦面板当时是不是开着（MapScene 内部状态，导览只能从画面上看出来）。 */
  addingOpen: boolean;
  /** 结构编辑栏当时是不是开着。 */
  structureEditing: boolean;
  /** 汇入工作台里的草稿：核對明細、待合并快照、基线、来源缓冲与栏位覆盖。 */
  importReview?: unknown;
  importPending?: unknown;
  importBaseline?: unknown;
  importSample: boolean;
  importSource?: unknown;
  importOverride?: unknown;
  /** 记录编辑器开着时的目标（浅拷贝，回调原样保留）。 */
  editTarget?: unknown;
  /** 记录编辑器里还没存的草稿。 */
  draft?: unknown;
}

export interface TourCaptured {
  /** 进入导览那一刻的工作区，深拷贝。 */
  snapshot: WorkspaceSnapshot;
  ui: TourUiState;
}

export interface TourControls {
  /** 拍下当前工作区与界面状态。 */
  capture(): TourCaptured;
  /** 还原到 capture 拍下的状态（整份替换工作区，不留示范记录）。 */
  restore(captured: TourCaptured): void;
  /** 依序执行准备动作；isStale() 变 true 时（这一屏已作废）就停手。 */
  perform(actions: readonly TourAction[], isStale: () => boolean): void | Promise<void>;
  /** 导览「看」画面用的一双眼睛。 */
  probe: TourProbe;
  /**
   * 同事现在有没有未保存的表单开着（记录编辑器、汇入工作台）。
   * 同一张票据检测到网络变化时，导览要等人把表单存好或取消，不能抢走焦点或重置草稿。
   */
  busy?(): boolean;
}

/** 什么时候开导览：guide 是新扫码／网络变化带来的，replaySeq 是同事自己按「重看導覽」。 */
export interface TourTrigger {
  guide: number;
  replaySeq?: number;
}

export interface TourHost {
  state: TourRunState;
  screen: TourScreen;
  canAdvance: boolean;
  canGoBack: boolean;
  canRetry: boolean;
  advance(): void;
  back(): void;
  retry(): void;
  /** 退出導覽：还原快照并收起卡片。 */
  exit(): void;
  /** 自由探索：同样还原快照，同事接着自己用。 */
  explore(): void;
}

/** 准备画面最多等多久（毫秒）；用帧轮询，途中没有计时器。 */
export const TOUR_STAGE_BUDGET_MS = 8000;

/**
 * 按下「繼續」之后按钮至少停用这么久（毫秒）：画面就算一帧就到位，快速连按也只会前进一屏。
 * 同样只用帧轮询，没有 setTimeout／setInterval，所以不算计时器，也不会自动前进。
 */
export const TOUR_MIN_DWELL_MS = 350;

/** 「繼續」按钮的选择器：准备画面时要看它有没有停在原地。 */
export const TOUR_CONTINUE_SELECTOR = '.member-tour__continue';

/** 「繼續」按钮要连续多少帧停在原地，才算这一屏准备好（约 0.1 秒，够盖住入场动画）。 */
export const TOUR_SETTLED_FRAMES = 6;

function nextFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

/** 画面到位了吗：只看「有没有画出来」，不要求在视窗中央，避免滚动与就绪互相卡死。 */
export async function waitForStage(plan: TourStagePlan, probe: TourProbe, budgetMs = TOUR_STAGE_BUDGET_MS): Promise<boolean> {
  const deadline = performance.now() + budgetMs;
  for (;;) {
    // 画面到位，而且「繼續」按钮已经停在原地（probe.settled 逐帧累积，没提供就当它已停稳）。
    if (tourStageReady(plan, probe) && (probe.settled?.() ?? true)) return true;
    if (performance.now() >= deadline) return false;
    await nextFrame();
  }
}

/** 距离 startedAt 还不够 minMs 就再等一帧；同样只用 requestAnimationFrame，没有计时器。 */
export async function waitDwell(startedAt: number, minMs = TOUR_MIN_DWELL_MS): Promise<void> {
  while (performance.now() - startedAt < minMs) await nextFrame();
}

/** 深拷贝工作区快照；结构化克隆不可用时退回 JSON。 */
export function cloneWorkspaceSnapshot(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  if (typeof structuredClone === 'function') return structuredClone(snapshot);
  return JSON.parse(JSON.stringify(snapshot)) as WorkspaceSnapshot;
}

export function useMemberTour(trigger: TourTrigger, controls: TourControls): TourHost {
  const [state, dispatch] = useReducer(tourRunReducer, TOUR_RUN_IDLE);
  const controlsRef = useRef(controls);
  // 每次渲染都换成本轮最新的 controls：perform 里读到的永远是当前这一帧的界面状态。
  controlsRef.current = controls;
  const capturedRef = useRef<TourCaptured | null>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);
  const seenGuideRef = useRef(trigger.guide);
  const seenReplayRef = useRef(trigger.replaySeq ?? 0);

  const restore = useCallback(() => {
    const captured = capturedRef.current;
    capturedRef.current = null;
    if (captured) controlsRef.current.restore(captured);
  }, []);

  const begin = useCallback(() => {
    pendingRef.current = false;
    // 上一轮留下的示范数据先还原，再从第 1 屏开始。
    if (capturedRef.current) restore();
    dispatch({ type: 'start' });
  }, [restore]);

  // 新扫码（guide>0）与「同一张票据检测到网络变化」（guide 变大）：
  // 导览进行中不打断；同事有未保存的表单就排队，等它关掉再开。
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (trigger.guide > 0) begin();
      return;
    }
    if (trigger.guide === seenGuideRef.current) return;
    seenGuideRef.current = trigger.guide;
    if (trigger.guide <= 0) return;
    if (state.active) return;
    if (controlsRef.current.busy?.()) { pendingRef.current = true; return; }
    begin();
  }, [trigger.guide, state.active, begin]);

  // 排队的导览：表单一关就开（每次渲染后看一眼，没有计时器）。
  useEffect(() => {
    if (!pendingRef.current || state.active) return;
    if (controlsRef.current.busy?.()) return;
    begin();
  });

  // 「重看導覽」是同事自己按的：随时重开，导览进行中也可以。
  useEffect(() => {
    const replaySeq = trigger.replaySeq ?? 0;
    if (replaySeq === seenReplayRef.current) return;
    seenReplayRef.current = replaySeq;
    begin();
  }, [trigger.replaySeq, begin]);

  // 导览从画面上收起来（最后一屏的「繼續」＝自由探索、退出、自由探索）：还原快照。
  const wasActiveRef = useRef(false);
  useEffect(() => {
    if (wasActiveRef.current && !state.active) restore();
    wasActiveRef.current = state.active;
  }, [state.active, restore]);

  // 组件卸载（例如结束试用）也不能把示范数据留在工作区。
  useEffect(() => () => { if (capturedRef.current) restore(); }, [restore]);

  // 准备这一屏：先拍快照（只拍一次），再摆画面，再等画面到位。
  useEffect(() => {
    if (!state.active || state.status !== 'preparing') return;
    let stale = false;
    const attempt = state.attempt;
    const plan = tourStagePlan(state.index);
    const startedAt = performance.now();
    if (!capturedRef.current) capturedRef.current = controlsRef.current.capture();
    void (async () => {
      try {
        await controlsRef.current.perform(plan.actions, () => stale);
        if (stale) return;
        const ready = await waitForStage(plan, controlsRef.current.probe);
        if (stale) return;
        // 快速连按：画面就算一帧就到位，按钮也再停用一会儿，一按只前进一屏。
        if (ready) await waitDwell(startedAt);
        if (stale) return;
        dispatch({ type: ready ? 'prepared' : 'failed', attempt });
      } catch {
        if (!stale) dispatch({ type: 'failed', attempt });
      }
    })();
    return () => { stale = true; };
  }, [state.active, state.status, state.attempt, state.index]);

  const finish = useCallback(() => {
    restore();
    dispatch({ type: 'finish' });
  }, [restore]);

  const screen = useMemo(() => tourScreenAt(Math.min(Math.max(state.index, 0), LAST_SCREEN)), [state.index]);

  return {
    state,
    screen,
    canAdvance: tourRunCanAdvance(state),
    canGoBack: tourRunCanGoBack(state),
    canRetry: tourRunCanRetry(state),
    advance: useCallback(() => dispatch({ type: 'advance' }), []),
    back: useCallback(() => dispatch({ type: 'back' }), []),
    retry: useCallback(() => dispatch({ type: 'retry' }), []),
    exit: finish,
    explore: finish,
  };
}

/** 浏览器里真的「看」画面：元素存在、有实际尺寸、没被 hidden 藏起来。 */
export function createDomProbe(root: Document | HTMLElement = document): TourProbe {
  const hidden = (element: Element) => Boolean(element.closest('[hidden]'));
  let lastKey = '';
  let stableFrames = 0;
  return {
    visible(selector) {
      const elements = root.querySelectorAll(selector);
      for (const element of elements) {
        if (hidden(element)) continue;
        if (element.getClientRects().length === 0) continue;
        const style = getComputedStyle(element);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        return true;
      }
      return false;
    },
    absent(selector) {
      return root.querySelectorAll(selector).length === 0;
    },
    /**
     * 「繼續」按钮连续几帧都停在同一个位置：对话框入场动画、卷动、图档载入都推不动它了，
     * 同事按下去时按钮不会从鼠标底下溜走。按钮还没挂上去（卡片还在找槽）就还不算停稳。
     */
    settled() {
      const button = root.querySelector(TOUR_CONTINUE_SELECTOR);
      if (!button) {
        lastKey = '';
        stableFrames = 0;
        return false;
      }
      const rect = button.getBoundingClientRect();
      const key = [rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value * 2)).join(',');
      stableFrames = key === lastKey ? stableFrames + 1 : 0;
      lastKey = key;
      return stableFrames >= TOUR_SETTLED_FRAMES;
    },
  };
}

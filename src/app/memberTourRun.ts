/*
 * 导览的步骤状态机：同一份状态同时决定画面、卡片文案与唯一的前进动作。
 *
 * 规则只有四条，全部可以测试：
 *  1. 「繼續」只在画面准备好（ready）时有效，而且一按只前进一屏；
 *  2. 准备中、失败时按「繼續」完全无效（连按不会跳屏，也不会重复准备）；
 *  3. 失败留在原屏，只有「重試」会重新准备；
 *  4. 每次准备都带一个 attempt，迟到的异步结果（attempt 不符）一律作废。
 *
 * 纯函数，不碰 DOM、不碰时间。
 */
import { LAST_SCREEN } from './memberTourSteps';

export type TourRunStatus = 'preparing' | 'ready' | 'failed';

export interface TourRunState {
  /** 当前这一屏的下标。 */
  index: number;
  status: TourRunStatus;
  /** 第几次准备；异步结果带着它回来，对不上的不算。 */
  attempt: number;
  /** 导览是否还在画面上；退出、自由探索、结束后为 false。 */
  active: boolean;
}

export type TourRunEvent =
  | { type: 'start' }
  | { type: 'advance' }
  | { type: 'back' }
  | { type: 'retry' }
  | { type: 'prepared'; attempt: number }
  | { type: 'failed'; attempt: number }
  | { type: 'finish' };

export const TOUR_RUN_IDLE: TourRunState = { index: 0, status: 'preparing', attempt: 0, active: false };

export function tourRunReducer(state: TourRunState, event: TourRunEvent): TourRunState {
  switch (event.type) {
    case 'start':
      // 重看导览也是从头开始；attempt 继续往上数，上一轮迟到的结果因此作废。
      return { index: 0, status: 'preparing', attempt: state.attempt + 1, active: true };
    case 'advance':
      if (!state.active || state.status !== 'ready') return state;
      if (state.index >= LAST_SCREEN) return { ...state, active: false };
      return { index: state.index + 1, status: 'preparing', attempt: state.attempt + 1, active: true };
    case 'back':
      if (!state.active || state.status === 'preparing' || state.index <= 0) return state;
      return { index: state.index - 1, status: 'preparing', attempt: state.attempt + 1, active: true };
    case 'retry':
      if (!state.active || state.status !== 'failed') return state;
      return { ...state, status: 'preparing', attempt: state.attempt + 1 };
    case 'prepared':
      if (!state.active || state.status !== 'preparing' || event.attempt !== state.attempt) return state;
      return { ...state, status: 'ready' };
    case 'failed':
      if (!state.active || state.status !== 'preparing' || event.attempt !== state.attempt) return state;
      return { ...state, status: 'failed' };
    case 'finish':
      if (!state.active) return state;
      return { ...state, active: false };
  }
}

/** 「繼續 →」现在能不能按。 */
export function tourRunCanAdvance(state: TourRunState): boolean {
  return state.active && state.status === 'ready';
}

/** 「上一步」现在能不能按。 */
export function tourRunCanGoBack(state: TourRunState): boolean {
  return state.active && state.status !== 'preparing' && state.index > 0;
}

/** 「重試」现在能不能按（只有失败留在原屏时才有）。 */
export function tourRunCanRetry(state: TourRunState): boolean {
  return state.active && state.status === 'failed';
}

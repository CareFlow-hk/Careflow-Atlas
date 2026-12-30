/*
 * 员工导览的卡片与步骤状态机：「只看＋按『繼續』」。
 *
 * 这里守的是：
 *  1. 一按只前进一屏；准备中禁用重复按；失败留在原屏并给「重試」；
 *  2. 卡片每屏两句、带明显边框的「繼續 →」位置稳定且可键盘聚焦，次要动作保留；
 *  3. 首屏不放「开始」，最后一屏的「繼續」进入自由探索；
 *  4. 28 屏文案逐字等于文档。
 *
 * 环境是 node（没有 jsdom），所以卡片用 renderToStaticMarkup 检查标记，状态机直接测纯函数。
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TourCard } from './MemberTour';
import { TOUR_LABELS } from './memberTourCopy';
import type { TourHost } from './memberTourHost';
import { TOUR_MIN_DWELL_MS, waitDwell } from './memberTourHost';
import { TOUR_PRESS_SLACK_MS, tourPressIsStale } from './memberTourPress';
import { LAST_SCREEN, TOUR_SCREENS, tourProgress, tourScreenAt } from './memberTourSteps';
import {
  TOUR_RUN_IDLE, tourRunCanAdvance, tourRunCanGoBack, tourRunCanRetry, tourRunReducer,
  type TourRunState, type TourRunStatus,
} from './memberTourRun';

function host(index: number, status: TourRunStatus = 'ready'): TourHost {
  const state: TourRunState = { index, status, attempt: 1, active: true };
  return {
    state, screen: tourScreenAt(index),
    canAdvance: tourRunCanAdvance(state),
    canGoBack: tourRunCanGoBack(state),
    canRetry: tourRunCanRetry(state),
    advance: () => {}, back: () => {}, retry: () => {}, exit: () => {}, explore: () => {},
  };
}

/** 某个按钮标签上的属性（React 把 disabled 渲染成 disabled=""）。 */
function buttonAttributes(html: string, label: string): string {
  const match = html.match(new RegExp(`<button([^>]*)>${label}</button>`));
  expect(match, `卡片上找不到按钮「${label}」`).toBeTruthy();
  return match![1];
}

const ready = (state: TourRunState): TourRunState => tourRunReducer(state, { type: 'prepared', attempt: state.attempt });

describe('步骤状态机：一按一屏', () => {
  it('准备中不能按「繼續」，准备好之后一按只前进一屏', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    expect(started).toMatchObject({ index: 0, status: 'preparing', active: true });
    expect(tourRunCanAdvance(started)).toBe(false);

    const first = ready(started);
    expect(tourRunCanAdvance(first)).toBe(true);
    const second = tourRunReducer(first, { type: 'advance' });
    expect(second).toMatchObject({ index: 1, status: 'preparing' });
    expect(tourRunCanAdvance(second)).toBe(false);
  });

  it('准备中连按不会跳屏，也不会重复准备', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    const spammed = [0, 1, 2].reduce(current => tourRunReducer(current, { type: 'advance' }), started);
    expect(spammed).toBe(started);
  });

  it('失败留在原屏，只有「重試」会重新准备', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    const next = tourRunReducer(ready(started), { type: 'advance' });
    const failed = tourRunReducer(next, { type: 'failed', attempt: next.attempt });
    expect(failed).toMatchObject({ index: 1, status: 'failed', active: true });
    expect(tourRunCanAdvance(failed)).toBe(false);
    expect(tourRunCanRetry(failed)).toBe(true);
    // 失败时按「繼續」完全无效（留在原屏）；「上一步」只往回走，不会因为失败而往前跳。
    expect(tourRunReducer(failed, { type: 'advance' })).toBe(failed);
    expect(tourRunReducer(failed, { type: 'back' })).toMatchObject({ index: 0, status: 'preparing' });
    const retried = tourRunReducer(failed, { type: 'retry' });
    expect(retried).toMatchObject({ index: 1, status: 'preparing' });
    expect(retried.attempt).toBe(failed.attempt + 1);
  });

  it('迟到的准备结果（attempt 对不上）一律作废', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    const moved = tourRunReducer(ready(started), { type: 'advance' });
    expect(tourRunReducer(moved, { type: 'prepared', attempt: started.attempt })).toBe(moved);
    expect(tourRunReducer(moved, { type: 'failed', attempt: started.attempt })).toBe(moved);
  });

  it('「上一步」只在有上一屏且不在准备中时可用；首屏没有上一屏', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    expect(tourRunCanGoBack(started)).toBe(false);
    const first = ready(started);
    expect(tourRunCanGoBack(first)).toBe(false);
    const second = ready(tourRunReducer(first, { type: 'advance' }));
    expect(tourRunCanGoBack(second)).toBe(true);
    expect(tourRunReducer(second, { type: 'back' })).toMatchObject({ index: 0, status: 'preparing' });
  });

  it('最后一屏的「繼續」结束导览（进入自由探索）；退出与自由探索也收起卡片', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    let state = started;
    for (let index = 0; index < LAST_SCREEN; index += 1) state = ready(tourRunReducer(ready(state), { type: 'advance' }));
    state = ready(state);
    expect(state.index).toBe(LAST_SCREEN);
    expect(tourRunCanAdvance(state)).toBe(true);
    const finished = tourRunReducer(state, { type: 'advance' });
    expect(finished.active).toBe(false);
    expect(tourRunReducer(finished, { type: 'advance' })).toBe(finished);
    expect(tourRunReducer(ready(started), { type: 'finish' }).active).toBe(false);
  });

  it('重看导览从头开始，并让上一轮迟到的结果作废', () => {
    const started = tourRunReducer(TOUR_RUN_IDLE, { type: 'start' });
    const third = ready(ready(tourRunReducer(ready(started), { type: 'advance' })));
    const replayed = tourRunReducer(third, { type: 'start' });
    expect(replayed).toMatchObject({ index: 0, status: 'preparing', active: true });
    expect(replayed.attempt).toBe(third.attempt + 1);
    expect(tourRunReducer(replayed, { type: 'prepared', attempt: third.attempt })).toBe(replayed);
  });
});

describe('导览卡片', () => {
  it('信息屏：浅绿底、资讯图示、「功能介紹」标签、两句文案、章与步', () => {
    const html = renderToStaticMarkup(<TourCard host={host(0)} />);
    expect(html).toContain('role="region"');
    expect(html).toContain(`aria-label="${TOUR_LABELS.region}"`);
    expect(html).toContain('member-tour is-info');
    expect(html).toContain('member-tour__tag is-info');
    expect(html).toContain(TOUR_LABELS.infoTag);
    expect(html).toContain('<svg');
    expect(html).toContain(tourProgress(0).label);
    const screen = tourScreenAt(0);
    expect(html).toContain(screen.copy.feature);
    expect(html).toContain(screen.copy.next);
  });

  it('预设操作屏：较深绿标记、箭头、「示範操作」标签', () => {
    const screen = TOUR_SCREENS.find(item => item.kind === 'demo')!;
    const html = renderToStaticMarkup(<TourCard host={host(screen.index)} />);
    expect(html).toContain('member-tour is-demo');
    expect(html).toContain('member-tour__tag is-demo');
    expect(html).toContain(TOUR_LABELS.demoTag);
    expect(html).toContain('<svg');
    expect(html).not.toContain(TOUR_LABELS.infoTag);
  });

  it('唯一的前进动作是带边框、可键盘聚焦的「繼續 →」，位置固定在动作列第一位', () => {
    const html = renderToStaticMarkup(<TourCard host={host(0)} assumeSettled />);
    const attributes = buttonAttributes(html, TOUR_LABELS.continue);
    expect(attributes).toContain('class="member-tour__continue"');
    expect(attributes).toContain('type="button"');
    expect(attributes).not.toContain('disabled');
    // 位置稳定：动作列里第一个按钮永远是「繼續 →」。
    const actions = html.slice(html.indexOf('member-tour__actions'));
    expect(actions.indexOf(TOUR_LABELS.continue)).toBeLessThan(actions.indexOf(TOUR_LABELS.back));
    expect(actions.indexOf(TOUR_LABELS.continue)).toBeLessThan(actions.indexOf(TOUR_LABELS.exit));
  });

  it('按钮停稳之前一律停用：换屏、换停靠位、换状态的那一次渲染都不能按', () => {
    // 静态渲染跑不了帧轮询，所以没有 assumeSettled 时「繼續」一定停用——
    // 浏览器里要连续几帧停在原地才放行，中间没有「刚准备好就能按」的空档。
    for (const screen of TOUR_SCREENS) {
      const html = renderToStaticMarkup(<TourCard host={host(screen.index)} />);
      expect(buttonAttributes(html, TOUR_LABELS.continue)).toContain('disabled');
    }
    const settled = renderToStaticMarkup(<TourCard host={host(0)} assumeSettled />);
    expect(buttonAttributes(settled, TOUR_LABELS.continue)).not.toContain('disabled');
  });

  it('次要动作保留「上一步」「退出導覽」「自由探索」；首屏的「上一步」不能按', () => {
    const html = renderToStaticMarkup(<TourCard host={host(0)} />);
    expect(buttonAttributes(html, TOUR_LABELS.exit)).toContain('type="button"');
    expect(buttonAttributes(html, TOUR_LABELS.explore)).toContain('type="button"');
    expect(buttonAttributes(html, TOUR_LABELS.back)).toContain('disabled');
    const later = renderToStaticMarkup(<TourCard host={host(3)} />);
    expect(buttonAttributes(later, TOUR_LABELS.back)).not.toContain('disabled');
  });

  it('首屏不放「开始」；卡片上只有这四个按钮，没有任何真实控件或自动前进', () => {
    const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(match => match[1]);
    for (const screen of TOUR_SCREENS) {
      const html = renderToStaticMarkup(<TourCard host={host(screen.index)} />);
      // 两句文案是文档原文（里面可以说「不會自動變成確定日期」），所以只检查文案以外的部分。
      const chrome = html.replace(/<p class="member-tour__(feature|next)">[\s\S]*?<\/p>/g, '');
      expect(chrome).not.toMatch(/开始|開始|下一項|跳過|自动|自動/);
      expect(html).not.toMatch(/<input|<select|<textarea|<a /);
      // 文案里可以说「不會真的列印」，但卡片上不提供列印、下載、選檔这些动作。
      expect(buttons(html)).toEqual([TOUR_LABELS.continue, TOUR_LABELS.back, TOUR_LABELS.exit, TOUR_LABELS.explore]);
    }
  });

  it('准备中：「繼續 →」禁用并说明正在准备；失败：留在原屏、给「重試」', () => {
    const preparing = renderToStaticMarkup(<TourCard host={host(2, 'preparing')} />);
    expect(preparing).toContain('data-tour-status="preparing"');
    expect(buttonAttributes(preparing, TOUR_LABELS.continue)).toContain('disabled');
    expect(preparing).toContain(TOUR_LABELS.preparing);
    expect(preparing).toContain('role="status"');
    expect(preparing).not.toContain(TOUR_LABELS.retry);

    const failed = renderToStaticMarkup(<TourCard host={host(2, 'failed')} />);
    expect(failed).toContain('data-tour-status="failed"');
    expect(failed).toContain('data-tour-index="2"');
    expect(buttonAttributes(failed, TOUR_LABELS.continue)).toContain('disabled');
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(TOUR_LABELS.failed);
    expect(buttonAttributes(failed, TOUR_LABELS.retry)).toContain('type="button"');
    // 失败时仍然可以退出或转自由探索。
    expect(buttonAttributes(failed, TOUR_LABELS.exit)).toContain('type="button"');
  });

  it('最后一屏的「繼續 →」进入自由探索', () => {
    const html = renderToStaticMarkup(<TourCard host={host(LAST_SCREEN)} assumeSettled />);
    expect(buttonAttributes(html, TOUR_LABELS.continue)).not.toContain('disabled');
    expect(html).toContain(tourScreenAt(LAST_SCREEN).copy.next);
    expect(tourScreenAt(LAST_SCREEN).copy.next).toContain('自由探索');
  });

  it('28 屏的卡片都写出文档里的那两句', () => {
    for (const screen of TOUR_SCREENS) {
      const html = renderToStaticMarkup(<TourCard host={host(screen.index)} />);
      expect(html).toContain(screen.copy.feature);
      expect(html).toContain(screen.copy.next);
      expect(html).toContain(tourProgress(screen.index).label);
      expect(html).toContain(`data-tour-index="${screen.index}"`);
    }
  });
});

describe('快速连按：按下「繼續」之后按钮至少停用一阵', () => {
  it('waitDwell 只用帧轮询（没有计时器），够久才放行', async () => {
    const frames: FrameRequestCallback[] = [];
    const realRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
    const realNow = Object.getOwnPropertyDescriptor(performance, 'now');
    let clock = 1000;
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true, writable: true,
      value: (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; },
    });
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => clock });
    const flush = async () => { for (let tick = 0; tick < 4; tick += 1) await Promise.resolve(); };
    try {
      let done = false;
      const pending = waitDwell(clock).then(() => { done = true; });
      await flush();
      // 只排了一帧：没有 setTimeout／setInterval，也就没有计时器。
      expect(frames.length).toBe(1);
      // 还没满 TOUR_MIN_DWELL_MS：每推进 100 毫秒都还不放行（此时重复按「繼續」没有用）。
      for (let frame = 0; frame < 3; frame += 1) {
        clock += 100;
        frames.shift()?.(clock);
        await flush();
        expect(done).toBe(false);
        expect(frames.length).toBe(1);
      }
      clock += 100;
      frames.shift()?.(clock);
      await pending;
      expect(done).toBe(true);
      expect(TOUR_MIN_DWELL_MS).toBeGreaterThan(0);
    } finally {
      if (realRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', realRaf);
      if (realNow) Object.defineProperty(performance, 'now', realNow);
    }
  });
});

describe('连按保护：按钮启用之前就按下的那一下不算数', () => {
  it('时间戳早于按钮启用＝排队送来的那一下，按了也无效', () => {
    expect(tourPressIsStale(1000, 1200)).toBe(true);
  });

  it('启用之后才按下的照常前进；容差之内的不算排队', () => {
    expect(tourPressIsStale(1300, 1200)).toBe(false);
    expect(tourPressIsStale(1200, 1200)).toBe(false);
    expect(tourPressIsStale(1200 - TOUR_PRESS_SLACK_MS, 1200)).toBe(false);
  });

  it('没有时间戳（脚本合成的事件）或按钮从未启用时一律放行，不误拦', () => {
    expect(tourPressIsStale(0, 1200)).toBe(false);
    expect(tourPressIsStale(Number.NaN, 1200)).toBe(false);
    expect(tourPressIsStale(1000, 0)).toBe(false);
    expect(tourPressIsStale(Number.NaN, Number.NaN)).toBe(false);
  });
});

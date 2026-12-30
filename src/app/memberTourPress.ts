/*
 * 「繼續 →」的连按保护（纯函数，浏览器无关）。
 *
 * 同事连按两下时，第二下可能在按钮还停用的时候就已经按下：浏览器会把它排在主线程后面，
 * 等按钮能按了才把 click 送出来。光看「按钮现在能不能按」分不出这一下，
 * 但事件自带的时间戳是它真正发生的时刻——早于按钮启用的那一下不算数。
 *
 * 时间戳与 performance.now() 同一个时间原点；旧浏览器若用别的原点（数值大得多），
 * 这个判断自然不会触发，宁可放行也不误拦。
 */

/** 时间戳的容差：同一毫秒内的按压不算「排队」。 */
export const TOUR_PRESS_SLACK_MS = 1;

/** 这一下是不是「按钮启用之前就按下、排队到启用后才送达」的。 */
export function tourPressIsStale(pressedAt: number, enabledAt: number): boolean {
  if (!Number.isFinite(pressedAt) || !Number.isFinite(enabledAt)) return false;
  if (pressedAt <= 0 || enabledAt <= 0) return false;
  return pressedAt < enabledAt - TOUR_PRESS_SLACK_MS;
}

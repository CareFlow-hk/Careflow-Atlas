/* 对话框必须把导览放在内部。地图、结构和新增面板有自己的滚动及裁切区域，
 * 这几屏与工作台共用固定的底部空间，不让「繼續」进入面板的滚动内容。 */
import type { TourSlot } from './memberTourSteps';

function usable(element: Element | null | undefined): element is HTMLElement {
  return element != null && element.isConnected && !element.closest('[hidden]');
}

export function resolveTourTarget(slot?: TourSlot): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  if (slot && slot !== 'structure' && slot !== 'add') {
    const docked = document.querySelector(`[data-practice="${slot}"]`);
    if (usable(docked)) return docked;
  }
  return resolveTourStagingTarget();
}

/** 准备画面期间的落点：当前打开的 dialog（卡片必须住在 dialog 里面才不会被 inert），否则 `.app-shell`。 */
export function resolveTourStagingTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const dialogs = document.querySelectorAll('dialog[open]');
  const topmost = dialogs[dialogs.length - 1];
  if (usable(topmost)) return topmost;
  const shell = document.querySelector('.app-shell');
  return usable(shell) ? shell : document.body;
}

/*
 * 導覽卡片的停靠位。
 *  - 一般步驟掛進對應的 [data-practice] 槽（對話框、面板、表單底部）；
 *  - 工作台步驟在工作台底部；但同事開了任何對話框時，卡片要住進最上層 dialog，
 *    否則 dialog 外的內容會 inert，卡片按不到；
 *  - 找不到槽時退回最上層 dialog 或 .app-shell，讓卡片仍然看得到、按得到。
 */
import type { TourSlot } from './memberTourGuide';

function usable(element: Element | null | undefined): element is HTMLElement {
  if (element == null || !element.isConnected || element.closest('[hidden]')) return false;
  // 關閉中的對話框仍在 DOM 內，但整個內容都不顯示；掛在裡面會讓導覽卡無聲消失。
  const dialog = element.closest('dialog');
  return !dialog || dialog.open;
}

export function resolveGuideTarget(slot: TourSlot): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  if (slot !== 'app') {
    const docked = document.querySelector(`[data-practice="${slot}"]`);
    if (usable(docked)) return docked;
  }
  return resolveGuideStagingTarget();
}

/** 最上層打開的對話框；沒有就退回工作台外殼。 */
export function resolveGuideStagingTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const dialogs = document.querySelectorAll('dialog[open]');
  const topmost = dialogs[dialogs.length - 1];
  if (usable(topmost)) return topmost;
  const shell = document.querySelector('.app-shell');
  return usable(shell) ? shell : document.body;
}

/*
 * 員工試用導覽的「看到第幾步」只是一個介面位置，不是業務資料。
 *
 * 手機下載 Excel 時，瀏覽器可能把目前分頁帶去 blob／下載頁，按返回時原分頁
 * 會重新載入。這個位置存在分頁的 sessionStorage，讓導覽可以接回剛才那一步；
 * 工作區資料仍然只在記憶體，不會因為這個檔案而被保存下來。
 */

export interface TourProgress {
  index: number;
  active: boolean;
  exited: boolean;
}

const KEY = 'careflow-atlas.member.tour-progress';

function storage(): Storage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

export function readTourProgress(): TourProgress | undefined {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const value = parsed as Partial<TourProgress>;
    if (typeof value.index !== 'number' || !Number.isInteger(value.index) || typeof value.active !== 'boolean' || typeof value.exited !== 'boolean') return undefined;
    return { index: value.index, active: value.active, exited: value.exited };
  } catch {
    return undefined;
  }
}

export function writeTourProgress(progress: TourProgress): void {
  try {
    storage()?.setItem(KEY, JSON.stringify(progress));
  } catch {
    /* 分頁存儲不可用時，導覽照常運作，只是重新載入後不能接回。 */
  }
}

export function clearTourProgress(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}

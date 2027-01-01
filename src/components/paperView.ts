/** 纸面量到的尺寸：纸本身（版面尺寸，不受缩放影响），以及纸面区域扣掉留边之后可用的大小。 */
export interface PaperMetrics {
  pageWidth: number;
  pageHeight: number;
  availableWidth: number;
  availableHeight: number;
}

/** 「全頁」「適合寬度」按可用空间算；「放大」「縮小」在当前比例上按固定步长走；`row` 是导览放大表格。 */
export type PaperView =
  | { mode: 'page' }
  | { mode: 'width' }
  | { mode: 'row'; rowIndex: number | null }
  | { mode: 'zoom'; scale: number };

/** 导览传进来的聚焦要求：只改视图与行标记，不列印、不下载、不改资料。 */
export interface PaperTourFocus {
  /** 纸面是空白手写行，没有单位编号，这个键保留但用不上；请改用 `rowIndex`。 */
  unitId?: string;
  /** 从 0 起的数据行。 */
  rowIndex?: number;
  view?: 'page' | 'row';
}

export const PAPER_MIN_SCALE = 0.2;
/** 「全頁」「適合寬度」最多到 1：纸不会比列印出来的样子更大。 */
export const PAPER_MAX_SCALE = 1;
export const PAPER_ZOOM_MAX = 3;
export const PAPER_ZOOM_STEP = 1.25;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const measurable = (metrics: PaperMetrics) =>
  metrics.pageWidth > 0 && metrics.pageHeight > 0 && metrics.availableWidth > 0 && metrics.availableHeight > 0;

/** 全頁：可用宽／纸宽 与 可用高／纸高 取较小者；留边已经由纸面区域的 padding 扣掉。 */
export function fitPageScale(metrics: PaperMetrics): number {
  if (!measurable(metrics)) return PAPER_MAX_SCALE;
  return clamp(Math.min(metrics.availableWidth / metrics.pageWidth, metrics.availableHeight / metrics.pageHeight), PAPER_MIN_SCALE, PAPER_MAX_SCALE);
}

/** 適合寬度：整张纸的宽度刚好放进纸面区域，高度自己滚。 */
export function fitWidthScale(metrics: PaperMetrics): number {
  if (!measurable(metrics)) return PAPER_MAX_SCALE;
  return clamp(metrics.availableWidth / metrics.pageWidth, PAPER_MIN_SCALE, PAPER_MAX_SCALE);
}

/** 看一行：至少用列印出来的真实大小（手机上「全頁」只有四成左右，放大到 1 才看得清）。 */
export function rowZoomScale(metrics: PaperMetrics): number {
  return clamp(Math.max(1, fitWidthScale(metrics)), PAPER_MIN_SCALE, PAPER_ZOOM_MAX);
}

export function stepZoom(scale: number, direction: 'in' | 'out'): number {
  return clamp(direction === 'in' ? scale * PAPER_ZOOM_STEP : scale / PAPER_ZOOM_STEP, PAPER_MIN_SCALE, PAPER_ZOOM_MAX);
}

export function resolvePaperScale(view: PaperView, metrics: PaperMetrics | null): number {
  if (!metrics) return PAPER_MAX_SCALE;
  if (view.mode === 'page') return fitPageScale(metrics);
  if (view.mode === 'width') return fitWidthScale(metrics);
  if (view.mode === 'row') return rowZoomScale(metrics);
  return view.scale;
}

/** 导览要求：`row` 放大表格并标记第 `rowIndex` 行（0 起的数据行）；`page` 回到全頁。 */
export function viewFromTourFocus(view: PaperTourFocus['view'], rowIndex: number | undefined): PaperView | null {
  if (view === 'row') return { mode: 'row', rowIndex: typeof rowIndex === 'number' && Number.isFinite(rowIndex) && rowIndex >= 0 ? Math.floor(rowIndex) : null };
  if (view === 'page') return { mode: 'page' };
  return null;
}

export interface PaperStyleReader {
  (element: HTMLElement): { paddingLeft: string; paddingRight: string; paddingTop: string; paddingBottom: string };
}

/** 纸的尺寸用 `offsetWidth`／`offsetHeight`（版面尺寸，不受 transform 影响），可用空间用视窗的 client 尺寸扣掉 padding。 */
export function readPaperMetrics(viewport: HTMLElement, page: HTMLElement, readStyle: PaperStyleReader = element => getComputedStyle(element)): PaperMetrics {
  const style = readStyle(viewport);
  const padding = (value: string) => Number.parseFloat(value) || 0;
  return {
    pageWidth: page.offsetWidth,
    pageHeight: page.offsetHeight,
    availableWidth: Math.max(0, viewport.clientWidth - padding(style.paddingLeft) - padding(style.paddingRight)),
    availableHeight: Math.max(0, viewport.clientHeight - padding(style.paddingTop) - padding(style.paddingBottom)),
  };
}

/** 尺寸没变就不换新对象，避免 ResizeObserver 因为缩放改写了版面而反复重排。 */
export function samePaperMetrics(previous: PaperMetrics | null, next: PaperMetrics): boolean {
  return previous !== null
    && previous.pageWidth === next.pageWidth
    && previous.pageHeight === next.pageHeight
    && previous.availableWidth === next.availableWidth
    && previous.availableHeight === next.availableHeight;
}

/** body 不是「打开它的按钮」：工作台连同它的按钮一起关掉后，焦点只会落回 body。 */
function usableFocusTarget(element: HTMLElement | null | undefined): HTMLElement | null {
  if (!element || !element.isConnected) return null;
  if (typeof document !== 'undefined' && element === document.body) return null;
  return element;
}

/** 打开弹窗并记住打开它的按钮；返回的清理函数在关闭时把焦点还回去。 */
export function openPaperDialog(dialog: HTMLDialogElement, opener: HTMLElement | null, fallback?: () => HTMLElement | null): () => void {
  if (!dialog.open) dialog.showModal();
  return () => {
    if (dialog.open) dialog.close();
    const target = usableFocusTarget(opener) ?? usableFocusTarget(fallback?.());
    target?.focus();
  };
}

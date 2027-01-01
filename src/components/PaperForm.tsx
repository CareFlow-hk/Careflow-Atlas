import { Maximize2, MoveHorizontal, Printer, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { getOpenFollowUps, type OutreachSnapshot } from '../domain/types';
import { assessmentOptions, coverageOptionGroups } from '../domain/presentation';
import './paper.css';

import { openPaperDialog, readPaperMetrics, resolvePaperScale, samePaperMetrics, stepZoom, viewFromTourFocus, type PaperMetrics, type PaperTourFocus, type PaperView } from './paperView';

export function PaperForm({ snapshot, buildingId, onClose, tourFocus, returnFocusTo }: {
  snapshot: OutreachSnapshot;
  buildingId?: string;
  onClose: () => void;
  /** 导览的聚焦要求（可选）：只改变视图与行标记，不触发列印。 */
  tourFocus?: PaperTourFocus;
  /** 打开它的按钮已经不在页面上时（例如工作台被关掉），关闭后改把焦点还给这里。 */
  returnFocusTo?: HTMLElement | null;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // 渲染时（弹窗还没打开、焦点还没被弹窗抢走）记下的，才是打开它的那个按钮。
  const openerRef = useRef<HTMLElement | null>(typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null);
  const returnFocusRef = useRef<HTMLElement | null>(returnFocusTo ?? null);
  returnFocusRef.current = returnFocusTo ?? null;
  const tourView = tourFocus?.view;
  const tourRowIndex = tourFocus?.rowIndex;
  const tourUnitId = tourFocus?.unitId;
  const [selected, setSelected] = useState(buildingId ?? snapshot.buildings[0]?.id);
  const [view, setView] = useState<PaperView>(viewFromTourFocus(tourView, tourRowIndex) ?? { mode: 'page' });
  const [metrics, setMetrics] = useState<PaperMetrics | null>(null);
  const building = snapshot.buildings.find(b => b.id === selected);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    return openPaperDialog(dialog, openerRef.current, () => returnFocusRef.current);
  }, []);

  useLayoutEffect(() => {
    const next = viewFromTourFocus(tourView, tourRowIndex);
    if (next) setView(next);
  }, [tourView, tourRowIndex]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const page = pageRef.current;
    if (!viewport || !page) return;
    const measure = () => setMetrics(previous => {
      const next = readPaperMetrics(viewport, page);
      return samePaperMetrics(previous, next) ? previous : next;
    });
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    observer?.observe(viewport);
    observer?.observe(page);
    let cancelled = false;
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    void fonts?.ready?.then(() => { if (!cancelled) measure(); });
    return () => { cancelled = true; observer?.disconnect(); };
  }, [selected, tourView, tourRowIndex, tourUnitId]);

  useLayoutEffect(() => {
    if (view.mode !== 'row') return;
    const viewport = viewportRef.current;
    const row = pageRef.current?.querySelector<HTMLElement>('.is-tour-row');
    if (!viewport || !row) return;
    const rowBox = row.getBoundingClientRect();
    const viewBox = viewport.getBoundingClientRect();
    viewport.scrollTop += rowBox.top + rowBox.height / 2 - (viewBox.top + viewBox.height / 2);
    viewport.scrollLeft = 0;
  }, [view, metrics]);

  if (!building) return null;
  const tasks = getOpenFollowUps(snapshot).filter(f => f.buildingId === building.id);
  const scale = resolvePaperScale(view, metrics);
  const stage = metrics ? { width: Math.ceil(metrics.pageWidth * scale), height: Math.ceil(metrics.pageHeight * scale) } : undefined;
  const markedRow = view.mode === 'row' ? view.rowIndex : null;
  return <dialog ref={dialogRef} className="paper-shell" aria-label="大廈紙本預覽" data-paper-view={view.mode} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="paper-controls" ref={toolbarRef}>
      <label>大廈<select className="paper-controls__select" value={selected} onChange={e => setSelected(e.target.value)}>{snapshot.buildings.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}</select></label>
      <span className="paper-controls__hint">一幢大廈一張表 · A4 直向</span>
      <div className="paper-views" role="group" aria-label="紙本檢視">
        <button type="button" className="paper-view" aria-pressed={view.mode === 'page'} onClick={() => setView({ mode: 'page' })}><Maximize2 size={16} />全頁</button>
        <button type="button" className="paper-view" aria-pressed={view.mode === 'width'} onClick={() => setView({ mode: 'width' })}><MoveHorizontal size={16} />適合寬度</button>
        <button type="button" className="paper-view" onClick={() => setView({ mode: 'zoom', scale: stepZoom(scale, 'in') })}><ZoomIn size={16} />放大</button>
        <button type="button" className="paper-view" onClick={() => setView({ mode: 'zoom', scale: stepZoom(scale, 'out') })}><ZoomOut size={16} />縮小</button>
      </div>
      <button type="button" className="cf-button cf-button--primary" onClick={() => window.print()}><Printer size={17} />列印</button>
      <button type="button" className="cf-icon-button" aria-label="關閉紙本預覽" data-guide="close-paper" autoFocus onClick={onClose}><X /></button>
    </div>
    <div className="paper-viewport" ref={viewportRef} onScroll={event => { const scroller = event.currentTarget; toolbarRef.current?.classList.toggle('is-scrolled', scroller.scrollTop > 0 || scroller.scrollLeft > 0); }}>
      <div className="paper-stage" style={stage}>
        <article className="paper-page" ref={pageRef} style={{ transform: `scale(${scale})` }}><header><span>CareFlow Atlas · 合成示範</span><h1>大廈外展記錄表</h1><p>{building.name} {building.address}</p><small>大廈編號：{building.id}</small></header>
      <div className="paper-fields"><span>到訪日期：________________</span><span>工作員：________________</span><span>外出編號：________________</span><span>紙本編號：________________</span></div>
      <p className="paper-scope">本次範圍：________________ 入口情況：________________ 時間（未知可留空）：________</p>
      <table><thead><tr>{['行號', '樓層／單位', '覆蓋狀態', '觀察／居民原話', '跟進行動／負責人／時間原話'].map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>{Array.from({ length: 10 }, (_, i) => <tr key={i} className={markedRow === i ? 'is-tour-row' : undefined} data-tour-row={markedRow === i ? 'true' : undefined}><td>{i + 1}</td><td /><td /><td /><td /></tr>)}</tbody></table>
      {/* The printed key uses the paper/Excel wording, the same the workbook writes, so the
          sheet and the form are read with one vocabulary. */}
      {/* The same three choices as the entry form; older wordings still import. */}
      <p className="paper-key">覆蓋狀態：{coverageOptionGroups.map(option => option.label).join('／')}。住房判斷（可留空）：{assessmentOptions.map(option => option.label).join('／')}。</p>
      <section><h2>出發前參考</h2>{tasks.length ? <ul>{tasks.slice(0, 3).map(t => <li key={t.observationId}>{snapshot.units.find(u => u.id === t.unitId)?.label ?? '大廈層面'}：{t.action}</li>)}</ul> : <p>暫無已記錄的待跟進事項。</p>}{tasks.length > 3 && <p>另有 {tasks.length - 3} 項，請參閱工作台或 Excel 待跟進頁。</p>}</section>
      <footer>未知不等於無發現。居民原話與工作員判斷分開記；「明年二月」「翌日」先保留原話。<br />回中心後將本表各行新增至 Excel「紙本回錄」，保留紙本編號與行號。此為暫擬表，非機構原表。</footer>
        </article>
      </div>
    </div>
    <div className="paper-dock"><div data-practice="paper" /></div>
  </dialog>;
}

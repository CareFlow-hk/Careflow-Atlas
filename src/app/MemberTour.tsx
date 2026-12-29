import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Compass, ListChecks } from 'lucide-react';
import { useAccount } from '../auth/accountContext';
import type { OutreachSnapshot } from '../domain/types';
import {
  LAST_STEP, TOUR_STEPS, absorb, back, createProgress, read, restart, rowDone, skip, tick,
  type TourFacts, type TourProgress, type TourReading,
} from './memberTourSteps';
import { instruction, TOUR_COPY, TOUR_LABELS, type Cue } from './memberTourCopy';
import { TourFieldGuide } from './TourFieldGuide';
import './memberTour.css';

export interface TourProps {
  snapshot?: OutreachSnapshot;
  facts: TourFacts;
  floating: boolean;
  guide: number;
  replay: () => void;
  imported?: OutreachSnapshot;
  paused?: boolean;
}

const useLayout = typeof document === 'undefined' ? useEffect : useLayoutEffect;
const clamp = (n: number, max: number) => Math.max(10, Math.min(n, max - 10));

/** Re-evaluate hints when a nested control changes without a workspace write.
 * Only the tour state machine can mark an exercise complete. */
function useCoach(reading: TourReading | undefined, visible: boolean, inline: boolean) {
  const card = useRef<HTMLElement>(null);
  const [cue, setCue] = useState<Cue>();
  useLayout(() => {
    const node = card.current;
    if (!node || !visible || !reading) return;
    const step = TOUR_STEPS[reading.progress.step];
    let marked: HTMLElement | null = null;
    let frame = 0;
    function position() {
      frame = 0;
      if (!node || !reading) return;
      const current = instruction(step, reading, selector => !!document.querySelector(selector));
      setCue(old => old?.selector === current.selector && old.detail === current.detail ? old : current);
      const target = current.selector ? document.querySelector<HTMLElement>(current.selector) : null;
      if (target !== marked || (target && !target.classList.contains('practice-focus'))) {
        marked?.classList.remove('practice-focus');
        marked = target;
        if (target) {
          target.classList.add('practice-focus');
          // On a phone the outer sheet scrolls. Its inner list and detail
          // have overflow: visible, even though they scroll on a desktop.
          const sheet = target.closest<HTMLElement>('.cf-mobile-sheet__pane');
          const pane = sheet ?? target.closest<HTMLElement>('.cf-building-content, .building-list, .fp-editor-dock');
          if (pane && !target.closest('.cf-record-action, .fp-editor__actions')) {
            const footer = pane.querySelector<HTMLElement>('.cf-record-action, .fp-editor__actions');
            const inset = footer && getComputedStyle(footer).position === 'sticky' ? footer.offsetHeight : 0;
            const box = target.getBoundingClientRect(), clip = pane.getBoundingClientRect();
            if (box.top < clip.top + 6 || box.bottom > clip.bottom - inset - 6) {
              pane.scrollTop += box.top - clip.top - Math.max(8, (clip.height - box.height - inset) / 2);
            }
          }
        }
      }
      if (inline) { node.style.visibility = ''; return; }
      const vw = window.innerWidth, vh = window.innerHeight;
      const width = node.offsetWidth, height = node.offsetHeight;
      // The submit button shares a row with the search field. Keep the
      // entire dock clear, including when a result changes its height.
      const dock = document.querySelector('.fp-editor-dock')?.getBoundingClientRect();
      const rect = dock ?? target?.getBoundingClientRect();
      let left = (vw - width) / 2, top = 86;
      if (reading.facts.floating) {
        const right = rect ? rect.left > vw / 2 : true;
        const preferred = rect ? right ? rect.left - width - 18 : rect.right + 18 : 20;
        left = preferred >= 8 && preferred + width < vw - 8 ? preferred : right ? 16 : vw - width - 16;
        top = rect ? rect.top + (rect.height - height) / 2 : 94;
        if (rect && left < rect.right + 8 && left + width > rect.left - 8) {
          top = rect.top >= height + 24 ? rect.top - height - 12 : rect.bottom + 12;
          if (top + height > vh - 10) top = 12;
        }
      } else {
        const sheet = document.querySelector('.cf-mobile-sheet')?.getBoundingClientRect();
        const limit = dock?.top ?? sheet?.top ?? vh;
        top = Math.min(limit - height - 12, Math.max(74, limit - height - 28));
        if (dock || step === 'settings') top = dock ? 12 : vh - height - 90;
        if (!dock && rect && !target?.closest('.cf-mobile-sheet__pane') && rect.top < top + height + 8 && rect.bottom > top - 8) top = rect.top < vh / 2 ? rect.bottom + 12 : rect.top - height - 12;
      }
      const menu = document.querySelector('.account-menu[open] .account-menu__list')?.getBoundingClientRect();
      if (menu) {
        if (reading.facts.floating && menu.left > width + 28) left = menu.left - width - 16;
        else top = Math.max(top, menu.bottom + 10);
      }
      // On a very short landscape viewport the account menu takes priority.
      const cramped = dock && dock.top < height + 12 && !reading.facts.floating;
      node.style.visibility = cramped || (menu && left + width > menu.left && menu.bottom + height + 20 > vh) ? 'hidden' : '';
      node.style.left = clamp(left, vw - width) + 'px';
      node.style.top = clamp(top, vh - height) + 'px';
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(position); };
    position();
    const resizer = new ResizeObserver(schedule);
    resizer.observe(node);
    const dock = document.querySelector('.fp-editor-dock');
    if (dock) resizer.observe(dock);
    const observer = new MutationObserver(schedule);
    const app = document.querySelector('.authenticated-workspace');
    if (app) observer.observe(app, { childList: true, attributes: true, attributeFilter: ['open', 'aria-pressed', 'disabled', 'data-placement'], subtree: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('transitionend', schedule, true);
    return () => {
      marked?.classList.remove('practice-focus');
      observer.disconnect(); resizer.disconnect(); cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('transitionend', schedule, true);
    };
  }, [reading, visible, inline]);
  return { card, cue };
}

export function MemberTour({ snapshot, facts, floating, guide, replay, imported, paused }: TourProps) {
  const account = useAccount();
  const [progress, setProgress] = useState<TourProgress | undefined>(() => snapshot && createProgress(snapshot));
  const [display, setDisplay] = useState<'open' | 'mini' | 'hidden'>(guide ? 'open' : 'hidden');
  const [listOpen, setListOpen] = useState(false);
  // Hold the field hint across an orientation change, just like the draft.
  const [recordField, setRecordField] = useState(0);
  const [workbookField, setWorkbookField] = useState(0);
  useLayout(() => { if (!facts.editorOpen) setRecordField(0); }, [facts.editorOpen]);
  useLayout(() => { setWorkbookField(0); }, [facts.importOpen, facts.importPreviewed]);
  const ctx = useMemo(() => snapshot && { snapshot, facts }, [snapshot, facts]);
  const reading = useMemo(() => ctx && progress && read(progress, ctx), [ctx, progress]);
  const step = progress?.step ?? 0;
  const key = TOUR_STEPS[step];
  const seenGuide = useRef(guide);
  const deferred = paused || facts.editorOpen || facts.importOpen || facts.settingsOpen;
  useEffect(() => {
    if (!ctx || paused) return;
    const changing = guide !== seenGuide.current && !deferred;
    if (changing) {
      seenGuide.current = guide;
      setDisplay('open'); setListOpen(false);
    }
    setProgress(current => {
      const base = current ?? createProgress(ctx.snapshot);
      // Rebase before testing completion. A merged workbook must not count as
      // adding a building or saving a visit by hand, even for a single render.
      const clean = imported ? absorb(base, imported) : base;
      if (changing) return restart(clean, ctx);
      return display === 'open' ? tick(clean, ctx) : clean;
    });
  }, [ctx, imported, paused, guide, deferred, display]);

  const form = facts.importOpen ? 'workbook' : facts.editorOpen && (floating || facts.sheetSnap === 'expanded') ? 'record' : undefined;
  const slot = form ?? (facts.settingsOpen ? 'settings' : !floating && facts.sheetSnap === 'expanded' ? 'sheet' : undefined);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayout(() => {
    setHost(slot ? document.querySelector<HTMLElement>(`[data-practice="${slot}"]`) : null);
  }, [slot, floating]);
  const inline = !!slot && host?.dataset.practice === slot;
  const show = display === 'open' && !form && !paused && (!slot || inline);
  const { card, cue } = useCoach(reading, show, inline);
  useLayout(() => {
    const el = card.current;
    if (!show || inline || !el?.showPopover) return;
    if (!el.matches(':popover-open')) el.showPopover();
    return () => { if (el.isConnected && el.matches(':popover-open')) el.hidePopover(); };
  }, [card, show, inline]);

  if (!ctx || !progress || !reading || display === 'hidden' || paused) return null;
  const mini = display === 'mini';
  const collapse = () => { setDisplay('mini'); setListOpen(false); };
  if (form && inline && host) {
    if (mini) return null;
    const kind = form === 'record' ? form : facts.importPreviewed ? 'review' : 'workbook';
    return createPortal(<TourFieldGuide key={kind} kind={kind} onHide={collapse}
      index={kind === 'record' ? recordField : workbookField}
      setIndex={kind === 'record' ? setRecordField : setWorkbookField} />, host);
  }
  const hint = cue?.detail ?? instruction(key, reading, () => false).detail;
  const locked = facts.importOpen || facts.editorOpen;
  const move = (next: TourProgress) => { setListOpen(false); setProgress(next); };
  const content = mini ? <button type="button" className="member-tour__chip" onClick={() => setDisplay('open')}>
    <Compass size={16} />{TOUR_LABELS.reopen}</button> :
    <section ref={card} className={`member-tour${floating ? '' : ' is-phone'}${inline ? ' is-embedded' : ''}`}
      aria-label={TOUR_LABELS.guide} popover={!inline && (typeof HTMLElement === 'undefined' || 'showPopover' in HTMLElement.prototype) ? 'manual' : undefined}>
      <header>
        <strong><Compass size={17} aria-hidden="true" />{TOUR_COPY[key].title}</strong>
        <span>{TOUR_LABELS.step(step, TOUR_STEPS.length)}</span>
      </header>
      <div className="member-tour__pips" aria-hidden="true">{TOUR_STEPS.map((id, i) =>
        <i key={id} className={i === step ? 'current' : rowDone(id, reading) ? 'done' : ''} />)}</div>
      <p aria-live="polite">{hint}</p>
      <ol className="member-tour__rows" hidden={!listOpen}>
        {TOUR_STEPS.map((id, i) => <li key={id} data-tour-step={id} data-tour-done={String(rowDone(id, reading))} aria-current={i === step ? 'step' : undefined}>
          {rowDone(id, reading) ? <Check size={14} /> : i + 1} {TOUR_COPY[id].title}</li>)}
      </ol>
      <footer>
        {step < LAST_STEP ? <>
          <button type="button" disabled={locked || step === 0} onClick={() => move(back(progress, ctx))}>{TOUR_LABELS.back}</button>
          <button type="button" disabled={locked} onClick={() => move(skip(progress, ctx))}>{reading.done ? '繼續' : TOUR_LABELS.skip}</button>
          <button type="button" onClick={collapse}>{TOUR_LABELS.collapse}</button>
          <button type="button" className="member-tour__list" aria-expanded={listOpen} onClick={() => setListOpen(!listOpen)}>
            <ListChecks size={15} />{listOpen ? TOUR_LABELS.hideRows : TOUR_LABELS.rows}
          </button>
        </> : <>
          <button type="button" className="is-primary" onClick={() => { setDisplay('hidden'); if (facts.settingsOpen) account?.closeSettings?.(); }}>{TOUR_LABELS.keepExploring}</button>
          <button type="button" onClick={replay}>{TOUR_LABELS.replay}</button>
          <button type="button" onClick={() => account?.logout()}>{TOUR_LABELS.endTrial}</button>
        </>}
      </footer>
    </section>;
  if (typeof document === 'undefined') return content;
  if (slot && !inline) return null;
  return createPortal(content, inline && host ? host : document.body);
}

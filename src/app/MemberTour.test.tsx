import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OutreachSnapshot } from '../domain/types';
import { MemberTour } from './MemberTour';
import { TOUR_COPY, TOUR_LABELS, TOUR_NOTES } from './memberTourCopy';
import { NO_FACTS, TOUR_STEPS, createProgress, read, rowDone, type TourFacts, type TourStepId } from './memberTourSteps';

/**
 * What the practice card is allowed to be. The card is rendered to static markup, so the
 * effects that measure the screen and open the popover do not run; what is asserted here is
 * the part that must not drift: it is a labelled card rather than a dialog, it prints the
 * step counter, it lists the nine rows with the ticks the step module decided, its first
 * button is a footer button, and its phone wording never asks for a mouse.
 *
 * The live behaviour (popover order above a dialog, placement, real advancement) is covered
 * by the browser walkthrough, not by this file.
 */
const flags = { isSynthetic: true as const, provisional: true as const };
const at = '2026-01-05T02:00:00.000Z';

function demo(): OutreachSnapshot {
  return {
    schemaVersion: '0.1-demo', isSynthetic: true, notice: '合成示例',
    buildings: [], floors: [], units: [], households: [], people: [], householdMemberships: [], householdResidences: [], memberships: [],
    visits: [{ ...flags, id: 'v1', occurredAt: at, recordedAt: at, workerName: '合成工作員' }],
    observations: [],
  };
}

const renderWith = (snapshot: OutreachSnapshot | undefined, over: Partial<TourFacts> = {}) => {
  const facts = { ...NO_FACTS, ...over };
  return renderToStaticMarkup(
    <MemberTour snapshot={snapshot} facts={facts} floating={facts.floating} guide={1} replay={() => undefined} imported={undefined} />,
  );
};
const render = (over: Partial<TourFacts> = {}) => renderWith(demo(), over);

const rows = (html: string) =>
  Object.fromEntries([...html.matchAll(/data-tour-step="([A-Za-z]+)" data-tour-done="(true|false)"/g)].map(match => [match[1], match[2]]));

const everyLine = (fn: (line: string, step: TourStepId) => void) => {
  for (const step of TOUR_STEPS) {
    fn(TOUR_COPY[step].title, step);
    for (const line of TOUR_COPY[step].hint) fn(line, step);
    for (const line of TOUR_COPY[step].phone ?? []) fn(line, step);
  }
};

describe('the practice card', () => {
  it('renders nothing until there is a workspace to read', () => {
    expect(renderWith(undefined)).toBe('');
  });

  it('does not reopen on a same-network reload without a guide signal', () => {
    const html = renderToStaticMarkup(<MemberTour snapshot={demo()} facts={NO_FACTS} floating guide={0} replay={() => undefined} />);
    expect(html).toBe('');
  });

  it('is a labelled card, not a dialog that would block the workspace', () => {
    const html = render();
    expect(html).toContain('<section');
    expect(html).toContain(`aria-label="${TOUR_LABELS.guide}"`);
    expect(html).not.toContain('<dialog');
    // A manual popover: it never takes focus and never light-dismisses.
    expect(html).toContain('popover="manual"');
  });

  it('prints the step counter and lists the nine rows with the ticks the module decided', () => {
    const snapshot = demo();
    const facts = { ...NO_FACTS };
    const html = renderWith(snapshot, facts);
    expect(html).toContain(TOUR_LABELS.step(0, TOUR_STEPS.length));

    const expected = Object.fromEntries(
      TOUR_STEPS.map(key => [key, String(rowDone(key, read(createProgress(snapshot), { snapshot, facts })))]),
    );
    expect(rows(html)).toEqual(expected);
    expect(Object.keys(rows(html))).toHaveLength(TOUR_STEPS.length);
  });

  it('keeps its first button in the footer, so nothing under the card can be mistaken for it', () => {
    const html = render();
    expect(html.indexOf('<button')).toBeGreaterThan(html.indexOf('data-tour-step='));
    expect(html).not.toMatch(/<button[^>]*hidden/);
  });

  it('locks navigation while a form is open, and says why', () => {
    const locked = render({ editorOpen: true, floating: false, sheetSnap: 'collapsed' });
    expect(locked).toMatch(/<button[^>]*disabled[^>]*>上一步/);
    expect(locked).toMatch(/<button[^>]*disabled[^>]*>跳過/);
    expect(locked).toContain(TOUR_NOTES.editorLocked);

    // On the first row only 「上一步」 has nothing to go back to.
    const open = render();
    expect(open).toMatch(/<button[^>]*disabled[^>]*>上一步/);
    expect(open).not.toMatch(/<button[^>]*disabled[^>]*>跳過/);
  });

  it('never restates the step counter in its copy', () => {
    everyLine(line => expect(line).not.toMatch(/第\s*\d+\s*步/));
    for (const note of Object.values(TOUR_NOTES)) {
      if (typeof note === 'string') expect(note).not.toMatch(/第\s*\d+\s*步/);
    }
  });

  it('never prints an email address', () => {
    everyLine(line => expect(line).not.toContain('@'));
  });

  it('asks for a mouse only on the desktop', () => {
    everyLine((line, step) => {
      if (TOUR_COPY[step].phone?.includes(line)) expect(line).not.toMatch(/右鍵|懸停|hover/i);
    });
    // The desktop manual row does place the footprint with a right-click, so it must say so;
    // the phone row for the same step must not.
    expect(TOUR_COPY.addManual.hint.join('')).toContain('右鍵');
    expect((TOUR_COPY.addManual.phone ?? []).join('')).not.toContain('右鍵');
    // The card only prints the row it is on, so the rendered phone card is checked as it is.
    expect(render({ floating: false })).not.toContain('右鍵');
  });

  it('has wording for every row the module can show, and no row without it', () => {
    expect(Object.keys(TOUR_COPY).sort()).toEqual([...TOUR_STEPS].sort());
    everyLine(line => expect(line.trim().length).toBeGreaterThan(0));
  });
});

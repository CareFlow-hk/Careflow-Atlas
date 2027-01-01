import { describe, expect, it } from 'vitest';
import { getOpenFollowUps, recordFollowUpEvent, withdrawObservation, type Observation, type OutreachSnapshot } from './types';
import { openTaskTextByBuilding } from './taskSearch';

/*
 * The search box may look at task wording only for the tasks 待跟進 already lists.
 * A withdrawn record, a task closed in the app and blank wording must stay out.
 */
const flags = { isSynthetic: true as const, provisional: true as const };
const operator = { accountId: 'acct-1', name: '合成操作員' };

function scene(observations: Observation[]): OutreachSnapshot {
  return {
    schemaVersion: '0.1-demo', isSynthetic: true, notice: '合成示例',
    buildings: [
      { ...flags, id: 'b1', name: '合成大廈', address: '合成地址一', coordinates: { lng: 114.14, lat: 22.28 }, layoutDeclared: true },
      { ...flags, id: 'b2', name: '另一大廈', address: '合成地址二', coordinates: { lng: 114.15, lat: 22.29 }, layoutDeclared: true },
    ],
    floors: [{ ...flags, id: 'f1', buildingId: 'b1', level: 1, label: '1F' }],
    units: [{ ...flags, id: 'u1', buildingId: 'b1', floorId: 'f1', label: 'A室' }],
    households: [], people: [], householdMemberships: [], householdResidences: [], memberships: [],
    visits: [{ ...flags, id: 'v1', occurredAt: '2026-01-05T02:00:00.000Z', recordedAt: '2026-01-05T02:00:00.000Z', workerName: '合成工作員' }],
    observations,
  };
}

const record = (id: string, buildingId: string, extra: Partial<Observation> = {}): Observation => ({
  ...flags, id, visitId: 'v1', buildingId, occurredAt: '2026-01-05T02:00:00.000Z',
  recordedAt: '2026-01-05T02:00:00.000Z', workerName: '合成工作員', coverage: 'VISITED_NO_FINDING', evidence: [],
  followUp: { action: '再次上門派發資料', status: 'OPEN' }, ...extra,
});

describe('openTaskTextByBuilding', () => {
  it('groups action, assignee, category and timing note by building', () => {
    const snapshot = scene([
      record('o1', 'b1', { followUp: { action: '再次上門派發資料', status: 'OPEN', assignee: '合成同事', category: 'SERVICE_INVITATION', timingNote: '下星期三再訪' } }),
      record('o2', 'b1', { followUp: { action: '補交申請表', status: 'OPEN' } }),
      record('o3', 'b2', { followUp: { action: '轉介跟進', status: 'OPEN' } }),
    ]);

    expect(openTaskTextByBuilding(snapshot).get('b1')).toEqual(['再次上門派發資料', '合成同事', 'SERVICE_INVITATION', '下星期三再訪', '補交申請表']);
    expect(openTaskTextByBuilding(snapshot).get('b2')).toEqual(['轉介跟進']);
  });

  it('leaves blank wording out so an empty task cannot match every query', () => {
    const snapshot = scene([record('o1', 'b1', { followUp: { action: '  ', status: 'OPEN', assignee: ' ', timingNote: '' } })]);

    expect(openTaskTextByBuilding(snapshot).get('b1')).toEqual([]);
  });

  it('says nothing about a building with no open task', () => {
    const snapshot = scene([record('o1', 'b1', { followUp: undefined })]);

    expect(getOpenFollowUps(snapshot)).toHaveLength(0);
    expect(openTaskTextByBuilding(snapshot).has('b1')).toBe(false);
  });

  it('forgets a task closed in the app', () => {
    const before = scene([record('o1', 'b1')]);
    const after = recordFollowUpEvent(before, { id: 'e1', observationId: 'o1', action: 'DONE', at: '2026-01-06T02:00:00.000Z', operator });

    expect(openTaskTextByBuilding(before).get('b1')).toEqual(['再次上門派發資料']);
    expect(openTaskTextByBuilding(after).has('b1')).toBe(false);
  });

  it('forgets a withdrawn record', () => {
    const snapshot = scene([withdrawObservation(record('o1', 'b1'), operator, '2026-01-06T02:00:00.000Z')]);

    expect(openTaskTextByBuilding(snapshot).has('b1')).toBe(false);
  });

  it('does not mutate the snapshot', () => {
    const snapshot = scene([record('o1', 'b1')]);
    const before = JSON.stringify(snapshot);

    openTaskTextByBuilding(snapshot);

    expect(JSON.stringify(snapshot)).toBe(before);
  });
});

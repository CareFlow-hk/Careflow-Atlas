import { getOpenFollowUps, type OutreachSnapshot } from './types';
import type { TaskTextByBuilding } from './buildingSearch';

/**
 * What a building's open follow-up tasks say, for the search box.
 *
 * Only open tasks go in: the very set 待跟進 lists, so a withdrawn record, a
 * corrected-away record and a task closed in the app cannot be found by wording
 * they no longer carry. Nothing here is new to the reader — action, assignee,
 * category and timing note are already on that tab — so searching cannot show
 * more than the tab already shows. Blank wording is left out so an empty task
 * never matches every query.
 */
export function openTaskTextByBuilding(snapshot: OutreachSnapshot): TaskTextByBuilding {
  const byBuilding = new Map<string, string[]>();
  for (const task of getOpenFollowUps(snapshot)) {
    const texts = byBuilding.get(task.buildingId) ?? [];
    for (const wording of [task.action, task.assignee, task.category, task.timingNote]) {
      const trimmed = wording?.trim();
      if (trimmed) texts.push(trimmed);
    }
    byBuilding.set(task.buildingId, texts);
  }
  return byBuilding;
}

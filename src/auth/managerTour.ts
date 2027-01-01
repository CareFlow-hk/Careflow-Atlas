import { getOpenFollowUps, type OutreachSnapshot } from '../domain/types';

/**
 * 管理员可选的六屏导览，以及虚构团队的练习状态。
 * 只有纯资料和纯函数：页面组件里不留容易走样的规则。
 */

/** 管理员页只会出现的名字：没有账号编号、不读真实名单、没有真实同事。 */
export const PEOPLE = ['示範員工 A', '示範員工 B', '示範員工 C'];

export type TourStep = 'overview' | 'roster' | 'suspend' | 'resume' | 'workspace' | 'closing';
export const TOUR_STEPS: readonly TourStep[] = ['overview', 'roster', 'suspend', 'resume', 'workspace', 'closing'];

/** `demo` 步骤会改变页面显示的示范状态；`info` 步骤只作说明。 */
export interface TourCopy { title: string; body: string; next: string; kind: 'info' | 'demo' }
export const TOUR_COPY: Record<TourStep, TourCopy> = {
  overview: { title: '街區概覽', body: '這裏顯示本頁的大廈、待跟進事項和可用員工，全部使用虛構資料。', next: '按「繼續」查看示範團隊。', kind: 'info' },
  roster: { title: '團隊名單', body: '每行顯示一位示範員工的狀態。這裏只會改變本頁的示範數字。', next: '按「繼續」模擬暫停示範員工 A。', kind: 'info' },
  suspend: { title: '模擬停用', body: '可用人數由 3 變為 2。其他試用者仍可使用，沒有人收到通知。', next: '按「繼續」模擬恢復，看看人數變化。', kind: 'demo' },
  resume: { title: '恢復及角色', body: '現在有 3 人可用。員工可記錄探訪，管理員可查看團隊進度。切換說明不會改變權限。', next: '按「繼續」看看待跟進事項。', kind: 'demo' },
  workspace: { title: '工作台', body: '可按大廈或行動找回待辦，查看分間、負責人及已確認的限期。', next: '按「繼續」返回團隊設定。', kind: 'info' },
  closing: { title: '收尾', body: '重新整理或結束試用會重置本頁。若想開啟更多功能，請與 CareFlow 項目組聯絡。', next: '按「繼續」結束導覽，自由查看示範團隊。', kind: 'info' },
};

/** 某一步要滚进视野的卡片；画面本身就是导览卡时不滚。 */
export const TOUR_TARGET: Record<TourStep, string | undefined> = {
  overview: 'overview', roster: 'roster', suspend: 'roster', resume: 'roster', workspace: undefined, closing: undefined,
};

/** 这一步之后是哪一步；最后一步之后是导览结束。传入 `null` 表示从第一步开始。 */
export function stepAfter(step: TourStep | null): TourStep | null {
  if (!step) return TOUR_STEPS[0];
  const index = TOUR_STEPS.indexOf(step);
  return index + 1 < TOUR_STEPS.length ? TOUR_STEPS[index + 1] : null;
}

/** 上一步是哪一步；第一步和未开始的导览都停在原地。 */
export function stepBefore(step: TourStep | null): TourStep | null {
  if (!step) return null;
  const index = TOUR_STEPS.indexOf(step);
  return index > 0 ? TOUR_STEPS[index - 1] : step;
}

export interface Practice { paused: string[]; feedback?: { name: string; resuming: boolean } }

export function feedbackFor(name: string, resuming: boolean) {
  return `${name} 已在此頁${resuming ? '恢復' : '暫停'}。其他人仍可正常使用。`;
}

/** 模拟开关：只在本页的两张名单之间移动一个名字，别处都不变。 */
export function togglePractice(state: Practice, name: string): Practice {
  const resuming = state.paused.includes(name);
  return {
    paused: resuming ? state.paused.filter(item => item !== name) : [...state.paused, name],
    feedback: { name, resuming },
  };
}

/**
 * 导览某一步显示的示范状态。导览从不写入使用者自己的开关：3 → 2 → 3 属于示范，
 * 所以后退、重看或退出都会还原成他们自己设的状态。
 */
export function demoPractice(step: TourStep | null): Practice {
  if (step === 'suspend') return { paused: [PEOPLE[0]], feedback: { name: PEOPLE[0], resuming: false } };
  if (step === 'resume') return { paused: [], feedback: { name: PEOPLE[0], resuming: true } };
  return { paused: [] };
}

/** 概览数字，按工作台同一把尺算：每幢大厦有几条未结的待办。 */
export function districtPicture(snapshot: OutreachSnapshot | undefined) {
  const tasks = snapshot ? getOpenFollowUps(snapshot) : [];
  const withTasks = snapshot ? snapshot.buildings.filter(building => tasks.some(task => task.buildingId === building.id)).length : 0;
  return { buildings: snapshot?.buildings.length ?? 0, tasks: tasks.length, withTasks };
}

/** 工作台那样列出的一条待办，读的是本页自己内存里的副本。 */
export function taskPicture(snapshot: OutreachSnapshot | undefined) {
  const tasks = snapshot ? getOpenFollowUps(snapshot) : [];
  const task = tasks.find(item => item.unitId && item.assignee && item.dueDate) ?? tasks[0];
  if (!snapshot || !task) return undefined;
  const unit = task.unitId ? snapshot.units.find(item => item.id === task.unitId) : undefined;
  const floor = task.floorId ? snapshot.floors.find(item => item.id === task.floorId) : undefined;
  return {
    action: task.action,
    building: snapshot.buildings.find(item => item.id === task.buildingId)?.name ?? '—',
    place: unit?.label ?? floor?.label ?? '整幢大廈',
    assignee: task.assignee || '未填負責人',
    due: task.dueDate || '未填限期',
  };
}

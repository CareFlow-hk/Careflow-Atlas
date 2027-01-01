import { describe, expect, it } from 'vitest';
import { districtDemo } from '../data/districtDemo';
import { getCoverageSummary, getOpenFollowUps } from '../domain/types';
import {
  PEOPLE, TOUR_COPY, TOUR_STEPS, TOUR_TARGET, demoPractice, districtPicture, feedbackFor, stepAfter, stepBefore,
  taskPicture, togglePractice,
} from './managerTour';

/** 管理员试用页的规则：六屏导览、3 → 2 → 3 的示范状态、街区数字口径（docs/TRIAL_MANAGER_HANDOFF.md）。 */

describe('六屏管理员导览', () => {
  it('顺序和标题与交接文档一致，模拟操作只有第 3、4 屏', () => {
    expect(TOUR_STEPS).toEqual(['overview', 'roster', 'suspend', 'resume', 'workspace', 'closing']);
    expect(TOUR_STEPS.map(step => TOUR_COPY[step].title)).toEqual(['街區概覽', '團隊名單', '模擬停用', '恢復及角色', '工作台', '收尾']);
    expect(TOUR_STEPS.filter(step => TOUR_COPY[step].kind === 'demo')).toEqual(['suspend', 'resume']);
  });

  it('每一步只教人按「繼續」，不要求输入、点名或进入真实管理界面', () => {
    for (const step of TOUR_STEPS) expect(TOUR_COPY[step].next).toMatch(/^按「繼續」/);
    expect(TOUR_COPY.closing.next).toContain('結束導覽');
  });

  it('只能一步步前进：最后一步之后结束，第一步不能后退', () => {
    expect(stepAfter(null)).toBe('overview');
    expect(TOUR_STEPS.map(stepAfter)).toEqual(['roster', 'suspend', 'resume', 'workspace', 'closing', null]);
    expect(TOUR_STEPS.map(stepBefore)).toEqual(['overview', 'overview', 'roster', 'suspend', 'resume', 'workspace']);
    expect(stepBefore(null)).toBeNull();
  });

  it('定位只在讲解街区、团队和角色时把对应的卡片滚进视野', () => {
    expect(TOUR_STEPS.map(step => TOUR_TARGET[step])).toEqual(['overview', 'roster', 'roster', 'roster', undefined, undefined]);
  });
});

describe('团队示范的模拟状态', () => {
  it('3 → 2 → 3 属于示范：后退、重看、退出都不改写用户自己的练习状态', () => {
    expect(demoPractice(null)).toEqual({ paused: [] });
    expect(demoPractice('overview')).toEqual({ paused: [] });
    expect(demoPractice('roster')).toEqual({ paused: [] });
    expect(demoPractice('suspend')).toEqual({ paused: [PEOPLE[0]], feedback: { name: PEOPLE[0], resuming: false } });
    expect(demoPractice('resume')).toEqual({ paused: [], feedback: { name: PEOPLE[0], resuming: true } });
    expect(demoPractice('workspace')).toEqual({ paused: [] });
    expect(demoPractice('closing')).toEqual({ paused: [] });
    // 每次都算出新对象：导览里改过的示范状态不会漏到下一步或用户自己的状态里。
    const shown = demoPractice('suspend');
    shown.paused.push('別人');
    expect(demoPractice('suspend')).toEqual({ paused: [PEOPLE[0]], feedback: { name: PEOPLE[0], resuming: false } });
    expect(demoPractice('resume')).toEqual({ paused: [], feedback: { name: PEOPLE[0], resuming: true } });
  });

  it('模拟停用／恢复只在本页移动一个名字，并在同一行留下反馈', () => {
    const start = { paused: [] };
    const off = togglePractice(start, PEOPLE[0]);
    expect(off).toEqual({ paused: [PEOPLE[0]], feedback: { name: PEOPLE[0], resuming: false } });
    expect(start).toEqual({ paused: [] });
    expect(togglePractice(off, PEOPLE[0])).toEqual({ paused: [], feedback: { name: PEOPLE[0], resuming: true } });
    expect(togglePractice(off, PEOPLE[2]).paused).toEqual([PEOPLE[0], PEOPLE[2]]);
    expect(feedbackFor(PEOPLE[0], false)).toBe('示範員工 A 已在此頁暫停。其他人仍可正常使用。');
    expect(feedbackFor(PEOPLE[0], true)).toBe('示範員工 A 已在此頁恢復。其他人仍可正常使用。');
  });

  it('名单只有三个虚构名字，没有任何账号编号', () => {
    expect(PEOPLE).toEqual(['示範員工 A', '示範員工 B', '示範員工 C']);
  });
});

describe('街区数字与工作台同口径', () => {
  it('待跟进事项数与有待办的大厦数分开，后者等于工作台的「幢待跟进」', () => {
    const picture = districtPicture(districtDemo);
    const workbench = districtDemo.buildings.filter(building => getCoverageSummary(districtDemo, building.id).followUps > 0).length;
    expect(picture.buildings).toBe(districtDemo.buildings.length);
    expect(picture.tasks).toBe(getOpenFollowUps(districtDemo).length);
    expect(picture.withTasks).toBe(workbench);
    expect(picture.withTasks).toBeLessThanOrEqual(picture.tasks);
    expect(districtPicture(undefined)).toEqual({ buildings: 0, tasks: 0, withTasks: 0 });
  });

  it('工作台一屏列出的是本区一条待办：大廈、分間、負責人、限期', () => {
    const picture = taskPicture(districtDemo);
    expect(picture).toBeDefined();
    expect(districtDemo.buildings.map(building => building.name)).toContain(picture!.building);
    expect(picture!.place).not.toBe('');
    expect(picture!.assignee).not.toBe('');
    expect(picture!.due).not.toBe('');
    expect(taskPicture({ ...districtDemo, observations: [] })).toBeUndefined();
    expect(taskPicture(undefined)).toBeUndefined();
  });
});

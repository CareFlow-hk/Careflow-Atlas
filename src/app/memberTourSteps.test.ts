/*
 * 员工导览的 28 屏模型、逐屏文案与逐屏准备计划。
 *
 * 这里守的是三件事：
 *  1. 28 屏文案逐字等于 `docs/TRIAL_MEMBER_HANDOFF.md` 的逐屏脚本表（繁体原文，不改写）；
 *  2. 进度显示章与步，首屏没有「开始」，前进动作只有「繼續 →」；
 *  3. 每一屏的准备计划都是「绝对状态」而且只摆画面——不点真实控件、不列印／下载／选文件，
 *     所以返回、重看、快速连按都不会留下第二份示范记录。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { districtDemo } from '../data/districtDemo';
import { TOUR_LABELS, TOUR_SCREEN_COPY, TOUR_SCREEN_COUNT, tourProgressLabel } from './memberTourCopy';
import { cloneWorkspaceSnapshot } from './memberTourHost';
import {
  LAST_SCREEN, TOUR_CHAPTERS, TOUR_SCREENS, nextScreenIndex, previousScreenIndex,
  tourProgress, tourScreenAt, tourScreenById, type TourScreenId,
} from './memberTourSteps';
import { TOUR_STAGE_PLANS, tourStagePlan, tourStageReady, type TourAction, type TourProbe } from './memberTourStage';
import { TOUR_IDS, applyTourPreset, tourPresetReady, type WorkspaceSnapshot } from './tourScenario';

const TODAY = '2026-11-03';

/** 文档里的逐屏脚本表：`### 建议的逐屏脚本` 之后的第一张表，共 28 行。 */
function docRows(): { number: string; feature: string; next: string }[] {
  const path = fileURLToPath(new URL('../../docs/TRIAL_MEMBER_HANDOFF.md', import.meta.url));
  const lines = readFileSync(path, 'utf8').split('\n');
  const start = lines.findIndex(line => line.trim() === '### 建议的逐屏脚本');
  expect(start).toBeGreaterThan(-1);
  const rows: { number: string; feature: string; next: string }[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('### ')) break;
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map(cell => cell.trim());
    if (cells.length < 5) continue;
    if (!/^\d{2}\s/.test(cells[1])) continue;
    rows.push({ number: cells[1].slice(0, 2), feature: cells[2], next: cells[3] });
  }
  return rows;
}

/** 只执行计划里的「套示范数据」动作：导览在浏览器里也是这样一件一件摆画面。 */
function walk(start: WorkspaceSnapshot, indexes: readonly number[]): WorkspaceSnapshot {
  let snapshot = start;
  for (const index of indexes) {
    for (const action of tourStagePlan(index).actions) {
      if (action.kind !== 'preset') continue;
      snapshot = applyTourPreset(snapshot, action.preset, { today: TODAY });
      expect(tourPresetReady(snapshot, action.preset)).toBe(true);
    }
  }
  return snapshot;
}

const ALL = TOUR_SCREENS.map(screen => screen.index);
const demoRecords = (snapshot: WorkspaceSnapshot) => snapshot.observations.filter(row => row.id === TOUR_IDS.observation);

describe('员工导览的 28 屏模型', () => {
  it('有 28 屏、6 章，章内步数与章节表一致', () => {
    expect(TOUR_SCREENS).toHaveLength(28);
    expect(TOUR_SCREEN_COUNT).toBe(28);
    expect(TOUR_CHAPTERS).toHaveLength(6);
    expect(TOUR_CHAPTERS.flatMap(chapter => chapter.screens)).toHaveLength(28);
    TOUR_SCREENS.forEach((screen, index) => {
      expect(screen.index).toBe(index);
      const chapter = TOUR_CHAPTERS[screen.chapter - 1];
      expect(chapter.screens[screen.step - 1]).toBe(screen.id);
      expect(screen.steps).toBe(chapter.screens.length);
    });
  });

  it('进度显示章与步，例如「1 / 6 章 · 第 2 步」', () => {
    expect(tourProgressLabel(1, 6, 2)).toBe('1 / 6 章 · 第 2 步');
    expect(tourProgress(0).label).toBe('1 / 6 章 · 第 1 步');
    expect(tourProgress(1).label).toBe('1 / 6 章 · 第 2 步');
    expect(tourProgress(LAST_SCREEN).label).toBe('6 / 6 章 · 第 2 步');
    expect(tourProgress(LAST_SCREEN)).toMatchObject({ chapter: 6, chapters: 6, step: 2, steps: 2 });
  });

  it('首屏没有上一屏，最后一屏的「繼續」结束导览', () => {
    expect(previousScreenIndex(0)).toBeUndefined();
    expect(nextScreenIndex(0)).toBe(1);
    expect(nextScreenIndex(LAST_SCREEN)).toBeUndefined();
    expect(tourScreenAt(LAST_SCREEN).id).toBe('wrap-up');
    expect(() => tourScreenAt(-1)).toThrow();
    expect(() => tourScreenAt(28)).toThrow();
    expect(tourScreenById('review').index).toBe(5);
  });

  it('信息屏与预设操作屏都有；停靠槽只用到约定的七种', () => {
    const kinds = new Set(TOUR_SCREENS.map(screen => screen.kind));
    expect(kinds).toEqual(new Set(['info', 'demo']));
    const slots = new Set(TOUR_SCREENS.map(screen => screen.slot).filter(Boolean));
    for (const slot of slots) expect(['sheet', 'paper', 'workbook', 'record', 'structure', 'add', 'settings']).toContain(slot);
    expect(tourScreenById('paper-page').slot).toBe('paper');
    expect(tourScreenById('review').slot).toBe('workbook');
    expect(tourScreenById('add-manual').slot).toBe('add');
    expect(tourScreenById('split').slot).toBe('structure');
    expect(tourScreenById('coverage').slot).toBe('record');
    expect(tourScreenById('settings').slot).toBe('settings');
    expect(tourScreenById('wrap-up').slot).toBe('settings');
    // 工作台首屏没有专用槽：卡片退回当前对话框／手机面板／页面本身。
    expect(tourScreenById('workbench').slot).toBeUndefined();
  });
});

describe('28 屏文案逐字采用文档', () => {
  const rows = docRows();

  it('文档表里有 28 行，编号 01–28', () => {
    expect(rows).toHaveLength(28);
    expect(rows.map(row => row.number)).toEqual(ALL.map(index => String(index + 1).padStart(2, '0')));
  });

  it('每一屏的两句都与文档逐字相同（功能是做什么＋按「繼續」接下来看什么）', () => {
    TOUR_SCREENS.forEach((screen, index) => {
      expect(screen.copy.feature).toBe(rows[index].feature);
      expect(screen.copy.next).toBe(rows[index].next);
      expect(TOUR_SCREEN_COPY[index]).toEqual(screen.copy);
    });
  });

  it('每屏两句都写完整，第二句一定说按「繼續」之后看什么', () => {
    for (const screen of TOUR_SCREENS) {
      expect(screen.copy.feature.length).toBeGreaterThan(8);
      expect(screen.copy.next).toContain('按「繼續」');
      expect(screen.copy.feature.endsWith('。')).toBe(true);
      expect(screen.copy.next.endsWith('。')).toBe(true);
    }
  });

  it('前进动作只有「繼續 →」；没有「开始」「下一項」「跳過」', () => {
    expect(TOUR_LABELS.continue).toBe('繼續 →');
    expect(TOUR_LABELS.back).toBe('上一步');
    expect(TOUR_LABELS.exit).toBe('退出導覽');
    expect(TOUR_LABELS.explore).toBe('自由探索');
    expect(TOUR_LABELS.retry).toBe('重試');
    expect(TOUR_LABELS.infoTag).toBe('功能介紹');
    expect(TOUR_LABELS.demoTag).toBe('示範操作');
    const words = [...Object.values(TOUR_LABELS), ...TOUR_SCREEN_COPY.flatMap(copy => [copy.feature, copy.next])].join('\n');
    expect(words).not.toMatch(/开始|開始|下一項|跳過|跳过/);
  });
});

describe('逐屏准备计划', () => {
  const ALLOWED: readonly TourAction['kind'][] = [
    'preset', 'select', 'sheet', 'finder', 'paper', 'workbook', 'review',
    'adding', 'add-draft', 'structure', 'record', 'record-scroll', 'filter', 'settings', 'menu',
  ];

  it('跟进两屏必须显示这笔示范记录，手机面板也要留出显示结果的空间', () => {
    for (const id of ['filter-building', 'find-task'] as const) {
      const plan = tourStagePlan(tourScreenById(id).index);
      expect(plan.expect).toContain(`button.practice-task[data-task="${TOUR_IDS.observation}"]`);
      expect(plan.actions).toContainEqual({ kind: 'sheet', snap: 'expanded' });
    }
  });

  it('每一屏都有计划，而且都会「看」画面是否到位、都会挡住上一屏的残留', () => {
    expect(TOUR_STAGE_PLANS).toHaveLength(28);
    for (const plan of TOUR_STAGE_PLANS) {
      expect(plan.actions.length).toBeGreaterThan(0);
      expect(plan.expect.length).toBeGreaterThan(0);
      expect(plan.forbid.length).toBeGreaterThan(0);
    }
  });

  it('动作只在「摆画面」的清单内：没有点击、保存、列印、下载、选文件、定位、通知、focus', () => {
    for (const plan of TOUR_STAGE_PLANS) {
      for (const action of plan.actions) {
        expect(ALLOWED).toContain(action.kind);
        expect(action.kind).not.toMatch(/click|save|submit|print|download|file|notify|focus|locat/i);
      }
      for (const selector of [...plan.expect, ...plan.forbid]) {
        expect(selector).not.toMatch(/input\[type=["']?file|print|download|列印|下載|notify|permission/i);
      }
    }
  });

  it('看画面的尺：expect 全部出现、forbid 全部不在，才算准备好', () => {
    const plan = tourStagePlan(0);
    const probe = (visible: readonly string[], absent: readonly string[]): TourProbe => ({
      visible: selector => visible.includes(selector),
      absent: selector => absent.includes(selector),
    });
    expect(tourStageReady(plan, probe([...plan.expect], [...plan.forbid]))).toBe(true);
    expect(tourStageReady(plan, probe(plan.expect.slice(1), [...plan.forbid]))).toBe(false);
    expect(tourStageReady(plan, probe([...plan.expect], plan.forbid.slice(1)))).toBe(false);
  });

  it('走完 28 屏只有一条示范记录、一项待跟進', () => {
    const base = cloneWorkspaceSnapshot(districtDemo);
    const end = walk(base, ALL);
    expect(demoRecords(end)).toHaveLength(1);
    expect(demoRecords(end)[0].followUp?.status).toBe('OPEN');
    expect(end.observations).toHaveLength(base.observations.length + 1);
    expect(end.buildings.filter(building => building.id === TOUR_IDS.building)).toHaveLength(1);
    expect(end.buildings.filter(building => building.id === TOUR_IDS.searchBuilding)).toHaveLength(1);
  });

  it('返回、重看、快速连按都不会产生第二份示范记录', () => {
    const base = cloneWorkspaceSnapshot(districtDemo);
    const forward = walk(base, ALL);
    // 返回：整趟倒着再走一遍。
    expect(demoRecords(walk(forward, [...ALL].reverse()))).toHaveLength(1);
    // 重看：从第 1 屏再来一遍。
    expect(demoRecords(walk(forward, ALL))).toHaveLength(1);
    // 连按：写示范记录的那一屏连套三次。
    const saved = tourScreenById('saved').index;
    expect(demoRecords(walk(forward, [saved, saved, saved]))).toHaveLength(1);
    expect(walk(forward, [saved, saved, saved]).observations).toHaveLength(base.observations.length + 1);
  });

  it('退出导览还原到进入前的快照：示范记录一条也不留', () => {
    // 工作台里那一份（live）与进入导览时拍的快照（captured）各自深拷贝，互不相干。
    const live = cloneWorkspaceSnapshot(districtDemo);
    const captured = cloneWorkspaceSnapshot(live);
    const worked = walk(live, ALL);
    expect(worked).not.toEqual(live);
    expect(demoRecords(worked)).toHaveLength(1);
    const restored = cloneWorkspaceSnapshot(captured);
    expect(restored).toEqual(districtDemo);
    expect(demoRecords(restored)).toHaveLength(0);
  });

  it('快照是深拷贝：导览期间改过的东西不会漏回进入前的快照', () => {
    const live = cloneWorkspaceSnapshot(districtDemo);
    const captured = cloneWorkspaceSnapshot(live);
    live.buildings[0].name = '導覽期間改過';
    live.observations.pop();
    expect(captured.buildings[0].name).toBe(districtDemo.buildings[0].name);
    expect(captured.observations).toHaveLength(districtDemo.observations.length);
    expect(cloneWorkspaceSnapshot(captured)).toEqual(captured);
  });

  it('第 27 屏把設定頁與右上角帳號選單都擺出來；第 28 屏把選單收起，其餘各屏一律收起', () => {
    const settings = tourStagePlan(tourScreenById('settings').index);
    const wrapUp = tourStagePlan(tourScreenById('wrap-up').index);
    expect(settings.actions).toContainEqual({ kind: 'menu', open: true });
    expect(settings.expect).toContain('details.account-menu[open]');
    expect(wrapUp.actions).toContainEqual({ kind: 'menu', open: false });
    expect(wrapUp.forbid).toContain('details.account-menu[open]');
    // 絕對狀態：其餘每一屏都會把選單收起，進入、返回、重看都不會殘留上一屏的選單。
    for (const plan of TOUR_STAGE_PLANS) {
      if (plan === settings) continue;
      expect(plan.actions).toContainEqual({ kind: 'menu', open: false });
    }
  });

  it('每一屏的 id 都对得上计划表', () => {
    const ids: TourScreenId[] = [
      'workbench', 'paper-page', 'paper-row', 'export', 'choose-file', 'review',
      'map-pin', 'add-manual', 'address-search', 'candidate',
      'structure', 'split',
      'record-target', 'coverage', 'assessment', 'source', 'date-time', 'note-evidence',
      'follow-up-action', 'due-date', 'category-assignee', 'timing-note', 'saved',
      'filter-building', 'find-task', 'back-to-room',
      'settings', 'wrap-up',
    ];
    expect(TOUR_SCREENS.map(screen => screen.id)).toEqual(ids);
    expect(TOUR_CHAPTERS[0].title).toBe('紙本與 Excel');
  });
});

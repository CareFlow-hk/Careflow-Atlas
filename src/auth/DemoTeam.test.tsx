import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { districtDemo } from '../data/districtDemo';
import type { OutreachSnapshot } from '../domain/types';
import { DemoTeam, ManagerTourCard, RoleExplainer } from './DemoTeam';
import { TOUR_STEPS, type TourStep } from './managerTour';

/**
 * 管理员试用页画出来的内容。页面渲染成静态标记，effect 不执行，所以这里只核对
 * 导览步骤、模拟状态和选中状态决定了什么；滚动、定位与隔离在浏览器里实测。
 */

const plain = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, '');
const count = (text: string, needle: string) => text.split(needle).length - 1;
const render = (tour: TourStep | null, snapshot?: OutreachSnapshot) => renderToStaticMarkup(<DemoTeam tour={tour} snapshot={snapshot} />);
const card = (step: TourStep, snapshot?: OutreachSnapshot) => renderToStaticMarkup(
  <ManagerTourCard step={step} onBack={() => undefined} onNext={() => undefined} onExit={() => undefined} snapshot={snapshot} />,
);

describe('街区进度与团队示范', () => {
  it('没有导览时三个人都在使用中，按钮可以按', () => {
    const html = render(null);
    const text = plain(html);
    expect(count(text, '使用中')).toBe(3);
    expect(count(text, '已暫停')).toBe(0);
    expect(count(html, 'aria-label="模擬停用 ')).toBe(3);
    expect(count(html, 'aria-label="模擬恢復 ')).toBe(0);
    expect(text).toContain('可用 3 / 3');
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });

  it('第 3 屏把可用人数由 3 改为 2，并在同一行写明反馈', () => {
    const html = render('suspend');
    const text = plain(html);
    expect(count(text, '使用中')).toBe(2);
    expect(count(text, '已暫停')).toBe(1);
    expect(count(html, 'aria-label="模擬恢復 ')).toBe(1);
    expect(count(html, 'aria-label="模擬停用 ')).toBe(2);
    expect(text).toContain('可用 2 / 3');
    expect(text).toContain('示範員工 A 已在此頁暫停。其他人仍可正常使用。');
    // 导览期间只由「繼續」操作示范。
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(3);
  });

  it('第 4 屏回到 3 人，其余各屏不改变名单', () => {
    const text = plain(render('resume'));
    expect(count(text, '已暫停')).toBe(0);
    expect(text).toContain('可用 3 / 3');
    expect(text).toContain('示範員工 A 已在此頁恢復。其他人仍可正常使用。');
    for (const step of ['overview', 'roster', 'workspace', 'closing'] as const) {
      expect(plain(render(step))).toContain('可用 3 / 3');
    }
  });

  it('四个数字各有自己的名称，「3 / 3」成组', () => {
    const text = plain(render(null));
    for (const label of ['大廈數', '待跟進事項數', '有待辦的大廈數', '可用員工數']) expect(text).toContain(label);
    expect(text).toMatch(/3\s*\/\s*3/);
  });

  it('数字来自本页内存里的街区，不是写死的', () => {
    expect(plain(render(null))).toContain('大廈數0');
    const text = plain(render(null, districtDemo));
    expect(text).toContain(`大廈數${districtDemo.buildings.length}`);
    expect(text).not.toContain('大廈數0');
    expect(text).toContain('可用 3 / 3');
  });
});

describe('角色说明', () => {
  it('选中状态同时有文字和图示，只有一个按钮被选中', () => {
    const html = renderToStaticMarkup(<RoleExplainer tour={null} />);
    const text = plain(html);
    expect(count(text, '已選')).toBe(1);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(text).toContain('員工可新增大廈、樓層和單位');
    expect(text).toContain('切換說明不會改變權限。');
  });
});

describe('导览卡', () => {
  it('六屏各有编号和标题，只有一个前进按钮', () => {
    TOUR_STEPS.forEach((step, index) => {
      const html = card(step);
      const text = plain(html);
      expect(text).toContain(`管理員導覽 · 0${index + 1} / 06`);
      expect(html.match(/<button/g)).toHaveLength(3);
      expect(html.match(/<button[^>]*>繼續/g)).toHaveLength(1);
      expect(html).toContain('manager-tour__next');
      expect(text).toContain('退出導覽');
    });
  });

  it('说明用浅色标签，模拟操作用深色标签', () => {
    expect(plain(card('overview'))).toContain('功能介紹');
    expect(card('overview')).not.toContain('is-demo');
    expect(plain(card('suspend'))).toContain('示範操作');
    expect(card('suspend')).toContain('is-demo');
    expect(plain(card('resume'))).toContain('示範操作');
  });

  it('第 1 屏不能后退；第 5 屏列出本区一条待办，没有待办时说明原因', () => {
    expect(card('overview')).toMatch(/<button[^>]*disabled[^>]*>上一步/);
    expect(card('roster')).not.toMatch(/<button[^>]*disabled[^>]*>上一步/);
    expect(plain(card('workspace'))).toContain('這個街區目前沒有待跟進事項。');
    const text = plain(card('workspace', districtDemo));
    for (const label of ['大廈', '分間', '負責人', '限期']) expect(text).toContain(label);
    expect(text).not.toContain('這個街區目前沒有待跟進事項。');
  });
});

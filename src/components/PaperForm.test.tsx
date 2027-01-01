import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import postcss from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutreachSnapshot } from '../domain/types';

/*
 * 纸本预览的四个新行为：默认「全頁」、工具栏固定不随纸面滚走、只在按「列印」时列印、关闭后焦点回到打开按钮。
 * 仓库的测试环境是 node（没有 jsdom / testing-library），所以这里把 React 的 hook 换成可控的桩：
 * 直接调用组件函数拿到元素树，手动 flush 效果，并把假 DOM 节点挂到元素树的 ref 上。
 */
const hooks = vi.hoisted(() => {
  type Cleanup = void | (() => void);
  type Effect = { run: () => Cleanup; deps?: readonly unknown[]; lastDeps?: readonly unknown[]; cleanup?: Cleanup };
  const store = { values: [] as unknown[], refs: [] as ({ current: unknown } | undefined)[], effects: [] as (Effect | undefined)[], cursor: 0 };

  const useState = <T,>(initial: T | (() => T)) => {
    const index = store.cursor;
    store.cursor += 1;
    if (!(index in store.values)) store.values[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    const set = (next: T | ((previous: T) => T)) => {
      const previous = store.values[index] as T;
      store.values[index] = typeof next === 'function' ? (next as (value: T) => T)(previous) : next;
    };
    return [store.values[index] as T, set] as const;
  };

  const useRef = <T,>(initial: T) => {
    const index = store.cursor;
    store.cursor += 1;
    store.refs[index] ??= { current: initial };
    return store.refs[index] as { current: T };
  };

  const useEffect = (run: () => Cleanup, deps?: readonly unknown[]) => {
    const index = store.cursor;
    store.cursor += 1;
    const previous = store.effects[index];
    store.effects[index] = { run, deps, lastDeps: previous?.lastDeps, cleanup: previous?.cleanup };
  };

  const reset = () => {
    store.values = [];
    store.refs = [];
    store.effects = [];
    store.cursor = 0;
  };

  const flush = () => {
    for (const effect of [...store.effects]) {
      if (!effect) continue;
      const deps = effect.deps;
      const last = effect.lastDeps;
      const changed = !deps || !last || deps.length !== last.length || deps.some((dep, index) => !Object.is(dep, last[index]));
      if (!changed) continue;
      if (typeof effect.cleanup === 'function') effect.cleanup();
      effect.cleanup = effect.run();
      effect.lastDeps = deps;
    }
  };

  const unmount = () => {
    for (const effect of [...store.effects]) if (effect && typeof effect.cleanup === 'function') effect.cleanup();
    store.effects = [];
  };

  return { store, useState, useRef, useLayoutEffect: useEffect, useEffect, reset, flush, unmount };
});

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: hooks.useState, useRef: hooks.useRef, useLayoutEffect: hooks.useLayoutEffect, useEffect: hooks.useEffect };
});

import {
  PAPER_MAX_SCALE,
  PAPER_MIN_SCALE,
  PAPER_ZOOM_MAX,
  fitPageScale,
  fitWidthScale,
  openPaperDialog,
  readPaperMetrics,
  resolvePaperScale,
  rowZoomScale,
  samePaperMetrics,
  stepZoom,
  viewFromTourFocus,
  type PaperMetrics,
  type PaperTourFocus,
} from './paperView';
import { PaperForm } from './PaperForm';

const flags = { isSynthetic: true as const, provisional: true as const };

function district(): OutreachSnapshot {
  return {
    schemaVersion: '0.1-demo', isSynthetic: true, notice: '合成示例',
    buildings: [
      { ...flags, id: 'b1', name: '海景樓', address: '合成地址一', coordinates: { lng: 114.14, lat: 22.28 }, layoutDeclared: true, floorCount: 1 },
      { ...flags, id: 'b2', name: '長樂樓', address: '合成地址二（故意寫得很長，用來試紙面高度變了之後會不會重新量）', coordinates: { lng: 114.15, lat: 22.29 }, layoutDeclared: true, floorCount: 1 },
    ],
    floors: [], units: [], households: [], people: [], householdMemberships: [], householdResidences: [], memberships: [], visits: [], observations: [],
  };
}

type PaperProps = {
  snapshot: OutreachSnapshot;
  buildingId?: string;
  onClose: () => void;
  tourFocus?: PaperTourFocus;
  returnFocusTo?: HTMLElement | null;
};

interface Rect { top: number; left: number; width: number; height: number }

interface FakeNode {
  offsetWidth: number;
  offsetHeight: number;
  clientWidth: number;
  clientHeight: number;
  scrollTop: number;
  scrollLeft: number;
  open: boolean;
  isConnected: boolean;
  toggles: string[];
  focused: number;
  style: { paddingLeft: string; paddingRight: string; paddingTop: string; paddingBottom: string };
  showModal: () => void;
  close: () => void;
  focus: () => void;
  classList: { toggle: (name: string) => void };
  querySelector: (selector: string) => FakeNode | null;
  getBoundingClientRect: () => Rect;
}

function node(over: Partial<FakeNode> = {}): FakeNode {
  const base: FakeNode = {
    offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0, scrollTop: 0, scrollLeft: 0,
    open: false, isConnected: true, toggles: [], focused: 0,
    style: { paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' },
    showModal: () => { base.open = true; },
    close: () => { base.open = false; },
    focus: () => { base.focused += 1; },
    classList: { toggle: (name: string) => { base.toggles.push(name); } },
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
  };
  return Object.assign(base, over);
}

const asElement = (value: FakeNode) => value as unknown as HTMLElement;

type Nodes = Record<string, FakeNode>;

/** 360×690 的手机：纸面区域扣掉 16px 留边之后可用 328×548（A4 纸 794×1050）。 */
function phoneNodes(over: Partial<Nodes> = {}): Nodes {
  return {
    'paper-shell': node(),
    'paper-controls': node(),
    'paper-viewport': node({ clientWidth: 360, clientHeight: 580, style: { paddingLeft: '16px', paddingRight: '16px', paddingTop: '16px', paddingBottom: '16px' } }),
    'paper-page': node({ offsetWidth: 794, offsetHeight: 1050 }),
    ...over,
  };
}

type ElementLike = { type?: unknown; props: Record<string, unknown> };

const isElement = (value: unknown): value is ElementLike =>
  typeof value === 'object' && value !== null && typeof (value as { props?: unknown }).props === 'object';

const classOf = (element: ElementLike) => (typeof element.props.className === 'string' ? element.props.className : '');

function walk(node: unknown, path: readonly string[], visit: (element: ElementLike, path: readonly string[]) => void): void {
  if (Array.isArray(node)) { for (const child of node) walk(child, path, visit); return; }
  if (!isElement(node)) return;
  const className = classOf(node);
  const here = className ? [...path, className] : path;
  visit(node, here);
  walk(node.props.children, here, visit);
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  if (isElement(value)) return textOf(value.props.children);
  return '';
}

function findByClass(tree: unknown, className: string): { element: ElementLike; path: readonly string[] } | undefined {
  let found: { element: ElementLike; path: readonly string[] } | undefined;
  walk(tree, [], (element, path) => {
    if (!found && classOf(element).split(/\s+/).includes(className)) found = { element, path };
  });
  return found;
}

function findButton(tree: unknown, label: string): ElementLike | undefined {
  let found: ElementLike | undefined;
  walk(tree, [], element => {
    if (!found && element.type === 'button' && textOf(element.props.children).includes(label)) found = element;
  });
  return found;
}

const clickOf = (tree: unknown, label: string) => findButton(tree, label)?.props.onClick as (() => void) | undefined;

function findByType(tree: unknown, type: string): ElementLike | undefined {
  let found: ElementLike | undefined;
  walk(tree, [], element => { if (!found && element.type === type) found = element; });
  return found;
}

function attachRefs(tree: unknown, nodes: Nodes): void {
  walk(tree, [], element => {
    const ref = element.props.ref;
    if (ref && typeof ref === 'object' && 'current' in ref && nodes[classOf(element)]) (ref as { current: unknown }).current = nodes[classOf(element)];
  });
}

function call(props: PaperProps, nodes: Nodes): unknown {
  hooks.store.cursor = 0;
  const tree = PaperForm(props);
  attachRefs(tree, nodes);
  return tree;
}

/** 挂载 → 打开弹窗并量尺寸 → 按新尺寸再渲染一次，模拟浏览器里首帧之后的样子。 */
function mount(props: PaperProps, nodes: Nodes): unknown {
  hooks.reset();
  call(props, nodes);
  hooks.flush();
  call(props, nodes);
  hooks.flush();
  return call(props, nodes);
}

const styleOf = (tree: unknown, className: string) => {
  const found = findByClass(tree, className);
  return (found?.element.props.style ?? {}) as { width?: number; height?: number; transform?: string };
};

const scaleOf = (tree: unknown) => Number.parseFloat(/scale\(([\d.]+)\)/.exec(styleOf(tree, 'paper-page').transform ?? '')?.[1] ?? 'NaN');

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  constructor(private readonly callback: () => void) { FakeResizeObserver.instances.push(this); }
  observe(): void { /* 尺寸由测试手动触发 */ }
  unobserve(): void { /* 同上 */ }
  disconnect(): void { /* 同上 */ }
  fire(): void { this.callback(); }
}

const css = readFileSync(new URL('paper.css', import.meta.url), 'utf8');

function rules(only: 'base' | 'print'): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  const collect = (rule: postcss.Rule) => {
    for (const selector of rule.selectors) {
      result[selector] ??= {};
      rule.walkDecls(declaration => {
        result[selector][declaration.prop] = `${declaration.value}${declaration.important ? '!important' : ''}`;
      });
    }
  };
  const root = postcss.parse(css);
  // `@media print` 的 at-rule 名字是 media，print 在 params 里。
  if (only === 'print') root.walkAtRules('media', atRule => { if (atRule.params.trim() === 'print') atRule.walkRules(collect); });
  else root.walkRules(rule => { if (rule.parent?.type !== 'atrule') collect(rule); });
  return result;
}

beforeEach(() => {
  // 组件用 getComputedStyle 读纸面区域的留边；假节点把自己的 style 当作计算样式。
  vi.stubGlobal('getComputedStyle', (element: FakeNode) => element.style);
});

afterEach(() => {
  hooks.unmount();
  hooks.reset();
  FakeResizeObserver.instances = [];
  vi.unstubAllGlobals();
});

describe('纸本预览的缩放算法', () => {
  const metrics: PaperMetrics = { pageWidth: 794, pageHeight: 1050, availableWidth: 328, availableHeight: 548 };

  it('全頁取「可用宽/纸宽」与「可用高/纸高」中较小的一个', () => {
    expect(fitPageScale(metrics)).toBeCloseTo(328 / 794, 5);
    expect(fitPageScale({ ...metrics, availableHeight: 300 })).toBeCloseTo(300 / 1050, 5);
    expect(fitPageScale({ ...metrics, availableWidth: 2000, availableHeight: 4000 })).toBe(PAPER_MAX_SCALE);
    expect(fitPageScale({ ...metrics, availableWidth: 10, availableHeight: 10 })).toBe(PAPER_MIN_SCALE);
    expect(fitPageScale({ pageWidth: 0, pageHeight: 0, availableWidth: 100, availableHeight: 100 })).toBe(PAPER_MAX_SCALE);
  });

  it('適合寬度只看宽度，放大表格至少用真实大小', () => {
    expect(fitWidthScale(metrics)).toBeCloseTo(328 / 794, 5);
    expect(fitWidthScale({ ...metrics, availableWidth: 1600 })).toBe(PAPER_MAX_SCALE);
    expect(rowZoomScale(metrics)).toBe(1);
    expect(rowZoomScale({ ...metrics, availableWidth: 1600 })).toBe(1);
  });

  it('放大／縮小按固定步长走，并且不会越界', () => {
    expect(stepZoom(0.5, 'in')).toBeCloseTo(0.625, 5);
    expect(stepZoom(0.5, 'out')).toBeCloseTo(0.4, 5);
    expect(stepZoom(PAPER_ZOOM_MAX, 'in')).toBe(PAPER_ZOOM_MAX);
    expect(stepZoom(PAPER_MIN_SCALE, 'out')).toBe(PAPER_MIN_SCALE);
    expect(resolvePaperScale({ mode: 'zoom', scale: 1.5 }, metrics)).toBe(1.5);
    expect(resolvePaperScale({ mode: 'page' }, null)).toBe(PAPER_MAX_SCALE);
  });

  it('尺寸没变就不换新对象，量不到尺寸时回到真实大小', () => {
    expect(samePaperMetrics(null, metrics)).toBe(false);
    expect(samePaperMetrics(metrics, { ...metrics })).toBe(true);
    expect(samePaperMetrics(metrics, { ...metrics, pageHeight: 1051 })).toBe(false);
    const viewport = node({ clientWidth: 360, clientHeight: 580, style: { paddingLeft: '16px', paddingRight: '16px', paddingTop: '8px', paddingBottom: '8px' } });
    const page = node({ offsetWidth: 794, offsetHeight: 1200 });
    expect(readPaperMetrics(asElement(viewport), asElement(page), () => viewport.style)).toEqual({ pageWidth: 794, pageHeight: 1200, availableWidth: 328, availableHeight: 564 });
  });

  it('导览只认 page 与 row，行号从 0 起', () => {
    expect(viewFromTourFocus('page', undefined)).toEqual({ mode: 'page' });
    expect(viewFromTourFocus('row', 3)).toEqual({ mode: 'row', rowIndex: 3 });
    expect(viewFromTourFocus('row', undefined)).toEqual({ mode: 'row', rowIndex: null });
    expect(viewFromTourFocus('row', -1)).toEqual({ mode: 'row', rowIndex: null });
    expect(viewFromTourFocus(undefined, 3)).toBeNull();
  });
});

describe('纸本预览的默认状态', () => {
  it('默认是「全頁」：整张 A4 的上下左右边界都在可视区内，并放一个同尺寸占位', () => {
    const nodes = phoneNodes();
    const tree = mount({ snapshot: district(), onClose: () => undefined }, nodes);
    const scale = scaleOf(tree);
    const stage = styleOf(tree, 'paper-stage');

    expect(findByClass(tree, 'paper-shell')?.element.props['data-paper-view']).toBe('page');
    expect(findButton(tree, '全頁')?.props['aria-pressed']).toBe(true);
    expect(findButton(tree, '適合寬度')?.props['aria-pressed']).toBe(false);
    expect(scale).toBeCloseTo(328 / 794, 5);
    expect(stage.width).toBe(Math.ceil(794 * scale));
    expect(stage.height).toBe(Math.ceil(1050 * scale));
    // 占位不超出纸面区域（留边已经扣掉），所以默认状态不需要滚动就能看完整张纸。
    expect(stage.width ?? 0).toBeLessThanOrEqual(328);
    expect(stage.height ?? 0).toBeLessThanOrEqual(548);
  });

  it('窄屏也放得下：390×844 的可视区同样整张纸在界内', () => {
    const nodes = phoneNodes({ 'paper-viewport': node({ clientWidth: 390, clientHeight: 734, style: { paddingLeft: '16px', paddingRight: '16px', paddingTop: '16px', paddingBottom: '16px' } }) });
    const tree = mount({ snapshot: district(), onClose: () => undefined }, nodes);
    const stage = styleOf(tree, 'paper-stage');
    expect(scaleOf(tree)).toBeCloseTo(358 / 794, 5);
    expect(stage.width ?? 0).toBeLessThanOrEqual(358);
    expect(stage.height ?? 0).toBeLessThanOrEqual(702);
  });

  it('纸面内容、栏位与页脚原样保留，并留出导览停靠位', () => {
    const markup = renderToStaticMarkup(<PaperForm snapshot={district()} onClose={() => undefined} />);
    expect(markup).toContain('大廈外展記錄表');
    expect(markup).toContain('出發前參考');
    expect(markup).toContain('此為暫擬表，非機構原表。');
    expect(markup).toContain('data-practice="paper"');
    expect(markup).toContain('data-paper-view="page"');
    expect(markup.match(/<tr/g) ?? []).toHaveLength(11);
    for (const label of ['全頁', '適合寬度', '放大', '縮小', '列印']) expect(markup).toContain(`>${label}</button>`);
    expect(markup).not.toContain('is-tour-row');
  });
});

describe('工具栏固定在顶部，不随纸面滚走', () => {
  it('工具栏与纸面区域是兄弟节点，纸面在滚动容器里面、工具栏不在', () => {
    const tree = mount({ snapshot: district(), onClose: () => undefined }, phoneNodes());
    const controls = findByClass(tree, 'paper-controls');
    const viewport = findByClass(tree, 'paper-viewport');
    const page = findByClass(tree, 'paper-page');

    expect(controls?.path).toEqual(['paper-shell', 'paper-controls']);
    expect(viewport?.path).toEqual(['paper-shell', 'paper-viewport']);
    expect(page?.path).toEqual(['paper-shell', 'paper-viewport', 'paper-stage', 'paper-page']);
    expect(controls?.path).not.toContain('paper-viewport');
  });

  it('只有纸面区域滚动：外壳不滚、工具栏不缩、纸面居中', () => {
    const base = rules('base');
    expect(base['.paper-shell'].overflow).toBe('hidden');
    expect(base['.paper-shell[open]'].display).toBe('flex');
    expect(base['.paper-shell[open]']['flex-direction']).toBe('column');
    expect(base['.paper-controls'].flex).toBe('none');
    expect(base['.paper-viewport'].overflow).toBe('auto');
    expect(base['.paper-viewport'].flex).toBe('1 1 auto');
    expect(base['.paper-viewport']['min-height']).toBe('0');
    expect(base['.paper-stage'].margin).toBe('auto');
    expect(base['.paper-page'].position).toBe('absolute');
    expect(base['.paper-page']['transform-origin']).toBe('0 0');
    expect(base['.paper-page'].width).toBe('794px');
    expect(base['.paper-page']['min-height']).toBe('1050px');
    expect(base['.paper-dock'].flex).toBe('none');
  });

  it('纸面滚动时才给工具栏加轻阴影', () => {
    const nodes = phoneNodes();
    const tree = mount({ snapshot: district(), onClose: () => undefined }, nodes);
    const viewport = findByClass(tree, 'paper-viewport')?.element;
    const onScroll = viewport?.props.onScroll as ((event: { currentTarget: FakeNode }) => void) | undefined;

    onScroll?.({ currentTarget: { ...nodes['paper-viewport'], scrollTop: 0, scrollLeft: 0 } });
    expect(nodes['paper-controls'].toggles).toEqual(['is-scrolled']);
    expect(rules('base')['.paper-controls.is-scrolled']['box-shadow']).toBeTruthy();
  });

  it('触控目标不小于 44×44，选择器字号不小于 16px', () => {
    const base = rules('base');
    expect(base['.paper-shell .paper-controls button']['min-width']).toBe('44px');
    expect(base['.paper-shell .paper-controls button']['min-height']).toBe('44px');
    expect(base['.paper-shell .paper-controls select.paper-controls__select']['font-size']).toBe('16px');
  });
});

describe('只在明确按「列印」时列印', () => {
  it('打开、切换视图、放大缩小与导览聚焦都不会列印，按「列印」才列印一次', () => {
    const print = vi.fn();
    vi.stubGlobal('window', { print });
    const nodes = phoneNodes();
    const props: PaperProps = { snapshot: district(), onClose: () => undefined };
    const tree = mount(props, nodes);

    clickOf(tree, '適合寬度')?.();
    call(props, nodes);
    expect(findByClass(call(props, nodes), 'paper-shell')?.element.props['data-paper-view']).toBe('width');

    clickOf(call(props, nodes), '放大')?.();
    call(props, nodes);
    clickOf(call(props, nodes), '縮小')?.();
    call(props, nodes);
    clickOf(call(props, nodes), '全頁')?.();
    const settled = call(props, nodes);
    hooks.flush();
    call(props, nodes);
    expect(print).not.toHaveBeenCalled();

    clickOf(settled, '列印')?.();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('列印样式是 A4 直向，不带缩放、工具栏、阴影与导览条', () => {
    const print = rules('print');
    expect(print['.paper-shell']).toBeDefined();
    expect(css).toContain('@page{size:A4 portrait;margin:10mm}');
    // postcss 把 `.a,.b` 拆成两个选择器，所以逐个断言。
    expect(print['.paper-controls'].display).toBe('none!important');
    expect(print['.paper-dock'].display).toBe('none!important');
    expect(print['.paper-page'].transform).toBe('none!important');
    expect(print['.paper-page']['box-shadow']).toBe('none');
    expect(print['.paper-page'].position).toBe('static');
    expect(print['.paper-stage'].position).toBe('static');
    expect(print['.paper-stage'].width).toBe('auto!important');
    expect(print['.paper-stage'].height).toBe('auto!important');
    expect(print['.paper-viewport'].overflow).toBe('visible');
    expect(print['.paper-shell'].display).toBe('block!important');
    expect(print['.paper-shell[open]'].display).toBe('block!important');
    expect(print['.paper-shell'].position).toBe('static');
    expect(print['.paper-shell'].overflow).toBe('visible');
  });
});

describe('关闭预览后焦点回到打开它的按钮', () => {
  it('打开时记住当时的焦点，关闭时把焦点还回去', () => {
    const opener = node();
    vi.stubGlobal('document', { activeElement: asElement(opener), fonts: { ready: Promise.resolve() } });
    const nodes = phoneNodes();
    mount({ snapshot: district(), onClose: () => undefined }, nodes);

    expect(nodes['paper-shell'].open).toBe(true);
    expect(opener.focused).toBe(0);

    hooks.unmount();
    expect(nodes['paper-shell'].open).toBe(false);
    expect(opener.focused).toBe(1);
  });

  it('打开它的按钮已经不在页面上时，改把焦点还给 returnFocusTo', () => {
    const opener = node({ isConnected: false });
    const fallback = node();
    vi.stubGlobal('document', { activeElement: asElement(opener), fonts: { ready: Promise.resolve() } });
    mount({ snapshot: district(), onClose: () => undefined, returnFocusTo: asElement(fallback) }, phoneNodes());

    hooks.unmount();
    expect(opener.focused).toBe(0);
    expect(fallback.focused).toBe(1);
  });

  it('弹窗已经打开时不再重复 showModal，清理函数可以重复调用', () => {
    const dialog = node({ open: true });
    const opener = node();
    const close = openPaperDialog(asElement(dialog) as unknown as HTMLDialogElement, asElement(opener));
    close();
    close();
    expect(dialog.open).toBe(false);
    expect(opener.focused).toBe(2);
  });

  it('打开时焦点落在 body（工作台连同它的按钮一起被关掉）时，改把焦点还给 returnFocusTo', () => {
    const body = node();
    const fallback = node();
    vi.stubGlobal('document', { activeElement: asElement(body), fonts: { ready: Promise.resolve() }, body: asElement(body) });
    mount({ snapshot: district(), onClose: () => undefined, returnFocusTo: asElement(fallback) }, phoneNodes());

    hooks.unmount();
    expect(body.focused).toBe(0);
    expect(fallback.focused).toBe(1);
  });

  it('没有可还的按钮时不去 focus body', () => {
    const body = node();
    vi.stubGlobal('document', { activeElement: asElement(body), fonts: { ready: Promise.resolve() }, body: asElement(body) });
    mount({ snapshot: district(), onClose: () => undefined }, phoneNodes());

    expect(() => hooks.unmount()).not.toThrow();
    expect(body.focused).toBe(0);
  });
});

describe('工具栏与纸面区域的样式', () => {
  const screen = rules('base');

  it('工具栏、纸面区域、导览条是兄弟节点，只有纸面区域滚动', () => {
    expect(screen['.paper-shell'].overflow).toBe('hidden');
    expect(screen['.paper-shell[open]'].display).toBe('flex');
    expect(screen['.paper-shell[open]']['flex-direction']).toBe('column');
    expect(screen['.paper-controls'].flex).toBe('none');
    expect(screen['.paper-viewport'].flex).toBe('1 1 auto');
    expect(screen['.paper-viewport']['min-height']).toBe('0');
    expect(screen['.paper-viewport'].overflow).toBe('auto');
    expect(screen['.paper-dock'].flex).toBe('none');
  });

  it('纸面在浅灰底上，纸本身是暖白；列印时回到纯白', () => {
    // 主题的 `.app-shell .paper-shell` 会把 shell 本身刷成暖米色，所以浅灰底画在纸面区域与导览条上。
    expect(screen['.paper-viewport'].background).toBe(screen['.paper-dock'].background);
    expect(screen['.paper-viewport'].background).not.toBe(screen['.paper-page'].background);
    expect(screen['.paper-page'].background).toContain('var(--atlas-paper');
    expect(rules('print')['.paper-viewport'].background).toBe('white');
    expect(rules('print')['.paper-page'].background).toBe('white');
  });

  it('窄屏与横屏（矮视口）都把工具栏收成两行', () => {
    const params: string[] = [];
    postcss.parse(css).walkAtRules('media', atRule => { params.push(atRule.params); });
    expect(params.some(param => param.includes('max-width:900px') && param.includes('max-height:520px'))).toBe(true);
  });
});

describe('旋转、换大厦与字体就绪之后重新测量', () => {
  it('旋转成横屏（纸面区域变矮）后重新量，全頁跟着变小', () => {
    vi.stubGlobal('document', { activeElement: null, fonts: { ready: Promise.resolve() } });
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const nodes = phoneNodes();
    const props: PaperProps = { snapshot: district(), onClose: () => undefined };
    const before = scaleOf(mount(props, nodes));

    nodes['paper-viewport'].clientWidth = 690;
    nodes['paper-viewport'].clientHeight = 340;
    FakeResizeObserver.instances.at(-1)?.fire();
    const after = scaleOf(call(props, nodes));

    expect(before).toBeCloseTo(328 / 794, 5);
    expect(after).toBeLessThan(before);
    expect(after).toBeCloseTo((340 - 32) / 1050, 5);
  });

  it('换大厦之后重新量（纸面高度变了）', () => {
    vi.stubGlobal('document', { activeElement: null, fonts: { ready: Promise.resolve() } });
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const nodes = phoneNodes();
    const props: PaperProps = { snapshot: district(), onClose: () => undefined };
    const tree = mount(props, nodes);
    const onChange = findByType(tree, 'select')?.props.onChange as ((event: { target: { value: string } }) => void) | undefined;

    expect(scaleOf(call(props, nodes))).toBeCloseTo(328 / 794, 5);
    onChange?.({ target: { value: 'b2' } });
    nodes['paper-page'].offsetHeight = 1400;
    // 换了大厦 → 重新 render（效果 deps 变了）→ 效果重跑 → 再 render 拿到新的缩放。
    call(props, nodes);
    hooks.flush();
    expect(scaleOf(call(props, nodes))).toBeCloseTo(548 / 1400, 5);
  });

  it('字体就绪后也重测一次', async () => {
    let ready = () => undefined as void;
    const fonts = { ready: new Promise<void>(resolve => { ready = resolve; }) };
    vi.stubGlobal('document', { activeElement: null, fonts });
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const nodes = phoneNodes();
    const props: PaperProps = { snapshot: district(), onClose: () => undefined };
    mount(props, nodes);

    nodes['paper-page'].offsetHeight = 2000;
    ready();
    await Promise.resolve();
    expect(scaleOf(call(props, nodes))).toBeCloseTo(548 / 2000, 5);
  });
});

describe('导览的聚焦要求', () => {
  it('view:row 放大表格、标记那一行并把它滚到可视区中间，不列印', () => {
    const print = vi.fn();
    vi.stubGlobal('window', { print });
    vi.stubGlobal('document', { activeElement: null, fonts: { ready: Promise.resolve() } });
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const viewport = node({
      clientWidth: 360, clientHeight: 580, scrollTop: 0, scrollLeft: 120,
      style: { paddingLeft: '16px', paddingRight: '16px', paddingTop: '16px', paddingBottom: '16px' },
      getBoundingClientRect: () => ({ top: 110, left: 0, width: 360, height: 580 }),
    });
    // 假节点的行位置跟着 scrollTop 走，和真实浏览器一样：滚过之后那一行就回到可视区中间。
    const row = node({ getBoundingClientRect: () => ({ top: 900 - viewport.scrollTop, left: 0, width: 794, height: 40 }) });
    const nodes = phoneNodes({ 'paper-page': node({ offsetWidth: 794, offsetHeight: 1050, querySelector: () => row }), 'paper-viewport': viewport });
    const tree = mount({ snapshot: district(), onClose: () => undefined, tourFocus: { view: 'row', rowIndex: 2 } }, nodes);

    expect(findByClass(tree, 'paper-shell')?.element.props['data-paper-view']).toBe('row');
    expect(scaleOf(tree)).toBe(1);
    const marked = findByClass(tree, 'is-tour-row');
    expect(marked?.element.props['data-tour-row']).toBe('true');
    expect(textOf(marked?.element.props.children)).toContain('3');
    expect(viewport.scrollTop).toBe(900 + 20 - (110 + 290));
    expect(viewport.scrollLeft).toBe(0);
    expect(print).not.toHaveBeenCalled();
  });

  it('view:page 回到全頁，行标记消失；unitId 没有单位可用时不会出错', () => {
    vi.stubGlobal('document', { activeElement: null, fonts: { ready: Promise.resolve() } });
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const nodes = phoneNodes();
    const props: PaperProps = { snapshot: district(), onClose: () => undefined, tourFocus: { view: 'row', rowIndex: 0, unitId: 'u-1' } };
    const marked = mount(props, nodes);
    expect(findByClass(marked, 'is-tour-row')).toBeDefined();

    call({ ...props, tourFocus: { view: 'page' } }, nodes);
    hooks.flush();
    const settled = call({ ...props, tourFocus: { view: 'page' } }, nodes);
    expect(findByClass(settled, 'paper-shell')?.element.props['data-paper-view']).toBe('page');
    expect(findByClass(settled, 'is-tour-row')).toBeUndefined();
    expect(scaleOf(settled)).toBeCloseTo(328 / 794, 5);
  });
});

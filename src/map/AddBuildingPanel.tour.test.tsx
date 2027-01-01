import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map as LibreMap } from 'maplibre-gl';
import type { FootprintMatch } from './osmFootprint';
import type { NewBuildingInput } from '../data/newBuilding';

/*
 * 新增大廈面板的導覽草稿（`tourDraft`）：只預填欄位；`query` 有值時用內置候選跑一次本地搜尋，
 * 不聯網、不自動儲存、不自動新增。
 *
 * 倉庫的測試環境是 node（沒有 jsdom / testing-library），所以照 PaperForm.test.tsx 的做法把 React 的 hook
 * 換成可控的樁：直接呼叫組件函數拿元素樹，手動 flush 效果，再用假地圖的右鍵事件代替人手選點。
 */
const hooks = vi.hoisted(() => {
  type Cleanup = void | (() => void);
  type Effect = { run: () => Cleanup; deps?: readonly unknown[]; lastDeps?: readonly unknown[]; cleanup?: Cleanup };
  type Memo = { value: unknown; deps?: readonly unknown[] };
  const store = {
    values: [] as unknown[],
    refs: [] as ({ current: unknown } | undefined)[],
    memos: [] as (Memo | undefined)[],
    effects: [] as (Effect | undefined)[],
    cursor: 0,
  };
  const same = (deps?: readonly unknown[], last?: readonly unknown[]) =>
    !!deps && !!last && deps.length === last.length && deps.every((dep, index) => Object.is(dep, last[index]));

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

  const useReducer = <S, A>(reducer: (state: S, action: A) => S, initialArg: unknown, init?: (arg: unknown) => S) => {
    const index = store.cursor;
    store.cursor += 1;
    if (!(index in store.values)) store.values[index] = init ? init(initialArg) : initialArg;
    const dispatch = (action: A) => { store.values[index] = reducer(store.values[index] as S, action); };
    return [store.values[index] as S, dispatch] as const;
  };

  const useRef = <T,>(initial: T) => {
    const index = store.cursor;
    store.cursor += 1;
    store.refs[index] ??= { current: initial };
    return store.refs[index] as { current: T };
  };

  const useMemo = <T,>(factory: () => T, deps?: readonly unknown[]) => {
    const index = store.cursor;
    store.cursor += 1;
    const previous = store.memos[index];
    if (!previous || !same(deps, previous.deps)) store.memos[index] = { value: factory(), deps };
    return store.memos[index]!.value as T;
  };

  const useCallback = <T,>(fn: T, deps?: readonly unknown[]) => {
    const index = store.cursor;
    store.cursor += 1;
    const previous = store.memos[index];
    if (!previous || !same(deps, previous.deps)) store.memos[index] = { value: fn, deps };
    return store.memos[index]!.value as T;
  };

  const useEffect = (run: () => Cleanup, deps?: readonly unknown[]) => {
    const index = store.cursor;
    store.cursor += 1;
    const previous = store.effects[index];
    store.effects[index] = { run, deps, lastDeps: previous?.lastDeps, cleanup: previous?.cleanup };
  };

  const reset = () => { store.values = []; store.refs = []; store.memos = []; store.effects = []; store.cursor = 0; };

  const flush = () => {
    for (const effect of [...store.effects]) {
      if (!effect) continue;
      const changed = !effect.deps || !effect.lastDeps || !same(effect.deps, effect.lastDeps);
      if (!changed) continue;
      if (typeof effect.cleanup === 'function') effect.cleanup();
      effect.cleanup = effect.run();
      effect.lastDeps = effect.deps;
    }
  };

  return { store, useState, useReducer, useRef, useMemo, useCallback, useEffect, useLayoutEffect: useEffect, reset, flush };
});

/** 數一數面板發了幾次搜尋請求，用來確認草稿的查詢詞只跑一次。 */
const searchEvents = vi.hoisted(() => ({ asked: [] as unknown[] }));

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: hooks.useState, useReducer: hooks.useReducer, useRef: hooks.useRef,
    useMemo: hooks.useMemo, useCallback: hooks.useCallback,
    useEffect: hooks.useEffect, useLayoutEffect: hooks.useLayoutEffect,
  };
});

vi.mock('./searchBox', async importOriginal => {
  const actual = await importOriginal<typeof import('./searchBox')>();
  return {
    ...actual,
    searchBox: (state: Parameters<typeof actual.searchBox>[0], action: Parameters<typeof actual.searchBox>[1]) => {
      if (action.kind === 'asked') searchEvents.asked.push(action);
      return actual.searchBox(state, action);
    },
  };
});

import { AddBuildingPanel, type TourAddDraft } from './AddBuildingPanel';

type Handler = (event: unknown) => void;

/** 假地圖：只記錄事件處理器與鏡頭移動，其他方法回傳自己；沒有任何圖層或資料源。 */
function fakeMap() {
  const handlers = new Map<string, Set<Handler>>();
  const eases: { center: [number, number]; offset: [number, number] }[] = [];
  const canvas = {
    style: {} as Record<string, string>,
    clientHeight: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 600, left: 0, right: 390, width: 390, height: 600 }),
  };
  const map = new Proxy({} as Record<string, unknown>, {
    get: (_target, key: string) => {
      if (key === 'getCanvas') return () => canvas;
      if (key === 'getLayer' || key === 'getSource') return () => undefined;
      if (key === 'queryRenderedFeatures') return () => [];
      if (key === 'on') return (type: string, handler: Handler) => { if (!handlers.has(type)) handlers.set(type, new Set()); handlers.get(type)!.add(handler); return map; };
      if (key === 'off') return (type: string, handler: Handler) => { handlers.get(type)?.delete(handler); return map; };
      if (key === 'easeTo') return (options: { center: [number, number]; offset: [number, number] }) => { eases.push(options); return map; };
      return () => map;
    },
  });
  return {
    map: map as unknown as LibreMap,
    eases,
    fire: (type: string, event: unknown) => { for (const handler of [...(handlers.get(type) ?? [])]) handler(event); },
  };
}

type ElementLike = { type?: unknown; props: Record<string, unknown> };
const isElement = (value: unknown): value is ElementLike =>
  typeof value === 'object' && value !== null && typeof (value as { props?: unknown }).props === 'object';

function walk(node: unknown, visit: (element: ElementLike) => void): void {
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return; }
  if (!isElement(node)) return;
  visit(node);
  walk(node.props.children, visit);
}

const classOf = (element: ElementLike) => (typeof element.props.className === 'string' ? element.props.className : '');

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join('');
  if (isElement(value)) return textOf(value.props.children);
  return '';
}

function findByClass(tree: unknown, className: string): ElementLike | undefined {
  let found: ElementLike | undefined;
  walk(tree, element => { if (!found && classOf(element).split(/\s+/).includes(className)) found = element; });
  return found;
}

/** 按標籤文字找輸入框：先認包在 `<label>` 裡的，再認 `aria-label`（搜尋欄另用 `htmlFor`）。 */
function inputUnder(tree: unknown, label: string): ElementLike | undefined {
  let found: ElementLike | undefined;
  walk(tree, element => {
    if (found) return;
    if (element.type === 'input' && element.props['aria-label'] === label) { found = element; return; }
    if (element.type !== 'label') return;
    const children = [element.props.children].flat();
    const input = children.find(child => isElement(child) && child.type === 'input');
    if (input && children.filter(child => typeof child === 'string').join('') === label) found = input as ElementLike;
  });
  return found;
}

function resultNames(tree: unknown): string[] {
  const names: string[] = [];
  walk(tree, element => { if (classOf(element) === 'add-building__result-name') names.push(textOf(element.props.children)); });
  return names;
}

function resultAddresses(tree: unknown): string[] {
  const list = findByClass(tree, 'add-building__results');
  const addresses: string[] = [];
  walk(list?.props.children, element => { if (element.type === 'small' && classOf(element) === '') addresses.push(textOf(element.props.children)); });
  return addresses;
}

type Props = Parameters<typeof AddBuildingPanel>[0];

/** 把一塊假的面板節點掛到面板根節點的 ref 上：面板上緣在 `top`，地圖畫布是 0–600。 */
function attachPanel(tree: unknown, top: number): void {
  walk(tree, element => {
    const ref = element.props.ref;
    if (classOf(element) === 'fp-editor add-building' && ref && typeof ref === 'object' && 'current' in ref) {
      (ref as { current: unknown }).current = { getBoundingClientRect: () => ({ top, bottom: 600, left: 0, right: 390, width: 390, height: 600 - top }) };
    }
  });
}

const call = (props: Props) => { hooks.store.cursor = 0; return AddBuildingPanel(props); };
/** 掛載：渲染 → flush 效果 → 再渲染一次（效果改過的狀態要再讀一次）。 */
const mount = (props: Props, panelTop = 300) => { hooks.reset(); attachPanel(call(props), panelTop); hooks.flush(); call(props); hooks.flush(); return call(props); };
/** 事件之後：再渲染、flush、再渲染。 */
const settle = (props: Props) => { call(props); hooks.flush(); call(props); hooks.flush(); return call(props); };

const spot = { point: { x: 120, y: 260 }, lngLat: { lng: 114.1400376, lat: 22.2867829 } };
const missed: FootprintMatch = { kind: 'none', reason: '測試不連底圖' };

describe('add-building panel with a tour draft', () => {
  beforeEach(() => {
    searchEvents.asked.length = 0;
    vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const setup = (tourDraft?: TourAddDraft) => {
    const env = fakeMap();
    const added: NewBuildingInput[] = [];
    const search = vi.fn(async () => { throw new Error('草稿的本地搜尋不應呼叫地址服務'); });
    // 草稿的選點一律照手動選點做，所以底圖輪廓查詢也不應被呼叫。
    const find = vi.fn(async () => missed);
    const props: Props = {
      map: env.map,
      buildings: [],
      onSelectBuilding: () => undefined,
      onAdd: input => { added.push(input); return undefined; },
      onCancel: () => undefined,
      find,
      search,
      tourDraft,
    };
    return { env, added, search, find, props };
  };

  it('only prefills the two fields once a spot is picked, and never adds anything by itself', () => {
    const { env, added, props } = setup({ name: '導覽示範大廈', address: '虛構街 3 號' });
    const before = mount(props);
    // 未選點時不顯示名稱／地址欄位，關閉與「新增大廈」按鈕已經常駐在操作欄。
    expect(inputUnder(before, '大廈名稱')).toBeUndefined();
    expect(added).toHaveLength(0);

    env.fire('contextmenu', spot);
    const after = settle(props);
    expect(inputUnder(after, '大廈名稱')?.props.value).toBe('導覽示範大廈');
    expect(inputUnder(after, '地址（可留空）')?.props.value).toBe('虛構街 3 號');
    expect(added).toHaveLength(0);
    expect(searchEvents.asked).toHaveLength(0);
  });

  it('runs one local search over the bundled candidates for a draft query, without calling the address service', () => {
    const { added, search, props } = setup({ query: '硯星樓' });
    const tree = mount(props);
    expect(inputUnder(tree, '大廈名稱或地址')?.props.value).toBe('硯星樓');
    expect(resultNames(tree)).toEqual(['硯星樓', '硯星樓']);
    expect(resultAddresses(tree)).toEqual(['虛構街 3 號 · 虛構地址', '虛構街 5 號 · 虛構地址']);
    expect(search).not.toHaveBeenCalled();
    expect(added).toHaveLength(0);
    expect(searchEvents.asked).toHaveLength(1);

    // 草稿每次渲染都是新物件，但同一個查詢詞只搜一次，結果原樣留著。
    const again = settle({ ...props, tourDraft: { query: '硯星樓' } });
    expect(searchEvents.asked).toHaveLength(1);
    expect(resultNames(again)).toEqual(['硯星樓', '硯星樓']);
  });

  it('says so plainly when the bundled candidates have nothing for the draft query', () => {
    const { props } = setup({ query: '示範里' });
    const tree = mount(props);
    expect(resultNames(tree)).toEqual([]);
    expect(textOf(findByClass(tree, 'add-building__body')?.props.children)).toContain('找不到「示範里」');
    expect(searchEvents.asked).toHaveLength(1);
  });

  it('searches again only when the draft query itself changes', () => {
    const { props } = setup({ query: '硯星樓' });
    mount(props);
    const next = settle({ ...props, tourDraft: { query: '渡蘆樓' } });
    expect(searchEvents.asked).toHaveLength(2);
    expect(resultNames(next)).toEqual(['渡蘆樓']);
  });

  it('keeps the picked spot clear of the panel: the camera moves up by half of what the panel covers', () => {
    const { env, props } = setup();
    mount(props, 300);
    env.fire('contextmenu', spot);
    // 畫布 0–600、面板上緣在 300：選點落在面板沒蓋住那一半的正中（300/2）。
    expect(env.eases).toHaveLength(1);
    expect(env.eases[0].center).toEqual([spot.lngLat.lng, spot.lngLat.lat]);
    expect(env.eases[0].offset).toEqual([0, -150]);
  });

  it('leaves the camera alone when the panel sits below the map instead of over it', () => {
    const { env, props } = setup();
    mount(props, 640);
    env.fire('contextmenu', spot);
    expect(env.eases[0].offset).toEqual([0, -0]);
  });

  it('picks a drafted spot by hand: fields shown, no basemap lookup, nothing saved, once per spot', () => {
    const { env, added, search, find, props } = setup({ name: '晴日示範樓', address: '虛構街 1 號', point: { lng: 114.1395, lat: 22.2862 } });
    const tree = mount(props);
    // 草稿帶坐標＝在那裏按右鍵：欄位即時出現，名稱／地址照草稿預填。
    expect(inputUnder(tree, '大廈名稱')?.props.value).toBe('晴日示範樓');
    expect(inputUnder(tree, '地址（可留空）')?.props.value).toBe('虛構街 1 號');
    // 手動選點不查底圖輪廓、不呼叫地址服務、不自動儲存；面板說的是「手動新增」那一句。
    expect(find).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(added).toHaveLength(0);
    expect(textOf(findByClass(tree, 'add-building__body')?.props.children)).toContain('這裡當作底圖上沒有的新建築');
    expect(env.eases).toHaveLength(1);
    expect(env.eases[0].center).toEqual([114.1395, 22.2862]);
    // 同一個坐標只套一次（草稿每次渲染都是新物件也一樣）。
    settle({ ...props, tourDraft: { ...props.tourDraft } });
    expect(env.eases).toHaveLength(1);
  });

  it('preselects a bundled candidate as choosing it would: fields filled, list closed, spot moved, nothing saved', () => {
    const { env, added, search, find, props } = setup({ query: '硯星樓', candidateId: 'demo-02' });
    const tree = mount(props);
    // 兩個同名候選裏預選的是 demo-02（虛構街 5 號），不是列表的第一個。
    expect(inputUnder(tree, '大廈名稱')?.props.value).toBe('硯星樓');
    expect(inputUnder(tree, '地址（可留空）')?.props.value).toBe('虛構街 5 號 · 虛構地址');
    // 選了一個結果＝這次搜尋結束：搜尋框和列表都收起，需要時可按「重新搜尋」再打開。
    expect(resultNames(tree)).toEqual([]);
    expect(inputUnder(tree, '大廈名稱或地址')).toBeUndefined();
    expect(findByClass(tree, 'add-building__research')).toBeTruthy();
    expect(searchEvents.asked).toHaveLength(1);
    // 預選照手動選點做：不查底圖輪廓、不呼叫地址服務、不自動儲存。
    expect(find).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(added).toHaveLength(0);
    expect(env.eases).toHaveLength(1);
    expect(env.eases[0].center).toEqual([114.140149, 22.286585]);
  });

  it('hides the search box after a place is picked and 重新搜尋 brings it back with the query', () => {
    const { added, search, props } = setup({ query: '硯星樓' });
    const tree = mount(props);
    expect(resultNames(tree)).toEqual(['硯星樓', '硯星樓']);
    let pickResult: ElementLike | undefined;
    walk(findByClass(tree, 'add-building__results'), element => {
      if (!pickResult && element.type === 'button' && typeof element.props.onClick === 'function') pickResult = element;
    });
    (pickResult!.props.onClick as () => void)();
    const chosen = settle(props);
    expect(resultNames(chosen)).toEqual([]);
    expect(inputUnder(chosen, '大廈名稱或地址')).toBeUndefined();
    const research = findByClass(chosen, 'add-building__research');
    expect(research).toBeTruthy();
    (research!.props.onClick as () => void)();
    const again = settle(props);
    expect(inputUnder(again, '大廈名稱或地址')?.props.value).toBe('硯星樓');
    expect(added).toHaveLength(0);
    expect(search).not.toHaveBeenCalled();
  });

  it('raises the possible-duplicate note for a preselected candidate, as choosing it would', () => {
    const { props } = setup({ query: '硯星樓', candidateId: 'demo-02' });
    const tree = mount({ ...props, buildings: [{ id: 'b1', name: '晴日示範樓', longitude: 114.140149, latitude: 22.286585 }] });
    expect(textOf(findByClass(tree, 'add-building__duplicate')?.props.children)).toContain('晴日示範樓');
  });
});

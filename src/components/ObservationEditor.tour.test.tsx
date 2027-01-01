import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import { assessmentLabels, coverageLabels, sourceLabels, supportCategoryLabels } from '../domain/presentation';

/*
 * 記錄面板的導覽草稿（`trialForm`）與示範值（`tourObservationValues` / `tourObservationFormDraft`）。
 *
 * 倉庫的測試環境是 node（沒有 jsdom / testing-library），所以照 AddBuildingPanel.tour.test.tsx 的做法
 * 把 React 的 hook 換成可控的樁：直接呼叫組件函數拿元素樹，手動 flush 效果，表格與欄位用假的 DOM 節點。
 */
const hooks = vi.hoisted(() => {
  type Cleanup = void | (() => void);
  type Effect = { run: () => Cleanup; deps?: readonly unknown[]; lastDeps?: readonly unknown[]; cleanup?: Cleanup };
  const store = {
    values: [] as unknown[],
    refs: [] as ({ current: unknown } | undefined)[],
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

  const reset = () => { store.values = []; store.refs = []; store.effects = []; store.cursor = 0; };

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

  return { store, useState, useRef, useEffect, useLayoutEffect: useEffect, reset, flush };
});

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: hooks.useState, useRef: hooks.useRef, useEffect: hooks.useEffect, useLayoutEffect: hooks.useLayoutEffect };
});

import { ObservationEditor, type TrialFormState } from './ObservationEditor';
import { tourObservationFormDraft, tourObservationValues } from '../app/tourObservation';

const DATE = '2026-01-15';

describe('the demo values for a tour record', () => {
  it('uses the App’s own option vocabulary, the caller’s date, and invents no time or deadline', () => {
    const values = tourObservationValues(DATE);
    expect(values).toEqual({
      coverage: 'VISITED_NO_FINDING', assessment: 'STAFF_VERIFIED', source: 'STAFF_OBSERVATION',
      occurredDate: DATE, occurredTime: '', note: '已留低單張',
      followUpAction: '再訪派單張', followUpDueDate: '', followUpCategory: 'GENERAL',
      followUpAssigneeId: '', followUpAssigneeName: '示範員工 A', timingNote: '下星期午後方便',
    });
    // 示範值說的是 App 自己的詞表（MEMBER 文檔第 14–22 屏那幾個字），不是另寫一套字串。
    expect(coverageLabels[values.coverage]).toBe('已完成探訪');
    expect(assessmentLabels[values.assessment]).toBe('已確認');
    expect(sourceLabels[values.source as keyof typeof sourceLabels]).toBe(sourceLabels.STAFF_OBSERVATION);
    expect(supportCategoryLabels[values.followUpCategory as keyof typeof supportCategoryLabels]).toBe('一般跟進');
  });

  it('carries the date through whatever the caller passes, without making one up', () => {
    expect(tourObservationValues('2025-12-31').occurredDate).toBe('2025-12-31');
  });

  it('writes the values into a draft the form can take back: three answers, category, fields, both 更多 open', () => {
    const values = tourObservationValues(DATE);
    const draft = tourObservationFormDraft(values);
    expect(draft.fields).toEqual({
      coverage: { value: 'VISITED_NO_FINDING', touched: true },
      assessment: { value: 'STAFF_VERIFIED', touched: true },
      sourceType: { value: 'STAFF_OBSERVATION', touched: true },
    });
    expect(draft.category).toBe('GENERAL');
    expect(draft.details).toEqual([true, true]);
    expect(Object.fromEntries(draft.values.entries())).toEqual({
      occurredDate: DATE, occurredTime: '', note: '已留低單張',
      followUpReason: '再訪派單張', followUpDueAt: '', assignee: '示範員工 A', timingNote: '下星期午後方便',
    });
  });
});

type ElementLike = { type?: unknown; props: Record<string, unknown> };
const isElement = (value: unknown): value is ElementLike =>
  typeof value === 'object' && value !== null && typeof (value as { props?: unknown }).props === 'object';

/** 元素樹按文件順序排平，附帶祖先鏈，用來核對「錯誤條在提示與儲存之間」。 */
function flatten(node: unknown, ancestors: ElementLike[] = [], out: { element: ElementLike; ancestors: ElementLike[] }[] = []) {
  if (Array.isArray(node)) { for (const child of node) flatten(child, ancestors, out); return out; }
  if (!isElement(node)) return out;
  out.push({ element: node, ancestors });
  flatten(node.props.children, [...ancestors, node], out);
  return out;
}

const classOf = (element: ElementLike) => (typeof element.props.className === 'string' ? element.props.className : '');
/**
 * 選項列目前選中的值。樁不會渲染子組件，所以 `data-choice` 那個 fieldset 不在樹裏；
 * 但 ChoiceRow 元素自帶 `name` 與 `value`，選中哪一項就寫在哪裏。
 */
const choiceValue = (tree: unknown, name: string) =>
  flatten(tree).find(item => item.element.props.name === name && Array.isArray(item.element.props.choices))?.element.props.value;

class FakeInput { name: string; type: string; value = ''; checked = false; constructor(name: string, type = 'text') { this.name = name; this.type = type; } }
class FakeTextarea { name: string; type = 'textarea'; value = ''; constructor(name: string) { this.name = name; } }
type Named = FakeInput | FakeTextarea;

/** 假表格：只有表單真的會讀寫的東西——有名字的欄位、兩個「更多」、事件監聽。 */
function fakeForm() {
  const fields: Named[] = [
    new FakeInput('occurredDate', 'date'), new FakeInput('occurredTime', 'time'), new FakeTextarea('note'),
    new FakeInput('evidence'), new FakeInput('confirmNoSubdivision', 'checkbox'),
    new FakeInput('followUpReason'), new FakeInput('followUpDueAt', 'date'),
    new FakeInput('assignee'), new FakeInput('timingNote'),
  ];
  const radio = (name: string, value: string) => { const el = new FakeInput(name, 'radio'); el.value = value; el.checked = true; return el; };
  const details = [{ open: false }, { open: false }];
  const listeners = new Map<string, Set<() => void>>();
  const radios: Named[] = [];
  const form = {
    fields, details, radios,
    addEventListener: (type: string, listener: () => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(listener); },
    removeEventListener: (type: string, listener: () => void) => { listeners.get(type)?.delete(listener); },
    fire: (type: string) => { for (const listener of [...(listeners.get(type) ?? [])]) listener(); },
    querySelectorAll: (selector: string) => {
      if (selector.startsWith('details')) return details;
      if (selector.includes('textarea')) return fields;
      return fields.filter(field => field.type !== 'textarea');
    },
    querySelector: () => null,
  };
  return { form, fields, details, radio, radios, value: (name: string) => (fields.find(field => field.name === name) as { value?: string } | undefined)?.value ?? '' };
}

/** 假的 FormData：照假表格裏有名字的欄位讀值（勾了的 radio／checkbox 才算數）。 */
class FakeFormData {
  private entries = new Map<string, string>();
  constructor(form?: ReturnType<typeof fakeForm>) {
    if (!form) return;
    for (const field of [...form.fields, ...form.radios]) {
      if (field instanceof FakeInput && (field.type === 'radio' || field.type === 'checkbox') && !field.checked) continue;
      this.entries.set(field.name, field instanceof FakeInput && field.type === 'checkbox' ? 'on' : field.value);
    }
  }
  set(name: string, value: string) { this.entries.set(name, value); }
  get(name: string) { return this.entries.get(name) ?? null; }
  has(name: string) { return this.entries.has(name); }
  entries_() { return [...this.entries.entries()]; }
  [Symbol.iterator]() { return this.entries.entries(); }
}

type Props = Parameters<typeof ObservationEditor>[0];

const call = (props: Props) => { hooks.store.cursor = 0; return ObservationEditor(props); };

/** 掛載：渲染 → 把假表格掛到 form 的 ref 上 → flush 效果 → 再渲染、flush（效果改過的狀態要再讀一次）。 */
function mount(props: Props, env: ReturnType<typeof fakeForm>) {
  hooks.reset();
  const attach = (tree: unknown) => {
    for (const { element } of flatten(tree)) {
      const ref = element.props.ref;
      if (element.type === 'form' && ref && typeof ref === 'object' && 'current' in ref) (ref as { current: unknown }).current = env.form;
    }
  };
  attach(call(props));
  hooks.flush();
  attach(call(props));
  hooks.flush();
  return call(props);
}

describe('the record editor with a tour draft', () => {
  beforeEach(() => {
    vi.stubGlobal('FormData', FakeFormData);
    vi.stubGlobal('HTMLInputElement', FakeInput);
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { callback(); return 0; });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const setup = (onSubmit: Props['onSubmit'] = () => undefined) => {
    const env = fakeForm();
    env.radios.push(env.radio('coverageStatus', 'VISITED_NO_FINDING'), env.radio('housingAssessment', 'STAFF_VERIFIED'), env.radio('sourceType', 'STAFF_OBSERVATION'));
    const trialForm: RefObject<TrialFormState | null> = { current: tourObservationFormDraft(tourObservationValues(DATE)) };
    const submitted: unknown[] = [];
    const props: Props = {
      open: true, variant: 'sheet', targetLabel: '晴日示範樓 · 1樓 A室', subjectId: 'u1',
      trialForm, onClose: () => undefined,
      onSubmit: async draft => { submitted.push(draft); await onSubmit(draft); },
    };
    return { env, trialForm, submitted, props };
  };

  it('prefills the draft and never saves anything by itself', () => {
    const { env, submitted, props } = setup();
    const tree = mount(props, env);
    expect(choiceValue(tree, 'coverageStatus')).toBe('VISITED_NO_FINDING');
    expect(choiceValue(tree, 'housingAssessment')).toBe('STAFF_VERIFIED');
    expect(choiceValue(tree, 'sourceType')).toBe('STAFF_OBSERVATION');
    expect(choiceValue(tree, 'category')).toBe('GENERAL');
    expect(env.value('occurredDate')).toBe(DATE);
    expect(env.value('occurredTime')).toBe('');
    expect(env.value('note')).toBe('已留低單張');
    expect(env.value('followUpReason')).toBe('再訪派單張');
    expect(env.value('followUpDueAt')).toBe('');
    expect(env.value('assignee')).toBe('示範員工 A');
    expect(env.value('timingNote')).toBe('下星期午後方便');
    // 兩個「更多」都打開，示範值（依據、跟進類別、負責人）才看得見。
    expect(env.details.map(detail => detail.open)).toEqual([true, true]);
    expect(submitted).toHaveLength(0);
  });

  it('keeps what was typed across a remount, because the parent holds the draft', () => {
    const { env, trialForm, props } = setup();
    mount(props, env);
    // 有人改了一句：表格的 input 事件把草稿寫回父層。
    (env.fields.find(field => field.name === 'note') as FakeTextarea).value = '已留低單張，門口有人應';
    env.form.fire('input');
    expect(trialForm.current?.values.get('note')).toBe('已留低單張，門口有人應');

    // 換成桌面對話框（重掛載）：同一個 ref 交回來，值原樣放回去。
    const second = fakeForm();
    second.radios.push(...env.radios);
    const tree = mount({ ...props, variant: 'dialog' }, second);
    expect(second.value('note')).toBe('已留低單張，門口有人應');
    expect(second.value('assignee')).toBe('示範員工 A');
    expect(choiceValue(tree, 'coverageStatus')).toBe('VISITED_NO_FINDING');
    expect(choiceValue(tree, 'category')).toBe('GENERAL');
    expect(second.details.map(detail => detail.open)).toEqual([true, true]);
  });

  it('keeps the error strip between the hint and the save key, and keeps the draft after a failed save', async () => {
    const { env, trialForm, submitted, props } = setup(() => { throw new Error('示範：伺服器拒絕了這次寫入'); });
    const tree = mount(props, env);
    const form = flatten(tree).find(item => item.element.type === 'form')!.element;
    const submit = form.props.onSubmit as (event: { preventDefault: () => void; currentTarget: unknown }) => Promise<void> | void;
    await submit({ preventDefault: () => undefined, currentTarget: env.form });
    const after = call(props);

    const flat = flatten(after);
    const body = flat.find(item => classOf(item.element) === 'cf-editor__body')!;
    const hint = flat.find(item => classOf(item.element) === 'cf-editor__hint')!;
    const error = flat.find(item => item.element.props.role === 'alert' && classOf(item.element) === 'cf-error')!;
    const footer = flat.find(item => classOf(item.element) === 'cf-dialog__footer')!;
    expect(error).toBeDefined();
    // 錯誤條在捲動區裏、提示之後、儲存鍵之前；儲存鍵在捲動區之外，所以錯誤條蓋不住它。
    expect(error.ancestors).toContain(body.element);
    expect(footer.ancestors).not.toContain(body.element);
    expect(flat.indexOf(hint)).toBeLessThan(flat.indexOf(error));
    expect(flat.indexOf(error)).toBeLessThan(flat.indexOf(footer));
    expect(flat.some(item => item.element.props['data-practice'] === 'record' && item.ancestors.includes(footer.element))).toBe(true);

    // 儲存失敗：錯誤說得出原因，草稿原樣留著。
    expect(submitted).toHaveLength(1);
    expect(trialForm.current?.values.get('note')).toBe('已留低單張');
    expect(trialForm.current?.fields.coverage?.value).toBe('VISITED_NO_FINDING');
  });
});

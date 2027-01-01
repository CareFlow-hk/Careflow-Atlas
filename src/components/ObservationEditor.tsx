import { AlertCircle, CalendarDays, Save, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type RefObject } from "react";
import { previewState, type CoverageStatus, type HousingAssessment, type OptionField, type OptionNotes, type Observation } from "../domain/types";
import { stateColors, supportCategoryLabels } from "../domain/presentation";
import { applyCoverageChange, markTouched, menuChoices, customOptionFor, type CustomOptions, type DependentFields } from "../domain/optionPrefs";

/**
 * One field's choices as a row of tappable labels rather than a dropdown. A native
 * `<option>` cannot hold markup, so a colour dot per choice is only possible this way
 * — and it puts every choice on screen at once instead of behind a click.
 */
function ChoiceRow({ legend, note, name, choices, value, onChange, dotFor, required, error }: {
  legend: string;
  /** Said beside the legend about the value already chosen there, not about any one choice. */
  note?: string;
  name: string;
  choices: readonly { value: string; label: string; hint?: string }[];
  value: string;
  onChange: (next: string) => void;
  /** Only the coverage row decides a colour, so only it shows dots. */
  dotFor?: (choice: string) => string | undefined;
  required?: boolean;
  error?: string;
}) {
  return (
    <fieldset className="cf-choice-row" role={required ? "radiogroup" : undefined} aria-required={required || undefined}
      aria-invalid={error ? true : undefined} aria-describedby={error ? `${name}-error` : undefined}
      tabIndex={required ? -1 : undefined} data-choice={name}>
      <legend>{legend}{note && <span className="cf-choice-row__hint">{note}</span>}{required && <span className="cf-required-mark" aria-hidden="true"> *</span>}</legend>
      <div className="cf-choice-row__items">
        {choices.map(choice => {
          const dot = dotFor?.(choice.value);
          return (
            <label key={choice.value} className={`cf-choice${value === choice.value ? " is-on" : ""}`} title={choice.hint}>
              <input type="radio" name={name} value={choice.value} checked={value === choice.value} required={required} onChange={() => onChange(choice.value)} />
              {dot && <i className="cf-choice__dot" style={{ "--cf-state": dot } as CSSProperties} aria-hidden="true" />}
              <span>{choice.label}</span>
            </label>
          );
        })}
      </div>
      {error && <p className="cf-choice-row__error" id={`${name}-error`} role="alert">{error}</p>}
    </fieldset>
  );
}

export interface ObservationDraft {
  /** The place being recorded. Absent when a whole selection is recorded at once. */
  subjectId?: string;
  /** A date alone is a complete answer: time is not required and is never invented. */
  occurredAt: string;
  coverage: CoverageStatus;
  assessment: HousingAssessment;
  sourceType: "STAFF_OBSERVATION" | "RESIDENT_REPORT" | "UNKNOWN";
  optionNotes?: OptionNotes;
  note: string;
  evidence: string[];
  followUp?: Observation['followUp'];
  /** Batch only: also confirm every unit in the selection free of 劏房. */
  confirmNoSubdivision?: boolean;
}

/**
 * One trial edit only. Moving between the phone sheet and desktop dialog remounts the form, so
 * retain its values in the parent until save or cancel.
 */
export interface TrialFormState {
  fields: DependentFields;
  category: string;
  values: FormData;
  details: boolean[];
}

export interface ObservationEditorProps {
  open: boolean;
  /** 試填草稿：父層保存、重掛載後交回來（預填欄位與「更多」開合），不代替人儲存。 */
  trialForm?: RefObject<TrialFormState | null>;
  targetLabel: string;
  subjectId?: string;
  subjectType?: "UNIT" | "BUILDING";
  /**
   * Recording one result at several units at once. The units are the caller's business —
   * the form is told how many there are so it can say so, and so it can offer the
   * statements that only make sense for a set: 跟進 is left out, because a follow-up is one
   * place needing one thing done, and ticking it here would open one task per unit without
   * anyone asking for that.
   */
  batch?: { units: number };
  /** On a phone the same picked set is named inside the sticky context, one removable chip per unit. */
  selectedUnits?: readonly { id: string; label: string }[];
  onRemoveUnit?: (unitId: string) => void;
  /** Sheet keeps the draft alive while the recorder goes back to choose another unit. */
  variant?: 'dialog' | 'sheet';
  onChangeContext?: () => void;
  /** This account's self-defined choices. They are managed under 設定 › 高級設定. */
  optionPrefs?: CustomOptions;
  /** 試用引導：每一步由人自己選，不因覆蓋狀態自動補上住房判斷或資料來源。 */
  guidedChoices?: boolean;
  /**
   * Pre-selects 住房判斷 where the subject itself already answers the question — a
   * 劏房 room exists only because someone split its unit into rooms, so "工作人員已
   * 確認" restates that split rather than adding to it. Visible and changeable: it is
   * a starting point on the form, not a value written behind the recorder's back.
   */
  defaultAssessment?: HousingAssessment;
  /**
   * Pre-selects 覆蓋狀態 with what the subject's own last record stands at. Unlike
   * `defaultAssessment` this is not a restatement of anything already known — it is a
   * previous visit's result, so the form says 沿用上次結果 beside it to be checked.
   * Absent where there is no such record: 已完成探訪 is the ordinary outcome, but a form
   * must not answer for a visit nobody has described yet.
   */
  defaultCoverage?: CoverageStatus;
  onClose: () => void;
  onSubmit: (draft: ObservationDraft) => Promise<void> | void;
}

const nowLocal = () => {
  const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000);
  return date.toISOString().slice(0, 16);
};
/** The date the form opens on. A date is required; the time is not prefilled, because nobody stated it. */
const todayLocal = () => nowLocal().slice(0, 10);
/**
 * The stored occurrence string. A time, when given, makes a full instant; without one the
 * date stays a date — the record keeps date precision rather than inventing 00:00 (CLAUDE.md §4).
 */
const occurredAtValue = (date: string, time: string): string => (time ? new Date(`${date}T${time}`).toISOString() : date);

/*
 * The fields a form opens with, from the two defaults. A default is marked touched:
 * an untouched seed would be treated as an automatic suggestion and wiped by the next
 * coverage change — and `assessment` is exactly the field `impliedByCoverage` resets to
 * blank, so the housing answer would vanish the moment someone corrected the coverage.
 *
 * Used both as the first state and by the reset, so the pre-selection is on screen from
 * the first paint rather than after an effect has flushed.
 */
const seedFields = (defaultCoverage?: CoverageStatus, defaultAssessment?: HousingAssessment): DependentFields => ({
  ...(defaultCoverage ? { coverage: { value: defaultCoverage, touched: true } } : {}),
  ...(defaultAssessment ? { assessment: { value: defaultAssessment, touched: true } } : {}),
});

/*
 * Coverage, housing and source must each be answered. Nothing is pre-chosen for
 * coverage on an ordinary unit. Optional follow-up details sit behind 更多.
 * Tasks are closed from the task itself (標記完成), not from this form.
 *
 * A 劏房 room is the one subject that opens with a field already answered, and the two
 * fields are answered for different reasons. 住房判斷 (`defaultAssessment`) restates what
 * the room already is: it is a room because someone split its unit. 覆蓋狀態
 * (`defaultCoverage`) is carried over from the room's own last record and is labelled as
 * carried over, because it is a previous visit's result rather than a restatement of this
 * one — and there is nothing to carry over for a room with no record, so it opens blank.
 * The recorder replaces either with one tap.
 */
export function ObservationEditor({ open, trialForm, targetLabel, subjectId, batch, selectedUnits, onRemoveUnit, variant = 'dialog', onChangeContext, optionPrefs = {}, defaultAssessment, defaultCoverage, guidedChoices = false, onClose, onSubmit }: ObservationEditorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [invalidField, setInvalidField] = useState("");
  /*
   * The dependent fields are controlled so a coverage change can fill them in. Reset
   * whenever the dialog opens, so a finished entry never seeds the next one.
   */
  const [fields, setFields] = useState<DependentFields>(() => seedFields(defaultCoverage, defaultAssessment));
  const [category, setCategory] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || variant !== 'dialog') return;
    if (open && !dialog.open) {
      triggerRef.current = document.activeElement as HTMLElement;
      dialog.showModal();
    } else if (!open && dialog.open) dialog.close();
  }, [open, variant]);

  useLayoutEffect(() => {
    if (!open) return;
    const draft = trialForm?.current;
    // Reset when the dialog opens, so a finished entry never seeds the next one; a draft the
    // parent kept across a remount is put back instead of thrown away.
    setFields(draft?.fields ?? seedFields(defaultCoverage, defaultAssessment));
    setCategory(draft?.category ?? ""); setError(""); setInvalidField("");
    if (!draft || !formRef.current) return;
    for (const el of formRef.current.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[name], textarea[name]')) {
      if (el.type === 'radio') continue;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = draft.values.has(el.name);
      else el.value = String(draft.values.get(el.name) ?? '');
    }
    formRef.current.querySelectorAll('details').forEach((el, i) => { el.open = draft.details[i] ?? false; });
  }, [open, defaultCoverage, defaultAssessment, trialForm]);

  useLayoutEffect(() => {
    const form = formRef.current;
    if (!trialForm || !form || !open) return;
    const save = () => {
      trialForm.current = { fields, category, values: new FormData(form),
        details: Array.from(form.querySelectorAll('details'), el => el.open) };
    };
    save();
    form.addEventListener('input', save);
    form.addEventListener('toggle', save, true);
    return () => {
      form.removeEventListener('input', save);
      form.removeEventListener('toggle', save, true);
    };
  }, [trialForm, open, fields, category]);

  const close = () => {
    if (saving) return;
    dialogRef.current?.close();
    onClose();
    if (variant === 'dialog') requestAnimationFrame(() => triggerRef.current?.focus());
  };

  /*
   * A self-defined choice and a built-in one arrive through the same field. A custom
   * choice stores its declared value and keeps its own wording beside it; a built-in
   * stores itself and keeps nothing. The colour pipeline never sees the wording.
   */
  const resolve = (field: OptionField, chosen: string): { value?: string; note?: string } => {
    const custom = customOptionFor(field, optionPrefs, chosen);
    return custom ? { value: custom.mapsTo, note: custom.label } : { value: chosen || undefined };
  };
  /** What a chosen menu entry would actually store — a custom entry stores its declared value. */
  const resolved = (field: OptionField, chosen: string | undefined) => resolve(field, chosen ?? "").value ?? "";
  /*
   * The radios are visually hidden, so a native validation bubble is anchored to a 1px
   * input instead of the choice the recorder can see. The form opts out of native bubbles;
   * the same required answers are checked here, then the visible group is centred and
   * focused. `required` stays on the inputs as the DOM/SSR statement of the business rule.
   */
  const showValidation = (name: string, message: string) => {
    setInvalidField(name); setError(message);
    requestAnimationFrame(() => {
      const form = formRef.current;
      const target = form?.querySelector<HTMLElement>(`[data-choice="${name}"]`)
        ?? form?.querySelector<HTMLElement>(`[name="${name}"]`);
      if (!target) return;
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
    });
  };
  const clearValidation = (name: string) => {
    if (invalidField !== name) return;
    setInvalidField(""); setError("");
  };
  const choiceError = (name: string) => invalidField === name ? error : undefined;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    setSaving(true); setError(""); setInvalidField("");
    try {
      const occurredDate = value("occurredDate");
      if (!occurredDate) { showValidation("occurredDate", "請選擇發生日期。"); return; }
      const coverage = resolve("coverage", value("coverageStatus"));
      const assessment = resolve("assessment", fields.assessment?.value ?? "");
      const sourceType = resolve("sourceType", fields.sourceType?.value ?? "");
      if (!coverage.value) { showValidation("coverageStatus", "請選擇覆蓋狀態。"); return; }
      if (!assessment.value) { showValidation("housingAssessment", "請選擇住房判斷。"); return; }
      if (!sourceType.value) { showValidation("sourceType", "請選擇資料來源。"); return; }
      if (!value("followUpReason") && (["assignee", "timingNote", "followUpDueAt"].some(key => value(key)) || category)) {
        showValidation("followUpReason", "已填跟進資料，請寫明跟進行動。"); return;
      }
      // 接觸結果 is not asked, so it is not stored: a value nobody confirmed is not a fact.
      const optionNotes: OptionNotes = { coverage: coverage.note, assessment: assessment.note, sourceType: sourceType.note };
      await onSubmit({
        subjectId,
        coverage: coverage.value as CoverageStatus,
        assessment: assessment.value as HousingAssessment,
        sourceType: sourceType.value as ObservationDraft["sourceType"],
        optionNotes: Object.values(optionNotes).some(Boolean) ? optionNotes : undefined,
        occurredAt: occurredAtValue(occurredDate, value("occurredTime")),
        note: value("note"),
        evidence: value("evidence").split(/\n|；/).map((item) => item.trim()).filter(Boolean),
        followUp: value("followUpReason") ? { action: value("followUpReason"), dueDate: value("followUpDueAt") || undefined, status: "OPEN", category: (category || undefined) as NonNullable<Observation['followUp']>['category'], assignee: value("assignee") || undefined, timingNote: value("timingNote") || undefined } : undefined,
        confirmNoSubdivision: data.has("confirmNoSubdivision") || undefined,
      });
      dialogRef.current?.close();
      onClose();
      requestAnimationFrame(() => triggerRef.current?.focus());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "未能儲存，草稿仍保留在表格中。請稍後再試。");
    } finally { setSaving(false); }
  };

  const form = (
      <form ref={formRef} className={`cf-editor${variant === 'sheet' ? ' cf-editor--sheet' : ''}`} onSubmit={submit} noValidate>
        <header className={`cf-dialog__header${variant === 'sheet' ? ' cf-editor__context' : ''}`}><div><span className="cf-eyebrow">記錄今次結果</span><div className="cf-editor__target"><h2 id="observation-title">{targetLabel}</h2>{variant === 'sheet' && onChangeContext && <button type="button" className="cf-editor__change" onClick={onChangeContext}>更改</button>}</div>{variant === 'sheet' && selectedUnits && <ul className="cf-editor__selected" aria-label="本次已選單位">{selectedUnits.map(unit => <li key={unit.id}><span>{unit.label}</span>{onRemoveUnit && <button type="button" aria-label={`取消本次 ${unit.label}`} onClick={() => onRemoveUnit(unit.id)}><X size={14} /></button>}</li>)}</ul>}</div><button type="button" className="cf-icon-button" onClick={close} aria-label="關閉"><X /></button></header>
        {/* The one scrolling part of the form: the header above and the action bar below stay put,
            so the close and save keys are visible however long the answers are. */}
        <div className="cf-editor__body">
        {/* One batch writes the same result to every picked unit. A follow-up filled here is
            also written once per picked unit, so a batch visit can leave each door its own
            task; leaving it blank writes none, exactly like a single record (2026-11-15). */}
        {batch ? <p className="cf-editor__batch">會為已選的 {batch.units} 個單位各寫入一筆相同的記錄。跟進如填寫，亦會為每個單位各開一項。</p> : null}
        {/* The dot beside a coverage choice is the colour it produces, from the same rule the map uses. */}
        <div className="cf-choice-grid">
          <ChoiceRow legend="覆蓋狀態" name="coverageStatus" required error={choiceError("coverageStatus")}
            // Said only while the carried-over value is the one still chosen: once the
            // recorder picks another, nothing here is following the last record any more.
            note={defaultCoverage && fields.coverage?.value === defaultCoverage ? "沿用上次結果" : undefined}
            choices={menuChoices("coverage", optionPrefs)}
            value={fields.coverage?.value ?? ""}
            onChange={next => { clearValidation("coverageStatus"); setFields(guidedChoices ? { ...fields, coverage: { value: next, touched: true } } : { ...applyCoverageChange(fields, resolved("coverage", next)), coverage: { value: next, touched: true } }); }}
            dotFor={choice => choice ? stateColors[previewState(resolved("coverage", choice) as CoverageStatus, undefined, false)] : undefined} />
          <ChoiceRow legend="住房判斷" name="housingAssessment" required error={choiceError("housingAssessment")}
            choices={menuChoices("assessment", optionPrefs)}
            value={fields.assessment?.value ?? ""}
            onChange={next => { clearValidation("housingAssessment"); setFields(markTouched(fields, "assessment", next)); }} />
          <ChoiceRow legend="資料來源" name="sourceType" required error={choiceError("sourceType")}
            choices={menuChoices("sourceType", optionPrefs)}
            value={fields.sourceType?.value ?? ""}
            onChange={next => { clearValidation("sourceType"); setFields(markTouched(fields, "sourceType", next)); }} />
        </div>
        <div className="cf-form-grid">
          {/* Required, and only the date: leaving the time empty keeps the record at date
              precision instead of inventing an hour from the entry moment. */}
          <label><span>發生日期</span><input type="date" name="occurredDate" defaultValue={todayLocal()} required onChange={() => clearValidation("occurredDate")} /></label>
          <label><span>發生時間（可選）</span><input type="time" name="occurredTime" /></label>
          <label className="cf-field--wide"><span>記錄內容{batch ? "（會寫進每個單位）" : ""}</span><textarea name="note" rows={3} placeholder="看到、聽到或獲告知的內容，以及原話；不確定的地方照實寫。" /></label>
        </div>
        <details className="cf-more"><summary>更多</summary>
          <div className="cf-form-grid"><label className="cf-field--wide"><span>依據</span><input name="evidence" placeholder="例如：門牌細分；居民口述" /></label></div>
        </details>
        {batch && <label className="cf-editor__confirm"><input type="checkbox" name="confirmNoSubdivision" /><span>同時確認這些單位無劏房</span></label>}
        <fieldset className="cf-followup-fields"><legend><CalendarDays size={17} />跟進（可選）</legend><label><span>跟進行動</span><input name="followUpReason" placeholder={batch ? "例如：傍晚再訪（每個單位各開一項）" : "例如：傍晚再訪"} onChange={() => clearValidation("followUpReason")} /></label><label><span>限期</span><input type="date" name="followUpDueAt" /></label></fieldset>
        <details className="cf-more"><summary>更多跟進資料</summary>
          {/* A blank category is allowed: "not classified" is not the same as "general". */}
          <div className="cf-choice-grid cf-choice-grid--followup">
            <ChoiceRow legend="跟進類別" name="category"
              choices={[{ value: "", label: "未分類" }, ...Object.entries(supportCategoryLabels).map(([key, label]) => ({ value: key, label }))]}
              value={category}
              onChange={setCategory} />
          </div>
          <div className="cf-form-grid"><label><span>負責人</span><input name="assignee" /></label><label className="cf-field--wide"><span>時間原話／待確認</span><input name="timingNote" placeholder="例如：翌日午後，實際日期待確認" /></label></div>
        </details>
        {/* 提示在錯誤條之上，儲存鍵在錯誤條之下：錯誤條夾在兩者之間，貼着捲動區底邊，不會蓋住儲存鍵。 */}
        <p className="cf-editor__hint">儲存後舊記錄仍會保留。</p>
        {error && !["coverageStatus", "housingAssessment", "sourceType"].includes(invalidField) && <p role="alert" className="cf-error"><AlertCircle size={17} />{error}</p>}
        </div>
        <footer className="cf-dialog__footer"><div data-practice="record" /><div><button type="button" className="cf-button cf-button--ghost" onClick={close}>取消</button><button className="cf-button cf-button--primary" data-guide="save-record" disabled={saving}><Save size={17} />{saving ? "儲存中…" : "儲存記錄"}</button></div></footer>
      </form>
  );
  if (variant === 'sheet') return <section className="cf-observation-sheet" aria-labelledby="observation-title">{form}</section>;
  return <dialog aria-labelledby="observation-title" ref={dialogRef} className="cf-dialog" onCancel={(event) => { event.preventDefault(); close(); }} onClose={() => { if (open && !saving) onClose(); }}>{form}</dialog>;
}

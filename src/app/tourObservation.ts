import type { CoverageStatus, HousingAssessment } from '../domain/types';
import type { TrialFormState } from '../components/ObservationEditor';

/** 導覽要填的示範值（MEMBER 文檔第 14–22 屏）。日期由呼叫方傳入，這裏不造日期，也不造時分秒。 */
export interface TourObservationValues {
  coverage: CoverageStatus; assessment: HousingAssessment; source: string;
  occurredDate: string; occurredTime: string; note: string;
  followUpAction: string; followUpDueDate: string; followUpCategory: string;
  followUpAssigneeId: string; followUpAssigneeName: string; timingNote: string;
}

/**
 * 第 14–22 屏的示範值，用 App 自己的選項詞表（覆蓋、住房判斷、資料來源、跟進）：
 * 已完成探訪／已確認／已留低單張／再訪派單張／限期留空／一般跟進／示範員工 A／下星期午後方便。
 *
 * `occurredDate` 由呼叫方傳入；時間留空（這筆只記日期），限期留空（原話留在 `timingNote`）。
 * `followUpAssigneeId` 留空：資料模型沒有員工編號，負責人只有名字（`followUpAssigneeName`）。
 */
export function tourObservationValues(occurredDate: string): TourObservationValues {
  return {
    coverage: "VISITED_NO_FINDING",
    assessment: "STAFF_VERIFIED",
    source: "STAFF_OBSERVATION",
    occurredDate,
    occurredTime: "",
    note: "已留低單張",
    followUpAction: "再訪派單張",
    followUpDueDate: "",
    followUpCategory: "GENERAL",
    followUpAssigneeId: "",
    followUpAssigneeName: "示範員工 A",
    timingNote: "下星期午後方便",
  };
}

/**
 * 把示範值寫成試填草稿：三個必答選項走 `fields`、跟進類別走 `category`，其餘欄位照表單自己的
 * `name` 放進 `values`。兩個「更多」都打開，示範值（依據、跟進類別、負責人）才看得見。
 */
export function tourObservationFormDraft(values: TourObservationValues): TrialFormState {
  const data = new FormData();
  data.set("occurredDate", values.occurredDate);
  data.set("occurredTime", values.occurredTime);
  data.set("note", values.note);
  data.set("followUpReason", values.followUpAction);
  data.set("followUpDueAt", values.followUpDueDate);
  data.set("assignee", values.followUpAssigneeName);
  data.set("timingNote", values.timingNote);
  return {
    fields: {
      coverage: { value: values.coverage, touched: true },
      assessment: { value: values.assessment, touched: true },
      sourceType: { value: values.source, touched: true },
    },
    category: values.followUpCategory,
    values: data,
    details: [true, true],
  };
}

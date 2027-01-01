/** App 在真人操作真的成功後記下的旗標；導覽只讀不改。 */
export interface GuideFlags {
  /** 同一次引導內已成功匯出目前 Excel。 */
  exported: boolean;
  /** 同一次引導內已成功載入示範記錄。 */
  demoLoaded: boolean;
  /** 同一次引導內已成功新增大廈。 */
  buildingAdded: boolean;
  /** 同一次引導內已成功新增樓層／單位。 */
  floorAdded: boolean;
  /** 同一次引導內已成功分間。 */
  splitDone: boolean;
  /** 同一次引導內已成功儲存記錄。 */
  saved: boolean;
  /** 目前選中的位置是一間劏房（有 parentUnitId 的單位）。 */
  selectedRoom: boolean;
}

export const GUIDE_FLAGS_INITIAL: GuideFlags = {
  exported: false,
  demoLoaded: false,
  buildingAdded: false,
  floorAdded: false,
  splitDone: false,
  saved: false,
  selectedRoom: false,
};

import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { OutreachSnapshot } from "../domain/types";
import type { StructureChange } from "../domain/structure";
import { RoomSplitPanel } from "./RoomSplitPanel";

interface Props {
  snapshot: OutreachSnapshot;
  buildingId: string;
  /** The unit whose 劏房 panel is open above the add-floors form. */
  splitUnitId?: string;
  onCloseSplit: () => void;
  /** Returns the refusal in staff wording, if any. */
  onChange: (change: StructureChange) => string | undefined;
  /** Deletes the unit open under the split form, with the same backup gate as any removal. */
  onDeleteUnit?: (unitId: string) => void;
  /**
   * Whether this account may delete structure. Members may add and split but not remove,
   * so the hint says so in place of operations they will not be offered (2026-10-19).
   */
  canDelete?: boolean;
}

/**
 * Experimental structure editor. Floors are added here; units are added, split and deleted
 * from the matrix above, where they already are — one place per thing, and no selection to
 * keep in step with what the grid shows.
 *
 * Layout: the 劏房 panel of the open unit sits first, directly under the cell that opened it,
 * and the add-floors form is the panel's fixed action bar at the bottom. The bar is sticky to
 * the bottom of whatever scrolls this panel, so 新增樓層 is reachable wherever the panel is
 * read; the split form is pinned to the top of that bar (see `--cf-structure-bar`), which keeps
 * the 分間 button on screen just above the bar instead of sliding under it.
 */
export function StructureBar({ snapshot, buildingId, splitUnitId, onCloseSplit, onChange, onDeleteUnit, canDelete = true }: Props) {
  const floors = snapshot.floors.filter(f => f.buildingId === buildingId);
  const top = floors.reduce<string | undefined>((a, f) => (!a || f.level > (snapshot.floors.find(x => x.id === a)?.level ?? 0) ? f.id : a), undefined);
  const topUnits = top ? snapshot.units.filter(u => u.floorId === top && !u.parentUnitId).length : 0;
  const [count, setCount] = useState("1");
  const [perFloor, setPerFloor] = useState(String(topUnits || 4));
  const [problem, setProblem] = useState<string>();
  const rootRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);

  /*
   * The action bar's height is content-dependent — the row wraps on a narrow phone — so it is
   * measured and handed to the split form as `--cf-structure-bar`, which is how that form is
   * pinned above the bar rather than under it. No observer (or no DOM, as on the server):
   * the stylesheet's fallback offset stands in.
   */
  useEffect(() => {
    const root = rootRef.current;
    const bar = actionsRef.current;
    if (!root || !bar || typeof ResizeObserver === "undefined") return;
    const measure = () => root.style.setProperty("--cf-structure-bar", `${bar.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="cf-structure" role="region" aria-label="編輯結構（實驗）" ref={rootRef}>
      {/* Keyed on the unit, so opening another one starts a clean form rather than carrying
          over what was typed or refused for the last. The panel speaks for its own refusals,
          so this row's message is cleared rather than said twice. */}
      {splitUnitId && <RoomSplitPanel key={splitUnitId} snapshot={snapshot} unitId={splitUnitId} onStructureChange={change => { setProblem(undefined); return onChange(change); }} onClose={onCloseSplit} canDelete={canDelete} />}
      {splitUnitId && onDeleteUnit && canDelete && <div className="cf-structure__delete"><button type="button" onClick={() => onDeleteUnit(splitUnitId)}><Trash2 size={15} />刪除本單位</button></div>}
      <p className="cf-structure__hint">{canDelete
        ? "點樓層格子設定劏房間數或刪除本單位；每層右邊的 ＋／－ 加減一個單位，✕ 刪除整層。有記錄的會先問一次。"
        : "員工可以新增樓層、加單位和分拆劏房，但不能刪除樓層、單位或劏房（即使是自己新增的）。如需刪除，請聯絡管理員。"}</p>
      {/* Last in the scrolling part, so a refusal sits right above the button that produced it. */}
      {problem && <p className="cf-structure__problem" role="alert">{problem}</p>}
      <div className="cf-structure__actions" ref={actionsRef}>
        <form className="cf-structure__row" onSubmit={e => { e.preventDefault(); setProblem(onChange({ kind: "addFloors", buildingId, count: Number(count), unitsPerFloor: Number(perFloor) })); }}>
          <span>在頂層之上新增</span>
          <input type="number" min={1} max={100} value={count} onChange={e => setCount(e.target.value)} aria-label="新增層數" />
          <span>層，每層</span>
          <input type="number" min={0} max={24} value={perFloor} onChange={e => setPerFloor(e.target.value)} aria-label="每層單位數" />
          <span>個單位</span>
          <button type="submit" data-guide="add-floor"><Plus size={14} />新增樓層</button>
        </form>
        {/* Where the tour's own bar docks; inside the fixed action bar, so it is never scrolled away. */}
        <div data-practice="structure" />
      </div>
    </div>
  );
}

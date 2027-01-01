import { overlappingBuildings, type SpatialBuilding } from './buildingOverlaps';
import { OverlapNotice } from './OverlapNotice';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { GeoJSONSource, Map as LibreMap, MapMouseEvent } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import { CornerDownLeft, MapPin, Trash2, Undo2, X } from 'lucide-react';
import { footprintEditorColors } from '../domain/presentation';
import type { NewBuildingInput } from '../data/newBuilding';
import { area, type Origin } from './footprintGeometry';
import { findOsmFootprint, type FootprintMatch } from './osmFootprint';
import { addressFromTab, buildingInput, fillFromPlace, seedRing, shapeNote, type AddBuildingForm, type Picked } from './addBuildingDraft';
import { suggestNearbyAddress, type KnownBuilding } from './nearbyAddress';
import { nearbyBuilding, type PlaceResult } from './placeSearch';
import { CLOSED, searchBox, showsNothing } from './searchBox';
import { DEMO_PLACES, searchDemoPlaces } from './demoPlaces';
import { useFootprintShape } from './useFootprintShape';
import { formatDeviceDistance, rankPlacesByProximity, usableDeviceFix, type DeviceFix } from '../domain/deviceLocation';

interface Props {
  map: LibreMap;
  /** Buildings already on the atlas; the nearest one words the address suggestion. */
  neighbours?: readonly KnownBuilding[];
  buildings: readonly SpatialBuilding[];
  onSelectBuilding: (id: string) => void;
  onAdd: (input: NewBuildingInput) => { error: string; field: string } | undefined;
  onCancel: () => void;
  find?: (p: { lng: number; lat: number }) => Promise<FootprintMatch>;
  /**
   * Look up a building by name. Without it the search box is not offered at all — the switch
   * lives on the server, which refuses the request whether or not the box is drawn.
   */
  search?: (query: string) => Promise<PlaceResult[]>;
  /** What the search box suggests. The demo passes examples from its own fictional list rather than a real building's name. */
  searchPlaceholder?: string;
  /** A device-only fix, sampled once when each search returns; never sent to the address service. */
  deviceLocation?: DeviceFix;
  /** 導覽草稿：只預填欄位，不會自己儲存或新增。 */
  tourDraft?: TourAddDraft;
}

/**
 * 導覽代理預備好的草稿。`query` 有值時，面板用內置候選（`demoPlaces`）跑一次本地搜尋：
 * 不聯網、不自動儲存、不自動新增，結果照平常的搜尋結果列出來由人選。
 * `point` 有值時，面板開著就照這個坐標手動選一次點（等同右鍵）；`candidateId` 有值時，
 * 搜尋結果裏預選這個候選（等同選了它）。兩者都不聯網、不自動儲存、不自動新增。
 */
export interface TourAddDraft {
  name?: string; address?: string; query?: string;
  /** 手動選點的坐標（等同在該處按右鍵）：不查底圖輪廓、不自動儲存、不自動新增。 */
  point?: { lng: number; lat: number };
  /** 預選這個候選（等同選了它）：填樓名／地址並把選點移到候選位置，不查底圖輪廓。 */
  candidateId?: string;
}

const SOURCE = 'add-preview', LAYERS = ['add-preview-point'];
/** The picked-place form lives inside the scrolling body, so its submit button in the fixed bar names it. */
const FORM_ID = 'add-building-form';
const C = footprintEditorColors;
/** No spot picked yet, so the editor has nothing to measure from; it stays switched off. */
const NOWHERE: Origin = { lng: 0, lat: 0 };

/** Pick a spot on the flat map — left-click for a mapped building, right-click for a new one — then name it and shape it. */
export function AddBuildingPanel({ map, neighbours, buildings, onSelectBuilding, onAdd, onCancel, find = findOsmFootprint, search, searchPlaceholder, deviceLocation, tourDraft }: Props) {
  const [picked, setPicked] = useState<Picked>();
  // 導覽草稿在第一次渲染就填好（預填，不是代填：人改過之後只有草稿本身再變才覆蓋）。
  const [form, setForm] = useState<AddBuildingForm>(() => ({ name: tourDraft?.name ?? '', address: tourDraft?.address ?? '' }));
  const [problem, setProblem] = useState<{ text: string; field?: string }>();
  const [drawn, setDrawn] = useState<number[][]>();
  /** Why the outline would not take the last shape edit, in the editor's words. */
  const [shapeRefusal, setShapeRefusal] = useState<string>();
  // The whole search box in one place, so 「找不到」 cannot outlive the search it was about.
  const [box, send] = useReducer(searchBox, undefined, () => (tourDraft?.query ? { ...CLOSED, query: tourDraft.query } : CLOSED));
  /** The spot came from a search result, so only that pick raises 「可能重複」. */
  const [chosenBySearch, setChosenBySearch] = useState(false);
  const searchTicket = useRef(0);
  const locationRef = useRef(deviceLocation);
  locationRef.current = deviceLocation;
  const pickCount = useRef(0);
  const nameRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** The draft query whose local search has already run; the same words never search twice. */
  const draftedQuery = useRef('');

  // 草稿只預填欄位：面板開著時草稿改變才再套一次，草稿沒填的欄位不蓋掉已輸入的字。
  useEffect(() => {
    const name = tourDraft?.name, address = tourDraft?.address;
    if (!name && !address) return;
    setForm(current => (current.name === (name || current.name) && current.address === (address || current.address)
      ? current : { name: name || current.name, address: address || current.address }));
  }, [tourDraft?.name, tourDraft?.address]);

  // 草稿帶查詢詞時，只用內置候選跑一次本地搜尋：不聯網、不自動儲存、不自動新增。
  useEffect(() => {
    const words = tourDraft?.query?.trim() ?? '';
    if (words.length < 2 || words === draftedQuery.current) return;
    draftedQuery.current = words;
    const ticket = ++searchTicket.current;
    const found = searchDemoPlaces(DEMO_PLACES, words);
    send({ kind: 'asked', requestId: ticket });
    send({ kind: 'found', requestId: ticket, results: rankPlacesByProximity(found, locationRef.current), originalResults: found });
  }, [tourDraft?.query]);

  // The outline is a draft like the name: picked from the basemap, then dragged into shape here
  // rather than in a second mode, and handed over with the rest of the form.
  const seed = useMemo(() => (picked ? seedRing(picked) : undefined), [picked]);
  const outline = drawn ?? seed;
  const collisions = outline ? overlappingBuildings(outline, buildings) : [];
  const origin = useMemo(() => (picked ? { lng: picked.point.lng, lat: picked.point.lat } : NOWHERE), [picked]);
  // A move answers whatever the last refusal was about, so nothing stale is left standing.
  const acceptOutline = (next: number[][]) => { setDrawn(next); setShapeRefusal(undefined); };
  const shape = useFootprintShape(map, origin, outline ?? [], acceptOutline, !!outline);
  const { forget, onShape } = shape;
  // A new spot is a new outline, so the undos of the last one go with it.
  useEffect(() => { forget(); }, [picked, forget]);
  // Still the very array the basemap handed over: putting it back with 用地圖形狀 hands back that
  // same array, so an outline someone only looked at is still recorded as OpenStreetMap's.
  const edited = !!outline && outline !== seed;

  useEffect(() => {
    const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
    map.addSource(SOURCE, { type: 'geojson', data: empty });
    map.addLayer({ id: 'add-preview-point', source: SOURCE, type: 'circle', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 6, 'circle-color': C.outline, 'circle-stroke-color': C.handle, 'circle-stroke-width': 2 } });
    map.getCanvas().style.cursor = 'crosshair';
    return () => { for (const id of [...LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(SOURCE)) map.removeSource(SOURCE); map.getCanvas().style.cursor = ''; };
  }, [map]);

  // The spot itself, which is all there is to show until there is an outline to drag.
  useEffect(() => {
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: !picked ? [] : [
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [picked.point.lng, picked.point.lat] } },
    ] });
  }, [map, picked]);

  /**
   * A spot is a spot whether it was clicked or found by name: it moves the pick, asks the
   * basemap about the outline, and leaves the words to the person. A right-click is the one
   * difference — it asks for a building the basemap does not have, so nothing is matched.
   */
  const pickAt = useCallback((point: { lng: number; lat: number }, manual: boolean) => {
    const ticket = ++pickCount.current;
    setPicked({ point, ...(manual ? { manual: true } : {}) }); setDrawn(undefined); setShapeRefusal(undefined); setProblem(undefined);
    // Keep the picked building clear of this panel, which sits at the bottom of the map: the spot
    // lands in the middle of the part of the map the panel leaves uncovered.
    const canvas = map.getCanvas();
    const canvasBox = canvas.getBoundingClientRect();
    const covered = Math.max(0, canvasBox.bottom - (panelRef.current?.getBoundingClientRect().top ?? canvasBox.bottom));
    map.easeTo({ center: [point.lng, point.lat], offset: [0, -Math.round(Math.min(covered / 2, canvas.clientHeight * .45))], duration: 450 });
    if (manual) return;
    find(point).then(match => { if (ticket === pickCount.current) setPicked({ point, match }); },
      () => { if (ticket === pickCount.current) setPicked({ point, match: { kind: 'none', reason: '地圖資料未能連接' } }); });
  }, [map, find]);

  useEffect(() => {
    const place = (e: MapMouseEvent, manual: boolean) => {
      // A click on the outline is someone shaping the building, not choosing a new place for it.
      if (onShape(e.point)) return;
      setChosenBySearch(false);
      pickAt({ lng: e.lngLat.lng, lat: e.lngLat.lat }, manual);
    };
    const click = (e: MapMouseEvent) => place(e, false);
    const contextmenu = (e: MapMouseEvent) => place(e, true);
    map.on('click', click);
    map.on('contextmenu', contextmenu);
    return () => { map.off('click', click); map.off('contextmenu', contextmenu); };
  }, [map, pickAt, onShape]);

  // 草稿帶坐標時，面板開著就照這個坐標手動選一次點（等同在該處按右鍵）：
  // 不查底圖輪廓、不自動儲存、不自動新增；同一個坐標只套一次。
  const draftedPoint = useRef('');
  useEffect(() => {
    const point = tourDraft?.point;
    if (!point) return;
    const key = `${point.lng},${point.lat}`;
    if (key === draftedPoint.current) return;
    draftedPoint.current = key;
    pickAt(point, true);
  }, [tourDraft?.point, pickAt]);

  // 草稿指定候選時，結果一列出來就預選它（等同選了它）：填樓名／地址、收起結果列表、
  // 把選點移到候選位置。選點照手動選點做（不聯網查底圖輪廓），面板顯示的是「手動新增」那一句。
  const draftedCandidate = useRef('');
  useEffect(() => {
    const id = tourDraft?.candidateId;
    if (!id || id === draftedCandidate.current) return;
    const result = box.results.find(item => item.id === id);
    if (!result) return;
    draftedCandidate.current = id;
    send({ kind: 'chosen' });
    setChosenBySearch(true);
    setForm(current => fillFromPlace(current, result));
    pickAt({ lng: result.lng, lat: result.lat }, true);
  }, [tourDraft?.candidateId, box.results, pickAt]);

  const first = !!picked && pickCount.current === 1;
  useEffect(() => { if (first) nameRef.current?.focus(); }, [first]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onCancel]);

  // Where the new building is, said the way a field note would: after the nearest one on the atlas.
  const suggestion = useMemo(() => (picked ? suggestNearbyAddress(picked.point, neighbours ?? []) : undefined), [picked, neighbours]);
  const fillAddress = () => setForm(current => (suggestion ? { ...current, address: suggestion.text } : current));

  const submitSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const words = box.query.trim();
    if (!search || words.length < 2 || box.searching) return;
    const ticket = ++searchTicket.current;
    send({ kind: 'asked', requestId: ticket });
    try {
      const found = await search(words);
      // One position snapshot per returned result set; later watch updates cannot reorder a
      // list under someone's finger. Both orders pass the reducer's request guard together,
      // so a late response cannot replace the restoration copy of a newer search.
      send({ kind: 'found', requestId: ticket, results: rankPlacesByProximity(found, locationRef.current), originalResults: found });
    } catch (error) {
      send({ kind: 'failed', requestId: ticket, message: error instanceof Error ? error.message : '搜尋未成功，請再試一次。' });
    }
  };

  // Turning location off (or losing a usable fix) removes local distance labels immediately
  // and restores this same result set to the server's order, without another network request.
  useEffect(() => {
    if (usableDeviceFix(deviceLocation) || !box.results.some(result => result.distanceMetres !== undefined)) return;
    send({ kind: 'restored' });
  }, [deviceLocation, box.results]);

  /**
   * A result is a place to look at, not a record: it moves the pick and fills the two fields.
   * The name is filled even over one already typed — searching again is the later answer.
   *
   * Clearing the list is the end of this search, so the flag that says a search came back
   * empty goes with it; otherwise the panel tells the person 「找不到」 about the result they
   * have just chosen, one line under it.
   */
  const choosePlace = (result: PlaceResult) => {
    send({ kind: 'chosen' }); setChosenBySearch(true);
    setForm(current => fillFromPlace(current, result));
    pickAt({ lng: result.lng, lat: result.lat }, false);
  };

  // A searched name can point at a building the atlas already has; saying so is a warning with
  // a way to get there, not a block — the outline check still decides whether it can be added.
  const occupied = useMemo(() => (chosenBySearch && picked
    ? nearbyBuilding(picked.point, buildings.map(b => ({ id: b.id, name: b.name, lng: b.longitude, lat: b.latitude })))
    : undefined), [chosenBySearch, picked, buildings]);
  const keydown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Tab' || e.shiftKey) return;
    const from = e.target === nameRef.current ? 'name' : e.target === addressRef.current ? 'address' : 'other';
    if (!addressFromTab(from, form.address, suggestion)) return;
    e.preventDefault(); fillAddress(); addressRef.current?.focus();
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!picked || (!picked.manual && !picked.match) || shape.problem || collisions.length) return;
    const refused = onAdd(buildingInput(form, picked, outline ? { ring: outline, edited } : undefined));
    setProblem(refused ? { text: refused.error, field: refused.field } : undefined);
  };
  const note = picked ? shapeNote(picked) : undefined;
  // Where 用地圖形狀 can put the outline back, when the basemap had one to offer.
  const matched = picked && !picked.manual && picked.match && picked.match.kind !== 'none' ? picked.match.ring : undefined;
  const field = (name: keyof typeof form) => ({ value: form[name], 'aria-invalid': problem?.field === name || undefined, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [name]: e.target.value }) });
  const canSubmit = !!picked && (picked.manual || !!picked.match) && !shape.problem && collisions.length === 0;

  return (
    <div className="fp-editor add-building" role="region" aria-label="新增大廈" ref={panelRef}>
      <div className="fp-editor__head">
        <strong>新增大廈</strong>
        <button type="button" className="add-building__close" aria-label="取消新增大廈" onClick={onCancel}><X size={16} /></button>
      </div>
      {/* 選好位置後收起搜尋框與結果：下面只留名稱、地址，需要時再按「重新搜尋」。 */}
      {search && !picked && <form className="add-building__search" role="search" onSubmit={submitSearch}>
        <label htmlFor="add-building-search">大廈名稱或地址</label>
        <div className="add-building__search-row">
          <input id="add-building-search" data-guide="search-building" value={box.query} onChange={e => send({ kind: 'typed', words: e.target.value })} placeholder={searchPlaceholder ?? '例如：福滿大廈、下鄉道 3 號'} aria-label="大廈名稱或地址" />
          <button type="submit" disabled={box.searching || box.query.trim().length < 2}>{box.searching ? '搜尋中…' : '搜尋'}</button>
        </div>
      </form>}
      {!picked && box.results.length > 0 && <ul className="add-building__results" aria-label="搜尋結果">
        {box.results.some(result => result.distanceMetres !== undefined) && <li className="add-building__distance-note">已按搜尋相關度及裝置距離排序；距離只作參考。</li>}
        {box.results.map(result => <li key={result.id}>
          <button type="button" onClick={() => choosePlace(result)}>
            <span className="add-building__result-name">{result.name}</span>
            {result.address && result.address !== result.name && <small>{result.address}</small>}
            {result.distanceMetres !== undefined && <small className="add-building__distance">{formatDeviceDistance(result.distanceMetres)}</small>}
          </button>
        </li>)}
      </ul>}
      {/* 中間只有這一區捲動；搜尋候選自己捲（上面的清單），操作欄常駐在下面。 */}
      <div className="add-building__body">
        {!picked && box.problem && <p className="fp-editor__note is-problem" role="status">{box.problem}</p>}
        {!picked && showsNothing(box) && <p className="fp-editor__note" role="status">找不到「{box.query.trim()}」，可換個名稱再試，或直接在地圖上點位置。</p>}
      {occupied && <p className="add-building__duplicate" role="status">
        這個位置已有「{occupied.name.trim() || '未命名大廈'}」，可能是同一幢大廈。
        <button type="button" onClick={() => onSelectBuilding(occupied.id)}>前往該大廈</button>
      </p>}
      {!picked ? <p className="fp-editor__hint">在地圖上<b>點一下大廈</b>的位置，系統會套用底圖上這幢建築的形狀；在空白位置<b>按右鍵</b>，就直接新增一個底圖上沒有的大廈單位。地址可以留空，大廈編號會自動編；樓層之後在「編輯結構」加。按 Esc 取消。</p> : <form id={FORM_ID} onSubmit={submit} onKeyDown={keydown}>
        <p className={`fp-editor__note ${note?.check ? 'is-problem' : ''}`} role="status">{note?.text}<br /><small>點地圖其他位置可重新選擇{search && <>，或<button type="button" className="add-building__research" onClick={() => { setPicked(undefined); setDrawn(undefined); setShapeRefusal(undefined); setChosenBySearch(false); send({ kind: 'typed', words: box.query }); }}>重新搜尋</button></>}。</small></p>
        {outline && <details className="add-building__shape">
          <summary className="add-building__shape-summary">
            <span>形狀與面積</span>
            <small>面積 {Math.round(area(shape.points))} m² · {shape.points.length} 個頂點</small>
          </summary>
          <div className="add-building__shape-head">
            <button type="button" onClick={() => { setShapeRefusal(undefined); shape.undo(); }} disabled={!shape.canUndo} title="復原上一個改動"><Undo2 size={14} />復原</button>
            <button type="button" onClick={() => setShapeRefusal(shape.removeSelected())} disabled={shape.selected === undefined} title="刪除選中的頂點"><Trash2 size={14} />刪除頂點</button>
            {matched && <button type="button" onClick={() => { setShapeRefusal(undefined); shape.replace(matched); }} title="換回底圖上這幢建築的形狀"><MapPin size={14} />用地圖形狀</button>}
          </div>
          <p className="add-building__shape-hint">直接在地圖上拖動：拖<b>邊</b>＝平行移動（按住 Alt 可自由移動）· 拖<b>頂點</b> · 點邊中間的<b>小圓點</b>加頂點 · 選中頂點按 Delete 刪除 · ⌘Z 復原。</p>
        </details>}
        {(shape.problem ?? shapeRefusal) && <p className="fp-editor__note is-problem" role="status">{shape.problem ?? shapeRefusal}</p>}
        <OverlapNotice buildings={collisions} onSelect={onSelectBuilding} />
        <div className="add-building__grid">
          <label>大廈名稱<input ref={nameRef} {...field('name')} placeholder="例如：福滿大廈" required /></label>
          <label>地址（可留空）<input ref={addressRef} {...field('address')} placeholder={suggestion ? suggestion.text : '例如：第三街 88 號'} /></label>
        </div>
        {suggestion && !form.address.trim() && <button type="button" className="add-building__suggest" onClick={fillAddress}>
          <CornerDownLeft size={14} aria-hidden="true" />按 Tab 或點此填入「{suggestion.text}」
          <small>約 {Math.round(suggestion.distance)} 米外的{suggestion.name}</small>
        </button>}
        {/* 讓表單內按 Enter 仍然提交；看得見的提交鍵在下面的固定操作欄。 */}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>}
      </div>
      <div className="fp-editor__actions">
        <span className={problem ? 'is-problem' : undefined} role={problem ? 'alert' : undefined}>{problem?.text}</span>
        <button type="button" onClick={onCancel}>取消</button>
        <button type="submit" form={FORM_ID} className="is-primary" data-guide="add-building-submit" disabled={!canSubmit}>新增大廈</button>
      </div>
      <div data-practice="add" />
    </div>
  );
}

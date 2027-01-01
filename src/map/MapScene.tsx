import { scheduleFlatPitchLock } from './flatPitchLock';
import { buildingOverlapGroups, overlapGroupOf } from './buildingOverlaps';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Map as LibreMap, Marker, MercatorCoordinate, NavigationControl, ScaleControl, setWorkerUrl, type ExpressionSpecification, type GeoJSONSource, type MapMouseEvent, type StyleSpecification } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { Compass, Flag, Layers3, MapPinPlus, Minus, PenLine, Plus, RotateCcw, Scan, WifiOff } from 'lucide-react';
import { FootprintEditor } from './FootprintEditor';
import { AddBuildingPanel, type TourAddDraft } from './AddBuildingPanel';
import { searchPlaces } from './placeSearch';
import { DEMO_SEARCH_PLACEHOLDER, createDemoPlaceSearch } from './demoPlaces';
import type { NewBuildingInput } from '../data/newBuilding';
import { findOsmFootprint } from './osmFootprint';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { FeatureCollection, Polygon } from 'geojson';
import { buildingFeatures, duplicateMarkerOffsets, visibleBuildings, districtBounds, visibleDistrictLabels, DISTRICT_CAMERA, floorFeatures, floorBase, footprintOf, markerLabel, FLOOR_HEIGHT, type MapBuilding } from './mapModel';
import { easeInOutCubic, motionDuration, spatialMotion } from '../app/motion';
import { contextPosition, cutawayEnabled, CutawayTransition, CUTAWAY_DURATION, focusCameraState, focusHeight, shouldLowerBuilding, sightBearing, cameraGroundPoint } from './focusContext';
import { breakdownLabel, mapSceneColors, nodeTagLabel, stateColors, stateLabels, stateLegendNotes } from '../domain/presentation';
import { OUTREACH_STATES } from '../domain/types';
import { usableDeviceFix, type DeviceFix } from '../domain/deviceLocation';
import { DeviceLocationNotice } from '../location/DeviceLocationNotice';
import './map.css';

// MapLibre 6 ships a separate worker. Let Vite bundle and resolve it in both modes.
setWorkerUrl(mapWorkerUrl);

// The overview is a readable district model: real footprints, compressed context heights.
// Focused context keeps its existing camera-relative cutaway and source heights.
const overviewContextHeight: ExpressionSpecification = ['min', 24, ['*', ['get', 'height'], .35]];
const overviewContextBase: ExpressionSpecification = ['min', overviewContextHeight, ['*', ['get', 'base'], .35]];

/**
 * 正式底圖要從外部服務取樣式。手機網絡連不上或很慢時，MapLibre 的樣式載入會失敗或等很久，
 * 樓宇就畫不出來。這份簡易底圖直接用 OpenFreeMap 的向量圖層（與正式底圖同一來源、同樣免費，
 * 不使用 OpenStreetMap 義工圖磚），不須再取一次樣式 JSON；即使圖磚暫時拿不到，樓宇仍會畫在
 * 底色上，不會卡在「正在載入」或被 OSM 403 擋住。
 */
const FALLBACK_MAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    openmaptiles: {
      type: 'vector' as const,
      url: 'https://tiles.openfreemap.org/planet',
      attribution: '© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors',
    },
  },
  layers: [
    { id: 'fallback-background', type: 'background' as const, paint: { 'background-color': mapSceneColors.paper } },
    { id: 'fallback-water', type: 'fill' as const, source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': mapSceneColors.water } },
    { id: 'fallback-park', type: 'fill' as const, source: 'openmaptiles', 'source-layer': 'park', paint: { 'fill-color': mapSceneColors.park } },
    { id: 'fallback-landuse', type: 'fill' as const, source: 'openmaptiles', 'source-layer': 'landuse', filter: ['==', ['get', 'class'], 'residential'], paint: { 'fill-color': mapSceneColors.landuse } },
    { id: 'fallback-building', type: 'fill' as const, source: 'openmaptiles', 'source-layer': 'building', paint: { 'fill-color': mapSceneColors.basemapBuilding } },
    { id: 'fallback-road-minor', type: 'line' as const, source: 'openmaptiles', 'source-layer': 'transportation', filter: ['match', ['get', 'class'], ['minor', 'service', 'track'], true, false], paint: { 'line-color': mapSceneColors.fallbackRoadMinor, 'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 13, 1, 20, 10] } },
    { id: 'fallback-road-major', type: 'line' as const, source: 'openmaptiles', 'source-layer': 'transportation', filter: ['match', ['get', 'class'], ['primary', 'secondary', 'tertiary', 'trunk', 'motorway'], true, false], paint: { 'line-color': mapSceneColors.fallbackRoadMajor, 'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 10, 2, 20, 14] } },
  ],
};
/** Roughly the width of a floor label with its breakdown, in screen pixels. */
const FLOOR_LABEL_ALLOWANCE = 120;

interface MapSceneProps {
  buildings: MapBuilding[];
  selectedBuildingId?: string;
  selectedFloorId?: string;
  expanded: boolean;
  onSelectBuilding: (id: string) => void;
  onBlankClick?: () => void;
  /**
   * Ids matched by the local list search. The map always receives every building, so a
   * search only outlines these and dims the rest: it must never remove a building from the
   * layer, the click target or the overlap check the add panel relies on.
   */
  searchMatchIds?: ReadonlySet<string>;
  onSelectFloor: (id: string) => void;
  onToggleExpanded: () => void;
  onOverview: () => void;
  /** Pixels covered by floating panels at the left and right edge; the camera frames around them. */
  insets?: { left: number; right: number };
  /** Save an outline drawn in the shape editor. Without it the editor is not offered. */
  onSaveFootprint?: (buildingId: string, ring: number[][]) => void;
  /** Add a building clicked on the map. Without it the tool is not offered. */
  onAddBuilding?: (input: NewBuildingInput) => { error: string; field: string } | undefined;
  /** Offer name search in the add-building panel. The address service is the server's to call, and its switch is the server's to enforce. */
  placeSearch?: boolean;
  /**
   * Offer the same search box against the bundled fictional candidates instead of the address
   * service — for the member trial preview, where that service is switched off. It never calls
   * the service, so it is independent of `placeSearch` and wins over it when both are set;
   * without it nothing changes.
   */
  demoPlaces?: boolean;
  /** In-memory only. A valid fix centres the initial overview once; later fixes only move its marker. */
  deviceLocation?: DeviceFix;
  /** 導覽草稿，原樣交給新增大廈面板（只預填欄位；`query` 會用內置候選跑一次本地搜尋）。 */
  tourDraft?: TourAddDraft;
  /** 導覽：由 false／undefined 變 true 時打開新增面板（不用點圖釘）；只在 prop 變化時動作。 */
  tourAdding?: boolean;
}

export default function MapScene(props: MapSceneProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LibreMap | null>(null);
  const current = useRef(props);
  const separation = useRef(0);
  const cutawayFeatures = useRef<Record<string, FeatureCollection<Polygon>>>({});
  const refreshCutaway = useRef<(() => void) | undefined>(undefined);
  // Where the focused building sits on screen, relative to the centre (the focus flyTo offset).
  const focusOffset = useRef<[number, number]>([0, 0]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');
  const [hover, setHover] = useState<{ x: number; y: number; title: string; subtitle: string }>();
  const [is3D, setIs3D] = useState(DISTRICT_CAMERA.pitch > 10);
  const [bearing, setBearing] = useState(DISTRICT_CAMERA.bearing);
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const markers = useRef<Marker[]>([]);
  const deviceMarker = useRef<Marker | null>(null);
  const initialLocationHandled = useRef(false);
  const floorLabelElements = useRef(new Map<string, HTMLButtonElement>());
  const active = props.buildings.find(b => b.id === props.selectedBuildingId);
  // Shape editing: which building, and the camera to return to afterwards.
  const [editing, setEditing] = useState<string>();
  const editingRef = useRef<string | undefined>(undefined);
  editingRef.current = editing;
  // Adding a building: the map is flat while a spot is picked; clicks go to the add panel.
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  addingRef.current = adding;
  const cancelPitchLock = useRef<(() => void) | undefined>(undefined);
  const beforeEdit = useRef<{ center: [number, number]; zoom: number; pitch: number; bearing: number; maxPitch: number } | undefined>(undefined);
  const editOrigin = useMemo(() => active ? { lng: active.longitude, lat: active.latitude } : undefined, [active?.longitude, active?.latitude]); // eslint-disable-line react-hooks/exhaustive-deps
  // Observation edits should refresh colours without moving the user's camera.
  const extentKey = JSON.stringify(props.buildings.map(b => [b.id, b.longitude, b.latitude, b.footprint]));
  const recordedUnits = props.buildings.reduce((sum, b) => sum + b.floors.reduce((n, f) => n + f.recorded, 0), 0);
  const knownUnits = props.buildings.reduce((sum, b) => sum + b.floors.reduce((n, f) => n + f.total, 0), 0);
  // A search that found nothing dims nothing: the empty list is said by the list, not the map.
  const searchMatchIds = props.searchMatchIds;
  const searchActive = (searchMatchIds?.size ?? 0) > 0;

  const frameDistrict = (map: LibreMap) => {
    const bounds = districtBounds(current.current.buildings);
    const width = map.getCanvas().clientWidth, height = map.getCanvas().clientHeight;
    const camera = bounds ? map.cameraForBounds(bounds, {
      bearing: DISTRICT_CAMERA.bearing, maxZoom: 17.3,
      padding: { top: Math.min(145, height * .23), bottom: Math.min(120, height * .2), left: Math.min(65, width * .1) + (current.current.insets?.left ?? 0), right: Math.min(95, width * .14) + (current.current.insets?.right ?? 0) },
    }) : undefined;
    map.flyTo({ ...(camera ?? DISTRICT_CAMERA), zoom: camera ? (camera.zoom ?? DISTRICT_CAMERA.zoom) + .25 : DISTRICT_CAMERA.zoom,
      pitch: DISTRICT_CAMERA.pitch, offset: [0, 0], padding: 0,
      duration: motionDuration(spatialMotion.overview), easing: easeInOutCubic, essential: false });
  };

  useEffect(() => { current.current = props; });
  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)');
    const update = () => setCompact(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!container.current) return;
    let map: LibreMap;
    let disposed = false;
    let loaded = false;
    let fallbackUsed = false;
    const timeout = window.setTimeout(() => { if (!loaded) setFailed(true); }, 18000);
    const switchToFallback = () => {
      if (disposed || loaded || fallbackUsed) return false;
      fallbackUsed = true;
      setNotice('底圖連線較慢，正在改用簡易底圖。');
      try { map.setStyle(FALLBACK_MAP_STYLE); } catch { /* 由 18 秒逾時接手顯示失敗狀態。 */ }
      return true;
    };
    const fallback = window.setTimeout(switchToFallback, 7000);
    try {
      map = new LibreMap({
        container: container.current,
        style: import.meta.env.VITE_MAP_STYLE_URL || 'https://tiles.openfreemap.org/styles/positron',
        ...DISTRICT_CAMERA, maxPitch: 68,
        canvasContextAttributes: { antialias: true },
        attributionControl: { compact: true },
      });
      mapRef.current = map;
      map.addControl(new ScaleControl({ maxWidth: 90, unit: 'metric' }), 'bottom-left');
      map.addControl(new NavigationControl({ showCompass: false, showZoom: false }), 'bottom-right');
      map.on('error', () => {
        if (loaded) return;
        if (!switchToFallback() && !fallbackUsed) setNotice('正在載入底圖；可先從大廈清單查看及記錄。');
      });
      map.on('webglcontextlost', () => setFailed(true));
      map.on('webglcontextrestored', () => { setFailed(false); map.triggerRepaint(); });
      map.on('style.load', () => {
        if (disposed || map.getSource('outreach-buildings')) return;
        loaded = true;
        window.clearTimeout(timeout);
        window.clearTimeout(fallback);
        setFailed(false);
        setNotice('');
        // MapLibre opens the compact attribution on its first paint. On a phone that becomes a
        // full-width licence strip over the legend and scale; start it as the small info button,
        // which still expands on tap.
        if (window.matchMedia('(max-width: 760px)').matches) {
          map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
        }
        const firstLabel = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id;
        // Re-ink the basemap in the atlas tones; layers it does not recognise keep their style.
        for (const layer of map.getStyle().layers) {
          const id = layer.id.toLowerCase();
          const tone = layer.type === 'background' ? mapSceneColors.paper
            : layer.type !== 'fill' ? undefined
              : id.includes('water') ? mapSceneColors.water
                : /park|wood|grass|forest|scrub/.test(id) ? mapSceneColors.park
                  : id.includes('building') ? mapSceneColors.basemapBuilding
                    : /landuse|landcover|residential/.test(id) ? mapSceneColors.landuse : undefined;
          if (!tone) continue;
          try { map.setPaintProperty(layer.id, layer.type === 'background' ? 'background-color' : 'fill-color', tone); } catch { /* a style without that property keeps its own */ }
        }
        // Preserve string IDs through vector tiling for per-building animation state.
        map.addSource('outreach-buildings', { type: 'geojson', promoteId: 'id', data: buildingFeatures(current.current.buildings, current.current.selectedBuildingId) });
        map.addSource('focused-city', { type: 'geojson', promoteId: 'id', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'focused-city', source: 'focused-city', type: 'fill-extrusion', paint: {
          'fill-extrusion-color': mapSceneColors.contextBuilding, 'fill-extrusion-height': overviewContextHeight,
          'fill-extrusion-base': overviewContextBase, 'fill-extrusion-opacity': .72,
        } }, firstLabel);
        map.addLayer({ id: 'outreach-footprints', source: 'outreach-buildings', type: 'fill', paint: {
          'fill-color': ['get', 'color'], 'fill-opacity': .2,
        } });
        map.addLayer({ id: 'outreach-footprint-edges', source: 'outreach-buildings', type: 'line', paint: {
          'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 1, 19, 2], 'line-opacity': .85,
        } });
        map.addLayer({ id: 'outreach-buildings', source: 'outreach-buildings', type: 'fill-extrusion', paint: {
          'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-opacity': .96, 'fill-extrusion-vertical-gradient': true,
        } });
        map.addSource('outreach-selected', { type: 'geojson', data: buildingFeatures([]) });
        map.addLayer({ id: 'outreach-selected', source: 'outreach-selected', type: 'fill-extrusion', paint: {
          'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-opacity': 1,
        } });
        map.addLayer({ id: 'outreach-selection-outline', source: 'outreach-selected', type: 'line', paint: {
          'line-color': mapSceneColors.selectionOutline, 'line-width': 2, 'line-opacity': .8,
        } });
        map.addSource('outreach-floors', { type: 'geojson', data: floorFeatures(undefined, 0) });
        map.addLayer({ id: 'outreach-floors', source: 'outreach-floors', type: 'fill-extrusion', paint: {
          'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': 0.97, 'fill-extrusion-vertical-gradient': true,
        } });
        map.addLayer({
          id: 'floor-label-projection', type: 'custom', renderingMode: '3d',
          render: (_gl, options) => {
            const p = current.current;
            const building = p.buildings.find(b => b.id === p.selectedBuildingId);
            if (!building) return;
            const matrix = options.defaultProjectionData.mainMatrix;
            const canvas = map.getCanvas();
            building.floors.forEach((floor, index) => {
              const element = floorLabelElements.current.get(floor.id);
              if (!element) return;
              const altitude = floorBase(separation.current, index, building.floors.length) + FLOOR_HEIGHT / 2;
              const angle = map.getBearing() * Math.PI / 180;
              const bounds = contextPosition(footprintOf(building), building);
              const labelOffset = bounds.radius + 5;
              const point = MercatorCoordinate.fromLngLat([building.longitude + Math.cos(angle) * labelOffset / (111320 * Math.cos(building.latitude * Math.PI / 180)), building.latitude - Math.sin(angle) * labelOffset / 111320], altitude);
              const x = matrix[0] * point.x + matrix[4] * point.y + matrix[8] * point.z + matrix[12];
              const y = matrix[1] * point.x + matrix[5] * point.y + matrix[9] * point.z + matrix[13];
              const w = matrix[3] * point.x + matrix[7] * point.y + matrix[11] * point.z + matrix[15];
              element.style.transform = `translate(${(x / w + 1) * canvas.clientWidth / 2}px,${(1 - y / w) * canvas.clientHeight / 2}px) translateY(-50%)`;
              const visible = p.expanded && separation.current > .65 && map.getPitch() > 25 && w > 0;
              element.style.opacity = visible ? '1' : '0';
              element.style.pointerEvents = visible ? 'auto' : 'none';
            });
          },
        });
        map.setLight({ anchor: 'viewport', color: mapSceneColors.light, intensity: 0.48, position: [1.5, 195, 35] });
        setReady(true);
      });
      const onClick = (e: MapMouseEvent) => {
        if (!loaded || editingRef.current || addingRef.current) return;
        const hits = map.queryRenderedFeatures(e.point, { layers: ['outreach-floors', 'outreach-selected', 'outreach-buildings'] });
        if (hits[0]?.layer.id === 'outreach-floors') {
          current.current.onSelectFloor(String(hits[0].properties.id));
          return;
        }
        if (hits[0]) { current.current.onSelectBuilding(String(hits[0].properties.id)); return; }
        if (map.getLayer('building') && map.queryRenderedFeatures(e.point, { layers: ['building'] }).length) {
          setNotice(current.current.onAddBuilding ? '這幢大廈未加入外展名單。可用右邊的「＋」按鈕在地圖上新增。' : '這幢大廈暫無示範記錄。請選擇有標記的大廈。');
        } else {
          setNotice('');
          current.current.onBlankClick?.();
        }
      };
      map.on('click', onClick);
      map.on('mousemove', e => {
        if (!loaded || editingRef.current || addingRef.current) return;
        const hit = map.queryRenderedFeatures(e.point, { layers: ['outreach-floors', 'outreach-selected', 'outreach-buildings'] })[0];
        map.getCanvas().style.cursor = hit ? 'pointer' : '';
        if (!hit) { setHover(undefined); return; }
        const p = current.current;
        const selected = p.buildings.find(b => b.id === p.selectedBuildingId);
        const floor = selected?.floors.find(f => f.id === hit.properties.id);
        const building = p.buildings.find(b => b.id === hit.properties.id);
        setHover({ x: e.point.x, y: e.point.y, title: floor ? `${selected?.name} · ${floor.label}` : building?.name ?? '', subtitle: floor ? `${stateLabels[floor.state]} · ${floor.recorded}/${floor.total} 個單位有記錄${floor.hasFollowUp ? ' · 有待跟進' : ''}` : building ? stateLabels[building.state] : '' });
      });
      map.on('mouseout', () => setHover(undefined));
      map.on('pitchend', () => setIs3D(map.getPitch() > 10));
      map.on('rotate', () => {
        if (!loaded) return;
        setBearing(Math.round(map.getBearing()));
      });
      map.on('pitch', () => { if (map.getLayer('focused-city')) map.setPaintProperty('focused-city', 'fill-extrusion-opacity', (current.current.selectedBuildingId ? .4 : .72) * Math.min(1, map.getPitch() / 45)); });
      const observer = new ResizeObserver(() => map.resize());
      observer.observe(container.current);
      return () => {
        disposed = true; observer.disconnect(); window.clearTimeout(timeout); window.clearTimeout(fallback);
        cancelPitchLock.current?.(); cancelPitchLock.current = undefined;
        markers.current.forEach(m => m.remove()); markers.current = [];
        map.remove(); mapRef.current = null;
      };
    } catch {
      window.clearTimeout(timeout); window.clearTimeout(fallback); setFailed(true);
    }
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const others = buildingFeatures(props.buildings, props.selectedBuildingId);
    if (active) others.features.forEach(feature => Object.assign(feature.properties!, contextPosition(feature.geometry.coordinates[0], active)));
    cutawayFeatures.current['outreach-buildings'] = others;
    (map.getSource('outreach-buildings') as GeoJSONSource).setData(others);
    refreshCutaway.current?.();
    map.setPaintProperty('outreach-buildings', 'fill-extrusion-height', active ? focusHeight : ['get', 'height']);
    (map.getSource('outreach-selected') as GeoJSONSource).setData(buildingFeatures(active ? [active] : []));
    map.setLayoutProperty('outreach-selected', 'visibility', active?.floors.length ? 'none' : 'visible');
    markers.current.forEach(m => m.remove());
    /*
     * In focus mode the stylesheet hides every marker, this one included: the building's
     * name and task tag would otherwise sit over the floor stack that focusing is meant
     * to show. The building's own state and count stay readable in the detail panel.
     */
    const overlapPeers = buildingOverlapGroups(props.buildings).peers;
    markers.current = visibleBuildings(props.buildings, props.selectedBuildingId).map(building => {
      // The wording and the class names come from `markerLabel`, so what a marker says
      // can be asserted without a browser; only the assembly happens here.
      const match = searchActive && Boolean(searchMatchIds?.has(building.id));
      const label = markerLabel(building, building.id === props.selectedBuildingId, overlapPeers.has(building.id), match, searchActive && !match);
      const button = document.createElement('button');
      button.className = label.className;
      button.dataset.search = searchActive ? (match ? 'match' : 'other') : '';
      button.setAttribute('aria-label', label.ariaLabel);
      button.title = label.title;
      button.dataset.buildingId = building.id;
      button.dataset.possibleDuplicate = String(label.possibleDuplicate);
      button.dataset.labelWidth = String(label.labelWidth);
      const dot = document.createElement('span'); dot.style.background = stateColors[building.state];
      const name = document.createElement('strong'); name.textContent = building.name;
      button.append(dot, name);
      if (label.tagged) {
        const flag = document.createElement('em'); flag.className = 'building-map-marker__tag';
        flag.textContent = '⚑'; flag.setAttribute('aria-hidden', 'true');
        button.append(flag);
      }
      if (label.task) {
        const task = document.createElement('em'); task.className = 'building-map-marker__task';
        task.textContent = label.task;
        button.append(task);
      }
      if (label.possibleDuplicate) {
        const badge = document.createElement('em'); badge.className = 'building-overlap-badge';
        badge.textContent = '可能重複'; button.append(badge);
      }
      button.addEventListener('click', e => { e.stopPropagation(); current.current.onSelectBuilding(building.id); });
      return new Marker({ element: button, anchor: 'bottom', offset: [0, -6] }).setLngLat([building.longitude, building.latitude]).addTo(map);
    });
    map.setPaintProperty('focused-city', 'fill-extrusion-height', active ? focusHeight : overviewContextHeight);
    map.setPaintProperty('focused-city', 'fill-extrusion-opacity', (active ? .4 : .72) * Math.min(1, map.getPitch() / 45));
    map.setPaintProperty('focused-city', 'fill-extrusion-base', active ? ['min', ['get', 'base'], focusHeight] : overviewContextBase);
  }, [props.buildings, props.selectedBuildingId, searchMatchIds, searchActive, active, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !active) return;
    const transitions = new Map<string, { source: string; id: string | number; animation: CutawayTransition; painted?: number }>();
    let enabled = false;
    let frame = 0;
    const paint = (now: number) => {
      frame = 0;
      let running = false;
      for (const entry of transitions.values()) {
        const value = entry.animation.value(now);
        if (entry.painted !== value) {
          map.setFeatureState({ source: entry.source, id: entry.id }, { cutaway: value });
          entry.painted = value;
        }
        running ||= entry.animation.running(now);
      }
      if (running) frame = requestAnimationFrame(paint);
    };
    const syncCamera = () => {
      const now = performance.now();
      const duration = motionDuration(CUTAWAY_DURATION);
      // The focus camera pushes the building off-centre to clear the panels and floor labels,
      // so anchor the corridor where the building is drawn and aim it along the real line of
      // sight. Using the screen centre and map bearing left the corridor beside the building.
      const centre = map.project(map.getCenter());
      const anchor = map.unproject([centre.x + focusOffset.current[0], centre.y + focusOffset.current[1]]);
      // MapLibre keeps the camera (fov-derived) half a viewport height away from the centre.
      const metresPerPixel = map.unproject([centre.x + 1, centre.y]).distanceTo(map.getCenter());
      const cameraDistance = map.getCanvas().clientHeight / 2 / Math.tan(map.getVerticalFieldOfView() * Math.PI / 360) * metresPerPixel;
      const eye = cameraGroundPoint(map.getCenter(), map.getBearing(), map.getPitch(), cameraDistance);
      const camera = focusCameraState(active, anchor, sightBearing(eye, anchor));
      enabled = cutawayEnabled(map.getZoom(), map.getPitch(), enabled);
      const present = new Set<string>();
      for (const [source, collection] of Object.entries(cutawayFeatures.current)) {
        for (const feature of collection.features) {
          if (feature.id === undefined) continue;
          const key = `${source}:${feature.id}`;
          present.add(key);
          let entry = transitions.get(key);
          if (!entry) {
            entry = { source, id: feature.id, animation: new CutawayTransition() };
            transitions.set(key, entry);
          }
          const p = feature.properties!;
          const lowered = shouldLowerBuilding({ east: p.east, north: p.north, radius: p.radius }, camera, enabled, entry.animation.target === 1);
          entry.animation.set(lowered, now, duration);
        }
      }
      // Only clear state that was set: removing a never-painted feature breaks MapLibre's render loop.
      for (const [key, entry] of transitions) if (!present.has(key)) {
        if (entry.painted !== undefined) map.removeFeatureState({ source: entry.source, id: entry.id }, 'cutaway');
        transitions.delete(key);
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };
    refreshCutaway.current = syncCamera;
    syncCamera();
    // `move` includes dragging, wheel zoom, pitch, rotation and fly/ease animations.
    // Only a change in binary target starts an animation; moving never restarts it.
    map.on('move', syncCamera);
    map.on('resize', syncCamera);
    return () => {
      refreshCutaway.current = undefined;
      cancelAnimationFrame(frame);
      map.off('move', syncCamera); map.off('resize', syncCamera);
      if (mapRef.current === map) for (const entry of transitions.values()) if (entry.painted !== undefined) {
        map.removeFeatureState({ source: entry.source, id: entry.id }, 'cutaway');
      }
    };
  }, [active, ready]);

  const centreInitialDeviceLocation = (map: LibreMap) => {
    if (initialLocationHandled.current) return false;
    const fix = current.current.deviceLocation;
    if (!usableDeviceFix(fix)) return false;
    if (current.current.selectedBuildingId || addingRef.current || editingRef.current) {
      initialLocationHandled.current = true;
      return false;
    }
    initialLocationHandled.current = true;
    const { left = 0, right = 0 } = current.current.insets ?? {};
    const height = map.getCanvas().clientHeight;
    map.stop();
    map.flyTo({
      center: [fix.lng, fix.lat], zoom: 17.2, pitch: DISTRICT_CAMERA.pitch, bearing: DISTRICT_CAMERA.bearing,
      // Keep the point clear of the desktop finder and the phone's bottom sheet.
      offset: [(left - right) / 2, compact ? -Math.min(120, height * .14) : 0], padding: 0,
      duration: motionDuration(spatialMotion.overview), easing: easeInOutCubic, essential: false,
    });
    return true;
  };
  const cancelInitialDeviceLocation = () => {
    mapRef.current?.stop();
    initialLocationHandled.current = true;
  };

  const restoreDefaultView = (map: LibreMap) => {
    // Recover from a stale edit lock as well as arbitrary pan/zoom/pitch/rotation.
    cancelPitchLock.current?.(); cancelPitchLock.current = undefined;
    map.stop();
    map.setMaxPitch(85);
    if (active) {
      initialLocationHandled.current = true;
      // Size the stack to the part of the map the floating cards leave visible, but only
      // gently: floors thinner than their labels would stack the labels on each other.
      const visibleWidth = Math.max(320, map.getCanvas().clientWidth - (props.insets?.left ?? 0) - (props.insets?.right ?? 0));
      const stackZoom = 18.7 + Math.log2(8 / Math.max(8, active.floors.length)) + Math.min(0, Math.log2(map.getCanvas().clientHeight / 700), Math.log2(visibleWidth / 560));
      focusOffset.current = [((props.insets?.left ?? 0) - (props.insets?.right ?? 0)) / 2 - (compact ? 0 : FLOOR_LABEL_ALLOWANCE / 2), compact ? -Math.min(170, map.getCanvas().clientHeight * 0.18) : active.floors.length > 3 ? Math.min(110, Math.max(0, map.getCanvas().clientHeight / 2 - 225)) : 0];
      refreshCutaway.current?.();
      map.flyTo({ center: [active.longitude, active.latitude], zoom: compact ? 17.8 : active.floors.length > 3 ? stackZoom : 18.7, pitch: 58, bearing: -24,
        // Reserve space above the floating controls, including on short desktops. The
        // floor labels hang to the right of the stack, so the stack sits left of centre
        // and the pair is centred together rather than the labels running into the tools.
        offset: focusOffset.current,
        duration: motionDuration(spatialMotion.focus), easing: easeInOutCubic, essential: false });
    } else {
      if (addingRef.current || editingRef.current) {
        initialLocationHandled.current = true;
        return;
      }
      if (!centreInitialDeviceLocation(map)) frameDistrict(map);
    }
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.resize();
    setHover(undefined);
    setNotice('');
    restoreDefaultView(map);
  // Camera changes follow selection, not observation edits.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selectedBuildingId, ready, compact, extentKey]);

  // The fix may arrive after the map. Consume one valid fix per mounted scene; watch updates
  // only move the marker below, so neither GPS drift nor snapshot edits can steal the camera.
  useEffect(() => {
    const map = mapRef.current;
    if (map && ready) centreInitialDeviceLocation(map);
  }, [props.deviceLocation, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const fix = props.deviceLocation;
    if (!usableDeviceFix(fix)) {
      deviceMarker.current?.remove(); deviceMarker.current = null;
      return;
    }
    if (deviceMarker.current) {
      deviceMarker.current.setLngLat([fix.lng, fix.lat]);
      return;
    }
    const element = document.createElement('div');
    element.className = 'device-location-marker';
    element.title = '裝置大約位置';
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', '裝置大約位置');
    deviceMarker.current = new Marker({ element, anchor: 'center' }).setLngLat([fix.lng, fix.lat]).addTo(map);
  }, [props.deviceLocation, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.getSource('openmaptiles')) return;
    let previous = '';
    const refresh = () => {
      const collection: FeatureCollection<Polygon> = { type: 'FeatureCollection', features: [] };
      // Replace the basemap shells at every outreach footprint, in both views.
      // Use actual footprint bounds; a fixed exclusion square removes neighbours.
      const envelopes = props.buildings.map(building => footprintOf(building, .01));
      const seen = new Set<string>();
      for (const feature of map.querySourceFeatures('openmaptiles', { sourceLayer: 'building' })) {
        const polygons = feature.geometry.type === 'MultiPolygon' ? feature.geometry.coordinates : feature.geometry.type === 'Polygon' ? [feature.geometry.coordinates] : [];
        for (const polygon of polygons) {
          const ring = polygon[0];
          const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
          const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
          // Some tiles contain a building shell and overlapping building parts.
          // Remove interior overlaps as well as exact matches; shared edges stay.
          if (envelopes.some(envelope => Math.min(maxX, envelope[2][0]) - Math.max(minX, envelope[0][0]) > 1e-6 && Math.min(maxY, envelope[2][1]) - Math.max(minY, envelope[0][1]) > 1e-6)) continue;
          const key = `${feature.id}:${JSON.stringify(ring)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          collection.features.push({ type: 'Feature', id: key, geometry: { type: 'Polygon', coordinates: polygon }, properties: { id: key, ...(active ? contextPosition(ring, active) : { east: 0, north: 0, radius: 0 }), height: Number(feature.properties.render_height) || 6, base: Number(feature.properties.render_min_height) || 0 } });
        }
      }
      const signature = JSON.stringify(collection);
      if (signature !== previous) {
        previous = signature;
        cutawayFeatures.current['focused-city'] = collection;
        (map.getSource('focused-city') as GeoJSONSource).setData(collection);
        refreshCutaway.current?.();
      }
    };
    map.on('idle', refresh);
    refresh();
    return () => { map.off('idle', refresh); };
  }, [active, props.buildings, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const source = map.getSource('outreach-floors') as GeoJSONSource;
    const duration = motionDuration(spatialMotion.floors);
    const from = separation.current;
    const to = props.expanded ? 1 : 0;
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = duration === 0 ? 1 : Math.min(1, (now - started) / duration);
      const eased = easeInOutCubic(t);
      separation.current = from + (to - from) * eased;
      source.setData(floorFeatures(active, separation.current, props.selectedFloorId));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active, props.expanded, props.selectedFloorId, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const groupOf = overlapGroupOf(props.buildings);
    const arrange = () => {
      const labels = markers.current.map(marker => {
        const element = marker.getElement();
        const point = map.project(marker.getLngLat());
        return { id: element.dataset.buildingId!, x: point.x, y: point.y, width: Number(element.dataset.labelWidth) };
      });
      const offsets = duplicateMarkerOffsets(labels, groupOf);
      const canvas = map.getCanvas();
      // A stacked group competes for room through its bottom label, then shows or folds as one.
      const lift = new Map<string, number>();
      for (const label of labels) {
        const group = groupOf.get(label.id);
        if (group !== undefined) lift.set(group, Math.max(lift.get(group) ?? 0, offsets.get(label.id) ?? 0));
      }
      const names = visibleDistrictLabels(labels.filter(label => !offsets.get(label.id)).map(label => ({ ...label, lift: lift.get(groupOf.get(label.id) ?? '') })), canvas.clientWidth, canvas.clientHeight);
      const shownGroups = new Set([...names].map(id => groupOf.get(id)).filter(Boolean));
      markers.current.forEach(marker => {
        const element = marker.getElement();
        const id = element.dataset.buildingId!;
        const shown = names.has(id) || (!!offsets.get(id) && shownGroups.has(groupOf.get(id)));
        marker.setOffset([0, -6 - (shown ? offsets.get(id) ?? 0 : 0)]);
        element.classList.toggle('is-compact', !shown);
      });
    };
    arrange();
    map.on('move', arrange);
    map.on('resize', arrange);
    return () => { map.off('move', arrange); map.off('resize', arrange); };
  }, [props.buildings, props.selectedBuildingId, ready]);

  const SHAPE_HIDDEN = ['outreach-floors', 'outreach-selected', 'outreach-selection-outline'];
  const startEditing = () => {
    const map = mapRef.current;
    if (!map || !active) return;
    const c = map.getCenter();
    beforeEdit.current = { center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), maxPitch: map.getMaxPitch() };
    for (const id of SHAPE_HIDDEN) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    setHover(undefined); setEditing(active.id);
    cancelPitchLock.current?.();
    cancelPitchLock.current = scheduleFlatPitchLock(map);
    // Flat and tilt-locked: dragging handles on a tilted map misplaces them.
    map.easeTo({ center: [active.longitude, active.latitude], zoom: Math.max(map.getZoom(), 18.6), pitch: 0, duration: motionDuration(spatialMotion.pitch), easing: easeInOutCubic });

  };
  const stopEditing = () => {
    cancelPitchLock.current?.(); cancelPitchLock.current = undefined;
    const map = mapRef.current;
    setEditing(undefined);
    if (!map) return;
    for (const id of SHAPE_HIDDEN) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
    const before = beforeEdit.current;
    beforeEdit.current = undefined;
    map.setMaxPitch(before?.maxPitch ?? 85);
    if (before) map.easeTo({ center: before.center, zoom: before.zoom, pitch: before.pitch, bearing: before.bearing, duration: motionDuration(spatialMotion.pitch), easing: easeInOutCubic });
  };
  const startAdding = () => {
    const map = mapRef.current;
    if (!map) return;
    const c = map.getCenter();
    beforeEdit.current = { center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), maxPitch: map.getMaxPitch() };
    setHover(undefined); setNotice(''); setAdding(true);
    cancelPitchLock.current?.();
    cancelPitchLock.current = scheduleFlatPitchLock(map);
    // Flat, so a click lands on the ground under the building rather than behind a tall one.
    map.easeTo({ zoom: Math.max(map.getZoom(), 17.6), pitch: 0, duration: motionDuration(spatialMotion.pitch), easing: easeInOutCubic });

  };
  const stopAdding = (restoreCamera: boolean) => {
    cancelPitchLock.current?.(); cancelPitchLock.current = undefined;
    const map = mapRef.current;
    setAdding(false);
    if (!map) return;
    const before = beforeEdit.current;
    beforeEdit.current = undefined;
    map.setMaxPitch(before?.maxPitch ?? 85);
    if (restoreCamera && before) map.easeTo({ center: before.center, zoom: before.zoom, pitch: before.pitch, bearing: before.bearing, duration: motionDuration(spatialMotion.pitch), easing: easeInOutCubic });
  };
  // What a new building can be said to be near, as the add panel words its address suggestion.
  const neighbours = useMemo(() => props.buildings.map(b => ({ name: b.name, lng: b.longitude, lat: b.latitude })), [props.buildings]);
  // The demo's own search, made once: its request tickets have to outlive a re-render. It is
  // local, so it costs nothing until the panel actually offers it.
  const demoSearch = useMemo(() => createDemoPlaceSearch(), []);
  // Opening a building (from the list, say) ends adding without saving.
  useEffect(() => { if (adding && props.selectedBuildingId) stopAdding(false); }, [props.selectedBuildingId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the building (or losing it) ends editing without saving.
  useEffect(() => { if (editing && editing !== props.selectedBuildingId) stopEditing(); }, [props.selectedBuildingId]); // eslint-disable-line react-hooks/exhaustive-deps
  // 導覽要開新增面板時不用點圖釘：只在 prop 由 false／undefined 變 true 的那一次動作。
  // 不會每幀保持打開（選中大廈照舊收起），由 true 變回 false／undefined 也不主動關。
  const tourAddingBefore = useRef(false);
  useEffect(() => {
    const wanted = props.tourAdding === true;
    if (wanted && !tourAddingBefore.current && !adding && mapRef.current && props.onAddBuilding) startAdding();
    tourAddingBefore.current = wanted;
  }, [props.tourAdding]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle3D = () => {
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({ pitch: is3D ? 0 : 58, around: active ? [active.longitude, active.latitude] : undefined, duration: motionDuration(spatialMotion.pitch), easing: easeInOutCubic });
  };

  const rotateCamera = (targetBearing: number) => {
    mapRef.current?.easeTo({ bearing: targetBearing, around: active ? [active.longitude, active.latitude] : undefined,
      duration: motionDuration(650), easing: easeInOutCubic });
  };

  return <div className={`map-scene ${active ? 'is-focused' : ''}`} aria-label="西營盤外展地圖"
    onPointerDownCapture={cancelInitialDeviceLocation} onWheelCapture={cancelInitialDeviceLocation} onKeyDownCapture={cancelInitialDeviceLocation}>
    <div ref={container} className="map-canvas" data-testid="map-canvas" />
    <div className="floor-map-labels" aria-hidden={!props.expanded || !is3D}>{active?.floors.map(floor => <button key={floor.id} ref={element => { if (element) floorLabelElements.current.set(floor.id, element); else floorLabelElements.current.delete(floor.id); }}
      className={`floor-map-label ${floor.hasFollowUp ? 'needs-followup' : ''} ${props.selectedFloorId === floor.id ? 'selected' : ''}`}
      style={{ '--cf-state': stateColors[floor.state] } as CSSProperties}
      aria-label={`在立體地圖選擇 ${floor.label} · ${stateLabels[floor.state]}${breakdownLabel(floor.breakdown) ? ` · ${breakdownLabel(floor.breakdown)}` : ''}${floor.hasFollowUp ? ' 待跟進' : ''}${floor.tagged ? ` · ${nodeTagLabel}` : ''}`} tabIndex={props.expanded && is3D ? 0 : -1}
      onClick={() => props.onSelectFloor(floor.id)}><strong>{floor.label}</strong>{floor.tagged && <Flag className="floor-map-label__tag" size={12} aria-hidden="true" />}{floor.hasFollowUp && <span>待跟進</span>}
      {/* Composition sits to the right of the label: one dot and a count per state present. */}
      <span className="floor-map-label__breakdown" aria-hidden="true">{OUTREACH_STATES.filter(state => floor.breakdown[state] > 0).map(state => <i key={state} title={stateLabels[state]}><b style={{ background: stateColors[state] }} />{floor.breakdown[state]}</i>)}</span></button>)}</div>
    {!ready && !failed && <div className="map-loading"><span className="loading-orbit" />正在載入西營盤地圖</div>}
    {failed && <div className="map-failure" role="status"><WifiOff size={22} /><strong>底圖暫時無法顯示</strong><span>你仍可從大廈清單查看樓層、記錄結果。</span></div>}
    <div className="map-location"><span>香港 · 中西區 / 外展街區</span><strong>西營盤 <small>Sai Ying Pun</small></strong>
      {props.buildings.length > 0 && <div className="district-map-summary"><b>{props.buildings.length.toString().padStart(2, '0')}</b><span>個業務地點<small>{knownUnits ? `${recordedUnits} / ${knownUnits} 個已知單位有記錄` : '樓層與單位待確認'}</small></span></div>}
    </div>
    <div className="map-toolstack">
    <div className="map-tools" role="group" aria-label="相機控制" title="右鍵拖曳可自由旋轉及調整傾角">
      {active && active.floors.length > 0 && <button className={`map-tool ${props.expanded ? 'is-active' : ''}`} aria-label={props.expanded ? '合攏樓層' : '展開樓層'} title={props.expanded ? '合攏樓層' : '展開樓層'} aria-pressed={props.expanded} onClick={props.onToggleExpanded} disabled={!ready}><Layers3 size={19} /></button>}
      <button className="map-tool" aria-label={active ? '返回街區總覽' : '框選全部大廈'} title={active ? '返回街區總覽' : '框選全部大廈'} disabled={!ready} onClick={() => { if (active) props.onOverview(); else if (mapRef.current) frameDistrict(mapRef.current); }}><Scan size={19} /></button>
      <button className="map-tool" aria-label="恢復預設視角" title={editing || adding ? '請先儲存或取消形狀，再恢復預設視角' : '恢復預設視角：重設位置、縮放、方向與傾角'} disabled={!ready || !!editing || adding} onClick={() => { if (mapRef.current) restoreDefaultView(mapRef.current); }}><RotateCcw size={19} /></button>
      <button className="map-tool" onClick={toggle3D} aria-label={is3D ? '切換平面地圖' : '切換立體地圖'} disabled={!ready}>{is3D ? '2D' : '3D'}</button>
      <button className="map-tool map-tool--zoom" aria-label="放大地圖" onClick={() => mapRef.current?.zoomIn({ duration: motionDuration(300), easing: easeInOutCubic })} disabled={!ready}><Plus size={19} /></button>
      <button className="map-tool map-tool--zoom" aria-label="縮小地圖" onClick={() => mapRef.current?.zoomOut({ duration: motionDuration(300), easing: easeInOutCubic })} disabled={!ready}><Minus size={19} /></button>
      {/* Rotation is a drag (right-drag with a mouse); the compass puts north back. */}
      <button className="map-tool compass" aria-label="地圖朝北" title="回正北方" onClick={() => rotateCamera(0)} disabled={!ready}><Compass size={20} style={{ transform: `rotate(${-bearing}deg)` }} /><span>N</span></button>
      <output className="camera-bearing" aria-label="相機方位角">{(bearing + 360) % 360}°</output>
    </div>
    {active && props.onSaveFootprint && <div className="map-tools map-tools--shape" role="group" aria-label="大廈形狀">
      <button className={`map-tool ${editing ? 'is-active' : ''}`} aria-pressed={!!editing} aria-label={editing ? '結束調整形狀' : '調整大廈形狀'} title={editing ? '結束調整形狀（不儲存）' : '調整大廈形狀（2D）'} disabled={!ready} onClick={() => (editing ? stopEditing() : startEditing())}><PenLine size={18} /></button>
    </div>}
    {!active && !editing && props.onAddBuilding && <div className="map-tools map-tools--shape" role="group" aria-label="新增大廈">
      <button className={`map-tool ${adding ? 'is-active' : ''}`} data-guide="map-add" aria-pressed={adding} aria-label={adding ? '取消新增大廈' : '在地圖上新增大廈'} title={adding ? '取消新增大廈' : '在地圖上新增大廈（左鍵點建築、右鍵點空白位置）'} disabled={!ready} onClick={() => (adding ? stopAdding(true) : startAdding())}><MapPinPlus size={18} /></button>
    </div>}
    </div>
    {adding && mapRef.current && props.onAddBuilding && <div className="fp-editor-dock fp-editor-dock--add" style={{ left: (props.insets?.left ?? 0) + 16, right: (props.insets?.right ?? 0) + 16 }}>
      <AddBuildingPanel map={mapRef.current} neighbours={neighbours} buildings={props.buildings} search={props.demoPlaces ? demoSearch : props.placeSearch ? searchPlaces : undefined} searchPlaceholder={props.demoPlaces ? DEMO_SEARCH_PLACEHOLDER : undefined} deviceLocation={props.deviceLocation} tourDraft={props.tourDraft}
        onSelectBuilding={id => { stopAdding(false); props.onSelectBuilding(id); }}
        onCancel={() => stopAdding(true)}
        onAdd={input => props.onAddBuilding?.(input)} />
    </div>}
    {editing && active && editOrigin && mapRef.current && <div className="fp-editor-dock" style={{ left: (props.insets?.left ?? 0) + 16, right: (props.insets?.right ?? 0) + 16 }}>
      <FootprintEditor key={active.id} map={mapRef.current} name={active.name} buildingId={active.id} buildings={props.buildings}
        onSelectBuilding={id => { stopEditing(); props.onSelectBuilding(id); }} origin={editOrigin} ring={footprintOf(active)}
        onCancel={stopEditing}
        onSave={ring => { props.onSaveFootprint?.(active.id, ring); stopEditing(); }}
        onRestoreOsm={async () => { const m = await findOsmFootprint({ lng: active.longitude, lat: active.latitude }); return m.kind === 'none' ? undefined : m.ring; }} />
    </div>}
    {hover && <div className="map-hover" style={{ left: hover.x, top: hover.y }}><strong>{hover.title}</strong><span>{hover.subtitle}</span></div>}
    <DeviceLocationNotice />
    {notice && <button className="map-notice" onClick={() => setNotice('')} role="status">{notice}<span>×</span></button>}
    {/* One compact row; what each colour means is in the help panel (and the tooltip). */}
    <div className="map-legend">{OUTREACH_STATES.map(state => <span key={state} title={stateLegendNotes[state]}><i className="legend-swatch" style={{ background: stateColors[state] }} />{stateLabels[state]}</span>)}</div>
  </div>;
}

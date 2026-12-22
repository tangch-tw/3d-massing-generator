/* =========================================================================
 * app.js  主程式：狀態、介面接線與匯出流程
 * ========================================================================= */

import {
  APP, SIZE_PRESETS, SIZE_MIN, SIZE_MAX, DATA_LAYERS, MODEL_DEFAULTS,
  BASEMAPS, OVERLAYS, TEXTURE_MODES, LANDMARKS, CADASTRAL_PORTALS, SOURCES, inTaiwan,
} from './config.js';
import {
  makeLocalProjector, bboxFromCenter, centerOfBbox, wgs84ToTwd97,
  download, fetchT, parseLatLon, parseGoogleMapsUrl, fmtArea, debounce, clamp,
} from './util.js';
import { fetchOsmData } from './data.js';
import { Terrain } from './terrain.js';
import { buildModel } from './build.js';
import { importLod1 } from './lod1.js';
import { modelToDxf } from './dxf.js';
import { modelToGeoJson } from './geojson.js';
import { composeBasemap, canvasToBlob } from './tiles.js';
import { Map2D } from './map2d.js';
import {
  parseDxf, parseGeoJson, toCadastral, parseAsciiGrid, parsePointCloud,
  elevationToLocal, readFileText, readDxfSmart,
  VECTOR_KINDS, toVectorLayer, contourToPoints, checkVectorFit,
} from './importers.js';

const $ = id => document.getElementById(id);
const $$ = sel => [...document.querySelectorAll(sel)];

/* =========================================================================
 * 狀態
 * ========================================================================= */

const S = {
  center: { lon: 121.5645, lat: 25.0339 },
  sizeM: 350,
  placeName: '台北 信義計畫區 / 台北 101',
  view: 'split',
  format: 'dxf',
  dem: false,
  road3d: true,
  layers: Object.fromEntries(DATA_LAYERS.map(l => [l.id, l.on])),
  params: { ...MODEL_DEFAULTS },
  texMode: 'none',
  cadastral: null,
  vectors: { cadastral: null, zoning: null, slopeland: null, contour: null },
  lod1: null,
  lod1Keep: false,
  importedElevation: null,
  model: null,
  data: null,
  proj: null,
  terrain: new Terrain().setFlat(),
  lastBasemapCanvas: null,
  building: false,
};

const PARAM_FIELDS = [
  { key: 'levelHeight',       label: '預設樓高 (m)',       min: 2,   max: 6,   step: 0.1 },
  { key: 'defaultLevels',     label: '無標籤時層數',        min: 1,   max: 30,  step: 1 },
  { key: 'bridgeLayerHeight', label: '橋梁每層高 (m)',      min: 2,   max: 15,  step: 0.5 },
  { key: 'tunnelDepth',       label: '隧道下沉深度 (m)',    min: 2,   max: 20,  step: 0.5 },
  { key: 'rampLength',        label: '高架銜接斜坡 (m)',    min: 10,  max: 150, step: 5 },
  { key: 'pierSpacing',       label: '橋墩間距 (m)',        min: 10,  max: 80,  step: 5 },
  { key: 'pierSize',          label: '橋墩斷面 (m)',        min: 0.6, max: 4,   step: 0.2 },
  { key: 'roadThickness',     label: '道路實體厚度 (m)',    min: 0.1, max: 2,   step: 0.05 },
  { key: 'laneWidth',         label: '每車道寬度 (m)',      min: 2.5, max: 5,   step: 0.1 },
  { key: 'contourInterval',   label: '等高線間距 (m)',      min: 0.5, max: 50,  step: 0.5 },
  { key: 'terrainGrid',       label: '地形格網解析度',      min: 24,  max: 192, step: 8 },
  { key: 'defaultTreeHeight', label: '預設樹高 (m)',        min: 3,   max: 20,  step: 0.5 },
];

/* =========================================================================
 * 介面小工具
 * ========================================================================= */

function toast(title, msg = '', kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.innerHTML = `<b></b><span></span>`;
  el.querySelector('b').textContent = title;
  el.querySelector('span').textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; }, kind === 'err' ? 7000 : 4200);
  setTimeout(() => el.remove(), kind === 'err' ? 7500 : 4800);
}

let busyDepth = 0;
function busy(on, title, msg) {
  busyDepth = Math.max(0, busyDepth + (on ? 1 : -1));
  const box = $('busy');
  if (busyDepth > 0) {
    if (title) $('busyTitle').textContent = title;
    if (msg != null) $('busyMsg').textContent = msg;
    box.hidden = false;
  } else box.hidden = true;
}
function busyMsg(msg) { $('busyMsg').textContent = msg; }

function rocDate() {
  const d = new Date();
  return String(d.getFullYear() - 1911) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function safeName(s) {
  return String(s || '基地').replace(/[^\p{L}\p{N} _.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40) || '基地';
}

/* =========================================================================
 * 建立介面
 * ========================================================================= */

let map, viewer;

function buildUI() {
  $('ver').textContent = APP.version;

  /* 範圍尺寸快捷 */
  const sp = $('sizePresets');
  for (const s of SIZE_PRESETS) {
    const b = document.createElement('button');
    b.className = 'mbtn';
    b.textContent = s >= 1000 ? (s / 1000) + 'km' : s + 'm';
    b.onclick = () => setSize(s);
    b.dataset.size = s;
    sp.appendChild(b);
  }

  /* 進階參數 */
  const ap = $('advParams');
  for (const f of PARAM_FIELDS) {
    const lab = document.createElement('label');
    lab.textContent = f.label;
    const inp = document.createElement('input');
    inp.type = 'number'; inp.min = f.min; inp.max = f.max; inp.step = f.step;
    inp.value = S.params[f.key];
    inp.dataset.key = f.key;
    inp.onchange = () => {
      const v = clamp(parseFloat(inp.value), f.min, f.max);
      inp.value = v; S.params[f.key] = v;
    };
    ap.append(lab, inp);
  }
  $('resetParams').onclick = () => {
    S.params = { ...MODEL_DEFAULTS };
    $$('#advParams input').forEach(i => { i.value = S.params[i.dataset.key]; });
    toast('建模參數已回復預設值');
  };

  /* 資料圖層 */
  const dl = $('dataLayers');
  for (const l of DATA_LAYERS) {
    const lab = document.createElement('label');
    lab.className = 'check';
    lab.innerHTML = `<input type="checkbox"><span><b></b><i></i></span>`;
    const cb = lab.querySelector('input');
    cb.checked = S.layers[l.id];
    cb.onchange = () => { S.layers[l.id] = cb.checked; updateLayerPill(); };
    lab.querySelector('b').textContent = `${l.label}　${l.en}`;
    lab.querySelector('i').textContent = l.note;
    dl.appendChild(lab);
  }
  updateLayerPill();

  /* 底圖按鈕 */
  const bb = $('baseBtns');
  for (const [id, def] of Object.entries(BASEMAPS)) {
    const b = document.createElement('button');
    b.className = 'chip' + (id === 'emap' ? ' on' : '');
    b.textContent = def.label;
    b.title = def.note;
    b.dataset.base = id;
    b.onclick = () => {
      map.setBasemap(id);
      $$('#baseBtns .chip').forEach(x => x.classList.toggle('on', x.dataset.base === id));
    };
    bb.appendChild(b);
  }

  /* 套疊圖層選單 */
  const om = $('overlayMenu');
  for (const [id, def] of Object.entries(OVERLAYS)) {
    const lab = document.createElement('label');
    lab.innerHTML = `<input type="checkbox"><span></span>`;
    lab.querySelector('span').innerHTML = `${def.label}<em class="mnote"></em>`;
    lab.querySelector('.mnote').textContent = def.note;
    lab.querySelector('input').onchange = e => map.toggleOverlay(id, e.target.checked);
    om.appendChild(lab);
  }
  const hr = document.createElement('hr'); om.appendChild(hr);
  const note = document.createElement('div');
  note.className = 'mnote';
  note.style.padding = '2px 9px 6px';
  note.textContent = '以上皆為內政部國土測繪中心免申請公開 WMTS 服務。';
  om.appendChild(note);

  /* 3D 貼圖模式 */
  const tm = $('texModes');
  for (const t of TEXTURE_MODES) {
    const b = document.createElement('button');
    b.className = 'chip' + (t.id === S.texMode ? ' on' : '');
    b.textContent = t.label;
    b.dataset.tex = t.id;
    b.onclick = () => applyTexture(t.id);
    tm.appendChild(b);
  }

  /* 精選地標 */
  const lm = $('landmarkMenu');
  for (const p of LANDMARKS) {
    const b = document.createElement('button');
    b.textContent = p.name;
    b.onclick = () => {
      S.placeName = p.name;
      setSize(p.size, { silent: true });
      map.setCenter(p.lon, p.lat);
      map.map.setView([p.lat, p.lon], 16);
      lm.hidden = true;
      toast('已定位至 ' + p.name, '按「擷取資料與建模」開始產生量體');
    };
    lm.appendChild(b);
  }

  renderPortals();
}

function updateLayerPill() {
  const n = Object.values(S.layers).filter(Boolean).length;
  $('layerPill').textContent = n + ' 已選';
}

/* ---------- 地籍圖台 ---------- */

let portalsExpanded = false;
function renderPortals() {
  const { lon, lat } = S.center;
  const list = CADASTRAL_PORTALS.map(p => {
    let d = Infinity, here = false;
    if (p.scope === 'city' && p.lon != null) {
      d = Math.hypot((p.lon - lon) * 100, (p.lat - lat) * 111);
      here = d < 0.55;
    } else d = 0.5;        // 全國通用排在轄區之後、其他縣市之前
    return { ...p, d, here };
  }).sort((a, b) => (b.here - a.here) || (a.d - b.d));

  const box = $('portals');
  box.innerHTML = '';
  const show = portalsExpanded ? list : list.slice(0, 4);
  for (const p of show) {
    const a = document.createElement('a');
    a.className = 'portal';
    a.href = p.url(lon, lat);
    a.target = '_blank'; a.rel = 'noopener';
    a.title = p.note;
    const meta = [p.region, ...(p.tags || [])].join('・');
    a.innerHTML = `<span class="pname"></span><span class="pmeta"><span class="m1"></span>${p.direct ? '<span class="direct">直達目前座標</span>' : (p.here ? '<span class="here">目前區域</span>' : '')}</span>`;
    a.querySelector('.pname').textContent = p.name;
    a.querySelector('.m1').textContent = meta;
    box.appendChild(a);
  }
  $('morePortals').textContent = portalsExpanded
    ? '收合地籍系統清單'
    : `檢視全部 ${CADASTRAL_PORTALS.length} 個全國與六都地籍系統`;

  const nearest = list.find(p => p.here);
  $('regionPill').textContent = nearest ? nearest.region : (inTaiwan(lon, lat) ? '台灣' : '海外');
  $('portalNote').textContent = inTaiwan(lon, lat) ? '已依位置排序' : '目前位置在台灣以外';
}

/* ---------- 座標顯示 ---------- */

function updateCoords() {
  const { lon, lat } = S.center;
  $('coordWgs').textContent = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
  const t = inTaiwan(lon, lat) ? wgs84ToTwd97(lon, lat) : null;
  $('coordTwd').textContent = t ? `E ${t.E.toFixed(1)} · N ${t.N.toFixed(1)}（${t.zone} 分帶）` : '－（僅台灣適用）';
  $('coordTwd').dataset.value = t ? `${t.E.toFixed(3)}, ${t.N.toFixed(3)}` : '';
  $('coordWgs').dataset.value = `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
  renderPortals();
  updateDemSrc();
}

function updateDemSrc() {
  const tw = inTaiwan(S.center.lon, S.center.lat);
  $('demSrc').textContent = S.importedElevation
    ? `來源：已匯入實測高程（${S.importedElevation.points.length.toLocaleString('zh-TW')} 點，${S.importedElevation.crs}）`
    : tw
      ? `來源：內政部 20m DTM terrain RGB 圖磚（z${SOURCES.demTaiwanMaxZoom}，約 17 公尺解析度，為該 DTM 原生精度）`
      : `來源：AWS Terrarium 全球高程圖磚（z${SOURCES.demWorldMaxZoom}）`;
}

/* ---------- 範圍 ---------- */

function setSize(m, { silent } = {}) {
  S.sizeM = clamp(Math.round(m), SIZE_MIN, SIZE_MAX);
  $('sizeRange').value = S.sizeM;
  $('sizeVal').textContent = S.sizeM + 'm';
  map.setSize(S.sizeM);
  syncScope();
  if (!silent) updateHash();
}

function syncScope() {
  const info = map.info;
  $('sizePill').textContent = info.label;
  $('scaleInfo').textContent = `${info.label}　|　${info.areaLabel}`;
  $$('#sizePresets .mbtn').forEach(b => b.classList.toggle('on', Number(b.dataset.size) === S.sizeM));
  const drawn = [];
  if (map.siteBoundary) drawn.push('已描繪基地範圍');
  if (map.customBuildings.length) drawn.push(`補繪建物 ${map.customBuildings.length} 棟`);
  $('drawnInfo').textContent = drawn.join('，');
  $('clearDrawn').hidden = drawn.length === 0;
}

/* =========================================================================
 * 主流程：擷取資料與建模
 * ========================================================================= */

async function runBuild() {
  if (S.building) return;
  S.building = true;
  $('btnBuild').disabled = true;
  busy(true, '擷取資料與建模', '準備中…');

  try {
    const bbox = map.bbox();
    const c = centerOfBbox(bbox);
    S.center = { lon: c.lon, lat: c.lat };
    const proj = makeLocalProjector(c.lon, c.lat);
    S.proj = proj;
    const sizeW = c.width, sizeH = c.height;
    updateCoords();

    /* 1 地形 */
    const terrain = new Terrain();
    if (S.importedElevation) {
      busyMsg('正在以匯入之實測高程建立地形網格…');
      terrain.loadFromPoints(S.importedElevation.points, proj, sizeW, sizeH, S.params.terrainGrid);
    } else if (S.dem) {
      await terrain.loadFromTiles(proj, sizeW, sizeH, S.params.terrainGrid, busyMsg);
    } else {
      terrain.setFlat();
    }
    S.terrain = terrain;

    /* 2 OSM 向量資料 */
    const data = await fetchOsmData(bbox, S.layers, S.params, busyMsg);
    S.data = data;
    if (data.note) toast('資料來源已切換', data.note, 'warn');

    /* 2-1 官方 LOD1 建物（若已匯入則取代或補充 OSM 建物） */
    if (S.lod1) {
      busyMsg('正在套用官方 LOD1 建物模型…');
      const r = applyLod1(data, bbox);
      if (r && r.used === 0) {
        toast('LOD1 範圍不符', '目前擷取框不在已匯入的 LOD1 範圍內，本次仍使用 OSM 建物。請重新下載涵蓋此範圍的 KMZ。', 'warn');
      } else if (r) {
        toast('已套用 LOD1 建物', `${r.used} 棟官方模型` + (r.osmKept ? `，另補充 OSM ${r.osmKept} 棟` : '，已取代 OSM 建物'));
      }
    }

    /* 3 建模 */
    busyMsg('正在建構 3D 幾何…');
    const params = { ...S.params };
    if (!S.road3d) { params.bridgeLayerHeight = 0; params.tunnelDepth = 0; params.roadThickness = 0.05; params.pierSpacing = 1e9; }

    const siteBoundary = map.siteBoundary
      ? map.siteBoundary.map(p => proj.toXY(p.lon, p.lat)) : null;
    const customBuildings = map.customBuildings.map(b => ({
      id: b.id, height: b.height, levels: b.levels,
      ring: b.ring.map(p => proj.toXY(p.lon, p.lat)),
    }));

    const model = buildModel(data, proj, terrain, { w: sizeW, h: sizeH }, params,
      { siteBoundary, customBuildings, cadastral: S.cadastral, vectors: S.vectors });
    S.model = model;

    /* 4 地面貼圖 */
    await applyTexture(S.texMode, { rebuild: false });

    /* 5 3D 場景 */
    busyMsg('正在建立 3D 場景…');
    viewer.build(model);

    /* 6 2D 套疊 */
    map.setMassing(model.buildings, proj);
    map.setVectors(S.vectors, proj);

    updateStats();
    updateHash();
    $('btnMassing').textContent = `OSM 量體：${map.showMassing ? '開' : '關'} (${map.massingCount()})`;

    const s = model.stats;
    toast('3D 模型已就緒',
      `共載入 ${data.total.toLocaleString('zh-TW')} 筆 OSM 要素；建築 ${s.buildings}、道路 ${s.roads}（高架 ${s.roadsElevated}）、軌道 ${s.railways}、樹木 ${s.trees}。資料來源：${data.source}`);
  } catch (e) {
    console.error(e);
    toast('擷取或建模失敗', e.message + '　可縮小擷取範圍或稍後再試。', 'err');
  } finally {
    busy(false);
    S.building = false;
    $('btnBuild').disabled = false;
  }
}

/* ---------- 3D 地面貼圖 ---------- */

async function applyTexture(id, { rebuild = true } = {}) {
  S.texMode = id;
  $$('#texModes .chip').forEach(b => b.classList.toggle('on', b.dataset.tex === id));
  const def = TEXTURE_MODES.find(t => t.id === id);
  if (!def || !S.model) {
    if (id === 'none') { viewer.setGroundTexture(null); if (rebuild && S.model) viewer.build(S.model); }
    return;
  }
  if (id === 'none') {
    viewer.setGroundTexture(null);
    if (rebuild) viewer.build(S.model);
    return;
  }
  let layers = def.layers;
  if (layers === null) layers = [map.baseId, ...map.activeOverlays()];
  if (!layers.length) { viewer.setGroundTexture(null); if (rebuild) viewer.build(S.model); return; }

  busy(true, '合成地面貼圖', '正在下載圖磚…');
  try {
    const r = await composeBasemap(map.bbox(), layers, { targetPx: 2048, onProgress: busyMsg });
    if (r) {
      S.lastBasemapCanvas = r.canvas;
      viewer.setGroundTexture(r.canvas);
      if (r.failed) toast('部分圖磚未取得', `${r.failed} 張圖磚載入失敗，貼圖可能有空缺。`, 'warn');
    }
    if (rebuild) viewer.build(S.model);
  } catch (e) {
    toast('貼圖合成失敗', e.message, 'err');
  } finally { busy(false); }
}

/* ---------- 資料效力標示 --------------------------------------------------
 * 同一個圖層在不同分頁可能一個有進計算、一個只是定位用，若不標出來，
 * 使用者會把只供定位的圖層當成已納入分析。此處把每一類資料的來源與
 * 「有沒有納入指標」直接列在畫面上，與手冊的效力分級同一套規矩。
 * ---------------------------------------------------------------------- */
function updateProvenance() {
  const box = $('prov3d');
  if (!box) return;
  if (!S.model) { box.innerHTML = ''; return; }

  const s = S.model.stats;
  const items = [];

  // 建物
  if (S.lod1) {
    items.push(['建物', `國土測繪中心 LOD1 ${S.lod1.buildings.length} 棟`, true]);
    if ($('lod1Keep')?.checked) items.push(['補充建物', 'OSM（LOD1 未涵蓋處）', true]);
  } else {
    items.push(['建物', `OSM ${s.buildings} 棟`, true]);
  }
  if (s.customBuildings) items.push(['補繪建物', `${s.customBuildings} 棟`, true]);

  // 地形
  if (S.importedElevation) {
    items.push(['地形', `匯入等高線 ${S.importedElevation.points.length.toLocaleString('zh-TW')} 點`, true]);
  } else if (S.terrain && !S.terrain.flat) {
    items.push(['地形', '內政部 20 公尺網格 DTM', true]);
  } else {
    items.push(['地形', '平坦假設', false]);
  }

  // 匯入圖資：只供定位與套疊，不進指標
  const V = S.vectors || {};
  const kindName = { cadastral: '段籍', zoning: '都市計畫分區', slopeland: '公告山坡地', contour: '等高線' };
  for (const k of Object.keys(kindName)) {
    if (!V[k]) continue;
    const inCalc = (k === 'contour' && S.importedElevation);
    items.push([kindName[k], inCalc ? '已作為地形來源' : '僅供套疊定位', !!inCalc]);
  }

  box.innerHTML =
    `<div class="provhead">資料來源與效力</div>`
    + items.map(([k, v, inCalc]) =>
        `<div class="provrow"><span class="provk">${k}</span>`
        + `<span class="provv">${v}</span>`
        + `<span class="provtag ${inCalc ? 'yes' : 'no'}">${inCalc ? '已納入計算' : '未納入計算'}</span></div>`
      ).join('');
}

/* ---------- 剖切標示 ---------- */

/**
 * 剖切面的實際位置要換算成公尺標在畫面上，學生才知道自己切在幾米。
 * 水平剖切顯示切面相對基地中心高程的高度，垂直剖切顯示距基地中心的距離。
 */
function updateCutLabel() {
  const slab = $('cutSlab');
  if (!slab || slab.hidden || !viewer || !S.model) { if ($('cutVal')) $('cutVal').textContent = '—'; return; }
  const mode = $$('[data-cut]').find(b => b.classList.contains('on'))?.dataset.cut || 'none';
  const t = +$('cutPos').value / 100;
  const ext = viewer.extent?.();
  if (!ext) { $('cutVal').textContent = '—'; return; }
  if (mode === 'h') {
    $('cutLabel').textContent = '切面高度';
    const y = ext.minY + (ext.maxY - ext.minY) * t;
    const datum = S.terrain?.datum ?? 0;
    $('cutVal').textContent = `${(y - datum).toFixed(1)} m`;
  } else {
    $('cutLabel').textContent = '剖線位置';
    const half = ext.radius;
    $('cutVal').textContent = `${(half * (1 - 2 * t)).toFixed(0)} m`;
  }
}

/* ---------- 統計與連結 ---------- */

function updateStats() {
  const box = $('stats3d');
  if (!S.model) { box.innerHTML = ''; return; }
  const s = S.model.stats, t = S.terrain;
  const rows = [
    ['建築', `${s.buildings}${s.buildingsSloped ? '（坡地 ' + s.buildingsSloped + '）' : ''}${s.customBuildings ? ' + 補繪 ' + s.customBuildings : ''}`],
    ['道路', `${s.roads}（高架 ${s.roadsElevated} / 隧道 ${s.roadsTunnel}）`],
    ['軌道', `${s.railways}（高架 ${s.railsElevated}）`],
    ['橋墩', s.piers],
    ['樹木', s.trees],
    ['水域 / 分區', `${s.waters} / ${s.landuse}`],
  ];
  if (!t.flat) {
    rows.push(['地形起伏', `${t.min.toFixed(1)} ~ ${t.max.toFixed(1)} m`]);
    rows.push(['中心高程', `${t.datum.toFixed(1)} m`]);
    rows.push(['等高線', `${s.contourLines} 條`]);
  }
  box.innerHTML = rows.map(([k, v]) => `<span class="stat">${k} <b>${v}</b></span>`).join('');
  updateMetrics();
  updateProvenance();
}

/* ---------- 量體指標 ----------------------------------------------------
 * 形式實驗室的做法是把每次調整後的指標即時標在畫面上，並註明哪些是算出來
 * 的、哪些還沒重算。本工具沒有擬建量體可比，所以改標周邊現況的密度指標，
 * 供基地分析直接引用，並一併標明樓層數有多少棟是回推的。
 * ------------------------------------------------------------------- */
function updateMetrics() {
  const box = $('metrics3d');
  if (!box) return;
  const mt = S.model?.metrics;
  if (!mt || !mt.count) { box.innerHTML = ''; return; }

  const n0 = n => n.toLocaleString('zh-TW', { maximumFractionDigits: 0 });
  const n1 = n => n.toLocaleString('zh-TW', { maximumFractionDigits: 1 });
  const rows = [
    ['建物底面積', `${n0(mt.footprint)} ㎡`],
    ['推估樓地板', `${n0(mt.floorArea)} ㎡`],
    ['量體體積', `${n0(mt.volume)} ㎥`],
    ['平均高度', `${n1(mt.avgHeight)} m`],
    ['範圍建蔽率', `${(mt.coverage * 100).toFixed(1)}%`],
    ['範圍容積率', `${(mt.far * 100).toFixed(0)}%`],
  ];
  const guessPct = mt.count ? Math.round(mt.levelsGuessed / mt.count * 100) : 0;
  const note = mt.levelsGuessed
    ? `樓層數：${mt.levelsKnown} 棟有標註、${mt.levelsGuessed} 棟以層高回推（${guessPct}%）`
    : `樓層數：${mt.levelsKnown} 棟均有標註`;

  box.innerHTML =
    rows.map(([k, v]) => `<span class="stat">${k} <b>${v}</b></span>`).join('')
    + `<span class="stat warnstat">現況推估・非法定數值</span>`
    + `<div class="metricnote">${note}。面積為 ${n0(mt.siteArea)} ㎡ 擷取範圍內合計，`
    + `資料來源為 OSM 或國土測繪中心 LOD1，供基地分析參考，不得作為地政或建管的引用依據。</div>`;
}

function updateCameraLinks() {
  if (!viewer) return;
  const ci = viewer.cameraInfo();
  const { lon, lat } = S.center;
  $('linkGoogle3d').href =
    `https://www.google.com/maps/@${lat.toFixed(7)},${lon.toFixed(7)},${Math.max(80, ci.height)}a,42y,${ci.heading.toFixed(2)}h,${Math.min(80, Math.max(0, 90 - ci.tilt)).toFixed(2)}t/data=!3m1!1e3`;
  $('linkStreet').href =
    `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(7)},${lon.toFixed(7)}&heading=${ci.heading.toFixed(1)}&pitch=0&fov=80`;
}

/* =========================================================================
 * 匯出
 * ========================================================================= */

function baseFileName() {
  const i = map.info;
  return `量體_${safeName(S.placeName)}_${Math.round(i.width)}x${Math.round(i.height)}m_${rocDate()}`;
}

async function runExport() {
  if (!S.model) { toast('尚未建模', '請先按「擷取資料與建模」。', 'warn'); return; }
  const name = baseFileName();
  try {
    if (S.format === 'dxf') {
      busy(true, '輸出 DXF', '正在組合圖層…');
      const r = modelToDxf(S.model, {
        coordMode: $('coordMode').value,
        terrain: $('dxfTerrain').checked,
        contours: $('dxfTerrain').checked,
      });
      download(name + '.dxf', r.text, 'application/dxf');
      const datum = S.terrain.datum;
      toast('DXF 已輸出',
        r.coordMode === 'twd97'
          ? `採 TWD97 TM2 絕對坐標與海拔高程，單位公尺。`
          : `原點為基地中心，Z=0 對應海拔 ${datum.toFixed(2)} 公尺，單位公尺。`);
      busy(false);
      if ($('dxfPng').checked) await downloadBasemapPng(name);
    } else if (S.format === 'geojson') {
      const j = modelToGeoJson(S.model);
      download(name + '.geojson', JSON.stringify(j), 'application/geo+json');
      toast('GeoJSON 已輸出', `${j.features.length} 個要素，WGS84 經緯度。`);
    } else if (S.format === 'obj') {
      busy(true, '輸出 OBJ', '正在轉換網格…');
      const txt = viewer.exportOBJ();
      download(name + '.obj', txt, 'text/plain');
      busy(false);
      toast('OBJ 已輸出', '單位公尺，原點為基地中心。');
    } else if (S.format === 'glb') {
      busy(true, '輸出 GLB', '正在轉換網格…');
      const buf = await viewer.exportGLB();
      download(name + '.glb', new Blob([buf], { type: 'model/gltf-binary' }));
      busy(false);
      toast('GLB 已輸出', '可直接匯入 Blender、Twinmotion 與 SketchUp。');
    }
  } catch (e) {
    busy(false);
    console.error(e);
    toast('匯出失敗', e.message, 'err');
  }
}

async function downloadBasemapPng(nameBase) {
  const layers = [map.baseId, ...map.activeOverlays()];
  busy(true, '輸出對位底圖', '正在下載並拼接圖磚…');
  try {
    const r = await composeBasemap(map.bbox(), layers, { targetPx: 4096, onProgress: busyMsg });
    if (!r) throw new Error('沒有可用的底圖圖層');
    const blob = await canvasToBlob(r.canvas, 'image/png');
    const fn = `${nameBase || baseFileName()}_對位底圖_W${r.widthM.toFixed(2)}m_H${r.heightM.toFixed(2)}m.png`;
    download(fn, blob);
    toast('對位底圖已輸出',
      `影像 ${r.canvas.width}×${r.canvas.height} px，實際寬 ${r.widthM.toFixed(2)} 公尺。Revit 匯入影像後將寬度設為此數值即可 1:1 套合 SITE_BBOX。`);
  } catch (e) {
    toast('底圖輸出失敗', e.message, 'err');
  } finally { busy(false); }
}

/* =========================================================================
 * 檔案匯入
 * ========================================================================= */

async function importVector(file, kind) {
  if (!file) return;
  const spec = VECTOR_KINDS[kind] || VECTOR_KINDS.cadastral;
  busy(true, `匯入${spec.label}`, file.name);
  try {
    const proj = S.proj || makeLocalProjector(S.center.lon, S.center.lat);
    S.proj = proj;
    const ext = file.name.toLowerCase().split('.').pop();
    const text = ext === 'dxf' ? await readDxfSmart(file) : await readFileText(file);
    const parsed = ext === 'dxf' ? parseDxf(text) : parseGeoJson(text);
    if (!parsed.entities.length) throw new Error('檔案中沒有可辨識的線段或文字實體');

    const layer = toVectorLayer(parsed, proj, spec.id);
    if (!layer.count) throw new Error('檔案中沒有可用的幾何');
    if (layer.crs === 'unknown') {
      toast('坐標系統無法判定', '已直接視為公尺平面坐標套疊，若位置明顯偏移請確認原檔坐標系統。', 'warn');
    }

    S.vectors[spec.id] = layer;
    if (spec.id === 'cadastral') S.cadastral = layer;
    map.setVectors(S.vectors, proj);

    /* 對位檢查：範圍是否與目前基地框重疊 */
    const half = (S.sizeM || 800) / 2;
    const fit = checkVectorFit(layer, half, half);
    const fitEl = $('cadFit');
    if (fitEl) {
      fitEl.textContent = fit.empty
        ? '檔案沒有有效範圍。'
        : fit.overlap
          ? `涵蓋 ${Math.round(fit.width)} × ${Math.round(fit.height)} 公尺，與目前基地框重疊，中心相距 ${Math.round(fit.offset)} 公尺。`
          : `涵蓋 ${Math.round(fit.width)} × ${Math.round(fit.height)} 公尺，與目前基地框沒有重疊，中心相距 ${Math.round(fit.offset)} 公尺。請確認是否載到別的基地，或原檔為不同分帶。`;
      fitEl.style.color = (fit.overlap || fit.empty) ? '' : '#8c2f39';
    }

    const zMsg = layer.zRange
      ? `高程值域 ${layer.zRange.min.toFixed(1)} 至 ${layer.zRange.max.toFixed(1)} 公尺。`
      : '檔案不含高程值。';
    const info = $('cadInfo');
    if (info) {
      info.textContent = `已匯入${spec.label} ${layer.lines.length} 條線、${layer.labels.length} 個標註，` +
        `坐標系統辨識為 ${crsLabel(layer.crs)}。${zMsg}重新建模後併入 DXF 的 ${spec.dxfLayer} 圖層。`;
    }

    /* 等高線可作為地形來源 */
    const btn = $('cadToTerrain');
    if (btn) {
      if (spec.id === 'contour' && layer.zRange) {
        btn.hidden = false;
        btn.onclick = applyContourTerrain;
      } else if (spec.id === 'contour') {
        btn.hidden = true;
        toast('等高線沒有高程值', '線段沒有 Z 值也沒有固定高程，無法作為地形來源。', 'warn');
      }
    }

    toast(`${spec.label}已匯入`, `${layer.count} 個要素，${crsLabel(layer.crs)}`);
    if (S.model) {
      S.model.vectors = S.vectors;
      S.model.cadastral = S.vectors.cadastral;
      viewer.build(S.model);
    }
  } catch (e) {
    console.error(e);
    toast('圖資匯入失敗', e.message, 'err');
  } finally { busy(false); }
}

/** 以匯入的等高線取代圖磚 DTM，作為地形高程來源 */
function applyContourTerrain() {
  const layer = S.vectors.contour;
  if (!layer || !layer.zRange) return;
  const pts = contourToPoints(layer);
  if (pts.length < 50) {
    toast('等高線點數不足', '可用的高程點少於 50 個，無法內插成地形面。', 'warn');
    return;
  }
  S.importedElevation = { points: pts, crs: layer.crs };
  const dem = $('optDem');
  if (dem) { dem.checked = true; S.dem = true; }
  updateDemSrc();
  toast('地形來源已改為匯入的等高線',
    `${pts.length.toLocaleString('zh-TW')} 個高程點，值域 ${layer.zRange.min.toFixed(1)} 至 ` +
    `${layer.zRange.max.toFixed(1)} 公尺。請按「擷取資料與建模」重新產生地形。`);
}

/** 沿用舊呼叫名稱，依介面選定的類型分派 */
function importCadastral(file) {
  const sel = $('cadKind');
  return importVector(file, (sel && sel.value) || 'cadastral');
}

function crsLabel(crs) {
  return { wgs84: 'WGS84 經緯度', twd97_121: 'TWD97 TM2 121 分帶', twd97_119: 'TWD97 TM2 119 分帶', unknown: '未知' }[crs] || crs;
}

/* ---------- 官方三維建物模型 LOD1 ---------------------------------------- */

async function importLod1File(file) {
  if (!file) return;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext !== 'kmz' && ext !== 'kml') {
    toast('檔案格式不符', '請選擇平臺下載的 .kmz，或自行解壓後的 .kml。', 'warn');
    return;
  }
  busy(true, '匯入 LOD1 建物模型', file.name);
  try {
    // 以目前擷取框外擴 50% 為解析範圍，容許後續小幅平移
    const b = map.bbox();
    const padX = (b.east - b.west) * 0.5, padY = (b.north - b.south) * 0.5;
    const bbox = { w: b.west - padX, e: b.east + padX, s: b.south - padY, n: b.north + padY };

    const { buildings, stat } = await importLod1(file, {
      bbox, levelHeight: S.params.levelHeight ?? 3.2,
      onProgress: (d, t) => busyMsg(`正在解析建物幾何　${d} / ${t}`),
    });

    S.lod1 = { buildings, stat, fileName: file.name, bbox };
    $('lod1Pill').textContent = `${buildings.length} 棟`;
    $('lod1Clear').hidden = false;
    $('lod1Info').textContent =
      `已匯入 ${buildings.length} 棟（檔內共 ${stat.total} 棟，範圍內 ${stat.inBox} 棟）。`
      + `高度 ${stat.minH.toFixed(1)} 至 ${stat.maxH.toFixed(1)} 公尺。`
      + (stat.noGeom ? `有 ${stat.noGeom} 棟缺少可用幾何已略過。` : '')
      + (stat.truncated ? '已達單次解析上限，僅取擷取框附近者。' : '')
      + '請按「擷取資料與建模」套用。';
    toast('LOD1 建物已匯入', `${buildings.length} 棟，最高 ${stat.maxH.toFixed(1)} 公尺`);
  } catch (e) {
    console.error(e);
    toast('LOD1 匯入失敗', e.message, 'err');
  } finally { busy(false); }
}

function clearLod1() {
  S.lod1 = null;
  $('lod1Pill').textContent = '未匯入';
  $('lod1Info').textContent = '';
  $('lod1Clear').hidden = true;
  toast('已清除 LOD1 建物', '重新建模後將回到 OSM 建物來源。');
}

/**
 * 以 LOD1 建物取代或補充 OSM 建物。
 * 取代：僅用 LOD1。補充：保留重心不落在任何 LOD1 輪廓內的 OSM 建物。
 */
function applyLod1(data, bbox) {
  if (!S.lod1) return null;
  const inB = p => p.lon >= bbox.west && p.lon <= bbox.east && p.lat >= bbox.south && p.lat <= bbox.north;
  const picked = S.lod1.buildings.filter(b => b.outer.some(inB));
  if (!picked.length) return { used: 0, osmKept: data.buildings.length };

  let osmKept = [];
  if (S.lod1Keep) {
    osmKept = data.buildings.filter(ob => {
      const c = centroid(ob.outer);
      return !picked.some(lb => pointInRing(c, lb.outer));
    });
  }
  data.buildings = picked.concat(osmKept);
  return { used: picked.length, osmKept: osmKept.length };
}

function centroid(ring) {
  let x = 0, y = 0;
  for (const p of ring) { x += p.lon; y += p.lat; }
  return { lon: x / ring.length, lat: y / ring.length };
}

function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].lon, yi = ring[i].lat, xj = ring[j].lon, yj = ring[j].lat;
    if (((yi > pt.lat) !== (yj > pt.lat)) &&
        (pt.lon < (xj - xi) * (pt.lat - yi) / ((yj - yi) || 1e-12) + xi)) inside = !inside;
  }
  return inside;
}

async function importElevation(file) {
  if (!file) return;
  busy(true, '匯入實測高程', file.name);
  try {
    const proj = S.proj || makeLocalProjector(S.center.lon, S.center.lat);
    S.proj = proj;
    const text = await readFileText(file);
    const ext = file.name.toLowerCase().split('.').pop();
    const looksGrid = /^\s*ncols/i.test(text.slice(0, 200)) || ext === 'asc' || ext === 'grd';
    const parsed = looksGrid ? parseAsciiGrid(text) : parsePointCloud(text);
    if (!parsed.pts.length) throw new Error('沒有解析到有效高程點');
    const loc = elevationToLocal(parsed, proj);
    S.importedElevation = loc;
    $('optDem').checked = true; S.dem = true;
    updateDemSrc();
    toast('實測高程已匯入',
      `${loc.points.length.toLocaleString('zh-TW')} 點，坐標系統 ${crsLabel(loc.crs)}。請按「擷取資料與建模」重新產生地形。`);
  } catch (e) {
    console.error(e);
    toast('高程匯入失敗', e.message, 'err');
  } finally { busy(false); }
}

/* =========================================================================
 * 搜尋與分享
 * ========================================================================= */

async function doSearch(q) {
  q = q.trim();
  if (!q) return;

  const g = parseGoogleMapsUrl(q);
  if (g) { S.placeName = '由 Google Maps 網址定位'; map.setCenter(g.lon, g.lat); map.map.setView([g.lat, g.lon], 16); toast('已由網址定位'); return; }
  const ll = parseLatLon(q);
  if (ll) { S.placeName = `${ll.lat.toFixed(4)},${ll.lon.toFixed(4)}`; map.setCenter(ll.lon, ll.lat); map.map.setView([ll.lat, ll.lon], 16); toast('已由座標定位'); return; }

  busy(true, '地名搜尋', '查詢 Nominatim 與 Photon…');
  try {
    let hit = null;
    try {
      const r = await fetchT(`${SOURCES.nominatim}?format=json&limit=1&accept-language=zh-TW&q=${encodeURIComponent(q)}`, {}, 15000);
      const j = await r.json();
      if (j[0]) hit = { lon: +j[0].lon, lat: +j[0].lat, name: j[0].display_name.split(',').slice(0, 3).join(',') };
    } catch (e) { /* 改用備援 */ }
    if (!hit) {
      const r = await fetchT(`${SOURCES.photon}?limit=1&lang=default&q=${encodeURIComponent(q)}`, {}, 15000);
      const j = await r.json();
      const f = j.features?.[0];
      if (f) hit = { lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], name: f.properties.name || q };
    }
    if (!hit) { toast('查無此地點', '可改以「緯度, 經度」或貼上 Google Maps 網址。', 'warn'); return; }
    S.placeName = hit.name;
    map.setCenter(hit.lon, hit.lat);
    map.map.setView([hit.lat, hit.lon], 16);
    toast('已定位', hit.name);
  } catch (e) {
    toast('搜尋失敗', e.message, 'err');
  } finally { busy(false); }
}

function updateHash() {
  const p = new URLSearchParams();
  p.set('ll', `${S.center.lat.toFixed(6)},${S.center.lon.toFixed(6)}`);
  p.set('s', String(S.sizeM));
  p.set('v', S.view);
  p.set('b', map.baseId);
  if (S.dem) p.set('d', '1');
  const ov = map.activeOverlays();
  if (ov.length) p.set('o', ov.join('.'));
  if (S.placeName) p.set('n', S.placeName);
  history.replaceState(null, '', '#' + p.toString());
}

function readHash() {
  const h = location.hash.replace(/^#/, '');
  if (!h) return null;
  const p = new URLSearchParams(h);
  const out = {};
  const ll = p.get('ll');
  if (ll) { const m = ll.split(','); out.lat = parseFloat(m[0]); out.lon = parseFloat(m[1]); }
  if (p.get('s')) out.size = parseInt(p.get('s'), 10);
  if (p.get('v')) out.view = p.get('v');
  if (p.get('b')) out.base = p.get('b');
  if (p.get('d')) out.dem = true;
  if (p.get('o')) out.overlays = p.get('o').split('.');
  if (p.get('n')) out.name = p.get('n');
  return out;
}

/* =========================================================================
 * 版面
 * ========================================================================= */

function setView(v) {
  S.view = v;
  $('panes').dataset.view = v;
  $$('#viewTabs button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  map.invalidate();
  setTimeout(() => viewer.resize(), 80);
  updateHash();
}

/* =========================================================================
 * 啟動
 * ========================================================================= */

/* 3D 引擎載入失敗時的替身，確保 2D 地圖、地籍與 DXF 匯出仍可正常使用 */
const VIEWER_STUB = {
  mode: 'white', showEdges: true, buildingOpacity: 1,
  build() {}, clear() {}, resize() {}, setSun() {}, setView() {}, setGroundTexture() {},
  cameraInfo() { return { heading: 0, tilt: 45, height: 200, dist: 300 }; },
  screenshot() { return Promise.reject(new Error('3D 引擎未載入，無法截圖')); },
  exportOBJ() { throw new Error('3D 引擎未載入，無法輸出 OBJ'); },
  exportGLB() { throw new Error('3D 引擎未載入，無法輸出 GLB'); },
};

async function init() {
  const h = readHash();
  if (h) {
    if (Number.isFinite(h.lat) && Number.isFinite(h.lon)) S.center = { lon: h.lon, lat: h.lat };
    if (Number.isFinite(h.size)) S.sizeM = clamp(h.size, SIZE_MIN, SIZE_MAX);
    if (h.view) S.view = h.view;
    if (h.dem) S.dem = true;
    if (h.name) S.placeName = h.name;
  }

  map = new Map2D($('map'), {
    lon: S.center.lon, lat: S.center.lat, sizeM: S.sizeM,
    baseId: h?.base || 'emap', zoom: 16,
  });
  try {
    const { Viewer } = await import('./scene.js');
    viewer = new Viewer($('view3d'));
  } catch (e) {
    console.error('3D 引擎載入失敗', e);
    viewer = VIEWER_STUB;
    $('view3d').innerHTML =
      '<div class="nogl"><div>' +
      '<b>3D 預覽無法啟動</b><br>' +
      '可能原因為瀏覽器未啟用 WebGL，或 vendor/three/ 目錄未隨網頁一併上傳。<br>' +
      '3D 預覽與 OBJ、GLB 匯出暫時無法使用；2D 地圖、地籍套疊、DXF 與 GeoJSON 匯出不受影響。' +
      '</div></div>';
  }

  buildUI();
  if (h?.base) $$('#baseBtns .chip').forEach(x => x.classList.toggle('on', x.dataset.base === h.base));
  if (h?.overlays) {
    for (const id of h.overlays) {
      map.toggleOverlay(id, true);
      const cb = [...$('overlayMenu').querySelectorAll('label')]
        .find(l => l.textContent.startsWith(OVERLAYS[id]?.label || '\u0000'))?.querySelector('input');
      if (cb) cb.checked = true;
    }
  }
  $('optDem').checked = S.dem;

  map.on.change = () => { S.center = { ...map.center }; S.sizeM = map.sizeM; syncScope(); updateCoords(); updateHash(); };
  map.on.draw = () => syncScope();
  map.on.status = msg => { $('mapHint').textContent = msg; };

  /* 範圍 */
  $('scopeModes').onclick = e => {
    const b = e.target.closest('.mbtn'); if (!b) return;
    $$('#scopeModes .mbtn').forEach(x => x.classList.toggle('on', x === b));
    map.setMode(b.dataset.mode);
  };
  $('sizeRange').oninput = e => setSize(+e.target.value, { silent: true });
  $('sizeRange').onchange = () => updateHash();
  $('clearDrawn').onclick = () => { map.clearDrawn(); syncScope(); toast('已清除描繪內容'); };

  /* 地形與道路 */
  $('optDem').onchange = e => { S.dem = e.target.checked; updateHash(); };
  $('optRoad3d').onchange = e => { S.road3d = e.target.checked; };
  $('demFile').onchange = e => { importElevation(e.target.files[0]); e.target.value = ''; };

  /* 官方三維建物模型 LOD1 */
  $('lod1File').onchange = e => { importLod1File(e.target.files[0]); e.target.value = ''; };
  const ldrop = $('lod1Drop');
  ['dragenter', 'dragover'].forEach(ev => ldrop.addEventListener(ev, e => { e.preventDefault(); ldrop.classList.add('hot'); }));
  ['dragleave', 'drop'].forEach(ev => ldrop.addEventListener(ev, e => { e.preventDefault(); ldrop.classList.remove('hot'); }));
  ldrop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) importLod1File(f); });
  $('lod1Keep').onchange = e => { S.lod1Keep = e.target.checked; };
  $('lod1Clear').onclick = () => clearLod1();

  /* 地籍 */
  $('cadFile').onchange = e => { importCadastral(e.target.files[0]); e.target.value = ''; };
  const drop = $('cadDrop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('hot'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('hot'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) importCadastral(f); });
  const kindSel = $('cadKind');
  if (kindSel) {
    kindSel.onchange = () => {
      const spec = VECTOR_KINDS[kindSel.value] || VECTOR_KINDS.cadastral;
      const note = $('cadKindNote'); if (note) note.textContent = spec.note;
      const tag = $('cadKindTag'); if (tag) tag.textContent = spec.dxfLayer;
      const btn = $('cadToTerrain');
      if (btn) btn.hidden = !(kindSel.value === 'contour' && S.vectors.contour && S.vectors.contour.zRange);
    };
  }
  $('morePortals').onclick = () => { portalsExpanded = !portalsExpanded; renderPortals(); };
  $('cadHead').onclick = () => { const b = $('cadBody'); b.hidden = !b.hidden; };
  $$('.copy').forEach(b => b.onclick = async () => {
    const el = b.dataset.copy === 'twd' ? $('coordTwd') : $('coordWgs');
    const v = el.dataset.value;
    if (!v) { toast('目前位置無 TWD97 坐標', 'TWD97 TM2 僅適用於台灣範圍。', 'warn'); return; }
    try { await navigator.clipboard.writeText(v); toast('已複製', v); }
    catch { toast('複製失敗', '請手動選取坐標文字。', 'warn'); }
  });

  /* 匯出格式 */
  $('fmtTabs').onclick = e => {
    const b = e.target.closest('.tab'); if (!b) return;
    S.format = b.dataset.fmt;
    $$('#fmtTabs .tab').forEach(x => x.classList.toggle('on', x === b));
    $('fmtDxf').hidden = S.format !== 'dxf';
    $('fmtMesh').hidden = !(S.format === 'obj' || S.format === 'glb');
    $('fmtGeo').hidden = S.format !== 'geojson';
    $('btnExport').textContent = '立即下載 ' + S.format.toUpperCase();
  };
  $('meshTerrain').onchange = e => { if (S.model) viewer.build(S.model, { terrain: e.target.checked }); };

  /* 動作 */
  $('btnBuild').onclick = runBuild;
  $('btnExport').onclick = runExport;
  $('btnPng').onclick = () => downloadBasemapPng();

  /* 頂列 */
  $('toggleSide').onclick = () => { $('side').classList.toggle('hidden'); map.invalidate(); setTimeout(() => viewer.resize(), 240); };
  $('searchForm').onsubmit = e => { e.preventDefault(); doSearch($('searchInput').value); };
  $('btnLandmarks').onclick = e => { e.stopPropagation(); const m = $('landmarkMenu'); m.hidden = !m.hidden; $('overlayMenu').hidden = true; };
  $('btnOverlays').onclick = e => { e.stopPropagation(); const m = $('overlayMenu'); m.hidden = !m.hidden; $('landmarkMenu').hidden = true; };
  document.addEventListener('click', () => { $('landmarkMenu').hidden = true; $('overlayMenu').hidden = true; });
  $('landmarkMenu').onclick = e => e.stopPropagation();
  $('overlayMenu').onclick = e => e.stopPropagation();
  $('btnShare').onclick = async () => {
    updateHash();
    try { await navigator.clipboard.writeText(location.href); toast('分享連結已複製', '連結包含目前地點、範圍、底圖與檢視模式。'); }
    catch { toast('複製失敗', '請直接複製網址列。', 'warn'); }
  };
  $('viewTabs').onclick = e => { const b = e.target.closest('button'); if (b) setView(b.dataset.view); };

  /* 2D 疊加 */
  $('btnMassing').onclick = () => {
    const on = !map.showMassing;
    map.toggleMassing(on);
    $('btnMassing').textContent = `OSM 量體：${on ? '開' : '關'}${map.massingCount() ? ' (' + map.massingCount() + ')' : ''}`;
    $('btnMassing').classList.toggle('on', on);
  };

  /* 3D 控制 */
  $$('[data-render]').forEach(b => b.onclick = () => {
    viewer.mode = b.dataset.render;
    $$('[data-render]').forEach(x => x.classList.toggle('on', x === b));
    if (S.model) viewer.build(S.model);
  });
  $('btnEdges').onclick = () => {
    viewer.showEdges = !viewer.showEdges;
    $('btnEdges').classList.toggle('on', viewer.showEdges);
    if (S.model) viewer.build(S.model);
  };
  $('btnShot').onclick = async () => {
    const blob = await viewer.screenshot();
    download(baseFileName() + '_3D視角.png', blob);
    toast('截圖已下載');
  };
  $('opacity').oninput = e => {
    const v = +e.target.value;
    $('opacityVal').textContent = v + '%';
    viewer.buildingOpacity = v / 100;
    clearTimeout($('opacity')._t);
    $('opacity')._t = setTimeout(() => { if (S.model) viewer.build(S.model); }, 180);
  };
  $('sunAz').oninput = e => { $('sunAzVal').textContent = e.target.value + '°'; viewer.setSun(+e.target.value, null); };
  $('sunAlt').oninput = e => { $('sunAltVal').textContent = e.target.value + '°'; viewer.setSun(null, +e.target.value); };
  $$('[data-view3d]').forEach(b => b.onclick = () => {
    viewer.setView(b.dataset.view3d);
    if (b.dataset.view3d !== 'reset') {
      $$('[data-view3d]').forEach(x => x.classList.toggle('on', x === b));
    }
    updateCutLabel();
  });

  /* 剖切 */
  $$('[data-cut]').forEach(b => b.onclick = () => {
    const m = b.dataset.cut;
    $$('[data-cut]').forEach(x => x.classList.toggle('on', x === b));
    $('cutSlab').hidden = (m === 'none');
    viewer.setClip(m, +$('cutPos').value / 100);
    updateCutLabel();
  });
  $('btnProv').onclick = () => {
    const box = $('prov3d');
    box.hidden = !box.hidden;
    $('btnProv').classList.toggle('on', !box.hidden);
  };
  $('cutPos').oninput = () => {
    viewer.setClip(undefined, +$('cutPos').value / 100);
    updateCutLabel();
  };

  /* 初始狀態 */
  setView(S.view);
  map.setMode('center');
  setSize(S.sizeM, { silent: true });
  updateCoords();
  syncScope();
  setInterval(updateCameraLinks, 600);

  toast('3D 量體生成器已就緒',
    '選定範圍後按左下「擷取資料與建模」。底圖預設為國土測繪中心通用電子圖，可於地圖左上切換為 OSM 街道或正射航照。');
}

function boot() {
  if (typeof L === 'undefined') {
    document.body.innerHTML =
      '<div style="padding:40px;font-family:\'Microsoft JhengHei\',sans-serif;line-height:1.9">' +
      '<h2>地圖函式庫未載入</h2><p>Leaflet 未能載入，請確認 vendor/leaflet/ 目錄已隨網頁一併上傳，' +
      '且網頁是透過 http(s) 開啟（直接以 file:// 開啟本機檔案會因瀏覽器安全限制而無法運作）。</p></div>';
    return;
  }
  init().catch(e => {
    console.error(e);
    toast('初始化失敗', e.message, 'err');
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

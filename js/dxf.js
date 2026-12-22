/* =========================================================================
 * dxf.js  AutoCAD DXF 寫出器（AC1015 / R2000）
 *   單位鎖定為公尺（$INSUNITS = 6），可選擇本地原點或 TWD97 絕對坐標
 * ========================================================================= */

import { DXF_LAYERS } from './config.js';
import { wgs84ToTwd97 } from './util.js';

export class DxfWriter {
  constructor() {
    this.handle = 0x100;
    this.entities = [];
    this.ext = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
    this.used = new Set();
  }

  h() { return (++this.handle).toString(16).toUpperCase(); }

  _ext(x, y, z = 0) {
    if (x < this.ext.minX) this.ext.minX = x;
    if (y < this.ext.minY) this.ext.minY = y;
    if (z < this.ext.minZ) this.ext.minZ = z;
    if (x > this.ext.maxX) this.ext.maxX = x;
    if (y > this.ext.maxY) this.ext.maxY = y;
    if (z > this.ext.maxZ) this.ext.maxZ = z;
  }

  _push(lines, layer) { this.used.add(layer); this.entities.push(lines.join('\n')); }

  /* ---------- 實體 ---------- */

  /** 平面多段線（單一高程），closed 為 true 時自動封閉 */
  lwpolyline(layer, pts, elevation = 0, closed = false) {
    if (!pts || pts.length < 2) return;
    const g = ['0', 'LWPOLYLINE', '5', this.h(), '100', 'AcDbEntity', '8', layer,
      '100', 'AcDbPolyline', '90', String(pts.length), '70', closed ? '1' : '0',
      '38', fmt(elevation)];
    for (const p of pts) { g.push('10', fmt(p.x), '20', fmt(p.y)); this._ext(p.x, p.y, elevation); }
    this._push(g, layer);
  }

  /** 三維多段線（每點各自高程） */
  polyline3d(layer, pts, closed = false) {
    if (!pts || pts.length < 2) return;
    const g = ['0', 'POLYLINE', '5', this.h(), '100', 'AcDbEntity', '8', layer,
      '100', 'AcDb3dPolyline', '66', '1', '70', closed ? '9' : '8',
      '10', '0.0', '20', '0.0', '30', '0.0'];
    for (const p of pts) {
      g.push('0', 'VERTEX', '5', this.h(), '100', 'AcDbEntity', '8', layer,
        '100', 'AcDbVertex', '100', 'AcDb3dPolylineVertex',
        '10', fmt(p.x), '20', fmt(p.y), '30', fmt(p.z || 0), '70', '32');
      this._ext(p.x, p.y, p.z || 0);
    }
    g.push('0', 'SEQEND', '5', this.h(), '100', 'AcDbEntity', '8', layer);
    this._push(g, layer);
  }

  face3d(layer, a, b, c, d) {
    const q = d || c;
    const g = ['0', '3DFACE', '5', this.h(), '100', 'AcDbEntity', '8', layer, '100', 'AcDbFace',
      '10', fmt(a.x), '20', fmt(a.y), '30', fmt(a.z),
      '11', fmt(b.x), '21', fmt(b.y), '31', fmt(b.z),
      '12', fmt(c.x), '22', fmt(c.y), '32', fmt(c.z),
      '13', fmt(q.x), '23', fmt(q.y), '33', fmt(q.z)];
    [a, b, c, q].forEach(p => this._ext(p.x, p.y, p.z));
    this._push(g, layer);
  }

  circle(layer, x, y, z, r) {
    this._push(['0', 'CIRCLE', '5', this.h(), '100', 'AcDbEntity', '8', layer, '100', 'AcDbCircle',
      '10', fmt(x), '20', fmt(y), '30', fmt(z), '40', fmt(r)], layer);
    this._ext(x, y, z);
  }

  point(layer, x, y, z) {
    this._push(['0', 'POINT', '5', this.h(), '100', 'AcDbEntity', '8', layer, '100', 'AcDbPoint',
      '10', fmt(x), '20', fmt(y), '30', fmt(z)], layer);
    this._ext(x, y, z);
  }

  text(layer, x, y, z, str, height = 2) {
    if (!str) return;
    this._push(['0', 'TEXT', '5', this.h(), '100', 'AcDbEntity', '8', layer, '100', 'AcDbText',
      '10', fmt(x), '20', fmt(y), '30', fmt(z), '40', fmt(height),
      '1', String(str).replace(/\n/g, ' ').slice(0, 220), '7', 'Standard'], layer);
    this._ext(x, y, z);
  }

  /* ---------- 組檔 ---------- */

  toString() {
    if (!Number.isFinite(this.ext.minX)) {
      this.ext = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
    }
    const out = [];
    const put = (...a) => out.push(...a);

    /* HEADER */
    put('0', 'SECTION', '2', 'HEADER');
    put('9', '$ACADVER', '1', 'AC1015');
    put('9', '$INSUNITS', '70', '6');          // 6 = 公尺
    put('9', '$MEASUREMENT', '70', '1');       // 公制
    put('9', '$LUNITS', '70', '2');
    put('9', '$LUPREC', '70', '4');
    put('9', '$EXTMIN', '10', fmt(this.ext.minX), '20', fmt(this.ext.minY), '30', fmt(this.ext.minZ));
    put('9', '$EXTMAX', '10', fmt(this.ext.maxX), '20', fmt(this.ext.maxY), '30', fmt(this.ext.maxZ));
    put('9', '$HANDSEED', '5', (this.handle + 0x1000).toString(16).toUpperCase());
    put('0', 'ENDSEC');

    /* TABLES */
    put('0', 'SECTION', '2', 'TABLES');

    // LTYPE
    put('0', 'TABLE', '2', 'LTYPE', '5', this.h(), '100', 'AcDbSymbolTable', '70', '3');
    for (const n of ['ByBlock', 'ByLayer', 'Continuous']) {
      put('0', 'LTYPE', '5', this.h(), '100', 'AcDbSymbolTableRecord', '100', 'AcDbLinetypeTableRecord',
        '2', n, '70', '0', '3', n === 'Continuous' ? 'Solid line' : '', '72', '65', '73', '0', '40', '0.0');
    }
    put('0', 'ENDTAB');

    // LAYER
    const layers = DXF_LAYERS.filter(l => this.used.has(l.name));
    put('0', 'TABLE', '2', 'LAYER', '5', this.h(), '100', 'AcDbSymbolTable', '70', String(layers.length + 1));
    put('0', 'LAYER', '5', this.h(), '100', 'AcDbSymbolTableRecord', '100', 'AcDbLayerTableRecord',
      '2', '0', '70', '0', '62', '7', '6', 'Continuous', '370', '-3');
    for (const l of layers) {
      put('0', 'LAYER', '5', this.h(), '100', 'AcDbSymbolTableRecord', '100', 'AcDbLayerTableRecord',
        '2', l.name, '70', '0', '62', String(l.color), '6', 'Continuous', '370', '-3');
    }
    put('0', 'ENDTAB');

    // STYLE
    put('0', 'TABLE', '2', 'STYLE', '5', this.h(), '100', 'AcDbSymbolTable', '70', '1');
    put('0', 'STYLE', '5', this.h(), '100', 'AcDbSymbolTableRecord', '100', 'AcDbTextStyleTableRecord',
      '2', 'Standard', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', '2.5',
      '3', 'txt', '4', '');
    put('0', 'ENDTAB');

    // APPID
    put('0', 'TABLE', '2', 'APPID', '5', this.h(), '100', 'AcDbSymbolTable', '70', '1');
    put('0', 'APPID', '5', this.h(), '100', 'AcDbSymbolTableRecord', '100', 'AcDbRegAppTableRecord',
      '2', 'ACAD', '70', '0');
    put('0', 'ENDTAB');

    // BLOCK_RECORD
    const msHandle = this.h(), psHandle = this.h();
    put('0', 'TABLE', '2', 'BLOCK_RECORD', '5', this.h(), '100', 'AcDbSymbolTable', '70', '2');
    put('0', 'BLOCK_RECORD', '5', msHandle, '100', 'AcDbSymbolTableRecord', '100', 'AcDbBlockTableRecord',
      '2', '*Model_Space', '70', '0');
    put('0', 'BLOCK_RECORD', '5', psHandle, '100', 'AcDbSymbolTableRecord', '100', 'AcDbBlockTableRecord',
      '2', '*Paper_Space', '70', '0');
    put('0', 'ENDTAB');
    put('0', 'ENDSEC');

    /* BLOCKS */
    put('0', 'SECTION', '2', 'BLOCKS');
    for (const [name, sp] of [['*Model_Space', '0'], ['*Paper_Space', '1']]) {
      put('0', 'BLOCK', '5', this.h(), '100', 'AcDbEntity', '67', sp, '8', '0', '100', 'AcDbBlockBegin',
        '2', name, '70', '0', '10', '0.0', '20', '0.0', '30', '0.0', '3', name, '1', '');
      put('0', 'ENDBLK', '5', this.h(), '100', 'AcDbEntity', '67', sp, '8', '0', '100', 'AcDbBlockEnd');
    }
    put('0', 'ENDSEC');

    /* ENTITIES：實體本身已先組成字串，直接接在區段標頭之後 */
    const parts = [out.join('\n')];
    parts.push(['0', 'SECTION', '2', 'ENTITIES'].join('\n'));
    if (this.entities.length) parts.push(this.entities.join('\n'));
    parts.push(['0', 'ENDSEC'].join('\n'));

    /* OBJECTS */
    const rootH = this.h(), groupH = this.h();
    parts.push([
      '0', 'SECTION', '2', 'OBJECTS',
      '0', 'DICTIONARY', '5', rootH, '100', 'AcDbDictionary', '3', 'ACAD_GROUP', '350', groupH,
      '0', 'DICTIONARY', '5', groupH, '330', rootH, '100', 'AcDbDictionary',
      '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n'));

    return parts.join('\n') + '\n';
  }
}

function fmt(v) {
  if (!Number.isFinite(v)) return '0.0';
  return (Math.round(v * 10000) / 10000).toFixed(4);
}

/* =========================================================================
 * 由 model 產生 DXF
 * ========================================================================= */

/**
 * @param {object} model  build.js 產出的模型
 * @param {object} opt    { coordMode:'local'|'twd97', contours:boolean, terrain:boolean }
 */
export function modelToDxf(model, opt = {}) {
  const w = new DxfWriter();
  const coordMode = opt.coordMode === 'twd97' ? 'twd97' : 'local';

  // 坐標轉換：本地原點或 TWD97 絕對坐標
  let shiftX = 0, shiftY = 0, zShift = 0, twd = null;
  if (coordMode === 'twd97') {
    twd = wgs84ToTwd97(model.proj.lon0, model.proj.lat0);
    if (twd) { shiftX = twd.E; shiftY = twd.N; }
    zShift = model.terrain?.datum || 0;        // TWD97 模式下使用絕對高程
  }
  const T = p => ({ x: p.x + shiftX, y: p.y + shiftY, z: (p.z || 0) + zShift });
  const Tz = (p, z) => ({ x: p.x + shiftX, y: p.y + shiftY, z: z + zShift });
  const flat = pts => pts.map(p => ({ x: p.x + shiftX, y: p.y + shiftY }));

  /* --- 擷取範圍外框 --- */
  const hw = model.sizeW / 2, hh = model.sizeH / 2;
  w.lwpolyline('SITE_BBOX', flat([
    { x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh },
  ]), zShift, true);

  /* --- 基地範圍 --- */
  if (model.siteBoundary) {
    w.lwpolyline('SITE_BOUNDARY', flat(model.siteBoundary.ring), model.siteBoundary.z + zShift, true);
  }

  /* --- 匯入圖資：分區、山坡地範圍、等高線 --- */
  for (const kind of ['zoning', 'slopeland', 'contour']) {
    const v = model.vectors && model.vectors[kind];
    if (!v || !v.lines) continue;
    const lay = (v.spec && v.spec.dxfLayer) || kind.toUpperCase();
    const tlay = (v.spec && v.spec.textLayer) || (lay + '_TEXT');
    for (const f of v.lines) {
      // 等高線保留原高程，其他圖資壓在基準面
      const z = (f.pts[0] && f.pts[0].z != null) ? f.pts[0].z : zShift;
      w.lwpolyline(lay, flat(f.pts), z, !!f.closed);
    }
    for (const t of (v.labels || [])) {
      w.text(tlay, t.x + shiftX, t.y + shiftY, zShift, t.text, t.height || 2);
    }
  }

  /* --- 匯入地籍 --- */
  if (model.cadastral) {
    for (const f of (model.cadastral.lines || [])) {
      w.lwpolyline('CADASTRAL', flat(f.pts), zShift, !!f.closed);
    }
    for (const t of (model.cadastral.labels || [])) {
      w.text('CADASTRAL_TEXT', t.x + shiftX, t.y + shiftY, zShift, t.text, t.height || 2);
    }
  }

  /* --- 建築物 --- */
  const putBuilding = (b, layerBase) => {
    w.lwpolyline(layerBase, flat(b.outer), b.base + zShift, true);
    for (const r of (b.inners || [])) w.lwpolyline(layerBase, flat(r), b.base + zShift, true);
    w.lwpolyline('BUILDINGS_3D', flat(b.outer), b.top + zShift, true);
    for (const r of (b.inners || [])) w.lwpolyline('BUILDINGS_3D', flat(r), b.top + zShift, true);
  };
  for (const b of model.buildings) putBuilding(b, 'BUILDINGS');
  for (const b of model.customBuildings) putBuilding(b, 'BUILDINGS_CUSTOM');

  /* --- 道路 --- */
  for (const r of model.roads) {
    const L = r.layerName;
    w.polyline3d(L, r.left.map(T));
    w.polyline3d(L, r.right.map(T));
    w.polyline3d('ROADS_CENTER', r.center.map(T));
  }

  /* --- 軌道 --- */
  for (const r of model.railways) {
    const L = r.bridge ? 'RAILWAYS_BRIDGE' : 'RAILWAYS_CENTER';
    w.polyline3d(L, r.center.map(T));
    w.polyline3d(L, r.left.map(T));
    w.polyline3d(L, r.right.map(T));
  }

  /* --- 水域 --- */
  for (const f of model.waters) {
    if (f.isLine) w.polyline3d('WATER', f.line.map(T));
    else { w.lwpolyline('WATER', flat(f.outer), f.z + zShift, true); (f.inners || []).forEach(r => w.lwpolyline('WATER', flat(r), f.z + zShift, true)); }
  }

  /* --- 土地利用 --- */
  for (const f of model.landuse) {
    if (f.isLine) w.polyline3d('LANDUSE', f.line.map(T));
    else w.lwpolyline('LANDUSE', flat(f.outer), f.z + zShift, true);
  }

  /* --- 設施 --- */
  for (const f of model.amenities) {
    if (f.isPoint) {
      w.point('AMENITY', f.point.x + shiftX, f.point.y + shiftY, f.point.z + zShift);
      if (f.name) w.text('AMENITY', f.point.x + shiftX + 1.5, f.point.y + shiftY, f.point.z + zShift, f.name, 2);
    } else if (f.outer) {
      w.lwpolyline('AMENITY', flat(f.outer), f.z + zShift, true);
    }
  }

  /* --- 樹木 --- */
  for (const t of model.trees) {
    w.point('TREES', t.x + shiftX, t.y + shiftY, t.z + zShift);
    w.circle('TREES', t.x + shiftX, t.y + shiftY, t.z + zShift + t.height * 0.6, Math.max(1, t.radius));
  }

  /* --- 地形 3DFACE --- */
  if (opt.terrain !== false && model.terrainGrid) {
    const g = model.terrainGrid, n = g.n, datum = g.datum;
    const Zg = (i, j) => g.z[j * (n + 1) + i] - (coordMode === 'twd97' ? 0 : datum);
    const Xg = i => g.originX + i * g.stepX + shiftX;
    const Yg = j => g.originY + j * g.stepY + shiftY;
    const stride = n > 128 ? 2 : 1;     // 格數過多時降階，避免 DXF 過大
    for (let j = 0; j < n; j += stride) {
      for (let i = 0; i < n; i += stride) {
        const i2 = Math.min(i + stride, n), j2 = Math.min(j + stride, n);
        w.face3d('TERRAIN',
          { x: Xg(i), y: Yg(j), z: Zg(i, j) },
          { x: Xg(i2), y: Yg(j), z: Zg(i2, j) },
          { x: Xg(i2), y: Yg(j2), z: Zg(i2, j2) },
          { x: Xg(i), y: Yg(j2), z: Zg(i, j2) });
      }
    }
  }

  /* --- 等高線 --- */
  if (opt.contours !== false) {
    for (const c of model.contours) {
      const layer = c.index ? 'CONTOUR_INDEX' : 'CONTOUR';
      // contours() 回傳絕對高程；本地模式需扣除基地中心高程
      const elev = coordMode === 'twd97' ? c.elev : c.elev - (model.terrainGrid?.datum || 0);
      for (const line of c.lines) w.lwpolyline(layer, flat(line), elev, false);
      if (c.index && c.lines.length) {
        const p = c.lines[0][Math.floor(c.lines[0].length / 2)];
        w.text('CONTOUR_INDEX', p.x + shiftX, p.y + shiftY, elev, c.elev.toFixed(0), 2.5);
      }
    }
  }

  return { text: w.toString(), coordMode, twd97Origin: twd };
}

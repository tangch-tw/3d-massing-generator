/* =========================================================================
 * importers.js  外部檔案匯入
 *   地籍向量：DXF（ASCII）、GeoJSON
 *   實測高程：內政部 DTM（ESRI ASCII Grid .asc/.grd）、點雲（.csv/.xyz）
 *   坐標系統自動辨識：TWD97 TM2（121/119 分帶）或 WGS84 經緯度
 * ========================================================================= */

import { twd97ToWgs84 } from './util.js';

/* ---------- 坐標系統辨識 ----------------------------------------------- */

/**
 * 由樣本坐標判斷系統。
 * @returns {'wgs84'|'twd97_121'|'twd97_119'|'unknown'}
 */
export function detectCRS(samples) {
  if (!samples.length) return 'unknown';
  let lonlat = 0, tm2 = 0;
  for (const [x, y] of samples) {
    if (Math.abs(x) <= 180 && Math.abs(y) <= 90) lonlat++;
    else if (x > 50000 && x < 450000 && y > 2000000 && y < 2950000) tm2++;
  }
  if (tm2 >= lonlat && tm2 > 0) {
    // 以 E 值判斷分帶：澎湖金馬（119 分帶）E 值通常仍在同範圍，改以緯度推估
    const avgY = samples.reduce((a, s) => a + s[1], 0) / samples.length;
    const avgX = samples.reduce((a, s) => a + s[0], 0) / samples.length;
    const t121 = twd97ToWgs84(avgX, avgY, 121);
    if (t121 && t121.lon >= 119.9 && t121.lon <= 122.2) return 'twd97_121';
    return 'twd97_119';
  }
  if (lonlat > 0) return 'wgs84';
  return 'unknown';
}

/** 建立「輸入坐標 → 基地本地平面坐標」的轉換函式 */
export function makeCoordMapper(crs, proj) {
  if (crs === 'wgs84') return (x, y) => proj.toXY(x, y);
  if (crs === 'twd97_121' || crs === 'twd97_119') {
    const zone = crs === 'twd97_119' ? 119 : 121;
    return (x, y) => {
      const ll = twd97ToWgs84(x, y, zone);
      return ll ? proj.toXY(ll.lon, ll.lat) : { x: 0, y: 0 };
    };
  }
  return (x, y) => ({ x, y });   // 未知時視為已是公尺平面坐標
}

/* ---------- DXF 讀取 --------------------------------------------------- */

function readPairs(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push([code, lines[i + 1]]);
  }
  return pairs;
}

/**
 * 解析 ASCII DXF，取出 LWPOLYLINE / POLYLINE / LINE / POINT / TEXT。
 * @returns {{entities:Array, samples:Array}}
 */
export function parseDxf(text) {
  const pairs = readPairs(text);
  const entities = [];
  let inEntities = false, cur = null, vertexMode = false, pendingVertex = null;

  const flush = () => {
    if (cur && ((cur.pts && cur.pts.length) || cur.text != null)) entities.push(cur);
    cur = null;
  };

  for (let i = 0; i < pairs.length; i++) {
    const [code, raw] = pairs[i];
    const val = raw.trim();

    if (code === 0) {
      if (val === 'SECTION') { const nx = pairs[i + 1]; continue; }
      if (val === 'ENDSEC') { flush(); inEntities = false; vertexMode = false; continue; }
      if (!inEntities && ['LWPOLYLINE', 'POLYLINE', 'LINE', 'POINT', 'TEXT', 'MTEXT', 'CIRCLE', 'ARC'].includes(val)) inEntities = true;

      if (val === 'VERTEX') {
        if (pendingVertex && cur) cur.pts.push(pendingVertex);
        pendingVertex = { x: 0, y: 0 };
        continue;
      }
      if (val === 'SEQEND') {
        if (pendingVertex && cur) cur.pts.push(pendingVertex);
        pendingVertex = null; vertexMode = false; flush(); continue;
      }
      // 新實體
      if (pendingVertex && cur) { cur.pts.push(pendingVertex); pendingVertex = null; }
      flush();
      if (['LWPOLYLINE', 'POLYLINE', 'LINE', 'POINT', 'TEXT', 'MTEXT'].includes(val)) {
        cur = { type: val, layer: '0', pts: [], closed: false, text: null, height: 2 };
        vertexMode = (val === 'POLYLINE');
        inEntities = true;
      } else {
        cur = null;
      }
      continue;
    }
    if (!cur) continue;

    switch (code) {
      case 8: cur.layer = val; break;
      case 70: if (cur.type === 'LWPOLYLINE') cur.closed = (parseInt(val, 10) & 1) === 1;
               else if (cur.type === 'POLYLINE') cur.closed = (parseInt(val, 10) & 1) === 1;
               break;
      case 10:
        if (vertexMode && pendingVertex) pendingVertex.x = parseFloat(val);
        else cur.pts.push({ x: parseFloat(val), y: 0 });
        break;
      case 20:
        if (vertexMode && pendingVertex) pendingVertex.y = parseFloat(val);
        else if (cur.pts.length) cur.pts[cur.pts.length - 1].y = parseFloat(val);
        break;
      case 30:
        if (vertexMode && pendingVertex) pendingVertex.z = parseFloat(val);
        else if (cur.pts.length) cur.pts[cur.pts.length - 1].z = parseFloat(val);
        break;
      case 11: if (cur.type === 'LINE') cur.pts.push({ x: parseFloat(val), y: 0 }); break;
      case 21: if (cur.type === 'LINE' && cur.pts.length > 1) cur.pts[1].y = parseFloat(val); break;
      case 40: if (cur.type === 'TEXT' || cur.type === 'MTEXT') cur.height = parseFloat(val) || 2; break;
      case 1: if (cur.type === 'TEXT' || cur.type === 'MTEXT') cur.text = val.replace(/\\[A-Za-z][^;]*;/g, ''); break;
    }
  }
  if (pendingVertex && cur) cur.pts.push(pendingVertex);
  flush();

  const samples = [];
  for (const e of entities) for (const p of e.pts) if (samples.length < 200) samples.push([p.x, p.y]);
  return { entities, samples };
}

/** GeoJSON 解析 */
export function parseGeoJson(text) {
  const j = JSON.parse(text);
  const entities = [], samples = [];
  const feats = j.type === 'FeatureCollection' ? j.features : (j.type === 'Feature' ? [j] : []);
  const addRing = (coords, closed, props) => {
    const pts = coords.map(c => ({ x: c[0], y: c[1] }));
    if (pts.length < 2) return;
    entities.push({ type: 'LWPOLYLINE', layer: 'CADASTRAL', pts, closed, text: null });
    for (const p of pts) if (samples.length < 200) samples.push([p.x, p.y]);
  };
  const walk = (geom, props) => {
    if (!geom) return;
    switch (geom.type) {
      case 'Polygon': geom.coordinates.forEach(r => addRing(r, true, props)); break;
      case 'MultiPolygon': geom.coordinates.forEach(poly => poly.forEach(r => addRing(r, true, props))); break;
      case 'LineString': addRing(geom.coordinates, false, props); break;
      case 'MultiLineString': geom.coordinates.forEach(l => addRing(l, false, props)); break;
      case 'Point': {
        const label = props?.地號 || props?.LANDNO || props?.name || props?.NAME;
        if (label) entities.push({ type: 'TEXT', layer: 'CADASTRAL_TEXT', pts: [{ x: geom.coordinates[0], y: geom.coordinates[1] }], text: String(label), height: 2 });
        if (samples.length < 200) samples.push([geom.coordinates[0], geom.coordinates[1]]);
        break;
      }
      case 'GeometryCollection': geom.geometries.forEach(g => walk(g, props)); break;
    }
  };
  for (const f of feats) {
    walk(f.geometry, f.properties);
    // 地號標註：以多邊形重心放置
    const label = f.properties?.地號 || f.properties?.LANDNO || f.properties?.landno;
    if (label && f.geometry?.type === 'Polygon') {
      const r = f.geometry.coordinates[0];
      const cx = r.reduce((a, c) => a + c[0], 0) / r.length;
      const cy = r.reduce((a, c) => a + c[1], 0) / r.length;
      entities.push({ type: 'TEXT', layer: 'CADASTRAL_TEXT', pts: [{ x: cx, y: cy }], text: String(label), height: 2 });
    }
  }
  return { entities, samples };
}

/**
 * 將解析結果轉為模型使用的地籍資料。
 * @returns {{lines:Array<{pts,closed}>, labels:Array<{x,y,text,height}>, crs:string, count:number}}
 */
export function toCadastral(parsed, proj) {
  const crs = detectCRS(parsed.samples);
  const map = makeCoordMapper(crs, proj);
  const lines = [], labels = [];
  for (const e of parsed.entities) {
    if (e.text != null && e.pts.length) {
      const p = map(e.pts[0].x, e.pts[0].y);
      labels.push({ x: p.x, y: p.y, text: e.text, height: e.height || 2 });
    } else if (e.pts.length >= 2) {
      lines.push({ pts: e.pts.map(p => map(p.x, p.y)), closed: !!e.closed, layer: e.layer });
    }
  }
  return { lines, labels, crs, count: lines.length + labels.length };
}

/* ---------- 高程匯入 --------------------------------------------------- */

/** ESRI ASCII Grid（內政部 DTM .asc / .grd） */
export function parseAsciiGrid(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const head = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const m = lines[i].trim().match(/^([A-Za-z_]+)\s+(-?[\d.eE+]+)/);
    if (!m) break;
    head[m[1].toLowerCase()] = parseFloat(m[2]);
  }
  const { ncols, nrows, cellsize } = head;
  const xll = head.xllcorner ?? head.xllcenter ?? 0;
  const yll = head.yllcorner ?? head.yllcenter ?? 0;
  const nodata = head.nodata_value ?? -9999;
  if (!ncols || !nrows || !cellsize) throw new Error('ASCII Grid 標頭不完整（需要 ncols / nrows / cellsize）');

  const vals = lines.slice(i).join(' ').trim().split(/\s+/).map(Number);
  const pts = [];
  // 取樣：格點過多時降階，避免瀏覽器負擔過重
  const stride = Math.max(1, Math.ceil(Math.sqrt(ncols * nrows / 40000)));
  for (let r = 0; r < nrows; r += stride) {
    for (let c = 0; c < ncols; c += stride) {
      const v = vals[r * ncols + c];
      if (v == null || v === nodata || !Number.isFinite(v)) continue;
      pts.push({ X: xll + c * cellsize, Y: yll + (nrows - 1 - r) * cellsize, z: v });
    }
  }
  return { pts, head, stride };
}

/** 點雲 CSV / XYZ，支援逗號、分號、空白分隔，首列可為標題 */
export function parsePointCloud(text) {
  const rows = text.split(/\r\n|\r|\n/).filter(l => l.trim());
  const pts = [];
  let start = 0;
  if (rows.length && /[A-Za-z\u4e00-\u9fff]/.test(rows[0]) && !/^-?[\d.]/.test(rows[0].trim())) start = 1;
  for (let i = start; i < rows.length; i++) {
    const f = rows[i].split(/[,;\t\s]+/).filter(s => s !== '').map(Number);
    if (f.length < 3 || f.some(v => !Number.isFinite(v))) continue;
    pts.push({ X: f[0], Y: f[1], z: f[2] });
  }
  return { pts };
}

/** 將匯入的高程點轉為基地本地平面坐標 */
export function elevationToLocal(parsed, proj) {
  const samples = parsed.pts.slice(0, 200).map(p => [p.X, p.Y]);
  const crs = detectCRS(samples);
  const map = makeCoordMapper(crs, proj);
  const out = parsed.pts.map(p => { const q = map(p.X, p.Y); return { x: q.x, y: q.y, z: p.z }; });
  return { points: out, crs };
}

/* ---------- 檔案讀取 --------------------------------------------------- */

export function readFileText(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('檔案讀取失敗'));
    // 地政單位匯出的 DXF 常為 Big5 編碼
    const ext = file.name.toLowerCase().split('.').pop();
    if (ext === 'dxf') r.readAsText(file, 'big5');
    else r.readAsText(file, 'utf-8');
  });
}

export async function readDxfSmart(file) {
  // 先以 Big5 讀取，若出現大量替換字元再改用 UTF-8
  const big5 = await readFileText(file);
  const bad = (big5.match(/\uFFFD/g) || []).length;
  if (bad < 20) return big5;
  return await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error('檔案讀取失敗'));
    r.readAsText(file, 'utf-8');
  });
}

/* =========================================================================
 * lod1.js  內政部國土測繪中心 三維建物模型（LOD1）匯入
 *
 *   來源：多維度國家空間資訊服務平臺 https://3dmaps.nlsc.gov.tw
 *   格式：KMZ（ZIP 封裝）
 *         ├─ doc.kml          各建物模型之位置、朝向、屬性
 *         ├─ models/*.dae     COLLADA 幾何（側面環繞建物 + 頂面）
 *         └─ tex/*.jpg        材質貼圖（本模組不讀取）
 *
 *   取用方式：以 KML 之 Model/Location 取得每棟建物的經緯度與高程，
 *             再解析對應 DAE 取出頂面輪廓與模型高度，
 *             轉為與 data.js fetchOSM() 相同的建物資料結構，
 *             即可沿用既有的建模、匯出與圖層流程。
 *
 *   不依賴任何外部程式庫：ZIP 解壓以瀏覽器內建
 *   DecompressionStream('deflate-raw') 完成。
 * ========================================================================= */

/* ---------- ZIP 解壓 ---------------------------------------------------- */

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;

/**
 * 讀取 ZIP 中央目錄。
 * @param {DataView} dv
 * @returns {Array<{name:string, method:number, csize:number, usize:number, offset:number}>}
 */
function zipDirectory(dv) {
  const len = dv.byteLength;
  // 由尾端向前尋找 EOCD（含註解時最多回退 65557 位元組）
  let eocd = -1;
  const back = Math.min(len, 65557);
  for (let i = len - 22; i >= len - back; i--) {
    if (i < 0) break;
    if (dv.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 KMZ（ZIP）檔案');

  let count = dv.getUint16(eocd + 10, true);
  let cdOffset = dv.getUint32(eocd + 16, true);

  // ZIP64：欄位填滿 0xFFFF / 0xFFFFFFFF 時改讀 ZIP64 EOCD
  if (count === 0xFFFF || cdOffset === 0xFFFFFFFF) {
    for (let i = eocd - 20; i >= 0; i--) {
      if (dv.getUint32(i, true) === SIG_EOCD64) {
        count = Number(dv.getBigUint64(i + 32, true));
        cdOffset = Number(dv.getBigUint64(i + 48, true));
        break;
      }
    }
  }

  const dec = new TextDecoder('utf-8');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count && p + 46 <= len; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const cmtLen = dv.getUint16(p + 32, true);
    let offset = dv.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(dv.buffer, dv.byteOffset + p + 46, nameLen));

    // ZIP64 延伸欄位
    if (usize === 0xFFFFFFFF || csize === 0xFFFFFFFF || offset === 0xFFFFFFFF) {
      let q = p + 46 + nameLen;
      const end = q + extraLen;
      while (q + 4 <= end) {
        const id = dv.getUint16(q, true), sz = dv.getUint16(q + 2, true);
        if (id === 0x0001) {
          let r = q + 4;
          if (usize === 0xFFFFFFFF) { usize = Number(dv.getBigUint64(r, true)); r += 8; }
          if (csize === 0xFFFFFFFF) { csize = Number(dv.getBigUint64(r, true)); r += 8; }
          if (offset === 0xFFFFFFFF) { offset = Number(dv.getBigUint64(r, true)); r += 8; }
          break;
        }
        q += 4 + sz;
      }
    }
    entries.push({ name, method, csize, usize, offset });
    p += 46 + nameLen + extraLen + cmtLen;
  }
  return entries;
}

/** 取出單一 ZIP 項目的原始位元組 */
async function zipRead(buf, dv, entry) {
  const p = entry.offset;
  if (dv.getUint32(p, true) !== 0x04034b50) throw new Error('ZIP 區域標頭損毀：' + entry.name);
  const nameLen = dv.getUint16(p + 26, true);
  const extraLen = dv.getUint16(p + 28, true);
  const start = p + 30 + nameLen + extraLen;
  const raw = new Uint8Array(buf, start, entry.csize);
  if (entry.method === 0) return raw;
  if (entry.method !== 8) throw new Error('不支援的壓縮方式（method ' + entry.method + '）：' + entry.name);
  if (typeof DecompressionStream !== 'function') {
    throw new Error('此瀏覽器不支援 DecompressionStream，無法解壓 KMZ。請改用 Chrome、Edge 或 Safari 16.4 以上版本。');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([raw]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 開啟 KMZ，回傳項目索引與讀取函式 */
async function openKmz(file) {
  const buf = await file.arrayBuffer();
  const dv = new DataView(buf);
  const entries = zipDirectory(dv);
  const byName = new Map();
  for (const e of entries) byName.set(e.name.replace(/\\/g, '/').toLowerCase(), e);
  return {
    entries,
    has: n => byName.has(n.toLowerCase()),
    text: async n => {
      const e = byName.get(n.toLowerCase());
      if (!e) return null;
      return new TextDecoder('utf-8').decode(await zipRead(buf, dv, e));
    },
    /** 以結尾比對尋找項目（KML href 常帶相對路徑） */
    find: n => {
      const t = n.replace(/\\/g, '/').toLowerCase().replace(/^\.\//, '');
      if (byName.has(t)) return byName.get(t);
      for (const [k, v] of byName) if (k.endsWith('/' + t) || k === t) return v;
      const base = t.split('/').pop();
      for (const [k, v] of byName) if (k.split('/').pop() === base) return v;
      return null;
    },
    readEntry: e => zipRead(buf, dv, e),
  };
}

/* ---------- KML 解析 ---------------------------------------------------- */

const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
const els = (el, tag) => el ? Array.from(el.getElementsByTagName(tag)) : [];
const txt = (el, tag) => {
  if (!el) return null;
  const n = el.getElementsByTagName(tag)[0] || el.getElementsByTagNameNS('*', tag)[0];
  return n ? n.textContent.trim() : null;
};

/** 讀取 ExtendedData 之 SimpleData / Data 欄位 */
function readExtended(pm) {
  const out = {};
  const ed = els(pm, 'ExtendedData')[0];
  if (!ed) return out;
  for (const sd of els(ed, 'SimpleData')) {
    const k = sd.getAttribute('name'); if (k) out[k] = sd.textContent.trim();
  }
  for (const d of els(ed, 'Data')) {
    const k = d.getAttribute('name'); if (k) out[k] = (txt(d, 'value') ?? '').trim();
  }
  return out;
}

/**
 * 解析 doc.kml，取出每個 Placemark。
 * 兩種型態都支援：
 *   Model   近似化建物模型（LOD1 主要型態，幾何在 DAE 內）
 *   Polygon 灰階建物模型（幾何直接寫在 KML）
 */
function parseKml(kmlText) {
  const doc = new DOMParser().parseFromString(kmlText, 'application/xml');
  if (els(doc, 'parsererror').length) throw new Error('doc.kml 解析失敗');
  const out = [];
  for (const pm of els(doc, 'Placemark')) {
    const attrs = readExtended(pm);
    const name = txt(pm, 'name') || attrs.BUILDNAME || attrs.BUILD_ID || '';

    const model = els(pm, 'Model')[0];
    if (model) {
      const loc = els(model, 'Location')[0];
      const lon = num(txt(loc, 'longitude')), lat = num(txt(loc, 'latitude'));
      if (lon == null || lat == null) continue;
      const ori = els(model, 'Orientation')[0];
      const sc = els(model, 'Scale')[0];
      const link = els(model, 'Link')[0] || els(model, 'link')[0];
      out.push({
        kind: 'model', name, attrs,
        lon, lat, alt: num(txt(loc, 'altitude')) ?? 0,
        heading: num(txt(ori, 'heading')) ?? 0,
        scale: { x: num(txt(sc, 'x')) ?? 1, y: num(txt(sc, 'y')) ?? 1, z: num(txt(sc, 'z')) ?? 1 },
        href: txt(link, 'href'),
      });
      continue;
    }

    const poly = els(pm, 'Polygon')[0];
    if (poly) {
      const ring = parseKmlCoords(txt(els(poly, 'outerBoundaryIs')[0] || poly, 'coordinates'));
      if (ring.length >= 3) out.push({ kind: 'polygon', name, attrs, ring });
    }
  }
  return out;
}

function parseKmlCoords(s) {
  if (!s) return [];
  return s.trim().split(/\s+/).map(t => {
    const a = t.split(',').map(Number);
    return { lon: a[0], lat: a[1], z: Number.isFinite(a[2]) ? a[2] : 0 };
  }).filter(p => Number.isFinite(p.lon) && Number.isFinite(p.lat));
}

/* ---------- COLLADA（DAE）解析 ------------------------------------------ */

/**
 * 取出 DAE 的頂點與面。LOD1 模型僅含側面與頂面，頂點數不多。
 * @returns {{verts:Float64Array, faces:Array<Array<number>>, up:'Y'|'Z', unit:number}}
 */
function parseDae(daeText) {
  const doc = new DOMParser().parseFromString(daeText, 'application/xml');
  if (els(doc, 'parsererror').length) throw new Error('DAE 解析失敗');

  const up = (txt(doc.documentElement, 'up_axis') || 'Y_UP').startsWith('Z') ? 'Z' : 'Y';
  const unitEl = els(doc, 'unit')[0];
  const unit = unitEl ? (num(unitEl.getAttribute('meter')) ?? 1) : 1;

  // 蒐集所有 source 的 float_array
  const sources = new Map();
  for (const s of els(doc, 'source')) {
    const fa = els(s, 'float_array')[0];
    if (!fa) continue;
    const arr = fa.textContent.trim().split(/\s+/).map(Number);
    sources.set('#' + s.getAttribute('id'), arr);
  }
  // vertices 節點轉指到 POSITION source
  const vmap = new Map();
  for (const v of els(doc, 'vertices')) {
    for (const inp of els(v, 'input')) {
      if (inp.getAttribute('semantic') === 'POSITION') vmap.set('#' + v.getAttribute('id'), inp.getAttribute('source'));
    }
  }

  const faces = [];
  let positions = null;

  const resolvePos = (prims) => {
    for (const inp of els(prims, 'input')) {
      if (inp.getAttribute('semantic') !== 'VERTEX' && inp.getAttribute('semantic') !== 'POSITION') continue;
      let src = inp.getAttribute('source');
      if (vmap.has(src)) src = vmap.get(src);
      if (sources.has(src)) return { arr: sources.get(src), off: parseInt(inp.getAttribute('offset') || '0', 10) };
    }
    return null;
  };
  const strideOf = (prims) => {
    let max = 0;
    for (const inp of els(prims, 'input')) {
      max = Math.max(max, parseInt(inp.getAttribute('offset') || '0', 10));
    }
    return max + 1;
  };

  for (const mesh of els(doc, 'mesh')) {
    for (const prims of [...els(mesh, 'triangles'), ...els(mesh, 'polylist'), ...els(mesh, 'polygons')]) {
      const pos = resolvePos(prims);
      if (!pos) continue;
      if (!positions) positions = pos.arr;
      else if (positions !== pos.arr) continue;   // 多組 source 時僅取第一組
      const stride = strideOf(prims);

      const pNodes = els(prims, 'p');
      if (prims.tagName === 'polygons') {
        for (const pn of pNodes) {
          const idx = pn.textContent.trim().split(/\s+/).map(Number);
          const f = [];
          for (let i = pos.off; i < idx.length; i += stride) f.push(idx[i]);
          if (f.length >= 3) faces.push(f);
        }
        continue;
      }
      if (!pNodes.length) continue;
      const idx = pNodes[0].textContent.trim().split(/\s+/).map(Number);

      if (prims.tagName === 'polylist') {
        const vc = (txt(prims, 'vcount') || '').trim().split(/\s+/).map(Number).filter(Number.isFinite);
        let k = 0;
        for (const n of vc) {
          const f = [];
          for (let j = 0; j < n; j++) f.push(idx[(k + j) * stride + pos.off]);
          k += n;
          if (f.length >= 3) faces.push(f);
        }
      } else {
        const n = idx.length / stride;
        for (let t = 0; t + 2 < n; t += 3) {
          faces.push([idx[t * stride + pos.off], idx[(t + 1) * stride + pos.off], idx[(t + 2) * stride + pos.off]]);
        }
      }
    }
    if (positions) break;   // 一棟建物僅取第一個 mesh
  }

  if (!positions) throw new Error('DAE 內找不到幾何');
  return { verts: positions, faces, up, unit };
}

/**
 * 由 DAE 幾何取出「頂面輪廓」與「模型高度」。
 * 作法：取最高處之面，抽出其邊界邊（僅出現一次者），再串成封閉環。
 * @returns {{ring:Array<{x:number,y:number}>, height:number, base:number}|null}
 */
function topOutline(dae) {
  const { verts, faces, up, unit } = dae;
  const n = verts.length / 3;
  if (!n) return null;

  // 依 up_axis 取出（東向、北向、垂直）三個分量
  const comp = i => {
    const x = verts[i * 3] * unit, y = verts[i * 3 + 1] * unit, z = verts[i * 3 + 2] * unit;
    return up === 'Z' ? { e: x, nn: y, u: z } : { e: x, nn: -z, u: y };
  };

  let minU = Infinity, maxU = -Infinity;
  for (let i = 0; i < n; i++) { const c = comp(i); if (c.u < minU) minU = c.u; if (c.u > maxU) maxU = c.u; }
  const height = maxU - minU;
  if (!Number.isFinite(height) || height <= 0) return null;

  const eps = Math.max(0.05, height * 0.01);
  const atTop = i => comp(i).u >= maxU - eps;

  // 蒐集完全位於頂部的面，取其邊界邊
  const edge = new Map();
  const key = (a, b) => a < b ? a + ':' + b : b + ':' + a;
  let topFaces = 0;
  for (const f of faces) {
    if (!f.every(atTop)) continue;
    topFaces++;
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      if (a === b) continue;
      const k = key(a, b);
      const cur = edge.get(k);
      if (cur) cur.count++; else edge.set(k, { a, b, count: 1 });
    }
  }

  let ring = [];
  if (topFaces) {
    // 邊界邊：僅被一個面使用
    const adj = new Map();
    for (const e of edge.values()) {
      if (e.count !== 1) continue;
      if (!adj.has(e.a)) adj.set(e.a, []);
      if (!adj.has(e.b)) adj.set(e.b, []);
      adj.get(e.a).push(e.b);
      adj.get(e.b).push(e.a);
    }
    if (adj.size >= 3) {
      const start = adj.keys().next().value;
      const seen = new Set([start]);
      let cur = start;
      ring.push(cur);
      for (let guard = 0; guard < adj.size + 2; guard++) {
        const nxt = (adj.get(cur) || []).find(v => !seen.has(v));
        if (nxt == null) break;
        seen.add(nxt); ring.push(nxt); cur = nxt;
      }
    }
  }

  // 退而求其次：頂部頂點以重心角度排序（適用單純凸形頂面）
  if (ring.length < 3) {
    const tops = [];
    for (let i = 0; i < n; i++) if (atTop(i)) tops.push(i);
    if (tops.length < 3) return null;
    const cs = tops.map(comp);
    const cx = cs.reduce((a, c) => a + c.e, 0) / cs.length;
    const cy = cs.reduce((a, c) => a + c.nn, 0) / cs.length;
    ring = tops
      .map((i, k) => ({ i, ang: Math.atan2(cs[k].nn - cy, cs[k].e - cx) }))
      .sort((p, q) => p.ang - q.ang)
      .map(p => p.i);
  }

  // 去除重複座標點
  const pts = [];
  for (const i of ring) {
    const c = comp(i);
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - c.e) < 1e-6 && Math.abs(last.y - c.nn) < 1e-6) continue;
    pts.push({ x: c.e, y: c.nn });
  }
  if (pts.length >= 3) {
    const f = pts[0], l = pts[pts.length - 1];
    if (Math.abs(f.x - l.x) < 1e-6 && Math.abs(f.y - l.y) < 1e-6) pts.pop();
  }
  if (pts.length < 3) return null;
  return { ring: pts, height, base: minU };
}

/* ---------- 坐標換算 ---------------------------------------------------- */

const R_LAT = 111320;   // 每度緯度公尺數（球面近似，足供建物定位）

/** 以模型原點之經緯度，將 DAE 本地公尺坐標換回經緯度 */
function localToLonLat(ring, lon0, lat0, headingDeg) {
  const cos = Math.cos(lat0 * Math.PI / 180) || 1e-9;
  const th = (headingDeg || 0) * Math.PI / 180;   // KML heading：順時針為正
  const ct = Math.cos(th), st = Math.sin(th);
  return ring.map(p => {
    const e = p.x * ct + p.y * st;
    const nn = -p.x * st + p.y * ct;
    return { lon: lon0 + e / (R_LAT * cos), lat: lat0 + nn / R_LAT };
  });
}

/* ---------- 主流程 ------------------------------------------------------ */

/**
 * 匯入 LOD1 KMZ / KML，輸出與 data.js fetchOSM() 相同結構之建物陣列。
 *
 * @param {File} file               使用者選取的 .kmz 或 .kml
 * @param {object} [opt]
 * @param {{w:number,s:number,e:number,n:number}} [opt.bbox]  僅取範圍內建物（經緯度）
 * @param {number} [opt.max=4000]   建物數量上限，避免瀏覽器負擔過重
 * @param {number} [opt.levelHeight=3.2]  由高度回推樓層數所用之層高
 * @param {(done:number,total:number)=>void} [opt.onProgress]
 * @returns {Promise<{buildings:Array, stat:object}>}
 */
export async function importLod1(file, opt = {}) {
  const max = opt.max ?? 4000;
  const lh = opt.levelHeight ?? 3.2;
  const bbox = opt.bbox || null;
  const ext = (file.name.split('.').pop() || '').toLowerCase();

  let placemarks, kmz = null;
  if (ext === 'kml') {
    placemarks = parseKml(await file.text());
  } else {
    kmz = await openKmz(file);
    let kmlName = kmz.entries.find(e => /(^|\/)doc\.kml$/i.test(e.name))?.name
      || kmz.entries.find(e => /\.kml$/i.test(e.name))?.name;
    if (!kmlName) throw new Error('KMZ 內找不到 KML 檔');
    placemarks = parseKml(await kmz.text(kmlName));
  }
  if (!placemarks.length) throw new Error('檔案內沒有建物（找不到 Placemark）');

  const inBox = (lon, lat) => !bbox || (lon >= bbox.w && lon <= bbox.e && lat >= bbox.s && lat <= bbox.n);

  // 先依位置篩選，再解析幾何，避免整county檔案全解
  const picked = placemarks.filter(p => p.kind === 'polygon'
    ? p.ring.some(q => inBox(q.lon, q.lat))
    : inBox(p.lon, p.lat));

  const stat = {
    total: placemarks.length, inBox: picked.length,
    used: 0, skipped: 0, noGeom: 0, truncated: false,
    minH: Infinity, maxH: -Infinity,
  };
  if (picked.length > max) { picked.length = max; stat.truncated = true; }

  const buildings = [];
  const daeCache = new Map();

  for (let i = 0; i < picked.length; i++) {
    const p = picked[i];
    try {
      if (p.kind === 'polygon') {
        const h = Math.max(...p.ring.map(q => q.z)) || 0;
        if (h <= 0) { stat.noGeom++; continue; }
        const ring = p.ring.map(q => ({ lon: q.lon, lat: q.lat }));
        // KML LinearRing 首尾同點，去除重複的收尾點
        while (ring.length > 3 && Math.abs(ring[0].lon - ring[ring.length - 1].lon) < 1e-9
               && Math.abs(ring[0].lat - ring[ring.length - 1].lat) < 1e-9) ring.pop();
        if (ring.length < 3) { stat.noGeom++; continue; }
        buildings.push(makeBuilding(p, ring, h, lh, i));
      } else {
        if (!p.href) { stat.noGeom++; continue; }
        let dae = daeCache.get(p.href);
        if (dae === undefined) {
          const e = kmz ? kmz.find(p.href) : null;
          if (!e) { daeCache.set(p.href, null); stat.noGeom++; continue; }
          const bytes = await kmz.readEntry(e);
          dae = parseDae(new TextDecoder('utf-8').decode(bytes));
          daeCache.set(p.href, dae);
        }
        if (!dae) { stat.noGeom++; continue; }
        const top = topOutline(dae);
        if (!top) { stat.noGeom++; continue; }
        const sz = (p.scale?.z ?? 1);
        const h = top.height * sz;
        const ring = localToLonLat(top.ring, p.lon, p.lat, p.heading);
        buildings.push(makeBuilding(p, ring, h, lh, i));
      }
      stat.used++;
      const hh = buildings[buildings.length - 1].height;
      if (hh < stat.minH) stat.minH = hh;
      if (hh > stat.maxH) stat.maxH = hh;
    } catch (err) {
      stat.skipped++;
    }
    if (opt.onProgress && (i % 50 === 0 || i === picked.length - 1)) opt.onProgress(i + 1, picked.length);
  }

  if (!buildings.length) throw new Error('可用建物為 0。請確認下載範圍是否涵蓋目前的擷取框。');
  if (stat.minH === Infinity) { stat.minH = 0; stat.maxH = 0; }
  return { buildings, stat };
}

/** 組成與 OSM 建物一致的資料結構，便於沿用既有建模流程 */
function makeBuilding(p, ring, height, lh, seq) {
  const a = p.attrs || {};
  const lv = parseInt(a.FLOOR ?? a.FLOORS ?? a.LEVELS ?? a.BUILD_FLOOR ?? '', 10);
  return {
    id: 'lod1_' + (a.BUILD_ID || a.MODEL_NAME || p.name || seq),
    tags: {
      building: 'yes',
      name: p.name || '',
      source: 'NLSC_LOD1',
      ...(a.BUILD_ID ? { build_id: a.BUILD_ID } : {}),
      ...(a.MDATE ? { survey_date: a.MDATE } : {}),
    },
    outer: ring,
    inners: [],
    height,
    minHeight: 0,
    levels: Number.isFinite(lv) && lv > 0 ? lv : Math.max(1, Math.round(height / lh)),
    name: p.name || '',
    isPart: false,
    lod1: true,
  };
}

/* =========================================================================
 * util.js  坐標轉換、圖磚運算與共用工具
 * ========================================================================= */

/* ---------- 投影定義 --------------------------------------------------- */
/* TWD97 TM2 二度分帶，中央經線 121 度（本島）與 119 度（澎湖金馬）         */

const PROJ_TWD97_121 = '+proj=tmerc +lat_0=0 +lon_0=121 +k=0.9999 +x_0=250000 +y_0=0 ' +
  '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
const PROJ_TWD97_119 = '+proj=tmerc +lat_0=0 +lon_0=119 +k=0.9999 +x_0=250000 +y_0=0 ' +
  '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';

let projReady = false;
function ensureProj() {
  if (projReady || typeof proj4 === 'undefined') return projReady;
  proj4.defs('EPSG:3826', PROJ_TWD97_121);
  proj4.defs('EPSG:3825', PROJ_TWD97_119);
  projReady = true;
  return true;
}

/** 經緯度轉 TWD97 TM2。澎湖、金門、馬祖自動改用 119 分帶。 */
export function wgs84ToTwd97(lon, lat) {
  if (!ensureProj()) return null;
  const useWest = lon < 120.0;             // 澎湖以西改用 119 分帶
  const epsg = useWest ? 'EPSG:3825' : 'EPSG:3826';
  const [E, N] = proj4('EPSG:4326', epsg, [lon, lat]);
  return { E, N, zone: useWest ? 119 : 121, epsg };
}

/** TWD97 TM2 轉經緯度 */
export function twd97ToWgs84(E, N, zone = 121) {
  if (!ensureProj()) return null;
  const epsg = zone === 119 ? 'EPSG:3825' : 'EPSG:3826';
  const [lon, lat] = proj4(epsg, 'EPSG:4326', [E, N]);
  return { lon, lat };
}

/* ---------- 地方平面坐標（以基地中心為原點，單位公尺） ----------------- */

export const EARTH_R = 6378137;

/** 某緯度上每一度經緯度所對應的公尺數（WGS84 橢球近似式） */
export function metersPerDegree(lat) {
  const r = lat * Math.PI / 180;
  return {
    lat: 111132.92 - 559.82 * Math.cos(2 * r) + 1.175 * Math.cos(4 * r) - 0.0023 * Math.cos(6 * r),
    lon: 111412.84 * Math.cos(r) - 93.5 * Math.cos(3 * r) + 0.118 * Math.cos(5 * r),
  };
}

/** 建立以 (lon0, lat0) 為原點的平面轉換器。x 向東、y 向北，單位公尺。 */
export function makeLocalProjector(lon0, lat0) {
  const { lat: mPerDegLat, lon: mPerDegLon } = metersPerDegree(lat0);
  return {
    lon0, lat0, mPerDegLat, mPerDegLon,
    toXY(lon, lat) {
      return { x: (lon - lon0) * mPerDegLon, y: (lat - lat0) * mPerDegLat };
    },
    toLonLat(x, y) {
      return { lon: lon0 + x / mPerDegLon, lat: lat0 + y / mPerDegLat };
    },
  };
}

/** 由中心點與邊長（公尺）算出經緯度 bbox */
export function bboxFromCenter(lon, lat, sizeM) {
  const p = makeLocalProjector(lon, lat);
  const half = sizeM / 2;
  return {
    west:  lon - half / p.mPerDegLon,
    east:  lon + half / p.mPerDegLon,
    south: lat - half / p.mPerDegLat,
    north: lat + half / p.mPerDegLat,
  };
}

/** 由任意 bbox 取得中心與概略邊長 */
export function centerOfBbox(b) {
  const lon = (b.west + b.east) / 2, lat = (b.south + b.north) / 2;
  const p = makeLocalProjector(lon, lat);
  return {
    lon, lat,
    width: (b.east - b.west) * p.mPerDegLon,
    height: (b.north - b.south) * p.mPerDegLat,
  };
}

/* ---------- 網際網路墨卡托圖磚 ----------------------------------------- */

export function lonToTileX(lon, z) { return (lon + 180) / 360 * Math.pow(2, z); }
export function latToTileY(lat, z) {
  const r = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z);
}
export function tileXToLon(x, z) { return x / Math.pow(2, z) * 360 - 180; }
export function tileYToLat(y, z) {
  const n = Math.PI - 2 * Math.PI * y / Math.pow(2, z);
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** 填入 {z}/{x}/{y} 與 {s} 的圖磚網址 */
export function tileUrl(tpl, z, x, y, subdomains = 'abc') {
  return tpl
    .replace('{s}', subdomains[(x + y) % subdomains.length])
    .replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

/* ---------- 幾何 ------------------------------------------------------- */

/** 多邊形面積（有號，逆時針為正），輸入 [{x,y}] */
export function signedArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function ensureCCW(pts) { return signedArea(pts) < 0 ? pts.slice().reverse() : pts; }
export function ensureCW(pts)  { return signedArea(pts) > 0 ? pts.slice().reverse() : pts; }

/** 移除重複的收尾點 */
export function openRing(pts) {
  if (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.abs(a.x - b.x) < 1e-7 && Math.abs(a.y - b.y) < 1e-7) return pts.slice(0, -1);
  }
  return pts;
}

/** 點是否在多邊形內 */
export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if ((yi > pt.y) !== (yj > pt.y) &&
        pt.x < (xj - xi) * (pt.y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 多段線長度 */
export function polylineLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return L;
}

/** 以 bbox 裁切多段線，回傳數段 */
export function clipPolylineToBox(pts, box) {
  const segs = [], inside = p => p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
  let cur = [];
  for (const p of pts) {
    if (inside(p)) cur.push(p);
    else { if (cur.length > 1) segs.push(cur); cur = []; }
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
}

/** Liang Barsky 線段裁切，回傳線段在矩形內的參數區間 [t0,t1]，完全在外則回傳 null */
export function clipSegment(p0, p1, box) {
  let t0 = 0, t1 = 1;
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const p = [-dx, dx, -dy, dy];
  const q = [p0.x - box.minX, box.maxX - p0.x, p0.y - box.minY, box.maxY - p0.y];
  for (let k = 0; k < 4; k++) {
    if (p[k] === 0) { if (q[k] < 0) return null; continue; }
    const t = q[k] / p[k];
    if (p[k] < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
    else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [t0, t1];
}

/** Sutherland Hodgman 多邊形裁切至矩形 */
export function clipPolygonToBox(ring, box) {
  const lerpX = (a, b, x) => ({ x, y: a.y + (b.y - a.y) * ((x - a.x) / ((b.x - a.x) || 1e-12)) });
  const lerpY = (a, b, y) => ({ y, x: a.x + (b.x - a.x) * ((y - a.y) / ((b.y - a.y) || 1e-12)) });
  const pass = (poly, inside, inter) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i], prev = poly[(i + poly.length - 1) % poly.length];
      const ci = inside(cur), pi = inside(prev);
      if (ci) { if (!pi) out.push(inter(prev, cur)); out.push(cur); }
      else if (pi) out.push(inter(prev, cur));
    }
    return out;
  };
  let r = ring;
  r = pass(r, p => p.x >= box.minX, (a, b) => lerpX(a, b, box.minX)); if (r.length < 3) return [];
  r = pass(r, p => p.x <= box.maxX, (a, b) => lerpX(a, b, box.maxX)); if (r.length < 3) return [];
  r = pass(r, p => p.y >= box.minY, (a, b) => lerpY(a, b, box.minY)); if (r.length < 3) return [];
  r = pass(r, p => p.y <= box.maxY, (a, b) => lerpY(a, b, box.maxY));
  return r.length >= 3 ? r : [];
}

/** 將多段線往兩側加寬成多邊形（簡化的緩衝，足夠作為道路面） */
export function bufferPolyline(pts, width) {
  const h = width / 2, left = [], right = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next.x - prev.x, dy = next.y - prev.y;
    const L = Math.hypot(dx, dy) || 1;
    dx /= L; dy /= L;
    const nx = -dy * h, ny = dx * h;
    left.push({ x: pts[i].x + nx, y: pts[i].y + ny });
    right.push({ x: pts[i].x - nx, y: pts[i].y - ny });
  }
  return left.concat(right.reverse());
}

/** 線段抽稀（Douglas Peucker） */
export function simplify(pts, tol = 0.5) {
  if (pts.length < 3) return pts;
  const sqTol = tol * tol;
  const sqSegDist = (p, a, b) => {
    let x = a.x, y = a.y, dx = b.x - x, dy = b.y - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) { x = b.x; y = b.y; } else if (t > 0) { x += dx * t; y += dy * t; }
    }
    return (p.x - x) ** 2 + (p.y - y) ** 2;
  };
  const run = (first, last, keep) => {
    let maxD = sqTol, idx = -1;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(pts[i], pts[first], pts[last]);
      if (d > maxD) { idx = i; maxD = d; }
    }
    if (idx > 0) { run(first, idx, keep); keep.push(pts[idx]); run(idx, last, keep); }
  };
  const keep = [pts[0]];
  const mid = [];
  run(0, pts.length - 1, mid);
  mid.sort((a, b) => pts.indexOf(a) - pts.indexOf(b));
  return keep.concat(mid, [pts[pts.length - 1]]);
}

/* ---------- 一般工具 --------------------------------------------------- */

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function fmtArea(m2) {
  if (m2 >= 1e6) return (m2 / 1e6).toFixed(3) + ' km²';
  return Math.round(m2).toLocaleString('zh-TW') + ' m²';
}

export function download(filename, content, mime = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
}

/** 帶逾時的 fetch */
export async function fetchT(url, opts = {}, ms = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

export function parseLatLon(text) {
  const m = String(text).trim().match(/(-?\d{1,3}(?:\.\d+)?)\s*[,，\s]\s*(-?\d{1,3}(?:\.\d+)?)/);
  if (!m) return null;
  let a = parseFloat(m[1]), b = parseFloat(m[2]);
  // 允許 經度,緯度 與 緯度,經度 兩種順序
  if (Math.abs(a) > 90 && Math.abs(b) <= 90) [a, b] = [b, a];
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lon: b };
}

/** 由 Google Maps 網址抽出座標 */
export function parseGoogleMapsUrl(text) {
  const s = String(text);
  if (!/google\.[a-z.]+\/maps|goo\.gl\/maps|maps\.app\.goo\.gl/.test(s)) return null;
  let m = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m) return { lat: parseFloat(m[1]), lon: parseFloat(m[2]) };
  m = s.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m) return { lat: parseFloat(m[1]), lon: parseFloat(m[2]) };
  m = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (m) return { lat: parseFloat(m[1]), lon: parseFloat(m[2]) };
  return null;
}

export function debounce(fn, ms = 250) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

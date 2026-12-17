/* =========================================================================
 * terrain.js  真實地形高程、等高線與坡地貼合
 *   台灣：內政部 20m DTM（osmhacktw terrain RGB 圖磚，Mapbox 編碼，最高 z13）
 *   海外：AWS Terrarium 圖磚（Mapzen 編碼，最高 z15）
 *   亦支援使用者匯入之實測高程（內政部 DTM .asc/.grd 或點雲 .csv/.xyz）
 * ========================================================================= */

import { SOURCES, inTaiwan } from './config.js';
import { lonToTileX, latToTileY, tileXToLon, tileYToLat, tileUrl, clamp } from './util.js';

/* ---------- 圖磚高程解碼 ----------------------------------------------- */

const DECODE = {
  mapbox:    (r, g, b) => -10000 + (r * 65536 + g * 256 + b) * 0.1,
  terrarium: (r, g, b) => r * 256 + g + b / 256 - 32768,
};

async function loadTile(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  const ok = await new Promise(res => {
    img.onload = () => res(true);
    img.onerror = () => res(false);
    img.src = url;
  });
  if (!ok) return null;
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  try { return g.getImageData(0, 0, c.width, c.height); }
  catch (e) { return null; }
}

/* ---------- 地形物件 --------------------------------------------------- */

export class Terrain {
  constructor() {
    this.ready = false;
    this.flat = true;
    this.datum = 0;        // 基地中心高程（公尺），模型以此為 0
    this.min = 0; this.max = 0;
    this.sourceLabel = '無地形資料（平坦基面）';
    this._grid = null;     // { n, size, z0[] } 以基地中心為原點的平面格網
    this._imported = null; // 匯入之實測高程
  }

  /** 完全平坦，供未啟用地形時使用 */
  setFlat() {
    this.ready = true; this.flat = true; this.datum = 0;
    this.min = this.max = 0;
    this._grid = null;
    this.sourceLabel = '平坦基面（未載入地形）';
    return this;
  }

  /**
   * 載入圖磚高程並建立格網。
   * @param {object} proj  makeLocalProjector 產生的轉換器
   * @param {number} sizeM 基地邊長（公尺）
   * @param {number} n     每邊格數
   */
  async loadFromTiles(proj, sizeW, sizeH, n, onProgress) {
    const { lon0, lat0 } = proj;
    const taiwan = inTaiwan(lon0, lat0);
    const z = taiwan ? SOURCES.demTaiwanMaxZoom : SOURCES.demWorldMaxZoom;
    const tpl = taiwan ? SOURCES.demTaiwan : SOURCES.demWorld;
    const decode = taiwan ? DECODE.mapbox : DECODE.terrarium;

    // 需要的圖磚範圍，外擴一圈以利雙線性內插
    const hw = sizeW / 2 * 1.2, hh = sizeH / 2 * 1.2;
    const corners = [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]]
      .map(([x, y]) => proj.toLonLat(x, y));
    const txs = corners.map(c => lonToTileX(c.lon, z));
    const tys = corners.map(c => latToTileY(c.lat, z));
    const x0 = Math.floor(Math.min(...txs)) - 1, x1 = Math.floor(Math.max(...txs)) + 1;
    const y0 = Math.floor(Math.min(...tys)) - 1, y1 = Math.floor(Math.max(...tys)) + 1;

    const tiles = new Map();
    const jobs = [];
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        jobs.push((async () => {
          const data = await loadTile(tileUrl(tpl, z, tx, ty));
          if (data) tiles.set(tx + '/' + ty, data);
        })());
      }
    }
    onProgress?.(`正在載入 ${jobs.length} 張高程圖磚（${taiwan ? '內政部 20m DTM' : 'AWS Terrarium'}）…`);
    await Promise.all(jobs);

    if (!tiles.size) { this.setFlat(); this.sourceLabel = '高程圖磚載入失敗，改用平坦基面'; return this; }

    // 以像素坐標取樣
    const sampleTile = (lon, lat) => {
      const fx = lonToTileX(lon, z), fy = latToTileY(lat, z);
      const tx = Math.floor(fx), ty = Math.floor(fy);
      const img = tiles.get(tx + '/' + ty);
      if (!img) return null;
      const W = img.width, H = img.height;
      const px = clamp((fx - tx) * W, 0, W - 1.001), py = clamp((fy - ty) * H, 0, H - 1.001);
      const ix = Math.floor(px), iy = Math.floor(py), dx = px - ix, dy = py - iy;
      const at = (a, b) => {
        const i = (clamp(b, 0, H - 1) * W + clamp(a, 0, W - 1)) * 4;
        return decode(img.data[i], img.data[i + 1], img.data[i + 2]);
      };
      const h00 = at(ix, iy), h10 = at(ix + 1, iy), h01 = at(ix, iy + 1), h11 = at(ix + 1, iy + 1);
      return (h00 * (1 - dx) + h10 * dx) * (1 - dy) + (h01 * (1 - dx) + h11 * dx) * dy;
    };

    const stepX = sizeW / n, stepY = sizeH / n;
    const originX = -sizeW / 2, originY = -sizeH / 2;
    const z0 = new Float32Array((n + 1) * (n + 1));
    let min = Infinity, max = -Infinity, bad = 0;
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const x = originX + i * stepX, y = originY + j * stepY;
        const ll = proj.toLonLat(x, y);
        let h = sampleTile(ll.lon, ll.lat);
        if (h == null || !Number.isFinite(h) || h < -500 || h > 9000) { h = 0; bad++; }
        z0[j * (n + 1) + i] = h;
        if (h < min) min = h; if (h > max) max = h;
      }
    }
    this._grid = { n, originX, originY, stepX, stepY, z0 };
    this.datum = this.sampleAbs(0, 0);
    this.min = min; this.max = max;
    this.ready = true;
    this.flat = (max - min) < 0.5;
    this.sourceLabel = taiwan
      ? `內政部 20m DTM（terrain RGB 圖磚 z${z}，約 ${(156543.03 * Math.cos(lat0 * Math.PI / 180) / Math.pow(2, z)).toFixed(1)} m/px）`
      : `AWS Terrarium 全球高程（z${z}）`;
    if (bad) this.sourceLabel += `，${bad} 個格點無資料已填 0`;
    return this;
  }

  /** 以匯入的實測高程點雲重新內插格網 */
  loadFromPoints(points, proj, sizeW, sizeH, n) {
    // points: [{x, y, z}] 已是以基地中心為原點之平面坐標
    const stepX = sizeW / n, stepY = sizeH / n;
    const originX = -sizeW / 2, originY = -sizeH / 2;
    const z0 = new Float32Array((n + 1) * (n + 1));
    let min = Infinity, max = -Infinity;
    const R = Math.max(Math.max(stepX, stepY) * 2.5, 15);
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const x = originX + i * stepX, y = originY + j * stepY;
        let wsum = 0, zsum = 0, nearD = Infinity, nearZ = 0;
        for (const p of points) {
          const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
          if (d2 < nearD) { nearD = d2; nearZ = p.z; }
          if (d2 > R * R) continue;
          const w = 1 / (d2 + 1e-3);
          wsum += w; zsum += w * p.z;
        }
        // 搜尋半徑內無資料時改採最近點高程，避免出現高程為 0 的尖刺
        const h = wsum > 0 ? zsum / wsum : nearZ;
        z0[j * (n + 1) + i] = h;
        if (h < min) min = h; if (h > max) max = h;
      }
    }
    this._grid = { n, originX, originY, stepX, stepY, z0 };
    this.datum = this.sampleAbs(0, 0);
    this.min = min; this.max = max;
    this.ready = true; this.flat = (max - min) < 0.5;
    this._imported = points.length;
    this.sourceLabel = `匯入實測高程（${points.length.toLocaleString('zh-TW')} 點，反距離加權內插）`;
    return this;
  }

  /** 絕對高程（公尺，海拔） */
  sampleAbs(x, y) {
    const g = this._grid;
    if (!g) return 0;
    const fx = clamp((x - g.originX) / g.stepX, 0, g.n - 1e-6);
    const fy = clamp((y - g.originY) / g.stepY, 0, g.n - 1e-6);
    const i = Math.floor(fx), j = Math.floor(fy), dx = fx - i, dy = fy - j;
    const at = (a, b) => g.z0[clamp(b, 0, g.n) * (g.n + 1) + clamp(a, 0, g.n)];
    return (at(i, j) * (1 - dx) + at(i + 1, j) * dx) * (1 - dy)
         + (at(i, j + 1) * (1 - dx) + at(i + 1, j + 1) * dx) * dy;
  }

  /** 相對高程（以基地中心為 0），3D 模型使用 */
  sample(x, y) {
    if (!this._grid) return 0;
    return this.sampleAbs(x, y) - this.datum;
  }

  /** 沿多段線取樣後的最低點，供建物基礎埋入坡地使用 */
  minAlong(pts) {
    let m = Infinity;
    for (const p of pts) m = Math.min(m, this.sample(p.x, p.y));
    return Number.isFinite(m) ? m : 0;
  }
  maxAlong(pts) {
    let m = -Infinity;
    for (const p of pts) m = Math.max(m, this.sample(p.x, p.y));
    return Number.isFinite(m) ? m : 0;
  }

  /** 回傳格網資料供建立網格與匯出 */
  grid() { return this._grid; }

  /* ---------- 等高線（移動方塊） ---------------------------------------- */

  /**
   * @param {number} interval 等高線間距（公尺）
   * @returns {Array<{elev:number, index:boolean, lines:Array<Array<{x,y}>>}>}
   */
  contours(interval = 5) {
    const g = this._grid;
    if (!g || this.flat) return [];
    const out = [];
    const lo = Math.ceil(this.min / interval) * interval;
    const hi = Math.floor(this.max / interval) * interval;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return [];
    if ((hi - lo) / interval > 400) return [];   // 防呆：間距過小時不產生

    for (let e = lo; e <= hi + 1e-6; e += interval) {
      const segs = this._marchingSquares(e);
      if (!segs.length) continue;
      out.push({
        elev: e,
        index: Math.abs(e % (interval * 5)) < 1e-6,
        lines: joinSegments(segs),
      });
    }
    return out;
  }

  _marchingSquares(level) {
    const g = this._grid, n = g.n, segs = [];
    const H = (i, j) => g.z0[j * (n + 1) + i];
    const X = i => g.originX + i * g.stepX, Y = j => g.originY + j * g.stepY;
    const ip = (ha, hb, a, b) => a + (b - a) * ((level - ha) / ((hb - ha) || 1e-9));

    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const h0 = H(i, j), h1 = H(i + 1, j), h2 = H(i + 1, j + 1), h3 = H(i, j + 1);
        let idx = 0;
        if (h0 > level) idx |= 1;
        if (h1 > level) idx |= 2;
        if (h2 > level) idx |= 4;
        if (h3 > level) idx |= 8;
        if (idx === 0 || idx === 15) continue;

        const bottom = () => ({ x: ip(h0, h1, X(i), X(i + 1)), y: Y(j) });
        const right  = () => ({ x: X(i + 1), y: ip(h1, h2, Y(j), Y(j + 1)) });
        const top    = () => ({ x: ip(h3, h2, X(i), X(i + 1)), y: Y(j + 1) });
        const left   = () => ({ x: X(i), y: ip(h0, h3, Y(j), Y(j + 1)) });

        switch (idx) {
          case 1: case 14: segs.push([left(), bottom()]); break;
          case 2: case 13: segs.push([bottom(), right()]); break;
          case 3: case 12: segs.push([left(), right()]); break;
          case 4: case 11: segs.push([right(), top()]); break;
          case 5:          segs.push([left(), top()], [bottom(), right()]); break;
          case 6: case 9:  segs.push([bottom(), top()]); break;
          case 7: case 8:  segs.push([left(), top()]); break;
          case 10:         segs.push([left(), bottom()], [right(), top()]); break;
        }
      }
    }
    return segs;
  }
}

/* ---------- 線段接合 --------------------------------------------------- */

function joinSegments(segs, tol = 0.01) {
  const k = p => Math.round(p.x / tol) + '_' + Math.round(p.y / tol);
  const map = new Map();
  for (const s of segs) {
    for (const [a, b] of [[0, 1], [1, 0]]) {
      const key = k(s[a]);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ from: s[a], to: s[b], seg: s });
    }
  }
  const used = new Set(), lines = [];
  for (const s of segs) {
    if (used.has(s)) continue;
    used.add(s);
    const line = [s[0], s[1]];
    // 向後延伸
    for (let guard = 0; guard < 20000; guard++) {
      const cand = (map.get(k(line[line.length - 1])) || []).find(e => !used.has(e.seg));
      if (!cand) break;
      used.add(cand.seg);
      line.push(cand.to);
    }
    // 向前延伸
    for (let guard = 0; guard < 20000; guard++) {
      const cand = (map.get(k(line[0])) || []).find(e => !used.has(e.seg));
      if (!cand) break;
      used.add(cand.seg);
      line.unshift(cand.to);
    }
    if (line.length > 2) lines.push(line);
  }
  return lines;
}

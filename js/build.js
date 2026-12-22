/* =========================================================================
 * build.js  由 OSM 要素與地形建立立體模型描述（不依賴 three.js）
 *   產出的 model 同時供 3D 場景、DXF、GeoJSON 使用
 * ========================================================================= */

import {
  openRing, ensureCCW, ensureCW, polylineLength, simplify, pointInPolygon,
  clipSegment, clipPolygonToBox, signedArea,
} from './util.js';

/* ---------- 量體指標 ----------------------------------------------------
 * 由已建好的量體回推基地周邊的密度指標，供基地分析引用。
 * 這些數字來自 OSM 或 LOD1 的輪廓與高度，是現況推估，不是地政或建管的
 * 法定數值；樓層數缺漏時以層高回推，回推的棟數另外計數並標示出來，
 * 讓使用者知道有多少比例是估的。
 * ------------------------------------------------------------------- */
function ringArea(ring) { return Math.abs(signedArea(ring)); }

function buildingMetrics(list, siteArea, floorH) {
  let foot = 0, floor = 0, vol = 0, hw = 0;
  let levelsKnown = 0, levelsGuessed = 0;
  for (const b of list) {
    let a = ringArea(b.outer);
    for (const r of (b.inners || [])) a -= ringArea(r);
    if (!(a > 0)) continue;
    const h = Math.max(0, b.height || 0);
    let lv = b.levels;
    if (lv > 0) levelsKnown++;
    else { lv = Math.max(1, Math.round(h / floorH)); levelsGuessed++; }
    foot += a;
    floor += a * lv;
    vol += a * h;
    hw += a * h;
  }
  const avgH = foot > 0 ? hw / foot : 0;
  return {
    count: list.length,
    footprint: foot,
    floorArea: floor,
    volume: vol,
    avgHeight: avgH,
    levelsKnown, levelsGuessed,
    coverage: siteArea > 0 ? foot / siteArea : 0,     // 範圍內建蔽率（現況推估）
    far: siteArea > 0 ? floor / siteArea : 0,         // 範圍內容積率（現況推估）
  };
}

/* ---------- 裁切至擷取範圍 ---------------------------------------------
 * 穿越基地的長路線與大面積分區若整條輸出，會讓 DXF 的圖面範圍遠超過基地，
 * 在 CAD 中縮放全圖時幾乎無法作業，因此於此一律裁切至 SITE_BBOX 四邊。
 * 建築物不裁切，保持完整輪廓。
 * --------------------------------------------------------------------- */

const lerp3 = (a, b, t) => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
  z: (a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * t,
});

/** 將一條帶狀路段裁切成數段，中心線與左右邊線同步處理 */
function clipRibbon(r, box) {
  const res = [];
  let cur = null;
  const at = (i, j, t) => ({
    c: lerp3(r.center[i], r.center[j], t),
    l: lerp3(r.left[i], r.left[j], t),
    g: lerp3(r.right[i], r.right[j], t),
  });
  for (let i = 0; i < r.center.length - 1; i++) {
    const seg = clipSegment(r.center[i], r.center[i + 1], box);
    if (!seg) { cur = null; continue; }
    const [t0, t1] = seg;
    const a = at(i, i + 1, t0), b = at(i, i + 1, t1);
    if (!cur || t0 > 0) {
      cur = { center: [a.c], left: [a.l], right: [a.g] };
      res.push(cur);
    }
    cur.center.push(b.c); cur.left.push(b.l); cur.right.push(b.g);
    if (t1 < 1) cur = null;
  }
  return res.filter(s => s.center.length >= 2)
            .map(s => ({ ...r, center: s.center, left: s.left, right: s.right }));
}

/** 裁切單純的三維折線 */
function clipLine3(pts, box) {
  const res = []; let cur = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = clipSegment(pts[i], pts[i + 1], box);
    if (!seg) { cur = null; continue; }
    const [t0, t1] = seg;
    const a = lerp3(pts[i], pts[i + 1], t0), b = lerp3(pts[i], pts[i + 1], t1);
    if (!cur || t0 > 0) { cur = [a]; res.push(cur); }
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return res.filter(s => s.length >= 2);
}

/* ---------- 共用 ------------------------------------------------------- */

function toXY(proj, pts) {
  return pts.map(p => { const q = proj.toXY(p.lon, p.lat); return { x: q.x, y: q.y }; });
}

function bboxOf(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function intersectsBox(pts, box) {
  const b = bboxOf(pts);
  return !(b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY);
}

/* ---------- 道路與軌道的高程處理 --------------------------------------- */

/**
 * 計算每條線的垂直偏移，並在與平面道路相接的端點產生斜坡。
 * @returns Map<featureId, number[]> 每個頂點的偏移量
 */
function computeVerticalOffsets(lines, params) {
  const offsetOf = f => {
    const L = f.layer || 0;
    if (f.tunnel) return -params.tunnelDepth * Math.max(1, Math.abs(L));
    if (f.bridge) return params.bridgeLayerHeight * Math.max(1, L);
    if (L > 0) return params.bridgeLayerHeight * L;
    if (L < 0) return params.tunnelDepth * L;
    return 0;
  };

  // 以節點 id 建立連接關係，找出高架與平面相接之處
  const nodeWays = new Map();
  lines.forEach((f, i) => {
    const ids = f.nodeIds;
    if (!ids || !ids.length) return;
    for (const id of [ids[0], ids[ids.length - 1]]) {
      if (!nodeWays.has(id)) nodeWays.set(id, []);
      nodeWays.get(id).push(i);
    }
  });

  const result = new Map();
  lines.forEach((f, i) => {
    const off = offsetOf(f);
    const pts = f.xy;
    if (off === 0 || pts.length < 2) { result.set(f.id, pts.map(() => off)); return; }

    const ids = f.nodeIds || [];
    const endTouch = [false, false];
    [0, 1].forEach(e => {
      const nid = e === 0 ? ids[0] : ids[ids.length - 1];
      const others = (nodeWays.get(nid) || []).filter(j => j !== i);
      if (!others.length) { endTouch[e] = true; return; }   // 斷頭端一律落地
      endTouch[e] = others.some(j => offsetOf(lines[j]) === 0);
    });
    if (!endTouch[0] && !endTouch[1]) { result.set(f.id, pts.map(() => off)); return; }

    // 沿線累積距離，於需落地的端點做線性斜坡
    const d = [0];
    for (let k = 1; k < pts.length; k++) d.push(d[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y));
    const total = d[d.length - 1];
    const R = Math.min(params.rampLength, total / 2);
    const vals = pts.map((_, k) => {
      let f0 = 1, f1 = 1;
      if (endTouch[0] && R > 0) f0 = Math.min(1, d[k] / R);
      if (endTouch[1] && R > 0) f1 = Math.min(1, (total - d[k]) / R);
      return off * Math.min(f0, f1);
    });
    result.set(f.id, vals);
  });
  return result;
}

/* ---------- 主流程 ----------------------------------------------------- */

/**
 * @param {object} data    data.js 產出的正規化資料
 * @param {object} proj    地方平面轉換器
 * @param {Terrain} terrain
 * @param {number} sizeM   基地邊長
 * @param {object} params  建模參數
 * @param {object} extras  { siteBoundary, customBuildings, cadastral }
 */
export function buildModel(data, proj, terrain, size, params, extras = {}) {
  const sizeW = typeof size === 'number' ? size : size.w;
  const sizeH = typeof size === 'number' ? size : size.h;
  const hw = sizeW / 2, hh = sizeH / 2;
  const box = { minX: -hw, minY: -hh, maxX: hw, maxY: hh };
  const m = {
    box, sizeW, sizeH, sizeM: Math.max(sizeW, sizeH), proj, terrain,
    buildings: [], customBuildings: [],
    roads: [], railways: [], piers: [],
    waters: [], landuse: [], amenities: [],
    trees: [], contours: [], terrainGrid: null,
    siteBoundary: null, cadastral: extras.cadastral || null,
    vectors: extras.vectors || null,
    stats: {},
  };

  const Z = (x, y) => terrain.sample(x, y);

  /* --- 建築物 --- */
  for (const b of (data.buildings || [])) {
    const outer = simplify(openRing(toXY(proj, b.outer)), 0.25);
    if (outer.length < 3 || !intersectsBox(outer, box)) continue;
    const inners = (b.inners || []).map(r => simplify(openRing(toXY(proj, r)), 0.25)).filter(r => r.length >= 3);
    const gMin = terrain.minAlong(outer), gMax = terrain.maxAlong(outer);
    const base = b.minHeight > 0 ? gMax + b.minHeight : gMin - 0.6;
    const top = gMax + b.height;
    m.buildings.push({
      id: b.id, tags: b.tags, name: b.name,
      outer: ensureCCW(outer), inners: inners.map(ensureCW),
      base, top, height: top - base, levels: b.levels,
      groundZ: gMax, isPart: b.isPart,
      sloped: (gMax - gMin) > 0.8,
    });
  }

  /* --- 使用者補繪建築 --- */
  for (const b of (extras.customBuildings || [])) {
    const outer = openRing(b.ring.map(p => ({ ...p })));
    if (outer.length < 3) continue;
    const gMin = terrain.minAlong(outer), gMax = terrain.maxAlong(outer);
    m.customBuildings.push({
      id: b.id, name: b.name || '補繪建物',
      outer: ensureCCW(outer), inners: [],
      base: gMin - 0.6, top: gMax + b.height, height: b.height,
      levels: b.levels, groundZ: gMax, custom: true,
    });
  }

  /* --- 道路與軌道 --- */
  /* 高架、隧道與分層路段需要足夠的頂點才能產生斜坡，先行加密 */
  const densify = (pts, maxSeg) => {
    if (pts.length < 2) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.min(60, Math.ceil(L / maxSeg));
      for (let k = 1; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
      out.push(b);
    }
    return out;
  };

  const prepLines = arr => arr.map(f => {
    const xy = f.isArea ? openRing(toXY(proj, f.line || f.outer)) : toXY(proj, f.line);
    let s = simplify(xy, 0.3);
    const needsRelief = f.bridge || f.tunnel || (f.layer || 0) !== 0 || !terrain.flat;
    if (needsRelief && !f.isArea) s = densify(s, 12);
    return { ...f, xy: s };
  }).filter(f => f.xy.length >= 2 && intersectsBox(f.xy, box));

  const roads = prepLines(data.roads || []);
  const rails = prepLines(data.railways || []);
  const offsets = computeVerticalOffsets(roads.concat(rails), params);

  const makeRibbon = (f, layerName) => {
    const off = offsets.get(f.id) || f.xy.map(() => 0);
    const center = f.xy.map((p, i) => ({ x: p.x, y: p.y, z: Z(p.x, p.y) + off[i] }));
    const w = Math.max(1.2, f.width || 5);
    const left = [], right = [];
    for (let i = 0; i < center.length; i++) {
      const a = center[Math.max(0, i - 1)], b = center[Math.min(center.length - 1, i + 1)];
      let dx = b.x - a.x, dy = b.y - a.y;
      const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
      const nx = -dy * w / 2, ny = dx * w / 2;
      left.push({ x: center[i].x + nx, y: center[i].y + ny, z: center[i].z });
      right.push({ x: center[i].x - nx, y: center[i].y - ny, z: center[i].z });
    }
    const elevated = off.some(v => Math.abs(v) > 0.6);
    return {
      id: f.id, tags: f.tags, kind: f.kind, width: w, center, left, right,
      bridge: !!f.bridge, tunnel: !!f.tunnel, layer: f.layer || 0,
      elevated, thickness: params.roadThickness * (f.bridge ? 3 : 1),
      layerName,
      length: polylineLength(f.xy),
    };
  };

  // 先以完整幾何建帶狀面（斜坡銜接需要完整線形），再裁切至範圍
  const rawRoads = roads.map(f => makeRibbon(f, f.tunnel ? 'ROADS_TUNNEL' : f.bridge ? 'ROADS_BRIDGE' : 'ROADS_EDGE'));
  const rawRails = rails.map(f => makeRibbon(f, f.bridge ? 'RAILWAYS_BRIDGE' : 'RAILWAYS_CENTER'));
  for (const r of rawRoads) m.roads.push(...clipRibbon(r, box));
  for (const r of rawRails) m.railways.push(...clipRibbon(r, box));

  /* --- 橋墩 --- */
  for (const r of m.roads.concat(m.railways)) {
    if (!r.bridge) continue;
    let acc = 0;
    for (let i = 1; i < r.center.length; i++) {
      const a = r.center[i - 1], b = r.center[i];
      const seg = Math.hypot(b.x - a.x, b.y - a.y);
      acc += seg;
      if (acc < params.pierSpacing) continue;
      acc = 0;
      const ground = Z(b.x, b.y);
      const clear = b.z - r.thickness - ground;
      if (clear < 2.5) continue;
      m.piers.push({ x: b.x, y: b.y, z0: ground - 0.5, z1: b.z - r.thickness, size: params.pierSize });
    }
  }

  /* --- 水域、土地利用、設施 --- */
  const pushAreas = (arr, target, drapeOffset) => {
    for (const f of arr) {
      if (f.isArea === false || !f.outer) {
        if (f.line) {
          const xy = toXY(proj, f.line);
          if (xy.length < 2 || !intersectsBox(xy, box)) continue;
          const draped = xy.map(p => ({ ...p, z: Z(p.x, p.y) + drapeOffset }));
          for (const piece of clipLine3(draped, box)) {
            target.push({ id: f.id, tags: f.tags, line: piece, isLine: true, width: f.width || 6, name: f.name || '' });
          }
        }
        continue;
      }
      const outer0 = simplify(openRing(toXY(proj, f.outer)), 0.4);
      if (outer0.length < 3 || !intersectsBox(outer0, box)) continue;
      // 面狀圖層裁切至範圍，避免國家公園、河川區等大面積要素整塊帶出
      const outer = clipPolygonToBox(ensureCCW(outer0), box);
      if (outer.length < 3) continue;
      const inners = (f.inners || [])
        .map(r => clipPolygonToBox(ensureCW(openRing(toXY(proj, r))), box))
        .filter(r => r.length >= 3);
      target.push({
        id: f.id, tags: f.tags, name: f.name || '',
        outer, inners,
        z: terrain.minAlong(outer) + drapeOffset, isLine: false,
      });
    }
  };
  pushAreas(data.waterways || [], m.waters, 0.05);
  pushAreas(data.landuse || [], m.landuse, 0.02);
  pushAreas((data.amenities || []).filter(a => a.isArea), m.amenities, 0.03);
  pushAreas((data.natural || []).filter(a => a.isArea), m.landuse, 0.02);

  /* --- 設施點位 --- */
  for (const a of (data.amenities || [])) {
    if (!a.point) continue;
    const p = proj.toXY(a.point.lon, a.point.lat);
    if (p.x < box.minX || p.x > box.maxX || p.y < box.minY || p.y > box.maxY) continue;
    m.amenities.push({ id: a.id, tags: a.tags, name: a.name, point: { x: p.x, y: p.y, z: Z(p.x, p.y) }, isPoint: true });
  }

  /* --- 樹木 --- */
  for (const t of (data.trees || [])) {
    const p = proj.toXY(t.lon, t.lat);
    if (p.x < box.minX || p.x > box.maxX || p.y < box.minY || p.y > box.maxY) continue;
    m.trees.push({ id: t.id, x: p.x, y: p.y, z: Z(p.x, p.y), height: t.height, radius: t.radius, name: t.name });
  }

  /* --- 基地範圍 --- */
  if (extras.siteBoundary && extras.siteBoundary.length >= 3) {
    const ring = openRing(extras.siteBoundary.map(p => ({ ...p })));
    m.siteBoundary = { ring: ensureCCW(ring), z: terrain.minAlong(ring) };
  }

  /* --- 地形 --- */
  const g = terrain.grid();
  if (g) {
    m.terrainGrid = { n: g.n, stepX: g.stepX, stepY: g.stepY, originX: g.originX, originY: g.originY, datum: terrain.datum, z: g.z0 };
    m.contours = terrain.contours(params.contourInterval);
  }

  /* --- 統計 --- */
  const allB = m.buildings.concat(m.customBuildings);
  const siteArea = (box.maxX - box.minX) * (box.maxY - box.minY);
  m.metrics = buildingMetrics(allB, siteArea, (params?.levelHeight || 3.2));
  m.metrics.siteArea = siteArea;
  m.stats = {
    maxTop: allB.length ? Math.max(...allB.map(b => b.top)) : 0,
    buildings: m.buildings.length,
    buildingsSloped: m.buildings.filter(b => b.sloped).length,
    customBuildings: m.customBuildings.length,
    // 以裁切前的路線條數計數，裁切只是把同一條路切成數段
    roads: rawRoads.length,
    roadsElevated: rawRoads.filter(r => r.bridge).length,
    roadsTunnel: rawRoads.filter(r => r.tunnel).length,
    railways: rawRails.length,
    railsElevated: rawRails.filter(r => r.bridge).length,
    piers: m.piers.length,
    waters: m.waters.length,
    landuse: m.landuse.length,
    amenities: m.amenities.length,
    trees: m.trees.length,
    contourLines: m.contours.reduce((a, c) => a + c.lines.length, 0),
    reliefMin: terrain.min, reliefMax: terrain.max, datum: terrain.datum,
  };
  return m;
}

export { bboxOf, toXY, pointInPolygon, buildingMetrics };

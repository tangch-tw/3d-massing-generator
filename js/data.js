/* =========================================================================
 * data.js  OSM 向量資料擷取與正規化
 *   主要來源：OSM API 0.6 map.json（快、完整）
 *   備援來源：Overpass API 多鏡像（主來源失敗或節點過多時）
 * ========================================================================= */

import { SOURCES, ROAD_WIDTH, RAIL_WIDTH, MODEL_DEFAULTS } from './config.js';
import { fetchT, openRing } from './util.js';

/* ---------- 標籤解析 --------------------------------------------------- */

const FOOT = 0.3048;

/** 解析 height 類標籤，支援 "12", "12 m", "40 ft", "40'" */
function parseLen(v) {
  if (v == null) return null;
  const s = String(v).trim();
  let m = s.match(/^(-?\d+(?:\.\d+)?)\s*(m|metre|meter)?$/i);
  if (m) return parseFloat(m[1]);
  m = s.match(/^(-?\d+(?:\.\d+)?)\s*(?:ft|feet|')$/i);
  if (m) return parseFloat(m[1]) * FOOT;
  m = s.match(/^(-?\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : null;
}

function parseInt0(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/** 由標籤推算建物高度與底部高度 */
export function buildingHeight(tags, params) {
  const lh = params.levelHeight, dl = params.defaultLevels;
  let h = parseLen(tags.height) ?? parseLen(tags['building:height']);
  let levels = parseInt0(tags['building:levels']) ?? parseInt0(tags.levels);
  const roofLevels = parseInt0(tags['roof:levels']) ?? 0;
  if (h == null) {
    if (levels != null) h = (levels + roofLevels) * lh;
    else h = dl * lh;
  }
  let min = parseLen(tags.min_height) ?? parseLen(tags['building:min_height']);
  if (min == null) {
    const minLevel = parseInt0(tags['building:min_level']) ?? parseInt0(tags.min_level);
    min = minLevel != null ? minLevel * lh : 0;
  }
  if (h <= min) h = min + lh;
  return { height: h, minHeight: min, levels: levels ?? Math.round((h - min) / lh) };
}

/** 道路寬度：先用 width，其次 lanes × 車道寬，最後用分級預設 */
export function roadWidth(tags, params) {
  const w = parseLen(tags.width) ?? parseLen(tags['est_width']);
  if (w) return w;
  const lanes = parseInt0(tags.lanes);
  if (lanes) {
    let base = lanes * params.laneWidth;
    if (tags.sidewalk && tags.sidewalk !== 'no') base += 3;
    return base;
  }
  return ROAD_WIDTH[tags.highway] ?? ROAD_WIDTH._default;
}

export function railWidth(tags) {
  const tracks = parseInt0(tags.tracks);
  const base = RAIL_WIDTH[tags.railway] ?? RAIL_WIDTH._default;
  return tracks && tracks > 1 ? base * tracks * 0.8 : base;
}

const yes = v => v != null && v !== 'no' && v !== 'false';

/* ---------- 分類 ------------------------------------------------------- */

function classify(tags) {
  if (!tags) return null;
  if (yes(tags.building) || yes(tags['building:part'])) return 'buildings';
  if (tags.highway && tags.highway !== 'bus_stop') return 'roads';
  if (tags.railway && !['abandoned', 'razed', 'proposed', 'construction'].includes(tags.railway)) return 'railways';
  if (tags.waterway || tags.natural === 'water' ||
      ['reservoir', 'basin'].includes(tags.landuse) || tags.water) return 'waterways';
  if (tags.landuse || ['park', 'garden', 'pitch', 'playground', 'sports_centre', 'golf_course'].includes(tags.leisure) ||
      ['wood', 'scrub', 'grassland', 'sand', 'beach', 'wetland', 'bare_rock'].includes(tags.natural)) return 'landuse';
  if (tags.amenity) return 'amenities';
  if (tags.natural) return 'natural';
  return null;
}

/* ---------- 環組合（多重多邊形） --------------------------------------- */

function key(p) { return p.lon.toFixed(7) + ',' + p.lat.toFixed(7); }

/** 把若干段線接成封閉環 */
function assembleRings(ways) {
  const rings = [];
  const pool = ways.map(w => w.slice()).filter(w => w.length > 1);
  while (pool.length) {
    let cur = pool.shift();
    let changed = true;
    while (changed && key(cur[0]) !== key(cur[cur.length - 1])) {
      changed = false;
      for (let i = 0; i < pool.length; i++) {
        const w = pool[i];
        if (key(cur[cur.length - 1]) === key(w[0]))      { cur = cur.concat(w.slice(1)); pool.splice(i, 1); changed = true; break; }
        if (key(cur[cur.length - 1]) === key(w[w.length - 1])) { cur = cur.concat(w.slice().reverse().slice(1)); pool.splice(i, 1); changed = true; break; }
        if (key(cur[0]) === key(w[w.length - 1]))        { cur = w.slice(0, -1).concat(cur); pool.splice(i, 1); changed = true; break; }
        if (key(cur[0]) === key(w[0]))                   { cur = w.slice().reverse().slice(0, -1).concat(cur); pool.splice(i, 1); changed = true; break; }
      }
    }
    if (cur.length >= 4 && key(cur[0]) === key(cur[cur.length - 1])) rings.push(openRing(cur));
  }
  return rings;
}

/* ---------- 來源 A：OSM API 0.6 ---------------------------------------- */

async function fetchOsmApi(bbox, onProgress) {
  const url = `${SOURCES.osmApi}?bbox=${bbox.west.toFixed(6)},${bbox.south.toFixed(6)},${bbox.east.toFixed(6)},${bbox.north.toFixed(6)}`;
  onProgress?.('正在向 OpenStreetMap 官方 API 擷取範圍內資料…');
  const r = await fetchT(url, { headers: { Accept: 'application/json' } }, 45000);
  if (!r.ok) throw new Error('OSM API ' + r.status);
  const j = await r.json();
  if (!j.elements) throw new Error('OSM API 回應格式不符');

  const nodes = new Map(), ways = new Map(), rels = [];
  for (const e of j.elements) {
    if (e.type === 'node') nodes.set(e.id, { lon: e.lon, lat: e.lat, tags: e.tags });
    else if (e.type === 'way') ways.set(e.id, e);
    else if (e.type === 'relation') rels.push(e);
  }
  const wayGeom = w => (w.nodes || []).map(id => nodes.get(id)).filter(Boolean)
                                      .map(n => ({ lon: n.lon, lat: n.lat }));
  return { nodes, ways, rels, wayGeom, source: 'OSM API 0.6' };
}

/* ---------- 來源 B：Overpass ------------------------------------------- */

function overpassQuery(bbox) {
  const b = `${bbox.south.toFixed(6)},${bbox.west.toFixed(6)},${bbox.north.toFixed(6)},${bbox.east.toFixed(6)}`;
  return `[out:json][timeout:60];(
way["building"](${b});relation["building"]["type"="multipolygon"](${b});way["building:part"](${b});
way["highway"](${b});way["railway"](${b});
way["waterway"](${b});way["natural"="water"](${b});relation["natural"="water"]["type"="multipolygon"](${b});
way["landuse"](${b});way["leisure"](${b});relation["landuse"]["type"="multipolygon"](${b});
way["amenity"](${b});node["amenity"](${b});
way["natural"](${b});node["natural"](${b});
);out body geom;`;
}

async function fetchOverpass(bbox, onProgress) {
  const body = 'data=' + encodeURIComponent(overpassQuery(bbox));
  let lastErr = null;
  for (const ep of SOURCES.overpass) {
    const host = ep.split('/')[2];
    try {
      onProgress?.(`改由 Overpass 鏡像 ${host} 擷取（主來源無回應）…`);
      const r = await fetchT(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      }, 90000);
      const txt = await r.text();
      if (!r.ok || !txt.trim().startsWith('{')) throw new Error(host + ' 回應 ' + r.status);
      const j = JSON.parse(txt);

      const nodes = new Map(), ways = new Map(), rels = [];
      for (const e of j.elements) {
        if (e.type === 'node') nodes.set(e.id, { lon: e.lon, lat: e.lat, tags: e.tags });
        else if (e.type === 'way') ways.set(e.id, e);
        else if (e.type === 'relation') rels.push(e);
      }
      const wayGeom = w => (w.geometry || []).filter(Boolean).map(g => ({ lon: g.lon, lat: g.lat }));
      return { nodes, ways, rels, wayGeom, source: 'Overpass ' + host };
    } catch (e) { lastErr = e; }
  }
  throw lastErr ?? new Error('所有 Overpass 鏡像皆無回應');
}

/* ---------- 正規化 ----------------------------------------------------- */

function normalize(raw, bbox, params, enabled) {
  const { ways, rels, wayGeom, nodes } = raw;
  const out = { buildings: [], roads: [], railways: [], waterways: [], landuse: [], amenities: [], trees: [], natural: [] };
  const usedInRel = new Set();

  /* 多重多邊形先處理，並記下被引用的 way 以免重複建模 */
  for (const rel of rels) {
    const t = rel.tags || {};
    if (t.type !== 'multipolygon') continue;
    const cls = classify(t);
    if (!cls || !enabled[cls]) continue;

    const outerWays = [], innerWays = [];
    for (const m of (rel.members || [])) {
      if (m.type !== 'way') continue;
      let g = null;
      if (m.geometry) g = m.geometry.filter(Boolean).map(p => ({ lon: p.lon, lat: p.lat }));
      else if (ways.has(m.ref)) g = wayGeom(ways.get(m.ref));
      if (!g || g.length < 2) continue;
      usedInRel.add(m.ref);
      (m.role === 'inner' ? innerWays : outerWays).push(g);
    }
    const outers = assembleRings(outerWays), inners = assembleRings(innerWays);
    if (!outers.length) continue;
    for (const o of outers) pushArea(out, cls, { id: 'r' + rel.id, tags: t, outer: o, inners }, params);
  }

  /* 一般 way */
  for (const [id, w] of ways) {
    const t = w.tags;
    const cls = classify(t);
    if (!cls || !enabled[cls]) continue;
    if (usedInRel.has(id) && cls === 'buildings') continue;
    const g = wayGeom(w);
    if (g.length < 2) continue;

    const closed = g.length > 3 &&
      Math.abs(g[0].lon - g[g.length - 1].lon) < 1e-9 &&
      Math.abs(g[0].lat - g[g.length - 1].lat) < 1e-9;

    if (cls === 'roads' || cls === 'railways' || (cls === 'waterways' && t.waterway && !closed)) {
      pushLine(out, cls, { id: 'w' + id, tags: t, line: g, nodeIds: w.nodes || null }, params);
    } else if (closed) {
      pushArea(out, cls, { id: 'w' + id, tags: t, outer: openRing(g), inners: [] }, params);
    } else if (cls === 'waterways' || cls === 'natural') {
      pushLine(out, cls, { id: 'w' + id, tags: t, line: g, nodeIds: w.nodes || null }, params);
    }
  }

  /* 節點：樹木與設施點 */
  for (const [id, n] of nodes) {
    const t = n.tags;
    if (!t) continue;
    if (t.natural === 'tree' && enabled.natural) {
      out.trees.push({
        id: 'n' + id, lon: n.lon, lat: n.lat,
        height: parseLen(t.height) ?? MODEL_DEFAULTS.defaultTreeHeight,
        radius: (parseLen(t.diameter_crown) ?? 0) / 2 || MODEL_DEFAULTS.defaultTreeRadius,
        name: t.species || t['species:zh'] || t.name || '',
      });
    } else if (t.amenity && enabled.amenities) {
      out.amenities.push({ id: 'n' + id, tags: t, point: { lon: n.lon, lat: n.lat }, name: t.name || '' });
    }
  }

  return out;
}

function pushArea(out, cls, f, params) {
  if (cls === 'buildings') {
    const h = buildingHeight(f.tags, params);
    out.buildings.push({ ...f, ...h, name: f.tags.name || '', isPart: yes(f.tags['building:part']) && !yes(f.tags.building) });
  } else if (cls === 'waterways') out.waterways.push({ ...f, isArea: true });
  else if (cls === 'landuse') out.landuse.push({ ...f, isArea: true, name: f.tags.name || '' });
  else if (cls === 'amenities') out.amenities.push({ ...f, isArea: true, name: f.tags.name || '' });
  else if (cls === 'natural') out.natural.push({ ...f, isArea: true });
  else if (cls === 'roads') out.roads.push({ ...f, line: f.outer, isArea: true, width: roadWidth(f.tags, params), layer: 0, bridge: false, tunnel: false });
}

function pushLine(out, cls, f, params) {
  const t = f.tags;
  const layer = parseInt0(t.layer) ?? 0;
  const bridge = yes(t.bridge) || !!t.man_made && t.man_made === 'bridge';
  const tunnel = yes(t.tunnel) || t.covered === 'yes';
  if (cls === 'roads') {
    out.roads.push({ ...f, width: roadWidth(t, params), layer, bridge, tunnel,
      kind: t.highway, oneway: yes(t.oneway),
      isLink: /_link$/.test(t.highway || ''), isArea: false });
  } else if (cls === 'railways') {
    out.railways.push({ ...f, width: railWidth(t), layer, bridge,
      tunnel: tunnel || t.railway === 'subway' && !bridge && (parseInt0(t.layer) ?? -1) < 0,
      kind: t.railway, isArea: false });
  } else if (cls === 'waterways') {
    out.waterways.push({ ...f, isArea: false, width: parseLen(t.width) ?? 6, kind: t.waterway });
  } else if (cls === 'natural') {
    out.natural.push({ ...f, isArea: false });
  }
}

/* ---------- 對外介面 --------------------------------------------------- */

/**
 * 擷取範圍內 OSM 資料。
 * @param {{west,south,east,north}} bbox
 * @param {object} enabled  各圖層開關，如 {buildings:true, roads:true, ...}
 * @param {object} params   建模參數
 * @param {(msg:string)=>void} onProgress
 */
export async function fetchOsmData(bbox, enabled, params, onProgress) {
  let raw, note = '';
  try {
    raw = await fetchOsmApi(bbox, onProgress);
  } catch (e1) {
    note = 'OSM 官方 API 無法使用（' + e1.message + '），已改用 Overpass 鏡像。';
    raw = await fetchOverpass(bbox, onProgress);
  }
  onProgress?.('正在解析 OSM 要素並建構幾何…');
  const data = normalize(raw, bbox, params, enabled);
  data.source = raw.source;
  data.note = note;
  data.counts = {
    buildings: data.buildings.length, roads: data.roads.length,
    railways: data.railways.length, waterways: data.waterways.length,
    landuse: data.landuse.length, amenities: data.amenities.length,
    trees: data.trees.length, natural: data.natural.length,
  };
  data.total = Object.values(data.counts).reduce((a, b) => a + b, 0);
  return data;
}

export { parseLen };

/* =========================================================================
 * geojson.js  以 WGS84 經緯度輸出 GeoJSON（含高程屬性）
 * ========================================================================= */

export function modelToGeoJson(model) {
  const proj = model.proj;
  const LL = p => {
    const q = proj.toLonLat(p.x, p.y);
    return [round(q.lon, 7), round(q.lat, 7)];
  };
  const ring = r => { const c = r.map(LL); c.push(c[0]); return c; };
  const features = [];

  const add = (geometry, properties) => features.push({ type: 'Feature', geometry, properties });

  const hw = model.sizeW / 2, hh = model.sizeH / 2;
  add({ type: 'Polygon', coordinates: [ring([
    { x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }])] },
    { layer: 'SITE_BBOX', width_m: round(model.sizeW, 1), height_m: round(model.sizeH, 1) });

  if (model.siteBoundary) {
    add({ type: 'Polygon', coordinates: [ring(model.siteBoundary.ring)] }, { layer: 'SITE_BOUNDARY' });
  }

  const pushBuilding = (b, layer) => {
    add({ type: 'Polygon', coordinates: [ring(b.outer), ...(b.inners || []).map(ring)] }, {
      layer, osm_id: b.id || null, name: b.name || null,
      height_m: round(b.top - b.base, 2),
      base_m: round(b.base, 2), top_m: round(b.top, 2),
      levels: b.levels ?? null,
      building: b.tags?.building ?? null,
    });
  };
  model.buildings.forEach(b => pushBuilding(b, 'BUILDINGS'));
  model.customBuildings.forEach(b => pushBuilding(b, 'BUILDINGS_CUSTOM'));

  const pushLine = (r, layer) => add(
    { type: 'LineString', coordinates: r.center.map(p => [...LL(p), round(p.z, 2)]) },
    { layer, osm_id: r.id || null, kind: r.kind || null, width_m: round(r.width, 2),
      bridge: !!r.bridge, tunnel: !!r.tunnel, osm_layer: r.layer ?? 0,
      name: r.tags?.name ?? null });
  model.roads.forEach(r => pushLine(r, 'ROADS'));
  model.railways.forEach(r => pushLine(r, 'RAILWAYS'));

  for (const f of model.waters) {
    if (f.isLine) add({ type: 'LineString', coordinates: f.line.map(LL) }, { layer: 'WATER', name: f.name || null });
    else add({ type: 'Polygon', coordinates: [ring(f.outer), ...(f.inners || []).map(ring)] }, { layer: 'WATER', name: f.name || null });
  }
  for (const f of model.landuse) {
    if (f.isLine) continue;
    add({ type: 'Polygon', coordinates: [ring(f.outer)] },
      { layer: 'LANDUSE', name: f.name || null, landuse: f.tags?.landuse ?? f.tags?.leisure ?? f.tags?.natural ?? null });
  }
  for (const f of model.amenities) {
    if (f.isPoint) add({ type: 'Point', coordinates: LL(f.point) }, { layer: 'AMENITY', name: f.name || null, amenity: f.tags?.amenity ?? null });
    else if (f.outer) add({ type: 'Polygon', coordinates: [ring(f.outer)] }, { layer: 'AMENITY', name: f.name || null, amenity: f.tags?.amenity ?? null });
  }
  for (const t of model.trees) {
    add({ type: 'Point', coordinates: LL(t) }, { layer: 'TREES', height_m: round(t.height, 1), crown_r_m: round(t.radius, 1), species: t.name || null });
  }
  for (const c of model.contours) {
    for (const line of c.lines) {
      add({ type: 'LineString', coordinates: line.map(LL) },
        { layer: c.index ? 'CONTOUR_INDEX' : 'CONTOUR', elev_m: round(c.elev, 2) });
    }
  }
  if (model.cadastral) {
    for (const f of model.cadastral.lines) {
      add({ type: f.closed ? 'Polygon' : 'LineString', coordinates: f.closed ? [ring(f.pts)] : f.pts.map(LL) }, { layer: 'CADASTRAL' });
    }
    for (const t of model.cadastral.labels) {
      add({ type: 'Point', coordinates: LL(t) }, { layer: 'CADASTRAL_TEXT', text: t.text });
    }
  }

  return {
    type: 'FeatureCollection',
    crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } },
    metadata: {
      generator: '3D 量體生成器｜中國科技大學 規劃與設計學院',
      center: [round(proj.lon0, 7), round(proj.lat0, 7)],
      size_m: { width: round(model.sizeW, 1), height: round(model.sizeH, 1) },
      elevation_datum_m: round(model.terrain?.datum ?? 0, 2),
      note: '高程欄位以基地中心高程為 0 之相對值；elevation_datum_m 為該中心點之海拔。',
      generated: new Date().toISOString(),
    },
    features,
  };
}

function round(v, n) { const f = Math.pow(10, n); return Math.round(v * f) / f; }

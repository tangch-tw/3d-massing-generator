/* =========================================================================
 * map2d.js  Leaflet 2D 地圖：底圖切換、地籍套疊、範圍選取與描繪
 * ========================================================================= */

import { BASEMAPS, OVERLAYS } from './config.js';
import { bboxFromCenter, centerOfBbox, fmtArea } from './util.js';

export class Map2D {
  constructor(el, opts = {}) {
    this.map = L.map(el, { zoomControl: true, attributionControl: true, preferCanvas: true })
      .setView([opts.lat ?? 25.0339, opts.lon ?? 121.5645], opts.zoom ?? 16);

    this.baseId = opts.baseId || 'emap';
    this.baseLayer = null;
    this.overlayLayers = new Map();
    this.setBasemap(this.baseId);

    this.mode = 'center';            // center | freebox | site | building
    this.center = { lon: opts.lon ?? 121.5645, lat: opts.lat ?? 25.0339 };
    this.sizeM = opts.sizeM ?? 350;

    this.boxLayer = L.rectangle([[0, 0], [0, 0]], {
      color: '#8c2f39', weight: 2, fillColor: '#8c2f39', fillOpacity: 0.07, interactive: false,
    }).addTo(this.map);

    this.markerLayer = L.circleMarker([this.center.lat, this.center.lon], {
      radius: 5, color: '#1f4d3d', weight: 2, fillColor: '#ffffff', fillOpacity: 1, interactive: false,
    }).addTo(this.map);

    this.massingLayer = L.layerGroup().addTo(this.map);
    this.siteLayer = L.layerGroup().addTo(this.map);
    this.cadastralLayer = L.layerGroup().addTo(this.map);
    this.drawLayer = L.layerGroup().addTo(this.map);

    this.showMassing = true;
    this.siteBoundary = null;        // [{lon,lat}]
    this.customBuildings = [];       // [{id, ring:[{lon,lat}], height, levels}]
    this._draft = [];
    this._dragStart = null;

    this.on = { change: () => {}, draw: () => {}, status: () => {} };

    this._wire();
    this.updateBox();
  }

  /* ---------- 底圖與套疊 ---------- */

  setBasemap(id) {
    const def = BASEMAPS[id];
    if (!def) return;
    if (this.baseLayer) this.map.removeLayer(this.baseLayer);
    this.baseLayer = L.tileLayer(def.url, {
      subdomains: def.subdomains || 'abc',
      maxZoom: def.maxZoom || 19,
      attribution: def.attribution,
      crossOrigin: 'anonymous',
    }).addTo(this.map);
    this.baseLayer.setZIndex(1);
    this.baseId = id;
    // 套疊層需維持在底圖之上
    for (const l of this.overlayLayers.values()) l.setZIndex(5);
  }

  toggleOverlay(id, on) {
    if (on) {
      if (this.overlayLayers.has(id)) return;
      const def = OVERLAYS[id];
      if (!def) return;
      const l = L.tileLayer(def.url, { maxZoom: 20, opacity: 0.85, crossOrigin: 'anonymous', attribution: '內政部國土測繪中心' });
      l.setZIndex(5);
      l.addTo(this.map);
      this.overlayLayers.set(id, l);
    } else {
      const l = this.overlayLayers.get(id);
      if (l) { this.map.removeLayer(l); this.overlayLayers.delete(id); }
    }
  }

  activeOverlays() { return [...this.overlayLayers.keys()]; }

  /* ---------- 範圍 ---------- */

  bbox() {
    if (this._freeBbox) return this._freeBbox;
    return bboxFromCenter(this.center.lon, this.center.lat, this.sizeM);
  }

  setCenter(lon, lat, { fly = true } = {}) {
    this.center = { lon, lat };
    this._freeBbox = null;
    this.markerLayer.setLatLng([lat, lon]);
    if (fly) this.map.setView([lat, lon], this.map.getZoom());
    this.updateBox();
    this.on.change();
  }

  setSize(m) {
    this.sizeM = m;
    this._freeBbox = null;
    this.updateBox();
    this.on.change();
  }

  setMode(mode) {
    this.mode = mode;
    this._draft = [];
    this.drawLayer.clearLayers();
    const el = this.map.getContainer();
    el.style.cursor = (mode === 'center') ? 'crosshair' : (mode === 'freebox' ? 'nwse-resize' : 'copy');
    this.map.dragging[mode === 'freebox' ? 'disable' : 'enable']();
    this.on.status(this._modeHint());
  }

  _modeHint() {
    switch (this.mode) {
      case 'center': return '點擊地圖移動擷取範圍中心框';
      case 'freebox': return '在地圖上按住並拖曳，自由框選任意矩形範圍';
      case 'site': return '依序點擊基地各轉角，雙擊或按 Enter 完成描繪，Esc 取消';
      case 'building': return '依序點擊建物各角點，雙擊完成後輸入樓層數，Esc 取消';
      default: return '';
    }
  }

  updateBox() {
    const b = this.bbox();
    this.boxLayer.setBounds([[b.south, b.west], [b.north, b.east]]);
    const c = centerOfBbox(b);
    this.info = {
      width: c.width, height: c.height, area: c.width * c.height,
      label: `${Math.round(c.width)}m × ${Math.round(c.height)}m`,
      areaLabel: fmtArea(c.width * c.height),
    };
  }

  /* ---------- 事件 ---------- */

  _wire() {
    const m = this.map;

    m.on('click', e => {
      const { lng: lon, lat } = e.latlng;
      if (this.mode === 'center') {
        this.setCenter(lon, lat, { fly: false });
      } else if (this.mode === 'site' || this.mode === 'building') {
        this._draft.push({ lon, lat });
        this._renderDraft();
      }
    });

    m.on('dblclick', e => {
      if (this.mode === 'site' || this.mode === 'building') {
        L.DomEvent.stop(e);
        this._finishDraft();
      }
    });

    // 自由拉框
    m.on('mousedown', e => {
      if (this.mode !== 'freebox') return;
      this._dragStart = e.latlng;
    });
    m.on('mousemove', e => {
      if (this.mode !== 'freebox' || !this._dragStart) return;
      const a = this._dragStart, b = e.latlng;
      this._freeBbox = {
        west: Math.min(a.lng, b.lng), east: Math.max(a.lng, b.lng),
        south: Math.min(a.lat, b.lat), north: Math.max(a.lat, b.lat),
      };
      this.updateBox();
      this.on.status(`${this.info.label}　${this.info.areaLabel}`);
    });
    m.on('mouseup', () => {
      if (this.mode !== 'freebox' || !this._dragStart) return;
      this._dragStart = null;
      if (this._freeBbox) {
        const c = centerOfBbox(this._freeBbox);
        this.center = { lon: c.lon, lat: c.lat };
        this.sizeM = Math.round(Math.max(c.width, c.height));
        this.markerLayer.setLatLng([c.lat, c.lon]);
        this.on.change();
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this._draft.length) { this._draft = []; this.drawLayer.clearLayers(); this.on.status('已取消描繪'); }
      if (e.key === 'Enter' && this._draft.length >= 3) this._finishDraft();
    });
  }

  _renderDraft() {
    this.drawLayer.clearLayers();
    const pts = this._draft.map(p => [p.lat, p.lon]);
    if (pts.length >= 2) {
      L.polyline(pts, { color: this.mode === 'site' ? '#1f4d3d' : '#8a6000', weight: 2, dashArray: '5,4' }).addTo(this.drawLayer);
    }
    for (const p of pts) {
      L.circleMarker(p, { radius: 3, color: '#272521', weight: 1, fillColor: '#fff', fillOpacity: 1 }).addTo(this.drawLayer);
    }
    this.on.status(`${this._modeHint()}（已點 ${pts.length} 點）`);
  }

  _finishDraft() {
    if (this._draft.length < 3) { this.on.status('至少需要三個點'); return; }
    const ring = this._draft.slice();
    this._draft = [];
    this.drawLayer.clearLayers();

    if (this.mode === 'site') {
      this.siteBoundary = ring;
      this._renderSite();
      this.on.status('基地範圍已描繪完成，將輸出至 DXF 的 SITE_BOUNDARY 圖層');
    } else {
      const input = prompt('請輸入此補繪建物的樓層數（或輸入「h12」表示高度 12 公尺）', '5');
      if (input == null) { this.on.status('已取消補繪'); return; }
      let levels = null, height = null;
      const mh = String(input).trim().match(/^h\s*([\d.]+)$/i);
      if (mh) height = parseFloat(mh[1]);
      else { levels = parseFloat(input) || 5; height = levels * 3.2; }
      this.customBuildings.push({ id: 'c' + Date.now(), ring, levels, height });
      this._renderSite();
      this.on.status(`已補繪建物，高度 ${height.toFixed(1)} 公尺`);
    }
    this.on.draw();
  }

  _renderSite() {
    this.siteLayer.clearLayers();
    if (this.siteBoundary) {
      L.polygon(this.siteBoundary.map(p => [p.lat, p.lon]),
        { color: '#1f4d3d', weight: 2.5, fillColor: '#2c6b55', fillOpacity: 0.15 }).addTo(this.siteLayer);
    }
    for (const b of this.customBuildings) {
      L.polygon(b.ring.map(p => [p.lat, p.lon]),
        { color: '#8a6000', weight: 2, fillColor: '#e8c477', fillOpacity: 0.35 })
        .bindTooltip(`補繪建物 ${b.height.toFixed(1)}m`, { direction: 'center' })
        .addTo(this.siteLayer);
    }
  }

  clearDrawn() {
    this.siteBoundary = null;
    this.customBuildings = [];
    this.siteLayer.clearLayers();
    this.drawLayer.clearLayers();
    this.on.draw();
  }

  /* ---------- OSM 量體輪廓套疊 ---------- */

  setMassing(buildings, proj) {
    this.massingLayer.clearLayers();
    this._massingCount = 0;
    if (!this.showMassing || !buildings) return;
    for (const b of buildings) {
      const pts = b.outer.map(p => { const ll = proj.toLonLat(p.x, p.y); return [ll.lat, ll.lon]; });
      if (pts.length < 3) continue;
      L.polygon(pts, {
        color: '#1b4f72', weight: 1, fillColor: '#1b4f72', fillOpacity: 0.18,
      }).bindTooltip(`${b.name || '建物'}　約 ${b.height.toFixed(1)}m${b.levels ? ' / ' + b.levels + 'F' : ''}`,
        { direction: 'top' }).addTo(this.massingLayer);
      this._massingCount++;
    }
  }

  toggleMassing(on) {
    this.showMassing = on;
    if (on) this.map.addLayer(this.massingLayer);
    else this.map.removeLayer(this.massingLayer);
  }

  massingCount() { return this._massingCount || 0; }

  /* ---------- 地籍套疊 ---------- */

  setCadastral(cad, proj) {
    this.cadastralLayer.clearLayers();
    if (!cad) return;
    for (const f of cad.lines) {
      const pts = f.pts.map(p => { const ll = proj.toLonLat(p.x, p.y); return [ll.lat, ll.lon]; });
      if (pts.length < 2) continue;
      const opt = { color: '#8a6000', weight: 1.4, fillOpacity: 0 };
      (f.closed ? L.polygon(pts, opt) : L.polyline(pts, opt)).addTo(this.cadastralLayer);
    }
    for (const t of cad.labels) {
      const ll = proj.toLonLat(t.x, t.y);
      L.marker([ll.lat, ll.lon], {
        icon: L.divIcon({ className: 'cad-label', html: `<span>${escapeHtml(t.text)}</span>`, iconSize: null }),
        interactive: false,
      }).addTo(this.cadastralLayer);
    }
  }

  /** 一次描繪全部匯入圖資（地籍、分區、山坡地範圍、等高線） */
  setVectors(vectors, proj) {
    this.cadastralLayer.clearLayers();
    if (!vectors) return;
    for (const kind of ['slopeland', 'zoning', 'contour', 'cadastral']) {
      const v = vectors[kind];
      if (!v || !v.lines) continue;
      const spec = v.spec || {};
      const opt = {
        color: spec.color || '#8a6000',
        weight: spec.weight || 1.4,
        fillOpacity: kind === 'slopeland' ? 0.12 : 0,
        fillColor: spec.color || '#5e7355',
      };
      for (const f of v.lines) {
        const pts = f.pts.map(p => { const ll = proj.toLonLat(p.x, p.y); return [ll.lat, ll.lon]; });
        if (pts.length < 2) continue;
        (f.closed ? L.polygon(pts, opt) : L.polyline(pts, opt)).addTo(this.cadastralLayer);
      }
      for (const t of (v.labels || [])) {
        const ll = proj.toLonLat(t.x, t.y);
        L.marker([ll.lat, ll.lon], {
          icon: L.divIcon({ className: 'cad-label', html: `<span>${escapeHtml(t.text)}</span>`, iconSize: null }),
          interactive: false,
        }).addTo(this.cadastralLayer);
      }
    }
  }

  invalidate() { setTimeout(() => this.map.invalidateSize(), 60); }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

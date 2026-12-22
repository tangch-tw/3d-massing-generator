/* =========================================================================
 * scene.js  three.js 3D 場景
 *   白模 / 分色 / 邊線、視角預設、太陽方位角、地面貼圖、OBJ 與 GLB 匯出
 *   正投影立面與剖面：平面、南北東西四向立面以正投影相機呈現，
 *   水平剖切與垂直剖切以 renderer 的整體裁切面達成。
 * ========================================================================= */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { PALETTE } from './config.js';

export class Viewer {
  constructor(container) {
    this.container = container;
    this.mode = 'white';          // white | color
    this.showEdges = true;
    this.buildingOpacity = 1;
    this.sunAzimuth = 135;
    this.sunAltitude = 48;
    this.model = null;
    this.groundTexture = null;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf7f5f0);

    // 透視相機看 3D，正投影相機看平面、立面與剖面。
    // 建築圖面要量得出尺寸，透視會讓同一尺寸的構件近大遠小，故立剖面一律走正投影。
    this.cameraP = new THREE.PerspectiveCamera(45, 1, 0.5, 60000);
    this.cameraP.position.set(300, 320, 400);
    this.cameraO = new THREE.OrthographicCamera(-200, 200, 200, -200, 0.5, 120000);
    this.cameraO.position.set(0, 300, 600);
    this.camera = this.cameraP;
    this.projection = 'persp';          // persp | ortho
    this.viewKind = 'iso';

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = false;
    this.renderer.localClippingEnabled = true;
    container.appendChild(this.renderer.domElement);

    // 剖切：mode 為 none（不剖）、h（水平剖切，切面以上移除）、v（垂直剖切，切面後方保留）
    this.clip = { mode: 'none', t: 0.5, plane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0) };

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.499;

    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x9a958a, 1.5);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff6e8, 1.5);
    this.scene.add(this.sun);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.35));
    this._updateSun();

    this._raf = null;
    this._onResize = () => this.resize();
    addEventListener('resize', this._onResize);
    this.resize();
    this._loop();
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.cameraP.aspect = w / h;
    this.cameraP.updateProjectionMatrix();
    if (this.projection === 'ortho') this._fitOrtho();
    this.camera.updateProjectionMatrix();
  }

  /** 正投影相機的視框：以模型外接球為準，依視埠長寬比撐開 */
  _fitOrtho(radius) {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    const f = this._frame();
    const r = radius || (f ? f.radius * 1.06 : (this.model?.sizeM || 400) * 0.8);
    const a = w / h;
    const cam = this.cameraO;
    if (a >= 1) { cam.top = r; cam.bottom = -r; cam.left = -r * a; cam.right = r * a; }
    else { cam.left = -r; cam.right = r; cam.top = r / a; cam.bottom = -r / a; }
    cam.updateProjectionMatrix();
  }

  _loop() {
    this._raf = requestAnimationFrame(() => this._loop());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    removeEventListener('resize', this._onResize);
    this.clear();
    this.renderer.dispose();
  }

  _updateSun() {
    const az = THREE.MathUtils.degToRad(this.sunAzimuth);
    const al = THREE.MathUtils.degToRad(this.sunAltitude);
    const d = 1500;
    // 方位角自北起順時針
    this.sun.position.set(d * Math.cos(al) * Math.sin(az), d * Math.sin(al), -d * Math.cos(al) * Math.cos(az));
    this.sun.target.position.set(0, 0, 0);
    this.scene.add(this.sun.target);
  }

  setSun(az, alt) {
    if (az != null) this.sunAzimuth = az;
    if (alt != null) this.sunAltitude = alt;
    this._updateSun();
  }

  clear() {
    this.root.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { m.map?.dispose(); m.dispose(); });
    });
    this.root.clear();
  }

  /* ---------- 材質 ---------- */

  _mats() {
    const P = PALETTE[this.mode === 'color' ? 'color' : 'white'];
    const mk = (c, o = {}) => new THREE.MeshLambertMaterial({
      color: c, side: THREE.DoubleSide,
      transparent: o.opacity != null && o.opacity < 1,
      opacity: o.opacity ?? 1,
      ...o.extra,
    });
    const op = this.buildingOpacity;
    return {
      building: mk(P.building, { opacity: op }),
      custom: mk(P.custom, { opacity: op }),
      road: mk(P.road), bridge: mk(P.bridge), tunnel: mk(P.tunnel),
      rail: mk(P.rail), railBridge: mk(P.railBridge),
      water: mk(P.water, { opacity: 0.9 }),
      landuse: mk(P.landuse, { opacity: 0.85 }),
      amenity: mk(P.amenity, { opacity: 0.8 }),
      tree: mk(P.tree, { opacity: 0.95 }),
      terrain: mk(P.terrain),
      pier: mk(P.bridge),
    };
  }

  /* ---------- 由模型建立場景 ---------- */

  build(model, opts = {}) {
    this.clear();
    this.model = model;
    const M = this._mats();
    const P = PALETTE[this.mode === 'color' ? 'color' : 'white'];
    this.scene.background = new THREE.Color(this.mode === 'color' ? 0xf0ece3 : 0xf7f5f0);

    const hw = model.sizeW / 2, hh = model.sizeH / 2;

    /* --- 地形或地面 --- */
    if (model.terrainGrid && opts.terrain !== false) {
      this.root.add(this._terrainMesh(model, M.terrain));
    } else {
      const g = new THREE.PlaneGeometry(model.sizeW, model.sizeH);
      g.rotateX(-Math.PI / 2);
      const mat = this.groundTexture
        ? new THREE.MeshLambertMaterial({ map: this.groundTexture })
        : new THREE.MeshLambertMaterial({ color: P.ground });
      const mesh = new THREE.Mesh(g, mat);
      mesh.position.y = -0.05;
      mesh.name = 'GROUND';
      this.root.add(mesh);
    }

    /* --- 面狀圖層 --- */
    this._addAreas(model.landuse, M.landuse, 'LANDUSE');
    this._addAreas(model.waters.filter(f => !f.isLine), M.water, 'WATER');
    this._addAreas(model.amenities.filter(f => !f.isPoint && f.outer), M.amenity, 'AMENITY');
    this._addRibbons(model.waters.filter(f => f.isLine).map(f => ({
      left: offsetLine(f.line, f.width / 2), right: offsetLine(f.line, -f.width / 2), thickness: 0,
    })), M.water, 'WATERWAY');

    /* --- 道路與軌道 --- */
    this._addRibbons(model.roads.filter(r => !r.bridge && !r.tunnel), M.road, 'ROADS');
    this._addRibbons(model.roads.filter(r => r.bridge), M.bridge, 'ROADS_BRIDGE');
    this._addRibbons(model.roads.filter(r => r.tunnel), M.tunnel, 'ROADS_TUNNEL');
    this._addRibbons(model.railways.filter(r => !r.bridge), M.rail, 'RAILWAYS');
    this._addRibbons(model.railways.filter(r => r.bridge), M.railBridge, 'RAILWAYS_BRIDGE');

    /* --- 橋墩 --- */
    if (model.piers.length) {
      const geos = model.piers.map(p => {
        const h = Math.max(1, p.z1 - p.z0);
        const g = new THREE.BoxGeometry(p.size, h, p.size);
        g.translate(p.x, p.z0 + h / 2, -p.y);
        return g;
      });
      const merged = BufferGeometryUtils.mergeGeometries(geos, false);
      geos.forEach(g => g.dispose());
      if (merged) { const m = new THREE.Mesh(merged, M.pier); m.name = 'PIERS'; this.root.add(m); }
    }

    /* --- 建築物 --- */
    this._addBuildings(model.buildings, M.building, 'BUILDINGS');
    this._addBuildings(model.customBuildings, M.custom, 'BUILDINGS_CUSTOM');

    /* --- 樹木 --- */
    if (model.trees.length) this.root.add(this._trees(model.trees, M.tree));

    /* --- 基地範圍與擷取框 --- */
    this.root.add(this._outline(
      [{ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }],
      0.4, 0xb3523f, true, 'SITE_BBOX'));
    if (model.siteBoundary) {
      this.root.add(this._outline(model.siteBoundary.ring, model.siteBoundary.z + 0.5, 0x1f4d3d, true, 'SITE_BOUNDARY'));
    }
    if (model.cadastral?.lines?.length) {
      const pts = [];
      for (const f of model.cadastral.lines) {
        for (let i = 1; i < f.pts.length; i++) {
          const a = f.pts[i - 1], b = f.pts[i];
          pts.push(a.x, (model.terrain?.sample(a.x, a.y) ?? 0) + 0.35, -a.y,
                   b.x, (model.terrain?.sample(b.x, b.y) ?? 0) + 0.35, -b.y);
        }
      }
      if (pts.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x8a6000 }));
        l.name = 'CADASTRAL';
        this.root.add(l);
      }
    }

    /* 匯入的其他圖資：分區、山坡地範圍、等高線 */
    for (const kind of ['zoning', 'slopeland', 'contour']) {
      const v = model.vectors?.[kind];
      if (!v?.lines?.length) continue;
      const pts = [];
      for (const f of v.lines) {
        for (let i = 1; i < f.pts.length; i++) {
          const a = f.pts[i - 1], b = f.pts[i];
          // 等高線本身帶高程，直接用其 Z；其他圖資貼在地形面上
          const za = (a.z != null) ? a.z : (model.terrain?.sample(a.x, a.y) ?? 0) + 0.3;
          const zb = (b.z != null) ? b.z : (model.terrain?.sample(b.x, b.y) ?? 0) + 0.3;
          pts.push(a.x, za, -a.y, b.x, zb, -b.y);
        }
      }
      if (!pts.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const col = parseInt((v.spec?.color || '#888888').slice(1), 16);
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col }));
      l.name = v.spec?.dxfLayer || kind.toUpperCase();
      this.root.add(l);
    }

    this.fit();
    return this;
  }

  _terrainMesh(model, mat) {
    const g = model.terrainGrid, n = g.n;
    const geo = new THREE.PlaneGeometry(model.sizeW, model.sizeH, n, n);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        // PlaneGeometry 旋轉後，索引順序對應 x 由小到大、z 由小到大（即 y 由大到小）
        const idx = j * (n + 1) + i;
        const h = g.z[(n - j) * (n + 1) + i] - g.datum;
        pos.setY(idx, h);
      }
    }
    geo.computeVertexNormals();
    const material = this.groundTexture
      ? new THREE.MeshLambertMaterial({ map: this.groundTexture })
      : mat;
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'TERRAIN';
    return mesh;
  }

  _addBuildings(list, mat, name) {
    if (!list.length) return;
    const geos = [];
    for (const b of list) {
      try {
        const shape = new THREE.Shape(b.outer.map(p => new THREE.Vector2(p.x, p.y)));
        for (const r of (b.inners || [])) {
          shape.holes.push(new THREE.Path(r.map(p => new THREE.Vector2(p.x, p.y))));
        }
        const depth = Math.max(0.5, b.top - b.base);
        const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 2 });
        g.rotateX(-Math.PI / 2);
        g.translate(0, b.base, 0);
        geos.push(g);
      } catch (e) { /* 略過異常輪廓 */ }
    }
    if (!geos.length) return;
    const merged = BufferGeometryUtils.mergeGeometries(geos, false);
    geos.forEach(g => g.dispose());
    if (!merged) return;
    merged.computeVertexNormals();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    this.root.add(mesh);

    if (this.showEdges) {
      const e = new THREE.LineSegments(
        new THREE.EdgesGeometry(merged, 25),
        new THREE.LineBasicMaterial({ color: this.mode === 'color' ? 0x4a453d : 0x6b655c, transparent: true, opacity: 0.55 }));
      e.name = name + '_EDGES';
      this.root.add(e);
    }
  }

  _addAreas(list, mat, name) {
    if (!list.length) return;
    const geos = [];
    for (const f of list) {
      if (!f.outer || f.outer.length < 3) continue;
      try {
        const shape = new THREE.Shape(f.outer.map(p => new THREE.Vector2(p.x, p.y)));
        for (const r of (f.inners || [])) shape.holes.push(new THREE.Path(r.map(p => new THREE.Vector2(p.x, p.y))));
        const g = new THREE.ShapeGeometry(shape);
        g.rotateX(-Math.PI / 2);
        // 面狀圖層沿地形鋪貼
        const pos = g.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), z = pos.getZ(i);
          pos.setY(i, (this.model?.terrain?.sample(x, -z) ?? 0) + 0.08);
        }
        g.computeVertexNormals();
        geos.push(g);
      } catch (e) { /* 略過 */ }
    }
    if (!geos.length) return;
    const merged = BufferGeometryUtils.mergeGeometries(geos, false);
    geos.forEach(g => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    mesh.renderOrder = 1;
    this.root.add(mesh);
  }

  _addRibbons(list, mat, name) {
    if (!list.length) return;
    const geos = [];
    for (const r of list) {
      const L = r.left, R = r.right;
      if (!L || L.length < 2) continue;
      const th = r.thickness ?? 0;
      const v = [], idx = [];
      const push = p => { v.push(p.x, p.z, -p.y); return v.length / 3 - 1; };
      const topL = [], topR = [], botL = [], botR = [];
      for (let i = 0; i < L.length; i++) {
        topL.push(push({ x: L[i].x, y: L[i].y, z: L[i].z }));
        topR.push(push({ x: R[i].x, y: R[i].y, z: R[i].z }));
        if (th > 0) {
          botL.push(push({ x: L[i].x, y: L[i].y, z: L[i].z - th }));
          botR.push(push({ x: R[i].x, y: R[i].y, z: R[i].z - th }));
        }
      }
      for (let i = 0; i < L.length - 1; i++) {
        idx.push(topL[i], topR[i], topR[i + 1], topL[i], topR[i + 1], topL[i + 1]);
        if (th > 0) {
          idx.push(botR[i], botL[i], botL[i + 1], botR[i], botL[i + 1], botR[i + 1]);
          idx.push(topL[i], topL[i + 1], botL[i + 1], topL[i], botL[i + 1], botL[i]);
          idx.push(topR[i + 1], topR[i], botR[i], topR[i + 1], botR[i], botR[i + 1]);
        }
      }
      if (!idx.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      geos.push(g);
    }
    if (!geos.length) return;
    const merged = BufferGeometryUtils.mergeGeometries(geos, false);
    geos.forEach(g => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    this.root.add(mesh);
  }

  _trees(trees, mat) {
    const canopy = new THREE.IcosahedronGeometry(1, 0);
    const trunk = new THREE.CylinderGeometry(0.16, 0.22, 1, 5);
    const geos = [];
    for (const t of trees) {
      const r = Math.max(1.2, t.radius), h = Math.max(3, t.height);
      const c = canopy.clone();
      c.scale(r, h * 0.42, r);
      c.translate(t.x, t.z + h * 0.68, -t.y);
      geos.push(c);
      const k = trunk.clone();
      k.scale(1, h * 0.5, 1);
      k.translate(t.x, t.z + h * 0.25, -t.y);
      geos.push(k);
    }
    canopy.dispose(); trunk.dispose();
    const merged = BufferGeometryUtils.mergeGeometries(geos, false);
    geos.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'TREES';
    return mesh;
  }

  _outline(ring, z, color, closed, name) {
    const pts = ring.map(p => new THREE.Vector3(p.x, z, -p.y));
    if (closed) pts.push(pts[0].clone());
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color }));
    l.name = name;
    return l;
  }

  /* ---------- 地面貼圖 ---------- */

  setGroundTexture(canvas) {
    this.groundTexture?.dispose();
    if (!canvas) { this.groundTexture = null; return; }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.groundTexture = tex;
  }

  /* ---------- 視角 ---------- */

  fit() { this.setView('iso'); }

  /** 取模型外接球，算出剛好框住整個場景所需的相機距離 */
  _frame() {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return null;
    const sph = box.getBoundingSphere(new THREE.Sphere());
    if (!(sph.radius > 0)) return null;
    // 一律以透視相機的視角參數估距離。正投影相機沒有 fov 與 aspect，
    // 取用會算出 NaN，使立面相機位置失效。
    const vFov = THREE.MathUtils.degToRad(this.cameraP.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.2, this.cameraP.aspect || 1));
    const dist = Math.max(sph.radius / Math.sin(vFov / 2), sph.radius / Math.sin(hFov / 2)) * 1.08;
    return { center: sph.center, radius: sph.radius, dist };
  }

  /** 切換投影方式。OrbitControls 綁定在相機上，換相機要一併重綁 */
  setProjection(kind) {
    if (kind === this.projection) return;
    const tgt = this.controls.target.clone();
    this.controls.dispose();
    this.projection = kind;
    this.camera = (kind === 'ortho') ? this.cameraO : this.cameraP;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = (kind === 'ortho') ? Math.PI : Math.PI * 0.499;
    this.controls.target.copy(tgt);
    this.controls.update();
  }

  /**
   * 設定剖切面。
   *   mode  none 不剖、h 水平剖切（移除切面以上）、v 垂直剖切（移除近側）
   *   t     0 至 1 的相對位置；水平為由下而上，垂直為沿目前視線方向
   * 水平剖切相當於建築平面圖的切線，垂直剖切相當於剖面圖的剖線。
   */
  setClip(mode, t) {
    if (mode !== undefined) this.clip.mode = mode;
    if (t !== undefined) this.clip.t = Math.min(1, Math.max(0, t));
    this._applyClip();
  }

  _applyClip() {
    const { mode, t, plane } = this.clip;
    if (mode === 'none') { this.renderer.clippingPlanes = []; return; }

    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) { this.renderer.clippingPlanes = []; return; }

    if (mode === 'h') {
      const y = box.min.y + (box.max.y - box.min.y) * t;
      plane.normal.set(0, -1, 0);
      plane.constant = y;
    } else {
      // 沿目前視線水平方向切，切面隨視角轉動，看哪一面就剖哪一面
      const p = this.camera.position, c = this.controls.target;
      const d = new THREE.Vector3(p.x - c.x, 0, p.z - c.z);
      if (d.lengthSq() < 1e-6) d.set(0, 0, 1);
      d.normalize();
      const ctr = box.getCenter(new THREE.Vector3());
      const half = box.getSize(new THREE.Vector3()).length() * 0.5;
      const at = ctr.clone().addScaledVector(d, half * (1 - 2 * t));
      plane.normal.copy(d).negate();
      plane.constant = -plane.normal.dot(at);
    }
    this.renderer.clippingPlanes = [plane];
  }

  /** 四向立面的視線方向。本工具的座標為 +X 東、+Z 南 */
  static ELEV_DIR = {
    south: [0, 0, 1], north: [0, 0, -1], east: [1, 0, 0], west: [-1, 0, 0],
  };

  setView(kind, sizeOverride) {
    const base = sizeOverride || this.model?.sizeM || 400;
    this.viewKind = kind || 'iso';
    const f0 = this._frame();

    // 平面與四向立面走正投影，其餘走透視
    const ortho = (kind === 'plan' || !!Viewer.ELEV_DIR[kind]);
    this.setProjection(ortho ? 'ortho' : 'persp');

    if (ortho) {
      const cam = this.cameraO, c = this.controls;
      const ctr = f0 ? f0.center : new THREE.Vector3(0, 0, 0);
      const dist = f0 ? Math.max(f0.dist, f0.radius * 2.2) : base * 2;
      this._fitOrtho(f0 ? f0.radius * 1.06 : base * 0.8);
      cam.near = 0.5;
      cam.far = dist * 4;
      if (kind === 'plan') {
        cam.position.set(ctr.x, ctr.y + dist, ctr.z + 0.001);
        cam.up.set(0, 0, -1);                 // 平面圖上方朝北
      } else {
        const d = Viewer.ELEV_DIR[kind];
        cam.position.set(ctr.x + d[0] * dist, ctr.y, ctr.z + d[2] * dist);
        cam.up.set(0, 1, 0);
      }
      c.target.copy(ctr);
      cam.updateProjectionMatrix();
      c.update();
      this._applyClip();
      return;
    }

    const c = this.controls, cam = this.camera;
    const f = f0;

    if (kind === 'iso' || kind === 'reset' || !kind) {
      if (f) {
        const dir = kind === 'reset'
          ? new THREE.Vector3(0.58, 0.62, 0.78).normalize()
          : new THREE.Vector3(0.62, 0.56, 0.62).normalize();
        c.target.copy(f.center);
        cam.position.copy(f.center).addScaledVector(dir, f.dist);
        cam.updateProjectionMatrix();
        c.update();
        return;
      }
      cam.position.set(base * 0.62, base * 0.56, base * 0.62);
      c.target.set(0, 0, 0);
      cam.updateProjectionMatrix();
      c.update();
      return;
    }

    if (kind === 'top') {
      const h = f ? f.center.y + f.dist : base * 1.35;
      cam.position.set(0, h, 0.001);
      c.target.set(0, 0, 0);
    } else if (kind === 'street') {
      // 人眼視角固定以基地尺度取景，不受高樓影響
      const g = this.model?.terrain?.sample(0, -base * 0.35) ?? 0;
      cam.position.set(0, g + 1.7, base * 0.35);
      c.target.set(0, (this.model?.terrain?.sample(0, 0) ?? 0) + 6, 0);
    }
    cam.updateProjectionMatrix();
    c.update();
    this._applyClip();
  }

  /** 模型外接範圍，供剖切面換算實際公尺用 */
  extent() {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return null;
    const sph = box.getBoundingSphere(new THREE.Sphere());
    return { minY: box.min.y, maxY: box.max.y, radius: sph.radius };
  }

  /** 目前相機的方位角與傾角，供 Google 3D 與街景連結使用 */
  cameraInfo() {
    const p = this.camera.position, t = this.controls.target;
    const dx = p.x - t.x, dy = p.y - t.y, dz = p.z - t.z;
    const dist = Math.hypot(dx, dy, dz);
    // 方位角：由相機看向目標的方向，自北起順時針
    let heading = Math.atan2(-dx, dz) * 180 / Math.PI;
    heading = (heading + 360) % 360;
    const tilt = Math.acos(Math.min(1, Math.max(-1, dy / (dist || 1)))) * 180 / Math.PI;
    return { heading, tilt, height: Math.round(p.y), dist: Math.round(dist) };
  }

  /* ---------- 匯出 ---------- */

  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return new Promise(res => this.renderer.domElement.toBlob(res, 'image/png'));
  }

  exportOBJ() {
    const ex = new OBJExporter();
    return ex.parse(this.root);
  }

  exportGLB() {
    return new Promise((res, rej) => {
      new GLTFExporter().parse(this.root, r => res(r), e => rej(e), { binary: true });
    });
  }
}

/* ---------- 輔助 ---------- */

function offsetLine(line, d) {
  const out = [];
  for (let i = 0; i < line.length; i++) {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    let dx = b.x - a.x, dy = b.y - a.y;
    const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    out.push({ x: line[i].x - dy * d, y: line[i].y + dx * d, z: line[i].z });
  }
  return out;
}

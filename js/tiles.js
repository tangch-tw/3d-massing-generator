/* =========================================================================
 * tiles.js  圖磚合成
 *   將一個或多個圖磚服務精準裁切至 bbox 四邊，產生可 1:1 對位的底圖，
 *   同時供 3D 地面貼圖與「下載對位底圖 PNG」使用。
 * ========================================================================= */

import { lonToTileX, latToTileY, tileUrl, metersPerDegree } from './util.js';
import { BASEMAPS, OVERLAYS } from './config.js';

const TILE = 256;

function loadImage(url) {
  return new Promise(res => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = url;
  });
}

/** 由目標像素寬度推算適合的縮放層級 */
function pickZoom(bbox, targetPx, maxZoom) {
  for (let z = maxZoom; z >= 10; z--) {
    const w = (lonToTileX(bbox.east, z) - lonToTileX(bbox.west, z)) * TILE;
    if (w <= targetPx * 1.35) return z;
  }
  return 16;
}

/** 解析圖層識別碼為 { url, subdomains, maxZoom, opacity } */
export function resolveLayer(id) {
  if (BASEMAPS[id]) return { ...BASEMAPS[id], opacity: 1 };
  if (OVERLAYS[id]) return { ...OVERLAYS[id], subdomains: 'abc', maxZoom: 20, opacity: 0.85 };
  return null;
}

/**
 * 合成底圖。
 * @param {{west,south,east,north}} bbox
 * @param {string[]} layerIds  由下而上的圖層順序
 * @param {object} opt { targetPx, onProgress }
 * @returns {Promise<{canvas, zoom, pxPerM, widthM, heightM, failed:number}>}
 */
export async function composeBasemap(bbox, layerIds, opt = {}) {
  const targetPx = opt.targetPx || 2048;
  const layers = layerIds.map(resolveLayer).filter(Boolean);
  if (!layers.length) return null;

  const maxZoom = Math.min(...layers.map(l => l.maxZoom || 19));
  const z = pickZoom(bbox, targetPx, maxZoom);

  const fx0 = lonToTileX(bbox.west, z), fx1 = lonToTileX(bbox.east, z);
  const fy0 = latToTileY(bbox.north, z), fy1 = latToTileY(bbox.south, z);
  const tx0 = Math.floor(fx0), tx1 = Math.floor(fx1 - 1e-9);
  const ty0 = Math.floor(fy0), ty1 = Math.floor(fy1 - 1e-9);

  const cols = tx1 - tx0 + 1, rows = ty1 - ty0 + 1;
  if (cols * rows > 900) throw new Error('範圍過大，請縮小擷取範圍或降低解析度');

  const big = document.createElement('canvas');
  big.width = cols * TILE; big.height = rows * TILE;
  const g = big.getContext('2d');
  g.imageSmoothingQuality = 'high';

  let failed = 0, done = 0;
  const total = cols * rows * layers.length;

  for (const layer of layers) {
    const jobs = [];
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let ty = ty0; ty <= ty1; ty++) {
        jobs.push((async () => {
          const img = await loadImage(tileUrl(layer.url, z, tx, ty, layer.subdomains || 'abc'));
          done++;
          if (done % 12 === 0) opt.onProgress?.(`底圖合成 ${Math.round(done / total * 100)}%`);
          if (!img) { failed++; return; }
          g.globalAlpha = layer.opacity ?? 1;
          g.drawImage(img, (tx - tx0) * TILE, (ty - ty0) * TILE, TILE, TILE);
          g.globalAlpha = 1;
        })());
      }
    }
    await Promise.all(jobs);
  }

  // 精準裁切至 bbox 四邊
  const cropX = (fx0 - tx0) * TILE, cropY = (fy0 - ty0) * TILE;
  const cropW = (fx1 - fx0) * TILE, cropH = (fy1 - fy0) * TILE;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(cropW));
  out.height = Math.max(1, Math.round(cropH));
  const og = out.getContext('2d');
  og.imageSmoothingQuality = 'high';
  og.drawImage(big, cropX, cropY, cropW, cropH, 0, 0, out.width, out.height);

  // 與模型採用同一組換算式，確保底圖寬度與 SITE_BBOX 能 1:1 對位
  const mpd = metersPerDegree((bbox.north + bbox.south) / 2);
  const widthM = (bbox.east - bbox.west) * mpd.lon;
  const heightM = (bbox.north - bbox.south) * mpd.lat;

  return { canvas: out, zoom: z, widthM, heightM, pxPerM: out.width / widthM, failed };
}

/** 另存為 PNG Blob */
export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise(res => canvas.toBlob(res, type, quality));
}

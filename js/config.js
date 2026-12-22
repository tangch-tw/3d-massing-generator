/* =========================================================================
 * config.js  設定與常數
 * 3D 量體生成器 Massing Generator
 * 中國科技大學 規劃與設計學院 建築系
 * ========================================================================= */

export const APP = {
  name: '進階 3D 量體生成器',
  subtitle: 'Massing Generator｜BIM / 3D',
  version: 'v3.2',
};

/* ---------- 資料來源 ------------------------------------------------- */

export const SOURCES = {
  // OSM 向量資料：先用 OSM API 0.6（快且穩），失敗再退 Overpass 鏡像
  osmApi: 'https://api.openstreetmap.org/api/0.6/map.json',
  overpass: [
    'https://overpass-api.de/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ],
  // 地名搜尋雙引擎
  nominatim: 'https://nominatim.openstreetmap.org/search',
  photon: 'https://photon.komoot.io/api/',
  // 高程圖磚
  demTaiwan: 'https://osmhacktw.github.io/terrain-rgb/tiles/{z}/{x}/{y}.png', // 內政部 20m DTM，最高 z13
  demWorld: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', // 最高 z15
  demTaiwanMaxZoom: 13,
  demWorldMaxZoom: 14,
};

// 台灣本島與離島概略範圍，用來決定高程與地籍服務是否適用
export const TAIWAN_BBOX = { west: 118.1, south: 21.5, east: 122.1, north: 26.5 };

export function inTaiwan(lon, lat) {
  return lon >= TAIWAN_BBOX.west && lon <= TAIWAN_BBOX.east &&
         lat >= TAIWAN_BBOX.south && lat <= TAIWAN_BBOX.north;
}

/* ---------- 底圖 ------------------------------------------------------ */
/* 使用者可自行選擇 OSM 官方圖磚或國土測繪中心 EMAP，避免課堂集中使用時
   踩到 OSM 圖磚使用政策的流量限制。                                      */

export const BASEMAPS = {
  osm: {
    label: 'OSM 街道',
    note: 'OpenStreetMap 官方圖磚，使用政策限制較嚴，課堂集中操作建議改用通用電子圖',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    subdomains: 'abc',
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  },
  emap: {
    label: '通用電子圖',
    note: '內政部國土測繪中心 EMAP，免申請公開服務，建議作為課堂主力底圖',
    url: 'https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}',
    maxZoom: 20,
    attribution: '內政部國土測繪中心 NLSC',
  },
  emap2: {
    label: '電子地圖(灰)',
    note: '國土測繪中心 EMAP2 灰階版，作為底圖時套疊圖層較清楚',
    url: 'https://wmts.nlsc.gov.tw/wmts/EMAP2/default/GoogleMapsCompatible/{z}/{y}/{x}',
    maxZoom: 20,
    attribution: '內政部國土測繪中心 NLSC',
  },
  photo: {
    label: '正射航照',
    note: '國土測繪中心 PHOTO2 正射影像',
    url: 'https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}',
    maxZoom: 20,
    attribution: '內政部國土測繪中心 NLSC',
  },
  satellite: {
    label: '全球衛星',
    note: 'Esri World Imagery，海外基地使用',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 19,
    attribution: 'Esri, Maxar, Earthstar Geographics',
  },
};

/* ---------- 可套疊的地籍與分區圖層（國土測繪中心免申請 WMTS） --------- */

export const OVERLAYS = {
  LANDSECT: { label: '段籍圖', note: '地籍段界與地號範圍', url: 'https://wmts.nlsc.gov.tw/wmts/LANDSECT/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  nURBAN1:  { label: '都市計畫分區', note: '都市計畫土地使用分區', url: 'https://wmts.nlsc.gov.tw/wmts/nURBAN1/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  nURBAN2:  { label: '都計公共設施', note: '都市計畫公共設施用地', url: 'https://wmts.nlsc.gov.tw/wmts/nURBAN2/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  LUIMAP:   { label: '國土利用調查', note: '國土利用現況調查成果', url: 'https://wmts.nlsc.gov.tw/wmts/LUIMAP/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  LAND_OPENDATA: { label: '公有土地', note: '公有土地分布', url: 'https://wmts.nlsc.gov.tw/wmts/LAND_OPENDATA/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  BUILDX:   { label: '建物位置', note: '門牌建物位置圖', url: 'https://wmts.nlsc.gov.tw/wmts/BUILDX/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  Village:  { label: '村里界', note: '村里行政界線', url: 'https://wmts.nlsc.gov.tw/wmts/Village/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  CITY:     { label: '縣市界', note: '縣市行政界線', url: 'https://wmts.nlsc.gov.tw/wmts/CITY/default/GoogleMapsCompatible/{z}/{y}/{x}' },
  B5000:    { label: '五千分之一地形圖', note: '基本地形圖', url: 'https://wmts.nlsc.gov.tw/wmts/B5000/default/GoogleMapsCompatible/{z}/{y}/{x}' },
};

/* ---------- 3D 貼圖模式 ---------------------------------------------- */

export const TEXTURE_MODES = [
  { id: 'none',        label: '無',            layers: [] },
  { id: 'sync',        label: '同步 2D 圖層',  layers: null },           // 跟隨 2D 目前設定
  { id: 'photo',       label: '正射航照',      layers: ['photo'] },
  { id: 'photoSect',   label: '航照+段籍',     layers: ['photo', 'LANDSECT'] },
  { id: 'photoLand',   label: '航照+公地/建物', layers: ['photo', 'LAND_OPENDATA', 'BUILDX'] },
  { id: 'photoUrban',  label: '航照+都計分區', layers: ['photo', 'nURBAN1', 'nURBAN2'] },
  { id: 'satellite',   label: '全球衛星',      layers: ['satellite'] },
];

/* ---------- 七類資料圖層 ---------------------------------------------- */

export const DATA_LAYERS = [
  { id: 'roads',     label: '道路與公路高架', en: 'Roads',     note: '高速公路、街道、高架、人行道', on: true },
  { id: 'railways',  label: '軌道與捷運高架', en: 'Railways',  note: '捷運高架、高鐵、台鐵、輕軌',   on: true },
  { id: 'buildings', label: '建築物',         en: 'Buildings', note: '含樓高、中庭孔洞與坡地基礎',   on: true },
  { id: 'waterways', label: '水文資訊',       en: 'Waterways', note: '河流、湖泊、運河',             on: true },
  { id: 'landuse',   label: '土地利用',       en: 'Land Use',  note: '公園、綠地、住宅區',           on: true },
  { id: 'amenities', label: '設施與服務',     en: 'Amenities', note: '學校、醫院、公共設施',         on: false },
  { id: 'natural',   label: '自然特徵',       en: 'Natural',   note: '樹木、山峰、自然地景',         on: true },
];

/* ---------- 建模參數預設值 -------------------------------------------- */

export const MODEL_DEFAULTS = {
  levelHeight: 3.2,        // 無 height 標籤時，每層樓高（公尺）
  defaultLevels: 3,        // 無 levels 標籤時的預設層數
  defaultTreeHeight: 7,    // 樹木高度
  defaultTreeRadius: 3,    // 樹冠半徑
  bridgeLayerHeight: 6.0,  // 每一 layer 階層的抬升高度（高架橋）
  tunnelDepth: 6.0,        // 隧道下沉深度
  roadThickness: 0.35,     // 道路實體厚度
  rampLength: 40,          // 高架與平面銜接斜坡長度
  pierSpacing: 30,         // 橋墩間距
  pierSize: 1.6,           // 橋墩斷面邊長
  contourInterval: 5,      // 等高線間距（公尺）
  terrainGrid: 96,         // 地形網格解析度（每邊格數）
  laneWidth: 3.5,          // 無 width 標籤時，每車道寬度
};

/* ---------- 道路分級寬度（無 lanes / width 標籤時的預設值） ----------- */

export const ROAD_WIDTH = {
  motorway: 14, motorway_link: 7,
  trunk: 12, trunk_link: 6.5,
  primary: 11, primary_link: 6,
  secondary: 9, secondary_link: 5.5,
  tertiary: 7.5, tertiary_link: 5,
  unclassified: 6, residential: 6, living_street: 5,
  service: 4, track: 3.5,
  pedestrian: 5, footway: 2, path: 1.8, steps: 1.8, cycleway: 2.5,
  _default: 5,
};

export const RAIL_WIDTH = {
  rail: 5, light_rail: 4.5, subway: 5, tram: 4, monorail: 4,
  narrow_gauge: 3.5, funicular: 3.5, _default: 4.5,
};

/* ---------- DXF 圖層定義（顏色為 AutoCAD ACI 索引） -------------------- */

export const DXF_LAYERS = [
  { name: 'SITE_BBOX',        color: 1,   note: '擷取範圍外框，供 Revit 1:1 對位' },
  { name: 'SITE_BOUNDARY',    color: 2,   note: '使用者描繪之基地範圍' },
  { name: 'CADASTRAL',        color: 6,   note: '匯入之地籍線' },
  { name: 'CADASTRAL_TEXT',   color: 6,   note: '匯入之地號文字' },
  { name: 'BUILDINGS',        color: 7,   note: 'OSM 建築物輪廓' },
  { name: 'BUILDINGS_3D',     color: 8,   note: '建築物頂面輪廓（已含高程）' },
  { name: 'BUILDINGS_CUSTOM', color: 3,   note: '使用者補繪之建築物' },
  { name: 'TREES',            color: 82,  note: '樹木位置與樹冠' },
  { name: 'ROADS_EDGE',       color: 9,   note: '道路邊線' },
  { name: 'ROADS_CENTER',     color: 30,  note: '道路中心線' },
  { name: 'ROADS_BRIDGE',     color: 1,   note: '高架橋段' },
  { name: 'ROADS_TUNNEL',     color: 250, note: '隧道段' },
  { name: 'RAILWAYS_CENTER',  color: 5,   note: '軌道中心線' },
  { name: 'RAILWAYS_BRIDGE',  color: 4,   note: '軌道高架段' },
  { name: 'WATER',            color: 141, note: '水域與水道' },
  { name: 'LANDUSE',          color: 94,  note: '土地利用分區' },
  { name: 'AMENITY',          color: 211, note: '設施與服務' },
  { name: 'TERRAIN',          color: 33,  note: '地形網格（3DFACE）' },
  { name: 'CONTOUR',          color: 43,  note: '等高線' },
  { name: 'CONTOUR_INDEX',    color: 32,  note: '計曲線' },
];

/* ---------- 精選地標 -------------------------------------------------- */

export const LANDMARKS = [
  { name: '中國科技大學 台北校區', lon: 121.5505, lat: 24.9930, size: 500 },
  { name: '中國科技大學 新竹校區', lon: 120.9955, lat: 24.7760, size: 500 },
  { name: '台北 信義計畫區 / 台北 101', lon: 121.5645, lat: 25.0339, size: 500 },
  { name: '台北 大稻埕歷史街區', lon: 121.5100, lat: 25.0556, size: 350 },
  { name: '台北 艋舺龍山寺', lon: 121.4999, lat: 25.0372, size: 350 },
  { name: '台北 南港轉運站 / 車站特定區', lon: 121.6070, lat: 25.0530, size: 500 },
  { name: '新北 淡水老街與渡船頭', lon: 121.4397, lat: 25.1697, size: 350 },
  { name: '桃園 中路重劃區', lon: 121.2940, lat: 24.9830, size: 500 },
  { name: '台中 歌劇院 / 七期', lon: 120.6400, lat: 24.1620, size: 500 },
  { name: '台南 美術館二館 / 府中街', lon: 120.2050, lat: 22.9900, size: 350 },
  { name: '高雄 85 大樓 / 亞洲新灣區', lon: 120.3003, lat: 22.6115, size: 500 },
  { name: '高雄 駁二藝術特區', lon: 120.2820, lat: 22.6200, size: 350 },
  { name: '基隆 正濱漁港', lon: 121.7720, lat: 25.1420, size: 350 },
  { name: '宜蘭 羅東文化工場', lon: 121.7680, lat: 24.6790, size: 350 },
  { name: '花蓮 太魯閣口', lon: 121.6200, lat: 24.1580, size: 800 },
];

/* ---------- 官方地籍與使用分區圖台 ------------------------------------ */
/* lon/lat 為該轄區概略中心，用來依目前基地位置排序。scope='all' 為全國通用 */

export const CADASTRAL_PORTALS = [
  {
    name: '國土測繪圖資服務雲', scope: 'all', region: '全國通用',
    tags: ['地籍圖', '分區', '正射'],
    note: '直接帶入目前經緯度定位至內政部官方圖台，可開啟地籍圖與查詢地號',
    url: (lon, lat) => `https://maps.nlsc.gov.tw/go/${lon.toFixed(6)}/${lat.toFixed(6)}`,
    direct: true,
  },
  {
    name: '地籍圖資網路便民服務系統', scope: 'all', region: '全國通用',
    tags: ['內政部地籍查詢'],
    note: '全國 22 縣市地段地號查詢、地籍位置檢視與門牌地籍定位',
    url: () => 'https://easymap.land.moi.gov.tw/',
  },
  {
    name: '全國土地使用分區查詢系統', scope: 'all', region: '全國通用',
    tags: ['國土署使用分區'],
    note: '內政部國土署官方都市計畫與非都市土地使用分區查詢平台',
    url: () => 'https://landuse.ngis.gov.tw/',
  },
  {
    name: '臺北市都市計畫整合查詢系統', scope: 'city', region: '臺北市',
    lon: 121.5637, lat: 25.0375, tags: ['都計分區', '土管'],
    note: '臺北市都市發展局 UPIS 都市計畫圖資與土地使用分區管制查詢',
    url: () => 'https://webgis.udd.gov.taipei/upis_v2/',
  },
  {
    name: '臺北市百年歷史地圖', scope: 'city', region: '臺北市',
    lon: 121.5637, lat: 25.0375, tags: ['歷史地圖', '基地沿革'],
    note: '套疊各年代地形圖與航照，查基地歷史紋理與聚落演變',
    url: () => 'https://historic-map.taipei.gov.tw/',
  },
  {
    name: '新北市政府地理資訊圖資雲', scope: 'city', region: '新北市',
    lon: 121.4628, lat: 25.0124, tags: ['地籍圖', '都計分區'],
    note: '新北市地籍、都市計畫分區、地形與航照整合查詢平台',
    url: () => 'https://map.ntpc.gov.tw/',
  },
  {
    name: '桃園市地理資訊圖台', scope: 'city', region: '桃園市',
    lon: 121.3010, lat: 24.9930, tags: ['地籍圖', '都計分區'],
    note: '桃園市地政與都市計畫圖資查詢',
    url: () => 'https://lotto.tycg.gov.tw/',
  },
  {
    name: '臺中市都市計畫地理資訊系統', scope: 'city', region: '臺中市',
    lon: 120.6736, lat: 24.1477, tags: ['都計分區', '地籍圖'],
    note: '臺中市都市發展局都市計畫與地籍套繪查詢',
    url: () => 'https://lohas.taichung.gov.tw/webgis/',
  },
  {
    name: '臺南市地理資訊整合查詢系統', scope: 'city', region: '臺南市',
    lon: 120.2270, lat: 22.9999, tags: ['地籍圖', '都計分區'],
    note: '臺南市地政局地籍、都市計畫與航照圖資查詢',
    url: () => 'https://landmap.tainan.gov.tw/',
  },
  {
    name: '高雄地籍圖資服務網', scope: 'city', region: '高雄市',
    lon: 120.3014, lat: 22.6273, tags: ['地籍圖', '分區', '街廓'],
    note: '高雄市政府地政局便民地籍圖資、地段地號與都計分區查詢系統',
    url: () => 'https://gisdawh.kcg.gov.tw/landeasy/',
  },
];

/* ---------- 範圍尺寸快捷鍵 -------------------------------------------- */

export const SIZE_PRESETS = [150, 300, 500, 800, 1000];
export const SIZE_MIN = 100;
export const SIZE_MAX = 2000;

/* ---------- 3D 渲染配色 ----------------------------------------------- */

export const PALETTE = {
  white: {           // 清爽白模
    building: 0xe8e4dc, buildingTop: 0xf3f0ea, custom: 0xd8e8dd,
    road: 0xcfcac1, bridge: 0xbdb7ac, tunnel: 0x9a948a,
    rail: 0xb8b2a6, railBridge: 0xa8a296,
    water: 0xd3e2ea, landuse: 0xdfe6d8, amenity: 0xe6dfea,
    tree: 0xcfd9c4, terrain: 0xeceae4, ground: 0xf7f5f0,
  },
  color: {           // 圖層分色
    building: 0xc9c2b4, buildingTop: 0xd8d2c5, custom: 0x2c6b55,
    road: 0x8a8378, bridge: 0xb3523f, tunnel: 0x5c564c,
    rail: 0x1b4f72, railBridge: 0x2b6f9c,
    water: 0x7fb3cc, landuse: 0x9cbb86, amenity: 0xa98fb5,
    tree: 0x6f9e63, terrain: 0xd9cfbd, ground: 0xf0ece3,
  },
};

# 3D 量體生成器　Massing Generator

中國科技大學　規劃與設計學院　建築系　建築設計課程教學工具

選取基地範圍後擷取 OpenStreetMap 向量資料與地形高程，於瀏覽器內建立真實街廓的 3D 量體，並輸出可直接進入 Revit、Rhino、SketchUp、Blender 與 QGIS 的檔案。全部運算在瀏覽器端完成，無後端、無資料庫、無需金鑰。

---

## 一、部署方式

1. 在 GitHub 建立新的 repository（建議命名 `massing-generator`）。
2. 將本資料夾內所有檔案（含 `vendor/` 目錄）上傳至 repository 根目錄。
3. 進入 Settings → Pages，Source 選 `Deploy from a branch`，Branch 選 `main` 與 `/ (root)`，儲存。
4. 約一分鐘後即可由 `https://<帳號>.github.io/<repo 名稱>/` 開啟。

必須透過 http 或 https 開啟。直接以 `file://` 開啟本機 `index.html` 會因瀏覽器對 ES 模組的安全限制而無法運作。

---

## 二、檔案結構

```
index.html              主頁面
css/style.css           樣式（配色與字體比照建築設計課程法規導航頁）
js/config.js            資料來源、圖層、地籍圖台、精選地標與建模預設值
js/util.js              坐標轉換（WGS84 / TWD97 TM2）、圖磚運算、幾何工具
js/data.js              OSM 向量資料擷取與正規化
js/terrain.js           地形高程、等高線與坡地貼合
js/build.js             由 OSM 要素建立立體模型描述
js/scene.js             three.js 3D 場景與渲染
js/map2d.js             Leaflet 2D 地圖、套疊與描繪
js/dxf.js               DXF 寫出器（AC1015）
js/geojson.js           GeoJSON 輸出
js/tiles.js             圖磚合成與對位底圖
js/importers.js         圖資 DXF / GeoJSON 與實測高程匯入（地籍、分區、山坡地、等高線）
js/app.js               主程式與介面接線
vendor/                 three.js、Leaflet、proj4（隨 repo 一併提供）
```

`vendor/` 目錄刻意不使用外部 CDN。校園網路若阻擋外站，工具仍可正常運作。

---

## 三、資料來源

| 用途 | 來源 | 備註 |
|---|---|---|
| 向量資料 | OpenStreetMap API 0.6 | 主要來源，約五至八秒回應 |
| 向量資料備援 | Overpass API 四個鏡像 | 主來源失敗或節點過多時自動切換 |
| 地名搜尋 | Nominatim 與 Photon | 雙引擎，前者失敗自動改用後者 |
| 台灣地形 | 內政部 20m DTM（terrain RGB 圖磚） | 最高 z13，約 17 公尺解析度，即該 DTM 原生精度 |
| 海外地形 | AWS Terrarium | 最高 z15 |
| 電子地圖、正射航照 | 內政部國土測繪中心 WMTS | EMAP、EMAP2、PHOTO2 |
| 地籍與分區套疊 | 內政部國土測繪中心 WMTS | LANDSECT、nURBAN1、nURBAN2、LUIMAP、LAND_OPENDATA、BUILDX、Village、CITY、B5000 |
| 全球衛星影像 | Esri World Imagery | 海外基地使用 |

底圖預設為國土測繪中心通用電子圖。OpenStreetMap 官方圖磚有使用政策流量限制，整班同時操作時建議維持預設。

---

## 四、匯出格式

### DXF（AC1015 / R2000）

單位鎖定為公尺（`$INSUNITS = 6`）。可選擇以基地中心為原點，或輸出 TWD97 TM2 絕對坐標。

圖層：`SITE_BBOX`、`SITE_BOUNDARY`、`CADASTRAL`、`CADASTRAL_TEXT`、`ZONING`、`ZONING_TEXT`、`SLOPELAND`、`SLOPELAND_TEXT`、`CONTOUR_IMPORT`、`CONTOUR_IMPORT_TEXT`、`BUILDINGS`、`BUILDINGS_3D`、`BUILDINGS_CUSTOM`、`TREES`、`ROADS_EDGE`、`ROADS_CENTER`、`ROADS_BRIDGE`、`ROADS_TUNNEL`、`RAILWAYS_CENTER`、`RAILWAYS_BRIDGE`、`WATER`、`LANDUSE`、`AMENITY`、`TERRAIN`、`CONTOUR`、`CONTOUR_INDEX`。

其中 `ZONING`、`SLOPELAND`、`CONTOUR_IMPORT` 為匯入圖資所產生，`CONTOUR_IMPORT` 的每條線保留原始高程（DXF group code 38）。

### 對位底圖 PNG

精準裁切至 `SITE_BBOX` 四邊，檔名標示實際公尺寬高。Revit 匯入影像後將寬度設為檔名所標數值，四邊即與 `SITE_BBOX` 1:1 套合。

### GLB、OBJ

輸出目前 3D 預覽的量體、地形、道路與樹木，單位公尺，原點為基地中心。

### GeoJSON

WGS84 經緯度，含建物高度、樓層、道路寬度與橋隧屬性，可直接載入 QGIS 與 ArcGIS。

---

## 五、圖資匯入

「台灣地籍圖系統與向量匯入」面板可載入 DXF 或 GeoJSON，匯入前先在「資料類型」選定下列之一：

| 資料類型 | DXF 圖層 | 用途 |
|---|---|---|
| 地籍圖 | `CADASTRAL` | 地段界與地號標註 |
| 都市計畫分區 | `ZONING` | 土地使用分區界線 |
| 公告山坡地範圍 | `SLOPELAND` | 山坡地建築專章檢討 |
| 等高線 | `CONTOUR_IMPORT` | 帶高程值，可作為地形來源 |

匯入後面板會回報三件事，用來及早發現載錯檔案：坐標系統的辨識結果、檔案涵蓋範圍與目前基地框是否重疊及中心相距多少公尺、以及高程值域。範圍不重疊時該行以紅字顯示。

等高線含高程值時會出現「以匯入的等高線作為地形來源」按鈕。按下後以等高線上的點內插成高程面，取代圖磚 DTM，再按「擷取資料與建模」即可重新產生地形。等高線的高程讀取同時支援 LWPOLYLINE 的固定高程（group code 38）與 3D POLYLINE 的逐點 Z 值。

圖資來源可為地政或測量單位的成果，亦可為各縣市開放資料平臺釋出的 CAD 檔。無論來源為何，正式的分區認定、地籍界線與法規檢討，仍應以主管機關公告書圖為準。

---

## 六、圖面視角與量體指標

### 平面、立面與剖面

3D 預覽左下角除原有的等角鳥瞰、街景人眼之外，加入平面與南、東、北、西四向立面。這五個視角一律改用正投影相機，不用透視，理由是建築圖面要量得出尺寸，透視會讓同一尺寸的構件近大遠小。平面視角的上方固定朝北。

剖切列提供三種狀態。「水平剖切」移除切面以上的部分，相當於平面圖的切線；「垂直剖切」沿目前視線方向切，移除近側，相當於剖面圖的剖線，切面會隨視角轉動，因此看哪一面就剖哪一面。切面位置以滑桿控制，旁邊標出實際公尺數：水平剖切標示相對基地中心高程的高度，垂直剖切標示距基地中心的距離。

### 量體指標

建模完成後，右下角列出擷取範圍內的現況密度指標：建物底面積、推估樓地板面積、量體體積、平均高度、範圍建蔽率與範圍容積率。樓層數缺漏的建物以層高回推，回推的棟數與比例一併標出。

這些數字是由 OSM 或 LOD1 的輪廓與高度推估的現況值，供基地分析引用，**不是地政或建管的法定數值**，不得作為容積檢討或申請文件的依據。

### 資料來源與效力

左上角「資料效力」按鈕列出各類資料的來源，以及有沒有納入指標計算。建物、地形會標為已納入計算；匯入的段籍、都市計畫分區與公告山坡地範圍僅供套疊定位，標為未納入計算；匯入的等高線若已按下「以匯入的等高線作為地形來源」，則轉為已納入計算。

同一個圖層在不同用途下效力並不相同，不標出來，使用者容易把只供定位的圖層當成已納入分析。

---

## 七、高程基準

本地原點模式下，模型的 Z = 0 對應基地中心點的地面高程。該點實際海拔於匯出後的提示訊息中顯示，GeoJSON 則記於 `metadata.elevation_datum_m`。TWD97 模式直接輸出絕對海拔。

---

## 八、已知限制

1. 建物高度取自 OSM 的 `height` 或 `building:levels` 標籤。台灣的 OSM 建物標高資料並不完整，無標籤者以預設層數推估，可於進階建模參數調整，或以「補繪建物」自行補上。
2. 內政部 20m DTM 的 terrain RGB 圖磚由第三方開源專案轉製，並非官方服務，可能停止維護。屆時可改以「匯入實測高程」載入官方 DTM 檔案，或以「匯入圖資」載入等高線 DXF 後按「以匯入的等高線作為地形來源」，兩者皆不依賴該圖磚。
3. 高架橋的斜坡銜接依 OSM 的 `bridge`、`tunnel` 與 `layer` 標籤推算，屬示意性質，不等同實際道路縱斷面。
4. 匯入圖資的坐標系統以數值範圍自動辨識，僅支援 TWD97 TM2 與 WGS84。TWD67 坐標需先行轉換。
5. 公告山坡地範圍的來源資料不含新北市、桃園市、臺中市、臺南市、高雄市，這五市請以各該市政府公告為準。
6. 匯入的等高線內插成地形後，精度不會優於原始等高線本身；由 20 公尺網格 DTM 產製者，仍屬規劃參考等級，非實測成果。
7. 量體指標的樓地板面積是以「底面積乘樓層數」推估，未扣除樓梯間、陽台與公共設施，也未區分使用分區，與建築執照上的樓地板面積不會一致。
8. 本工具不計算風場。畫面上沒有任何繞流、風速比或行人風舒適度的結果，相關檢討需另以 CFD 工具辦理。

---

## 九、授權與致謝

地圖資料 © OpenStreetMap contributors（ODbL）。圖磚服務為內政部國土測繪中心免申請公開服務。three.js、Leaflet 與 proj4 依其原授權條款隨附於 `vendor/` 目錄。

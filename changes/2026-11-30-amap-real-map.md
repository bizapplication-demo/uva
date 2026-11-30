# 2026-11-30 态势页真地图改造（高德 · 雪象站锚点）

- 用户拍板：高德 JS API 2.0；只换态势页主图；默认卫星+路网、可切街道/深色；
  只展示不绘制；锚点深圳地铁 10 号线雪象站；纯个人演示。文字稿真源：
  goals/uva/files/UVA-真地图改造文字稿-v0.1.md（用户已审全批）。
- 坐标：全部演示坐标整体平移 Δlng=-0.3082, Δlat=-0.4979 到 GCJ-02 新锚点
  （雪象站 114.0788, 22.6571）；seed.js / schema 改新坐标与新命名
  （雪象演示区、机巢 站南/站东/站北、站南/站东/站北航线名）。
- 存量库：新增 scripts/migrate-map-xuexiang.js（幂等平移+改名，含 org code
  HZ-DEMO→SZ-DEMO），本地 dev 库已实跑验证（二次运行正确跳过）。
- simulator：限飞接近告警写死阈值 114.394 → 114.0858（新限飞区西界 114.0898 前 0.004）。
- 前端：public/index.html 加 #amap 容器、图层菜单（卫星/街道/深色）、指北按钮 id、
  图例改高德口径、先加载 /uva/amap-config.js；app.js 新增高德模块（覆盖物：
  无人机 Marker+标签+朝向旋转、机巢 Marker、围栏 Polygon+Text、航线/轨迹 Polyline、
  选中圈；SSE 1Hz moveTo 平滑移动）；加载失败/超时 8s/无 Key 时自动回退 Canvas 示意图
  并显示提示行。style.css 加地图容器与标记样式，高德 Logo/版权不遮挡。
- 与文字稿的一处实现修正：BOUNDS 未拆分——规划/回放页画的也是同一批航线坐标，
  拆分保留旧值反而会把两页带偏；改为三处共用平移后的同一组 BOUNDS，渲染与改前一致。
- 服务端：src/config.js 加 amap 配置（AMAP_JS_KEY / AMAP_SERVICE_HOST 环境变量）；
  server.js 加免鉴权 GET /uva/amap-config.js 只下发公开 Key 与代理地址，jscode 不经此接口。
  nginx 代理模板 docs/amap-nginx-proxy.conf.example（jscode 只落服务器配置，不入仓）。
- 验证：本地 dev 冒烟 7/7；config 接口返回正确；全新空库种子落点与文字稿坐标表逐点一致；
  已迁移库设备在新航线上实时推进正常。
- 待办（等用户给 Key/jscode）：线上 uva.service 注入 AMAP_JS_KEY、app 站点 nginx 加
  _AMapService 代理段、线上库跑迁移脚本、公网复验真图（锚点目视校准/图层三档/兜底演练）。

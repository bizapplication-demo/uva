'use strict';
// 一次性迁移: 把存量库的全部演示坐标从旧「惠州演示区」平移到新锚点「深圳雪象站」,
// 并同步改名口径。偏移 Δlng=-0.3082, Δlat=-0.4979 (旧中心 114.387,23.155 -> 新锚点 GCJ-02 114.0788,22.6571)。
// 幂等: 以机巢 A 的经度判断是否已迁移 (>=114.06 且 <114.08 视为已迁移), 已迁移直接退出。
// 用法: UVA_ENV=dev node scripts/migrate-map-xuexiang.js  (test 同理, 走同一存储层)
const { openStore } = require('../src/db');
const { config } = require('../src/config');
const DLNG = -0.3082, DLAT = -0.4979;
const RENAMES = [
  ['惠州演示区指挥中心', '雪象演示区指挥中心'], ['惠州演示区（虚构）', '深圳雪象演示区（模拟）'],
  ['惠州演示区巡检项目', '雪象演示区巡检项目'], ['湖畔生态巡查项目', '站东片区巡查项目'],
  ['机巢 A · 南门', '机巢 A · 雪象站南'], ['机巢 B · 湖畔', '机巢 B · 雪象站东'], ['机巢 C · 北岗', '机巢 C · 雪象站北'],
  ['南门', '站南'], ['湖畔', '站东'], ['北岗', '站北'], ['演示限飞区（虚构）', '演示限飞区（模拟）'], ['HZ-DEMO', 'SZ-DEMO'],
];
async function main() {
  const store = await openStore(config);
  const dockA = await store.prepare('SELECT lng FROM docks WHERE id=1').get();
  if (!dockA) { console.log('no docks, nothing to migrate'); return; }
  if (dockA.lng > 114.06 && dockA.lng < 114.08) { console.log('already migrated (dockA lng=' + dockA.lng + '), skip'); return; }
  const shift = (v) => Math.round((v + 0) * 10000) / 10000;
  for (const t of ['docks', 'devices']) {
    const rows = await store.prepare(`SELECT id,lng,lat FROM ${t}`).all();
    for (const r of rows) {
      if (r.lng == null) continue;
      await store.prepare(`UPDATE ${t} SET lng=?, lat=? WHERE id=?`).run(shift(r.lng + DLNG), shift(r.lat + DLAT), r.id);
    }
    console.log(t, 'shifted', rows.length);
  }
  const shiftJSON = (txt, isPairs) => {
    const arr = JSON.parse(txt);
    if (isPairs) return JSON.stringify(arr.map(([a, b]) => [shift(a + DLNG), shift(b + DLAT)]));
    return JSON.stringify(arr.map((w) => ({ ...w, lng: shift(w.lng + DLNG), lat: shift(w.lat + DLAT) })));
  };
  for (const w of await store.prepare('SELECT id,waypoints FROM waylines').all())
    await store.prepare('UPDATE waylines SET waypoints=? WHERE id=?').run(shiftJSON(w.waypoints, false), w.id);
  for (const f of await store.prepare('SELECT id,polygon FROM fences').all())
    await store.prepare('UPDATE fences SET polygon=? WHERE id=?').run(shiftJSON(f.polygon, true), f.id);
  for (const fl of await store.prepare('SELECT id,track FROM flights WHERE track IS NOT NULL').all()) {
    try { await store.prepare('UPDATE flights SET track=? WHERE id=?').run(shiftJSON(fl.track, false), fl.id); } catch { /* track 格式异常跳过 */ }
  }
  // 改名: 对含旧名的文本列逐表替换
  const textCols = [['orgs', 'name'], ['orgs', 'region'], ['orgs', 'code'], ['docks', 'name'], ['waylines', 'name'], ['waylines', 'description'], ['fences', 'name'], ['missions', 'name'], ['flights', 'mission_name'], ['flights', 'project_name'], ['flights', 'dock_name'], ['alerts', 'content']];
  for (const [t, c] of textCols) {
    const rows = await store.prepare(`SELECT id, ${c} AS v FROM ${t}`).all();
    for (const r of rows) {
      if (!r.v) continue; let v = r.v;
      for (const [a, b] of RENAMES) v = v.split(a).join(b);
      if (v !== r.v) await store.prepare(`UPDATE ${t} SET ${c}=? WHERE id=?`).run(v, r.id);
    }
  }
  console.log('migration done');
}
main().catch((e) => { console.error(e); process.exit(1); });

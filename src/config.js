'use strict';
// 环境配置 —— UVA_ENV:
//   dev (默认): 本地开发, SQLite, 零外部依赖, 不连任何中间件。
//   test:       连腾讯云 ecs-tx 中间件栈 (经 Tailscale 100.64.128.87):
//               PostgreSQL(存储) + Redis(缓存) + RocketMQ(事件) + EMQX/MQTT(遥测)。
// 配置来源: 环境变量 > 仓库根 .env.<UVA_ENV> 文件 (不入仓, 模板见 .env.test.example)。
const fs = require('node:fs');
const path = require('node:path');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const i = t.indexOf('=');
    const k = t.slice(0, i).trim();
    if (!(k in process.env)) process.env[k] = t.slice(i + 1).trim();
  }
}

const mode = process.env.UVA_ENV || 'dev';
const ROOT = path.join(__dirname, '..');
loadEnvFile(path.join(ROOT, `.env.${mode}`));
loadEnvFile(path.join(ROOT, '.env'));

const TX = '100.64.128.87'; // ecs-tx 的 tailnet 地址
const config = {
  mode,
  isTest: mode === 'test',
  port: parseInt(process.env.PORT || '8734', 10),
  pg: {
    host: process.env.PGHOST || TX,
    port: parseInt(process.env.PGPORT || '5432', 10),
    database: process.env.PGDATABASE || 'app',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || '',
  },
  redis: {
    host: process.env.REDIS_HOST || TX,
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD || '',
  },
  amap: {
    // 高德真地图 (态势页): Key 由服务端环境变量注入前端, 不入仓; jscode 只放 nginx 代理配置, 不经本服务
    key: process.env.AMAP_JS_KEY || '',
    serviceHost: process.env.AMAP_SERVICE_HOST || 'https://app.outofwork.cn/_AMapService',
  },
  mqtt: {
    url: process.env.MQTT_URL || `mqtt://${TX}:1883`,
  },
};
module.exports = { config };

'use strict';
// test 环境基础设施接入: Redis(缓存 + Streams 轻量消息队列) / EMQX-MQTT(遥测通道),
// 全部连腾讯云 ecs-tx 中间件栈 (经 Tailscale)。仅在 UVA_ENV=test 时加载。
// 设计原则: 任一组件连不上只降级并在 health 里标 down, 不拖垮主服务;
// 驱动均为 optionalDependencies, dev 环境零依赖、不加载本模块。
//
// 消息走 Redis Streams (2026-11-30 定, 取代 RocketMQ):
//   stream 键 mq:uva-events (mq: 前缀与缓存键隔离), 无 TTL, XADD 时 MAXLEN ~1000 修剪;
//   服务端淘汰策略为 volatile-lru (只淘汰带 TTL 的缓存键), stream 不会被内存淘汰冲掉。
//   消费用消费组 XREADGROUP + XACK; 阻塞读用独立连接 (duplicate), 不堵缓存连接。
const os = require('node:os');

const STREAM = 'mq:uva-events';
const GROUP = 'uva-events-consumer';
const CONSUMER = `uva-${os.hostname()}`;

function timeout(p, ms, msg) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Infra {
  constructor(config) {
    this.config = config;
    this.status = { redis: 'down', streams: 'down', mqtt: 'down' };
    this.counters = { mqSent: 0, mqReceived: 0, mqttSent: 0, mqttReceived: 0, cacheHit: 0, cacheMiss: 0 };
    this.closed = false;
  }

  health() {
    return { ...this.status, counters: { ...this.counters } };
  }

  async connect() {
    await Promise.allSettled([this._connectRedis(), this._connectMqtt()]);
    if (this.status.redis === 'up') await this._connectStreams();
    return this.health();
  }

  async _connectRedis() {
    try {
      const { createClient } = require('redis');
      const c = this.config.redis;
      this.redisClient = createClient({
        socket: { host: c.host, port: c.port, connectTimeout: 5000 },
        password: c.password || undefined,
      });
      this.redisClient.on('error', () => { this.status.redis = 'down'; });
      this.redisClient.on('ready', () => { this.status.redis = 'up'; });
      // node-redis 默认无限重连, connect() 可能永不返回 —— 用超时赛跑兜底, 连不上先标 down,
      // 之后重连成功时 'ready' 事件会把状态翻回 up。
      await timeout(this.redisClient.connect(), 8000, 'redis connect timeout');
      this.status.redis = 'up';
    } catch (e) {
      this.status.redis = 'down';
      console.error('[infra] redis down:', e.message);
    }
  }

  async _connectStreams() {
    try {
      this.mqClient = this.redisClient.duplicate();
      this.mqClient.on('error', () => { this.status.streams = 'down'; });
      await timeout(this.mqClient.connect(), 8000, 'streams connect timeout');
      try {
        await this.mqClient.xGroupCreate(STREAM, GROUP, '0', { MKSTREAM: true });
      } catch (e) {
        if (!String(e && e.message).includes('BUSYGROUP')) throw e;
      }
      this.status.streams = 'up';
      this._consumeLoop();
    } catch (e) {
      this.status.streams = 'down';
      console.error('[infra] streams down:', e.message);
    }
  }

  async _consumeLoop() {
    while (!this.closed && this.mqClient) {
      try {
        const res = await this.mqClient.xReadGroup(
          GROUP, CONSUMER, [{ key: STREAM, id: '>' }], { COUNT: 5, BLOCK: 5000 }
        );
        if (!res) continue;
        for (const s of res) {
          for (const entry of s.messages) {
            this.counters.mqReceived++;
            console.log('[infra] streams event:', String(entry.message.data || '').slice(0, 140));
            await this.mqClient.xAck(STREAM, GROUP, entry.id);
          }
        }
      } catch {
        if (!this.closed) await sleep(1000);
      }
    }
  }

  async _connectMqtt() {
    try {
      const mqtt = require('mqtt');
      this.mqttClient = mqtt.connect(this.config.mqtt.url, { connectTimeout: 8000, reconnectPeriod: 5000 });
      this.mqttClient.on('connect', () => {
        this.status.mqtt = 'up';
        this.mqttClient.subscribe(['uva/telemetry', 'uva/alerts']);
      });
      this.mqttClient.on('close', () => { this.status.mqtt = 'down'; });
      this.mqttClient.on('message', () => { this.counters.mqttReceived++; });
      await timeout(new Promise((resolve, reject) => {
        this.mqttClient.once('connect', resolve);
        this.mqttClient.once('error', reject);
      }), 10000, 'mqtt connect timeout');
      this.status.mqtt = 'up';
    } catch (e) {
      this.status.mqtt = 'down';
      console.error('[infra] mqtt down:', e.message);
    }
  }

  // ---- 业务侧钩子 (fire-and-forget, 内部吞异常) ----

  // 每秒遥测: 写 Redis 最新快照 + 发 MQTT uva/telemetry (前端 SSE 仍是主通道, 这里是对外通道验证)
  onTelemetry(payload) {
    if (this.redisClient && this.status.redis === 'up') {
      this.redisClient.set('uva:telemetry:latest', JSON.stringify(payload)).catch(() => {});
    }
    if (this.mqttClient && this.status.mqtt === 'up') {
      try { this.mqttClient.publish('uva/telemetry', JSON.stringify(payload)); this.counters.mqttSent++; } catch { /* ignore */ }
    }
  }

  // 模拟引擎事件: 转 Redis Streams mq:uva-events; 告警另发 MQTT uva/alerts
  onEvent(evt) {
    this.sendEvent({ kind: 'simulator-event', ...evt });
    if (evt.kind === 'alert' && this.mqttClient && this.status.mqtt === 'up') {
      try { this.mqttClient.publish('uva/alerts', JSON.stringify(evt)); } catch { /* ignore */ }
    }
  }

  // XADD 一条领域事件 (stream 无 TTL, MAXLEN ~1000 近似修剪防无限增长)
  async sendEvent(obj) {
    if (!this.redisClient || this.status.streams !== 'up') return;
    try {
      await this.redisClient.xAdd(
        STREAM, '*', { data: JSON.stringify(obj) },
        { TRIM: { strategy: 'MAXLEN', strategyModifier: '~', threshold: 1000 } }
      );
      this.counters.mqSent++;
    } catch { /* ignore */ }
  }

  async cacheGet(key) {
    if (!this.redisClient || this.status.redis !== 'up') return null;
    try {
      const v = await this.redisClient.get(key);
      if (v) { this.counters.cacheHit++; return JSON.parse(v); }
      this.counters.cacheMiss++;
    } catch { /* ignore */ }
    return null;
  }

  async cacheSet(key, obj, ttlSec) {
    if (!this.redisClient || this.status.redis !== 'up') return;
    try { await this.redisClient.set(key, JSON.stringify(obj), { EX: ttlSec }); } catch { /* ignore */ }
  }

  async close() {
    this.closed = true;
    try { this.mqttClient?.end(true); } catch { /* ignore */ }
    try { await this.mqClient?.quit(); } catch { /* ignore */ }
    try { await this.redisClient?.quit(); } catch { /* ignore */ }
  }
}

module.exports = { Infra, STREAM, GROUP };

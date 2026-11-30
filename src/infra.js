'use strict';
// test 环境基础设施接入: Redis(缓存) / RocketMQ(领域事件) / EMQX-MQTT(遥测通道),
// 全部连腾讯云 ecs-tx 中间件栈 (经 Tailscale)。仅在 UVA_ENV=test 时加载。
// 设计原则: 任一组件连不上只降级并在 health 里标 down, 不拖垮主服务;
// 驱动均为 optionalDependencies, dev 环境零依赖、不加载本模块。
function timeout(p, ms, msg) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Infra {
  constructor(config) {
    this.config = config;
    this.status = { redis: 'down', rocketmq: 'down', mqtt: 'down' };
    this.counters = { mqSent: 0, mqReceived: 0, mqttSent: 0, mqttReceived: 0, cacheHit: 0, cacheMiss: 0 };
    this.closed = false;
  }

  health() {
    return { ...this.status, counters: { ...this.counters } };
  }

  async connect() {
    await Promise.allSettled([this._connectRedis(), this._connectMqtt(), this._connectRocketMq()]);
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

  async _connectRocketMq() {
    try {
      const { Producer, SimpleConsumer } = require('rocketmq-client-nodejs');
      const endpoints = this.config.rocketmq.endpoints;
      this.producer = new Producer({ endpoints });
      await timeout(this.producer.startup(), 20000, 'rocketmq producer startup timeout');
      this.consumer = new SimpleConsumer({
        consumerGroup: 'uva-events-consumer',
        endpoints,
        subscriptions: new Map().set('uva-events', '*'),
      });
      await timeout(this.consumer.startup(), 20000, 'rocketmq consumer startup timeout');
      this.status.rocketmq = 'up';
      this._consumeLoop();
    } catch (e) {
      this.status.rocketmq = 'down';
      console.error('[infra] rocketmq down:', e.message);
    }
  }

  async _consumeLoop() {
    while (!this.closed && this.consumer) {
      try {
        const msgs = await this.consumer.receive(5);
        for (const m of msgs) {
          this.counters.mqReceived++;
          console.log('[infra] rocketmq event:', (m.body || '').toString().slice(0, 140));
          await this.consumer.ack(m);
        }
      } catch {
        await sleep(1000);
      }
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

  // 模拟引擎事件: 转 RocketMQ uva-events; 告警另发 MQTT uva/alerts
  onEvent(evt) {
    this.sendEvent({ kind: 'simulator-event', ...evt });
    if (evt.kind === 'alert' && this.mqttClient && this.status.mqtt === 'up') {
      try { this.mqttClient.publish('uva/alerts', JSON.stringify(evt)); } catch { /* ignore */ }
    }
  }

  async sendEvent(obj) {
    if (!this.producer || this.status.rocketmq !== 'up') return;
    try {
      await this.producer.send({ topic: 'uva-events', tag: 'uva', body: Buffer.from(JSON.stringify(obj)) });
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
    try { await this.consumer?.shutdown(); } catch { /* ignore */ }
    try { await this.producer?.shutdown(); } catch { /* ignore */ }
    try { this.mqttClient?.end(true); } catch { /* ignore */ }
    try { await this.redisClient?.quit(); } catch { /* ignore */ }
  }
}

module.exports = { Infra };

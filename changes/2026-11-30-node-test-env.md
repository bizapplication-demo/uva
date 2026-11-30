# 2026-11-30 环境模式改造：dev=SQLite / test=PG+Redis+RocketMQ+MQTT（Node）

- 用户令回退上一版 Python 冒烟示例（已 git revert），改为在原 Node 代码里做环境切换：
  本地 dev 连 SQLite，test 连 tx 中间件栈（PG + RocketMQ + Redis + MQTT）。
- 改造内容：
  - `src/config.js`（新）：UVA_ENV=dev|test；test 的连接参数来自环境变量或根目录
    `.env.test`（不入仓，模板 `.env.test.example`），默认指向 tx tailnet 100.64.128.87。
  - `src/db.js`（重写）：统一 prepare 风格异步存储接口。dev=node:sqlite 同步实现包 async；
    test=pg Pool + 方言翻译（datetime('now'[,'±N unit'])→to_char(now()…)、?→$n、
    MAX(a,b)→GREATEST），时间列保持与 SQLite 相同的文本格式。`db/schema.pg.sql`（新）
    与 schema.sql 一一对应；种子播种后 fixSequences 推齐 identity 序列。
  - `db/seed.js`、`src/simulator.js`、`src/server.js`：全部改为 async 存储调用，逻辑与数据不变。
  - `src/infra.js`（新，仅 test 加载）：Redis 缓存 overview（3s）+ 每秒遥测快照；
    RocketMQ Producer 发领域事件（login/alert_ack/模拟引擎事件）到 uva-events、
    SimpleConsumer 同进程消费并打日志计数；MQTT 发布 uva/telemetry 与 uva/alerts 并订阅计数。
    任一组件不可用只降级、health 标 down，不拖垮主服务。驱动为 optionalDependencies
    （pg / redis / mqtt / rocketmq-client-nodejs），dev 仍零依赖。
  - health 接口新增 env / store / infra 字段；版本 0.2.0。
- 服务端配套：tx 中间件栈已加 RocketMQ Proxy 容器（gRPC 8081，仅绑 tailnet），
  Node 客户端（rocketmq-clients 的 gRPC 实现）经 Proxy 收发。
- 验证：本地 dev 模式全量冒烟 7/7 通过（test/smoke.js，含全新种子）；
  SQL 翻译器对全部特殊语句单测通过；test 模式在不可达端点下三组件 9 秒内标 down 不挂。
  test 模式对 tx 的实连由用户在 mini 上拉取后验证（本机出口代理会伪造连接、测不准）。

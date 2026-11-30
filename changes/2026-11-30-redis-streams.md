# 2026-11-30 消息层改 Redis Streams（停用 RocketMQ）

- 用户在主聊拍板：停掉 ecs-tx 上的 RocketMQ，Redis 同时做缓存与轻量消息队列。
- 服务端（infra 仓 ecs-tx/middleware）：namesrv/broker/proxy 三容器已停并移除
  （实测释放约 1.2G 内存，主机 available 1.2G→2.4G），compose 定义改为注释保留、
  数据目录未删，可恢复；Redis 淘汰策略 allkeys-lru → volatile-lru。
- UVA 改动（src/infra.js）：
  - 领域事件改走 Redis Streams：XADD 到 `mq:uva-events`（mq: 前缀与缓存键隔离，
    无 TTL，MAXLEN ~1000 近似修剪）；消费组 `uva-events-consumer` 以 XREADGROUP
    阻塞读（独立 duplicate 连接）+ XACK，同进程自发自收打日志计数。
  - health 字段 rocketmq → streams；移除 rocketmq-client-nodejs 依赖与
    ROCKETMQ_ENDPOINTS 配置；缓存仍用同一 Redis 实例（键前缀隔离）。
  - dev 模式（SQLite、零依赖）不变。
- 验证：本地 dev 冒烟 7/7；test 模式不可达端点下三组件（redis/streams/mqtt）
  8.9 秒内标 down 不挂；Streams 实连由用户在 mini 拉取后验证。

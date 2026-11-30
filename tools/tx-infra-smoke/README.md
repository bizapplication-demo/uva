# tx-infra-smoke：ecs-tx 中间件栈冒烟验证

一个小 Python 程序，从开发机经 **Tailscale** 连腾讯云 ecs-tx（节点名 `tx`，
`100.64.128.87`）上的中间件栈，把四项基础设施各做一遍真实动作并校验结果：

| 服务 | 端口 | 验证动作 |
|---|---|---|
| PostgreSQL 18 | 5432 | 建演示表 `smoke_events`（按机队数据规约：`updated_at` + 软删除 `deleted_at`、只增不删）→ 插入 → 查询 → 软删除 → 验证墓碑语义 |
| Redis 7 | 6379 | 带密码 PING、SET（带过期）/GET、TTL、INCR |
| RocketMQ 5.3 | 8081（Proxy gRPC） | 经 Proxy 发送一条消息到 `TxSmokeTopic`，再用 PushConsumer 消费到同一条 |
| EMQX 5.8（MQTT） | 1883 | 订阅 `smoke/test` 后发布一条，验证回环收到 |

服务端部署见 infra 仓 `ecs-tx/middleware/`（Docker Compose，全部端口只绑
tailnet IP，公网不暴露；RocketMQ 客户端走 5.x 的 Proxy gRPC 协议，
经典 remoting 端口 9876/10911 供服务端与工具使用）。

## 运行（在 mini 上）

```sh
git pull
cd tools/tx-infra-smoke
cp .env.example .env   # 填入密码：PG/Redis 密码在 tx 的 /srv/middleware/.env
./run.sh               # 首次自动建 .venv 并装依赖
```

预期结尾：

```
结果：4/4 通过
```

单项失败会打印异常并继续其余项，退出码非 0。`.env` 与 `.venv` 已在
`.gitignore` 中，不入仓。

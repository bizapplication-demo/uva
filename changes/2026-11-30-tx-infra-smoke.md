# 2026-11-30 tx 基础设施冒烟示例（tools/tx-infra-smoke）

- 用户令：基于 ecs-tx 已上线的中间件栈（PG 18 / Redis 7 / RocketMQ 5.3 / EMQX 5.8，
  只绑 tailnet 100.64.128.87），写一个小示例程序验证数据库、缓存与消息，
  入 bizapplication-demo/uva 仓，用户在 mini 上拉取自行验证。
- 内容：`tools/tx-infra-smoke/`（Python，不进 UVA 主应用运行时）：
  - `smoke.py`：四项真实动作校验——PG 建表（按机队数据规约：updated_at+软删除）
    插查与墓碑语义；Redis 带密码读写/过期/自增；RocketMQ 经 Proxy(8081, gRPC)
    发一条并消费到同一条；EMQX MQTT 发布/订阅回环。
  - `requirements.txt` / `run.sh`（首跑自动建 venv 装依赖）/ `.env.example`
    （密码不入仓，取自 tx 的 /srv/middleware/.env）/ `README.md`。
- 服务端配套：tx 中间件栈已加 RocketMQ Proxy 容器（gRPC 8081，仅绑 tailnet），
  定义在 infra 仓 ecs-tx/middleware（见 infra 变更单 2026-11-29 的后续提交）。

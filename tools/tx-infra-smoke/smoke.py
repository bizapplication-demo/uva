#!/usr/bin/env python3
"""tx 基础设施冒烟验证：PostgreSQL / Redis / RocketMQ / MQTT(EMQX)。

从开发机（mini）经 Tailscale 连腾讯云 ecs-tx（100.64.128.87）的中间件栈，
逐项做真实业务动作并校验结果，全部通过退出码为 0。

配置：同目录 .env（见 .env.example），密码取自 tx 服务器 /srv/middleware/.env。
依赖：requirements.txt。运行：./run.sh
"""

import os
import sys
import threading
import time
import uuid

BASE = os.path.dirname(os.path.abspath(__file__))


def load_env():
    path = os.path.join(BASE, ".env")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip())


load_env()
HOST = os.environ.get("TX_HOST", "100.64.128.87")
PG_PASSWORD = os.environ.get("PG_PASSWORD", "")
REDIS_PASSWORD = os.environ.get("REDIS_PASSWORD", "")

results = []


def report(name, ok, detail=""):
    results.append((name, ok))
    print(f"[{'OK  ' if ok else 'FAIL'}] {name} {detail}")


def check_postgres():
    import psycopg

    conninfo = (
        f"host={HOST} port=5432 dbname=app user=postgres password={PG_PASSWORD}"
    )
    with psycopg.connect(conninfo, autocommit=True) as conn:
        version = conn.execute("select version()").fetchone()[0]
        # 按机队数据规约建演示表：软删除 + updated_at，只增不删
        conn.execute(
            """
            create table if not exists smoke_events (
                id         bigserial primary key,
                payload    text not null,
                created_at timestamptz not null default now(),
                updated_at timestamptz not null default now(),
                deleted_at timestamptz
            )
            """
        )
        marker = f"smoke-{uuid.uuid4().hex[:8]}"
        row_id = conn.execute(
            "insert into smoke_events(payload) values (%s) returning id", (marker,)
        ).fetchone()[0]
        got = conn.execute(
            "select payload from smoke_events where id=%s and deleted_at is null",
            (row_id,),
        ).fetchone()
        assert got and got[0] == marker, "insert/select mismatch"
        # 软删除：行不真删，置 deleted_at（墓碑），普通查询应查不到、墓碑还在
        conn.execute(
            "update smoke_events set deleted_at=now(), updated_at=now() where id=%s",
            (row_id,),
        )
        alive = conn.execute(
            "select count(*) from smoke_events where id=%s and deleted_at is null",
            (row_id,),
        ).fetchone()[0]
        tomb = conn.execute(
            "select count(*) from smoke_events where id=%s and deleted_at is not null",
            (row_id,),
        ).fetchone()[0]
        assert alive == 0 and tomb == 1, "soft-delete semantics broken"
    report("PostgreSQL", True, f"({version.split()[0]} {version.split()[1]}，软删除语义正确)")


def check_redis():
    import redis

    r = redis.Redis(
        host=HOST, port=6379, password=REDIS_PASSWORD, decode_responses=True
    )
    assert r.ping() is True
    key = f"smoke:{uuid.uuid4().hex[:8]}"
    r.set(key, "hello-tx", ex=120)
    assert r.get(key) == "hello-tx"
    ttl = r.ttl(key)
    n = r.incr("smoke:counter")
    r.delete(key)
    report("Redis", True, f"(读写/过期/自增均正常，ttl={ttl}s，counter={n})")


def check_rocketmq():
    from rocketmq import (
        ClientConfiguration,
        ConsumeResult,
        Credentials,
        FilterExpression,
        Message,
        MessageListener,
        Producer,
        PushConsumer,
    )

    topic = "TxSmokeTopic"
    group = "tx-smoke-group"
    body = f"hello-rocketmq-{uuid.uuid4().hex[:8]}".encode()
    received = threading.Event()
    seen = {}

    class Listener(MessageListener):
        def consume(self, message_view):
            seen["body"] = message_view.body
            if message_view.body == body:
                received.set()
            return ConsumeResult.SUCCESS

    config = ClientConfiguration(f"{HOST}:8081", Credentials())
    consumer = PushConsumer(config, group, Listener(), {topic: FilterExpression()})
    consumer.startup()
    try:
        producer = Producer(config, topics=[topic])
        producer.startup()
        try:
            msg = Message()
            msg.topic = topic
            msg.body = body
            msg.tag = "smoke"
            receipt = producer.send(msg)
        finally:
            producer.shutdown()
        ok = received.wait(timeout=60)
        assert ok, f"60s 内未收到消息（已发送 msgId={receipt.message_id}）"
    finally:
        consumer.shutdown()
    report("RocketMQ", True, f"(经 Proxy 发送并消费成功，msgId={receipt.message_id})")


def check_mqtt():
    import paho.mqtt.client as mqtt

    topic = "smoke/test"
    payload = f"hello-mqtt-{uuid.uuid4().hex[:8]}"
    received = threading.Event()
    seen = {}

    def on_message(client, userdata, msg):
        seen["payload"] = msg.payload.decode()
        if seen["payload"] == payload:
            received.set()

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="tx-smoke-mini")
    client.on_message = on_message
    client.connect(HOST, 1883, keepalive=30)
    client.loop_start()
    try:
        client.subscribe(topic, qos=1)
        time.sleep(1)
        client.publish(topic, payload, qos=1)
        ok = received.wait(timeout=20)
        assert ok, "20s 内未收到自己发布的消息"
    finally:
        client.loop_stop()
        client.disconnect()
    report("MQTT(EMQX)", True, "(发布/订阅回环成功)")


def main():
    print(f"目标：ecs-tx 中间件栈 @ {HOST}（经 Tailscale）")
    for fn in (check_postgres, check_redis, check_rocketmq, check_mqtt):
        try:
            fn()
        except Exception as e:  # 单项失败不影响其余项
            name = fn.__name__.replace("check_", "")
            report(name, False, f"-> {type(e).__name__}: {e}")
    failed = [n for n, ok in results if not ok]
    print(f"\n结果：{len(results) - len(failed)}/{len(results)} 通过")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

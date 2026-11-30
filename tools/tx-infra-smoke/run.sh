#!/bin/sh
# 首次运行自动建虚拟环境并装依赖，之后直接跑冒烟验证。
set -e
cd "$(dirname "$0")"
if [ ! -d .venv ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q --upgrade pip
  .venv/bin/pip install -q -r requirements.txt
fi
exec .venv/bin/python smoke.py

#!/bin/zsh
set -e
cd -- "$(dirname -- "$0")"

if command -v bun >/dev/null 2>&1; then
  exec bun run dev
elif [[ -x "$HOME/.bun/bin/bun" ]]; then
  exec "$HOME/.bun/bin/bun" run dev
else
  print -u2 "未找到 Bun。请先安装 Bun，再启动 EyeEye。"
  exit 1
fi

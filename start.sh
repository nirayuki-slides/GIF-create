#!/usr/bin/env bash
# GIF作成ツール 起動スクリプト
# 依存をインストールし、サーバを起動してブラウザを開きます。
set -e

cd "$(dirname "$0")"

PORT="${PORT:-5174}"
URL="http://localhost:${PORT}"

# 依存が未インストールなら入れる
if [ ! -d node_modules ]; then
  echo "依存パッケージをインストールしています…"
  npm install
fi

# サーバ起動後にブラウザを開く（少し待ってから）
(
  sleep 1.5
  if command -v open >/dev/null 2>&1; then
    open "$URL"            # macOS
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL"        # Linux
  elif command -v start >/dev/null 2>&1; then
    start "$URL"           # Windows (Git Bash)
  fi
) &

PORT="$PORT" npm start

#!/bin/zsh
set -eu
cd "${0:A:h}"
supports_node() {
  "$1" -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)' 2>/dev/null
}
if ! supports_node node; then
  for candidate in "$HOME"/.nvm/versions/node/v*/bin/node(NOn); do
    if supports_node "$candidate"; then
      export PATH="${candidate:h}:$PATH"
      break
    fi
  done
fi
if ! supports_node node; then
  echo "需要 Node.js 24 或更新版本。"
  exit 1
fi
export PORT="${PORT:-4317}"
url="http://127.0.0.1:$PORT/shepherd/"
shepherd_page() {
  /usr/bin/curl -fsS --max-time 2 "$url" 2>/dev/null | /usr/bin/grep -Fq "<title>$1</title>"
}
expected='Shepherd 牧羊人'
target="$url"
if [[ "${1:-}" == "--control" ]]; then
  if [[ -n "${SHEPHERD_ORIGIN:-}" ]]; then
    echo "HTTPS 模式请在终端运行 npm run start:control。"
    exit 1
  fi
  expected='设备配对 · Shepherd 牧羊人'
elif [[ "${1:-}" == "--herdr" || -n "${SHEPHERD_HERDR_CORE_SOCKET:-}" ]]; then
  target="${url}?view=agents"
fi
if shepherd_page '设备配对 · Shepherd 牧羊人'; then
  if [[ "${1:-}" != "--control" ]]; then
    echo "当前端口已有会话控制台。请先在原窗口按 Ctrl+C 停止，再打开普通看板。"
    exit 1
  fi
  node src/server.js --pair
  /usr/bin/open "$url"
  exit 0
fi
if shepherd_page 'Shepherd 牧羊人'; then
  if [[ "${1:-}" == "--control" ]]; then
    echo "请先在原窗口按 Ctrl+C 停止 Shepherd，再打开会话控制台。Herdr 不需要退出。"
    exit 1
  fi
  if [[ "$target" != "$url" ]] && ! /usr/bin/curl -fsS --max-time 2 "${url}api/state" | node -e "let s=''; process.stdin.on('data',c=>s+=c).on('end',()=>process.exit(JSON.parse(s).herdr?.source==='desktop'?0:1))"; then
    echo "当前端口已有普通版 Shepherd。请先在原启动窗口按 Ctrl+C 停止 Shepherd，再打开 Herdr 看板。Herdr 不需要退出。"
    exit 1
  fi
  /usr/bin/open "$target"
  exit 0
fi
node src/server.js "$@" &
pid=$!
trap 'kill $pid 2>/dev/null || true' EXIT
trap 'exit 0' INT TERM HUP
for n in {1..50}; do
  if ! kill -0 "$pid" 2>/dev/null; then exit 1; fi
  if shepherd_page "$expected"; then
    /usr/bin/open "$target"
    echo "按 Ctrl+C 停止 Shepherd。"
    wait "$pid"
    exit
  fi
  sleep 0.2
done
echo "启动超时，请检查端口。"
exit 1

#!/bin/bash
# Phone preview of a worktree's built site over the tailnet. See SKILL.md.
#   preview.sh start <worktree> [port]   build dist/, serve it under launchd, expose it with tailscale serve
#   preview.sh check <port>              check for 200 on / and /pt/ over the tailnet and a CSP header on /
#   preview.sh stop <port>               remove the agent and the mapping, confirm the link is gone
#   preview.sh list                      previews that are running now
#   preview.sh serve <port>              what the launchd agent runs (wrangler dev plus a health watchdog)
set -euo pipefail

PREFIX=com.angeloocana.preview
AGENTS=$HOME/Library/LaunchAgents
REVIEW_PORT=44144 # the always-on review server: never ours

die() { echo "preview: $*" >&2; exit 1; }
url() {
  HOST=${HOST:-$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')}
  echo "https://$HOST:$1"
}
plist_for() { ls "$AGENTS/$PREFIX"-*-"$1".plist 2>/dev/null | head -1; }
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$1" || true; }

port_taken() {
  [ "$1" = "$REVIEW_PORT" ] || [ -n "$(plist_for "$1")" ] ||
    tailscale serve status 2>/dev/null | grep -q ":$1 " ||
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

check() {
  local port=$1 base fail=0 c head
  base=$(url "$port")
  for path in / /pt/; do
    c=$(code "$base$path")
    echo "$c $base$path"
    [ "$c" = 200 ] || fail=1
  done
  head=$(curl -s -D - -o /dev/null -m 10 "$base/" || true)
  if grep -qi '^content-security-policy:' <<<"$head"; then
    echo "CSP header present on /"
  else
    echo "CSP header missing on /"; fail=1
  fi
  [ $fail = 0 ] || die "$base is not serving the site"
}

# wrangler dev restarts its runtime when it crashes, but then can hang without exiting (seen: every request
# timed out after workerd was killed). So watch it: three failed polls in a row and we exit, launchd kills
# the process group and starts a fresh one.
serve() {
  local port=$1 fails=0 pid
  npx --yes wrangler@4.151.1 dev --ip 127.0.0.1 --port "$port" --show-interactive-dev-session=false &
  pid=$!
  trap 'kill $pid 2>/dev/null' EXIT
  sleep 30
  while kill -0 "$pid" 2>/dev/null && [ $fails -lt 3 ]; do
    if [ "$(code "http://127.0.0.1:$port/")" = 200 ]; then fails=0; else fails=$((fails + 1)); fi
    sleep 10
  done
  echo "preview: wrangler unhealthy on :$port, exiting for launchd to restart" >&2
  exit 1
}

start() {
  local tree port node label plist log
  tree=$(cd "${1:?usage: start <worktree> [port]}" && pwd)
  [ -f "$tree/wrangler.jsonc" ] || die "$tree is not an angeloocana checkout"
  port=${2:-}
  if [ -n "$port" ]; then
    port_taken "$port" && die "port $port is taken"
  else
    for p in $(seq 8460 8499); do port_taken "$p" || { port=$p; break; }; done
    [ -n "$port" ] || die "no free port in 8460-8499"
  fi
  # Worktrees are named after their conversation (worktrees/46620), so the label says whose preview it is.
  label=$PREFIX-$(basename "$tree")-$port
  plist=$AGENTS/$label.plist
  log=$HOME/Library/Logs/$label.log
  node=$HOME/.nvm/versions/node/v$(cat "$tree/.node-version")/bin
  [ -x "$node/node" ] || die "Node $(cat "$tree/.node-version") is not installed in nvm"

  (cd "$tree" && PATH=$node:$PATH npm run build >/dev/null) || die "build failed (run npm run build in $tree)"

  # wrangler dev is what npm run preview runs: Cloudflare's asset handling with _headers, the 404 page,
  # and /media from the real R2 bucket. KeepAlive brings it back if it dies; a host restart doesn't touch it.
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>WorkingDirectory</key><string>$tree</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$(cd "$(dirname "$0")" && pwd)/$(basename "$0")</string>
    <string>serve</string><string>$port</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$node:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
</dict></plist>
EOF
  launchctl bootstrap "gui/$(id -u)" "$plist"
  for _ in $(seq 60); do [ "$(code "http://127.0.0.1:$port/")" = 200 ] && break; sleep 1; done
  [ "$(code "http://127.0.0.1:$port/")" = 200 ] || die "server did not answer on 127.0.0.1:$port; log: $log"
  tailscale serve --bg --https="$port" "http://127.0.0.1:$port" >/dev/null
  echo "agent: $label (log $log)"
  check "$port"
  echo "Preview: $(url "$port")/"
}

stop() {
  local port=${1:?usage: stop <port>} plist label c
  plist=$(plist_for "$port")
  if [ -n "$plist" ]; then
    label=$(basename "$plist" .plist)
    launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
    rm -f "$plist" "$HOME/Library/Logs/$label.log"
    echo "removed agent $label"
  fi
  tailscale serve --https="$port" off >/dev/null 2>&1 && echo "removed tailscale serve :$port" || true
  sleep 1
  c=$(code "$(url "$port")/")
  [ "$c" = 200 ] && die "$(url "$port")/ still answers 200"
  echo "gone: $(url "$port")/ answers ${c/000/nothing}"
}

list() {
  for plist in "$AGENTS/$PREFIX"-*.plist; do
    [ -e "$plist" ] || { echo "no previews"; return; }
    label=$(basename "$plist" .plist)
    echo "$label  $(url "${label##*-}")/"
  done
}

case ${1:-} in
  start) start "${2:-}" "${3:-}" ;;
  check) check "${2:?usage: check <port>}" ;;
  stop) stop "${2:-}" ;;
  list) list ;;
  serve) serve "${2:?}" ;;
  *) sed -n '2,8p' "$0"; exit 2 ;;
esac

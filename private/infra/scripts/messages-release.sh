#!/usr/bin/env bash
# Run from the checkout. No Docker socket, account files or HTTP control
# endpoint leave the node. The caller supplies the private SSH destination.
set -euo pipefail
umask 077
if [[ ${1:-} != --node ]]; then
  cd "$(dirname "$0")/../../.."
  action=${1:?stage, stage-gateway, activate, rollback, check, configure-telegram or link-telegram}
  host=${2:?Tailscale SSH target}
  dir=${3:?deployment directory relative to the remote home}
  rev=$(git rev-parse --verify "${4:-HEAD}^{commit}")
  [[ $host =~ ^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$ && $dir =~ ^[a-zA-Z0-9._/-]+$ && $dir != /* && $dir != *..* ]]
  case "$action" in stage|stage-gateway|activate|rollback|check|configure-telegram|link-telegram) ;; *) exit 2 ;; esac
  ts=tailscale
  command -v "$ts" >/dev/null || ts=/Applications/Tailscale.app/Contents/MacOS/Tailscale
  src=".releases/$rev/src"
  if [[ $action == stage || $action == stage-gateway ]]; then
    git archive "$rev" design private/messages private/infra/scripts/messages-{release.sh,contacts.ts,upgrade.ts,push.ts,telegram.ts} |
      "$ts" ssh "$host" "set -eu; umask 077; cd $dir; mkdir -p .releases/$rev; mkdir $src; tar -xf - -C $src"
  fi
  remote="cd $dir && bash $src/private/infra/scripts/messages-release.sh --node $action $rev"
  if [[ $action == configure-telegram ]]; then
    git diff --quiet "$rev" -- private/infra/scripts/messages-telegram.ts
    op-codex item get "Messages Telegram" --vault codex --format=json |
      node private/infra/scripts/messages-telegram.ts credentials |
      "$ts" ssh "$host" "$remote"
    exit
  fi
  if [[ $action == link-telegram ]]; then
    test -t 0 && test -t 1 || exit 1
    exec "$ts" ssh "$host" -t "$remote"
  fi
  exec "$ts" ssh "$host" "$remote"
fi

action=$2
rev=$3
[[ $rev =~ ^[0-9a-f]{40}$ ]]
exec 9>.messages-release.lock
flock -n 9
base="$PWD/.releases/$rev"
src="$base/src"
next="$base/next"
old="$base/previous"
image=messages-whatsapp
node=$(docker inspect "$(docker compose ps -aq messages)" --format '{{.Image}}')
docker compose config -q
connectors=(whatsapp)
if docker compose config --services | grep -qx telegram; then connectors+=(telegram); fi
run_node=(docker run --rm --pull never --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none -u "$(id -u):$(id -g)")

# Use a fresh gateway instance for each probe. Do not put keys or content
# into logs. A failed auth check is expected without a Cloudflare assertion.
check() {
  timeout --foreground 20 docker compose exec -T messages node --input-type=module -e '
    import {matrix} from "./matrix.ts"
    const e=process.env
    const backend=matrix({adapterSocket:e.ADAPTER_SOCKET,telegramSocket:e.TELEGRAM_SOCKET,identitySocket:e.IDENTITY_SOCKET,whatsappSelf:e.WHATSAPP_SELF.split(",")})
    try {
      await backend.ready()
      const res=await fetch("http://localhost:8080/health")
      if (res.status!==403 || !backend.rooms.size || !await backend.connected()) process.exitCode=1
    } finally { backend.close() }
  ' >/dev/null 2>&1
}

start() {
  docker compose up -d --pull never --no-deps --force-recreate "$@"
  for _ in {1..20}; do
    if check; then return 0; fi
    sleep 3
  done
  return 1
}

# Roll code back on top of the current data. Restoring a database here would
# throw away any messages received after the snapshot.
rollback() {
  test -d "$old/app"
  docker compose stop -t 45 messages "${connectors[@]}" messages-contacts
  for service in "${connectors[@]}"; do
    docker tag "messages-$service:before-$rev" "messages-$service:local"
  done
  if [[ -d app ]]; then mv app "$base/rejected"; fi
  mv "$old/app" app
  cp -p "$old/messages-contacts.ts" scripts/messages-contacts.ts
  start "${connectors[@]}" messages-contacts messages
}

# Gateway-only releases never stop the connector. Keep generated keys with
# their subscriptions even on code rollback, including a failed first start.
config="$base/config"
stage_gateway() {
  mkdir "$config"
  [[ ! -L gateway.env && ! -L compose.yml ]]
  sha256sum compose.yml gateway.env >"$base/original"
  docker compose ps -q messages "${connectors[@]}" messages-contacts | sort >"$base/original-containers"
  install -m 600 compose.yml gateway.env "$config/"
  if [[ -e inbox/push/subscriptions.db ]]; then
    grep -q '^VAPID_PRIVATE_KEY=' gateway.env
  fi
  local isolated=( "${run_node[@]}" --network none -v "$next:/app:ro" -w /app/private/messages )
  "${isolated[@]}" -i -v "$config:/config" "$node" node --input-type=module-typescript - /config \
    <"$src/private/infra/scripts/messages-push.ts"
  docker compose --project-directory "$PWD" -f "$config/compose.yml" config -q
  # Exercise startup and the real schema without touching live subscriptions.
  mkdir "$base/probe"
  "${isolated[@]}" -v "$base/probe:/push" -v "$config/gateway.env:/gateway.env:ro" "$node" node --input-type=module -e '
    import "./server.ts"
    import {pushService} from "./push.ts"
    import {parseEnv} from "node:util"
    import {readFileSync} from "node:fs"
    const {VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey}=parseEnv(readFileSync("/gateway.env","utf8"))
    const push=pushService({path:"/push/subscriptions.db",publicKey,privateKey},"https://example.invalid")
    try { if ((await push.handle("/push/key",{})).publicKey!==publicKey) process.exitCode=1 }
    finally { push.close() }
  ' >/dev/null 2>&1
  test -s "$base/probe/subscriptions.db"
  sha256sum "$config"/{compose.yml,gateway.env} >"$base/prepared"
  echo "$rev" >"$next/.revision"
  cp "$next/.revision" "$base/gateway"
}

rollback_gateway() {
  test -d "$old/app"
  if [[ -d app ]]; then mv app "$base/rejected"; fi
  mv "$old/app" app
  cp -p "$old/compose.yml" "$base/restore.yml"
  mv "$base/restore.yml" compose.yml
  start messages
}

activate_gateway() {
  sha256sum --check --status "$base/original" "$base/prepared"
  test "$(docker compose ps -q messages "${connectors[@]}" messages-contacts | sort)" = "$(cat "$base/original-containers")"
  test ! -L inbox/push
  if [[ ! -d inbox/push ]]; then mkdir -m 700 inbox/push; fi
  test "$(stat -c '%a:%u:%g' inbox/push)" = "700:$(id -u):$(id -g)"
  mkdir "$old"
  cp -p compose.yml gateway.env "$old/"
  for file in compose.yml gateway.env; do cmp -s "$file" "$old/$file"; done
  bash scripts/messages-backup.sh
  trap 'trap - EXIT HUP INT TERM; if [[ -d "$old/app" ]]; then rollback_gateway; fi; exit 1' EXIT
  trap 'exit 1' HUP INT TERM
  sha256sum --check --status "$base/original" "$base/prepared"
  mv app "$old/app"
  mv "$next" app
  for file in gateway.env compose.yml; do
    cp -p "$config/$file" "$base/$file"
    mv "$base/$file" "$file"
  done
  start messages
  sleep 10
  check
  test -s inbox/push/subscriptions.db
  chmod 600 inbox/push/subscriptions.db
  test "$(docker inspect "$(docker compose ps -q messages)" --format '{{range .Mounts}}{{if .RW}}{{.Destination}}{{end}}{{end}}')" = /push
  bash scripts/messages-backup.sh
  trap - EXIT HUP INT TERM
  echo "activated gateway $rev"
}

# Only publish the socket to the gateway after an interactive login succeeds.
# The standard backup already includes everything under inbox/.
telegram="$PWD/inbox/telegram"
setup="$src/private/infra/scripts/messages-telegram.ts"
prepare_telegram() {
  test "$(cat app/.revision)" = "$rev"
  test "${#connectors[@]}" = 1
  test "$(docker image inspect "messages-telegram:$rev" --format '{{.Id}}')" = "$(cat "$base/telegram-candidate")"
  test ! -L inbox
  test ! -L telegram-socket
  for path in "$telegram" "$telegram/bridge" "$telegram/store" telegram-socket; do
    test ! -L "$path"
    if [[ ! -d $path ]]; then mkdir -m 700 "$path"; fi
    test "$(stat -c '%a:%u:%g' "$path")" = "700:$(id -u):$(id -g)"
  done
}
link_telegram() {
  test -t 0 && test -t 1 || return 1
  prepare_telegram
  check
  test -s "$telegram/bridge/config.yaml"
  local dir
  dir=$(mktemp -d "$base/link.XXXXXXXX")
  cp -p compose.yml "$dir/previous.yml"
  "${run_node[@]}" --network none -v "$dir:/config" -v "$setup:/setup.ts:ro" "$node" \
    node /setup.ts compose /config/previous.yml /config/compose.yml
  local candidate=(docker compose --project-directory "$PWD" -f "$dir/compose.yml")
  "${candidate[@]}" config -q
  test -z "$("${candidate[@]}" ps -q telegram)"
  docker tag "messages-telegram:$rev" messages-telegram:local
  # Resume a completed login after an interrupted gateway rollout. Never
  # replace a login or create a concurrent session for the same account.
  local count=0
  if [[ -f $telegram/bridge/bridge.db ]]; then
    count=$("${run_node[@]}" --network none -v "$telegram/bridge:/data" "$node" node --input-type=module -e '
      import {DatabaseSync} from "node:sqlite"
      const db=new DatabaseSync("/data/bridge.db")
      console.log(db.prepare("SELECT COUNT(*) n FROM user_login").get().n)
      db.close()')
  fi
  if [[ $count == 0 ]]; then
    "${candidate[@]}" run --rm --no-deps --pull never -i telegram -link
  else
    test "$count" = 1
  fi
  bash scripts/messages-backup.sh
  cmp -s compose.yml "$dir/previous.yml"
  undo_link() {
    trap - EXIT HUP INT TERM
    docker compose stop -t 45 telegram
    mv "$dir/previous.yml" compose.yml
    connectors=(whatsapp)
    start messages
    exit 1
  }
  mv "$dir/compose.yml" compose.yml
  trap undo_link EXIT
  trap 'exit 1' HUP INT TERM
  connectors+=(telegram)
  start telegram messages
  sleep 5
  check
  bash scripts/messages-backup.sh
  trap - EXIT HUP INT TERM
  echo "Telegram connected"
}

case "$action" in
  configure-telegram)
    prepare_telegram
    test ! -e "$telegram/bridge/bridge.db"
    "${run_node[@]}" -i --network none -v "$telegram/bridge:/data" -v "$setup:/setup.ts:ro" "$node" \
      node /setup.ts configure /data/config.yaml
    echo "Telegram configuration ready"
    ;;
  link-telegram) link_telegram ;;
  check) check ;;
  stage|stage-gateway)
    check
    if [[ $action == stage-gateway ]]; then
      adapter=$(docker compose ps -q whatsapp)
      running=$(docker inspect "$adapter" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')
      [[ $running =~ ^[0-9a-f]{40}$ ]]
      test "$(docker inspect "$adapter" --format '{{.Image}}')" = "$(cat ".releases/$running/candidate")"
      diff -qr ".releases/$running/src/private/messages/adapter" "$src/private/messages/adapter"
      cmp -s scripts/messages-contacts.ts "$src/private/infra/scripts/messages-contacts.ts"
    else
      "${run_node[@]}" --network none --tmpfs /tmp \
        -v "$src:/release:ro" -v "$PWD/inbox/store:/store:ro" "$node" \
        node /release/private/infra/scripts/messages-upgrade.ts /store/store.db /tmp/check.db /release/private/messages/adapter/schema.sql
      cmp -s scripts/messages-contacts.ts "$src/private/infra/scripts/messages-contacts.ts" ||
        echo "contacts helper will be updated"
      if [[ ${#connectors[@]} == 2 ]]; then
        "${run_node[@]}" --network none --tmpfs /tmp \
          -v "$src:/release:ro" -v "$PWD/inbox/telegram/store:/store:ro" "$node" \
          node /release/private/infra/scripts/messages-upgrade.ts /store/store.db /tmp/check.db /release/private/messages/adapter/schema.sql
      fi
      for service in whatsapp telegram; do
        docker build --target "$service" --label "org.opencontainers.image.revision=$rev" \
          -t "messages-$service:$rev" "$src/private/messages/adapter"
        docker run --rm --network none --read-only --cap-drop ALL "messages-$service:$rev" -help >/dev/null 2>&1
        docker image inspect "messages-$service:$rev" --format '{{.Id}}' >"$base/$service-candidate"
      done
    fi
    mkdir -p "$next/private/messages" "$next/design"
    cp "$src"/design/{html.ts,base.css,list.css} "$next/design/"
    cp "$src"/private/messages/{*.ts,*.css,*.png,package*.json} "$next/private/messages/"
    mount=(-v "$next:/app" -w /app/private/messages)
    "${run_node[@]}" --tmpfs /tmp "${mount[@]}" "$node" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --cache /tmp/npm
    "${run_node[@]}" --network none "${mount[@]}" "$node" node --input-type=module -e 'import "./server.ts"'
    if [[ $action == stage-gateway ]]; then
      stage_gateway
    else
      docker inspect "$(docker compose ps -q whatsapp)" --format '{{.Image}}' >"$base/current"
      cp "$base/whatsapp-candidate" "$base/candidate"
      echo "$rev" >"$next/.revision"
      sha256sum compose.yml gateway.env >"$base/original"
      if [[ ${#connectors[@]} == 2 ]]; then
        docker inspect "$(docker compose ps -q telegram)" --format '{{.Image}}' >"$base/telegram-current"
      fi
    fi
    echo "staged $rev"
    ;;
  activate)
    check
    test -d "$next"
    if [[ -f $base/gateway ]]; then activate_gateway; exit; fi
    test "$(docker image inspect "$image:$rev" --format '{{.Id}}')" = "$(cat "$base/candidate")"
    test "$(docker inspect "$(docker compose ps -q whatsapp)" --format '{{.Image}}')" = "$(cat "$base/current")"
    mkdir "$old"
    sha256sum --check --status "$base/original"
    if [[ ${#connectors[@]} == 2 ]]; then
      test "$(docker inspect "$(docker compose ps -q telegram)" --format '{{.Image}}')" = "$(cat "$base/telegram-current")"
      test "$(docker image inspect "messages-telegram:$rev" --format '{{.Id}}')" = "$(cat "$base/telegram-candidate")"
      docker tag "$(cat "$base/telegram-current")" "messages-telegram:before-$rev"
    fi
    docker tag "$(cat "$base/current")" "$image:before-$rev"
    cp -p scripts/messages-contacts.ts "$old/"
    # An interrupted backup resumes the old services. Only swap after a
    # quiescent, byte-verified copy of account, media and config exists.
    recover() {
      trap - EXIT HUP INT TERM
      echo "activation failed, reverting" >&2
      if [[ -d "$old/app" ]]; then rollback; else start "${connectors[@]}" messages-contacts messages; fi
      exit 1
    }
    trap recover EXIT
    trap 'exit 1' HUP INT TERM
    docker compose stop -t 45 messages "${connectors[@]}" messages-contacts
    cp -a --reflink=auto inbox .env compose.yml gateway.env whatsapp-self.env "$old/"
    diff -qr inbox "$old/inbox" >/dev/null 2>&1
    for f in .env compose.yml gateway.env whatsapp-self.env; do cmp -s "$f" "$old/$f"; done
    mv app "$old/app"
    mv "$next" app
    cp "$src/private/infra/scripts/messages-contacts.ts" scripts/messages-contacts.ts
    for service in "${connectors[@]}"; do
      docker tag "messages-$service:$rev" "messages-$service:local"
    done
    start "${connectors[@]}" messages-contacts messages
    sleep 10
    check
    bash scripts/messages-backup.sh
    trap - EXIT HUP INT TERM
    echo "activated $rev"
    ;;
  rollback)
    if [[ -f $base/gateway ]]; then
      cmp -s app/.revision "$base/gateway"
      cmp -s compose.yml "$base/config/compose.yml"
      rollback_gateway
      exit
    fi
    test "$(docker inspect "$(docker compose ps -aq whatsapp)" --format '{{.Image}}')" = "$(cat "$base/candidate")"
    sha256sum --check --status "$base/original"
    rollback
    ;;
  *) exit 2 ;;
esac

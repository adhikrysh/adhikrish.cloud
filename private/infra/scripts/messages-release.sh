#!/usr/bin/env bash
# Run from the checkout. No Docker socket, account files or HTTP control
# endpoint leave the node. The caller supplies the private SSH destination.
set -euo pipefail
umask 077
if [[ ${1:-} != --node ]]; then
  cd "$(dirname "$0")/../../.."
  action=${1:?stage, activate, rollback or check}
  host=${2:?Tailscale SSH target}
  dir=${3:?deployment directory relative to the remote home}
  rev=$(git rev-parse --verify "${4:-HEAD}^{commit}")
  [[ $host =~ ^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$ && $dir =~ ^[a-zA-Z0-9._/-]+$ && $dir != /* && $dir != *..* ]]
  case "$action" in stage|activate|rollback|check) ;; *) exit 2 ;; esac
  ts=tailscale
  command -v "$ts" >/dev/null || ts=/Applications/Tailscale.app/Contents/MacOS/Tailscale
  src=".releases/$rev/src"
  if [[ $action == stage ]]; then
    git archive "$rev" design private/messages private/infra/scripts/messages-{release.sh,contacts.ts,upgrade.ts} |
      "$ts" ssh "$host" "set -eu; umask 077; cd $dir; mkdir -p .releases/$rev; mkdir $src; tar -xf - -C $src"
  fi
  exec "$ts" ssh "$host" "cd $dir && bash $src/private/infra/scripts/messages-release.sh --node $action $rev"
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
run_node=(docker run --rm --pull never --read-only --cap-drop ALL --security-opt no-new-privileges --log-driver none -u "$(id -u):$(id -g)")

# Use a fresh gateway instance for each probe. Do not put keys or content
# into logs. A failed auth check is expected without a Cloudflare assertion.
check() {
  timeout 20 docker compose exec -T messages node --input-type=module -e '
    import {matrix} from "./matrix.ts"
    const e=process.env
    const backend=matrix({adapterSocket:e.ADAPTER_SOCKET,identitySocket:e.IDENTITY_SOCKET,whatsappSelf:e.WHATSAPP_SELF.split(",")})
    try {
      await backend.ready()
      const res=await fetch("http://localhost:8080/health")
      if (res.status!==403 || !backend.rooms.size || !await backend.connected()) process.exitCode=1
    } finally { backend.close() }
  ' >/dev/null 2>&1
}

start() {
  docker compose up -d --pull never --no-deps --force-recreate whatsapp messages-contacts messages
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
  docker compose stop -t 45 messages whatsapp messages-contacts
  docker tag "$image:before-$rev" "$image:local"
  if [[ -d app ]]; then mv app "$base/rejected"; fi
  mv "$old/app" app
  cp -p "$old/messages-contacts.ts" scripts/messages-contacts.ts
  start
}

case "$action" in
  check) check ;;
  stage)
    check
    "${run_node[@]}" --network none --tmpfs /tmp \
      -v "$src:/release:ro" -v "$PWD/inbox/store:/store:ro" "$node" \
      node /release/private/infra/scripts/messages-upgrade.ts /store/store.db /tmp/check.db /release/private/messages/adapter/schema.sql
    cmp -s scripts/messages-contacts.ts "$src/private/infra/scripts/messages-contacts.ts" ||
      echo "contacts helper will be updated"
    docker build --target whatsapp --label "org.opencontainers.image.revision=$rev" \
      -t "$image:$rev" "$src/private/messages/adapter"
    docker run --rm --network none --read-only --cap-drop ALL "$image:$rev" -help >/dev/null 2>&1
    mkdir -p "$next/private/messages" "$next/design"
    cp "$src"/design/{html.ts,base.css,list.css} "$next/design/"
    cp "$src"/private/messages/{*.ts,*.css,*.png,package*.json} "$next/private/messages/"
    mount=(-v "$next:/app" -w /app/private/messages)
    "${run_node[@]}" --tmpfs /tmp "${mount[@]}" "$node" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --cache /tmp/npm
    "${run_node[@]}" --network none "${mount[@]}" "$node" node --input-type=module -e 'import "./server.ts"'
    docker inspect "$(docker compose ps -q whatsapp)" --format '{{.Image}}' >"$base/current"
    docker image inspect "$image:$rev" --format '{{.Id}}' >"$base/candidate"
    echo "staged $rev"
    ;;
  activate)
    check
    test -d "$next"
    test "$(docker image inspect "$image:$rev" --format '{{.Id}}')" = "$(cat "$base/candidate")"
    test "$(docker inspect "$(docker compose ps -q whatsapp)" --format '{{.Image}}')" = "$(cat "$base/current")"
    mkdir "$old"
    docker tag "$(cat "$base/current")" "$image:before-$rev"
    cp -p scripts/messages-contacts.ts "$old/"
    # An interrupted backup resumes the old services. Only swap after a
    # quiescent, byte-verified copy of account, media and config exists.
    recover() {
      trap - EXIT HUP INT TERM
      echo "activation failed, reverting" >&2
      if [[ -d "$old/app" ]]; then rollback; else start; fi
      exit 1
    }
    trap recover EXIT
    trap 'exit 1' HUP INT TERM
    docker compose stop -t 45 messages whatsapp messages-contacts
    cp -a --reflink=auto inbox .env compose.yml gateway.env whatsapp-self.env "$old/"
    diff -qr inbox "$old/inbox" >/dev/null 2>&1
    for f in .env compose.yml gateway.env whatsapp-self.env; do cmp -s "$f" "$old/$f"; done
    mv app "$old/app"
    mv "$next" app
    cp "$src/private/infra/scripts/messages-contacts.ts" scripts/messages-contacts.ts
    docker tag "$image:$rev" "$image:local"
    start
    sleep 10
    check
    trap - EXIT HUP INT TERM
    echo "activated $rev"
    ;;
  rollback)
    test "$(docker inspect "$(docker compose ps -aq whatsapp)" --format '{{.Image}}')" = "$(cat "$base/candidate")"
    rollback
    ;;
  *) exit 2 ;;
esac

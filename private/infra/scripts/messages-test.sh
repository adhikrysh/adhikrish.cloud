#!/usr/bin/env bash
# No external network, host ports, live mounts or persistent data.
set -euo pipefail
cd "$(dirname "$0")/../../messages"
mkdir -p test/artifacts
image=matrixdotorg/synapse:v1.167.1
id=$(docker run -d --rm --network none --log-driver none --tmpfs /data -e SYNAPSE_SERVER_NAME=messages.invalid \
  -e SYNAPSE_REPORT_STATS=no --entrypoint sh "$image" -ec 'python /start.py generate && exec python /start.py run')
trap 'docker rm -f "$id" >/dev/null 2>&1 || true' EXIT
for i in {1..40}; do
  if docker exec "$id" curl -fsS http://localhost:8008/health >/dev/null 2>&1; then break; fi
  docker inspect "$id" >/dev/null
  sleep 1
done
export TEST_PASSWORD=$(openssl rand -hex 24)
for user in owner whatsappbot whatsapp_lid-123; do
  echo "$TEST_PASSWORD" | docker exec -i "$id" register_new_matrix_user -c /data/homeserver.yaml \
    -u "$user" --no-admin --password-file /dev/stdin http://localhost:8008 >/dev/null
done
tar cf - matrix.ts sync.ts identity.ts operations.ts ui.ts test/synapse.ts test/fixtures/note.ogg test/fixtures/lake.jpg | docker run --rm -i --log-driver none --network "container:$id" \
  --tmpfs /test -w /test -e TEST_PASSWORD node:24-alpine sh -ec 'tar xf -; node test/synapse.ts' | tee test/artifacts/synapse.txt

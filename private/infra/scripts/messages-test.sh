#!/usr/bin/env bash
# Synthetic data only. The test opens no TCP ports and starts no connector.
set -euo pipefail
cd "$(dirname "$0")/../../messages/adapter"
mkdir -p ../test/artifacts
go test -tags sqlite_fts5 -count=1 -v ./cmd/testgateway | tee ../test/artifacts/adapter.txt

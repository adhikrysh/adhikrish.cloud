#!/usr/bin/env bash
# Synthetic data only. No production sessions or credentials.
set -euo pipefail
cd "$(dirname "$0")/../../messages/adapter"
mkdir -p ../test/artifacts
go test -tags 'fts5 goolm' -count=1 -v ./... | tee ../test/artifacts/adapter.txt

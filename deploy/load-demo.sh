#!/usr/bin/env bash
# Loads generated demo data into a fresh deployment and prints how it scored against the answer key.
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose exec -T -e ADMIN="$(grep ^SEED_ADMIN_PASSWORD= .env | cut -d= -f2)" worker sh -c '
  node dist/cli/generate.js --payments 20000 --accounts 40 --out /tmp/demo &&
  node dist/cli/bench.js --url http://api-1:4000 --dir /tmp/demo --password "$ADMIN" &&
  node dist/cli/score.js --answers /tmp/demo/answers.csv'

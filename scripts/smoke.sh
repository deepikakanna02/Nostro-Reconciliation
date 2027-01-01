#!/usr/bin/env bash
# Starts the whole stack, reconciles generated data through the load balancer and checks the result.
set -euo pipefail
cd "$(dirname "$0")/.."
export POSTGRES_PASSWORD=smoke JWT_SECRET=smoke-test-secret-smoke-test-secret SEED_ADMIN_PASSWORD=smoke-admin-1 SEED_DEMO_PASSWORD=smoke-demo-1
export HTTP_PORT=8080 HTTPS_PORT=8443 COMPOSE_PROJECT_NAME=nostro-smoke
trap 'docker compose down -v --timeout 5 >/dev/null 2>&1' EXIT
docker compose up -d --wait --wait-timeout 120 proxy worker || { docker compose logs --tail 50; exit 1; }

npm run -s generate -- --payments 10000 --out data/smoke
npm run -s bench -- --url http://localhost:8080 --dir data/smoke --timeout 60
[ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/metrics)" = 404 ]
grep -q '<div id="root">' <<<"$(curl -fsS http://localhost:8080/)"
curl -fsS -o /dev/null http://localhost:8080/art/hero/000.webp
docker compose run --rm -T -v "$PWD/data/smoke:/answers:ro" worker node dist/cli/score.js --answers /answers/answers.csv --json | tail -1 |
  node -e 'const r = JSON.parse(require("fs").readFileSync(0)); console.log(r.breaks, "false alarms", r.falseAlarms); process.exit(r.breaks.missed || r.falseAlarms ? 1 : 0)'
echo "Smoke test passed"

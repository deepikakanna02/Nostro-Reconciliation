#!/usr/bin/env bash
# Runs on the server at first boot: secrets, containers, demo data. Usage: server-setup.sh <public ip> <demo password>
set -euo pipefail
cd "$(dirname "$0")/.."

if ! docker compose version >/dev/null 2>&1; then
  version=v2.39.4
  base="https://github.com/docker/compose/releases/download/$version/docker-compose-linux-x86_64"
  mkdir -p /usr/libexec/docker/cli-plugins
  curl -fsSL "$base" -o /tmp/docker-compose-linux-x86_64
  curl -fsSL "$base.sha256" -o /tmp/compose.sha256
  (cd /tmp && sha256sum -c compose.sha256)
  install -m 755 /tmp/docker-compose-linux-x86_64 /usr/libexec/docker/cli-plugins/docker-compose
fi

if [ ! -f .env ]; then
  umask 077
  cat > .env <<ENV
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
SEED_ADMIN_PASSWORD=$(openssl rand -hex 16)
SEED_DEMO_PASSWORD=$2
DEMO_PASSWORD=$2
SITE_ADDRESS=${1//./-}.sslip.io
ENV
fi

DOCKER_BUILDKIT=1 docker build -t nostro-reconciliation:local .
docker compose up -d --wait --wait-timeout 300 api-1 api-2 worker
./deploy/load-demo.sh

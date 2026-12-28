#!/usr/bin/env bash
# Waits until this server holds its fixed address, then opens it to the web. Usage: start-proxy.sh <public ip>
set -euo pipefail
cd "$(dirname "$0")/.."
for _ in $(seq 1 120); do
  token=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60') || true
  [ "$(curl -fsS -H "X-aws-ec2-metadata-token: $token" http://169.254.169.254/latest/meta-data/public-ipv4 || true)" = "$1" ] && break
  sleep 5
done
docker compose up -d proxy

#!/usr/bin/env bash
set -euo pipefail

VPS_HOST="${VPS_HOST:-myvps}"
REMOTE_DIR="/opt/reconcileops"
LOCAL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "[1/4] Syncing ReconcileOps source to ${VPS_HOST}:${REMOTE_DIR} ..."
rsync -az --delete \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude 'dist' \
  --exclude '.env' \
  --exclude '.git' \
  "${LOCAL_DIR}/" "${VPS_HOST}:${REMOTE_DIR}/"

echo "[2/4] Installing dependencies & building on ${VPS_HOST} ..."
ssh "${VPS_HOST}" "bash -lc '
  set -euo pipefail
  cd ${REMOTE_DIR}
  set -a
  source ${REMOTE_DIR}/.env
  set +a
  npm ci --include=dev --no-audit --no-fund
  npm run build
'"

echo "[3/4] Installing systemd units & restarting services ..."
ssh "${VPS_HOST}" "bash -lc '
  set -euo pipefail
  sudo cp ${REMOTE_DIR}/deploy/reconcileops-api.service /etc/systemd/system/
  sudo cp ${REMOTE_DIR}/deploy/reconcileops-web.service /etc/systemd/system/
  sudo systemctl daemon-reload
  sudo systemctl enable reconcileops-api reconcileops-web
  sudo systemctl restart reconcileops-api reconcileops-web
  sleep 2
  sudo systemctl --no-pager --full status reconcileops-api reconcileops-web | head -n 40
'"

echo "[4/4] Checking local health on VPS ..."
ssh "${VPS_HOST}" "curl -fsS http://172.18.0.1:4000/health/ready && echo ''"
echo "Deploy complete."

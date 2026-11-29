#!/usr/bin/env bash
# Runs ON THE SERVER. Called by .github/workflows/deploy.yml after the new
# files have been uploaded to $STAGE. Safe to run by hand too:
#   bash ~/iwf-deploy/deploy/remote-deploy.sh
#
# What it does:
#   1. backs up the CRM database
#   2. copies the website into the Nginx web root
#   3. copies the CRM code (src, public, package files) into the CRM folder
#      (never touches .env, data/ or node_modules/)
#   4. installs packages only if package.json changed
#   5. restarts the CRM with pm2 and checks it is healthy
set -euo pipefail

STAGE="${STAGE:-$HOME/iwf-deploy}"
WEB_ROOT="${WEB_ROOT:-/var/www/html}"
CRM_DIR="${CRM_DIR:-/var/lib/iwf-crm/app}"
PM2_NAME="${PM2_NAME:-iwf-crm}"
CRM_PORT="${CRM_PORT:-4000}"

# Copy a folder's contents into another (rsync if available, else cp).
copy_dir() { # src dest
  if command -v rsync >/dev/null 2>&1; then $SUDO rsync -a --checksum "$1/" "$2/"
  else $SUDO mkdir -p "$2" && $SUDO cp -a "$1/." "$2/"; fi
}

# Use sudo only when the target is not writable by this user.
SUDO=""
if [ ! -w "$WEB_ROOT" ] || [ ! -w "$CRM_DIR" ]; then SUDO="sudo -n"; fi

echo "==> Deploying from $STAGE"
echo "    web root: $WEB_ROOT"
echo "    CRM dir:  $CRM_DIR (pm2: $PM2_NAME, port $CRM_PORT)"

[ -d "$STAGE/iwf-website" ] || { echo "!! $STAGE/iwf-website missing"; exit 1; }
[ -d "$CRM_DIR" ] || { echo "!! CRM folder $CRM_DIR not found. Set the CRM_DIR repository variable."; exit 1; }

# 1. Back up the database (keep the last 14 backups)
BACKUP_DIR="$HOME/crm-backups"
mkdir -p "$BACKUP_DIR"
if [ -f "$CRM_DIR/data/crm.db" ]; then
  STAMP=$(date +%Y%m%d-%H%M%S)
  $SUDO cp "$CRM_DIR/data/crm.db" "$BACKUP_DIR/crm-$STAMP.db"
  $SUDO chown "$(id -u):$(id -g)" "$BACKUP_DIR/crm-$STAMP.db" 2>/dev/null || true
  ls -1t "$BACKUP_DIR"/crm-*.db 2>/dev/null | tail -n +15 | xargs -r rm -f
  echo "==> Database backed up to $BACKUP_DIR/crm-$STAMP.db"
fi

# 2. Website (no --delete, so files added on the server by hand are kept)
echo "==> Updating website"
copy_dir "$STAGE/iwf-website" "$WEB_ROOT"

# 3. CRM code
echo "==> Updating CRM code"
OLD_PKG_SUM=$( [ -f "$CRM_DIR/package.json" ] && sha256sum "$CRM_DIR/package.json" | cut -d' ' -f1 || echo none )
copy_dir "$STAGE/iwf-crm-deliver/src" "$CRM_DIR/src"
copy_dir "$STAGE/iwf-crm-deliver/public" "$CRM_DIR/public"
for f in package.json package-lock.json seed.js; do
  [ -f "$STAGE/iwf-crm-deliver/$f" ] && $SUDO cp "$STAGE/iwf-crm-deliver/$f" "$CRM_DIR/$f"
done
NEW_PKG_SUM=$(sha256sum "$CRM_DIR/package.json" | cut -d' ' -f1)

# 4. Packages, only when needed
if [ "$OLD_PKG_SUM" != "$NEW_PKG_SUM" ] || [ ! -d "$CRM_DIR/node_modules" ]; then
  echo "==> package.json changed: installing packages"
  (cd "$CRM_DIR" && $SUDO npm install --omit=dev --no-audit --no-fund)
fi

# 5. Restart the CRM. pm2 may run as this user or as root.
echo "==> Restarting $PM2_NAME"
if pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  pm2 restart "$PM2_NAME" --update-env
elif sudo -n pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  sudo -n pm2 restart "$PM2_NAME" --update-env
else
  echo "!! pm2 process '$PM2_NAME' not found for this user or root."
  echo "   Start it once by hand (cd $CRM_DIR && pm2 start src/server.js --name $PM2_NAME && pm2 save), then re-run the deploy."
  exit 1
fi

# Health check (up to ~20 seconds)
for i in $(seq 1 10); do
  if curl -fsS "http://127.0.0.1:$CRM_PORT/api/health" >/dev/null 2>&1; then
    echo "==> CRM is healthy: $(curl -fsS "http://127.0.0.1:$CRM_PORT/api/health")"
    echo "==> Deploy finished"
    exit 0
  fi
  sleep 2
done
echo "!! CRM did not answer on port $CRM_PORT after restart. Recent logs:"
(pm2 logs "$PM2_NAME" --lines 40 --nostream 2>/dev/null || sudo -n pm2 logs "$PM2_NAME" --lines 40 --nostream 2>/dev/null) || true
echo "   Your database backup is in $BACKUP_DIR"
exit 1

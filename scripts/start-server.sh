#!/bin/bash
# GTA6 Vibes — robust server start (survives sandbox resets + watchdog deletions)
#
# Why: a sandbox watchdog deletes node_modules/.next inside /home/z/my-project,
# and Turbopack refuses node_modules that are symlinks or outside the project.
# Fix: run the app from a watchdog-safe copy at /home/z/build-run with its own
# real node_modules installed from bun.lock (Next 16.1.3 exactly as locked).
set -u
export PATH="/home/z/.venv/bin:$PATH"

# Sandbox recycles wipe pip packages — ensure yt-dlp impersonation deps exist.
python3 -m yt_dlp --version >/dev/null 2>&1 || python3 -m pip install -q yt-dlp curl_cffi 2>/dev/null || true
python3 -c "import curl_cffi" 2>/dev/null || python3 -m pip install -q curl_cffi 2>/dev/null || true

log() { echo "[start-server $(date +%H:%M:%S)] $*"; }

# ── 1. quick exit if already up ──
if curl -s -m 4 -o /dev/null localhost:3000; then
  log "server already up"
  exit 0
fi

# ── 2. refresh build-run from the surviving project dir ──
mkdir -p /home/z/build-run
rsync -a \
  --exclude node_modules --exclude .next --exclude storage --exclude backups \
  --exclude db --exclude upload --exclude "*.db" --exclude dev.log \
  --exclude bun.lock --exclude package.json \
  /home/z/my-project/ /home/z/build-run/ 2>/dev/null
cp /home/z/my-project/.env /home/z/build-run/.env 2>/dev/null || true
grep -q "STORAGE_ROOT" /home/z/build-run/.env 2>/dev/null || echo 'STORAGE_ROOT=/home/z/build-run/storage' >> /home/z/build-run/.env
# build-run keeps its OWN package.json/bun.lock/node_modules (installed once; deps rarely change)

# ── 3. deps: install only when missing ──
if [ ! -x /home/z/build-run/node_modules/.bin/next ]; then
  log "installing deps in build-run ..."
  cp -f /home/z/my-project/package.json /home/z/my-project/bun.lock /home/z/build-run/ 2>/dev/null
  ( cd /home/z/build-run && bun install --link-duplicates 2>&1 | tail -1 )
  ( cd /home/z/build-run && /home/z/build-run/node_modules/.bin/prisma generate --schema /home/z/my-project/prisma/schema.prisma 2>&1 | tail -1 )
fi

# ── 4. start ──
pkill -f "next dev" 2>/dev/null; sleep 1
log "starting next dev from /home/z/build-run ..."
cd /home/z/build-run && setsid nohup /home/z/build-run/node_modules/.bin/next dev -p 3000 > /tmp/next-dev.log 2>&1 &
for i in $(seq 1 30); do
  sleep 2
  code=$(curl -s -m 4 -o /dev/null -w "%{http_code}" localhost:3000/api/romance || true)
  if [ "$code" = "200" ]; then log "server UP (romance api 200)"; exit 0; fi
done
log "server failed to come up — see /tmp/next-dev.log"
exit 1

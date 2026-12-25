#!/bin/bash
# Re-download the yassplaystv VOD segment (first 560s covers clips 144-528)
# using the exact yt-dlp args the app uses (kick.ts kickYtDlpBaseArgs).
set -u
export PATH="/home/z/.venv/bin:$PATH"
UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
URL="https://kick.com/yassplaystv/videos/01a26bab-2908-71da-9e13-17769ead3da2"
OUT="/home/z/my-project/storage/uploads/kick_01a26bab-2908-71da-9e13-17769ead3da2.mp4"
mkdir -p "$(dirname "$OUT")"
[ -s "$OUT" ] && { echo "ALREADY: $(du -h "$OUT" | cut -f1)"; exit 0; }
yt-dlp --impersonate chrome \
  --user-agent "$UA" \
  --add-header "Referer:https://kick.com/" \
  --add-header "Origin:https://kick.com" \
  --add-header "Accept-Language:en-US,en;q=0.9,ar;q=0.8" \
  --download-sections "*00:00:00-00:09:20" \
  --force-keyframes-at-cuts \
  -f "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b" \
  --merge-output-format mp4 \
  -o "$OUT" \
  --no-playlist --concurrent-fragments 6 \
  "$URL" 2>&1 | tail -6
[ -s "$OUT" ] && echo "OK size=$(du -h "$OUT" | cut -f1)" || echo "DOWNLOAD FAILED"

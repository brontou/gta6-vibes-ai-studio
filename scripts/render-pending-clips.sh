#!/bin/bash
# Render the 7 approved pending clips (1080x1920 vertical, 60s) exactly like
# the pipeline does, but with -preset veryfast for speed (~1 min/clip).
# Waits for the VOD download to finish first.
set -u
export PATH="/home/z/.venv/bin:$PATH"
SRC="/home/z/my-project/storage/uploads/kick_01a26bab-2908-71da-9e13-17769ead3da2.mp4"
VID="cmxnjg3780001mx9nycogu1ll"
DIR="/home/z/my-project/storage/clips"

# wait for download completion marker
for i in $(seq 1 60); do
  grep -q "OK size\|DOWNLOAD FAILED" /tmp/vod-dl.log 2>/dev/null && break
  sleep 20
done
grep -q "OK size" /tmp/vod-dl.log || { echo "SRC NOT READY — download failed"; exit 1; }
echo "source ready: $(du -h "$SRC" | cut -f1)"

mkdir -p "$DIR"
VF="scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,drawtext=text='GTA 6 VIBES':fontcolor=white@0.75:fontsize=44:x=w-tw-36:y=h-th-36:box=1:boxcolor=black@0.35:boxborderw=12"
for START in 144 180 216 252 288 432 468; do
  OUT="$DIR/${VID}_${START}s.mp4"
  [ -s "$OUT" ] && { echo "skip $START (exists)"; continue; }
  t0=$(date +%s)
  ffmpeg -hide_banner -loglevel error -y -ss ${START}.00 -t 60.00 -i "$SRC" \
    -vf "$VF" \
    -preset veryfast -crf 20 -pix_fmt yuv420p -c:a aac -b:a 192k \
    -movflags +faststart "$OUT" && {
      w=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=s=x:p=0 "$OUT")
      d=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT" | cut -d. -f1)
      echo "clip $START OK ${w} ${d}s $(( $(date +%s) - t0 ))s $(du -h "$OUT" | cut -f1)"
    } || echo "clip $START FAILED"
done
echo DONE

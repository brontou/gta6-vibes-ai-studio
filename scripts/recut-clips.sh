#!/bin/bash
# Re-cut missing clips from re-downloaded Kick VOD (vertical 1080x1920 + watermark)
# Same params as src/lib/ffmpeg.ts cutVerticalClip with settings: 1080x1920, quality=high
set -u
SRC="/home/z/my-project/storage/uploads/kick_01a2238b-e748-76ba-9ad5-e14e5c017a9c.mp4"
CLIPS_DIR="/home/z/my-project/storage/clips"
THUMBS_DIR="/home/z/my-project/storage/thumbnails"
VID="cmxhrqf8v0002n86m4u838dky"
WM='GTA 6 VIBES'
mkdir -p "$CLIPS_DIR" "$THUMBS_DIR"

cut() {
  local start="$1" end="$2"
  local out="$CLIPS_DIR/${VID}_${start}s.mp4"
  local thumb="$THUMBS_DIR/${VID}_${start}s.jpg"
  local dur
  dur=$(python3 -c "print(f'{$end-$start:.2f}')")
  if [ -s "$out" ]; then echo "SKIP $out (exists)"; return 0; fi
  echo "[$(date +%H:%M:%S)] cutting ${start}s +${dur}s -> $(basename "$out")"
  ffmpeg -hide_banner -loglevel error -y \
    -ss "$(python3 -c "print(f'{$start:.2f}')")" -t "$dur" -i "$SRC" \
    -vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,drawtext=text='${WM}':fontcolor=white@0.75:fontsize=44:x=w-tw-36:y=h-th-36:box=1:boxcolor=black@0.35:boxborderw=12" \
    -preset medium -crf 19 -pix_fmt yuv420p \
    -c:a aac -b:a 192k -movflags +faststart \
    "$out" || { echo "FFMPEG FAILED for $start"; return 1; }
  # thumbnail at mid-point
  local mid
  mid=$(python3 -c "print(f'{$start+($end-$start)/2:.2f}')")
  ffmpeg -hide_banner -loglevel error -y -ss "$mid" -i "$out" -frames:v 1 -q:v 3 "$thumb" || true
  echo "[$(date +%H:%M:%S)] done: $(du -m "$out" | cut -f1)MB"
}

while read -r start end; do
  cut "$start" "$end"
done < /tmp/recut_starts.txt
echo "ALL DONE"

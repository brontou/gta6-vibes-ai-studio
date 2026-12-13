#!/usr/bin/env python3
"""Re-cut missing approved clips from a re-downloaded Kick VOD.
Mirrors src/lib/ffmpeg.ts cutVerticalClip (1080x1920 vertical + watermark)."""
import subprocess, os, sys, json, time, shutil

def disk_free_mb():
    return shutil.disk_usage("/home/z").free // (1024*1024)

SRC = "/home/z/my-project/storage/uploads/kick_01a2238b-e748-76ba-9ad5-e14e5c017a9c.mp4"
CLIPS_DIR = "/home/z/my-project/storage/clips"
THUMBS_DIR = "/home/z/my-project/storage/thumbnails"
VID = "cmxhrqf8v0002n86m4u838dky"
WM = "GTA 6 VIBES"

def probe_ok():
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", SRC], capture_output=True, text=True)
    try:
        d = float(r.stdout.strip())
        return d
    except Exception:
        return None

def cut(start, end):
    start, end = float(start), float(end)
    dur = end - start
    out = os.path.join(CLIPS_DIR, f"{VID}_{int(start)}s.mp4")
    thumb = os.path.join(THUMBS_DIR, f"{VID}_{int(start)}s.jpg")
    if os.path.exists(out) and os.path.getsize(out) > 1_000_000:
        print(f"SKIP {out}"); return True
    vf = ("scale=1080:1920:force_original_aspect_ratio=increase,"
          f"crop=1080:1920,"
          f"drawtext=text='{WM}':fontcolor=white@0.75:fontsize=44:x=w-tw-36:y=h-th-36:"
          "box=1:boxcolor=black@0.35:boxborderw=12")
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
           "-ss", f"{start:.2f}", "-t", f"{dur:.2f}", "-i", SRC,
           "-vf", vf, "-preset", "veryfast", "-crf", "23",
           "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
           "-movflags", "+faststart", out]
    t0 = time.time()
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
    if r.returncode != 0 or not os.path.exists(out) or os.path.getsize(out) < 1_000_000:
        print(f"FAIL cut {start}: rc={r.returncode} err={r.stderr[-400:]}")
        return False
    mb = os.path.getsize(out) / 1e6
    print(f"OK {int(start)}s -> {mb:.1f}MB in {time.time()-t0:.0f}s")
    mid = start + dur / 2
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-ss", f"{mid:.2f}", "-i", out, "-frames:v", "1", "-q:v", "3", thumb],
                   capture_output=True, timeout=120)
    return True

if __name__ == "__main__":
    os.makedirs(CLIPS_DIR, exist_ok=True)
    os.makedirs(THUMBS_DIR, exist_ok=True)
    d = probe_ok()
    print(f"source duration: {d}")
    if not d or d < 895:
        print("SOURCE NOT READY — aborting"); sys.exit(1)
    clips = json.load(open("/tmp/recut_clips3.json"))
    results = {}
    for c in clips:
        print(f"cutting {c['start']}s (score {c['score']})...")
        ok = cut(c["start"], c["end"])
        if not ok:
            print("STOP: cut failed (likely disk full) — keeping what we have")
            break
        results[c["id"]] = ok
    print(json.dumps(results, indent=1))
    json.dump(results, open("/tmp/recut_results.json", "w"))

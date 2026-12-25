#!/usr/bin/env python3
"""Word-level transcription for the GTA 6 Vibes studio.

Recipe ported from Clips Kitty (clips-studio) transcription/transcriber.py:
  - faster-whisper, model "small" on CPU (medium is 3-5x slower, beam 1 wins)
  - beam_size=1            (~2.4x faster than beam 5, near-identical output)
  - condition_on_previous_text=False  (kills repeated-sentence hallucination loops)
  - vad_filter=True        (skip silence/music)
  - word_timestamps=True   (powers word-synced captions)
  - JSON cache per video SHA + range in STORAGE_ROOT/transcripts/
  - _collapse_repetition_loops ported verbatim (hallucinated loops collapse
    to one instance so LLM scoring never sees junk)

Usage:
  transcribe_words.py <video> [--start S] [--end E] [--cache-key SHA] [--out OUT.json]

Out JSON: {"language": "ar", "duration": 61.2,
           "words": [{"w": "...", "start": 12.32, "end": 12.80}, ...],
           "segments": [{"start":..,"end":..,"text":".."}, ...]}
"""
import argparse
import hashlib
import json
import os
import sys

STORAGE_ROOT = os.environ.get("STORAGE_ROOT", "/home/z/build-run/storage")
TRANSCRIPTS_DIR = os.path.join(STORAGE_ROOT, "transcripts")

# ── hallucination-loop collapse (Clips Kitty, verbatim thresholds) ──
LOOP_MIN_DURATION = 25.0
LOOP_MIN_WORDS = 40
LOOP_MAX_UNIQUE_RATIO = 0.15


def collapse_repetition_loops(words, segments):
    """A segment is a whisper hallucination loop if it is long, wordy and
    repeats the same few words over and over. Keep each distinct sentence
    once, trim word timings, end the segment at the last kept word."""
    kept_words, kept_segments = [], []
    for seg in segments:
        seg_words = [w for w in words if w["start"] >= seg["start"] and w["end"] <= seg["end"] + 0.01]
        dur = seg["end"] - seg["start"]
        unique = {w["w"].lower().strip(".,!?؟، ") for w in seg_words}
        ratio = len(unique) / max(1, len(seg_words))
        if dur >= LOOP_MIN_DURATION and len(seg_words) >= LOOP_MIN_WORDS and ratio <= LOOP_MAX_UNIQUE_RATIO:
            seen_sentences, dedup_words = set(), []
            for w in seg_words:
                if w["w"].lower() not in seen_sentences:
                    seen_sentences.add(w["w"].lower())
                    dedup_words.append(w)
            if dedup_words:
                kept_segments.append({**seg, "end": dedup_words[-1]["end"], "collapsed": True})
                kept_words.extend(dedup_words)
            continue
        kept_words.extend(seg_words)
        kept_segments.append(seg)
    return kept_words, kept_segments


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=0.0)  # 0 = to file end
    ap.add_argument("--cache-key", default="")
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    os.makedirs(TRANSCRIPTS_DIR, exist_ok=True)
    key_src = args.cache_key or f"{args.video}|{args.start:.2f}|{args.end:.2f}"
    cache_path = os.path.join(TRANSCRIPTS_DIR, hashlib.sha256(key_src.encode()).hexdigest()[:24] + ".json")

    if os.path.exists(cache_path):
        with open(cache_path) as f:
            cached = json.load(f)
        print("===TRANSCRIPT_JSON===")
        print(json.dumps(cached, ensure_ascii=False))
        return

    from faster_whisper import WhisperModel

    seek = max(0.0, args.start)
    # faster-whisper has no clip_start — extract the audio window with ffmpeg,
    # transcribe it, then shift word timestamps back by `seek`.
    import subprocess, tempfile
    wav_path = args.video
    offset = 0.0
    if seek > 0 or (args.end > 0):
        tf = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        wav_path = tf.name
        tf.close()
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"]
        if seek > 0:
            cmd += ["-ss", str(seek)]
        cmd += ["-i", args.video]
        if args.end > 0:
            cmd += ["-t", str(max(1.0, args.end - seek))]
        cmd += ["-vn", "-ac", "1", "-ar", "16000", wav_path]
        subprocess.run(cmd, check=True)
        offset = seek

    model = WhisperModel("small", device="cpu", compute_type="auto")
    kwargs = dict(
        beam_size=1,
        condition_on_previous_text=False,
        vad_filter=True,
        word_timestamps=True,
    )

    segments_iter, info = model.transcribe(wav_path, **kwargs)
    words, segments = [], []
    for seg in segments_iter:
        seg_start, seg_text = None, []
        for w in (seg.words or []):
            if not w.word.strip():
                continue
            words.append({"w": w.word.strip(), "start": round(w.start + offset, 3), "end": round(w.end + offset, 3)})
            seg_start = seg.start if seg_start is None else seg_start
            seg_text.append(w.word.strip())
        if seg_start is not None:
            segments.append({"start": round(seg_start + offset, 3), "end": round(seg.end + offset, 3), "text": " ".join(seg_text)})

    words, segments = collapse_repetition_loops(words, segments)

    out = {
        "language": info.language or "unknown",
        "duration": round((args.end - args.start) if args.end > 0 else 0, 2),
        "seek": seek,
        "words": words,
        "segments": segments,
    }
    tmp = cache_path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(out, f, ensure_ascii=False)
    os.replace(tmp, cache_path)

    print("===TRANSCRIPT_JSON===")
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()

import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import type { TranscriptResult } from "./captions";

/**
 * Word-level transcription via faster-whisper (CPU recipe ported from
 * Clips Kitty transcription/transcriber.py): model "small", beam_size=1,
 * condition_on_previous_text=False, vad_filter=True, word_timestamps=True.
 * The python script caches per (video sha | range) in storage/transcripts/.
 */
const execFileAsync = promisify(execFile);
const PY = "/home/z/.venv/bin/python3";
const SCRIPT = path.join(process.cwd(), "scripts", "transcribe_words.py");
const MARKER = "===TRANSCRIPT_JSON===";

export async function getTranscript(
  videoPath: string,
  cacheKey: string,
  startSec = 0,
  endSec = 0, // 0 = to end of file
  timeoutMs = 15 * 60_000,
): Promise<TranscriptResult | null> {
  try {
    const { stdout } = await execFileAsync(PY, [
      SCRIPT, videoPath,
      "--start", startSec.toFixed(2),
      "--end", endSec.toFixed(2),
      "--cache-key", cacheKey,
    ], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { ...process.env } });
    const idx = stdout.indexOf(MARKER);
    if (idx === -1) return null;
    return JSON.parse(stdout.slice(idx + MARKER.length).trim()) as TranscriptResult;
  } catch {
    return null; // transcription is a bonus — never break the pipeline
  }
}

export function whisperAvailable(): boolean {
  return path.isAbsolute(PY);
}

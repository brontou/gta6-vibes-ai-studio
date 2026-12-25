import fs from "fs";
import path from "path";
import { TMP_DIR } from "./ffmpeg";

/**
 * Word-synced ASS caption engine — rules ported from Clips Kitty
 * (clips-studio video/captions.py + caption_presets.py):
 *
 *  - group ≤ `WORDS_PER_CAPTION` (3) words per caption event
 *  - break groups at pauses > PAUSE_SECONDS (0.8s)
 *  - a word is shown for at most LONGEST_WORD_SECONDS (1.2s) — whisper
 *    stretches word ends across silence; without the cap captions hang
 *  - zero-duration words get ALONE_SECONDS (0.4s)
 *  - Shorts safe zone on 1080×1920: bottom 350px / top 250px / right 190px,
 *    SAFE_CLEARANCE 20px → caption block foot sits at y=1480
 *  - \an5\pos center-block placement, bold, outline 0.08em, soft shadow
 */

export interface TranscribeWord {
  w: string;
  start: number;
  end: number;
}
export interface TranscriptResult {
  language: string;
  duration: number;
  seek: number;
  words: TranscribeWord[];
  segments: { start: number; end: number; text: string }[];
}

const WORDS_PER_CAPTION = 3;
const PAUSE_SECONDS = 0.8;
const LONGEST_WORD_SECONDS = 1.2;
const ALONE_SECONDS = 0.4;
// Shorts safe zone (1080×1920): block foot at y=1480 clears the buttons column
const PLAY_RES_X = 1080;
const PLAY_RES_Y = 1920;
const BLOCK_FOOT_Y = 1480;
const FONT_SIZE = 84; // ≈0.045 × 1920 — large but inside safe zone
const MAX_CHARS_PER_LINE = 20; // conservative for Arabic at 84px in 1080px width

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const hh = `${h}`;
  const mm = m < 10 ? `0${m}` : `${m}`;
  const sss = ss < 10 ? `0${ss.toFixed(2)}` : ss.toFixed(2);
  return `${hh}:${mm}:${sss}`;
}

interface Group {
  words: TranscribeWord[];
  start: number;
  end: number;
}

/** Group words into caption events (≤3 words, broken at pauses > 0.8s). */
function groupWords(words: TranscribeWord[]): Group[] {
  const groups: Group[] = [];
  let cur: TranscribeWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    cur.push(w);
    const next = words[i + 1];
    const pause = next ? next.start - w.end : Infinity;
    if (cur.length >= WORDS_PER_CAPTION || pause > PAUSE_SECONDS) {
      groups.push({ words: cur, start: cur[0].start, end: cur[cur.length - 1].end });
      cur = [];
    }
  }
  if (cur.length > 0) groups.push({ words: cur, start: cur[0].start, end: cur[cur.length - 1].end });
  return groups;
}

export function buildAssCaptions(words: TranscribeWord[], clipStart: number, clipEnd: number, title?: string): string | null {
  // keep only words overlapping the clip, shifted into clip-local time
  const local = words
    .filter((w) => w.end > clipStart + 0.05 && w.start < clipEnd - 0.05)
    .map((w) => ({ w: w.w, start: Math.max(0, w.start - clipStart), end: Math.max(0.15, Math.min(w.end - clipStart, clipEnd - clipStart)) }))
    .sort((a, b) => a.start - b.start);
  if (local.length < 3) return null; // not enough speech — skip captions

  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${PLAY_RES_X}`,
    `PlayResY: ${PLAY_RES_Y}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    `Style: Cap,Noto Sans Arabic,${FONT_SIZE},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,1,0,0,0,100,100,0,0,1,7,3,5,60,60,20,1`,
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
  ].join("\n");

  const events: string[] = [];
  for (const g of groupWords(local)) {
    const text = g.words.map((w) => w.w).join(" ").trim();
    if (!text) continue;
    // cap total display so captions never hang through silence
    let end = g.end;
    const lastNextEnd = end;
    if (end - g.start > (g.words.length * LONGEST_WORD_SECONDS)) end = g.start + g.words.length * LONGEST_WORD_SECONDS;
    if (end <= g.start) end = g.start + ALONE_SECONDS;
    void lastNextEnd;
    const lines = text.length > MAX_CHARS_PER_LINE ? 2 : 1;
    const blockH = lines * FONT_SIZE * 1.25;
    const y = Math.max(300, BLOCK_FOOT_Y - blockH / 2); // block center; foot ≈1480
    events.push(`Dialogue: 0,${fmtTime(g.start)},${fmtTime(end)},Cap,,0,0,0,,{\\an5\\pos(${PLAY_RES_X / 2},${y.toFixed(0)})}${text}`);
  }
  if (events.length === 0) return null;
  return `${header}\n${events.join("\n")}\n`;
}

/** Build an ASS file for a clip from an existing (cached) transcript. Returns the path or null. */
export function writeClipAss(t: TranscriptResult, clipStart: number, clipEnd: number, clipId: string): string | null {
  const ass = buildAssCaptions(t.words, clipStart, clipEnd);
  if (!ass) return null;
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const assPath = path.join(TMP_DIR, `caps_${clipId}.ass`);
  fs.writeFileSync(assPath, ass);
  return assPath;
}

/**
 * Sentence-boundary start fitting (Clips Kitty analysis/highlights.py):
 * a clip start that lands mid-sentence moves back to the previous sentence
 * gap — SENTENCE_REACH_SECONDS (8s) reach, gaps > 0.6s count as boundaries.
 * Returns the (possibly earlier) start, never before minStart.
 */
export function snapStartToSentence(words: TranscribeWord[], start: number, minStart: number): number {
  const REACH = 8.0, GAP = 0.6;
  let best = start;
  for (let i = words.length - 1; i > 0; i--) {
    const w = words[i];
    if (w.start < minStart) break;
    const prev = words[i - 1];
    const gap = w.start - prev.end;
    if (gap > GAP && prev.end >= start - REACH) {
      best = Math.max(minStart, prev.end - 0.15); // small breathing room before the sentence
      break;
    }
  }
  return Math.min(best, start);
}

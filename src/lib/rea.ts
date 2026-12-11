/**
 * REA integration — Reverse Engineer Anything (https://github.com/morluto/rea)
 *
 * REA runs a real Chromium (Playwright build), navigates to a page and returns
 * canonical Evidence: rendered DOM, accessibility tree, screenshot, URL history.
 *
 * We use it as the studio's RESEARCH ENGINE: when the learning module wants to
 * study an article about content creation, REA captures the page as evidence
 * and we extract readable text from the accessibility tree / DOM.
 *
 * Honesty note: every capture is a real browser visit. If REA fails (no
 * chromium, page blocked, timeout) we say so — the caller falls back to the
 * z-ai page_reader function. We never fabricate evidence.
 */
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import os from "os";

const execFileAsync = promisify(execFile);

export interface ReaCaptureResult {
  ok: boolean;
  engine: "rea";
  url: string;
  finalUrl?: string;
  title?: string;
  /** readable article text extracted from rendered DOM */
  text?: string;
  /** accessibility tree text (fallback when DOM is noisy) */
  a11yText?: string;
  screenshotPath?: string;
  evidenceId?: string;
  error?: string;
  durationMs?: number;
}

export interface ReaStatus {
  cliAvailable: boolean;
  cliPath?: string;
  chromiumPath?: string;
  version?: string;
}

/** Locate the rea binary: build-run local install → project install → npx. */
function resolveReaBin(): string | null {
  const candidates = [
    path.join(process.cwd(), "node_modules", ".bin", "rea-agents"),
    "/home/z/my-project/node_modules/.bin/rea-agents",
    "/home/z/build-run/node_modules/.bin/rea-agents",
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Locate a Playwright-installed Chromium executable. */
export function findChromium(): string | null {
  const bases = ["/home/z/.cache/ms-playwright", path.join(os.homedir(), ".cache", "ms-playwright")];
  for (const base of bases) {
    try {
      if (!fs.existsSync(base)) continue;
      const dirs = fs.readdirSync(base).filter((d) => d.startsWith("chromium-")).sort().reverse();
      for (const d of dirs) {
        for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
          const p = path.join(base, d, sub);
          try {
            if (fs.existsSync(p)) return p;
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

export async function reaStatus(): Promise<ReaStatus> {
  const cliPath = resolveReaBin();
  const chromiumPath = findChromium();
  let version: string | undefined;
  if (cliPath) {
    try {
      const { stdout } = await execFileAsync(cliPath, ["--version"], { timeout: 30000 });
      version = stdout.trim().split("\n").pop();
    } catch {
      /* ignore */
    }
  }
  return { cliAvailable: Boolean(cliPath && chromiumPath), cliPath: cliPath ?? undefined, chromiumPath: chromiumPath ?? undefined, version };
}

/** Strip HTML to readable text without external deps. */
function htmlToText(html: string): string {
  let t = html;
  t = t.replace(/<script[\s\S]*?<\/script>/gi, " ");
  t = t.replace(/<style[\s\S]*?<\/style>/gi, " ");
  t = t.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  t = t.replace(/<svg[\s\S]*?<\/svg>/gi, " ");
  t = t.replace(/<!--[\s\S]*?-->/g, " ");
  t = t.replace(/<\/(p|div|section|article|h[1-6]|li|tr|blockquote|figcaption|header|footer|main)>/gi, "\n");
  t = t.replace(/<br\s*\/?>/gi, "\n");
  t = t.replace(/<(h[1-6])[^>]*>/gi, "\n\n");
  t = t.replace(/<[^>]+>/g, " ");
  t = t
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&#(\d+);/g, (_m, d) => {
      try {
        return String.fromCodePoint(Number(d));
      } catch {
        return " ";
      }
    });
  t = t.replace(/[ \t]+/g, " ");
  t = t.replace(/\n{3,}/g, "\n\n");
  t = t
    .split("\n")
    .map((l) => l.trim())
    .join("\n");
  return t.trim();
}

/** Turn the YAML-ish accessibility tree into plain prose lines. */
function a11yToText(a11y: string): string {
  const lines: string[] = [];
  for (const raw of a11y.split("\n")) {
    const l = raw.trim();
    if (!l || /^[\/-]/.test(l)) continue;
    // lines like `- heading "Title" [level=1]` → keep quoted strings + headings
    const quoted = l.match(/"([^"]+)"/);
    if (quoted && /heading|link|text|paragraph|listitem|button/i.test(l)) {
      lines.push(quoted[1]);
    } else if (quoted) {
      lines.push(quoted[1]);
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

interface EvidenceBundle {
  records?: Array<{
    predicate_type?: string;
    normalized_result?: {
      steps?: Array<{
        step_id?: string;
        status?: string;
        error?: string | null;
        after_url?: { url?: string };
        artifacts?: {
          url?: { state?: string; value?: { url?: string } };
          dom?: { state?: string; value?: { text?: string; bytes?: number } };
          accessibility?: { state?: string; value?: { text?: string; bytes?: number } };
          screenshot?: { state?: string; value?: { data_base64?: string; bytes?: number } };
        };
      }>;
    };
  }>;
}

let tmpCounter = 0;

/**
 * Capture one page with REA. Writes scenario + evidence to temp files,
 * runs `rea capture-browser-scenario`, parses the evidence bundle.
 */
export async function reaCapturePage(
  url: string,
  opts: { settleMs?: number; timeoutMs?: number; saveScreenshotTo?: string } = {}
): Promise<ReaCaptureResult> {
  const started = Date.now();
  const { settleMs = 2500, timeoutMs = 110000, saveScreenshotTo } = opts;
  const cli = resolveReaBin();
  const chromium = findChromium();
  if (!cli) return { ok: false, engine: "rea", url, error: "rea binary not found" };
  if (!chromium) return { ok: false, engine: "rea", url, error: "no chromium executable found for REA" };
  if (!/^https?:\/\//i.test(url)) return { ok: false, engine: "rea", url, error: "only http(s) URLs" };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rea-studio-"));
  const scenarioFile = path.join(tmp, "scenario.json");
  const evidenceFile = path.join(tmp, `evidence-${Date.now()}-${tmpCounter++}.json`);

  const scenario = {
    browser: { mode: "launch", executable_path: chromium, headless: true },
    start_url: { url },
    actions: [
      { step_id: "open", action: "goto", destination: { url }, wait_until: "domcontentloaded", timeout_ms: 45000 },
      { step_id: "settle", action: "wait_for_timeout", duration_ms: settleMs },
    ],
    capture: { at_end: ["url", "dom", "accessibility", "screenshot"], events: [] },
  };
  fs.writeFileSync(scenarioFile, JSON.stringify(scenario));

  try {
    await execFileAsync(
      cli,
      ["capture-browser-scenario", scenarioFile, "--format", "json", "--detail", "summary", "--evidence_output", evidenceFile],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }
    );

    if (!fs.existsSync(evidenceFile)) {
      return { ok: false, engine: "rea", url, error: "REA produced no evidence file" };
    }
    const bundle = JSON.parse(fs.readFileSync(evidenceFile, "utf8")) as EvidenceBundle;
    const rec = (bundle.records ?? []).find((r) => (r.predicate_type ?? "").includes("browser-scenario"));
    const steps = rec?.normalized_result?.steps ?? [];
    const step =
      [...steps].reverse().find((s) => s.artifacts?.accessibility?.state === "captured" && s.artifacts?.dom?.state === "captured") ??
      [...steps].reverse().find((s) => s.artifacts?.dom?.state === "captured");
    if (!step) {
      const stepErr = steps.find((s) => s.error)?.error;
      return { ok: false, engine: "rea", url, error: stepErr ? `REA step error: ${stepErr}` : "no captured artifacts in evidence" };
    }

    const domHtml = step.artifacts?.dom?.value?.text ?? "";
    const a11yRaw = step.artifacts?.accessibility?.value?.text ?? "";
    const finalUrl = step.artifacts?.url?.value?.url || step.after_url?.url || url;
    const titleMatch = domHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? htmlToText(titleMatch[1]).slice(0, 300) : undefined;

    const domText = htmlToText(domHtml);
    const a11yText = a11yToText(a11yRaw);
    const text = domText.length > 4000 ? domText : a11yText.length > domText.length ? a11yText : domText;

    let screenshotPath: string | undefined;
    const shotB64 = step.artifacts?.screenshot?.value?.data_base64;
    if (shotB64) {
      try {
        if (saveScreenshotTo) {
          fs.mkdirSync(path.dirname(saveScreenshotTo), { recursive: true });
          fs.writeFileSync(saveScreenshotTo, Buffer.from(shotB64, "base64"));
          screenshotPath = saveScreenshotTo;
        }
      } catch {
        /* screenshot saving is optional */
      }
    }

    const evidenceId = (bundle as { evidence_id?: string }).evidence_id;

    return {
      ok: Boolean(text && text.length > 200),
      engine: "rea",
      url,
      finalUrl,
      title,
      text: text || undefined,
      a11yText: a11yText || undefined,
      screenshotPath,
      evidenceId,
      durationMs: Date.now() - started,
      ...(text && text.length <= 200 && !a11yText ? { error: `page too thin (${text.length} chars)` } : {}),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, engine: "rea", url, error: msg.slice(0, 300), durationMs: Date.now() - started };
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

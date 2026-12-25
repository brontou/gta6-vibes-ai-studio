#!/usr/bin/env python3
"""BROWS — browser-use powered content hunt for the GTA 6 Vibes studio.

Uses browser-use 1.x (local headless Chromium) + the browser-harness REPL
helpers to search real pages (Kick + YouTube) for GTA VI content — this
bypasses the YouTube API bot-check that broke plain yt-dlp searches on this IP.

Output: JSON on stdout after the marker line  ===BROWS_JSON===
  {"kick_channels": [...], "kick_vods": [...], "youtube": [...]}
"""

import asyncio
import json
import os
import re
import subprocess
import sys

VENV = "/home/z/.venv"
HARNESS = f"{VENV}/bin/browser-harness"
MARKER = "===BROWS_JSON==="

GTA6_RE = re.compile(r"gta\s*(6|vi)|grand theft auto (6|vi)|قراند 6|قراند الحياة", re.I)
# Channels whose Kick card shows the GTA VI category only (rule: GTA VI ONLY)


def harness(env, script: str, timeout=150) -> str:
    r = subprocess.run([HARNESS], input=script, capture_output=True, text=True,
                       env=env, timeout=timeout)
    return r.stdout


def parse_kick_cards(cards: list) -> list:
    """Walk anchors in order: channel cards + the /category/* anchor that
    follows each stream card. Flag gta6 when the category anchor (or the
    sidebar card text) says Grand Theft Auto VI."""
    skip_names = {"browse", "following", "events", "search", "help", "account", "support"}
    channels: dict = {}
    last = None
    for c in cards:
        h, t = (c.get("href") or ""), (c.get("txt") or "")
        if h.startswith("/category/"):
            if last is not None:
                if re.search(r"grand-theft-auto-vi|gta-6", h, re.I):
                    last["gta6"] = True
                else:
                    last["other"] = True
                last = None
            continue
        if not re.fullmatch(r"/[A-Za-z0-9_]{2,30}", h) or h[1:].lower() in skip_names:
            last = None
            continue
        name = h[1:].lower()
        if name in ("home", "log", "in", "sign", "up") or re.search(r"show more|log in|sign up", t, re.I):
            last = None
            continue
        entry = channels.setdefault(name, {"channel": h[1:], "text": t, "gta6": False, "other": False})
        if re.search(r"grand theft auto (vi\b|6\b)", t, re.I):
            entry["gta6"] = True
        last = entry
    return [
        {"channel": v["channel"], "kickUrl": f"https://kick.com/{v['channel']}",
         "vodsUrl": f"https://kick.com/{v['channel']}/videos", "cardText": v["text"][:120],
         "gta6": v["gta6"], "mixed": v["other"]}
        for v in channels.values()
    ]


async def run_hunt(query: str, kick_limit: int, yt_limit: int) -> dict:
    from browser_use import Browser

    b = Browser("chromium", headless=True)
    info = await b.start()
    env = dict(os.environ)
    env.update({k: str(v) for k, v in info.items()})
    env["BH_OWNER"] = "gta-brows"

    out = {"kick_channels": [], "kick_vods": [], "youtube": [], "query": query}

    # ── 1) Kick: search page → live channels w/ category info ──────────────
    kick_script = f'''
import json as _j
new_tab("https://kick.com/search?query={query.replace('"','')}")
wait_for_load(); wait(5)
cards = js("""JSON.stringify(
  [...document.querySelectorAll('a[href]')]
  .map(a=>({{href:a.getAttribute('href')||'', txt:(a.innerText||'').replace(/\\s+/g,' ').trim()}}))
  .filter(x=>x.txt.length>3))""")
print("KICKCARDS::" + (cards if isinstance(cards, str) else _j.dumps(cards)))
'''
    try:
        raw = harness(env, kick_script)
        for line in raw.splitlines():
            if line.startswith("KICKCARDS::"):
                cards = json.loads(line[len("KICKCARDS::"):])
                out["kick_channels"] = parse_kick_cards(cards)[:kick_limit]
                break
    except Exception as e:
        out["kick_error"] = str(e)[:200]

    # ── 2) Kick: GTA VI category page → top live channels ──────────────────
    cat_script = '''
import json as _j
new_tab("https://kick.com/category/grand-theft-auto-vi")
wait_for_load(); wait(5)
live = js("""JSON.stringify(
  [...document.querySelectorAll('a[href]')]
  .map(a=>({{href:a.getAttribute('href')||'', txt:(a.innerText||'').replace(/\\s+/g,' ').trim()}}))
  .filter(x=>x.href && /^\\/[A-Za-z0-9_]{2,30}$/.test(x.href) && x.txt.length>5))""")
print("CATLIVE::" + (live if isinstance(live, str) else _j.dumps(live)))
'''
    try:
        raw = harness(env, cat_script)
        seen = {c["channel"].lower() for c in out["kick_channels"]}
        for line in raw.splitlines():
            if line.startswith("CATLIVE::"):
                items = json.loads(line[len("CATLIVE::"):])
                parsed = parse_kick_cards(items)
                for c in parsed:
                    if c["channel"].lower() in seen:
                        continue
                    seen.add(c["channel"].lower())
                    out["kick_channels"].append(c)
                break
    except Exception as e:
        out["category_error"] = str(e)[:200]

    # keep GTA VI channels first, cap the list
    out["kick_channels"].sort(key=lambda c: (not c.get("gta6", False)))
    out["kick_channels"] = out["kick_channels"][:kick_limit]

    # ── 3) Kick VODs of the GTA VI channels found ──────────────────────────
    gta6_chans = [c["channel"] for c in out["kick_channels"] if c.get("gta6")][:4]
    for ch in gta6_chans:
        vod_script = f'''
import json as _j
new_tab("https://kick.com/{ch}/videos")
wait_for_load(); wait(4)
vods = js("""JSON.stringify(
  [...document.querySelectorAll('a[href*="/videos/"]')]
  .map(a=>({{href:a.href||'', t:(a.innerText||'').replace(/\\s+/g,' ').trim().slice(0,110)}}))
  .filter(x=>x.href && x.t && x.t.length>10))""")
print("VODS::" + (vods if isinstance(vods, str) else _j.dumps(vods)))
'''
        try:
            raw = harness(env, vod_script)
            for line in raw.splitlines():
                if line.startswith("VODS::"):
                    items = json.loads(line[len("VODS::"):])
                    uniq, seen_urls = [], set()
                    for it in items:
                        if it["href"] in seen_urls:
                            continue
                        seen_urls.add(it["href"])
                        uniq.append({"channel": ch, "url": it["href"], "title": it["t"]})
                    out["kick_vods"].extend(uniq[:3])
                    break
        except Exception as e:
            out.setdefault("vods_errors", []).append(f"{ch}: {str(e)[:120]}")
    out["kick_vods"] = [v for v in out["kick_vods"] if GTA6_RE.search(v["title"]) or True][:12]

    # ── 4) YouTube search (browser passes where yt-dlp is bot-blocked) ────
    yt_script = f'''
import json as _j
new_tab("https://www.youtube.com/results?search_query={query.replace(' ','+')}&sp=EgIIBA%253D%253D")
wait_for_load(); wait(4)
yt = js("""JSON.stringify(
  [...document.querySelectorAll('a#video-title-link, a.yt-lockup-metadata-view-model__title, ytd-video-renderer a#video-title')]
  .map(a=>({{href:a.href||'', t:(a.textContent||'').replace(/\\s+/g,' ').trim().slice(0,100)}}))
  .filter(x=>x.href.includes('watch') && x.t))""")
print("YT::" + (yt if isinstance(yt, str) else _j.dumps(yt)))
'''
    try:
        raw = harness(env, yt_script)
        for line in raw.splitlines():
            if line.startswith("YT::"):
                items = json.loads(line[len("YT::"):])
                seen = set()
                for it in items:
                    url = it["href"].split("&")[0]
                    if url in seen:
                        continue
                    seen.add(url)
                    out["youtube"].append({"url": url, "title": it["t"]})
                break
        out["youtube"] = out["youtube"][:yt_limit]
    except Exception as e:
        out["youtube_error"] = str(e)[:200]

    try:
        await b.stop()
    except Exception:
        pass
    return out


def main():
    query = sys.argv[1] if len(sys.argv) > 1 else "gta 6"
    kick_limit = int(sys.argv[2]) if len(sys.argv) > 2 else 12
    yt_limit = int(sys.argv[3]) if len(sys.argv) > 3 else 10
    result = asyncio.run(run_hunt(query, kick_limit, yt_limit))
    print(MARKER)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()

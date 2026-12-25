#!/usr/bin/env python3
"""Scroll the Kick GTA VI category page and capture ALL web.kick.com API calls."""
import asyncio, json
from playwright.async_api import async_playwright

async def main():
    found = []
    async def on_resp(resp):
        u = resp.url
        if "web.kick.com" in u or ("kick.com" in u and "kick_stream" in u):
            try:
                body = await resp.text()
                found.append({"url": u, "status": resp.status, "len": len(body), "head": body[:150]})
            except Exception:
                found.append({"url": u, "status": resp.status, "len": -1})
    async with async_playwright() as pw:
        b = await pw.chromium.launch(headless=True, args=["--disable-blink-features=AutomationControlled"])
        ctx = await b.new_context(user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        page = await ctx.new_page()
        page.on("response", on_resp)
        await page.goto("https://kick.com/category/grand-theft-auto-vi", timeout=60000)
        for _ in range(5):
            await page.mouse.wheel(0, 3000)
            await page.wait_for_timeout(2500)
        for f in found:
            print(json.dumps(f))
        await b.close()

asyncio.run(main())

#!/usr/bin/env python3
"""Extract live GTA VI streamer slugs from the rendered Kick category page DOM."""
import asyncio, json
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(headless=True, args=["--disable-blink-features=AutomationControlled"])
        ctx = await b.new_context(user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        page = await ctx.new_page()
        await page.goto("https://kick.com/category/grand-theft-auto-vi", timeout=60000)
        await page.wait_for_timeout(7000)
        for _ in range(3):
            await page.mouse.wheel(0, 3000)
            await page.wait_for_timeout(2000)
        slugs = await page.evaluate("""
() => {
  const out = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    const m = a.getAttribute('href').match(/^\\/([A-Za-z0-9_]{3,30})\\/?(\\?|$)/);
    if (m && !['browse','following','search','events','clips','drops','terms','privacy','dmca','help','careers','blog','about','community','support','news','login','signup'].includes(m[1])) {
      out.add(m[1]);
    }
  }
  return [...out];
}""")
        print(json.dumps({"live_users": slugs[:60]}))
        await b.close()

asyncio.run(main())

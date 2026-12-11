#!/usr/bin/env python3
"""Update the description of a published YouTube Short with the 60-hashtag cap."""
import sqlite3, json, sys, urllib.request, urllib.parse

DB = "/home/z/my-project/db/custom.db"
VIDEO_ID = sys.argv[1] if len(sys.argv) > 1 else "KuOkSJDhyEk"

c = sqlite3.connect(DB)
cred = dict(c.execute("select key,value from Setting where key in ('ytClientId','ytClientSecret','ytRefreshToken')"))
clip_title, clip_desc = c.execute(
    "select title, description from Clip where youtubeId=?", (VIDEO_ID,)
).fetchone()

# 1) access token
tok_data = urllib.parse.urlencode({
    "client_id": cred["ytClientId"],
    "client_secret": cred["ytClientSecret"],
    "refresh_token": cred["ytRefreshToken"],
    "grant_type": "refresh_token",
}).encode()
req = urllib.request.Request(
    "https://oauth2.googleapis.com/token", data=tok_data, method="POST"
)
res = json.loads(urllib.request.urlopen(req, timeout=30).read())
access = res["access_token"]

# 2) rebuild description: title + CTA + source + 60 hashtags (YouTube max)
pool = json.load(open("/tmp/fullpool.json"))  # full pool saved before trim
tags = pool[:60]
desc_lines = [l for l in clip_desc.split("\n") if l and not l.startswith("#")]
new_desc = "\n".join(desc_lines + [" ".join(tags)])
print("desc hashtags:", len(tags), "| desc len:", len(new_desc))

# 3) get current categoryId
cur = urllib.request.Request(
    f"https://www.googleapis.com/youtube/v3/videos?part=snippet&id={VIDEO_ID}",
    headers={"Authorization": f"Bearer {access}"},
)
cur_data = json.loads(urllib.request.urlopen(cur, timeout=30).read())
category_id = cur_data["items"][0]["snippet"]["categoryId"]

# 4) update
body = json.dumps({
    "id": VIDEO_ID,
    "snippet": {
        "title": clip_title,
        "description": new_desc,
        "categoryId": category_id,
    },
}).encode()
upd = urllib.request.Request(
    "https://www.googleapis.com/youtube/v3/videos?part=snippet",
    data=body, method="PUT",
    headers={"Authorization": f"Bearer {access}", "Content-Type": "application/json"},
)
out = json.loads(urllib.request.urlopen(upd, timeout=30).read())
final = out["snippet"]["description"]
print("UPDATED ok | hashtags in final desc:", final.count("#"))
# 5) restore full pool in DB
c.execute("update Clip set hashtags=? where youtubeId=?", (json.dumps(pool), VIDEO_ID))
c.commit()
print("DB hashtags restored:", len(pool))

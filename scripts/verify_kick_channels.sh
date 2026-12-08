#!/bin/bash
# Verify which Kick channels actually have VODs (for romance hunting)
CH_LIST="Ab2dy Leenwinterfell Fahad Majah92 iiAz77 Vilon i_sh7i Task crystalst buddha trav rated kebun ramee MDSwervin Dopper Grinch SavageTVA"
for ch in $CH_LIST; do
  ( out=$(timeout 60 python3 -m yt_dlp --impersonate chrome --flat-playlist --no-warnings --print "%(id)s|%(duration)s|%(title)s" "https://kick.com/$ch/videos" 2>/dev/null | head -3)
    if [ -n "$out" ]; then
      n=$(echo "$out" | wc -l)
      first=$(echo "$out" | head -1)
      echo "OK  $ch  [$n+] $first"
    else
      echo "NO  $ch"
    fi ) &
done
wait

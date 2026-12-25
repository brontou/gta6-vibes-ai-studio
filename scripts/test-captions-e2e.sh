#!/usr/bin/env bash
# End-to-end test of the Clips Kitty upgrades ported into the studio:
# speech → whisper words → ASS captions → fit_blur vertical clip burn.
set -e
export PATH="/home/z/.venv/bin:$PATH"
export STORAGE_ROOT=/tmp/caps-test
mkdir -p /tmp/caps-test

# 1) Arabic speech audio (espeak-ng) + test video
espeak-ng -v en-us -s 150 -w /tmp/caps-test/speech.wav "Welcome back to GTA six vibes channel. Today we are playing the new grand theft auto six game with amazing funny moments and crazy stunts all night long" 2>/dev/null
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=duration=20:size=1280x720:rate=15" \
  -i /tmp/caps-test/speech.wav -shortest \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac /tmp/caps-test/test.mp4

# 2) whisper word transcription
STORAGE_ROOT=/tmp/caps-test python3 /home/z/my-project/scripts/transcribe_words.py /tmp/caps-test/test.mp4 --cache-key test-e2e

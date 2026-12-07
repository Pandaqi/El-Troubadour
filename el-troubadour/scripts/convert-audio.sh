#!/usr/bin/env bash
# Convert album audio to the site's single format: Opus 64k VBR in WebM.
#
#   scripts/convert-audio.sh content/albums/<album>/tracks
#
# Files are converted in place and the source is deleted, unless KEEP_SOURCE=1
# is set. Masters belong in mp3s-temp/, not in content/. See AUDIO.md.
set -euo pipefail

FFMPEG=${FFMPEG:-ffmpeg}
BITRATE=${BITRATE:-64k}

command -v "$FFMPEG" >/dev/null || {
  echo "ffmpeg not found; set FFMPEG=/path/to/ffmpeg" >&2
  exit 1
}
[ $# -ge 1 ] || { echo "usage: $0 <dir|file>..." >&2; exit 2; }

convert() {
  local src=$1
  local out=${src%.*}.webm
  [ "$src" = "$out" ] && return 0
  echo "  $(basename "$src") -> $(basename "$out")"
  "$FFMPEG" -nostdin -hide_banner -loglevel error -y -i "$src" \
    -map_metadata -1 \
    -c:a libopus -b:a "$BITRATE" -vbr on -application audio -frame_duration 20 \
    "$out"
  [ -n "${KEEP_SOURCE:-}" ] || rm -f "$src"
}

for target in "$@"; do
  if [ -d "$target" ]; then
    echo "$target"
    while IFS= read -r -d '' f; do
      convert "$f"
    done < <(find "$target" -maxdepth 1 -type f \
      \( -iname '*.mp3' -o -iname '*.m4a' -o -iname '*.aac' -o -iname '*.wav' \
         -o -iname '*.flac' -o -iname '*.ogg' -o -iname '*.opus' \) -print0)
  else
    convert "$target"
  fi
done

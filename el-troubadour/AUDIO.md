# Album audio

All album audio on this site is **Opus 64 kbit/s VBR, 48 kHz stereo, in a WebM
container** (`.webm`). One codec, one bitrate, everywhere. The 47 tracks come to
101 MB - three hours at an average of about 80 kbit/s, because libopus's VBR
mode overshoots its 64k target.

## Why

- It replaced 163 MB of mixed MP3 (64-192 kbit/s) with 101 MB at the same
  running time.
- Opus at 64k beats MP3 at 128k on this material, and it is what streaming
  services use at the low end.
- WebM, not Ogg: Ogg Opus only reached Safari in 18.4, while WebM Opus has
  worked there since 17.4 and in Chrome, Firefox and Edge for years. Opus is
  about 97% of browsers.
- Opus always decodes at 48 kHz; ffmpeg resamples anything else automatically.
- Browsers that cannot decode Opus get a plain message instead of a dead
  player (see `assets/js/music-player.ts`).

## Every new track

```
ffmpeg -i master.wav \
  -map_metadata -1 \
  -c:a libopus -b:a 64k -vbr on -application audio -frame_duration 20 \
  content/albums/<album>/tracks/NN-track-name.webm
```

`scripts/convert-audio.sh` does this for a whole folder, in place:

```
scripts/convert-audio.sh content/albums/<album>/tracks
```

Name files `NN-kebab-case-name.webm` and list them in the album's `tracks:`
frontmatter. The site keeps one copy of each track; masters stay in
`mp3s-temp/`.

If a song sounds dull at 64k (dense piano, busy cymbals), encode that one album
at 80k - about 2 MB more for the album:

```
BITRATE=80k scripts/convert-audio.sh content/albums/<album>/tracks
```

## Hosting

The site is hosted on Cloudflare Pages. `static/_headers` sends
`/albums/:album/tracks/*.webm` as `audio/webm`, because Cloudflare otherwise
labels `.webm` as video, and Safari will not play that in an `<audio>` element.

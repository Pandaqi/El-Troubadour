// Persistent music player for El Troubadour.
// The playlist data is rendered into #mp-config by Hugo.
//
// Queue rules:
// - A saved queue is restored exactly, including its shuffle order.
// - The inline player on an album (or home/radio) owns that page's queue:
//   its next/previous switches to that queue when another queue is active.
// - A practice page for the currently playing song re-scopes playback to
//   that single song, so it stops instead of continuing through the album.
// - The floating dock always controls whichever queue is currently active.

type RawTrack = { title: string; src: string };
type RawAlbum = {
  id: string;
  title: string;
  url: string;
  cover: string;
  color: string;
  tracks: RawTrack[];
};
type Track = RawTrack & {
  albumId: string;
  albumTitle: string;
  albumUrl: string;
  cover: string;
  color: string;
};
type PlayerContext = {
  type: "all" | "album" | "track";
  albumId?: string;
  trackSrc?: string;
};
type QueueType = "all" | "album" | "track";
type SavedState = {
  src: string;
  time: number;
  volume: number;
  muted: boolean;
  playing: boolean;
  queueType: QueueType;
  queue?: string[];
  radio?: string[];
  loop?: boolean;
};

const STORAGE_KEY = "el-troubadour-player-v1";
const DEFAULT_VOLUME = 0.8;

const all = <T extends Element = HTMLElement>(selector: string): T[] =>
  Array.from(document.querySelectorAll<T>(selector));

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const formatTime = (value: number) => {
  if (!Number.isFinite(value) || value < 0) {
    return "0:00";
  }
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

const shuffle = <T>(items: T[]): T[] => {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

const loadSavedState = (): SavedState | null => {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.src !== "string") {
      return null;
    }
    const volume = Number(parsed.volume);
    const time = Number(parsed.time);
    return {
      src: parsed.src,
      time: Number.isFinite(time) ? Math.max(0, time) : 0,
      volume: Number.isFinite(volume) ? clamp(volume, 0, 1) : DEFAULT_VOLUME,
      muted: Boolean(parsed.muted),
      playing: Boolean(parsed.playing),
      queueType:
        parsed.queueType === "all" ? "all" : parsed.queueType === "track" ? "track" : "album",
      queue: Array.isArray(parsed.queue)
        ? parsed.queue.filter((src: unknown): src is string => typeof src === "string")
        : [],
      radio: Array.isArray(parsed.radio)
        ? parsed.radio.filter((src: unknown): src is string => typeof src === "string")
        : [],
      loop: Boolean(parsed.loop),
    };
  } catch {
    return null;
  }
};

export const initMusicPlayer = async () => {
  const contextElement = document.getElementById("mp-context");
  const dockElement = document.querySelector<HTMLElement>("[data-mp-dock]");
  const audio = document.querySelector<HTMLAudioElement>("[data-mp-audio]");
  const libraryUrl = dockElement?.dataset.mpLibrary;
  if (!audio || !libraryUrl) {
    return;
  }

  // Every track is WebM Opus. Browsers that cannot decode it get a plain
  // explanation instead of controls that would silently do nothing.
  if (audio.canPlayType('audio/webm; codecs="opus"') === "") {
    for (const root of all("[data-mp-root]")) {
      root.dataset.mpUnsupported = "true";
    }
  }

  // The library is one shared file, so pages stay small as albums grow.
  let albums: RawAlbum[] = [];
  try {
    const response = await fetch(libraryUrl);
    if (!response.ok) {
      return;
    }
    const data = await response.json();
    albums = Array.isArray(data?.albums) ? data.albums : [];
  } catch {
    return;
  }

  let context: PlayerContext = { type: "all" };
  try {
    const parsed = JSON.parse(contextElement?.textContent || "{}");
    if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
      context = parsed;
    }
  } catch {
    // Fall back to the radio queue.
  }
  const albumById = new Map<string, RawAlbum>();
  const allTracks: Track[] = [];

  for (const album of albums) {
    if (!album || !album.id) {
      continue;
    }
    albumById.set(album.id, album);
    for (const raw of album.tracks || []) {
      if (!raw || !raw.src) {
        continue;
      }
      allTracks.push({
        title: raw.title || "Untitled",
        src: raw.src,
        albumId: album.id,
        albumTitle: album.title || "",
        albumUrl: album.url || "/albums/",
        cover: album.cover || "",
        color: album.color || "",
      });
    }
  }

  if (!allTracks.length) {
    return;
  }

  const tracksForAlbum = (albumId: string | undefined): Track[] => {
    if (!albumId) {
      return [];
    }
    const album = albumById.get(albumId);
    return album ? allTracks.filter((track) => track.albumId === album.id) : [];
  };

  const saved = loadSavedState();
  const savedTrack = saved ? allTracks.find((track) => track.src === saved.src) : undefined;

  let queue: Track[] = [];
  let index = 0;
  let queueType: QueueType = context.type === "all" ? "all" : "album";
  let startTime = 0;
  let autoplayOnLoad = false;
  let loop = Boolean(saved && saved.loop);
  let playbackHasStarted = Boolean(saved && savedTrack && (saved.playing || saved.time > 0));

  const resolveQueue = (srcs: string[] | undefined): Track[] => {
    const tracks: Track[] = [];
    const seen = new Set<string>();
    for (const src of srcs || []) {
      const track = allTracks.find((item) => item.src === src);
      if (track && !seen.has(track.src)) {
        seen.add(track.src);
        tracks.push(track);
      }
    }
    return tracks;
  };

  // Restore the exact saved queue, including its shuffle order. Rebuilding a
  // fresh shuffle on every page load made "next" jump to a different song.
  const savedQueue = saved ? resolveQueue(saved.queue) : [];
  const savedRadio = saved ? resolveQueue(saved.radio) : [];
  const radioQueue: Track[] =
    savedRadio.length > 0
      ? savedRadio
      : saved && saved.queueType === "all" && savedQueue.length > 0
        ? savedQueue
        : shuffle(allTracks);
  for (const track of allTracks) {
    if (!radioQueue.some((item) => item.src === track.src)) {
      radioQueue.push(track);
    }
  }

  const buildContextQueue = (): { tracks: Track[]; start: number; type: QueueType } => {
    if (context.type === "track" && context.trackSrc) {
      const track = allTracks.find((item) => item.src === context.trackSrc);
      if (track) {
        // A lyrics/tabs page plays only its own song; it never runs on
        // into the rest of the album unless the listener asks for it.
        return { tracks: [track], start: 0, type: "track" };
      }
    }
    if (context.type === "album" && context.albumId) {
      const albumTracks = tracksForAlbum(context.albumId);
      if (albumTracks.length) {
        return { tracks: albumTracks, start: 0, type: "album" };
      }
    }
    return { tracks: radioQueue, start: 0, type: "all" };
  };

  const practiceTrack =
    context.type === "track" && context.trackSrc
      ? allTracks.find((track) => track.src === context.trackSrc)
      : undefined;

  if (saved && savedTrack && savedQueue.length) {
    const pageOwnsCurrentTrack = practiceTrack?.src === savedTrack.src;
    if (pageOwnsCurrentTrack) {
      // Keep the song and its position, but make a practice page a one-song
      // queue. This also fixes a radio song that was playing before the
      // listener opened that song's lyrics/tabs page.
      queue = [savedTrack];
      index = 0;
      queueType = "track";
    } else if (saved.queueType === "track") {
      // Practice mode ends when its page is left: rejoin the page's natural
      // queue without interrupting the song.
      const parentTracks =
        context.type === "album" && context.albumId
          ? tracksForAlbum(context.albumId)
          : context.type === "all"
            ? radioQueue
            : [];
      const parentIndex = parentTracks.findIndex((track) => track.src === savedTrack.src);
      if (parentIndex >= 0) {
        queue = parentTracks;
        index = parentIndex;
        queueType = context.type === "album" ? "album" : "all";
      } else {
        queue = [savedTrack];
        index = 0;
        queueType = "track";
      }
    } else {
      queue = savedQueue;
      const savedIndex = queue.findIndex((track) => track.src === savedTrack.src);
      if (savedIndex >= 0) {
        index = savedIndex;
      } else {
        queue.unshift(savedTrack);
        index = 0;
      }
      queueType = saved.queueType;
    }
    startTime = saved.time;
    autoplayOnLoad = saved.playing;
  } else {
    const built = buildContextQueue();
    queue = built.tracks;
    index = built.start;
    queueType = built.type;
    if (saved && savedTrack) {
      const savedIndex = queue.findIndex((track) => track.src === savedTrack.src);
      if (savedIndex >= 0) {
        index = savedIndex;
        startTime = saved.time;
      }
    }
  }

  audio.volume = saved ? saved.volume : DEFAULT_VOLUME;
  audio.muted = saved ? saved.muted : false;

  let pendingSeek: number | null = null;
  let seeking = false;
  let lastSavedAt = 0;

  const current = (): Track | undefined => queue[index];

  const setText = (selector: string, text: string) => {
    for (const element of all(selector)) {
      element.textContent = text;
    }
  };

  const setStatus = (message: string) => {
    for (const element of all("[data-mp-status]")) {
      element.textContent = message;
    }
  };

  const updateMediaSession = (track: Track | undefined) => {
    const mediaSession = (navigator as any).mediaSession;
    const MediaMetadataConstructor = (window as any).MediaMetadata;
    if (!mediaSession || !MediaMetadataConstructor || !track) {
      return;
    }
    try {
      mediaSession.metadata = new MediaMetadataConstructor({
        title: track.title,
        artist: "Tiamo, el Troubadour",
        album: track.albumTitle,
        artwork: track.cover
          ? [{ src: new URL(track.cover, window.location.href).href, sizes: "512x512", type: "image/webp" }]
          : [],
      });
    } catch {
      // Media Session is a progressive enhancement.
    }
  };

  const updateCurrentInfo = () => {
    const track = current();
    setText("[data-mp-title]", track ? track.title : "No track selected");

    for (const link of all<HTMLAnchorElement>("[data-mp-album]")) {
      if (track) {
        link.textContent = track.albumTitle;
        link.href = track.albumUrl;
      } else {
        link.textContent = "";
        link.removeAttribute("href");
      }
    }

    for (const image of all<HTMLImageElement>("[data-mp-cover]")) {
      if (track && track.cover) {
        image.src = track.cover;
        image.alt = "";
        image.hidden = false;
      } else {
        image.hidden = true;
        image.removeAttribute("src");
      }
    }

    for (const root of all("[data-mp-root]")) {
      if (track?.color) {
        root.style.setProperty("--mp-accent", track.color);
      } else {
        root.style.removeProperty("--mp-accent");
      }
    }

    for (const button of all<HTMLButtonElement>("[data-mp-play-page-track]")) {
      button.hidden = !(context.type === "track" && context.trackSrc && (!track || track.src !== context.trackSrc));
    }

    updateMediaSession(track);
  };

  const updatePlayingUI = () => {
    const playing = !audio.paused && !audio.ended;
    const track = current();
    for (const button of all<HTMLButtonElement>("[data-mp-play]")) {
      const contextAlbum = button.dataset.mpContextAlbum || "";
      const otherAlbum = Boolean(contextAlbum && track && track.albumId !== contextAlbum);
      const state = otherAlbum ? "play" : playing ? "pause" : "play";
      button.dataset.state = state;
      button.setAttribute(
        "aria-label",
        state === "pause" ? "Pause" : otherAlbum ? "Play this album" : "Play",
      );
    }
    for (const dock of all("[data-mp-dock]")) {
      dock.dataset.playing = playing ? "true" : "false";
    }
  };

  const updateLoopUI = () => {
    for (const button of all<HTMLButtonElement>("[data-mp-loop]")) {
      button.dataset.loop = loop ? "on" : "off";
      button.setAttribute("aria-pressed", loop ? "true" : "false");
      button.setAttribute("aria-label", loop ? "Turn off repeat" : "Repeat current track");
      button.setAttribute("title", loop ? "Repeat on" : "Repeat");
    }
  };

  const updateVolumeUI = () => {
    const muted = audio.muted || audio.volume === 0;
    for (const input of all<HTMLInputElement>("[data-mp-volume]")) {
      input.value = String(muted ? 0 : audio.volume);
      input.setAttribute("aria-valuetext", muted ? "Muted" : `${Math.round(audio.volume * 100)}%`);
    }
    for (const button of all<HTMLButtonElement>("[data-mp-mute]")) {
      button.dataset.state = muted ? "muted" : "on";
      button.setAttribute("aria-label", muted ? "Unmute" : "Mute");
    }
  };

  const updateTimeUI = () => {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const position = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    for (const input of all<HTMLInputElement>("[data-mp-seek]")) {
      if (!seeking) {
        input.value = String(duration > 0 ? Math.round((position / duration) * 1000) : 0);
      }
      input.setAttribute("aria-valuetext", `${formatTime(position)} of ${formatTime(duration)}`);
    }
    setText("[data-mp-current]", formatTime(position));
    setText("[data-mp-duration]", formatTime(duration));
  };

  const renderQueue = () => {
    const active = current();
    for (const list of all<HTMLOListElement>("[data-mp-queue-list]")) {
      const root = list.closest<HTMLElement>("[data-mp-inline]");
      const spec = root?.dataset.mpQueue || "all";
      let items: Track[] = [];
      let albumId = "";

      if (spec.indexOf("album:") === 0) {
        albumId = spec.slice("album:".length);
        items = tracksForAlbum(albumId);
      } else {
        items = radioQueue;
      }

      list.textContent = "";
      if (!items.length) {
        const empty = document.createElement("li");
        empty.className = "mp-track-empty";
        empty.textContent = "No tracks here yet.";
        list.appendChild(empty);
        continue;
      }

      items.forEach((track, trackIndex) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mp-track";
        button.dataset.mpQueueIndex = String(trackIndex);
        if (albumId) {
          button.dataset.mpQueueAlbum = albumId;
        }
        const trackNumber = String(trackIndex + 1).padStart(2, "0");
        button.setAttribute("aria-label", `Play ${trackNumber} ${track.title}`);

        const number = document.createElement("span");
        number.className = "mp-track-num";
        number.textContent = String(trackIndex + 1).padStart(2, "0");

        const name = document.createElement("span");
        name.className = "mp-track-name";
        name.textContent = track.title;

        button.appendChild(number);
        button.appendChild(name);

        if (active && active.src === track.src) {
          button.classList.add("is-active");
          button.setAttribute("aria-current", "true");
        }

        item.appendChild(button);
        list.appendChild(item);
      });
    }
  };

  const seekTo = (time: number) => {
    if (!Number.isFinite(time)) {
      return;
    }
    const max = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : time;
    const target = clamp(time, 0, max);
    if (audio.readyState >= 1) {
      audio.currentTime = target;
      updateTimeUI();
    } else {
      pendingSeek = target;
    }
  };

  const loadTrack = (track: Track, startAt?: number) => {
    if (audio.dataset.src !== track.src) {
      audio.dataset.src = track.src;
      pendingSeek = startAt !== undefined ? startAt : 0;
      audio.src = track.src;
      audio.load();
    } else if (startAt !== undefined) {
      seekTo(startAt);
    }
  };

  const saveState = () => {
    const track = current();
    if (!track) {
      return;
    }
    try {
      const state: SavedState = {
        src: track.src,
        time: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        volume: audio.volume,
        muted: audio.muted,
        playing: !audio.paused && !audio.ended,
        queueType,
        queue: queue.map((item) => item.src),
        radio: radioQueue.map((item) => item.src),
        loop,
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Private browsing can block sessionStorage; playback still works.
    }
  };

  const saveThrottled = () => {
    const now = Date.now();
    if (now - lastSavedAt > 1500) {
      lastSavedAt = now;
      saveState();
    }
  };

  const goTo = (nextIndex: number, startAt = 0, autoplay = true) => {
    if (!queue.length) {
      return;
    }
    index = ((nextIndex % queue.length) + queue.length) % queue.length;
    const track = current();
    updateCurrentInfo();
    renderQueue();
    updatePlayingUI();
    if (!track) {
      return;
    }
    playbackHasStarted = true;
    loadTrack(track, startAt);
    saveState();
    if (autoplay) {
      audio.play().catch((error: any) => {
        if (!error || error.name !== "NotAllowedError") {
          setStatus("This track could not be played.");
        }
        updatePlayingUI();
      });
    }
  };

  const next = (autoplay = true) => {
    if (!queue.length) {
      return;
    }
    if (queue.length === 1) {
      goTo(0, 0, autoplay);
      return;
    }
    goTo(index + 1, 0, autoplay);
  };

  const previous = () => {
    if (!queue.length) {
      return;
    }
    if (audio.dataset.src && audio.currentTime > 3) {
      seekTo(0);
      return;
    }
    goTo(index - 1, 0, true);
  };

  type QueueContext = { type: "all" } | { type: "album"; albumId: string };

  const parseQueueContext = (value: string | undefined): QueueContext | null => {
    if (!value) {
      return null;
    }
    if (value === "all") {
      return { type: "all" };
    }
    if (value.startsWith("album:")) {
      const albumId = value.slice("album:".length);
      return albumId ? { type: "album", albumId } : null;
    }
    return null;
  };

  const sameQueue = (a: Track[], b: Track[]) =>
    a.length === b.length && a.every((track, i) => track.src === b[i].src);

  const stepInContext = (button: HTMLElement, direction: "next" | "prev") => {
    const queueContext = parseQueueContext(button.dataset.mpContextQueue);
    if (!queueContext) {
      direction === "next" ? next(true) : previous();
      return;
    }

    const tracks =
      queueContext.type === "all" ? radioQueue : tracksForAlbum(queueContext.albumId);
    if (!tracks.length) {
      return;
    }

    // Controls inside an inline player act on that player's queue. The dock
    // has no data-mp-context-queue, so it keeps controlling the active queue.
    if (!sameQueue(queue, tracks) || queueType !== queueContext.type) {
      const currentSrc = current()?.src;
      const found = currentSrc
        ? tracks.findIndex((track) => track.src === currentSrc)
        : -1;
      queue = tracks;
      queueType = queueContext.type;
      if (found < 0) {
        goTo(0, 0, true);
        return;
      }
      index = found;
      saveState();
    }

    direction === "next" ? next(true) : previous();
  };

  const togglePlay = () => {
    if (audio.paused || audio.ended) {
      const track = current();
      if (!track) {
        return;
      }
      playbackHasStarted = true;
      loadTrack(track);
      audio.play().catch((error: any) => {
        if (!error || error.name !== "NotAllowedError") {
          setStatus("This track could not be played.");
        }
        updatePlayingUI();
      });
    } else {
      audio.pause();
    }
  };

  // Floating dock (all pages) and inline player (home/albums) share one audio element.
  const dock = document.querySelector<HTMLElement>("[data-mp-dock]");
  const inline = document.querySelector<HTMLElement>("[data-mp-inline]");
  let dockOpen = false;
  let inlineDismissed = false;
  let inlineWasVisible = false;
  let inlineVisible = Boolean(inline);

  const syncDock = () => {
    if (!dock) {
      return;
    }
    const visible = inlineVisible && Boolean(inline) && !inlineDismissed && !inline?.hidden;
    if (visible) {
      inlineWasVisible = true;
    }
    const shouldShow =
      !inline ||
      inlineDismissed ||
      (inlineWasVisible && !visible) ||
      (playbackHasStarted && !visible);

    dock.hidden = !(shouldShow || dockOpen);
    dock.dataset.open = dockOpen ? "true" : "false";
    for (const fab of all("[data-mp-fab]")) {
      fab.setAttribute("aria-expanded", dockOpen ? "true" : "false");
    }
  };

  const openDock = () => {
    dockOpen = true;
    syncDock();
  };

  const collapseDock = () => {
    dockOpen = false;
    syncDock();
  };

  const popOut = () => {
    if (inline) {
      inlineDismissed = true;
      inline.hidden = true;
    }
    dockOpen = true;
    syncDock();
  };

  const showInline = () => {
    if (!inline) {
      return;
    }
    inlineDismissed = false;
    inline.hidden = false;
    dockOpen = false;
    syncDock();
    inline.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  if (inline) {
    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          inlineVisible = entries.some((entry) => entry.isIntersecting);
          syncDock();
        },
        { threshold: [0, 0.01] },
      );
      observer.observe(inline);
    } else {
      window.addEventListener(
        "scroll",
        () => {
          const rect = inline.getBoundingClientRect();
          inlineVisible = rect.bottom > 0 && rect.top < window.innerHeight;
          syncDock();
        },
        { passive: true },
      );
    }
    window.addEventListener("resize", syncDock);
  }

  // One delegated click handler keeps the inline and dock controls in sync.
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) {
      return;
    }

    const playButton = target.closest<HTMLElement>("[data-mp-play]");
    if (playButton) {
      const contextAlbum = playButton.dataset.mpContextAlbum || "";
      if (contextAlbum) {
        const albumTracks = tracksForAlbum(contextAlbum);
        if (albumTracks.length) {
          const track = current();
          const albumIndex = track
            ? albumTracks.findIndex((albumTrack) => albumTrack.src === track.src)
            : -1;
          if (albumIndex < 0) {
            queue = albumTracks;
            index = 0;
            queueType = "album";
            goTo(0, 0, true);
            return;
          }
          // Pressing play on an album page always makes that album the
          // active queue, even if the same song arrived via the radio.
          if (!sameQueue(queue, albumTracks) || queueType !== "album") {
            queue = albumTracks;
            index = albumIndex;
            queueType = "album";
            saveState();
          }
        }
      }
      togglePlay();
      return;
    }

    const nextButton = target.closest<HTMLElement>("[data-mp-next]");
    if (nextButton) {
      stepInContext(nextButton, "next");
      return;
    }
    const previousButton = target.closest<HTMLElement>("[data-mp-prev]");
    if (previousButton) {
      stepInContext(previousButton, "prev");
      return;
    }
    if (target.closest("[data-mp-play-page-track]")) {
      if (context.type === "track" && context.trackSrc) {
        const pageTrack = allTracks.find((track) => track.src === context.trackSrc);
        if (pageTrack) {
          queue = [pageTrack];
          index = 0;
          queueType = "track";
          goTo(0, 0, true);
        }
      }
      return;
    }

    if (target.closest("[data-mp-loop]")) {
      loop = !loop;
      updateLoopUI();
      saveState();
      setStatus(loop ? "Repeat is on. This track will play again." : "Repeat is off.");
      return;
    }
    if (target.closest("[data-mp-mute]")) {
      audio.muted = !audio.muted;
      if (!audio.muted && audio.volume === 0) {
        audio.volume = DEFAULT_VOLUME;
      }
      return;
    }
    if (target.closest("[data-mp-pop-out]")) {
      popOut();
      return;
    }
    if (target.closest("[data-mp-collapse]")) {
      collapseDock();
      return;
    }
    if (target.closest("[data-mp-show-inline]")) {
      showInline();
      return;
    }
    if (target.closest("[data-mp-fab]")) {
      openDock();
      return;
    }

    const row = target.closest<HTMLElement>("[data-mp-queue-index]");
    if (row) {
      const rowIndex = Number(row.dataset.mpQueueIndex);
      const albumId = row.dataset.mpQueueAlbum || "";
      if (!Number.isFinite(rowIndex)) {
        return;
      }
      if (albumId) {
        const albumTracks = tracksForAlbum(albumId);
        if (!albumTracks[rowIndex]) {
          return;
        }
        queue = albumTracks;
        index = rowIndex;
        queueType = "album";
        goTo(rowIndex, 0, true);
      } else if (radioQueue[rowIndex]) {
        queue = radioQueue;
        queueType = "all";
        goTo(rowIndex, 0, true);
      }
    }
  });

  for (const input of all<HTMLInputElement>("[data-mp-seek]")) {
    input.addEventListener("pointerdown", () => {
      seeking = true;
    });
    input.addEventListener("input", () => {
      seeking = true;
      if (!audio.dataset.src) {
        const track = current();
        if (track) {
          loadTrack(track, 0);
        }
      }
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        seekTo((Number(input.value) / 1000) * audio.duration);
      }
    });
    const stopSeeking = () => {
      seeking = false;
      updateTimeUI();
    };
    input.addEventListener("change", stopSeeking);
    input.addEventListener("pointerup", stopSeeking);
    input.addEventListener("keyup", stopSeeking);
  }

  for (const input of all<HTMLInputElement>("[data-mp-volume]")) {
    input.addEventListener("input", () => {
      audio.muted = false;
      audio.volume = clamp(Number(input.value), 0, 1);
    });
  }

  audio.addEventListener("play", () => {
    updatePlayingUI();
    syncDock();
    saveThrottled();
    const track = current();
    setStatus(track ? `Playing ${track.title}` : "");
  });
  audio.addEventListener("pause", () => {
    updatePlayingUI();
    saveState();
  });
  audio.addEventListener("ended", () => {
    if (loop) {
      seekTo(0);
      audio.play().catch((error: any) => {
        if (!error || error.name !== "NotAllowedError") {
          setStatus("This track could not be played.");
        }
        updatePlayingUI();
      });
      return;
    }
    if (queueType === "track") {
      // A practice page stops when its song is over instead of moving on.
      seekTo(0);
      updatePlayingUI();
      saveState();
      return;
    }
    next(true);
  });
  audio.addEventListener("timeupdate", () => {
    updateTimeUI();
    saveThrottled();
  });
  audio.addEventListener("loadedmetadata", () => {
    if (pendingSeek !== null) {
      const duration = Number.isFinite(audio.duration) ? audio.duration : pendingSeek;
      audio.currentTime = clamp(pendingSeek, 0, duration);
      pendingSeek = null;
    }
    updateTimeUI();
    updatePlayingUI();
  });
  audio.addEventListener("durationchange", updateTimeUI);
  audio.addEventListener("volumechange", updateVolumeUI);
  audio.addEventListener("error", () => {
    setStatus("This track could not be loaded.");
    updatePlayingUI();
  });

  const mediaSession = (navigator as any).mediaSession;
  if (mediaSession) {
    const actions: Array<[any, any]> = [
      ["play", () => togglePlay()],
      ["pause", () => audio.pause()],
      ["previoustrack", () => previous()],
      ["nexttrack", () => next(true)],
      ["seekbackward", () => seekTo(audio.currentTime - 10)],
      ["seekforward", () => seekTo(audio.currentTime + 10)],
    ];
    for (const [action, handler] of actions) {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // Not every browser supports every media action.
      }
    }
  }

  window.addEventListener("pagehide", saveState);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      saveState();
    }
  });

  updateCurrentInfo();
  renderQueue();
  updateVolumeUI();
  updateTimeUI();
  updatePlayingUI();
  updateLoopUI();
  syncDock();

  if (startTime > 0 || autoplayOnLoad) {
    const track = current();
    if (track) {
      loadTrack(track, startTime);
      updateCurrentInfo();
      if (autoplayOnLoad) {
        audio.play().catch(() => {
          // Autoplay can be blocked after navigation; the restored position is kept.
          updatePlayingUI();
          saveState();
        });
      }
      renderQueue();
    }
  }
};

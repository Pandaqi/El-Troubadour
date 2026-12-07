// Persistent music player for El Troubadour.
// The playlist data is rendered into #mp-config by Hugo.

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
type Config = { albums?: RawAlbum[]; context?: PlayerContext };
type QueueType = "all" | "album";
type SavedState = {
  src: string;
  time: number;
  volume: number;
  muted: boolean;
  playing: boolean;
  queueType: QueueType;
  albumId?: string;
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
      queueType: parsed.queueType === "all" ? "all" : "album",
      albumId: typeof parsed.albumId === "string" ? parsed.albumId : undefined,
    };
  } catch {
    return null;
  }
};

export const initMusicPlayer = () => {
  const configElement = document.getElementById("mp-config");
  const audio = document.querySelector<HTMLAudioElement>("[data-mp-audio]");
  if (!configElement || !audio) {
    return;
  }

  let config: Config;
  try {
    const raw = configElement.textContent || "{}";
    const parsed = JSON.parse(raw);
    config = typeof parsed === "string" ? JSON.parse(parsed) : parsed;
  } catch {
    return;
  }
  if (!config || typeof config !== "object") {
    return;
  }

  const albums: RawAlbum[] = Array.isArray(config.albums) ? config.albums : [];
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
        color: album.color || "#F3F3F3",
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
  const context: PlayerContext =
    config.context && typeof config.context === "object" ? config.context : { type: "all" };

  let queue: Track[] = [];
  let index = 0;
  let queueType: QueueType = context.type === "all" ? "all" : "album";
  let startTime = 0;
  let autoplayOnLoad = false;
  let playbackHasStarted = Boolean(saved && savedTrack && (saved.playing || saved.time > 0));

  const buildContextQueue = (): { tracks: Track[]; start: number; type: QueueType } => {
    if (context.type === "track" && context.trackSrc) {
      const track = allTracks.find((item) => item.src === context.trackSrc);
      if (track) {
        const albumTracks = tracksForAlbum(track.albumId);
        if (albumTracks.length) {
          const trackIndex = albumTracks.findIndex((item) => item.src === track.src);
          return { tracks: albumTracks, start: Math.max(0, trackIndex), type: "album" };
        }
        return { tracks: [track], start: 0, type: "album" };
      }
    }
    if (context.type === "album" && context.albumId) {
      const albumTracks = tracksForAlbum(context.albumId);
      if (albumTracks.length) {
        return { tracks: albumTracks, start: 0, type: "album" };
      }
    }
    return { tracks: shuffle(allTracks), start: 0, type: "all" };
  };

  if (saved && savedTrack && saved.playing) {
    if (saved.queueType === "all") {
      const shuffled = shuffle(allTracks);
      const savedIndex = shuffled.findIndex((track) => track.src === savedTrack.src);
      if (savedIndex > 0) {
        const [track] = shuffled.splice(savedIndex, 1);
        shuffled.unshift(track);
      }
      queue = shuffled;
      index = 0;
      queueType = "all";
    } else {
      const albumTracks = tracksForAlbum(savedTrack.albumId);
      const trackIndex = albumTracks.findIndex((track) => track.src === savedTrack.src);
      queue = albumTracks.length ? albumTracks : [savedTrack];
      index = Math.max(0, trackIndex);
      queueType = "album";
    }
    startTime = saved.time;
    autoplayOnLoad = true;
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
      if (track) {
        root.style.setProperty("--mp-accent", track.color);
      }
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
        items = queue;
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
          button.dataset.mpAlbum = albumId;
        }
        button.setAttribute("aria-label", `Play ${track.title}`);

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
        albumId: track.albumId,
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

  const inlineInView = () => {
    if (!inline || inlineDismissed || inline.hidden) {
      return false;
    }
    const rect = inline.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  };

  const syncDock = () => {
    if (!dock) {
      return;
    }
    const visible = inlineInView();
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
    const fab = dock.querySelector<HTMLElement>("[data-mp-fab]");
    if (fab) {
      fab.setAttribute("aria-expanded", dockOpen ? "true" : "false");
    }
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
      const observer = new IntersectionObserver(() => syncDock(), { threshold: [0, 0.01] });
      observer.observe(inline);
    }
    window.addEventListener("scroll", syncDock, { passive: true });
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
      const track = current();
      if (contextAlbum && track && track.albumId !== contextAlbum) {
        const albumTracks = tracksForAlbum(contextAlbum);
        if (albumTracks.length) {
          queue = albumTracks;
          index = 0;
          queueType = "album";
          goTo(0, 0, true);
        }
      } else {
        togglePlay();
      }
      return;
    }

    if (target.closest("[data-mp-next]")) {
      next(true);
      return;
    }
    if (target.closest("[data-mp-prev]")) {
      previous();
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
      const albumId = row.dataset.mpAlbum || "";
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
      } else if (queue[rowIndex]) {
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
    saveThrottled();
    const track = current();
    setStatus(track ? `Playing ${track.title}` : "");
  });
  audio.addEventListener("pause", () => {
    updatePlayingUI();
    saveState();
  });
  audio.addEventListener("ended", () => next(true));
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
    }
  }
};

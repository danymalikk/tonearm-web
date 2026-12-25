// Plays videos with YouTube's own player, which must stay visible while it plays.

let api;

/** Loads YouTube's player code once. Called early, so the first tap can start a video at once. */
export function loadPlayer() {
  api ??= new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => { api = undefined; script.remove(); reject(new Error("offline")); };
    document.head.append(script);
  });
  return api;
}

export class Player {
  #element;
  #changed;
  #player;
  #ready = false;
  #waiting = 0;
  #automatic = false;

  queue = [];
  index = -1;
  state = "idle"; // idle, loading, playing, paused, blocked, failed

  /** `changed` runs whenever the state or the current video changes. */
  constructor(element, changed) {
    this.#element = element;
    this.#changed = changed;
  }

  get current() { return this.queue[this.index]; }
  get hasNext() { return this.index + 1 < this.queue.length; }
  get position() { return this.#ready ? this.#player.getCurrentTime() || 0 : 0; }
  get duration() { return (this.#ready && this.#player.getDuration()) || this.current?.seconds || 0; }

  play(queue, index) {
    this.queue = queue;
    this.#open(index, false);
  }

  toggle() {
    if (!this.#ready) return;
    if (this.state === "playing") this.#player.pauseVideo();
    else if (this.state === "failed") this.#open(this.index, false);
    else this.#player.playVideo();
  }

  next(automatic = false) {
    if (this.hasNext) this.#open(this.index + 1, automatic);
  }

  previous() {
    if (this.position > 3 || this.index === 0) this.seek(0);
    else this.#open(this.index - 1, false);
  }

  seek(time) {
    if (this.#ready) this.#player.seekTo(time, true);
  }

  close() {
    if (this.#ready) this.#player.stopVideo();
    this.queue = [];
    this.index = -1;
    this.#set("idle");
  }

  async #open(index, automatic) {
    this.index = index;
    this.#automatic = automatic;
    this.#set("loading");
    // Reusing one player matters: phones let it start the next song after the first tap.
    if (this.#ready) this.#player.loadVideoById(this.current.id);
    else if (!this.#player) await this.#create();
  }

  async #create() {
    let YT;
    try {
      YT = window.YT?.Player ? window.YT : await loadPlayer();
    } catch {
      this.#set("failed");
      return;
    }
    if (this.#player || !this.current) return;
    const first = this.current.id;
    this.#player = new YT.Player(this.#element, {
      videoId: first,
      playerVars: { autoplay: 1, playsinline: 1, controls: 0, rel: 0, origin: location.origin },
      events: {
        onReady: () => {
          this.#ready = true;
          if (!this.current) this.#player.stopVideo();
          else if (this.current.id !== first) this.#player.loadVideoById(this.current.id);
          else this.#player.playVideo();
        },
        onStateChange: ({ data }) => this.#stateChanged(data, YT.PlayerState),
        onAutoplayBlocked: () => { if (this.state === "loading") this.#set("blocked"); },
        onError: () => this.#failed(),
      },
    });
  }

  #stateChanged(value, states) {
    if (!this.current) return;
    if (value === states.PLAYING) this.#set("playing");
    else if (value === states.PAUSED) this.#set("paused");
    else if (value === states.ENDED) {
      if (this.hasNext) this.next(true);
      else this.#set("paused");
    }
  }

  #failed() {
    if (!this.current) return;
    // While moving through the list, skip what won't play. A video the listener chose gets a message.
    if (this.#automatic && this.hasNext) this.next(true);
    else this.#set("failed");
  }

  #set(state) {
    this.state = state;
    clearTimeout(this.#waiting);
    // Not every phone reports a refused start, so a long silence counts as one.
    if (state === "loading") {
      this.#waiting = setTimeout(() => { if (this.state === "loading") this.#set("blocked"); }, 6000);
    }
    this.#changed();
  }
}

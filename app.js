import {
  addRecent, clock, detailsURL, failure, guessCountry, nextReset, popularURL, readIDs, readVideos,
  searchKey, searchURL,
} from "./youtube.js";
import { Player, loadPlayer } from "./player.js";

const $ = (id) => document.getElementById(id);
const [input, content, status] = ["query", "content", "status"].map($);

const isAppleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// Private browsing can refuse storage. The app still works, it just forgets.
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* nothing to do */ }
  },
};

const region = guessCountry(Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language);
const savedRecents = store.get("recents", []);
const savedKey = store.get("youtubeKey", "");
const state = {
  screen: "home", // home, typing, results
  recents: Array.isArray(savedRecents) ? savedRecents.filter((entry) => typeof entry === "string") : [],
  key: typeof savedKey === "string" ? savedKey : "",
  editingKey: false,
  term: "",
  found: null, // { videos, page }
  loadingMore: false,
  error: null,
  popular: null,
  popularError: null,
};

// MARK: YouTube search

const DAY = 24 * 60 * 60 * 1000;

/** Only 100 searches a day are free, so repeats within a day are answered from this device. */
const cache = {
  read(name) {
    const saved = store.get("youtubeResults", {})[name];
    return saved && Date.now() - saved.time < DAY ? saved.value : null;
  },
  write(name, value) {
    const entries = Object.entries(store.get("youtubeResults", {}))
      .filter(([key, saved]) => key !== name && Date.now() - saved.time < DAY)
      .sort((a, b) => b[1].time - a[1].time)
      .slice(0, 39);
    store.set("youtubeResults", Object.fromEntries([[name, { time: Date.now(), value }], ...entries]));
  },
};

let request = new AbortController();

async function load(url, { signal, key = state.key } = {}) {
  const slow = new AbortController();
  const stop = () => slow.abort();
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, 15000);
  try {
    const response = await fetch(url, {
      signal: slow.signal, credentials: "omit", headers: { "X-Goog-Api-Key": key },
    });
    if (!response.ok) throw new Error(failure(response.status, await response.json().catch(() => null)));
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

async function fetchPage(term, page, signal) {
  const reply = await load(searchURL(term, region, page), { signal });
  const ids = readIDs(reply);
  const videos = ids.length ? readVideos(await load(detailsURL(ids), { signal }), region, ids) : [];
  return { videos, page: reply.nextPageToken ?? "" };
}

function cancel() {
  request.abort();
  request = new AbortController();
  state.found = null;
  state.error = null;
  state.loadingMore = false;
}

/** Starting a search cancels the one before, so a slow reply can't replace newer results. */
async function find(term) {
  cancel();
  const { signal } = request;
  state.term = term;
  const name = `search ${region} ${searchKey(term)}`;
  state.found = cache.read(name);
  render();
  if (state.found) return;
  try {
    const found = await fetchPage(term, "", signal);
    if (signal.aborted) return;
    state.found = found;
    cache.write(name, found);
  } catch (error) {
    if (signal.aborted) return;
    state.error = error;
  }
  render();
}

async function findMore() {
  const { signal } = request;
  const { term, found } = state;
  state.loadingMore = true;
  state.error = null;
  render();
  try {
    const more = await fetchPage(term, found.page, signal);
    if (signal.aborted) return;
    const known = new Set(found.videos.map((video) => video.id));
    state.found = { videos: [...found.videos, ...more.videos.filter((video) => !known.has(video.id))], page: more.page };
    cache.write(`search ${region} ${searchKey(term)}`, state.found);
  } catch (error) {
    if (signal.aborted) return;
    state.error = error;
  }
  state.loadingMore = false;
  render();
}

/** Popular music doesn't count towards the search limit. */
async function fetchPopular(key = state.key) {
  const videos = readVideos(await load(popularURL(region), { key }), region);
  cache.write(`popular ${region}`, videos);
  return videos;
}

async function loadPopular() {
  state.popularError = null;
  state.popular = cache.read(`popular ${region}`);
  render();
  if (state.popular) return;
  try {
    state.popular = await fetchPopular();
  } catch (error) {
    state.popularError = error;
  }
  if (state.screen === "home") render();
}

// MARK: Actions

function edit() {
  const term = input.value.trim();
  cancel();
  state.screen = term ? "typing" : "home";
  render();
}

function submit(text) {
  const term = text.trim();
  if (!term || !state.key) return;
  input.value = term;
  input.blur();
  state.recents = addRecent(state.recents, term);
  store.set("recents", state.recents);
  state.screen = "results";
  find(term);
  scrollTo(0, 0);
}

function setRecents(entries) {
  state.recents = entries;
  store.set("recents", entries);
  render();
  input.focus({ preventScroll: true });
}

function editKey() {
  state.editingKey = true;
  $("key").value = "";
  $("key-note").textContent = "";
  render();
  scrollTo(0, 0);
  $("key").focus();
}

/** A key is saved only after Google accepts it. */
async function saveKey() {
  const key = $("key").value.trim();
  if (!key) return;
  // Request headers can't carry other characters, and Google's keys never use them.
  if (!/^[\w.-]+$/.test(key)) {
    $("key-note").textContent = "That doesn't look like a key. Copy it again from Google.";
    return;
  }
  $("key-save").disabled = true;
  $("key-note").textContent = "Checking…";
  try {
    state.popular = await fetchPopular(key);
    state.popularError = null;
    state.key = key;
    state.editingKey = false;
    store.set("youtubeKey", key);
    $("key").value = "";
    $("key-note").textContent = "";
    loadPlayer().catch(() => { /* tried again on the first tap */ });
    render();
  } catch (error) {
    $("key-note").textContent = explain(error).join(". ");
  }
  $("key-save").disabled = false;
}

// MARK: Player

const player = new Player($("video"), renderPlayer);
let seeking = false;

function renderPlayer() {
  const { current, state: now } = player;
  $("player").hidden = !current;
  if (!current) {
    markCurrent();
    return;
  }
  $("now-title").textContent = current.title;
  $("now-channel").textContent = current.channel;
  const playing = now === "playing";
  $("toggle").setAttribute("aria-label", playing ? "Pause" : "Play");
  $("toggle-icon").setAttribute("href", playing ? "#i-pause" : "#i-play");
  $("next").disabled = !player.hasNext;
  $("timeline").hidden = current.live;

  const note = $("player-note");
  note.replaceChildren();
  if (now === "loading") note.textContent = "Loading…";
  if (now === "blocked") note.textContent = "Tap the video to start.";
  if (now === "failed") {
    note.append("This won't play here. ", make("a", {
      href: `https://www.youtube.com/watch?v=${current.id}`, target: "_blank", rel: "noopener", textContent: "Open in YouTube",
    }));
  }
  renderTime();
  markCurrent();
}

function renderTime() {
  if (!player.current || seeking) return;
  const { position, duration } = player;
  $("seek").max = Math.floor(duration);
  $("seek").value = Math.floor(position);
  showTime(position, duration);
}

function showTime(position, duration) {
  $("elapsed").textContent = clock(position);
  $("left").textContent = `-${clock(duration - position)}`;
  $("seek").setAttribute("aria-valuetext", `${clock(position)} of ${clock(duration)}`);
}

function markCurrent() {
  for (const row of content.querySelectorAll(".song")) {
    const current = row.dataset.id === player.current?.id;
    row.classList.toggle("current", current);
    if (current) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
}

// MARK: Page

/** Text is always set as text, never as HTML, because it comes from the network. */
function make(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

function heading(text, action) {
  return make("div", { className: "heading" }, make("h2", { textContent: text }), ...(action ? [action] : []));
}

function songList(videos) {
  return make("ul", {}, ...videos.map((video, index) => {
    const length = video.live ? "Live" : clock(video.seconds);
    const row = make("button", { type: "button", className: "song", onclick: () => player.play(videos, index) },
      make("span", { textContent: video.title }),
      make("small", { textContent: [video.channel, length].filter(Boolean).join(" · ") }));
    row.dataset.id = video.id;
    return make("li", {}, row);
  }));
}

function termList(terms, removable = false) {
  return make("ul", {}, ...terms.map((term) => {
    const row = make("button", { type: "button", className: "term", onclick: () => submit(term) },
      icon("clock"), make("span", { textContent: term }));
    if (!removable) return make("li", {}, row);
    const remove = make("button", {
      type: "button",
      className: "remove",
      ariaLabel: `Remove ${term} from recent searches`,
      onclick: () => setRecents(state.recents.filter((entry) => entry !== term)),
    }, icon("close"));
    return make("li", {}, row, remove);
  }));
}

function notice(title, message, label, action) {
  return make("div", { className: "notice" },
    ...(title ? [make("h2", { textContent: title })] : []),
    make("p", { textContent: message }),
    ...(action ? [make("button", { type: "button", textContent: label, onclick: action })] : []));
}

function explain(error) {
  if (!navigator.onLine) return ["You're offline", "Check your connection and try again"];
  switch (error.message) {
    case "limit": {
      const time = nextReset().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      return ["Today's free searches are used up", `Searching works again at ${time}. Recent searches from today still open`];
    }
    case "busy": return ["Too many searches at once", "Wait a minute, then try again"];
    case "key": return ["Google didn't accept the key", "Check that you copied all of it, or create a new one"];
    case "disabled": return ["YouTube search isn't turned on", "In Google Cloud, enable YouTube Data API v3 for this key's project, and allow the key to use it. It can take a few minutes"];
    case "blocked": return ["This key doesn't allow this website", `In Google Cloud, add ${location.origin}/* to the key's websites`];
    default: return ["Couldn't reach YouTube", "Check your connection, or wait a moment, then try again"];
  }
}

function problem(error, retry) {
  const [title, message] = explain(error);
  const isKey = ["key", "disabled", "blocked"].includes(error.message) && navigator.onLine;
  return notice(title, `${message}.`, isKey ? "Change key" : "Try again", isKey ? editKey : retry);
}

function home() {
  const parts = [];
  if (state.recents.length) {
    const clear = make("button", {
      type: "button", textContent: "Clear", ariaLabel: "Clear all recent searches", onclick: () => setRecents([]),
    });
    parts.push(heading("Recent", clear), termList(state.recents.slice(0, 5), true));
  }
  if (state.popularError) parts.push(problem(state.popularError, loadPopular));
  else if (!state.popular) parts.push(notice("", "Loading…"));
  else if (state.popular.length) parts.push(heading("Popular music"), songList(state.popular));
  return parts;
}

/** Searches start only when asked, because each one uses up part of the daily limit. */
function typing() {
  const term = input.value.trim();
  const key = searchKey(term);
  const recent = state.recents
    .filter((entry) => searchKey(entry).includes(key) && searchKey(entry) !== key).slice(0, 4);
  const search = make("button", { type: "button", className: "term", onclick: () => submit(term) },
    icon("search"), make("span", { textContent: `Search for “${term}”` }));
  return [make("ul", {}, make("li", {}, search)), ...(recent.length ? [termList(recent)] : [])];
}

function results() {
  if (!state.found) return [state.error ? problem(state.error, () => find(state.term)) : notice("", "Loading…")];
  const { videos, page } = state.found;
  if (!videos.length && !page) return [notice("Nothing found", "Check the spelling, or try other words.")];
  const parts = [songList(videos)];
  if (state.error) parts.push(problem(state.error, findMore));
  else if (page) {
    parts.push(make("button", {
      type: "button", className: "more", disabled: state.loadingMore, onclick: findMore,
      textContent: state.loadingMore ? "Loading…" : "More results",
    }));
  }
  return parts;
}

function render() {
  const setup = !state.key || state.editingKey;
  const atHome = state.screen === "home";
  $("setup").hidden = !setup;
  $("key-cancel").hidden = !state.key;
  $("header").hidden = setup;
  content.hidden = setup;
  $("clear").hidden = input.value === "";
  $("change-key").hidden = setup;
  $("footer").hidden = !setup && !atHome;
  $("install").hidden = !(setup || atHome) || !isAppleMobile
    || navigator.standalone === true || store.get("installHidden", false);
  if (setup) return;

  content.replaceChildren(...{ home, typing, results }[state.screen]());
  markCurrent();
  const count = content.querySelectorAll(".song").length;
  const title = content.querySelector(".notice h2")?.textContent;
  status.textContent = state.screen === "results" ? title || (count ? `${count} results` : "Loading") : "";
}

// MARK: Start

$("form").addEventListener("submit", (event) => { event.preventDefault(); submit(input.value); });
input.addEventListener("input", edit);
$("clear").addEventListener("click", () => { input.value = ""; edit(); input.focus(); });
$("install-close").addEventListener("click", () => { store.set("installHidden", true); render(); });

$("site").textContent = `${location.origin}/*`;
$("key-form").addEventListener("submit", (event) => { event.preventDefault(); saveKey(); });
$("key-cancel").addEventListener("click", () => { state.editingKey = false; render(); });
$("change-key").addEventListener("click", editKey);

$("toggle").addEventListener("click", () => player.toggle());
$("next").addEventListener("click", () => player.next());
$("previous").addEventListener("click", () => player.previous());
$("player-close").addEventListener("click", () => player.close());
$("seek").addEventListener("input", () => { seeking = true; showTime(Number($("seek").value), player.duration); });
$("seek").addEventListener("change", () => { seeking = false; player.seek(Number($("seek").value)); });
setInterval(() => { if (player.state === "playing") renderTime(); }, 500);

addEventListener("online", () => { if (state.key && state.popularError) loadPopular(); });

// The first version saved Apple Music's country, which is no longer used.
try { localStorage.removeItem("country"); } catch { /* nothing to do */ }

render();
if (state.key) {
  loadPopular();
  loadPlayer().catch(() => { /* tried again on the first tap */ });
}
navigator.serviceWorker?.register("sw.js").catch(() => { /* works without it, but not offline */ });

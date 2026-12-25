import {
  STOREFRONTS, addRecent, chartURL, guessCountry, musicAppLink, rank, readChart, readSearch,
  searchKey, searchURL, suggestions,
} from "./music.js";

const $ = (id) => document.getElementById(id);
const [form, input, content, status] = ["form", "query", "content", "status"].map($);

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

const savedCountry = store.get("country", null);
const savedRecents = store.get("recents", []);
const state = {
  screen: "home", // home, typing, results
  recents: Array.isArray(savedRecents) ? savedRecents.filter((entry) => typeof entry === "string") : [],
  country: STOREFRONTS.includes(savedCountry)
    ? savedCountry
    : guessCountry(Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language),
  found: null,
  error: null,
  chart: null,
  chartCountry: "",
  chartError: null,
  openedID: "",
};

// MARK: Apple's feeds

/** Apple allows about 20 searches a minute, so repeats are answered from here. */
const cache = new Map();
let request = new AbortController();
let debounce = 0;

async function load(url, signal) {
  const slow = new AbortController();
  const stop = () => slow.abort();
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, 15000);
  try {
    const response = await fetch(url, { signal: slow.signal, credentials: "omit" });
    if (response.status === 403 || response.status === 429) throw new Error("busy");
    if (!response.ok) throw new Error("unknown");
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** Starting a search cancels the one before, so a slow reply can't replace newer results. */
function find(term, delay = 0) {
  cancel();
  const { signal } = request;
  const { country } = state;
  const key = `${country} ${searchKey(term)}`;
  if (cache.has(key)) {
    state.found = cache.get(key);
    render();
    return;
  }
  render();
  debounce = setTimeout(async () => {
    try {
      const found = readSearch(await load(searchURL(term, country), signal), country);
      if (signal.aborted) return;
      if (cache.size >= 100) cache.clear();
      cache.set(key, found);
      state.found = found;
    } catch (error) {
      if (signal.aborted) return;
      state.error = error;
    }
    render();
  }, delay);
}

function cancel() {
  clearTimeout(debounce);
  request.abort();
  request = new AbortController();
  state.found = null;
  state.error = null;
}

async function loadChart() {
  const { country } = state;
  state.chart = null;
  state.chartError = null;
  render();
  try {
    let from = country;
    let songs = readChart(await load(chartURL(country)), country);
    // Countries without an iTunes Store have an empty chart.
    if (!songs.length && country !== "us") {
      from = "us";
      songs = readChart(await load(chartURL("us")), country);
    }
    if (country !== state.country) return;
    state.chart = songs;
    state.chartCountry = from;
  } catch (error) {
    if (country !== state.country) return;
    state.chartError = error;
  }
  if (state.screen === "home") render();
}

// MARK: Actions

function edit() {
  const term = input.value.trim();
  state.screen = term ? "typing" : "home";
  if (term) {
    find(term, 400);
  } else {
    cancel();
    render();
  }
}

function submit(text) {
  const term = text.trim();
  if (!term) return;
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

let openTimer = 0;

function opened(song, row) {
  state.openedID = song.id;
  content.querySelector(".song.opened")?.classList.remove("opened");
  row.classList.add("opened");
  if (!isAppleMobile) return;
  // The page stays visible when the Music app didn't take over.
  $("opened").hidden = true;
  $("opened-link").href = song.link;
  clearTimeout(openTimer);
  openTimer = setTimeout(() => { $("opened").hidden = false; }, 2500);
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

function songList(songs) {
  return make("ul", {}, ...songs.map((song) => {
    const text = [
      make("span", { textContent: song.title }),
      make("small", { textContent: song.link ? song.artist : `${song.artist} · Not available in your country` }),
    ];
    if (!song.link) return make("li", {}, make("div", { className: "song unavailable" }, ...text));
    const row = make("a", {
      className: song.id === state.openedID ? "song opened" : "song",
      href: isAppleMobile ? musicAppLink(song.link) : song.link,
    }, ...text);
    if (!isAppleMobile) Object.assign(row, { target: "_blank", rel: "noopener noreferrer" });
    row.addEventListener("click", () => opened(song, row));
    return make("li", {}, row);
  }));
}

function termList(terms, symbol, removable = false) {
  return make("ul", {}, ...terms.map((term) => {
    const row = make("button", { type: "button", className: "term", onclick: () => submit(term) },
      icon(symbol), make("span", { textContent: term }));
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

function notice(title, message, retry) {
  return make("div", { className: "notice" },
    make("h2", { textContent: title }),
    make("p", { textContent: message }),
    ...(retry ? [make("button", { type: "button", textContent: "Try again", onclick: retry })] : []));
}

function failure(error, retry) {
  if (!navigator.onLine) return notice("You're offline", "Check your connection and try again.", retry);
  if (error.message === "busy") {
    return notice("Too many searches", "Apple limits searches per minute. Wait a moment, then try again.", retry);
  }
  return notice("Couldn't reach Apple Music", "Check your connection, or wait a moment, then try again.", retry);
}

const loading = () => notice("", "Loading…");

function home() {
  const parts = [];
  if (state.recents.length) {
    const clear = make("button", {
      type: "button", textContent: "Clear", ariaLabel: "Clear all recent searches", onclick: () => setRecents([]),
    });
    parts.push(heading("Recent", clear), termList(state.recents.slice(0, 5), "clock", true));
  }
  if (state.chartError) parts.push(failure(state.chartError, loadChart));
  else if (!state.chart) parts.push(loading());
  else if (state.chart.length) {
    const elsewhere = state.chartCountry !== state.country;
    parts.push(heading(elsewhere ? "Popular in the US" : "Popular now"), songList(state.chart));
  }
  return parts;
}

function typing() {
  const term = input.value;
  const key = searchKey(term);
  const recent = state.recents.filter((entry) => searchKey(entry).includes(key)).slice(0, 2);
  const parts = recent.length ? [termList(recent, "clock")] : [];
  if (state.error) return [...parts, failure(state.error, () => submit(term))];
  if (!state.found) return parts.length ? parts : [loading()];
  const used = new Set(recent.map(searchKey));
  const ideas = suggestions(state.found, term).filter((idea) => !used.has(searchKey(idea)));
  if (ideas.length) parts.push(termList(ideas, "search"));
  const songs = rank(state.found, term).slice(0, 8);
  parts.push(...(songs.length ? [heading("Songs"), songList(songs)] : [nothing()]));
  return parts;
}

function results() {
  const term = input.value;
  if (state.error) return [failure(state.error, () => submit(term))];
  if (!state.found) return [loading()];
  const songs = rank(state.found, term);
  return songs.length ? [songList(songs)] : [nothing()];
}

const nothing = () => notice("No songs found", "Check the spelling, or try the artist's name.");

function render() {
  $("clear").hidden = input.value === "";
  $("footer").hidden = state.screen !== "home";
  $("install").hidden = state.screen !== "home" || !isAppleMobile
    || navigator.standalone === true || store.get("installHidden", false);
  content.replaceChildren(...{ home, typing, results }[state.screen]());

  const count = content.querySelectorAll(".song").length;
  const title = content.querySelector(".notice h2")?.textContent;
  status.textContent = state.screen === "home" ? "" : title || (count ? `${count} songs` : "");
}

// MARK: Start

form.addEventListener("submit", (event) => { event.preventDefault(); submit(input.value); });
input.addEventListener("input", edit);
$("clear").addEventListener("click", () => { input.value = ""; edit(); input.focus(); });
$("opened-close").addEventListener("click", () => { $("opened").hidden = true; });
$("opened-link").addEventListener("click", () => { $("opened").hidden = true; });
$("install-close").addEventListener("click", () => { store.set("installHidden", true); render(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearTimeout(openTimer);
    $("opened").hidden = true;
  }
});
addEventListener("online", () => { if (state.chartError) loadChart(); });

const names = new Intl.DisplayNames(["en"], { type: "region" });
$("country").append(...STOREFRONTS
  .map((code) => [code, names.of(code.toUpperCase())])
  .sort((a, b) => a[1].localeCompare(b[1]))
  .map(([code, name]) => new Option(name, code, false, code === state.country)));
$("country").addEventListener("change", (event) => {
  state.country = event.target.value;
  store.set("country", state.country);
  loadChart();
});

loadChart();
navigator.serviceWorker?.register("sw.js").catch(() => { /* works without it, but not offline */ });

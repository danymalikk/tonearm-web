// Search rules shared with the iPhone app. No page code in here, so it can be tested alone.

export const STOREFRONTS = (
  "ae ag ai al am ao ar at au az ba bb be bf bg bh bj bm bn bo br bs bt bw by bz ca cd cg ch ci cl cm cn co cr cv " +
  "cy cz de dk dm do dz ec ee eg es fi fj fm fr ga gb gd ge gh gm gr gt gw gy hk hn hr hu id ie il in iq is it jm " +
  "jo jp ke kg kh kn kr kw ky kz la lb lc lk lr lt lu lv ly ma md me mg mk ml mm mn mo mr ms mt mu mv mw mx my mz " +
  "na ne ng ni nl no np nz om pa pe pg ph pk pl pt pw py qa ro rs ru rw sa sb sc se sg si sk sl sn sr st sv sz tc " +
  "td th tj tm tn to tr tt tw tz ua ug us uy uz vc ve vg vn vu xk ye za zm zw"
).split(" ");

/** Form used to compare text regardless of case, accents, or outer spaces. */
export const searchKey = (text) =>
  text.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function searchURL(term, country) {
  // Never add media=music: Apple then redirects iPhones to an address web pages can't read.
  const query = new URLSearchParams({ term, country, entity: "song", limit: "50" });
  return `https://itunes.apple.com/search?${query}`;
}

export const chartURL = (country) => `https://itunes.apple.com/${country}/rss/topsongs/limit=25/json`;

/** Apple's link for a song, moved to the listener's country. Anything else is refused. */
export function songLink(address, country) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "music.apple.com") return null;
  const id = url.searchParams.get("i");
  url.pathname = url.pathname.replace(/^\/[a-z]{2}\//, `/${country}/`);
  url.search = id ? `?i=${encodeURIComponent(id)}` : "";
  return url.href;
}

/** Same address, but handled by the Music app instead of the browser. */
export const musicAppLink = (link) => link.replace(/^https:/, "music:");

export function readSearch(reply, country) {
  return (reply.results ?? [])
    .filter((row) => row.trackId && row.trackName && row.artistName)
    .map((row) => ({
      id: String(row.trackId),
      title: row.trackName,
      artist: row.artistName,
      album: row.collectionName ?? "",
      track: row.trackNumber ?? 0,
      link: row.isStreamable ? songLink(row.trackViewUrl, country) : null,
    }));
}

export function readChart(reply, country) {
  return distinct([reply.feed?.entry ?? []].flat().map((entry) => {
    const page = [entry.link ?? []].flat().find((link) => link.attributes?.type === "text/html");
    return {
      id: entry.id?.attributes?.["im:id"] ?? "",
      title: entry["im:name"]?.label ?? "",
      artist: entry["im:artist"]?.label ?? "",
      link: songLink(page?.attributes?.href, country),
    };
  }).filter((song) => song.title && song.link));
}

/** Exact titles first, then the named album in track order, then Apple's other matches. */
export function rank(found, term) {
  const key = searchKey(term);
  const exact = found.filter((song) => searchKey(song.title) === key);
  const album = found.filter((song) => namesAlbum(key, song)).sort((a, b) => a.track - b.track);
  return distinct([...exact, ...album, ...found]);
}

function namesAlbum(key, song) {
  const [album, artist] = [searchKey(song.album), searchKey(song.artist)];
  return album !== "" && [album, `${album} ${artist}`, `${artist} ${album}`].includes(key);
}

/** One row per title and artist. A copy that can be opened wins. */
function distinct(songs) {
  const best = new Map();
  for (const song of songs) {
    const key = `${searchKey(song.title)}\n${searchKey(song.artist)}`;
    const current = best.get(key);
    if (!current || (!current.link && song.link)) best.set(key, song);
  }
  return [...best.values()];
}

/** Artists and titles that contain a word starting with the typed text. */
export function suggestions(found, term, limit = 4) {
  const key = searchKey(term);
  if (!key) return [];
  const seen = new Set([key]);
  return [...found.map((song) => song.artist), ...found.map((song) => song.title)].filter((text) => {
    const candidate = searchKey(text);
    if (!(candidate.startsWith(key) || candidate.includes(` ${key}`)) || seen.has(candidate)) return false;
    seen.add(candidate);
    return true;
  }).slice(0, limit);
}

export function addRecent(entries, term, limit = 20) {
  const key = searchKey(term);
  return key ? [term.trim(), ...entries.filter((entry) => searchKey(entry) !== key)].slice(0, limit) : entries;
}

/** The country this device is probably in: its time zone first, then its language setting. */
export function guessCountry(timeZone, language) {
  const zones = (code) => {
    try {
      const locale = new Intl.Locale(`und-${code.toUpperCase()}`);
      return locale.getTimeZones?.() ?? locale.timeZones ?? [];
    } catch { return []; }
  };
  const byZone = STOREFRONTS.find((code) => zones(code).includes(timeZone));
  if (byZone) return byZone;
  const region = /-([a-z]{2})\b/i.exec(language ?? "")?.[1]?.toLowerCase();
  return STOREFRONTS.includes(region) ? region : "us";
}

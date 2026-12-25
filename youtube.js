// YouTube search rules. No page code in here, so it can be tested alone.

export const REGIONS = (
  "ae ag ai al am ao ar at au az ba bb be bf bg bh bj bm bn bo br bs bt bw by bz ca cd cg ch ci cl cm cn co cr cv " +
  "cy cz de dk dm do dz ec ee eg es fi fj fm fr ga gb gd ge gh gm gr gt gw gy hk hn hr hu id ie il in iq is it jm " +
  "jo jp ke kg kh kn kr kw ky kz la lb lc lk lr lt lu lv ly ma md me mg mk ml mm mn mo mr ms mt mu mv mw mx my mz " +
  "na ne ng ni nl no np nz om pa pe pg ph pk pl pt pw py qa ro rs ru rw sa sb sc se sg si sk sl sn sr st sv sz tc " +
  "td th tj tm tn to tr tt tw tz ua ug us uy uz vc ve vg vn vu xk ye za zm zw"
).split(" ");

const API = "https://www.googleapis.com/youtube/v3";

/** Form used to compare text regardless of case, accents, or outer spaces. */
export const searchKey = (text) =>
  text.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** One of the 100 free searches a day. Only videos that may play in other apps are asked for. */
export function searchURL(term, region, page) {
  const query = new URLSearchParams({
    part: "id", type: "video", videoEmbeddable: "true", videoSyndicated: "true",
    maxResults: "50", regionCode: region.toUpperCase(), q: term, fields: "nextPageToken,items/id/videoId",
  });
  if (page) query.set("pageToken", page);
  return `${API}/search?${query}`;
}

const DETAILS = {
  part: "snippet,contentDetails,status",
  fields: "items(id,snippet(title,channelTitle,liveBroadcastContent),"
    + "contentDetails(duration,regionRestriction),status/embeddable)",
};

export const detailsURL = (ids) => `${API}/videos?${new URLSearchParams({ ...DETAILS, id: ids.join(",") })}`;

export const popularURL = (region) => `${API}/videos?${new URLSearchParams({
  ...DETAILS, chart: "mostPopular", videoCategoryId: "10", maxResults: "25", regionCode: region.toUpperCase(),
})}`;

export const readIDs = (reply) => (reply.items ?? []).map((item) => item.id?.videoId).filter(Boolean);

/** Videos in the order of `ids`, leaving out the ones that can't play here. */
export function readVideos(reply, region, ids) {
  const videos = (reply.items ?? []).filter((item) => playable(item, region.toUpperCase())).map((item) => ({
    id: item.id,
    title: item.snippet.title,
    channel: (item.snippet.channelTitle ?? "").replace(/ - Topic$/, ""),
    seconds: item.snippet.liveBroadcastContent === "live" ? 0 : seconds(item.contentDetails?.duration),
    live: item.snippet.liveBroadcastContent === "live",
  }));
  return ids ? ids.map((id) => videos.find((video) => video.id === id)).filter(Boolean) : videos;
}

function playable(item, region) {
  const { allowed, blocked } = item.contentDetails?.regionRestriction ?? {};
  return /^[\w-]{11}$/.test(item.id) && Boolean(item.snippet?.title)
    && item.snippet.liveBroadcastContent !== "upcoming"
    && item.status?.embeddable !== false
    && !(allowed && !allowed.includes(region))
    && !blocked?.includes(region);
}

/** Reads YouTube's durations, such as PT1H2M3S. */
export function seconds(duration) {
  const parts = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(duration ?? "");
  if (!parts) return 0;
  const [days, hours, minutes, rest] = parts.slice(1).map((part) => Number(part ?? 0));
  return ((days * 24 + hours) * 60 + minutes) * 60 + rest;
}

/** Playback time such as 3:07 or 1:02:45. */
export function clock(value) {
  const total = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const [hours, minutes, rest] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  const two = (number) => String(number).padStart(2, "0");
  return hours ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
}

/** What went wrong, from Google's error reply: limit, busy, key, disabled, blocked, or unknown. */
export function failure(status, reply) {
  const error = reply?.error ?? {};
  const reasons = [...(error.errors ?? []), ...(error.details ?? [])].map((item) => item.reason ?? "");
  const has = (pattern) => reasons.some((reason) => pattern.test(reason));
  if (has(/^(quotaExceeded|dailyLimitExceeded)$/)) return "limit";
  // The daily search limit has its own counter, reported as a rate limit "per day".
  if (status === 429 || has(/rateLimit|RATE_LIMIT/i)) {
    return /per day|daily/i.test(JSON.stringify(error)) ? "limit" : "busy";
  }
  if (has(/^(API_KEY_INVALID|keyInvalid|keyExpired)$/)) return "key";
  if (has(/^(SERVICE_DISABLED|accessNotConfigured|API_KEY_SERVICE_BLOCKED)$/)) return "disabled";
  if (has(/^(API_KEY_HTTP_REFERRER_BLOCKED|ipRefererBlocked|API_KEY_IP_ADDRESS_BLOCKED)$/)) return "blocked";
  return status === 401 || status === 403 ? "key" : "unknown";
}

/** Google's daily limits start again at midnight in California. */
export function nextReset(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "numeric", minute: "numeric",
  }).formatToParts(now);
  const read = (type) => Number(parts.find((part) => part.type === type).value);
  const left = 24 * 60 - (read("hour") * 60 + read("minute"));
  return new Date(Math.floor(now.getTime() / 60000 + left) * 60000);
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
  const byZone = REGIONS.find((code) => zones(code).includes(timeZone));
  if (byZone) return byZone;
  const region = /-([a-z]{2})\b/i.exec(language ?? "")?.[1]?.toLowerCase();
  return REGIONS.includes(region) ? region : "us";
}

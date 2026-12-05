// api.js: small wrapper around the OpenF1 REST API (https://openf1.org).
//
// The free API allows only a few requests per second, so every request goes
// through one queue that waits between calls and retries when the server
// answers "429 Too Many Requests". Responses are cached, so picking the same
// lap twice does not download it again.

const BASE_URL = "https://api.openf1.org/v1";
const MIN_GAP_MS = 400;      // wait at least this long between two requests
const MAX_RETRIES = 4;

const cache = new Map();     // url -> Promise of the parsed JSON
let queue = Promise.resolve();
let lastRequestAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Builds a URL like /car_data?session_key=1&date>=...
// `filters` is a list of [field, operator, value], e.g. ["date", ">=", "2025-..."].
function buildUrl(endpoint, filters) {
  const query = filters
    .map(([field, op, value]) => `${field}${encodeURIComponent(op)}${encodeURIComponent(value)}`)
    .join("&");
  return `${BASE_URL}/${endpoint}?${query}`;
}

async function fetchWithRetry(url) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // Respect the minimum gap since the previous request.
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const response = await fetch(url);
    if (response.ok) {
      const data = await response.json();
      // OpenF1 sometimes answers 200 with an error object instead of a list.
      if (Array.isArray(data)) return data;
      if (data && data.detail && /no results/i.test(data.detail)) return [];
    } else if (response.status === 404) {
      return []; // OpenF1 uses 404 for "no data matches these filters"
    } else if (response.status !== 429 && response.status < 500) {
      throw new Error(`OpenF1 request failed (${response.status})`);
    }
    // Rate limited or server hiccup: back off a little longer each time.
    await sleep(1000 * (attempt + 1));
  }
  throw new Error("OpenF1 is busy right now. Please try again in a minute.");
}

// Public helper: get(endpoint, filters) -> Promise<Array>
export function get(endpoint, filters) {
  const url = buildUrl(endpoint, filters);
  if (!cache.has(url)) {
    // Chain onto the queue so requests run one after another.
    const result = queue.then(() => fetchWithRetry(url));
    queue = result.catch(() => {});        // keep the queue alive after errors
    result.catch(() => cache.delete(url)); // do not cache failures
    cache.set(url, result);
  }
  return cache.get(url);
}

export const getSessions = (year) => get("sessions", [["year", "=", year]]);
export const getDrivers = (sessionKey) => get("drivers", [["session_key", "=", sessionKey]]);
export const getLaps = (sessionKey) => get("laps", [["session_key", "=", sessionKey]]);

// Car telemetry (speed, rpm, gear, throttle, brake, drs) between two times.
export const getCarData = (sessionKey, driver, from, to) =>
  get("car_data", [
    ["session_key", "=", sessionKey],
    ["driver_number", "=", driver],
    ["date", ">=", from],
    ["date", "<", to],
  ]);

// Car position on track (x, y, z) between two times.
export const getLocation = (sessionKey, driver, from, to) =>
  get("location", [
    ["session_key", "=", sessionKey],
    ["driver_number", "=", driver],
    ["date", ">=", from],
    ["date", "<", to],
  ]);

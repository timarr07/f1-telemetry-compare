// telemetry.js: turns raw OpenF1 samples into data we can compare.
//
// OpenF1 gives timestamps, not distance. To put two laps on the same x-axis
// we work out how far the car had travelled at each sample by integrating
// speed over time (distance = speed x time, summed up sample by sample).
// No browser or chart code lives here, only maths, so it is easy to test.

const KMH_TO_MS = 1 / 3.6;

// Seconds between two ISO dates.
const secondsBetween = (fromIso, toIso) => (Date.parse(toIso) - Date.parse(fromIso)) / 1000;

// Linear interpolation: find y at position x, given sorted xs and matching ys.
export function interpolate(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  // Binary search for the segment that contains x.
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid; else hi = mid;
  }
  const span = xs[hi] - xs[lo];
  const ratio = span === 0 ? 0 : (x - xs[lo]) / span;
  return ys[lo] + ratio * (ys[hi] - ys[lo]);
}

// Builds one lap from the lap record and its raw car_data / location samples.
export function buildLap(lapInfo, carData, location) {
  const duration = lapInfo.lap_duration;
  const samples = carData
    .map((s) => ({
      t: secondsBetween(lapInfo.date_start, s.date),
      speed: s.speed,
      throttle: Math.min(s.throttle, 100),
      brake: s.brake > 0 ? 1 : 0,       // OpenF1 brake is on/off (0 or 100)
      gear: s.n_gear,
      rpm: s.rpm,
      drs: s.drs >= 10,                  // 10, 12 and 14 mean the flap is open
    }))
    .filter((s) => s.t >= 0 && s.t <= duration)
    .sort((a, b) => a.t - b.t);

  if (samples.length < 10) {
    throw new Error("Not enough telemetry for this lap. Try another lap.");
  }

  // Add points at the exact start and end of the lap so the distance
  // covers the whole lap, not just the part between the first and last sample.
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first.t > 0) samples.unshift({ ...first, t: 0 });
  if (last.t < duration) samples.push({ ...last, t: duration });

  // Trapezoid rule: distance added = average speed of the two samples x time gap.
  samples[0].d = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    const avgSpeed = (samples[i].speed + samples[i - 1].speed) / 2 * KMH_TO_MS;
    samples[i].d = samples[i - 1].d + avgSpeed * dt;
  }

  const track = location
    .map((p) => ({ t: secondsBetween(lapInfo.date_start, p.date), x: p.x, y: p.y }))
    .filter((p) => p.t >= 0 && p.t <= duration)
    .sort((a, b) => a.t - b.t);

  return {
    info: lapInfo,
    duration,
    length: samples[samples.length - 1].d,
    samples,
    track,
  };
}

// Times (s from lap start) at which the car crossed the sector lines.
// Returns null when OpenF1 is missing a sector time.
function sectorTimes(lap) {
  const { duration_sector_1: s1, duration_sector_2: s2 } = lap.info;
  if (s1 == null || s2 == null) return null;
  return [0, s1, s1 + s2, lap.duration];
}

// Our integrated distances are slightly off (4 Hz sampling, and sometimes a
// second or two of missing samples), so the same point on track gets a
// slightly different distance in each lap. We fix lap B so that it crosses
// the start, both sector lines and the finish at the same distance as lap A.
// Between those anchors lap B is stretched evenly. If sector times are
// missing, we only match the total length.
export function alignTo(lapA, lapB) {
  const timesA = sectorTimes(lapA);
  const timesB = sectorTimes(lapB);
  let fromB = [0, lapB.length];
  let toA = [0, lapA.length];
  if (timesA && timesB) {
    fromB = timesB.map((t) => distanceAtTime(lapB, t));
    toA = timesA.map((t) => distanceAtTime(lapA, t));
  }
  return {
    ...lapB,
    length: lapA.length,
    samples: lapB.samples.map((s) => ({ ...s, d: interpolate(fromB, toA, s.d) })),
  };
}

// Time (s) at which the car reached distance d.
export function timeAtDistance(lap, d) {
  return interpolate(lap.samples.map((s) => s.d), lap.samples.map((s) => s.t), d);
}

// Distance (m) the car had covered at time t.
export function distanceAtTime(lap, t) {
  return interpolate(lap.samples.map((s) => s.t), lap.samples.map((s) => s.d), t);
}

// Gap of B relative to A along the lap, every `step` metres.
// Positive means B reached that point later (B is behind).
export function computeDelta(lapA, lapB, step = 10) {
  const dA = lapA.samples.map((s) => s.d);
  const tA = lapA.samples.map((s) => s.t);
  const dB = lapB.samples.map((s) => s.d);
  const tB = lapB.samples.map((s) => s.t);
  const raw = [];
  for (let d = 0; d <= lapA.length; d += step) {
    raw.push({ x: d, y: interpolate(dB, tB, d) - interpolate(dA, tA, d) });
  }
  raw.push({ x: lapA.length, y: lapB.duration - lapA.duration });

  // In heavy braking a few metres of distance error turn into a big time
  // error, which shows up as sharp fake spikes. A moving average over
  // about 100 m removes them. Start and end stay exact.
  const half = Math.round(50 / step);
  return raw.map((p, i) => {
    if (i === 0 || i === raw.length - 1) return p;
    const window = raw.slice(Math.max(0, i - half), Math.min(raw.length, i + half + 1));
    return { x: p.x, y: window.reduce((sum, q) => sum + q.y, 0) / window.length };
  });
}

// Splits the lap into `count` equal pieces and says who was quicker in each.
// Returns [{ from, to, winner: "A" | "B", gain }] where gain is in seconds.
export function miniSectors(lapA, lapB, count = 25) {
  const result = [];
  const size = lapA.length / count;
  for (let i = 0; i < count; i++) {
    const from = i * size;
    const to = (i + 1) * size;
    const timeA = timeAtDistance(lapA, to) - timeAtDistance(lapA, from);
    const timeB = timeAtDistance(lapB, to) - timeAtDistance(lapB, from);
    result.push({ from, to, winner: timeA <= timeB ? "A" : "B", gain: Math.abs(timeA - timeB) });
  }
  return result;
}

// 86.983 -> "1:26.983"
export function formatLapTime(seconds) {
  if (seconds == null || Number.isNaN(seconds)) return "-";
  const minutes = Math.floor(seconds / 60);
  const rest = (seconds - minutes * 60).toFixed(3).padStart(6, "0");
  return `${minutes}:${rest}`;
}

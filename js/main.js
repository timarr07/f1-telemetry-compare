// main.js: connects the page (dropdowns, cards) to the data and the charts.
//
// Flow: pick season -> pick session -> pick two drivers and laps -> compare().
// The current choice is also saved in the URL (#session=...&a=...&b=...),
// so a comparison can be shared as a link.

import * as api from "./api.js";
import { buildLap, alignTo, computeDelta, miniSectors, formatLapTime } from "./telemetry.js";
import { renderCharts, destroyCharts } from "./charts.js";
import { drawTrackMap, updateTrackHover } from "./trackmap.js";

const FIRST_YEAR = 2023; // OpenF1 has car data from 2023 onwards

const $ = (id) => document.getElementById(id);
const ui = {
  year: $("year-select"),
  session: $("session-select"),
  driverA: $("driver-a"),
  lapA: $("lap-a"),
  driverB: $("driver-b"),
  lapB: $("lap-b"),
  status: $("status"),
  results: $("results"),
  summary: $("summary"),
  trackMap: $("track-map"),
  trackLegend: $("track-legend"),
};

// Data for the selected session.
let drivers = new Map();     // driver_number -> driver record (+ color, laps, best)
let compareToken = 0;        // ignores results of an older compare() that finished late

function setStatus(text, isError = false) {
  ui.status.textContent = text;
  ui.status.classList.toggle("error", isError);
}

function fillSelect(select, options, selectedValue) {
  select.innerHTML = "";
  for (const { value, label } of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  }
  if (selectedValue != null) select.value = String(selectedValue);
  select.disabled = options.length === 0;
}

function readHash() {
  return Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
}

function writeHash() {
  const params = new URLSearchParams({
    session: ui.session.value,
    a: `${ui.driverA.value}:${ui.lapA.value}`,
    b: `${ui.driverB.value}:${ui.lapB.value}`,
  });
  history.replaceState(null, "", `#${params}`);
}

// ---------- Step 1: seasons and sessions ----------

// `preferred` comes from a shared link: { session, a: "driver:lap", b: "driver:lap" }.
async function loadYear(year, preferred = {}) {
  setStatus("Loading sessions…");
  ui.session.disabled = true;
  const now = Date.now();
  const sessions = (await api.getSessions(year))
    .filter((s) => !s.is_cancelled && Date.parse(s.date_end) < now)
    .sort((a, b) => Date.parse(b.date_start) - Date.parse(a.date_start));

  if (sessions.length === 0) {
    fillSelect(ui.session, []);
    setStatus(`No finished sessions for ${year} yet.`);
    return;
  }

  const options = sessions.map((s) => ({
    value: s.session_key,
    label: `${s.country_name} (${s.location}): ${s.session_name}`,
  }));
  // Default: the given session, else the most recent qualifying.
  const fallback = (sessions.find((s) => s.session_name === "Qualifying") || sessions[0]).session_key;
  const linked = sessions.some((s) => String(s.session_key) === preferred.session);
  fillSelect(ui.session, options, linked ? preferred.session : fallback);
  await loadSession(ui.session.value, linked ? preferred : {});
}

// ---------- Step 2: drivers and their laps ----------

async function loadSession(sessionKey, preferred = {}) {
  setStatus("Loading drivers and lap times…");
  [ui.driverA, ui.driverB, ui.lapA, ui.lapB].forEach((s) => (s.disabled = true));

  const [driverList, laps] = await Promise.all([api.getDrivers(sessionKey), api.getLaps(sessionKey)]);

  drivers = new Map();
  for (const d of driverList) {
    if (drivers.has(d.driver_number)) continue; // the API sometimes repeats a driver
    drivers.set(d.driver_number, {
      ...d,
      color: d.team_colour ? `#${d.team_colour}` : "#888888",
      laps: [],
      best: null,
    });
  }
  for (const lap of laps) {
    const driver = drivers.get(lap.driver_number);
    if (!driver || !lap.lap_duration || !lap.date_start) continue;
    driver.laps.push(lap);
    if (!driver.best || lap.lap_duration < driver.best.lap_duration) driver.best = lap;
  }

  // Only drivers with at least one timed lap, fastest first.
  const ranked = [...drivers.values()]
    .filter((d) => d.best)
    .sort((a, b) => a.best.lap_duration - b.best.lap_duration);

  if (ranked.length < 2) {
    setStatus("This session has no lap data yet. Pick another session.", true);
    ui.results.hidden = true;
    return;
  }

  const options = ranked.map((d, i) => ({
    value: d.driver_number,
    label: `P${i + 1} ${d.name_acronym}: ${d.full_name} (${formatLapTime(d.best.lap_duration)})`,
  }));
  const [prefA, lapPrefA] = (preferred.a || "").split(":");
  const [prefB, lapPrefB] = (preferred.b || "").split(":");
  const exists = (n) => ranked.some((d) => String(d.driver_number) === n);

  fillSelect(ui.driverA, options, exists(prefA) ? prefA : ranked[0].driver_number);
  fillSelect(ui.driverB, options, exists(prefB) ? prefB : ranked[1].driver_number);
  fillLaps(ui.driverA, ui.lapA, lapPrefA);
  fillLaps(ui.driverB, ui.lapB, lapPrefB);
  await compare();
}

function fillLaps(driverSelect, lapSelect, preferredLap) {
  const driver = drivers.get(Number(driverSelect.value));
  const laps = [...driver.laps].sort((a, b) => a.lap_number - b.lap_number);
  const options = laps.map((lap) => ({
    value: lap.lap_number,
    label: `Lap ${lap.lap_number}: ${formatLapTime(lap.lap_duration)}${lap === driver.best ? " (fastest)" : ""}${lap.is_pit_out_lap ? " (out lap)" : ""}`,
  }));
  const hasPreferred = laps.some((l) => String(l.lap_number) === preferredLap);
  fillSelect(lapSelect, options, hasPreferred ? preferredLap : driver.best.lap_number);
  driverSelect.closest(".driver-pick").style.setProperty("--driver-color", driver.color);
}

// ---------- Step 3: download telemetry and draw everything ----------

async function loadLap(sessionKey, driverNumber, lapNumber) {
  const driver = drivers.get(driverNumber);
  const lap = driver.laps.find((l) => l.lap_number === lapNumber);
  const start = new Date(Date.parse(lap.date_start)).toISOString();
  const end = new Date(Date.parse(lap.date_start) + (lap.lap_duration + 0.5) * 1000).toISOString();
  const carData = await api.getCarData(sessionKey, driverNumber, start, end);
  const location = await api.getLocation(sessionKey, driverNumber, start, end);
  return buildLap(lap, carData, location);
}

async function compare() {
  const token = ++compareToken;
  const sessionKey = ui.session.value;
  const numA = Number(ui.driverA.value);
  const numB = Number(ui.driverB.value);
  const driverA = drivers.get(numA);
  const driverB = drivers.get(numB);
  writeHash();
  setStatus(`Downloading telemetry for ${driverA.name_acronym} and ${driverB.name_acronym}…`);

  try {
    const lapA = await loadLap(sessionKey, numA, Number(ui.lapA.value));
    const lapBRaw = await loadLap(sessionKey, numB, Number(ui.lapB.value));
    if (token !== compareToken) return; // the user changed the selection meanwhile

    const lapB = alignTo(lapA, lapBRaw);
    // Teammates share a team colour, so draw driver B in white instead.
    const colorB = driverB.color.toLowerCase() === driverA.color.toLowerCase() ? "#ffffff" : driverB.color;
    const a = { lap: lapA, color: driverA.color, name: driverA.name_acronym };
    const b = { lap: lapB, color: colorB, name: driverB.name_acronym };

    const delta = computeDelta(lapA, lapB);
    const sectors = miniSectors(lapA, lapB);

    ui.results.hidden = false;
    renderSummary(a, b, sectors);
    renderCharts(a, b, delta, updateTrackHover);
    drawTrackMap(ui.trackMap, a, b, sectors);
    ui.trackLegend.innerHTML = [a, b]
      .map((d) => `<span><span class="swatch" style="background:${d.color}"></span>${d.name} faster</span>`)
      .join("");
    setStatus("Hover over the charts to see both cars on the track map.");
  } catch (error) {
    if (token !== compareToken) return;
    console.error(error);
    destroyCharts();
    ui.results.hidden = true;
    setStatus(error.message, true);
  }
}

function renderSummary(a, b, sectors) {
  const stats = (driver) => {
    const speeds = driver.lap.samples.map((s) => s.speed);
    const fullThrottle = driver.lap.samples.filter((s) => s.throttle >= 98).length / driver.lap.samples.length;
    return {
      top: Math.max(...speeds),
      avg: (driver.lap.length / driver.lap.duration) * 3.6,
      fullThrottle: Math.round(fullThrottle * 100),
    };
  };
  const card = (driver) => {
    const s = stats(driver);
    const info = driver.lap.info;
    return `
      <div class="card" style="border-top: 3px solid ${driver.color}">
        <div class="label">${driver.name}, lap ${info.lap_number}</div>
        <div class="value">${formatLapTime(driver.lap.duration)}</div>
        <div class="sub">S1 ${info.duration_sector_1 ?? "-"} · S2 ${info.duration_sector_2 ?? "-"} · S3 ${info.duration_sector_3 ?? "-"}</div>
        <div class="sub">Top ${s.top} km/h · Avg ${s.avg.toFixed(0)} km/h · Full throttle ${s.fullThrottle}%</div>
      </div>`;
  };
  const gap = b.lap.duration - a.lap.duration;
  const faster = gap >= 0 ? a : b;
  const wonA = sectors.filter((s) => s.winner === "A").length;
  ui.summary.innerHTML = `
    ${card(a)}
    ${card(b)}
    <div class="card">
      <div class="label">Gap</div>
      <div class="value">${gap === 0 ? "0.000 s" : `${faster.name} by ${Math.abs(gap).toFixed(3)} s`}</div>
    </div>
    <div class="card">
      <div class="label">Mini-sectors won (of ${sectors.length})</div>
      <div class="row"><span><span class="swatch" style="background:${a.color}"></span>${a.name}</span><b>${wonA}</b></div>
      <div class="row"><span><span class="swatch" style="background:${b.color}"></span>${b.name}</span><b>${sectors.length - wonA}</b></div>
    </div>`;
}

// ---------- Wiring ----------

function run(task) {
  task().catch((error) => {
    console.error(error);
    setStatus(error.message, true);
  });
}

ui.year.addEventListener("change", () => run(() => loadYear(ui.year.value)));
ui.session.addEventListener("change", () => run(() => loadSession(ui.session.value)));
ui.driverA.addEventListener("change", () => { fillLaps(ui.driverA, ui.lapA); run(compare); });
ui.driverB.addEventListener("change", () => { fillLaps(ui.driverB, ui.lapB); run(compare); });
ui.lapA.addEventListener("change", () => run(compare));
ui.lapB.addEventListener("change", () => run(compare));

async function start() {
  const hash = readHash();
  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y = currentYear; y >= FIRST_YEAR; y--) years.push({ value: y, label: String(y) });

  // If the link names a session, find its year first.
  let year = currentYear;
  if (hash.session) {
    const found = await api.get("sessions", [["session_key", "=", hash.session]]);
    if (found.length) year = found[0].year;
  }
  fillSelect(ui.year, years, year);
  await loadYear(year, hash);
}

run(start);

// charts.js: draws the telemetry line charts with Chart.js.
//
// All charts share one x-axis (distance in metres). Moving the mouse over any
// chart draws a vertical line on every chart at the same distance and shows
// both drivers' values at that point in the chart titles.

import { interpolate } from "./telemetry.js";

const GRID = "rgba(255,255,255,0.07)";
const TICKS = "#9aa1ad";

// What to plot for each canvas. `key` is the field in lap.samples.
const CHANNELS = [
  { canvas: "chart-speed", key: "speed", unit: "km/h", digits: 0 },
  { canvas: "chart-throttle", key: "throttle", unit: "%", digits: 0, min: 0, max: 100 },
  { canvas: "chart-brake", key: "brake", unit: "", digits: 0, min: 0, max: 1, stepped: true, format: (v) => (v >= 0.5 ? "ON" : "off") },
  { canvas: "chart-gear", key: "gear", unit: "", digits: 0, min: 0, max: 8, stepped: true },
  { canvas: "chart-rpm", key: "rpm", unit: "", digits: 0 },
];

let charts = [];
let hoverDistance = null;
let readouts = [];        // functions that refresh the value text in each title
let onHoverCallback = () => {};

// Plugin: draws the shared vertical hover line.
const crosshair = {
  id: "crosshair",
  afterDatasetsDraw(chart) {
    if (hoverDistance == null) return;
    const x = chart.scales.x.getPixelForValue(hoverDistance);
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.6)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function baseOptions(lapLength, { min, max, showX = false } = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,          // our data is already {x, y}
    normalized: true,
    events: [],              // we handle the mouse ourselves (see attachHover)
    plugins: { legend: { display: false }, tooltip: { enabled: false } },
    elements: { point: { radius: 0 }, line: { borderWidth: 1.6 } },
    scales: {
      x: {
        type: "linear",
        min: 0,
        max: lapLength,
        grid: { color: GRID },
        ticks: { color: TICKS, display: showX, callback: (v) => `${(v / 1000).toFixed(1)} km` },
      },
      y: { min, max, grid: { color: GRID }, ticks: { color: TICKS, maxTicksLimit: 5 } },
    },
  };
}

// Sets the small "VER 287 · NOR 284" text next to a chart title.
function makeReadout(canvas, values) {
  const title = canvas.previousElementSibling;
  if (!title.dataset.base) title.dataset.base = title.textContent;
  return () => {
    if (hoverDistance == null) {
      title.textContent = title.dataset.base;
      return;
    }
    title.innerHTML = `${title.dataset.base} <span style="float:right">${values(hoverDistance)}</span>`;
  };
}

function attachHover(chart) {
  const canvas = chart.canvas;
  canvas.onmousemove = (event) => {
    const d = chart.scales.x.getValueForPixel(event.offsetX);
    setHover(Math.max(0, Math.min(d, chart.scales.x.max)));
  };
  canvas.onmouseleave = () => setHover(null);
}

export function setHover(distance) {
  hoverDistance = distance;
  charts.forEach((c) => c.draw());
  readouts.forEach((refresh) => refresh());
  onHoverCallback(distance);
}

export function destroyCharts() {
  charts.forEach((c) => c.destroy());
  charts = [];
  readouts = [];
  hoverDistance = null;
}

// a and b: { lap, color, name }. delta: [{x, y}] from computeDelta.
export function renderCharts(a, b, delta, onHover) {
  destroyCharts();
  onHoverCallback = onHover;
  const length = a.lap.length;
  const label = (driver, text) => `<span class="swatch" style="background:${driver.color}"></span>${driver.name} ${text}`;

  // Gap chart: one line, coloured by who is ahead.
  const deltaCanvas = document.getElementById("chart-delta");
  const deltaChart = new Chart(deltaCanvas, {
    type: "line",
    data: { datasets: [{ data: delta, borderColor: "#ffffff", fill: { target: "origin", above: hexToRgba(a.color, 0.25), below: hexToRgba(b.color, 0.25) } }] },
    options: baseOptions(length),
    plugins: [crosshair],
  });
  charts.push(deltaChart);
  readouts.push(makeReadout(deltaCanvas, (d) => {
    const gap = interpolate(delta.map((p) => p.x), delta.map((p) => p.y), d);
    const leader = gap >= 0 ? a : b;
    return `${leader.name} ahead by ${Math.abs(gap).toFixed(3)} s`;
  }));

  CHANNELS.forEach((ch, index) => {
    const canvas = document.getElementById(ch.canvas);
    const toPoints = (lap) => lap.samples.map((s) => ({ x: s.d, y: s[ch.key] }));
    const isLast = index === CHANNELS.length - 1;
    const chart = new Chart(canvas, {
      type: "line",
      data: {
        datasets: [
          { data: toPoints(a.lap), borderColor: a.color, stepped: ch.stepped },
          { data: toPoints(b.lap), borderColor: b.color, stepped: ch.stepped, borderDash: a.color === b.color ? [5, 3] : [] },
        ],
      },
      options: baseOptions(length, { min: ch.min, max: ch.max, showX: isLast }),
      plugins: [crosshair],
    });
    charts.push(chart);

    const valueAt = (lap, d) => {
      const xs = lap.samples.map((s) => s.d);
      const ys = lap.samples.map((s) => s[ch.key]);
      // Stepped channels (gear, brake) should not be blended between samples.
      const v = ch.stepped ? ys[Math.max(0, xs.findIndex((x) => x > d) - 1)] ?? ys[ys.length - 1] : interpolate(xs, ys, d);
      return ch.format ? ch.format(v) : `${v.toFixed(ch.digits)}${ch.unit ? " " + ch.unit : ""}`;
    };
    readouts.push(makeReadout(canvas, (d) => `${label(a, valueAt(a.lap, d))} &nbsp; ${label(b, valueAt(b.lap, d))}`));
  });

  charts.forEach(attachHover);
}

export function hexToRgba(hex, alpha) {
  const n = parseInt(hex.replace("#", ""), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

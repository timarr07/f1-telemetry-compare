// trackmap.js: draws the circuit from the car's x/y positions and colours
// each mini-sector in the colour of the driver who was faster there.

import { interpolate, distanceAtTime, timeAtDistance } from "./telemetry.js";

const PADDING = 30;
let state = null; // what we need to redraw the map when the hover point moves

// a and b: { lap, color, name }, sectors: result of miniSectors().
export function drawTrackMap(canvas, a, b, sectors) {
  const points = a.lap.track;
  if (points.length < 10) {
    state = null;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#9aa1ad";
    ctx.fillText("No position data for this lap.", 20, 30);
    return;
  }

  // Sharp drawing on high-resolution screens.
  const size = 520;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size * dpr;
  canvas.height = size * dpr;

  // Fit the track into the canvas, keeping its shape (same scale for x and y).
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const scale = (size - 2 * PADDING) / Math.max(maxX - minX, maxY - minY);
  const offsetX = (size - (maxX - minX) * scale) / 2;
  const offsetY = (size - (maxY - minY) * scale) / 2;
  // Canvas y grows downwards, track y grows upwards, so we flip y.
  const toCanvas = (x, y) => [offsetX + (x - minX) * scale, size - (offsetY + (y - minY) * scale)];

  // Distance along the lap for every position sample (to find its sector).
  const withDistance = points.map((p) => ({ ...p, d: distanceAtTime(a.lap, p.t) }));

  state = { canvas, a, b, sectors, toCanvas, withDistance, dpr };
  redraw(null);
}

export function updateTrackHover(distance) {
  if (state) redraw(distance);
}

function redraw(hoverDistance) {
  const { canvas, a, b, sectors, toCanvas, withDistance, dpr } = state;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Dark outline under the coloured line so the track reads well.
  ctx.strokeStyle = "#2a2f3a";
  ctx.lineWidth = 12;
  ctx.beginPath();
  withDistance.forEach((p, i) => {
    const [x, y] = toCanvas(p.x, p.y);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.stroke();

  // Coloured line, segment by segment.
  ctx.lineWidth = 6;
  for (let i = 1; i < withDistance.length; i++) {
    const p0 = withDistance[i - 1];
    const p1 = withDistance[i];
    const sector = sectors.find((s) => p1.d <= s.to) || sectors[sectors.length - 1];
    ctx.strokeStyle = sector.winner === "A" ? a.color : b.color;
    ctx.beginPath();
    ctx.moveTo(...toCanvas(p0.x, p0.y));
    ctx.lineTo(...toCanvas(p1.x, p1.y));
    ctx.stroke();
  }

  // Start/finish marker.
  const [sx, sy] = toCanvas(withDistance[0].x, withDistance[0].y);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(sx - 5, sy - 5, 10, 10);

  // When hovering the charts, show where each car was at that distance.
  if (hoverDistance != null) {
    drawCar(ctx, toCanvas, a, timeAtDistance(a.lap, hoverDistance));
    drawCar(ctx, toCanvas, b, timeAtDistance(b.lap, hoverDistance));
  }
}

function drawCar(ctx, toCanvas, driver, t) {
  const track = driver.lap.track;
  if (track.length < 2) return;
  const times = track.map((p) => p.t);
  const x = interpolate(times, track.map((p) => p.x), t);
  const y = interpolate(times, track.map((p) => p.y), t);
  const [cx, cy] = toCanvas(x, y);
  ctx.beginPath();
  ctx.arc(cx, cy, 7, 0, Math.PI * 2);
  ctx.fillStyle = driver.color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
}

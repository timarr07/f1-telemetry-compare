# F1 Telemetry Compare

Compare two Formula 1 drivers' laps side by side using real car telemetry: speed, throttle, brake, gear, RPM, the time gap around the lap, and a track map showing who was faster where.

![Screenshot: Piastri vs Norris, 2025 Abu Dhabi qualifying](docs/screenshot.jpg)

## Features

- **Any session since 2023**: practice, sprint, qualifying or race, from the [OpenF1 API](https://openf1.org).
- **Any two laps**: defaults to each driver's fastest lap, but you can pick any lap.
- **Synced charts**: hovering one chart shows both drivers' values at that point on every chart.
- **Track map**: the circuit is drawn from the cars' x/y positions and split into 25 mini-sectors, each coloured by the faster driver. While you hover the charts, both cars move along the map.
- **Gap chart**: shows where the time was gained or lost.
- **Shareable links**: the selection is stored in the URL, so a comparison can be shared as a link.

## How it works

OpenF1 provides car data (speed, rpm, gear, throttle, brake) at about 4 samples per second, with timestamps but **no distance**. To compare two laps at the same point on the track, the app:

1. **Integrates speed over time** (trapezoid rule) to work out how far the car had travelled at each sample.
2. **Aligns the two laps at the official sector lines.** Integration errors and missing samples make the distances drift a little, so lap B is stretched piece by piece so it crosses the start, both sector lines and the finish at the same distance as lap A.
3. **Computes the gap** every 10 m as `time_B(distance) - time_A(distance)`, using linear interpolation.
4. **Splits the lap into mini-sectors** and compares how long each driver took through each one.

The maths lives in [`js/telemetry.js`](js/telemetry.js). It has no browser code, so it can be run and tested on its own with Node.

### Known limitations

- At 4 Hz a car at 300 km/h covers about 20 m between samples, so the charts are approximate. The gap chart can show short spikes in heavy braking zones that are artefacts of the sampling, not real time differences.
- The free OpenF1 API is rate limited. The app queues and caches requests, so loading a new comparison takes a few seconds.

## Run locally

The site is plain HTML, CSS and JavaScript (ES modules) with no build step. Because of the modules it must be served over HTTP, not opened as a file:

```bash
python -m http.server 8000
# then open http://localhost:8000
```

## Project structure

```
index.html          page layout
css/style.css       styling
js/api.js           OpenF1 requests: rate limiting, retries, caching
js/telemetry.js     distance integration, lap alignment, gap and mini-sector maths
js/charts.js        Chart.js line charts with a shared hover line
js/trackmap.js      track map drawn on a <canvas>
js/main.js          dropdowns, summary cards, wiring everything together
```

## Tech

JavaScript, HTML/CSS, [Chart.js](https://www.chartjs.org/), and the [OpenF1 API](https://openf1.org).

## Next

The companion project will be **embedded**: an ESP32 that reads the live UDP telemetry from the F1 23 game and drives an LED shift light and a small dashboard display.

---

Unofficial fan project. Not associated with Formula 1 or any F1 team. F1 data is provided by OpenF1.

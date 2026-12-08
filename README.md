# Overhead

**Who's watching you, right now.**

![Overhead: London, with Sentinel-2B's real photo of the Thames](docs/media/hero.jpg)

Overhead puts all ~14,000 tracked satellites on a golden particle Earth, live. You tell it where you are and it works out:

- **how many satellites can photograph you this minute.** A satellite counts when it's above your horizon, its camera can point at you, and (for optical cameras) it's daytime where you are.
- **when the next spy satellite passes over you**: the NRO's classified KH-11 reconnaissance satellites, positioned from amateur observers' tracking data.
- **when to wave at the sharpest commercial camera** (WorldView, Pléiades Neo, SkySat…), with a countdown and which direction to look.
- **what they actually saw of you.** For Sentinel-2 and Landsat it fetches the *real* latest photo of your spot. For MODIS and VIIRS you get today's daily image, and for GOES and Himawari their view from a few minutes ago. For commercial and spy satellites, whose images aren't public, a slider resamples sharp aerial imagery to that satellite's resolution, clearly labelled as a simulation.

Everything runs in your browser. Your position isn't sent to any server of ours; imagery requests send the surrounding map area to NASA, Microsoft and Esri, the same way any web map does.

**Live:** https://ps12007.github.io/overhead/ · jump straight to a place with `#@lat,lon`, e.g. [`#@51.5072,-0.1276`](https://ps12007.github.io/overhead/#@51.5072,-0.1276)

| Riding along with a classified KH-11 (USA 245) | Prism theme at 600× | Your sky, live (Sydney) |
|---|---|---|
| ![ride](docs/media/ride.jpg) | ![prism](docs/media/prism.jpg) | ![sky](docs/media/sky.jpg) |

**Also:** *Ride along* chase camera · *Spy mode* · press `/` to find any satellite · time warp up to 1 h/s · *Share my sky* makes a 1080×1350 card · *Alert me* pings you before a spy pass · "N different satellites could have photographed you in the last 24 hours".

## How it works

| piece | what it does |
|---|---|
| `scripts/build_catalog.py` | Pulls CelesTrak element sets (OMM JSON) by group and adds amateur elements for classified satellites (Mike McCants' `classfd.tle`; anything older than 120 days is dropped). Classifies each object and attaches sensor specs: resolution, swath, how far off-nadir it can point. Writes `docs/data/sats.json`. A GitHub Action reruns it every 6 hours. |
| `scripts/build_earth.py` | Makes the particle Earth: 160k points on a Fibonacci sphere, kept where Natural Earth says there's land (46k), each tagged with coast/inland and with night-light brightness from NASA Black Marble, using warm-colour isolation so city lights glow and land doesn't. |
| `docs/js/orbits.worker.js` | SGP4 (satellite.js) for every object in a Web Worker. Frames are produced ahead of time. The GPU interpolates between two frames, renormalising the radius so orbits stay round even at 3600× time warp. A second worker instance does the 24-hour pass search: a coarse 60 s horizon scan, then a fine scan inside each window, with the step sized to each camera's field of regard. |
| `docs/js/main.js` | three.js scene: the particle Earth (shader sun terminator, city lights, thin-film iridescent limb, Gold/Prism themes), 14k satellite sprites with comet trails, light-cone footprint for the selected satellite, laser links to everything that can see you, bloom. Plus the UI. |
| `docs/js/imagery.js` | Planetary Computer STAC search and crop API (Sentinel-2 L2A, Landsat C2 L2), NASA GIBS WMS (MODIS, VIIRS, GOES GeoColor, Himawari), and the Esri-based resolution simulator. |

### "Can photograph you", precisely

For satellite position **p** and observer **o**, with **d = p − o**:

- elevation = asin(**d̂ · up**) must be > 0
- off-nadir angle = angle between −**p** and −**d** must be ≤ the instrument's field of regard (e.g. 10.3° for Sentinel-2's fixed swath, ~40–45° for agile high-res imagers, an estimated 50° for KH-11)
- optical sensors also need the Sun above your horizon; radar (Sentinel-1, ICEYE, Capella, Umbra, COSMO-SkyMed…) doesn't
- geostationary weather satellites count whenever they're more than 5° above your horizon

It means *could*, not *is*. Whether a satellite is actually tasked to shoot your coordinates is not public.

## Honest limitations

- **Spy satellite positions are amateur estimates.** Observers time them by eye and telescope. Element sets can be weeks old, and along-track error can reach hundreds of km after a manoeuvre; the satellite panel shows each object's data age. KH-11 resolution (~10 cm) is a public estimate, not a published figure.
- Fields of regard and resolutions come from operator spec sheets and ESA eoPortal and are rounded. Simulated imagery can't be sharper than its Esri source (roughly 30–60 cm); when a satellite out-resolves it, the panel says so.
- SGP4 with public elements is good to about a kilometre for fresh data. That's fine for "is it overhead", not for pointing a telescope.

## Run locally

```bash
python scripts/build_catalog.py                       # refresh orbits (stdlib only)
cd docs && python -m http.server 8000                 # open http://localhost:8000
```

`build_earth.py` needs numpy, matplotlib and Pillow plus two public-domain inputs: [Natural Earth 50m land](https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_50m_land.geojson) and [NASA Black Marble 2016 (3 km)](https://science.nasa.gov/earth/earth-observatory/night-lights-2016-color-maps/).

## Data credits

Orbital elements: [CelesTrak](https://celestrak.org) (T.S. Kelso) and amateur observers via [Mike McCants](https://www.mmccants.org/tles/). Imagery: Copernicus Sentinel data and USGS Landsat via [Microsoft Planetary Computer](https://planetarycomputer.microsoft.com); [NASA GIBS](https://www.earthdata.nasa.gov/gibs); Esri World Imagery (Esri, Maxar, Earthstar Geographics). Geocoding: © OpenStreetMap contributors via Nominatim. Land: Natural Earth. Night lights: NASA Earth Observatory / Black Marble.

Code: MIT.

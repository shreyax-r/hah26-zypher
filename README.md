# Zill (ظل): walk Dubai in the shade

**Team Zypher · Hack After Hours 2026 (ACM-W BPDC) · Track: Smart Cities / Urban Mobility**

> In Dubai, the fastest walk isn't always the best one. Zill simulates the sun over every building and tree, minute by minute, finds the shadiest way to walk, and uses a model trained on satellite data to show how hot each path really gets.

![Zill: shadiest vs fastest route with live shadows](docs/screenshot-route.jpg)

---

## Run it in 30 seconds

No installation and no API keys. Every data file the app needs is committed.

```bash
git clone <this repo> && cd hah26-zypher
python -m http.server 8765 --directory web
# then open http://localhost:8765 in Chrome or Edge
```

Things to try:
1. Press **Find shade →** on the intro.
2. **Drag the sun** across the dial at the top.
3. Search **Amity** → **Directions**, pick **SZABIST** as the start, and set the time to about 4:30 PM. Then press **🚶 Walk it in 3D**.
4. Set **Who's walking?** to *Elderly* on a long sunny walk to see the heat-risk check and a **❄️ cool stop**.
5. Switch to **Heat**, then press **🛰 Compare with what the satellite measured**.

The 3D view works fully offline. The Map and Satellite basemaps and the live weather need internet.

---

## 1. The problem and our track

- Dubai's 2040 Urban Master Plan aims for a walkable "20-minute city". That isn't realistic while streets are unwalkable in the sun for much of the year.
- **No navigation app considers shade.** Shade changes every minute as the sun moves, so no static map can capture it.
- **Our measurement:** across 500 random walks in Dubai International Academic City, the fastest route is only **2–4% shaded between 9 AM and 3:30 PM**, and only **9%** of walking on busy paths is shaded over the day (`eval/route_eval.json`).
- **Who is affected:** students walking between campuses, delivery riders, outdoor workers, the elderly, children, and people with health conditions, for whom long stretches in direct sun are a real risk.

**Track: Smart Cities / Urban Mobility.** Zill improves pedestrian mobility and gives the city evidence about where shade is missing.

## 2. Our solution and its architecture

### What Zill does
| Feature | What it does |
|---|---|
| **Shadiest vs fastest route** | Two route cards with % in shade, minutes in direct sun, distance and predicted ground temperature. A **sun/shade ribbon** draws every sunny and shady stretch in walking order. |
| **☀️ Sun dial** | Drag the sun across the sky to any time. Shadows, sky colour and building lighting all follow it. A dot marks the best time to leave. |
| **🚶 Walk it in 3D** | A follow-camera walk-through of the route, with a live "☂ in shade / ☀️ in sun" readout. |
| **🧓 Who's walking?** | Me, elderly, with kids, health condition, outdoor worker. Sensitive walkers get routes that avoid sun more strongly, plus a **heat-risk check** (🟢/🟠/🔴) based on the longest stretch of unbroken sun and the feels-like temperature. *Guidance only, not medical advice.* |
| **❄️ Cool stops** | When there's no shadier way, Zill finds an air-conditioned place on the route (restaurant, supermarket, mall, mosque) that splits the longest sunny stretch. For example, SZABIST → AYAT Oasis at 3:30 PM goes from 15 min to 9 min of unbroken sun via Tunday Kabab, with no detour. |
| **🔥 Heat vision** | Every footpath coloured by the ground temperature the AI predicts for that minute. |
| **🛰 Satellite truth** | Overlays what Landsat 8 actually measured on 19 July 2025 at 10:46 AM, next to the AI's prediction for the same moment, with the live correlation. |
| **Leave-later tip** | Scans the next 3 hours, for example "Leave at 5:30 PM and spend 12 min less in the sun". |
| **Everyday maps features** | Search over 44 named places, categories (universities, bus stops, food, shops, residences), place cards with sun/shade status and the **nearest bus stop**, Recent history, "Your location", 3D / Map / Satellite views, and 80 Dubai areas (Academic City live, the rest on the roadmap). |
| **🌳 What if a tree grew here?** | Tap a sunny path to simulate a virtual street tree: extra hours of shade a day, when it shades the path, and predicted ground cooling. It can be saved as a shade wish (a pin only; it never changes real routes). |

### Architecture
```
            OFFLINE (Python, scripts/)                                 IN THE BROWSER (web/, no server)
OpenStreetMap ──┐                                                ┌─ SunCalc: sun position for any date and minute
(buildings,     ├─ prepare_data.py ─► area.json ─────────────────┤
 footpaths,     │   255 buildings · 2.2 ha canopy · 4,773-node   ├─ Shadow engine: rasterises building + tree shadows
 places)        │   walking graph · 44 places (places.json)      │   onto a ~1.4 m grid (canvas)
Meta/WRI 1 m ───┘                                                ├─ Samples shade along 5,237 path segments
canopy height                                                    ├─ Dijkstra ×2: fastest vs shade-weighted (per walker profile)
                                                                 ├─ Heat model (gradient-boosted trees, evaluated in JS)
Landsat 8/9 ────┐                                                ├─ Heat-risk check, cool-stop search, leave-later scan
surface temp.   ├─ train_heat_model.py ─► model.json ────────────┤
(18 scenes)     │                        edge_features.json      └─ MapLibre GL: 3D buildings/trees, light follows the sun
ERA5 air temp ──┘

Walking graph ───── foot_traffic.py ─► traffic.json  (analysis: "only 9% of walking is shaded")
```

### Repository layout
```
web/        the app: index.html, app.js, style.css, vendor/ (MapLibre, SunCalc), data/
scripts/    data pipeline and model training (Python)
eval/       evaluation outputs: heat-model report, routing evaluation
pitch/      pitch deck (PDF + HTML source), pitch script
docs/       screenshots for this README
```

## 3. The AI and data component

### What it does
1. **Heat model (machine learning).** A gradient-boosted tree model predicts **ground-surface temperature above air temperature** for each footpath segment.
   - **Inputs:** shade fraction at that minute (from our shadow engine), tree-canopy fraction, building fraction, paved fraction, vegetation index (NDVI) and sun altitude.
   - **Training data:** 171,072 Landsat 8/9 surface-temperature pixels from **18 cloud-free scenes** (Mar 2024 to Nov 2025, one per month, overpass 10:46 Dubai time). Air temperature and solar radiation for each overpass come from ERA5.
   - For each scene we **simulated the shade of every 30 m pixel at the exact minute of the satellite pass**, so the model learns how much cooler shaded ground really is in Dubai.
   - The trained model (160 trees) is exported to JSON and runs in the browser. It powers each route's ground temperature, Heat vision, and the tree what-if.
2. **AI-derived tree data.** Trees come from Meta and WRI's AI-generated **1 m global canopy-height map**: **2.2 ha** of canopy in the study area. OpenStreetMap has zero trees mapped here.
3. **Data-driven decisions.** The shadow simulation drives shade-weighted routing, the leave-later scan, the heat-risk check and the cool-stop search. These turn the raw data into choices a walker can act on.

### Why we chose it
- Geometry alone tells you *where* shade is, but not *how much it matters*. The satellite-trained model puts a temperature on it, measured in Dubai rather than assumed.
- Gradient boosting captures interactions (shade matters more on asphalt than on irrigated grass), runs in the browser at 160 small trees, and gives feature importances that can be explained.

### How we tested it
**1. Spatial cross-validation of the heat model** (`eval/heat_model_report.json`). The area is split into 16 blocks of about 800 m. Whole blocks are held out, so the model is always scored on **neighbourhoods it never saw**.

| Held-out neighbourhoods | Zill model | No-model baseline |
|---|---|---|
| Mean absolute error | **0.85°C** | 1.65°C |
| R² | **0.69** | 0 |

- **Feature importance:** sun altitude 0.55, **shade 0.15**, NDVI 0.14, buildings 0.08, paving 0.08. After season, shade is the strongest street-level factor (about **−2.3°C** at 30 m pixel scale, a conservative figure because Landsat's thermal band is natively about 100 m).
- **We caught a confounder.** Winter has longer shadows *and* cooler ground. Without sun altitude as a control, shade looked twice as important. Adding it cut the error from 1.41 to 0.85°C.

**2. Satellite truth, live in the app.** For 19 July 2025 at 10:46 AM, the AI's per-path prediction correlates with what Landsat measured at **r = 0.58** across 5,179 path segments. The prediction was 52–55°C against the measured 56–62°C: the pattern matches, and the absolute level is slightly lower.

**3. Routing evaluation:** 500 random trips per time of day (`eval/route_eval.json`).

| Time | Shade, fastest | Shade, Zill | Trips improved ≥30 s | Median sun avoided | Median extra walk |
|---|---|---|---|---|---|
| 9:00 | 4.2% | 6.8% | 15% | 66 s | 22 s |
| 10:30 | 2.7% | 4.3% | 11% | 70 s | 18 s |
| 15:30 | 3.7% | 7.1% | 19% | 69 s | 18 s |
| 17:00 | 14.3% | 20.5% | 28% | 98 s | 56 s |

Where shade exists, Zill avoids **3–4× more sun than it adds in walking time**. Where it doesn't, the heat-risk check and cool stops take over.

**4. Shadow and engine checks.** Sun position comes from SunCalc in the browser and a NOAA algorithm in Python, and the two agree. Shadow length follows `h / tan(altitude)`, with shadows pointing west in the morning and east in the afternoon. An automated browser test (`tests/smoke_test.js`) clicks through every feature (37 steps) with zero errors.

### Known limitations
- **Building heights:** only 70 of 255 buildings have `building:levels` in OpenStreetMap. The rest use 10 m (or 4 m for small structures). Dubai Municipality 3D data would fix this.
- **Resolution:** Landsat thermal data is about 100 m native, so the model learns neighbourhood-scale effects, not single trees.
- **Foot traffic** (used for the 9% figure) is simulated from trips between buildings, not measured.
- **Heat-risk thresholds** are illustrative guidance, not clinical values.
- **Bus stops:** OpenStreetMap maps only 4 in the area. RTA open data would add the rest.

## 4. Datasets, models, libraries and APIs (with credit and licences)

| Resource | Used for | Licence / terms |
|---|---|---|
| OpenStreetMap (via Overpass API) | Buildings, footpaths, roads, campuses, 44 named places; Map-view tiles | ODbL 1.0, © OpenStreetMap contributors; OSM tile usage policy |
| Meta & WRI, *High Resolution Canopy Height Maps* (Tolan et al., 2024) | 1 m tree-canopy heights | CC BY 4.0 |
| USGS Landsat 8/9 Collection 2 Level-2, via Microsoft Planetary Computer | Surface temperature, red/NIR bands (training + satellite truth) | USGS data: public domain; Planetary Computer terms of use |
| ERA5 reanalysis via Open-Meteo archive API | Air temperature and radiation at each satellite pass | Open-Meteo data: CC BY 4.0 (ERA5: Copernicus licence) |
| Open-Meteo forecast API | Live temperature, feels-like, cloud and radiation | CC BY 4.0 |
| Esri World Imagery + World Transportation | Satellite basemap (display only) | Esri terms of use; attribution shown on the map |
| MapLibre GL JS 4.7.1 | 3D map rendering | BSD-3-Clause |
| SunCalc 1.9.0 | Sun position in the browser | BSD-2-Clause |
| scikit-learn | Gradient-boosted trees, cross-validation | BSD-3-Clause |
| NumPy, Pillow, tifffile, imagecodecs, requests, pystac-client, planetary-computer | Data processing | BSD / MIT-CMU / BSD / BSD / Apache-2.0 / Apache-2.0 / MIT |

## 5. Team members and roles

| Member | Role |
|---|---|
| **Shreya Raj** | Solo builder: idea, data pipeline, heat model, web app, design, pitch |

---

## Rebuilding the data and model (optional, ~10 min, ~60 MB download)
```bash
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt        # macOS/Linux: .venv/bin/pip
# raw downloads (OpenStreetMap extract + canopy tile): see scripts/README_data.md
python scripts/list_landsat.py       # Landsat scene list from Planetary Computer
python scripts/extract_canopy.py     # crop Meta/WRI canopy heights to the study area
python scripts/prepare_data.py       # buildings, trees, walking graph -> web/data/area.json
python scripts/train_heat_model.py   # Landsat + ERA5 -> trained model + evaluation
python scripts/foot_traffic.py       # simulated foot traffic (analysis)
```

# Zill: 5-minute pitch script and Q&A prep

Format: **5 minutes live** (Problem ~1 · Demo ~2 · AI ~1 · Impact ~1), then 3 minutes of judges' questions.
Deck: `pitch/Zill_Pitch_Zypher.pdf` (8 slides).

---

## Setup, 10 minutes before you go on stage
1. In the repo folder, run `python -m http.server 8765 --directory web`, then open `http://localhost:8765` in Chrome. Press **F11** for full screen.
2. **Load Recent with a dry run**, so each demo route is one natural click:
   - Search **SZABIST** → **Directions** → start: **Amity University** → drag the sun to **~4:30 PM**. *(This is route ①.)*
   - Close it. Search **AYAT Oasis** → **Directions** → start: **SZABIST** → set **Who's walking?** to **Elderly** → drag the sun to **~3:30 PM** → press **❄️ Add this stop**. *(This is route ②.)*
   - Close it, set **Who's walking?** back to **Me**, and reload the page. It opens on the intro, and both routes are in **Recent**.
3. Keep the deck PDF and a **backup screen recording** of the demo open in other windows.

---

## 0:00–1:00 · Problem (slides 1–2)
> "Raise your hand if you've ever crossed the street just to walk in the shade. In Dubai, we all do it.
> Google Maps knows the fastest route. It has no idea where the sun is.
> We analysed 500 walks across Academic City, the campus you're sitting in. Between 9 AM and 3:30 PM, the fastest route is only **2 to 4% shaded**.
> Dubai's 2040 plan wants a walkable 20-minute city, but nobody can tell you which path is in the shade right now, because shade moves every minute."

*(Slide 3, about 10 seconds:)* "So we built Zill."

## 1:00–3:00 · Live demo (slide 4, then switch to the app)

| Time | Click | Say |
|---|---|---|
| **0:00–0:10** | **Find shade →** | "This is Academic City. Every building and tree canopy is casting its shadow for this exact minute." |
| **0:10–0:22** | **Drag the sun** across the dial, then let go | "Drag the sun and every shadow moves with it." *(point at the % shaded card)* |
| **0:22–0:40** | **Recent → Amity → SZABIST** | "Like a maps app, two routes. The ribbon shows each sunny and shady stretch. The shadiest route gives **4 minutes less in direct sun for 20 seconds more walking**." |
| **0:40–0:58** | **🚶 Walk it in 3D**; press **Esc** at about 0:58 | "Walk it and watch it switch between shade and sun." *(let it play quietly for a few seconds)* |
| **0:58–1:25** | **Recent → SZABIST → AYAT Oasis** *(Elderly, with the cool stop)* | "But some walks have no shade at all. This walk home is 15 minutes of unbroken sun. For an older walker, Zill flags **high heat risk**. So it plans a **cool-off stop** at an air-conditioned restaurant on the way: walk 9, cool off 5, walk 6." Then press **Walk it** and let it reach the **❄️ Cooling off** pause, and press **Esc**. |
| **1:25–1:50** | **Heat** (bottom right) → **🛰 Compare with what the satellite measured** | "This is the AI. Trained on 18 Landsat satellite scenes, it predicts the ground temperature on every footpath. Underneath is what the satellite actually measured on a July morning. Hot and cool areas line up, at **r = 0.58**." |
| **1:50–2:00** | **Back to live prediction** → **3D** | "Pick a walk, drag the sun, and Zill keeps you in the shade." |

**Emergency keys** (hidden; only if a click goes wrong): `1` = route ①, `2` = route ②, `S` = Heat + satellite truth, `M` = back to 3D, `Esc` = stop the walk.
**If something breaks:** a blank map means reload. No internet means no weather, but the 3D view and shadows still work. Anything worse, play the backup recording without apologising.
**What you skip on purpose** (mention in one line, or save for Q&A): search, categories, bus stops, satellite basemap, the area list, "Your location", "What if a tree grew here?".

## 3:00–4:00 · The AI (slides 5–6)
> "Shade isn't just geometry. We needed to know how much it actually cools the ground in Dubai.
> We took **18 Landsat satellite scenes**. For each one, we simulated the shade of every 30-metre pixel **at the exact minute the satellite passed over**, added Meta's AI tree-canopy map, and trained a gradient-boosting model on **171,000 pixels**.
> We tested it on **whole neighbourhoods it never saw**. It's accurate to **±0.85°C**, about half the error of a baseline. After the season, shade is the number-one factor.
> We even caught a confounder: winter has longer shadows *and* cooler ground, so we controlled for sun angle.
> And the routing works. Across 2,500 test trips, Zill avoids three to four times more sun than it adds in walking."

## 4:00–5:00 · Impact (slides 7–8)
> "Students and residents get cooler walks between campuses, homes and bus stops. Vulnerable walkers get heat-risk checks and cool stops. And the city gets data on where people walk in full sun, which is evidence for the next trees and shaded walkways.
> Next: all 80 Dubai areas, official 3D building heights, and RTA bus data for complete walk-plus-bus trips.
> Shade is infrastructure. Zill makes it visible. Thank you."

---

## Likely judge questions

**"Isn't this just geometry? Where's the AI?"**
> Three parts are learned. Our gradient-boosting model, trained on 18 satellite scenes, predicts ground temperature on every path, and we validated it against a real satellite pass (r = 0.58) and on held-out neighbourhoods (±0.85°C). The trees come from Meta's AI canopy-height model, because OpenStreetMap has none here. The heat-risk check and cool stops turn that data into decisions.

**"Why is the predicted temperature lower than the satellite's?"**
> The satellite sees roofs and sand at about 100 m resolution. We predict the footpath, using air temperature and solar radiation from weather data. The *pattern* matches (r = 0.58). The absolute level is a few degrees lower, and calibrating it is on our roadmap.

**"How accurate are the shadows?"**
> Sun position uses the standard astronomical algorithm (SunCalc), which matches NOAA's formulas that we used in Python. The weak point is building heights: only 70 of 255 buildings have height data in OpenStreetMap. Dubai Municipality's 3D data would fix that.

**"Are the heat-risk levels medical advice?"**
> No. They're guidance that combines the longest stretch of unbroken sun with the feels-like temperature, using stricter limits for vulnerable walkers. The thresholds are illustrative, and the app says so.

**"What if it's cloudy?"**
> Zill pulls the live forecast and shows a note when it's heavily overcast. After sunset, it says every route is shaded.

**"Why only Academic City?"**
> It's the pilot. The pipeline (OpenStreetMap, Meta's canopy map, Landsat) covers all of Dubai, and the area menu lists the next 79 districts.

**"Who pays for this?"**
> The walker app is free. Data on where people walk in full sun is valuable to municipalities and community developers deciding where to add shade.

**"Did you build this during the event?"**
> Yes. Every commit is after the kickoff. You can see them in the repository history.

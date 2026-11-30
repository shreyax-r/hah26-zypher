"""Train Zill's street heat model on real Landsat surface temperature.

For each cloud-free Landsat 8/9 scene (overpass ~10:46 Dubai time) we build, for every
~30 m pixel of Dubai International Academic City:
  features: shade_frac (simulated building+tree shadow at the exact overpass time),
            canopy_frac (Meta/WRI 1 m canopy height >= 3 m), building_frac, paved_frac (OSM),
            ndvi (Landsat red/NIR)
  target:   (land-surface temp - air temp) normalised to a reference solar radiation
Model: gradient-boosted trees, evaluated with spatial block cross-validation
(whole neighbourhoods held out), exported to JSON for the browser.
"""
import io, json, math, os, time, datetime as dt
import numpy as np, requests
from PIL import Image, ImageDraw
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.model_selection import GroupKFold
from sklearn.metrics import mean_absolute_error, r2_score

BBOX = (55.402, 25.118, 55.434, 25.142)
CW, CH = 108, 88          # coarse grid ~30 m (matches Landsat)
F = 10                    # fine grid = 10x finer (~3 m)
FW, FH = CW * F, CH * F
LAT0 = (BBOX[1] + BBOX[3]) / 2
MX = 111320 * math.cos(math.radians(LAT0)); MY = 110540          # metres per degree
PXM_X = FW / ((BBOX[2] - BBOX[0]) * MX); PXM_Y = FH / ((BBOX[3] - BBOX[1]) * MY)  # fine px per metre
CACHE = 'data/raw/landsat'; os.makedirs(CACHE, exist_ok=True)
FEATS = ['shade_frac', 'canopy_frac', 'building_frac', 'paved_frac', 'ndvi', 'sun_alt_deg']

def fpx(lon, lat):
    return ((lon - BBOX[0]) / (BBOX[2] - BBOX[0]) * FW, (BBOX[3] - lat) / (BBOX[3] - BBOX[1]) * FH)

# ---------- static layers on the fine grid ----------
area = json.load(open('web/data/area.json'))
osm = json.load(open('data/raw/osm_diac.json'))['elements']
bimg = Image.new('L', (FW, FH), 0); d = ImageDraw.Draw(bimg)
for b in area['buildings']: d.polygon([fpx(*c) for c in b['c']], fill=255)
building = np.asarray(bimg) > 0
pimg = Image.new('L', (FW, FH), 0); d = ImageDraw.Draw(pimg)
WID = {'primary': 22, 'secondary': 16, 'tertiary': 12, 'primary_link': 8, 'secondary_link': 8, 'tertiary_link': 8,
       'residential': 8, 'unclassified': 8, 'service': 6, 'footway': 2.5, 'path': 2, 'pedestrian': 4, 'steps': 2.5}
for e in osm:
    t = e.get('tags', {})
    if e['type'] == 'way' and t.get('highway') in WID and 'geometry' in e:
        d.line([fpx(g['lon'], g['lat']) for g in e['geometry']], fill=255, width=max(1, int(round(WID[t['highway']] * PXM_X))))
paved = np.asarray(pimg) > 0

can = np.load('data/processed/canopy.npy'); cm = json.load(open('data/processed/canopy_meta.json'))
R = 6378137.0
lons = BBOX[0] + (np.arange(FW) + 0.5) / FW * (BBOX[2] - BBOX[0])
lats = BBOX[3] - (np.arange(FH) + 0.5) / FH * (BBOX[3] - BBOX[1])
cx = ((R * np.radians(lons) - cm['merc_x0']) / cm['sx']).astype(int).clip(0, can.shape[1] - 1)
cy = ((cm['merc_y0'] - R * np.log(np.tan(np.pi / 4 + np.radians(lats) / 2))) / cm['sy']).astype(int).clip(0, can.shape[0] - 1)
canopy_h = can[np.ix_(cy, cx)].astype(np.float32)
canopy = canopy_h >= 3

# tree cells for shadow casting (same as web app)
trees = [(fpx(t[0], t[1]), t[2]) for t in area['trees']]

def coarse(a): return a.reshape(CH, F, CW, F).mean(axis=(1, 3))

# ---------- sun position (NOAA approximation) ----------
def sun_alt_az(t_utc, lat=25.13, lon=55.418):
    doy = t_utc.timetuple().tm_yday; hr = t_utc.hour + t_utc.minute / 60 + t_utc.second / 3600
    g = 2 * math.pi / 365 * (doy - 1 + (hr - 12) / 24)
    decl = 0.006918 - 0.399912*math.cos(g) + 0.070257*math.sin(g) - 0.006758*math.cos(2*g) + 0.000907*math.sin(2*g) - 0.002697*math.cos(3*g) + 0.00148*math.sin(3*g)
    eqt = 229.18 * (0.000075 + 0.001868*math.cos(g) - 0.032077*math.sin(g) - 0.014615*math.cos(2*g) - 0.040849*math.sin(2*g))
    tst = hr * 60 + eqt + 4 * lon; ha = math.radians(tst / 4 - 180)
    la = math.radians(lat)
    cz = math.sin(la)*math.sin(decl) + math.cos(la)*math.cos(decl)*math.cos(ha); zen = math.acos(max(-1, min(1, cz)))
    az = math.atan2(math.sin(ha), math.cos(ha)*math.sin(la) - math.tan(decl)*math.cos(la))  # from south, +west
    return math.pi / 2 - zen, az

def shadow_mask(alt, az):
    img = Image.new('L', (FW, FH), 0); dr = ImageDraw.Draw(img)
    L = 1 / math.tan(alt); sx, sy = math.sin(az) * L * PXM_X, -math.cos(az) * L * PXM_Y
    for b in area['buildings']:
        p = [fpx(*c) for c in b['c']]; vx, vy = sx * b['h'], sy * b['h']
        dr.polygon(p, fill=255); dr.polygon([(x + vx, y + vy) for x, y in p], fill=255)
        for (x1, y1), (x2, y2) in zip(p, p[1:]):
            dr.polygon([(x1, y1), (x2, y2), (x2 + vx, y2 + vy), (x1 + vx, y1 + vy)], fill=255)
    w = max(1, int(round(area['tree_cell_m'] * 1.15 * PXM_X)))
    for (x, y), h in trees:
        dr.line([(x + sx*h*0.35, y + sy*h*0.35), (x + sx*h, y + sy*h)], fill=255, width=w)
    return np.asarray(img) > 0

# ---------- Landsat + air temperature ----------
def crop(item, asset):
    fn = f'{CACHE}/{item}_{asset}.npy'
    if os.path.exists(fn): return np.load(fn)
    u = (f'https://planetarycomputer.microsoft.com/api/data/v1/item/crop/{BBOX[0]},{BBOX[1]},{BBOX[2]},{BBOX[3]}.npy'
         f'?collection=landsat-c2-l2&item={item}&assets={asset}&width={CW}&height={CH}')
    for k in range(4):
        r = requests.get(u, timeout=120)
        if r.ok: a = np.load(io.BytesIO(r.content)); np.save(fn, a); return a
        time.sleep(2 + 3 * k)
    raise RuntimeError(f'{item} {asset}: {r.status_code}')

def air(date):
    fn = f'{CACHE}/air_{date}.json'
    if not os.path.exists(fn):
        u = (f'https://archive-api.open-meteo.com/v1/archive?latitude=25.13&longitude=55.418&start_date={date}&end_date={date}'
             '&hourly=temperature_2m,shortwave_radiation&timezone=GMT')
        json.dump(requests.get(u, timeout=60).json(), open(fn, 'w'))
    h = json.load(open(fn))['hourly']
    # overpass 06:46 UTC; shortwave_radiation is the mean of the preceding hour -> use 07:00 value
    return 0.25 * h['temperature_2m'][6] + 0.75 * h['temperature_2m'][7], h['shortwave_radiation'][7]

items = [i for i in json.load(open('data/raw/landsat_items.json')) if '_160043_' in i['id'] and i['cc'] < 1.0]
# one scene per month across 2024-2025 covering all sun angles
picked, seen = [], set()
for i in sorted(items, key=lambda i: i['cc']):
    ym = i['dt'][:7]
    if ym not in seen and i['dt'] >= '2024-01': seen.add(ym); picked.append(i)
picked.sort(key=lambda i: i['dt'])
print(f'{len(picked)} scenes')

X, y, groups, scene_ids, rows = [], [], [], [], []
bfrac, cfrac, pfrac = coarse(building), coarse(canopy), coarse(paved & ~building)
gy, gx = np.mgrid[0:CH, 0:CW]; block = (gy // 22) * 10 + (gx // 27)   # 4x4 spatial blocks (~800 m)
ndvis = []
for si, it in enumerate(picked):
    t = dt.datetime.fromisoformat(it['dt']).astimezone(dt.timezone.utc)
    try:
        st = crop(it['id'], 'lwir11'); rd = crop(it['id'], 'red'); nr = crop(it['id'], 'nir08')
    except Exception as ex: print('skip', it['id'], ex); continue
    valid = (st[1] > 0) & (st[0] > 0) & (rd[0] > 0) & (nr[0] > 0)
    lst = st[0] * 0.00341802 + 149.0 - 273.15
    red = rd[0] * 0.0000275 - 0.2; nir = nr[0] * 0.0000275 - 0.2
    ndvi = np.clip((nir - red) / np.maximum(nir + red, 1e-3), -0.2, 1.0); ndvis.append(np.where(valid, ndvi, np.nan))
    tair, rad = air(t.date().isoformat())
    alt, az = sun_alt_az(t)
    sh = coarse(shadow_mask(alt, az) & ~building)        # shade on open ground
    sfrac = sh / np.maximum(1 - bfrac, 0.05)
    feat = np.stack([sfrac.clip(0, 1), cfrac, bfrac, pfrac, ndvi, np.full_like(cfrac, math.degrees(alt))], -1)
    m = valid & np.isfinite(lst) & (lst > 0)
    X.append(feat[m]); y.append((lst[m] - tair) * (700.0 / max(rad, 200))); groups.append(block[m]); scene_ids.append(np.full(m.sum(), si))
    rows.append({'id': it['id'], 'date': it['dt'][:10], 'sun_alt_deg': round(math.degrees(alt), 1), 'air_c': round(tair, 1),
                 'rad_wm2': rad, 'lst_mean_c': round(float(lst[m].mean()), 1), 'n': int(m.sum())})
    print(rows[-1])

X = np.concatenate(X); y = np.concatenate(y); groups = np.concatenate(groups); scene_ids = np.concatenate(scene_ids)
print('samples', X.shape)

def make(): return GradientBoostingRegressor(n_estimators=160, max_depth=3, learning_rate=0.06, subsample=0.8, random_state=0)
oof = np.zeros_like(y); base = np.zeros_like(y)
for tr, te in GroupKFold(n_splits=4).split(X, y, groups):
    oof[te] = make().fit(X[tr], y[tr]).predict(X[te])
    base[te] = y[tr].mean()
REF = 700.0
mae, r2 = mean_absolute_error(y, oof), r2_score(y, oof)
mae_base = mean_absolute_error(y, base)
# what matters is the *spatial* pattern: evaluate within-scene anomalies too
def anom(v):
    out = v.copy()
    for s in np.unique(scene_ids): k = scene_ids == s; out[k] = v[k] - v[k].mean()
    return out
r2_spatial = r2_score(anom(y), anom(oof))
print(f'spatial-CV MAE {mae:.2f} C (baseline {mae_base:.2f}), R2 {r2:.3f}, within-scene R2 {r2_spatial:.3f}')

model = make().fit(X, y)
imp = dict(zip(FEATS, model.feature_importances_.round(3).tolist()))
# effect sizes on walkable open ground
walk = (X[:, 3] > 0.2) & (X[:, 2] < 0.3)
def pred_with(**kw):
    Z = X[walk].copy()
    for k, v in kw.items(): Z[:, FEATS.index(k)] = v
    return model.predict(Z).mean()
shade_effect = pred_with(shade_frac=0.0) - pred_with(shade_frac=1.0)
tree_effect = pred_with(shade_frac=0.0, canopy_frac=0.0) - pred_with(shade_frac=0.8, canopy_frac=0.5)
print('importance', imp, 'shade effect', round(shade_effect, 2), 'tree effect', round(tree_effect, 2))

def export(m):
    trees = []
    for est in m.estimators_[:, 0]:
        t = est.tree_
        trees.append({'f': t.feature.tolist(), 't': [round(v, 5) for v in t.threshold.tolist()],
                      'l': t.children_left.tolist(), 'r': t.children_right.tolist(), 'v': [round(v, 4) for v in t.value[:, 0, 0].tolist()]})
    return {'init': float(m.init_.constant_.ravel()[0]), 'lr': m.learning_rate, 'trees': trees}

out = {'features': FEATS, 'gbm': export(model), 'ref_radiation': REF, 'target': 'LST - air temp (C) at 700 W/m2',
       'n_train': int(len(y)), 'n_scenes': len(rows), 'mae_c': float(mae), 'mae_baseline_c': float(mae_base), 'r2': float(r2),
       'r2_within_scene': float(r2_spatial), 'importance': imp, 'shade_effect_c': float(shade_effect), 'tree_cooling_c': float(tree_effect),
       'scenes': rows}
json.dump(out, open('web/data/model.json', 'w'), separators=(',', ':'))

# per-edge static features for the browser (shade comes live from the shadow engine)
ndvi_mean = np.nanmean(np.stack(ndvis), 0)
E = {k: [] for k in FEATS if k not in ('shade_frac', 'sun_alt_deg')}
grid = {'canopy_frac': cfrac, 'building_frac': bfrac, 'paved_frac': pfrac, 'ndvi': np.nan_to_num(ndvi_mean, nan=0.05)}
for a, b in area['edges']:
    lo = (area['nodes'][a][0] + area['nodes'][b][0]) / 2; la = (area['nodes'][a][1] + area['nodes'][b][1]) / 2
    c = min(CW - 1, max(0, int((lo - BBOX[0]) / (BBOX[2] - BBOX[0]) * CW))); r = min(CH - 1, max(0, int((BBOX[3] - la) / (BBOX[3] - BBOX[1]) * CH)))
    for k in E: E[k].append(round(float(grid[k][r, c]), 3))
json.dump(E, open('web/data/edge_features.json', 'w'), separators=(',', ':'))
os.makedirs('eval', exist_ok=True)
json.dump({k: v for k, v in out.items() if k != 'gbm'}, open('eval/heat_model_report.json', 'w'), indent=2)
np.save('eval/oof_pred.npy', np.stack([y, oof, scene_ids, groups]))
print('saved')

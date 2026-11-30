"""Turn raw OSM + canopy data into web/data/area.json for the Zill web app.
Outputs: buildings (polygon + height), tree cells (from Meta 1 m CHM), walking graph."""
import json, math, numpy as np
from collections import defaultdict
R = 6378137.0
osm = json.load(open('data/raw/osm_diac.json'))['elements']

def bheight(tags, area_m2):
    if 'height' in tags:
        try: return float(str(tags['height']).split()[0])
        except: pass
    if 'building:levels' in tags:
        try: return float(tags['building:levels'])*3.5 + 1.0
        except: pass
    if tags.get('building') == 'roof': return 4.0          # shade canopies / carports
    return 4.0 if area_m2 < 150 else 10.0                  # assumption, see README

def area_m2(coords):
    lat0 = math.radians(coords[0][1]); k = R*math.pi/180
    xs = [c[0]*k*math.cos(lat0) for c in coords]; ys = [c[1]*k for c in coords]
    return abs(sum(xs[i]*ys[i+1]-xs[i+1]*ys[i] for i in range(len(xs)-1)))/2

buildings = []
for e in osm:
    t = e.get('tags', {})
    if e['type'] == 'way' and 'building' in t and 'geometry' in e:
        c = [[round(g['lon'], 7), round(g['lat'], 7)] for g in e['geometry']]
        if len(c) < 4: continue
        a = area_m2(c)
        buildings.append({'c': c, 'h': round(bheight(t, a), 1), 'n': t.get('name', ''),
                          'src': 'osm_height' if 'height' in t else ('osm_levels' if 'building:levels' in t else 'default')})

WALK = {'footway','path','pedestrian','steps','service','residential','unclassified','tertiary',
        'living_street','track','cycleway','corridor','secondary','secondary_link','tertiary_link','crossing'}
nodes, adj = {}, defaultdict(set)
for e in osm:
    t = e.get('tags', {})
    if e['type'] == 'way' and t.get('highway') in WALK and 'geometry' in e:
        ids = e['nodes']
        for nid, g in zip(ids, e['geometry']): nodes[nid] = (g['lon'], g['lat'])
        for a, b in zip(ids, ids[1:]): adj[a].add(b); adj[b].add(a)
# keep largest connected component
seen, best = set(), []
for n in adj:
    if n in seen: continue
    comp, st = [], [n]; seen.add(n)
    while st:
        u = st.pop(); comp.append(u)
        for v in adj[u]:
            if v not in seen: seen.add(v); st.append(v)
    if len(comp) > len(best): best = comp
keep = set(best); idx = {n: i for i, n in enumerate(best)}
gnodes = [[round(nodes[n][0], 7), round(nodes[n][1], 7)] for n in best]
gedges = sorted({(min(idx[a], idx[b]), max(idx[a], idx[b])) for a in keep for b in adj[a] if b in keep})

# canopy -> 3 m tree cells (max height) where >= 3 m
can = np.load('data/processed/canopy.npy'); m = json.load(open('data/processed/canopy_meta.json'))
f = 3; H, W = (can.shape[0]//f)*f, (can.shape[1]//f)*f
blk = can[:H, :W].reshape(H//f, f, W//f, f).max(axis=(1, 3))
cov = (can[:H, :W] >= 3).reshape(H//f, f, W//f, f).mean(axis=(1, 3))
trees = []
for r, c in zip(*np.where((blk >= 3) & (cov >= 0.34))):
    mx = m['merc_x0'] + (c*f + f/2)*m['sx']; my = m['merc_y0'] - (r*f + f/2)*m['sy']
    lon = math.degrees(mx/R); lat = math.degrees(2*math.atan(math.exp(my/R)) - math.pi/2)
    trees.append([round(lon, 7), round(lat, 7), int(blk[r, c])])

# drawing layers for the custom basemap (no tile server needed)
ROADW = {'primary': 5, 'primary_link': 3, 'secondary': 4, 'secondary_link': 3, 'tertiary': 3, 'tertiary_link': 2,
         'residential': 2, 'unclassified': 2, 'service': 1, 'footway': 0, 'path': 0, 'pedestrian': 0, 'steps': 0, 'cycleway': 0}
roads = [{'c': [[round(g['lon'], 6), round(g['lat'], 6)] for g in e['geometry']], 'w': ROADW[e['tags']['highway']]}
         for e in osm if e['type'] == 'way' and e.get('tags', {}).get('highway') in ROADW and 'geometry' in e]
campuses = [{'c': [[round(g['lon'], 6), round(g['lat'], 6)] for g in e['geometry']], 'n': e['tags'].get('name', '')}
            for e in osm if e['type'] == 'way' and e.get('tags', {}).get('amenity') == 'university' and 'geometry' in e]
lons = [p[0] for p in gnodes]; lats = [p[1] for p in gnodes]
out = {'bbox': [55.402, 25.118, 55.434, 25.142], 'buildings': buildings, 'trees': trees, 'roads': roads, 'campuses': campuses,
       'tree_cell_m': f, 'nodes': gnodes, 'edges': gedges,
       'places': [{'name': e['tags'].get('name'), 'c': [round(sum(g['lon'] for g in e['geometry'])/len(e['geometry']), 6),
                    round(sum(g['lat'] for g in e['geometry'])/len(e['geometry']), 6)]}
                  for e in osm if e.get('tags', {}).get('amenity') == 'university' and 'geometry' in e]}
import os; os.makedirs('web/data', exist_ok=True)
json.dump(out, open('web/data/area.json', 'w'), separators=(',', ':'))
print('buildings', len(buildings), {s: sum(b['src'] == s for b in buildings) for s in ('osm_height','osm_levels','default')})
print('trees', len(trees), 'graph nodes', len(gnodes), 'edges', len(gedges), 'of', len(adj), 'walk nodes')
print('places', [p['name'] for p in out['places']])
print('size KB', os.path.getsize('web/data/area.json')//1024)

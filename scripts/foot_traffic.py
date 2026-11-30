"""Estimate relative foot traffic on every footpath segment (a proxy, since no pedestrian
counts are public): simulate 1,500 walking trips between buildings, weighted by building
floor area (bigger buildings = more people), routing each along the shortest path."""
import json, math, heapq, random
import numpy as np
A = json.load(open('web/data/area.json')); random.seed(7)
nodes, edges = A['nodes'], A['edges']
kx, ky = 111320 * math.cos(math.radians(25.13)), 110540
adj = [[] for _ in nodes]; elen = []
for i, (a, b) in enumerate(edges):
    L = math.hypot((nodes[a][0]-nodes[b][0])*kx, (nodes[a][1]-nodes[b][1])*ky); elen.append(L)
    adj[a].append((b, i, L)); adj[b].append((a, i, L))
npx = np.array(nodes)
def nearest(lon, lat): return int(np.argmin(((npx[:,0]-lon)*kx)**2 + ((npx[:,1]-lat)*ky)**2))
gen = []
for b in A['buildings']:
    c = np.array(b['c']); lon, lat = c[:,0].mean(), c[:,1].mean()
    area = abs(np.sum(c[:-1,0]*c[1:,1]-c[1:,0]*c[:-1,1]))/2*kx*ky
    gen.append((nearest(lon, lat), area * max(1, b['h']/3.5)))
w = np.array([g[1] for g in gen]); w = w / w.sum()
count = np.zeros(len(edges))
def sp(s):
    dist = {s: 0}; prev = {}; pq = [(0, s)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist[u]: continue
        for v, e, L in adj[u]:
            nd = d + L
            if nd < dist.get(v, 1e18): dist[v] = nd; prev[v] = (u, e); heapq.heappush(pq, (nd, v))
    return prev
trips = 0
srcs = np.random.default_rng(7).choice(len(gen), size=60, p=w)
for si in srcs:
    s = gen[si][0]; prev = sp(s)
    for di in np.random.default_rng(int(si)).choice(len(gen), size=25, p=w):
        t = gen[di][0]
        if t == s or t not in prev: continue
        u = t
        while u != s: u, e = prev[u]; count[e] += 1
        trips += 1
traffic = (count / count.max()) ** 0.5   # sqrt to compress the range for display
json.dump({'traffic': [round(float(x), 3) for x in traffic], 'trips': trips}, open('web/data/traffic.json', 'w'), separators=(',', ':'))
print('trips', trips, 'edges used', int((count > 0).sum()), 'of', len(edges))

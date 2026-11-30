"""Extract Meta/WRI 1 m canopy-height (CHM) for the study area from a full tile,
decoding only the TIFF strips that cover the window (tile is 65536x65536)."""
import json, math, sys, numpy as np, tifffile, imagecodecs
from pathlib import Path
BBOX = (55.402, 25.118, 55.434, 25.142)  # lon_min, lat_min, lon_max, lat_max
R = 6378137.0
def merc(lon, lat):
    return R*math.radians(lon), R*math.log(math.tan(math.pi/4+math.radians(lat)/2))
t = tifffile.TiffFile('data/raw/chm_123023132.tif'); p = t.pages[0]
g = t.geotiff_metadata; sx, sy = g['ModelPixelScale'][:2]; x0, y0 = g['ModelTiepoint'][3:5]
mx0, my1 = merc(BBOX[0], BBOX[3]); mx1, my0 = merc(BBOX[2], BBOX[1])
c0, c1 = int((mx0-x0)/sx), int(math.ceil((mx1-x0)/sx)); r0, r1 = int((y0-my1)/sy), int(math.ceil((y0-my0)/sy))
rps = p.rowsperstrip; fh = t.filehandle
out = np.zeros((r1-r0, c1-c0), np.uint8)
for s in range(r0//rps, (r1-1)//rps+1):
    fh.seek(p.dataoffsets[s]); raw = fh.read(p.databytecounts[s])
    rows = imagecodecs.zlib_decode(raw)
    arr = np.frombuffer(rows, np.uint8).reshape(-1, p.shape[1])
    if p.predictor == 2: arr = np.cumsum(arr, axis=1, dtype=np.uint8)
    sr0 = s*rps
    a, b = max(r0, sr0), min(r1, sr0+arr.shape[0])
    out[a-r0:b-r0] = arr[a-sr0:b-sr0, c0:c1]
np.save('data/processed/canopy.npy', out)
json.dump({'merc_x0': x0+c0*sx, 'merc_y0': y0-r0*sy, 'sx': sx, 'sy': sy, 'shape': out.shape}, open('data/processed/canopy_meta.json','w'))
print(out.shape, 'predictor', p.predictor, 'max', out.max(), 'pixels>=3m', int((out>=3).sum()))

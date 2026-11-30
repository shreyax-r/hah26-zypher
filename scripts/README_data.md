# Raw data download

## OpenStreetMap extract (Academic City bbox 25.118,55.402,25.142,55.434)
```bash
curl -A "zill-hackathon/0.1" --data-urlencode 'data=[out:json][timeout:90];(way["building"](25.118,55.402,25.142,55.434);way["highway"](25.118,55.402,25.142,55.434);node["natural"="tree"](25.118,55.402,25.142,55.434);way["amenity"="university"](25.118,55.402,25.142,55.434););out body geom;' https://overpass-api.de/api/interpreter -o data/raw/osm_diac.json
```

## Meta/WRI canopy height tile (quadkey 123023132 covers Academic City)
```bash
curl https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/123023132.tif -o data/raw/chm_123023132.tif
```

## Landsat scene list
`train_heat_model.py` expects `data/raw/landsat_items.json`, a list of `{id, dt, cc}` for Landsat 8/9 C2 L2 items
over the bbox from the Planetary Computer STAC API (`collections=["landsat-c2-l2"]`, `eo:cloud_cover < 3`, 2023–2025).
Crops are then downloaded automatically through the Planetary Computer data API.

"""Write data/raw/landsat_items.json: cloud-free Landsat 8/9 L2 scenes over Academic City."""
import json, pystac_client
cat = pystac_client.Client.open("https://planetarycomputer.microsoft.com/api/stac/v1")
s = cat.search(collections=["landsat-c2-l2"], bbox=[55.402, 25.118, 55.434, 25.142], datetime="2023-01-01/2025-12-31",
               query={"eo:cloud_cover": {"lt": 3}, "platform": {"in": ["landsat-8", "landsat-9"]}})
items = [{"id": it.id, "dt": it.datetime.isoformat(), "cc": it.properties["eo:cloud_cover"]} for it in s.items()]
json.dump(items, open("data/raw/landsat_items.json", "w")); print(len(items), "scenes")

"""Downloads and caches OpenHistoricalMap administrative polygons across CASTLE (Korea & Japan)."""
import json
import pathlib
import time
import urllib.parse
import urllib.request
from shapely.geometry import LineString, MultiPolygon, Polygon, mapping
from shapely.ops import polygonize, unary_union
from shapely.validation import make_valid

CACHE_DIR = pathlib.Path(__file__).resolve().parent / "ohm_cache"
OUT_GEOJSON = CACHE_DIR / "ohm_castle_polygons.geojson"

EXCLUDE_PATTERNS = [
  "Russian Soviet", "Far Eastern", "Primorsky", "Sakhalin", "Kilin", "Jilin",
  "Heilungkiang", "Liaoning", "Fengtian", "Manchukuo", "Khabarovsk",
  "Jewish Autonomous", "Amur", "Shantung", "Chekiang", "Fukien", "Kiangsu",
  "Zhejiang", "Shanghai", "Jiangsu", "江苏省", "Taiwan", "Xing’an", "Binjiang",
  "Longjiang", "Sanjiang", "Liaodong", "Nurgan", "Kvantun", "Kwantung",
  "Karafuto", "Soviet Union", "People's Republic of China", "Republic of China",
  "Qing", "China", "British Weihaiwei", "Mongol Empire", "Western Han",
  "Russian Empire", "Municipality", "Municipalidad", "Alcaldia", "Langobardia",
  "Youzhou", "Russia", "龙山文化", "小珠山文化", "Yi",
]


def assemble_relation_polygon(rel, ways_map, nodes_map):
  outer_lines = []
  inner_lines = []
  for mem in rel.get("members", []):
    if mem.get("type") != "way":
      continue
    nds = ways_map.get(mem.get("ref"))
    if not nds or len(nds) < 2:
      continue
    coords = []
    for nid in nds:
      pt = nodes_map.get(nid)
      if pt is not None:
        coords.append(pt)
    if len(coords) < 2:
      continue
    line = LineString(coords)
    role = (mem.get("role") or "outer").lower()
    if role == "inner":
      inner_lines.append(line)
    else:
      outer_lines.append(line)

  if not outer_lines:
    return None
  outer_polys = list(polygonize(outer_lines))
  if not outer_polys:
    return None
  geom = unary_union([make_valid(p) for p in outer_polys])
  if inner_lines:
    inner_polys = list(polygonize(inner_lines))
    if inner_polys:
      holes = unary_union([make_valid(p) for p in inner_polys])
      geom = geom.difference(holes)
  geom = make_valid(geom)
  if geom.is_empty:
    return None
  if geom.geom_type == "GeometryCollection":
    polys = [g for g in geom.geoms if isinstance(g, (Polygon, MultiPolygon)) and not g.is_empty]
    if not polys:
      return None
    geom = unary_union(polys)
  return geom if isinstance(geom, (Polygon, MultiPolygon)) and not geom.is_empty else None


def main():
  all_rels = {}
  for fn in ["tags_jp_admin_3456.json", "tags_kr_admin_3456.json", "tags_extra_jp_kr.json", "tags_extra2.json", "tags_kr_joseon8.json"]:
    p = CACHE_DIR / fn
    if not p.exists():
      continue
    d = json.loads(p.read_text(encoding="utf-8"))
    for e in d.get("elements", []):
      if e.get("type") == "relation":
        all_rels[e["id"]] = e.get("tags", {})

  keep_ids = []
  for rid, t in sorted(all_rels.items()):
    if t.get("boundary") not in ("administrative", "historic"):
      continue
    lvl = str(t.get("admin_level") or "")
    if lvl not in ("2", "3", "4", "5"):
      continue
    nm = t.get("name:en") or t.get("int_name") or t.get("name") or ""
    if any(pat in nm for pat in EXCLUDE_PATTERNS):
      continue
    # Skip Meiji transient 1869-1876 Tohoku fragments (white-rock etc.)
    if lvl == "5" and any(k in nm for k in ["白石県", "角田県", "仙台県", "磐前県", "宮城県"]):
      continue
    keep_ids.append(rid)

  print(f"Fetching/assembling {len(keep_ids)} CASTLE OHM relations in chunks of 35...")
  url = "https://overpass-api.openhistoricalmap.org/api/interpreter"
  features = []
  chunk_size = 35

  for ci in range(0, len(keep_ids), chunk_size):
    chunk = keep_ids[ci:ci + chunk_size]
    chunk_p = CACHE_DIR / f"geom_chunk_{ci // chunk_size:02d}.json"
    if chunk_p.exists():
      data = json.loads(chunk_p.read_text(encoding="utf-8"))
    else:
      id_str = ",".join(str(x) for x in chunk)
      q = f"[out:json][timeout:120];(relation(id:{id_str}););out body;>;out skel qt;"
      ok = False
      for attempt in range(3):
        try:
          req = urllib.request.Request(
            url,
            data=("data=" + urllib.parse.quote(q)).encode("utf-8"),
            headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"},
          )
          with urllib.request.urlopen(req, timeout=130) as resp:
            data = json.loads(resp.read().decode("utf-8"))
          chunk_p.write_text(json.dumps(data), encoding="utf-8")
          ok = True
          break
        except Exception as exc:
          print(f"  Chunk {ci // chunk_size} attempt {attempt + 1} err: {exc}")
          time.sleep(3)
      if not ok:
        continue
      time.sleep(0.8)

    nodes_map = {}
    ways_map = {}
    rels = []
    for el in data.get("elements", []):
      et = el.get("type")
      if et == "node":
        nodes_map[el["id"]] = (el["lon"], el["lat"])
      elif et == "way":
        ways_map[el["id"]] = el.get("nodes", [])
      elif et == "relation":
        rels.append(el)

    assembled = 0
    for rel in rels:
      geom = assemble_relation_polygon(rel, ways_map, nodes_map)
      if geom is None:
        continue
      t = rel.get("tags", {})
      features.append({
        "type": "Feature",
        "properties": {
          "ohm_id": rel["id"],
          "name": t.get("name") or "",
          "name_en": t.get("name:en") or "",
          "int_name": t.get("int_name") or "",
          "admin_level": t.get("admin_level") or "",
          "start_date": t.get("start_date") or "",
          "end_date": t.get("end_date") or "",
        },
        "geometry": mapping(geom),
      })
      assembled += 1
    print(f"  Chunk {ci // chunk_size:02d}: {assembled}/{len(rels)} polygons assembled")

  OUT_GEOJSON.write_text(
    json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False),
    encoding="utf-8",
  )
  print(f"Wrote {len(features)} OHM polygons -> {OUT_GEOJSON}")


if __name__ == "__main__":
  main()

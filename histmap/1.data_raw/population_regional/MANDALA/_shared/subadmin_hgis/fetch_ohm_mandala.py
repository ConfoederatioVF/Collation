"""Downloads and caches OpenHistoricalMap administrative/historic polygons for MANDALA (Southeast Asia)."""

import json
import pathlib
import sys
import time
import urllib.parse
import urllib.request

from shapely.geometry import LineString, MultiPolygon, Polygon, mapping
from shapely.ops import polygonize, unary_union
from shapely.validation import make_valid

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
OHM_CACHE = SCRIPT_DIR / "ohm_cache"
OHM_CACHE.mkdir(parents=True, exist_ok=True)
OUT_GEOJSON = OHM_CACHE / "ohm_mandala_polygons.geojson"
TAGS_JSON = OHM_CACHE / "tags_mandala_admin_2345.json"
TAGS6_JSON = OHM_CACHE / "tags_mandala_admin_6.json"

URL = "https://overpass-api.openhistoricalmap.org/api/interpreter"
MANDALA_BBOX = "-11.5,92.0,29.0,136.0"

EXCLUDE_TOKENS = (
  "china", "qing", "ming", "han ", "western han", "eastern wu", "cao wei", "jin dynasty",
  "tang dynasty", "song dynasty", "yuan dynasty", "zhou", "hong kong", "macau", "japan",
  "ryukyu", "taiwan", "formosa", "kwangtung", "guangdong", "guangxi", "kwangsi", "yunnan",
  "fujian", "fukien", "hunan", "guizhou", "sichuan", "hainan", "chekiang", "zhejiang",
  "prefecture", "okinawa", "victoria", "stanley", "aberdeen", "sheak o", "pokfoolum",
  "tytam", "heongkong", "sai wan", "showkewan", "new territories", "india", "assam",
  "bengal", "manipur", "tripura", "tipperah", "mizoram", "nagaland", "arunachal",
  "meghalaya", "khasi", "andaman", "south australia", "northern territory",
  "north australia", "trust territory of the pacific", "south seas mandate",
  "caroline islands", "islands of the kings", "chūzan", "hokuzan", "nanzan",
  "tokugawa", "hu fang", "kangleipak", "mughal", "bhutan", "liu zhang", "liu biao",
  "liu bei", "cheng han", "former qin", "liu song", "southern qi", "liang dynasty",
  "western wei", "chen dynasty", "northern zhou", "sui dynasty", "tibetan empire",
  "xin dynasty", "shi xei", "mongol empire", "christmas island", "xin'an",
  "sheongwan", "choongwan", "taipingshan", "wongneichoong", "hawan", "ha wan",
  "sookoanpoo", "so kun poo", "seiyingpoon", "sai ying poon", "bowrington",
  "wanchai", "shektongtsui", "kennedytown", "lushai", "mizo",
)


def fetch_tags(arg0_levels, arg1_path):
  if arg1_path.exists() and arg1_path.stat().st_size > 1000:
    return json.loads(arg1_path.read_text(encoding="utf-8"))
  q = (
    "[out:json][timeout:180];"
    f'(relation["boundary"~"^(administrative|historic)$"]["admin_level"~"^({arg0_levels})$"]({MANDALA_BBOX}););'
    "out tags;"
  )
  req = urllib.request.Request(
    URL,
    data=("data=" + urllib.parse.quote(q)).encode("utf-8"),
    headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"},
  )
  with urllib.request.urlopen(req, timeout=190) as resp:
    data = json.loads(resp.read().decode("utf-8"))
  arg1_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
  return data


def is_excluded(arg0_name):
  low = str(arg0_name or "").lower()
  return any(tok in low for tok in EXCLUDE_TOKENS)


def assemble_relation_polygon(arg0_rel, arg1_ways_map, arg2_nodes_map):
  outer_lines = []
  inner_lines = []
  for mem in arg0_rel.get("members", []):
    if mem.get("type") != "way":
      continue
    nds = arg1_ways_map.get(mem.get("ref"))
    if not nds or len(nds) < 2:
      continue
    coords = [arg2_nodes_map[nid] for nid in nds if nid in arg2_nodes_map]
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
      geom = geom.difference(unary_union([make_valid(p) for p in inner_polys]))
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
  d2345 = fetch_tags("2|3|4|5", TAGS_JSON)
  d6 = fetch_tags("6", TAGS6_JSON)
  all_rels = {}
  for d in (d2345, d6):
    for e in d.get("elements", []):
      if e.get("type") == "relation":
        all_rels[e["id"]] = e.get("tags", {})

  keep_ids = []
  lvl6_names = []
  for rid, t in sorted(all_rels.items()):
    nm = t.get("name:en") or t.get("int_name") or t.get("name") or ""
    if is_excluded(nm):
      continue
    lvl = str(t.get("admin_level") or "")
    if lvl == "6":
      lvl6_names.append((t.get("start_date", ""), t.get("end_date", ""), nm, rid))
    keep_ids.append(rid)

  print(f"Level-6 MANDALA candidate relations: {len(lvl6_names)}", flush=True)
  for row in sorted(lvl6_names)[:30]:
    print("  lvl6:", row, flush=True)

  if "--tags-only" in sys.argv:
    return

  if OUT_GEOJSON.exists() and OUT_GEOJSON.stat().st_size > 10000 and "--force" not in sys.argv:
    print(f"[OHM] Cached GeoJSON exists: {OUT_GEOJSON}", flush=True)
    return

  print(f"[OHM] Fetching/assembling {len(keep_ids)} MANDALA OHM relations in chunks of 35...", flush=True)
  features = []
  chunk_size = 35
  for ci in range(0, len(keep_ids), chunk_size):
    chunk = keep_ids[ci:ci + chunk_size]
    chunk_p = OHM_CACHE / f"geom_chunk_{ci // chunk_size:02d}.json"
    if chunk_p.exists() and chunk_p.stat().st_size > 100:
      data = json.loads(chunk_p.read_text(encoding="utf-8"))
    else:
      id_str = ",".join(str(x) for x in chunk)
      q = f"[out:json][timeout:120];(relation(id:{id_str}););out body;>;out skel qt;"
      ok = False
      for att in range(3):
        try:
          req = urllib.request.Request(
            URL,
            data=("data=" + urllib.parse.quote(q)).encode("utf-8"),
            headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"},
          )
          with urllib.request.urlopen(req, timeout=135) as resp:
            data = json.loads(resp.read().decode("utf-8"))
          chunk_p.write_text(json.dumps(data), encoding="utf-8")
          ok = True
          break
        except Exception as exc:
          print(f"  Chunk {ci // chunk_size:02d} att {att+1} err: {exc}", flush=True)
          time.sleep(3)
      if not ok:
        continue
      time.sleep(0.5)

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
    print(f"  Chunk {ci // chunk_size:02d}: {assembled}/{len(rels)} polygons", flush=True)

  OUT_GEOJSON.write_text(
    json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False),
    encoding="utf-8",
  )
  print(f"[OHM] Wrote {len(features)} polygons -> {OUT_GEOJSON}", flush=True)


if __name__ == "__main__":
  main()

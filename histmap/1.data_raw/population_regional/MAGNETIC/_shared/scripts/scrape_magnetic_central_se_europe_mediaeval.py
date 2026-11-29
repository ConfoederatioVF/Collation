"""Scrapes structured historical & settlement datasets for Mediaeval Central & Southeastern Europe (MAGNETIC):
1. Zenodo Zbiva Early Mediaeval Eastern Alps (10.5281/zenodo.5761811)
2. Wikidata SPARQL P1249/P571 first-attestation & settlement registers for HU, SI, HR, BA, RS, ME, XK, MK, BG, AL
3. Official GeoNames country populated-place dumps for CZ, SK, HU, RO, SI, HR, BA, RS, ME, XK, MK, BG, AL
Caches all artefacts cleanly in MAGNETIC/_shared/settlement_sources/central_se_europe_mediaeval/."""

import datetime
import json
import os
import time
import urllib.parse
import urllib.request

SVEA_ROOT = "f:/Active Projects/Project 1509 - SVEA"
OUT_DIR = os.path.join(
  SVEA_ROOT,
  "histmap/1.data_raw/population_regional/MAGNETIC/_shared/settlement_sources/central_se_europe_mediaeval"
)
GN_DIR = os.path.join(OUT_DIR, "geonames")
os.makedirs(GN_DIR, exist_ok=True)

UA = "ProjectSVEA-MAGNETIC-Research/1.0 (historical-demography; contact=research@confoederatio.org)"


def http_download(arg0_url, arg1_dest, arg2_min_bytes=200):
  """Downloads a remote file with retry and local cache skip."""
  if os.path.isfile(arg1_dest) and os.path.getsize(arg1_dest) >= arg2_min_bytes:
    return {"status": "cached", "bytes": os.path.getsize(arg1_dest)}
  for attempt in range(3):
    try:
      req = urllib.request.Request(arg0_url, headers={"User-Agent": UA})
      with urllib.request.urlopen(req, timeout=90) as resp:
        data = resp.read()
      with open(arg1_dest, "wb") as fh:
        fh.write(data)
      return {"status": "downloaded", "bytes": len(data)}
    except Exception as exc:
      if attempt == 2:
        return {"status": "error", "error": str(exc)}
      time.sleep(2.5*(attempt + 1))
  return {"status": "error", "error": "exhausted"}


def sparql_query(arg0_query, arg1_timeout=60):
  """Executes a Wikidata SPARQL query with retry and polite pacing."""
  url = "https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote(arg0_query)
  for attempt in range(3):
    try:
      req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/sparql-results+json"})
      with urllib.request.urlopen(req, timeout=arg1_timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
      if attempt == 2:
        raise exc
      time.sleep(3.0*(attempt + 1))
  return {"results": {"bindings": []}}


def parse_wkt_point(arg0_wkt):
  """Parses Wikidata Point(lon lat) into (lat, lon) floats."""
  s = str(arg0_wkt or "").strip()
  if not s.startswith("Point(") or not s.endswith(")"):
    return None
  parts = s[6:-1].split()
  if len(parts) != 2:
    return None
  try:
    lon, lat = float(parts[0]), float(parts[1])
    return round(lat, 5), round(lon, 5)
  except ValueError:
    return None


def scrape_zbiva():
  """Downloads ZRC SAZU Zbiva Early Mediaeval Eastern Alps CSV from Zenodo record 5761811."""
  dest = os.path.join(OUT_DIR, "zbiva_v4_eastern_alps.csv")
  url = "https://zenodo.org/api/records/5761811/files/20211206_Zbiva_v4_selection_data.csv/content"
  res = http_download(url, dest, 5000)
  print(f"[Zbiva 5761811] {res}", flush=True)
  return res


def scrape_geonames():
  """Downloads official GeoNames country dumps for all 13 target Central & SE European countries."""
  codes = ["CZ", "SK", "HU", "RO", "SI", "HR", "BA", "RS", "ME", "XK", "MK", "BG", "AL"]
  results = {}
  for cc in codes:
    url = f"https://download.geonames.org/export/dump/{cc}.zip"
    dest = os.path.join(GN_DIR, f"{cc}.zip")
    res = http_download(url, dest, 10000)
    results[cc] = res
    print(f"[GeoNames {cc}] {res}", flush=True)
  return results


def scrape_wikidata_mediaeval():
  """Scrapes Wikidata SPARQL dated mediaeval settlements (<=1600) across HU, SI, HR, BA, RS, ME, XK, MK, BG, AL."""
  dest = os.path.join(OUT_DIR, "wikidata_central_se_mediaeval.json")
  countries = [
    ("HU", "Q28", "hu"),
    ("SI", "Q215", "sl"),
    ("HR", "Q224", "hr"),
    ("BA", "Q225", "bs"),
    ("RS", "Q403", "sr-el"),
    ("ME", "Q236", "sr-el"),
    ("XK", "Q1246", "sq"),
    ("MK", "Q221", "en"),
    ("BG", "Q219", "en"),
    ("AL", "Q222", "sq"),
  ]
  existing = json.load(open(dest, encoding="utf-8")) if os.path.isfile(dest) else {}
  summary = {}

  for cc, qid, lang in countries:
    if cc in existing and len(existing[cc]) > 0:
      summary[cc] = {"status": "cached", "count": len(existing[cc])}
      print(f"[Wikidata {cc}] cached ({len(existing[cc])})", flush=True)
      continue

    #Query 1: dated places <= 1600 with P1249 or P571 + P625, restricted to human settlements (Q486972) or municipalities
    q = f"""
    SELECT ?item ?label_en ?label_loc ?label_de ?label_hu ?coord (MIN(YEAR(?d)) AS ?fy) (MAX(?pop) AS ?maxpop) WHERE {{
      ?item wdt:P17 wd:{qid} ;
            wdt:P31/wdt:P279* wd:Q486972 ;
            wdt:P625 ?coord .
      {{ ?item wdt:P1249 ?d . }} UNION {{ ?item wdt:P571 ?d . }}
      FILTER(YEAR(?d) <= 1600 && YEAR(?d) >= -1500)
      OPTIONAL {{ ?item wdt:P1082 ?pop . }}
      OPTIONAL {{ ?item rdfs:label ?label_en . FILTER(LANG(?label_en) = "en") }}
      OPTIONAL {{ ?item rdfs:label ?label_loc . FILTER(LANG(?label_loc) = "{lang}") }}
      OPTIONAL {{ ?item rdfs:label ?label_de . FILTER(LANG(?label_de) = "de") }}
      OPTIONAL {{ ?item rdfs:label ?label_hu . FILTER(LANG(?label_hu) = "hu") }}
    }}
    GROUP BY ?item ?label_en ?label_loc ?label_de ?label_hu ?coord
    """
    try:
      data = sparql_query(q, 55)
      rows = []
      seen = set()
      for b in data.get("results", {}).get("bindings", []):
        qid_item = b["item"]["value"].rsplit("/", 1)[-1]
        if qid_item in seen:
          continue
        pt = parse_wkt_point(b.get("coord", {}).get("value"))
        if not pt:
          continue
        seen.add(qid_item)
        fy = int(float(b["fy"]["value"]))
        pop_v = int(float(b["maxpop"]["value"])) if "maxpop" in b else 0
        rows.append({
          "qid": qid_item,
          "en": b.get("label_en", {}).get("value", ""),
          "loc": b.get("label_loc", {}).get("value", ""),
          "de": b.get("label_de", {}).get("value", ""),
          "hu": b.get("label_hu", {}).get("value", ""),
          "la": pt[0],
          "lo": pt[1],
          "y": fy,
          "pop": pop_v
        })
      existing[cc] = rows
      summary[cc] = {"status": "scraped", "count": len(rows)}
      print(f"[Wikidata {cc}] scraped {len(rows)} dated <=1600 settlements", flush=True)
    except Exception as exc:
      existing[cc] = []
      summary[cc] = {"status": "error", "error": str(exc)}
      print(f"[Wikidata {cc}] ERROR: {exc}", flush=True)
    time.sleep(1.5)

  with open(dest, "w", encoding="utf-8") as fh:
    json.dump(existing, fh, indent=2, ensure_ascii=False)
  return summary


def main():
  """Runs all structured Central & SE Europe scraping tasks and writes scrape_manifest.json."""
  manifest = {
    "generated_at_gmt0": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "zbiva": scrape_zbiva(),
    "geonames": scrape_geonames(),
    "wikidata_mediaeval": scrape_wikidata_mediaeval()
  }
  mpath = os.path.join(OUT_DIR, "scrape_manifest.json")
  with open(mpath, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2, ensure_ascii=False)
  print("DONE scrape_manifest:", json.dumps(manifest, indent=2), flush=True)


if __name__ == "__main__":
  main()

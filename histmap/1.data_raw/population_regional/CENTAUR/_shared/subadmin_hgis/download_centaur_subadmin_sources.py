"""Downloads and caches primary HGIS boundaries and census enumerations for CENTAUR subadmin_hgis."""

import json
import os
import time
import urllib.parse
import urllib.request

RAW_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "raw_sources")

BOREALIS_DOIS = {
  "ca_cd_1881.gpkg": "doi:10.5683/SP4/O83CXK",
  "ca_cd_1891.gpkg": "doi:10.5683/SP4/TXTAGU",
  "ca_cd_1901.gpkg": "doi:10.5683/SP4/B7VTWA",
  "ca_cd_1911.gpkg": "doi:10.5683/SP4/ARNXGX",
  "ca_cd_1921.gpkg": "doi:10.5683/SP4/MCKJIE",
  "ca_cd_1931.gpkg": "doi:10.5683/SP4/HKEWOQ",
  "ca_cd_1941.gpkg": "doi:10.5683/SP4/QFLFVN",
  "ca_cd_1951.gpkg": "doi:10.5683/SP4/39H9SX",
  "ca_cd_1981.gpkg": "doi:10.5683/SP4/XQSVVT",
  "ca_cd_1986.gpkg": "doi:10.5683/SP4/DHBKNT",
  "ca_cd_1991.gpkg": "doi:10.5683/SP4/TTU0OS",
  "ca_cd_1996.gpkg": "doi:10.5683/SP4/BJOEEI",
  "ca_cd_2001.gpkg": "doi:10.5683/SP4/KVFCVI",
  "ca_cd_2006.gpkg": "doi:10.5683/SP4/NR92PZ",
  "ca_cd_2011.gpkg": "doi:10.5683/SP4/F3EUES",
  "ca_cd_2016.gpkg": "doi:10.5683/SP4/U4ZCMY",
  "ca_cd_2021.gpkg": "doi:10.5683/SP4/1ZNBZC",
  "ca_cd_1881.dta": "doi:10.5683/SP4/8UODCN",
  "ca_cd_1891.dta": "doi:10.5683/SP4/CMSCWO",
  "ca_cd_1901.dta": "doi:10.5683/SP4/6FNQDB",
  "ca_cd_1911.dta": "doi:10.5683/SP4/36EZJF",
  "ca_cd_1921.dta": "doi:10.5683/SP4/YUXM99",
  "ca_cd_1931.dta": "doi:10.5683/SP4/VNYBCB",
  "ca_cd_1941.dta": "doi:10.5683/SP4/TNVDEQ",
  "ca_cd_1951.dta": "doi:10.5683/SP4/CN1MPN",
  "ca_cd_1961.dta": "doi:10.5683/SP3/IUGU58",
  "ca_cd_1976.dta": "doi:10.5683/SP3/COVZQR",
  "ca_cd_1981.dta": "doi:10.5683/SP3/D6JF64",
  "ca_cd_1986.dta": "doi:10.5683/SP3/QVOT0Y",
  "ca_cd_1991.dta": "doi:10.5683/SP3/IL7GZH",
  "ca_cd_1996.dta": "doi:10.5683/SP3/FFSTJV",
  "ca_cd_2001.dta": "doi:10.5683/SP3/IMQ2XN",
  "ca_cd_2006.dta": "doi:10.5683/SP3/R21IDG",
  "ca_cd_2011.dta": "doi:10.5683/SP3/UDEKQS",
  "ca_cd_2016.dta": "doi:10.5683/SP3/B4KXQM",
  "ca_cd_2021.dta": "doi:10.5683/SP3/HFTVCB",
}

DIRECT_URLS = {
  "icpsr_02896_0015_1880.tab": "https://dataverse.harvard.edu/api/access/datafile/11679587",
  "icpsr_02896_0018_1890.tab": "https://dataverse.harvard.edu/api/access/datafile/11679501",
  "icpsr_02896_0020_1900.tab": "https://dataverse.harvard.edu/api/access/datafile/11679527",
  "icpsr_02896_0022_1910.tab": "https://dataverse.harvard.edu/api/access/datafile/11679647",
  "icpsr_02896_0024_1920.tab": "https://dataverse.harvard.edu/api/access/datafile/11679775",
  "icpsr_02896_0026_1930.tab": "https://dataverse.harvard.edu/api/access/datafile/11679498",
  "us_vanleuven_1900_2020.tab": "https://dataverse.harvard.edu/api/access/datafile/10775159",
  "us_comp8090.zip": "https://www2.census.gov/programs-surveys/popest/datasets/1980-1990/counties/totals/comp8090.zip",
  "us_pe02_1980_1989.csv": "https://www2.census.gov/programs-surveys/popest/datasets/1980-1990/counties/asrh/pe-02.csv",
  "us_co99_10_1990_1999.zip": "https://www2.census.gov/programs-surveys/popest/datasets/1990-2000/counties/asrh/co-99-10.zip",
  "us_co_est2025_alldata.csv": "https://www2.census.gov/programs-surveys/popest/datasets/2020-2025/counties/totals/co-est2025-alldata.csv",
  "cb_2020_us_county_500k.zip": "https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_county_500k.zip",
  "cb_2024_us_county_500k.zip": "https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_500k.zip",
  "ca_geouid_concordance_cd.csv": "https://borealisdata.ca/api/access/datafile/1280815",
  "grl_geoboundaries_adm1.geojson": "https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/GRL/ADM1/geoBoundaries-GRL-ADM1.geojson",
}


def download_file(arg0_url, arg1_out_path, arg2_retries=3):
  """Downloads a single URL to disk with retries when missing or empty."""
  if os.path.exists(arg1_out_path) and os.path.getsize(arg1_out_path) > 100:
    return True
  for attempt in range(arg2_retries):
    try:
      req = urllib.request.Request(arg0_url, headers={"User-Agent": "Mozilla/5.0 (SVEA-Viscount-HGIS/1.0)"})
      with urllib.request.urlopen(req, timeout=120) as resp:
        data = resp.read()
      tmp = arg1_out_path + ".tmp"
      with open(tmp, "wb") as fh:
        fh.write(data)
      os.replace(tmp, arg1_out_path)
      return True
    except Exception as exc:
      print(f"  retry {attempt + 1} for {os.path.basename(arg1_out_path)}: {exc}")
      time.sleep(2.0 * (attempt + 1))
  return False


def download_greenland_statbank(arg0_out_path):
  """Fetches 1977-2026 annual Greenland district & municipality populations via Statbank PxWeb API."""
  if os.path.exists(arg0_out_path) and os.path.getsize(arg0_out_path) > 100:
    return
  url = "https://bank.stat.gl/api/v1/en/Greenland/BE/BE01/BE0120/BEXSTC.px"
  meta = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "SVEA/1.0"}), timeout=30).read().decode("utf-8"))
  dist_var = next(v for v in meta["variables"] if v["code"] == "district")
  time_var = next(v for v in meta["variables"] if v["code"] == "time")
  payload = {
    "query": [
      {"code": "age", "selection": {"filter": "item", "values": dist_var["values"][:0] or ["99"]}},
    ],
    "response": {"format": "json"},
  }
  # Request sum across all ages by querying residence=0, place of birth=T, gender=T, all districts, all times, omitting age?
  # PxWeb requires selecting values for age or summing all ages. Let's check BEXSTA/BEXSTB without age!
  url_b = "https://bank.stat.gl/api/v1/en/Greenland/BE/BE01/BE0120/BEXSTB.px"
  meta_b = json.loads(urllib.request.urlopen(urllib.request.Request(url_b, headers={"User-Agent": "SVEA/1.0"}), timeout=30).read().decode("utf-8"))
  q_b = []
  for v in meta_b["variables"]:
    if v["code"] in ("district", "municipality", "time"):
      q_b.append({"code": v["code"], "selection": {"filter": "all", "values": ["*"]}})
    elif v["code"] == "age":
      q_b.append({"code": v["code"], "selection": {"filter": "all", "values": ["*"]}})
    else:
      q_b.append({"code": v["code"], "selection": {"filter": "item", "values": [v["values"][0]]}})
  # Actually for BEXSTC, select age=* for single query? Better: query age=* on BEXSTC in 2 chunks or check if 'T' exists in age
  age_var = next(v for v in meta["variables"] if v["code"] == "age")
  print("GL age values tail:", age_var["values"][-5:])
  # Fetch all ages for BEXSTC in 5-year chunks of time
  rows = []
  t_vals = time_var["values"]
  for i in range(0, len(t_vals), 10):
    chunk_t = t_vals[i:i + 10]
    q = {
      "query": [
        {"code": "age", "selection": {"filter": "all", "values": ["*"]}},
        {"code": "residence", "selection": {"filter": "item", "values": ["0"]}},
        {"code": "place of birth", "selection": {"filter": "item", "values": ["T"]}},
        {"code": "district", "selection": {"filter": "all", "values": ["*"]}},
        {"code": "gender", "selection": {"filter": "item", "values": ["T"]}},
        {"code": "time", "selection": {"filter": "item", "values": chunk_t}},
      ],
      "response": {"format": "json"},
    }
    req = urllib.request.Request(url, data=json.dumps(q).encode("utf-8"), headers={"Content-Type": "application/json", "User-Agent": "SVEA/1.0"})
    res = json.loads(urllib.request.urlopen(req, timeout=45).read().decode("utf-8"))
    for item in res.get("data", []):
      _, _, _, dcode, _, yr = item["key"]
      val_s = item["values"][0]
      try:
        val = float(val_s)
      except Exception:
        val = 0.0
      rows.append((dcode, yr, val))
  agg = {}
  for dcode, yr, val in rows:
    agg.setdefault(dcode, {})[yr] = agg.get(dcode, {}).get(yr, 0.0) + val
  out_obj = {
    "districts": dict(zip(dist_var["values"], dist_var["valueTexts"])),
    "years": t_vals,
    "counts": agg,
  }
  with open(arg0_out_path, "w", encoding="utf-8") as fh:
    json.dump(out_obj, fh, indent=2, ensure_ascii=False)
  print("Saved Greenland BEXSTC:", len(agg), "districts across", len(t_vals), "years")


def download_ohm_colonial_admin(arg0_out_path):
  """Fetches historical colonial Admin-4 provinces (New France, Spanish Borderlands, Louisiana) from OHM."""
  if os.path.exists(arg0_out_path) and os.path.getsize(arg0_out_path) > 100:
    return
  q = (
    '[out:json][timeout:120];'
    '(relation["boundary"="administrative"]["admin_level"="4"](24,-130,65,-50););'
    'out body;>;out skel qt;'
  )
  url = "https://overpass-api.openhistoricalmap.org/api/interpreter"
  req = urllib.request.Request(
    url,
    data=("data=" + urllib.parse.quote(q)).encode("utf-8"),
    headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"},
  )
  with urllib.request.urlopen(req, timeout=150) as resp:
    data = resp.read()
  with open(arg0_out_path, "wb") as fh:
    fh.write(data)
  print("Saved OHM admin_level=4 cache:", len(data), "bytes")


def download_ohm_extra_relations(arg0_out_path):
  """Fetches historical OHM relations for Lower Louisiana, Florida (to 1821), Texas, Newfoundland, and Greenland."""
  if os.path.exists(arg0_out_path) and os.path.getsize(arg0_out_path) > 100:
    return
  rids = [
    2861205, 2861206, 2861204, 2847817, 2861311, 2807216,
    2744902, 2744901, 2744900, 2744898, 2744899, 2918612, 2747243,
    2841307, 2841306, 2841308, 2964429, 2841297, 2841293, 2692792,
    2841324, 2841325, 2841326, 2841619, 2867410, 2867411, 2867412,
    2830963, 2861327, 2828508, 2828507, 2830879, 2830878,
    2870654, 2870655, 2870651, 2870652,
    2870642, 2870645, 2870648, 2874695, 2870641, 2870640, 2870644, 2870647, 2870633, 2870660,
  ]
  ids_str = ",".join(str(x) for x in rids)
  q = f"[out:json][timeout:180];(relation(id:{ids_str});>;);out skel qt;relation(id:{ids_str});out tags;"
  url = "https://overpass-api.openhistoricalmap.org/api/interpreter"
  req = urllib.request.Request(
    url,
    data=urllib.parse.urlencode({"data": q}).encode("utf-8"),
    headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"},
  )
  with urllib.request.urlopen(req, timeout=240) as resp:
    data = resp.read()
  with open(arg0_out_path, "wb") as fh:
    fh.write(data)
  print("Saved OHM extra colonial/NL/GL relations:", len(data), "bytes")


def main():
  os.makedirs(RAW_DIR, exist_ok=True)
  print("1. Downloading direct US, StatCan concordance, and Greenland GeoBoundaries...")
  for fname, url in DIRECT_URLS.items():
    out_p = os.path.join(RAW_DIR, fname)
    ok = download_file(url, out_p)
    print(f"  {fname}: {'OK' if ok else 'FAILED'} ({os.path.getsize(out_p) if os.path.exists(out_p) else 0} bytes)")

  print("2. Resolving & downloading Borealis UNI-CEN CD GPKGs and DTAs...")
  for fname, doi in BOREALIS_DOIS.items():
    out_p = os.path.join(RAW_DIR, fname)
    if os.path.exists(out_p) and os.path.getsize(out_p) > 100:
      print(f"  {fname}: CACHED")
      continue
    api_u = f"https://borealisdata.ca/api/datasets/:persistentId/?persistentId={doi}"
    for attempt in range(3):
      try:
        meta = json.loads(urllib.request.urlopen(urllib.request.Request(api_u, headers={"User-Agent": "SVEA/1.0"}), timeout=30).read().decode("utf-8"))
        fid = None
        for f in meta["data"]["latestVersion"]["files"]:
          lbl = f.get("label", "")
          if lbl.endswith(os.path.splitext(fname)[1]) and "_descr" not in lbl:
            fid = f["dataFile"]["id"]
            break
        if fid:
          ok = download_file(f"https://borealisdata.ca/api/access/datafile/{fid}", out_p)
          print(f"  {fname}: {'OK' if ok else 'FAILED'} ({os.path.getsize(out_p) if os.path.exists(out_p) else 0} bytes)")
        break
      except Exception as exc:
        print(f"  retry {attempt + 1} metadata for {fname}: {exc}")
        time.sleep(2.0 * (attempt + 1))
    time.sleep(0.3)

  print("3. Fetching Greenland Statbank BEXSTC (1977-2026)...")
  download_greenland_statbank(os.path.join(RAW_DIR, "grl_bexstc_1977_2026.json"))

  print("4. Fetching OpenHistoricalMap colonial & NL/GL historical boundaries...")
  try:
    download_ohm_colonial_admin(os.path.join(RAW_DIR, "ohm_centaur_admin4.json"))
    download_ohm_extra_relations(os.path.join(RAW_DIR, "ohm_centaur_extra.json"))
  except Exception as exc:
    print(f"  OHM admin4 fetch warning (non-fatal): {exc}")

  print("DONE.")


if __name__ == "__main__":
  main()

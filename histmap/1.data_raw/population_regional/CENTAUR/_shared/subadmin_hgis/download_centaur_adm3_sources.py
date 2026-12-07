"""Downloads and caches ADM3 (US Census COUSUB, Borealis UNI-CEN CSD) and OHM historical subadmin datasets."""

import json
import os
import time
import urllib.parse
import urllib.request

RAW_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "raw_sources")
CSD_DIR = os.path.join(RAW_DIR, "ca_csd")

US_COUSUB_URLS = {
  "cb_2019_us_cousub_500k.zip": "https://www2.census.gov/geo/tiger/GENZ2019/shp/cb_2019_us_cousub_500k.zip",
  "cb_2020_us_cousub_500k.zip": "https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_cousub_500k.zip",
  "cb_2024_us_cousub_500k.zip": "https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_cousub_500k.zip",
}

BOREALIS_CSD_DOIS = {
  "ca_csd_concordance.csv": "doi:10.5683/SP4/EDBMKA",
  "ca_csd_1851.gpkg": "doi:10.5683/SP4/GUXZY6",
  "ca_csd_1861.gpkg": "doi:10.5683/SP4/U91G6I",
  "ca_csd_1871.gpkg": "doi:10.5683/SP4/6ZELCQ",
  "ca_csd_1881.gpkg": "doi:10.5683/SP4/UJMG12",
  "ca_csd_1891.gpkg": "doi:10.5683/SP4/CDW1QN",
  "ca_csd_1901.gpkg": "doi:10.5683/SP4/FJTNXV",
  "ca_csd_1911.gpkg": "doi:10.5683/SP4/Y0LGYO",
  "ca_csd_1921.gpkg": "doi:10.5683/SP4/GFBHYT",
  "ca_csd_1931.gpkg": "doi:10.5683/SP4/9WPG9N",
  "ca_csd_1941.gpkg": "doi:10.5683/SP4/73HJPF",
  "ca_csd_1951.gpkg": "doi:10.5683/SP4/NN1OSO",
  "ca_csd_1981.gpkg": "doi:10.5683/SP4/5OJM21",
  "ca_csd_1986.gpkg": "doi:10.5683/SP4/QZG14U",
  "ca_csd_1991.gpkg": "doi:10.5683/SP4/SZJWOS",
  "ca_csd_1996.gpkg": "doi:10.5683/SP4/FNPNV9",
  "ca_csd_2001.gpkg": "doi:10.5683/SP4/EACTJA",
  "ca_csd_2006.gpkg": "doi:10.5683/SP4/H6FFXV",
  "ca_csd_2011.gpkg": "doi:10.5683/SP4/AYHV33",
  "ca_csd_2016.gpkg": "doi:10.5683/SP4/YGSTPV",
  "ca_csd_2021.gpkg": "doi:10.5683/SP4/X1DDUP",
  "ca_csd_1851.dta": "doi:10.5683/SP4/UBHAS6",
  "ca_csd_1861.dta": "doi:10.5683/SP4/FKCFU7",
  "ca_csd_1871.dta": "doi:10.5683/SP4/T5WGPB",
  "ca_csd_1881.dta": "doi:10.5683/SP4/2TKVMY",
  "ca_csd_1891.dta": "doi:10.5683/SP4/YXJBEA",
  "ca_csd_1901.dta": "doi:10.5683/SP4/YZ4LIS",
  "ca_csd_1911.dta": "doi:10.5683/SP4/9EGQL8",
  "ca_csd_1921.dta": "doi:10.5683/SP4/HUDVD0",
  "ca_csd_1931.dta": "doi:10.5683/SP4/X1CMUZ",
  "ca_csd_1941.dta": "doi:10.5683/SP4/5MUR4F",
  "ca_csd_1951.dta": "doi:10.5683/SP4/1QTSJW",
  "ca_csd_1961.dta": "doi:10.5683/SP3/PLX1QM",
  "ca_csd_1976.dta": "doi:10.5683/SP3/YWXG7R",
  "ca_csd_1981.dta": "doi:10.5683/SP3/VF6KWW",
  "ca_csd_1986.dta": "doi:10.5683/SP3/FAXXH2",
  "ca_csd_1991.dta": "doi:10.5683/SP3/YGRVFQ",
  "ca_csd_1996.dta": "doi:10.5683/SP3/QV5Q7L",
  "ca_csd_2001.dta": "doi:10.5683/SP3/VI3JXA",
  "ca_csd_2006.dta": "doi:10.5683/SP3/DCVJMF",
  "ca_csd_2011.dta": "doi:10.5683/SP3/AMMNYC",
  "ca_csd_2016.dta": "doi:10.5683/SP3/2KBDFM",
  "ca_csd_2021.dta": "doi:10.5683/SP3/UWKMU2",
}


def download_file(arg0_url, arg1_out_path, arg2_retries=3):
  """Downloads a single URL to disk safely via temp swap."""
  if os.path.exists(arg1_out_path) and os.path.getsize(arg1_out_path) > 100:
    return True
  for attempt in range(arg2_retries):
    try:
      req = urllib.request.Request(arg0_url, headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"})
      with urllib.request.urlopen(req, timeout=180) as resp:
        data = resp.read()
      tmp = arg1_out_path + ".tmp"
      with open(tmp, "wb") as fh:
        fh.write(data)
      os.replace(tmp, arg1_out_path)
      return True
    except Exception as exc:
      print(f"  retry {attempt + 1} for {os.path.basename(arg1_out_path)}: {exc}", flush=True)
      time.sleep(2.0 * (attempt + 1))
  return False


def download_ohm_ak_and_towns(arg0_out_path):
  """Downloads OHM Alaska 1880-1900 census districts + colonial/pre-1900 US admin_level=7/8 towns."""
  if os.path.exists(arg0_out_path) and os.path.getsize(arg0_out_path) > 1000:
    print("OHM extra4 CACHED:", arg0_out_path, flush=True)
    return
  ak_rids = [
    2773960, 2773981, 2773999, 2774050, 2774055, 2774123, 2773992, 2774035,
    2773959, 2773980, 2773998, 2774049, 2774054, 2774122, 2773991, 2774034,
    2773958, 2773979, 2773997, 2774026, 2774048, 2774053, 2774121, 2773990, 2774033,
  ]
  ids_str = ",".join(str(x) for x in ak_rids)
  q = (
    f"[out:json][timeout:180];"
    f"(relation(id:{ids_str});"
    f'relation["boundary"="administrative"]["admin_level"~"^(7|8)$"](32,-85,48,-66);'
    f");>;out skel qt;"
    f"(relation(id:{ids_str});"
    f'relation["boundary"="administrative"]["admin_level"~"^(7|8)$"](32,-85,48,-66);'
    f");out body;"
  )
  url = "https://overpass-api.openhistoricalmap.org/api/interpreter"
  req = urllib.request.Request(
    url,
    data=urllib.parse.urlencode({"data": q}).encode("utf-8"),
    headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"},
  )
  with urllib.request.urlopen(req, timeout=240) as resp:
    data = resp.read()
  tmp = arg0_out_path + ".tmp"
  with open(tmp, "wb") as fh:
    fh.write(data)
  os.replace(tmp, arg0_out_path)
  print("Saved OHM extra4:", len(data), "bytes", flush=True)


def main():
  os.makedirs(RAW_DIR, exist_ok=True)
  os.makedirs(CSD_DIR, exist_ok=True)

  print("1. Downloading US Census COUSUB shapefiles (2019, 2020, 2024)...", flush=True)
  for fname, url in US_COUSUB_URLS.items():
    out_p = os.path.join(RAW_DIR, fname)
    ok = download_file(url, out_p)
    print(f"  {fname}: {'OK' if ok else 'FAILED'} ({os.path.getsize(out_p) if os.path.exists(out_p) else 0} bytes)", flush=True)

  print("2. Resolving & downloading Borealis UNI-CEN CSD GPKGs, DTAs, and Concordance...", flush=True)
  for fname, doi in BOREALIS_CSD_DOIS.items():
    out_p = os.path.join(CSD_DIR, fname)
    if os.path.exists(out_p) and os.path.getsize(out_p) > 100:
      print(f"  {fname}: CACHED", flush=True)
      continue
    api_u = f"https://borealisdata.ca/api/datasets/:persistentId/?persistentId={doi}"
    ext = os.path.splitext(fname)[1].lower()
    for attempt in range(3):
      try:
        meta = json.loads(urllib.request.urlopen(urllib.request.Request(api_u, headers={"User-Agent": "SVEA/1.0"}), timeout=30).read().decode("utf-8"))
        fid = None
        for f in meta["data"]["latestVersion"]["files"]:
          lbl = str(f.get("label", "")).lower()
          if lbl.endswith(ext) and "_descr" not in lbl and "readme" not in lbl:
            fid = f["dataFile"]["id"]
            break
        if fid:
          ok = download_file(f"https://borealisdata.ca/api/access/datafile/{fid}", out_p)
          print(f"  {fname}: {'OK' if ok else 'FAILED'} ({os.path.getsize(out_p) if os.path.exists(out_p) else 0} bytes)", flush=True)
        else:
          print(f"  {fname}: NO MATCHING FILE IN {doi}", flush=True)
        break
      except Exception as exc:
        print(f"  retry {attempt + 1} for {fname}: {exc}", flush=True)
        time.sleep(2.0 * (attempt + 1))
    time.sleep(0.2)

  print("3. Fetching OHM Alaska 1880-1900 & Eastern US Towns...", flush=True)
  download_ohm_ak_and_towns(os.path.join(RAW_DIR, "ohm_centaur_extra4.json"))
  print("DONE.", flush=True)


if __name__ == "__main__":
  main()

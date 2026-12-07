# -*- coding: utf-8 -*-
"""Download and cache Protocol 9.0 ADM1/ADM2/ADM3 vectors and census tables for PRETA."""

import csv
import io
import json
import os
import time
import zipfile
import requests

BASE_PRETA = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RAW_DIR = os.path.join(BASE_PRETA, "_shared", "subadmin_hgis", "raw_sources")
CENSUS_DIR = os.path.join(BASE_PRETA, "_shared", "census_ingest")

GEOBR_MUN_YEARS = [1872, 1900, 1911, 1920, 1933, 1940, 1950, 1960, 1970, 1980, 1991]
BRA_UF_CODES = [
  11, 12, 13, 14, 15, 16, 17,
  21, 22, 23, 24, 25, 26, 27, 28, 29,
  31, 32, 33, 35,
  41, 42, 43,
  50, 51, 52, 53,
]


def download_stream (arg0_url, arg1_out_path, arg2_timeout=180):
  """Download a URL to disk via streaming if not already cached.

  Parameters:
    arg0_url (str): Source HTTP URL.
    arg1_out_path (str): Destination file path.
    arg2_timeout (int): Request timeout in seconds.

  Returns:
    bool: True if file exists or downloaded cleanly, False otherwise.
  """
  if os.path.exists(arg1_out_path) and os.path.getsize(arg1_out_path) > 1024:
    print(f"[SKIP] Cached: {arg1_out_path} ({os.path.getsize(arg1_out_path):,} B)")
    return True
  os.makedirs(os.path.dirname(arg1_out_path), exist_ok=True)
  tmp_path = arg1_out_path + ".part"
  for attempt in range(4):
    try:
      print(f"[GET]  (try {attempt+1}) {arg0_url} -> {arg1_out_path}")
      resp = requests.get(arg0_url, stream=True, timeout=arg2_timeout)
      if resp.status_code != 200:
        print(f"[WARN] HTTP {resp.status_code} for {arg0_url}")
        return False
      total = 0
      with open(tmp_path, "wb") as fh:
        for chunk in resp.iter_content(chunk_size=1048576):
          if chunk:
            fh.write(chunk)
            total += len(chunk)
      os.replace(tmp_path, arg1_out_path)
      print(f"[OK]   Saved {arg1_out_path} ({total:,} B)")
      return True
    except Exception as exc:
      print(f"[RETRY] {arg0_url}: {exc}")
      time.sleep(2 + attempt * 2)
  return False


def fetch_geobr_historical_muns ():
  """Fetch IPEA geobr historical Brazilian municipality GPKGs (1872-1991)."""
  out_dir = os.path.join(RAW_DIR, "geobr_muns")
  os.makedirs(out_dir, exist_ok=True)
  meta_url = "https://www.ipea.gov.br/geobr/metadata/metadata_1.7.0_gpkg.csv"
  meta_map = {}
  try:
    r = requests.get(meta_url, timeout=60)
    if r.status_code == 200:
      reader = csv.DictReader(io.StringIO(r.text))
      for row in reader:
        if row.get("geo") == "municipality":
          yr_str = str(row.get("year", "")).strip()
          path_str = str(row.get("download_path", "")).strip()
          if yr_str.isdigit() and path_str:
            meta_map[int(yr_str)] = path_str
  except Exception as exc:
    print(f"[WARN] geobr metadata fetch failed: {exc}")

  for yr in GEOBR_MUN_YEARS:
    out_path = os.path.join(out_dir, f"municipality_{yr}.gpkg")
    url = meta_map.get(yr)
    if not url:
      url = f"https://www.ipea.gov.br/geobr/data_gpkg/municipality/{yr}/mumunicipality_{yr}_simplified.gpkg"
    ok = download_stream(url, out_path)
    if not ok:
      alt_url = f"https://www.ipea.gov.br/geobr/data_gpkg/municipality/{yr}/municipality_{yr}_simplified.gpkg"
      download_stream(alt_url, out_path)


def fetch_ibge_distritos_2022 ():
  """Fetch IBGE Censo 2022 Brazil Distritos GPKG and SIDRA district counts (2010, 2022)."""
  gpkg_dir = os.path.join(RAW_DIR, "ibge_distritos_2022")
  gpkg_path = os.path.join(gpkg_dir, "BR_distritos_CD2022.gpkg")
  gpkg_url = (
    "https://geoftp.ibge.gov.br/organizacao_do_territorio/malhas_territoriais/"
    "malhas_de_setores_censitarios__divisoes_intramunicipais/censo_2022/distritos/gpkg/BR/"
    "BR_distritos_CD2022.gpkg"
  )
  download_stream(gpkg_url, gpkg_path, arg2_timeout=300)

  sidra_specs = [
    ("2022", "9923", "93", "2022", os.path.join(CENSUS_DIR, "ibge_sidra_distritos_2022.json")),
    ("2010", "202", "93", "2010", os.path.join(CENSUS_DIR, "ibge_sidra_distritos_2010.json")),
    ("2000", "202", "93", "2000", os.path.join(CENSUS_DIR, "ibge_sidra_distritos_2000.json")),
    ("1991", "202", "93", "1991", os.path.join(CENSUS_DIR, "ibge_sidra_distritos_1991.json")),
  ]
  for yr, tbl, var, period, out_json in sidra_specs:
    if os.path.exists(out_json) and os.path.getsize(out_json) > 10000:
      print(f"[SKIP] Cached SIDRA {yr}: {out_json}", flush=True)
      continue
    records = {}
    for uf in BRA_UF_CODES:
      if tbl == "202":
        url = f"https://apisidra.ibge.gov.br/values/t/{tbl}/n10/in%20n3%20{uf}/v/{var}/p/{period}/c2/0/c1/0"
      else:
        url = f"https://apisidra.ibge.gov.br/values/t/{tbl}/n10/in%20n3%20{uf}/v/{var}/p/{period}"
      try:
        r = requests.get(url, timeout=45)
        if r.status_code == 200:
          rows = r.json()
          for row in rows[1:]:
            code = str(row.get("D1C", "")).strip()
            name = str(row.get("D1N", "")).strip()
            val_raw = str(row.get("V", "")).strip()
            if code and val_raw.isdigit():
              records[code] = {"name": name, "pop": int(val_raw), "uf": uf}
        else:
          print(f"[WARN] SIDRA {yr} UF {uf}: HTTP {r.status_code}", flush=True)
      except Exception as exc:
        print(f"[WARN] SIDRA {yr} UF {uf} error: {exc}", flush=True)
    with open(out_json, "w", encoding="utf-8") as fh:
      json.dump(records, fh, ensure_ascii=False)
    print(f"[OK]   SIDRA Distritos {yr}: {len(records):,} districts -> {out_json}", flush=True)


def fetch_ipeadata_poptot ():
  """Fetch IPEAData historical municipal census populations (1872-2010)."""
  out_json = os.path.join(CENSUS_DIR, "ipeadata_poptot_municipios.json")
  if os.path.exists(out_json) and os.path.getsize(out_json) > 100000:
    print(f"[SKIP] Cached IPEAData POPTOT: {out_json}")
    return
  url = "http://www.ipeadata.gov.br/api/odata4/ValoresSerie(SERCODIGO='POPTOT')?$filter=NIVNOME%20eq%20'Munic%C3%ADpios'"
  print(f"[GET]  IPEAData POPTOT municipios...")
  r = requests.get(url, timeout=180)
  if r.status_code != 200:
    print(f"[WARN] IPEAData HTTP {r.status_code}")
    return
  data = r.json().get("value", [])
  by_muni = {}
  for row in data:
    tcode = str(row.get("TERCODIGO", "")).strip()
    dt = str(row.get("VALDATA", ""))[:4]
    val = row.get("VALVALOR")
    if tcode and dt.isdigit() and val is not None:
      by_muni.setdefault(tcode, {})[dt] = int(round(float(val)))
  with open(out_json, "w", encoding="utf-8") as fh:
    json.dump(by_muni, fh, ensure_ascii=False)
  print(f"[OK]   IPEAData POPTOT: {len(by_muni):,} municipalities -> {out_json}")


def fetch_gadm_and_peru ():
  """Fetch GADM 4.1 GUY_2 (NDCs) and PER_3 (Distritos) plus HDX Peru COD-PS census CSVs."""
  geo_dir = os.path.join(RAW_DIR, "geoboundaries")
  os.makedirs(geo_dir, exist_ok=True)
  for iso, lvl in [("GUY", 2), ("PER", 3)]:
    json_path = os.path.join(geo_dir, f"gadm41_{iso}_{lvl}.json")
    if os.path.exists(json_path) and os.path.getsize(json_path) > 10000:
      print(f"[SKIP] Cached: {json_path}")
      continue
    zip_path = json_path + ".zip"
    url = f"https://geodata.ucdavis.edu/gadm/gadm4.1/json/gadm41_{iso}_{lvl}.json.zip"
    if download_stream(url, zip_path):
      with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(geo_dir)
      os.remove(zip_path)
      print(f"[OK]   Extracted {json_path}")

  per_out_adm2 = os.path.join(CENSUS_DIR, "hdx_cod-ps-per_per_admpop_adm2.csv")
  per_out_adm3 = os.path.join(CENSUS_DIR, "hdx_cod-ps-per_per_admpop_adm3.csv")
  if not (os.path.exists(per_out_adm2) and os.path.exists(per_out_adm3)):
    try:
      pkg_url = "https://data.humdata.org/api/3/action/package_show?id=cod-ps-per"
      r = requests.get(pkg_url, timeout=60)
      if r.status_code == 200:
        res_list = r.json().get("result", {}).get("resources", [])
        for res in res_list:
          name = str(res.get("name", "")).lower()
          rurl = res.get("url", "")
          if "admpop_adm2" in name and name.endswith(".csv"):
            download_stream(rurl, per_out_adm2)
          elif "admpop_adm3" in name and name.endswith(".csv"):
            download_stream(rurl, per_out_adm3)
          elif "admpop_adm1" in name and name.endswith(".csv"):
            download_stream(rurl, os.path.join(CENSUS_DIR, "hdx_cod-ps-per_per_admpop_adm1.csv"))
      else:
        print(f"[WARN] HDX cod-ps-per HTTP {r.status_code}")
    except Exception as exc:
      print(f"[WARN] HDX cod-ps-per fetch error: {exc}")


if __name__ == "__main__":
  fetch_geobr_historical_muns()
  fetch_gadm_and_peru()
  fetch_ipeadata_poptot()
  fetch_ibge_distritos_2022()

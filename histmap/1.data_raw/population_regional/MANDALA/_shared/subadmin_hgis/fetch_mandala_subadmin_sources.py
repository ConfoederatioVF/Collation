"""Fetches primary sub-administrative census tables and boundary datasets for MANDALA."""

import json
import pathlib
import time
import urllib.parse
import urllib.request

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
RAW_DIR = SCRIPT_DIR / "raw_sources"
RAW_DIR.mkdir(parents=True, exist_ok=True)
HEADERS = {"User-Agent": "SVEA-Viscount-MANDALA/1.0 (academic historical demography)"}


def fetch_url(arg0_url, arg1_dest, arg2_timeout=60):
  if arg1_dest.exists() and arg1_dest.stat().st_size > 200:
    return True
  for att in range(3):
    try:
      req = urllib.request.Request(arg0_url, headers=HEADERS)
      with urllib.request.urlopen(req, timeout=arg2_timeout) as resp:
        data = resp.read()
      if len(data) > 100:
        arg1_dest.write_bytes(data)
        print(f"  [OK] {arg1_dest.name}: {len(data):,} B", flush=True)
        return True
    except Exception as exc:
      print(f"  [WARN] {arg1_dest.name} att {att+1}: {exc}", flush=True)
      time.sleep(2 * (att + 1))
  return False


def fetch_statoids():
  print("[1] Fetching Statoids historical province/census pages (all 11 MANDALA countries)...", flush=True)
  pages = {
    "statoids_idn.html": "https://statoids.com/uid.html",
    "statoids_mmr.html": "https://statoids.com/umm.html",
    "statoids_tha.html": "https://statoids.com/uth.html",
    "statoids_vnm.html": "https://statoids.com/uvn.html",
    "statoids_khm.html": "https://statoids.com/ukh.html",
    "statoids_lao.html": "https://statoids.com/ula.html",
    "statoids_mys.html": "https://statoids.com/umy.html",
    "statoids_phl.html": "https://statoids.com/uph.html",
    "statoids_brn.html": "https://statoids.com/ubx.html",
    "statoids_sgp.html": "https://statoids.com/usg.html",
    "statoids_tls.html": "https://statoids.com/utl.html",
  }
  for fn, url in pages.items():
    fetch_url(url, RAW_DIR / fn, 45)
    time.sleep(0.3)


def fetch_volkstelling1930():
  print("[2] Checking GitHub monirbounadi/volkstelling1930...", flush=True)
  tree_p = RAW_DIR / "volkstelling1930_tree.json"
  if fetch_url("https://api.github.com/repos/monirbounadi/volkstelling1930/git/trees/main?recursive=1", tree_p, 45):
    tree = json.loads(tree_p.read_text(encoding="utf-8"))
    for item in tree.get("tree", []):
      p = item.get("path", "")
      if p.lower().endswith((".csv", ".json", ".geojson", ".md", ".txt")):
        safe = "vt1930_" + p.replace("/", "_")
        fetch_url(f"https://raw.githubusercontent.com/monirbounadi/volkstelling1930/main/{p}", RAW_DIR / safe, 45)


def fetch_geoboundaries_adm1():
  print("[3] Fetching GeoBoundaries ADM1 for MANDALA countries...", flush=True)
  gb_dir = RAW_DIR / "geoboundaries"
  gb_dir.mkdir(exist_ok=True)
  for iso in ["IDN", "MMR", "THA", "VNM", "KHM", "LAO", "MYS", "SGP", "BRN", "PHL", "TLS"]:
    meta_p = gb_dir / f"meta_{iso}_ADM1.json"
    gj_p = gb_dir / f"gb_{iso}_ADM1.geojson"
    if gj_p.exists() and gj_p.stat().st_size > 500:
      continue
    if fetch_url(f"https://www.geoboundaries.org/api/current/gbOpen/{iso}/ADM1/", meta_p, 45):
      try:
        meta = json.loads(meta_p.read_text(encoding="utf-8"))
        dl = meta.get("simplifiedGeometryGeoJSON") or meta.get("gjDownloadURL")
        if dl:
          fetch_url(dl, gj_p, 90)
      except Exception as exc:
        print(f"  [WARN] GB {iso}: {exc}", flush=True)
    time.sleep(0.3)


def fetch_wikidata_adm1():
  print("[4] Fetching Wikidata ADM1 multi-decade P1082 census series...", flush=True)
  wd_dir = RAW_DIR / "wikidata_adm1"
  wd_dir.mkdir(exist_ok=True)
  queries = {
    "idn_prov": ("Q252", "VALUES ?cls { wd:Q5098 wd:Q348120 }"),
    "mys_state": ("Q833", "VALUES ?cls { wd:Q11706675 wd:Q348120 wd:Q192611 wd:Q21451686 }"),
    "vnm_prov": ("Q881", "VALUES ?cls { wd:Q2824645 wd:Q10742 }"),
    "mmr_state": ("Q836", "VALUES ?cls { wd:Q831889 wd:Q1073902 wd:Q10742 }"),
    "khm_prov": ("Q424", "VALUES ?cls { wd:Q721669 wd:Q10742 }"),
    "lao_prov": ("Q819", "VALUES ?cls { wd:Q841753 wd:Q10742 }"),
    "phl_prov": ("Q928", "VALUES ?cls { wd:Q24746 wd:Q29946056 }"),
    "brn_dist": ("Q921", "VALUES ?cls { wd:Q15623966 wd:Q10742 }"),
    "tls_muni": ("Q574", "VALUES ?cls { wd:Q15063611 wd:Q10742 }"),
  }
  endpoint = "https://query.wikidata.org/sparql"
  for slug, (qid, cls_clause) in queries.items():
    out_p = wd_dir / f"wd_adm1_{slug}.json"
    if out_p.exists() and out_p.stat().st_size > 200:
      continue
    q = f"""
    SELECT ?item ?itemLabel ?pop ?date ?inception ?dissolved WHERE {{
      ?item wdt:P17 wd:{qid} ;
            p:P1082 ?stmt .
      {cls_clause}
      ?item wdt:P31 ?cls .
      ?stmt ps:P1082 ?pop .
      OPTIONAL {{ ?stmt pq:P585 ?date . }}
      OPTIONAL {{ ?item wdt:P571 ?inception . }}
      OPTIONAL {{ ?item wdt:P576 ?dissolved . }}
      SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
    }}
    LIMIT 20000
    """
    try:
      url = endpoint + "?" + urllib.parse.urlencode({"query": q, "format": "json"})
      req = urllib.request.Request(url, headers={**HEADERS, "Accept": "application/sparql-results+json"})
      with urllib.request.urlopen(req, timeout=90) as resp:
        data = json.loads(resp.read().decode("utf-8"))
      rows = data.get("results", {}).get("bindings", [])
      out_p.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
      print(f"  [OK] wd_adm1_{slug}: {len(rows)} rows", flush=True)
    except Exception as exc:
      print(f"  [WARN] wd_adm1_{slug}: {exc}", flush=True)
    time.sleep(1.5)


if __name__ == "__main__":
  fetch_statoids()
  fetch_volkstelling1930()
  fetch_geoboundaries_adm1()
  fetch_wikidata_adm1()
  print("=== DONE ===", flush=True)

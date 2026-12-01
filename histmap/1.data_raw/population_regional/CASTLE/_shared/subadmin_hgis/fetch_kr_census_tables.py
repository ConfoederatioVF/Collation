"""Fetch Korean historical & modern provincial census tables and inspect R/zip caches."""
import pathlib
import re
import urllib.parse
import urllib.request
import zipfile

RAW = pathlib.Path(__file__).resolve().parent / "raw_sources"
CEN = pathlib.Path(__file__).resolve().parents[1] / "_census_cache"


def parse_tables(html):
  out = []
  for tbl in re.findall(r"<table[^>]*>(.*?)</table>", html, flags=re.S | re.I):
    rows = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, flags=re.S | re.I):
      cells = [
        re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", c)).strip()
        for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, flags=re.S | re.I)
      ]
      if cells:
        rows.append(cells)
    if rows:
      out.append(rows)
  return out


def fetch_cached(url, fname):
  p = RAW / fname
  if p.exists() and p.stat().st_size > 1000:
    return p.read_text(encoding="utf-8", errors="replace")
  req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (SVEA-Viscount-HGIS/1.0)"})
  txt = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", errors="replace")
  p.write_text(txt, encoding="utf-8")
  return txt


def main():
  pages = [
    ("wp_kr_subdiv_en.html", "https://en.wikipedia.org/wiki/Administrative_divisions_of_South_Korea"),
    ("wp_kr_census_en.html", "https://en.wikipedia.org/wiki/Census_in_South_Korea"),
    ("wp_kr_inmin_ja.html", "https://ja.wikipedia.org/wiki/" + urllib.parse.quote("大韓民国の人口統計")),
    ("wp_chosen_ja.html", "https://ja.wikipedia.org/wiki/" + urllib.parse.quote("日本統治時代の朝鮮の人口統計")),
    ("wp_joseon_ja.html", "https://ja.wikipedia.org/wiki/" + urllib.parse.quote("李氏朝鮮の人口統計")),
    ("wp_kr_pop_ja.html", "https://ja.wikipedia.org/wiki/" + urllib.parse.quote("朝鮮の人口統計")),
    ("statoids_kr.html", "http://www.statoids.com/ukr.html"),
    ("statoids_kp.html", "http://www.statoids.com/ukp.html"),
    ("citypop_kr_hist.html", "https://www.citypopulation.de/en/southkorea/admin/"),
    ("citypop_jp_hist.html", "https://www.citypopulation.de/en/japan/admin/"),
  ]
  for fn, url in pages:
    try:
      html = fetch_cached(url, fn)
      tbls = parse_tables(html)
      print(f"[FETCH] {fn}: {len(html)} bytes, {len(tbls)} tables")
      for idx, t in enumerate(tbls):
        if len(t) >= 8:
          print(f"  tbl[{idx}] rows={len(t)} hdr={t[0][:10]}")
    except Exception as e:
      print(f"[ERR] {fn}: {e}")

  # Check gh_southkorea_population.zip provinces.csv
  with zipfile.ZipFile(CEN / "gh_southkorea_population.zip") as zf:
    for nm in ["southkorea-population-master/data/2010/provinces_utf8.csv", "southkorea-population-master/codebook/codebook-20100401-03-province.csv"]:
      if nm in zf.namelist():
        print(f"\n=== {nm} ===")
        print(zf.read(nm).decode("utf-8", errors="replace")[:800])


if __name__ == "__main__":
  main()

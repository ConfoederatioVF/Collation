"""Fetch and parse authoritative historical census tables for Japan & Korea into enumerations/."""
import csv
import json
import pathlib
import re
import urllib.parse
import urllib.request

ENUM_DIR = pathlib.Path(__file__).resolve().parent / "enumerations"
RAW_DIR = pathlib.Path(__file__).resolve().parent / "raw_sources"
CEN_DIR = pathlib.Path(__file__).resolve().parents[1] / "_census_cache"
ENUM_DIR.mkdir(parents=True, exist_ok=True)
RAW_DIR.mkdir(parents=True, exist_ok=True)


def fetch_cached(url, fname):
  p = RAW_DIR / fname
  if p.exists() and p.stat().st_size > 1000:
    return p.read_text(encoding="utf-8", errors="replace")
  req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (SVEA-Viscount-HGIS/1.0)"})
  txt = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", errors="replace")
  p.write_text(txt, encoding="utf-8")
  return txt


def parse_html_tables(html):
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


def main():
  # 1. Wikipedia Demographic history of Japan before the Meiji Restoration (EN + JA)
  pages = [
    ("wp_jp_premeiji_en.html", "https://en.wikipedia.org/wiki/Demographic_history_of_Japan_before_the_Meiji_Restoration"),
    ("wp_jp_edo_ja.html", "https://ja.wikipedia.org/wiki/" + urllib.parse.quote("江戸時代の日本の人口統計")),
    ("wp_jp_pref_pop_ja.html", "https://ja.wikipedia.org/wiki/" + urllib.parse.quote("都道府県の人口一覧")),
    ("wp_kr_pop_ko.html", "https://ko.wikipedia.org/wiki/" + urllib.parse.quote("대한민국의_인구")),
    ("wp_kr_1949_2020_ko.html", "https://ko.wikipedia.org/wiki/" + urllib.parse.quote("대한민국의_행정_구역별_인구")),
    ("wp_chosen_pop_en.html", "https://en.wikipedia.org/wiki/Korea_under_Japanese_rule"),
    ("wp_hogu_ko.html", "https://ko.wikipedia.org/wiki/" + urllib.parse.quote("호구총수")),
  ]
  for fn, url in pages:
    try:
      html = fetch_cached(url, fn)
      tbls = parse_html_tables(html)
      print(f"[FETCH] {fn}: {len(html)} bytes, {len(tbls)} tables")
      for idx, t in enumerate(tbls):
        if len(t) >= 8 and len(t[0]) >= 3:
          print(f"  tbl[{idx}] rows={len(t)} hdr={t[0][:10]}")
    except Exception as e:
      print(f"[ERR] {fn}: {e}")

  # 2. Check SSDSE-B 2026 years in _census_cache
  ssdse_b = CEN_DIR / "japan_SSDSE_B_2026.csv"
  if ssdse_b.exists():
    with open(ssdse_b, encoding="utf-8-sig", errors="replace") as f:
      rdr = csv.reader(f)
      hdr = next(rdr)
      ja_hdr = next(rdr)
      yrs = set()
      prefs = set()
      for r in rdr:
        if len(r) >= 4:
          yrs.add(r[0])
          prefs.add((r[1], r[2]))
      print(f"\n[SSDSE-B] years={sorted(yrs)}, prefs={len(prefs)}")


if __name__ == "__main__":
  main()

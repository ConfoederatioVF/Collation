"""Fetches historical census population tables for all South/North Korean provinces from ko.wikipedia
to cross-verify 1910, 1920, 1955, 1966, 1970, 1985, 1995 provincial figures."""

import json
import pathlib
import re
import urllib.parse
import urllib.request

OUT_DIR = pathlib.Path(__file__).resolve().parent / "raw_sources" / "kr_wiki_provs"
OUT_DIR.mkdir(parents=True, exist_ok=True)

TITLES = {
  "Seoul": "서울특별시",
  "Busan": "부산광역시",
  "Daegu": "대구광역시",
  "Incheon": "인천광역시",
  "Gwangju": "광주광역시",
  "Daejeon": "대전광역시",
  "Ulsan": "울산광역시",
  "Gyeonggi": "경기도",
  "Gangwon": "강원특별자치도",
  "North Chungcheong": "충청북도",
  "South Chungcheong": "충청남도",
  "North Jeolla": "전북특별자치도",
  "South Jeolla": "전라남도",
  "North Gyeongsang": "경상북도",
  "South Gyeongsang": "경상남도",
  "Jeju": "제주특별자치도",
  "Hwanghae": "황해도",
  "South Pyongan": "평안남도",
  "North Pyongan": "평안북도",
  "South Hamgyong": "함경남도",
  "North Hamgyong": "함경북도",
  "Gangwon_North": "강원도_(조선민주주의인민공화국)",
}

clean = lambda s: re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s)).strip()

results = {}
for key, title in TITLES.items():
  cache_f = OUT_DIR / f"{key}.html"
  if not cache_f.exists():
    u = "https://ko.wikipedia.org/wiki/" + urllib.parse.quote(title)
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
    try:
      html = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "ignore")
      cache_f.write_text(html, encoding="utf-8")
    except Exception as e:
      print("ERR", key, e)
      continue
  else:
    html = cache_f.read_text(encoding="utf-8", errors="ignore")

  tbls = re.findall(r"<table.*?>.*?</table>", html, re.S | re.I)
  yr_rows = []
  for t in tbls:
    if any(y in t for y in ["1955", "1960", "1966", "1970", "1985", "1995", "1925", "1920", "1910"]):
      rows = re.findall(r"<tr.*?>.*?</tr>", t, re.S | re.I)
      if len(rows) >= 6:
        parsed_rows = []
        for r in rows:
          cells = [clean(c) for c in re.findall(r"<t[hd].*?>.*?</t[hd]>", r, re.S | re.I)]
          if cells:
            parsed_rows.append(cells)
        hdr = " | ".join(parsed_rows[0]) if parsed_rows else ""
        if "인구" in hdr or "연도" in hdr or "총인구" in hdr:
          yr_rows.append(parsed_rows)
  results[key] = yr_rows
  print(f"{key:18s}: {len(yr_rows)} matching tables, first rows sample:")
  for tb in yr_rows[:2]:
    for r in tb[:25]:
      if any(re.search(r"19\d\d|20\d\d", c) for c in r[:2]):
        print("  ", r[:5])

(OUT_DIR / "parsed_tables.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")

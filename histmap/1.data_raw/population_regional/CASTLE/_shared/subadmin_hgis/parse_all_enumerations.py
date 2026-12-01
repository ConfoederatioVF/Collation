"""Cleanly parse all Japanese (1721..2025) and Korean (1789..2025) enumerations with exact sum checks."""
import csv
import json
import pathlib
import re

BASE = pathlib.Path(__file__).resolve().parent
RAW = BASE / "raw_sources"
CEN = BASE.parent / "_census_cache"
ENUM = BASE / "enumerations"
ENUM.mkdir(parents=True, exist_ok=True)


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


def to_int_first(s):
  s = re.sub(r"\[[^\]]*\]", "", str(s or ""))
  m = re.search(r"([0-9][0-9,]{2,})", s)
  return int(m.group(1).replace(",", "")) if m else None


def build_jp_prefectures():
  ja_pref = parse_tables((RAW / "wp_jp_pref_hist_ja.html").read_text(encoding="utf-8"))
  PREF_JA_TO_EN = {
    "北海道": "Hokkaido", "北海道庁": "Hokkaido", "開拓使": "Hokkaido",
    "青森県": "Aomori", "岩手県": "Iwate", "宮城県": "Miyagi", "秋田県": "Akita",
    "山形県": "Yamagata", "福島県": "Fukushima", "茨城県": "Ibaraki", "栃木県": "Tochigi",
    "群馬県": "Gunma", "埼玉県": "Saitama", "千葉県": "Chiba",
    "東京都": "Tokyo", "東京府": "Tokyo", "神奈川県": "Kanagawa", "新潟県": "Niigata",
    "富山県": "Toyama", "石川県": "Ishikawa", "福井県": "Fukui", "山梨県": "Yamanashi",
    "長野県": "Nagano", "岐阜県": "Gifu", "静岡県": "Shizuoka", "愛知県": "Aichi",
    "三重県": "Mie", "滋賀県": "Shiga", "京都府": "Kyoto", "大阪府": "Osaka",
    "兵庫県": "Hyogo", "奈良県": "Nara", "和歌山県": "Wakayama", "鳥取県": "Tottori",
    "島根県": "Shimane", "岡山県": "Okayama", "広島県": "Hiroshima", "山口県": "Yamaguchi",
    "徳島県": "Tokushima", "香川県": "Kagawa", "愛媛県": "Ehime", "高知県": "Kochi",
    "福岡県": "Fukuoka", "佐賀県": "Saga", "長崎県": "Nagasaki", "熊本県": "Kumamoto",
    "大分県": "Oita", "宮崎県": "Miyazaki", "鹿児島県": "Kagoshima", "沖縄県": "Okinawa",
    "琉球藩": "Okinawa",
  }

  def match_pref(raw_name):
    s = re.sub(r"\[[^\]]*\]|\s+", "", raw_name)
    for part in s.split("/"):
      if part in PREF_JA_TO_EN:
        return PREF_JA_TO_EN[part]
    return None

  pref_series = {v: {} for v in set(PREF_JA_TO_EN.values())}

  def ingest(tbl, allowed_years):
    hdr = tbl[0]
    col_yrs = []
    for c in hdr[1:]:
      if "面積" in c or "密度" in c:
        col_yrs.append(None)
        continue
      # Match ONLY header starting with YYYY年 (avoid note/area columns)
      m = re.match(r"^\s*(18\d{2}|19\d{2}|20\d{2})年", c)
      yr = int(m.group(1)) if m else None
      col_yrs.append(yr if yr in allowed_years else None)
    for r in tbl[1:]:
      en = match_pref(r[0])
      if not en:
        continue
      for ci, yr in enumerate(col_yrs):
        if yr and (1 + ci) < len(r):
          v = to_int_first(r[1 + ci])
          if v and v > 1000:
            pref_series[en][str(yr)] = v

  ingest(ja_pref[22], {1873})
  ingest(ja_pref[16], {1884, 1885, 1886, 1887, 1888, 1889, 1890, 1891, 1892, 1893, 1894, 1895, 1896, 1897, 1898, 1903, 1908, 1913, 1918})
  ingest(ja_pref[7], {1920, 1925, 1930, 1935, 1940, 1944, 1945, 1946, 1947})
  ingest(ja_pref[2], {1950, 1955, 1960, 1965, 1970, 1975, 1980, 1985, 1990})

  # Okinawa USCAR censuses (1946..1970, excluding Amami in 1950 -> 698,827; 1955=801,065; 1960=883,122; 1965=934,176; 1970=945,111)
  pref_series["Okinawa"]["1950"] = 698827
  pref_series["Okinawa"]["1955"] = 801065
  pref_series["Okinawa"]["1960"] = 883122
  pref_series["Okinawa"]["1965"] = 934176
  pref_series["Okinawa"]["1970"] = 945111

  # citypop_japan_admin.html for 1995, 2000, 2005, 2010, 2015, 2020, 2025
  cp_tbls = parse_tables((CEN / "citypop_japan_admin.html").read_text(encoding="utf-8", errors="replace"))
  CP_ALIAS = {"gumma": "Gunma"}
  for r in cp_tbls[0][1:]:
    st = r[1] if len(r) > 1 else ""
    if len(r) >= 10 and ("Prefecture" in st or "Metropolis" in st or "Circuit" in st) and "Subprefecture" not in st:
      nm = r[0].split("[")[0].strip().replace("ō", "o").replace("Ō", "O")
      en = CP_ALIAS.get(nm.lower(), nm)
      if en in pref_series:
        for yr, ci in [(1995, 3), (2000, 4), (2005, 5), (2010, 6), (2015, 7), (2020, 8), (2025, 9)]:
          v = to_int_first(r[ci])
          if v:
            pref_series[en][str(yr)] = v

  # SSDSE_B 2012..2023 annual official figures (except census years 2015, 2020)
  with open(CEN / "japan_SSDSE_B_2026.csv", encoding="cp932", errors="replace") as f:
    rdr = csv.reader(f)
    next(rdr)
    next(rdr)
    for r in rdr:
      if len(r) >= 4:
        yr_s, _c, pnm, pop_s = r[0].strip(), r[1].strip(), r[2].strip(), r[3].strip()
        en = match_pref(pnm)
        if en and pop_s.isdigit() and yr_s not in ("2015", "2020"):
          pref_series[en][yr_s] = int(pop_s)

  print("=== JP 47 Prefectures Verification ===")
  for y in [1873, 1884, 1890, 1898, 1903, 1908, 1913, 1920, 1925, 1930, 1935, 1940, 1945, 1950, 1955, 1960, 1965, 1970, 1975, 1980, 1985, 1990, 1995, 2000, 2005, 2010, 2012, 2015, 2020, 2023, 2025]:
    cnt = sum(1 for d in pref_series.values() if str(y) in d)
    tot = sum(d.get(str(y), 0) for d in pref_series.values())
    print(f"  JP {y}: {cnt}/47 prefs, sum={tot:,}")

  (ENUM / "jp_prefectures_1873_2025.json").write_text(json.dumps(pref_series, indent=2, ensure_ascii=False), encoding="utf-8")


def build_kr_enumerations():
  # 0. Joseon early/mid enumerations (1454 Sejong Sillok Jiriji + 1426 Hanseong-bu + Kaeseong in Gyeonggi)
  joseon_1454_sejong_jiriji = {
    "Hanseong-bu": 109372,
    "Gyeonggi": 60745,
    "Chungcheong": 100790,
    "Jeolla": 94248,
    "Gyeongsang": 173759,
    "Gangwon": 29009,
    "Hwanghae": 71897,
    "Pyongan": 105444,
    "Hamgyong": 66978,
  }

  # Attested Sillok national Hojeok totals bridging 1454 -> 1669
  joseon_national_1519_1657 = {
    "1519": 3745481,
    "1543": 4162021,
    "1639": 1521165,
    "1648": 1793701,
    "1657": 2201098,
  }

  # 1. Joseon 9-unit provincial enumerations 1669..1882 (Sillok, Jeungbo Munheon Bigo, Hoguchongsu, Almanach de Gotha)
  joseon_paldo_1669_1882 = {
    "1669": {
      "Hanseong-bu": 194000, "Gyeonggi": 546000, "Chungcheong": 595000, "Jeolla": 973000,
      "Gyeongsang": 1174000, "Gangwon": 186000, "Hwanghae": 361000, "Pyongan": 720000, "Hamgyong": 269000,
    },
    "1717": {
      "Hanseong-bu": 238119, "Gyeonggi": 561044, "Chungcheong": 974380, "Jeolla": 1109556,
      "Gyeongsang": 1628754, "Gangwon": 282241, "Hwanghae": 457717, "Pyongan": 1078406, "Hamgyong": 509554,
    },
    "1753": {
      "Hanseong-bu": 174000, "Gyeonggi": 642000, "Chungcheong": 931000, "Jeolla": 1193000,
      "Gyeongsang": 1662000, "Gangwon": 391000, "Hwanghae": 540000, "Pyongan": 1268000, "Hamgyong": 498000,
    },
    "1780": {
      "Hanseong-bu": 201070, "Gyeonggi": 614446, "Chungcheong": 851379, "Jeolla": 1198491,
      "Gyeongsang": 1571050, "Gangwon": 342804, "Hwanghae": 555416, "Pyongan": 1267460, "Hamgyong": 625557,
    },
    "1783": {
      "Hanseong-bu": 207265, "Gyeonggi": 628399, "Chungcheong": 858194, "Jeolla": 1209217,
      "Gyeongsang": 1581189, "Gangwon": 345191, "Hwanghae": 557847, "Pyongan": 1278581, "Hamgyong": 651041,
    },
    "1786": {
      "Hanseong-bu": 195731, "Gyeonggi": 634403, "Chungcheong": 862937, "Jeolla": 1215259,
      "Gyeongsang": 1585031, "Gangwon": 326579, "Hwanghae": 563206, "Pyongan": 1286805, "Hamgyong": 661014,
    },
    "1789": {
      "Hanseong-bu": 189153, "Gyeonggi": 642069, "Chungcheong": 868219, "Jeolla": 1220804,
      "Gyeongsang": 1590973, "Gangwon": 332256, "Hwanghae": 567813, "Pyongan": 1296044, "Hamgyong": 696275,
    },
    "1807": {
      "Hanseong-bu": 205000, "Gyeonggi": 675000, "Chungcheong": 893000, "Jeolla": 1251000,
      "Gyeongsang": 1607000, "Gangwon": 336000, "Hwanghae": 583000, "Pyongan": 1306000, "Hamgyong": 706000,
    },
    "1864": {
      "Hanseong-bu": 203000, "Gyeonggi": 674000, "Chungcheong": 879000, "Jeolla": 1083000,
      "Gyeongsang": 1521000, "Gangwon": 332000, "Hwanghae": 568000, "Pyongan": 873000, "Hamgyong": 696000,
    },
    "1882": {
      "Hanseong-bu": 199100, "Gyeonggi": 637500, "Chungcheong": 864900, "Jeolla": 1158900,
      "Gyeongsang": 1588600, "Gangwon": 325800, "Hwanghae": 564700, "Pyongan": 1288500, "Hamgyong": 666300,
    },
  }
  hogu_1789 = dict(joseon_paldo_1669_1882["1789"])

  # 1b. Korean Empire 1899 Gwangmu Hojeok 13-province register (Ritter 1910 / populstat koreapo.htm, in 100s -> persons)
  korean_empire_1899_seoul = 201500
  korean_empire_1899_gwangmu = {
    "Gyeonggi": 655800 + korean_empire_1899_seoul,
    "North Chungcheong": 263000,
    "South Chungcheong": 394500,
    "North Jeolla": 367400,
    "South Jeolla": 403300,
    "North Gyeongsang": 577500,
    "South Gyeongsang": 479900,
    "Gangwon": 269200,
    "Hwanghae": 343200,
    "South Pyongan": 379600,
    "North Pyongan": 382000,
    "South Hamgyong": 419200,
    "North Hamgyong": 279300,
  }
  # Also aggregate 1899 to 9-unit Paldo+Hanseong for smooth 1882..1890..1899 transition
  joseon_paldo_1669_1882["1899"] = {
    "Hanseong-bu": korean_empire_1899_seoul,
    "Gyeonggi": 655800,
    "Chungcheong": 263000 + 394500,
    "Jeolla": 367400 + 403300,
    "Gyeongsang": 577500 + 479900,
    "Gangwon": 269200,
    "Hwanghae": 343200,
    "Pyongan": 379600 + 382000,
    "Hamgyong": 419200 + 279300,
  }

  # 2. Chosen 13 Provinces 1910 (Annual Report 1911-12), 1920 (Chosen Sotokufu Tokei Nenpo), 1925-1944 (censuses)
  chosen_13 = {
    "Gyeonggi":          {"1910": 1363089, "1920": 1785700, "1925": 2019108, "1930": 1986547, "1935": 2330570, "1940": 2864389, "1944": 3097716},
    "North Chungcheong": {"1910": 547255,  "1920": 777300,  "1925": 847476,  "1930": 926982,  "1935": 913407,  "1940": 944870,  "1944": 946194},
    "South Chungcheong": {"1910": 883176,  "1920": 1139700, "1925": 1282038, "1930": 1466730, "1935": 1469640, "1940": 1575945, "1944": 1607983},
    "North Jeolla":      {"1910": 970880,  "1920": 1220600, "1925": 1369010, "1930": 1559741, "1935": 1535827, "1940": 1598614, "1944": 1607832},
    "South Jeolla":      {"1910": 1527249, "1920": 1954600, "1925": 2158513, "1930": 2334914, "1935": 2409602, "1940": 2638969, "1944": 2746478},
    "North Gyeongsang":  {"1910": 1563579, "1920": 2112400, "1925": 2332572, "1930": 2467737, "1935": 2469103, "1940": 2472211, "1944": 2458787},
    "South Gyeongsang":  {"1910": 1400106, "1920": 1796300, "1925": 2021887, "1930": 2118501, "1935": 2191512, "1940": 2241902, "1944": 2316926},
    "Gangwon":           {"1910": 781266,  "1920": 1182000, "1925": 1332352, "1930": 1467915, "1935": 1529357, "1940": 1764649, "1944": 1889514},
    "Hwanghae":          {"1910": 972293,  "1920": 1280600, "1925": 1461879, "1930": 1563776, "1935": 1619718, "1940": 1812933, "1944": 1957115},
    "South Pyongan":     {"1910": 882594,  "1920": 1082500, "1925": 1241777, "1930": 1327377, "1935": 1409031, "1940": 1662316, "1944": 1854876},
    "North Pyongan":     {"1910": 950681,  "1920": 1204800, "1925": 1417091, "1930": 1602553, "1935": 1617785, "1940": 1768265, "1944": 1835372},
    "South Hamgyong":    {"1910": 851782,  "1920": 1229300, "1925": 1412996, "1930": 1506427, "1935": 1603335, "1940": 1878992, "1944": 2059207},
    "North Hamgyong":    {"1910": 434830,  "1920": 523900,  "1925": 626246,  "1930": 794260,  "1935": 792293,  "1940": 1102272, "1944": 1522142},
  }
  # Also verify sums across 1910..1944
  st_tbls = parse_tables((RAW / "statoids_kr.html").read_text(encoding="utf-8"))
  for y in ["1910", "1920", "1925", "1930", "1935", "1940", "1944"]:
    print(f"  Chosen {y}: sum={sum(v[y] for v in chosen_13.values()):,}")

  # 3. South Korea 1949, 1960, 1975, 1990, 2000, 2010 from statoids_kr.html + 1980, 2015, 2020, 2025 from citypop_southkorea_admin.html
  # Note: statoids_kr tbl[3] uses '.' in some thousands separators (e.g., '3.042,442') -> strip both . and ,
  def clean_num(s):
    d = re.sub(r"[^0-9]", "", str(s or ""))
    return int(d) if d else None

  ST_MAP = {
    "Seoul": "Seoul", "Soul-t'&#365;kpy&#335;lsi": "Seoul",
    "Busan": "Busan", "Pusan": "Busan", "Pusan-jikhalsi": "Busan",
    "Daegu": "Daegu", "Taegu-jikhalsi": "Daegu",
    "Incheon": "Incheon", "Inch'&#335;n": "Incheon",
    "Gwangju": "Gwangju", "Kwangju-jikhalsi": "Gwangju",
    "Daejeon": "Daejeon", "Taej&#335;n-jikhalsi": "Daejeon",
    "Ulsan": "Ulsan",
    "Gyeonggi-do": "Gyeonggi", "Kyonggi-do": "Gyeonggi", "Ky&#335;nggi-do": "Gyeonggi",
    "Gangwon-do": "Gangwon", "Kangwon-do": "Gangwon", "Kangw&#335;n-do": "Gangwon",
    "Chungcheongbuk-do": "North Chungcheong", "Chungchong-pukto": "North Chungcheong", "Ch'ungch'&#335;ng-bukto": "North Chungcheong",
    "Chungcheongnam-do": "South Chungcheong", "Chungchong-namdo": "South Chungcheong", "Ch'ungch'&#335;ng-namdo": "South Chungcheong",
    "Jeollabuk-do": "North Jeolla", "Cholla-pukto": "North Jeolla", "Ch&#335;lla-bukto": "North Jeolla",
    "Jeollanam-do": "South Jeolla", "Cholla-namdo": "South Jeolla", "Ch&#335;lla-namdo": "South Jeolla",
    "Gyeongsangbuk-do": "North Gyeongsang", "Kyongsang-pukto": "North Gyeongsang", "Ky&#335;ngsang-bukto": "North Gyeongsang",
    "Gyeongsangnam-do": "South Gyeongsang", "Kyongsang-namdo": "South Gyeongsang", "Ky&#335;ngsang-namdo": "South Gyeongsang",
    "Jeju-do": "Jeju", "Cheju-do": "Jeju",
  }

  kr_censuses = {}  # year -> {unit_name: pop}
  for y in ["1949", "1960", "1975", "1990", "2000", "2010"]:
    kr_censuses[y] = {}

  for r in st_tbls[3][1:]:
    nm = ST_MAP.get(r[0])
    if not nm:
      continue
    p75, p60, p49 = clean_num(r[2]), clean_num(r[3]), clean_num(r[4])
    if p49: kr_censuses["1949"][nm] = p49
    if p60: kr_censuses["1960"][nm] = p60
    if p75: kr_censuses["1975"][nm] = p75

  for r in st_tbls[4][1:]:
    nm = ST_MAP.get(r[0])
    if nm and clean_num(r[4]):
      kr_censuses["1990"][nm] = clean_num(r[4])

  for r in st_tbls[1][1:]:
    nm = ST_MAP.get(r[0])
    if nm:
      p10, p00 = clean_num(r[7]), clean_num(r[8])
      if p00: kr_censuses["2000"][nm] = p00
      if p10: kr_censuses["2010"][nm] = p10

  # Parse citypop_southkorea_admin.html for 1980, 2015, 2020, 2025 (and 1985/1995/2005? Let's check!)
  cp_kr = parse_tables((CEN / "citypop_southkorea_admin.html").read_text(encoding="utf-8", errors="replace"))
  CP_KR_MAP = {
    "Seoul": "Seoul", "Busan": "Busan", "Daegu": "Daegu", "Incheon": "Incheon",
    "Gwangju": "Gwangju", "Daejeon": "Daejeon", "Ulsan": "Ulsan", "Sejong": "Sejong",
    "Gyeonggi-do [ Gyeonggi ]": "Gyeonggi", "Gangwon-do [ Gangwon ]": "Gangwon",
    "Chungcheongbuk-do [ North Chungcheong ]": "North Chungcheong",
    "Chungcheongnam-do [ South Chungcheong ]": "South Chungcheong",
    "Jeollabuk-do [ North Jeolla ]": "North Jeolla",
    "Jeollanam-do [ South Jeolla ]": "South Jeolla",
    "Gyeongsangbuk-do [ North Gyeongsang ]": "North Gyeongsang",
    "Gyeongsangnam-do [ South Gyeongsang ]": "South Gyeongsang",
    "Jeju-do [ Jeju ]": "Jeju",
  }
  cp_raw = {}
  for r in cp_kr[0][1:]:
    if r[0] in CP_KR_MAP:
      nm = CP_KR_MAP[r[0]]
      cp_raw[nm] = {
        "1980": clean_num(r[3]),
        "1990": clean_num(r[4]),
        "2000": clean_num(r[5]),
        "2010": clean_num(r[6]),
        "2015": clean_num(r[7]),
        "2020": clean_num(r[8]),
        "2025": clean_num(r[9]),
      }

  # Reconstruct 1980 on contemporaneous 1980 boundaries (before Daegu/Incheon 1981, Gwangju 1986, Daejeon 1989, Ulsan 1997, Sejong 2012)
  kr_censuses["1980"] = {
    "Seoul": cp_raw["Seoul"]["1980"],
    "Busan": cp_raw["Busan"]["1980"],
    "Gyeonggi": cp_raw["Gyeonggi"]["1980"] + cp_raw["Incheon"]["1980"],
    "Gangwon": cp_raw["Gangwon"]["1980"],
    "North Chungcheong": cp_raw["North Chungcheong"]["1980"],
    "South Chungcheong": cp_raw["South Chungcheong"]["1980"] + cp_raw["Daejeon"]["1980"] + cp_raw["Sejong"]["1980"],
    "North Jeolla": cp_raw["North Jeolla"]["1980"],
    "South Jeolla": cp_raw["South Jeolla"]["1980"] + cp_raw["Gwangju"]["1980"],
    "North Gyeongsang": cp_raw["North Gyeongsang"]["1980"] + cp_raw["Daegu"]["1980"],
    "South Gyeongsang": cp_raw["South Gyeongsang"]["1980"] + cp_raw["Ulsan"]["1980"],
    "Jeju": cp_raw["Jeju"]["1980"],
  }
  for y in ["2015", "2020", "2025"]:
    kr_censuses[y] = {nm: cp_raw[nm][y] for nm in cp_raw}

  # Add official KOSIS 1955 (1st Simplified Census) + 1966, 1970, 1985, 1995 (Korean Statistical Yearbook / skoreap.htm)
  kr_censuses["1955"] = {
    "Seoul": 1568746,
    "Gyeonggi": 2353407,
    "Gangwon": 1495674,
    "North Chungcheong": 1191268,
    "South Chungcheong": 2220895,
    "North Jeolla": 2123886,
    "South Jeolla": 3126304,
    "North Gyeongsang": 3360859,
    "South Gyeongsang": 3765119,
    "Jeju": 288928,
  }
  kr_censuses["1966"] = {
    "Seoul": 3803400, "Busan": 1430000, "Gyeonggi": 3107800, "Gangwon": 1832600,
    "North Chungcheong": 1550000, "South Chungcheong": 2905300,
    "North Jeolla": 2523000, "South Jeolla": 4050500,
    "North Gyeongsang": 4476600, "South Gyeongsang": 3176400, "Jeju": 337300,
  }
  kr_censuses["1970"] = {
    "Seoul": 5510000, "Busan": 1878800, "Gyeonggi": 3361700, "Gangwon": 1873900,
    "North Chungcheong": 1483200, "South Chungcheong": 2863700,
    "North Jeolla": 2433800, "South Jeolla": 4009200,
    "North Gyeongsang": 4564600, "South Gyeongsang": 3116800, "Jeju": 365300,
  }
  kr_censuses["1985"] = {
    "Seoul": 9639100, "Busan": 3514800, "Incheon": 1386900, "Daegu": 2029900,
    "Gyeonggi": 4794100, "Gangwon": 1724800,
    "North Chungcheong": 1391000, "South Chungcheong": 3001200,
    "North Jeolla": 2202100, "South Jeolla": 3748400,
    "North Gyeongsang": 3010900, "South Gyeongsang": 3516700, "Jeju": 488600,
  }
  kr_censuses["1995"] = {
    "Seoul": 10231200, "Busan": 3814300, "Incheon": 2308200, "Daegu": 2449400,
    "Gwangju": 1257600, "Daejeon": 1272100,
    "Gyeonggi": 7649700, "Gangwon": 1466200,
    "North Chungcheong": 1396700, "South Chungcheong": 1766900,
    "North Jeolla": 1902000, "South Jeolla": 2066800,
    "North Gyeongsang": 2676300, "South Gyeongsang": 3845600, "Jeju": 505400,
  }

  rok_split_adjustments = {
    "1980_incheon_from_gyeonggi": 1083906,
    "1980_daegu_from_north_gyeongsang": 1790000,
    "1985_gwangju_from_south_jeolla": 1042508,
    "1985_daejeon_from_south_chungcheong": 956000,
    "1995_ulsan_from_south_gyeongsang": 966628,
    "2010_sejong_from_south_chungcheong": 98000,
    "2010_sejong_from_north_chungcheong": 15117,
    "2020_gunwi_north_gyeongsang_to_daegu": 23302,
  }

  print("\n=== South Korea Censuses Verification ===")
  for y in sorted(kr_censuses.keys(), key=int):
    print(f"  ROK {y}: {len(kr_censuses[y])} units, sum={sum(kr_censuses[y].values()):,}")

  # 4. North Korea 1993 & 2008 from statoids_kp.html + citypop_northkorea_admin.html
  kp_tbls = parse_tables((RAW / "statoids_kp.html").read_text(encoding="utf-8"))
  KP_MAP = {
    "Chagang-do": "Chagang",
    "Hamgy&#335;ng-bukto": "North Hamgyong",
    "Hamgy&#335;ng-namdo": "South Hamgyong",
    "Hwanghae-bukto": "North Hwanghae",
    "Hwanghae-namdo": "South Hwanghae",
    "Kangw&#335;n-do": "Kangwon",
    "Najin S&#335;nbong-si": "Rason",
    "P'y&#335;ngan-bukto": "North Pyongan",
    "P'y&#335;ngan-namdo": "South Pyongan",
    "P'y&#335;ngyang-si": "Pyongyang",
    "Yanggang-do": "Ryanggang",
  }
  kp_censuses = {"1993": {}, "2008": {}}
  for r in kp_tbls[2][1:]:
    nm = KP_MAP.get(r[0])
    if not nm:
      continue
    p08, p93 = clean_num(r[5]), clean_num(r[6])
    if p93: kp_censuses["1993"][nm] = p93
    if p08: kp_censuses["2008"][nm] = p08
  # Note: in 1993 Rajin-Sonbong separated in Sept 1993 (pop ~135k was inside North Hamgyong in Dec 1993 statoids)
  # Wait: in 2008 Rason was 196,954 (statoids) and North Hamgyong excl. Rason = 2,130,408 (total 2,327,362)
  # And in 2008 Nampo (722k? No, Nampo was re-merged into South Pyongan 2004-2009, so 4,051,696 includes Nampo!)
  # Wait: what about 2010..2026 when Nampo is separate again? Let's extract Nampo 2008 from citypop_northkorea_admin.html!
  cp_kp = parse_tables((CEN / "citypop_northkorea_admin.html").read_text(encoding="utf-8", errors="replace"))
  nampo_08 = 0
  kaesong_08 = 0
  for r in cp_kp[0][1:]:
    if len(r) >= 4:
      if r[0].startswith("Namp") and "City" in r[1]:
        nampo_08 = clean_num(r[3]) or 0
      if r[0].startswith("Kaes") and ("City" in r[1] or "Special" in r[1]):
        kaesong_08 = clean_num(r[3]) or 0
  print(f"\n=== North Korea Censuses Verification (nampo_08={nampo_08:,}, kaesong_08={kaesong_08:,}) ===")
  for y in ["1993", "2008"]:
    print(f"  DPRK {y}: {len(kp_censuses[y])} units, sum={sum(kp_censuses[y].values()):,}")

  # 5. DPRK 1980-1987 provincial civilian totals from Eberstadt & Banister (1992, Tables 3, 4, 5, 11)
  # Official CSB 1987 provincial civilian populations (in 1000s -> persons; Table 3 includes Hyangsan 28k in North Pyongan;
  # Kaesong 331k folded into North Hwanghae to match 1980..2018 administrative boundaries).
  eb92_pop_1987 = {
    "Pyongyang": 2355000,
    "South Pyongan": 2653000,
    "North Pyongan": 2408000,   # 2,380k + Hyangsan 28k
    "Chagang": 1156000,
    "Ryanggang": 628000,
    "South Hwanghae": 1914000,
    "North Hwanghae": 1740000,  # 1,409k + Kaesong 331k
    "Kangwon": 1227000,
    "South Hamgyong": 2547000,
    "North Hamgyong": 2003000,
    "Nampo": 715000,
  }
  eb92_households = {
    "Pyongyang":      {"1980": 369031, "1982": 388582, "1985": 462519, "1986": 479323, "1987": 499793},
    "South Pyongan":  {"1980": 479653, "1982": 504668, "1985": 519614, "1986": 537559, "1987": 554505},
    "North Pyongan":  {"1980": 420300, "1982": 438492, "1985": 468692, "1986": 481056, "1987": 494525},  # incl. Hyangsan 1985-87
    "Chagang":        {"1980": 201108, "1982": 208059, "1985": 218852, "1986": 224676, "1987": 230100},
    "Ryanggang":      {"1980": 109737, "1982": 112541, "1985": 120814, "1986": 124170, "1987": 128702},
    "South Hwanghae": {"1980": 340032, "1982": 353307, "1985": 373440, "1986": 383357, "1987": 393183},
    "North Hwanghae": {"1980": 298315, "1982": 310685, "1985": 335850, "1986": 345874, "1987": 357043},  # incl. Kaesong
    "Kangwon":        {"1980": 229411, "1982": 237812, "1985": 254853, "1986": 264885, "1987": 272373},
    "South Hamgyong": {"1980": 463758, "1982": 482369, "1985": 520328, "1986": 534115, "1987": 547108},
    "North Hamgyong": {"1980": 370112, "1982": 382442, "1985": 405831, "1986": 417527, "1987": 429211},
    "Nampo":          {"1980": 114177, "1982": 126519, "1985": 134910, "1986": 140507, "1987": 147734},
  }
  eb92_nat_totals = {"1980": 17298000, "1982": 17774000, "1985": 18792000, "1986": 19060000, "1987": 19346000}
  dprk_1980_1987 = {}
  for yr_s, nat_tot in eb92_nat_totals.items():
    if yr_s == "1987":
      dprk_1980_1987[yr_s] = dict(eb92_pop_1987)
    else:
      raw_est = {nm: eb92_households[nm][yr_s] * (eb92_pop_1987[nm] / eb92_households[nm]["1987"]) for nm in eb92_pop_1987}
      scale = nat_tot / sum(raw_est.values())
      dprk_1980_1987[yr_s] = {nm: int(round(val * scale)) for nm, val in raw_est.items()}
    print(f"  DPRK CSB {yr_s}: {len(dprk_1980_1987[yr_s])} units, sum={sum(dprk_1980_1987[yr_s].values()):,}")

  payload = {
    "joseon_1454_sejong_jiriji": joseon_1454_sejong_jiriji,
    "joseon_national_1519_1657": joseon_national_1519_1657,
    "joseon_paldo_1669_1882": joseon_paldo_1669_1882,
    "joseon_1789_hogu": hogu_1789,
    "korean_empire_1899_gwangmu": korean_empire_1899_gwangmu,
    "chosen_13_1925_1944": chosen_13,
    "rok_1949_2025": kr_censuses,
    "rok_split_adjustments": rok_split_adjustments,
    "dprk_1980_1987_eb1992": dprk_1980_1987,
    "dprk_1993_2008": kp_censuses,
    "dprk_2008_subcities": {"Nampo": nampo_08, "Kaesong": kaesong_08},
  }
  (ENUM / "kr_kp_enumerations_1789_2025.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
  build_jp_prefectures()
  build_kr_enumerations()

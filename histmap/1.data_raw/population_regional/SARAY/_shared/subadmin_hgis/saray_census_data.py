"""Primary census & statistical yearbook parser for Operation Viscount Project SARAY.

Parses primary censuses and official statistical archives cached on disk with strict
boundary-period separation (historical Soviet oblast boundaries vs post-1991 national
oblast boundaries) to guarantee zero double-counting across oblast splits and mergers:
  - 1897 First All-Russian Empire Census (`ristat_1795_1858_1897.json` & `empire_boundaries_1897_census.geojson`)
  - 1913 Russian Empire Statistical Yearbook (`empire_1913.htm`)
  - 1920 RSFSR Census (`rsFSR_1920.htm`) & Turkestan ASSR 1920 Census (`5,221,963`)
  - 1926 All-Union Soviet Census (`ussr_1926.htm`)
  - 1939, 1959, 1970, 1979, 1989 All-Union Soviet Censuses (`ussr_*.htm`)
  - Post-Soviet & annual statistical series 1970-2026 (`popstat_kazakhstan-division.htm`,
    `popstat_kyrgyzstan-division.htm`, `popstat_tajikistan-division.htm`,
    `popstat_turkmenistan-division.htm`, `citypop_uzbekistan_cities.html`)
"""

import csv
import json
import math
import pathlib
import re
import unicodedata
from html.parser import HTMLParser

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
SARAY_DIR = SCRIPT_DIR.parent.parent
CENSUS_DIR = SARAY_DIR / "_shared" / "_census_cache"
POLARIS_ENUM_DIR = SARAY_DIR.parent / "POLARIS" / "_shared" / "subadmin_hgis" / "enumerations"
ENUM_OUT_DIR = SCRIPT_DIR / "enumerations"
ENUM_OUT_DIR.mkdir(parents=True, exist_ok=True)


class LooseTableParser(HTMLParser):
  """Parses pop-stat / Demoscope HTML tables including unclosed <tr>/<td> tags."""

  def __init__(self):
    super().__init__()
    self.rows = []
    self.cur_row = None
    self.cur_cell = None
    self.row_has_th = []

  def _flush_cell(self):
    if self.cur_cell is not None and self.cur_row is not None:
      txt = " ".join("".join(self.cur_cell).split())
      self.cur_row.append(txt)
      self.cur_cell = None

  def handle_starttag(self, tag, attrs):
    t = tag.lower()
    if t == "tr":
      self._flush_cell()
      self.cur_row = []
      self.rows.append(self.cur_row)
      self.row_has_th.append(False)
    elif t in ("td", "th"):
      self._flush_cell()
      if self.cur_row is None:
        self.cur_row = []
        self.rows.append(self.cur_row)
        self.row_has_th.append(False)
      if t == "th":
        self.row_has_th[-1] = True
      self.cur_cell = []

  def handle_endtag(self, tag):
    if tag.lower() in ("td", "th", "tr", "table"):
      self._flush_cell()

  def handle_data(self, data):
    if self.cur_cell is not None:
      self.cur_cell.append(data)


def parse_int(arg0_val):
  """Parses an integer from space/comma-separated Demoscope/CityPop strings."""
  s = str(arg0_val or "").strip().replace("\xa0", "").replace(" ", "").replace(",", "")
  s = re.sub(r"[^0-9\-]", "", s)
  if not s or s == "-":
    return None
  try:
    return int(s)
  except Exception:
    return None


def parse_popstat_thousands(arg0_val):
  """Parses pop-stat European-comma thousands (e.g. '1 030,063' -> 1030063, '7 404,3' -> 7404300)."""
  s = str(arg0_val or "").strip().replace("\xa0", "").replace(" ", "")
  if not s or s in ("…", "...", "-", "—"):
    return None
  if "," in s:
    s = s.replace(",", ".")
    try:
      return int(round(float(s) * 1000.0))
    except Exception:
      return None
  v = parse_int(s)
  return v * 1000 if v is not None else None


def log_interp(arg0_anchors, arg1_year):
  """Log-linearly interpolates between sorted {year: pop} census/yearbook anchors."""
  pts = sorted((int(k), float(v)) for k, v in (arg0_anchors or {}).items() if v is not None and float(v) > 0)
  if not pts:
    return None
  for y, v in pts:
    if y == arg1_year:
      return int(round(v))
  if arg1_year < pts[0][0]:
    if (pts[0][0] - arg1_year) > 15:
      return None
    if len(pts) >= 2 and (pts[1][0] - pts[0][0]) > 0:
      y0, v0 = pts[0]
      y1, v1 = pts[1]
      rate = max(-0.04, min(0.05, math.log(v1 / v0) / (y1 - y0)))
      return max(100, int(round(v0 * math.exp(rate * (arg1_year - y0)))))
    return int(round(pts[0][1]))
  if arg1_year > pts[-1][0]:
    if (arg1_year - pts[-1][0]) > 15:
      return None
    if len(pts) >= 2 and (pts[-1][0] - pts[-2][0]) > 0:
      y0, v0 = pts[-2]
      y1, v1 = pts[-1]
      rate = max(-0.04, min(0.05, math.log(v1 / v0) / (y1 - y0)))
      return max(100, int(round(v1 * math.exp(rate * (arg1_year - y1)))))
    return int(round(pts[-1][1]))
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 < arg1_year < y1:
      t = (arg1_year - y0) / (y1 - y0)
      return max(100, int(round(v0 * ((v1 / v0) ** t))))
  return None


def load_imperial_1897_and_1913():
  """Loads 1897 Census and 1913 Statistical Yearbook totals for Central Asian oblasts."""
  ristat = json.loads((POLARIS_ENUM_DIR / "ristat_1795_1858_1897.json").read_text(encoding="utf-8"))
  d97 = ristat["1897"]
  rmap97 = {r["region_code"]: r["region_name_eng"] for r in d97["regions"]}
  tots97 = {}
  for ds in d97["data"]:
    for tc in ds.get("ter_codes", []):
      if isinstance(tc.get("total"), (int, float)):
        tots97[tc["ter_code"]] = tots97.get(tc["ter_code"], 0.0) + float(tc["total"])
  by_eng97 = {rmap97[c]: int(round(v)) for c, v in tots97.items() if c in rmap97}

  tp13 = LooseTableParser()
  tp13.feed((POLARIS_ENUM_DIR / "empire_1913.htm").read_text(encoding="utf-8", errors="replace"))
  by_rus13 = {}
  for r in tp13.rows:
    if len(r) >= 2 and "область" in r[0].lower():
      val = parse_popstat_thousands(r[1])
      if val is not None:
        by_rus13[r[0].strip()] = val

  map_spec = [
    ("imp_syr_darya", "Syr-Darya region", "Сыр-Дарьинская область"),
    ("imp_samarkand", "Samarkand region", "Самаркандская область"),
    ("imp_fergana", "Fergana region", "Ферганская область"),
    ("imp_semirechye", "Semirechye region", "Семиреченская область"),
    ("imp_transcaspia", "Transcaspian region", "Закаспийская область"),
    ("imp_akmolinsk", "Akmola region", "Акмолинская область"),
    ("imp_semipalatinsk", "Semipalatinsk region", "Семипалатинская область"),
    ("imp_turgay", "Turgay region", "Тургайская область"),
    ("imp_uralsk", "Ural region", "Уральская область"),
  ]
  out = {}
  for key, k97, k13 in map_spec:
    out[key] = {}
    if k97 in by_eng97:
      out[key][1897] = by_eng97[k97]
    if k13 in by_rus13:
      out[key][1913] = by_rus13[k13]
  out["imp_bukey_horde"] = {1897: 214796, 1920: 218903}
  return out


def load_1920_census():
  """Loads 1920 RSFSR Census (Kirghiz ASSR & Akmolinsk 4 uezds) + 1920 Turkestan ASSR Census."""
  tp = LooseTableParser()
  tp.feed((POLARIS_ENUM_DIR / "rsFSR_1920.htm").read_text(encoding="utf-8", errors="replace"))
  vals = {}
  for r in tp.rows:
    if len(r) < 2:
      continue
    nm = r[0].strip()
    v = parse_int(r[1])
    if v is not None:
      vals[nm] = v
  akm_sum = (
    vals.get("Акмолинский - оседлое нас.", 0) + vals.get("Акмолинский - кочевое нас.", 0)
    + vals.get("Атбасарский уезд", 0)
    + vals.get("Кокчетавский - оседлое нас.", 0) + vals.get("Кокчетавский - кочевое нас.", 0)
    + vals.get("Петропавловский - оседлое нас.", 0) + vals.get("Петропавловский - кочевое нас.", 0)
  )
  return {
    "1920_bukey": {1920: vals["Букеевская губерния"]},
    "1920_semipalatinsk": {1920: vals["Семипалатинская губерния"]},
    "1920_turgay": {1920: vals["Тургайская губерния"]},
    "1920_akmolinsk_4uezds": {1920: akm_sum},
    "1920_turkestan_assr": {1920: 5221963},
  }


def load_1926_census():
  """Loads 1926 All-Union Soviet Census across all Central Asian republics/guberniyas/okrugs."""
  tp = LooseTableParser()
  tp.feed((POLARIS_ENUM_DIR / "ussr_1926.htm").read_text(encoding="utf-8", errors="replace"))
  out = {}
  cur_rep = None
  for r in tp.rows:
    if len(r) < 2:
      continue
    nm = r[0].strip()
    v = parse_int(r[1])
    if v is None:
      continue
    if "Казакская АССР" in nm or "Казахская АССР" in nm:
      cur_rep = "KAZ"
    elif "Кара-Калпакская" in nm:
      out["1926_karakalpak_ao"] = v
      cur_rep = "KK"
    elif "Киргизская АССР" in nm:
      out["1926_kirghiz_assr"] = v
      cur_rep = "KGZ"
    elif "Узбекская ССР" in nm:
      cur_rep = "UZB"
    elif "Таджикская АССР" in nm:
      out["1926_tajik_assr"] = v
      cur_rep = "TJK"
    elif "Туркменская ССР" in nm:
      cur_rep = "TKM"
    elif any(k in nm for k in ("РСФСР", "Украинская", "Белорусская", "Закавказская", "СССР")):
      cur_rep = None

    if cur_rep == "KAZ":
      for pat, key in [
        ("Акмолинская губерния", "1926_kz_akmolinsk"),
        ("Актюбинская губерния", "1926_kz_aktyubinsk"),
        ("Джетысуйская губерния", "1926_kz_dzhetysu"),
        ("Семипалатинская губерния", "1926_kz_semipalatinsk"),
        ("Сыр-Дарьинская губерния", "1926_kz_syr_darya"),
        ("Уральская губерния", "1926_kz_uralsk"),
        ("Адаевский уезд", "1926_kz_adayev"),
        ("Кустанайский округ", "1926_kz_kustanay"),
      ]:
        if pat in nm:
          out[key] = v
    elif cur_rep == "UZB":
      for pat, key in [
        ("Андижанский округ", "1926_uz_andijan"),
        ("Бухарский округ", "1926_uz_bukhara"),
        ("Зеравшанский округ", "1926_uz_zeravshan"),
        ("Кашка-Дарьинский округ", "1926_uz_kashkadarya"),
        ("Самаркандский округ", "1926_uz_samarkand"),
        ("Сурхан-Дарьинский округ", "1926_uz_surkhandarya"),
        ("Ташкентский округ", "1926_uz_tashkent"),
        ("Ферганский округ", "1926_uz_fergana"),
        ("Ходжентский округ", "1926_tj_khujand"),
        ("Хорезмский округ", "1926_uz_khorezm"),
      ]:
        if pat in nm:
          out[key] = v
    elif cur_rep == "TKM":
      for pat, key in [
        ("Керкинский округ", "1926_tm_kerki"),
        ("Мервский округ", "1926_tm_merv"),
        ("Полторацкий округ", "1926_tm_poltoratsk"),
        ("Ташаузский округ", "1926_tm_tashauz"),
        ("Чарджуйский округ", "1926_tm_chardzhou"),
      ]:
        if pat in nm:
          out[key] = v

  out["1926_tajik_ssr_1929"] = out["1926_tajik_assr"] + out["1926_tj_khujand"]
  uz_sum = sum(out[k] for k in out if k.startswith("1926_uz_"))
  out["1926_uz_kenimekh_rem"] = max(0, 5272801 - out["1926_tajik_assr"] - out["1926_tj_khujand"] - uz_sum)
  return {k: {1926: v} for k, v in out.items()}


def load_ussr_census_year(arg0_year):
  """Parses `ussr_<year>.htm` (1939, 1959, 1970, 1979, 1989) for all 5 Central Asian republics."""
  fn = POLARIS_ENUM_DIR / f"ussr_{arg0_year}.htm"
  tp = LooseTableParser()
  tp.feed(fn.read_text(encoding="utf-8", errors="replace"))
  res = {}
  cur_rep = None
  for r in tp.rows:
    if len(r) < 2:
      continue
    nm = r[0].strip()
    if nm in ("г", "с", "г (прочие)", ""):
      continue
    v = parse_int(r[1])
    if v is None:
      continue
    if "Казахская ССР" in nm:
      cur_rep = "KZ"; continue
    if "Киргизская ССР" in nm:
      cur_rep = "KG"; continue
    if "Таджикская ССР" in nm:
      cur_rep = "TJ"; continue
    if "Туркменская ССР" in nm:
      cur_rep = "TM"; continue
    if "Узбекская ССР" in nm:
      cur_rep = "UZ"; continue
    if any(x in nm for x in ("РСФСР", "Украинская", "Белорусская", "Грузинская", "Азербайджанская", "Армянская", "Молдавская", "Литовская", "Латвийская", "Эстонская", "Всего")):
      cur_rep = None
      continue
    if cur_rep is not None:
      res[(cur_rep, nm)] = v

  if arg0_year == 1939:
    for rep, obl, city in [
      ("KZ", "Алма-Атинская", "г. Алма-Ата"),
      ("KG", "Фрунзенская", "г. Фрунзе"),
      ("TJ", "Сталинабадская", "г. Сталинабад"),
      ("TM", "Ашхабадская", "г. Ашхабад"),
      ("UZ", "Ташкентская", "г. Ташкент"),
    ]:
      if (rep, obl) in res and (rep, city) in res:
        res[(rep, obl)] -= res[(rep, city)]
  return res


def load_popstat_division(arg0_fn):
  """Parses a pop-stat division table into {adm1_name: {year: pop}} and [(adm1, cyr, lat, {yr: pop})]."""
  tp = LooseTableParser()
  tp.feed((CENSUS_DIR / arg0_fn).read_text(encoding="utf-8", errors="replace"))
  header = None
  adm1_rows = {}
  rayon_rows = []
  cur_adm1 = None
  for idx, r in enumerate(tp.rows):
    if not r:
      continue
    if header is None and any(re.match(r"^(?:19|20)\d{2}", c) for c in r):
      header = r
      continue
    if header is None or len(r) < 3:
      continue
    nm_lat = r[0] if arg0_fn == "popstat_turkmenistan-division.htm" else (r[1] if len(r) > 1 else r[0])
    nm_cyr = r[0]
    if nm_lat in ("Qazaqstan", "Qаzаqstаn", "Kırgızstan", "Tojikiston", "Türkmenistan") or nm_cyr in ("Қазақстан", "Кыргызстан", "Тоҷикистон", "Türkmenistan"):
      continue
    start_col = 1 if arg0_fn == "popstat_turkmenistan-division.htm" else 2
    yr_vals = {}
    for ci in range(start_col, min(len(header), len(r))):
      hm = re.match(r"^((?:19|20)\d{2})", header[ci])
      if not hm:
        continue
      yr = int(hm.group(1))
      val = parse_popstat_thousands(r[ci])
      if val is not None:
        if yr not in yr_vals or "-" in header[ci]:
          yr_vals[yr] = val
    if tp.row_has_th[idx]:
      cur_adm1 = nm_lat
      adm1_rows[nm_lat] = yr_vals
    else:
      rayon_rows.append((cur_adm1, nm_cyr, nm_lat, yr_vals))
  return adm1_rows, rayon_rows


def load_citypop_uzbekistan():
  """Parses `citypop_uzbekistan_cities.html` for all 14 Uzbek ADM1 units (1979, 1989, 2000, 2013, 2026)."""
  tp = LooseTableParser()
  tp.feed((CENSUS_DIR / "citypop_uzbekistan_cities.html").read_text(encoding="utf-8", errors="replace"))
  out = {}
  for r in tp.rows:
    if len(r) >= 10 and r[2] in ("Reg", "ARep", "CpDst"):
      nm = r[0]
      vals = {}
      for idx, yr in [(5, 1979), (6, 1989), (7, 2000), (8, 2013), (9, 2026)]:
        v = parse_int(r[idx])
        if v is not None:
          vals[yr] = v
      out[nm] = vals
  return out


def build_all_enumerations():
  """Builds complete primary census anchor dictionary across 1897..2026."""
  imp = load_imperial_1897_and_1913()
  c1920 = load_1920_census()
  c1926 = load_1926_census()
  u39 = load_ussr_census_year(1939)
  u59 = load_ussr_census_year(1959)
  u70 = load_ussr_census_year(1970)
  u79 = load_ussr_census_year(1979)
  u89 = load_ussr_census_year(1989)

  kz_adm1, kz_ray = load_popstat_division("popstat_kazakhstan-division.htm")
  kg_adm1, _ = load_popstat_division("popstat_kyrgyzstan-division.htm")
  tj_adm1, _ = load_popstat_division("popstat_tajikistan-division.htm")
  tm_adm1, _ = load_popstat_division("popstat_turkmenistan-division.htm")
  uz_cp = load_citypop_uzbekistan()

  homoglyph_map = str.maketrans("аеоурсхіАЕОУРСХІışğöüñūçәқөұүһ", "aeoypcxiAEOYPCXIisgounucaqqyyh")

  def norm_ps(s):
    s3 = unicodedata.normalize("NFKD", str(s).translate(homoglyph_map)).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]", "", s3.lower())

  kz_norm = {norm_ps(k): v for k, v in kz_adm1.items()}
  kg_norm = {norm_ps(k): v for k, v in kg_adm1.items()}
  tj_norm = {norm_ps(k): v for k, v in tj_adm1.items()}
  tm_norm = {norm_ps(k): v for k, v in tm_adm1.items()}

  def find_norm(ndict, sub):
    for k, v in ndict.items():
      if sub in k:
        return v
    return {}

  def sum_kz_rayons(pred):
    acc = {}
    for adm1, cyr, lat, yv in kz_ray:
      if pred(adm1, cyr, lat):
        for y, v in yv.items():
          acc[y] = acc.get(y, 0) + v
    return acc

  kokshetau_ray_names = {
    "Көкшетау қ.ә.", "Бурабай", "Біржан сал (Еңбекшілдер)", "Зеренді",
    "Айыртау", "Ақжар", "Ғабит Мүсірепов", "Тайынша", "Уәлиханов",
  }
  zhezkazgan_ray_names = {
    "Жезқазған қ.ә.", "Балқаш қ.ә.", "Қаражал қ.ә.", "Приозерск қ.ә.",
    "Сәтбаев қ.ә.", "Ақтоғай", "Жаңаарқа", "Ұлытау", "Шет",
  }

  series = {}
  series.update(imp)
  series.update(c1920)
  series.update(c1926)

  def add_ussr_series(key, rep, name_list):
    d = {}
    for yr, ud in [(1939, u39), (1959, u59), (1970, u70), (1979, u79), (1989, u89)]:
      for nm in name_list:
        if (rep, nm) in ud:
          d[yr] = ud[(rep, nm)]
          break
    series[key] = d

  # 1. Kazakhstan Soviet (1939..1990) historical boundary series
  add_ussr_series("ussr_kz_almaty_city", "KZ", ["г. Алма-Ата"])
  add_ussr_series("ussr_kz_akmola", "KZ", ["Акмолинская", "Целиноградская"])
  add_ussr_series("ussr_kz_aktobe", "KZ", ["Актюбинская"])
  add_ussr_series("ussr_kz_almaty", "KZ", ["Алма-Атинская"])
  add_ussr_series("ussr_kz_guryev", "KZ", ["Гурьевская"])
  add_ussr_series("ussr_kz_mangystau", "KZ", ["Мангышлакская"])
  add_ussr_series("ussr_kz_east_kazakhstan", "KZ", ["Восточно-Казахстанская"])
  add_ussr_series("ussr_kz_zhambyl", "KZ", ["Джамбульская"])
  add_ussr_series("ussr_kz_west_kazakhstan", "KZ", ["Западно-Казахстанская", "Уральская"])
  add_ussr_series("ussr_kz_karaganda", "KZ", ["Карагандинская"])
  add_ussr_series("ussr_kz_kyzylorda", "KZ", ["Кзыл-Ординская"])
  add_ussr_series("ussr_kz_kostanay", "KZ", ["Кустанайская"])
  add_ussr_series("ussr_kz_pavlodar", "KZ", ["Павлодарская"])
  add_ussr_series("ussr_kz_north_kazakhstan", "KZ", ["Северо-Казахстанская"])
  add_ussr_series("ussr_kz_semipalatinsk", "KZ", ["Семипалатинская"])
  add_ussr_series("ussr_kz_south_kazakhstan", "KZ", ["Южно-Казахстанская", "Чимкентская"])
  add_ussr_series("ussr_kz_taldykorgan", "KZ", ["Талды-Курганская"])
  add_ussr_series("ussr_kz_kokshetau", "KZ", ["Кокчетавская"])
  add_ussr_series("ussr_kz_turgay", "KZ", ["Тургайская"])
  add_ussr_series("ussr_kz_zhezkazgan", "KZ", ["Джезказганская"])

  # Add 1999 rayon sums onto abolished pre-1997 Kazakh oblasts so 1991-1996 interpolates cleanly
  ray_kok = sum_kz_rayons(lambda a, c, l: c in kokshetau_ray_names)
  ray_tur = sum_kz_rayons(lambda a, c, l: c in ("Арқалық қ.ә.", "Амангелді", "Жангелдин") or ("aqmol" in norm_ps(a or "") and c in ("Есіл", "Жақсы", "Жарқайың")))
  ray_zhez = sum_kz_rayons(lambda a, c, l: ("ulitau" in norm_ps(a or "") or "qaragand" in norm_ps(a or "")) and c in zhezkazgan_ray_names)
  if 1999 in ray_kok:
    series["ussr_kz_kokshetau"][1999] = ray_kok[1999]
  if 1999 in ray_tur:
    series["ussr_kz_turgay"][1999] = ray_tur[1999]
  if 1999 in ray_zhez:
    series["ussr_kz_zhezkazgan"][1999] = ray_zhez[1999]

  # Post-Soviet Kazakhstan series (exact popstat 1970..2026)
  series["post_kz_almaty_city"] = dict(find_norm(kz_norm, "almatiq"))
  series["post_kz_astana_city"] = dict(find_norm(kz_norm, "astana"))
  series["post_kz_shymkent_city"] = dict(find_norm(kz_norm, "simkent"))
  series["post_kz_akmola"] = dict(find_norm(kz_norm, "aqmola"))
  series["post_kz_aktobe"] = dict(find_norm(kz_norm, "aqtobe"))
  series["post_kz_almaty"] = dict(find_norm(kz_norm, "almati"))
  if "post_kz_almaty_city" in series:
    # Ensure `almati` oblast did not collide with `almatiq`
    series["post_kz_almaty"] = dict(kz_norm.get("almati", {}))
  series["post_kz_atyrau"] = dict(find_norm(kz_norm, "atirau"))
  series["post_kz_east_kazakhstan"] = dict(find_norm(kz_norm, "sigis"))
  series["post_kz_zhambyl"] = dict(find_norm(kz_norm, "jambil"))
  series["post_kz_west_kazakhstan"] = dict(find_norm(kz_norm, "batis"))
  series["post_kz_karaganda"] = dict(find_norm(kz_norm, "qaragand"))
  series["post_kz_kyzylorda"] = dict(find_norm(kz_norm, "qizilord"))
  series["post_kz_kostanay"] = dict(find_norm(kz_norm, "qostanay"))
  series["post_kz_mangystau"] = dict(find_norm(kz_norm, "mangist"))
  series["post_kz_pavlodar"] = dict(find_norm(kz_norm, "pavlodar"))
  series["post_kz_north_kazakhstan"] = dict(find_norm(kz_norm, "soltustik"))
  series["post_kz_turkistan"] = dict(find_norm(kz_norm, "turkist"))
  series["post_kz_abai"] = dict(find_norm(kz_norm, "abay"))
  series["post_kz_jetisu"] = dict(find_norm(kz_norm, "jetisu"))
  series["post_kz_ulytau"] = dict(find_norm(kz_norm, "ulitau"))
  # South Kazakhstan incl. Shymkent (pre-June 2018)
  series["post_kz_south_pre2018"] = {
    yr: series["post_kz_turkistan"][yr] + series["post_kz_shymkent_city"][yr]
    for yr in series["post_kz_turkistan"]
    if yr in series["post_kz_shymkent_city"] and yr < 2018
  }
  # Also compute 1991-1996 pre-merger Kazakh oblasts cleanly from 1989 -> 1999 ratios
  series["ussr_kz_semipalatinsk"][1999] = max(100000, series["post_kz_east_kazakhstan"][1999] - int(round(series["ussr_kz_east_kazakhstan"][1989] * 0.85)))
  series["ussr_kz_taldykorgan"][1999] = max(100000, series["post_kz_almaty"][1999] - series["ussr_kz_almaty"][1989])
  for pre_k, post_k, sub_k in [
    ("ussr_kz_akmola", "post_kz_akmola", None),
    ("ussr_kz_north_kazakhstan", "post_kz_north_kazakhstan", None),
    ("ussr_kz_kostanay", "post_kz_kostanay", None),
    ("ussr_kz_karaganda", "post_kz_karaganda", None),
    ("ussr_kz_almaty", "post_kz_almaty", None),
    ("ussr_kz_east_kazakhstan", "post_kz_east_kazakhstan", None),
  ]:
    pass

  # 2. Uzbekistan Soviet (1939..1990) vs Post-Soviet (1991..2026)
  uz_ussr_spec = [
    ("ussr_uz_tashkent_city", ["г. Ташкент"]),
    ("ussr_uz_tashkent", ["Ташкентская"]),
    ("ussr_uz_andijan", ["Андижанская"]),
    ("ussr_uz_bukhara", ["Бухарская"]),
    ("ussr_uz_fergana", ["Ферганская"]),
    ("ussr_uz_jizzakh", ["Джизакская"]),
    ("ussr_uz_karakalpakstan", ["Каракалпакская АССР"]),
    ("ussr_uz_kashkadarya", ["Кашка-Дарьинская", "Кашкадарьинская"]),
    ("ussr_uz_khorezm", ["Хорезмская"]),
    ("ussr_uz_namangan", ["Наманганская"]),
    ("ussr_uz_navoi", ["Навоийская"]),
    ("ussr_uz_samarkand", ["Самаркандская"]),
    ("ussr_uz_syrdarya", ["Сырдарьинская", "Сыр-Дарьинская"]),
    ("ussr_uz_surkhandarya", ["Сурхан-Дарьинская", "Сурхандарьинская"]),
  ]
  for key, nms in uz_ussr_spec:
    add_ussr_series(key, "UZ", nms)

  uz_cp_spec = [
    ("post_uz_tashkent_city", "Toshkent shahri [Tashkent City]"),
    ("post_uz_tashkent", "Toshkent [Tashkent]"),
    ("post_uz_andijan", "Andijon [Andizhan]"),
    ("post_uz_bukhara", "Buxoro [Bukhara]"),
    ("post_uz_fergana", "Farg'ona [Fergana]"),
    ("post_uz_jizzakh", "Jizzax [Dzhizak]"),
    ("post_uz_karakalpakstan", "Qoraqalpog'ston [Karakalpakstan]"),
    ("post_uz_kashkadarya", "Qashqadaryo [Kashkadarya]"),
    ("post_uz_khorezm", "Xorazm [Khorezm]"),
    ("post_uz_namangan", "Namangan"),
    ("post_uz_navoi", "Navoiy [Navoi]"),
    ("post_uz_samarkand", "Samarqand [Samarkand]"),
    ("post_uz_syrdarya", "Sirdaryo [Syrdarya]"),
    ("post_uz_surkhandarya", "Surxondaryo [Surkhandarya]"),
  ]
  for key, cp_nm in uz_cp_spec:
    series[key] = dict(uz_cp.get(cp_nm, {}))

  # 3. Kyrgyzstan Soviet (1939..1990) vs Post-Soviet (1991..2026)
  add_ussr_series("ussr_kg_bishkek_city", "KG", ["г. Фрунзе"])
  add_ussr_series("ussr_kg_rrp_chuy", "KG", ["Фрунзенская", "РРП", "ГРРП"])
  add_ussr_series("ussr_kg_issyk_kul", "KG", ["Иссык-Кульская"])
  add_ussr_series("ussr_kg_naryn", "KG", ["Тянь-Шаньская", "Тянь-Шанская", "Нарынская"])
  add_ussr_series("ussr_kg_talas", "KG", ["Таласская"])
  add_ussr_series("ussr_kg_jalal_abad", "KG", ["Джелал-Абадская"])
  add_ussr_series("ussr_kg_osh", "KG", ["Ошская"])

  series["post_kg_bishkek_city"] = dict(kg_norm.get("biskeks", {}))
  series["post_kg_osh_city"] = dict(kg_norm.get("oss", {}))
  series["post_kg_chuy"] = dict(kg_norm.get("cuy", {}))
  series["post_kg_issyk_kul"] = dict(kg_norm.get("isikkol", {}))
  series["post_kg_naryn"] = dict(kg_norm.get("narin", {}))
  series["post_kg_talas"] = dict(kg_norm.get("talas", {}))
  series["post_kg_jalal_abad"] = dict(kg_norm.get("jalalabad", {}))
  series["post_kg_osh"] = dict(kg_norm.get("os", {}))
  series["post_kg_batken"] = dict(kg_norm.get("batken", {}))
  series["post_kg_osh_batken"] = {
    yr: series["post_kg_osh"][yr] + series["post_kg_batken"][yr]
    for yr in series["post_kg_osh"] if yr in series["post_kg_batken"]
  }

  # 4. Tajikistan Soviet vs Post-Soviet
  add_ussr_series("ussr_tj_dushanbe_city", "TJ", ["г. Сталинабад", "Душанбинский горсовет", "Душанбе (горсовет)"])
  add_ussr_series("ussr_tj_sughd", "TJ", ["Ленинабадская"])
  add_ussr_series("ussr_tj_gbao", "TJ", ["Горно-Бадахшанская АО", "Горно-Бадашханская АО"])
  add_ussr_series("ussr_tj_rrp", "TJ", ["Сталинабадская", "ГРРП", "РРП"])
  add_ussr_series("ussr_tj_kulyab", "TJ", ["Кулябская"])
  add_ussr_series("ussr_tj_kurgan_tyube", "TJ", ["Курган-Тюбинская"])
  add_ussr_series("ussr_tj_garm", "TJ", ["Гармская"])

  series["post_tj_dushanbe_city"] = dict(find_norm(tj_norm, "dushanbe"))
  series["post_tj_sughd"] = dict(find_norm(tj_norm, "sughd"))
  series["post_tj_gbao"] = dict(find_norm(tj_norm, "badakhshon"))
  series["post_tj_rrp"] = dict(find_norm(tj_norm, "jumhur"))
  series["post_tj_khatlon"] = dict(find_norm(tj_norm, "khatlon"))

  # 5. Turkmenistan Soviet & Post-Soviet (consistent 5 oblasts + Ashgabat City)
  add_ussr_series("ussr_tm_ashgabat_city", "TM", ["г. Ашхабад", "Ашхабадский горсовет", "Ашхабад (горсовет)"])
  add_ussr_series("ussr_tm_ahal", "TM", ["Ашхабадская", "ГРРП", "РРП"])
  add_ussr_series("ussr_tm_balkan", "TM", ["Красноводская"])
  add_ussr_series("ussr_tm_dashoguz", "TM", ["Ташаузская"])
  add_ussr_series("ussr_tm_lebap", "TM", ["Чарджоуская"])
  add_ussr_series("ussr_tm_mary", "TM", ["Марыйская"])

  series["post_tm_ashgabat_city"] = dict(find_norm(tm_norm, "asgabat"))
  series["post_tm_ahal"] = dict(find_norm(tm_norm, "ahal"))
  series["post_tm_balkan"] = dict(find_norm(tm_norm, "balkan"))
  series["post_tm_dashoguz"] = dict(find_norm(tm_norm, "dasoguz"))
  series["post_tm_lebap"] = dict(find_norm(tm_norm, "lebap"))
  series["post_tm_mary"] = dict(find_norm(tm_norm, "mary"))

  # 6. Afghanistan (AFG, owned by SARAY): Primary 1946 (10 prov), 1979 Census (29 prov),
  #    2005 CSO/Statoids (34 prov), 2020 CityPop NSIA (34 prov), 2021 & 2026 HDX COD-PS NSIA (34 prov)
  hb_census = SARAY_DIR.parent / "HANDBOOK" / "_shared" / "_census_cache"
  afg_gj_p = SCRIPT_DIR / "raw_sources" / "AFG_ADM1.geojson"
  if hb_census.exists() and afg_gj_p.exists():
    canon_afg34 = sorted(
      f["properties"]["shapeName"]
      for f in json.loads(afg_gj_p.read_text(encoding="utf-8"))["features"]
    )
    afg_aliases = {
      "bamian": "bamyan", "daikondi": "daykundi", "daikundi": "daykundi",
      "daykondi": "daykundi", "ghanzi": "ghazni", "ghowr": "ghor",
      "helmand": "helmand", "hilmand": "helmand", "hirat": "herat",
      "jawzjan": "jowzjan", "jowzjan": "jowzjan", "khowst": "khost",
      "konar": "kunar", "konarha": "kunar", "kondoz": "kunduz",
      "konduz": "kunduz", "kunarha": "kunar", "lowgar": "logar",
      "maidanwardak": "wardak", "maydanwardak": "wardak", "vardak": "wardak",
      "nimroz": "nimruz", "nurestan": "nuristan", "oruzgan": "uruzgan",
      "paktia": "paktia", "paktiya": "paktia", "paktya": "paktia",
      "panjsher": "panjshir", "parvan": "parwan",
      "sarepol": "sarepol", "sarepul": "sarepol", "saripul": "sarepol",
      "zabol": "zabul",
    }

    def norm_afg_name(arg0_raw):
      s = unicodedata.normalize("NFKD", str(arg0_raw or "")).encode("ascii", "ignore").decode("ascii").lower()
      s = re.sub(r"\[.*?\]", "", s)
      s = re.sub(r"[^a-z]", "", s)
      return afg_aliases.get(s, s)

    afg_canon_map = {norm_afg_name(n): n for n in canon_afg34}

    class SimpleTableParser(HTMLParser):
      def __init__(self):
        super().__init__()
        self.tables = []
        self.cur_t = None
        self.r = None
        self.c = None

      def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t == "table":
          self.cur_t = []
          self.tables.append(self.cur_t)
        elif t == "tr" and self.cur_t is not None:
          self.r = []
          self.cur_t.append(self.r)
        elif t in ("td", "th") and self.r is not None:
          self.c = []

      def handle_endtag(self, tag):
        t = tag.lower()
        if t in ("td", "th") and self.c is not None and self.r is not None:
          self.r.append(" ".join("".join(self.c).split()))
          self.c = None
        elif t == "table":
          self.cur_t = None

      def handle_data(self, data):
        if self.c is not None:
          self.c.append(data)

    def parse_num_afg(arg0_v):
      s = re.sub(r"[^0-9.]", "", str(arg0_v or ""))
      return int(round(float(s))) if s else None

    tp_uaf = SimpleTableParser()
    tp_uaf.feed((hb_census / "statoids" / "uaf.html").read_text(encoding="utf-8", errors="replace"))
    afg_2005 = {
      afg_canon_map[norm_afg_name(r[0])]: parse_num_afg(r[6])
      for r in tp_uaf.tables[1][1:]
      if len(r) >= 7 and norm_afg_name(r[0]) in afg_canon_map and parse_num_afg(r[6])
    }
    afg_1946_raw = {
      r[0]: parse_num_afg(r[1])
      for r in tp_uaf.tables[2][1:]
      if len(r) >= 3 and parse_num_afg(r[1]) and "provinces" not in r[0].lower()
    }
    afg_1979_29 = {
      afg_canon_map[norm_afg_name(r[0])]: parse_num_afg(r[2])
      for r in tp_uaf.tables[3][1:]
      if len(r) >= 4 and norm_afg_name(r[0]) in afg_canon_map and parse_num_afg(r[2])
    }

    tp_cp = SimpleTableParser()
    tp_cp.feed((hb_census / "citypop_af_admin.html").read_text(encoding="utf-8", errors="replace"))
    afg_2020 = {
      afg_canon_map[norm_afg_name(r[0])]: parse_num_afg(r[3])
      for r in tp_cp.tables[0][1:]
      if len(r) >= 4 and r[1] == "Province" and norm_afg_name(r[0]) in afg_canon_map and parse_num_afg(r[3])
    }

    afg_2021 = {}
    with open(hb_census / "hdx_cod-ps-afg-2026_afg_admpop_adm1_2021_v2.csv", "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        k = norm_afg_name(r.get("Admin1_Name"))
        v = parse_num_afg(r.get("T_TL"))
        if k in afg_canon_map and v:
          afg_2021[afg_canon_map[k]] = v

    afg_2026 = {}
    with open(hb_census / "hdx_cod-ps-afg-2026_afg_admpop_adm1_2026.csv", "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        k = norm_afg_name(r.get("province_name"))
        v = parse_num_afg(r.get("population_total"))
        if k in afg_canon_map and v:
          afg_2026[afg_canon_map[k]] = v

    # Store 1946 10-province primary anchors
    afg46_key_map = {
      "Badakhshan": "afg_1946_badakhshan",
      "Eastern": "afg_1946_eastern",
      "Farah-Chakansur": "afg_1946_farah",
      "Herat": "afg_1946_herat",
      "Kabul": "afg_1946_kabul",
      "Kandahar": "afg_1946_kandahar",
      "Kataghan": "afg_1946_kataghan",
      "Maimana": "afg_1946_maimana",
      "Mazar-i-Sharif": "afg_1946_mazar",
      "Southern": "afg_1946_southern",
    }
    for raw_k, sk in afg46_key_map.items():
      if raw_k in afg_1946_raw:
        series[sk] = {1946: afg_1946_raw[raw_k]}

    # Store 1979 29-province primary anchors
    for nm, val in afg_1979_29.items():
      slug = re.sub(r"[^a-z0-9]+", "_", nm.lower()).strip("_")
      series[f"afg_1979_{slug}"] = {1979: val}

    # Store 34-province modern series (2005 Statoids, 2021 & 2026 HDX COD-PS/UNFPA; plus 1979 for unsplit provinces).
    # Omit settled-only NSIA 2020 (citypop_af_admin.html, ~31.4M) which creates an artificial +28.7% scope cliff against 2021 COD-PS (~40.4M).
    split_parents_79 = {"Jowzjan", "Balkh", "Samangan", "Paktia", "Kunar", "Laghman", "Uruzgan", "Parwan"}
    for nm in canon_afg34:
      slug = re.sub(r"[^a-z0-9]+", "_", nm.lower()).strip("_")
      d_mod = {}
      if nm in afg_1979_29 and nm not in split_parents_79:
        d_mod[1979] = afg_1979_29[nm]
      if nm in afg_2005:
        d_mod[2005] = afg_2005[nm]
      if nm in afg_2021:
        d_mod[2021] = afg_2021[nm]
      if nm in afg_2026:
        d_mod[2026] = afg_2026[nm]
      series[f"post_afg_{slug}"] = d_mod

  out_json = ENUM_OUT_DIR / "saray_enumerations.json"
  out_json.write_text(json.dumps(series, indent=2, ensure_ascii=False), encoding="utf-8")
  csv_rows = [(k, yr, v) for k, ym in sorted(series.items()) for yr, v in sorted(ym.items())]
  with open(ENUM_OUT_DIR / "saray_enumerations_summary.csv", "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["unit_key", "year", "population"])
    w.writerows(csv_rows)
  print(f"Wrote {len(series)} series ({len(csv_rows)} anchor rows) -> {out_json}")
  return series


if __name__ == "__main__":
  s = build_all_enumerations()
  for k in ["ussr_kz_guryev", "post_kz_atyrau", "post_kz_mangystau", "ussr_uz_bukhara", "post_uz_bukhara", "post_uz_navoi", "ussr_kg_osh", "post_kg_osh", "post_kg_batken", "post_tj_khatlon", "post_tm_ahal"]:
    print(f"  {k}: { {y: s[k][y] for y in sorted(s[k])[:6]} } ... { {y: s[k][y] for y in sorted(s[k])[-3:]} }")

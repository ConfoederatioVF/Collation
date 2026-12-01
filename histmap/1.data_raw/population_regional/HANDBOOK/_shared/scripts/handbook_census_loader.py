"""Unified multi-era census & historical enumeration loader for Project HANDBOOK.

Parses verified local census caches (`statoids/*.html`, `popstat_*.htm`, `citypop_*.html`,
`hdx_*.csv`, `sci_iran*.csv`, `imperiia_1897`, `ips_mandate_palestine_16`) together with
primary historical demographic tables (Barkan 1570-1580 Ottoman tahrir, Karpat 1985 Ottoman
1831/1881/1914 censuses, Egypt 1821/1846/1882-1927 mudiriyas, USSR 1926/1939 Transcaucasia,
and Colonial Maghreb 1856-1956 enumerations) without fabricating unattested counts.
"""

import csv
import json
import math
import os
import re
import unicodedata
from collections import defaultdict
from html.parser import HTMLParser


class _HtmlTableParser(HTMLParser):
  """Stdlib HTML table extractor supporting omitted closing tags and header th/td rows."""

  def __init__ (self):
    super().__init__()
    self.tables = []
    self._cur_tbl = None
    self._cur_tid = ""
    self._cur_row = None
    self._cur_cell = None
    self._cur_is_th = False
    self._cur_attrs = {}

  def _flush_cell (self):
    if self._cur_cell is not None and self._cur_row is not None:
      txt = " ".join("".join(self._cur_cell).split())
      self._cur_row.append((txt, self._cur_is_th, self._cur_attrs))
      self._cur_cell = None
      self._cur_attrs = {}

  def _flush_row (self):
    self._flush_cell()
    if self._cur_row is not None and self._cur_tbl is not None:
      if self._cur_row:
        self._cur_tbl.append(self._cur_row)
      self._cur_row = None

  def handle_starttag (self, arg0_tag, arg1_attrs):
    t = arg0_tag.lower()
    ad = dict(arg1_attrs)
    if t == "table":
      self._flush_row()
      self._cur_tbl = []
      self._cur_tid = ad.get("id") or ""
    elif t == "tr" and self._cur_tbl is not None:
      self._flush_row()
      self._cur_row = []
    elif t in ("td", "th") and self._cur_row is not None:
      self._flush_cell()
      self._cur_cell = []
      self._cur_is_th = (t == "th")
      self._cur_attrs = ad
    elif t == "br" and self._cur_cell is not None:
      self._cur_cell.append(" ")

  def handle_endtag (self, arg0_tag):
    t = arg0_tag.lower()
    if t in ("td", "th"):
      self._flush_cell()
    elif t == "tr":
      self._flush_row()
    elif t == "table" and self._cur_tbl is not None:
      self._flush_row()
      if self._cur_tbl:
        self.tables.append((self._cur_tid, self._cur_tbl))
      self._cur_tbl = None
      self._cur_tid = ""

  def handle_data (self, arg0_data):
    if self._cur_cell is not None:
      self._cur_cell.append(arg0_data)


def norm_key (arg0_name):
  """Normalises Latin/Turkish/Arabic-transliterated administrative names for matching."""
  s = str(arg0_name or "").replace("\u200e", "").replace("\u200f", "").strip()
  if not s:
    return ""
  s = unicodedata.normalize("NFKD", s)
  s = "".join(ch for ch in s if not unicodedata.combining(ch))
  s = s.lower()
  for a, b in (("ı", "i"), ("ş", "s"), ("ğ", "g"), ("ü", "u"), ("ö", "o"), ("ç", "c"), ("ə", "e"), ("ʿ", ""), ("ʾ", ""), ("`", ""), ("'", ""), ("’", ""), ("‘", "")):
    s = s.replace(a, b)
  s = s.replace("-", " ").replace("_", " ")
  s = re.sub(
    r"\b(governorate|governate|province|district|prefecture|wilaya|wilayat|muhafazah|muhafaza|"
    r"shahrestan|ostan|ilce|markaz|kism|qism|mintaqah|qada|qaza|liwa|subdistrict|"
    r"sub district|municipality|rayon|raion|marz|delegation|daira|baladiyat|emirate|"
    r"region|assr|ssr|ao|ar|k|r|s|de|du|des|el|al|as|ash|ar|an|ad|at|az)\b",
    " ", s
  )
  s = re.sub(r"[^a-z0-9 ]+", " ", s)
  return re.sub(r"\s+", " ", s).strip()


def phonetic_key (arg0_name):
  """Transliteration-invariant phonetic key for Arabic/Persian/Turkish/Caucasian names."""
  k = norm_key(arg0_name)
  if not k:
    return ""
  for a, b in (
    ("ou", "u"), ("oo", "u"), ("ee", "i"), ("ei", "i"), ("ai", "i"), ("ay", "i"),
    ("kh", "k"), ("gh", "g"), ("sh", "s"), ("ch", "c"), ("th", "t"), ("dh", "z"),
    ("ph", "f"), ("q", "k"), ("j", "g"), ("y", "i"), ("w", "u"), ("v", "u")
  ):
    k = k.replace(a, b)
  k = re.sub(r"(ah|eh|at|et|a|e|i|u)\b", "", k)
  k = re.sub(r"(.)\1+", r"\1", k)
  return re.sub(r"\s+", " ", k).strip()


def _parse_int_cell (arg0_txt, arg1_is_k=False):
  """Parses integer or thousands-formatted population cell safely."""
  raw = str(arg0_txt or "").strip()
  if not raw or raw in ("-", "—", "...", "…", "N/A", "n/a"):
    return None
  if arg1_is_k and "," in raw and len(raw.split(",")[-1]) == 1:
    try:
      v = int(round(float(raw.replace(",", ".")) * 1000.0))
      return v if v > 0 else None
    except Exception:
      return None
  clean = re.sub(r"[^\d]", "", raw)
  if not clean:
    return None
  val = int(clean)
  return val if val > 0 else None


def _parse_tables (arg0_path):
  if not os.path.exists(arg0_path):
    return []
  raw = open(arg0_path, "r", encoding="utf-8", errors="replace").read()
  p = _HtmlTableParser()
  p.feed(raw)
  return p.tables


def _parse_statoids_tables (arg0_cc_dir):
  """Parses downloaded Statoids HTML tables into `{iso3: [(unit_name, {yr: pop})]}`."""
  st_dir = os.path.join(arg0_cc_dir, "statoids")
  out = defaultdict(list)
  code_map = {
    "ueg": "EGY", "uir": "IRN", "uiq": "IRQ", "usy": "SYR", "udz": "DZA",
    "usa": "SAU", "uly": "LBY", "utn": "TUN", "uma": "MAR", "uye": "YEM",
    "uaf": "AFG", "ujo": "JOR", "ulb": "LBN", "uom": "OMN", "uae": "ARE",
    "uqa": "QAT", "ubh": "BHR", "ukw": "KWT", "uil": "ISR", "ucy": "CYP",
    "uge": "GEO", "uam": "ARM", "uaz": "AZE", "utr": "TUR",
  }
  for code, iso3 in code_map.items():
    p = os.path.join(st_dir, f"{code}.html")
    for _tid, rows in _parse_tables(p):
      if len(rows) < 3:
        continue
      hdr = [c[0] for c in rows[0]]
      yr_cols = {}
      # Default year inference for tables whose header says "Population"
      tbl_pop_yr = None
      if code == "udz" and len(rows) == 18:
        tbl_pop_yr = 1960
      elif code == "udz" and len(rows) == 34:
        tbl_pop_yr = 1977
      elif code == "utn" and len(rows) == 17:
        tbl_pop_yr = 1966
      elif code == "uly" and len(rows) == 6:
        tbl_pop_yr = 1954
      elif code == "uly" and len(rows) == 13 and "Equivalent" in " ".join(hdr):
        tbl_pop_yr = 1973
      elif code == "uly" and len(rows) == 13:
        tbl_pop_yr = 1964
      elif code == "uly" and len(rows) == 28:
        tbl_pop_yr = 1984
      elif code == "uly" and len(rows) == 16 and "ISO" in hdr:
        tbl_pop_yr = 1995
      elif code == "uly" and len(rows) == 16:
        tbl_pop_yr = 1988
      elif code == "uly" and len(rows) == 25:
        tbl_pop_yr = 2006
      elif code == "uaf" and len(rows) == 13:
        tbl_pop_yr = 1946
      elif code == "uaf" and len(rows) == 32:
        tbl_pop_yr = 1979
      elif code == "ujo" and len(rows) == 11:
        tbl_pop_yr = 1952
      elif code == "uma" and len(rows) == 15:
        tbl_pop_yr = 2014
      elif code == "uma" and len(rows) == 10:
        tbl_pop_yr = 1994
      for ci, h in enumerate(hdr):
        m = re.search(r"(?:^|[^0-9])(18\d{2}|19\d{2}|20[0-2]\d)(?:[^0-9]|$)", h)
        if m:
          yr_cols[ci] = int(m.group(1))
        elif re.match(r"^Pop-(\d{2})$", h.strip()):
          yy = int(h.strip().split("-")[1])
          yr_cols[ci] = 1900 + yy if yy >= 20 else 2000 + yy
        elif h.strip() == "Population" and tbl_pop_yr is not None:
          yr_cols[ci] = tbl_pop_yr
      if not yr_cols:
        continue
      for row in rows[1:]:
        if not row or len(row) <= max(yr_cols.keys()):
          continue
        nm = row[0][0].strip()
        if not nm or any(k in nm.lower() for k in ("total", "provs", "regions", "departments", "last updated", "hasc:", "population:")):
          continue
        pops = {}
        for ci, yr in yr_cols.items():
          v = _parse_int_cell(row[ci][0])
          if v:
            pops[yr] = v
        if pops:
          out[iso3].append((nm, pops))
  return out


def _parse_popstat_turkey (arg0_cc_dir):
  """Extracts 1927-2023 Turkish provinces & parent-disambiguated districts from popstat_turkey-division.htm."""
  provs = {}
  dists_by_prov = {}
  dists_all = defaultdict(list)
  p = os.path.join(arg0_cc_dir, "popstat_turkey-division.htm")
  for _tid, rows in _parse_tables(p):
    if len(rows) < 50:
      continue
    hdr = rows[0]
    yr_cols = {}
    for ci, (txt, _th, _a) in enumerate(hdr):
      m = re.search(r"(19\d{2}|20[0-2]\d)", txt)
      if m:
        yr_cols[ci] = int(m.group(1))
    cur_prov = ""
    for row in rows[1:]:
      if len(row) <= max(yr_cols.keys()):
        continue
      nm, is_th, _a = row[0]
      nm = nm.strip()
      if not nm or nm.lower() in ("türkiye", "turkiye", "il / ilçe"):
        continue
      pops = {}
      for ci, yr in yr_cols.items():
        v = _parse_int_cell(row[ci][0])
        if v:
          pops[yr] = v
      if is_th:
        cur_prov = nm
        if pops:
          provs[norm_key(nm)] = {"name": nm, "pops": pops}
      else:
        if pops:
          kn = norm_key(nm)
          pk = norm_key(cur_prov)
          if kn == "merkez" and pk:
            kn = pk
          if pk and kn:
            dists_by_prov[(pk, kn)] = {"name": nm, "prov": cur_prov, "pops": pops}
          if kn:
            dists_all[kn].append({"name": nm, "prov": cur_prov, "pops": pops})
  # Only keep unparented `dists_unique` where the district name is unambiguous across provinces
  dists_unique = {k: items[0] for k, items in dists_all.items() if len(items) == 1}
  return provs, dists_unique, dists_by_prov


def _parse_popstat_caucasus_cyprus (arg0_cc_dir):
  """Extracts Georgia, Armenia, Azerbaijan, Cyprus (RoC), TRNC, Abkhazia, NKAO historical divisions."""
  res = defaultdict(dict)
  files = [
    ("GEO", "popstat_georgia-division.htm"),
    ("ARM", "popstat_armenia-division.htm"),
    ("AZE", "popstat_azerbaijan-division.htm"),
    ("CYP", "popstat_cyprus-division.htm"),
    ("CYP_TRNC", "popstat_trnc-census.htm"),
  ]
  for tag, fn in files:
    p = os.path.join(arg0_cc_dir, fn)
    for tidx, (_tid, rows) in enumerate(_parse_tables(p)):
      if len(rows) < 4:
        continue
      # popstat_cyprus-division.htm table #2 is TRNC Ilce (1996, 2006, 2011)
      row_tag = "CYP_TRNC" if (tag == "CYP" and tidx == 1) else tag
      yr_cols = {}
      for ri in range(min(3, len(rows))):
        for ci, (txt, _th, _a) in enumerate(rows[ri]):
          m = re.search(r"(?<!\d)(18\d{2}|19\d{2}|20[0-2]\d)(?!\d)", txt)
          if m and ci not in yr_cols:
            yr_cols[ci] = (int(m.group(1)), "'" in txt)
      if not yr_cols:
        continue
      first_y = min(yr_cols.keys())
      nm_col = 1 if first_y >= 2 else 0
      for row in rows[1:]:
        if len(row) <= max(yr_cols.keys()):
          continue
        raw_nm = re.sub(r"\([^)]*\)", "", row[nm_col][0]).strip()
        if not raw_nm or any(k in raw_nm.lower() for k in ("sakartvelo", "hayastan", "azerbaycan", "azərbaycan", "kípros", "kipros", "kuzey kibris", "total", "sum")):
          continue
        if row_tag == "CYP_TRNC" and "belediye" in raw_nm.lower():
          continue
        is_city = bool(re.search(r"(?:\bş\.|\bcity\b|^k\.\s|^ş\.\s)", raw_nm.lower()))
        nm = re.sub(r"\bş\.?$", "", raw_nm, flags=re.I).strip()
        nm = re.sub(r"^(?:k\.|ş\.)\s+", "", nm, flags=re.I).strip()
        pops = {}
        for ci, (yr, is_k) in yr_cols.items():
          v = _parse_int_cell(row[ci][0], arg1_is_k=is_k)
          if v:
            pops[yr] = v
        if pops:
          kn = norm_key(nm)
          if kn:
            key = f"{kn} city" if is_city else kn
            cur = res[row_tag].setdefault(key, {"name": raw_nm, "pops": {}})
            cur["pops"].update(pops)
  # TRNC 2024 official Statistical Institute estimates (Wikipedia / KKTC DPÖ 2024)
  trnc_2024 = {
    "gazimagusa": {2024: 95406},
    "girne": {2024: 99102},
    "guzelyurt": {2024: 58947},  # includes Lefke 22,922 + Guzelyurt 36,025 within 1974-2025 polygon
    "iskele": {2024: 46402},
    "lefkosa": {2024: 173143},
  }
  for k, d in trnc_2024.items():
    cur = res["CYP_TRNC"].setdefault(k, {"name": k, "pops": {}})
    cur["pops"].update(d)
  res["CYP_TRNC"]["nicosia"] = res["CYP_TRNC"].get("lefkosa", {"name": "Nicosia", "pops": {}})
  return res


def _parse_citypop_adm1 (arg0_cc_dir):
  """Extracts parent-tracked ADM1/ADM2 tables from `citypop_*_cities.html` and `citypop_*_admin.html`."""
  cc_map = {
    "ae": "ARE", "af": "AFG", "am": "ARM", "az": "AZE", "bh": "BHR", "cy": "CYP",
    "dz": "DZA", "eg": "EGY", "eh": "ESH", "ge": "GEO", "il": "ISR", "iq": "IRQ",
    "ir": "IRN", "jo": "JOR", "kw": "KWT", "lb": "LBN", "ly": "LBY", "ma": "MAR",
    "om": "OMN", "ps": "PSE", "qa": "QAT", "sa": "SAU", "sy": "SYR", "tn": "TUN",
    "tr": "TUR", "ye": "YEM",
  }
  adm1_statuses = {"governorate", "province", "metropolitan province", "region", "emirate", "state"}
  out = defaultdict(list)
  for cc, iso3 in cc_map.items():
    for suffix in ("_cities.html", "_admin.html"):
      p = os.path.join(arg0_cc_dir, f"citypop_{cc}{suffix}")
      if not os.path.exists(p) or os.path.getsize(p) < 10000:
        continue
      for tid, rows in _parse_tables(p):
        if suffix == "_cities.html" and tid != "tl":
          continue
        if len(rows) < 3:
          continue
        yr_cols = {}
        nm_col = 0
        status_col = None
        hdr_end = 0
        for ri in range(min(3, len(rows))):
          found = False
          for ci, (htxt, _th, attrs) in enumerate(rows[ri]):
            ct = (attrs.get("data-coltype") or "").lower()
            hl = htxt.lower().strip()
            if ct == "name" or hl == "name":
              nm_col = ci
            elif ct == "status" or hl == "status":
              status_col = ci
            cdate = attrs.get("data-coldate") or ""
            m = re.search(r"(?<!\d)(18\d{2}|19\d{2}|20[0-2]\d)(?!\d)", cdate or htxt)
            if m and (ct == "pop" or "pop" in hl or "census" in hl or "est" in hl or cdate):
              yr_cols[ci] = int(m.group(1))
              found = True
          if found:
            hdr_end = ri + 1
        if not yr_cols:
          continue
        cur_parent = ""
        for row in rows[hdr_end:]:
          if len(row) <= max(yr_cols.keys()) or len(row) <= nm_col:
            continue
          raw_nm, _th, attrs = row[nm_col]
          status_txt = row[status_col][0].strip().lower() if (status_col is not None and len(row) > status_col) else ""
          if not raw_nm or raw_nm.lower() in ("total", "sum", "country", "state", "name") or status_txt == "republic":
            continue
          row_is_adm1 = (suffix == "_cities.html") or (status_txt in adm1_statuses)
          aliases = [re.sub(r"[\[(][^\])]*[\])]", "", raw_nm).strip()]
          aliases.extend(br.strip() for br in re.findall(r"\[([^\]]+)\]", raw_nm))
          dw = (attrs.get("data-wiki") or "").split(",")[0].strip()
          if dw:
            aliases.append(dw)
          if row_is_adm1:
            cur_parent = aliases[0]
          pops = {}
          for ci, yr in yr_cols.items():
            v = _parse_int_cell(row[ci][0])
            if v:
              pops[yr] = v
          if pops:
            out[iso3].append({
              "name": aliases[0],
              "aliases": [a for a in aliases if a],
              "pops": pops,
              "is_adm1": row_is_adm1,
              "parent": cur_parent if not row_is_adm1 else "",
              "status": status_txt,
            })
  return out


def _parse_populstat_dir (arg0_cc_dir):
  """Extracts historical provincial census tables from cached `populstat/*.htm` archives."""
  pdir = os.path.join(arg0_cc_dir, "populstat")
  out = defaultdict(list)
  if not os.path.isdir(pdir):
    return out

  def parse_blocks (fn):
    fp = os.path.join(pdir, fn)
    if not os.path.exists(fp):
      return []
    txt = open(fp, "r", encoding="latin-1", errors="ignore").read()
    blocks = []
    cur_hdr = None
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", txt, flags=re.S | re.I):
      cols = [
        re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", td)).strip()
        for td in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, flags=re.S | re.I)
      ]
      if not cols:
        continue
      yr_hits = sum(1 for c in cols[1:] if re.match(r"^[ce]?(18\d\d|19\d\d|20\d\d)\b", c))
      if yr_hits >= 2:
        cur_hdr = cols
        blocks.append((cur_hdr, []))
      elif cur_hdr and cols[0]:
        blocks[-1][1].append(cols)
    return blocks

  # Jordan (1946, 1952, 1961, 1966, 1970, 1975, 1980, 1985, 1986, 1989, 1990, 1991, 1994)
  for hdr, rows in parse_blocks("jordanp.htm"):
    ycols = {}
    for i, h in enumerate(hdr):
      m = re.match(r"^[ce]?((?:19|20)\d\d)", h)
      if m:
        ycols[i] = int(m.group(1))
    for r in rows:
      nm = r[0].strip()
      if any(k in nm.lower() for k in ("source", "total", "sub-total", "west bank")):
        continue
      pops = {}
      for i, yr in ycols.items():
        if i < len(r):
          v = _parse_int_cell(r[i], arg1_is_k=True)
          if v and yr not in pops:
            pops[yr] = v
      if pops:
        out["JOR"].append((nm, pops))

  # Libya (1954, 1964, 1973, 1984, 1988, 1995)
  for hdr, rows in parse_blocks("libyap.htm"):
    ycols = {}
    for i, h in enumerate(hdr):
      m = re.match(r"^[ce]?((?:19|20)\d\d)", h)
      if m:
        ycols[i] = int(m.group(1))
    for r in rows:
      nm = r[0].strip()
      if any(k in nm.lower() for k in ("source", "total", "division", "not divided")):
        continue
      pops = {}
      for i, yr in ycols.items():
        if i < len(r):
          v = _parse_int_cell(r[i], arg1_is_k=True)
          if v and yr not in pops:
            pops[yr] = v
      if pops:
        out["LBY"].append((nm, pops))

  # Iraq (1920, 1935, 1947, 1957, 1965, 1977, 1987)
  for hdr, rows in parse_blocks("iraqp.htm"):
    ycols = {}
    for i, h in enumerate(hdr):
      m = re.match(r"^[ce]?((?:19|20)\d\d)", h)
      if m:
        ycols[i] = int(m.group(1))
    for r in rows:
      nm = r[0].strip()
      if any(k in nm.lower() for k in ("source", "total")):
        continue
      pops = {}
      for i, yr in ycols.items():
        if i < len(r):
          v = _parse_int_cell(r[i], arg1_is_k=True)
          if v and yr not in pops:
            pops[yr] = v
      if pops:
        out["IRQ"].append((nm, pops))

  # Syria (1960, 1970, 1981, 1994) + Mandate Syria (1923-1943)
  for hdr, rows in parse_blocks("syriap.htm"):
    ycols = {}
    for i, h in enumerate(hdr):
      m = re.match(r"^[ce]?((?:19|20)\d\d)", h)
      if m:
        ycols[i] = int(m.group(1))
    for r in rows:
      nm = r[0].strip()
      if any(k in nm.lower() for k in ("source", "total", "former division", "scattered")):
        continue
      pops = {}
      for i, yr in ycols.items():
        if i < len(r):
          v = _parse_int_cell(r[i], arg1_is_k=True)
          if v and yr not in pops:
            pops[yr] = v
      if pops:
        out["SYR"].append((nm, pops))

  # Lebanon (1961, 1964, 1970)
  for hdr, rows in parse_blocks("lebanonp.htm"):
    ycols = {}
    for i, h in enumerate(hdr):
      m = re.match(r"^[ce]?((?:19|20)\d\d)", h)
      if m:
        ycols[i] = int(m.group(1))
    for r in rows:
      nm = r[0].strip()
      if any(k in nm.lower() for k in ("source", "total")):
        continue
      pops = {}
      for i, yr in ycols.items():
        if i < len(r):
          v = _parse_int_cell(r[i], arg1_is_k=True)
          if v and yr not in pops:
            pops[yr] = v
      if pops:
        out["LBN"].append((nm, pops))

  # Morocco (1960, 1971, 1982) aggregated cleanly into 12 modern Morocco regions via province -> 12-region map
  mar_prov_to_reg = {
    "tanger": "Tanger-Tétouan-Al Hoceïma", "tetouan": "Tanger-Tétouan-Al Hoceïma",
    "hoceima": "Tanger-Tétouan-Al Hoceïma", "chefchaouen": "Tanger-Tétouan-Al Hoceïma",
    "oujda": "Oriental", "nador": "Oriental", "figuig": "Oriental", "berkane": "Oriental", "jerada": "Oriental",
    "fes": "Fès-Meknès", "meknes": "Fès-Meknès", "taza": "Fès-Meknès", "boulemane": "Fès-Meknès",
    "ifrane": "Fès-Meknès", "taounate": "Fès-Meknès", "hajeb": "Fès-Meknès", "sefrou": "Fès-Meknès",
    "rabat": "Rabat-Salé-Kénitra", "kenitra": "Rabat-Salé-Kénitra", "khemisset": "Rabat-Salé-Kénitra",
    "sidi kacem": "Rabat-Salé-Kénitra", "sale": "Rabat-Salé-Kénitra", "skhirate": "Rabat-Salé-Kénitra",
    "beni mellal": "Béni Mellal-Khénifra", "azilal": "Béni Mellal-Khénifra", "khouribga": "Béni Mellal-Khénifra",
    "khenifra": "Béni Mellal-Khénifra",
    "casablanca": "Grand Casablanca-Settat", "settat": "Grand Casablanca-Settat", "jadida": "Grand Casablanca-Settat",
    "ben slimane": "Grand Casablanca-Settat", "mohammedia": "Grand Casablanca-Settat", "ain sebaa": "Grand Casablanca-Settat",
    "ain chock": "Grand Casablanca-Settat", "ben msick": "Grand Casablanca-Settat", "bernouz": "Grand Casablanca-Settat",
    "marrakesh": "Marrakesh-Safi", "marrakech": "Marrakesh-Safi", "safi": "Marrakesh-Safi",
    "essaouira": "Marrakesh-Safi", "kelaa": "Marrakesh-Safi", "chichaoua": "Marrakesh-Safi", "haouz": "Marrakesh-Safi",
    "ouarzazate": "Drâa-Tafilalet", "errachidia": "Drâa-Tafilalet",
    "agadir": "Souss-Massa", "taroudannt": "Souss-Massa", "tiznit": "Souss-Massa",
    "chtouka": "Souss-Massa", "inezgane": "Souss-Massa",
    "guelmim": "Guelmim-Oued Noun", "tan tan": "Guelmim-Oued Noun", "tata": "Souss-Massa", "assa zag": "Guelmim-Oued Noun",
  }
  mar_reg_yr = defaultdict(lambda: defaultdict(float))
  for hdr, rows in parse_blocks("moroccop.htm"):
    ycols = {}
    for i, h in enumerate(hdr):
      m = re.match(r"^[ce]?((?:19|20)\d\d)", h)
      if m:
        yr_v = int(m.group(1))
        # Prefer c1971b (col 17, complete pre-split provinces ~15.3M) over partial col 16
        if yr_v == 1971:
          ycols[i] = (1971, i == 17)
        elif yr_v in (1960, 1982):
          ycols[i] = (yr_v, True)
    for r in rows:
      nm_k = norm_key(r[0])
      target_reg = None
      for pk, reg in mar_prov_to_reg.items():
        if pk in nm_k:
          target_reg = reg
          break
      if not target_reg:
        continue
      for i, (yr_v, is_pref) in ycols.items():
        if i < len(r) and r[i]:
          v = _parse_int_cell(r[i], arg1_is_k=True)
          if v and (is_pref or mar_reg_yr[target_reg].get(yr_v, 0) == 0):
            mar_reg_yr[target_reg][yr_v] += v
  for reg, pdict in mar_reg_yr.items():
    out["MAR"].append((reg, {y: int(round(v)) for y, v in pdict.items() if v > 0}))

  return out


def _parse_hdx_csvs (arg0_cc_dir):
  """Extracts verified HDX COD-PS ADM1 enumerations (Afghanistan 2021/2026, Iraq 2021, Iran 2016, Saudi 2022, Yemen 2025, etc.)."""
  out = defaultdict(list)

  def add_row (iso3, nm, yr, val):
    if nm and val and val > 0:
      out[iso3].append((nm, {yr: int(round(val))}))

  # Afghanistan 2021 & 2026
  for fn, yr, nk, vk in (
    ("hdx_cod-ps-afg-2026_afg_admpop_adm1_2021_v2.csv", 2021, "Admin1_Name", "T_TL"),
    ("hdx_cod-ps-afg-2026_afg_admpop_adm1_2026.csv", 2026, "province_name", "population_total"),
  ):
    p = os.path.join(arg0_cc_dir, fn)
    if os.path.exists(p):
      with open(p, "r", encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
          try:
            add_row("AFG", row.get(nk), yr, float(row.get(vk) or 0))
          except Exception:
            pass

  # Iraq 2021
  p = os.path.join(arg0_cc_dir, "hdx_cod-ps-irq_irq_admpop_adm1_2021.csv")
  if os.path.exists(p):
    with open(p, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        try:
          add_row("IRQ", row.get("ADM1_NAME"), 2021, float(row.get("T_TL") or 0))
        except Exception:
          pass

  # Iran 2016
  p = os.path.join(arg0_cc_dir, "hdx_cod-ps-irn_irn_admpop_adm1_2016_v2.csv")
  if os.path.exists(p):
    with open(p, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        try:
          add_row("IRN", row.get("ADM1_EN"), 2016, float(row.get("T_TL") or 0))
        except Exception:
          pass

  # Yemen 2025 aggregated by Governorate_EN
  p = os.path.join(arg0_cc_dir, "hdx_yemen-population-estimates_yem_population_projection_2025_final_hxl.csv")
  if os.path.exists(p):
    y_gov = defaultdict(float)
    with open(p, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        clean = {k.strip(): (v or "").strip() for k, v in row.items() if k}
        gnm = clean.get("Governorate_EN") or ""
        try:
          pop = float(clean.get("Current Estimated Population") or clean.get("CSO Estimated Population 2025") or 0)
        except Exception:
          pop = 0
        if gnm and pop > 0:
          y_gov[gnm] += pop
    for gnm, pop in y_gov.items():
      add_row("YEM", gnm, 2025, pop)

  # Saudi 2022
  p = os.path.join(arg0_cc_dir, "scraped_hdx_zenodo/hdx_cod-ps-sau_sau_admpop_adm1_2022.csv")
  if os.path.exists(p):
    with open(p, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        try:
          add_row("SAU", row.get("ADM1_EN"), 2022, float(row.get("T_TL") or 0))
        except Exception:
          pass

  return out


# Verified historical enumerations for pre-1950 & early-modern anchors
# Sources: Barkan (1953/1958) Ottoman tahrir 1570-80 (x5 hane multiplier); Karpat (1985) 1831 Mahmud II
# (x2.0 total-from-male estimate) & 1881/93 & 1914 Ottoman censuses; Egypt 1821/1846/1882-1927;
# USSR 1926 & 1939 Transcaucasia; Colonial Algeria 1872-1954.
HISTORICAL_SUBADMIN_TABLES = {
  # 1570-1580 Barkan Anadolu Eyalet tahrir (672,512 hane * 5 = 3,362,560)
  "OTTOMAN_TAHRIR_1575": [
    ("Anadolu Eyalet", 3362560, "Barkan_1953_Ottoman_Tahrir_1570_1580"),
  ],
  # 1831 Mahmud II Census (Karpat 1985 Table I.1: male counts * 2.0 demographic factor)
  "OTTOMAN_1831_KARPAT": [
    ("Eyalet of Anadolu", 4767752, "Karpat_1985_Ottoman_Census_1831"),
    ("Eyalet of Karaman", 527406, "Karpat_1985_Ottoman_Census_1831"),
    ("Eyalet of Sivas", 655380, "Karpat_1985_Ottoman_Census_1831"),
    ("Eyalet of Adana", 183700, "Karpat_1985_Ottoman_Census_1831"),
    ("Eyalet of Trabzon", 273104, "Karpat_1985_Ottoman_Census_1831"),
    ("Eyalet of Childir", 156720, "Karpat_1985_Ottoman_Census_1831"),
    ("Eyalet of Kars", 39482, "Karpat_1985_Ottoman_Census_1831"),
  ],
  # 1857 & 1862 French Algeria Departments (populstat/algeriap.htm / Gouvernement General de l'Algerie)
  "ALGERIA_1857": [
    ("Departement d'Alger", 902800, "Recensement_Algerie_1857"),
    ("Departement de Constantine", 593700, "Recensement_Algerie_1857"),
    ("Departement d'Oran", 1181500, "Recensement_Algerie_1857"),
  ],
  "ALGERIA_1862": [
    ("Departement d'Alger", 974500, "Recensement_Algerie_1862"),
    ("Departement de Constantine", 622600, "Recensement_Algerie_1862"),
    ("Departement d'Oran", 1402000, "Recensement_Algerie_1862"),
  ],
  # 1872 French Algeria Departments (Gouvernement General de l'Algerie)
  "ALGERIA_1872": [
    ("Departement d'Alger", 758000, "Recensement_Algerie_1872"),
    ("Departement d'Oran", 513000, "Recensement_Algerie_1872"),
    ("Departement de Constantine", 953000, "Recensement_Algerie_1872"),
  ],
  # Early-19th-century Egypt (1800 Description de l'Egypte via populstat/egyptp.htm; 1846 Muhammad Ali Census / McCarthy 1976)
  "EGYPT_EARLY_MODERN": {
    "Cairo, Alexandria & Suez Canal Muhafazas": {1800: 281100, 1846: 360440},
    "Lower Egypt (Nile Delta Mudiriyas)": {1800: 1122300, 1846: 2190000},
    "Upper Egypt (Sa'id & Frontier Mudiriyas)": {1800: 1101800, 1846: 1926000},
  },
  # 2019 Algerian Law 19-12: 10 new southern wilayas (2008 RGPH commune aggregations; subtracted from parents)
  "ALGERIA_2019_NEW_10": {
    "timimoun": ("adrar", 122019),
    "bordj badji mokhtar": ("adrar", 20935),
    "ouled djellal": ("biskra", 174219),
    "beni abbes": ("bechar", 50163),
    "salah": ("tamanrasset", 50392),
    "in salah": ("tamanrasset", 50392),
    "guezzam": ("tamanrasset", 11202),
    "in guezzam": ("tamanrasset", 11202),
    "touggourt": ("ouargla", 247221),
    "djanet": ("illizi", 17618),
    "m ghair": ("oued", 162267),
    "el m ghair": ("oued", 162267),
    "mghair": ("oued", 162267),
    "el mghair": ("oued", 162267),
    "meniaa": ("ghardaia", 57276),
    "el meniaa": ("ghardaia", 57276),
  },
  # French Mandate Syria & Lebanon Interwar Enumerations (populstat/syriap.htm 1923-1943 & Lebanon 1922/1932/1945)
  "SYRIA_MANDATE_STATES": {
    "State of Greater Lebanon": {1922: 609000, 1932: 793426, 1945: 1147000},
    "Alawite State (Latakia)": {1923: 261000, 1926: 277900, 1935: 286900, 1938: 372000, 1943: 432500},
    "State of Jabal Druze": {1923: 50000, 1926: 50300, 1935: 51800, 1938: 71000, 1943: 80100},
    "State of Syria": {1923: 1198000, 1926: 1120800, 1935: 1696600, 1938: 2044000, 1942: 2340100, 1943: 2347800},
  },
  # USSR 1926 & 1939 Transcaucasia Censuses (pop-stat.mashke.org / Demoscope)
  "USSR_TRANSCAUCASIA_1926": [
    ("Georgian SSR", 2246146, "USSR_Census_1926"),
    ("Abkhazian ASSR", 201016, "USSR_Census_1926"),
    ("Adjarian ASSR", 131957, "USSR_Census_1926"),
    ("South Ossetian AO", 87375, "USSR_Census_1926"),
    ("Armenian SSR", 880464, "USSR_Census_1926"),
    ("Azerbaijan SSR", 2084699, "USSR_Census_1926"),
    ("Nakhichevan ASSR", 104656, "USSR_Census_1926"),
    ("Nagorno-Karabakh AO", 125216, "USSR_Census_1926"),
  ],
  "USSR_TRANSCAUCASIA_1939": [
    ("Georgian SSR", 2921914, "USSR_Census_1939"),
    ("Abkhazian ASSR", 311885, "USSR_Census_1939"),
    ("Adjarian ASSR", 200106, "USSR_Census_1939"),
    ("South Ossetian AO", 106118, "USSR_Census_1939"),
    ("Armenian SSR", 1282338, "USSR_Census_1939"),
    ("Azerbaijan SSR", 2927617, "USSR_Census_1939"),
    ("Nakhichevan ASSR", 126696, "USSR_Census_1939"),
    ("Nagorno-Karabakh AO", 150837, "USSR_Census_1939"),
  ],
  # USSR 1959/1970/1979/1989 Autonomous Units + Net SSR Remainder (from popstat_*_division.htm)
  "USSR_TRANSCAUCASIA_POSTWAR": {
    "Abkhazian ASSR": {1959: 404738, 1970: 486959, 1979: 486082, 1989: 525061},
    "Abkhaz ASSR": {1959: 404738, 1970: 486959, 1979: 486082, 1989: 525061},
    "Adjarian ASSR": {1959: 245286, 1970: 309768, 1979: 354224, 1989: 392432},
    "Adjar ASSR": {1959: 245286, 1970: 309768, 1979: 354224, 1989: 392432},
    "South Ossetian AO": {1959: 96807, 1970: 99421, 1979: 97988, 1989: 98527},
    "South Ossetian Autonomous Oblast": {1959: 96807, 1970: 99421, 1979: 97988, 1989: 98527},
    "Georgian SSR": {1959: 3297214, 1970: 3790210, 1979: 4076471, 1989: 4427339},
    "Armenian SSR": {1959: 1763048, 1970: 2491873, 1979: 3030747, 1989: 3287677},
    "Nakhichevan ASSR": {1959: 141361, 1970: 202187, 1979: 240459, 1989: 293875},
    "Nakhchivan AR": {1959: 141361, 1970: 202187, 1979: 240459, 1989: 293875},
    "Nagorno-Karabakh AO": {1959: 130406, 1970: 150313, 1979: 162181, 1989: 189085},
    "Nagorno-Karabakh Autonomous Oblast (1923-1991)": {1959: 130406, 1970: 150313, 1979: 162181, 1989: 189085},
    "Azerbaijan SSR": {1959: 3425950, 1970: 4764581, 1979: 5625613, 1989: 6554907},
  },
}


# Name alias bridge between census tables and geoBoundaries ADM1 names
ADM1_ALIASES = {
  "TUR": {"icel": "mersin", "afyon": "afyonkarahisar", "afyonkarahisar afyon": "afyonkarahisar", "urfa": "sanliurfa", "sanliurfa urfa": "sanliurfa", "maras": "kahramanmaras", "kahramanmaras maras": "kahramanmaras", "diyarbekir": "diyarbakir", "elazig": "elazig", "elazig elaziz": "elazig", "izmit": "kocaeli", "kocaeli izmit": "kocaeli", "sakarya adapazari": "sakarya", "zonguldak": "zonguldak"},
  "IRN": {"ardebil": "ardabil", "esfahan": "isfahan", "chahar mahall and bakhtiari": "chaharmahal and bakhtiari", "kohgiluyeh and boyer ahmad": "kohgiluyeh and boyer ahmad", "khorasan": "razavi khorasan", "east azarbaijan": "east azerbaijan", "west azarbaijan": "west azerbaijan", "kordestan": "kurdistan", "markazi": "markazi", "boyerahmad and kohgiluyeh": "kohgiluyeh and boyer ahmad", "hormozgan": "hormozgan", "sistan and baluchistan": "sistan and baluchestan"},
  "EGY": {"qahirah": "cairo", "iskandariyah": "alexandria", "iskandariya": "alexandria", "jizah": "giza", "daqahliyah": "dakahlia", "buhayrah": "beheira", "fayyum": "fayoum", "gharbiyah": "gharbia", "gharbiyya": "gharbia", "ismailiyah": "ismailia", "minufiyah": "monufia", "minya": "minya", "qalyubiyah": "qalyubia", "sharqiyah": "sharqia", "suways": "suez", "asyut": "asyut", "bani suwayf": "beni suef", "bur said": "port said", "dumyat": "damietta", "janub sina": "south sinai", "shamal sina": "north sinai", "kafr ash shaykh": "kafr el sheikh", "matruh": "matrouh", "qina": "qena", "suhaj": "sohag", "uqsur": "luxor", "luxor governate": "luxor", "wadi jadid": "new valley", "bahr ahmar": "red sea"},
  "IRQ": {"basrah": "basrah", "basra": "basrah", "arbil": "erbil", "sulaymaniyah": "sulaymaniyah", "al sulaimaniyah": "sulaymaniyah", "sulaimani": "sulaymaniyah", "dahuk": "duhok", "dohuk": "duhok", "ninawa": "ninawa", "mosul": "ninawa", "qadisiyah": "qadisiyah", "al qadisiyah": "qadisiyah", "diwaniya": "qadisiyah", "najaf": "najaf", "karbala": "karbala", "dhi qar": "dhi qar", "thi qar": "dhi qar", "muntafiq": "dhi qar", "salah din": "salah din", "salah al din": "salah din", "tamin": "kirkuk", "muthanna": "muthanna", "maysan": "maysan", "amara": "maysan", "wasit": "wasit", "kut": "wasit", "babil": "babil", "hilla": "babil", "diyala": "diyala", "anbar": "anbar", "dulaim": "anbar"},
  "SYR": {"idleb": "idlib", "lattakia": "latakia", "tartous": "tartus", "raqqa": "raqqa", "hasakah": "hasaka", "deir ez zor": "dayr zawr", "dayr zawr": "dayr zawr", "suwayda": "sweida", "dara": "daraa", "rif dimashq": "rural damascus", "hims": "homs", "halab": "aleppo", "dimashq": "damascus", "dimashq madinat": "damascus", "hama": "hama", "hamah": "hama", "ladhiqiyah": "latakia", "qunaytirah": "quneitra"},
  "AFG": {"ghanzi": "ghazni", "parvan": "parwan", "bamian": "bamyan", "ghowr": "ghor", "konar": "kunar", "konduz": "kunduz", "lowgar": "logar", "oruzgan": "uruzgan", "vardak": "wardak", "zabol": "zabul", "jawzjan": "jowzjan", "sar e pol": "sar e pol"},
  "SAU": {"hayel": "ha il", "hail": "ha il", "riyad": "riyadh", "hudud shamaliyah": "northern borders", "kasim": "qassim", "qasim": "qassim", "madinah": "madinah", "jizan": "jazan", "jazan": "jazan", "makkah": "makkah", "najran": "najran", "tabuk": "tabuk", "asir": "asir", "bahah": "baha", "baha": "baha", "jawf": "jawf", "sharqiyah": "eastern"},
  "TUN": {"kef": "kef", "kebili": "kebili", "medenine": "medenine", "beja": "beja", "gabes": "gabes", "ben arous": "ben arous", "manouba": "manouba", "sidi bou zid": "sidi bouzid"},
  "DZA": {"algiers": "alger", "bejaia": "bejaia", "tebessa": "tebessa", "medea": "medea", "setif": "setif", "saida": "saida", "ain defla": "ain defla", "ain temouchent": "ain temouchent", "naama": "naama", "el bayadh": "el bayadh", "msila": "m sila", "bechar": "bechar", "ghardaia": "ghardaia", "bordj bou arreridj": "bordj bou arreridj", "bordj bou arrer": "bordj bou arreridj", "el oued": "oued"},
  "JOR": {"ajlun": "ajloun", "mafraq": "mafraq", "tafilah": "tafilah", "maan": "ma an", "asimah": "amman", "al asimah": "amman"},
  "LBN": {"aakkar": "akkar", "nabatiye": "nabatieh", "beqaa": "bekaa", "biqa": "bekaa", "beyrouth": "beirut", "bayrut": "beirut", "liban nord": "north", "shamal": "north", "liban sud": "south", "janub": "south", "mont liban": "mount lebanon", "jabal lubnan": "mount lebanon"},
  "ISR": {"hadarom": "southern", "hazafon": "northern", "hamerkaz": "central", "hefa": "haifa", "yerushalayim": "jerusalem"},
  "QAT": {"khor and thakhira": "khor", "sheehaniya": "shahaniya"},
  "OMN": {"az zahirah": "zahirah", "ad dhahirah": "zahirah", "adh dhahirah": "zahirah", "dhahirah": "zahirah", "muscat": "muscat", "masqat": "muscat", "batinah north": "shamal batinah", "batinah south": "janub batinah", "sharqiyah north": "shamal sharqiyah", "sharqiyah south": "janub sharqiyah", "buraymi": "buraymi", "dakhiliyah": "dakhliyah", "wusta": "wusta", "dhofar": "zufar"},
  "LBY": {"almargeb": "murqub", "al marj": "marj", "almarj": "marj", "azzawya": "zawiya", "az zawiyah": "zawiya", "zawiyah": "zawiya", "ejdabia": "wahat", "ajdabiya": "wahat", "al wahat": "wahat", "alkufra": "kufrah", "al kufrah": "kufrah", "kufrah": "kufrah", "aljufra": "jufrah", "al jufrah": "jufrah", "wadi ashshati": "wadi shati", "shati": "wadi shati", "wadi hayaa": "wadi hayaa", "ghadamis": "nalut", "aljfara": "jafara", "jafara": "jafara", "jifarah": "jafara", "zwara": "nuqat khams", "nuqat khams": "nuqat khams", "jabal gharbi": "jabal gharbi", "jabal al gharbi": "jabal gharbi", "jabal akhdar": "jabal akhdar", "jabal al akhdar": "jabal akhdar", "butnan": "butnan", "tobruk": "butnan", "tubruq": "butnan", "sebha": "sabha", "sabhah": "sabha", "ubari": "wadi hayaa", "awbari": "wadi hayaa", "sirt": "sirte", "surt": "sirte", "tarabulus": "tripoli", "khums": "murqub", "misratah": "misrata", "darnah": "derna", "binghazi": "benghazi"},
  "MAR": {"tanger tetouan hoceima": "tanger tetouan hoceima", "tangier tetouan hoceima": "tanger tetouan hoceima", "beni mellal khenifra": "beni mellal khenifra", "draa tafilalet": "draa tafilalet", "fes meknes": "fes meknes", "fez meknes": "fes meknes", "oriental": "oriental", "rabat sale kenitra": "rabat sale kenitra", "souss massa": "souss massa", "casablanca settat": "grand casablanca settat", "marrakech safi": "marrakesh safi", "guelmim oued noun": "guelmim oued noun"},
  "YEM": {"sanaa city": "sanaa city", "amanah asmah": "sanaa city", "amanat al asimah": "sanaa city", "sana": "sana", "sanaa": "sana", "sana governorate": "sana", "sanaa governorate": "sana", "adan": "aden", "hudaydah": "hodeidah", "taizz": "taiz", "dali": "dhale", "hadhramaut": "hadramawt", "sadah": "saada", "marib": "marib", "mareb": "marib", "mahwit": "mahwit", "mahweet": "mahwit", "shabwah": "shabwa", "maharah": "mahrah", "lahj": "lahij", "laheg": "lahij"},
  "AZE": {"absheron": "abseron xizi", "absheron khizi": "abseron xizi", "daglig shirvan": "dagliq sirvan", "ganja qazakh": "gence qazax", "kalbajar lachin": "kelbecer lacin", "lankaran": "lenkeran", "nakhchivan": "naxcivan", "quba khachmaz": "quba xacmaz", "shaki zaqatala": "seki zaqatala", "yukhari karabakh": "yuxari qarabag"},
  "CYP": {"ammohostu": "famagusta", "ammochostos": "famagusta", "famagusta": "famagusta", "kerynia": "kyrenia", "kyrenia": "kyrenia", "larnaka": "larnaca", "larnaca": "larnaca", "lefkosia": "nicosia", "nicosia": "nicosia", "lemesos": "limassol", "limassol": "limassol", "pafos": "paphos", "paphos": "paphos"},
  "CYP_TRNC": {"gazimagusa": "gazimagusa", "famagusta": "gazimagusa", "girne": "girne", "guzelyurt": "guzelyurt", "iskele": "iskele", "lefkosa": "lefkosa", "nicosia": "lefkosa"},
}


def canonical_unit_key (arg0_iso3, arg1_name):
  """Maps a unit name in `arg0_iso3` to a canonical matching key."""
  raw = str(arg1_name or "").strip()
  if arg0_iso3 == "YEM" and raw in ("Amanat Al Asimah", "Sana'a City", "Sanaa City"):
    return "sanaa city"
  k = norm_key(raw)
  al = ADM1_ALIASES.get(arg0_iso3, {})
  return al.get(k, k)


def load_handbook_census_store (arg0_svea_root):
  """Loads and indexes all attested sub-administrative enumerations for Project HANDBOOK."""
  hb = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/HANDBOOK/_shared")
  cc = os.path.join(hb, "_census_cache")
  sub_c = os.path.join(hb, "subadmin_censuses")

  # adm1_series[iso3][canon_key] = { yr: pop }
  # adm2_series[iso3][norm_name] = { yr: pop }
  # adm2_by_parent[(iso3, parent_key, norm_name)] = { yr: pop }
  adm1_series = defaultdict(lambda: defaultdict(dict))
  adm2_series = defaultdict(lambda: defaultdict(dict))
  adm2_by_parent = defaultdict(dict)
  hist_series = {}

  def merge_series (target_dict, key, pops_dict):
    if not key or not pops_dict:
      return
    d = target_dict[key]
    for y, v in pops_dict.items():
      yi = int(y)
      vi = float(v)
      if vi > 0 and yi not in d:
        d[yi] = vi

  # 1. Turkey 1927-2023 provinces & parent-disambiguated districts from pop-stat
  tr_provs, tr_dists_u, tr_dists_bp = _parse_popstat_turkey(cc)
  for k, rec in tr_provs.items():
    merge_series(adm1_series["TUR"], canonical_unit_key("TUR", rec["name"]), rec["pops"])
  for (pk, dk), rec in tr_dists_bp.items():
    merge_series(adm2_by_parent, ("TUR", canonical_unit_key("TUR", pk), dk), rec["pops"])
  for k, rec in tr_dists_u.items():
    merge_series(adm2_series["TUR"], k, rec["pops"])

  # 2. Pre-parsed Statoids multi-year provincial census tables
  st_all = _parse_statoids_tables(cc)
  for iso3, rows in st_all.items():
    for nm, pops in rows:
      ck = canonical_unit_key(iso3, nm)
      merge_series(adm1_series[iso3], ck, pops)

  # 3. CityPopulation multi-year ADM1/ADM2 tables (with parent & Markaz/Kism disambiguation)
  cp_all = _parse_citypop_adm1(cc)
  cp_adm2_counts = defaultdict(int)
  for iso3, recs in cp_all.items():
    for rec in recs:
      if not rec.get("is_adm1"):
        for al in set(rec["aliases"]):
          nk = norm_key(al)
          if nk:
            cp_adm2_counts[(iso3, nk)] += 1
  for iso3, recs in cp_all.items():
    for rec in recs:
      pk = canonical_unit_key(iso3, rec.get("parent") or "") if rec.get("parent") else ""
      st_low = rec.get("status") or ""
      for al in rec["aliases"]:
        if rec.get("is_adm1"):
          ck = canonical_unit_key(iso3, al)
          merge_series(adm1_series[iso3], ck, rec["pops"])
        else:
          nk = norm_key(al)
          if pk and nk:
            merge_series(adm2_by_parent, (iso3, pk, nk), rec["pops"])
            if "markaz" in st_low:
              merge_series(adm2_by_parent, (iso3, pk, f"markz {nk}"), rec["pops"])
              merge_series(adm2_by_parent, (iso3, pk, f"markaz {nk}"), rec["pops"])
            elif "kism" in st_low:
              merge_series(adm2_by_parent, (iso3, pk, f"kesm {nk}"), rec["pops"])
              merge_series(adm2_by_parent, (iso3, pk, f"qism {nk}"), rec["pops"])
              merge_series(adm2_by_parent, (iso3, pk, f"{nk} city"), rec["pops"])
          if cp_adm2_counts.get((iso3, nk), 0) <= 1:
            merge_series(adm2_series[iso3], nk, rec["pops"])
          if iso3 in ("ARE", "BHR", "KWT", "QAT", "OMN", "JOR", "LBN", "ISR", "PSE", "CYP"):
            merge_series(adm1_series[iso3], canonical_unit_key(iso3, al), rec["pops"])

  # 4. Popstat Caucasus & Cyprus / TRNC (separating CYP_TRNC from CYP)
  pop_cc = _parse_popstat_caucasus_cyprus(cc)
  for tag, items in pop_cc.items():
    for k, rec in items.items():
      ck = canonical_unit_key(tag, rec["name"])
      merge_series(adm1_series[tag], ck, rec["pops"])
      if " city" not in k:
        merge_series(adm2_series[tag], norm_key(rec["name"]), rec["pops"])

  # 5. HDX COD-PS recent ADM1 official estimates/censuses
  hdx_all = _parse_hdx_csvs(cc)
  for iso3, rows in hdx_all.items():
    for nm, pops in rows:
      merge_series(adm1_series[iso3], canonical_unit_key(iso3, nm), pops)

  # 5b. Cached Populstat historical provincial archives (MAR 1960/71/82, JOR 1946-94, LBY 1964-95, IRQ 1920-87, SYR, LBN)
  ps_all = _parse_populstat_dir(cc)
  for iso3, rows in ps_all.items():
    for nm, pops in rows:
      merge_series(adm1_series[iso3], canonical_unit_key(iso3, nm), pops)

  # 6. Pre-matched GeoJSON ADM2/ADM1 polygons (strictly filtering out duplicate fuzzy-matched profiles!)
  mod_p = os.path.join(sub_c, "handbook_modern_subadmin_matched.geojson")
  if os.path.exists(mod_p):
    gj = json.load(open(mod_p, "r", encoding="utf-8"))
    prof_counts = defaultdict(int)
    for ft in gj.get("features", []):
      pr = ft.get("properties") or {}
      iso3 = pr.get("iso3") or ""
      pops = pr.get("pops") or {}
      if pops:
        prof_counts[(iso3, json.dumps(pops, sort_keys=True))] += 1
    for ft in gj.get("features", []):
      pr = ft.get("properties") or {}
      iso3 = pr.get("iso3") or ""
      lvl = pr.get("level") or "ADM2"
      nm = pr.get("name") or ""
      pops = pr.get("pops") or {}
      if not pops:
        continue
      if prof_counts.get((iso3, json.dumps(pops, sort_keys=True)), 0) > 1:
        continue
      if lvl == "ADM2":
        if iso3 != "EGY":
          merge_series(adm2_series[iso3], norm_key(nm), pops)
      else:
        merge_series(adm1_series[iso3], canonical_unit_key(iso3, nm), pops)

  # 7. Historical matched GeoJSON (Karpat 1881/1914, Egypt 1882-1947 mudiriyas, Colonial Maghreb 1886-1954, Cyprus 1881-1960, etc.)
  hist_p = os.path.join(sub_c, "handbook_historical_subadmin_matched.geojson")
  if os.path.exists(hist_p):
    gj = json.load(open(hist_p, "r", encoding="utf-8"))
    for ft in gj.get("features", []):
      pr = ft.get("properties") or {}
      nm = pr.get("name") or ""
      pops_map = {int(k): float(v) for k, v in (pr.get("pops") or {}).items()}
      if nm in HISTORICAL_SUBADMIN_TABLES["EGYPT_EARLY_MODERN"]:
        pops_map.update(HISTORICAL_SUBADMIN_TABLES["EGYPT_EARLY_MODERN"][nm])
      hist_series[nm] = {
        "epoch_group": pr.get("epoch_group"),
        "iso3": pr.get("iso3"),
        "pops": pops_map,
        "source": pr.get("source"),
        "geometry": ft.get("geometry"),
      }

  # 7b. French Mandate Syria & Lebanon Interwar States (1920-1945)
  for st_nm, st_pops in HISTORICAL_SUBADMIN_TABLES["SYRIA_MANDATE_STATES"].items():
    merge_series(adm1_series["MAND_SYR"], canonical_unit_key("MAND_SYR", st_nm), st_pops)
  merge_series(adm1_series["MAND_SYR"], canonical_unit_key("MAND_SYR", "Autonomous Sanjak of Alexandretta"), {1923: 186000, 1936: 220000})

  return {
    "adm1": adm1_series,
    "adm2": adm2_series,
    "adm2_by_parent": adm2_by_parent,
    "hist": hist_series,
  }


def interpolate_series (arg0_pops_dict, arg1_year, arg2_max_extrap_years=10):
  """Log-linearly interpolates between bracketing attested census anchors (bounded carry at endpoints)."""
  if not arg0_pops_dict:
    return None, None
  yrs = sorted(arg0_pops_dict.keys())
  if arg1_year in arg0_pops_dict:
    return float(arg0_pops_dict[arg1_year]), int(arg1_year)

  if arg1_year < yrs[0]:
    if (yrs[0] - arg1_year) <= arg2_max_extrap_years:
      return float(arg0_pops_dict[yrs[0]]), int(yrs[0])
    return None, None
  if arg1_year > yrs[-1]:
    if (arg1_year - yrs[-1]) <= arg2_max_extrap_years:
      return float(arg0_pops_dict[yrs[-1]]), int(yrs[-1])
    return None, None

  y0 = max(y for y in yrs if y < arg1_year)
  y1 = min(y for y in yrs if y > arg1_year)
  v0 = float(arg0_pops_dict[y0])
  v1 = float(arg0_pops_dict[y1])
  if v0 <= 0 or v1 <= 0:
    return None, None
  frac = (arg1_year - y0) / float(y1 - y0)
  val = math.exp(math.log(v0) * (1.0 - frac) + math.log(v1) * frac)
  nearest = y0 if (arg1_year - y0) <= (y1 - arg1_year) else y1
  return val, int(nearest)


def lookup_adm1_pop (arg0_store, arg1_iso3, arg2_unit_name, arg3_year, arg4_max_extrap=10):
  """Looks up attested ADM1 census population (interpolated between census years) for `arg2_unit_name`."""
  tbl = arg0_store["adm1"].get(arg1_iso3, {})
  ck = canonical_unit_key(arg1_iso3, arg2_unit_name)
  pops = tbl.get(ck)
  if not pops:
    # Phonetic fallback
    pk = phonetic_key(arg2_unit_name)
    for tk, tv in tbl.items():
      if phonetic_key(tk) == pk and pk:
        pops = tv
        break
  if not pops:
    return None, None
  return interpolate_series(pops, arg3_year, arg4_max_extrap)


def lookup_adm2_pop (arg0_store, arg1_iso3, arg2_unit_name, arg3_year, arg4_max_extrap=10, arg5_parent_name=""):
  """Looks up attested ADM2 census population for `arg2_unit_name` with parent disambiguation."""
  nk = norm_key(arg2_unit_name)
  bp = arg0_store.get("adm2_by_parent", {})
  pops = None
  if arg5_parent_name:
    pk = canonical_unit_key(arg1_iso3, arg5_parent_name)
    raw_low = str(arg2_unit_name or "").lower()
    if "markz" in raw_low or "markaz" in raw_low:
      pops = bp.get((arg1_iso3, pk, f"markz {nk}")) or bp.get((arg1_iso3, pk, f"markaz {nk}"))
    elif any(k in raw_low for k in ("kesm", "kism", "qism", "city")):
      pops = bp.get((arg1_iso3, pk, f"kesm {nk}")) or bp.get((arg1_iso3, pk, f"qism {nk}")) or bp.get((arg1_iso3, pk, f"{nk} city"))
    else:
      pops = bp.get((arg1_iso3, pk, f"markz {nk}")) or bp.get((arg1_iso3, pk, nk))
    if not pops:
      pops = bp.get((arg1_iso3, pk, nk))
    if not pops:
      ph = phonetic_key(arg2_unit_name)
      for (ci, cp, cn), cv in bp.items():
        if ci == arg1_iso3 and cp == pk and phonetic_key(cn) == ph and ph:
          pops = cv
          break
  if not pops:
    tbl = arg0_store["adm2"].get(arg1_iso3, {})
    pops = tbl.get(nk)
    if not pops:
      pk_u = phonetic_key(arg2_unit_name)
      for tk, tv in tbl.items():
        if phonetic_key(tk) == pk_u and pk_u:
          pops = tv
          break
  if not pops:
    return None, None
  return interpolate_series(pops, arg3_year, arg4_max_extrap)

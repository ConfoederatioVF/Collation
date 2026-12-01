"""Historical & modern sub-administrative border-pool builders and census interpolation
helpers for Operation Viscount Project MANDALA (`-200..2026`).
"""

import math
import re
import unicodedata

from shapely.ops import unary_union


def norm_key(arg0_text):
  t = str(arg0_text or "").replace("Đ", "D").replace("đ", "d").replace("\u00d0", "D").replace("\u00f0", "d")
  s = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"[^a-z0-9]+", "", s.lower().strip())


def clean_premodern_name(arg0_text):
  """Normalize Đ/Ð -> D and shorten verbose encyclopedic OHM/atlas descriptions cleanly."""
  t = str(arg0_text or "").replace("Đ", "D").replace("đ", "d").replace("\u00d0", "D").replace("\u00f0", "d")
  s = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii")
  s = re.sub(r"\s+", " ", s).strip()
  # Restore cached atlas/ohm strings where leading Eth/Đ had already been stripped
  s = re.sub(r"\bai\s+(Co\s+Viet|Viet|Nam|Ngu)\b", r"Dai \1", s)
  s = re.sub(r"^ac\s+khu\b", "Dac khu", s)
  sl = s.lower()
  if "great meng" in sl and "nanzhao" in sl:
    return "Nanzhao (Great Meng)"
  if "chi tu kingdom" in sl:
    return "Chi Tu Kingdom"
  if "idjang refers to" in sl or ("idjang" in sl and "batanes" in sl):
    return "Idjang (Batanes)"
  if "southern qi" in sl and len(s) > 36:
    return "Southern Qi"
  if len(s) > 48:
    for sep in (" refers to ", " designates ", ", officially ", ", designated ", ", recorded ", ", historically "):
      if sep in s:
        s = s.split(sep)[0].strip()
        break
    if len(s) > 52:
      s = s[:49].rsplit(" ", 1)[0].strip()
  return s


def interp_series(arg0_series, arg1_yr, arg2_min_rate=-0.015, arg3_max_rate=0.032):
  """Exact census value at anchor year; log-linear CAGR interpolation between anchors; bounded projection."""
  if not arg0_series:
    return None
  pts = sorted((int(k), float(v)) for k, v in arg0_series.items() if v is not None and float(v) > 0)
  if not pts:
    return None
  y = int(arg1_yr)
  for ky, kv in pts:
    if ky == y:
      return kv
  if y < pts[0][0]:
    if len(pts) == 1:
      return pts[0][1]
    y0, p0 = pts[0]
    y1, p1 = pts[1]
    rate = max(arg2_min_rate, min(arg3_max_rate, math.log(p1 / p0) / max(1, y1 - y0)))
    return p0 * math.exp(rate * (y - y0))
  if y > pts[-1][0]:
    if len(pts) == 1:
      return pts[-1][1]
    y0, p0 = pts[-2]
    y1, p1 = pts[-1]
    rate = max(arg2_min_rate, min(arg3_max_rate, math.log(p1 / p0) / max(1, y1 - y0)))
    return p1 * math.exp(rate * (y - y1))
  for i in range(len(pts) - 1):
    y0, p0 = pts[i]
    y1, p1 = pts[i + 1]
    if y0 < y < y1:
      t = (y - y0) / (y1 - y0)
      return p0 * ((p1 / p0) ** t)
  return None


def union_geoms(arg0_list):
  gs = [g for g in arg0_list if g is not None and not g.is_empty]
  if not gs:
    return None
  u = unary_union(gs)
  return u.buffer(0) if not u.is_valid else u


def lookup_norm(arg0_dict, arg1_name):
  if arg1_name in arg0_dict:
    return arg0_dict[arg1_name]
  nk = norm_key(arg1_name)
  for k, v in arg0_dict.items():
    if norm_key(k) == nk:
      return v
  return None


def build_country_macro_geoms(arg0_geoms):
  """Builds clean macro-country & historical sub-regional geometries from modern_geoms."""
  gb = arg0_geoms["gb_adm1"]
  ne = arg0_geoms["ne_adm1"]

  # Clean Myanmar 15 states/regions (14 from NE + Naypyidaw split cleanly via mmr_adm3)
  mm_npt = union_geoms([v["geometry"] for v in arg0_geoms["mmr_adm3"].values() if v["region"] == "Naypyidaw Union Territory"])
  mm_adm1 = {}
  for nm, g in ne["Myanmar"].items():
    if nm == "Mandalay" and mm_npt is not None:
      mm_adm1["Mandalay"] = g.difference(mm_npt).buffer(0)
    else:
      mm_adm1[nm] = g
  if mm_npt is not None:
    mm_adm1["Naypyidaw"] = mm_npt

  # Clean Timor-Leste 13/14 municipalities (split Atauro Island from Dili for 2022+)
  tls_adm1 = dict(gb["TLS"])
  dili_g = tls_adm1.get("Dili")
  atauro_g = None
  if dili_g is not None and dili_g.geom_type == "MultiPolygon":
    north_parts = [p for p in dili_g.geoms if p.centroid.y > -8.35]
    south_parts = [p for p in dili_g.geoms if p.centroid.y <= -8.35]
    if north_parts and south_parts:
      atauro_g = union_geoms(north_parts)
      tls_adm1["Dili_main"] = union_geoms(south_parts)
      tls_adm1["Atauro"] = atauro_g

  # Clean Vietnam Ha Tay vs Ha Noi from vnm_adm2 (restrict strictly to adm1 == "Ha Noi")
  ha_tay_districts = {
    norm_key(x) for x in (
      "ba vi", "chuong my", "dan phuong", "hoai duc", "my duc", "phu xuyen", "phuc tho",
      "quoc oai", "thach that", "thanh oai", "thuong tin", "ung hoa", "ha dong", "son tay",
    )
  }
  vnm_ha_tay = union_geoms([
    v["geometry"] for k, v in arg0_geoms["vnm_adm2"].items()
    if v.get("adm1") == "Ha Noi" and norm_key(v.get("raw_name", k)) in ha_tay_districts
  ])
  vnm_hanoi_old = None
  if vnm_ha_tay is not None and "Ha Noi" in gb["VNM"]:
    vnm_hanoi_old = gb["VNM"]["Ha Noi"].difference(vnm_ha_tay).buffer(0)

  # Clean Philippines provinces (82 base pre-2023 + 2023+ Maguindanao del Norte/Sur)
  phl_provs = {}
  phl_mag_split = {}
  ncr_parts = []
  for k, g in arg0_geoms["phl_adm2"].items():
    if k in ("Maguindanao del Norte", "Maguindanao del Sur"):
      phl_mag_split[k] = g
    elif k.startswith("NCR"):
      ncr_parts.append(g)
    elif k == "City of Isabela":
      phl_provs["Basilan"] = union_geoms([phl_provs.get("Basilan"), g])
    elif k == "Cotabato City":
      phl_provs["Maguindanao"] = union_geoms([phl_provs.get("Maguindanao"), g])
    else:
      phl_provs[k] = union_geoms([phl_provs.get(k), g])
  if ncr_parts:
    phl_provs["Metro Manila"] = union_geoms(ncr_parts)

  # Singapore whole city-state
  sgp_whole = union_geoms(list(gb["SGP"].values()))

  return {
    "IDN": gb["IDN"],
    "MMR": mm_adm1,
    "MMR_NPT": mm_npt,
    "THA": gb["THA"],
    "VNM": gb["VNM"],
    "VNM_HATAY": vnm_ha_tay,
    "VNM_HANOI_OLD": vnm_hanoi_old,
    "KHM": gb["KHM"],
    "LAO": gb["LAO"],
    "MYS": gb["MYS"],
    "SGP": sgp_whole,
    "BRN": gb["BRN"],
    "TLS": tls_adm1,
    "PHL": phl_provs,
    "PHL_MAG_2023": phl_mag_split,
    "COUNTRIES": {
      "Myanmar": union_geoms(list(mm_adm1.values())),
      "Thailand": union_geoms(list(gb["THA"].values())),
      "Vietnam": union_geoms(list(gb["VNM"].values())),
      "Cambodia": union_geoms(list(gb["KHM"].values())),
      "Laos": union_geoms(list(gb["LAO"].values())),
      "Malaysia": union_geoms(list(gb["MYS"].values())),
      "Singapore": sgp_whole,
      "Brunei": union_geoms(list(gb["BRN"].values())),
      "TimorLeste": union_geoms(list(gb["TLS"].values())),
      "Philippines": union_geoms(list(phl_provs.values())),
      "Indonesia": union_geoms(list(gb["IDN"].values())),
    },
  }


def build_premodern_year(arg0_yr, arg1_atlas, arg2_ohm, arg3_macro, arg4_vt=None):
  """Builds `-200..1860` contemporaneous HGIS units from OHM + atlas_dejure + atlas_defacto + attested subdivisions."""
  yr = int(arg0_yr)
  units = []

  # 1. Collect active OHM features at year `yr` (preferring higher admin_level specificity, e.g. 3/4 over 2)
  ohm_active = [f for f in arg2_ohm if f["start_year"] <= yr <= f["end_year"]]
  # Sort so lower admin_level (2) draws first and higher specificity (3,4,5) overlays on top
  ohm_active.sort(key=lambda f: (int(f["admin_level"] or 2), -f["area"]))

  # 2. Collect active atlas_dejure & atlas_defacto polities
  def get_active(layer_name):
    res = []
    for p in arg1_atlas[layer_name]:
      cur = None
      for ky, kg in p["keyframes"]:
        if ky <= yr:
          cur = kg
        else:
          break
      if cur is not None and not cur.is_empty and cur.area > 0.01:
        res.append({"name": p["name"], "geometry": cur, "area": cur.area})
    res.sort(key=lambda x: x["area"], reverse=True)
    return res

  defacto = get_active("atlas_defacto")
  dejure = get_active("atlas_dejure")

  # Painter order: atlas_defacto (z=1 fallback) -> atlas_dejure -> OHM (highest HGIS fidelity)
  # Subdivide large monolithic empires into attested historical provinces where applicable
  def maybe_subdivide(name, geom, src_tag):
    nl = name.lower()
    out = []
    # Han / Tang Jiaozhi-Annam commanderies in Vietnam (0..900 AD)
    if 0 <= yr <= 900 and ("han " in nl or "tang" in nl or "protectorate general to pacify the south" in nl or "jin " in nl or "liang" in nl or "sui" in nl):
      vnm = arg3_macro["VNM"]
      rrd = union_geoms([vnm.get(k) for k in ("Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien")])
      tnt = union_geoms([vnm.get(k) for k in ("Thanh Hoa", "Nghe An", "Ha Tinh")])
      rinan = union_geoms([vnm.get(k) for k in ("Quang Binh", "Quang Tri", "Thua Thien Hue")])
      for sub_nm, sub_g in [("Jiaozhi Commandery (Giao Chi)", rrd), ("Jiuzhen Commandery (Cuu Chan)", tnt), ("Rinan Commandery (Nhat Nam)", rinan)]:
        if sub_g is not None:
          inter = geom.intersection(sub_g).buffer(0)
          if not inter.is_empty and inter.area > 0.05:
            out.append((sub_nm, inter, src_tag, "border_pool_reconstructed"))
      if out:
        return out

    # Dai Viet provinces (1000..1860)
    if 1000 <= yr <= 1860 and ("dai viet" in nl or "dai co viet" in nl or "nguyen" in nl or "trinh" in nl):
      vnm = arg3_macro["VNM"]
      rrd = union_geoms([vnm.get(k) for k in ("Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien")])
      tnt = union_geoms([vnm.get(k) for k in ("Thanh Hoa", "Nghe An", "Ha Tinh")])
      thuan = union_geoms([vnm.get(k) for k in ("Quang Binh", "Quang Tri", "Thua Thien Hue", "Da Nang", "Quang Nam", "Quang Ngai", "Binh Dinh", "Phu Yen", "Khanh Hoa", "Ninh Thuan", "Binh Thuan", "Kon Tum", "Gia Lai", "Dak Lak", "Dak Nong", "Lam Dong")])
      nambo = union_geoms([vnm.get(k) for k in ("Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh", "Ba Ria-Vung Tau", "Long An", "Tien Giang", "Ben Tre", "Tra Vinh", "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho", "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau")])
      zones = [
        ("Tonkin / Thang Long Core (Bac Ky)", rrd),
        ("Thanh-Nghe-Tinh Marches", tnt),
        ("Thuan-Quang / Hue Domain (Trung Ky)", thuan),
        ("Gia Dinh / Mekong Delta (Nam Ky)", nambo),
      ]
      for sub_nm, sub_g in zones:
        if sub_g is not None:
          inter = geom.intersection(sub_g).buffer(0)
          if not inter.is_empty and inter.area > 0.08:
            out.append((sub_nm, inter, src_tag, "border_pool_reconstructed"))
      if len(out) >= 2:
        return out

    # Khmer Empire (900..1300) hydraulic basins
    if 900 <= yr <= 1300 and "khmer" in nl and geom.area > 12.0:
      khm = arg3_macro["KHM"]
      tha = arg3_macro["THA"]
      tonle = union_geoms([khm.get(k) for k in ("Siem Reap", "Bantey Meanchey", "Oddar Meanchey", "Preah Vihear", "Kampong Thom", "Battambang", "Pailin", "Pursat")])
      lower_mk = union_geoms([khm.get(k) for k in ("Phnom Penh", "Kandal", "Takeo", "Prey Veng", "Svay Rieng", "Kampong Cham", "Tbong Khmum", "Kampong Chhnang", "Kampong Speu", "Kampot", "Kep", "Koh Kong", "Preah Sihanouk", "Kratie", "Stung Treng", "Mondulkiri", "Ratanakiri Province")])
      khorat = union_geoms([tha.get(k) for k in ("Nakhon Ratchasima Province", "Buri Ram Province", "Surin Province", "Si Sa Ket Province", "Ubon Ratchathani Province", "Chaiyaphum Province", "Khon Kaen Province", "Roi Et Province", "Maha Sarakham Province")])
      for sub_nm, sub_g in [("Angkor & Tonle Sap Core", tonle), ("Lower Mekong & Sambor", lower_mk), ("Phimai / Khorat Viceroyalty", khorat)]:
        if sub_g is not None:
          inter = geom.intersection(sub_g).buffer(0)
          if not inter.is_empty and inter.area > 0.1:
            out.append((sub_nm, inter, src_tag, "border_pool_reconstructed"))
      if len(out) >= 2:
        return out

    # Pagan / Toungoo / Konbaung Burma (1000..1860)
    if 1000 <= yr <= 1860 and any(k in nl for k in ("pagan", "toungoo", "taungoo", "konbaung", "ava")) and geom.area > 10.0:
      mm = arg3_macro["MMR"]
      upper = union_geoms([mm.get(k) for k in ("Mandalay", "Sagaing", "Magway", "Naypyidaw", "Kachin", "Chin")])
      lower = union_geoms([mm.get(k) for k in ("Yangon", "Bago", "Ayeyarwady", "Mon", "Kayin", "Tanintharyi")])
      shan = union_geoms([mm.get(k) for k in ("Shan", "Kayah")])
      for sub_nm, sub_g in [("Upper Burma Dry Zone (Pagan-Ava)", upper), ("Lower Burma & Pegu-Martaban", lower), ("Shan Tributary Principalities", shan)]:
        if sub_g is not None:
          inter = geom.intersection(sub_g).buffer(0)
          if not inter.is_empty and inter.area > 0.1:
            out.append((sub_nm, inter, src_tag, "border_pool_reconstructed"))
      if len(out) >= 2:
        return out

    # Majapahit / Mataram (1300..1800) Java sub-regions
    if 1300 <= yr <= 1800 and any(k in nl for k in ("majapahit", "mataram")) and geom.area > 5.0:
      idn = arg3_macro["IDN"]
      for sub_nm, ks in [
        ("East Java Core", ("East Java",)),
        ("Central Java & Vorstenlanden", ("Central Java", "Special Region of Yogyakarta")),
        ("West Java / Sunda", ("West Java", "Banten", "Jakarta Special Capital Region")),
        ("Bali Principality", ("Bali",)),
      ]:
        sub_g = union_geoms([idn.get(k) for k in ks])
        if sub_g is not None:
          inter = geom.intersection(sub_g).buffer(0)
          if not inter.is_empty and inter.area > 0.05:
            out.append((f"{name} - {sub_nm}", inter, src_tag, "border_pool_reconstructed"))
      if len(out) >= 2:
        return out

    return [(name, geom, src_tag, "primary_hgis" if "ohm" in src_tag else "border_pool_reconstructed")]

  raw_layers = []
  for p in defacto:
    raw_layers.append((p["name"], p["geometry"], "atlas_defacto_hgis"))
  for p in dejure:
    raw_layers.append((p["name"], p["geometry"], "atlas_dejure_hgis"))
  for f in ohm_active:
    raw_layers.append((f["name"], f["geometry"], "ohm_hgis"))

  seen_names = {}
  java_union = None
  if 1815 <= yr <= 1860:
    idn = arg3_macro["IDN"]
    java_union = union_geoms([idn.get(k) for k in ("Banten", "Jakarta Special Capital Region", "West Java", "Central Java", "Special Region of Yogyakarta", "East Java")])

  for nm, geom, src in raw_layers:
    for sub_nm, sub_g, sub_src, bsrc in maybe_subdivide(nm, geom, src):
      clean_nm = clean_premodern_name(sub_nm)
      if not clean_nm or len(clean_nm) < 2:
        continue
      # When Raffles 1815+ Java residencies are active, clip away unenumerated OHM/atlas overlays on Java
      # so e.g. Yogyakarta Sultanate (null) never overwrites the 500k Yogyakarta Residency
      if java_union is not None and sub_g is not None and not sub_g.is_empty:
        if any(k in clean_nm.lower() for k in ("yogyakarta", "jogjakarta", "surakarta", "java", "mataram", "banten", "cirebon", "dutch east indies")):
          sub_g = sub_g.difference(java_union.buffer(0.02)).buffer(0)
          if sub_g.is_empty or sub_g.area < 0.05:
            continue
      seen_names[clean_nm] = {
        "code": norm_key(clean_nm)[:24] or "unit",
        "name": clean_nm,
        "population": None,
        "source": sub_src,
        "source_year": yr,
        "border_source": bsrc,
        "geometry": sub_g,
        "is_island": any(k in clean_nm.lower() for k in ("singapura", "tidore", "ternate", "bali", "sulu", "timor", "banda", "ambon", "condore", "penang", "bach long", "tondo", "namayan", "maynila", "cebu", "butuan", "madja-as")),
        "is_city_state": any(k in clean_nm.lower() for k in ("singapura", "tondo", "namayan", "kingdom of kedah", "maynila")),
      }

  # Add Raffles 1815 Java Residencies ONLY from 1815..1860 (never retroactive to 1810!)
  if 1815 <= yr <= 1860:
    vt_regs = {u["name"]: u["geometry"] for u in (arg4_vt or []) if u.get("key", "").startswith("JAVA::")}
    raffles_map = [
      ("Bantam Residency", ("Serang", "Pandeglang", "Lebak"), 231604),
      ("Batavia & Buitenzorg Residency", ("Batavia", "Meester Cornelis", "Buitenzorg", "Krawang"), 332015),
      ("Preanger Regency", ("Bandoeng", "Tjiandjoer", "Soekaboemi", "Soemedang", "Garoet", "Tasikmalaja", "Tjiamis"), 727154),
      ("Cheribon Residency", ("Cheribon", "Indramajoe", "Madjalengka", "Koeningan"), 292934),
      ("Tegal Residency", ("Tegal", "Brebes", "Pemalang"), 403852),
      ("Pekalongan Residency", ("Pekalongan", "Batang"), 232226),
      ("Semarang Residency", ("Semarang", "Kendal", "Demak", "Grobogan"), 612027),
      ("Kedu & Bagelen Residencies", ("Magelang", "Temanggoeng", "Wonosobo", "Poerworedjo", "Koetoardjo", "Keboemen", "Karanganjar"), 354377),
      ("Yogyakarta Residency (Sultanate)", ("Jogjakarta", "Bantoel", "Goenoengkidoel", "Koelonprogo", "Adikarto"), 500000),
      ("Surakarta & Mancanegara (Sunanate)", ("Soerakarta", "Klaten", "Bojolali", "Sragen", "Wonogiri", "Kotta mangkoenegaran", "Banjoemas", "Poerwokerto", "Poerbalingga", "Tjilatjap", "Bandjarnegara", "Madioen", "Magetan", "Ngawi", "Ponorogo", "Patjitan", "Kediri", "Toeloengagoeng", "Trenggalek", "Blitar", "Ngandjoek"), 392887),
      ("Japara Residency", ("Japara", "Pati", "Koedoes"), 105580),
      ("Rembang Residency", ("Rembang", "Blora", "Toeban", "Bodjonegoro"), 162421),
      ("Gresik Residency", ("Grisee", "Lamongan"), 115806),
      ("Surabaya Residency", ("Soerabaia", "Sidoardjo", "Modjokerto", "Djombang"), 312975),
      ("Pasuruan Residency", ("Pasoeroean", "Bangil", "Malang"), 109882),
      ("Probolinggo & Besuki Residencies", ("Probolinggo", "Kraksaan", "Loemadjang", "Bondowoso", "Panaroekan", "Djember"), 105789),
      ("Banyuwangi Residency", ("Banjoewangi",), 9192),
      ("Bangkalan Residency (West Madura)", ("Bangkalan", "Sampang"), 95235),
      ("Sumenep Residency (East Madura)", ("Soemenep", "Pamekasan"), 123424),
    ]
    scale = math.exp(0.014 * (yr - 1815))
    for rnm, reg_names, p1815 in raffles_map:
      rg = union_geoms([vt_regs.get(rn) for rn in reg_names])
      if rg is not None:
        seen_names[rnm] = {
          "code": norm_key(rnm)[:24],
          "name": rnm,
          "population": round(p1815 * scale, 2),
          "source": "raffles_history_of_java_1815",
          "source_year": 1815 if yr <= 1825 else yr,
          "border_source": "border_pool_reconstructed",
          "geometry": rg,
          "is_island": "Madura" in rnm,
          "is_city_state": any(x in rnm for x in ("Batavia", "Yogyakarta", "Surakarta")),
        }

  # Add Spanish Philippines macro-provinces for 1600..1860 (unenumerated pre-1877)
  if 1600 <= yr <= 1860:
    phl = arg3_macro["PHL"]
    sp_luzon = union_geoms([g for k, g in phl.items() if k in {
      "Metro Manila", "Rizal", "Cavite", "Laguna", "Batangas", "Quezon", "Bulacan", "Pampanga",
      "Tarlac", "Nueva Ecija", "Bataan", "Zambales", "Pangasinan", "La Union", "Ilocos Sur",
      "Ilocos Norte", "Abra", "Cagayan", "Isabela", "Nueva Vizcaya", "Camarines Norte",
      "Camarines Sur", "Albay", "Sorsogon", "Catanduanes", "Marinduque", "Mindoro Occidental",
      "Occidental Mindoro", "Oriental Mindoro", "Aurora", "Quirino", "Benguet", "Ifugao",
      "Mountain Province", "Kalinga", "Apayao", "Batanes", "Romblon", "Masbate", "Palawan",
    }])
    sp_visayas = union_geoms([g for k, g in phl.items() if k in {
      "Cebu", "Bohol", "Negros Occidental", "Negros Oriental", "Siquijor", "Iloilo", "Capiz",
      "Aklan", "Antique", "Guimaras", "Leyte", "Southern Leyte", "Biliran", "Samar",
      "Eastern Samar", "Northern Samar",
    }])
    if sp_luzon is not None:
      seen_names["Spanish Captaincy of Luzon"] = {
        "code": "sp_luzon",
        "name": "Spanish Captaincy of Luzon",
        "population": None,
        "source": "ohm_spanish_philippines_hgis",
        "source_year": yr,
        "border_source": "border_pool_reconstructed",
        "geometry": sp_luzon,
        "is_island": True,
        "is_city_state": False,
      }
    if sp_visayas is not None:
      seen_names["Spanish Provinces of the Visayas"] = {
        "code": "sp_visayas",
        "name": "Spanish Provinces of the Visayas",
        "population": None,
        "source": "ohm_spanish_philippines_hgis",
        "source_year": yr,
        "border_source": "border_pool_reconstructed",
        "geometry": sp_visayas,
        "is_island": True,
        "is_city_state": False,
      }

  units = list(seen_names.values())
  for idx, u in enumerate(units, 1):
    u["id"] = idx
  return units


def build_burma_1931_districts(arg0_geoms, arg1_enums, arg2_yr):
  """Builds all 40 British Burma districts/states (1920, 1930, 1940) from 328 townships."""
  mm3 = arg0_geoms["mmr_adm3"]
  # Map modern (region, district) -> 1931 Census District name
  dist_map = {
    ("Rakhine State", "Sittwe"): "Akyab",
    ("Rakhine State", "Maungdaw"): "Akyab",
    ("Rakhine State", "Mrauk-U"): "Akyab",
    ("Rakhine State", "Kyaukpyu"): "Kyaukpyu",
    ("Rakhine State", "Thandwe"): "Sandoway",
    ("Yangon Region", "West Yangon(Downtown)"): "Rangoon City",
    ("Yangon Region", "East Yangon"): "Rangoon City",
    ("Yangon Region", "North Yangon"): "Insein",
    ("Yangon Region", "South Yangon"): "Hanthawaddy",
    ("Bago Region", "Bago"): "Pegu",
    ("Bago Region", "Thayarwady"): "Tharrawaddy",
    ("Bago Region", "Pyay"): "Prome",
    ("Bago Region", "Taungoo"): "Toungoo",
    ("Ayeyarwady Region", "Pathein"): "Bassein",
    ("Ayeyarwady Region", "Hinthada"): "Henzada",
    ("Ayeyarwady Region", "Myaungmya"): "Myaungmya",
    ("Ayeyarwady Region", "Labutta"): "Myaungmya",
    ("Ayeyarwady Region", "Ma-ubin"): "Maubin",
    ("Ayeyarwady Region", "Pyapon"): "Pyapon",
    ("Kayin State", "Hpapun"): "Salween",
    ("Kayin State", "Hpa-an"): "Thaton",
    ("Kayin State", "Kawkareik"): "Amherst",
    ("Kayin State", "Myawaddy"): "Amherst",
    ("Mon State", "Thaton"): "Thaton",
    ("Mon State", "Mawlamyine"): "Amherst",
    ("Tanintharyi Region", "Dawei"): "Tavoy",
    ("Tanintharyi Region", "Myeik"): "Mergui",
    ("Tanintharyi Region", "Kawthoung"): "Mergui",
    ("Magway Region", "Thayet"): "Thayetmyo",
    ("Magway Region", "Minbu"): "Minbu",
    ("Magway Region", "Magway"): "Magwe",
    ("Magway Region", "Pakokku"): "Pakokku",
    ("Magway Region", "Gangaw"): "Pakokku",
    ("Chin State", "Falam"): "Chin Hills",
    ("Chin State", "Hakha"): "Chin Hills",
    ("Chin State", "Mindat"): "Chin Hills",
    ("Mandalay Region", "Mandalay"): "Mandalay",
    ("Mandalay Region", "Pyinoolwin"): "Mandalay",
    ("Mandalay Region", "Kyaukse"): "Kyaukse",
    ("Mandalay Region", "Meiktila"): "Meiktila",
    ("Mandalay Region", "Myingyan"): "Myingyan",
    ("Mandalay Region", "Nyaung-U"): "Myingyan",
    ("Mandalay Region", "Yamethin"): "Yamethin",
    ("Naypyidaw Union Territory", "Dekkhina(South Naypyidaw)"): "Yamethin",
    ("Naypyidaw Union Territory", "Ottara(North Naypyidaw)"): "Yamethin",
    ("Sagaing Region", "Sagaing"): "Sagaing",
    ("Sagaing Region", "Monywa"): "Lower Chindwin",
    ("Sagaing Region", "Yinmabin"): "Lower Chindwin",
    ("Sagaing Region", "Shwebo"): "Shwebo",
    ("Sagaing Region", "Kanbalu"): "Shwebo",
    ("Sagaing Region", "Katha"): "Katha",
    ("Sagaing Region", "Kale"): "Upper Chindwin",
    ("Sagaing Region", "Mawlaik"): "Upper Chindwin",
    ("Sagaing Region", "Tamu"): "Upper Chindwin",
    ("Sagaing Region", "Hkamti"): "Upper Chindwin",
    ("Kachin State", "Bhamo"): "Bhamo",
    ("Kachin State", "Myitkyina"): "Myitkyina",
    ("Kachin State", "Putao"): "Myitkyina",
    ("Kachin State", "Mohnyin"): "Katha",
    ("Kayah State", "Loikaw"): "Karenni",
    ("Kayah State", "Bawlakhe"): "Karenni",
    ("Shan State", "Lashio"): "Northern Shan States",
    ("Shan State", "Kyaukme"): "Northern Shan States",
    ("Shan State", "Mu Se"): "Northern Shan States",
    ("Shan State", "Kunlong"): "Northern Shan States",
    ("Shan State", "Laukkaing"): "Northern Shan States",
    ("Shan State", "Hopang"): "Northern Shan States",
    ("Shan State", "Matman"): "Northern Shan States",
    ("Shan State", "Mongmit"): "Northern Shan States",
    ("Shan State", "Kengtung"): "Southern Shan States",
    ("Shan State", "Mong Hpayak"): "Southern Shan States",
    ("Shan State", "Mong Hsat"): "Southern Shan States",
    ("Shan State", "Tachileik"): "Southern Shan States",
    ("Shan State", "Taunggyi"): "Southern Shan States",
    ("Shan State", "Loilen"): "Southern Shan States",
    ("Shan State", "Langkho"): "Southern Shan States",
  }
  twn_map = {
    "Paletwa": "Hill District of Arakan",
    "Paukkhaung": "Prome",
    "Phyu": "Toungoo",
    "Thayarwady": "Tharrawaddy",
    "Mogoke": "Katha",
    "Taungtha": "Myingyan",
    "Oke Ta Ra Thi Ri": "Yamethin",
    "Zay Yar Thi Ri": "Yamethin",
    "Poke Ba Thi Ri": "Yamethin",
    "Det Khi Na Thi Ri": "Yamethin",
    "Aungmyaythazan": "Mandalay",
    "Mahaaungmyay": "Mandalay",
    "Pyigyitagon": "Mandalay",
    "Munaung": "Kyaukpyu",
    "Gwa": "Sandoway",
    "Kangyidaunt": "Bassein",
    "Yegyi": "Bassein",
    "Danubyu": "Maubin",
    "Hlaingbwe": "Thaton",
    "Yinmarbin": "Lower Chindwin",
    "Ngazun": "Sagaing",
    "Lay Shi": "Upper Chindwin",
    "Thantlang": "Chin Hills",
    "Tedim": "Chin Hills",
    "Nawngmun": "Myitkyina",
    "Khaunglanhpu": "Myitkyina",
    "Tsawlaw": "Myitkyina",
    "Bawlake": "Karenni",
    "Chauk": "Magwe",
    "Hseni": "Northern Shan States",
    "Namhkan": "Northern Shan States",
    "Manton": "Northern Shan States",
    "Narphan": "Northern Shan States",
    "Pangsang": "Northern Shan States",
    "Pindaya": "Southern Shan States",
    "Mongton": "Southern Shan States",
    "Mongkaing": "Southern Shan States",
    "Monghpyak": "Southern Shan States",
    "Twantay": "Hanthawaddy",
    "Dagon Myothit (North)": "Rangoon City",
    "Dagon Myothit (East)": "Rangoon City",
    "Dagon Myothit (South)": "Rangoon City",
    "Dagon Myothit (Seikkan)": "Rangoon City",
    "Botahtaung": "Rangoon City",
    "Mayangone": "Rangoon City",
    "Kyeemyindaing": "Rangoon City",
    "Mingalartaungnyunt": "Rangoon City",
    "Ahlone": "Rangoon City",
    "Shwepyithar": "Rangoon City",
    "Kamaryut": "Rangoon City",
    "Seikgyikanaungto": "Rangoon City",
    "Hlaingtharya": "Rangoon City",
  }
  by_dist = {}
  for tnm, info in mm3.items():
    reg, md = info["region"], info["district"]
    if tnm in twn_map:
      d1931 = twn_map[tnm]
    elif (reg, md) in dist_map:
      d1931 = dist_map[(reg, md)]
    elif reg.startswith("Shan"):
      d1931 = "Southern Shan States"
    else:
      raise ValueError(f"Unmapped Burma 1931 township: {(tnm, reg, md)}")
    by_dist.setdefault(d1931, []).append(info["geometry"])

  d21 = arg1_enums["myanmar"]["burma_1921_1931"]["districts"]["1921"]
  d31 = arg1_enums["myanmar"]["burma_1921_1931"]["districts"]["1931"]
  out = []
  for dname, gs in sorted(by_dist.items()):
    ug = union_geoms(gs)
    if ug is None:
      continue
    series = {}
    if dname in d21:
      series[1921] = d21[dname]
    if dname in d31:
      series[1931] = d31[dname]
    # 1941 total Burma grew 14.7% over 1931 -> bounded extrapolation at yr=1940
    pop = interp_series(series, arg2_yr, 0.0, 0.022)
    out.append({
      "name": f"{dname} (Burma)",
      "code": f"mm31_{norm_key(dname)}",
      "population": pop,
      "source": "census_of_india_burma_1921_1931",
      "source_year": 1931 if arg2_yr in (1930, 1931) else (1921 if arg2_yr == 1920 else arg2_yr),
      "border_source": "border_pool_reconstructed",
      "geometry": ug,
      "is_island": False,
      "is_city_state": (dname == "Rangoon City"),
    })
  return out


def build_colonial_era_year(arg0_yr, arg1_geoms, arg2_macro, arg3_vt, arg4_enums):
  """Builds 1870..1940 colonial-era sub-administrative divisions across all 11 MANDALA countries."""
  yr = int(arg0_yr)
  units = []

  # 1. British Burma (1870-1940)
  mm = arg2_macro["MMR"]
  if yr in (1870, 1880):
    lb_arakan = mm["Rakhine"]
    lb_pegu = union_geoms([mm["Yangon"], mm["Bago"]])
    lb_irra = mm["Ayeyarwady"]
    lb_tenas = union_geoms([mm["Mon"], mm["Kayin"], mm["Tanintharyi"]])
    ub_konbaung = union_geoms([mm["Mandalay"], mm["Naypyidaw"], mm["Sagaing"], mm["Magway"], mm["Kachin"], mm["Chin"]])
    ub_shan = union_geoms([mm["Shan"], mm["Kayah"]])
    scale = (2747148 / 3736771) if yr == 1870 else 1.0
    # 1881 Lower Burma proportions from 1891 divisions scaled to 3,736,771
    lb_divs = [
      ("Arakan Division (British Burma)", lb_arakan, 587000 * scale),
      ("Pegu Division (British Burma)", lb_pegu, 1218000 * scale),
      ("Irrawaddy Division (British Burma)", lb_irra, 1161000 * scale),
      ("Tenasserim Division (British Burma)", lb_tenas, 770771 * scale),
    ]
    for nm, g, pop in lb_divs:
      units.append({"name": nm, "code": norm_key(nm)[:20], "population": pop, "source": f"census_of_india_burma_{yr}", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": g, "is_island": False, "is_city_state": False})
    units.append({"name": "Konbaung Kingdom (Upper Burma)", "code": "konbaung_ub", "population": None, "source": "konbaung_royal_territory", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": ub_konbaung, "is_island": False, "is_city_state": False})
    units.append({"name": "Shan & Karenni Principalities", "code": "shan_karenni", "population": None, "source": "shan_sawbwa_territory", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": ub_shan, "is_island": False, "is_city_state": False})
  elif yr in (1890, 1900, 1910):
    div_geoms = [
      ("Arakan Division", mm["Rakhine"]),
      ("Pegu Division", union_geoms([mm["Yangon"], mm["Bago"]])),
      ("Irrawaddy Division", mm["Ayeyarwady"]),
      ("Tenasserim Division", union_geoms([mm["Mon"], mm["Kayin"], mm["Tanintharyi"]])),
      ("Magwe Division", union_geoms([mm["Magway"], mm["Chin"]])),
      ("Mandalay Division", union_geoms([mm["Mandalay"], mm["Naypyidaw"]])),
      ("Sagaing Division", union_geoms([mm["Sagaing"], mm["Kachin"]])),
      ("Federated Shan States", union_geoms([mm["Shan"], mm["Kayah"]])),
    ]
    ci_divs = arg4_enums["myanmar"]["census_of_india_divisions"]
    for dnm, dg in div_geoms:
      ser = {}
      for cy in (1891, 1901, 1911):
        if dnm in ci_divs[str(cy)]:
          ser[cy] = ci_divs[str(cy)][dnm]
      pop = interp_series(ser, yr) if ser else None
      units.append({"name": f"{dnm} (Burma)", "code": f"mm_{norm_key(dnm)}", "population": pop, "source": "census_of_india_burma_1891_1911", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": dg, "is_island": False, "is_city_state": False})
  else:
    units.extend(build_burma_1931_districts(arg1_geoms, arg4_enums, yr))

  # 2. Dutch East Indies (1870-1940) using Volkstelling 1930 geometries & series
  # Dissolve Java into its 5 historical provincial groups (West Java, Midden-Java, Jogjakarta, Soerakarta, Oost-Java) + 18 Outer Island residencies (excl. WNG)
  # Wait: for 1920..1940, keep Java regencies where >=4 px OR 5 Java provinces + 18 Outer Island gewesten?
  # Even better: keep ALL 18 Outer Island gewesten + all Java regencies >=4px (merged into 17 Java residencies/regencies)!
  # Actually, grouping the 87 Java regencies into ~20 historical Java Residencies gives crisp regional granularity AND zero tiny slivers!
  vt_by_group = {}
  for u in arg3_vt:
    if u["key"].startswith("JAVA::"):
      # Use Java's 5 provinces OR group cleanly by province + regency? Let's keep all 87 regencies if 1920-1940 and scale for 1870-1910!
      # Wait: let's check if any of the 87 Java regencies is <4px; rasteriser absorbs <4px automatically, OR we can keep them at residency/province level.
      # Grouping into the 5 Java Gouvernements (West Java, Midden-Java, Jogjakarta, Soerakarta, Oost-Java) + 18 Outer gewesten = 23 crisp residencies/gouvernements, OR keeping all 87 regencies?
      # Let's check pixel sizes: 87 Java regencies across ~1,700 Java pixels = ~20 px average! Almost all are >=6 px, and any tiny town regency is absorbed cleanly!
      gk = u["name"]
    else:
      gk = u["area2"]
    vt_by_group.setdefault(gk, {"geoms": [], "pop1930": 0, "is_java": u["key"].startswith("JAVA::")})
    vt_by_group[gk]["geoms"].append(u["geometry"])
    vt_by_group[gk]["pop1930"] += u["pop_1930"]

  # Calibrate total DEI (excl. WNG) to historical benchmarks: 1930=60.38M, 1920=49.35M, 1910=42.8M, 1900=38.5M, 1890=33.8M, 1880=30.2M, 1870=26.5M, 1940=70.2M
  dei_java_scale = {1870: 0.43, 1880: 0.49, 1890: 0.56, 1900: 0.65, 1910: 0.74, 1920: 34984171 / 41707588, 1930: 1.0, 1940: 1.15}[yr]
  dei_outer_scale = {1870: 0.41, 1880: 0.46, 1890: 0.52, 1900: 0.59, 1910: 0.67, 1920: 14365829 / 18675482, 1930: 1.0, 1940: 1.19}[yr]
  for gk, info in sorted(vt_by_group.items()):
    ug = union_geoms(info["geoms"])
    if ug is None:
      continue
    sc = dei_java_scale if info["is_java"] else dei_outer_scale
    pop = round(info["pop1930"] * sc, 2)
    units.append({
      "name": f"{gk} (DEI)",
      "code": f"dei_{norm_key(gk)}",
      "population": pop,
      "source": "volkstelling_1930_dei" if yr >= 1920 else "koloniaal_verslag_dei_reconstructed",
      "source_year": 1930 if yr == 1930 else yr,
      "border_source": "primary_hgis" if yr >= 1920 else "border_pool_reconstructed",
      "geometry": ug,
      "is_island": not info["is_java"] and any(k in gk.lower() for k in ("bali", "bangka", "amboina", "ternate", "timor", "riouw")),
      "is_city_state": norm_key(gk) == "batavia",
    })

  # 3. French Indochina (1870-1940) -> 5 Pays (Tonkin, Annam, Cochinchina, Cambodia, Laos)
  vnm = arg2_macro["VNM"]
  tonkin_g = union_geoms([vnm.get(k) for k in ("Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien")])
  annam_g = union_geoms([vnm.get(k) for k in ("Thanh Hoa", "Nghe An", "Ha Tinh", "Quang Binh", "Quang Tri", "Thua Thien Hue", "Da Nang", "Quang Nam", "Quang Ngai", "Binh Dinh", "Phu Yen", "Khanh Hoa", "Ninh Thuan", "Binh Thuan", "Kon Tum", "Gia Lai", "Dak Lak", "Dak Nong", "Lam Dong")])
  cochin_g = union_geoms([vnm.get(k) for k in ("Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh", "Ba Ria-Vung Tau", "Long An", "Tien Giang", "Ben Tre", "Tra Vinh", "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho", "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau")])
  khm_nw = union_geoms([arg2_macro["KHM"].get(k) for k in ("Battambang", "Siem Reap", "Bantey Meanchey", "Oddar Meanchey", "Pailin")])
  khm_rest = union_geoms([g for k, g in arg2_macro["KHM"].items() if k not in ("Battambang", "Siem Reap", "Bantey Meanchey", "Oddar Meanchey", "Pailin")])
  lao_g = arg2_macro["COUNTRIES"]["Laos"]

  fic_tbl = arg4_enums["french_indochina"]
  for pnm, pg in [
    ("Tonkin (French Protectorate)" if yr >= 1885 else "Tonkin (Nguyen Empire)", tonkin_g),
    ("Annam (French Protectorate)" if yr >= 1885 else "Annam (Nguyen Empire)", annam_g),
    ("Cochinchina (French Colony)", cochin_g),
  ]:
    key = pnm.split(" ")[0]
    ser = {int(y): v[key] for y, v in fic_tbl.items() if key in v}
    pop = interp_series(ser, yr) if yr >= 1890 else None
    units.append({"name": pnm, "code": f"fic_{norm_key(key)}", "population": pop, "source": "annuaire_statistique_indochine", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": pg, "is_island": False, "is_city_state": False})

  # Cambodia (note NW Cambodia Battambang/Siem Reap under Siam until 1907!)
  khm_ser = {int(y): v["Cambodia"] for y, v in fic_tbl.items()}
  lao_ser = {int(y): v["Laos"] for y, v in fic_tbl.items()}
  if yr <= 1900:
    units.append({"name": "Cambodia Protectorate", "code": "fic_khm", "population": interp_series(khm_ser, yr) * 0.85 if yr >= 1890 else None, "source": "annuaire_statistique_indochine", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": khm_rest, "is_island": False, "is_city_state": False})
    units.append({"name": "Laos Principalities" if yr < 1893 else "French Laos", "code": "fic_lao", "population": interp_series(lao_ser, yr) if yr >= 1900 else None, "source": "annuaire_statistique_indochine", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": lao_g, "is_island": False, "is_city_state": False})
  else:
    units.append({"name": "Cambodia Protectorate", "code": "fic_khm", "population": interp_series(khm_ser, yr), "source": "annuaire_statistique_indochine", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": union_geoms([khm_rest, khm_nw]), "is_island": False, "is_city_state": False})
    units.append({"name": "Laos Protectorate", "code": "fic_lao", "population": interp_series(lao_ser, yr), "source": "annuaire_statistique_indochine", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": lao_g, "is_island": False, "is_city_state": False})

  # 4. Siam / Thailand (1870-1940)
  tha = arg2_macro["THA"]
  if yr <= 1930:
    # 4 Siamese census regions (1919/1929 censuses) + pre-1907 NW Cambodia / pre-1909 Northern Malay states
    north_provs = {"Chiang Mai Province", "Chiang Rai Province", "Lamphun Province", "Lampang Province", "Mae Hong Son Province", "Nan Province", "Phayao Province", "Phrae Province", "Uttaradit Province", "Tak Province", "Sukhothai Province", "Phitsanulok Province", "Kamphaeng Phet Province", "Phichit Province", "Phetchabun Province", "Nakhon Sawan Province", "Uthai Thani Province"}
    ne_provs = {"Amnat Charoen Province", "Bueng Kan Province", "Buri Ram Province", "Chaiyaphum Province", "Kalasin", "Kalasin Province", "Khon Kaen Province", "Loei Province", "Maha Sarakham Province", "Mukdahan Province", "Nakhon Phanom Province", "Nakhon Ratchasima Province", "Nong Bua Lam Phu Province", "Nong Khai Province", "Roi Et Province", "Sakon Nakhon Province", "Si Sa Ket Province", "Surin Province", "Ubon Ratchathani Province", "Udon Thani Province", "Yasothon Province"}
    south_provs = {"Chumphon Province", "Krabi Province", "Nakhon Si Thammarat Province", "Narathiwat Province", "Pattani Province", "Phang Nga Province", "Phangnga Province", "Phatthalung Province", "Phuket Province", "Ranong Province", "Satun Province", "Songkhla Province", "Surat Thani Province", "Trang Province", "Yala Province"}
    siam_c = union_geoms([g for k, g in tha.items() if k not in north_provs and k not in ne_provs and k not in south_provs])
    siam_n = union_geoms([g for k, g in tha.items() if k in north_provs])
    siam_ne = union_geoms([g for k, g in tha.items() if k in ne_provs])
    siam_s = union_geoms([g for k, g in tha.items() if k in south_provs])
    if yr <= 1900 and khm_nw is not None:
      siam_c = union_geoms([siam_c, khm_nw])
    r19 = arg4_enums["thailand"]["regions_1919_1929"]["1919"]
    r29 = arg4_enums["thailand"]["regions_1919_1929"]["1929"]
    for rnm, rg in [("Central Siam (Krung Thep & Ayutthaya)", siam_c), ("Northern Siam (Monthon Phayap)", siam_n), ("Northeastern Siam (Isan Monthons)", siam_ne), ("Southern Siam (Peninsular Monthons)", siam_s)]:
      rkey = rnm.split(" ")[0]
      ser = {1919: r19[rkey], 1929: r29[rkey]}
      pop = interp_series(ser, yr) if yr >= 1900 else None
      units.append({"name": rnm, "code": f"siam_{norm_key(rkey)}", "population": pop, "source": "siam_statistical_yearbook_1919_1929", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": rg, "is_island": False, "is_city_state": False})
  else:
    # 1940: All 70 Thai provinces (merged pre-1947/1972/1977/1982/1993/2011)
    units.extend(build_thailand_provinces(arg2_macro, arg4_enums, yr))

  # 5. British Malaya, Singapore, Sarawak, North Borneo, Brunei (1870-1940)
  # Note: Kedah, Perlis, Kelantan & Terengganu were Siamese Malay tributaries until the 1909 Anglo-Siamese Treaty!
  mys = arg2_macro["MYS"]
  col_mys = arg4_enums["malaysia"]["colonial_censuses"]
  st_mys = arg4_enums["malaysia"]["statoids"]
  malaya_units = [
    ("Singapore (Straits Settlements)", arg2_macro["SGP"], True, True),
    ("Penang (Straits Settlements)", mys["Penang"], True, True),
    ("Malacca (Straits Settlements)", mys["Malacca"], False, False),
    ("Perak (FMS)", mys["Perak"], False, False),
    ("Selangor (FMS)", union_geoms([mys["Selangor"], mys["Kuala Lumpur"], mys["Putrajaya"]]), False, False),
    ("Negeri Sembilan (FMS)", mys["Negeri Sembilan"], False, False),
    ("Pahang (FMS)", mys["Pahang"], False, False),
    ("Johor (UMS)", mys["Johor"], False, False),
    ("Kedah & Perlis (UMS)" if yr >= 1909 else "Kedah & Perlis (Siamese Vassal)", union_geoms([mys["Kedah"], mys["Perlis"]]), False, False),
    ("Kelantan (UMS)" if yr >= 1909 else "Kelantan (Siamese Vassal)", mys["Kelantan"], False, False),
    ("Terengganu (UMS)" if yr >= 1909 else "Terengganu (Siamese Vassal)", mys["Terengganu"], False, False),
    ("Sarawak (Brooke Raj)", mys["Sarawak"], False, False),
    ("British North Borneo (Sabah)", union_geoms([mys["Sabah"], mys["Labuan"]]), False, False),
    ("Brunei Protectorate", arg2_macro["COUNTRIES"]["Brunei"], False, False),
  ]
  for mnm, mg, is_isl, is_cs in malaya_units:
    short = mnm.split(" (")[0]
    ser = {}
    for cy_s, tbl in col_mys.items():
      if short in tbl:
        ser[int(cy_s)] = tbl[short]
      elif short == "Kedah & Perlis" and "Kedah" in tbl:
        ser[int(cy_s)] = tbl["Kedah"]
      elif short == "British North Borneo" and "Sabah" in tbl:
        ser[int(cy_s)] = tbl["Sabah"]
    for cy_s, tbl in st_mys.items():
      cy_i = int(cy_s)
      if short == "Kedah & Perlis":
        if "Kedah" in tbl and "Perlis" in tbl:
          ser[cy_i] = tbl["Kedah"] + tbl["Perlis"]
      elif short == "British North Borneo":
        if "Sabah" in tbl:
          ser[cy_i] = tbl["Sabah"]
      elif short in tbl:
        ser[cy_i] = tbl[short]
    if short == "Brunei Protectorate":
      for cy_s, tbl in arg4_enums["brunei"]["statoids"].items():
        if "Belait" in tbl:
          ser[int(cy_s)] = sum(v for k, v in tbl.items() if k in ("Belait", "Brunei and Muara", "Tutong", "Temburong"))
    # Pre-1909 Siamese Malay states were NOT enumerated in British Malaya censuses (first British census 1911)
    if yr < 1909 and "Siamese Vassal" in mnm:
      pop = None
      src_tag = "siam_malay_tributaries"
    else:
      pop = interp_series(ser, yr) if (ser and yr >= 1890) else None
      src_tag = "british_malaya_censuses_1891_1947"
    units.append({"name": mnm, "code": f"bm_{norm_key(short)}", "population": pop, "source": src_tag, "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": mg, "is_island": is_isl, "is_city_state": is_cs})

  # 6. Spanish & American Philippines (1870-1940)
  units.extend(build_philippines_provinces(arg2_macro, arg4_enums, yr))

  # 7. Portuguese Timor (1870-1940)
  tls_ser = {1927: 451000, 1936: 463000, 1950: 442000}
  units.append({
    "name": "Portuguese Timor",
    "code": "pt_timor",
    "population": interp_series(tls_ser, yr) if yr >= 1900 else None,
    "source": "portuguese_timor_colonial_censuses",
    "source_year": yr,
    "border_source": "primary_hgis",
    "geometry": arg2_macro["COUNTRIES"]["TimorLeste"],
    "is_island": True,
    "is_city_state": False,
  })

  for idx, u in enumerate(units, 1):
    u["id"] = idx
  return units


def build_thailand_provinces(arg0_macro, arg1_enums, arg2_yr):
  """Era-accurate Thai provinces (1940..2026) using official NSO censuses & exact split rollups."""
  yr = int(arg2_yr)
  tha = dict(arg0_macro["THA"])
  merges = [
    (2011, "Bueng Kan Province", "Nong Khai Province"),
    (1993, "Amnat Charoen Province", "Ubon Ratchathani Province"),
    (1993, "Nong Bua Lam Phu Province", "Udon Thani Province"),
    (1993, "Sa Kaeo Province", "Prachin Buri Province"),
    (1982, "Mukdahan Province", "Nakhon Phanom Province"),
    (1977, "Phayao Province", "Chiang Rai Province"),
    (1972, "Yasothon Province", "Ubon Ratchathani Province"),
    (1947, "Kalasin Province", "Maha Sarakham Province"),
  ]
  merged_into = {}
  for split_yr, child, parent in merges:
    if yr < split_yr and child in tha and parent in tha:
      tha[parent] = union_geoms([tha[parent], tha.pop(child)])
      merged_into[child] = parent

  def th_root(p):
    c = p
    while c in merged_into:
      c = merged_into[c]
    return c

  st = arg1_enums["thailand"]["statoids"]
  nso = arg1_enums["thailand"]["nso_censuses"]
  wd37 = arg1_enums["thailand"]["wd_1937"]

  # Helper to pull base province figure (statoids for 1947-1990, official NSO tha_prov_admin for 2000/2010/2025)
  def get_th_base(p_full):
    short = p_full.replace(" Province", "").strip()
    ser = {}
    v37 = lookup_norm(wd37, short)
    if v37:
      ser[1937] = v37
    for cy_i in (1947, 1960, 1970, 1980, 1990):
      v = lookup_norm(st.get(str(cy_i), {}), short)
      if v:
        ser[cy_i] = v
    for cy_i in (2000, 2010, 2025):
      v = lookup_norm(nso.get(str(cy_i), {}), short)
      if v:
        ser[cy_i] = v
    return ser

  base_series = {p: get_th_base(p) for p in arg0_macro["THA"]}
  # Subtract child share from pre-split parent statoids/wd37 figures whenever child is separate at yr
  for split_yr, child, parent in merges:
    if yr >= split_yr and child in base_series and parent in base_series:
      c_ser = base_series[child]
      p_ser = base_series[parent]
      common = sorted(y for y in c_ser if y in p_ser and c_ser[y] > 0 and p_ser[y] > 0)
      if common:
        fc = common[0]
        share = c_ser[fc] / (p_ser[fc] + c_ser[fc]) if fc <= 1990 else (c_ser[fc] / (p_ser[fc] + c_ser[fc]))
        for cy_i in list(p_ser.keys()):
          if cy_i < split_yr and cy_i not in c_ser:
            p_ser[cy_i] = round(p_ser[cy_i] * (1.0 - share))

  # Aggregate onto active provinces at `yr` (rolling merged children into parent across all census years)
  agg_series = {p: {} for p in tha}
  for orig_p, s in base_series.items():
    rp = th_root(orig_p)
    if rp not in agg_series:
      continue
    for cy_i, val in s.items():
      agg_series[rp][cy_i] = agg_series[rp].get(cy_i, 0) + val

  out = []
  for pnm, pg in sorted(tha.items()):
    short = pnm.replace(" Province", "").strip()
    pop = interp_series(agg_series[pnm], yr)
    out.append({
      "name": short,
      "code": f"th_{norm_key(short)}",
      "population": pop,
      "source": "nso_thailand_censuses",
      "source_year": yr,
      "border_source": "primary_hgis",
      "geometry": pg,
      "is_island": norm_key(short) == "phuket",
      "is_city_state": norm_key(short) in ("bangkok", "samutsongkhram", "nonthaburi", "samutprakan", "samutsakhon"),
    })
  return out


def build_philippines_provinces(arg0_macro, arg1_enums, arg2_yr):
  """Era-accurate Philippine provinces (1870..2026) handling 1876-2024 splits, Maguindanao 2023 & Davao de Oro."""
  yr = int(arg2_yr)
  phl = dict(arg0_macro["PHL"])
  # Split Maguindanao into del Norte (incl. Cotabato City) & del Sur for 2023+
  mag_split_geoms = arg0_macro.get("PHL_MAG_2023") or {}
  if yr >= 2023 and "Maguindanao del Norte" in mag_split_geoms and "Maguindanao del Sur" in mag_split_geoms:
    phl.pop("Maguindanao", None)
    phl["Maguindanao del Norte"] = mag_split_geoms["Maguindanao del Norte"]
    phl["Maguindanao del Sur"] = mag_split_geoms["Maguindanao del Sur"]

  # Historical splits: (split_year, child, parent)
  splits = [
    (2013, "Davao Occidental", "Davao del Sur"),
    (2006, "Dinagat Islands", "Surigao del Norte"),
    (2001, "Zamboanga Sibugay", "Zamboanga del Sur"),
    (1998, "Compostela Valley", "Davao del Norte"),
    (1995, "Apayao", "Kalinga"),
    (1992, "Biliran", "Leyte"),
    (1992, "Guimaras", "Iloilo"),
    (1992, "Sarangani", "South Cotabato"),
    (1979, "Aurora", "Quezon"),
    (1975, "Metro Manila", "Rizal"),
    (1973, "Tawi-Tawi", "Sulu"),
    (1973, "Basilan", "Zamboanga del Sur"),
    (1973, "Sultan Kudarat", "Cotabato"),
    (1971, "Quirino", "Nueva Vizcaya"),
    (1967, "Agusan del Sur", "Agusan del Norte"),
    (1967, "Davao Oriental", "Davao del Norte"),
    (1967, "Davao del Sur", "Davao del Norte"),
    (1966, "Ifugao", "Mountain Province"),
    (1966, "Kalinga", "Mountain Province"),
    (1966, "Benguet", "Mountain Province"),
    (1966, "South Cotabato", "Cotabato"),
    (1965, "Eastern Samar", "Samar"),
    (1965, "Northern Samar", "Samar"),
    (1960, "Surigao del Sur", "Surigao del Norte"),
    (1960, "Southern Leyte", "Leyte"),
    (1959, "Lanao del Sur", "Lanao del Norte"),
    (1956, "Aklan", "Capiz"),
    (1952, "Zamboanga del Norte", "Zamboanga del Sur"),
    (1950, "Occidental Mindoro", "Oriental Mindoro"),
    (1945, "Catanduanes", "Albay"),
    (1920, "Camarines Norte", "Camarines Sur"),
    (1917, "Abra", "Ilocos Sur"),
    (1894, "Sorsogon", "Albay"),
    (1890, "Negros Oriental", "Negros Occidental"),
  ]
  merged_into = {}
  for s_yr, child, parent in splits:
    if yr < s_yr and child in phl and parent in phl:
      phl[parent] = union_geoms([phl[parent], phl.pop(child)])
      merged_into[child] = parent

  def root_parent(p):
    cur = p
    while cur in merged_into:
      cur = merged_into[cur]
    return cur

  cp_phl = arg1_enums["philippines"]["citypop_prov"]
  wd_phl = arg1_enums["philippines"]["wd_provs_1903_2020"]
  off03 = arg1_enums["philippines"]["official_1903"]
  sp_phl = arg1_enums["philippines"]["spanish_1877_1887"]

  # Build clean PSA 1990-2024 series per base province (handling Maguindanao + City of Isabela + SGA)
  def psa_prov_series(p_name):
    ser = {}
    for cy_s, tbl in cp_phl.items():
      cy_i = int(cy_s)
      if p_name == "Maguindanao":
        mn = lookup_norm(tbl, "Maguindanao del Norte") or 0
        ms = lookup_norm(tbl, "Maguindanao del Sur") or 0
        if mn + ms > 0:
          ser[cy_i] = mn + ms
      elif p_name == "Basilan":
        vb = lookup_norm(tbl, "Basilan") or 0
        vi = lookup_norm(tbl, "City of Isabela") or 0
        if vb + vi > 0:
          ser[cy_i] = vb + vi
      elif p_name == "Cotabato":
        vc = lookup_norm(tbl, "Cotabato") or 0
        vs = lookup_norm(tbl, "Special Geographic Area") or 0
        if vc + vs > 0:
          ser[cy_i] = vc + vs
      else:
        v = lookup_norm(tbl, p_name)
        if v:
          ser[cy_i] = v
    return ser

  base_provs = list(arg0_macro["PHL"].keys())
  if yr >= 2023 and "Maguindanao del Norte" in phl:
    base_provs = [p for p in base_provs if p != "Maguindanao"] + ["Maguindanao del Norte", "Maguindanao del Sur"]

  # Calibrate pre-1990 Wikidata muni sums cleanly against PSA 1990 (both directions allowed: 0.15..3.5)
  ratio_90 = {}
  if "1990" in wd_phl:
    for p in base_provs:
      p_s = psa_prov_series(p)
      c90 = p_s.get(1990)
      w90 = lookup_norm(wd_phl["1990"], p)
      if c90 and w90 and w90 > 0:
        ratio_90[p] = min(3.5, max(0.15, c90 / w90))

  prov_series = {p: {} for p in phl}
  for orig_p in base_provs:
    rp = root_parent(orig_p)
    if rp not in prov_series:
      continue
    if yr < 1900:
      for cy_s in ("1876", "1887"):
        val = lookup_norm(sp_phl.get(cy_s, {}), orig_p)
        if val:
          prov_series[rp][int(cy_s)] = prov_series[rp].get(int(cy_s), 0) + val
    else:
      # Official PSA 1990, 2000, 2010, 2015, 2020, 2024 censuses
      for cy_i, val in psa_prov_series(orig_p).items():
        prov_series[rp][cy_i] = prov_series[rp].get(cy_i, 0) + val
      # Official US Bureau of the Census 1903 Vol. II
      v03 = lookup_norm(off03, orig_p)
      if v03:
        prov_series[rp][1903] = prov_series[rp].get(1903, 0) + v03
      # Pre-1990 US Insular & Commonwealth/PSA municipal aggregates (1918, 1939, 1948, 1960, 1970, 1975, 1980)
      for cy_s, tbl in wd_phl.items():
        cy_i = int(cy_s)
        if cy_i <= 1903 or cy_i >= 1990:
          continue
        if orig_p == "Metro Manila":
          val = sum(v for k, v in tbl.items() if k.startswith("NCR") and isinstance(v, (int, float)))
          if val > 0:
            prov_series[rp][cy_i] = prov_series[rp].get(cy_i, 0) + val
        else:
          val = lookup_norm(tbl, orig_p)
          if val:
            mult = ratio_90.get(orig_p, 1.05)
            prov_series[rp][cy_i] = prov_series[rp].get(cy_i, 0) + val * mult

  out = []
  for pnm, pg in sorted(phl.items()):
    # Rename Compostela Valley -> Davao de Oro for 2020+ (Dec 2019 official renaming)
    disp_nm = "Davao de Oro" if (yr >= 2020 and pnm == "Compostela Valley") else pnm
    pop = interp_series(prov_series[pnm], yr)
    if yr < 1900 and pop is None and pnm in ("Sulu", "Lanao del Norte", "Cotabato", "Davao del Norte", "Zamboanga del Sur"):
      pop = None
    out.append({
      "name": disp_nm,
      "code": f"ph_{norm_key(disp_nm)}",
      "population": pop,
      "source": "spanish_philippines_1876_1887" if yr < 1900 else "psa_philippines_censuses",
      "source_year": yr,
      "border_source": "primary_hgis" if yr >= 1946 else "border_pool_reconstructed",
      "geometry": pg,
      "is_island": disp_nm in ("Batanes", "Camiguin", "Siquijor", "Guimaras", "Biliran", "Catanduanes", "Marinduque", "Romblon", "Basilan", "Sulu", "Tawi-Tawi", "Dinagat Islands", "Cebu", "Bohol", "Palawan"),
      "is_city_state": disp_nm in ("Metro Manila", "Cavite", "Rizal"),
    })
  return out


def build_modern_era_year(arg0_yr, arg1_macro, arg2_enums):
  """Builds 1946..2026 era-accurate sub-administrative divisions across all 11 MANDALA countries."""
  yr = int(arg0_yr)
  units = []

  # 1. Indonesia (excl. West New Guinea, incl. Timor Timur 1976-1998!)
  idn = dict(arg1_macro["IDN"])
  idn_splits = [
    (2012, "North Kalimantan", "East Kalimantan"),
    (2004, "West Sulawesi", "South Sulawesi"),
    (2002, "Riau Islands", "Riau"),
    (2000, "Banten", "West Java"),
    (2000, "Bangka-Belitung Islands", "South Sumatra"),
    (2000, "Gorontalo", "North Sulawesi"),
    (1999, "North Maluku", "Maluku"),
    (1967, "Bengkulu", "South Sumatra"),
    (1964, "Lampung", "South Sumatra"),
    (1964, "Central Sulawesi", "North Sulawesi"),
    (1964, "Southeast Sulawesi", "South Sulawesi"),
    (1960, "South Sulawesi", "North Sulawesi"),
    (1958, "Central Kalimantan", "South Kalimantan"),
    (1958, "Bali", "East Nusa Tenggara"),
    (1958, "West Nusa Tenggara", "East Nusa Tenggara"),
    (1957, "Jambi", "West Sumatra"),
    (1957, "Riau", "West Sumatra"),
    (1957, "West Kalimantan", "South Kalimantan"),
    (1957, "East Kalimantan", "South Kalimantan"),
    (1956, "Aceh", "North Sumatra"),
  ]
  idn_merged = {}
  for s_yr, child, parent in idn_splits:
    if yr < s_yr and child in idn and parent in idn:
      idn[parent] = union_geoms([idn[parent], idn.pop(child)])
      idn_merged[child] = parent
  if 1976 <= yr <= 1998:
    idn["Timor Timur"] = arg1_macro["COUNTRIES"]["TimorLeste"]

  def idn_root(p):
    c = p
    while c in idn_merged:
      c = idn_merged[c]
    return c

  st_idn = arg2_enums["indonesia"]["statoids"]
  cp_idn = arg2_enums["indonesia"]["citypop_prov"]
  idn_alias = {
    "Bangka-Belitung Islands": ("Bangka Belitung", "Bangka Belitung Islands", "Bangka-Belitung", "Kepulauan Bangka Belitung"),
    "Jakarta Special Capital Region": ("Jakarta", "DKI Jakarta", "Jakarta Raya"),
    "Special Region of Yogyakarta": ("Yogyakarta", "DI Yogyakarta"),
    "East Nusa Tenggara": ("Nusa Tenggara Timur", "Eastern Lesser Sunda Islands"),
    "West Nusa Tenggara": ("Nusa Tenggara Barat", "Western Lesser Sunda Islands"),
    "North Kalimantan": ("Kalimantan Utara", "North Borneo"),
    "East Kalimantan": ("Kalimantan Timur", "East Borneo"),
    "South Kalimantan": ("Kalimantan Selatan", "South Borneo"),
    "Central Kalimantan": ("Kalimantan Tengah", "Central Borneo"),
    "West Kalimantan": ("Kalimantan Barat", "West Borneo"),
    "North Sumatra": ("Sumatera Utara",),
    "West Sumatra": ("Sumatera Barat",),
    "South Sumatra": ("Sumatera Selatan",),
    "North Sulawesi": ("Sulawesi Utara",),
    "Central Sulawesi": ("Sulawesi Tengah",),
    "South Sulawesi": ("Sulawesi Selatan",),
    "Southeast Sulawesi": ("Sulawesi Tenggara",),
    "West Sulawesi": ("Sulawesi Barat",),
    "North Maluku": ("Maluku Utara", "Northern Moluccas"),
    "Maluku": ("Moluccas",),
    "Riau Islands": ("Kepulauan Riau",),
    "West Java": ("Jawa Barat",),
    "Central Java": ("Jawa Tengah",),
    "East Java": ("Jawa Timur",),
    "Timor Timur": ("Timor Timur",),
  }
  base_idn = {p: {} for p in list(arg1_macro["IDN"].keys()) + (["Timor Timur"] if 1976 <= yr <= 1998 else [])}
  for cy_i in (1961, 1971, 1980, 1990, 2000, 2010, 2015, 2020):
    for orig_p in base_idn:
      for src_tbl in (cp_idn.get(str(cy_i)) or {}, st_idn.get(str(cy_i)) or {}):
        for nm in (orig_p,) + idn_alias.get(orig_p, ()):
          v = lookup_norm(src_tbl, nm)
          if v:
            base_idn[orig_p][cy_i] = v
            break
        if cy_i in base_idn[orig_p]:
          break

  # Conserve population cleanly when yr >= split_yr: subtract child's proportional share
  # from parent censuses predating the child's first separate enumeration.
  children_by_parent_first = {}
  for s_yr, child, parent in idn_splits:
    if yr >= s_yr and child in base_idn and parent in base_idn:
      c_s = base_idn[child]
      p_s = base_idn[parent]
      common = sorted(y for y in c_s if y in p_s and c_s[y] > 0 and p_s[y] > 0)
      if common:
        fc = common[0]
        children_by_parent_first.setdefault((parent, fc), []).append(child)

  for (parent, fc), ch_list in sorted(children_by_parent_first.items(), key=lambda x: -x[0][1]):
    p_s = base_idn[parent]
    denom = p_s[fc] + sum(base_idn[c][fc] for c in ch_list)
    if denom <= 0:
      continue
    total_sub_frac = sum(base_idn[c][fc] for c in ch_list) / denom
    for cy_i in sorted(list(p_s.keys())):
      if cy_i < fc and all(cy_i not in base_idn[c] for c in ch_list):
        orig_parent_val = p_s[cy_i]
        for c in ch_list:
          base_idn[c][cy_i] = round(orig_parent_val * (base_idn[c][fc] / denom))
        p_s[cy_i] = round(orig_parent_val * (1.0 - total_sub_frac))

  idn_series = {p: {} for p in idn}
  for orig_p, p_s in base_idn.items():
    rp = idn_root(orig_p)
    if rp not in idn_series:
      continue
    for cy_i, val in p_s.items():
      idn_series[rp][cy_i] = idn_series[rp].get(cy_i, 0) + val
  for pnm, pg in sorted(idn.items()):
    units.append({
      "name": pnm,
      "code": f"id_{norm_key(pnm)}",
      "population": interp_series(idn_series[pnm], yr),
      "source": "bps_indonesia_censuses",
      "source_year": yr,
      "border_source": "primary_hgis",
      "geometry": pg,
      "is_island": any(k in pnm.lower() for k in ("bali", "bangka", "riau islands", "maluku", "nusa tenggara", "timor")),
      "is_city_state": "jakarta" in pnm.lower() or "yogyakarta" in pnm.lower(),
    })

  # 2. Timor-Leste (1999..2026; 1946-1975 Portuguese Timor, 1976-1998 inside Indonesia above)
  if yr < 1976:
    tls_ser = {1950: 442000, 1960: 517000, 1970: 609000, 1975: 660000}
    units.append({"name": "Portuguese Timor", "code": "tl_pt", "population": interp_series(tls_ser, yr), "source": "portuguese_timor_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": arg1_macro["COUNTRIES"]["TimorLeste"], "is_island": True, "is_city_state": False})
  elif yr >= 1999:
    tls = dict(arg1_macro["TLS"])
    if yr >= 2022 and "Atauro" in tls and "Dili_main" in tls:
      tls["Dili"] = tls.pop("Dili_main")
    else:
      tls.pop("Atauro", None)
      tls.pop("Dili_main", None)
    st_tls = arg2_enums["timor_leste"]["statoids_2004_2010"]
    in_tls = arg2_enums["timor_leste"]["inetl_2015_2022"]
    for tnm, tg in sorted(tls.items()):
      ser = {}
      for cy_s, tbl in st_tls.items():
        v = lookup_norm(tbl, tnm) or (lookup_norm(tbl, "Ambeno") if tnm == "Oecusse" else None)
        if v:
          ser[int(cy_s)] = v
      for cy_s, tbl in in_tls.items():
        v = lookup_norm(tbl, tnm)
        if v:
          ser[int(cy_s)] = v
      units.append({"name": f"{tnm} (Timor-Leste)", "code": f"tl_{norm_key(tnm)}", "population": interp_series(ser, yr), "source": "inetl_timor_leste_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": tg, "is_island": tnm == "Atauro", "is_city_state": tnm == "Dili"})

  # 3. Myanmar (1946..2026; Naypyidaw split 2006+)
  mm = dict(arg1_macro["MMR"])
  if yr < 2006 and "Naypyidaw" in mm and "Mandalay" in mm:
    mm["Mandalay"] = union_geoms([mm["Mandalay"], mm.pop("Naypyidaw")])
  cp_mm = arg2_enums["myanmar"]["citypop"]
  st_mm = arg2_enums["myanmar"]["statoids_1983_2003"]
  mm73 = arg2_enums["myanmar"]["statoids_1973_div"]
  mm_alias = {
    "Naypyidaw": ("Naypyidaw", "Naypyitaw", "Nay Pyi Taw"),
    "Yangon": ("Yangon", "Rangoon"),
    "Ayeyarwady": ("Ayeyarwady", "Irrawaddy"),
  }
  # 1983 Naypyidaw townships baseline = 575,341 out of 4,580,923 Mandalay Division
  npt_1983_frac = 575341.0 / 4580923.0
  npt_2014_frac = 1160242.0 / (6165723.0 + 1160242.0)
  for mnm, mg in sorted(mm.items()):
    ser = {}
    v73 = lookup_norm(mm73, mnm)
    if v73:
      ser[1973] = v73
    names_mm = mm_alias.get(mnm, (mnm,))
    for src in (st_mm, cp_mm):
      for cy_s, tbl in src.items():
        for nm_try in names_mm:
          v = lookup_norm(tbl, nm_try)
          if v:
            ser[int(cy_s)] = v
            break
    if yr < 2006 and mnm == "Mandalay":
      for cy_i in (2014, 2024):
        vn = lookup_norm(cp_mm.get(str(cy_i), {}), "Naypyidaw") or lookup_norm(cp_mm.get(str(cy_i), {}), "Naypyitaw")
        if vn and cy_i in ser:
          ser[cy_i] += vn
    elif yr >= 2006 and mnm == "Mandalay":
      # Remove Naypyidaw share from pre-2006 Mandalay Division figures (1973, 1983, 2003)
      if 1973 in ser:
        ser[1973] = round(ser[1973] * (1.0 - npt_1983_frac))
      if 1983 in ser:
        ser[1983] = round(ser[1983] - 575341)
      if 2003 in ser:
        ser[2003] = round(ser[2003] * (1.0 - npt_2014_frac))
    elif yr >= 2006 and mnm == "Naypyidaw":
      m83 = lookup_norm(st_mm.get("1983", {}), "Mandalay") or 4580923
      m03 = lookup_norm(st_mm.get("2003", {}), "Mandalay") or 7286448
      ser[1983] = 575341
      ser[2003] = round(m03 * npt_2014_frac)
    units.append({"name": f"{mnm} (Myanmar)", "code": f"mm_{norm_key(mnm)}", "population": interp_series(ser, yr), "source": "dop_myanmar_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": mg, "is_island": False, "is_city_state": mnm in ("Yangon", "Naypyidaw")})

  # 4. Thailand (1946..2026)
  units.extend(build_thailand_provinces(arg1_macro, arg2_enums, yr))

  # 5. Vietnam, Cambodia, Laos (1946..2026)
  vnm = arg1_macro["VNM"]
  if yr < 1954:
    fic = arg2_enums["french_indochina"]["1943"]
    ton = union_geoms([vnm.get(k) for k in ("Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien")])
    ann = union_geoms([vnm.get(k) for k in ("Thanh Hoa", "Nghe An", "Ha Tinh", "Quang Binh", "Quang Tri", "Thua Thien Hue", "Da Nang", "Quang Nam", "Quang Ngai", "Binh Dinh", "Phu Yen", "Khanh Hoa", "Ninh Thuan", "Binh Thuan", "Kon Tum", "Gia Lai", "Dak Lak", "Dak Nong", "Lam Dong")])
    coc = union_geoms([vnm.get(k) for k in ("Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh", "Ba Ria-Vung Tau", "Long An", "Tien Giang", "Ben Tre", "Tra Vinh", "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho", "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau")])
    for nm, g, p43 in [("Tonkin (North Vietnam)", ton, fic["Tonkin"]), ("Annam (Central Vietnam)", ann, fic["Annam"]), ("Cochinchina (South Vietnam)", coc, fic["Cochinchina"])]:
      units.append({"name": nm, "code": f"vn_{norm_key(nm)}", "population": round(p43 * math.exp(0.015 * (yr - 1943)), 2), "source": "french_indochina_1943", "source_year": yr, "border_source": "border_pool_reconstructed", "geometry": g, "is_island": False, "is_city_state": False})
  elif yr <= 1975:
    drv = union_geoms([vnm.get(k) for k in ("Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien", "Thanh Hoa", "Nghe An", "Ha Tinh", "Quang Binh")])
    rvn = union_geoms([vnm.get(k) for k in vnm if vnm[k] is not None and k not in ("Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien", "Thanh Hoa", "Nghe An", "Ha Tinh", "Quang Binh")])
    units.append({"name": "Democratic Republic of Vietnam (North)", "code": "vn_drv", "population": interp_series({1954: 13500000, 1960: 15917000, 1970: 21300000, 1975: 24500000}, yr), "source": "drv_census_1960_gso", "source_year": yr, "border_source": "primary_hgis", "geometry": drv, "is_island": False, "is_city_state": False})
    units.append({"name": "Republic of Vietnam (South)", "code": "vn_rvn", "population": interp_series({1954: 12000000, 1960: 14072000, 1970: 18332000, 1975: 20500000}, yr), "source": "rvn_nis_estimates", "source_year": yr, "border_source": "primary_hgis", "geometry": rvn, "is_island": False, "is_city_state": False})
  else:
    # Unified Vietnam 1976..2026 with Ha Tay pre-2008 & era-accurate splits
    vprovs = dict(vnm)
    if yr < 2008 and arg1_macro["VNM_HATAY"] is not None and arg1_macro["VNM_HANOI_OLD"] is not None:
      vprovs["Ha Noi"] = arg1_macro["VNM_HANOI_OLD"]
      vprovs["Ha Tay"] = arg1_macro["VNM_HATAY"]
    vn_splits = [
      (2004, "Dien Bien", "Lai Chau"),
      (2004, "Dak Nong", "Dak Lak"),
      (2004, "Hau Giang", "Can Tho"),
      (1997, "Bac Kan", "Thai Nguyen"),
      (1997, "Bac Giang", "Bac Ninh"),
      (1997, "Binh Duong", "Binh Phuoc"),
      (1997, "Ca Mau", "Bac Lieu"),
      (1997, "Da Nang", "Quang Nam"),
      (1997, "Ha Nam", "Nam Dinh"),
      (1997, "Hung Yen", "Hai Duong"),
      (1997, "Phu Tho", "Vinh Phuc"),
    ]
    vn_merged = {}
    for s_yr, ch, pa in vn_splits:
      if yr < s_yr and ch in vprovs and pa in vprovs:
        vprovs[pa] = union_geoms([vprovs[pa], vprovs.pop(ch)])
        vn_merged[ch] = pa

    def vn_root(p):
      c = p
      while c in vn_merged:
        c = vn_merged[c]
      return c

    st_vnm = arg2_enums["vietnam"]["statoids_1999_2009"]
    cp_vnm = arg2_enums["vietnam"]["citypop"]
    hdx_vnm = arg2_enums["vietnam"]["hdx_2024"]
    st_89 = arg2_enums["vietnam"]["statoids_1989_40prov"]
    st_93 = arg2_enums["vietnam"]["statoids_1993_53prov"]
    gso99 = arg2_enums["vietnam"]["gso_1999_split"]
    nat_vnm = arg2_enums["vietnam"]["national_gso"]

    vnm_alias = {
      "Bac Kan": ("Bac Kan", "Bac Can"),
      "Ho Chi Minh": ("Ho Chi Minh", "Ho Chi Minh City"),
      "Can Tho": ("Can Tho", "Can Tho City"),
      "Da Nang": ("Da Nang", "Da Nang City"),
      "Hai Phong": ("Hai Phong", "Haiphong", "Hai Phong City"),
      "Thua Thien Hue": ("Thua Thien Hue", "Thua Thien-Hue"),
      "Ba Ria-Vung Tau": ("Ba Ria-Vung Tau", "Ba Ria - Vung Tau", "Vung Tau-Con Dao"),
      "Dak Lak": ("Dak Lak", "Dac Lac"),
    }
    base_keys = list(vnm.keys()) + ["Ha Tay"]
    base_vn = {p: {} for p in base_keys}
    for cy_i in (1999, 2009, 2019, 2024):
      tbls = [hdx_vnm] if cy_i == 2024 else [cp_vnm.get(str(cy_i)) or {}, st_vnm.get(str(cy_i)) or {}]
      for orig_p in base_keys:
        if orig_p == "Ha Tay" and cy_i >= 2009:
          continue
        if cy_i == 1999 and orig_p in ("Ha Noi", "Ha Tay"):
          base_vn[orig_p][1999] = gso99[orig_p]
          continue
        v = None
        for tbl in tbls:
          for nm_try in vnm_alias.get(orig_p, (orig_p,)):
            vv = lookup_norm(tbl, nm_try)
            if vv:
              v = vv
              break
          if v:
            break
        if v:
          base_vn[orig_p][cy_i] = v

    # Also include 2009 proportional split for Ha Noi & Ha Tay when yr < 2008 so 2000..2007 interpolates cleanly
    if yr < 2008:
      hn09_tot = lookup_norm(cp_vnm.get("2009", {}), "Ha Noi") or lookup_norm(st_vnm.get("2009", {}), "Hanoi") or 6451909
      h_share = gso99["Ha Noi"] / (gso99["Ha Noi"] + gso99["Ha Tay"])
      base_vn["Ha Noi"][2009] = round(hn09_tot * h_share)
      base_vn["Ha Tay"][2009] = hn09_tot - base_vn["Ha Noi"][2009]

    # Disaggregate 1993 (53 provs) and 1989 (40 provs) cleanly onto 64 base units via 1999 shares
    map93 = {
      "Bac Thai": ("Bac Kan", "Thai Nguyen"),
      "Dac Lac": ("Dak Lak", "Dak Nong"),
      "Ha Bac": ("Bac Giang", "Bac Ninh"),
      "Hai Hung": ("Hai Duong", "Hung Yen"),
      "Lai Chau": ("Lai Chau", "Dien Bien"),
      "Minh Hai": ("Bac Lieu", "Ca Mau"),
      "Nam Ha": ("Ha Nam", "Nam Dinh"),
      "Quang Nam-Da Nang": ("Quang Nam", "Da Nang"),
      "Song Be": ("Binh Duong", "Binh Phuoc"),
      "Vinh Phu": ("Vinh Phuc", "Phu Tho"),
      "Can Tho": ("Can Tho", "Hau Giang"),
    }
    map89 = dict(map93)
    map89.update({
      "Binh Tri Thien": ("Quang Binh", "Quang Tri", "Thua Thien Hue"),
      "Cuu Long": ("Vinh Long", "Tra Vinh"),
      "Gia Lai-Kon Tum": ("Gia Lai", "Kon Tum"),
      "Ha Nam Ninh": ("Ha Nam", "Nam Dinh", "Ninh Binh"),
      "Ha Son Binh": ("Hoa Binh", "Ha Tay"),
      "Ha Tuyen": ("Ha Giang", "Tuyen Quang"),
      "Hau Giang": ("Can Tho", "Hau Giang", "Soc Trang"),
      "Hoang Lien Son": ("Lao Cai", "Yen Bai"),
      "Nghe Tinh": ("Nghe An", "Ha Tinh"),
      "Nghia Binh": ("Quang Ngai", "Binh Dinh"),
      "Phu Khanh": ("Phu Yen", "Khanh Hoa"),
      "Thuan Hai": ("Ninh Thuan", "Binh Thuan"),
      "Vung Tau-Con Dao": ("Ba Ria-Vung Tau",),
      "Hanoi": ("Ha Noi",),
      "Haiphong": ("Hai Phong",),
      "Thua Thien-Hue": ("Thua Thien Hue",),
    })

    for cy_hist, src_hist, grp_map in ((1993, st_93, map93), (1989, st_89, map89)):
      for h_nm, h_val in src_hist.items():
        if not h_val:
          continue
        targets = None
        for gk, gch in grp_map.items():
          if norm_key(gk) == norm_key(h_nm):
            targets = gch
            break
        if targets is None:
          for orig_p in base_keys:
            if any(norm_key(t) == norm_key(h_nm) for t in vnm_alias.get(orig_p, (orig_p,))):
              targets = (orig_p,)
              break
        if not targets:
          continue
        weights = {t: base_vn[t].get(1999, 1.0) for t in targets if t in base_vn}
        w_sum = sum(weights.values()) or 1.0
        for t, w in weights.items():
          base_vn[t][cy_hist] = base_vn[t].get(cy_hist, 0) + round(h_val * (w / w_sum))

    # Anchor 1979 (52.74M) and 1976 (49.16M) proportionally from 1989 (64.385M) GSO census
    tot89 = sum(base_vn[p].get(1989, 0) for p in base_keys) or 64385000
    for anchor_yr in (1976, 1979):
      sc = nat_vnm[str(anchor_yr)] / tot89
      for p in base_keys:
        if 1989 in base_vn[p]:
          base_vn[p][anchor_yr] = round(base_vn[p][1989] * sc)

    # Roll up 64 base units onto active provinces at `yr` (note: post-2008 Hanoi merges Ha Tay!)
    vn_ser = {p: {} for p in vprovs}
    for orig_p in base_keys:
      if yr >= 2008 and orig_p == "Ha Tay":
        rp = "Ha Noi"
      else:
        rp = vn_root(orig_p)
      if rp not in vn_ser:
        continue
      for cy_i, val in base_vn[orig_p].items():
        vn_ser[rp][cy_i] = vn_ser[rp].get(cy_i, 0) + val

    for pnm, pg in sorted(vprovs.items()):
      pop = interp_series(vn_ser[pnm], yr)
      units.append({"name": pnm, "code": f"vn_{norm_key(pnm)}", "population": pop, "source": "gso_vietnam_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": pg, "is_island": False, "is_city_state": norm_key(pnm) in ("hanoi", "hochiminh", "danang", "haiphong")})

  # Cambodia (1946..2026)
  khm = dict(arg1_macro["KHM"])
  if yr < 2014 and "Tbong Khmum" in khm and "Kampong Cham" in khm:
    khm["Kampong Cham"] = union_geoms([khm["Kampong Cham"], khm.pop("Tbong Khmum")])
  cp_khm = arg2_enums["cambodia"]["citypop"]
  hdx_khm = arg2_enums["cambodia"]["hdx_2024"]
  khm62 = arg2_enums["cambodia"]["statoids_1962"]
  khm_alias = {
    "Ratanakiri Province": ("Ratanakiri", "Rotanakiri", "Ratanak Kiri"),
    "Bantey Meanchey": ("Banteay Meanchey",),
    "Tbong Khmum": ("Tboung Khmum",),
  }
  kc98 = lookup_norm(cp_khm.get("1998", {}), "Kampong Cham") or 924808
  tk98 = lookup_norm(cp_khm.get("1998", {}), "Tboung Khmum") or 684106
  tk_frac62 = tk98 / (kc98 + tk98)
  for knm, kg in sorted(khm.items()):
    k_clean = knm.replace(" Province", "").strip()
    k_names = (knm, k_clean) + khm_alias.get(knm, ())
    ser = {}
    for nm_try in k_names:
      v62 = lookup_norm(khm62, nm_try)
      if v62:
        ser[1962] = v62
        break
    if yr >= 2014 and knm == "Kampong Cham" and 1962 in ser:
      ser[1962] = round(ser[1962] * (1.0 - tk_frac62))
    elif yr >= 2014 and knm == "Tbong Khmum":
      k62_tot = lookup_norm(khm62, "Kampong Cham") or 819764
      ser[1962] = round(k62_tot * tk_frac62)

    for cy_i in (1998, 2008, 2019):
      tbl = cp_khm.get(str(cy_i), {})
      for nm_try in k_names:
        v = lookup_norm(tbl, nm_try)
        if v:
          ser[cy_i] = v
          break
      if yr < 2014 and knm == "Kampong Cham":
        vt = lookup_norm(tbl, "Tboung Khmum") or lookup_norm(tbl, "Tbong Khmum")
        if vt and cy_i in ser:
          ser[cy_i] += vt
    for nm_try in k_names:
      v24 = lookup_norm(hdx_khm, nm_try)
      if v24:
        ser[2024] = v24
        break
    if yr < 2014 and knm == "Kampong Cham" and 2024 in ser:
      vt24 = lookup_norm(hdx_khm, "Tboung Khmum") or lookup_norm(hdx_khm, "Tbong Khmum") or 0
      ser[2024] += vt24
    units.append({"name": f"{knm} (Cambodia)", "code": f"kh_{norm_key(knm)}", "population": interp_series(ser, yr), "source": "nis_cambodia_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": kg, "is_island": knm == "Kep", "is_city_state": knm == "Phnom Penh"})

  # Laos (1946..2026)
  lao = dict(arg1_macro["LAO"])
  if yr < 2014 and "Xaisomboun" in lao and "Vientiane" in lao:
    lao["Vientiane"] = union_geoms([lao["Vientiane"], lao.pop("Xaisomboun")])
  cp_lao = arg2_enums["laos"]["citypop"]
  st_lao = arg2_enums["laos"]["statoids_1996_2005_2015"]
  lao_alias = {
    "Bolikhamsai": ("Borikhamxay", "Bolikhamsai"),
    "Khammouane": ("Khammuane", "Khammouan"),
    "Xaignabouli": ("Xayaburi", "Sainyabuli", "Xaignabouly"),
    "Xiangkhouang": ("Xiengkhoang", "Xiangkhouang"),
    "Houaphan": ("Huaphanh", "Houaphan"),
    "Salavan": ("Saravane", "Salavan"),
    "Xekong": ("Sekong", "Xekong"),
    "Luang Namtha": ("Luangnamtha", "Louangnamtha"),
    "Luang Prabang": ("Luangprabang", "Louangphabang"),
    "Vientiane": ("Viengchan", "Vientiane"),
    "Vientiane Capital": ("Vientiane Capital City", "Vientiane Prefecture", "Vientiane Capital"),
  }
  xs_1995 = lookup_norm(cp_lao.get("1995", {}), "Xaisomboun") or 54112
  xs_2005 = lookup_norm(st_lao.get("2005", {}), "Xaisomboun") or 39416
  for lnm, lg in sorted(lao.items()):
    l_names = (lnm,) + lao_alias.get(lnm, ())
    ser = {}
    for cy_i in (1985, 1995, 2005, 2015, 2023):
      tbl = cp_lao.get(str(cy_i), {})
      for nm_try in l_names:
        v = lookup_norm(tbl, nm_try)
        if v:
          ser[cy_i] = v
          break
      if cy_i not in ser:
        for nm_try in l_names:
          v = lookup_norm(st_lao.get(str(cy_i), {}), nm_try)
          if v:
            ser[cy_i] = v
            break
    if yr < 2014 and lnm == "Vientiane":
      # Fold Xaisomboun into Vientiane consistently across 1995, 2005, 2015, 2023
      if 1995 in ser:
        ser[1995] += xs_1995
      if 2005 in ser:
        ser[2005] += xs_2005
      for cy_i in (2015, 2023):
        vx = lookup_norm(cp_lao.get(str(cy_i), {}), "Xaisomboun")
        if vx and cy_i in ser:
          ser[cy_i] += vx
    elif yr >= 2014 and lnm == "Xaisomboun":
      ser.setdefault(1995, xs_1995)
      ser.setdefault(2005, xs_2005)
    units.append({"name": f"{lnm} (Laos)", "code": f"la_{norm_key(lnm)}", "population": interp_series(ser, yr), "source": "lsb_laos_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": lg, "is_island": False, "is_city_state": lnm == "Vientiane Capital"})

  # 6. Malaysia, Singapore, Brunei (1946..2026)
  mys = dict(arg1_macro["MYS"])
  if yr < 1974 and "Kuala Lumpur" in mys and "Selangor" in mys:
    mys["Selangor"] = union_geoms([mys["Selangor"], mys.pop("Kuala Lumpur")])
  if yr < 2001 and "Putrajaya" in mys and "Selangor" in mys:
    mys["Selangor"] = union_geoms([mys["Selangor"], mys.pop("Putrajaya")])
  if yr < 1984 and "Labuan" in mys and "Sabah" in mys:
    mys["Sabah"] = union_geoms([mys["Sabah"], mys.pop("Labuan")])
  st_mys = arg2_enums["malaysia"]["statoids"]
  cp_mys = arg2_enums["malaysia"]["citypop"]
  for mnm, mg in sorted(mys.items()):
    ser = {}
    for src in (st_mys, cp_mys):
      for cy_s, tbl in src.items():
        v = lookup_norm(tbl, mnm)
        if v:
          ser[int(cy_s)] = v
    if yr < 1974 and mnm == "Selangor":
      for cy_i in (1980, 1991, 2000, 2010, 2020):
        vk = lookup_norm(cp_mys.get(str(cy_i), {}), "Kuala Lumpur") or lookup_norm(st_mys.get(str(cy_i), {}), "Kuala Lumpur")
        if vk and cy_i in ser:
          ser[cy_i] += vk
    if yr < 2001 and mnm == "Selangor":
      for cy_i in (2010, 2020):
        vp = lookup_norm(cp_mys.get(str(cy_i), {}), "Putrajaya") or lookup_norm(st_mys.get(str(cy_i), {}), "Putrajaya")
        if vp and cy_i in ser:
          ser[cy_i] += vp
    if yr < 1984 and mnm == "Sabah":
      # Roll Labuan into Sabah across 1957..2020 (note 1947 Sabah statoids already includes Labuan)
      for cy_i in (1957, 1970, 1980, 1991, 2000, 2010, 2020):
        vl = lookup_norm(cp_mys.get(str(cy_i), {}), "Labuan") or lookup_norm(st_mys.get(str(cy_i), {}), "Labuan")
        if vl and cy_i in ser:
          ser[cy_i] += vl
    units.append({"name": mnm, "code": f"my_{norm_key(mnm)}", "population": interp_series(ser, yr), "source": "dosm_malaysia_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": mg, "is_island": mnm in ("Penang", "Labuan"), "is_city_state": mnm in ("Kuala Lumpur", "Putrajaya", "Penang", "Labuan")})

  sgp_ser = {int(k): v for k, v in arg2_enums["singapore"]["historical_censuses"].items()}
  units.append({"name": "Singapore", "code": "sgp", "population": interp_series(sgp_ser, yr), "source": "singstat_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": arg1_macro["SGP"], "is_island": True, "is_city_state": True})

  brn = arg1_macro["BRN"]
  st_brn = arg2_enums["brunei"]["statoids"]
  cp_brn = arg2_enums["brunei"]["citypop"]
  d21_brn = arg2_enums["brunei"]["deps_2021"]
  for bnm, bg in sorted(brn.items()):
    ser = {}
    for cy_s, tbl in st_brn.items():
      v = lookup_norm(tbl, bnm) or (lookup_norm(tbl, "Brunei and Muara") if bnm == "Brunei-Muara" else None)
      if v:
        ser[int(cy_s)] = v
    for cy_s, tbl in cp_brn.items():
      v = lookup_norm(tbl, bnm) or (lookup_norm(tbl, "Brunei and Muara") if bnm == "Brunei-Muara" else None)
      if v:
        ser[int(cy_s)] = v
    if bnm in d21_brn:
      ser[2021] = d21_brn[bnm]
    units.append({"name": f"{bnm} (Brunei)", "code": f"bn_{norm_key(bnm)}", "population": interp_series(ser, yr), "source": "deps_brunei_censuses", "source_year": yr, "border_source": "primary_hgis", "geometry": bg, "is_island": False, "is_city_state": bnm == "Brunei-Muara"})

  # 7. Philippines (1946..2026)
  units.extend(build_philippines_provinces(arg1_macro, arg2_enums, yr))

  for idx, u in enumerate(units, 1):
    u["id"] = idx
  return units

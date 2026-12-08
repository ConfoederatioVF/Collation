"""Cleaner for MAGNETIC European settlement JSONs fixing post-Roman Britain,
Germania Magna pre-foundation dates, synthetic duplicate ramps, and Rome timelines.
"""

import glob
import json
import os
import re
import unicodedata
from collections import defaultdict

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
MAGNETIC_DIR = os.path.abspath(os.path.join(THIS_DIR, "..", ".."))
SVEA_ROOT = os.path.abspath(os.path.join(MAGNETIC_DIR, "..", "..", "..", ".."))
PRIORS_PATH = os.path.join(
  SVEA_ROOT, "histmap", "2.data_cleaning", "population_Stadester", "config", "europe_post_roman_priors.json5"
)
REPORT_PATH = os.path.join(THIS_DIR, "post_roman_cleanup_report.json")


def norm_name(arg0_s):
  s = unicodedata.normalize("NFD", str(arg0_s or ""))
  s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
  s = s.lower().replace("ß", "ss")
  s = re.sub(r"[^a-z0-9]+", " ", s).strip()
  return s


def interp_limes_lng(arg0_lat, arg1_poly):
  pts = sorted(arg1_poly, key=lambda p: p[1])
  if arg0_lat <= pts[0][1]:
    return pts[0][0]
  if arg0_lat >= pts[-1][1]:
    return pts[-1][0]
  for i in range(len(pts) - 1):
    x0, y0 = pts[i]
    x1, y1 = pts[i + 1]
    if y0 <= arg0_lat <= y1:
      t = (arg0_lat - y0)/max(1e-9, y1 - y0)
      return x0 + t*(x1 - x0)
  return 8.5


def is_in_germania_magna(arg0_coords, arg1_priors, arg2_country=None):
  ctry = norm_name(arg2_country or "")
  if ctry and ctry not in ("germany", "deutschland", "deu", "german empire", "holy roman empire"):
    return False
  if not isinstance(arg0_coords, (list, tuple)) or len(arg0_coords) < 2:
    return False
  lat, lng = float(arg0_coords[0]), float(arg0_coords[1])
  gm = arg1_priors["germania_magna"]
  bb = gm["bbox_germany_outer"]
  if not (bb["min_lat"] <= lat <= bb["max_lat"] and bb["min_lng"] <= lng <= bb["max_lng"]):
    return False
  limes_lng = interp_limes_lng(lat, gm["limes_western_roman_boundary_polyline"])
  # East of Rhine Limes and north of Danube Limes
  if lng > limes_lng + 0.08:
    if lat >= 48.6 or (lat >= 47.8 and lng >= 13.5):
      return True
  return False


def is_uk_coords(arg0_coords, arg1_country):
  ctry = norm_name(arg1_country)
  if ctry in ("united kingdom", "uk", "great britain", "england", "scotland", "wales"):
    return True
  if isinstance(arg0_coords, (list, tuple)) and len(arg0_coords) >= 2:
    lat, lng = float(arg0_coords[0]), float(arg0_coords[1])
    if 49.8 <= lat <= 60.9 and -8.2 <= lng <= 1.8 and ctry not in ("ireland", "france", "belgium", "netherlands", "norway"):
      if ctry == "" or "brit" in ctry or "engl" in ctry or "scot" in ctry or "wales" in ctry:
        return True
  return False


def run_cleanup():
  with open(PRIORS_PATH, "r", encoding="utf-8") as fh:
    priors = json.load(fh)

  settlement_files = sorted(glob.glob(os.path.join(MAGNETIC_DIR, "**", "*_settlements.json"), recursive=True))
  gm_cfg = priors["germania_magna"]
  limes_set = set(gm_cfg["roman_limes_civitates"])
  de_found = gm_cfg["attested_foundations"]
  emporia = gm_cfg["attested_emporia_ranges"]
  default_gm_min = int(gm_cfg["default_min_foundation_year"])

  uk_cfg = priors["britain_post_roman"]
  uk_civ = uk_cfg["civitates"]
  uk_aband = uk_cfg["abandoned_civitates"]
  uk_wics = uk_cfg["middle_saxon_wics"]
  uk_burhs = set(uk_cfg["alfredian_burhs_900ad"])

  rome_cfg = priors["continental_repairs"]["rome"]

  # Pass 1: Detect synthetic identical multi-year ramp signatures across >= 10 towns
  sig_counts = defaultdict(int)
  sig_samples = {}
  loaded_data = {}

  for fpath in settlement_files:
    with open(fpath, "r", encoding="utf-8") as fh:
      data = json.load(fh)
    if not isinstance(data, dict):
      continue
    loaded_data[fpath] = data
    for key, rec in data.items():
      if not isinstance(rec, dict):
        continue
      pop = rec.get("population")
      if not isinstance(pop, dict) or len(pop) < 3:
        continue
      items = []
      for yk, pv in pop.items():
        try:
          yn = int(yk)
          vn = int(round(float(pv)))
          if vn > 0 and -500 <= yn <= 900:
            items.append((yn, vn))
        except Exception:
          pass
      if len(items) >= 3:
        items.sort()
        sig = tuple(items)
        sig_counts[sig] += 1
        sig_samples[sig] = items

  synthetic_ramps = {sig for sig, cnt in sig_counts.items() if cnt >= 10}

  stats = {
    "files_scanned": len(loaded_data),
    "files_modified": 0,
    "synthetic_ramp_patterns_detected": len(synthetic_ramps),
    "synthetic_ramp_years_purged": 0,
    "misfiled_uk_removed_from_free_germany": 0,
    "uk_post_roman_years_purged": 0,
    "uk_attested_cities_updated": 0,
    "germania_magna_pre_foundation_pruned": 0,
    "prehistoric_de_keys_decoupled": 0,
    "rome_entries_repaired": 0,
    "entries_dropped_empty": 0,
  }

  for fpath, data in loaded_data.items():
    rel = os.path.relpath(fpath, MAGNETIC_DIR).replace("\\", "/")
    is_prehist_chap = rel.startswith("1.prehistoric/2.") or rel.startswith("1.prehistoric/4.")
    is_free_germany = rel.startswith("1.prehistoric/5.free_germany")
    file_changed = False
    new_data = {}

    for key, rec in data.items():
      if not isinstance(rec, dict):
        new_data[key] = rec
        continue
      pop = rec.get("population")
      if not isinstance(pop, dict):
        new_data[key] = rec
        continue

      nm_norm = norm_name(rec.get("name") or key.split("-")[0])
      ctry_norm = norm_name(rec.get("country") or "")
      coords = rec.get("coords")

      # 1. Remove misfiled UK settlements from free_germany_scandinavia_baltic_slavic
      if is_free_germany and is_uk_coords(coords, rec.get("country")):
        stats["misfiled_uk_removed_from_free_germany"] += 1
        file_changed = True
        continue

      # 2. Purge synthetic identical ramp signatures in 200..900 AD
      sig_items = []
      for yk, pv in pop.items():
        try:
          yn = int(yk)
          vn = int(round(float(pv)))
          if vn > 0 and -500 <= yn <= 900:
            sig_items.append((yn, vn))
        except Exception:
          pass
      if len(sig_items) >= 3:
        sig_items.sort()
        sig = tuple(sig_items)
        if sig in synthetic_ramps:
          for yn, _ in sig_items:
            if str(yn) in pop and yn <= 900:
              del pop[str(yn)]
              stats["synthetic_ramp_years_purged"] += 1
              file_changed = True

      # 3. Repair Rome timelines across all chapters
      if ctry_norm == "italy" and nm_norm in ("rome", "roma"):
        for yk in list(pop.keys()):
          try:
            yn = int(yk)
            if str(yn) in rome_cfg["anchors"]:
              pop[yk] = rome_cfg["anchors"][str(yn)]
              file_changed = True
            elif 450 <= yn <= 1050:
              del pop[yk]
              file_changed = True
            elif yn == 1900 and float(pop[yk]) > 700000:
              pop[yk] = rome_cfg["cap_1900_city_proper"]
              file_changed = True
          except Exception:
            pass
        has_antq = False
        for yk in pop:
          try:
            if -200 <= int(yk) <= 1000:
              has_antq = True
              break
          except Exception:
            pass
        if has_antq and (rel.startswith("2.mediaeval/1.") or rel.startswith("2.mediaeval/2.")):
          for ak, av in rome_cfg["anchors"].items():
            if int(ak) >= 400:
              pop[ak] = av
        stats["rome_entries_repaired"] += 1

      # 4. Britain Post-Roman Priors (410..899 AD)
      if is_uk_coords(coords, rec.get("country")):
        for yk in list(pop.keys()):
          try:
            yn = int(yk)
          except Exception:
            continue
          if 410 <= yn <= 899:
            if nm_norm in uk_civ or nm_norm in uk_wics or nm_norm in uk_aband:
              continue
            del pop[yk]
            stats["uk_post_roman_years_purged"] += 1
            file_changed = True

        if nm_norm in uk_civ:
          for ak, av in uk_civ[nm_norm].items():
            if pop.get(ak) != av:
              pop[ak] = av
              file_changed = True
          stats["uk_attested_cities_updated"] += 1
        elif nm_norm in uk_aband:
          aband_y = int(uk_aband[nm_norm]["abandon_year"])
          for yk in list(pop.keys()):
            try:
              if int(yk) >= aband_y:
                del pop[yk]
                file_changed = True
            except Exception:
              pass
          pop[str(aband_y)] = 0
          rec["_raw_lapsed"] = True
        elif nm_norm in uk_wics:
          for ak, av in uk_wics[nm_norm].items():
            pop[ak] = av
          if rec.get("found.yr") is None or int(rec.get("found.yr")) < 650:
            rec["found.yr"] = 650
          file_changed = True
        elif nm_norm in uk_burhs:
          if rec.get("found.yr") is None or int(rec.get("found.yr")) < 890:
            rec["found.yr"] = 890
            file_changed = True

      # Preserve already-decoupled archaeological prehistoric entries untouched (idempotent across runs)
      if key.endswith("_prehistoric"):
        new_data[key] = rec
        continue

      # 5. Non-Rhenish Germany (Germania Magna) Foundations & Prehistoric Decoupling
      if is_in_germania_magna(coords, priors, rec.get("country")) and nm_norm not in limes_set:
        if is_prehist_chap and not key.endswith("_prehistoric"):
          # Preserve archaeological Neolithic/Bronze/Iron Age site strictly pre-400 AD, decoupled from modern town key
          kept_pre = {yk: pv for yk, pv in pop.items() if yk.lstrip("-").isdigit() and int(yk) <= 400 and float(pv) > 0}
          if not kept_pre:
            stats["entries_dropped_empty"] += 1
            file_changed = True
            continue
          kept_pre["-999"] = 0
          rec["population"] = kept_pre
          rec["key"] = f"{key}_prehistoric"
          rec["name"] = f"{rec.get('name', key.split('-')[0])} (Prehistoric Site)"
          rec["_raw_lapsed"] = True
          new_data[rec["key"]] = rec
          stats["prehistoric_de_keys_decoupled"] += 1
          file_changed = True
          continue

        is_explicit_attested = False
        eff_min_yr = default_gm_min
        if nm_norm in emporia:
          is_explicit_attested = True
          eff_min_yr = int(emporia[nm_norm]["found"])
          aband_y = emporia[nm_norm].get("abandon")
          if aband_y is not None:
            for yk in list(pop.keys()):
              try:
                if int(yk) > aband_y:
                  del pop[yk]
              except Exception:
                pass
            pop[str(aband_y)] = 0
            rec["_raw_lapsed"] = True
        elif nm_norm in de_found:
          is_explicit_attested = True
          eff_min_yr = int(de_found[nm_norm])

        cur_fy = rec.get("found.yr")
        if is_explicit_attested:
          if cur_fy is None or int(cur_fy) != eff_min_yr:
            rec["found.yr"] = eff_min_yr
            file_changed = True
        elif cur_fy is None or int(cur_fy) < eff_min_yr:
          rec["found.yr"] = eff_min_yr
          file_changed = True
        for yk in list(pop.keys()):
          try:
            yn = int(yk)
            if yn < eff_min_yr and yn != -999:
              del pop[yk]
              stats["germania_magna_pre_foundation_pruned"] += 1
              file_changed = True
          except Exception:
            pass

      pos_left = [yk for yk, pv in pop.items() if float(pv or 0) > 0]
      if not pos_left:
        stats["entries_dropped_empty"] += 1
        file_changed = True
        continue

      new_data[key] = rec

    if file_changed:
      with open(fpath, "w", encoding="utf-8") as fh:
        json.dump(new_data, fh, ensure_ascii=False, indent=2)
      stats["files_modified"] += 1

  with open(REPORT_PATH, "w", encoding="utf-8") as fh:
    json.dump(stats, fh, indent=2, ensure_ascii=False)
  print(json.dumps(stats, indent=2))


if __name__ == "__main__":
  run_cleanup()

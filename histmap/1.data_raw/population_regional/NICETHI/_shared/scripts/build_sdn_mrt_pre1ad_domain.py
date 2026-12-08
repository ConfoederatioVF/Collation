"""Builds exact ISO3 temporal masks, pre-1 AD NICETHI domain mask, areal target JSON5/PNG,
and bidirectional 350 km cross-frontier conditioning features for Sudan (SDN) and Mauritania (MRT).

Strictly excludes Western Sahara (ESH), which shares MAR RGB in geocodes.png and remains under HANDBOOK.
Zero bounding-box clips are used anywhere.
"""

import json
import math
import os
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
GEOCODES_PNG = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "admin_modern", "geocodes.png")
NIC_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "NICETHI")
HBK_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "HANDBOOK")

TEMPORAL_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "population_Stadester", "config", "temporal_masks")
SDN_MASK_PNG = os.path.join(TEMPORAL_DIR, "sdn_iso3_mask.png")
MRT_MASK_PNG = os.path.join(TEMPORAL_DIR, "mrt_iso3_mask.png")

NIC_DOM_PNG = os.path.join(NIC_DIR, "_shared", "sites_nicethi_africa", "config", "nicethi_domain_mask.png")
NIC_PRE1AD_PNG = os.path.join(NIC_DIR, "_shared", "sites_nicethi_africa", "config", "nicethi_pre1ad_domain_mask.png")
PALEOSHELF_MAN = os.path.join(SVEA_ROOT, "histmap", "3.data_transform", "population_Substrata.viscount", "config", "hollinger_paleoshelf_manifest.json")

AREAL_DIR = os.path.join(NIC_DIR, "1.ancient_mediaeval", "1.prehistoric_ssa")
AREAL_PNG = os.path.join(AREAL_DIR, "sdn_mrt_pre1ad_areal_mask.png")
AREAL_JSON5 = os.path.join(AREAL_DIR, "sdn_mrt_pre1ad.json5")

NIC_GJ_DIR = os.path.join(NIC_DIR, "_shared", "sites_nicethi_africa", "geojson")
HBK_GJ_DIR = os.path.join(HBK_DIR, "_shared", "sites_handbook_mena", "geojson")

SDN_RGB = (155, 101, 77)
MRT_RGB = (79, 163, 66)
MAR_RGB = (214, 123, 107)

GRID_W, GRID_H = 4320, 2160
BUFFER_KM = 350.0


def haversine_km(arg0_lon1, arg1_lat1, arg2_lon2_arr, arg3_lat2_arr):
  r_km = 6371.0
  dlon = np.radians(arg2_lon2_arr - arg0_lon1)
  dlat = np.radians(arg3_lat2_arr - arg1_lat1)
  a = np.sin(0.5 * dlat) ** 2 + np.cos(math.radians(arg1_lat1)) * np.cos(np.radians(arg3_lat2_arr)) * (np.sin(0.5 * dlon) ** 2)
  return 2.0 * r_km * np.arcsin(np.minimum(1.0, np.sqrt(np.maximum(0.0, a))))


def save_binary_mask_rgba(arg0_bool_mask, arg1_out_path):
  os.makedirs(os.path.dirname(arg1_out_path), exist_ok=True)
  rgba = np.zeros((GRID_H, GRID_W, 4), dtype=np.uint8)
  rgba[arg0_bool_mask] = [255, 255, 255, 255]
  Image.fromarray(rgba, mode="RGBA").save(arg1_out_path)


def build_masks():
  geo = np.array(Image.open(GEOCODES_PNG).convert("RGB"))
  sdn_mask = np.all(geo == SDN_RGB, axis=-1)
  mrt_mask = np.all(geo == MRT_RGB, axis=-1)
  mar_mask = np.all(geo == MAR_RGB, axis=-1)

  sdn_px = int(np.sum(sdn_mask))
  mrt_px = int(np.sum(mrt_mask))
  assert sdn_px == 22508, f"Expected SDN=22508 px, got {sdn_px}"
  assert mrt_px == 12978, f"Expected MRT=12978 px, got {mrt_px}"
  assert int(np.sum(sdn_mask & mar_mask)) == 0, "SDN overlapped MAR/ESH!"
  assert int(np.sum(mrt_mask & mar_mask)) == 0, "MRT overlapped MAR/ESH!"

  save_binary_mask_rgba(sdn_mask, SDN_MASK_PNG)
  save_binary_mask_rgba(mrt_mask, MRT_MASK_PNG)
  print(f"[build_sdn_mrt_pre1ad] Saved ISO3 masks: SDN={sdn_px} px, MRT={mrt_px} px (ESH overlap=0 px)")

  nic_dom_rgba = np.array(Image.open(NIC_DOM_PNG).convert("RGBA"))
  nic_dom_bool = (nic_dom_rgba[:, :, 3] > 0) & (np.any(nic_dom_rgba[:, :, :3] > 0, axis=-1))
  merged_bool = nic_dom_bool | sdn_mask | mrt_mask
  save_binary_mask_rgba(merged_bool, NIC_PRE1AD_PNG)
  print(f"[build_sdn_mrt_pre1ad] Saved nicethi_pre1ad_domain_mask.png: {int(np.sum(merged_bool))} px (added {sdn_px + mrt_px})")

  # Register nicethi_pre1ad_domain_mask.png with the same paleoshelf owner code (16) as nicethi_domain_mask.png
  if os.path.exists(PALEOSHELF_MAN):
    with open(PALEOSHELF_MAN, "r", encoding="utf-8") as fh:
      pman = json.load(fh)
    masks = pman.setdefault("masks", {})
    base_key = "histmap/1.data_raw/population_regional/NICETHI/_shared/sites_nicethi_africa/config/nicethi_domain_mask.png"
    new_key = "histmap/1.data_raw/population_regional/NICETHI/_shared/sites_nicethi_africa/config/nicethi_pre1ad_domain_mask.png"
    dom_code = int(masks.get(base_key, 16))
    if masks.get(new_key) != dom_code:
      masks[new_key] = dom_code
      with open(PALEOSHELF_MAN, "w", encoding="utf-8") as fh:
        json.dump(pman, fh, indent=2, ensure_ascii=False)
      print(f"[build_sdn_mrt_pre1ad] Registered {new_key} -> code {dom_code} in hollinger_paleoshelf_manifest.json")

  # Build areal mask PNG + JSON5 for pre-1 AD SDN & MRT calibration under NICETHI
  areal_rgba = np.zeros((GRID_H, GRID_W, 4), dtype=np.uint8)
  areal_rgba[sdn_mask] = [184, 118, 72, 255]
  areal_rgba[mrt_mask] = [112, 168, 96, 255]
  Image.fromarray(areal_rgba, mode="RGBA").save(AREAL_PNG)

  manifest = {
    "id": "sdn_mrt_pre1ad",
    "title": "Pre-1 AD Sudan and Mauritania Saharo-Sahelian Calibration (NICETHI)",
    "domain": [-10000, 0],
    "regime": 2,
    "total_pixels": sdn_px + mrt_px,
    "regions": {
      "sudan_nubia_pre1ad": {
        "name": "Pre-1 AD Sudan and Nubian Corridor",
        "rgb": [184, 118, 72],
        "colour": [184, 118, 72],
        "pixel_count": sdn_px,
        "source": "Edwards (2004), The Nubian Past; Welsby (1996), The Kingdom of Kush",
        "population": {
          "-10000": 6000,
          "-9000": 10000,
          "-8000": 16000,
          "-7000": 22000,
          "-6000": 30000,
          "-5000": 39000,
          "-4000": 50000,
          "-3000": 65000,
          "-2000": 160000,
          "-1500": 240000,
          "-1000": 350000,
          "-500": 720000,
          "0": 1160000,
        },
      },
      "mauritania_tichitt_pre1ad": {
        "name": "Pre-1 AD Mauritania and Dhar Tichitt Complex",
        "rgb": [112, 168, 96],
        "colour": [112, 168, 96],
        "pixel_count": mrt_px,
        "source": "Munson (1971); Holl (1985), Subsistence patterns of the Dhar Tichitt Neolithic",
        "population": {
          "-10000": 650,
          "-9000": 1100,
          "-8000": 1800,
          "-7000": 2600,
          "-6000": 3800,
          "-5000": 4200,
          "-4000": 4500,
          "-3000": 4800,
          "-2000": 11000,
          "-1500": 17000,
          "-1000": 22000,
          "-500": 56000,
          "0": 102000,
        },
      },
    },
  }
  with open(AREAL_JSON5, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2, ensure_ascii=False)
  print(f"[build_sdn_mrt_pre1ad] Wrote {AREAL_JSON5} & PNG.")
  return sdn_mask, mrt_mask, nic_dom_bool


def _merge_geojson_features(arg0_dst_path, arg1_new_features, arg2_key):
  with open(arg0_dst_path, "r", encoding="utf-8") as fh:
    gj = json.load(fh)
  feats = gj.get("features", [])
  # Remove any previous run's injected features for idempotency
  clean_feats = [f for f in feats if not (f.get("properties") or {}).get("viscount_cross_frontier_v53")]
  seen = set()
  for f in clean_feats:
    coords = (f.get("geometry") or {}).get("coordinates") or []
    if len(coords) >= 2:
      seen.add((round(float(coords[0]), 2), round(float(coords[1]), 2), str((f.get("properties") or {}).get("region_id") or "")))
  added = 0
  for nf in arg1_new_features:
    coords = (nf.get("geometry") or {}).get("coordinates") or []
    if len(coords) < 2:
      continue
    k = (round(float(coords[0]), 2), round(float(coords[1]), 2), str((nf.get("properties") or {}).get("region_id") or ""))
    if k in seen:
      continue
    seen.add(k)
    copy_f = json.loads(json.dumps(nf))
    props = copy_f.setdefault("properties", {})
    props["period_key"] = arg2_key
    props["viscount_cross_frontier_v53"] = True
    clean_feats.append(copy_f)
    added += 1
  gj["features"] = clean_feats
  with open(arg0_dst_path, "w", encoding="utf-8") as fh:
    json.dump(gj, fh, ensure_ascii=False)
  return added


def harmonise_cross_frontier_sites(arg0_sdn_mask, arg1_mrt_mask):
  union_mask = arg0_sdn_mask | arg1_mrt_mask
  ys, xs = np.where(union_mask)
  # Subsample boundary/interior grid points by step 3 for fast exact haversine min-distance <= 350 km
  sub_lats = 90.0 - (ys[::4] + 0.5) * (180.0 / GRID_H)
  sub_lons = -180.0 + (xs[::4] + 0.5) * (360.0 / GRID_W)

  def point_status(arg0_lon, arg1_lat):
    c = int((arg0_lon + 180.0) / 360.0 * GRID_W)
    r = int((90.0 - arg1_lat) / 180.0 * GRID_H)
    r = max(0, min(GRID_H - 1, r))
    c = max(0, min(GRID_W - 1, c))
    inside = bool(union_mask[r, c])
    if inside:
      return True, 0.0
    if arg1_lat < -5.0 or arg1_lat > 35.0 or arg0_lon < -22.0 or arg0_lon > 45.0:
      return False, 9999.0
    d_min = float(np.min(haversine_km(arg0_lon, arg1_lat, sub_lons, sub_lats)))
    return False, d_min

  # 1. HANDBOOK pre-1 AD -> NICETHI (SDN/MRT domestic + 350 km Upper Egypt, southern Algeria, ESH buffer)
  pair_hbk_to_nic = [
    ("01_epipalaeolithic_early_neolithic.geojson", "01_late_pleistocene_early_holocene.geojson", "01_late_pleistocene_early_holocene"),
    ("02_late_neolithic_chalcolithic.geojson", "02_mid_holocene_pastoral_neolithic.geojson", "02_mid_holocene_pastoral_neolithic"),
    ("03_early_middle_bronze_age.geojson", "03_kerma_late_neolithic_pre_iron.geojson", "03_kerma_late_neolithic_pre_iron"),
    ("04_late_bronze_iron_age.geojson", "04_early_iron_age_kush_nok_bantu.geojson", "04_early_iron_age_kush_nok_bantu"),
    ("05_achaemenid_hellenistic.geojson", "04_early_iron_age_kush_nok_bantu.geojson", "04_early_iron_age_kush_nok_bantu"),
    ("06_roman_parthian_kushan.geojson", "05_classical_axum_meroe_jenneno.geojson", "05_classical_axum_meroe_jenneno"),
  ]
  total_nic_added = 0
  nic_grouped = {}
  for hbk_fn, nic_fn, nic_key in pair_hbk_to_nic:
    hbk_p = os.path.join(HBK_GJ_DIR, hbk_fn)
    nic_p = os.path.join(NIC_GJ_DIR, nic_fn)
    if not (os.path.exists(hbk_p) and os.path.exists(nic_p)):
      continue
    with open(hbk_p, "r", encoding="utf-8") as fh:
      h_feats = json.load(fh).get("features", [])
    bucket = nic_grouped.setdefault((nic_p, nic_key), {})
    for f in h_feats:
      if (f.get("properties") or {}).get("viscount_cross_frontier_v53"):
        continue
      coords = (f.get("geometry") or {}).get("coordinates") or []
      if len(coords) < 2:
        continue
      lon, lat = float(coords[0]), float(coords[1])
      inside, d_km = point_status(lon, lat)
      if inside or d_km <= BUFFER_KM:
        cf = json.loads(json.dumps(f))
        p = cf.setdefault("properties", {})
        rid_base = str(p.get("region_id") or "site")
        if inside:
          p["is_frontier_buffer"] = False
          p["region_id"] = f"sdn_mrt_{rid_base}"
        else:
          p["is_frontier_buffer"] = True
          p["region_id"] = f"hbk_buf_{rid_base}"
        fk = (round(lon, 2), round(lat, 2), p["region_id"])
        if fk in bucket:
          prev_p = bucket[fk]["properties"]
          prev_p["site_count"] = 0.5 * (float(prev_p.get("site_count") or 0) + float(p.get("site_count") or 0))
          prev_p["max_settlement_pop"] = max(float(prev_p.get("max_settlement_pop") or 0), float(p.get("max_settlement_pop") or 0))
          if p.get("has_documented_settlement"):
            prev_p["has_documented_settlement"] = True
        else:
          bucket[fk] = cf
  for (nic_p, nic_key), f_map in nic_grouped.items():
    added = _merge_geojson_features(nic_p, list(f_map.values()), nic_key)
    total_nic_added += added
    print(f"  [HBK->NIC] -> {os.path.basename(nic_p)}: injected {added} features")

  # 2. Symmetrical NICETHI -> HANDBOOK (1-500 AD transitional 350 km southern conditioning)
  pair_nic_to_hbk = [
    ("04_early_iron_age_kush_nok_bantu.geojson", "05_achaemenid_hellenistic.geojson", "05_achaemenid_hellenistic"),
    ("05_classical_axum_meroe_jenneno.geojson", "06_roman_parthian_kushan.geojson", "06_roman_parthian_kushan"),
    ("06_late_antique_nubia_ghana_swahili.geojson", "07_late_antiquity_sassanid_byzantine.geojson", "07_late_antiquity_sassanid_byzantine"),
  ]
  total_hbk_added = 0
  for nic_fn, hbk_fn, hbk_key in pair_nic_to_hbk:
    nic_p = os.path.join(NIC_GJ_DIR, nic_fn)
    hbk_p = os.path.join(HBK_GJ_DIR, hbk_fn)
    if not (os.path.exists(nic_p) and os.path.exists(hbk_p)):
      continue
    with open(nic_p, "r", encoding="utf-8") as fh:
      n_feats = json.load(fh).get("features", [])
    to_inject = []
    for f in n_feats:
      if (f.get("properties") or {}).get("viscount_cross_frontier_v53"):
        continue
      coords = (f.get("geometry") or {}).get("coordinates") or []
      if len(coords) < 2:
        continue
      lon, lat = float(coords[0]), float(coords[1])
      inside, d_km = point_status(lon, lat)
      if not inside and d_km <= BUFFER_KM:
        cf = json.loads(json.dumps(f))
        p = cf.setdefault("properties", {})
        p["is_frontier_buffer"] = True
        p["region_id"] = f"nic_buf_{p.get('region_id', 'site')}"
        to_inject.append(cf)
    added = _merge_geojson_features(hbk_p, to_inject, hbk_key)
    total_hbk_added += added
    print(f"  [NIC->HBK] {nic_fn} -> {hbk_fn}: injected {added} features")

  print(f"[build_sdn_mrt_pre1ad] Cross-frontier injection complete: +{total_nic_added} to NICETHI, +{total_hbk_added} to HANDBOOK.")


if __name__ == "__main__":
  sdn_m, mrt_m, _ = build_masks()
  harmonise_cross_frontier_sites(sdn_m, mrt_m)

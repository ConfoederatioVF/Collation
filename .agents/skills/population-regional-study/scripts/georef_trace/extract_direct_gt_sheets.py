"""Extracts tiled high-res CRAFT crops and renders blind visual GT labelling sheets for the 5 direct plates."""

import argparse
import json
import math
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps
Image.MAX_IMAGE_PIXELS = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
import verify_georef_env as vge  # noqa: E402

DIRECT_PLATE_SPECS = [
  ("1593_ottoman", "histmap/1.data_raw/admin_Atlas/HANDBOOK/1593_ottoman_empire.png", 100),
  ("1875_ottoman", "histmap/1.data_raw/admin_Atlas/HANDBOOK/1875_ottoman_empire.png", 100),
  ("1880_khedivate", "histmap/1.data_raw/admin_Atlas/HANDBOOK/1880_khedivate_of_egypt.jpeg", None),
  ("1899_ottoman", "histmap/1.data_raw/admin_Atlas/HANDBOOK/1899_ottoman_empire.png", 100),
  ("1683_hungary", "histmap/1.data_raw/admin_Atlas/MAGNETIC/1683_hungary_romania.png", None),
]


def _load_plate_rgb(arg0_path):
  """Loads direct raster plate, compositing RGBA transparency cleanly onto crisp white."""
  with Image.open(arg0_path) as im:
    im_t = ImageOps.exif_transpose(im)
    if im_t.mode in ("RGBA", "LA") or ("transparency" in im_t.info):
      rgba = im_t.convert("RGBA")
      bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
      rgb = Image.alpha_composite(bg, rgba).convert("RGB")
    else:
      rgb = im_t.convert("RGB")
    #Return statement
    return np.array(rgb, dtype=np.uint8)


def _detect_tiled_plate_quads(arg0_rgb):
  """Runs 2x2 overlapping tiled CRAFT (or 1x1 below 3000 px) with full-plate deduplication."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]

  #Function body
  if max(ch, cw) > 3000:
    ov_x = int(round(0.12 * cw))
    ov_y = int(round(0.12 * ch))
    mx = cw // 2
    my = ch // 2
    tiles = [
      (0, 0, min(cw, mx + ov_x), min(ch, my + ov_y)),
      (max(0, mx - ov_x), 0, cw, min(ch, my + ov_y)),
      (0, max(0, my - ov_y), min(cw, mx + ov_x), ch),
      (max(0, mx - ov_x), max(0, my - ov_y), cw, ch),
    ]
  else:
    tiles = [(0, 0, cw, ch)]

  cfg = {"angles_deg": [0, -45, 45, 90], "ocr_max_dim": 2600, "width_ths": 0.75}
  raw_all = []
  for x0, y0, x1, y1 in tiles:
    sub = rgb[y0:y1, x0:x1]
    for d in htr.detect_text_quads_craft(sub, cfg):
      pts = [[int(np.clip(p[0] + x0, 0, cw - 1)), int(np.clip(p[1] + y0, 0, ch - 1))] for p in d["bbox"]]
      ang = float(d["angle_deg"])
      pri = 3 if abs(ang) < 1e-3 else (2 if abs(abs(ang) - 90.0) < 1e-3 else 1)
      raw_all.append({"angle_deg": ang, "bbox": pts, "priority": pri})

  def _rank_key(arg_d):
    pts = np.asarray(arg_d["bbox"], dtype=np.float32)
    w_t = float(np.linalg.norm(pts[1] - pts[0]))
    h_t = float(np.linalg.norm(pts[3] - pts[0]))
    return (-int(arg_d["priority"]), -(w_t * max(1.0, min(h_t, 56.0))))

  raw_all.sort(key=_rank_key)
  m_sc = min(1.0, 1200.0 / float(max(ch, cw)))
  mw = max(16, int(math.ceil(cw * m_sc)))
  mh = max(16, int(math.ceil(ch * m_sc)))
  mask_0 = np.zeros((mh, mw), dtype=np.uint8)
  kept = []
  for item in raw_all:
    pts_f = np.asarray(item["bbox"], dtype=np.float32)
    if abs(float(item["angle_deg"])) >= 1.0:
      pts_m = np.round(pts_f * m_sc).astype(np.int32)
      rx0 = max(0, int(pts_m[:, 0].min()))
      ry0 = max(0, int(pts_m[:, 1].min()))
      rx1 = min(mw, int(pts_m[:, 0].max()) + 1)
      ry1 = min(mh, int(pts_m[:, 1].max()) + 1)
      if rx1 > rx0 and ry1 > ry0:
        roi_cand = np.zeros((ry1 - ry0, rx1 - rx0), dtype=np.uint8)
        cv2.fillConvexPoly(roi_cand, pts_m - np.array([[rx0, ry0]], dtype=np.int32), 1)
        cand_px = int(roi_cand.sum())
        if cand_px > 0:
          ov_px = int((roi_cand & (mask_0[ry0:ry1, rx0:rx1] > 0).astype(np.uint8)).sum())
          if (float(ov_px) / float(cand_px)) > 0.45:
            continue
    if any(
      (
        htr._aabb_iou_pts(item["bbox"], prev["bbox"]) > 0.50 or
        htr._aabb_iomin_pts(item["bbox"], prev["bbox"]) > 0.68
      )
      for prev in kept
    ):
      continue
    kept.append({"angle_deg": float(item["angle_deg"]), "bbox": item["bbox"]})
    if abs(float(item["angle_deg"])) < 1e-3:
      pts_m = np.round(pts_f * m_sc).astype(np.int32)
      pts_m[:, 0] = np.clip(pts_m[:, 0], 0, mw - 1)
      pts_m[:, 1] = np.clip(pts_m[:, 1], 0, mh - 1)
      cv2.fillConvexPoly(mask_0, pts_m, 1)

  #Return statement
  return kept


def _stratified_cap_records(arg0_recs, arg1_max_n):
  """Selects up to `arg1_max_n` detections balanced across a 4x4 grid and size terciles."""
  recs = list(arg0_recs or [])
  max_n = arg1_max_n
  if max_n is None or len(recs) <= int(max_n):
    #Return statement
    return recs

  areas = sorted(r["w_px"] * r["h_px"] for r in recs)
  t1 = areas[len(areas) // 3]
  t2 = areas[(2 * len(areas)) // 3]
  buckets = {}
  for r in recs:
    ix = min(3, int(r["cx_norm"] * 4.0))
    iy = min(3, int(r["cy_norm"] * 4.0))
    ar = r["w_px"] * r["h_px"]
    sz_t = 0 if ar <= t1 else (1 if ar <= t2 else 2)
    buckets.setdefault((iy, ix, sz_t), []).append(r)

  keys = sorted(buckets.keys())
  picked = []
  pos = {k: 0 for k in keys}
  while len(picked) < int(max_n):
    added = False
    for k in keys:
      i = pos[k]
      if i < len(buckets[k]):
        picked.append(buckets[k][i])
        pos[k] = i + 1
        added = True
        if len(picked) >= int(max_n):
          break
    if not added:
      break

  picked.sort(key=lambda r: (round(r["cy_norm"], 3), round(r["cx_norm"], 3)))
  #Return statement
  return picked


def _build_context_thumbnail(arg0_rgb, arg1_quad):
  """Crops a 1.8x padded source context window around `arg1_quad` and draws the red quad outline."""
  rgb = arg0_rgb
  ch, cw = rgb.shape[:2]
  pts = np.asarray(arg1_quad, dtype=np.float32)
  x0 = float(pts[:, 0].min())
  y0 = float(pts[:, 1].min())
  x1 = float(pts[:, 0].max())
  y1 = float(pts[:, 1].max())
  bw = max(12.0, x1 - x0)
  bh = max(10.0, y1 - y0)
  mx = max(18.0, 0.42 * bw)
  my = max(12.0, 0.48 * bh)
  wx0 = max(0, int(math.floor(x0 - mx)))
  wy0 = max(0, int(math.floor(y0 - my)))
  wx1 = min(cw, int(math.ceil(x1 + mx)))
  wy1 = min(ch, int(math.ceil(y1 + my)))
  patch = rgb[wy0:wy1, wx0:wx1].copy()
  rel = np.round(pts - np.array([[wx0, wy0]], dtype=np.float32)).astype(np.int32)
  cv2.polylines(patch, [rel.reshape(-1, 1, 2)], isClosed=True, color=(225, 25, 25), thickness=max(1, min(3, int(round(min(bw, bh) * 0.08)))))
  #Return statement
  return patch


def _render_blind_sheets(arg0_records, arg1_rgb_map, arg2_crops_dir, arg3_sheets_dir):
  """Renders strictly blind 24-cell (`2x12`) contact sheets with extracted crop + context quad."""
  os.makedirs(arg3_sheets_dir, exist_ok=True)
  by_plate = {}
  for rec in arg0_records:
    by_plate.setdefault(rec["plate"], []).append(rec)

  try:
    f_id = ImageFont.truetype(r"C:\Windows\Fonts\DejaVuSans-Bold.ttf", 12)
  except Exception:
    f_id = ImageFont.load_default()

  sheet_paths = []
  cell_w = 780
  cell_h = 90
  cols = 2
  per_sheet = 24
  for plate, recs in sorted(by_plate.items()):
    rgb = arg1_rgb_map[plate]
    for s_idx in range(0, len(recs), per_sheet):
      chunk = recs[s_idx:s_idx + per_sheet]
      n_rows = int(math.ceil(len(chunk) / float(cols)))
      sheet = Image.new("RGB", (cols * cell_w, 34 + n_rows * cell_h), (248, 247, 243))
      dr = ImageDraw.Draw(sheet)
      page_num = (s_idx // per_sheet) + 1
      dr.text((12, 8), f"BLIND GT SHEET | {plate} | page {page_num} ({len(chunk)} crops)", font=f_id, fill=(15, 15, 15))
      for i, r in enumerate(chunk):
        ri, ci = divmod(i, cols)
        cx0 = ci * cell_w
        cy0 = 34 + ri * cell_h
        dr.rectangle([cx0 + 2, cy0 + 2, cx0 + cell_w - 3, cy0 + cell_h - 3], outline=(198, 195, 188), width=1)
        dr.text((cx0 + 8, cy0 + 5), f"#{r['id']}", font=f_id, fill=(195, 22, 22))

        with Image.open(os.path.join(arg2_crops_dir, r["image"])) as im_c:
          cr = im_c.convert("RGB")
        #Scale extracted crop to >= 42 px tall when needed, capped cleanly inside left panel
        target_h = max(42, min(58, cr.height))
        sc_c = min(340.0 / max(1, cr.width), float(target_h) / max(1, cr.height))
        cw_r = max(14, int(round(cr.width * sc_c)))
        ch_r = max(14, int(round(cr.height * sc_c)))
        cr_rs = cr.resize((cw_r, ch_r), Image.Resampling.BILINEAR)
        sheet.paste(cr_rs, (cx0 + 8, cy0 + 24))
        dr.rectangle([cx0 + 7, cy0 + 23, cx0 + 8 + cw_r, cy0 + 24 + ch_r], outline=(20, 20, 20), width=1)

        ctx = Image.fromarray(_build_context_thumbnail(rgb, r["quad"]), mode="RGB")
        sc_k = min(390.0 / max(1, ctx.width), float(cell_h - 14) / max(1, ctx.height))
        kw_r = max(20, int(round(ctx.width * sc_k)))
        kh_r = max(14, int(round(ctx.height * sc_k)))
        ctx_rs = ctx.resize((kw_r, kh_r), Image.Resampling.BILINEAR)
        sheet.paste(ctx_rs, (cx0 + 372, cy0 + 7))

      sp_name = f"sheet_{plate}_{page_num:02d}.png"
      sp_path = os.path.join(arg3_sheets_dir, sp_name)
      sheet.save(sp_path)
      sheet_paths.append(sp_path)

  #Return statement
  return sheet_paths


def extract_all_direct_gt_sheets(arg0_out_dir):
  """Runs high-res extraction across all 5 direct plates and writes crops, metadata, and blind sheets."""
  out_dir = str(arg0_out_dir)
  crops_dir = os.path.join(out_dir, "crops")
  sheets_dir = os.path.join(out_dir, "sheets")
  os.makedirs(crops_dir, exist_ok=True)

  all_records = []
  plate_counts = {}
  rgb_map = {}

  for plate, rel_path, cap_n in DIRECT_PLATE_SPECS:
    abs_p = os.path.join(SVEA_ROOT, rel_path)
    rgb = _load_plate_rgb(abs_p)
    ch, cw = rgb.shape[:2]
    rgb_map[plate] = rgb
    quads = _detect_tiled_plate_quads(rgb)

    plate_cands = []
    for item in quads:
      pts = np.asarray(item["bbox"], dtype=np.float32)
      w_px = float(np.linalg.norm(pts[1] - pts[0]))
      h_px = float(np.linalg.norm(pts[3] - pts[0]))
      if max(w_px, h_px) < 18.0 or min(w_px, h_px) < 9.0:
        continue
      crop = htr.extract_rectified_crop(rgb, pts, 0.16)
      if crop is None or crop.shape[0] < 12 or crop.shape[1] < 12 or float(np.std(crop)) < 8.0:
        continue
      cx_norm = float(pts[:, 0].mean()) / float(max(1, cw))
      cy_norm = float(pts[:, 1].mean()) / float(max(1, ch))
      plate_cands.append({
        "angle_deg": float(item["angle_deg"]),
        "crop": crop,
        "cx_norm": round(cx_norm, 5),
        "cy_norm": round(cy_norm, 5),
        "h_px": round(h_px, 1),
        "img_h": int(ch),
        "img_w": int(cw),
        "plate": plate,
        "quad": [[round(float(p[0]), 1), round(float(p[1]), 1)] for p in pts],
        "w_px": round(w_px, 1),
      })

    chosen = _stratified_cap_records(plate_cands, cap_n)
    plate_counts[plate] = {"chosen": len(chosen), "total_filtered": len(plate_cands), "total_raw": len(quads)}
    for idx, rec in enumerate(chosen, start=1):
      cid = f"{plate}_{idx:04d}"
      img_rel = f"{cid}.png"
      Image.fromarray(rec.pop("crop"), mode="RGB").save(os.path.join(crops_dir, img_rel))
      rec["craft_angle_deg"] = rec.pop("angle_deg")
      rec["id"] = cid
      rec["image"] = img_rel
      all_records.append(rec)

  with open(os.path.join(out_dir, "raw_candidates.json"), "w", encoding="utf-8") as fh:
    json.dump({"plate_counts": plate_counts, "records": all_records}, fh, indent=2)

  sheet_paths = _render_blind_sheets(all_records, rgb_map, crops_dir, sheets_dir)
  #Return statement
  return {
    "plate_counts": plate_counts,
    "sheet_count": len(sheet_paths),
    "sheets": sheet_paths,
    "total_crops": len(all_records),
  }


def main():
  """CLI entrypoint extracting high-res direct-plate crops and blind GT labelling sheets."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  parser = argparse.ArgumentParser(description="Extract high-res direct atlas plate crops and blind GT sheets.")
  parser.add_argument("--out-dir", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/direct_gt"))
  args = parser.parse_args()
  rep = extract_all_direct_gt_sheets(args.out_dir)
  print(json.dumps(rep, indent=2))


if __name__ == "__main__":
  main()

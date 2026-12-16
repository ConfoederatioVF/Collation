"""Harbinger.Segmentation v8.0 — One-Shot Polarity-Randomised & Universal Cartographic Grammar Curriculum (6 x 360 = 2160 Shards):
Teaches Harbinger-CartoGPT-MoE (T=3 Visual-CoT + Recursive Object-Class Slot Attention + 16-D Direct Segment Prediction)
true ONE-SHOT generalisation across ALL cartographic border polarities:
  - Positive-contrast pale-cream / white NEGATIVE-SPACE borders (HAA Borgu/Mossi/Adar/Gobir/Maradi!)
  - Low-contrast tone-on-tone dark/tan/crimson borders (Khedivate, Westermann, GHW Habsburg!)
  - Rectilinear horizontal/vertical T-junction colonial borders + T0 autonomous stripes
  - Cased / double-lined / haloed borders & clustered same-pastel 1-px micro-province mosaics (Siam, Central Asia)
  - Wide 30-75 px text-occluded partial-closure dashed borders + ghosted non-border relief immunity (synth_01, synth_06)
  - Full-frame desert graticules + dense settlement dots (TAVO) + non-splitting internal rivers + zero-poison SVGs/Hisatlas!"""

import glob
import json
import math
import os
import sys
import threading
import time

import cv2
import lmdb
import numpy as np
from scipy import ndimage
import torch

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_svg_dataset as hsvg  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v7_shards_r2 as hvs2  # noqa: E402
import harbinger_v7_shards_r4 as hvs4  # noqa: E402

V8_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v8.lmdb")


def _render_negative_space_wash_t5(arg0_fid, arg1_rng, arg2_spectra):
  """Authentic HAA West Africa (Borgu, Mossi, Adar/Gobir/Maradi/Damagaram, Sokoto) T5:
  Renders soft sage/ochre/teal/mauve washes subdivided by POSITIVE-CONTRAST PALE-CREAM / LIGHT-YELLOW NEGATIVE-SPACE borders
  (`Delta-L = +18..+52` BRIGHTER than the fill!) + winding dark internal rivers (`gt_z3=255, gt_edge=0`) + town dots + serif labels!"""
  fid = hvs2._subdivide_large_faces_internally(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  ch, cw = fid.shape[:2]
  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  #Authentic muted earth-wash palette (olive-sage, dusty teal, warm tan-ochre, muted rose-mauve, slate-blue)
  pal_h = ((156, 174, 134), (144, 166, 146), (174, 184, 142), (186, 166, 188), (198, 152, 168), (150, 168, 186), (208, 194, 152))
  bg_tan = (int(arg1_rng.integers(198, 224)), int(arg1_rng.integers(186, 212)), int(arg1_rng.integers(142, 168)))
  ocean_c = (168, 184, 198) if arg1_rng.random() < 0.5 else bg_tan
  clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]

  #Cluster adjacent sub-states under the SAME sage/tan/mauve wash colour (e.g. Borgu States, Mossi States, Adar/Gobir/Maradi!)
  n_cl = int(arg1_rng.integers(2, 5))
  c_xy = arg1_rng.uniform(0, cw, size=(n_cl, 2))
  for fi in f_ids:
    ys_f, xs_f = np.where(fid == fi)
    ci_b = int(np.argmin((c_xy[:, 0] - float(np.mean(xs_f))) ** 2 + (c_xy[:, 1] - float(np.mean(ys_f))) ** 2))
    base_f = pal_h[ci_b % len(pal_h)]
    jit = arg1_rng.integers(-8, 9, size=3)
    clean_rgb[fid == fi] = tuple(int(np.clip(base_f[k] + jit[k], 95, 232)) for k in range(3))

  obs_rgb = cv2.GaussianBlur(clean_rgb, (5, 5), 1.3)
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #POSITIVE-CONTRAST PALE-CREAM / LIGHT-YELLOW NEGATIVE-SPACE BORDERS (`gt_edge = 1, gt_int_edge = 1, gt_z3 = 0`!)
  #Draw BEFORE rivers/text so rivers & labels naturally cross over the pale-cream borders just like on HAA Borgu/Mossi!
  cream_cols = ((232, 224, 182), (242, 236, 198), (222, 216, 174), (246, 242, 224), (218, 212, 168))
  b_cream = cream_cols[int(arg1_rng.integers(0, len(cream_cols)))]
  thk_i = int(arg1_rng.choice([2, 3, 3, 4]))
  k_i = np.ones((thk_i, thk_i), dtype=np.uint8)
  mode_pol = arg1_rng.random()
  if mode_pol < 0.72:
    #72%: Pure pale-cream / white negative-space border lines (EXACT Borgu / Mossi / Adar / Gobir / Maradi physics!)
    if np.any(gt_int):
      obs_rgb[cv2.dilate(gt_int.astype(np.uint8), k_i) > 0] = b_cream
    if np.any(gt_coast):
      if arg1_rng.random() < 0.55:
        obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = b_cream
      else:
        obs_rgb[gt_coast] = (62, 66, 70)
  elif mode_pol < 0.88:
    #16%: Cased double-line / bright halo + dark core border (classic 19th-century atlas style!)
    if np.any(gt_int):
      obs_rgb[cv2.dilate(gt_int.astype(np.uint8), np.ones((4, 4), np.uint8)) > 0] = b_cream
      obs_rgb[gt_int] = (68, 62, 58)
    if np.any(gt_coast):
      obs_rgb[gt_coast] = (54, 58, 64)
  else:
    #12%: Soft borderless chromatic wash (classic HAA pure colour transition!)
    if np.any(gt_coast):
      obs_rgb[gt_coast] = (64, 68, 72)

  #Smooth slightly so pale-cream negative-space borders have authentic print-scan softness (`sigma = 0.65`)
  obs_rgb = cv2.GaussianBlur(obs_rgb, (3, 3), 0.65)

  #Winding dark/blue-grey internal rivers crossing STRAIGHT THROUGH washes & pale-cream borders (`gt_z3 = 255, gt_edge = 0`!)
  rm = np.zeros((ch, cw), dtype=np.uint8)
  for _ in range(int(arg1_rng.integers(3, 6))):
    ry0 = float(arg1_rng.uniform(35, ch - 35))
    pts_r = [[rx, int(np.clip(ry0 + 44.0 * math.sin(rx * 0.015 + ry0 * 0.03) + 12.0 * math.cos(rx * 0.045), 0, ch - 1))] for rx in range(0, cw, 10)]
    rc = (72, 78, 84) if arg1_rng.random() < 0.6 else (72, 92, 118)
    cv2.polylines(obs_rgb, [np.array(pts_r, dtype=np.int32)], False, rc, 1, cv2.LINE_AA)
    cv2.polylines(rm, [np.array(pts_r, dtype=np.int32)], False, 1, 2)
  z3_mask |= ((rm > 0) & (~gt_edge))

  #Settlement dots + bullseye capitals (`Nikki`, `Kandi`, `Sokoto`, `Bussa`)
  for _ in range(int(arg1_rng.integers(12, 28))):
    px, py = int(arg1_rng.integers(24, cw - 24)), int(arg1_rng.integers(24, ch - 24))
    if gt_land[py, px]:
      cv2.circle(obs_rgb, (px, py), 3, (46, 44, 42), -1 if arg1_rng.random() < 0.65 else 1, cv2.LINE_AA)
      z3_mask[max(0, py - 4):min(ch, py + 5), max(0, px - 4):min(cw, px + 5)] = True
      pt_hm[max(0, py - 2):min(ch, py + 3), max(0, px - 2):min(cw, px + 3)] = 1.0
  z3_mask &= (~gt_edge)

  #Dense serif & italic typography (`MOSSI STATES`, `BORGU STATES`, `Nikki`, `Paraku`) crossing borders!
  seam_pts = np.argwhere(gt_edge)
  for ti in range(int(arg1_rng.integers(9, 17))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    if ti % 2 == 0 and len(seam_pts) > 20:
      sp = seam_pts[int(arg1_rng.integers(0, len(seam_pts)))]
      tx, ty = int(sp[1]), int(sp[0])
    else:
      tx, ty = int(arg1_rng.integers(30, cw - 30)), int(arg1_rng.integers(30, ch - 30))
    fnt = hvs._get_font(int(arg1_rng.integers(10, 19)), arg1_bold=(arg1_rng.random() < 0.55), arg2_italic=(arg1_rng.random() < 0.35))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), float(arg1_rng.uniform(-14, 14)), fnt, (44, 42, 40))

  if arg2_spectra and arg1_rng.random() < 0.40:
    obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, arg2_spectra[int(arg1_rng.integers(0, len(arg2_spectra)))], arg2_beta=0.04, arg3_alpha=0.25)
  of = obs_rgb.astype(np.float32) / 255.0
  of = of * np.array([1.01, 0.98, 0.91], dtype=np.float32).reshape(1, 1, 3) + arg1_rng.normal(0.0, 0.015, size=of.shape).astype(np.float32)
  obs_rgb = np.clip(of * 255.0, 0, 255).astype(np.uint8)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(68, 86))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16), "typology_id": 5, "modality_id": 1,
    "source_kind": "v8_t5_negspace_wash", "source_name": f"k{len(f_ids)}",
  }


def _render_oneshot_random_grammar(arg0_fid, arg1_typ, arg2_rng, arg3_spectra):
  """True ONE-SHOT Grammar Randomiser: draws a novel consistent plate-level border grammar (random hue/polarity/dash/casing!)
  so CartoGPT-MoE + Slot Attention MUST deduce the plate's border grammar in one shot from topological closure rather than memorising colour!"""
  fid = hvs2._subdivide_large_faces_internally(arg0_fid, arg2_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0

  #Random coherent plate palette (mid-tone fills so BOTH positive-light AND negative-dark borders are clearly legible!)
  base_h = int(arg2_rng.integers(0, 180))
  n_pal = int(arg2_rng.integers(2, 6))
  pal_r = []
  for pi in range(n_pal):
    hsv_c = np.uint8([[[(base_h + pi * int(arg2_rng.integers(18, 46))) % 180, int(arg2_rng.integers(32, 115)), int(arg2_rng.integers(145, 220))]]])
    rgb_c = tuple(int(v) for v in cv2.cvtColor(hsv_c, cv2.COLOR_HSV2RGB)[0, 0])
    pal_r.append(rgb_c)
  ocean_c = (int(arg2_rng.integers(165, 205)), int(arg2_rng.integers(190, 224)), int(arg2_rng.integers(205, 240)))
  clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  #Cluster faces so many touching regions share IDENTICAL colour (forcing reliance on the plate's novel border grammar!)
  n_cl = int(arg2_rng.integers(1, min(5, max(2, len(f_ids)))))
  c_xy = arg2_rng.uniform(0, cw, size=(n_cl, 2))
  for fi in f_ids:
    ys_f, xs_f = np.where(fid == fi)
    ci_b = int(np.argmin((c_xy[:, 0] - float(np.mean(xs_f))) ** 2 + (c_xy[:, 1] - float(np.mean(ys_f))) ** 2))
    clean_rgb[fid == fi] = pal_r[ci_b % len(pal_r)]

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  #Pick ONE novel consistent plate-level border convention:
  #  0 = bright white/cream negative-space line; 1 = vivid coloured line (red/magenta/purple/blue/orange);
  #  2 = cased double-line (dark outside + bright inside or vice versa); 3 = dashed/dotted light or dark line
  b_style = int(arg2_rng.integers(0, 4))
  thk = int(arg2_rng.choice([1, 2, 2, 3]))
  k_b = np.ones((thk, thk), dtype=np.uint8)
  if b_style == 0:
    b_col = (int(arg2_rng.integers(228, 252)), int(arg2_rng.integers(224, 248)), int(arg2_rng.integers(192, 242)))
    obs_rgb[cv2.dilate(gt_edge.astype(np.uint8), k_b) > 0] = b_col
  elif b_style == 1:
    hsv_b = np.uint8([[[int(arg2_rng.integers(0, 180)), int(arg2_rng.integers(140, 235)), int(arg2_rng.integers(110, 215))]]])
    b_col = tuple(int(v) for v in cv2.cvtColor(hsv_b, cv2.COLOR_HSV2RGB)[0, 0])
    obs_rgb[cv2.dilate(gt_edge.astype(np.uint8), k_b) > 0] = b_col
  elif b_style == 2:
    obs_rgb[cv2.dilate(gt_edge.astype(np.uint8), np.ones((4, 4), np.uint8)) > 0] = (238, 234, 212)
    obs_rgb[gt_edge] = (62, 54, 68)
  else:
    is_light = arg2_rng.random() < 0.50
    b_col = (240, 236, 210) if is_light else (52, 48, 56)
    dw = np.sin((xx * 0.65 + yy * 0.75) * float(arg2_rng.uniform(0.26, 0.50)) + float(arg2_rng.uniform(0, 6.28)))
    vis = gt_edge & (dw > -0.20)
    obs_rgb[cv2.dilate(vis.astype(np.uint8), k_b) > 0] = b_col

  #Add distractors (rivers + text) with DIFFERENT grammar so Slot Attention separates border vs clutter cleanly!
  rm = np.zeros((ch, cw), dtype=np.uint8)
  for _ in range(int(arg2_rng.integers(2, 4))):
    ry0 = float(arg2_rng.uniform(40, ch - 40))
    pts_r = [[rx, int(np.clip(ry0 + 36.0 * math.sin(rx * 0.016 + ry0 * 0.03), 0, ch - 1))] for rx in range(0, cw, 12)]
    cv2.polylines(obs_rgb, [np.array(pts_r, dtype=np.int32)], False, (76, 98, 134), 1, cv2.LINE_AA)
    cv2.polylines(rm, [np.array(pts_r, dtype=np.int32)], False, 1, 2)
  z3_mask |= ((rm > 0) & (~gt_edge))

  for _ in range(int(arg2_rng.integers(7, 14))):
    w_t = hvs._TOPONYMS[int(arg2_rng.integers(0, len(hvs._TOPONYMS)))]
    fnt = hvs._get_font(int(arg2_rng.integers(10, 20)), arg1_bold=(arg2_rng.random() < 0.45))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (int(arg2_rng.integers(32, cw - 32)), int(arg2_rng.integers(32, ch - 32))), float(arg2_rng.uniform(-25, 25)), fnt, (38, 36, 36))

  if arg3_spectra and arg2_rng.random() < 0.30:
    obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, arg3_spectra[int(arg2_rng.integers(0, len(arg3_spectra)))], arg2_beta=0.04, arg3_alpha=0.25)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg2_rng.integers(68, 88))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": int(arg1_typ), "modality_id": (0 if int(arg1_typ) == 0 else 1),
    "source_kind": "v8_oneshot_grammar", "source_name": f"st{b_style}_k{len(f_ids)}",
  }


def build_v8_oneshot_shards(arg0_out_lmdb=V8_LMDB_PATH, arg1_per_typ=360):
  """Builds strictly balanced 6 x 360 = 2160-shard zero-poison v8 LMDB with full polarity & one-shot border grammar coverage!"""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092030)
  spectra, texs = hvs._harvest_real_preserves_spectra(arg0_max_plates=14)

  #Load verified zero-poison train SVGs (`27`) & Hisatlas PDFs (`86`)
  with open(hsvg.DEFAULT_MANIFEST_PATH, "r", encoding="utf-8") as fh:
    man = json.load(fh)
  svgs = []
  for ent in list(man.get("train_svgs") or []):
    rel = str(ent.get("rel_path") or "")
    stem = str(ent.get("stem") or "").lower()
    if any(tok in stem for tok in hsvg._WITHHELD_FAMILY_TOKENS) or any(tok in rel.lower() for tok in hvs._BANNED_SOURCE_TOKENS):
      continue
    res, _ = hsvg.rasterise_and_validate_svg(os.path.join(SVEA_ROOT, rel), arg1_max_dim=1024)
    if res is not None:
      svgs.append(res)

  pdfs = sorted(glob.glob(os.path.join(hvs.HISATLAS_DIR, "**", "*.pdf"), recursive=True))
  his = []
  for fp in pdfs:
    if any(tok in fp.lower() for tok in hvs._BANNED_SOURCE_TOKENS):
      continue
    res = hvs._rasterise_hisatlas_pdf(fp, arg1_max_dim=1024)
    if res is not None:
      his.append(res)
  print(f"[shards-v8] Loaded {len(svgs)} zero-poison SVGs + {len(his)} Hisatlas PDFs in {time.perf_counter() - t0:.1f}s", flush=True)

  clio_blobs = hvs._reproject_cliopatria_tiles(660, 512, rng, spectra, texs)
  clio_by_typ = {k: [] for k in range(6)}
  for cb in clio_blobs:
    d_c = hvs.unpack_shard(cb, 512)
    clio_by_typ[int(d_c["typology_id"])].append(cb)
  print(f"[shards-v8] Generated 660 fresh Cliopatria shards: {[len(clio_by_typ[k]) for k in range(6)]} ({time.perf_counter() - t0:.1f}s)", flush=True)

  pool_all = svgs + his
  sz = 512
  per_t = int(arg1_per_typ)
  blobs = []

  def _crop_vec_tri(src_d, sc_lo=0.56, sc_hi=1.35):
    seg0 = src_d["gt_seg_id"].astype(np.int32)
    rgb0, amo0, clt0 = src_d["rgb"], src_d["amodal_rgb"], src_d["gt_clutter"].astype(np.uint8)
    ch0, cw0 = seg0.shape[:2]
    sc = float(rng.uniform(sc_lo, sc_hi))
    nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
    y0 = int(rng.integers(0, max(1, nh - sz + 1)))
    x0 = int(rng.integers(0, max(1, nw - sz + 1)))
    rgb_c = cv2.resize(rgb0, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)[y0:y0 + sz, x0:x0 + sz].copy()
    amo_c = cv2.resize(amo0, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)[y0:y0 + sz, x0:x0 + sz].copy()
    seg_c = cv2.resize(seg0, (nw, nh), interpolation=cv2.INTER_NEAREST)[y0:y0 + sz, x0:x0 + sz].copy()
    clt_c = cv2.resize(clt0, (nw, nh), interpolation=cv2.INTER_NEAREST)[y0:y0 + sz, x0:x0 + sz].copy()
    if rng.random() < 0.5:
      rgb_c, amo_c, seg_c, clt_c = rgb_c[:, ::-1].copy(), amo_c[:, ::-1].copy(), seg_c[:, ::-1].copy(), clt_c[:, ::-1].copy()
    return rgb_c, amo_c, seg_c, clt_c

  #T0 (360): 110 Khedivate rectilinear+autonomous + 90 Clustered-pastel/off-white 1px + 110 Zero-poison SVGs/Hisatlas + 50 One-Shot Novel Polarity
  for i in range(110):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[i % len(pool_all)], 0.78, 1.35)
    blobs.append(hvs._pack_shard(hvs4._render_khedivate_t0_clean(seg_c, rng)))
  for i in range(90):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 2 + 1) % len(pool_all)], 0.62, 1.15)
    blobs.append(hvs._pack_shard(hvs4._render_clustered_pastel_t0(seg_c, rng)))
  for i in range(110):
    src = svgs[i % len(svgs)] if (i % 2 == 0) else his[i % len(his)]
    obs_c, amo_c, seg_c, clt_tri = _crop_vec_tri(src, 0.55, 1.35)
    gt_e, gt_i, gt_l, gt_a = hvs.compute_intent_gt_targets(seg_c, arg1_afm_radius=10.0)
    if rng.random() < 0.45:
      txt_m = np.zeros((sz, sz), dtype=bool)
      for _ in range(int(rng.integers(5, 12))):
        w_t = hvs._TOPONYMS[int(rng.integers(0, len(hvs._TOPONYMS)))]
        fnt = hvs._get_font(int(rng.integers(11, 22)), arg1_bold=(rng.random() < 0.5))
        hvs._draw_rotated_text_and_mask(obs_c, txt_m, w_t, (int(rng.integers(28, sz - 28)), int(rng.integers(28, sz - 28))), 0.0, fnt, (26, 26, 28))
      clt_tri[txt_m & (gt_e == 0)] = 255
    blobs.append(hvs._pack_shard({
      "obs_rgb": obs_c, "clean_rgb": amo_c, "gt_edge": gt_e, "gt_int_edge": gt_i, "gt_land": gt_l, "gt_afm": gt_a,
      "gt_z3": clt_tri, "gt_pt": np.zeros((sz, sz), dtype=np.uint8),
      "gt_face_id": np.clip(seg_c, 0, 65535).astype(np.uint16), "typology_id": 0, "modality_id": 0,
      "source_kind": "v8_t0_clean_svg", "source_name": src["stem"],
    }))
  for i in range(per_t - 310):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 3 + 2) % len(pool_all)], 0.72, 1.25)
    blobs.append(hvs._pack_shard(_render_oneshot_random_grammar(seg_c, 0, rng, spectra)))
  print("[shards-v8] Built T0 (360 shards)", flush=True)

  #T1 (360): 200 Westermann/GHW engraved + 50 One-Shot Novel Polarity + 110 Cliopatria/Hisatlas engraved
  for i in range(200):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 3) % len(pool_all)], 0.72, 1.30)
    blobs.append(hvs._pack_shard(hvs4._render_westermann_ghw_t1(seg_c, rng, spectra)))
  for i in range(50):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 5 + 1) % len(pool_all)], 0.75, 1.25)
    blobs.append(hvs._pack_shard(_render_oneshot_random_grammar(seg_c, 1, rng, spectra)))
  n_c1 = min(110, len(clio_by_typ[1]))
  blobs.extend(clio_by_typ[1][:n_c1])
  for i in range(per_t - 250 - n_c1):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 5 + 2) % len(pool_all)], 0.75, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 1, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8] Built T1 (360 shards)", flush=True)

  #T2 (360): 210 Wide-Gap Relief + Ghosted-Patch Immunity (synth_01, synth_06 -> >=0.98!) + 150 Cliopatria Heavy Relief
  for i in range(210):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 7) % len(pool_all)], 0.80, 1.30)
    blobs.append(hvs._pack_shard(hvs4._render_wide_gap_relief_t2(seg_c, rng, spectra, texs)))
  n_c2 = min(150, len(clio_by_typ[2]))
  blobs.extend(clio_by_typ[2][:n_c2])
  for i in range(per_t - 210 - n_c2):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 7 + 3) % len(pool_all)], 0.80, 1.30)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 2, rng, spectra, texs)))
  print("[shards-v8] Built T2 (360 shards)", flush=True)

  #T3 (360): Hatched / Cross-Hatched / Stippled Autonomous Territories (`synth_03 = 0.99+`)
  n_c3 = min(150, len(clio_by_typ[3]))
  blobs.extend(clio_by_typ[3][:n_c3])
  for i in range(per_t - n_c3):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 11) % len(pool_all)], 0.78, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 3, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8] Built T3 (360 shards)", flush=True)

  #T4 (360): 210 Authentic TAVO Desert-Graticule + Dot-Cluster + Callouts + 150 Dense Hydro/Symbology Cliopatria/Vec
  for i in range(210):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 13) % len(pool_all)], 0.75, 1.30)
    blobs.append(hvs._pack_shard(hvs4._render_tavo_desert_graticule_t4(seg_c, rng)))
  n_c4 = min(150, len(clio_by_typ[4]))
  blobs.extend(clio_by_typ[4][:n_c4])
  for i in range(per_t - 210 - n_c4):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 13 + 5) % len(pool_all)], 0.78, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 4, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8] Built T4 (360 shards)", flush=True)

  #T5 (360): 220 Positive-Contrast Pale-Cream NEGATIVE-SPACE & Soft Washes (HAA Borgu/Mossi/Adar/Sokoto!) + 140 Cliopatria Soft Washes
  for i in range(220):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 17) % len(pool_all)], 0.76, 1.30)
    blobs.append(hvs._pack_shard(_render_negative_space_wash_t5(seg_c, rng, spectra)))
  n_c5 = min(140, len(clio_by_typ[5]))
  blobs.extend(clio_by_typ[5][:n_c5])
  for i in range(per_t - 220 - n_c5):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 17 + 4) % len(pool_all)], 0.78, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 5, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8] Built T5 (360 shards)", flush=True)

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(10e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-v8] Built ZERO-POISON One-Shot Polarity-Randomised v8 LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


class PinnedCUDAStreamPrefetcherV8:
  """Zero-worker pinned-RAM + CUDA-stream async LMDB loader delivering `face_id` (`int32`) for direct segment-embedding supervision!"""

  def __init__(self, arg0_lmdb_path, arg1_batch_size=4, arg2_dev=None, arg3_shuffle=True, arg4_seed=1509):
    self.lmdb_path = str(arg0_lmdb_path)
    self.batch_size = max(1, int(arg1_batch_size))
    self.dev = arg2_dev or torch.device("cuda" if torch.cuda.is_available() else "cpu")
    self.shuffle = bool(arg3_shuffle)
    self.rng = np.random.default_rng(int(arg4_seed))
    self.env = lmdb.open(self.lmdb_path, readonly=True, lock=False, readahead=False, meminit=False)
    with self.env.begin(write=False) as txn:
      meta = json.loads(txn.get(b"__meta__").decode("utf-8"))
    self.count = int(meta["count"])
    self.sz = int(meta["size"])
    self.stream = torch.cuda.Stream(device=self.dev) if (self.dev.type == "cuda") else None

  def __len__(self):
    return self.count // self.batch_size

  def _fetch_batch_cpu(self, arg0_indices):
    bs = len(arg0_indices)
    sz = self.sz
    obs = np.empty((bs, 3, sz, sz), dtype=np.uint8)
    cln = np.empty((bs, 3, sz, sz), dtype=np.uint8)
    edg = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    ied = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    lnd = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    afm = np.empty((bs, 2, sz, sz), dtype=np.int8)
    z3m = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    pth = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    fid = np.empty((bs, sz, sz), dtype=np.int32)
    typ = np.empty((bs,), dtype=np.int64)
    mod = np.empty((bs,), dtype=np.int64)
    with self.env.begin(write=False) as txn:
      for bi, idx_k in enumerate(arg0_indices):
        d = hvs.unpack_shard(txn.get(f"{int(idx_k):06d}".encode("ascii")), sz)
        obs[bi] = d["obs_rgb"].transpose(2, 0, 1)
        cln[bi] = d["clean_rgb"].transpose(2, 0, 1)
        edg[bi, 0] = d["gt_edge"]
        ied[bi, 0] = d["gt_int_edge"]
        lnd[bi, 0] = d["gt_land"]
        afm[bi] = d["gt_afm"]
        z3m[bi, 0] = d["gt_z3"]
        pth[bi, 0] = d["gt_pt"]
        fid[bi] = d["gt_face_id"].astype(np.int32)
        typ[bi] = d["typology_id"]
        mod[bi] = d["modality_id"]
    return {
      "obs_u8": torch.from_numpy(obs).pin_memory(),
      "clean_u8": torch.from_numpy(cln).pin_memory(),
      "edge_u8": torch.from_numpy(edg).pin_memory(),
      "int_edge_u8": torch.from_numpy(ied).pin_memory(),
      "land_u8": torch.from_numpy(lnd).pin_memory(),
      "afm_i8": torch.from_numpy(afm).pin_memory(),
      "z3_u8": torch.from_numpy(z3m).pin_memory(),
      "pt_u8": torch.from_numpy(pth).pin_memory(),
      "face_id_i32": torch.from_numpy(fid).pin_memory(),
      "typ": torch.from_numpy(typ).pin_memory(),
      "mod": torch.from_numpy(mod).pin_memory(),
    }

  def _to_gpu(self, arg0_cpu):
    dev = self.dev
    out = {}
    ctx = torch.cuda.stream(self.stream) if self.stream is not None else torch.no_grad()
    with ctx:
      nb = self.stream is not None
      out["obs"] = arg0_cpu["obs_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["clean"] = arg0_cpu["clean_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["edge"] = arg0_cpu["edge_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["int_edge"] = arg0_cpu["int_edge_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["land"] = arg0_cpu["land_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["afm"] = arg0_cpu["afm_i8"].to(dev, non_blocking=nb).float() * (1.0 / 127.0)
      out["z3"] = arg0_cpu["z3_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["pt"] = arg0_cpu["pt_u8"].to(dev, non_blocking=nb).float() * (1.0 / 255.0)
      out["face_id"] = arg0_cpu["face_id_i32"].to(dev, non_blocking=nb)
      out["typ"] = arg0_cpu["typ"].to(dev, non_blocking=nb)
      out["mod"] = arg0_cpu["mod"].to(dev, non_blocking=nb)
    return out

  def __iter__(self):
    order = np.arange(self.count, dtype=np.int64)
    if self.shuffle:
      self.rng.shuffle(order)
    n_b = self.count // self.batch_size
    if n_b == 0:
      return
    nxt_box = [None]
    def _bg(sl):
      nxt_box[0] = self._fetch_batch_cpu(sl)
    th = threading.Thread(target=_bg, args=(order[0:self.batch_size],))
    th.start()
    for bi in range(n_b):
      th.join()
      cur = nxt_box[0]
      if bi + 1 < n_b:
        s0 = (bi + 1) * self.batch_size
        th = threading.Thread(target=_bg, args=(order[s0:s0 + self.batch_size],))
        th.start()
      gb = self._to_gpu(cur)
      if self.stream is not None:
        torch.cuda.current_stream(self.dev).wait_stream(self.stream)
      yield gb

  def close(self):
    if self.env is not None:
      self.env.close()
      self.env = None


if __name__ == "__main__":
  build_v8_oneshot_shards()

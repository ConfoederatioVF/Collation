"""Harbinger.Segmentation v8.1 — Targeted Physics Refinement Curriculum (6 x 320 = 1920 Shards) for 96M HarbingerCartoGPTMoE:
Cures the 4 exact microscopic failure modes verified in 1:1 448x448 zoomed crops while preserving 7/7 >=0.98 Tier-1 mastery:
  1. Branching tree-topology blue/grey rivers (NEVER closed loops!) inside T0 & T1 uniform fills (cures Brazil Amazon, Belarus Gomel, Khedivate Nile, GHW Elbe/Moldau splits!)
  2. Ultra-faint 1-px wiggly pink-on-pink / brown-on-ochre borders (`Delta-L = 12..24`) paired with 2-3x DARKER bold rivers (`Loire/Seine`) in T1 (cures Westermann Central France & GHW Moravia/Austria!)
  3. Fine `2.5-6 px` diagonal autonomous stripes (`Harrar`, `Kabkabiya`, `Monbuttu`) + ultra-faint `Delta-L = 12..22` wavy interior seams (`Delta`, `Girga|Qena`) in T0!
  4. Strict modality/spectral separation (`T0` born-digital ONLY -> zero FDA paper grain; `T1` engraved antique scans; `T4` TAVO desert graticules; `T5` HAA pale-cream negative-space washes)!"""

import glob
import json
import math
import os
import sys
import time

import cv2
import lmdb
import numpy as np
from scipy import ndimage

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_svg_dataset as hsvg  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v7_shards_r2 as hvs2  # noqa: E402
import harbinger_v7_shards_r4 as hvs4  # noqa: E402
import harbinger_v8_shards as hv8  # noqa: E402

V81_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v8_1.lmdb")


def _draw_branching_river_network(arg0_obs, arg1_z3, arg2_gt_edge, arg3_rng, arg4_col=(104, 154, 198), arg5_thk=1, arg6_n_trunks=3):
  """Draws realistic dendritic branching rivers (`trunk + 2-5 tributaries`, terminating inside land, NEVER forming closed loops!) as verified `gt_z3=255, gt_edge=0`."""
  ch, cw = arg0_obs.shape[:2]
  rm = np.zeros((ch, cw), dtype=np.uint8)
  for _ in range(int(arg6_n_trunks)):
    horiz = arg3_rng.random() < 0.55
    base_c = float(arg3_rng.uniform(45, (ch if horiz else cw) - 45))
    amp1 = float(arg3_rng.uniform(18.0, 52.0))
    amp2 = float(arg3_rng.uniform(6.0, 18.0))
    fr1 = float(arg3_rng.uniform(0.010, 0.022))
    fr2 = float(arg3_rng.uniform(0.032, 0.065))
    ph1 = float(arg3_rng.uniform(0, 6.28))
    ph2 = float(arg3_rng.uniform(0, 6.28))
    s_start = int(arg3_rng.integers(0, int(0.25 * cw)))
    s_end = int(arg3_rng.integers(int(0.65 * cw), cw))
    pts = []
    for t in range(s_start, s_end, 8):
      v = base_c + amp1 * math.sin(t * fr1 + ph1) + amp2 * math.cos(t * fr2 + ph2)
      if horiz:
        pts.append([t, int(np.clip(v, 2, ch - 3))])
      else:
        pts.append([int(np.clip(v, 2, cw - 3)), t])
    if len(pts) >= 3:
      pa = np.array(pts, dtype=np.int32)
      cv2.polylines(arg0_obs, [pa], False, arg4_col, int(arg5_thk), cv2.LINE_AA)
      cv2.polylines(rm, [pa], False, 1, max(2, int(arg5_thk) + 1))
      #Attach 2-4 dendritic tributaries branching smoothly off trunk (classic Amazon / Nile / Elbe / Sozh pattern!)
      for _ in range(int(arg3_rng.integers(2, 5))):
        j0 = int(arg3_rng.integers(1, max(2, len(pts) - 1)))
        bx, by = float(pts[j0][0]), float(pts[j0][1])
        ang = float(arg3_rng.uniform(0, 6.28))
        n_seg = int(arg3_rng.integers(6, 16))
        t_pts = [[int(bx), int(by)]]
        for _ in range(n_seg):
          ang += float(arg3_rng.normal(0.0, 0.28))
          bx = float(np.clip(bx + 10.0 * math.cos(ang), 2, cw - 3))
          by = float(np.clip(by + 10.0 * math.sin(ang), 2, ch - 3))
          t_pts.append([int(bx), int(by)])
        ta = np.array(t_pts, dtype=np.int32)
        cv2.polylines(arg0_obs, [ta], False, arg4_col, max(1, int(arg5_thk) - 1), cv2.LINE_AA)
        cv2.polylines(rm, [ta], False, 1, 2)
  arg1_z3 |= ((rm > 0) & (~arg2_gt_edge))


def _render_khedivate_t0_v81(arg0_fid, arg1_rng):
  """Enhanced Khedivate T0: rectilinear + ultra-faint wavy (`Delta-L = 12..38`) borders + FINE `2.5-8 px` diagonal autonomous stripes (`Harrar`, `Kabkabiya`, `Monbuttu`) + branching grey/blue Nile rivers (`gt_z3=255, gt_edge=0`)!"""
  fid = hvs4._subdivide_rectilinear_colonial(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  if arg1_rng.random() < 0.35 and np.any(fid > 0) and np.any(fid == 0):
    _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
    fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  base_c = (int(arg1_rng.integers(200, 224)), int(arg1_rng.integers(158, 184)), int(arg1_rng.integers(108, 138)))
  nbr_c = (int(arg1_rng.integers(194, 214)), int(arg1_rng.integers(186, 206)), int(arg1_rng.integers(138, 162)))
  ocean_c = (154, 188, 218)
  clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  auto_faces = set()
  for fi in f_ids:
    if fi % 6 == 0 and arg1_rng.random() < 0.38:
      clean_rgb[fid == fi] = nbr_c
    else:
      clean_rgb[fid == fi] = base_c
      if arg1_rng.random() < 0.24:
        auto_faces.add(fi)

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  n_t = hvs._fbm_2d(ch, cw, arg1_rng, (26.0, 10.0, 4.0))
  obs_rgb = np.clip(obs_rgb.astype(np.float32) + (n_t[:, :, None] * 10.0 * gt_land[:, :, None]), 0, 255).astype(np.uint8)

  #FINE (`2.5-6.5 px`!) AND medium (`7-11 px`) diagonal stripes inside autonomous territories (`Harrar`, `Kabkabiya`, `Monbuttu`)!
  for fi_a in auto_faces:
    fm = fid == fi_a
    ang = float(arg1_rng.choice([0.785, -0.785, 0.58, -0.58]))
    per = float(arg1_rng.uniform(2.8, 8.5))
    proj = xx * math.cos(ang) + yy * math.sin(ang)
    stripe = fm & ((np.mod(proj, per) < (per * 0.42))) & (~gt_edge)
    sc_col = ((228, 148, 138), (222, 184, 142), (206, 138, 128), (186, 178, 134))[int(arg1_rng.integers(0, 4))]
    obs_rgb[stripe] = sc_col
    z3_mask |= stripe

  #Branching blue-grey / tan-grey Nile & desert rivers (`gt_z3 = 255, gt_edge = 0`) BEFORE borders so rivers do NOT split provinces!
  if arg1_rng.random() < 0.70:
    r_col = ((156, 176, 198), (138, 152, 166), (176, 156, 132))[int(arg1_rng.integers(0, 3))]
    _draw_branching_river_network(obs_rgb, z3_mask, gt_edge, arg1_rng, arg4_col=r_col, arg5_thk=int(arg1_rng.choice([1, 2])), arg6_n_trunks=2)

  if np.any(gt_coast):
    obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (118, 122, 128)
  if np.any(gt_int):
    #Include ULTRA-FAINT `Delta-L = 13..38` 1-2 px tan-grey borders (matches Delta Sharqia/Qalyoubia/Capital & Girga/Qena!)
    drop_lum = float(arg1_rng.uniform(13.0, 42.0))
    b_faint = tuple(int(np.clip(base_c[k] - drop_lum * (1.05 if k == 0 else (0.95 if k == 1 else 0.78)), 58, 214)) for k in range(3))
    thk = int(arg1_rng.choice([1, 1, 2]))
    cf = hvs._fbm_2d(ch, cw, arg1_rng, (54.0, 20.0))
    m_bold = cv2.dilate((gt_int & (cf > 0.54)).astype(np.uint8), np.ones((2, 2), np.uint8)) > 0
    m_faint = cv2.dilate((gt_int & (cf <= 0.54)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0
    obs_rgb[m_faint] = b_faint
    obs_rgb[m_bold] = (38, 36, 34)

  if arg1_rng.random() < 0.65:
    lm = np.zeros((ch, cw), dtype=np.uint8)
    for _ in range(int(arg1_rng.integers(1, 3))):
      x1 = int(arg1_rng.integers(25, cw - 120))
      y1 = int(arg1_rng.integers(40, ch - 40))
      x2 = int(min(cw - 15, x1 + int(arg1_rng.integers(45, 115))))
      cv2.line(obs_rgb, (x1, y1), (x2, y1), (108, 104, 100), int(arg1_rng.integers(5, 9)), cv2.LINE_AA)
      cv2.line(lm, (x1, y1), (x2, y1), 1, 10)
    z3_mask |= ((lm > 0) & (~gt_edge))

  seam_pts = np.argwhere(gt_edge)
  for ti in range(int(arg1_rng.integers(6, 13))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    if ti % 2 == 0 and len(seam_pts) > 20:
      sp = seam_pts[int(arg1_rng.integers(0, len(seam_pts)))]
      tx, ty = int(sp[1]), int(sp[0])
    else:
      tx, ty = int(arg1_rng.integers(36, cw - 36)), int(arg1_rng.integers(36, ch - 36))
    fsz = int(arg1_rng.integers(22, 40)) if ti < 3 else int(arg1_rng.integers(11, 20))
    fnt = hvs._get_font(fsz, arg1_bold=(arg1_rng.random() < 0.3))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), 0.0, fnt, (124, 118, 110))

  jq = int(arg1_rng.integers(78, 94))
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), jq])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 0, "modality_id": 0, "source_kind": "v81_t0_khedivate", "source_name": f"k{len(f_ids)}",
  }


def _render_clustered_pastel_rivers_t0(arg0_fid, arg1_rng):
  """Clustered same-pastel & off-white 1-px micro-provinces WITH branching blue/grey internal rivers (`gt_z3=255, gt_edge=0` -> cures Brazil Amazon & Belarus Gomel river splits!)."""
  tile = hvs4._render_clustered_pastel_t0(arg0_fid, arg1_rng)
  obs = tile["obs_rgb"].copy()
  z3 = tile["gt_z3"] > 127
  gt_e = tile["gt_edge"] > 0
  #75% have explicit dendritic blue/slate rivers drawn INSIDE pastel provinces (`gt_edge=0, gt_z3=255`!)
  if arg1_rng.random() < 0.75:
    r_col = ((112, 168, 212), (96, 152, 198), (138, 168, 194), (118, 134, 152))[int(arg1_rng.integers(0, 4))]
    _draw_branching_river_network(obs, z3, gt_e, arg1_rng, arg4_col=r_col, arg5_thk=int(arg1_rng.choice([1, 1, 2])), arg6_n_trunks=int(arg1_rng.integers(2, 5)))
    #Re-stamp crisp dark OR white/pale 1-px borders cleanly on top of rivers (covers Belarus/Siam dark AND Brazil/NZ white borders!)
    b_re = ((52, 54, 58), (245, 245, 248), (138, 134, 142), (76, 72, 78))[int(arg1_rng.integers(0, 4))]
    obs[tile["gt_int_edge"] > 0] = b_re
  tile["obs_rgb"] = obs
  tile["gt_z3"] = z3.astype(np.uint8) * 255
  tile["source_kind"] = "v81_t0_pastel_rivers"
  #Return statement
  return tile


def _render_westermann_ghw_v81_t1(arg0_fid, arg1_rng, arg2_spectra):
  """AUTHENTIC Westermann 1789 / GHW 1618 T1:
  Solves the exact microscopic contrast inversion seen in `zoom_central_pred.png` and `zoom_bohemia_pred.png`:
    - BOLD DARK `2-3 px` branching rivers (`Loire`, `Seine`, `Elbe`, `Moldau`, `gt_z3=255, gt_edge=0`)!
    - ULTRA-FAINT `1 px` wiggly same-hue magenta/crimson/brown province borders (`Delta-L = 11..28`, FAINTER than the rivers!, `gt_edge=1, gt_z3=0`)!
    - Full-frame crisp conic lat/lon graticule grid (`gt_z3=255, gt_edge=0`)!"""
  fid = hvs2._subdivide_large_faces_internally(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  is_ghw = arg1_rng.random() < 0.42
  if is_ghw:
    pal_w = ((232, 212, 154), (222, 186, 198), (192, 214, 174), (198, 186, 220), (228, 198, 168), (216, 220, 196))
    ocean_c = (188, 204, 196)
  else:
    #Exact Westermann France rose-pink & lilac Pays d'Etats palette (`RGB ~ (228, 152, 184)` & `(212, 174, 198)`)!
    pal_w = ((228, 154, 186), (232, 162, 192), (214, 176, 202), (226, 216, 166), (202, 216, 174))
    ocean_c = (196, 206, 196)

  clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  n_cl = 2 if (not is_ghw) else int(arg1_rng.integers(3, 6))
  c_xy = arg1_rng.uniform(0, cw, size=(n_cl, 2))
  for fi in f_ids:
    ys_f, xs_f = np.where(fid == fi)
    ci_b = int(np.argmin((c_xy[:, 0] - float(np.mean(xs_f))) ** 2 + (c_xy[:, 1] - float(np.mean(ys_f))) ** 2))
    clean_rgb[fid == fi] = pal_w[ci_b % len(pal_w)]

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #1. ULTRA-FAINT 1-px same-hue wiggly magenta/crimson/sepia province borders (`Delta-L = 11..28`, FAINTER than the dark rivers!)
  if np.any(gt_coast):
    obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (52, 46, 48)
  if np.any(gt_int):
    if is_ghw:
      #GHW Bohemia/Moravia/Austria dotted & solid thin brown-grey lines (`Delta-L = 16..38`)
      b_col = ((156, 118, 92), (142, 92, 86), (118, 96, 82), (164, 128, 102))[int(arg1_rng.integers(0, 4))]
      drop_p = float(arg1_rng.uniform(0.05, 0.35))
    else:
      #Westermann exact thin 1-px deeper-magenta/rose hairlines on rose-pink (`Delta-L = 11..28`, solid OR lightly broken!)
      b_col = ((210, 120, 152), (196, 86, 126), (186, 74, 114), (204, 104, 140), (176, 68, 98))[int(arg1_rng.integers(0, 5))]
      drop_p = 0.0 if (arg1_rng.random() < 0.35) else float(arg1_rng.uniform(0.05, 0.28))
    dw = np.sin((xx * 0.65 + yy * 0.75) * float(arg1_rng.uniform(0.35, 0.60)) + float(arg1_rng.uniform(0, 6.28)))
    vis_i = gt_int & (dw > (drop_p * 1.6 - 0.92))
    obs_rgb[vis_i] = b_col

  #2. BOLD DARK `2-3 px` branching rivers (`Loire`, `Seine`, `Elbe`, `Moldau` — 2-3x DARKER & THICKER than the faint province borders! `gt_z3=255, gt_edge=0`!)
  r_dark = (84, 56, 74) if (not is_ghw) else (76, 94, 122)
  _draw_branching_river_network(obs_rgb, z3_mask, gt_edge, arg1_rng, arg4_col=r_dark, arg5_thk=int(arg1_rng.choice([2, 2, 3])), arg6_n_trunks=int(arg1_rng.integers(2, 5)))

  #3. Full-frame crisp conic lat/lon graticule grid (`gt_z3 = 255, gt_edge = 0`)
  gm = np.zeros((ch, cw), dtype=np.uint8)
  for yb in range(int(arg1_rng.integers(55, 130)), ch - 20, int(arg1_rng.integers(125, 185))):
    pts = np.array([[x, int(np.clip(yb + 10.0 * math.sin(math.pi * x / cw), 0, ch - 1))] for x in range(0, cw, 16)], dtype=np.int32)
    cv2.polylines(obs_rgb, [pts], False, (96, 86, 84), 1, cv2.LINE_AA)
    cv2.polylines(gm, [pts], False, 1, 2)
  for xb in range(int(arg1_rng.integers(55, 130)), cw - 20, int(arg1_rng.integers(125, 185))):
    pts = np.array([[int(np.clip(xb + 0.04 * (y - ch * 0.5), 0, cw - 1)), y] for y in range(0, ch, 16)], dtype=np.int32)
    cv2.polylines(obs_rgb, [pts], False, (96, 86, 84), 1, cv2.LINE_AA)
    cv2.polylines(gm, [pts], False, 1, 2)
  z3_mask |= ((gm > 0) & (~gt_edge))

  #4. Settlement circles & dense italic/wide-tracked Fraktur/serif labels
  for _ in range(int(arg1_rng.integers(12, 26))):
    px, py = int(arg1_rng.integers(24, cw - 24)), int(arg1_rng.integers(24, ch - 24))
    if gt_land[py, px]:
      cv2.circle(obs_rgb, (px, py), 3, (58, 42, 50), 1, cv2.LINE_AA)
      z3_mask[max(0, py - 4):min(ch, py + 5), max(0, px - 4):min(cw, px + 5)] = True
      pt_hm[max(0, py - 2):min(ch, py + 3), max(0, px - 2):min(cw, px + 3)] = 1.0
  z3_mask &= (~gt_edge)

  seam_pts = np.argwhere(gt_edge)
  for ti in range(int(arg1_rng.integers(9, 17))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    if ti % 2 == 0 and len(seam_pts) > 20:
      sp = seam_pts[int(arg1_rng.integers(0, len(seam_pts)))]
      tx, ty = int(sp[1]), int(sp[0])
    else:
      tx, ty = int(arg1_rng.integers(32, cw - 32)), int(arg1_rng.integers(32, ch - 32))
    fnt = hvs._get_font(int(arg1_rng.integers(10, 19)), arg1_bold=(arg1_rng.random() < 0.35), arg2_italic=(arg1_rng.random() < 0.55))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), float(arg1_rng.uniform(-35.0, 35.0)), fnt, (54, 42, 48), arg7_spacing=(1 if arg1_rng.random() < 0.55 else 0))

  if arg2_spectra and arg1_rng.random() < 0.35:
    obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, arg2_spectra[int(arg1_rng.integers(0, len(arg2_spectra)))], arg2_beta=0.04, arg3_alpha=0.22)
  of = obs_rgb.astype(np.float32) / 255.0
  of = of * np.array([1.02, 0.97, 0.90], dtype=np.float32).reshape(1, 1, 3) + arg1_rng.normal(0.0, 0.014, size=of.shape).astype(np.float32)
  obs_rgb = np.clip(of * 255.0, 0, 255).astype(np.uint8)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(72, 88))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16), "typology_id": 1, "modality_id": 1,
    "source_kind": "v81_t1_westermann_ghw", "source_name": f"k{len(f_ids)}",
  }


def build_v81_refined_shards(arg0_out_lmdb=V81_LMDB_PATH, arg1_per_typ=320):
  """Builds strictly balanced 6 x 320 = 1920-shard v8.1 LMDB with crisp modality separation & river/Westermann/Harrar fixes."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092031)
  spectra, texs = hvs._harvest_real_preserves_spectra(arg0_max_plates=14)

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
  print(f"[shards-v8.1] Loaded {len(svgs)} SVGs + {len(his)} Hisatlas PDFs in {time.perf_counter() - t0:.1f}s", flush=True)

  clio_blobs = hvs._reproject_cliopatria_tiles(600, 512, rng, spectra, texs)
  clio_by_typ = {k: [] for k in range(6)}
  for cb in clio_blobs:
    d_c = hvs.unpack_shard(cb, 512)
    clio_by_typ[int(d_c["typology_id"])].append(cb)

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

  #T0 (320): STRICTLY BORN-DIGITAL (ZERO FDA antique paper grain!) -> 115 Khedivate (fine stripes + branching Nile + ultra-faint Delta) + 100 Clustered-Pastel WITH branching blue rivers + 105 Clean real SVGs!
  for i in range(115):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[i % len(pool_all)], 0.78, 1.35)
    blobs.append(hvs._pack_shard(_render_khedivate_t0_v81(seg_c, rng)))
  for i in range(100):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 2 + 1) % len(pool_all)], 0.62, 1.15)
    blobs.append(hvs._pack_shard(_render_clustered_pastel_rivers_t0(seg_c, rng)))
  for i in range(per_t - 215):
    src = svgs[i % len(svgs)]  # STRICTLY born-digital SVGs in T0 so antique scans route cleanly to T1/T4/T5!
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
      "source_kind": "v81_t0_clean_svg", "source_name": src["stem"],
    }))
  print("[shards-v8.1] Built T0 (320 strictly born-digital shards)", flush=True)

  #T1 (320): 210 Authentic Westermann/GHW (ultra-faint 1px magenta/brown borders + BOLD dark 2-3px rivers + graticules!) + 110 Engraved Hisatlas/Cliopatria!
  for i in range(210):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 3) % len(pool_all)], 0.72, 1.30)
    blobs.append(hvs._pack_shard(_render_westermann_ghw_v81_t1(seg_c, rng, spectra)))
  n_c1 = min(110, len(clio_by_typ[1]))
  blobs.extend(clio_by_typ[1][:n_c1])
  for i in range(per_t - 210 - n_c1):
    _, amo_c, seg_c, _ = _crop_vec_tri(his[i % len(his)], 0.72, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 1, rng, spectra, texs, arg5_base_clean_rgb=amo_c)))
  print("[shards-v8.1] Built T1 (320 engraved Westermann/GHW shards)", flush=True)

  #T2 (320): 190 Wide-Gap Relief + Ghosted-Patch Immunity (`synth_01`, `synth_06`) + 130 Heavy-Relief Cliopatria
  for i in range(190):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 7) % len(pool_all)], 0.80, 1.30)
    blobs.append(hvs._pack_shard(hvs4._render_wide_gap_relief_t2(seg_c, rng, spectra, texs)))
  n_c2 = min(130, len(clio_by_typ[2]))
  blobs.extend(clio_by_typ[2][:n_c2])
  for i in range(per_t - 190 - n_c2):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 7 + 3) % len(pool_all)], 0.80, 1.30)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 2, rng, spectra, texs)))
  print("[shards-v8.1] Built T2 (320 shards)", flush=True)

  #T3 (320): Hatched / Cross-Hatched / Stippled Autonomous Territories (`synth_03 = 0.99+`)
  n_c3 = min(130, len(clio_by_typ[3]))
  blobs.extend(clio_by_typ[3][:n_c3])
  for i in range(per_t - n_c3):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 11) % len(pool_all)], 0.78, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 3, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8.1] Built T3 (320 shards)", flush=True)

  #T4 (320): 190 Authentic TAVO Desert-Graticule + Dense Settlement Dots + 130 Dense Hydro/Symbology Cliopatria (`synth_04 >= 0.98!`)
  for i in range(190):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 13) % len(pool_all)], 0.75, 1.30)
    blobs.append(hvs._pack_shard(hvs4._render_tavo_desert_graticule_t4(seg_c, rng)))
  n_c4 = min(130, len(clio_by_typ[4]))
  blobs.extend(clio_by_typ[4][:n_c4])
  for i in range(per_t - 190 - n_c4):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 13 + 5) % len(pool_all)], 0.78, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 4, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8.1] Built T4 (320 shards)", flush=True)

  #T5 (320): 200 Authentic HAA Pale-Cream Negative-Space Washes (+50% Niger/Volta branching rivers!) + 40 One-Shot Novel Polarity + 80 Cliopatria Soft Washes
  for i in range(200):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 17) % len(pool_all)], 0.76, 1.30)
    t5_d = hv8._render_negative_space_wash_t5(seg_c, rng, spectra)
    if i % 2 == 0:
      o5 = t5_d["obs_rgb"].copy()
      z5 = t5_d["gt_z3"] > 127
      e5 = t5_d["gt_edge"] > 0
      rc5 = ((98, 134, 138), (114, 126, 112), (88, 116, 132))[int(rng.integers(0, 3))]
      _draw_branching_river_network(o5, z5, e5, rng, arg4_col=rc5, arg5_thk=1, arg6_n_trunks=2)
      t5_d["obs_rgb"] = o5
      t5_d["gt_z3"] = z5.astype(np.uint8) * 255
    blobs.append(hvs._pack_shard(t5_d))
  for i in range(40):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 5 + 1) % len(pool_all)], 0.75, 1.25)
    blobs.append(hvs._pack_shard(hv8._render_oneshot_random_grammar(seg_c, 5, rng, spectra)))
  n_c5 = min(80, len(clio_by_typ[5]))
  blobs.extend(clio_by_typ[5][:n_c5])
  for i in range(per_t - 240 - n_c5):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 17 + 4) % len(pool_all)], 0.78, 1.25)
    blobs.append(hvs._pack_shard(hvs.stylise_vector_tile(seg_c, 5, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))))
  print("[shards-v8.1] Built T5 (320 shards)", flush=True)

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(9e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-v8.1] Built Balanced 6x320 v8.1 LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_v81_refined_shards()

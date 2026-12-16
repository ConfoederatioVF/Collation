"""Harbinger.Segmentation v7.0 Round-4 Zero-Poison Strictly Balanced 6x320 (1920-Shard) Curriculum LMDB Builder:
Eliminates stroke-only Z-3 poison via tri-state clutter (`0=clean, 128=ignore, 255=verified Z-3`), adds rectilinear
colonial T-junction borders + T0 autonomous stripes (Khedivate), authentic Westermann/GHW engraved tone-on-tone borders,
TAVO desert graticules + settlement dot clusters, wide-gap relief partial closure + ghosted relief immunity, and clean T0..T5 separation!"""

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

R4_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_r4.lmdb")


def _subdivide_rectilinear_colonial(arg0_fid, arg1_rng):
  """Adds authentic straight horizontal/vertical T-junction colonial borders (Khedivate Egypt/Sudan, NZ, Australia) inside land faces!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  nxt = int(fid.max()) + 1
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  arg1_rng.shuffle(f_ids)
  n_cuts = 0
  for fi in f_ids:
    if n_cuts >= 6:
      break
    m = fid == fi
    area = int(np.count_nonzero(m))
    if area < 4500:
      continue
    ys, xs = np.where(m)
    y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())
    if (y1 - y0) < 42 or (x1 - x0) < 42:
      continue
    #Purely horizontal or vertical rectilinear T-junction split (or L-shaped double split!)
    if arg1_rng.random() < 0.55:
      yc = int(arg1_rng.integers(y0 + 18, y1 - 17))
      sub = m.copy()
      sub[:yc, :] = False
    else:
      xc = int(arg1_rng.integers(x0 + 18, x1 - 17))
      sub = m.copy()
      sub[:, :xc] = False
    sa = int(np.count_nonzero(sub))
    if sa >= 1200 and (area - sa) >= 1200:
      fid[sub] = nxt
      nxt += 1
      n_cuts += 1
  #Return statement
  return fid


def _render_khedivate_t0_clean(arg0_fid, arg1_rng):
  """Zero-poison authentic Khedivate T0: rectilinear + curved faint tan-grey borders, subtle hillshade, striped autonomous faces, oversized grey labels + leader bars, ZERO graticules!"""
  fid = _subdivide_rectilinear_colonial(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  if arg1_rng.random() < 0.35 and np.any(fid > 0) and np.any(fid == 0):
    _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
    fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge = gt_e_u8 > 0
  gt_int = gt_i_u8 > 0
  gt_land = gt_l_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  base_c = (int(arg1_rng.integers(200, 224)), int(arg1_rng.integers(158, 184)), int(arg1_rng.integers(108, 138)))
  nbr_c = (int(arg1_rng.integers(194, 214)), int(arg1_rng.integers(186, 206)), int(arg1_rng.integers(138, 162)))
  ocean_c = (154, 188, 218)
  clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  auto_faces = set()
  for fi in f_ids:
    if fi % 6 == 0 and arg1_rng.random() < 0.40:
      clean_rgb[fid == fi] = nbr_c
    else:
      clean_rgb[fid == fi] = base_c
      if arg1_rng.random() < 0.16:
        auto_faces.add(fi)

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  #Subtle digital terrain texture inside land
  n_t = hvs._fbm_2d(ch, cw, arg1_rng, (26.0, 10.0, 4.0))
  obs_rgb = np.clip(obs_rgb.astype(np.float32) + (n_t[:, :, None] * 10.0 * gt_land[:, :, None]), 0, 255).astype(np.uint8)

  #Authentic striped/hatched autonomous border zones (`Harrar`, `Kabkabiya`, `Monbuttu`) right inside T0!
  for fi_a in auto_faces:
    fm = fid == fi_a
    ang = float(arg1_rng.choice([0.785, -0.785, 0.52, -0.52]))
    per = float(arg1_rng.uniform(7.5, 12.5))
    proj = xx * math.cos(ang) + yy * math.sin(ang)
    stripe = fm & ((np.mod(proj, per) < (per * 0.34))) & (~gt_edge)
    sc_col = (224, 142, 132) if arg1_rng.random() < 0.65 else (218, 198, 132)
    obs_rgb[stripe] = sc_col
    z3_mask |= stripe

  if np.any(gt_coast):
    obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (118, 122, 128)
  if np.any(gt_int):
    #Very faint 1-2px tan-grey (`Delta-L = 16..46`) + occasional bold charcoal ADM0 border — ALL strictly `gt_edge=1, gt_z3=0`!
    drop_lum = float(arg1_rng.uniform(18.0, 46.0))
    b_faint = tuple(int(np.clip(base_c[k] - drop_lum * (1.05 if k == 0 else (0.95 if k == 1 else 0.78)), 58, 212)) for k in range(3))
    thk = int(arg1_rng.choice([1, 1, 2]))
    cf = hvs._fbm_2d(ch, cw, arg1_rng, (54.0, 20.0))
    m_bold = cv2.dilate((gt_int & (cf > 0.52)).astype(np.uint8), np.ones((2, 2), np.uint8)) > 0
    m_faint = cv2.dilate((gt_int & (cf <= 0.52)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0
    obs_rgb[m_faint] = b_faint
    obs_rgb[m_bold] = (38, 36, 34)

  #Oversized grey leader bars + grey labels of the SAME grey hue as faint borders (strictly `gt_z3=255, gt_edge=0`!)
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

  jq = int(arg1_rng.integers(74, 92))
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), jq])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 0, "modality_id": 0, "source_kind": "r4_t0_khedivate", "source_name": f"k{len(f_ids)}",
  }


def _render_clustered_pastel_t0(arg0_fid, arg1_rng):
  """Clustered same-pastel & off-white 1-px micro-province mosaics (Siam 1915, Central Asia, Belarus outer states!)."""
  fid_m = hvs2._subdivide_large_faces_internally(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  ch_m, cw_m = fid_m.shape[:2]
  gt_e, gt_i, gt_l, gt_a = hvs.compute_intent_gt_targets(fid_m, arg1_afm_radius=10.0)
  gt_e_b, gt_i_b = gt_e > 0, gt_i > 0

  #Half Siam-like pastel clusters, half Central-Asia-like pale-pink/off-white clusters with thin red/grey borders!
  is_ca_style = arg1_rng.random() < 0.45
  if is_ca_style:
    pal_p = ((246, 238, 236), (238, 240, 232), (244, 224, 212), (222, 232, 198), (238, 228, 178), (242, 242, 244))
    stroke_choices = ((208, 42, 38), (118, 114, 110), (54, 52, 50), (176, 56, 48))
  else:
    pal_p = ((212, 242, 198), (248, 242, 194), (242, 206, 236), (246, 212, 196), (206, 224, 244), (232, 234, 236))
    stroke_choices = ((46, 48, 52), (78, 82, 86), (32, 34, 38))

  clean_m = np.full((ch_m, cw_m, 3), (186, 224, 246), dtype=np.uint8)
  n_cl = int(arg1_rng.integers(3, 6))
  c_xy = arg1_rng.uniform(0, cw_m, size=(n_cl, 2))
  f_ids_m = [int(v) for v in np.unique(fid_m) if v > 0]
  for fi_m in f_ids_m:
    ys_m, xs_m = np.where(fid_m == fi_m)
    ci_b = int(np.argmin((c_xy[:, 0] - float(np.mean(xs_m))) ** 2 + (c_xy[:, 1] - float(np.mean(ys_m))) ** 2))
    clean_m[fid_m == fi_m] = pal_p[ci_b % len(pal_p)]

  obs_m = clean_m.copy()
  obs_m[gt_e_b & (~gt_i_b)] = (54, 60, 68)
  st_c = stroke_choices[int(arg1_rng.integers(0, len(stroke_choices)))]
  obs_m[gt_i_b] = st_c
  z3_m = np.zeros((ch_m, cw_m), dtype=bool)
  for fi_m in f_ids_m[:38]:
    ys_m, xs_m = np.where(fid_m == fi_m)
    if len(ys_m) < 100:
      continue
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    fnt = hvs._get_font(int(arg1_rng.integers(9, 16)), arg1_bold=(arg1_rng.random() < 0.35))
    hvs._draw_rotated_text_and_mask(obs_m, z3_m, w_t[:11], (float(np.mean(xs_m)), float(np.mean(ys_m))), 0.0, fnt, (34, 36, 40))
    #Occasional doubled-text overlay (`Central_Asia_1900` bilingual overlap!)
    if is_ca_style and arg1_rng.random() < 0.35:
      hvs._draw_rotated_text_and_mask(obs_m, z3_m, w_t[:9], (float(np.mean(xs_m)) + 8.0, float(np.mean(ys_m)) + 2.0), 0.0, fnt, (38, 38, 42))
  #Return statement
  return {
    "obs_rgb": obs_m, "clean_rgb": clean_m, "gt_edge": gt_e, "gt_int_edge": gt_i, "gt_land": gt_l, "gt_afm": gt_a,
    "gt_z3": (z3_m.astype(np.uint8) * 255), "gt_pt": np.zeros((ch_m, cw_m), dtype=np.uint8),
    "gt_face_id": np.clip(fid_m, 0, 65535).astype(np.uint16), "typology_id": 0, "modality_id": 0,
    "source_kind": "r4_t0_clustered_pastel", "source_name": f"k{len(f_ids_m)}",
  }


def _render_westermann_ghw_t1(arg0_fid, arg1_rng, arg2_spectra):
  """Authentic Westermann 1789 / GHW 1618 T1: uniform rose/lilac/tan-yellow blocks + thin 1-2px crimson/mauve/brown SOLID+DOTTED borders + full-frame conic graticules + winding rivers + Fraktur/serif labels!"""
  fid = hvs2._subdivide_large_faces_internally(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  #Two authentic sub-palettes: Westermann rose-pink/lilac France vs GHW yellow-ochre Habsburg + polychrome Kleinstaaten
  is_ghw = arg1_rng.random() < 0.45
  if is_ghw:
    pal_w = ((236, 214, 152), (226, 186, 198), (192, 216, 174), (198, 186, 224), (232, 198, 168), (218, 222, 198))
    ocean_c = (188, 204, 196)
  else:
    pal_w = ((228, 174, 192), (214, 182, 202), (232, 178, 194), (234, 216, 172), (206, 220, 176))
    ocean_c = (196, 206, 198)

  clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  #Spatial clusters so 5-12 adjacent provinces share the EXACT SAME pink or Habsburg-yellow fill!
  n_cl = 2 if (not is_ghw) else int(arg1_rng.integers(3, 6))
  c_xy = arg1_rng.uniform(0, cw, size=(n_cl, 2))
  for fi in f_ids:
    ys_f, xs_f = np.where(fid == fi)
    ci_b = int(np.argmin((c_xy[:, 0] - float(np.mean(xs_f))) ** 2 + (c_xy[:, 1] - float(np.mean(ys_f))) ** 2))
    clean_rgb[fid == fi] = pal_w[ci_b % len(pal_w)]

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #Curved blue-grey rivers BEFORE borders (`gt_z3 = 255, gt_edge = 0`)
  rm = np.zeros((ch, cw), dtype=np.uint8)
  for _ in range(int(arg1_rng.integers(2, 5))):
    ry0 = float(arg1_rng.uniform(40, ch - 40))
    pts_r = []
    for rx in range(0, cw, 12):
      ry = int(np.clip(ry0 + 38.0 * math.sin(rx * 0.015 + ry0 * 0.04) + 14.0 * math.cos(rx * 0.04), 0, ch - 1))
      pts_r.append([rx, ry])
    cv2.polylines(obs_rgb, [np.array(pts_r, dtype=np.int32)], False, (96, 108, 126), 1, cv2.LINE_AA)
    cv2.polylines(rm, [np.array(pts_r, dtype=np.int32)], False, 1, 2)
  z3_mask |= ((rm > 0) & (~gt_edge))

  #Full-frame periodic conic lat/lon graticule grid (`gt_z3 = 255, gt_edge = 0`)
  gm = np.zeros((ch, cw), dtype=np.uint8)
  for yb in range(int(arg1_rng.integers(55, 130)), ch - 20, int(arg1_rng.integers(125, 185))):
    pts = np.array([[x, int(np.clip(yb + 10.0 * math.sin(math.pi * x / cw), 0, ch - 1))] for x in range(0, cw, 16)], dtype=np.int32)
    cv2.polylines(obs_rgb, [pts], False, (98, 92, 86), 1, cv2.LINE_AA)
    cv2.polylines(gm, [pts], False, 1, 2)
  for xb in range(int(arg1_rng.integers(55, 130)), cw - 20, int(arg1_rng.integers(125, 185))):
    pts = np.array([[int(np.clip(xb + 0.04 * (y - ch * 0.5), 0, cw - 1)), y] for y in range(0, ch, 16)], dtype=np.int32)
    cv2.polylines(obs_rgb, [pts], False, (98, 92, 86), 1, cv2.LINE_AA)
    cv2.polylines(gm, [pts], False, 1, 2)
  z3_mask |= ((gm > 0) & (~gt_edge))

  #Coastlines & crisp tone-on-tone crimson/mauve/sepia SOLID + DOTTED interior borders (`gt_edge = 1, gt_z3 = 0`!)
  if np.any(gt_coast):
    obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (52, 48, 46)
  if np.any(gt_int):
    b_cols = ((172, 54, 68), (156, 48, 56), (92, 64, 62), (138, 58, 72), (108, 78, 66))
    bc_a = b_cols[int(arg1_rng.integers(0, len(b_cols)))]
    bc_b = b_cols[int(arg1_rng.integers(0, len(b_cols)))]
    drop_p = float(arg1_rng.uniform(0.0, 0.32))
    dw = np.sin((xx * 0.65 + yy * 0.75) * float(arg1_rng.uniform(0.32, 0.56)) + float(arg1_rng.uniform(0, 6.28)))
    vis_i = gt_int & (dw > (drop_p * 1.6 - 0.90))
    cf = hvs._fbm_2d(ch, cw, arg1_rng, (48.0, 16.0))
    thk = int(arg1_rng.choice([1, 1, 2]))
    obs_rgb[cv2.dilate((vis_i & (cf >= 0)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0] = bc_a
    obs_rgb[cv2.dilate((vis_i & (cf < 0)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0] = bc_b

  #Settlement circles + dense wide-tracked/curved serif labels (`gt_z3 = 255`)
  for _ in range(int(arg1_rng.integers(10, 24))):
    px, py = int(arg1_rng.integers(24, cw - 24)), int(arg1_rng.integers(24, ch - 24))
    if gt_land[py, px]:
      cv2.circle(obs_rgb, (px, py), 3, (46, 42, 40), 1, cv2.LINE_AA)
      cv2.circle(obs_rgb, (px, py), 1, (240, 232, 224), -1)
      z3_mask[max(0, py - 4):min(ch, py + 5), max(0, px - 4):min(cw, px + 5)] = True
      pt_hm[max(0, py - 2):min(ch, py + 3), max(0, px - 2):min(cw, px + 3)] = 1.0
  z3_mask &= (~gt_edge)

  seam_pts = np.argwhere(gt_edge)
  for ti in range(int(arg1_rng.integers(8, 16))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    if ti % 2 == 0 and len(seam_pts) > 20:
      sp = seam_pts[int(arg1_rng.integers(0, len(seam_pts)))]
      tx, ty = int(sp[1]), int(sp[0])
    else:
      tx, ty = int(arg1_rng.integers(32, cw - 32)), int(arg1_rng.integers(32, ch - 32))
    fnt = hvs._get_font(int(arg1_rng.integers(10, 19)), arg1_bold=(arg1_rng.random() < 0.4), arg2_italic=(arg1_rng.random() < 0.45))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), float(arg1_rng.uniform(-35.0, 35.0)), fnt, (44, 38, 38), arg7_spacing=(1 if arg1_rng.random() < 0.50 else 0))

  if arg2_spectra and arg1_rng.random() < 0.35:
    obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, arg2_spectra[int(arg1_rng.integers(0, len(arg2_spectra)))], arg2_beta=0.04, arg3_alpha=0.26)
  #Antique paper tone + JPEG
  of = obs_rgb.astype(np.float32) / 255.0
  of = of * np.array([1.02, 0.97, 0.89], dtype=np.float32).reshape(1, 1, 3) + arg1_rng.normal(0.0, 0.015, size=of.shape).astype(np.float32)
  obs_rgb = np.clip(of * 255.0, 0, 255).astype(np.uint8)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(68, 86))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16), "typology_id": 1, "modality_id": 1,
    "source_kind": "r4_t1_westermann_ghw", "source_name": f"k{len(f_ids)}",
  }


def _render_tavo_desert_graticule_t4(arg0_fid, arg1_rng):
  """Authentic TAVO B VIII 13 T4: pale beige desert background crossed by full-frame thin graticule grid (`gt_z3=255, gt_edge=0`) + dense coloured settlement dots + pointer callouts!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape[:2]
  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0

  desert_c = (242, 236, 212)
  pal_t = ((238, 242, 134), (244, 182, 202), (178, 224, 174), (242, 206, 168), (186, 202, 234), (242, 236, 212))
  clean_rgb = np.full((ch, cw, 3), (228, 238, 244), dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  for idx_f, fi in enumerate(f_ids):
    #Keep ~35% of largest outer regions pale beige desert (like TAVO Eastern/Western Desert!)
    clean_rgb[fid == fi] = desert_c if (idx_f % 3 == 0) else pal_t[idx_f % len(pal_t)]

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #Crisp full-frame regular grey-brown lat/lon graticule grid across BOTH desert and provinces (`gt_z3 = 255, gt_edge = 0`!)
  gm = np.zeros((ch, cw), dtype=np.uint8)
  sp_g = int(arg1_rng.integers(78, 128))
  ox, oy = int(arg1_rng.integers(15, sp_g)), int(arg1_rng.integers(15, sp_g))
  for yg in range(oy, ch, sp_g):
    cv2.line(obs_rgb, (0, yg), (cw - 1, yg), (156, 152, 142), 1)
    cv2.line(gm, (0, yg), (cw - 1, yg), 1, 2)
  for xg in range(ox, cw, sp_g):
    cv2.line(obs_rgb, (xg, 0), (xg, ch - 1), (156, 152, 142), 1)
    cv2.line(gm, (xg, 0), (xg, ch - 1), 1, 2)
  z3_mask |= ((gm > 0) & (~gt_edge))

  #Borders
  obs_rgb[gt_edge & (~gt_int)] = (66, 74, 82)
  obs_rgb[gt_int] = (62, 58, 56)

  #Dense archaeological settlement dot clusters (`120-340` coloured dots inside non-desert provinces!) + callout leader lines
  dot_cols = ((196, 44, 48), (44, 84, 172), (52, 142, 68), (156, 58, 148), (64, 62, 58))
  land_pts = np.argwhere(gt_land & (~gt_edge))
  if len(land_pts) > 50:
    n_d = min(len(land_pts) // 8, int(arg1_rng.integers(140, 340)))
    for idx_d in arg1_rng.choice(len(land_pts), size=n_d, replace=False):
      py, px = int(land_pts[idx_d, 0]), int(land_pts[idx_d, 1])
      rad = int(arg1_rng.choice([2, 3, 3, 4]))
      dc = dot_cols[int(arg1_rng.integers(0, len(dot_cols)))]
      cv2.circle(obs_rgb, (px, py), rad, dc, -1 if arg1_rng.random() < 0.65 else 1, cv2.LINE_AA)
      z3_mask[max(0, py - rad - 1):min(ch, py + rad + 2), max(0, px - rad - 1):min(cw, px + rad + 2)] = True
      pt_hm[max(0, py - 2):min(ch, py + 3), max(0, px - 2):min(cw, px + 3)] = 1.0
  #Thin callout pointer lines crossing borders (`gt_z3 = 255`)
  pm = np.zeros((ch, cw), dtype=np.uint8)
  for _ in range(int(arg1_rng.integers(6, 14))):
    x1, y1 = int(arg1_rng.integers(30, cw - 30)), int(arg1_rng.integers(30, ch - 30))
    x2 = int(np.clip(x1 + int(arg1_rng.integers(-85, 86)), 10, cw - 10))
    y2 = int(np.clip(y1 + int(arg1_rng.integers(-50, 51)), 10, ch - 10))
    cv2.line(obs_rgb, (x1, y1), (x2, y2), (108, 96, 142), 1, cv2.LINE_AA)
    cv2.line(pm, (x1, y1), (x2, y2), 1, 2)
  z3_mask |= ((pm > 0) & (~gt_edge))
  z3_mask &= (~gt_edge)

  for _ in range(int(arg1_rng.integers(8, 15))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    fnt = hvs._get_font(int(arg1_rng.integers(9, 15)), arg1_bold=(arg1_rng.random() < 0.4))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (int(arg1_rng.integers(30, cw - 30)), int(arg1_rng.integers(30, ch - 30))), 0.0, fnt, (42, 46, 86))

  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16), "typology_id": 4, "modality_id": 1,
    "source_kind": "r4_t4_tavo_graticule", "source_name": f"k{len(f_ids)}",
  }


def _render_wide_gap_relief_t2(arg0_fid, arg1_rng, arg2_spectra, arg3_tex):
  """Authentic synth_01 + synth_06 T2: uniform ochre/parchment heavy relief + WIDE 30-75 px rotated-text partial-closure gaps + ghosted non-border background tints (`gt_edge=0`)!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  base_c = (int(arg1_rng.integers(204, 228)), int(arg1_rng.integers(178, 206)), int(arg1_rng.integers(134, 166)))
  clean_rgb = np.full((ch, cw, 3), (156, 184, 212), dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  same_fill = arg1_rng.random() < 0.60
  for fi in f_ids:
    if same_fill:
      clean_rgb[fid == fi] = base_c
    else:
      jit = arg1_rng.integers(-24, 25, size=3)
      clean_rgb[fid == fi] = tuple(int(np.clip(base_c[k] + jit[k], 115, 240)) for k in range(3))

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  #Heavy mountain relief + hachures + subtle ghosted background terrain tint blobs (`gt_edge=0`, cures synth_06 false splits!)
  hill = hvs._fbm_2d(ch, cw, arg1_rng, (40.0, 16.0, 6.0))
  obs_rgb = np.clip(obs_rgb.astype(np.float32) + hill[:, :, None] * 26.0 * gt_land[:, :, None], 0, 255).astype(np.uint8)
  if arg3_tex and arg1_rng.random() < 0.60:
    rt = arg3_tex[int(arg1_rng.integers(0, len(arg3_tex)))]
    obs_rgb = np.clip(obs_rgb.astype(np.float32) + rt * float(arg1_rng.uniform(0.45, 0.90)) * gt_land[:, :, None], 0, 255).astype(np.uint8)

  if np.any(gt_coast):
    obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (42, 40, 38)
  if np.any(gt_int):
    #Wide broken dashes (`35-65%` missing ink!) + multi-tone grey/black border strokes
    freq = float(arg1_rng.uniform(0.08, 0.22))
    ang_d = float(arg1_rng.uniform(0, math.pi))
    wave = np.sin((xx * math.cos(ang_d) + yy * math.sin(ang_d)) * freq + float(arg1_rng.uniform(0, 6.28)))
    vis_i = gt_int & (wave > float(arg1_rng.uniform(-0.15, 0.35)))
    #Also carve explicit 35-70 px circular occlusion gaps directly over border segments!
    int_pts = np.argwhere(gt_int)
    text_gap_centers = []
    if len(int_pts) > 40:
      for _ in range(int(arg1_rng.integers(3, 6))):
        sp = int_pts[int(arg1_rng.integers(0, len(int_pts)))]
        rad_g = float(arg1_rng.uniform(18.0, 36.0))
        vis_i &= (((yy - sp[0]) ** 2 + (xx - sp[1]) ** 2) > (rad_g ** 2))
        text_gap_centers.append((int(sp[1]), int(sp[0])))
    cf = hvs._fbm_2d(ch, cw, arg1_rng, (50.0, 18.0))
    obs_rgb[cv2.dilate((vis_i & (cf >= 0)).astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (38, 36, 34)
    obs_rgb[cv2.dilate((vis_i & (cf < 0)).astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (118, 114, 108)
    #Stamp bold rotated serif words RIGHT OVER the carved gaps (`NORMANDY` / `DUCHY OF BRITTANY` exact physics!)
    for tx, ty in text_gap_centers:
      w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
      fnt = hvs._get_font(int(arg1_rng.integers(14, 24)), arg1_bold=True)
      hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), float(arg1_rng.uniform(-35.0, 35.0)), fnt, (34, 30, 28), arg7_spacing=1)

  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(64, 84))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 2, "modality_id": 1, "source_kind": "r4_t2_widegap_relief", "source_name": f"k{len(f_ids)}",
  }


def _render_haa_wash_t5(arg0_fid, arg1_rng, arg2_spectra):
  """Authentic HAA West Africa T5: soft borderless chromatic washes + internal curved rivers & labels that DO NOT SPLIT washes!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape[:2]
  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge, gt_int, gt_land = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0

  pal_h = ((162, 182, 138), (196, 178, 198), (176, 196, 198), (218, 206, 162), (206, 152, 172), (146, 162, 186), (214, 198, 152))
  clean_rgb = np.full((ch, cw, 3), (178, 194, 204), dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  for idx_f, fi in enumerate(f_ids):
    clean_rgb[fid == fi] = pal_h[idx_f % len(pal_h)]

  #Soft watercolour wash transition across region edges (purely chromatic wash with optional very faint dashed sub-borders)
  obs_rgb = cv2.GaussianBlur(clean_rgb, (5, 5), 1.4)
  z3_mask = np.zeros((ch, cw), dtype=bool)
  if np.any(gt_edge & (~gt_int)):
    obs_rgb[gt_edge & (~gt_int)] = (66, 70, 74)
  #Winding thin black/grey rivers running STRAIGHT THROUGH uniform washes (`gt_z3 = 255, gt_edge = 0` -> prevents Mossi_core river splits!)
  rm = np.zeros((ch, cw), dtype=np.uint8)
  for _ in range(int(arg1_rng.integers(3, 6))):
    ry0 = float(arg1_rng.uniform(35, ch - 35))
    pts_r = [[rx, int(np.clip(ry0 + 44.0 * math.sin(rx * 0.014 + ry0 * 0.03), 0, ch - 1))] for rx in range(0, cw, 10)]
    cv2.polylines(obs_rgb, [np.array(pts_r, dtype=np.int32)], False, (76, 80, 82), 1, cv2.LINE_AA)
    cv2.polylines(rm, [np.array(pts_r, dtype=np.int32)], False, 1, 2)
  z3_mask |= ((rm > 0) & (~gt_edge))

  for _ in range(int(arg1_rng.integers(8, 15))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    fnt = hvs._get_font(int(arg1_rng.integers(10, 17)), arg1_bold=(arg1_rng.random() < 0.5))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (int(arg1_rng.integers(30, cw - 30)), int(arg1_rng.integers(30, ch - 30))), float(arg1_rng.uniform(-16, 16)), fnt, (44, 42, 40))

  if arg2_spectra and arg1_rng.random() < 0.40:
    obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, arg2_spectra[int(arg1_rng.integers(0, len(arg2_spectra)))], arg2_beta=0.04, arg3_alpha=0.25)
  of = obs_rgb.astype(np.float32) / 255.0
  of = of * np.array([1.01, 0.98, 0.92], dtype=np.float32).reshape(1, 1, 3) + arg1_rng.normal(0.0, 0.015, size=of.shape).astype(np.float32)
  obs_rgb = np.clip(of * 255.0, 0, 255).astype(np.uint8)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(68, 86))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 5, "modality_id": 1, "source_kind": "r4_t5_haa_wash", "source_name": f"k{len(f_ids)}",
  }


def build_r4_zero_poison_shards(arg0_out_lmdb=R4_LMDB_PATH, arg1_per_typ=320):
  """Builds 100% zero-poison strictly balanced 6 x 320 = 1920-shard Round-4 LMDB (ZERO poisoned R1 replay!)."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092028)
  spectra, texs = hvs._harvest_real_preserves_spectra(arg0_max_plates=14)

  #Load verified non-withheld TRAIN SVGs (`27`) & Hisatlas PDFs (`86`) WITH tri-state zero-poison `gt_clutter` (`0/128/255`)!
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
  print(f"[shards-r4] Loaded {len(svgs)} zero-poison train SVGs + {len(his)} zero-poison Hisatlas PDFs in {time.perf_counter() - t0:.1f}s", flush=True)

  #Also harvest fresh 6-projection Cliopatria vector masks for pure geometric diversity across T1..T5!
  clio_blobs = hvs._reproject_cliopatria_tiles(640, 512, rng, spectra, texs)
  clio_by_typ = {k: [] for k in range(6)}
  for cb in clio_blobs:
    d_c = hvs.unpack_shard(cb, 512)
    clio_by_typ[int(d_c["typology_id"])].append(cb)
  print(f"[shards-r4] Generated 640 fresh Cliopatria shards by typology: {[len(clio_by_typ[k]) for k in range(6)]} ({time.perf_counter() - t0:.1f}s)", flush=True)

  pool_all = svgs + his
  sz = 512
  per_t = int(arg1_per_typ)
  blobs = []

  def _crop_vec_tri(src_d, sc_lo=0.58, sc_hi=1.35):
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

  #T0 (320): 120 Khedivate rectilinear+curved+autonomous + 90 Clustered-pastel/off-white 1px + 110 Zero-poison real SVGs/Hisatlas!
  for i in range(120):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[i % len(pool_all)], 0.78, 1.35)
    blobs.append(hvs._pack_shard(_render_khedivate_t0_clean(seg_c, rng)))
  for i in range(90):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 2 + 1) % len(pool_all)], 0.62, 1.15)
    blobs.append(hvs._pack_shard(_render_clustered_pastel_t0(seg_c, rng)))
  for i in range(per_t - 210):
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
      "source_kind": "r4_t0_clean_svg", "source_name": src["stem"],
    }))
  print("[shards-r4] Built T0 (320 shards: 120 Khedivate + 90 Clustered-1px + 110 Zero-Poison SVG/Hisatlas)", flush=True)

  #T1 (320): 200 Authentic Westermann/GHW tone-on-tone engraved + 120 Fresh polychrome engraved Cliopatria/Hisatlas
  for i in range(200):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 3) % len(pool_all)], 0.72, 1.30)
    blobs.append(hvs._pack_shard(_render_westermann_ghw_t1(seg_c, rng, spectra)))
  n_c1 = min(120, len(clio_by_typ[1]))
  blobs.extend(clio_by_typ[1][:n_c1])
  for i in range(per_t - 200 - n_c1):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 5 + 2) % len(pool_all)], 0.75, 1.25)
    t1 = hvs.stylise_vector_tile(seg_c, 1, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))
    t1["source_kind"] = "r4_t1_engraved"
    blobs.append(hvs._pack_shard(t1))
  print("[shards-r4] Built T1 (320 shards)", flush=True)

  #T2 (320): 170 Wide-Gap Relief + Ghosted-Patch Immunity + 150 Fresh Heavy-Relief Cliopatria/Vec
  for i in range(170):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 7) % len(pool_all)], 0.80, 1.30)
    blobs.append(hvs._pack_shard(_render_wide_gap_relief_t2(seg_c, rng, spectra, texs)))
  n_c2 = min(150, len(clio_by_typ[2]))
  blobs.extend(clio_by_typ[2][:n_c2])
  for i in range(per_t - 170 - n_c2):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 7 + 3) % len(pool_all)], 0.80, 1.30)
    t2 = hvs.stylise_vector_tile(seg_c, 2, rng, spectra, texs)
    t2["source_kind"] = "r4_t2_relief"
    blobs.append(hvs._pack_shard(t2))
  print("[shards-r4] Built T2 (320 shards)", flush=True)

  #T3 (320): 100% Fresh Hatched / Cross-Hatched / Stippled Autonomous Territories (`synth_03 = 0.99+`)
  n_c3 = min(140, len(clio_by_typ[3]))
  blobs.extend(clio_by_typ[3][:n_c3])
  for i in range(per_t - n_c3):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 11) % len(pool_all)], 0.78, 1.25)
    t3 = hvs.stylise_vector_tile(seg_c, 3, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))
    t3["source_kind"] = "r4_t3_hatched"
    blobs.append(hvs._pack_shard(t3))
  print("[shards-r4] Built T3 (320 shards)", flush=True)

  #T4 (320): 180 Authentic TAVO Desert-Graticule + Dot-Cluster + Callouts + 140 Fresh Hydro/Symbology Cliopatria/Vec
  for i in range(180):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 13) % len(pool_all)], 0.75, 1.30)
    blobs.append(hvs._pack_shard(_render_tavo_desert_graticule_t4(seg_c, rng)))
  n_c4 = min(140, len(clio_by_typ[4]))
  blobs.extend(clio_by_typ[4][:n_c4])
  for i in range(per_t - 180 - n_c4):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 13 + 5) % len(pool_all)], 0.78, 1.25)
    t4 = hvs.stylise_vector_tile(seg_c, 4, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))
    t4["source_kind"] = "r4_t4_symbology"
    blobs.append(hvs._pack_shard(t4))
  print("[shards-r4] Built T4 (320 shards)", flush=True)

  #T5 (320): 180 Authentic HAA West Africa Soft Washes (internal rivers do NOT split!) + 140 Fresh Borderless Wash Cliopatria/Vec
  for i in range(180):
    _, _, seg_c, _ = _crop_vec_tri(pool_all[(i * 17) % len(pool_all)], 0.78, 1.30)
    blobs.append(hvs._pack_shard(_render_haa_wash_t5(seg_c, rng, spectra)))
  n_c5 = min(140, len(clio_by_typ[5]))
  blobs.extend(clio_by_typ[5][:n_c5])
  for i in range(per_t - 180 - n_c5):
    _, amo_c, seg_c, _ = _crop_vec_tri(pool_all[(i * 17 + 4) % len(pool_all)], 0.78, 1.25)
    t5 = hvs.stylise_vector_tile(seg_c, 5, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))
    t5["source_kind"] = "r4_t5_wash"
    blobs.append(hvs._pack_shard(t5))
  print("[shards-r4] Built T5 (320 shards)", flush=True)

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(8e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-r4] Built ZERO-POISON Balanced 6x320 Round-4 LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_r4_zero_poison_shards()


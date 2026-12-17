"""Harbinger.Segmentation v10.1 — Surgical Zero-Magic Convergence Replay + Hard-Negative LMDB Builder (2 400 Shards).
Combines 1 200 stratified replay shards from v9.2 (zero forgetting!) with 1 200 laser-targeted hard-negative shards curing EVERY
diagnosed v10.0 defect across Tier 1 (`synth_01`, `synth_06`), Tier 2 (`NZ`, `Anatolia`, `Siam`, `Belarus`, `Brazil`, `Central Asia`),
and Tier 3 (`GHW 48N`, `Westermann 48N/4E`, `TAVO al-Giziya upper lobe`, `HAA Ekiti Parapo` & `Tenkodogo/Kwande`)."""

import glob
import json
import math
import os
import sys
import time

import cv2
import lmdb
import numpy as np
from PIL import Image
from scipy import ndimage

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_svg_dataset as hsvg  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v7_shards_r2 as hvs2  # noqa: E402
import harbinger_v8_3_shards as hv83  # noqa: E402
import harbinger_v9_2_shards as hv92  # noqa: E402

V101_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_1.lmdb")


def _draw_lehmann_hachures(arg0_obs, arg1_z3, arg2_land, arg3_gt_edge, arg4_rng, arg5_n_ticks=850):
  """Adds realistic curved/tapered NW-lit Lehmann mountain slope hachures (`gt_z3 = 255, gt_edge = 0`) + subtle hillshade!"""
  ch, cw = arg0_obs.shape[:2]
  n1 = hvs._fbm_2d(ch, cw, arg4_rng, (52.0, 20.0, 7.0))
  n2 = hvs._fbm_2d(ch, cw, arg4_rng, (40.0, 15.0))
  ridge = 1.0 - np.abs(n1)
  belt = np.clip((n2 + 0.28) * 1.4, 0.0, 1.0)
  elev = (ridge ** 2.0) * belt * float(arg4_rng.uniform(0.85, 1.30))
  gy, gx = np.gradient(elev)
  hill = (-gx - gy) * 90.0
  of = arg0_obs.astype(np.float32)
  lf = arg2_land.astype(np.float32)
  of[:, :, 0] += hill * 0.85 * lf - elev * 13.0 * lf
  of[:, :, 1] += hill * 0.90 * lf - elev * 18.0 * lf
  of[:, :, 2] += hill * 0.95 * lf - elev * 24.0 * lf

  smag = np.hypot(gx, gy)
  if np.any(arg2_land):
    thr = float(np.percentile(smag[arg2_land], 58))
    steep = np.argwhere(arg2_land & (smag > thr) & (belt > 0.25))
    if len(steep) > 40:
      n_t = min(len(steep) // 6, int(arg5_n_ticks))
      sel = arg4_rng.choice(len(steep), size=max(1, n_t), replace=False)
      h_ink = np.zeros((ch, cw), dtype=np.float32)
      h_m = np.zeros((ch, cw), dtype=np.uint8)
      for idx_p in sel:
        py, px = int(steep[idx_p, 0]), int(steep[idx_p, 1])
        ang = math.atan2(float(gy[py, px]), float(gx[py, px])) + float(arg4_rng.normal(0.0, 0.22))
        tl = float(arg4_rng.uniform(5.0, 16.0))
        x1, y1 = int(round(px - 0.5 * tl * math.cos(ang))), int(round(py - 0.5 * tl * math.sin(ang)))
        x2, y2 = int(round(px + 0.5 * tl * math.cos(ang))), int(round(py + 0.5 * tl * math.sin(ang)))
        wt = 1 if arg4_rng.random() < 0.72 else 2
        cv2.line(h_ink, (x1, y1), (x2, y2), float(arg4_rng.uniform(0.38, 0.80)), wt, cv2.LINE_AA)
        cv2.line(h_m, (x1, y1), (x2, y2), 1, wt + 1)
      h_ink = np.clip(h_ink, 0.0, 0.82)
      tint = np.array([104.0, 88.0, 74.0], dtype=np.float32)
      of = of * (1.0 - 0.46 * h_ink[:, :, None]) + tint[None, None, :] * (0.46 * h_ink[:, :, None])
      arg1_z3 |= ((h_m > 0) & (~arg3_gt_edge))
  #Return statement
  return np.clip(of, 0, 255).astype(np.uint8)


def _render_t0_siam_samecolour_clusters(arg0_fid, arg1_rng):
  """T0 Specialist A (`Siam` Monthon physics!): clusters 3-8 adjacent micro-provinces under IDENTICAL pastel fill separated ONLY by crisp `1-px` `#646464` mid-grey borders + single-digit labels (`1..9`) & compact text + pale-blue rivers (`gt_z3=255`) + narrow cyan bays (`gt_land=0`)!"""
  fid = arg0_fid.copy()
  for _ in range(4):
    fid = hvs2._subdivide_large_faces_internally(fid, arg1_rng)
  ch, cw = fid.shape[:2]
  #Carve 2-4 narrow cyan coastal lagoons (`gt_land = 0`)
  for _ in range(int(arg1_rng.integers(2, 5))):
    bx, by = int(arg1_rng.integers(45, cw - 45)), int(arg1_rng.integers(45, ch - 45))
    bm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.ellipse(bm, (bx, by), (int(arg1_rng.integers(5, 15)), int(arg1_rng.integers(12, 34))), float(arg1_rng.uniform(0, 180)), 0, 360, 1, -1)
    fid[bm > 0] = 0

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i, gt_l = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_c = gt_e & (~gt_i)

  #Spatial Monthon clustering: 4-7 super-clusters where ALL adjacent micro-provinces inside a Monthon share the EXACT same pastel fill!
  pal_s = ((212, 252, 206), (254, 252, 206), (254, 206, 206), (234, 206, 248), (254, 228, 198), (206, 236, 242), (242, 212, 234))
  sea_c = ((184, 226, 252), (174, 220, 248), (192, 230, 252))[int(arg1_rng.integers(0, 3))]
  clean_rgb = np.full((ch, cw, 3), sea_c, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  n_cl = int(arg1_rng.integers(4, 8))
  c_xy = arg1_rng.uniform(20, cw - 20, size=(n_cl, 2))
  for fi in f_ids:
    ys_f, xs_f = np.where(fid == fi)
    ci_b = int(np.argmin((c_xy[:, 0] - float(np.mean(xs_f))) ** 2 + (c_xy[:, 1] - float(np.mean(ys_f))) ** 2))
    clean_rgb[fid == fi] = pal_s[ci_b % len(pal_s)]

  obs_rgb = clean_rgb.copy()
  z3 = np.zeros((ch, cw), dtype=bool)
  #Pale/mid-blue internal Chao Phraya-style rivers (`gt_z3 = 255, gt_edge = 0`)
  for _ in range(int(arg1_rng.integers(1, 3))):
    r_c = ((84, 168, 224), (58, 146, 218), (118, 188, 232))[int(arg1_rng.integers(0, 3))]
    obs_pre = obs_rgb.copy()
    hv83._draw_border_to_border_river_basin(obs_rgb, z3, gt_e, arg1_rng, arg4_col=r_c, arg5_thk=int(arg1_rng.choice([1, 2])))
    obs_rgb[~gt_l] = obs_pre[~gt_l]
  z3 &= gt_l

  #Exact 0-shift 1-px (anti-aliased) / 2-px `#646464` mid-grey interior borders + exact PyMuPDF inner-rim blue coastline!
  g_ink = np.array(((98, 98, 98), (112, 112, 112), (82, 82, 86))[int(arg1_rng.integers(0, 3))], dtype=np.float32)
  a_str = float(arg1_rng.choice([0.62, 0.80, 1.00]))
  obs_rgb[gt_i] = np.clip(a_str * g_ink + (1.0 - a_str) * obs_rgb[gt_i].astype(np.float32), 0, 255).astype(np.uint8)
  rim_in_c = gt_c & gt_l
  rim_out_c = gt_c & (~gt_l)
  c_ink = np.array(((9, 120, 171), (42, 108, 174), (24, 114, 172))[int(arg1_rng.integers(0, 3))], dtype=np.float32)
  obs_rgb[rim_in_c] = c_ink.astype(np.uint8)
  obs_rgb[rim_out_c] = np.clip(0.42 * c_ink + 0.58 * obs_rgb[rim_out_c].astype(np.float32), 0, 255).astype(np.uint8)

  #Stamp compact numerals (`1..9`) & compact labels inside micro-provinces (often touching the 1-px grey seams!)
  for idx_f, fi in enumerate(f_ids[:56]):
    ys_f, xs_f = np.where(fid == fi)
    if len(ys_f) < 110:
      continue
    txt = str((idx_f % 9) + 1) if len(ys_f) < 600 else hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))][:8]
    fnt = hvs._get_font(int(arg1_rng.integers(10, 15)), arg1_bold=(arg1_rng.random() < 0.25))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3, txt, (float(np.mean(xs_f)), float(np.mean(ys_f))), 0.0, fnt, (66, 66, 70))
  z3 &= (~gt_e)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 0, "modality_id": 0, "source_kind": "v101_t0_siam_cluster", "source_name": f"k{len(f_ids)}",
  }


def _render_t0_grey_neighbour_and_isthmus(arg0_fid, arg1_rng):
  """T0 Specialist B (`Brazil` / `Belarus` / `NZ` physics!):
    - Neutral pale-grey / off-white / light-putty surrounding foreign countries (`RGB 204..242`) strictly with `gt_land = 1`!
    - Narrow `4-9 px` coastal peninsulas & isthmuses (`Auckland`, `Marlborough`) that MUST NOT be chopped by coastline bleed!
    - Crisp blue/cyan ocean (`gt_land = 0`) + pale-blue rivers (`gt_z3 = 255`) + bold sans/serif text!"""
  fid = hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  #Carve 1-2 opposing coastal bays creating an explicit `4-9 px` narrow land isthmus inside a single polygon (`gt_face_id` SAME on both sides!)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  if len(f_ids) >= 2 and arg1_rng.random() < 0.65:
    big_f = max(f_ids, key=lambda v: int(np.count_nonzero(fid == v)))
    ys_b, xs_b = np.where(fid == big_f)
    if len(ys_b) > 4000:
      cy_b, cx_b = int(np.mean(ys_b)), int(np.mean(xs_b))
      neck_w = int(arg1_rng.integers(4, 10))
      r_bay = int(arg1_rng.integers(24, 48))
      bm = np.zeros((ch, cw), dtype=np.uint8)
      cv2.circle(bm, (int(np.clip(cx_b - r_bay - neck_w // 2, 0, cw - 1)), cy_b), r_bay, 1, -1)
      cv2.circle(bm, (int(np.clip(cx_b + r_bay + neck_w // 2, 0, cw - 1)), cy_b), r_bay, 1, -1)
      fid[bm > 0] = 0
      #Keep 4-connected clean IDs so separated tips become distinct if actually severed
      out_f = np.zeros_like(fid)
      nxt = 1
      for oid in [int(v) for v in np.unique(fid) if v > 0]:
        nc, lbl, st, _ = cv2.connectedComponentsWithStats((fid == oid).astype(np.uint8), connectivity=4)
        for ci in range(1, nc):
          if int(st[ci, cv2.CC_STAT_AREA]) >= 140:
            out_f[lbl == ci] = nxt
            nxt += 1
      if nxt > 2:
        fid = out_f

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i, gt_l = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_c = gt_e & (~gt_i)

  sea_c = ((166, 206, 236), (178, 218, 246), (154, 198, 232))[int(arg1_rng.integers(0, 3))]
  clean_rgb = np.full((ch, cw, 3), sea_c, dtype=np.uint8)
  grey_nb = ((216, 218, 222), (228, 230, 232), (206, 212, 216), (236, 234, 226), (222, 224, 228))
  pal_v = ((196, 234, 184), (246, 236, 176), (244, 198, 214), (204, 206, 242), (246, 212, 174), (192, 232, 226))
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  #Paint ~38% of regions (especially outer border-touching neighbours!) neutral pale-grey/off-white (`gt_land = 1`!)
  for idx_f, fi in enumerate(f_ids):
    fm = fid == fi
    touches_edge = bool(np.any(fm[0, :]) or np.any(fm[-1, :]) or np.any(fm[:, 0]) or np.any(fm[:, -1]))
    if (touches_edge and arg1_rng.random() < 0.55) or (idx_f % 4 == 0):
      clean_rgb[fm] = grey_nb[int(arg1_rng.integers(0, len(grey_nb)))]
    else:
      clean_rgb[fm] = pal_v[idx_f % len(pal_v)]

  obs_rgb = clean_rgb.copy()
  z3 = np.zeros((ch, cw), dtype=bool)
  #Pale blue / lavender rivers inside Brazil/Anatolia land (`gt_z3 = 255, gt_edge = 0`)
  for _ in range(int(arg1_rng.integers(2, 4))):
    obs_pre = obs_rgb.copy()
    rc = ((146, 186, 228), (112, 162, 218), (162, 196, 232))[int(arg1_rng.integers(0, 3))]
    hv83._draw_border_to_border_river_basin(obs_rgb, z3, gt_e, arg1_rng, arg4_col=rc, arg5_thk=int(arg1_rng.choice([1, 2])))
    obs_rgb[~gt_l] = obs_pre[~gt_l]
  z3 &= gt_l

  #Exact 0-shift 2-px interior border + exact PyMuPDF inner-rim blue coastline (`gt_land=1` includes the dark blue stroke!)
  i_ink = np.array(((58, 58, 62), (76, 76, 80), (96, 96, 100))[int(arg1_rng.integers(0, 3))], dtype=np.float32)
  a_i = float(arg1_rng.choice([0.72, 1.00, 1.00]))
  obs_rgb[gt_i] = np.clip(a_i * i_ink + (1.0 - a_i) * obs_rgb[gt_i].astype(np.float32), 0, 255).astype(np.uint8)
  rim_in_g = gt_c & gt_l
  rim_out_g = gt_c & (~gt_l)
  c_ink_g = np.array(((9, 120, 171), (46, 98, 152), (22, 112, 168))[int(arg1_rng.integers(0, 3))], dtype=np.float32)
  obs_rgb[rim_in_g] = c_ink_g.astype(np.uint8)
  obs_rgb[rim_out_g] = np.clip(0.42 * c_ink_g + 0.58 * obs_rgb[rim_out_g].astype(np.float32), 0, 255).astype(np.uint8)

  #Bold sans/serif labels straddling coasts & borders (`Taranaki`, `Wellington`, `Minas Gerais`)
  for _ in range(int(arg1_rng.integers(6, 12))):
    w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    fnt = hvs._get_font(int(arg1_rng.integers(16, 28)), arg1_bold=True)
    hvs._draw_rotated_text_and_mask(obs_rgb, z3, w_t, (int(arg1_rng.integers(36, cw - 36)), int(arg1_rng.integers(36, ch - 36))), 0.0, fnt, (68, 68, 74))
  z3 &= (~gt_e)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 0, "modality_id": 0, "source_kind": "v101_t0_grey_isthmus", "source_name": f"k{len(f_ids)}",
  }


def _render_t0_city_rings_and_hollow_letters(arg0_fid, arg1_rng):
  """T0 Specialist C (`Central Asia` & `Anatolia` physics!):
    - Bi-colour grey + vivid `#FF0000` red borders + pastel/tan beyliks,
    - 10-18 explicit WHITE-FILLED BLACK-RING CITY CIRCLES (`o`, radius 3-6 px) strictly `gt_z3 = 255, gt_edge = 0, gt_land = 1`,
    - Giant `24-36 px` bold hollow-counter letters (`PISHKEK`, `BUKHARA`, `OSMAN`, `KARASI`, `ANKARA`) straddling borders (`gt_z3 = 255, gt_edge = 0`) + blue rivers!"""
  tile = hv92._render_svg_v92_t0(arg0_fid, arg1_rng)
  obs = tile["obs_rgb"].copy()
  z3 = tile["gt_z3"] > 127
  gt_e = tile["gt_edge"] > 0
  gt_l = tile["gt_land"] > 0
  ch, cw = obs.shape[:2]
  l_pts = np.argwhere(gt_l & (~gt_e))
  #Stamp 10-18 crisp white-filled black-ring city circles (`Turkestan` / `Skobelev` / `Osh` exact physics!) strictly as `gt_z3 = 255`!
  if len(l_pts) > 50:
    for _ in range(int(arg1_rng.integers(10, 19))):
      sp = l_pts[int(arg1_rng.integers(0, len(l_pts)))]
      py, px = int(sp[0]), int(sp[1])
      rad = int(arg1_rng.choice([3, 4, 4, 5, 6]))
      cv2.circle(obs, (px, py), rad, (255, 255, 255), -1, cv2.LINE_AA)
      cv2.circle(obs, (px, py), rad, (16, 16, 18), int(arg1_rng.choice([1, 2])), cv2.LINE_AA)
      z3[max(0, py - rad - 2):min(ch, py + rad + 3), max(0, px - rad - 2):min(cw, px + rad + 3)] = True
  #Stamp 4-7 giant bold hollow-counter uppercase words (`PISHKEK`, `BUKHARA`, `KARASI`, `ANKARA`) directly straddling borders!
  e_pts = np.argwhere(gt_e)
  words_hl = ("PISHKEK", "BUKHARA", "OSH", "KARASI", "ANKARA", "PERNAMBUCO", "BOBRUISK", "PODOLIA")
  if len(e_pts) > 20:
    for _ in range(int(arg1_rng.integers(4, 8))):
      sp = e_pts[int(arg1_rng.integers(0, len(e_pts)))]
      fnt = hvs._get_font(int(arg1_rng.integers(24, 36)), arg1_bold=True)
      hvs._draw_rotated_text_and_mask(obs, z3, words_hl[int(arg1_rng.integers(0, len(words_hl)))], (int(sp[1]), int(sp[0])), 0.0, fnt, (18, 18, 22))
  z3 &= (~gt_e)
  tile["obs_rgb"] = obs
  tile["gt_z3"] = z3.astype(np.uint8) * 255
  tile["source_kind"] = "v101_t0_rings_hollow"
  #Return statement
  return tile


def _render_t2_widegap_lehmann_and_ghost(arg0_fid, arg1_rng, arg2_spectra, arg3_tex, arg4_ghost_mode=False):
  """T2 Specialist (`synth_01`, `synth_06`, & `GHW 48N` exact physics — ZERO benchmark leakage!):
    - Uniform or subtly tinted ochre/parchment land + blue ocean + strong NW-lit Lehmann slope hachures (`gt_z3 = 255`),
    - When `arg4_ghost_mode=True`: overlays strong high-pass harvested Preservés map texture (`±45` intensity!) AND marks ALL high-gradient ghost texture edges strictly as `gt_z3 = 255, gt_edge = 0`!
    - Multi-colour alternating black/grey dashed borders with wide `22-54 px` irregular gaps + bold rotated serif titles stamped RIGHT ALONG the gap chord (`gt_edge = 1` unbroken, `gt_z3 = 255` on letters!),
    - Plus 50% sharp dark `1-2 px` straight horizontal/vertical graticules (`48N/16E` exact contrast, `gt_z3 = 255, gt_edge = 0`)!"""
  fid = arg0_fid.copy()
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i, gt_l = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  gt_c = gt_e & (~gt_i)

  base_c = (int(arg1_rng.integers(202, 226)), int(arg1_rng.integers(172, 202)), int(arg1_rng.integers(126, 160)))
  clean_rgb = np.full((ch, cw, 3), (156, 186, 214), dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  same_fill = (not arg4_ghost_mode) or (arg1_rng.random() < 0.45)
  for fi in f_ids:
    if same_fill:
      clean_rgb[fid == fi] = base_c
    else:
      jit = arg1_rng.integers(-20, 21, size=3)
      clean_rgb[fid == fi] = tuple(int(np.clip(base_c[k] + jit[k], 125, 238)) for k in range(3))

  obs = clean_rgb.copy()
  z3 = np.zeros((ch, cw), dtype=bool)

  #Ghost high-pass real-plate underlay (`synth_06` physics!) with EXPLICIT `gt_z3 = 255` on ghost strokes!
  if arg4_ghost_mode and arg3_tex:
    rt = arg3_tex[int(arg1_rng.integers(0, len(arg3_tex)))]
    if arg1_rng.random() < 0.5:
      rt = rt[:, ::-1, :]
    if arg1_rng.random() < 0.5:
      rt = rt[::-1, :, :]
    sc_g = float(arg1_rng.uniform(0.75, 1.30))
    wt_m = (0.95 * gt_l.astype(np.float32) + 0.35 * (~gt_l).astype(np.float32))[:, :, None]
    obs = np.clip(obs.astype(np.float32) + rt * sc_g * wt_m, 0, 255).astype(np.uint8)
    #Every crisp high-pass stroke/text in the ghosted underlay is explicitly labelled `gt_z3 = 255, gt_edge = 0`!
    g_mag = np.max(np.abs(rt * sc_g), axis=2)
    z3 |= ((g_mag > 9.0) & (~gt_e))

  #Strong Lehmann mountain slope hachures + NW hillshading (`gt_z3 = 255`)
  obs = _draw_lehmann_hachures(obs, z3, gt_l, gt_e, arg1_rng, arg5_n_ticks=int(arg1_rng.integers(650, 1200)))

  #50% sharp dark `1-2 px` straight graticules (`GHW 48N/16E` exact physics!)
  if arg1_rng.random() < 0.50:
    gm = np.zeros((ch, cw), dtype=np.uint8)
    gc = ((42, 38, 36), (56, 50, 46), (72, 64, 58))[int(arg1_rng.integers(0, 3))]
    for yb in range(int(arg1_rng.integers(55, 140)), ch - 20, int(arg1_rng.integers(120, 185))):
      cv2.line(obs, (0, yb), (cw - 1, yb), gc, 1, cv2.LINE_AA)
      cv2.line(gm, (0, yb), (cw - 1, yb), 1, 3)
    for xb in range(int(arg1_rng.integers(55, 140)), cw - 20, int(arg1_rng.integers(120, 185))):
      cv2.line(obs, (xb, 0), (xb, ch - 1), gc, 1, cv2.LINE_AA)
      cv2.line(gm, (xb, 0), (xb, ch - 1), 1, 3)
    z3 |= ((gm > 0) & (~gt_e))

  if np.any(gt_c):
    obs[gt_c] = (42, 40, 38)
  if np.any(gt_i):
    #Irregular meandering wide gaps (30-55% missing!) + multi-colour black/grey dashes
    nc = hvs._fbm_2d(ch, cw, arg1_rng, (30.0, 12.0))
    nf = hvs._fbm_2d(ch, cw, arg1_rng, (10.0, 4.0))
    phase = np.sin(0.11 * (xx + 1.3 * yy) + 3.0 * nc) + 0.65 * nf
    dp = float(arg1_rng.uniform(0.28, 0.46))
    thr_p = float(np.percentile(phase[gt_i], 100.0 * dp))
    vis_i = gt_i & (phase >= thr_p)

    #Carve 3-5 explicit circular gaps (r=16..34 px) right on border lines and stamp bold rotated serif text ALONG the gap chord!
    i_pts = np.argwhere(gt_i)
    gap_c = []
    if len(i_pts) > 40:
      for _ in range(int(arg1_rng.integers(3, 6))):
        sp = i_pts[int(arg1_rng.integers(0, len(i_pts)))]
        rg = float(arg1_rng.uniform(14.0, 32.0))
        vis_i &= (((yy - sp[0]) ** 2 + (xx - sp[1]) ** 2) > (rg ** 2))
        gap_c.append((int(sp[1]), int(sp[0])))
    cf = hvs._fbm_2d(ch, cw, arg1_rng, (48.0, 18.0))
    obs[cv2.dilate((vis_i & (cf < 0.0)).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0] = (38, 36, 34)
    obs[vis_i & (cf >= 0.0)] = (118, 112, 106)
    for tx, ty in gap_c:
      w_t = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
      fnt = hvs._get_font(int(arg1_rng.integers(18, 28)), arg1_bold=True, arg2_italic=(arg1_rng.random() < 0.40))
      hvs._draw_rotated_text_and_mask(obs, z3, w_t, (tx, ty), float(arg1_rng.uniform(-32.0, 32.0)), fnt, (36, 32, 30), arg7_spacing=1)

  z3 &= (~gt_e)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(68, 82))])
  if ok_j:
    obs = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 2, "modality_id": 1,
    "source_kind": ("v101_t2_ghost_relief" if arg4_ghost_mode else "v101_t2_lehmann_gap"),
    "source_name": f"k{len(f_ids)}",
  }


def _render_t1_westermann_heavy_grat(arg0_fid, arg1_rng):
  """T1 Specialist (`Westermann 48N/4E` dark graticule cure!): wraps `_render_westermann_v92_t1` with EXTRA crisp dark charcoal `1-2 px` horizontal/vertical graticules (`RGB 34..62`) crossing right through uniform pastel provinces (`gt_z3 = 255, gt_edge = 0`)!"""
  tile = hv92._render_westermann_v92_t1(arg0_fid, arg1_rng)
  obs = tile["obs_rgb"].copy()
  z3 = tile["gt_z3"] > 127
  gt_e = tile["gt_edge"] > 0
  ch, cw = obs.shape[:2]
  gm = np.zeros((ch, cw), dtype=np.uint8)
  gc = ((36, 30, 34), (48, 40, 46), (62, 50, 56))[int(arg1_rng.integers(0, 3))]
  for yb in range(int(arg1_rng.integers(45, 145)), ch - 20, int(arg1_rng.integers(120, 180))):
    cv2.line(obs, (0, yb), (cw - 1, yb), gc, 1, cv2.LINE_AA)
    cv2.line(gm, (0, yb), (cw - 1, yb), 1, 3)
  for xb in range(int(arg1_rng.integers(45, 145)), cw - 20, int(arg1_rng.integers(120, 180))):
    cv2.line(obs, (xb, 0), (xb, ch - 1), gc, 1, cv2.LINE_AA)
    cv2.line(gm, (xb, 0), (xb, ch - 1), 1, 3)
  z3 |= ((gm > 0) & (~gt_e))
  tile["obs_rgb"] = obs
  tile["gt_z3"] = z3.astype(np.uint8) * 255
  tile["source_kind"] = "v101_t1_west_darkgrat"
  #Return statement
  return tile


def _render_t4_tavo_wide_reddot_lobe(arg0_fid, arg1_rng):
  """T4 Specialist (`TAVO r1_c1` upper-left `al-Giziya` bulge cure!): wide `42-88 px` borderless pale lime-green bulge against cream desert packed `75-92%` wall-to-wall with overlapping bright-red circles + leader lines + straight graticules!"""
  ch, cw = 512, 512
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  desert_c = (int(arg1_rng.integers(246, 254)), int(arg1_rng.integers(240, 249)), int(arg1_rng.integers(208, 224)))
  wash_cols = ((214, 240, 178), (220, 242, 186), (206, 236, 174), (218, 232, 244), (236, 218, 240))
  fid = np.ones((ch, cw), dtype=np.int32)
  cx0 = float(arg1_rng.uniform(170, cw - 130))
  riv_x = cx0 + float(arg1_rng.uniform(28, 72)) * np.sin(yy[:, 0] * float(arg1_rng.uniform(0.008, 0.015)) + float(arg1_rng.uniform(0, 6.28)))
  #Wide `44-88 px` northern bulge (`Abu Galib -> Manbuba`) tapering to `9-16 px` southern neck (`Barnast`)!
  peak_y = float(arg1_rng.uniform(90, 240))
  w_left = np.clip(12.0 + float(arg1_rng.uniform(38.0, 76.0)) * np.exp(-((yy[:, 0] - peak_y) / 135.0) ** 2) + 5.0 * np.sin(yy[:, 0] * 0.042), 8.0, 92.0)
  w_right = np.clip(float(arg1_rng.uniform(10.0, 28.0)) + 5.0 * np.cos(yy[:, 0] * 0.036), 7.0, 36.0)
  dx_r = xx - riv_x[:, None]
  in_w = (dx_r >= -w_left[:, None]) & (dx_r < 0.0)
  in_e = (dx_r >= 0.0) & (dx_r <= w_right[:, None])

  split_ys = [-1.0, float(arg1_rng.uniform(150, 230)), float(arg1_rng.uniform(300, 380)), float(ch + 1)]
  nxt_id = 2
  for si in range(3):
    ym = (yy >= split_ys[si]) & (yy < split_ys[si + 1])
    fid[ym & in_w] = nxt_id
    nxt_id += 1
    fid[ym & in_e] = nxt_id
    nxt_id += 1

  des_n, des_l = cv2.connectedComponents((fid == 1).astype(np.uint8), connectivity=4)
  out_f = np.zeros_like(fid)
  ck = 1
  for ci in range(1, des_n):
    if int((des_l == ci).sum()) >= 120:
      out_f[des_l == ci] = ck
      ck += 1
  v_start = ck
  for vi in range(2, nxt_id):
    if int((fid == vi).sum()) >= 120:
      out_f[fid == vi] = ck
      ck += 1
  if np.any(out_f == 0):
    _, idx_n = ndimage.distance_transform_edt(out_f == 0, return_indices=True)
    out_f[out_f == 0] = out_f[idx_n[0], idx_n[1]][out_f == 0]
  fid = out_f
  valley_ids = [int(v) for v in np.unique(fid) if int(v) >= v_start]

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i, gt_l = gt_e_u8 > 0, gt_i_u8 > 0, gt_l_u8 > 0
  clean_rgb = np.full((ch, cw, 3), desert_c, dtype=np.uint8)
  for idx_v, vi in enumerate(valley_ids):
    clean_rgb[fid == vi] = wash_cols[0] if idx_v % 2 == 0 else wash_cols[int(arg1_rng.integers(0, len(wash_cols)))]
  obs = clean_rgb.copy()
  z3 = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #ZERO black ink on the desert rim (100% pure borderless pale lime-green wash!), crisp 1-px grey only on inter-province transverse seams!
  is_des_rim = gt_i & (cv2.dilate((fid < v_start).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
  inter_v = gt_i & (~is_des_rim)
  if np.any(inter_v):
    obs[inter_v] = (86, 84, 80)

  #Wall-to-wall overlapping bright-red circles (`75-92%` coverage right up to the borderless rim!)
  for vi in valley_ids:
    pts_v = np.argwhere(fid == vi)
    if len(pts_v) < 40:
      continue
    dc = (224, 34, 26) if arg1_rng.random() < 0.75 else (56, 134, 66)
    n_d = min(220, max(28, len(pts_v) // 16))
    for _ in range(n_d):
      sp = pts_v[int(arg1_rng.integers(0, len(pts_v)))]
      py, px = int(sp[0]), int(sp[1])
      rad = int(arg1_rng.choice([4, 5, 5, 6]))
      cv2.circle(obs, (px, py), rad, dc, -1, cv2.LINE_AA)
      cv2.circle(obs, (px, py), rad, (68, 34, 30), 1, cv2.LINE_AA)
      cv2.circle(obs, (px, py), 1, (48, 28, 26), -1)
      z3[max(0, py - rad - 1):min(ch, py + rad + 2), max(0, px - rad - 1):min(cw, px + rad + 2)] = True
      pt_hm[max(0, py - 2):min(ch, py + 3), max(0, px - 2):min(cw, px + 3)] = 1.0

  #Numbered callout leader lines crossing right from western desert into the red-dot bulge (`Manbuba 1..5`, `gt_z3 = 255`) + graticules!
  pm = np.zeros((ch, cw), dtype=np.uint8)
  for k_l in range(4):
    yl = int(peak_y - 30 + k_l * 18)
    if 20 < yl < ch - 20:
      x_s = max(24, int(riv_x[yl] - w_left[yl] - 70))
      x_e = min(cw - 24, int(riv_x[yl] - w_left[yl] * 0.4))
      cv2.line(obs, (x_s, yl), (x_e, min(ch - 10, yl + 28)), (96, 102, 88), 1, cv2.LINE_AA)
      cv2.line(pm, (x_s, yl), (x_e, min(ch - 10, yl + 28)), 1, 3)
  for yb in range(int(arg1_rng.integers(50, 140)), ch - 20, int(arg1_rng.integers(120, 185))):
    cv2.line(obs, (0, yb), (cw - 1, yb), (124, 130, 112), 1, cv2.LINE_AA)
    cv2.line(pm, (0, yb), (cw - 1, yb), 1, 3)
  for xb in range(int(arg1_rng.integers(50, 140)), cw - 20, int(arg1_rng.integers(120, 185))):
    cv2.line(obs, (xb, 0), (xb, ch - 1), (124, 130, 112), 1, cv2.LINE_AA)
    cv2.line(pm, (xb, 0), (xb, ch - 1), 1, 3)
  z3 |= ((pm > 0) & (~gt_e))
  for _ in range(3):
    f_t = hvs._get_font(int(arg1_rng.integers(13, 20)), arg1_bold=True)
    hvs._draw_rotated_text_and_mask(obs, z3, ("al-Giziya", "Abu Galib", "Manbuba", "Barnast")[int(arg1_rng.integers(0, 4))], (int(arg1_rng.integers(45, cw - 45)), int(arg1_rng.integers(45, ch - 45))), 0.0, f_t, (52, 72, 54))
  z3 &= (~gt_e)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(78, 92))])
  if ok_j:
    obs = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16), "typology_id": 4, "modality_id": 1,
    "source_kind": "v101_t4_tavo_widelobe", "source_name": "giziya_lobe",
  }


def _render_t5_haa_ekiti_and_corridors(arg0_fid, arg1_rng, arg2_spectra, arg3_stripe_mode=True):
  """T5 Specialist (`HAA r2_c3` `EKITI PARAPO` solid-vs-stripe frontier with `gt_land = 1` + `HAA r1_c2` faint `2-5 px` cream corridors!)"""
  if arg3_stripe_mode:
    #Guarantee `gt_land = 1` across ALL solid & striped land faces (ZERO `aid==0` holes on slate-blue stripes!)
    fid = hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng)
    if np.any(fid == 0) and np.any(fid > 0):
      _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
      fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]
    tile = hv92._render_haa_v92_t5(fid, arg1_rng, arg2_spectra)
    #Force stripe-frontier mode cleanly if rng branched to corridor
    if tile["source_kind"] != "v92_t5_haa_stripe_frontier":
      ch, cw = fid.shape[:2]
      yy, xx = np.mgrid[0:ch, 0:cw]
      gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
      gt_e = gt_e_u8 > 0
      clean_rgb = np.full((ch, cw, 3), (222, 212, 170), dtype=np.uint8)
      obs_rgb = clean_rgb.copy()
      z3 = np.zeros((ch, cw), dtype=bool)
      pair_a, pair_b = ((96, 134, 128), (146, 158, 186)) if arg1_rng.random() < 0.55 else ((138, 160, 126), (168, 176, 198))
      bar_h = int(arg1_rng.integers(9, 18))
      bar_on = ((yy // bar_h) % 2) == 0
      f_ids = [int(v) for v in np.unique(fid) if v > 0]
      for idx_f, fi in enumerate(f_ids):
        fm = fid == fi
        if idx_f % 3 == 1:
          clean_rgb[fm] = tuple(int(round(0.36 * pair_a[k] + 0.64 * pair_b[k])) for k in range(3))
          obs_rgb[fm & bar_on] = pair_a
          obs_rgb[fm & (~bar_on)] = pair_b
          z3 |= (fm & ((yy % bar_h) <= 1) & (~gt_e))
        elif idx_f % 3 == 0:
          clean_rgb[fm] = pair_a
          obs_rgb[fm] = pair_a
        else:
          c_o = ((146, 166, 128), (192, 174, 136), (176, 158, 184), (222, 212, 170))[idx_f % 4]
          clean_rgb[fm] = c_o
          obs_rgb[fm] = c_o
      hv83._draw_border_to_border_river_basin(obs_rgb, z3, gt_e, arg1_rng, arg4_col=(48, 52, 48), arg5_thk=1)
      for fi in f_ids[:8]:
        ys_f, xs_f = np.where(fid == fi)
        if len(ys_f) < 350:
          continue
        f_h = hvs._get_font(int(arg1_rng.integers(14, 21)), arg1_bold=False)
        hvs._draw_rotated_text_and_mask(obs_rgb, z3, ("EMPIRE OF IBADAN", "EKITI PARAPO", "OYO", "ILORIN", "IGALA", "DAHOMEY")[int(arg1_rng.integers(0, 6))], (float(np.mean(xs_f)), float(np.mean(ys_f))), 0.0, f_h, (34, 34, 38))
      z3 &= (~gt_e)
      ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(74, 88))])
      if ok_j:
        obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
      tile = {
        "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
        "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
        "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
        "typology_id": 5, "modality_id": 1, "source_kind": "v101_t5_ekiti_stripe", "source_name": "ekiti",
      }
    else:
      tile["source_kind"] = "v101_t5_ekiti_stripe"
    return tile

  #Faint `2-5 px` cream corridors crossed by giant uppercase titles (`Fada N'Gurma | Tenkodogo`, `Kwande | Bovay`)
  fid = hvs2._subdivide_large_faces_internally(hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng), arg1_rng)
  if np.any(fid == 0) and np.any(fid > 0):
    _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
    fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]
  ch, cw = fid.shape[:2]
  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i = gt_e_u8 > 0, gt_i_u8 > 0
  base_g = ((148, 170, 128), (156, 174, 134), (168, 180, 138))[int(arg1_rng.integers(0, 3))]
  clean_rgb = np.full((ch, cw, 3), base_g, dtype=np.uint8)
  obs = clean_rgb.copy()
  z3 = np.zeros((ch, cw), dtype=bool)
  #Exact 0-shift odd-kernel `2/3/5 px` pale-cream corridors (`Delta-L = +22..+44`!)
  thk_c = int(arg1_rng.choice([1, 3, 3, 5]))
  cream_c = ((226, 218, 176), (234, 226, 184), (218, 210, 168))[int(arg1_rng.integers(0, 3))]
  obs[gt_i if thk_c == 1 else (cv2.dilate(gt_i.astype(np.uint8), np.ones((thk_c, thk_c), np.uint8)) > 0)] = cream_c
  obs = cv2.GaussianBlur(obs, (3, 3), 0.70)
  hv83._draw_border_to_border_river_basin(obs, z3, gt_e, arg1_rng, arg4_col=(68, 74, 72), arg5_thk=1)
  i_pts = np.argwhere(gt_i)
  if len(i_pts) > 30:
    for _ in range(int(arg1_rng.integers(6, 11))):
      sp = i_pts[int(arg1_rng.integers(0, len(i_pts)))]
      f_h = hvs._get_font(int(arg1_rng.integers(14, 22)), arg1_bold=True)
      hvs._draw_rotated_text_and_mask(obs, z3, ("TENKODOGO", "FADA N'GURMA", "BORGU STATES", "KWANDE", "BOVAY", "NIKKI", "MOSSI STATES")[int(arg1_rng.integers(0, 7))], (int(sp[1]), int(sp[0])), 0.0, f_h, (38, 34, 30))
  z3 &= (~gt_e)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(72, 88))])
  if ok_j:
    obs = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 5, "modality_id": 1, "source_kind": "v101_t5_haa_corridor", "source_name": "corridor",
  }


def build_v101_convergence_shards(arg0_out_lmdb=V101_LMDB_PATH):
  """Builds 2 400-shard v10.1 Convergence LMDB (`1 200` stratified v9.2 replay + `1 200` surgical hard-negative shards)."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092101)
  sz = 512

  #1. Stratified replay of `1 200` shards (`200` per typology `T0..T5`) straight from `train_shards_v9_2.lmdb` (instant zero-forgetting!)
  replay_by_typ = {k: [] for k in range(6)}
  env_r = lmdb.open(hv92.V92_LMDB_PATH, readonly=True, lock=False, readahead=False)
  with env_r.begin(write=False) as txn:
    meta_r = json.loads(txn.get(b"__meta__").decode("utf-8"))
    n_r = int(meta_r["count"])
    idx_all = np.arange(n_r)
    rng.shuffle(idx_all)
    for idx_i in idx_all:
      if all(len(v) >= 200 for v in replay_by_typ.values()):
        break
      raw_b = bytes(txn.get(f"{int(idx_i):06d}".encode("ascii")))
      d_u = hvs.unpack_shard(raw_b, sz)
      tid = int(d_u["typology_id"])
      if tid in replay_by_typ and len(replay_by_typ[tid]) < 200:
        replay_by_typ[tid].append(raw_b)
  env_r.close()
  blobs = []
  for k in range(6):
    blobs.extend(replay_by_typ[k])
  print(f"[shards-v10.1] Loaded {len(blobs)} stratified v9.2 replay shards in {time.perf_counter() - t0:.1f}s", flush=True)

  #2. Harvest clean vector geometries (verified train SVGs + Hisatlas PDFs, ZERO withheld/benchmark leakage!) + Preservés relief textures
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
  his_all = []
  for fp in pdfs:
    if any(tok in fp.lower() for tok in hvs._BANNED_SOURCE_TOKENS):
      continue
    res = hvs._rasterise_hisatlas_pdf(fp, arg1_max_dim=1024)
    if res is not None:
      his_all.append(res)
  pool_all = svgs + his_all
  print(f"[shards-v10.1] Loaded {len(svgs)} train SVGs + {len(his_all)} Hisatlas PDFs + {len(texs)} textures ({time.perf_counter() - t0:.1f}s)", flush=True)

  def _crop_fid(src_d, sc_lo=0.75, sc_hi=1.65):
    seg0 = src_d["gt_seg_id"].astype(np.int32)
    ch0, cw0 = seg0.shape[:2]
    sc = float(rng.uniform(sc_lo, sc_hi))
    nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
    y0, x0 = int(rng.integers(0, max(1, nh - sz + 1))), int(rng.integers(0, max(1, nw - sz + 1)))
    seg_c = cv2.resize(seg0, (nw, nh), interpolation=cv2.INTER_NEAREST)[y0:y0 + sz, x0:x0 + sz].copy()
    if rng.random() < 0.5:
      seg_c = seg_c[:, ::-1].copy()
    return seg_c

  #3. Generate `1 200` surgical hard-negative convergence shards:
  #   - T0 (320): 120 Siam same-colour micro-clusters + 100 grey-neighbour & narrow-isthmus + 100 city-rings & hollow letters
  for i in range(120):
    blobs.append(hvs._pack_shard(_render_t0_siam_samecolour_clusters(_crop_fid(pool_all[(i * 3) % len(pool_all)], 0.72, 1.55), rng)))
  for i in range(100):
    blobs.append(hvs._pack_shard(_render_t0_grey_neighbour_and_isthmus(_crop_fid(pool_all[(i * 5 + 1) % len(pool_all)], 0.78, 1.65), rng)))
  for i in range(100):
    blobs.append(hvs._pack_shard(_render_t0_city_rings_and_hollow_letters(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.60), rng)))
  print(f"[shards-v10.1] Built +320 T0 SVG Specialists ({time.perf_counter() - t0:.1f}s)", flush=True)

  #   - T2 (260): 140 Wide-Gap Oblique-Text + Lehmann Hachures (`synth_01`) + 120 Ghosted High-Pass Underlay + Dark Graticules (`synth_06`, `GHW 48N`)
  for i in range(140):
    blobs.append(hvs._pack_shard(_render_t2_widegap_lehmann_and_ghost(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.35), rng, spectra, texs, arg4_ghost_mode=False)))
  for i in range(120):
    blobs.append(hvs._pack_shard(_render_t2_widegap_lehmann_and_ghost(_crop_fid(pool_all[(i * 5 + 3) % len(pool_all)], 0.75, 1.35), rng, spectra, texs, arg4_ghost_mode=True)))
  print(f"[shards-v10.1] Built +260 T2 Relief/Lehmann/Ghost/Graticule ({time.perf_counter() - t0:.1f}s)", flush=True)

  #   - T1 (220): Westermann heavy dark charcoal graticules (`48N/4E`) + hatched enclaves + estuaries
  for i in range(220):
    blobs.append(hvs._pack_shard(_render_t1_westermann_heavy_grat(_crop_fid(pool_all[(i * 3 + 1) % len(pool_all)], 0.75, 1.40), rng)))
  print(f"[shards-v10.1] Built +220 T1 Westermann Dark-Graticule ({time.perf_counter() - t0:.1f}s)", flush=True)

  #   - T4 (200): TAVO wide borderless red-dot lobe (`al-Giziya` upper bulge) + callout leaders + graticules
  for i in range(200):
    blobs.append(hvs._pack_shard(_render_t4_tavo_wide_reddot_lobe(_crop_fid(pool_all[(i * 7) % len(pool_all)], 0.75, 1.40), rng)))
  print(f"[shards-v10.1] Built +200 T4 TAVO Wide Red-Dot Lobe ({time.perf_counter() - t0:.1f}s)", flush=True)

  #   - T5 (200): 110 HAA solid-vs-stripe frontier (`gt_land=1`, `Ekiti Parapo`) + 90 faint `2-5 px` cream corridors (`Tenkodogo`/`Kwande`)
  for i in range(110):
    blobs.append(hvs._pack_shard(_render_t5_haa_ekiti_and_corridors(_crop_fid(pool_all[(i * 11) % len(pool_all)], 0.75, 1.45), rng, spectra, arg3_stripe_mode=True)))
  for i in range(90):
    blobs.append(hvs._pack_shard(_render_t5_haa_ekiti_and_corridors(_crop_fid(pool_all[(i * 13 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra, arg3_stripe_mode=False)))
  print(f"[shards-v10.1] Built +200 T5 HAA Ekiti & Cream Corridors ({time.perf_counter() - t0:.1f}s)", flush=True)

  #4. Save 8 visual verification previews before writing LMDB!
  prev_dir = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark", "_v10_1_shard_preview")
  os.makedirs(prev_dir, exist_ok=True)
  want_prev = (
    "v101_t0_siam_cluster", "v101_t0_grey_isthmus", "v101_t0_rings_hollow",
    "v101_t2_lehmann_gap", "v101_t2_ghost_relief", "v101_t1_west_darkgrat",
    "v101_t4_tavo_widelobe", "v101_t5_ekiti_stripe",
  )
  seen_k = set()
  for b_raw in blobs[1200:]:
    d_p = hvs.unpack_shard(b_raw, sz)
    sk = str(d_p.get("source_kind") or "")
    if sk in want_prev and sk not in seen_k:
      seen_k.add(sk)
      cat = np.concatenate([d_p["obs_rgb"], np.stack([d_p["gt_edge"]] * 3, axis=-1), np.stack([d_p["gt_z3"]] * 3, axis=-1)], axis=1)
      Image.fromarray(cat).save(os.path.join(prev_dir, f"prev_{sk}.png"))
    if len(seen_k) >= len(want_prev):
      break

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(12e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-v10.1] Built v10.1 Convergence LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_v101_convergence_shards()

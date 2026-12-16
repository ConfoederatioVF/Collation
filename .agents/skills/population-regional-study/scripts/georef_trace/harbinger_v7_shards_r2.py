"""Harbinger.Segmentation v7.0 Round-2 Hard-Negative Shard Builder: Same-Colour Uniform-Fill Subdivisions, Dense SVG/Hisatlas Mosaics & All-Land Zooms."""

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

R2_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_r2.lmdb")

#Authentic uniform-fill palettes for same-colour administrative subdivision plates (Khedivate ochre, Westermann rose, HAA sage, GHW cream, monochrome parchment)
_UNIFORM_PALETTES = (
  (214, 172, 124),  # Khedivate Egypt ochre-tan
  (218, 178, 134),  # Upper Egypt warm tan
  (228, 176, 194),  # Westermann France 1789 rose-pink
  (214, 184, 198),  # Westermann pale lilac-pink
  (196, 206, 166),  # HAA Sokoto/Kano sage-green
  (224, 212, 184),  # Monochrome parchment / synth_01
  (234, 224, 196),  # GHW cream interior
  (204, 214, 192),  # TAVO pale Nile alluvial green
)


def _subdivide_large_faces_internally(arg0_fid, arg1_rng):
  """Adds realistic internal straight & smooth-curved sub-administrative seams strictly inside existing land faces."""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  nxt = int(fid.max()) + 1
  for oid in [int(v) for v in np.unique(fid) if v > 0]:
    om = fid == oid
    area = int(np.count_nonzero(om))
    if area < 18000:
      continue
    ys, xs = np.where(om)
    y0, y1 = int(ys.min()), int(ys.max())
    x0, x1 = int(xs.min()), int(xs.max())
    #Split into 2-4 subadmin units along straight horizontal/vertical OR gently curved historical lines
    n_cuts = int(arg1_rng.integers(1, 4))
    for _ in range(n_cuts):
      om_cur = fid == oid
      if int(np.count_nonzero(om_cur)) < 9000:
        break
      ys_c, xs_c = np.where(om_cur)
      mode = int(arg1_rng.integers(0, 3))
      if mode == 0:
        #Crisp straight horizontal subadmin border (Khedivate Upper Egypt / Minya / Asyut / Girga / Esna style!)
        cut_y = float(np.percentile(ys_c, float(arg1_rng.uniform(30, 70))))
        half = om_cur & (yy >= cut_y)
      elif mode == 1:
        #Crisp straight vertical subadmin border (Arish / Suez / Qena / Qoseir style!)
        cut_x = float(np.percentile(xs_c, float(arg1_rng.uniform(30, 70))))
        half = om_cur & (xx >= cut_x)
      else:
        #Smooth sinusoidal organic border
        ang = float(arg1_rng.uniform(0.0, math.pi))
        u = xx * math.cos(ang) + yy * math.sin(ang)
        v = -xx * math.sin(ang) + yy * math.cos(ang)
        cut_u = float(np.median(u[om_cur])) + float(arg1_rng.uniform(-12.0, 12.0))
        wave = float(arg1_rng.uniform(8.0, 22.0)) * np.sin(v / float(arg1_rng.uniform(38.0, 75.0)) + float(arg1_rng.uniform(0, 6.28)))
        half = om_cur & ((u + wave) >= cut_u)
      if int(np.count_nonzero(half)) >= 1200 and int(np.count_nonzero(om_cur & (~half))) >= 1200:
        fid[half] = nxt
        nxt += 1
  #Compact relabel connected components
  out = np.zeros_like(fid)
  k = 1
  for oid in [int(v) for v in np.unique(fid) if v > 0]:
    om = (fid == oid).astype(np.uint8)
    nc, lbl, st, _ = cv2.connectedComponentsWithStats(om, connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 220:
        out[lbl == ci] = k
        k += 1
  #Return statement
  return out


def _render_uniform_fill_subadmin_tile(arg0_fid, arg1_rng, arg2_spectra, arg3_tex):
  """Renders an adversarial SAME-COLOUR land plate divided ONLY by thin grey/black/crimson solid or dashed borders!"""
  fid = _subdivide_large_faces_internally(arg0_fid, arg1_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  #30% all-land zoomed crops (ZERO ocean — teaches `p_land = 1.0` on full-land crops like synth_05 & Khedivate Upper!)
  if arg1_rng.random() < 0.30 and np.any(fid > 0) and np.any(fid == 0):
    _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
    fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]

  gt_edge_u8, gt_int_u8, gt_land_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge = gt_edge_u8 > 0
  gt_int = gt_int_u8 > 0
  gt_land = gt_land_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  #Choose uniform land colour for the main realm (65% 100% identical fill across ALL provinces; 35% 2-tone empire vs neighbours!)
  base_col = _UNIFORM_PALETTES[int(arg1_rng.integers(0, len(_UNIFORM_PALETTES)))]
  alt_col = _UNIFORM_PALETTES[int(arg1_rng.integers(0, len(_UNIFORM_PALETTES)))]
  ocean_col = ((156, 188, 218), (172, 200, 222), (206, 214, 210))[int(arg1_rng.integers(0, 3))]
  clean_rgb = np.full((ch, cw, 3), ocean_col, dtype=np.uint8)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  two_tone = arg1_rng.random() < 0.35
  for fi in f_ids:
    c = alt_col if (two_tone and fi % 4 == 0) else base_col
    jit = arg1_rng.integers(-3, 4, size=3)
    clean_rgb[fid == fi] = tuple(int(np.clip(c[k] + jit[k], 115, 244)) for k in range(3))

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #Pick style sub-mode:
  #0 = Khedivate digital (thin 1-2px grey/sepia solid borders + thick black outer border + hollow big text + horizontal leader bars!)
  #1 = Westermann engraved (thin crimson/charcoal dashed borders + conic graticules + bold Fraktur text + thin rivers!)
  #2 = Heavy monochrome relief + wide-gap dashed pale-grey borders (`synth_01` / `HAA` style!)
  mode = int(arg1_rng.choice([0, 0, 1, 1, 2]))
  typ_id = 0 if mode == 0 else (1 if mode == 1 else 2)

  #Outer coastline / ADM0 border
  if np.any(gt_coast):
    c_thk = int(arg1_rng.choice([2, 3]))
    cd = cv2.dilate(gt_coast.astype(np.uint8), np.ones((c_thk, c_thk), np.uint8)) > 0
    obs_rgb[cd] = (34, 32, 32) if mode == 0 else (58, 54, 52)

  #Interior borders — ALWAYS TRUE `gt_int_edge = 1, gt_z3 = 0` EVEN WHEN BOTH SIDES ARE PIXEL-IDENTICAL COLOUR!
  if np.any(gt_int):
    if mode == 0:
      #Khedivate style: thin 1-2 px medium-grey / sepia-grey continuous or lightly broken borders!
      b_col = ((118, 112, 104), (132, 122, 108), (94, 88, 82), (52, 48, 44))[int(arg1_rng.integers(0, 4))]
      drop_p = float(arg1_rng.uniform(0.0, 0.16))
      thk = int(arg1_rng.choice([1, 2]))
    elif mode == 1:
      #Westermann style: thin crimson / dark-red / charcoal dashed & solid borders (15-42% gap!)
      b_col = ((172, 44, 52), (146, 52, 68), (64, 54, 58), (118, 48, 56))[int(arg1_rng.integers(0, 4))]
      drop_p = float(arg1_rng.uniform(0.12, 0.42))
      thk = int(arg1_rng.choice([1, 2]))
    else:
      #Monochrome heavy-relief wide-gap pale-grey / charcoal dashed borders!
      b_col = ((104, 100, 94), (62, 58, 54), (126, 118, 106))[int(arg1_rng.integers(0, 3))]
      drop_p = float(arg1_rng.uniform(0.25, 0.52))
      thk = int(arg1_rng.choice([1, 2]))

    if drop_p > 0.02:
      df = float(arg1_rng.uniform(0.20, 0.46))
      da = float(arg1_rng.uniform(0.0, math.pi))
      dw = np.sin((xx * math.cos(da) + yy * math.sin(da)) * df + float(arg1_rng.uniform(0, 6.28)))
      gf = hvs._fbm_2d(ch, cw, arg1_rng, (22.0, 9.0))
      vis_i = gt_int & (dw > (drop_p * 1.75 - 0.88)) & (gf > (drop_p * 1.0 - 0.72))
    else:
      vis_i = gt_int
    md = cv2.dilate(vis_i.astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0
    obs_rgb[md] = b_col

  #Add authentic Z-3 distractors strictly OFF `gt_edge`
  #Graticules (mode 1 & 2): span FULL canvas cleanly (global geometric cue distinguishing them from finite T-junction borders!)
  if mode in (1, 2) and arg1_rng.random() < 0.75:
    gm = np.zeros((ch, cw), dtype=np.uint8)
    gc = (88, 84, 80)
    stp = int(arg1_rng.integers(110, 170))
    crv = float(arg1_rng.uniform(-16.0, 16.0))
    for yb in range(int(arg1_rng.integers(40, 110)), ch - 20, stp):
      pts = np.array([[x, int(np.clip(yb + crv * math.sin(math.pi * x / cw), 0, ch - 1))] for x in range(0, cw, 16)], dtype=np.int32)
      cv2.polylines(obs_rgb, [pts], False, gc, 1, cv2.LINE_AA)
      cv2.polylines(gm, [pts], False, 1, 2)
    for xb in range(int(arg1_rng.integers(40, 110)), cw - 20, stp):
      pts = np.array([[int(np.clip(xb + 0.05 * (y - ch * 0.5), 0, cw - 1)), y] for y in range(0, ch, 16)], dtype=np.int32)
      cv2.polylines(obs_rgb, [pts], False, gc, 1, cv2.LINE_AA)
      cv2.polylines(gm, [pts], False, 1, 2)
    z3_mask |= ((gm > 0) & (~gt_edge))

  #Thick horizontal callout leader bars + oversized hollow-style grey serif labels (mode 0 Khedivate/synth_05!)
  if mode == 0 and arg1_rng.random() < 0.70:
    lm = np.zeros((ch, cw), dtype=np.uint8)
    for _ in range(int(arg1_rng.integers(1, 4))):
      x1 = int(arg1_rng.integers(25, cw - 120))
      y1 = int(arg1_rng.integers(40, ch - 40))
      x2 = int(min(cw - 15, x1 + int(arg1_rng.integers(45, 115))))
      cv2.line(obs_rgb, (x1, y1), (x2, y1), (104, 100, 96), int(arg1_rng.integers(5, 9)), cv2.LINE_AA)
      cv2.line(lm, (x1, y1), (x2, y1), 1, 10)
    z3_mask |= ((lm > 0) & (~gt_edge))

  #Multilingual labels crossing borders & sitting inside uniform provinces
  seam_pts = np.argwhere(gt_edge)
  n_txt = int(arg1_rng.integers(6, 14))
  for ti in range(n_txt):
    word = hvs._TOPONYMS[int(arg1_rng.integers(0, len(hvs._TOPONYMS)))]
    if ti % 2 == 0 and len(seam_pts) > 20:
      sp = seam_pts[int(arg1_rng.integers(0, len(seam_pts)))]
      tx, ty = int(sp[1]), int(sp[0])
    else:
      tx, ty = int(arg1_rng.integers(40, cw - 40)), int(arg1_rng.integers(40, ch - 40))
    fsz = int(arg1_rng.integers(28, 46)) if (mode == 0 and ti < 2) else int(arg1_rng.integers(12, 24))
    deg = 0.0 if (mode == 0 and arg1_rng.random() < 0.8) else float(arg1_rng.uniform(-38.0, 38.0))
    t_col = (108, 104, 100) if mode == 0 else (38, 34, 34)
    fnt = hvs._get_font(fsz, arg1_bold=(arg1_rng.random() < 0.55), arg2_italic=(arg1_rng.random() < 0.35))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, word, (tx, ty), deg, fnt, t_col, arg7_spacing=(1 if mode == 1 and arg1_rng.random() < 0.4 else 0))

  #Relief hillshade + Lehmann hachures on mode 2 (and subtly on mode 0/1)
  if mode == 2 or arg1_rng.random() < 0.40:
    rel_s = float(arg1_rng.uniform(0.70, 1.25)) if mode == 2 else float(arg1_rng.uniform(0.18, 0.50))
    n1 = hvs._fbm_2d(ch, cw, arg1_rng, (46.0, 18.0, 7.0))
    n2 = hvs._fbm_2d(ch, cw, arg1_rng, (36.0, 14.0))
    elev = ((1.0 - np.abs(n1)) ** 2.0) * np.clip((n2 + 0.25) * 1.4, 0.0, 1.0) * rel_s
    gy, gx = np.gradient(elev)
    hill = (-gx - gy) * 72.0
    of = obs_rgb.astype(np.float32)
    of[:, :, 0] += hill * 0.85 - elev * 10.0 * gt_land
    of[:, :, 1] += hill * 0.90 - elev * 14.0 * gt_land
    of[:, :, 2] += hill * 0.95 - elev * 18.0 * gt_land
    obs_rgb = np.clip(of, 0, 255).astype(np.uint8)
    if mode == 2 and arg3_tex and arg1_rng.random() < 0.45:
      rt = arg3_tex[int(arg1_rng.integers(0, len(arg3_tex)))]
      obs_rgb = np.clip(obs_rgb.astype(np.float32) + rt * float(arg1_rng.uniform(0.4, 0.8)), 0, 255).astype(np.uint8)

  if arg2_spectra and mode != 0 and arg1_rng.random() < 0.25:
    ra = arg2_spectra[int(arg1_rng.integers(0, len(arg2_spectra)))]
    obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, ra, arg2_beta=0.04, arg3_alpha=float(arg1_rng.uniform(0.18, 0.35)))

  #Lossy JPEG compression
  if mode > 0 or arg1_rng.random() < 0.55:
    jq = int(arg1_rng.integers(68, 88))
    ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), jq])
    if ok_j:
      obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

  #Return statement
  return {
    "obs_rgb": obs_rgb,
    "clean_rgb": clean_rgb,
    "gt_edge": gt_edge_u8,
    "gt_int_edge": gt_int_u8,
    "gt_land": gt_land_u8,
    "gt_afm": gt_afm,
    "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": typ_id,
    "modality_id": 0 if mode == 0 else 1,
    "source_kind": "r2_uniform_same_colour",
    "source_name": f"mode{mode}_k{len(f_ids)}",
  }


def build_r2_hard_shards(arg0_out_lmdb=R2_LMDB_PATH, arg1_n_uniform=560, arg2_n_dense_svg=280, arg3_n_dense_his=280):
  """Builds Round-2 focused hard-negative LMDB (`1 120` shards) curing same-colour interior borders, dense tiny-province SVGs & all-land zooms."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(20261215)
  spectra, texs = hvs._harvest_real_preserves_spectra(arg0_max_plates=14)

  #1. Load verified TRAIN SVGs (`27`, zero withheld family leakage!) & Hisatlas pure-vector PDFs (`86`)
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
  print(f"[shards-r2] Loaded {len(svgs)} train SVGs + {len(his)} pure-vector Hisatlas PDFs in {time.perf_counter() - t0:.1f}s", flush=True)

  pool_all = svgs + his
  blobs = []
  sz = 512

  #2. 560 Uniform-Fill Same-Colour Subdivision Shards (Khedivate, Westermann France, synth_01, synth_05, Sokoto!)
  for i in range(int(arg1_n_uniform)):
    src = pool_all[i % len(pool_all)]
    seg0 = src["gt_seg_id"].astype(np.int32)
    ch0, cw0 = seg0.shape[:2]
    sc = float(rng.uniform(0.75, 1.35))
    nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
    seg_r = cv2.resize(seg0, (nw, nh), interpolation=cv2.INTER_NEAREST)
    y0 = int(rng.integers(0, max(1, nh - sz + 1)))
    x0 = int(rng.integers(0, max(1, nw - sz + 1)))
    crop_f = seg_r[y0:y0 + sz, x0:x0 + sz].copy()
    if rng.random() < 0.5:
      crop_f = crop_f[:, ::-1].copy()
    tile = _render_uniform_fill_subadmin_tile(crop_f, rng, spectra, texs)
    blobs.append(hvs._pack_shard(tile))
  print(f"[shards-r2] Built {len(blobs)} uniform-fill same-colour subdivision shards", flush=True)

  #3. 280 Dense Multi-Scale Clean & Text-Heavy SVG Shards + 280 Dense Hisatlas Shards (conquers Siam/Anatolia/CentralAsia/GHW!)
  for kind_lbl, src_list, count_k in (("r2_dense_svg", svgs, arg2_n_dense_svg), ("r2_dense_his", his, arg3_n_dense_his)):
    for i in range(int(count_k)):
      src = src_list[i % len(src_list)]
      rgb_f, amo_f, seg_f, clt_f = src["rgb"], src["amodal_rgb"], src["gt_seg_id"].astype(np.int32), src["gt_clutter"] > 0
      ch0, cw0 = seg_f.shape[:2]
      if i % 3 == 0:
        #Full-plate aspect-preserving fit (tiny provinces & exact ocean-vs-land framing!)
        sc = float(sz) / float(max(ch0, cw0))
        nh, nw = max(32, int(round(ch0 * sc))), max(32, int(round(cw0 * sc)))
        rgb_r = cv2.resize(rgb_f, (nw, nh), interpolation=cv2.INTER_AREA)
        amo_r = cv2.resize(amo_f, (nw, nh), interpolation=cv2.INTER_AREA)
        seg_r = cv2.resize(seg_f, (nw, nh), interpolation=cv2.INTER_NEAREST)
        clt_r = cv2.resize(clt_f.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST) > 0
        bg_c = tuple(int(v) for v in np.median(rgb_r[0, :], axis=0))
        obs_c = np.full((sz, sz, 3), bg_c, dtype=np.uint8)
        amo_c = np.full((sz, sz, 3), bg_c, dtype=np.uint8)
        seg_c = np.zeros((sz, sz), dtype=np.int32)
        clt_c = np.zeros((sz, sz), dtype=bool)
        y0, x0 = (sz - nh) // 2, (sz - nw) // 2
        obs_c[y0:y0 + nh, x0:x0 + nw] = rgb_r
        amo_c[y0:y0 + nh, x0:x0 + nw] = amo_r
        seg_c[y0:y0 + nh, x0:x0 + nw] = seg_r
        clt_c[y0:y0 + nh, x0:x0 + nw] = clt_r
      else:
        sc = float(rng.uniform(0.65, 1.25))
        nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
        rgb_r = cv2.resize(rgb_f, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)
        amo_r = cv2.resize(amo_f, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)
        seg_r = cv2.resize(seg_f, (nw, nh), interpolation=cv2.INTER_NEAREST)
        clt_r = cv2.resize(clt_f.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST) > 0
        y0 = int(rng.integers(0, max(1, nh - sz + 1)))
        x0 = int(rng.integers(0, max(1, nw - sz + 1)))
        obs_c = rgb_r[y0:y0 + sz, x0:x0 + sz].copy()
        amo_c = amo_r[y0:y0 + sz, x0:x0 + sz].copy()
        seg_c = seg_r[y0:y0 + sz, x0:x0 + sz].copy()
        clt_c = clt_r[y0:y0 + sz, x0:x0 + sz].copy()

      if i % 4 == 0:
        #Augment with heavy dense TAVO/Westermann symbology + text on real vector polygons!
        tile = hvs.stylise_vector_tile(seg_c, int(rng.choice([1, 3, 4])), rng, spectra, texs, arg5_base_clean_rgb=amo_c)
      else:
        gt_e, gt_i, gt_l, gt_a = hvs.compute_intent_gt_targets(seg_c, arg1_afm_radius=10.0)
        #Add extra bold overlapping black serif labels on 35% of clean SVGs (teaches Central Asia / Belarus double-text immunity!)
        if rng.random() < 0.35:
          for _ in range(int(rng.integers(5, 12))):
            w_t = hvs._TOPONYMS[int(rng.integers(0, len(hvs._TOPONYMS)))]
            tx, ty = int(rng.integers(35, sz - 35)), int(rng.integers(35, sz - 35))
            fnt = hvs._get_font(int(rng.integers(14, 24)), arg1_bold=(rng.random() < 0.6))
            hvs._draw_rotated_text_and_mask(obs_c, clt_c, w_t, (tx, ty), 0.0, fnt, (24, 24, 26))
        tile = {
          "obs_rgb": obs_c, "clean_rgb": amo_c, "gt_edge": gt_e, "gt_int_edge": gt_i,
          "gt_land": gt_l, "gt_afm": gt_a, "gt_z3": (clt_c.astype(np.uint8) * 255),
          "gt_pt": np.zeros((sz, sz), dtype=np.uint8), "gt_face_id": np.clip(seg_c, 0, 65535).astype(np.uint16),
          "typology_id": 0 if (i % 2 == 0) else 5, "modality_id": 0,
        }
      tile["source_kind"] = kind_lbl
      tile["source_name"] = str(src["stem"])
      blobs.append(hvs._pack_shard(tile))

  #4. Mix 480 diverse replay shards directly from Round-1 LMDB (0.5s raw copy -> zero forgetting of Cliopatria/relief/TAVO/hatching!)
  if os.path.isdir(hvs.DEFAULT_LMDB_PATH) or os.path.isfile(hvs.DEFAULT_LMDB_PATH):
    env_r1 = lmdb.open(hvs.DEFAULT_LMDB_PATH, readonly=True, lock=False, readahead=False)
    with env_r1.begin(write=False) as txn1:
      meta1 = json.loads(txn1.get(b"__meta__").decode("utf-8"))
      n1 = int(meta1["count"])
      pick1 = rng.choice(n1, size=min(480, n1), replace=False)
      for idx1 in pick1:
        b1 = txn1.get(f"{int(idx1):06d}".encode("ascii"))
        if b1 is not None:
          blobs.append(bytes(b1))
    env_r1.close()
    print(f"[shards-r2] Mixed {min(480, n1)} Round-1 replay shards (total={len(blobs)})", flush=True)

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(5e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-r2] Built Round-2 LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_r2_hard_shards()

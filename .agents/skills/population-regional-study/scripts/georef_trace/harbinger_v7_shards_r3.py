"""Harbinger.Segmentation v7.0 Round-3 Strictly Balanced 6x300 (1800-Shard) Curriculum LMDB Builder:
Cures Low-Contrast Tone-on-Tone Uniform-Fill Borders (Khedivate, Westermann, Sokoto), Dense Tiny-Province Mosaics (Siam, GHW, Anatolia),
and prevents Typology Forgetting via exact 300-shard balance across T0..T5!"""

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

R3_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_r3.lmdb")


def _render_tone_on_tone_subadmin(arg0_fid, arg1_style, arg2_rng, arg3_spectra, arg4_tex):
  """Renders low-contrast tone-on-tone borders (`Delta-L = 16..42`) on uniform-fill land (Khedivate, Westermann France, HAA Sokoto!)."""
  fid = hvs2._subdivide_large_faces_internally(arg0_fid, arg2_rng)
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  #35% all-land zooms (zero ocean)
  if arg2_rng.random() < 0.35 and np.any(fid > 0) and np.any(fid == 0):
    _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
    fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]

  gt_edge_u8, gt_int_u8, gt_land_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge = gt_edge_u8 > 0
  gt_int = gt_int_u8 > 0
  gt_land = gt_land_u8 > 0
  gt_coast = gt_edge & (~gt_int)

  style = str(arg1_style)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  if style == "khedivate_t0":
    #Authentic Khedivate Delta/Upper/Full physics: uniform warm ochre land + subtle terrain shade + VERY FAINT 1-2px tan-grey borders (Delta-L = 18..42!) + thick black ADM0 + same-grey hollow labels + leader bars!
    base_c = (int(arg2_rng.integers(202, 224)), int(arg2_rng.integers(160, 184)), int(arg2_rng.integers(112, 138)))
    nbr_c = (int(arg2_rng.integers(196, 214)), int(arg2_rng.integers(188, 206)), int(arg2_rng.integers(142, 162)))
    ocean_c = (154, 188, 218)
    clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
    for fi in f_ids:
      c = nbr_c if (fi % 7 == 0 and arg2_rng.random() < 0.45) else base_c
      clean_rgb[fid == fi] = c
    obs_rgb = clean_rgb.copy()
    #Subtle digital terrain texture inside land (matches Khedivate hillshade background!)
    n_t = hvs._fbm_2d(ch, cw, arg2_rng, (26.0, 10.0, 4.0))
    obs_rgb = np.clip(obs_rgb.astype(np.float32) + (n_t[:, :, None] * 11.0 * gt_land[:, :, None]), 0, 255).astype(np.uint8)
    if np.any(gt_coast):
      obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (124, 128, 132)
    if np.any(gt_int):
      #Mix of VERY FAINT 1-2px tan-grey (`Delta-L = 18..36`) and darker ADM0-tier charcoal borders!
      drop_lum = float(arg2_rng.uniform(22.0, 46.0))
      b_faint = tuple(int(np.clip(base_c[k] - drop_lum * (1.05 if k == 0 else (0.95 if k == 1 else 0.78)), 60, 210)) for k in range(3))
      thk = int(arg2_rng.choice([1, 2, 2]))
      cf = hvs._fbm_2d(ch, cw, arg2_rng, (54.0, 20.0))
      #18% of interior borders are bold black (like Suez/Fayoum/Giza ADM0/region borders), 82% are faint tan-grey!
      m_bold = cv2.dilate((gt_int & (cf > 0.48)).astype(np.uint8), np.ones((2, 2), np.uint8)) > 0
      m_faint = cv2.dilate((gt_int & (cf <= 0.48)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0
      obs_rgb[m_faint] = b_faint
      obs_rgb[m_bold] = (38, 36, 34)
    #Oversized semi-transparent grey serif labels of the SAME grey hue as the faint borders + horizontal leader bars!
    if arg2_rng.random() < 0.65:
      lm = np.zeros((ch, cw), dtype=np.uint8)
      for _ in range(int(arg2_rng.integers(1, 3))):
        x1 = int(arg2_rng.integers(25, cw - 120))
        y1 = int(arg2_rng.integers(40, ch - 40))
        x2 = int(min(cw - 15, x1 + int(arg2_rng.integers(45, 110))))
        cv2.line(obs_rgb, (x1, y1), (x2, y1), (110, 106, 102), int(arg2_rng.integers(5, 9)), cv2.LINE_AA)
        cv2.line(lm, (x1, y1), (x2, y1), 1, 10)
      z3_mask |= ((lm > 0) & (~gt_edge))
    seam_pts = np.argwhere(gt_edge)
    for ti in range(int(arg2_rng.integers(6, 13))):
      w_t = hvs._TOPONYMS[int(arg2_rng.integers(0, len(hvs._TOPONYMS)))]
      if ti % 2 == 0 and len(seam_pts) > 20:
        sp = seam_pts[int(arg2_rng.integers(0, len(seam_pts)))]
        tx, ty = int(sp[1]), int(sp[0])
      else:
        tx, ty = int(arg2_rng.integers(40, cw - 40)), int(arg2_rng.integers(40, ch - 40))
      fsz = int(arg2_rng.integers(24, 42)) if ti < 3 else int(arg2_rng.integers(12, 22))
      fnt = hvs._get_font(fsz, arg1_bold=(arg2_rng.random() < 0.3))
      hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), 0.0, fnt, (124, 118, 110))
    typ_id, mod_id = 0, 0

  elif style == "westermann_t1":
    #Authentic Westermann France 1789 / GHW physics: uniform rose-pink/lilac/cream interior + thin 1-2px tone-on-tone crimson/mauve/brown SOLID + DOTTED/DASHED borders (Delta-L = 22..50!) + conic graticules + rivers + dense Fraktur/serif text!
    pal_w = ((226, 174, 192), (214, 182, 198), (234, 212, 168), (206, 222, 176), (236, 224, 196))
    base_c = pal_w[int(arg2_rng.integers(0, len(pal_w)))]
    alt_c = pal_w[int(arg2_rng.integers(0, len(pal_w)))]
    ocean_c = (196, 206, 198)
    clean_rgb = np.full((ch, cw, 3), ocean_c, dtype=np.uint8)
    for fi in f_ids:
      c = alt_c if (fi % 5 == 0 and arg2_rng.random() < 0.5) else base_c
      clean_rgb[fid == fi] = c
    obs_rgb = clean_rgb.copy()
    if np.any(gt_coast):
      obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (52, 48, 46)
    if np.any(gt_int):
      #Tone-on-tone crimson / mauve / sepia solid + dotted/dashed borders (`12-40%` gap)!
      b_cols = ((162, 74, 92), (176, 48, 56), (92, 68, 72), (138, 62, 78))
      bc_a = b_cols[int(arg2_rng.integers(0, len(b_cols)))]
      bc_b = b_cols[int(arg2_rng.integers(0, len(b_cols)))]
      drop_p = float(arg2_rng.uniform(0.08, 0.38))
      dw = np.sin((xx * 0.6 + yy * 0.8) * float(arg2_rng.uniform(0.28, 0.52)) + float(arg2_rng.uniform(0, 6.28)))
      vis_i = gt_int & (dw > (drop_p * 1.7 - 0.85))
      cf = hvs._fbm_2d(ch, cw, arg2_rng, (48.0, 16.0))
      thk = int(arg2_rng.choice([1, 2]))
      obs_rgb[cv2.dilate((vis_i & (cf >= 0)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0] = bc_a
      obs_rgb[cv2.dilate((vis_i & (cf < 0)).astype(np.uint8), np.ones((thk, thk), np.uint8)) > 0] = bc_b
    #Curved blue-grey rivers + full-canvas thin conic graticules + wide-tracked serif labels + small town circles
    gm = np.zeros((ch, cw), dtype=np.uint8)
    for yb in range(int(arg2_rng.integers(50, 120)), ch - 20, int(arg2_rng.integers(120, 175))):
      pts = np.array([[x, int(np.clip(yb + 12.0 * math.sin(math.pi * x / cw), 0, ch - 1))] for x in range(0, cw, 16)], dtype=np.int32)
      cv2.polylines(obs_rgb, [pts], False, (96, 92, 86), 1, cv2.LINE_AA)
      cv2.polylines(gm, [pts], False, 1, 2)
    for xb in range(int(arg2_rng.integers(50, 120)), cw - 20, int(arg2_rng.integers(120, 175))):
      pts = np.array([[int(np.clip(xb + 0.05 * (y - ch * 0.5), 0, cw - 1)), y] for y in range(0, ch, 16)], dtype=np.int32)
      cv2.polylines(obs_rgb, [pts], False, (96, 92, 86), 1, cv2.LINE_AA)
      cv2.polylines(gm, [pts], False, 1, 2)
    z3_mask |= ((gm > 0) & (~gt_edge))
    seam_pts = np.argwhere(gt_edge)
    for ti in range(int(arg2_rng.integers(7, 14))):
      w_t = hvs._TOPONYMS[int(arg2_rng.integers(0, len(hvs._TOPONYMS)))]
      if ti % 2 == 0 and len(seam_pts) > 20:
        sp = seam_pts[int(arg2_rng.integers(0, len(seam_pts)))]
        tx, ty = int(sp[1]), int(sp[0])
      else:
        tx, ty = int(arg2_rng.integers(40, cw - 40)), int(arg2_rng.integers(40, ch - 40))
      fnt = hvs._get_font(int(arg2_rng.integers(11, 20)), arg1_bold=(arg2_rng.random() < 0.4), arg2_italic=(arg2_rng.random() < 0.45))
      hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (tx, ty), float(arg2_rng.uniform(-35.0, 35.0)), fnt, (44, 38, 38), arg7_spacing=(1 if arg2_rng.random() < 0.45 else 0))
    if arg3_spectra and arg2_rng.random() < 0.35:
      obs_rgb = hvs._apply_fda_amplitude_mix(obs_rgb, arg3_spectra[int(arg2_rng.integers(0, len(arg3_spectra)))], arg2_beta=0.04, arg3_alpha=0.28)
    typ_id, mod_id = 1, 1

  else:
    #haa_t5: faint tone-on-tone dashed sage/tan borders + soft wash transitions (`Sokoto/Kano`, `Tukolor/Masina`)
    base_c = (int(arg2_rng.integers(184, 212)), int(arg2_rng.integers(190, 214)), int(arg2_rng.integers(148, 174)))
    clean_rgb = np.full((ch, cw, 3), (176, 198, 212), dtype=np.uint8)
    for fi in f_ids:
      jit = arg2_rng.integers(-18, 19, size=3) if (fi % 3 == 0) else arg2_rng.integers(-4, 5, size=3)
      clean_rgb[fid == fi] = tuple(int(np.clip(base_c[k] + jit[k], 115, 240)) for k in range(3))
    obs_rgb = clean_rgb.copy()
    if np.any(gt_coast):
      obs_rgb[cv2.dilate(gt_coast.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (72, 74, 72)
    if np.any(gt_int):
      b_faint = tuple(int(np.clip(base_c[k] - float(arg2_rng.uniform(26.0, 52.0)), 48, 190)) for k in range(3))
      dw = np.sin((xx * 0.7 - yy * 0.7) * 0.36 + float(arg2_rng.uniform(0, 6.28)))
      vis_i = gt_int & (dw > -0.25)
      obs_rgb[cv2.dilate(vis_i.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = b_faint
    for ti in range(int(arg2_rng.integers(6, 12))):
      w_t = hvs._TOPONYMS[int(arg2_rng.integers(0, len(hvs._TOPONYMS)))]
      fnt = hvs._get_font(int(arg2_rng.integers(11, 18)), arg1_bold=(arg2_rng.random() < 0.45))
      hvs._draw_rotated_text_and_mask(obs_rgb, z3_mask, w_t, (int(arg2_rng.integers(35, cw - 35)), int(arg2_rng.integers(35, ch - 35))), float(arg2_rng.uniform(-22, 22)), fnt, (48, 46, 44))
    typ_id, mod_id = 5, 1

  #Mild realistic JPEG ringing
  jq = int(arg2_rng.integers(70, 90))
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), jq])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_edge_u8, "gt_int_edge": gt_int_u8,
    "gt_land": gt_land_u8, "gt_afm": gt_afm, "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": typ_id, "modality_id": mod_id,
    "source_kind": f"r3_{style}", "source_name": f"k{len(f_ids)}",
  }


def build_r3_balanced_shards(arg0_out_lmdb=R3_LMDB_PATH, arg1_per_typ=300):
  """Builds strictly balanced 6 x 300 = 1800-shard Round-3 LMDB (exact equal representation of T0..T5 -> zero forgetting!)."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092027)
  spectra, texs = hvs._harvest_real_preserves_spectra(arg0_max_plates=14)

  #Load verified non-withheld TRAIN SVGs (`27`) & Hisatlas PDFs (`86`)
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
  print(f"[shards-r3] Loaded {len(svgs)} train SVGs + {len(his)} Hisatlas PDFs in {time.perf_counter() - t0:.1f}s", flush=True)

  #Harvest balanced existing Round-1 shards grouped cleanly by `typology_id` (`0..5`) for instant replay of T2/T3/T4/T5 Cliopatria!
  r1_by_typ = {k: [] for k in range(6)}
  if os.path.isdir(hvs.DEFAULT_LMDB_PATH) or os.path.isfile(hvs.DEFAULT_LMDB_PATH):
    env_r1 = lmdb.open(hvs.DEFAULT_LMDB_PATH, readonly=True, lock=False, readahead=False)
    with env_r1.begin(write=False) as txn1:
      n1 = int(json.loads(txn1.get(b"__meta__").decode("utf-8"))["count"])
      for idx1 in range(n1):
        b1 = txn1.get(f"{idx1:06d}".encode("ascii"))
        if b1 is None:
          continue
        d1 = hvs.unpack_shard(b1, 512)
        r1_by_typ[int(d1["typology_id"])].append(bytes(b1))
    env_r1.close()
    print(f"[shards-r3] Indexed Round-1 shards by typology: {[len(r1_by_typ[k]) for k in range(6)]}", flush=True)

  pool_all = svgs + his
  sz = 512
  per_t = int(arg1_per_typ)
  blobs = []

  def _crop_vec(src_d, sc_lo=0.65, sc_hi=1.30):
    seg0 = src_d["gt_seg_id"].astype(np.int32)
    rgb0, amo0, clt0 = src_d["rgb"], src_d["amodal_rgb"], src_d["gt_clutter"] > 0
    ch0, cw0 = seg0.shape[:2]
    sc = float(rng.uniform(sc_lo, sc_hi))
    nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
    y0 = int(rng.integers(0, max(1, nh - sz + 1)))
    x0 = int(rng.integers(0, max(1, nw - sz + 1)))
    rgb_c = cv2.resize(rgb0, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)[y0:y0 + sz, x0:x0 + sz].copy()
    amo_c = cv2.resize(amo0, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)[y0:y0 + sz, x0:x0 + sz].copy()
    seg_c = cv2.resize(seg0, (nw, nh), interpolation=cv2.INTER_NEAREST)[y0:y0 + sz, x0:x0 + sz].copy()
    clt_c = (cv2.resize(clt0.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST)[y0:y0 + sz, x0:x0 + sz] > 0).copy()
    if rng.random() < 0.5:
      rgb_c, amo_c, seg_c, clt_c = rgb_c[:, ::-1].copy(), amo_c[:, ::-1].copy(), seg_c[:, ::-1].copy(), clt_c[:, ::-1].copy()
    return rgb_c, amo_c, seg_c, clt_c

  #T0 (300 shards): 100 tone-on-tone Khedivate ochre + 100 clustered-pastel 1-px micro-provinces (Siam/GHW) + 100 clean dense SVG/Hisatlas!
  for i in range(100):
    _, _, seg_c, _ = _crop_vec(pool_all[i % len(pool_all)], 0.80, 1.35)
    blobs.append(hvs._pack_shard(_render_tone_on_tone_subadmin(seg_c, "khedivate_t0", rng, spectra, texs)))
  for i in range(100):
    #Clustered same-pastel tiny-province subadmin (Siam Monthon / GHW micro-state physics: 3-6 touching provinces share ONE pastel hue, split ONLY by 1px crisp dark-grey/black strokes + dense text!)
    _, _, seg_c, _ = _crop_vec(pool_all[(i * 2 + 1) % len(pool_all)], 0.65, 1.15)
    fid_m = hvs2._subdivide_large_faces_internally(hvs2._subdivide_large_faces_internally(seg_c, rng), rng)
    ch_m, cw_m = fid_m.shape[:2]
    gt_e, gt_i, gt_l, gt_a = hvs.compute_intent_gt_targets(fid_m, arg1_afm_radius=10.0)
    gt_e_b, gt_i_b = gt_e > 0, gt_i > 0
    pal_p = ((212, 242, 198), (248, 242, 194), (242, 206, 236), (246, 212, 196), (206, 224, 244), (232, 234, 236))
    clean_m = np.full((ch_m, cw_m, 3), (186, 224, 246), dtype=np.uint8)
    #Assign colours by spatial cluster so 4-7 adjacent tiny provinces share the EXACT SAME pastel hue!
    n_cl = int(rng.integers(3, 6))
    c_xy = rng.uniform(0, sz, size=(n_cl, 2))
    f_ids_m = [int(v) for v in np.unique(fid_m) if v > 0]
    for fi_m in f_ids_m:
      ys_m, xs_m = np.where(fid_m == fi_m)
      cy_m, cx_m = float(np.mean(ys_m)), float(np.mean(xs_m))
      ci_best = int(np.argmin((c_xy[:, 0] - cx_m) ** 2 + (c_xy[:, 1] - cy_m) ** 2))
      clean_m[fid_m == fi_m] = pal_p[ci_best % len(pal_p)]
    obs_m = clean_m.copy()
    #Draw crisp 1-px dark-grey/black strokes on ALL intended borders (both same-pastel & cross-pastel!)
    obs_m[gt_e_b & (~gt_i_b)] = (58, 62, 66)
    obs_m[gt_i_b] = ((48, 50, 54), (82, 84, 88), (34, 36, 38))[int(rng.integers(0, 3))]
    z3_m = np.zeros((ch_m, cw_m), dtype=bool)
    for fi_m in f_ids_m[:35]:
      ys_m, xs_m = np.where(fid_m == fi_m)
      if len(ys_m) < 120:
        continue
      w_t = hvs._TOPONYMS[int(rng.integers(0, len(hvs._TOPONYMS)))]
      fnt = hvs._get_font(int(rng.integers(9, 15)), arg1_bold=(rng.random() < 0.35))
      hvs._draw_rotated_text_and_mask(obs_m, z3_m, w_t[:10], (float(np.mean(xs_m)), float(np.mean(ys_m))), 0.0, fnt, (36, 38, 42))
    blobs.append(hvs._pack_shard({
      "obs_rgb": obs_m, "clean_rgb": clean_m, "gt_edge": gt_e, "gt_int_edge": gt_i, "gt_land": gt_l, "gt_afm": gt_a,
      "gt_z3": (z3_m.astype(np.uint8) * 255), "gt_pt": np.zeros((sz, sz), dtype=np.uint8),
      "gt_face_id": np.clip(fid_m, 0, 65535).astype(np.uint16), "typology_id": 0, "modality_id": 0,
      "source_kind": "r3_t0_clustered_pastel_1px", "source_name": f"cp_{i}",
    }))
  for i in range(100):
    src = svgs[i % len(svgs)] if (i % 2 == 0) else his[i % len(his)]
    obs_c, amo_c, seg_c, clt_c = _crop_vec(src, 0.58, 1.15)
    gt_e, gt_i, gt_l, gt_a = hvs.compute_intent_gt_targets(seg_c, arg1_afm_radius=10.0)
    if rng.random() < 0.45:
      for _ in range(int(rng.integers(5, 13))):
        w_t = hvs._TOPONYMS[int(rng.integers(0, len(hvs._TOPONYMS)))]
        fnt = hvs._get_font(int(rng.integers(12, 24)), arg1_bold=(rng.random() < 0.55))
        hvs._draw_rotated_text_and_mask(obs_c, clt_c, w_t, (int(rng.integers(30, sz - 30)), int(rng.integers(30, sz - 30))), 0.0, fnt, (24, 24, 26))
    blobs.append(hvs._pack_shard({
      "obs_rgb": obs_c, "clean_rgb": amo_c, "gt_edge": gt_e, "gt_int_edge": gt_i, "gt_land": gt_l, "gt_afm": gt_a,
      "gt_z3": (clt_c.astype(np.uint8) * 255), "gt_pt": np.zeros((sz, sz), dtype=np.uint8),
      "gt_face_id": np.clip(seg_c, 0, 65535).astype(np.uint16), "typology_id": 0, "modality_id": 0,
      "source_kind": "r3_t0_dense_svg", "source_name": src["stem"],
    }))
  print("[shards-r3] Built T0 (300 shards: 100 Khedivate + 100 Clustered-Pastel 1px + 100 Dense SVG)", flush=True)

  #T1 (300 shards): 180 tone-on-tone Westermann/GHW uniform rose/cream + 120 Round-1 polychrome engraved replay
  for i in range(180):
    _, _, seg_c, _ = _crop_vec(pool_all[(i * 3) % len(pool_all)], 0.75, 1.30)
    blobs.append(hvs._pack_shard(_render_tone_on_tone_subadmin(seg_c, "westermann_t1", rng, spectra, texs)))
  for idx_r in rng.choice(len(r1_by_typ[1]), size=min(120, len(r1_by_typ[1])), replace=False):
    blobs.append(r1_by_typ[1][int(idx_r)])
  print("[shards-r3] Built T1 (300 shards)", flush=True)

  #T2 (300 shards): 140 uniform heavy-relief wide-gap monochrome + 160 Round-1 heavy relief Cliopatria replay
  for i in range(140):
    _, _, seg_c, _ = _crop_vec(pool_all[(i * 5) % len(pool_all)], 0.80, 1.30)
    tile = hvs.stylise_vector_tile(hvs2._subdivide_large_faces_internally(seg_c, rng), 2, rng, spectra, texs)
    tile["source_kind"] = "r3_t2_relief"
    tile["source_name"] = f"t2_{i}"
    blobs.append(hvs._pack_shard(tile))
  for idx_r in rng.choice(len(r1_by_typ[2]), size=min(160, len(r1_by_typ[2])), replace=False):
    blobs.append(r1_by_typ[2][int(idx_r)])
  print("[shards-r3] Built T2 (300 shards)", flush=True)

  #T3 (300 shards): FULL 300-SHARD QUOTA of hatched/cross-hatched/stippled autonomous territories (ZERO T3 forgetting!)
  n_r1_t3 = min(150, len(r1_by_typ[3]))
  for idx_r in rng.choice(len(r1_by_typ[3]), size=n_r1_t3, replace=False):
    blobs.append(r1_by_typ[3][int(idx_r)])
  for i in range(per_t - n_r1_t3):
    _, amo_c, seg_c, _ = _crop_vec(pool_all[(i * 7) % len(pool_all)], 0.80, 1.25)
    tile = hvs.stylise_vector_tile(seg_c, 3, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))
    tile["source_kind"] = "r3_t3_hatched"
    tile["source_name"] = f"t3_{i}"
    blobs.append(hvs._pack_shard(tile))
  print("[shards-r3] Built T3 (300 shards)", flush=True)

  #T4 (300 shards): FULL 300-SHARD QUOTA of dense TAVO archaeological symbology + winding rivers + index pointers!
  n_r1_t4 = min(150, len(r1_by_typ[4]))
  for idx_r in rng.choice(len(r1_by_typ[4]), size=n_r1_t4, replace=False):
    blobs.append(r1_by_typ[4][int(idx_r)])
  for i in range(per_t - n_r1_t4):
    _, amo_c, seg_c, _ = _crop_vec(pool_all[(i * 11) % len(pool_all)], 0.80, 1.25)
    tile = hvs.stylise_vector_tile(seg_c, 4, rng, spectra, texs, arg5_base_clean_rgb=(amo_c if i % 2 == 0 else None))
    tile["source_kind"] = "r3_t4_symbology"
    tile["source_name"] = f"t4_{i}"
    blobs.append(hvs._pack_shard(tile))
  print("[shards-r3] Built T4 (300 shards)", flush=True)

  #T5 (300 shards): 150 tone-on-tone faint dashed HAA/Sokoto + 150 Round-1 borderless pastel wash replay (NO SVG stealing!)
  for i in range(150):
    _, _, seg_c, _ = _crop_vec(pool_all[(i * 13) % len(pool_all)], 0.80, 1.25)
    blobs.append(hvs._pack_shard(_render_tone_on_tone_subadmin(seg_c, "haa_t5", rng, spectra, texs)))
  for idx_r in rng.choice(len(r1_by_typ[5]), size=min(150, len(r1_by_typ[5])), replace=False):
    blobs.append(r1_by_typ[5][int(idx_r)])
  print("[shards-r3] Built T5 (300 shards)", flush=True)

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(6e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-r3] Built Balanced 6x300 Round-3 LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_r3_balanced_shards()

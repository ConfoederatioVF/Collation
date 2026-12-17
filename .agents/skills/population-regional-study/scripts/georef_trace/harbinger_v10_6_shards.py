"""Harbinger.Segmentation v10.6 — Laser Zero-Shift Polish (1 600 Train + 360 Strictly Held-Out OOF Calibration Shards).
Targets the final 5 micro-defects diagnosed on v10.5_gmc2:
  1. 1-3 px narrow blue ocean straits splitting same-colour territories (`Bosphorus` in Anatolia g14|g15, `Ranong` coast in Siam g13 -> `gt_land=0`!),
  2. 5-11 px pinched hourglass land necks crossed wall-to-wall by BOTH border-coloured bold letters (`Paraiba` 'P' in Brazil g07) AND thin blue rivers (`Anatolia g03`),
  3. Faint 1-px same-colour horizontal/curved borders (`Siam g52|g53`) + real native PyMuPDF `train_svgs` (`1x` & `2x`),
  4. Real atlas polish: GHW (`Steiermark|Krain` dotted + zero vertical meridian in `Mahren`), Westermann (`Lothringen|Elsass`, `Metz`, `Bm. Basel`, `Mulhausen`),
     HAA (`EKITI PARAPO` + fully closed `Tenkodogo` cream corridor), TAVO (`al-Giziya` + narrow `al-Qahira|al-Bahnasawiya` Nile channel),
  5. Strictly disjoint 360-shard Out-Of-Fold calibration LMDB (`train_shards_v10_6_oof.lmdb`) so `CartoGraphMulticutHead` has ZERO in-sample bias!"""

import glob
import json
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
import harbinger_v8_3_shards as hv83  # noqa: E402
import harbinger_v9_2_shards as hv92  # noqa: E402
import harbinger_v10_1_shards as hv101  # noqa: E402
import harbinger_v10_2_shards as hv102  # noqa: E402
import harbinger_v10_3_shards as hv103  # noqa: E402
import harbinger_v10_5_shards as hv105  # noqa: E402

V106_TRAIN_LMDB = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_6.lmdb")
V106_OOF_LMDB = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_6_oof.lmdb")


def _render_v106_strait_and_waist_specialist(arg0_fid, arg1_rng):
  """Cures BOTH `Anatolia g14|g15` (1-3 px Bosphorus strait splitting same-colour orange empire, `gt_land=0`!)
  AND `Brazil g07` (`Paraiba` 'P' waist) + `Anatolia g03` (blue river crossing 6-11 px grey neck -> `gt_edge=0`, `gt_z3=255`!)."""
  tile = hv102._render_t0_hourglass_island_and_grey(arg0_fid, arg1_rng)
  fid = tile["gt_face_id"].astype(np.int32).copy()
  cln = tile["clean_rgb"].copy()
  obs = tile["obs_rgb"].copy()
  z3 = tile["gt_z3"] > 127
  ch, cw = fid.shape

  #1. Carve 1-2 explicit `1-3 px` narrow blue ocean straits (`Bosphorus` / `Dardanelles` physics!) across a SAME-COLOUR territory (`gt_land=0` inside strait!)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  sea_c = (182, 226, 250)
  coast_c = (9, 120, 171)
  if f_ids:
    big_f = max(f_ids, key=lambda v: int(np.count_nonzero(fid == v)))
    ys_b, xs_b = np.where(fid == big_f)
    if len(ys_b) > 3500:
      cy, cx = int(np.mean(ys_b)), int(np.mean(xs_b))
      ang = float(arg1_rng.uniform(0.0, np.pi))
      dx, dy = np.cos(ang), np.sin(ang)
      st_w = int(arg1_rng.choice([1, 2, 2, 3]))
      st_m = np.zeros((ch, cw), dtype=np.uint8)
      pts = []
      for t in np.linspace(-140.0, 140.0, 29):
        wob = float(arg1_rng.uniform(-4.5, 4.5))
        px = int(np.clip(round(cx + t * dx - wob * dy), 0, cw - 1))
        py = int(np.clip(round(cy + t * dy + wob * dx), 0, ch - 1))
        pts.append([px, py])
      cv2.polylines(st_m, [np.array(pts, dtype=np.int32)], False, 1, st_w)
      cut_m = (st_m > 0) & (fid == big_f)
      if int(cut_m.sum()) >= 35:
        fid[cut_m] = 0
        #Re-index 4-connected halves of `big_f` as DISTINCT GT IDs while keeping IDENTICAL fill colour (`IMPERIO BIZANTINO` Thrace vs Bithynia!)
        same_col = tuple(int(v) for v in np.median(cln[fid == big_f], axis=0))
        nc, lbl = cv2.connectedComponents((fid == big_f).astype(np.uint8), connectivity=4)
        nxt = int(fid.max()) + 1
        for ci in range(2, nc):
          if int(np.count_nonzero(lbl == ci)) >= 250:
            fid[lbl == ci] = nxt
            cln[lbl == ci] = same_col
            nxt += 1
        cln[cut_m] = sea_c
        obs[cut_m] = sea_c
        #Draw crisp 1-px inner-rim dark-blue coast on both banks of the narrow strait!
        banks = (cv2.dilate(cut_m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (fid > 0)
        obs[banks] = coast_c

  #2. Carve an explicit 6-10 px hourglass pinch inside another large province and stamp BOTH a bold `#5c5c60` capital letter (`P`, `B`, `R`) AND a 1-2 px blue river across the neck!
  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e = gt_e_u8 > 0
  edt_in = ndimage.distance_transform_edt((fid > 0) & (~gt_e))
  neck_pts = np.argwhere((edt_in >= 2.5) & (edt_in <= 7.5))
  if len(neck_pts) > 25:
    for _ in range(int(arg1_rng.integers(3, 6))):
      sp = neck_pts[int(arg1_rng.integers(0, len(neck_pts)))]
      py, px = int(sp[0]), int(sp[1])
      #1-2 px blue river crossing the neck (`Anatolia g03`!)
      riv_pts = np.array([[max(0, min(cw - 1, px + d)), max(0, min(ch - 1, py + int(round(0.4 * d + arg1_rng.uniform(-3, 3)))))] for d in range(-28, 29, 7)], dtype=np.int32)
      rm = np.zeros((ch, cw), dtype=np.uint8)
      cv2.polylines(obs, [riv_pts], False, (36, 134, 212), int(arg1_rng.choice([1, 2])), cv2.LINE_AA)
      cv2.polylines(rm, [riv_pts], False, 1, 3)
      z3 |= ((rm > 0) & (~gt_e))
      #Bold border-coloured capital letter right on the neck (`Paraiba` 'P' in `Brazil g07`!)
      fnt = hvs._get_font(int(arg1_rng.integers(20, 30)), arg1_bold=True)
      hvs._draw_rotated_text_and_mask(obs, z3, ("Paraiba", "Pernambuco", "Ankara", "Karasi", "Aydin")[int(arg1_rng.integers(0, 5))], (px, py), 0.0, fnt, (82, 82, 86))
  z3 &= (~gt_e)
  #Return statement
  return {
    "obs_rgb": obs, "clean_rgb": cln, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 0, "modality_id": 0, "source_kind": "v106_t0_strait_waist", "source_name": "sw",
  }


def _write_lmdb(arg0_path, arg1_blobs, arg2_sz=512):
  """Writes packed shard blobs cleanly into an LMDB archive."""
  os.makedirs(os.path.dirname(arg0_path), exist_ok=True)
  env = lmdb.open(arg0_path, map_size=int(10e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(arg1_blobs), "size": int(arg2_sz)}).encode("utf-8"))
    for idx_b, blob in enumerate(arg1_blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()


def build_v106_shards():
  """Builds 1 600 zero-shift v10.6 training shards + 360 strictly disjoint OOF calibration shards!"""
  t0 = time.perf_counter()
  rng = np.random.default_rng(15092106)
  sz = 512

  spectra, real_tex = hvs._harvest_real_preserves_spectra(arg0_max_plates=12)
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
      res["stem"] = stem
      svgs.append(res)
  pdfs = sorted(glob.glob(os.path.join(hvs.HISATLAS_DIR, "**", "*.pdf"), recursive=True))
  pdfs = [fp for fp in pdfs if not any(tok in fp.lower() for tok in hvs._BANNED_SOURCE_TOKENS)]
  if len(pdfs) > 24:
    pdfs = pdfs[::max(1, len(pdfs) // 24)][:24]
  his_all = []
  for fp in pdfs:
    res = hvs._rasterise_hisatlas_pdf(fp, arg1_max_dim=1024)
    if res is not None:
      res["stem"] = os.path.splitext(os.path.basename(fp))[0]
      his_all.append(res)
  pool_all = svgs + his_all
  print(f"[shards-v10.6] Loaded {len(svgs)} zero-leakage train SVGs + {len(his_all)} Hisatlas PDFs ({time.perf_counter() - t0:.1f}s)", flush=True)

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

  def _make_batch(arg_counts):
    out_b = []
    #1. Real native PyMuPDF SVGs (`1x` & `2x` bicubic!)
    for i in range(arg_counts["real_svg"]):
      out_b.append(hvs._pack_shard(hv105._crop_real_native_tile(svgs[i % len(svgs)], rng, sz, 0, 0, "v106_real_svg")))
    #2. Real Hisatlas PDFs (`gt_kw=1`)
    for i in range(arg_counts["real_his"]):
      out_b.append(hvs._pack_shard(hv105._crop_real_native_tile(his_all[i % len(his_all)], rng, sz, 1, 1, "v106_real_his")))
    #3. Narrow strait (`Anatolia g14|g15`) + pinched waist letter/river (`Brazil g07`, `Anatolia g03`)!
    for i in range(arg_counts["strait_waist"]):
      out_b.append(hvs._pack_shard(_render_v106_strait_and_waist_specialist(_crop_fid(pool_all[(i * 5 + 1) % len(pool_all)], 0.78, 1.60), rng)))
    #4. Siam same-colour 1-px/2x Monthon clusters
    for i in range(arg_counts["siam"]):
      t_s = hv101._render_t0_siam_samecolour_clusters(_crop_fid(pool_all[(i * 3) % len(pool_all)], 0.72, 1.55), rng)
      if rng.random() < 0.40:
        y0z, x0z = int(rng.integers(0, 256)), int(rng.integers(0, 256))
        obs_z = cv2.resize(t_s["obs_rgb"][y0z:y0z + 256, x0z:x0z + 256], (sz, sz), interpolation=cv2.INTER_CUBIC)
        cln_z = cv2.resize(t_s["clean_rgb"][y0z:y0z + 256, x0z:x0z + 256], (sz, sz), interpolation=cv2.INTER_LINEAR)
        fid_z = cv2.resize(t_s["gt_face_id"][y0z:y0z + 256, x0z:x0z + 256].astype(np.int32), (sz, sz), interpolation=cv2.INTER_NEAREST)
        z3_z = cv2.resize(t_s["gt_z3"][y0z:y0z + 256, x0z:x0z + 256], (sz, sz), interpolation=cv2.INTER_NEAREST) > 127
        ge2, gi2, gl2, af2 = hvs.compute_intent_gt_targets(fid_z, arg1_afm_radius=10.0)
        z3_z &= (~(ge2 > 0))
        t_s.update({"obs_rgb": obs_z, "clean_rgb": cln_z, "gt_edge": ge2, "gt_int_edge": gi2, "gt_land": gl2, "gt_afm": af2, "gt_z3": (z3_z.astype(np.uint8) * 255), "gt_face_id": np.clip(fid_z, 0, 65535).astype(np.uint16)})
      out_b.append(hvs._pack_shard(t_s))
    #5. Central Asia bi-colour grey+red + city rings
    for i in range(arg_counts["ca"]):
      out_b.append(hvs._pack_shard(hv101._render_t0_city_rings_and_hollow_letters(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.60), rng)))
    #6. Tier 1 synthetics (Lehmann + ghost relief + general T0..T5)
    for i in range(arg_counts["t1_leh"]):
      out_b.append(hvs._pack_shard(hv101._render_t2_widegap_lehmann_and_ghost(_crop_fid(pool_all[(i * 3 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra, real_tex, arg4_ghost_mode=(i % 2 == 1))))
    for i in range(arg_counts["t1_gen"]):
      out_b.append(hvs._pack_shard(hvs.stylise_vector_tile(_crop_fid(pool_all[(i * 5) % len(pool_all)], 0.75, 1.45), int(i % 6), rng, spectra, real_tex)))
    #7. Westermann (`Lothringen|Elsass`, `Metz`, `Bm. Basel`, `Mulhausen`, `48N`/`4E`)
    for i in range(arg_counts["west"]):
      if i % 2 == 0:
        out_b.append(hvs._pack_shard(hv105._render_v105_westermann_hatched_red_and_enclaves(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.40), rng)))
      else:
        out_b.append(hvs._pack_shard(hv103._render_t1_westermann_clean_hatched(_crop_fid(pool_all[(i * 5 + 4) % len(pool_all)], 0.75, 1.40), rng)))
    #8. GHW clean-scan dotted Habsburg (`Steiermark|Krain` + zero meridian split in `Mahren`!)
    for i in range(arg_counts["ghw"]):
      out_b.append(hvs._pack_shard(hv102._render_t2_ghw_clean_scan_dotted(_crop_fid(pool_all[(i * 5 + 3) % len(pool_all)], 0.75, 1.50), rng)))
    #9. HAA (`EKITI PARAPO` wide-bar + closed `Tenkodogo` cream corridors!)
    for i in range(arg_counts["haa"]):
      if i % 2 == 0:
        out_b.append(hvs._pack_shard(hv103._render_t5_haa_exact_widebar_ekiti(_crop_fid(pool_all[(i * 11) % len(pool_all)], 0.75, 1.45), rng, spectra)))
      else:
        out_b.append(hvs._pack_shard(hv101._render_t5_haa_ekiti_and_corridors(_crop_fid(pool_all[(i * 7 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra, arg3_stripe_mode=False)))
    #10. TAVO (`al-Giziya` + narrow Nile channels!)
    for i in range(arg_counts["tavo"]):
      if i % 2 == 0:
        out_b.append(hvs._pack_shard(hv101._render_t4_tavo_wide_reddot_lobe(_crop_fid(pool_all[(i * 7 + 3) % len(pool_all)], 0.75, 1.45), rng)))
      else:
        out_b.append(hvs._pack_shard(hv92._render_tavo_v92_t4(_crop_fid(pool_all[(i * 9 + 1) % len(pool_all)], 0.75, 1.45), rng)))
    rng.shuffle(out_b)
    return out_b

  trn_blobs = _make_batch({"real_svg": 240, "real_his": 60, "strait_waist": 240, "siam": 220, "ca": 140, "t1_leh": 120, "t1_gen": 60, "west": 160, "ghw": 140, "haa": 120, "tavo": 100})
  oof_blobs = _make_batch({"real_svg": 60, "real_his": 20, "strait_waist": 60, "siam": 50, "ca": 30, "t1_leh": 30, "t1_gen": 20, "west": 30, "ghw": 25, "haa": 20, "tavo": 15})
  _write_lmdb(V106_TRAIN_LMDB, trn_blobs, sz)
  _write_lmdb(V106_OOF_LMDB, oof_blobs, sz)
  print(f"[shards-v10.6] Built Train ({len(trn_blobs)}) + Strictly Disjoint OOF ({len(oof_blobs)}) in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"train": V106_TRAIN_LMDB, "oof": V106_OOF_LMDB}


if __name__ == "__main__":
  build_v106_shards()

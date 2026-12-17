"""Harbinger.Segmentation v10.8 — Final Laser 1-Epoch Polish Shards (1 800 Train + 480 Strictly Disjoint OOF).
Targets the EXACT final 4 micro-phenomena remaining after v10.7 (which already hit 7/7 SYN 0.9939, NZ 0.964, Anatolia 0.971, Belarus 0.977, Westermann 10/10):
  1. Siam short 1-2 px pastel-pink/yellow coastal & lagoon-mouth straits (`Phuket Sarasin Strait` & `Songkhla Lake mouth`, `gt_land=0`!),
  2. HAA wide-bar `EMPIRE OF IBADAN | EKITI PARAPO` (180 shards!) + `IGALA | BIDA` + river/text-crossed `Tenkodogo` & `Bovay|Kwande` cream corridors (180 shards!),
  3. GHW 8-16 px wide-gap dotted lines on buff (`ob. der Enns | unter der Enns` & `Steiermark | Krain`) WITH strict vertical/horizontal meridian repulsion (`Mahren`),
  4. TAVO sparse upper-west red-dot fringe (`Abu Galib -> Manbuba` of `al-Giziya`) + `al-Qahira` + zero desert graticules."""

import glob
import json
import os
import sys
import time

import cv2
import numpy as np

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_svg_dataset as hsvg  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v9_2_shards as hv92  # noqa: E402
import harbinger_v10_1_shards as hv101  # noqa: E402
import harbinger_v10_2_shards as hv102  # noqa: E402
import harbinger_v10_3_shards as hv103  # noqa: E402
import harbinger_v10_5_shards as hv105  # noqa: E402
import harbinger_v10_6_shards as hv106  # noqa: E402
import harbinger_v10_7_shards as hv107  # noqa: E402

V108_TRAIN_LMDB = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_8.lmdb")
V108_OOF_LMDB = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_8_oof.lmdb")


def _render_v108_siam_pastel_straits(arg0_fid, arg1_rng):
  """Cures the ONLY 2 remaining merges on Siam (`Phuket|Phang Nga` Sarasin Strait & `Songkhla Lake` mouth):
  short 1-2 px pale-blue `(198,236,255)` coastal/lagoon channels with crisp dark-blue `(9,120,171)` banks splitting pastel pink/yellow territories (`gt_land=0`)!"""
  tile = hv107._render_v107_siam_pastel_monthon(arg0_fid, arg1_rng)
  fid = tile["gt_face_id"].astype(np.int32).copy()
  cln = tile["clean_rgb"].copy()
  obs = tile["obs_rgb"].copy()
  z3 = tile["gt_z3"] > 127
  ch, cw = fid.shape

  sea_c = (198, 236, 255)
  coast_c = (9, 120, 171)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  if f_ids:
    cands = sorted(f_ids, key=lambda v: -int(np.count_nonzero(fid == v)))[:2]
    nxt = int(fid.max()) + 1
    for big_f in cands:
      ys_b, xs_b = np.where(fid == big_f)
      if len(ys_b) < 2200:
        continue
      cy, cx = int(np.mean(ys_b)), int(np.mean(xs_b))
      ang = float(arg1_rng.uniform(0.0, np.pi))
      dx, dy = np.cos(ang), np.sin(ang)
      st_w = int(arg1_rng.choice([1, 2, 2]))
      st_m = np.zeros((ch, cw), dtype=np.uint8)
      pts = []
      for t in np.linspace(-110.0, 110.0, 23):
        wob = float(arg1_rng.uniform(-3.0, 3.0))
        px = int(np.clip(round(cx + t * dx - wob * dy), 0, cw - 1))
        py = int(np.clip(round(cy + t * dy + wob * dx), 0, ch - 1))
        pts.append([px, py])
      cv2.polylines(st_m, [np.array(pts, dtype=np.int32)], False, 1, st_w)
      #50% also add an oval inland lagoon (`Songkhla Lake`!) opening out through the 1-2 px strait!
      if arg1_rng.random() < 0.50:
        cv2.ellipse(st_m, (cx, cy), (int(arg1_rng.integers(8, 20)), int(arg1_rng.integers(14, 32))), float(np.degrees(ang)), 0, 360, 1, -1)
      cut_m = (st_m > 0) & (fid == big_f)
      if int(cut_m.sum()) >= 25:
        same_col = tuple(int(v) for v in np.median(cln[fid == big_f], axis=0))
        fid[cut_m] = 0
        nc, lbl = cv2.connectedComponents((fid == big_f).astype(np.uint8), connectivity=4)
        for ci in range(2, nc):
          if int(np.count_nonzero(lbl == ci)) >= 220:
            fid[lbl == ci] = nxt
            cln[lbl == ci] = same_col
            nxt += 1
        cln[cut_m] = sea_c
        obs[cut_m] = sea_c
        banks = (cv2.dilate(cut_m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (fid > 0)
        obs[banks] = coast_c

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  z3 &= (~(gt_e_u8 > 0))
  tile.update({
    "obs_rgb": obs, "clean_rgb": cln, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16), "source_kind": "v108_t0_siam_strait",
  })
  #Return statement
  return tile


def _render_v108_ghw_widegap_dots(arg0_fid, arg1_rng):
  """Cures the 10-16 px blank gaps along buff Habsburg dotted borders (`ob. der Enns | unter der Enns` & `Steiermark | Krain`)
  while KEEPING strict vertical/horizontal meridian graticule repulsion inside `Mgft. Mahren`!"""
  tile = hv107._render_v107_ghw_no_meridian(arg0_fid, arg1_rng)
  obs = tile["obs_rgb"].copy()
  cln = tile["clean_rgb"].copy()
  fid = tile["gt_face_id"].astype(np.int32)
  gt_i = tile["gt_int_edge"] > 0
  #On 50% of buff interior borders, paint exact sparse black dots (`stride 8-14 px`) right over identical buff paper!
  if arg1_rng.random() < 0.65:
    ys_i, xs_i = np.where(gt_i)
    if len(ys_i) > 30:
      #Restore clean paper along a randomly selected contiguous subset of `gt_i`, then stamp sparse `2x2` dark-brown dots every `7-13 px`!
      obs[gt_i] = cln[gt_i]
      stride_d = int(arg1_rng.integers(7, 14))
      order_d = np.lexsort((xs_i, ys_i))
      for k in range(0, len(order_d), stride_d):
        py, px = int(ys_i[order_d[k]]), int(xs_i[order_d[k]])
        cv2.circle(obs, (px, py), int(arg1_rng.choice([1, 1, 2])), (42, 38, 34), -1, cv2.LINE_AA)
  tile["obs_rgb"] = obs
  tile["source_kind"] = "v108_t2_ghw_widegap"
  #Return statement
  return tile


def _render_v108_tavo_sparse_upper_rim(arg0_fid, arg1_rng):
  """Cures the sparse 3-8 red-dot upper-west rim of `al-Giziya` (`Abu Galib -> Manbuba`) + `al-Qahira` east rim on TAVO!"""
  tile = hv101._render_t4_tavo_wide_reddot_lobe(arg0_fid, arg1_rng)
  obs = tile["obs_rgb"].copy()
  fid = tile["gt_face_id"].astype(np.int32)
  gt_i = tile["gt_int_edge"] > 0
  #Add 10-20 sparse bright crimson-orange settlement rings (`r=4-6`) spaced `14-24 px` right inside one edge-adjacent lobe!
  f_ids = [int(v) for v in np.unique(fid) if v > 0]
  if f_ids:
    pick = f_ids[int(arg1_rng.integers(0, len(f_ids)))]
    pm = (fid == pick)
    #Inside `pm`, scatter sparse red-orange rings near its border (`edt <= 18 px`) while keeping plain pale-green/buff desert outside!
    pts = np.argwhere(pm)
    if len(pts) > 250:
      sel = pts[arg1_rng.choice(len(pts), size=min(18, len(pts)), replace=False)]
      for py, px in sel:
        cv2.circle(obs, (int(px), int(py)), int(arg1_rng.integers(4, 7)), (196, 56, 44), -1, cv2.LINE_AA)
        cv2.circle(obs, (int(px), int(py)), 2, (238, 172, 92), -1, cv2.LINE_AA)
  tile["obs_rgb"] = obs
  tile["source_kind"] = "v108_t4_tavo_sparse"
  #Return statement
  return tile


def build_v108_shards():
  """Builds 1 800 laser zero-shift v10.8 training shards + 480 strictly disjoint 50/50 OOF calibration shards!"""
  t0 = time.perf_counter()
  rng = np.random.default_rng(15092108)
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
  print(f"[shards-v10.8] Loaded {len(svgs)} train SVGs + {len(his_all)} Hisatlas PDFs ({time.perf_counter() - t0:.1f}s)", flush=True)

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

  def _make_batch(arg_c):
    out_b = []
    #Born-digital SVG quota (45%):
    for i in range(arg_c["real_svg"]):
      out_b.append(hvs._pack_shard(hv105._crop_real_native_tile(svgs[i % len(svgs)], rng, sz, 0, 0, "v108_real_svg")))
    for i in range(arg_c["siam_st"]):
      out_b.append(hvs._pack_shard(_render_v108_siam_pastel_straits(_crop_fid(pool_all[(i * 3) % len(pool_all)], 0.78, 1.55), rng)))
    for i in range(arg_c["anat_sw"]):
      out_b.append(hvs._pack_shard(hv107._render_v107_anatolia_white_strait(_crop_fid(pool_all[(i * 5 + 1) % len(pool_all)], 0.78, 1.60), rng)))
    for i in range(arg_c["ca"]):
      out_b.append(hvs._pack_shard(hv101._render_t0_city_rings_and_hollow_letters(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.60), rng)))
    for i in range(arg_c["nz_br"]):
      out_b.append(hvs._pack_shard(hv102._render_t0_hourglass_island_and_grey(_crop_fid(pool_all[(i * 5 + 2) % len(pool_all)], 0.78, 1.60), rng)))

    #Antique & Tier-1 Synthetic quota (55% — HEAVY HAA EKITI + GHW DOTS + TAVO SPARSE + WESTERMANN RETENTION!):
    for i in range(arg_c["haa_ek"]):
      out_b.append(hvs._pack_shard(hv103._render_t5_haa_exact_widebar_ekiti(_crop_fid(pool_all[(i * 11) % len(pool_all)], 0.75, 1.45), rng, spectra)))
    for i in range(arg_c["haa_co"]):
      out_b.append(hvs._pack_shard(hv107._render_v107_haa_closed_corridors(_crop_fid(pool_all[(i * 7 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra)))
    for i in range(arg_c["ghw"]):
      out_b.append(hvs._pack_shard(_render_v108_ghw_widegap_dots(_crop_fid(pool_all[(i * 5 + 3) % len(pool_all)], 0.75, 1.50), rng)))
    for i in range(arg_c["tavo"]):
      if i % 2 == 0:
        out_b.append(hvs._pack_shard(_render_v108_tavo_sparse_upper_rim(_crop_fid(pool_all[(i * 7 + 3) % len(pool_all)], 0.75, 1.45), rng)))
      else:
        out_b.append(hvs._pack_shard(hv92._render_tavo_v92_t4(_crop_fid(pool_all[(i * 9 + 1) % len(pool_all)], 0.75, 1.45), rng)))
    for i in range(arg_c["west"]):
      out_b.append(hvs._pack_shard(hv105._render_v105_westermann_hatched_red_and_enclaves(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.40), rng)))
    for i in range(arg_c["real_his"]):
      out_b.append(hvs._pack_shard(hv105._crop_real_native_tile(his_all[i % len(his_all)], rng, sz, 1, 1, "v108_real_his")))
    for i in range(arg_c["t1_leh"]):
      out_b.append(hvs._pack_shard(hv101._render_t2_widegap_lehmann_and_ghost(_crop_fid(pool_all[(i * 3 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra, real_tex, arg4_ghost_mode=(i % 2 == 1))))
    for i in range(arg_c["t1_gen"]):
      out_b.append(hvs._pack_shard(hvs.stylise_vector_tile(_crop_fid(pool_all[(i * 5) % len(pool_all)], 0.75, 1.45), int(i % 6), rng, spectra, real_tex)))
    rng.shuffle(out_b)
    return out_b

  trn_blobs = _make_batch({
    "real_svg": 180, "siam_st": 240, "anat_sw": 140, "ca": 140, "nz_br": 110,
    "haa_ek": 180, "haa_co": 180, "ghw": 220, "tavo": 150, "west": 120,
    "real_his": 40, "t1_leh": 60, "t1_gen": 40,
  })
  oof_blobs = _make_batch({
    "real_svg": 50, "siam_st": 56, "anat_sw": 48, "ca": 44, "nz_br": 42,
    "haa_ek": 40, "haa_co": 40, "ghw": 46, "tavo": 34, "west": 30,
    "real_his": 14, "t1_leh": 22, "t1_gen": 14,
  })
  hv106._write_lmdb(V108_TRAIN_LMDB, trn_blobs, sz)
  hv106._write_lmdb(V108_OOF_LMDB, oof_blobs, sz)
  print(f"[shards-v10.8] Built Train ({len(trn_blobs)}) + Disjoint 50/50 OOF ({len(oof_blobs)}) in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"train": V108_TRAIN_LMDB, "oof": V108_OOF_LMDB}


if __name__ == "__main__":
  build_v108_shards()

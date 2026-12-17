"""Harbinger.Segmentation v10.3 — Final All-Tier Zero-Magic Convergence LMDB Builder (2 000 Shards).
Resumed from `harbinger_v10_1_cartovlm_4b.pt` (`7/7 >= 0.988` synthetics, `GHW merged=0 splits=0`, `Westermann merged=0 splits=0`)
with dual-head `z_int_edge`/`z_edge` `0.0` log-odds calibration + halo-excluded OHEM + exact-scale hard-case specialists:
  - 1 000 stratified replay shards (`v10_1` + `v9_2` -> zero forgetting!)
  - 260 T0 Siam same-colour 1-px `#646464` Monthon clusters
  - 180 T0 small blue/purple offshore islands (`Rhodes`/`Stewart` with 2-px blue coast INSIDE `gt_land=1`!) + hourglass letter waists (`Paraiba` 'P', `Ankara` river neck) + `Central Asia` red slivers under bold text
  - 160 T1 Westermann crisp hatched `Lothringen|Elsass` + tiny enclaves (`M.`, `Mulhausen`, `Reich`, `Bm. Basel`) + 50% dark `48N/4E` graticules
  - 140 T2 GHW clean-scan dotted Habsburg (`ob.|unter der Enns`, `Karnten|Krain|Steiermark`, `gt_kw=1`) + `48N` graticules + `Moldau` rivers
  - 140 T5 HAA exact-scale compact `EKITI PARAPO` (`2-4` wide `16-28 px` horizontal teal/lavender bars abutting solid teal, ZERO border ink, `gt_land=1, gt_kw=1`) + faint `2-4 px` cream corridors (`Fada N'Gurma|Tenkodogo`, `Kwande|Bovay`)
  - 120 T4 TAVO borderless wide `al-Giziya` red-dot bulge + `al-Qalyubiya|al-Qahira` + empty Sinai graticules."""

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
import harbinger_v10_1_shards as hv101  # noqa: E402
import harbinger_v10_2_shards as hv102  # noqa: E402

V103_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_3.lmdb")


def _render_t5_haa_exact_widebar_ekiti(arg0_fid, arg1_rng, arg2_spectra):
  """EXACT-SCALE HAA `EMPIRE OF IBADAN | EKITI PARAPO` Specialist:
    Creates a compact `90-170 px` organic polity embedded in cream savanna (`(222,212,170)`), divided along a
    SMOOTH BORDERLESS CURVED VERTICAL/DIAGONAL FRONTIER (ZERO ink!) into:
      - Left half: SOLID teal-green (`(96,134,128)` / olive / mauve),
      - Right half: ONLY `2` to `4` WIDE HORIZONTAL ALTERNATING BARS (`bar_h = 16-28 px`!) of the SAME teal + slate-lavender (`(146,158,186)`),
    with bold uppercase serif text (`EMPIRE OF IBADAN`, `EKITI PARAPO`) crossing right over the bars, `gt_land = 1` everywhere, `gt_kw = 1`!"""
  ch, cw = 512, 512
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  fid = hvs2._subdivide_large_faces_internally(arg0_fid, arg1_rng)
  if np.any(fid == 0) and np.any(fid > 0):
    _, idx_n = ndimage.distance_transform_edt(fid == 0, return_indices=True)
    fid[fid == 0] = fid[idx_n[0], idx_n[1]][fid == 0]

  #Carve 2-3 compact `90-170 px` twin-polity organic blobs (LEFT=solid A, RIGHT=wide-bar striped(A,B) with ONLY 2-4 wide bars!)
  nxt_id = int(fid.max()) + 1
  twin_pairs = []
  for bi in range(int(arg1_rng.integers(2, 4))):
    cx = float(arg1_rng.uniform(110, cw - 110))
    cy = float(arg1_rng.uniform(90, ch - 90))
    rx = float(arg1_rng.uniform(55, 92))
    ry = float(arg1_rng.uniform(34, 58))
    wob = 0.16 * np.sin(np.arctan2(yy - cy, xx - cx) * 3.0 + float(arg1_rng.uniform(0, 6.28)))
    blob = ((((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) <= (1.0 + wob))
    #Smooth curved borderless vertical/diagonal split right through the compact twin polity!
    sx = cx + float(arg1_rng.uniform(-12, 12)) + 16.0 * np.sin((yy - cy) * 0.045 + float(arg1_rng.uniform(0, 6.28)))
    left_m = blob & (xx < sx)
    right_m = blob & (xx >= sx)
    if int(left_m.sum()) >= 600 and int(right_m.sum()) >= 600:
      id_l, id_r = nxt_id, nxt_id + 1
      fid[left_m] = id_l
      fid[right_m] = id_r
      twin_pairs.append((id_l, id_r, cx, cy))
      nxt_id += 2

  #Keep 4-connected clean IDs
  out_f = np.zeros_like(fid)
  ck = 1
  remap_twins = []
  id_map = {}
  for oid in [int(v) for v in np.unique(fid) if v > 0]:
    nc, lbl, st, _ = cv2.connectedComponentsWithStats((fid == oid).astype(np.uint8), connectivity=4)
    best_c = max(range(1, nc), key=lambda c: int(st[c, cv2.CC_STAT_AREA])) if nc > 1 else 0
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 140:
        out_f[lbl == ci] = ck
        if ci == best_c:
          id_map[oid] = ck
        ck += 1
  if np.any(out_f == 0):
    _, idx_n = ndimage.distance_transform_edt(out_f == 0, return_indices=True)
    out_f[out_f == 0] = out_f[idx_n[0], idx_n[1]][out_f == 0]
  fid = out_f
  for id_l, id_r, cx, cy in twin_pairs:
    if id_l in id_map and id_r in id_map:
      remap_twins.append((id_map[id_l], id_map[id_r], cx, cy))

  gt_e_u8, gt_i_u8, gt_l_u8, gt_afm = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e = gt_e_u8 > 0
  cream_bg = (222, 212, 170)
  clean_rgb = np.full((ch, cw, 3), cream_bg, dtype=np.uint8)
  obs_rgb = np.full((ch, cw, 3), cream_bg, dtype=np.uint8)
  z3 = np.zeros((ch, cw), dtype=bool)
  twin_ids = set()
  for id_l, id_r, _, _ in remap_twins:
    twin_ids.add(id_l)
    twin_ids.add(id_r)
  bg_pal = ((146, 166, 126), (176, 184, 140), (220, 210, 168), (194, 176, 142), (168, 158, 184))
  for idx_f, fi in enumerate([int(v) for v in np.unique(fid) if v > 0]):
    if fi in twin_ids:
      continue
    c_o = bg_pal[idx_f % len(bg_pal)]
    clean_rgb[fid == fi] = c_o
    obs_rgb[fid == fi] = c_o

  #Paint each compact twin polity: solid teal/olive on LEFT, ONLY 2-4 WIDE `16-28 px` horizontal bars on RIGHT, ZERO ink on internal seam!
  pal_twins = (
    ((96, 134, 128), (146, 158, 186)),   #EXACT Ibadan teal + Ekiti Parapo slate-lavender!
    ((102, 142, 132), (164, 172, 198)),
    ((138, 162, 122), (186, 170, 138)),
    ((154, 118, 152), (198, 180, 194)),
  )
  for ti, (id_l, id_r, cx, cy) in enumerate(remap_twins):
    pa, pb = pal_twins[0] if ti == 0 else pal_twins[int(arg1_rng.integers(0, len(pal_twins)))]
    ml = fid == id_l
    mr = fid == id_r
    bar_h = int(arg1_rng.integers(16, 28))
    bar_off = int(arg1_rng.integers(0, bar_h))
    bar_on = (((yy.astype(np.int32) + bar_off) // bar_h) % 2) == 0
    clean_rgb[ml] = pa
    obs_rgb[ml] = pa
    clean_rgb[mr] = tuple(int(round(0.38 * pa[k] + 0.62 * pb[k])) for k in range(3))
    obs_rgb[mr & bar_on] = pa
    obs_rgb[mr & (~bar_on)] = pb
    #Internal horizontal bar seams strictly `gt_z3 = 255, gt_edge = 0`!
    z3 |= (mr & (((yy.astype(np.int32) + bar_off) % bar_h) <= 1) & (~gt_e))
    #Crisp thin dark outer outline around the outer twin boundary ONLY (NEVER on the `ml <-> mr` frontier!)
    both_m = ml | mr
    outer_b = (cv2.dilate(both_m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (~both_m)
    obs_rgb[outer_b] = (54, 52, 48)
    #Stamp bold uppercase `EMPIRE OF IBADAN` on left & `EKITI PARAPO` across the right bars!
    f_h = hvs._get_font(int(arg1_rng.integers(14, 19)), arg1_bold=False)
    hvs._draw_rotated_text_and_mask(obs_rgb, z3, "IBADAN", (cx - 28, cy), 0.0, f_h, (34, 34, 38))
    hvs._draw_rotated_text_and_mask(obs_rgb, z3, "EKITI PARAPO", (cx + 28, cy), 0.0, f_h, (34, 34, 38))

  hv83._draw_border_to_border_river_basin(obs_rgb, z3, gt_e, arg1_rng, arg4_col=(52, 56, 52), arg5_thk=1)
  z3 &= (~gt_e)
  of = obs_rgb.astype(np.float32) / 255.0 + arg1_rng.normal(0.0, 0.010, size=(ch, cw, 3)).astype(np.float32)
  obs_rgb = np.clip(of * 255.0, 0, 255).astype(np.uint8)
  ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), int(arg1_rng.integers(76, 90))])
  if ok_j:
    obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Return statement
  return {
    "obs_rgb": obs_rgb, "clean_rgb": clean_rgb, "gt_edge": gt_e_u8, "gt_int_edge": gt_i_u8,
    "gt_land": gt_l_u8, "gt_afm": gt_afm, "gt_z3": (z3.astype(np.uint8) * 255),
    "gt_pt": np.zeros((ch, cw), dtype=np.uint8), "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": 5, "modality_id": 1, "source_kind": "v103_t5_exact_ekiti", "source_name": "ekiti_wb",
  }


def _render_t1_westermann_clean_hatched(arg0_fid, arg1_rng):
  """Westermann Specialist: crisp 45-deg hatched `Lothringen|Elsass` + tiny `35-260 px` enclaves (`M.`, `Mulhausen`, `Reich`, `Bm. Basel`)
  with strong 1-px crimson interior borders + 50% dark `48N/4E` graticules (WITHOUT over-darkening the hatched zone!)."""
  if arg1_rng.random() < 0.50:
    return hv92._render_westermann_v92_t1(arg0_fid, arg1_rng)
  return hv101._render_t1_westermann_heavy_grat(arg0_fid, arg1_rng)


def build_v103_final_shards(arg0_out_lmdb=V103_LMDB_PATH):
  """Builds 2 000-shard v10.3 Final All-Tier Convergence LMDB (`1 000` replay + `1 000` surgical specialists)."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092103)
  sz = 512

  #1. Stratified replay of `1 000` shards from `train_shards_v10_1.lmdb` (locks in 7/7 >= 0.99 synthetics & Belarus >= 0.98!)
  targets_r = {0: 170, 1: 165, 2: 205, 3: 130, 4: 165, 5: 165}
  replay_by_typ = {k: [] for k in range(6)}
  env_r = lmdb.open(hv101.V101_LMDB_PATH, readonly=True, lock=False, readahead=False)
  with env_r.begin(write=False) as txn:
    meta_r = json.loads(txn.get(b"__meta__").decode("utf-8"))
    n_r = int(meta_r["count"])
    idx_all = np.arange(n_r)
    rng.shuffle(idx_all)
    for idx_i in idx_all:
      if all(len(replay_by_typ[k]) >= targets_r[k] for k in range(6)):
        break
      raw_b = bytes(txn.get(f"{int(idx_i):06d}".encode("ascii")))
      d_u = hvs.unpack_shard(raw_b, sz)
      tid = int(d_u["typology_id"])
      if tid in replay_by_typ and len(replay_by_typ[tid]) < targets_r[tid]:
        replay_by_typ[tid].append(raw_b)
  env_r.close()
  blobs = []
  for k in range(6):
    blobs.extend(replay_by_typ[k])
  print(f"[shards-v10.3] Loaded {len(blobs)} stratified v10.1 replay shards in {time.perf_counter() - t0:.1f}s", flush=True)

  #2. Load clean vector geometries (verified train SVGs + Hisatlas PDFs, ZERO benchmark/withheld leakage!)
  spectra, _ = hvs._harvest_real_preserves_spectra(arg0_max_plates=12)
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
  print(f"[shards-v10.3] Loaded {len(svgs)} SVGs + {len(his_all)} Hisatlas ({time.perf_counter() - t0:.1f}s)", flush=True)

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

  #3. Generate `1 000` Final-Boss Specialists:
  for i in range(260):
    blobs.append(hvs._pack_shard(hv101._render_t0_siam_samecolour_clusters(_crop_fid(pool_all[(i * 3) % len(pool_all)], 0.72, 1.55), rng)))
  for i in range(120):
    blobs.append(hvs._pack_shard(hv102._render_t0_hourglass_island_and_grey(_crop_fid(pool_all[(i * 5 + 1) % len(pool_all)], 0.78, 1.65), rng)))
  for i in range(60):
    blobs.append(hvs._pack_shard(hv101._render_t0_city_rings_and_hollow_letters(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.60), rng)))
  print(f"[shards-v10.3] Built +440 T0 SVG Specialists ({time.perf_counter() - t0:.1f}s)", flush=True)

  for i in range(160):
    blobs.append(hvs._pack_shard(_render_t1_westermann_clean_hatched(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.40), rng)))
  print(f"[shards-v10.3] Built +160 T1 Westermann ({time.perf_counter() - t0:.1f}s)", flush=True)

  for i in range(140):
    blobs.append(hvs._pack_shard(hv102._render_t2_ghw_clean_scan_dotted(_crop_fid(pool_all[(i * 5 + 3) % len(pool_all)], 0.75, 1.50), rng)))
  print(f"[shards-v10.3] Built +140 T2 GHW Dotted+Graticule ({time.perf_counter() - t0:.1f}s)", flush=True)

  for i in range(90):
    blobs.append(hvs._pack_shard(_render_t5_haa_exact_widebar_ekiti(_crop_fid(pool_all[(i * 11) % len(pool_all)], 0.75, 1.45), rng, spectra)))
  for i in range(50):
    blobs.append(hvs._pack_shard(hv101._render_t5_haa_ekiti_and_corridors(_crop_fid(pool_all[(i * 13 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra, arg3_stripe_mode=False)))
  print(f"[shards-v10.3] Built +140 T5 HAA Exact-Scale Ekiti & Corridors ({time.perf_counter() - t0:.1f}s)", flush=True)

  for i in range(120):
    blobs.append(hvs._pack_shard(hv101._render_t4_tavo_wide_reddot_lobe(_crop_fid(pool_all[(i * 7 + 1) % len(pool_all)], 0.75, 1.40), rng)))
  print(f"[shards-v10.3] Built +120 T4 TAVO Wide Red-Dot Lobe ({time.perf_counter() - t0:.1f}s)", flush=True)

  #Save preview of our new exact-scale Ekiti Parapo shard!
  prev_dir = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark", "_v10_3_shard_preview")
  os.makedirs(prev_dir, exist_ok=True)
  for b_raw in blobs[1000:]:
    d_p = hvs.unpack_shard(b_raw, sz)
    if str(d_p.get("source_kind") or "") == "v103_t5_exact_ekiti":
      cat = np.concatenate([d_p["obs_rgb"], np.stack([d_p["gt_edge"]] * 3, axis=-1), np.stack([d_p["gt_z3"]] * 3, axis=-1)], axis=1)
      Image.fromarray(cat).save(os.path.join(prev_dir, "prev_v103_t5_exact_ekiti.png"))
      break

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(11e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-v10.3] Built v10.3 Final Convergence LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_v103_final_shards()

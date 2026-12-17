"""Harbinger.Segmentation v10.4 — Clean No-OHEM Dual-Head Convergence Replay LMDB Builder (2 000 Shards).
Pairs 1 200 stratified replay shards from v10.3 (locking in 7/7 >= 0.99 synthetics + exact-scale Ekiti Parapo + NZ=0.945!)
with 800 refreshed shards adding deep-violet small islands (`Rhodes` + centered 2-px SVG coastlines), border-coloured waist letters
(`Paraiba` 'P'), Siam same-colour 1-px Monthon clusters, Westermann hatched Lothringen/Elsass, GHW dotted Habsburg, and TAVO al-Giziya."""

import glob
import json
import os
import sys
import time

import cv2
import lmdb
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

V104_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v10_4.lmdb")


def build_v104_shards(arg0_out_lmdb=V104_LMDB_PATH):
  """Builds 2 000-shard v10.4 Clean Recall Convergence LMDB (`1 200` v10.3 replay + `800` targeted)."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_out_lmdb), exist_ok=True)
  rng = np.random.default_rng(15092104)
  sz = 512

  targets_r = {0: 240, 1: 190, 2: 220, 3: 150, 4: 200, 5: 200}
  replay_by_typ = {k: [] for k in range(6)}
  env_r = lmdb.open(hv103.V103_LMDB_PATH, readonly=True, lock=False, readahead=False)
  with env_r.begin(write=False) as txn:
    meta_r = json.loads(txn.get(b"__meta__").decode("utf-8"))
    idx_all = np.arange(int(meta_r["count"]))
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
  print(f"[shards-v10.4] Loaded {len(blobs)} stratified v10.3 replay shards ({time.perf_counter() - t0:.1f}s)", flush=True)

  spectra, _ = hvs._harvest_real_preserves_spectra(arg0_max_plates=10)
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

  #800 laser-targeted recall & island-rim shards:
  for i in range(220):
    blobs.append(hvs._pack_shard(hv101._render_t0_siam_samecolour_clusters(_crop_fid(pool_all[(i * 3) % len(pool_all)], 0.72, 1.55), rng)))
  for i in range(180):
    blobs.append(hvs._pack_shard(hv102._render_t0_hourglass_island_and_grey(_crop_fid(pool_all[(i * 5 + 1) % len(pool_all)], 0.78, 1.65), rng)))
  for i in range(60):
    blobs.append(hvs._pack_shard(hv101._render_t0_city_rings_and_hollow_letters(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.60), rng)))
  for i in range(140):
    blobs.append(hvs._pack_shard(hv92._render_westermann_v92_t1(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.40), rng)))
  for i in range(100):
    blobs.append(hvs._pack_shard(hv102._render_t2_ghw_clean_scan_dotted(_crop_fid(pool_all[(i * 5 + 3) % len(pool_all)], 0.75, 1.50), rng)))
  for i in range(100):
    blobs.append(hvs._pack_shard(hv103._render_t5_haa_exact_widebar_ekiti(_crop_fid(pool_all[(i * 11) % len(pool_all)], 0.75, 1.45), rng, spectra)))

  rng.shuffle(blobs)
  env = lmdb.open(arg0_out_lmdb, map_size=int(11e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({"count": len(blobs), "size": sz}).encode("utf-8"))
    for idx_b, blob in enumerate(blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  print(f"[shards-v10.4] Built v10.4 Clean Recall LMDB ({len(blobs)} shards) -> {arg0_out_lmdb} in {time.perf_counter() - t0:.1f}s!", flush=True)
  #Return statement
  return {"count": len(blobs), "path": arg0_out_lmdb}


if __name__ == "__main__":
  build_v104_shards()

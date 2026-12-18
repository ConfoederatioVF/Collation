"""Harbinger.Segmentation v13 — Pure Core-Model 3-Tier Benchmark & Mandatory Exhaustive 80-Tile (`5 x 16`) 4x4 Visual Audit Harness.
ZERO Meta / ZERO SAM 3! Evaluates strictly `HarbingerCartoVLMv13` + `compile_topology_v13` (`MonotonicGraphMulticutHeadV13` exact `0.0` log-odds) across:
  - Tier 1: `7/7` heavily occluded synthetic stress benchmarks (target `>= 95.0%` mIoU),
  - Tier 2: `6/6` withheld SVG maps (target `>= 95.0%` mIoU, `BF1 >= 0.90`),
  - Tier 3: `5` real historical atlas plates (`GHW`, `Westermann`, `TAVO`, `HAA`, `1880_khedivate_of_egypt.jpeg`):
      * Saves SEPARATE full-resolution diagnostic panes (`pane_0_raw`, `pane_1_p_wall`, `pane_2_z1_amodal`, `pane_3_basins_b0`, `pane_4_atomic_v13`),
      * Exports ALL `16/16` native `4x4` tile pairs (`r0_c0..r3_c3_raw.png`, `_atomic.png`, `_pwall.png`) for mandatory 80-tile visual sign-off,
      * Runs automated read-only ocean-bleed & blank-tile diagnostics!
  - Optional Continual Self-Learning zero-drift / zero-forgetting verification (`E -> E+1`).
Strictly workstation-friendly: `BELOW_NORMAL_PRIORITY_CLASS`, `4` CPU threads, `torch.no_grad()` (`<= 6.5 GB` peak VRAM!)."""

import argparse
import ctypes
import gc
import json
import os
import sys
import time

import cv2
import numpy as np
from PIL import Image
import torch

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(SKILL_DIR, "..", ".."))
BENCH_DIR = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark")
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)
if BENCH_DIR not in sys.path:
  sys.path.insert(0, BENCH_DIR)

import audit_4x4_tiles as a4  # noqa: E402
import harbinger_config as hc  # noqa: E402
import harbinger_denoising as hd  # noqa: E402
import harbinger_intent_prenet as hip  # noqa: E402
import harbinger_v11_topology as ht11  # noqa: E402
import harbinger_v13_cartovlm as hv13  # noqa: E402
import harbinger_v13_topology as ht13  # noqa: E402
import synth_stress_suite as sss  # noqa: E402

DEFAULT_V13_CKPT = os.path.join(SKILL_DIR, "weights", "harbinger_v13_cartovlm_4b_mono.pt")
DEFAULT_OUT_DIR = os.path.join(BENCH_DIR, "_audit_4x4", "v13_core")


def _apply_workstation_limits():
  try:
    ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x00004000)
  except Exception:
    pass
  os.environ["OMP_NUM_THREADS"] = "4"
  os.environ["MKL_NUM_THREADS"] = "4"
  torch.set_num_threads(4)
  cv2.setNumThreads(4)


def _extract_boundary_mask(arg0_part):
  p = np.asarray(arg0_part, dtype=np.int32)
  b = np.zeros(p.shape, dtype=bool)
  b[:, :-1] |= (p[:, :-1] != p[:, 1:])
  b[:, 1:] |= (p[:, :-1] != p[:, 1:])
  b[:-1, :] |= (p[:-1, :] != p[1:, :])
  b[1:, :] |= (p[:-1, :] != p[1:, :])
  #Return statement
  return b


def _paint_partition(arg0_raw, arg1_part, arg2_alpha=0.45):
  rng = np.random.default_rng(150913)
  mx = int(arg1_part.max())
  pal = rng.integers(55, 240, size=(mx + 1, 3), dtype=np.uint8)
  pal[0] = (0, 0, 0)
  col = pal[arg1_part]
  vis = (arg0_raw.astype(np.float32) * (1.0 - arg2_alpha) + col.astype(np.float32) * arg2_alpha).astype(np.uint8)
  b = _extract_boundary_mask(arg1_part)
  vis[b] = (10, 10, 10)
  #Return statement
  return vis


def _pwall_to_rgb(arg0_zwall):
  pw = 1.0 / (1.0 + np.exp(-np.clip(np.asarray(arg0_zwall, dtype=np.float32), -12.0, 12.0)))
  g = np.clip(pw * 255.0, 0, 255).astype(np.uint8)
  #Return statement
  return np.stack([g, g, g], axis=-1)


def _z1_to_rgb(arg0_z1_oklab):
  t = torch.from_numpy(np.asarray(arg0_z1_oklab, dtype=np.float32)).unsqueeze(0)
  rgb_01 = hip.oklab_to_srgb_gpu(t)[0].permute(1, 2, 0).clamp(0.0, 1.0).numpy()
  #Return statement
  return np.clip(rgb_01 * 255.0, 0, 255).astype(np.uint8)


def _save_rgb(arg0_dir, arg1_name, arg2_im):
  os.makedirs(arg0_dir, exist_ok=True)
  cv2.imwrite(os.path.join(arg0_dir, arg1_name), cv2.cvtColor(arg2_im, cv2.COLOR_RGB2BGR))


def _audit_bleeding_and_coverage_v13(arg0_atomic_id, arg1_rgb, arg2_fields, arg3_active_mask=None):
  """Read-only automated ocean-to-land bleed & 4x4 blank-tile diagnostic gate."""
  aid = np.asarray(arg0_atomic_id, dtype=np.int32)
  ch, cw = aid.shape
  active = np.ones((ch, cw), dtype=bool) if arg3_active_mask is None else (np.asarray(arg3_active_mask) > 0)
  p_mat = np.asarray(arg2_fields["p_mat"], dtype=np.float32)
  is_w = (p_mat[0] > 0.50) & active
  is_s = ((p_mat[2] + p_mat[3]) > 0.50) & active
  ocean_land_bleeds = []
  max_id = int(aid.max())
  if max_id > 0:
    flat_a = aid.ravel()
    tot_c = np.bincount(flat_a, minlength=max_id + 1)
    w_c = np.bincount(flat_a, weights=is_w.ravel().astype(np.float32), minlength=max_id + 1)
    s_c = np.bincount(flat_a, weights=is_s.ravel().astype(np.float32), minlength=max_id + 1)
    for fid in range(1, max_id + 1):
      if tot_c[fid] < 800:
        continue
      if w_c[fid] >= 400 and s_c[fid] >= 400 and (w_c[fid] / tot_c[fid] >= 0.05) and (s_c[fid] / tot_c[fid] >= 0.05):
        ocean_land_bleeds.append({"face_id": int(fid), "area": int(tot_c[fid]), "water_px": int(w_c[fid]), "solid_px": int(s_c[fid])})
  gray = cv2.cvtColor(np.asarray(arg1_rgb, dtype=np.uint8), cv2.COLOR_RGB2GRAY)
  edges = cv2.Canny(gray, 50, 140) > 0
  tile_stats, ed_vals = [], []
  for r in range(4):
    y0, y1 = (r * ch) // 4, ((r + 1) * ch) // 4
    for c in range(4):
      x0, x1 = (c * cw) // 4, ((c + 1) * cw) // 4
      act_t = active[y0:y1, x0:x1]
      if float(np.mean(act_t)) < 0.25:
        continue
      ed = float(np.mean(edges[y0:y1, x0:x1][act_t]))
      ed_vals.append(ed)
      u_f = [int(v) for v in np.unique(aid[y0:y1, x0:x1]) if v > 0]
      tile_stats.append({"tile": f"r{r}_c{c}", "edge_density": round(ed, 4), "n_faces": len(u_f)})
  med_ed = float(np.median(ed_vals)) if ed_vals else 0.0
  blank_tile_flags = [t for t in tile_stats if (t["edge_density"] >= med_ed * 0.85) and (t["n_faces"] < 3)]
  #Return statement
  return {"ocean_land_bleeds": ocean_land_bleeds, "blank_tile_flags": blank_tile_flags, "passed": (len(ocean_land_bleeds) == 0) and (len(blank_tile_flags) == 0)}


def _export_native_4x4_separate(arg0_raw, arg1_atomic, arg2_pwall_rgb, arg3_out_dir):
  """Saves ALL 16/16 native-resolution 4x4 tiles separately (`r{r}_c{c}_raw.png`, `_atomic.png`, `_pwall.png`) with 16 px overlap."""
  ch, cw = arg0_raw.shape[:2]
  ov_a = _paint_partition(arg0_raw, arg1_atomic)
  tdir = os.path.join(arg3_out_dir, "tiles_4x4")
  os.makedirs(tdir, exist_ok=True)
  for r in range(4):
    y0 = max(0, (r * ch) // 4 - 16)
    y1 = min(ch, ((r + 1) * ch) // 4 + 16)
    for c in range(4):
      x0 = max(0, (c * cw) // 4 - 16)
      x1 = min(cw, ((c + 1) * cw) // 4 + 16)
      tag = f"r{r}_c{c}"
      _save_rgb(tdir, f"{tag}_raw.png", arg0_raw[y0:y1, x0:x1])
      _save_rgb(tdir, f"{tag}_atomic.png", ov_a[y0:y1, x0:x1])
      _save_rgb(tdir, f"{tag}_pwall.png", arg2_pwall_rgb[y0:y1, x0:x1])


def run_v13_core_audit(arg0_ckpt=DEFAULT_V13_CKPT, arg1_out_dir=DEFAULT_OUT_DIR, arg2_tiers="1,2,3", arg3_check_continual=False):
  """Runs full pure-core v13 3-tier benchmark + exhaustive 80-tile `4x4` visual export (ZERO Meta / ZERO SAM 3)."""
  t0 = time.perf_counter()
  _apply_workstation_limits()
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
  os.makedirs(arg1_out_dir, exist_ok=True)
  tiers = set(int(x.strip()) for x in str(arg2_tiers).split(",") if x.strip())

  model = hv13.load_v13_checkpoint(arg0_ckpt, arg1_dev=dev, arg2_grad_ckpt=False, arg3_warm_start_v11=False)
  model.eval()
  mono_cpu = model.mono_mc_head.to("cpu")
  model.mono_mc_head = mono_cpu
  print(f"[v13-audit] Loaded pure core ckpt={arg0_ckpt} | {model.param_counts()} | mono_cal={int(mono_cpu.is_calibrated.item())}", flush=True)

  results = {"ckpt": arg0_ckpt, "param_counts": model.param_counts(), "tier1": [], "tier2": [], "tier3": []}

  if 1 in tiers:
    for s in sss.generate_synth_suite():
      rgb = np.array(Image.open(s["image_path"]).convert("RGB"), dtype=np.uint8)
      gt = np.load(s["gt_path"])
      f = ht11.infer_plate_v11_gpu(model, rgb, arg4_tta=True, arg5_auto_2x=False, arg6_dihedral_tta=False)
      res = ht13.compile_topology_v13(f, arg2_mono_head=mono_cpu, arg3_enable_bimodal_split=True)
      ev = sss.evaluate_against_exact_gt(res["atomic_id"], gt)
      rec = {
        "id": s["id"], "mean_iou": round(ev["mean_iou"], 4), "pq": round(ev["pq"], 4),
        "bf1": round(ev["boundary_f1"], 4), "vi": round(ev["vi"], 4),
        "pred_k": int(ev["pred_k"]), "gt_k": int(ev["gt_k"]),
      }
      results["tier1"].append(rec)
      print(f"[V13-T1] {rec['id']:34s} mIoU={rec['mean_iou']:.4f} PQ={rec['pq']:.4f} BF1={rec['bf1']:.4f} K={rec['pred_k']:2d}/{rec['gt_k']:2d}", flush=True)

  if 2 in tiers:
    sm = json.load(open(os.path.join(BENCH_DIR, "svg_eval_manifest.json"), encoding="utf-8"))
    for ent in sm["eval_svgs"]:
      rgb = np.array(Image.open(os.path.join(SVEA_ROOT, ent["image_path"])).convert("RGB"), dtype=np.uint8)
      gt = np.load(os.path.join(SVEA_ROOT, ent["gt_path"]))
      f = ht11.infer_plate_v11_gpu(model, rgb, arg4_tta=True, arg5_auto_2x=True, arg6_dihedral_tta=True)
      res = ht13.compile_topology_v13(f, arg2_mono_head=mono_cpu, arg3_enable_bimodal_split=True)
      ev = sss.evaluate_against_exact_gt(res["atomic_id"], gt)
      rec = {
        "id": ent["bench_id"], "mean_iou": round(ev["mean_iou"], 4), "pq": round(ev["pq"], 4),
        "bf1": round(ev["boundary_f1"], 4), "vi": round(ev["vi"], 4),
        "pred_k": int(ev["pred_k"]), "gt_k": int(ev["gt_k"]),
      }
      results["tier2"].append(rec)
      print(f"[V13-T2] {rec['id']:34s} mIoU={rec['mean_iou']:.4f} PQ={rec['pq']:.4f} BF1={rec['bf1']:.4f} K={rec['pred_k']:2d}/{rec['gt_k']:2d}", flush=True)

  if 3 in tiers:
    bm = hc.load_json_or_json5(os.path.join(BENCH_DIR, "benchmark_manifest.json5"))
    target_ids = ("ghw_iii_deutschland_1618_1648", "westermann_p123_france_1789", "tavo_b_viii_13_mamluk_egypt", "haa_west_africa_1850_1884", "khedivate_1880_delta")
    for ent in bm["benchmark_plates"]:
      pid = str(ent["id"])
      if pid not in target_ids:
        continue
      rgb = a4._load_real_plate_rgb(ent)
      _, active, _, _ = hd.extract_clean_plate_footprint(rgb, arg1_scale=2)
      f = ht11.infer_plate_v11_gpu(model, rgb, arg4_tta=True, arg5_auto_2x=False, arg6_dihedral_tta=False)
      b0, _, _ = ht11.build_dual_evidence_basins_v11(f, arg1_active_alpha=active)
      res = ht13.compile_topology_v13(f, arg1_active_alpha=active, arg2_mono_head=mono_cpu, arg3_enable_bimodal_split=True)
      atomic = res["atomic_id"]
      p_u = a4._eval_point_checks(ent, atomic)
      p_b = a4._eval_point_checks(ent, b0)
      ba = _audit_bleeding_and_coverage_v13(atomic, rgb, f, arg3_active_mask=active)
      pdir = os.path.join(arg1_out_dir, pid)
      pw_rgb = _pwall_to_rgb(f["z_wall"])
      _save_rgb(pdir, "pane_0_raw.png", rgb)
      _save_rgb(pdir, "pane_1_p_wall.png", pw_rgb)
      _save_rgb(pdir, "pane_2_z1_amodal.png", _z1_to_rgb(f["z1_oklab"]))
      _save_rgb(pdir, "pane_3_basins_b0.png", _paint_partition(rgb, b0))
      _save_rgb(pdir, "pane_4_atomic_v13.png", _paint_partition(rgb, atomic))
      _export_native_4x4_separate(rgb, atomic, pw_rgb, pdir)
      rec = {
        "id": pid, "shape": [rgb.shape[0], rgb.shape[1]],
        "b0_k": int(b0.max()), "k_final": int(res["k_final"]),
        "kw": round(float(f["z_keep_water"]), 3),
        "pt_merged_b0": p_b["merged"], "pt_merged_atomic": p_u["merged"], "pt_splits_atomic": p_u["splits"],
        "bleed_passed": bool(ba["passed"]), "ocean_bleeds": len(ba["ocean_land_bleeds"]),
        "blank_tiles": [x["tile"] for x in ba["blank_tile_flags"]],
      }
      results["tier3"].append(rec)
      print(
        f"[V13-T3] {pid:34s} K={rec['k_final']:4d} (b0={rec['b0_k']:4d}) kw={rec['kw']:+.2f} "
        f"merged={len(rec['pt_merged_atomic'])} {rec['pt_merged_atomic']} splits={len(rec['pt_splits_atomic'])} "
        f"bleed_pass={rec['bleed_passed']}({rec['ocean_bleeds']}/{rec['blank_tiles']})",
        flush=True,
      )

  if arg3_check_continual:
    x_t = torch.rand(1, 3, 256, 256, device=dev)
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      y0 = model(x_t)["z_wall"].float().clone()
    _, rec_exp = model.auto_expand("expert", arg1_freeze_legacy=False)
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      y1 = model(x_t)["z_wall"].float().clone()
    drift = float((y1 - y0).abs().max().item())
    results["continual_check"] = {"drift_max": round(drift, 6), "expansion": rec_exp}
    print(f"[V13-CONTINUAL] drift_max={drift:.6f} | {rec_exp}", flush=True)

  vram_gb = (torch.cuda.max_memory_allocated() / 1e9) if dev.type == "cuda" else 0.0
  results["vram_peak_gb"] = round(vram_gb, 2)
  results["elapsed_s"] = round(time.perf_counter() - t0, 1)

  if results["tier1"]:
    t1_i = [x["mean_iou"] for x in results["tier1"]]
    print(f"[SUMMARY T1] mean={np.mean(t1_i):.4f} min={np.min(t1_i):.4f} pass={sum(x>=0.95 for x in t1_i)}/{len(t1_i)}", flush=True)
  if results["tier2"]:
    t2_i = [x["mean_iou"] for x in results["tier2"]]
    print(f"[SUMMARY T2] mean={np.mean(t2_i):.4f} min={np.min(t2_i):.4f} pass={sum(x>=0.95 for x in t2_i)}/{len(t2_i)}", flush=True)

  sp = os.path.join(arg1_out_dir, "v13_core_audit_summary.json")
  with open(sp, "w", encoding="utf-8") as fh:
    json.dump(results, fh, indent=2)
  print(f"[v13-audit] Saved full pure-core audit report -> {sp} ({results['elapsed_s']}s | VRAM={results['vram_peak_gb']} GB)", flush=True)
  del model
  gc.collect()
  if dev.type == "cuda":
    torch.cuda.empty_cache()
  #Return statement
  return results


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--ckpt", type=str, default=DEFAULT_V13_CKPT)
  ap.add_argument("--out-dir", type=str, default=DEFAULT_OUT_DIR)
  ap.add_argument("--tiers", type=str, default="1,2,3")
  ap.add_argument("--check-continual", action="store_true")
  args = ap.parse_args()
  run_v13_core_audit(args.ckpt, args.out_dir, args.tiers, args.check_continual)

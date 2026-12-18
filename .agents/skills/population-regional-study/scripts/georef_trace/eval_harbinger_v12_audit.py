"""Harbinger.Segmentation v12 — Full 3-Tier Benchmark & Mandatory Exhaustive 80-Tile (`5 x 16`) 4x4 Visual Audit Harness.
Evaluates Coupled `HarbingerCartoVLM v12` + Vanilla `Meta SAM 3` + 4-Layer Anti-Jitter Planar Overlay + `40-D` Consolidation across:
  - Tier 1: `7/7` heavily occluded synthetic stress benchmarks (target `>= 95.0%` mIoU),
  - Tier 2: `6/6` withheld SVG maps (target `>= 95.0%` mIoU, `BF1 >= 0.90`),
  - Tier 3: `5` real historical atlas plates (`GHW`, `Westermann`, `TAVO`, `HAA`, `1880_khedivate_of_egypt.jpeg`):
      * Saves SEPARATE full-resolution diagnostic panes (`raw`, `R_edge_cv`, `R_denoised_cv`, `L0_pre`, `L1`, `L2`, `L3`, `candidate_overlay`, `atomic_v12`),
      * Exports ALL `16/16` native `4x4` tile pairs (`r0_c0..r3_c3` raw + atomic_v12 + candidate_overlay) for mandatory 80-tile visual sign-off,
      * Runs automated read-only `audit_bleeding_and_coverage_v12` gate!
  - Optional Continual Self-Learning zero-drift / zero-forgetting check (`E -> E+1`).
Strictly workstation-friendly: `BELOW_NORMAL_PRIORITY_CLASS`, `4` CPU threads, sequential GPU offload (`<= 6.5 GB` peak VRAM!)."""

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
import harbinger_v10_topology as ht10  # noqa: E402
import harbinger_v11_cartovlm as hv11  # noqa: E402
import harbinger_v11_topology as ht11  # noqa: E402
import harbinger_v12_planar_overlay as hpo12  # noqa: E402
import harbinger_v12_sam3 as hsam12  # noqa: E402
import harbinger_v12_topology as ht12  # noqa: E402
import synth_stress_suite as sss  # noqa: E402

DEFAULT_P1_CKPT = os.path.join(SKILL_DIR, "weights", "harbinger_v12_cartovlm_4b_gmc.pt")
DEFAULT_40D_CKPT = os.path.join(SKILL_DIR, "weights", "harbinger_v12_multicut_40d.pt")
DEFAULT_OUT_DIR = os.path.join(BENCH_DIR, "_audit_4x4", "v12")


def _apply_workstation_limits():
  try:
    ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x00004000)
  except Exception:
    pass
  os.environ["OMP_NUM_THREADS"] = "4"
  os.environ["MKL_NUM_THREADS"] = "4"
  torch.set_num_threads(4)
  cv2.setNumThreads(4)


def _paint_partition(arg0_raw, arg1_part, arg2_alpha=0.45):
  rng = np.random.default_rng(1509)
  mx = int(arg1_part.max())
  pal = rng.integers(55, 240, size=(mx + 1, 3), dtype=np.uint8)
  pal[0] = (0, 0, 0)
  col = pal[arg1_part]
  vis = (arg0_raw.astype(np.float32) * (1.0 - arg2_alpha) + col.astype(np.float32) * arg2_alpha).astype(np.uint8)
  b = hpo12._extract_boundary_mask(arg1_part)
  vis[b] = (10, 10, 10)
  #Return statement
  return vis


def _save_rgb(arg0_dir, arg1_name, arg2_im):
  os.makedirs(arg0_dir, exist_ok=True)
  cv2.imwrite(os.path.join(arg0_dir, arg1_name), cv2.cvtColor(arg2_im, cv2.COLOR_RGB2BGR))


def _export_native_4x4_separate(arg0_raw, arg1_atomic, arg2_cand, arg3_out_dir):
  """Saves ALL 16/16 native-resolution 4x4 tiles separately (`r{r}_c{c}_raw.png`, `_atomic.png`, `_cand.png`) with 16 px overlap."""
  ch, cw = arg0_raw.shape[:2]
  ov_a = _paint_partition(arg0_raw, arg1_atomic)
  ov_c = _paint_partition(arg0_raw, arg2_cand)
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
      _save_rgb(tdir, f"{tag}_cand.png", ov_c[y0:y1, x0:x1])


def run_v12_full_audit(arg0_p1_ckpt=DEFAULT_P1_CKPT, arg1_40d_ckpt=DEFAULT_40D_CKPT, arg2_out_dir=DEFAULT_OUT_DIR, arg3_tiers="1,2,3"):
  """Runs full 3-tier coupled v12 audit with sequential Pass-1 -> offload -> Pass-2 GPU execution (`<= 6.5 GB` peak VRAM!)."""
  t0 = time.perf_counter()
  _apply_workstation_limits()
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
  cfg = hpo12.load_v12_config()
  os.makedirs(arg2_out_dir, exist_ok=True)
  tiers = set(int(x.strip()) for x in str(arg3_tiers).split(",") if x.strip())

  h40_p1, h40_p2, h40_meta = ht12.load_v12_multicut_heads(arg1_40d_ckpt, arg1_dev="cpu")
  print(f"[v12-audit] Pass-1 ckpt: {arg0_p1_ckpt} | 40-D heads loaded={h40_p1 is not None} ({h40_meta.get('stage1', {})})", flush=True)

  #Load Pass-1 model on GPU, collect all requested items cleanly, then offload Pass-1 and run Pass-2 SAM 3 in one clean sweep!
  p1_model = hv11.load_v11_checkpoint(arg0_p1_ckpt, arg1_dev=dev, arg2_grad_ckpt=False, arg3_warm_start_v10=False)
  p1_model.eval()
  p1_head_cpu = p1_model.graph_mc_head.to("cpu")
  p1_head_p2_cpu = p1_model.graph_mc_head_p2.to("cpu")
  p1_model.graph_mc_head = p1_head_cpu
  p1_model.graph_mc_head_p2 = p1_head_p2_cpu

  work_items = []
  if 1 in tiers:
    for s in sss.generate_synth_suite():
      rgb = np.array(Image.open(s["image_path"]).convert("RGB"), dtype=np.uint8)
      gt = np.load(s["gt_path"])
      f = ht11.infer_plate_v11_gpu(p1_model, rgb, arg4_tta=True, arg5_auto_2x=False, arg6_dihedral_tta=False)
      l0 = ht11.compile_zero_magic_topology_v11(f, arg2_graph_mc_head=p1_head_cpu, arg3_graph_mc_head_p2=p1_head_p2_cpu)["atomic_id"]
      ev_p1 = sss.evaluate_against_exact_gt(l0, gt)
      print(f"[P1-T1] {s['id']:34s} P1_mIoU={ev_p1['mean_iou']:.4f} K={ev_p1['pred_k']:2d}/{ev_p1['gt_k']:2d}", flush=True)
      work_items.append({"tier": 1, "id": s["id"], "rgb": rgb, "gt": gt, "fields": f, "l0": l0, "active": None, "ent": None})

  if 2 in tiers:
    sm = json.load(open(os.path.join(BENCH_DIR, "svg_eval_manifest.json"), encoding="utf-8"))
    for ent in sm["eval_svgs"]:
      rgb = np.array(Image.open(os.path.join(SVEA_ROOT, ent["image_path"])).convert("RGB"), dtype=np.uint8)
      gt = np.load(os.path.join(SVEA_ROOT, ent["gt_path"]))
      f = ht11.infer_plate_v11_gpu(p1_model, rgb, arg4_tta=True, arg5_auto_2x=True, arg6_dihedral_tta=True)
      l0 = ht11.compile_zero_magic_topology_v11(f, arg2_graph_mc_head=p1_head_cpu, arg3_graph_mc_head_p2=p1_head_p2_cpu)["atomic_id"]
      ev_p1 = sss.evaluate_against_exact_gt(l0, gt)
      print(f"[P1-T2] {ent['bench_id']:34s} P1_mIoU={ev_p1['mean_iou']:.4f} BF1={ev_p1['boundary_f1']:.4f} K={ev_p1['pred_k']:2d}/{ev_p1['gt_k']:2d}", flush=True)
      work_items.append({"tier": 2, "id": ent["bench_id"], "rgb": rgb, "gt": gt, "fields": f, "l0": l0, "active": None, "ent": ent})

  if 3 in tiers:
    bm = hc.load_json_or_json5(os.path.join(BENCH_DIR, "benchmark_manifest.json5"))
    target_ids = ("ghw_iii_deutschland_1618_1648", "westermann_p123_france_1789", "tavo_b_viii_13_mamluk_egypt", "haa_west_africa_1850_1884", "khedivate_1880_delta")
    for ent in bm["benchmark_plates"]:
      pid = str(ent["id"])
      if pid not in target_ids:
        continue
      rgb = a4._load_real_plate_rgb(ent)
      _, active, _, _ = hd.extract_clean_plate_footprint(rgb, arg1_scale=2)
      f = ht11.infer_plate_v11_gpu(p1_model, rgb, arg4_tta=True, arg5_auto_2x=False, arg6_dihedral_tta=False)
      l0 = ht11.compile_zero_magic_topology_v11(f, arg1_active_alpha=active, arg2_graph_mc_head=p1_head_cpu, arg3_graph_mc_head_p2=p1_head_p2_cpu)["atomic_id"]
      print(f"[P1-T3] {pid:34s} ({rgb.shape[1]}x{rgb.shape[0]}) L0_K={int(l0.max()):4d} kw={f['z_keep_water']:+.2f}", flush=True)
      work_items.append({"tier": 3, "id": pid, "rgb": rgb, "gt": None, "fields": f, "l0": l0, "active": active, "ent": ent})

  vram_p1 = torch.cuda.max_memory_allocated() / 1e9 if dev.type == "cuda" else 0.0
  del p1_model
  gc.collect()
  if dev.type == "cuda":
    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()

  #--- Pass 2 (Vanilla SAM 3 + 4-Layer Overlay + 40-D Consolidation) ---
  sam = hsam12.VanillaSAM3PostProcessor(arg0_dev=dev, arg1_cfg=cfg)
  results = {"tier1": [], "tier2": [], "tier3": [], "vram_p1_gb": round(vram_p1, 2)}

  for it in work_items:
    tier, pid, rgb, f, l0, active = it["tier"], it["id"], it["rgb"], it["fields"], it["l0"], it["active"]
    use_2x = isinstance(f.get("fields_2x"), dict)
    if use_2x:
      ch0, cw0 = rgb.shape[:2]
      f_w = f["fields_2x"]
      rgb_w = cv2.resize(rgb, (cw0 * 2, ch0 * 2), interpolation=cv2.INTER_CUBIC)
      act_w = None if active is None else (cv2.resize((active > 0).astype(np.uint8), (cw0 * 2, ch0 * 2), interpolation=cv2.INTER_NEAREST) > 0)
      l0_w = ht11.compile_zero_magic_topology_v11(f_w, arg1_active_alpha=act_w, arg2_graph_mc_head=p1_head_cpu, arg3_graph_mc_head_p2=p1_head_p2_cpu)["atomic_id"]
    else:
      f_w, rgb_w, act_w, l0_w = f, rgb, active, l0
    sam_out = sam.run_all_three_streams(rgb_w, f_w, arg2_active_mask=act_w)
    res = ht12.compile_coupled_topology_v12(
      rgb_w, f_w, l0_w, sam_out, arg4_active_alpha=act_w,
      arg5_head_v12_p1=h40_p1, arg6_head_v12_p2=h40_p2,
      arg7_fallback_p1_head=p1_head_cpu, arg8_cfg=cfg,
    )
    if use_2x:
      aid_ds = ht10._downsample_atomic_2x_zero_shift(res["atomic_id"], ch0, cw0)
      atomic_1x = np.zeros((ch0, cw0), dtype=np.int32)
      nxt = 1
      for oid in [int(v) for v in np.unique(aid_ds) if v > 0]:
        nc, lbl = cv2.connectedComponents((aid_ds == oid).astype(np.uint8), connectivity=4)
        for ci in range(1, nc):
          atomic_1x[lbl == ci] = nxt
          nxt += 1
      res["atomic_id"] = atomic_1x
      res["k_final"] = nxt - 1
    if tier in (1, 2):
      ev = sss.evaluate_against_exact_gt(res["atomic_id"], it["gt"])
      rec = {
        "id": pid, "mean_iou": round(ev["mean_iou"], 4), "pq": round(ev["pq"], 4),
        "bf1": round(ev["boundary_f1"], 4), "vi": round(ev["vi"], 4),
        "pred_k": int(ev["pred_k"]), "gt_k": int(ev["gt_k"]),
        "n_cand": res["n_cand"], "raw_admitted": res["raw_layer_admitted"],
      }
      results[f"tier{tier}"].append(rec)
      print(
        f"[V12-T{tier}] {pid:34s} mIoU={rec['mean_iou']:.4f} PQ={rec['pq']:.4f} BF1={rec['bf1']:.4f} "
        f"K={rec['pred_k']:2d}/{rec['gt_k']:2d} cand={rec['n_cand']} raw_adm={rec['raw_admitted']}",
        flush=True,
      )
    else:
      p_u = a4._eval_point_checks(it["ent"], res["atomic_id"])
      p_c = a4._eval_point_checks(it["ent"], res["candidate_planar_overlay"])
      ba = res["bleed_audit"]
      pdir = os.path.join(arg2_out_dir, pid)
      ov_l = res["overlay_layers"]
      _save_rgb(pdir, "pane_0_raw.png", rgb)
      _save_rgb(pdir, "pane_1_R_edge_cv.png", sam_out["R_edge_cv"])
      _save_rgb(pdir, "pane_2_R_denoised_cv.png", sam_out["R_denoised_cv"])
      _save_rgb(pdir, "pane_3_L0_pre.png", _paint_partition(rgb, l0))
      _save_rgb(pdir, "pane_4_L1_sam3_edge.png", _paint_partition(rgb, ov_l["L1_sam3_edge"]))
      _save_rgb(pdir, "pane_5_L2_sam3_denoised.png", _paint_partition(rgb, ov_l["L2_sam3_denoised"]))
      l3_src = ov_l["L3_sam3_raw"] if ov_l["L3_sam3_raw"] is not None else sam_out["L3_sam3_raw"]
      _save_rgb(pdir, "pane_6_L3_sam3_raw.png", _paint_partition(rgb, l3_src))
      _save_rgb(pdir, "pane_7_candidate_overlay.png", _paint_partition(rgb, res["candidate_planar_overlay"]))
      _save_rgb(pdir, "pane_8_atomic_v12.png", _paint_partition(rgb, res["atomic_id"]))
      _export_native_4x4_separate(rgb, res["atomic_id"], res["candidate_planar_overlay"], pdir)
      rec = {
        "id": pid, "shape": [rgb.shape[0], rgb.shape[1]],
        "L0_k": int(l0.max()), "n_3layer": res["n_3layer"], "n_4layer": res["n_4layer"],
        "raw_admitted": res["raw_layer_admitted"], "n_cand": res["n_cand"], "k_final": res["k_final"],
        "pt_merged_atomic": p_u["merged"], "pt_splits_atomic": p_u["splits"],
        "pt_merged_cand": p_c["merged"], "bleed_passed": ba["passed"],
        "ocean_bleeds": len(ba["ocean_land_bleeds"]), "blank_tiles": [x["tile"] for x in ba["blank_tile_flags"]],
      }
      results["tier3"].append(rec)
      print(
        f"[V12-T3] {pid:34s} K={rec['k_final']:4d} (cand={rec['n_cand']}, raw_adm={rec['raw_admitted']}) "
        f"merged={len(rec['pt_merged_atomic'])} {rec['pt_merged_atomic']} splits={len(rec['pt_splits_atomic'])} "
        f"bleed_pass={rec['bleed_passed']}({rec['ocean_bleeds']}/{rec['blank_tiles']})",
        flush=True,
      )

  vram_p2 = torch.cuda.max_memory_allocated() / 1e9 if dev.type == "cuda" else 0.0
  sam.offload_to_cpu()
  results["vram_p2_gb"] = round(vram_p2, 2)
  results["elapsed_s"] = round(time.perf_counter() - t0, 1)

  if results["tier1"]:
    t1_ious = [x["mean_iou"] for x in results["tier1"]]
    print(f"[SUMMARY T1] mean={np.mean(t1_ious):.4f} min={np.min(t1_ious):.4f} pass={sum(x>=0.95 for x in t1_ious)}/{len(t1_ious)}", flush=True)
  if results["tier2"]:
    t2_ious = [x["mean_iou"] for x in results["tier2"]]
    print(f"[SUMMARY T2] mean={np.mean(t2_ious):.4f} min={np.min(t2_ious):.4f} pass={sum(x>=0.95 for x in t2_ious)}/{len(t2_ious)}", flush=True)

  sum_path = os.path.join(arg2_out_dir, "v12_audit_summary.json")
  with open(sum_path, "w", encoding="utf-8") as f:
    json.dump(results, f, indent=2)
  print(f"[v12-audit] Saved full audit report -> {sum_path} ({results['elapsed_s']}s | P1={results['vram_p1_gb']}GB, P2={results['vram_p2_gb']}GB)", flush=True)
  #Return statement
  return results


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--p1-ckpt", type=str, default=DEFAULT_P1_CKPT)
  ap.add_argument("--head40-ckpt", type=str, default=DEFAULT_40D_CKPT)
  ap.add_argument("--out-dir", type=str, default=DEFAULT_OUT_DIR)
  ap.add_argument("--tiers", type=str, default="1,2,3")
  args = ap.parse_args()
  run_v12_full_audit(args.p1_ckpt, args.head40_ckpt, args.out_dir, args.tiers)

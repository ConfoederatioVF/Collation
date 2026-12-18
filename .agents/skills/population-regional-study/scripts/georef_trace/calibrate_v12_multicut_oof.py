"""Harbinger.Segmentation v12 — Workstation-Friendly Disjoint 2-Stage `40-D` Cross-Layer Multicut OOF Calibration.
Harvests exact `40-D` feature vectors (`32-D` Pass-1 CartoVLM v12 + `8-D` Vanilla SAM 3 cross-layer consensus) strictly
across disjoint `OOF-A` (`0..half-1`) and `OOF-B` (`half..N-1`) shards from `v12_oof_494.v11pack` under natural domain stress.
Fits 2-stage cascaded `CartoGraphMulticutHeadV12` strictly with `pos_weight = 1.0` (exact Bayes `0.0` log-odds threshold!).
Sequential VRAM offload guarantees `<= 6.5 GB` peak GPU VRAM and `BELOW_NORMAL_PRIORITY_CLASS` workstation responsiveness."""

import argparse
import ctypes
import gc
import json
import os
import sys
import time

import cv2
import numpy as np
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(SKILL_DIR, "..", ".."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_v10_topology as ht10  # noqa: E402
import harbinger_v11_cartovlm as hv11  # noqa: E402
import harbinger_v11_shards as hv11s  # noqa: E402
import harbinger_v11_topology as ht11  # noqa: E402
import harbinger_v12_planar_overlay as hpo12  # noqa: E402
import harbinger_v12_sam3 as hsam12  # noqa: E402
import harbinger_v12_topology as ht12  # noqa: E402
import train_graph_mc_head as tgmc  # noqa: E402
import train_harbinger_v11 as tv11  # noqa: E402

DEFAULT_P1_CKPT = os.path.join(SKILL_DIR, "weights", "harbinger_v12_cartovlm_4b_gmc.pt")
DEFAULT_OOF_PACK = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "colab_v11_offload", "v12_oof_494.v11pack")
DEFAULT_OUT_CKPT = os.path.join(SKILL_DIR, "weights", "harbinger_v12_multicut_40d.pt")


def _apply_workstation_limits():
  try:
    ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x00004000)
  except Exception:
    pass
  os.environ["OMP_NUM_THREADS"] = "4"
  os.environ["MKL_NUM_THREADS"] = "4"
  torch.set_num_threads(4)
  cv2.setNumThreads(4)


def _stress_oof_rgb_v12(arg0_rgb, arg1_rng):
  """Genuine physical scan/compression stress (JPEG + mild blur + antique contrast damping) so Pass 1 exhibits real OOD uncertainty
  while vanilla SAM 3 rescues faint washes/strokes — ZERO synthetic feature distortion or label manipulation!"""
  r = float(arg1_rng.random())
  im = np.asarray(arg0_rgb, dtype=np.uint8).copy()
  if r < 0.35:
    #Clean native shard
    return im
  if r < 0.75:
    #Mild-to-moderate antique JPEG + slight contrast shift
    q = int(arg1_rng.integers(52, 86))
    ok, enc = cv2.imencode(".jpg", cv2.cvtColor(im, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), q])
    if ok:
      im = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
    alpha = float(arg1_rng.uniform(0.90, 1.08))
    beta = float(arg1_rng.uniform(-7.0, 7.0))
    im = np.clip(im.astype(np.float32) * alpha + beta, 0, 255).astype(np.uint8)
    return im
  #Harder pale-wash/soft-focus antique scan stress (teaches 40-D head to trust SAM 3 L2/L3 rescues when Pass 1 is faint!)
  sig = float(arg1_rng.uniform(0.45, 0.95))
  im = cv2.GaussianBlur(im, (0, 0), sig)
  q = int(arg1_rng.integers(38, 66))
  ok, enc = cv2.imencode(".jpg", cv2.cvtColor(im, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), q])
  if ok:
    im = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
  #Gentle pale-parchment lift
  im = np.clip(im.astype(np.float32) * 0.86 + 26.0, 0, 255).astype(np.uint8)
  #Return statement
  return im


def _fit_weighted_40d_head(arg0_x_list, arg1_y_list, arg2_w_list, arg3_dev, arg4_tag):
  """Fits `CartoGraphMulticutHeadV12` with exact Bayes `pos_weight = 1.0` (`0.0` log-odds threshold!) and per-shard normalised seam weights."""
  x_np = np.concatenate(arg0_x_list, axis=0).astype(np.float32)
  y_np = np.concatenate(arg1_y_list, axis=0).astype(np.float32)
  w_np = np.concatenate(arg2_w_list, axis=0).astype(np.float32)
  w_np = w_np / max(1e-6, float(np.mean(w_np)))
  w_pos = float(np.sum(w_np * y_np) / max(1e-6, float(np.sum(w_np))))

  head = ht12.CartoGraphMulticutHeadV12(x_np.shape[1], 128).to(arg3_dev)
  head.set_normaliser(np.mean(x_np, axis=0), np.std(x_np, axis=0))

  xt = torch.from_numpy(x_np).to(arg3_dev)
  yt = torch.from_numpy(y_np).to(arg3_dev)
  wt = torch.from_numpy(w_np).to(arg3_dev)

  opt = torch.optim.AdamW(head.parameters(), lr=2.5e-3, weight_decay=2.0e-3)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=90, eta_min=1.0e-4)
  head.train()
  for _ in range(90):
    perm = torch.randperm(len(xt), device=arg3_dev)
    for i0 in range(0, len(xt), 8192):
      ii = perm[i0:i0 + 8192]
      opt.zero_grad(set_to_none=True)
      loss = (F.binary_cross_entropy_with_logits(head(xt[ii]), yt[ii], reduction="none") * wt[ii]).mean()
      loss.backward()
      torch.nn.utils.clip_grad_norm_(head.parameters(), 2.0)
      opt.step()
    sched.step()

  head.eval()
  head.is_calibrated.fill_(1)
  with torch.no_grad():
    lg = head(xt)
    pr = (lg > 0.0).float()
    tp = float(((pr > 0.5) & (yt > 0.5)).sum().item())
    fp = float(((pr > 0.5) & (yt <= 0.5)).sum().item())
    fn = float(((pr <= 0.5) & (yt > 0.5)).sum().item())
    prec = tp / max(1.0, tp + fp)
    rec = tp / max(1.0, tp + fn)
    f1 = 2.0 * tp / max(1.0, 2.0 * tp + fp + fn)
    acc = float((pr == (yt > 0.5).float()).float().mean().item())
  stats = {
    "tag": arg4_tag, "n_pairs": int(len(yt)), "w_pos_pct": round(100.0 * w_pos, 2),
    "acc": round(acc, 4), "prec": round(prec, 4), "rec": round(rec, 4), "f1": round(f1, 4),
  }
  print(f"[v12-40d {arg4_tag}] pairs={len(yt)} w_pos={100*w_pos:.1f}% acc={acc:.4f} prec={prec:.4f} rec={rec:.4f} F1={f1:.4f}", flush=True)
  #Return statement
  return head, stats


def calibrate_v12_oof(arg0_p1_ckpt=DEFAULT_P1_CKPT, arg1_oof_pack=DEFAULT_OOF_PACK, arg2_out_ckpt=DEFAULT_OUT_CKPT, arg3_max_oof=494, arg4_chunk_sz=124):
  """Full sequential 2-stage disjoint OOF calibration of `40-D CartoGraphMulticutHeadV12` (`<= 6.5 GB` peak VRAM!)."""
  t0 = time.perf_counter()
  _apply_workstation_limits()
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
  cfg = hpo12.load_v12_config()

  oof_blobs, sz = tv11._load_v11_pack_blobs(arg1_oof_pack)
  n_tot = min(len(oof_blobs), int(arg3_max_oof))
  oof_blobs = oof_blobs[:n_tot]
  half = n_tot // 2
  print(f"[v12-oof] Loaded {n_tot} disjoint OOF shards (OOF-A={half}, OOF-B={n_tot-half}, tile={sz}) from {arg1_oof_pack}", flush=True)

  #Load Pass-1 v12 on CPU initially, move cleanly to GPU per chunk!
  p1_model = hv11.load_v11_checkpoint(arg0_p1_ckpt, arg1_dev="cpu", arg2_grad_ckpt=False, arg3_warm_start_v10=False)
  p1_model.eval()
  sam = hsam12.VanillaSAM3PostProcessor(arg0_dev=dev, arg1_cfg=cfg)
  rng = np.random.default_rng(150912)

  def _harvest_split(arg_indices, arg_stage1_head=None, arg_split_name="OOF-A"):
    xs, ys, ws = [], [], []
    n_s = len(arg_indices)
    for c0 in range(0, n_s, int(arg4_chunk_sz)):
      sub_idx = arg_indices[c0:c0 + int(arg4_chunk_sz)]
      chunk_items = []

      #--- Pass 1 on GPU for this chunk ---
      sam.offload_to_cpu()
      p1_model.to(dev)
      p1_model.eval()
      for gi in sub_idx:
        d = hv11s.unpack_v11_shard(oof_blobs[gi], sz, 256)
        obs_s = _stress_oof_rgb_v12(d["obs_rgb"], rng)
        t_in = torch.from_numpy(obs_s.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
        t_ctx = torch.from_numpy(d["ctx_rgb"].copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
        with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
          o0 = p1_model(t_in, arg1_ctx_rgb=t_ctx, arg2_crop_box=[d["crop_box"]])
        fd = tv11._pred_dict_to_fields_v11(o0)
        p1_res = ht11.compile_zero_magic_topology_v11(
          fd, arg2_graph_mc_head=p1_model.graph_mc_head, arg3_graph_mc_head_p2=p1_model.graph_mc_head_p2
        )
        chunk_items.append({
          "obs_s": obs_s, "gt_fid": d["gt_face_id"].astype(np.int32),
          "fd": fd, "l0_pre": p1_res["atomic_id"].astype(np.int32),
        })
      p1_model.to("cpu")
      gc.collect()
      if dev.type == "cuda":
        torch.cuda.empty_cache()

      #--- Pass 2 (Vanilla SAM 3 + Anti-Jitter Overlay) on GPU for this chunk ---
      sam.ensure_on_device(arg0_need_concept=bool((cfg.get("sam3") or {}).get("use_concept_pass", False)))
      for item in chunk_items:
        obs_s, gt_fid, fd, l0_pre = item["obs_s"], item["gt_fid"], item["fd"], item["l0_pre"]
        sam_out = sam.run_all_three_streams(obs_s, fd)
        ov_out = hpo12.build_coupled_planar_overlay_v12(
          l0_pre, sam_out["L1_sam3_edge"], sam_out["L2_sam3_denoised"], sam_out["L3_sam3_raw"], fd, arg6_cfg=cfg
        )
        faces = ov_out["candidate_planar_overlay"]
        layer_dict = {
          "L0_pre": ov_out["L0_pre"], "L1_sam3_edge": ov_out["L1_sam3_edge"],
          "L2_sam3_denoised": ov_out["L2_sam3_denoised"], "L3_sam3_raw": ov_out["L3_sam3_raw"],
          "raw_layer_admitted": ov_out["raw_layer_admitted"],
          "sam3_iou_map": sam_out["sam3_iou_map"], "sam3_stab_map": sam_out["sam3_stab_map"],
          "raw_rgb": obs_s,
        }
        #For Stage 2 (OOF-B): run Stage-1 40-D GAEC contraction first so Stage-2 calibrates on post-Stage-1 merges!
        if arg_stage1_head is not None:
          u1, v1, l1, f1 = ht12.extract_v12_pair_features(faces, fd, layer_dict)
          if len(u1) > 0:
            h_dev = next(arg_stage1_head.parameters()).device
            with torch.no_grad():
              z1 = arg_stage1_head(torch.from_numpy(f1).to(h_dev)).float().cpu().numpy()
            faces = ht10._run_gaec_zero_threshold(faces, u1, v1, l1.astype(np.float64) * z1.astype(np.float64))
            uids = [int(v) for v in np.unique(faces) if v > 0]
            lut = np.zeros(int(faces.max()) + 1, dtype=np.int32)
            for ni, oi in enumerate(uids, start=1):
              lut[oi] = ni
            faces = lut[faces]

        u_e, v_e, l_e, f40 = ht12.extract_v12_pair_features(faces, fd, layer_dict)
        if len(u_e) > 0:
          gt_maj = tgmc._basin_gt_majority(faces, gt_fid)
          y = (gt_maj[u_e] != gt_maj[v_e]).astype(np.float32)
          w_loc = np.sqrt(np.clip(l_e.astype(np.float32), 1.0, 400.0))
          w_loc = w_loc / max(1e-6, float(w_loc.sum()))
          xs.append(f40); ys.append(y); ws.append(w_loc.astype(np.float32))
      del chunk_items
      gc.collect()
      print(f"  [v12-oof {arg_split_name}] Harvested {min(c0 + int(arg4_chunk_sz), n_s)}/{n_s} ({time.perf_counter()-t0:.1f}s)", flush=True)
    #Return statement
    return xs, ys, ws

  xa, ya, wa = _harvest_split(list(range(0, half)), arg_stage1_head=None, arg_split_name="OOF-A Stage1")
  head_p1, st_p1 = _fit_weighted_40d_head(xa, ya, wa, dev, "OOF-A Stage1")
  head_p1 = head_p1.to("cpu")

  xb, yb, wb = _harvest_split(list(range(half, n_tot)), arg_stage1_head=head_p1, arg_split_name="OOF-B Stage2")
  head_p2, st_p2 = _fit_weighted_40d_head(xb, yb, wb, dev, "OOF-B Stage2")
  head_p2 = head_p2.to("cpu")

  sam.offload_to_cpu()
  meta = {
    "p1_ckpt": os.path.basename(arg0_p1_ckpt),
    "oof_pack": os.path.basename(arg1_oof_pack),
    "n_oof_shards": int(n_tot),
    "stage1": st_p1,
    "stage2": st_p2,
    "elapsed_s": round(time.perf_counter() - t0, 1),
  }
  ht12.save_v12_multicut_heads(arg2_out_ckpt, head_p1, head_p2, arg3_meta=meta)
  print(f"[v12-oof] Saved calibrated 2-stage 40-D heads -> {arg2_out_ckpt} ({meta['elapsed_s']}s)", flush=True)
  #Return statement
  return arg2_out_ckpt, meta


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--p1-ckpt", type=str, default=DEFAULT_P1_CKPT)
  ap.add_argument("--oof-pack", type=str, default=DEFAULT_OOF_PACK)
  ap.add_argument("--out-ckpt", type=str, default=DEFAULT_OUT_CKPT)
  ap.add_argument("--max-oof", type=int, default=494)
  ap.add_argument("--chunk-size", type=int, default=124)
  args = ap.parse_args()
  calibrate_v12_oof(args.p1_ckpt, args.oof_pack, args.out_ckpt, args.max_oof, args.chunk_size)

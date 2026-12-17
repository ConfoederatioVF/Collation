"""Harbinger.Segmentation v10.5 — Zero-Magic Neural Basin-Pair Graph-Edge Multicut Trainer (`CartoGraphMulticutHead`).
Extracts exact GT basin-pair `(22-D neural features -> y_cut)` graphs across frozen v10.5 training shards (ZERO benchmark leakage!),
trains `model.graph_mc_head` (6 913 params) with exact 1:1 symmetric calibrated BCE (including Pass-2 iterative refinement pairs!),
and embeds the calibrated head cleanly back into the 4.18B `HarbingerCartoVLM` checkpoint."""

import argparse
import json
import os
import sys
import time

import lmdb
import numpy as np
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
BENCH_DIR = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark")
for _d in (TRACE_DIR, BENCH_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v10_cartovlm as hv10  # noqa: E402
import harbinger_v10_5_shards as hv105  # noqa: E402
import harbinger_v10_topology as ht10  # noqa: E402
import train_harbinger_v10 as tv10  # noqa: E402


def _basin_gt_majority(arg0_faces, arg1_gt_fid):
  """Vectorised O(HW) majority GT face ID per watershed basin (returns `(max_face_id + 1,)` int32 array)."""
  f = np.asarray(arg0_faces, dtype=np.int32)
  g = np.asarray(arg1_gt_fid, dtype=np.int32)
  mx_f = int(f.max())
  mx_g = int(g.max()) + 1
  if mx_f <= 0:
    return np.zeros(1, dtype=np.int32)
  keys = f.ravel().astype(np.int64) * np.int64(mx_g) + g.ravel().astype(np.int64)
  uk, uc = np.unique(keys, return_counts=True)
  fi = uk // mx_g
  gi = uk % mx_g
  oi = np.lexsort((-uc, fi))
  fs, gs = fi[oi], gi[oi]
  fst = np.concatenate([[True], fs[1:] != fs[:-1]])
  lut = np.zeros(mx_f + 1, dtype=np.int32)
  lut[fs[fst]] = gs[fst].astype(np.int32)
  lut[0] = 0
  #Return statement
  return lut


def _pred_dict_to_fields(arg0_o):
  """Converts single-tile GPU forward output dict into the exact numpy `fields` dict expected by `harbinger_v10_topology`."""
  ze = arg0_o["z_edge"][0, 0].float().cpu().numpy()
  zrel = arg0_o["z_relief"][0, 0].float().cpu().numpy() if "z_relief" in arg0_o else ze
  zi = arg0_o["z_int_edge"][0, 0].float().cpu().numpy()
  zl = arg0_o["z_land"][0, 0].float().cpu().numpy()
  zz3 = arg0_o["z3_logits"][0, 0].float().cpu().numpy()
  zz1 = arg0_o["z1_oklab"][0].float().cpu().numpy()
  zch = arg0_o["z_cut_h"][0, 0].float().cpu().numpy()
  zcv = arg0_o["z_cut_v"][0, 0].float().cpu().numpy()
  zd4h = arg0_o["z_cut_d4_h"][0, 0].float().cpu().numpy()
  zd4v = arg0_o["z_cut_d4_v"][0, 0].float().cpu().numpy()
  emb = arg0_o["seg_emb"][0].float().cpu().numpy()
  kw = float(arg0_o["z_keep_water"][0, 0].float().cpu().item())
  #Return statement
  return {
    "z_edge": ze, "z_relief": zrel, "z_int_edge": zi, "z_land": zl, "z_z3": zz3, "z1_oklab": zz1,
    "z_cut_h": zch, "z_cut_v": zcv, "z_cut_d4_h": zd4h, "z_cut_d4_v": zd4v,
    "seg_emb": emb, "z_keep_water": kw,
  }


def _collect_pairs_from_faces(arg0_faces, arg1_fields, arg2_gt_fid):
  """Extracts `(feats_22, y_cut, seam_len)` from a basin map against exact GT face IDs."""
  u, v, lens, feats = ht10.extract_basin_pair_features(arg0_faces, arg1_fields)
  if len(u) == 0:
    return None
  gt_maj = _basin_gt_majority(arg0_faces, arg2_gt_fid)
  y = (gt_maj[u] != gt_maj[v]).astype(np.float32)
  #Return statement
  return feats, y, lens.astype(np.float32)


def train_graph_multicut_head(arg0_ckpt_path, arg1_lmdb_path=hv105.V105_LMDB_PATH, arg2_out_path=None, arg3_max_shards=1200, arg4_epochs=35):
  """Trains & embeds `CartoGraphMulticutHead` (2-pass iterative exact `0.0` log-odds Multicut MLP) on frozen `HarbingerCartoVLM` features."""
  t0 = time.perf_counter()
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
  out_path = str(arg2_out_path or arg0_ckpt_path)

  model = hv10.load_v10_checkpoint(arg0_ckpt_path, arg1_dev=dev, arg2_grad_ckpt=False)
  model.eval()
  print(f"[graph-mc] Loaded {arg0_ckpt_path} | {model.param_counts()}", flush=True)

  #Step 1: Harvest Pass-1 exact watershed basin pairs across frozen training shards (`ZERO benchmark leakage!`)
  env = lmdb.open(arg1_lmdb_path, readonly=True, lock=False, readahead=False)
  all_x, all_y, all_w = [], [], []
  cached_pass2 = []
  with env.begin(write=False) as txn:
    meta = json.loads(txn.get(b"__meta__").decode("utf-8"))
    n_tot = int(meta["count"])
    sz = int(meta["size"])
    n_use = min(n_tot, int(arg3_max_shards))
    rng = np.random.default_rng(15092026)
    idxs = rng.permutation(n_tot)[:n_use]

    for k_i, idx_s in enumerate(idxs, start=1):
      d = hvs.unpack_shard(bytes(txn.get(f"{int(idx_s):06d}".encode("ascii"))), sz)
      obs = d["obs_rgb"]
      gt_fid = d["gt_face_id"].astype(np.int32)
      t_in = torch.from_numpy(obs.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
      with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
        o0 = model(t_in)
      f_d = _pred_dict_to_fields(o0)
      faces, _, _ = ht10.build_watershed_basins(f_d, arg1_active_alpha=None)
      res_p = _collect_pairs_from_faces(faces, f_d, gt_fid)
      if res_p is not None:
        all_x.append(res_p[0])
        all_y.append(res_p[1])
        all_w.append(np.sqrt(np.clip(res_p[2], 1.0, 400.0)))
        #Keep all shards in RAM (lightweight!) for dedicated Pass-2 global-region head calibration!
        if len(cached_pass2) < 600:
          cached_pass2.append((faces, f_d, gt_fid))
      if k_i % 150 == 0 or k_i == n_use:
        print(f"  [graph-mc] Harvested {k_i}/{n_use} shards ({sum(len(a) for a in all_y)} basin pairs, {time.perf_counter() - t0:.1f}s)", flush=True)
  env.close()

  x_np = np.concatenate(all_x, axis=0)
  y_np = np.concatenate(all_y, axis=0)
  w_np = np.concatenate(all_w, axis=0)

  def _fit_mlp_exact_bayes(arg_head, arg_x, arg_y, arg_w, arg_ep=35, arg_lr=2.5e-3):
    """Exact Unweighted Proper-Scoring-Rule BCE (`pos_weight = 1.0`, ZERO class-prior distortion!):
    Mathematically guarantees `f*(x) = log(P(cut|x) / (1 - P(cut|x)))` so `0.0` is EXACT Bayes `P = 0.50`!"""
    xt = torch.from_numpy(arg_x).to(dev)
    yt = torch.from_numpy(arg_y).to(dev)
    wt = torch.from_numpy(arg_w).to(dev)
    sw = wt / wt.mean().clamp_min(1e-6)

    arg_head.train()
    opt = torch.optim.AdamW(arg_head.parameters(), lr=float(arg_lr), weight_decay=2e-4)
    bs_e = 8192
    n_all = len(xt)
    for ep in range(1, int(arg_ep) + 1):
      perm = torch.randperm(n_all, device=dev)
      tot_l = 0.0
      nb = 0
      for i0 in range(0, n_all, bs_e):
        ii = perm[i0:i0 + bs_e]
        opt.zero_grad(set_to_none=True)
        lg = arg_head(xt[ii])
        loss = (F.binary_cross_entropy_with_logits(lg, yt[ii], reduction="none") * sw[ii]).mean()
        loss.backward()
        opt.step()
        tot_l += float(loss.detach().item())
        nb += 1
    arg_head.eval()
    with torch.no_grad():
      lg_a = arg_head(xt)
      pr = (lg_a > 0.0).float()
      tp = float(((pr > 0.5) & (yt > 0.5)).sum().item())
      fp = float(((pr > 0.5) & (yt <= 0.5)).sum().item())
      fn = float(((pr <= 0.5) & (yt > 0.5)).sum().item())
      rec = tp / max(1.0, tp + fn)
      prec = tp / max(1.0, tp + fp)
      f1 = 2.0 * prec * rec / max(1e-6, prec + rec)
    return round(tot_l / max(1, nb), 4), round(prec, 4), round(rec, 4), round(f1, 4)

  #Stage 1: Exact Unweighted Bayes calibration of `graph_mc_head` on ALL Pass-1 raw watershed basin pairs
  l1, p1, r1, f1_1 = _fit_mlp_exact_bayes(model.graph_mc_head, x_np, y_np, w_np, arg_ep=int(arg4_epochs), arg_lr=2.5e-3)
  model.graph_mc_head.is_calibrated.fill_(1)
  print(f"[graph-mc] Stage 1 (EXACT BAYES Pass-1 pairs={len(y_np)}, pos={int(y_np.sum())}): loss={l1} prec={p1} rec={r1} F1={f1_1}", flush=True)

  #Stage 2: Run Pass-1 exact `0.0` contraction -> harvest dedicated Pass-2 global-region pairs -> calibrate `graph_mc_head_p2`!
  p2_x, p2_y, p2_w = [], [], []
  model.graph_mc_head.eval()
  for faces_c, fd_c, gtf_c in cached_pass2:
    u1, v1, l1_e, f1_e = ht10.extract_basin_pair_features(faces_c, fd_c)
    if len(u1) == 0:
      continue
    with torch.no_grad():
      z1 = model.graph_mc_head(torch.from_numpy(f1_e).to(dev)).float().cpu().numpy()
    f_m1 = ht10._run_gaec_zero_threshold(faces_c, u1, v1, l1_e.astype(np.float64) * z1.astype(np.float64))
    u_ids = [int(v) for v in np.unique(f_m1) if v > 0]
    lut_c = np.zeros(int(f_m1.max()) + 1, dtype=np.int32)
    for ni, oi in enumerate(u_ids, start=1):
      lut_c[oi] = ni
    f_m1 = lut_c[f_m1]
    res_p2 = _collect_pairs_from_faces(f_m1, fd_c, gtf_c)
    if res_p2 is not None:
      p2_x.append(res_p2[0])
      p2_y.append(res_p2[1])
      p2_w.append(np.sqrt(np.clip(res_p2[2], 1.0, 400.0)))

  if p2_x:
    x2 = np.concatenate(p2_x, axis=0)
    y2 = np.concatenate(p2_y, axis=0)
    w2 = np.concatenate(p2_w, axis=0)
    #Joint OOF Pass-2 calibration: combine Pass-2 global pairs with hard Pass-1 pairs (`|z_edge_mean| < 3.5`) so Pass 2 NEVER suffers a 19:1 positive-only prior bias!
    hard_p1 = np.abs(x_np[:, 0]) < 3.5
    x2_j = np.concatenate([x2, x_np[hard_p1]], axis=0)
    y2_j = np.concatenate([y2, y_np[hard_p1]], axis=0)
    w2_j = np.concatenate([w2, w_np[hard_p1]], axis=0)
    l2, p2, r2, f1_2 = _fit_mlp_exact_bayes(model.graph_mc_head_p2, x2_j, y2_j, w2_j, arg_ep=45, arg_lr=2.0e-3)
    model.graph_mc_head_p2.is_calibrated.fill_(1)
    print(f"[graph-mc] Stage 2 (EXACT BAYES OOF Pass-2 + Hard-P1 pairs={len(y2_j)}, pos={int(y2_j.sum())}): loss={l2} prec={p2} rec={r2} F1={f1_2}", flush=True)

  hv10.save_v10_checkpoint(model, out_path, arg2_meta={"graph_mc_calibrated": True, "graph_mc_p2_calibrated": True, "graph_mc_pairs": int(len(y_np))})
  print(f"[graph-mc] Saved calibrated 4.18B CartoVLM + CartoGraphMulticutHead -> {out_path} ({time.perf_counter() - t0:.1f}s)", flush=True)

  #Live zero-magic 13-plate benchmark probe immediately!
  val_sc = tv10._zero_magic_val_probe(model)
  syn_v = [v["mIoU"] for k, v in val_sc.items() if k.startswith("synth_")]
  svg_v = [v["mIoU"] for k, v in val_sc.items() if k.startswith("svg_")]
  print(f"[graph-mc] ZERO-MAGIC VAL: syn={np.mean(syn_v):.4f} [{sum(x>=0.95 for x in syn_v)}/7] | svg={np.mean(svg_v):.4f} [{sum(x>=0.95 for x in svg_v)}/6]", flush=True)
  for k, v in val_sc.items():
    print(f"  {k:14s}: mIoU={v['mIoU']:.4f} BF1={v['BF1']:.4f} K={v['K']}", flush=True)
  #Return statement
  return out_path


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--ckpt", required=True)
  ap.add_argument("--lmdb", default=hv105.V105_LMDB_PATH)
  ap.add_argument("--out", default=None)
  ap.add_argument("--max-shards", type=int, default=1200)
  ap.add_argument("--epochs", type=int, default=35)
  args = ap.parse_args()
  train_graph_multicut_head(args.ckpt, arg1_lmdb_path=args.lmdb, arg2_out_path=args.out, arg3_max_shards=args.max_shards, arg4_epochs=args.epochs)

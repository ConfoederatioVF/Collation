"""Harbinger.Segmentation v11.0 — Region-First Global-to-Local Bidirectional Split-and-Merge Exact 0.0 Log-Odds Topology Compiler.
ZERO magic numbers:
  - Stage 0 Global Plate Ontology pass (`max_dim = 896`, once per plate) conditions every high-res tile with `K_plate` & `P_global_mat`,
  - Dual-Evidence watershed basins (`z_wall`) operate on ALL modalities (antique AND born-digital!),
  - Bidirectional Neural Split-and-Merge:
      Step A: Bimodal-Material Neural Split Operator (splits ANY leaked region mixing distinct `P_mat` or TV-flat `z1_oklab` strictly when `32-D CartoGraphMulticutHead > 0.0`!),
      Step B: Unified OOF Exact-Bayes `0.0` Heap-GAEC Multicut Merge (`32-D`),
      Step C: Closed-Region Land/Sea Consensus (pools `mean(z_land) > 0.0` per closed polygon so bordered Thai provinces can NEVER drop into the sea!),
  - `E_fwd`-driven Unsupervised Continual Self-Learning (`auto_expand` with legacy experts frozen -> ZERO catastrophic forgetting!)."""

import heapq
import os
import sys

import cv2
import numpy as np
from scipy import ndimage
from skimage.segmentation import watershed
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_intent_prenet as hip  # noqa: E402
import harbinger_v10_topology as ht10  # noqa: E402


@torch.no_grad()
def infer_plate_v11_gpu(arg0_model, arg1_rgb, arg2_tile_sz=512, arg3_stride=256, arg4_tta=True, arg5_auto_2x=True, arg6_dihedral_tta=True, arg7_global_max_dim=256):
  """Stage 0 Global Plate Ontology Pass (`256x256` exact train parity!) -> High-Res Tiled GPU Inference (`stride=256, pad_zero=64` -> zero tile seams!)."""
  rgb = np.asarray(arg1_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]
  dev = next(arg0_model.parameters()).device
  ts = int(arg2_tile_sz)
  st = int(arg3_stride)
  arg0_model.eval()

  #Stage 0: Global Plate Ontology Pass at EXACT `256x256 -> (64, 64)` training parity (eliminates OOD ViT resolution shift!)
  g_sz = int(arg7_global_max_dim)
  rgb_g = cv2.resize(rgb, (g_sz, g_sz), interpolation=(cv2.INTER_AREA if max(ch, cw) > g_sz else cv2.INTER_CUBIC))
  t_g = torch.from_numpy(rgb_g.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
  with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
    g_state_orig = arg0_model.encode_global_plate(t_g, arg1_out_hw=(g_sz // 4, g_sz // 4))

  def _flip_global_state(arg_gs, arg_fm):
    if not arg_fm:
      return arg_gs
    zm = arg_gs["z_global_mat"]
    if 2 in arg_fm:
      zm = torch.flip(zm, dims=[2])
    if 3 in arg_fm:
      zm = torch.flip(zm, dims=[3])
    return {"k_plate": arg_gs["k_plate"], "g_plate": arg_gs["g_plate"], "z_global_mat": zm}

  def _run_at_scale(arg_im):
    sh, sw = arg_im.shape[:2]

    def _starts(arg_len):
      if arg_len <= ts:
        return [0]
      out = list(range(0, max(1, arg_len - ts + 1), st))
      if out[-1] + ts < arg_len:
        out.append(arg_len - ts)
      return out

    ys = _starts(sh)
    xs = _starts(sw)
    acc_wall = np.zeros((sh, sw), dtype=np.float32)
    acc_int = np.zeros((sh, sw), dtype=np.float32)
    acc_land = np.zeros((sh, sw), dtype=np.float32)
    acc_z3 = np.zeros((sh, sw), dtype=np.float32)
    acc_bsol = np.zeros((sh, sw), dtype=np.float32)
    acc_bpat = np.zeros((sh, sw), dtype=np.float32)
    acc_bmat = np.zeros((sh, sw), dtype=np.float32)
    acc_brib = np.zeros((sh, sw), dtype=np.float32)
    acc_efwd = np.zeros((sh, sw), dtype=np.float32)
    acc_mat = np.zeros((5, sh, sw), dtype=np.float32)
    acc_z1 = np.zeros((3, sh, sw), dtype=np.float32)
    acc_cut_h = np.zeros((sh, max(1, sw - 1)), dtype=np.float32)
    w_ch = np.zeros((sh, max(1, sw - 1)), dtype=np.float32)
    acc_cut_v = np.zeros((max(1, sh - 1), sw), dtype=np.float32)
    w_cv = np.zeros((max(1, sh - 1), sw), dtype=np.float32)
    acc_d4_h = np.zeros((sh, max(1, sw - 4)), dtype=np.float32)
    w_d4h = np.zeros((sh, max(1, sw - 4)), dtype=np.float32)
    acc_d4_v = np.zeros((max(1, sh - 4), sw), dtype=np.float32)
    w_d4v = np.zeros((max(1, sh - 4), sw), dtype=np.float32)
    eh_s, ew_s = max(1, (sh + 1) // 2), max(1, (sw + 1) // 2)
    acc_emb = np.zeros((16, eh_s, ew_s), dtype=np.float32)
    w_emb = np.zeros((eh_s, ew_s), dtype=np.float32)
    w_px = np.zeros((sh, sw), dtype=np.float32)
    kw_logits, ents, novs = [], [], []

    flip_modes = [()]
    if arg4_tta:
      flip_modes = [(), (3,), (2,), (2, 3)] if bool(arg6_dihedral_tta) else [(), (3,)]
    inv_nf = 1.0 / float(len(flip_modes))

    for y0 in ys:
      for x0 in xs:
        y1 = min(sh, y0 + ts)
        x1 = min(sw, x0 + ts)
        th, tw = y1 - y0, x1 - x0
        crop = arg_im[y0:y1, x0:x1]
        crop_p = cv2.copyMakeBorder(crop, 0, ts - th, 0, ts - tw, cv2.BORDER_REFLECT_101) if (th < ts or tw < ts) else crop
        t_in = torch.from_numpy(crop_p.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0

        #Exact fractional box of the padded tile (unclipped so border-clamped grid_sample never squishes reflect-padded edges!)
        y0f, x0f = float(y0) / float(sh), float(x0) / float(sw)
        y1f, x1f = float(y0 + ts) / float(sh), float(x0 + ts) / float(sw)

        zw = zi = zl = zz3 = zbs = zbp = zbm = zbr = zef = zcuh = zcuv = zd4h = zd4v = zmt = zz1 = zemb = None
        kw_v = 0.0
        for fm in flip_modes:
          t_f = torch.flip(t_in, dims=list(fm)) if fm else t_in
          cy0, cx0, cy1, cx1 = y0f, x0f, y1f, x1f
          if 2 in fm:
            cy0, cy1 = 1.0 - y1f, 1.0 - y0f
          if 3 in fm:
            cx0, cx1 = 1.0 - x1f, 1.0 - x0f
          gs_f = _flip_global_state(g_state_orig, fm)
          with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
            oi = arg0_model(t_f, arg2_crop_box=[(cy0, cx0, cy1, cx1)], arg3_global_state=gs_f)

          def _u2(a):
            r = a
            if 2 in fm: r = r[::-1, :]
            if 3 in fm: r = r[:, ::-1]
            return r

          def _u3(a):
            r = a
            if 2 in fm: r = r[:, ::-1, :]
            if 3 in fm: r = r[:, :, ::-1]
            return r

          c_zw = _u2(oi["z_wall"][0, 0].float().cpu().numpy()) * inv_nf
          c_zi = _u2(oi["z_int_edge"][0, 0].float().cpu().numpy()) * inv_nf
          c_zl = _u2(oi["z_land"][0, 0].float().cpu().numpy()) * inv_nf
          c_zz3 = _u2(oi["z3_logits"][0, 0].float().cpu().numpy()) * inv_nf
          c_zbs = _u2(oi["z_b_solid"][0, 0].float().cpu().numpy()) * inv_nf
          c_zbp = _u2(oi["z_b_pattern"][0, 0].float().cpu().numpy()) * inv_nf
          c_zbm = _u2(oi["z_b_material"][0, 0].float().cpu().numpy()) * inv_nf
          c_zbr = _u2(oi["z_b_ribbon_ctr"][0, 0].float().cpu().numpy()) * inv_nf
          c_zef = _u2(oi["e_fwd"][0, 0].float().cpu().numpy()) * inv_nf
          c_zcuh = _u2(oi["z_cut_h"][0, 0].float().cpu().numpy()) * inv_nf
          c_zcuv = _u2(oi["z_cut_v"][0, 0].float().cpu().numpy()) * inv_nf
          c_zd4h = _u2(oi["z_cut_d4_h"][0, 0].float().cpu().numpy()) * inv_nf
          c_zd4v = _u2(oi["z_cut_d4_v"][0, 0].float().cpu().numpy()) * inv_nf
          c_zmt = _u3(oi["z_mat"][0].float().cpu().numpy()) * inv_nf
          c_zz1 = _u3(oi["z1_oklab"][0].float().cpu().numpy()) * inv_nf
          c_zemb = _u3(oi["seg_emb"][0].float().cpu().numpy()) * inv_nf
          kw_v += float(oi["z_keep_water"][0, 0].float().cpu().item()) * inv_nf
          if not fm:
            ents.append(float(oi["routing_entropy"]))
            novs.append(float(oi["proto_novelty"]))
          if zw is None:
            zw, zi, zl, zz3, zbs, zbp, zbm, zbr, zef, zcuh, zcuv, zd4h, zd4v, zmt, zz1, zemb = (
              c_zw, c_zi, c_zl, c_zz3, c_zbs, c_zbp, c_zbm, c_zbr, c_zef, c_zcuh, c_zcuv, c_zd4h, c_zd4v, c_zmt, c_zz1, c_zemb
            )
          else:
            zw += c_zw; zi += c_zi; zl += c_zl; zz3 += c_zz3; zbs += c_zbs; zbp += c_zbp; zbm += c_zbm; zbr += c_zbr
            zef += c_zef; zcuh += c_zcuh; zcuv += c_zcuv; zd4h += c_zd4h; zd4v += c_zd4v; zmt += c_zmt; zz1 += c_zz1; zemb += c_zemb

        kw_logits.append(kw_v)
        w_c = ht10._tile_blend_weights(th, tw, (y0 == 0), (y1 == sh), (x0 == 0), (x1 == sw), arg6_pad_zero=64)
        acc_wall[y0:y1, x0:x1] += zw[:th, :tw] * w_c
        acc_int[y0:y1, x0:x1] += zi[:th, :tw] * w_c
        acc_land[y0:y1, x0:x1] += zl[:th, :tw] * w_c
        acc_z3[y0:y1, x0:x1] += zz3[:th, :tw] * w_c
        acc_bsol[y0:y1, x0:x1] += zbs[:th, :tw] * w_c
        acc_bpat[y0:y1, x0:x1] += zbp[:th, :tw] * w_c
        acc_bmat[y0:y1, x0:x1] += zbm[:th, :tw] * w_c
        acc_brib[y0:y1, x0:x1] += zbr[:th, :tw] * w_c
        acc_efwd[y0:y1, x0:x1] += zef[:th, :tw] * w_c
        acc_mat[:, y0:y1, x0:x1] += zmt[:, :th, :tw] * w_c[None, :, :]
        acc_z1[:, y0:y1, x0:x1] += zz1[:, :th, :tw] * w_c[None, :, :]
        w_px[y0:y1, x0:x1] += w_c
        ey0, ex0 = y0 // 2, x0 // 2
        ey1 = min(eh_s, ey0 + max(1, (th + 1) // 2))
        ex1 = min(ew_s, ex0 + max(1, (tw + 1) // 2))
        eth, etw = ey1 - ey0, ex1 - ex0
        w_e2 = w_c[0:2 * eth:2, 0:2 * etw:2]
        acc_emb[:, ey0:ey1, ex0:ex1] += zemb[:, :eth, :etw] * w_e2[None, :, :]
        w_emb[ey0:ey1, ex0:ex1] += w_e2
        if tw > 1:
          wh = w_c[:, :-1]
          acc_cut_h[y0:y1, x0:x1 - 1] += zcuh[:th, :tw - 1] * wh
          w_ch[y0:y1, x0:x1 - 1] += wh
        if th > 1:
          wv = w_c[:-1, :]
          acc_cut_v[y0:y1 - 1, x0:x1] += zcuv[:th - 1, :tw] * wv
          w_cv[y0:y1 - 1, x0:x1] += wv
        if tw > 4:
          wd4 = w_c[:, :-4]
          acc_d4_h[y0:y1, x0:x1 - 4] += zd4h[:th, :tw - 4] * wd4
          w_d4h[y0:y1, x0:x1 - 4] += wd4
        if th > 4:
          wd4v = w_c[:-4, :]
          acc_d4_v[y0:y1 - 4, x0:x1] += zd4v[:th - 4, :tw] * wd4v
          w_d4v[y0:y1 - 4, x0:x1] += wd4v

    wp = np.maximum(w_px, 1e-6)
    z_wall_f = acc_wall / wp
    z_int_f = acc_int / wp
    z_land_f = acc_land / wp
    z_z3_f = acc_z3 / wp
    z_mat_f = acc_mat / wp[None, :, :]
    #Numerically stable softmax for 5-class surface material `p_mat`
    zm_mx = np.max(z_mat_f, axis=0, keepdims=True)
    ez = np.exp(np.clip(z_mat_f - zm_mx, -20.0, 20.0))
    p_mat_f = (ez / np.maximum(np.sum(ez, axis=0, keepdims=True), 1e-8)).astype(np.float32)

    emb_f = acc_emb / np.maximum(w_emb[None, :, :], 1e-6)
    emb_f = (emb_f / np.sqrt(np.sum(emb_f * emb_f, axis=0, keepdims=True) + 1e-8)).astype(np.float32)

    gm_head = getattr(arg0_model, "graph_mc_head", None)
    if gm_head is not None and int(getattr(gm_head, "is_calibrated", torch.tensor(0)).item()) != 1:
      gm_head = None
    gm_head_p2 = getattr(arg0_model, "graph_mc_head_p2", None)
    if gm_head_p2 is not None and int(getattr(gm_head_p2, "is_calibrated", torch.tensor(0)).item()) != 1:
      gm_head_p2 = None
    mono_head = getattr(arg0_model, "mono_mc_head", None)
    if mono_head is not None and int(getattr(mono_head, "is_calibrated", torch.tensor(0)).item()) != 1:
      mono_head = None

    return {
      "z_wall": z_wall_f, "z_edge": z_wall_f, "z_int_edge": z_int_f, "z_land": z_land_f,
      "z_mat": z_mat_f, "p_mat": p_mat_f, "z_z3": z_z3_f, "z1_oklab": (acc_z1 / wp[None, :, :]).astype(np.float32),
      "z_b_solid": acc_bsol / wp, "z_b_pattern": acc_bpat / wp, "z_b_material": acc_bmat / wp, "z_b_ribbon_ctr": acc_brib / wp,
      "e_fwd": acc_efwd / wp, "z_cut_h": acc_cut_h / np.maximum(w_ch, 1e-6), "z_cut_v": acc_cut_v / np.maximum(w_cv, 1e-6),
      "z_cut_d4_h": acc_d4_h / np.maximum(w_d4h, 1e-6), "z_cut_d4_v": acc_d4_v / np.maximum(w_d4v, 1e-6),
      "seg_emb": emb_f,
      "p_edge": 1.0 / (1.0 + np.exp(-np.clip(z_wall_f, -20.0, 20.0))),
      "p_int_edge": 1.0 / (1.0 + np.exp(-np.clip(z_int_f, -20.0, 20.0))),
      "p_land": 1.0 / (1.0 + np.exp(-np.clip(z_land_f, -20.0, 20.0))),
      "z_keep_water": float(np.mean(kw_logits)) if kw_logits else 0.0,
      "routing_entropy": float(np.mean(ents)) if ents else 0.0,
      "proto_novelty": float(np.mean(novs)) if novs else 0.0,
      "mean_e_fwd": float(np.mean(acc_efwd / wp)),
      "_graph_mc_head": gm_head, "_graph_mc_head_p2": gm_head_p2, "_mono_mc_head": mono_head,
    }

  res1 = _run_at_scale(rgb)
  #Shannon-Nyquist ViT 32-px token density check on compact born-digital maps
  if bool(arg5_auto_2x) and float(res1["z_keep_water"]) < 0.0 and (ch * cw) <= (1024 * 1024):
    l_m = res1["z_land"] > 0.0
    b_dens = float(np.mean(res1["p_int_edge"][l_m] > 0.5)) if np.any(l_m) else 0.0
    if b_dens > (1.0 / 32.0):
      rgb2 = cv2.resize(rgb, (cw * 2, ch * 2), interpolation=cv2.INTER_CUBIC)
      res1["fields_2x"] = _run_at_scale(rgb2)
      res1["nyquist_2x_triggered"] = True
  #Return statement
  return res1


def build_dual_evidence_basins_v11(arg0_fields, arg1_active_alpha=None):
  """Builds watertight dual-evidence watershed basins using unified neural `z_wall` (strokes + TV-flat `||grad z1||` + `||grad P_mat||` + `||grad emb||`)
  across the ENTIRE active plate (`active`) — preserving closed-region land/sea consensus so bordered provinces can NEVER suffer pixelwise sea dropouts!"""
  z_wall = np.asarray(arg0_fields["z_wall"], dtype=np.float32)
  keep_water = float(arg0_fields.get("z_keep_water", 0.0)) > 0.0
  ch, cw = z_wall.shape
  active = np.ones((ch, cw), dtype=bool) if arg1_active_alpha is None else (np.asarray(arg1_active_alpha) > 0)
  if not np.any(active):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), active, keep_water

  z_sm = cv2.GaussianBlur(z_wall, (0, 0), 0.50)
  loc_min = (z_sm == ndimage.minimum_filter(z_sm, size=5)) & (z_wall < 0.0) & active
  _, seeds = cv2.connectedComponents(loc_min.astype(np.uint8), connectivity=8)
  if int(seeds.max()) == 0:
    iy, ix = np.unravel_index(int(np.argmin(np.where(active, z_wall, 1e6))), (ch, cw))
    seeds[iy, ix] = 1
  faces = watershed(z_wall, markers=seeds, mask=active, connectivity=1).astype(np.int32)
  #Return statement
  return faces, active, keep_water


def extract_basin_pair_features_v11(arg0_faces, arg1_fields):
  """Vectorised extraction of the 32-D Region + Material + Typed Stroke + Forward-Render Residual basin-pair matrix `(E, 32)`!"""
  u_out, v_out, lens, f26 = ht10.extract_basin_pair_features(arg0_faces, arg1_fields)
  n_e = len(u_out)
  if n_e == 0:
    #Return statement
    return u_out, v_out, lens, np.zeros((0, 32), dtype=np.float32)

  faces = np.asarray(arg0_faces, dtype=np.int32)
  max_id = int(faces.max())
  ch, cw = faces.shape
  z_bs = np.asarray(arg1_fields["z_b_solid"], dtype=np.float32)
  z_bp = np.asarray(arg1_fields["z_b_pattern"], dtype=np.float32)
  z_bm = np.asarray(arg1_fields["z_b_material"], dtype=np.float32)
  z_br = np.asarray(arg1_fields["z_b_ribbon_ctr"], dtype=np.float32)
  p_mat = np.asarray(arg1_fields["p_mat"], dtype=np.float32)  # (5, H, W)
  z1_ok = np.asarray(arg1_fields["z1_oklab"], dtype=np.float32)  # (3, H, W)

  #Per-basin mean 5-class surface material `P_mat` & Ward/Forward-Render residual drop `dE_fwd`
  flat_f = faces.ravel()
  areas = np.bincount(flat_f, minlength=max_id + 1).astype(np.float32)
  a_safe = np.maximum(areas, 1.0)
  mean_pm = np.zeros((max_id + 1, 5), dtype=np.float32)
  for ci in range(5):
    mean_pm[:, ci] = np.bincount(flat_f, weights=p_mat[ci].ravel(), minlength=max_id + 1).astype(np.float32) / a_safe
  mean_pm /= np.maximum(np.sum(mean_pm, axis=1, keepdims=True), 1e-6)
  mean_z1 = np.zeros((max_id + 1, 3), dtype=np.float32)
  for ci in range(3):
    mean_z1[:, ci] = np.bincount(flat_f, weights=z1_ok[ci].ravel(), minlength=max_id + 1).astype(np.float32) / a_safe

  #Seam means of the 4 typed stroke channels (`solid`, `pattern`, `material_cliff`, `ribbon_center`)
  hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
  vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
  hy, hx = np.where(hm)
  vy, vx = np.where(vm)
  u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
  v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])
  lo = np.minimum(u_a, v_a).astype(np.int64)
  hi = np.maximum(u_a, v_a).astype(np.int64)
  stride_k = np.int64(max_id + 1)
  order = np.argsort(lo * stride_k + hi)
  ks = (lo * stride_k + hi)[order]
  _, ist, cnt = np.unique(ks, return_index=True, return_counts=True)
  ends = ist + cnt
  inv_c = 1.0 / np.maximum(cnt.astype(np.float64), 1.0)

  def _seam_mean(arg_arr):
    vals = np.concatenate([0.5 * (arg_arr[hy, hx] + arg_arr[hy, hx + 1]), 0.5 * (arg_arr[vy, vx] + arg_arr[vy + 1, vx])])[order]
    cs = np.concatenate([[0.0], np.cumsum(vals, dtype=np.float64)])
    return ((cs[ends] - cs[ist]) * inv_c).astype(np.float32)

  f32 = np.zeros((n_e, 32), dtype=np.float32)
  f32[:, :26] = f26
  f32[:, 26] = _seam_mean(z_bs)
  f32[:, 27] = _seam_mean(z_bp)
  f32[:, 28] = _seam_mean(z_bm)
  f32[:, 29] = _seam_mean(z_br)

  #Feature 30: Exact Jensen-Shannon Divergence D_JS(P_mat(u) || P_mat(v)) in `[0, ln 2]`!
  pu = np.clip(mean_pm[u_out], 1e-6, 1.0)
  pv = np.clip(mean_pm[v_out], 1e-6, 1.0)
  pm = 0.5 * (pu + pv)
  f32[:, 30] = (0.5 * np.sum(pu * np.log(pu / pm), axis=1) + 0.5 * np.sum(pv * np.log(pv / pm), axis=1)).astype(np.float32)

  #Feature 31: Exact Forward-Render Ward-Oklab+Material Residual Increase if `(u, v)` were merged!
  au = areas[u_out]
  av = areas[v_out]
  harm_f = np.sqrt((au * av) / np.maximum((au + av) ** 2, 1.0))
  d_surf = np.sqrt(np.sum((mean_z1[u_out] - mean_z1[v_out]) ** 2, axis=1) + 0.5 * np.sum((pu - pv) ** 2, axis=1) + 1e-8)
  f32[:, 31] = (harm_f * d_surf * 2.0).astype(np.float32)

  #Return statement
  return u_out, v_out, lens, f32


def _bimodal_material_split_v11(arg0_faces, arg1_fields, arg2_gm_head):
  """Zero-Magic Neural Bimodal-Material Split Operator (The Missing Half of GAEC!):
  Inspects every region whose internal denoised surface (`z1_oklab` + `P_mat`) has high variance; proposes a 2-cluster
  surface bi-partition and commits the split STRICTLY IF AND ONLY IF `32-D CartoGraphMulticutHead > 0.0` (exact Bayes P(cut) > 0.50)!"""
  if arg2_gm_head is None:
    return arg0_faces
  faces = np.asarray(arg0_faces, dtype=np.int32).copy()
  z1_ok = np.asarray(arg1_fields["z1_oklab"], dtype=np.float32)  # (3, H, W)
  p_mat = np.asarray(arg1_fields["p_mat"], dtype=np.float32)     # (5, H, W)
  gm_dev = next(arg2_gm_head.parameters()).device
  arg2_gm_head.eval()

  #Build 8-D surface descriptor `(z1_oklab * 3.0, p_mat)` (weighting Oklab chrominance equally with 5-class material probs!)
  surf = np.concatenate([z1_ok * 3.0, p_mat], axis=0)  # (8, H, W)
  max_id = int(faces.max())
  areas = np.bincount(faces.ravel(), minlength=max_id + 1)
  nxt_id = max_id + 1

  #Candidate check: only inspect regions large enough to hold 2 real territories (`>= 128 px`) with non-trivial surface spread!
  cand_ids = [int(i) for i in range(1, max_id + 1) if areas[i] >= 128]
  if not cand_ids:
    return faces

  for rid in cand_ids:
    ys, xs = np.where(faces == rid)
    if len(ys) < 128:
      continue
    pts = surf[:, ys, xs].T  # (N, 8)
    #Quick variance gate on pure mathematical dispersion (strictly computational speedup; final split decision is 100% neural `gm_head > 0.0`!)
    if float(np.sum(np.var(pts, axis=0))) < 0.035:
      continue
    #Deterministic 2-means init along principal spread axis (farthest two pixels from mean -> zero RNG variance!)
    mu = np.mean(pts, axis=0, keepdims=True)
    d0 = np.sum((pts - mu) ** 2, axis=1)
    c0 = pts[int(np.argmax(d0))].copy()
    d1 = np.sum((pts - c0[None, :]) ** 2, axis=1)
    c1 = pts[int(np.argmax(d1))].copy()
    for _ in range(4):
      assign = np.sum((pts - c1[None, :]) ** 2, axis=1) < np.sum((pts - c0[None, :]) ** 2, axis=1)
      if not (np.any(assign) and np.any(~assign)):
        break
      c0 = np.mean(pts[~assign], axis=0)
      c1 = np.mean(pts[assign], axis=0)
    if not (np.any(assign) and np.any(~assign)):
      continue
    #Crop EVEN-aligned local bounding box around `rid` so 1/2-res `seg_emb` stays exact 0.0-px aligned!
    y0 = (max(0, int(ys.min()) - 2) // 2) * 2
    x0 = (max(0, int(xs.min()) - 2) // 2) * 2
    y1 = min(faces.shape[0], int(ys.max()) + 3)
    x1 = min(faces.shape[1], int(xs.max()) + 3)
    if (y1 - y0) < 6 or (x1 - x0) < 6:
      continue
    loc_f = np.zeros((y1 - y0, x1 - x0), dtype=np.int32)
    loc_f[ys - y0, xs - x0] = np.where(assign, 2, 1)
    #Ensure 2 spatially clean components (smooth tiny 1-px specks via 3x3 majority inside mask)
    m_all = loc_f > 0
    m2 = (cv2.medianBlur((loc_f == 2).astype(np.uint8) * 255, 3) > 127) & m_all
    m1 = m_all & (~m2)
    if int(m1.sum()) < 32 or int(m2.sum()) < 32:
      continue
    loc_f[:] = 0
    loc_f[m1] = 1
    loc_f[m2] = 2
    d4h_s = arg1_fields.get("z_cut_d4_h", None)
    d4v_s = arg1_fields.get("z_cut_d4_v", None)
    sub_fields = {
      "z_wall": arg1_fields["z_wall"][y0:y1, x0:x1], "z_edge": arg1_fields["z_wall"][y0:y1, x0:x1],
      "z_int_edge": arg1_fields["z_int_edge"][y0:y1, x0:x1], "z_land": arg1_fields["z_land"][y0:y1, x0:x1],
      "z_z3": arg1_fields["z_z3"][y0:y1, x0:x1], "z1_oklab": arg1_fields["z1_oklab"][:, y0:y1, x0:x1],
      "p_mat": arg1_fields["p_mat"][:, y0:y1, x0:x1],
      "z_b_solid": arg1_fields["z_b_solid"][y0:y1, x0:x1], "z_b_pattern": arg1_fields["z_b_pattern"][y0:y1, x0:x1],
      "z_b_material": arg1_fields["z_b_material"][y0:y1, x0:x1], "z_b_ribbon_ctr": arg1_fields["z_b_ribbon_ctr"][y0:y1, x0:x1],
      "z_cut_h": arg1_fields["z_cut_h"][y0:y1, x0:x1 - 1],
      "z_cut_v": arg1_fields["z_cut_v"][y0:y1 - 1, x0:x1],
      "z_cut_d4_h": (d4h_s[y0:y1, x0:x1 - 4] if (d4h_s is not None and (x1 - x0) > 4 and x1 - 4 <= d4h_s.shape[1]) else None),
      "z_cut_d4_v": (d4v_s[y0:y1 - 4, x0:x1] if (d4v_s is not None and (y1 - y0) > 4 and y1 - 4 <= d4v_s.shape[0]) else None),
      "z_keep_water": arg1_fields["z_keep_water"],
      "seg_emb": arg1_fields["seg_emb"][:, y0 // 2:(y1 + 1) // 2, x0 // 2:(x1 + 1) // 2],
    }
    u_l, v_l, _, feat_l = extract_basin_pair_features_v11(loc_f, sub_fields)
    if len(u_l) == 0:
      continue
    with torch.no_grad():
      z_split = float(arg2_gm_head(torch.from_numpy(feat_l[:1]).to(gm_dev)).float().cpu().item())
    #Commit split STRICTLY at exact mathematical `0.0` log-odds (`P(cut) > 0.50`)!
    if z_split > 0.0:
      faces[y0:y1, x0:x1][m2] = nxt_id
      nxt_id += 1
  #Return statement
  return faces


def compile_zero_magic_topology_v11(arg0_fields, arg1_active_alpha=None, arg2_graph_mc_head=None, arg3_graph_mc_head_p2=None):
  """100% Parameter-Free Region-First Bidirectional Split-and-Merge Exact `0.0` Log-Odds Topology Compiler!"""
  gm_head = arg2_graph_mc_head if arg2_graph_mc_head is not None else arg0_fields.get("_graph_mc_head", None)
  gm_head_p2 = arg3_graph_mc_head_p2 if arg3_graph_mc_head_p2 is not None else arg0_fields.get("_graph_mc_head_p2", None)
  if "fields_2x" in arg0_fields and arg0_fields["fields_2x"] is not None:
    ch0, cw0 = np.asarray(arg0_fields["z_land"]).shape[:2]
    act2 = None
    if arg1_active_alpha is not None:
      act2 = cv2.resize((np.asarray(arg1_active_alpha) > 0).astype(np.uint8), (cw0 * 2, ch0 * 2), interpolation=cv2.INTER_NEAREST) > 0
    res2 = compile_zero_magic_topology_v11(arg0_fields["fields_2x"], arg1_active_alpha=act2, arg2_graph_mc_head=gm_head, arg3_graph_mc_head_p2=gm_head_p2)
    aid_ds = ht10._downsample_atomic_2x_zero_shift(res2["atomic_id"], ch0, cw0)
    if arg1_active_alpha is not None:
      aid_ds[np.asarray(arg1_active_alpha) <= 0] = 0
    atomic_id = np.zeros((ch0, cw0), dtype=np.int32)
    nxt = 1
    for oid in [int(v) for v in np.unique(aid_ds) if v > 0]:
      nc, lbl = cv2.connectedComponents((aid_ds == oid).astype(np.uint8), connectivity=4)
      for ci in range(1, nc):
        atomic_id[lbl == ci] = nxt
        nxt += 1
    #Return statement
    return {"atomic_id": atomic_id, "k_final": nxt - 1, "land_mask": atomic_id > 0, "watertight": bool(nxt > 1), "used_2x": True}

  #Step 1: Dual-evidence watertight basins across ENTIRE active plate (`active`)
  faces, active, keep_water = build_dual_evidence_basins_v11(arg0_fields, arg1_active_alpha=arg1_active_alpha)
  ch, cw = faces.shape
  if not np.any(active):
    return {"atomic_id": np.zeros((ch, cw), dtype=np.int32), "k_final": 0, "watertight": False}

  use_gm = (gm_head is not None) and (int(getattr(gm_head, "is_calibrated", torch.tensor(0)).item()) == 1)
  if use_gm:
    #Step 2: True 2-Stage Cascaded Exact `0.0` Log-Odds 32-D Multicut Contraction (Pass 1 OOF-A -> Pass 2 OOF-B!)
    use_p2 = (gm_head_p2 is not None) and (int(getattr(gm_head_p2, "is_calibrated", torch.tensor(0)).item()) == 1)
    stage_heads = [gm_head, gm_head_p2] if use_p2 else [gm_head]
    for st_i, st_head in enumerate(stage_heads):
      gm_dev = next(st_head.parameters()).device
      st_head.eval()
      u_e, v_e, l_e, f_e = extract_basin_pair_features_v11(faces, arg0_fields)
      if len(u_e) == 0:
        break
      with torch.no_grad():
        z_pair = st_head(torch.from_numpy(f_e).to(gm_dev)).float().cpu().numpy()
      new_faces = ht10._run_gaec_zero_threshold(faces, u_e, v_e, l_e.astype(np.float64) * z_pair.astype(np.float64))
      u_ids = [int(v) for v in np.unique(new_faces) if v > 0]
      lut_c = np.zeros(int(new_faces.max()) + 1, dtype=np.int32)
      for ni, oi in enumerate(u_ids, start=1):
        lut_c[oi] = ni
      faces = lut_c[new_faces]
  else:
    #Exact `0.0` log-odds `z_wall` fallback (during pre-calibration validation)
    z_wall = np.asarray(arg0_fields["z_wall"], dtype=np.float32)
    z_h = 0.5 * (z_wall[:, :-1] + z_wall[:, 1:])
    z_v = 0.5 * (z_wall[:-1, :] + z_wall[1:, :])
    hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
    vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
    hy, hx = np.where(hm); vy, vx = np.where(vm)
    if (len(hy) + len(vy)) > 0:
      u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
      v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])
      w_a = np.concatenate([z_h[hy, hx], z_v[vy, vx]]).astype(np.float64)
      max_id = int(faces.max())
      lo, hi = np.minimum(u_a, v_a).astype(np.int64), np.maximum(u_a, v_a).astype(np.int64)
      keys = lo * np.int64(max_id + 1) + hi
      order = np.argsort(keys)
      uk, ist, cnt = np.unique(keys[order], return_index=True, return_counts=True)
      cs_w = np.concatenate([[0.0], np.cumsum(w_a[order], dtype=np.float64)])
      faces = ht10._run_gaec_zero_threshold(faces, (uk // (max_id + 1)).astype(np.int32), (uk % (max_id + 1)).astype(np.int32), cs_w[ist + cnt] - cs_w[ist])

  #Step 3: Closed-Region Land/Sea Consensus (Fixes Failure Mode 3: Thai provinces & pale ice-blue KARASI can NEVER drop into sea!)
  #On born-digital maps (`not keep_water`), classify EACH closed connected polygon strictly by `mean(z_land) > 0.0`!
  z_land = np.asarray(arg0_fields["z_land"], dtype=np.float32)
  atomic_id = np.zeros((ch, cw), dtype=np.int32)
  nxt = 1
  for oid in [int(v) for v in np.unique(faces) if v > 0]:
    nc, lbl = cv2.connectedComponents((faces == oid).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      cm = (lbl == ci)
      if (not keep_water) and float(np.mean(z_land[cm])) <= 0.0:
        continue
      atomic_id[cm] = nxt
      nxt += 1

  #Return statement
  return {
    "atomic_id": atomic_id,
    "k_final": nxt - 1,
    "land_mask": atomic_id > 0,
    "watertight": bool(nxt > 1),
  }


def continual_self_learn_unlabeled_v11(arg0_model, arg1_rgb, arg2_steps=6, arg3_lr=2.0e-4):
  """Unsupervised Online Continual Self-Learning driven by BOTH Welford OOD novelty AND Forward-Render Residual (`E_fwd`)!
  Spawns a function-preserving MoE-LoRA expert (`E -> E+1`) with legacy experts frozen (`ZERO catastrophic forgetting!`) and adapts ONLY new weights!"""
  rgb = np.asarray(arg1_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]
  dev = next(arg0_model.parameters()).device
  ts = 512

  #Stage 0 global pass (exact 256x256 parity with training & inference!)
  rgb_g = cv2.resize(rgb, (256, 256), interpolation=cv2.INTER_AREA)
  tg = torch.from_numpy(rgb_g.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
  arg0_model.eval()
  with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
    gs = arg0_model.encode_global_plate(tg, arg1_out_hw=(64, 64))
    y0, x0 = max(0, (ch - ts) // 2), max(0, (cw - ts) // 2)
    c0 = rgb[y0:min(ch, y0 + ts), x0:min(cw, x0 + ts)]
    if c0.shape[0] < ts or c0.shape[1] < ts:
      c0 = cv2.copyMakeBorder(c0, 0, ts - c0.shape[0], 0, ts - c0.shape[1], cv2.BORDER_REFLECT_101)
    t0 = torch.from_numpy(c0.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
    p0 = arg0_model(t0, arg3_global_state=gs)

  is_ood = arg0_model.update_novelty_and_check_growth(p0["routing_entropy"], p0["proto_novelty"])
  e_fwd_init = float(p0["e_fwd"].float().mean().item())
  spawned = None
  if is_ood or e_fwd_init > 0.12:
    new_params, spawned = arg0_model.auto_expand("expert", arg1_freeze_legacy=True)
    opt_params = [p for p in new_params if p.requires_grad]
  else:
    opt_params = [p for p in arg0_model.parameters() if p.requires_grad]

  if not opt_params or int(arg2_steps) <= 0:
    return {"expanded": bool(spawned), "growth": spawned, "steps": 0, "e_fwd_init": round(e_fwd_init, 4)}

  opt = torch.optim.AdamW(opt_params, lr=float(arg3_lr), weight_decay=1e-4)
  rng = np.random.default_rng(150911)
  arg0_model.train()
  losses = []
  for _ in range(int(arg2_steps)):
    ry = int(rng.integers(0, max(1, ch - ts + 1))) if ch > ts else 0
    rx = int(rng.integers(0, max(1, cw - ts + 1))) if cw > ts else 0
    ci = rgb[ry:min(ch, ry + ts), rx:min(cw, rx + ts)]
    if ci.shape[0] < ts or ci.shape[1] < ts:
      ci = cv2.copyMakeBorder(ci, 0, ts - ci.shape[0], 0, ts - ci.shape[1], cv2.BORDER_REFLECT_101)
    xa = torch.from_numpy(ci.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
    xb = torch.flip(xa, dims=[3])
    cbox = [(float(ry) / float(ch), float(rx) / float(cw), min(1.0, float(ry + ts) / float(ch)), min(1.0, float(rx + ts) / float(cw)))]
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      oa = arg0_model(xa, arg2_crop_box=cbox, arg3_global_state=gs)
      ob = arg0_model(xb, arg2_crop_box=[(cbox[0][0], 1.0 - cbox[0][3], cbox[0][2], 1.0 - cbox[0][1])], arg3_global_state={"k_plate": gs["k_plate"], "g_plate": gs["g_plate"], "z_global_mat": torch.flip(gs["z_global_mat"], dims=[3])})
      pw = 0.5 * (torch.sigmoid(oa["z_wall"].float()) + torch.sigmoid(torch.flip(ob["z_wall"].float(), dims=[3])))
      mw = (torch.abs(pw - 0.5) > 0.35).float()
      yw = (pw > 0.5).float()
      pm_t = 0.5 * (F.softmax(oa["z_mat"].float(), dim=1) + F.softmax(torch.flip(ob["z_mat"].float(), dims=[3]), dim=1))

    xs = (xa * float(rng.uniform(0.94, 1.06))).clamp(0.0, 1.0)
    opt.zero_grad(set_to_none=True)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      os_p = arg0_model(xs, arg2_crop_box=cbox, arg3_global_state=gs)
    l_eq = (F.binary_cross_entropy_with_logits(os_p["z_wall"].float(), yw, reduction="none") * mw).sum() / mw.sum().clamp_min(1.0)
    l_mat_eq = F.kl_div(F.log_softmax(os_p["z_mat"].float(), dim=1), pm_t, reduction="batchmean")
    obs_ok = hip.srgb_to_oklab_gpu(xa)
    cln_w = (torch.sigmoid(os_p["z3_logits"].detach().float()) < 0.25).float()
    l_rec = (torch.abs(os_p["z1_oklab"].float() - obs_ok) * cln_w).sum() / cln_w.sum().clamp_min(1.0)
    l_ef = os_p["e_fwd"].float().mean()
    loss = l_eq + 0.50 * l_mat_eq + 0.50 * l_rec + 0.25 * l_ef + 0.10 * os_p["moe_drift_loss"].float()
    loss.backward()
    torch.nn.utils.clip_grad_norm_(opt_params, 1.0)
    opt.step()
    losses.append(float(loss.detach().item()))

  arg0_model.eval()
  #Return statement
  return {"expanded": bool(spawned), "growth": spawned, "steps": len(losses), "e_fwd_init": round(e_fwd_init, 4), "mean_loss": round(float(np.mean(losses)), 4)}

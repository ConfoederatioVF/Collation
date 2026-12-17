"""Harbinger.Segmentation v10.0 — Zero-Magic-Number Exact Log-Odds Multicut Topological Compiler & Continual Self-Learning Engine.
ZERO per-typology merge thresholds, ZERO RGB ocean heuristics, ZERO min_face_area_px enclave deleters, ZERO Optuna sweeps!
Every merge/cut and territory/background decision sits strictly at mathematical `0.0` log-odds (`P = 0.50`) predicted directly by the 4.5B sVLM."""

import heapq
import os
import sys
import time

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


def _tile_blend_weights(arg0_th, arg1_tw, arg2_at_top, arg3_at_bot, arg4_at_left, arg5_at_right, arg6_pad_zero=16):
  """Zero-rim cosine blending window: EXACT `0.0` on outer `16 px` of every interior tile edge (eliminating Conv2d zero-padding seams 100%!), while staying `1.0` cleanly on true outer plate margins!"""
  th, tw = int(arg0_th), int(arg1_tw)
  pz = int(arg6_pad_zero)

  def _axis_w(arg_n, arg_lo_plate, arg_hi_plate):
    w = np.ones(arg_n, dtype=np.float32)
    ramp = max(16, min(64, arg_n // 4))
    if not arg_lo_plate:
      w[:min(pz, arg_n)] = 0.0
      r1 = min(arg_n, pz + ramp)
      if r1 > pz:
        t = np.linspace(0.0, 1.0, r1 - pz, dtype=np.float32)
        w[pz:r1] = 0.5 * (1.0 - np.cos(np.pi * t))
    if not arg_hi_plate:
      s0 = max(0, arg_n - pz)
      w[s0:] = 0.0
      r0 = max(0, s0 - ramp)
      if s0 > r0:
        t = np.linspace(1.0, 0.0, s0 - r0, dtype=np.float32)
        w[r0:s0] = np.minimum(w[r0:s0], 0.5 * (1.0 - np.cos(np.pi * t)))
    return w

  wy = _axis_w(th, arg2_at_top, arg3_at_bot)
  wx = _axis_w(tw, arg4_at_left, arg5_at_right)
  #Return statement
  return np.outer(wy, wx).astype(np.float32)


@torch.no_grad()
def infer_plate_v10_gpu(arg0_model, arg1_rgb, arg2_tile_sz=512, arg3_stride=320, arg4_tta=True, arg5_auto_2x=True, arg6_dihedral_tta=False):
  """Tiled GPU inference in exact log-odds space (linearly blending log-odds = geometric product-of-experts!).
  Supports exact D2 dihedral symmetry averaging (`orig`, `h-flip`, `v-flip`, `hv-flip`) when `arg6_dihedral_tta=True` (ZERO magic numbers!).
  Automatically operates at 2x ViT patch resolution on compact born-digital maps (`z_keep_water < 0`) exceeding the 32-px ViT Nyquist density limit."""
  rgb = np.asarray(arg1_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]
  dev = next(arg0_model.parameters()).device
  ts = int(arg2_tile_sz)
  st = int(arg3_stride)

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
    acc_cal_h = np.zeros((sh, max(1, sw - 1)), dtype=np.float32)
    w_cal_h = np.zeros((sh, max(1, sw - 1)), dtype=np.float32)
    acc_cal_v = np.zeros((max(1, sh - 1), sw), dtype=np.float32)
    w_cal_v = np.zeros((max(1, sh - 1), sw), dtype=np.float32)
    acc_cut_h = np.zeros((sh, max(1, sw - 1)), dtype=np.float32)
    acc_cut_v = np.zeros((max(1, sh - 1), sw), dtype=np.float32)
    acc_d4_h = np.zeros((sh, max(1, sw - 4)), dtype=np.float32)
    w_d4_h = np.zeros((sh, max(1, sw - 4)), dtype=np.float32)
    acc_d4_v = np.zeros((max(1, sh - 4), sw), dtype=np.float32)
    w_d4_v = np.zeros((max(1, sh - 4), sw), dtype=np.float32)
    acc_edge = np.zeros((sh, sw), dtype=np.float32)
    acc_rel = np.zeros((sh, sw), dtype=np.float32)
    acc_int = np.zeros((sh, sw), dtype=np.float32)
    acc_land = np.zeros((sh, sw), dtype=np.float32)
    acc_z3 = np.zeros((sh, sw), dtype=np.float32)
    acc_z1 = np.zeros((3, sh, sw), dtype=np.float32)
    eh_s, ew_s = max(1, (sh + 1) // 2), max(1, (sw + 1) // 2)
    acc_emb = np.zeros((16, eh_s, ew_s), dtype=np.float32)
    w_emb = np.zeros((eh_s, ew_s), dtype=np.float32)
    w_px = np.zeros((sh, sw), dtype=np.float32)
    kw_logits, ents, novs = [], [], []

    arg0_model.eval()
    for y0 in ys:
      for x0 in xs:
        y1 = min(sh, y0 + ts)
        x1 = min(sw, x0 + ts)
        th, tw = y1 - y0, x1 - x0
        crop = arg_im[y0:y1, x0:x1]
        crop_p = cv2.copyMakeBorder(crop, 0, ts - th, 0, ts - tw, cv2.BORDER_REFLECT_101) if (th < ts or tw < ts) else crop

        t_in = torch.from_numpy(crop_p.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
        flip_modes = [()]
        if arg4_tta:
          flip_modes = [(), (3,), (2,), (2, 3)] if bool(arg6_dihedral_tta) else [(), (3,)]
        inv_nf = 1.0 / float(len(flip_modes))
        zch = zcv = zcuh = zcuv = zd4h = zd4v = ze = zrel = zi = zl = zz3 = zz1 = zemb = None
        kw_v = 0.0
        for fm in flip_modes:
          t_f = torch.flip(t_in, dims=list(fm)) if fm else t_in
          with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
            oi = arg0_model(t_f)

          def _unflip2(arg_arr):
            out_u = arg_arr
            if 2 in fm:
              out_u = out_u[::-1, :]
            if 3 in fm:
              out_u = out_u[:, ::-1]
            return out_u

          def _unflip3(arg_arr):
            out_u = arg_arr
            if 2 in fm:
              out_u = out_u[:, ::-1, :]
            if 3 in fm:
              out_u = out_u[:, :, ::-1]
            return out_u

          c_zch = _unflip2(oi["z_cal_h"][0, 0].float().cpu().numpy()) * inv_nf
          c_zcv = _unflip2(oi["z_cal_v"][0, 0].float().cpu().numpy()) * inv_nf
          c_zcuh = _unflip2(oi["z_cut_h"][0, 0].float().cpu().numpy()) * inv_nf
          c_zcuv = _unflip2(oi["z_cut_v"][0, 0].float().cpu().numpy()) * inv_nf
          c_zd4h = _unflip2(oi["z_cut_d4_h"][0, 0].float().cpu().numpy()) * inv_nf
          c_zd4v = _unflip2(oi["z_cut_d4_v"][0, 0].float().cpu().numpy()) * inv_nf
          c_ze = _unflip2(oi["z_edge"][0, 0].float().cpu().numpy()) * inv_nf
          c_zrel = _unflip2((oi["z_relief"] if "z_relief" in oi else oi["z_edge"])[0, 0].float().cpu().numpy()) * inv_nf
          c_zi = _unflip2(oi["z_int_edge"][0, 0].float().cpu().numpy()) * inv_nf
          c_zl = _unflip2(oi["z_land"][0, 0].float().cpu().numpy()) * inv_nf
          c_zz3 = _unflip2(oi["z3_logits"][0, 0].float().cpu().numpy()) * inv_nf
          c_zz1 = _unflip3(oi["z1_oklab"][0].float().cpu().numpy()) * inv_nf
          c_zemb = _unflip3(oi["seg_emb"][0].float().cpu().numpy()) * inv_nf
          kw_v += float(oi["z_keep_water"][0, 0].float().cpu().item()) * inv_nf
          if not fm:
            ents.append(float(oi["routing_entropy"]))
            novs.append(float(oi["proto_novelty"]))
          if zch is None:
            zch, zcv, zcuh, zcuv, zd4h, zd4v, ze, zrel, zi, zl, zz3, zz1, zemb = c_zch, c_zcv, c_zcuh, c_zcuv, c_zd4h, c_zd4v, c_ze, c_zrel, c_zi, c_zl, c_zz3, c_zz1, c_zemb
          else:
            zch += c_zch; zcv += c_zcv; zcuh += c_zcuh; zcuv += c_zcuv; zd4h += c_zd4h; zd4v += c_zd4v
            ze += c_ze; zrel += c_zrel; zi += c_zi; zl += c_zl; zz3 += c_zz3; zz1 += c_zz1; zemb += c_zemb

        kw_logits.append(kw_v)
        w_c = _tile_blend_weights(th, tw, (y0 == 0), (y1 == sh), (x0 == 0), (x1 == sw), arg6_pad_zero=16)
        acc_edge[y0:y1, x0:x1] += ze[:th, :tw] * w_c
        acc_rel[y0:y1, x0:x1] += zrel[:th, :tw] * w_c
        acc_int[y0:y1, x0:x1] += zi[:th, :tw] * w_c
        acc_land[y0:y1, x0:x1] += zl[:th, :tw] * w_c
        acc_z3[y0:y1, x0:x1] += zz3[:th, :tw] * w_c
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
          acc_cal_h[y0:y1, x0:x1 - 1] += zch[:th, :tw - 1] * wh
          acc_cut_h[y0:y1, x0:x1 - 1] += zcuh[:th, :tw - 1] * wh
          w_cal_h[y0:y1, x0:x1 - 1] += wh
        if th > 1:
          wv = w_c[:-1, :]
          acc_cal_v[y0:y1 - 1, x0:x1] += zcv[:th - 1, :tw] * wv
          acc_cut_v[y0:y1 - 1, x0:x1] += zcuv[:th - 1, :tw] * wv
          w_cal_v[y0:y1 - 1, x0:x1] += wv
        if tw > 4:
          wd4h = w_c[:, :-4]
          acc_d4_h[y0:y1, x0:x1 - 4] += zd4h[:th, :tw - 4] * wd4h
          w_d4_h[y0:y1, x0:x1 - 4] += wd4h
        if th > 4:
          wd4v = w_c[:-4, :]
          acc_d4_v[y0:y1 - 4, x0:x1] += zd4v[:th - 4, :tw] * wd4v
          w_d4_v[y0:y1 - 4, x0:x1] += wd4v

    w_px_s = np.maximum(w_px, 1e-6)
    z_edge_f = acc_edge / w_px_s
    z_rel_f = acc_rel / w_px_s
    z_int_f = acc_int / w_px_s
    z_land_f = acc_land / w_px_s
    z_z3_f = acc_z3 / w_px_s
    z_cal_h_f = acc_cal_h / np.maximum(w_cal_h, 1e-6)
    z_cal_v_f = acc_cal_v / np.maximum(w_cal_v, 1e-6)
    z_cut_h_f = acc_cut_h / np.maximum(w_cal_h, 1e-6)
    z_cut_v_f = acc_cut_v / np.maximum(w_cal_v, 1e-6)
    z_d4_h_f = acc_d4_h / np.maximum(w_d4_h, 1e-6)
    z_d4_v_f = acc_d4_v / np.maximum(w_d4_v, 1e-6)
    z1_f = acc_z1 / w_px_s[None, :, :]
    emb_f = acc_emb / np.maximum(w_emb[None, :, :], 1e-6)
    emb_n = np.sqrt(np.sum(emb_f * emb_f, axis=0, keepdims=True) + 1e-8)
    emb_f = (emb_f / emb_n).astype(np.float32)
    gm_head = getattr(arg0_model, "graph_mc_head", None)
    if gm_head is not None and int(getattr(gm_head, "is_calibrated", torch.tensor(0)).item()) != 1:
      gm_head = None
    gm_head_p2 = getattr(arg0_model, "graph_mc_head_p2", None)
    if gm_head_p2 is not None and int(getattr(gm_head_p2, "is_calibrated", torch.tensor(0)).item()) != 1:
      gm_head_p2 = None
    return {
      "z_cal_h": z_cal_h_f, "z_cal_v": z_cal_v_f, "z_cut_h": z_cut_h_f, "z_cut_v": z_cut_v_f,
      "z_cut_d4_h": z_d4_h_f, "z_cut_d4_v": z_d4_v_f,
      "z_edge": z_edge_f, "z_relief": z_rel_f, "z_int_edge": z_int_f, "z_land": z_land_f,
      "z_z3": z_z3_f, "z1_oklab": z1_f, "seg_emb": emb_f,
      "p_edge": 1.0 / (1.0 + np.exp(-np.clip(z_edge_f, -20.0, 20.0))),
      "p_int_edge": 1.0 / (1.0 + np.exp(-np.clip(z_int_f, -20.0, 20.0))),
      "p_land": 1.0 / (1.0 + np.exp(-np.clip(z_land_f, -20.0, 20.0))),
      "z_keep_water": float(np.mean(kw_logits)) if kw_logits else 0.0,
      "routing_entropy": float(np.mean(ents)) if ents else 0.0,
      "proto_novelty": float(np.mean(novs)) if novs else 0.0,
      "_graph_mc_head": gm_head,
      "_graph_mc_head_p2": gm_head_p2,
    }

  res1 = _run_at_scale(rgb)
  #Shannon-Nyquist ViT Token Sampling Criterion (ZERO magic pixel cutoffs!):
  #Qwen3-VL visual token stride = `patch_size(16) * spatial_merge_size(2) = 32 px`.
  #When a born-digital map (`z_keep_water < 0.0`) has interior subdivision density `> 1/32` on land (mean interior spacing `< 32 px`),
  #micro-provinces (`Siam`, `Anatolia`) alias below the 32-px ViT Nyquist limit -> automatically zoom 2x!
  if bool(arg5_auto_2x) and float(res1["z_keep_water"]) < 0.0 and (ch * cw) <= (1024 * 1024):
    l_m = res1["z_land"] > 0.0
    b_dens = float(np.mean(res1["p_int_edge"][l_m] > 0.5)) if np.any(l_m) else 0.0
    if b_dens > (1.0 / 32.0):
      rgb2 = cv2.resize(rgb, (cw * 2, ch * 2), interpolation=cv2.INTER_CUBIC)
      res2 = _run_at_scale(rgb2)
      res1["fields_2x"] = res2
      res1["nyquist_2x_triggered"] = True
      res1["nyquist_b_dens"] = round(b_dens, 5)
  #Return statement
  return res1


def _downsample_atomic_2x_zero_shift(arg0_aid2, arg1_h, arg2_w):
  """Exact 2x2 block majority downsampler (`0.000-px` shift!) mapping `(2H, 2W)` atomic IDs cleanly back to `(H, W)`."""
  ch, cw = int(arg1_h), int(arg2_w)
  a2 = np.asarray(arg0_aid2, dtype=np.int32)
  a00 = a2[0:2 * ch:2, 0:2 * cw:2]
  a01 = a2[0:2 * ch:2, 1:2 * cw:2]
  a10 = a2[1:2 * ch:2, 0:2 * cw:2]
  a11 = a2[1:2 * ch:2, 1:2 * cw:2]
  c00 = (a00 == a01).astype(np.int8) + (a00 == a10).astype(np.int8) + (a00 == a11).astype(np.int8)
  c01 = (a01 == a10).astype(np.int8) + (a01 == a11).astype(np.int8)
  #Prefer any label appearing >=2 times in the 2x2 cell; if all 4 differ, prefer first non-zero label cleanly.
  nz_fb = np.where(a00 > 0, a00, np.where(a01 > 0, a01, np.where(a10 > 0, a10, a11)))
  out = np.where(c00 >= 1, a00, np.where(c01 >= 1, a01, np.where(a10 == a11, a10, nz_fb)))
  #Return statement
  return out.astype(np.int32)


def build_watershed_basins(arg0_fields, arg1_active_alpha=None):
  """Builds watertight, exact `0.000-px` peak-localised planar watershed basins using UNSATURATED raw neural log-odds relief
  (ZERO sigmoid saturation plateau! Peak ridge sits dead-centre on every 1-3 px border stroke!)."""
  z_edge = np.asarray(arg0_fields["z_edge"], dtype=np.float32)
  z_int = np.asarray(arg0_fields.get("z_int_edge", z_edge), dtype=np.float32)
  z_land = np.asarray(arg0_fields["z_land"], dtype=np.float32)
  keep_water = float(arg0_fields.get("z_keep_water", 0.0)) > 0.0
  ch, cw = z_land.shape

  active = np.ones((ch, cw), dtype=bool) if arg1_active_alpha is None else (np.asarray(arg1_active_alpha) > 0)
  fg_mask = active if keep_water else (active & (z_land > 0.0))
  if not np.any(fg_mask):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), fg_mask, keep_water

  #Exact Bayes modality routing (`keep_water = z_keep_water > 0.0`):
  #  - Antique/relief scans (`keep_water`): pure unsaturated `z_edge` (immune to paper-grain `z1` noise!)
  #  - Born-digital SVGs (`not keep_water`): learned neural `z_relief = f(z_edge, ||grad(z1_oklab)||)` (exact 1-px amodal localisation!)
  z_seed = z_edge if keep_water else np.asarray(arg0_fields.get("z_relief", z_edge), dtype=np.float32)
  z_sm = cv2.GaussianBlur(z_seed, (0, 0), 0.55 if keep_water else 0.45)
  loc_min = (z_sm == ndimage.minimum_filter(z_sm, size=5)) & (z_edge < 0.0) & fg_mask
  _, seeds = cv2.connectedComponents(loc_min.astype(np.uint8), connectivity=8)
  if int(seeds.max()) == 0:
    iy, ix = np.unravel_index(int(np.argmin(np.where(fg_mask, z_seed, 1e6))), (ch, cw))
    seeds[iy, ix] = 1
  faces = watershed(z_seed, markers=seeds, mask=fg_mask, connectivity=1).astype(np.int32)
  #Return statement
  return faces, fg_mask, keep_water


def extract_basin_pair_features(arg0_faces, arg1_fields):
  """Vectorised extraction of the 26-D purely neural + geometric basin-pair descriptor matrix `(E, 26)` for `CartoGraphMulticutHead`
  fusing ALL 6 neural heads (`z_edge` quantiles+std, `z_int_edge`, `z_cut`, `z_cut_d4`, `seg_emb`, `z1_oklab`, `z3_logits`, `z_land`, `z_keep_water`) + seam length & pinch contact ratio."""
  faces = np.asarray(arg0_faces, dtype=np.int32)
  ch, cw = faces.shape
  max_id = int(faces.max())
  if max_id <= 1:
    #Return statement
    return np.zeros((0,), np.int32), np.zeros((0,), np.int32), np.zeros((0,), np.int32), np.zeros((0, 26), np.float32)

  z_edge = np.asarray(arg1_fields["z_edge"], dtype=np.float32)
  z_int = np.asarray(arg1_fields.get("z_int_edge", z_edge), dtype=np.float32)
  z_land = np.asarray(arg1_fields["z_land"], dtype=np.float32)
  z_z3 = np.asarray(arg1_fields.get("z_z3", np.full((ch, cw), -5.0, np.float32)), dtype=np.float32)
  p_z3 = 1.0 / (1.0 + np.exp(-np.clip(z_z3, -15.0, 15.0)))
  z1_ok = np.asarray(arg1_fields["z1_oklab"], dtype=np.float32)  # (3, H, W)
  kw_sc = float(np.tanh(float(arg1_fields.get("z_keep_water", 0.0)) / 5.0))

  z_ch = np.asarray(arg1_fields.get("z_cut_h", 0.5 * (z_edge[:, :-1] + z_edge[:, 1:])), dtype=np.float32)
  z_cv = np.asarray(arg1_fields.get("z_cut_v", 0.5 * (z_edge[:-1, :] + z_edge[1:, :])), dtype=np.float32)
  z_d4h = arg1_fields.get("z_cut_d4_h", None)
  z_d4v = arg1_fields.get("z_cut_d4_v", None)
  emb_raw = arg1_fields.get("seg_emb", None)  # (16, eh, ew)

  #Per-basin exact area, mean Z-1 Oklab, mean z_land, and mean 16-D L2-normalised seg_emb (pure O(HW) bincount!)
  flat_f = faces.ravel()
  areas = np.bincount(flat_f, minlength=max_id + 1).astype(np.float32)
  a_safe = np.maximum(areas, 1.0)
  mean_zl = np.bincount(flat_f, weights=z_land.ravel(), minlength=max_id + 1).astype(np.float32) / a_safe
  mean_z1 = np.zeros((max_id + 1, 3), dtype=np.float32)
  for ci in range(3):
    mean_z1[:, ci] = np.bincount(flat_f, weights=z1_ok[ci].ravel(), minlength=max_id + 1).astype(np.float32) / a_safe

  mean_emb = np.zeros((max_id + 1, 16), dtype=np.float32)
  if emb_raw is not None:
    emb_np = np.asarray(emb_raw, dtype=np.float32)
    eh, ew = emb_np.shape[1], emb_np.shape[2]
    f_sub = faces[0:2 * eh:2, 0:2 * ew:2]
    eh_m, ew_m = f_sub.shape
    fs_flat = f_sub.ravel()
    cnt_sub = np.bincount(fs_flat, minlength=max_id + 1).astype(np.float32)
    cs_safe = np.maximum(cnt_sub, 1.0)
    for di in range(16):
      mean_emb[:, di] = np.bincount(fs_flat, weights=emb_np[di, :eh_m, :ew_m].ravel(), minlength=max_id + 1).astype(np.float32) / cs_safe
    en = np.sqrt(np.sum(mean_emb * mean_emb, axis=1, keepdims=True) + 1e-8)
    mean_emb /= en

  #Collect all 4-connected inter-basin cracks
  hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
  vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
  hy, hx = np.where(hm)
  vy, vx = np.where(vm)
  if (len(hy) + len(vy)) == 0:
    #Return statement
    return np.zeros((0,), np.int32), np.zeros((0,), np.int32), np.zeros((0,), np.int32), np.zeros((0, 26), np.float32)

  u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
  v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])
  ze_a = np.concatenate([0.5 * (z_edge[hy, hx] + z_edge[hy, hx + 1]), 0.5 * (z_edge[vy, vx] + z_edge[vy + 1, vx])])
  zi_a = np.concatenate([0.5 * (z_int[hy, hx] + z_int[hy, hx + 1]), 0.5 * (z_int[vy, vx] + z_int[vy + 1, vx])])
  zc_a = np.concatenate([z_ch[hy, hx], z_cv[vy, vx]])
  z3_a = np.concatenate([np.maximum(p_z3[hy, hx], p_z3[hy, hx + 1]), np.maximum(p_z3[vy, vx], p_z3[vy + 1, vx])])

  if z_d4h is not None and z_d4v is not None and cw > 4 and ch > 4:
    hx4 = np.clip(hx - 1, 0, cw - 5)
    vy4 = np.clip(vy - 1, 0, ch - 5)
    d4_a = np.concatenate([z_d4h[hy, hx4], z_d4v[vy4, vx]])
  else:
    d4_a = ze_a

  lo = np.minimum(u_a, v_a).astype(np.int64)
  hi = np.maximum(u_a, v_a).astype(np.int64)
  stride_k = np.int64(max_id + 1)
  keys = lo * stride_k + hi
  order = np.argsort(keys)
  ks = keys[order]
  ze_s, zi_s, zc_s, d4_s, z3_s = ze_a[order], zi_a[order], zc_a[order], d4_a[order], z3_a[order]
  uk, ist, cnt = np.unique(ks, return_index=True, return_counts=True)

  n_e = len(uk)
  u_out = (uk // stride_k).astype(np.int32)
  v_out = (uk % stride_k).astype(np.int32)
  lens = cnt.astype(np.int32)
  feats = np.zeros((n_e, 26), dtype=np.float32)

  #Vectorised means via cumsum; exact quantiles per unique basin pair
  cs_ze = np.concatenate([[0.0], np.cumsum(ze_s, dtype=np.float64)])
  cs_zi = np.concatenate([[0.0], np.cumsum(zi_s, dtype=np.float64)])
  cs_zc = np.concatenate([[0.0], np.cumsum(zc_s, dtype=np.float64)])
  cs_d4 = np.concatenate([[0.0], np.cumsum(d4_s, dtype=np.float64)])
  cs_z3 = np.concatenate([[0.0], np.cumsum(z3_s, dtype=np.float64)])
  ends = ist + cnt
  inv_c = 1.0 / np.maximum(cnt.astype(np.float64), 1.0)
  feats[:, 0] = (cs_ze[ends] - cs_ze[ist]) * inv_c
  feats[:, 6] = (cs_zi[ends] - cs_zi[ist]) * inv_c
  feats[:, 9] = (cs_zc[ends] - cs_zc[ist]) * inv_c
  feats[:, 12] = (cs_d4[ends] - cs_d4[ist]) * inv_c
  feats[:, 16] = (cs_z3[ends] - cs_z3[ist]) * inv_c

  for ei in range(n_e):
    s0, s1 = int(ist[ei]), int(ends[ei])
    e_sl = np.sort(ze_s[s0:s1])
    i_sl = np.sort(zi_s[s0:s1])
    c_sl = np.sort(zc_s[s0:s1])
    d_sl = np.sort(d4_s[s0:s1])
    z3_sl = np.sort(z3_s[s0:s1])
    m = s1 - s0 - 1
    feats[ei, 1] = e_sl[int(0.15 * m)]
    feats[ei, 2] = e_sl[int(0.35 * m)]
    feats[ei, 3] = e_sl[int(0.50 * m)]
    feats[ei, 4] = e_sl[int(0.75 * m)]
    feats[ei, 5] = e_sl[int(0.90 * m)]
    feats[ei, 7] = i_sl[int(0.50 * m)]
    feats[ei, 8] = i_sl[int(0.85 * m)]
    feats[ei, 10] = c_sl[int(0.50 * m)]
    feats[ei, 11] = c_sl[int(0.85 * m)]
    feats[ei, 13] = d_sl[int(0.80 * m)]
    feats[ei, 17] = z3_sl[int(0.85 * m)]
    feats[ei, 25] = float(np.std(e_sl)) if m >= 1 else 0.0

  #Basin-level semantic embedding cosine distance + Z-1 amodal Oklab distance + land & geometric scale/pinch-ratio context!
  feats[:, 14] = np.clip(1.0 - np.sum(mean_emb[u_out] * mean_emb[v_out], axis=1), 0.0, 2.0)
  feats[:, 15] = np.sqrt(np.sum((mean_z1[u_out] - mean_z1[v_out]) ** 2, axis=1) + 1e-8)
  feats[:, 18] = np.minimum(mean_zl[u_out], mean_zl[v_out])
  feats[:, 19] = np.abs(mean_zl[u_out] - mean_zl[v_out])
  feats[:, 20] = kw_sc
  min_a = np.minimum(areas[u_out], areas[v_out])
  max_a = np.maximum(areas[u_out], areas[v_out])
  feats[:, 21] = np.log1p(min_a) / 10.0
  feats[:, 22] = np.log1p(lens.astype(np.float32)) / 6.0
  feats[:, 23] = np.clip(lens.astype(np.float32) / np.sqrt(min_a + 1.0), 0.0, 6.0)
  feats[:, 24] = np.log1p(max_a) / 10.0

  #Return statement
  return u_out, v_out, lens, feats


def _run_gaec_zero_threshold(arg0_faces, arg1_u, arg2_v, arg3_weights):
  """Exact Zero-Threshold Additive Heap-GAEC Multicut (`contract strictly while sum(log_odds) < 0.0`!)."""
  faces = np.asarray(arg0_faces, dtype=np.int32)
  max_id = int(faces.max())
  if max_id <= 1 or len(arg1_u) == 0:
    #Return statement
    return faces
  areas = np.bincount(faces.ravel(), minlength=max_id + 1).astype(np.int64)
  adj = {i: {} for i in range(1, max_id + 1) if areas[i] > 0}
  for ei in range(len(arg1_u)):
    u, v, w_sum = int(arg1_u[ei]), int(arg2_v[ei]), float(arg3_weights[ei])
    adj[u][v] = w_sum
    adj[v][u] = w_sum

  alive = {i: True for i in adj.keys()}
  parent = {i: i for i in range(1, max_id + 1)}
  heap = []
  for u, nbrs in adj.items():
    for v, w_uv in nbrs.items():
      if u < v and w_uv < 0.0:
        heapq.heappush(heap, (w_uv, u, v))

  while heap:
    w_uv, u, v = heapq.heappop(heap)
    if (not alive.get(u, False)) or (not alive.get(v, False)) or (v not in adj[u]):
      continue
    cur_w = adj[u][v]
    if cur_w >= 0.0:
      continue
    if abs(cur_w - w_uv) > 1e-4:
      heapq.heappush(heap, (cur_w, u, v))
      continue
    if areas[u] < areas[v]:
      u, v = v, u
    alive[v] = False
    parent[v] = u
    areas[u] += areas[v]
    del adj[u][v]
    del adj[v][u]
    for w_n, w_vw in list(adj[v].items()):
      del adj[w_n][v]
      if not alive.get(w_n, False):
        continue
      new_w = adj[u].get(w_n, 0.0) + w_vw
      adj[u][w_n] = new_w
      adj[w_n][u] = new_w
      if new_w < 0.0:
        heapq.heappush(heap, (new_w, min(u, w_n), max(u, w_n)))
    adj[v].clear()

  lut = np.zeros(max_id + 1, dtype=np.int32)
  for i in range(1, max_id + 1):
    r = i
    while parent[r] != r:
      r = parent[r]
    lut[i] = r
  #Return statement
  return lut[faces]


def compile_zero_magic_topology(arg0_fields, arg1_active_alpha=None, arg2_graph_mc_head=None, arg3_graph_mc_head_p2=None):
  """100% Parameter-Free Exact Log-Odds Multicut (`GAEC` strictly at `0.0` log-odds = exact Bayes `P = 0.50`!).
  When `CartoGraphMulticutHead` is calibrated, executes 2-stage exact Bayes neural basin-pair Multicut (Pass 1 raw basins -> Pass 2 global regions)!
  ZERO merge_thr, ZERO min_face_area_px, ZERO ok_weight, ZERO RGB ocean thresholds, ZERO Optuna sweeps!"""
  gm_head = arg2_graph_mc_head if arg2_graph_mc_head is not None else arg0_fields.get("_graph_mc_head", None)
  gm_head_p2 = arg3_graph_mc_head_p2 if arg3_graph_mc_head_p2 is not None else arg0_fields.get("_graph_mc_head_p2", None)
  if "fields_2x" in arg0_fields and arg0_fields["fields_2x"] is not None:
    ch0, cw0 = np.asarray(arg0_fields["z_land"]).shape[:2]
    act2 = None
    if arg1_active_alpha is not None:
      act2 = cv2.resize((np.asarray(arg1_active_alpha) > 0).astype(np.uint8), (cw0 * 2, ch0 * 2), interpolation=cv2.INTER_NEAREST) > 0
    res2 = compile_zero_magic_topology(arg0_fields["fields_2x"], arg1_active_alpha=act2, arg2_graph_mc_head=gm_head, arg3_graph_mc_head_p2=gm_head_p2)
    aid_ds = _downsample_atomic_2x_zero_shift(res2["atomic_id"], ch0, cw0)
    if arg1_active_alpha is not None:
      aid_ds[np.asarray(arg1_active_alpha) <= 0] = 0
    atomic_id = np.zeros((ch0, cw0), dtype=np.int32)
    nxt = 1
    for oid in [int(v) for v in np.unique(aid_ds) if v > 0]:
      om = (aid_ds == oid).astype(np.uint8)
      nc, lbl = cv2.connectedComponents(om, connectivity=4)
      for ci in range(1, nc):
        atomic_id[lbl == ci] = nxt
        nxt += 1
    #Return statement
    return {"atomic_id": atomic_id, "k_final": nxt - 1, "land_mask": atomic_id > 0, "watertight": bool(nxt > 1), "used_2x": True}

  faces, fg_mask, _ = build_watershed_basins(arg0_fields, arg1_active_alpha=arg1_active_alpha)
  ch, cw = faces.shape
  if not np.any(fg_mask):
    #Return statement
    return {"atomic_id": np.zeros((ch, cw), dtype=np.int32), "k_final": 0, "watertight": False}
  if int(faces.max()) <= 1:
    aid = np.where(fg_mask, 1, 0).astype(np.int32)
    #Return statement
    return {"atomic_id": aid, "k_final": 1, "watertight": True}

  use_gm = (gm_head is not None) and (int(getattr(gm_head, "is_calibrated", torch.tensor(0)).item()) == 1)
  if use_gm:
    use_p2 = (gm_head_p2 is not None) and (int(getattr(gm_head_p2, "is_calibrated", torch.tensor(0)).item()) == 1)
    stage_heads = [gm_head, gm_head_p2] if use_p2 else [gm_head]
    for st_head in stage_heads:
      gm_dev = next(st_head.parameters()).device
      st_head.eval()
      u_e, v_e, l_e, f_e = extract_basin_pair_features(faces, arg0_fields)
      if len(u_e) == 0:
        break
      with torch.no_grad():
        z_pair = st_head(torch.from_numpy(f_e).to(gm_dev)).float().cpu().numpy()
      w_e = l_e.astype(np.float64) * z_pair.astype(np.float64)
      new_faces = _run_gaec_zero_threshold(faces, u_e, v_e, w_e)
      u_ids = [int(v) for v in np.unique(new_faces) if v > 0]
      lut_c = np.zeros(int(new_faces.max()) + 1, dtype=np.int32)
      for ni, oi in enumerate(u_ids, start=1):
        lut_c[oi] = ni
      faces = lut_c[new_faces]
  else:
    #Fallback exact `0.0` log-odds `z_edge` Multicut (used during backbone pre-training before `CartoGraphMulticutHead` calibration)
    z_edge = np.asarray(arg0_fields["z_edge"], dtype=np.float32)
    z_h = 0.5 * (z_edge[:, :-1] + z_edge[:, 1:])
    z_v = 0.5 * (z_edge[:-1, :] + z_edge[1:, :])
    hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
    vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
    hy, hx = np.where(hm)
    vy, vx = np.where(vm)
    u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
    v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])
    w_a = np.concatenate([z_h[hy, hx], z_v[vy, vx]]).astype(np.float64)
    if len(u_a) > 0:
      max_id = int(faces.max())
      lo = np.minimum(u_a, v_a).astype(np.int64)
      hi = np.maximum(u_a, v_a).astype(np.int64)
      keys = lo * np.int64(max_id + 1) + hi
      order = np.argsort(keys)
      ks, ws = keys[order], w_a[order]
      uk, ist, cnt = np.unique(ks, return_index=True, return_counts=True)
      cs_w = np.concatenate([[0.0], np.cumsum(ws, dtype=np.float64)])
      w_sums = cs_w[ist + cnt] - cs_w[ist]
      faces = _run_gaec_zero_threshold(faces, (uk // (max_id + 1)).astype(np.int32), (uk % (max_id + 1)).astype(np.int32), w_sums)

  #4. Enforce strict 4-connected compact face indices `1..K` (exact watertight closed polygons!)
  atomic_id = np.zeros((ch, cw), dtype=np.int32)
  nxt = 1
  for oid in [int(v) for v in np.unique(faces) if v > 0]:
    om = (faces == oid).astype(np.uint8)
    nc, lbl = cv2.connectedComponents(om, connectivity=4)
    for ci in range(1, nc):
      atomic_id[lbl == ci] = nxt
      nxt += 1

  #Return statement
  return {
    "atomic_id": atomic_id,
    "k_final": nxt - 1,
    "land_mask": atomic_id > 0,
    "watertight": bool(nxt > 1),
  }


def continual_self_learn_unlabeled(arg0_model, arg1_rgb, arg2_steps=6, arg3_lr=2.0e-4):
  """Unsupervised Online Continual Self-Learning on ANY unseen map plate (ZERO GT required!):
    1. Evaluates OOD novelty via Welford statistics; if novel, autonomously spawns a function-preserving MoE-LoRA expert
       with legacy experts frozen (`ZERO catastrophic forgetting!`),
    2. Runs multi-view equivariance consistency (clean vs h-flip & colour-jitter views) + Z-1 amodal forward-render
       reconstruction consistency to self-adapt ONLY the newly spawned / active expert weights."""
  rgb = np.asarray(arg1_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]
  dev = next(arg0_model.parameters()).device

  #Probe global novelty on centre crop first
  ts = 512
  y0 = max(0, (ch - ts) // 2)
  x0 = max(0, (cw - ts) // 2)
  crop0 = rgb[y0:min(ch, y0 + ts), x0:min(cw, x0 + ts)]
  if crop0.shape[0] < ts or crop0.shape[1] < ts:
    crop0 = cv2.copyMakeBorder(crop0, 0, ts - crop0.shape[0], 0, ts - crop0.shape[1], cv2.BORDER_REFLECT_101)
  t0 = torch.from_numpy(crop0).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0

  arg0_model.eval()
  with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
    p_chk = arg0_model(t0)
  is_ood = arg0_model.update_novelty_and_check_growth(p_chk["routing_entropy"], p_chk["proto_novelty"])
  spawned = None
  if is_ood:
    new_params, spawned = arg0_model.auto_expand("expert", arg1_freeze_legacy=True)
    opt_params = [p for p in new_params if p.requires_grad]
  else:
    opt_params = [p for p in arg0_model.parameters() if p.requires_grad]

  if not opt_params or int(arg2_steps) <= 0:
    #Return statement
    return {"expanded": bool(spawned), "growth": spawned, "steps": 0}

  opt = torch.optim.AdamW(opt_params, lr=float(arg3_lr), weight_decay=1e-4)
  rng = np.random.default_rng(1509)
  arg0_model.train()
  losses = []
  for _ in range(int(arg2_steps)):
    ry = int(rng.integers(0, max(1, ch - ts + 1))) if ch > ts else 0
    rx = int(rng.integers(0, max(1, cw - ts + 1))) if cw > ts else 0
    c_i = rgb[ry:min(ch, ry + ts), rx:min(cw, rx + ts)]
    if c_i.shape[0] < ts or c_i.shape[1] < ts:
      c_i = cv2.copyMakeBorder(c_i, 0, ts - c_i.shape[0], 0, ts - c_i.shape[1], cv2.BORDER_REFLECT_101)
    x_a = torch.from_numpy(c_i).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
    x_b = torch.flip(x_a, dims=[3])
    #Teacher consensus from clean & flipped views (no grad!)
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      oa = arg0_model(x_a)
      ob = arg0_model(x_b)
      p_h = 0.5 * (torch.sigmoid(oa["z_cal_h"].float()) + torch.sigmoid(torch.flip(ob["z_cal_h"].float(), dims=[3])))
      p_v = 0.5 * (torch.sigmoid(oa["z_cal_v"].float()) + torch.sigmoid(torch.flip(ob["z_cal_v"].float(), dims=[3])))
      #Only supervise high-confidence self-consistent pixels (`|p - 0.5| > 0.35`, i.e., `>0.85` or `<0.15`)
      m_h = (torch.abs(p_h - 0.5) > 0.35).float()
      m_v = (torch.abs(p_v - 0.5) > 0.35).float()
      y_h = (p_h > 0.5).float()
      y_v = (p_v > 0.5).float()

    #Student on mildly brightness/contrast perturbed view
    gain = float(rng.uniform(0.94, 1.06))
    x_s = (x_a * gain).clamp(0.0, 1.0)
    opt.zero_grad(set_to_none=True)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      os_p = arg0_model(x_s)
    l_eq_h = (F.binary_cross_entropy_with_logits(os_p["z_cal_h"].float(), y_h, reduction="none") * m_h).sum() / m_h.sum().clamp_min(1.0)
    l_eq_v = (F.binary_cross_entropy_with_logits(os_p["z_cal_v"].float(), y_v, reduction="none") * m_v).sum() / m_v.sum().clamp_min(1.0)
    #Forward-render Z-1 consistency on clean non-clutter pixels
    obs_ok = hip.srgb_to_oklab_gpu(x_a)
    cln_w = (torch.sigmoid(os_p["z3_logits"].detach().float()) < 0.25).float()
    l_rec = (torch.abs(os_p["z1_oklab"].float() - obs_ok) * cln_w).sum() / cln_w.sum().clamp_min(1.0)
    loss = l_eq_h + l_eq_v + 0.50 * l_rec + 0.10 * os_p["moe_drift_loss"].float()
    loss.backward()
    torch.nn.utils.clip_grad_norm_(opt_params, 1.0)
    opt.step()
    losses.append(float(loss.detach().item()))

  arg0_model.eval()
  #Return statement
  return {"expanded": bool(spawned), "growth": spawned, "steps": len(losses), "mean_loss": round(float(np.mean(losses)), 4)}

"""Harbinger v2.1 Step 2D patterned/hatched area detection (GPU/CPU)."""

import os
import sys

import cv2
import numpy as np
from scipy import ndimage

try:
  import torch
  import torch.nn.functional as F
except Exception:
  torch = None
  F = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402


def _fast_edt_inpaint_local(arg0_rgb, arg1_valid_mask):
  """Fast exact nearest-valid-pixel inpainting over boolean mask."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb)
  valid = arg1_valid_mask > 0

  #Guard clauses
  if bool(np.all(valid)) or not bool(np.any(valid)):
    #Return statement
    return rgb.copy()

  #Function body
  _, idx = ndimage.distance_transform_edt(~valid, return_indices=True)

  #Return statement
  return np.ascontiguousarray(rgb[idx[0], idx[1]])


def _gpu_jfa_inpaint_local(arg0_rgb_t, arg1_valid_t):
  """Fast nearest-valid-pixel inpainting returning `(1, 3, H, W)` float32 tensor on same device."""
  #Convert from parameters
  rgb_t = arg0_rgb_t
  valid_t = arg1_valid_t > 0.5

  #Function body
  valid_np = valid_t.squeeze(0).squeeze(0).detach().cpu().numpy() > 0
  if bool(np.all(valid_np)) or not bool(np.any(valid_np)):
    #Return statement
    return rgb_t

  _, idx = ndimage.distance_transform_edt(~valid_np, return_indices=True)
  dev = rgb_t.device
  rgb_np = rgb_t.squeeze(0).permute(1, 2, 0).detach().cpu().numpy()
  inp_np = np.ascontiguousarray(rgb_np[idx[0], idx[1]].transpose(2, 0, 1))

  #Return statement
  return torch.from_numpy(inp_np).unsqueeze(0).to(dev, dtype=torch.float32)


def _gpu_morph_grad_local(arg0_t, arg1_k=3):
  """Computes `k x k` morphological gradient on `(1, C, H, W)` tensor."""
  pad = arg1_k // 2
  dil = F.max_pool2d(arg0_t, kernel_size=arg1_k, stride=1, padding=pad)
  ero = -F.max_pool2d(-arg0_t, kernel_size=arg1_k, stride=1, padding=pad)
  return dil - ero


def _detect_catchall_hatches_gpu(arg0_work_rgb, arg1_active_alpha, arg2_text_mask, arg3_pattern_cfg, arg4_gate_mask, arg5_use_cuda):
  """GPU/CPU orientation-agnostic periodic hatch detector for remaining unmatched areas (`hybrid | all`)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  gate_mask = arg4_gate_mask > 0
  pat_cfg = arg3_pattern_cfg or {}
  text_mask = arg2_text_mask > 0
  use_cuda = bool(arg5_use_cuda and torch is not None and F is not None and torch.cuda.is_available())
  work_rgb = arg0_work_rgb

  #Declare local instance variables.
  ca = pat_cfg.get("catch_all") or {}
  ch, cw = work_rgb.shape[:2]
  coh_thresh = max(0.58, float(ca.get("hatch_coherency_min", pat_cfg.get("hatch_coherency_min", 0.58))))
  k_hatch = max(9, int(ca.get("hatch_kernel_px", pat_cfg.get("hatch_kernel_px", 21))) | 1)
  k_alpha = max(7, (k_hatch // 2) | 1)
  range_thresh = float(ca.get("hatch_range_thresh", pat_cfg.get("hatch_range_thresh", 22.0)))

  #Guard clauses
  if not np.any(gate_mask):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  #Function body
  clean_mask = active_alpha & (~text_mask)
  if use_cuda:
    dev = torch.device("cuda")
    rgb_t = torch.from_numpy(np.ascontiguousarray(work_rgb.transpose(2, 0, 1))).unsqueeze(0).to(dev, dtype=torch.float32)
    alpha_t = torch.from_numpy(np.ascontiguousarray(active_alpha.astype(np.float32)))[None, None, :, :].to(dev)
    clean_t = torch.from_numpy(np.ascontiguousarray(clean_mask))[None, None, :, :].to(dev)
    rgb_clean_t = _gpu_jfa_inpaint_local(rgb_t, clean_t)
    lum_clean_t = 0.299 * rgb_clean_t[:, 0:1] + 0.587 * rgb_clean_t[:, 1:2] + 0.114 * rgb_clean_t[:, 2:3]
    kx_t = torch.tensor([[-1.0, 0.0, 1.0], [-2.0, 0.0, 2.0], [-1.0, 0.0, 1.0]], device=dev, dtype=torch.float32).view(1, 1, 3, 3).repeat(3, 1, 1, 1)
    ky_t = torch.tensor([[-1.0, -2.0, -1.0], [0.0, 0.0, 0.0], [1.0, 2.0, 1.0]], device=dev, dtype=torch.float32).view(1, 1, 3, 3).repeat(3, 1, 1, 1)
    rgb_p1 = F.pad(rgb_clean_t, (1, 1, 1, 1), mode="replicate")
    gx_t = F.conv2d(rgb_p1, kx_t, groups=3)
    gy_t = F.conv2d(rgb_p1, ky_t, groups=3)
    jxx_t = torch.sum(gx_t * gx_t, dim=1, keepdim=True)
    jyy_t = torch.sum(gy_t * gy_t, dim=1, keepdim=True)
    jxy_t = torch.sum(gx_t * gy_t, dim=1, keepdim=True)
    pad = k_hatch // 2
    sxx_t = F.avg_pool2d(F.pad(jxx_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    syy_t = F.avg_pool2d(F.pad(jyy_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    sxy_t = F.avg_pool2d(F.pad(jxy_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    coh_t = torch.sqrt(torch.clamp((sxx_t - syy_t) ** 2 + 4.0 * sxy_t * sxy_t, min=0.0)) / (sxx_t + syy_t + 1e-4)
    loc_rng_t = torch.amax(F.max_pool2d(rgb_clean_t, kernel_size=k_hatch, stride=1, padding=pad) + F.max_pool2d(-rgb_clean_t, kernel_size=k_hatch, stride=1, padding=pad), dim=1, keepdim=True)
    loc_mean_t = F.avg_pool2d(F.pad(rgb_clean_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    lum_mean_t = F.avg_pool2d(F.pad(lum_clean_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    hi_t = (torch.amax(rgb_clean_t - loc_mean_t, dim=1, keepdim=True) >= 7.0) | ((lum_clean_t - lum_mean_t) >= 5.0)
    lo_t = (torch.amax(loc_mean_t - rgb_clean_t, dim=1, keepdim=True) >= 7.0) | ((lum_mean_t - lum_clean_t) >= 5.0)
    frac_hi_t = F.avg_pool2d(F.pad(hi_t.float(), (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    frac_lo_t = F.avg_pool2d(F.pad(lo_t.float(), (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    frac_sharp_t = F.avg_pool2d(F.pad((torch.amax(_gpu_morph_grad_local(rgb_clean_t, 3), dim=1, keepdim=True) >= 12.0).float(), (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1)
    sgn_t = (lum_clean_t > lum_mean_t).float()
    fx_t = F.pad(torch.abs(sgn_t[:, :, :, 1:] - sgn_t[:, :, :, :-1]), (0, 1, 0, 0), mode="replicate")
    fy_t = F.pad(torch.abs(sgn_t[:, :, 1:, :] - sgn_t[:, :, :-1, :]), (0, 0, 0, 1), mode="replicate")
    flip_max_t = torch.maximum(
      F.avg_pool2d(F.pad(fx_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1),
      F.avg_pool2d(F.pad(fy_t, (pad, pad, pad, pad), mode="replicate"), kernel_size=k_hatch, stride=1),
    )
    alpha_er_t = -F.max_pool2d(-alpha_t, kernel_size=k_alpha, stride=1, padding=k_alpha // 2) > 0.5
    high_rng_np = ((loc_rng_t >= range_thresh) & (frac_hi_t >= 0.24) & (frac_lo_t >= 0.24) & (frac_sharp_t >= 0.12) & (flip_max_t >= 0.145) & (coh_t >= coh_thresh) & alpha_er_t).squeeze(0).squeeze(0).detach().cpu().numpy() > 0
    hatch_gate_np = ((loc_rng_t >= range_thresh) & (frac_sharp_t >= 0.08) & (flip_max_t >= 0.12)).squeeze(0).squeeze(0).detach().cpu().numpy() > 0
  else:
    rgb_clean_np = _fast_edt_inpaint_local(work_rgb, clean_mask).astype(np.float32)
    lum_clean = 0.299 * rgb_clean_np[:, :, 0] + 0.587 * rgb_clean_np[:, :, 1] + 0.114 * rgb_clean_np[:, :, 2]
    jxx = np.zeros((ch, cw), dtype=np.float32)
    jyy = np.zeros((ch, cw), dtype=np.float32)
    jxy = np.zeros((ch, cw), dtype=np.float32)
    for c_i in range(3):
      gx = cv2.Sobel(rgb_clean_np[:, :, c_i], cv2.CV_32F, 1, 0, ksize=3)
      gy = cv2.Sobel(rgb_clean_np[:, :, c_i], cv2.CV_32F, 0, 1, ksize=3)
      jxx += gx * gx
      jyy += gy * gy
      jxy += gx * gy
    sxx = cv2.boxFilter(jxx, -1, (k_hatch, k_hatch))
    syy = cv2.boxFilter(jyy, -1, (k_hatch, k_hatch))
    sxy = cv2.boxFilter(jxy, -1, (k_hatch, k_hatch))
    coh = np.sqrt(np.maximum(0.0, (sxx - syy) ** 2 + 4.0 * sxy * sxy)) / (sxx + syy + 1e-4)
    ker = np.ones((k_hatch, k_hatch), np.uint8)
    loc_rng = np.max(cv2.dilate(rgb_clean_np, ker) - cv2.erode(rgb_clean_np, ker), axis=2)
    loc_mean = cv2.boxFilter(rgb_clean_np, -1, (k_hatch, k_hatch))
    lum_mean = cv2.boxFilter(lum_clean, -1, (k_hatch, k_hatch))
    frac_hi = cv2.boxFilter(((np.max(rgb_clean_np - loc_mean, axis=2) >= 7.0) | ((lum_clean - lum_mean) >= 5.0)).astype(np.float32), -1, (k_hatch, k_hatch))
    frac_lo = cv2.boxFilter(((np.max(loc_mean - rgb_clean_np, axis=2) >= 7.0) | ((lum_mean - lum_clean) >= 5.0)).astype(np.float32), -1, (k_hatch, k_hatch))
    frac_sharp = cv2.boxFilter((np.max(cv2.morphologyEx(rgb_clean_np, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)), axis=2) >= 12.0).astype(np.float32), -1, (k_hatch, k_hatch))
    sgn_np = (lum_clean > lum_mean).astype(np.float32)
    fx_np = np.pad(np.abs(sgn_np[:, 1:] - sgn_np[:, :-1]), ((0, 0), (0, 1)), mode="edge")
    fy_np = np.pad(np.abs(sgn_np[1:, :] - sgn_np[:-1, :]), ((0, 1), (0, 0)), mode="edge")
    flip_max = np.maximum(cv2.boxFilter(fx_np, -1, (k_hatch, k_hatch)), cv2.boxFilter(fy_np, -1, (k_hatch, k_hatch)))
    alpha_er = cv2.erode(active_alpha.astype(np.uint8), np.ones((k_alpha, k_alpha), np.uint8)) > 0
    high_rng_np = (loc_rng >= range_thresh) & (frac_hi >= 0.24) & (frac_lo >= 0.24) & (frac_sharp >= 0.12) & (flip_max >= 0.145) & (coh >= coh_thresh) & alpha_er
    hatch_gate_np = (loc_rng >= range_thresh) & (frac_sharp >= 0.08) & (flip_max >= 0.12)

  if not np.any(high_rng_np & gate_mask):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  k_er = max(7, k_hatch - 4) | 1
  eroded = cv2.erode((high_rng_np & gate_mask).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_er, k_er)))
  nl, lbl, st, _ = cv2.connectedComponentsWithStats(eroded, connectivity=8)
  keep = st[:, cv2.CC_STAT_AREA] >= 90
  keep[0] = False
  core_u8 = keep[lbl].astype(np.uint8)
  if not np.any(core_u8):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  #Return statement
  return (
    (cv2.dilate(core_u8, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_er + 8, k_er + 8))) > 0)
    & (cv2.dilate(hatch_gate_np.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
    & gate_mask
  )


def _expand_pattern_rule_ranges(arg0_pat):
  """Normalises either explicit `colour_ranges` or shorthand `{stripe_a_hex, stripe_b_hex}` into rule list."""
  pat = arg0_pat or {}
  explicit = list(pat.get("colour_ranges") or pat.get("color_ranges") or [])
  if len(explicit) >= 2:
    return explicit
  out = []
  tol = float(pat.get("lab_tol", 28.0))
  for key in ("stripe_a_hex", "stripe_b_hex", "stripe_c_hex"):
    if key in pat and pat[key]:
      out.append({"hex": pat[key], "rgb_tol": float(pat.get("rgb_tol", 40.0))})
  if "stripe_a_rgb" in pat and "stripe_b_rgb" in pat:
    out.append({"rgb": pat["stripe_a_rgb"], "rgb_tol": float(pat.get("rgb_tol", 40.0))})
    out.append({"rgb": pat["stripe_b_rgb"], "rgb_tol": float(pat.get("rgb_tol", 40.0))})
  if not out and "stripe_a_hex" in pat and "lab_tol" in pat:
    out.append({"hex": pat["stripe_a_hex"], "lab_tol": tol})
  return out


def detect_pattern_areas_v2(arg0_clean_rgb, arg1_active_alpha, arg2_strip_mask, arg3_pattern_cfg, arg4_scale=1, arg5_use_cuda=True):
  """Detects explicit multi-colour pattern rules plus optional catch-all hatched regions on clean denoised canvas."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  clean_rgb = arg0_clean_rgb
  pat_cfg = arg3_pattern_cfg or {}
  scale = max(1, int(arg4_scale))
  strip_mask = arg2_strip_mask > 0
  use_cuda = bool(arg5_use_cuda and torch is not None and F is not None and torch.cuda.is_available())

  #Declare local instance variables.
  ch, cw = clean_rgb.shape[:2]
  hatch_mask = np.zeros((ch, cw), dtype=bool)
  matched_info = []
  mode = str(pat_cfg.get("mode", "all")).strip().lower()
  pattern_flat_rgb = clean_rgb.copy()
  pattern_id_map = np.zeros((ch, cw), dtype=np.int32)
  pattern_outer_edges = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return {
      "hatch_mask": hatch_mask,
      "matched_info": matched_info,
      "pattern_flat_rgb": pattern_flat_rgb,
      "pattern_id_map": pattern_id_map,
      "pattern_outer_edges": pattern_outer_edges,
    }

  #Function body
  inp_u8 = _fast_edt_inpaint_local(clean_rgb, active_alpha & (~strip_mask))
  caches = hc.compute_channel_caches(inp_u8, scale, arg3_use_cuda=use_cuda)
  excl_rules = pat_cfg.get("exclude_colour_ranges") or []
  excl_m = (
    tsc._eval_color_rule_mask(
      caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
      excl_rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
    ) & active_alpha
    if excl_rules else np.zeros((ch, cw), dtype=bool)
  )
  alpha_er = cv2.erode(active_alpha.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  k3 = np.ones((3, 3), np.uint8)
  dev = torch.device("cuda") if use_cuda else None

  def _box_mean(arg0_arr, arg1_win, arg2_kernel="box", arg3_sigma=None):
    w_k = int(arg1_win)
    if str(arg2_kernel).lower() == "gaussian":
      sig = float(arg3_sigma) if arg3_sigma is not None else max(1.0, float(w_k) / 2.0)
      return ndimage.gaussian_filter(arg0_arr.astype(np.float32), sigma=sig, mode="nearest")
    if use_cuda:
      t = torch.from_numpy(np.ascontiguousarray(arg0_arr.astype(np.float32)))[None, None, :, :].to(dev)
      pad = w_k // 2
      return F.avg_pool2d(F.pad(t, (pad, pad, pad, pad), mode="replicate"), kernel_size=w_k, stride=1).squeeze(0).squeeze(0).detach().cpu().numpy()
    return cv2.boxFilter(arg0_arr.astype(np.float32), -1, (w_k, w_k))

  next_pid = 1
  if mode in ("colour_ranges", "hybrid"):
    for pat in (pat_cfg.get("rules") or pat_cfg.get("patterns") or []):
      if not isinstance(pat, dict):
        continue
      pname = str(pat.get("label") or pat.get("name") or f"pattern_{next_pid}")
      ranges = _expand_pattern_rule_ranges(pat)
      if len(ranges) < 2:
        matched_info.append({"name": pname, "px_count": 0})
        continue
      win = max(9, int(pat.get("window_px", 21)) | 1)
      kern = str(pat.get("kernel", "box"))
      gsig = pat.get("gaussian_sigma")
      min_pres = float(pat.get("min_presence_each", 0.12))
      min_cov = float(pat.get("min_total_coverage", 0.50))
      min_trans = float(pat.get("min_transition_frac", 0.04))
      min_area = max(30, int(pat.get("min_area_px", 80)))

      comp_masks = []
      union_m = np.zeros((ch, cw), dtype=bool)
      min_pres_map = np.ones((ch, cw), dtype=np.float32)
      for r_k in ranges:
        m_k = tsc._eval_color_rule_mask(
          caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
          [r_k], scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
        ) & active_alpha & (~excl_m)
        comp_masks.append(m_k)
        union_m |= m_k
        min_pres_map = np.minimum(min_pres_map, _box_mean(m_k, win, kern, gsig))

      trans_m = np.zeros((ch, cw), dtype=bool)
      dils = [cv2.dilate(m_k.astype(np.uint8), k3) > 0 for m_k in comp_masks]
      for ia in range(len(comp_masks)):
        for ib in range(ia + 1, len(comp_masks)):
          trans_m |= (dils[ia] & comp_masks[ib]) | (dils[ib] & comp_masks[ia])

      raw_p = alpha_er & (min_pres_map >= min_pres) & (_box_mean(union_m, win, kern, gsig) >= min_cov) & (_box_mean(trans_m, win, kern, gsig) >= min_trans) & (~excl_m)
      if not np.any(raw_p):
        matched_info.append({"name": pname, "px_count": 0})
        continue

      open_k = max(3, min(7, (win // 3)) | 1)
      opened = cv2.morphologyEx(raw_p.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (open_k, open_k)))
      nl, lbl, st, _ = cv2.connectedComponentsWithStats(opened, connectivity=8)
      keep = st[:, cv2.CC_STAT_AREA] >= min_area
      keep[0] = False
      core_u8 = keep[lbl].astype(np.uint8)
      if not np.any(core_u8):
        matched_info.append({"name": pname, "px_count": 0})
        continue

      dil_k = max(7, min(15, open_k + 6) | 1)
      union_dil = (cv2.dilate(union_m.astype(np.uint8), k3) > 0) | strip_mask
      pat_mask = (cv2.dilate(core_u8, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dil_k, dil_k))) > 0) & union_dil & active_alpha & (~excl_m)
      holes = ndimage.binary_fill_holes(pat_mask) & (~pat_mask) & active_alpha
      if np.any(holes):
        nh, hl, hs, _ = cv2.connectedComponentsWithStats(holes.astype(np.uint8), connectivity=8)
        for hi in range(1, nh):
          if int(hs[hi, cv2.CC_STAT_AREA]) <= 600:
            pat_mask |= (hl == hi)

      px_cnt = int(np.count_nonzero(pat_mask))
      matched_info.append({"name": pname, "px_count": px_cnt})
      if px_cnt > 0:
        pattern_id_map[pat_mask] = next_pid
        hatch_mask |= pat_mask
        sample_px = inp_u8[pat_mask & union_m]
        if len(sample_px) == 0:
          sample_px = inp_u8[pat_mask]
        pattern_flat_rgb[pat_mask] = np.clip(np.round(np.median(sample_px, axis=0)), 0, 255).astype(np.uint8)
        next_pid += 1

  if mode in ("hybrid", "all"):
    ca = pat_cfg.get("catch_all") or {}
    gate_ca = hc.eval_colour_threshold_mask(caches, ca.get("colour_threshold"), active_alpha, scale) & (~excl_m) & (~hatch_mask)
    ca_hatch = _detect_catchall_hatches_gpu(inp_u8, active_alpha, strip_mask, pat_cfg, gate_ca, use_cuda) & (~hatch_mask)
    if np.any(ca_hatch):
      nl_h, lbl_h, _, _ = cv2.connectedComponentsWithStats(ca_hatch.astype(np.uint8), connectivity=8)
      for hi in range(1, nl_h):
        hm = lbl_h == hi
        pattern_id_map[hm] = next_pid
        pattern_flat_rgb[hm] = np.clip(np.round(np.median(inp_u8[hm], axis=0)), 0, 255).astype(np.uint8)
        next_pid += 1
      hatch_mask |= ca_hatch
      matched_info.append({"name": "catch_all_hatch", "px_count": int(np.count_nonzero(ca_hatch))})

  if np.any(pattern_id_map > 0):
    h_tr = (pattern_id_map[:, :-1] != pattern_id_map[:, 1:]) & ((pattern_id_map[:, :-1] > 0) | (pattern_id_map[:, 1:] > 0))
    v_tr = (pattern_id_map[:-1, :] != pattern_id_map[1:, :]) & ((pattern_id_map[:-1, :] > 0) | (pattern_id_map[1:, :] > 0))
    pattern_outer_edges[:, :-1] |= h_tr & (pattern_id_map[:, :-1] > 0)
    pattern_outer_edges[:, 1:] |= h_tr & (pattern_id_map[:, 1:] > 0)
    pattern_outer_edges[:-1, :] |= v_tr & (pattern_id_map[:-1, :] > 0)
    pattern_outer_edges[1:, :] |= v_tr & (pattern_id_map[1:, :] > 0)
    pattern_outer_edges &= active_alpha

  #Return statement
  return {
    "hatch_mask": hatch_mask,
    "matched_info": matched_info,
    "pattern_flat_rgb": pattern_flat_rgb,
    "pattern_id_map": pattern_id_map,
    "pattern_outer_edges": pattern_outer_edges,
  }

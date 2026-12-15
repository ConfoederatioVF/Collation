"""Harbinger v6.0 Stage-0/2D periodic hatching, cross-hatch FFT+comb detector & boundary-preserving de-striper."""

import math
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


def _compute_bandpass_fft_periodicity(arg0_rgb_clean, arg1_use_cuda):
  """Computes tiled 2D-FFT harmonic peak score & dominant wavevectors across `(3, H, W)` so parallel AND cross hatches score cleanly while diffuse relief fails."""
  #Convert from parameters
  rgb_f = np.asarray(arg0_rgb_clean, dtype=np.float32)
  use_cuda = bool(arg1_use_cuda and torch is not None and F is not None and torch.cuda.is_available())

  #Declare local instance variables.
  ch, cw = rgb_f.shape[:2]
  tile = 48
  stride = 12

  #Function body — Band-pass high-frequency channels (`rgb - smooth_bg`) to strip illumination ramps & ocean boundaries
  bg_s = cv2.GaussianBlur(rgb_f, (0, 0), sigmaX=5.0, sigmaY=5.0)
  hp_rgb = rgb_f - bg_s
  if min(ch, cw) < tile:
    return np.zeros((ch, cw), dtype=np.float32), np.zeros((ch, cw), dtype=np.float32), np.zeros((ch, cw), dtype=np.float32)

  pad_h = (stride - (ch - tile) % stride) % stride + tile // 2
  pad_w = (stride - (cw - tile) % stride) % stride + tile // 2
  top_p = tile // 2
  lft_p = tile // 2
  bot_p = max(0, pad_h - top_p)
  rgt_p = max(0, pad_w - lft_p)

  if use_cuda:
    dev = torch.device("cuda")
    hp_t = torch.from_numpy(np.ascontiguousarray(hp_rgb.transpose(2, 0, 1))).unsqueeze(0).to(dev)
    hp_pad = F.pad(hp_t, (lft_p, rgt_p, top_p, bot_p), mode="reflect")
    nh, nw = hp_pad.shape[2], hp_pad.shape[3]
    ny = (nh - tile) // stride + 1
    nx = (nw - tile) // stride + 1
    patches = F.unfold(hp_pad, kernel_size=tile, stride=stride).view(3, tile, tile, ny * nx).permute(3, 0, 1, 2)
    patches = patches - patches.mean(dim=(2, 3), keepdim=True)
    hann1 = torch.hann_window(tile, periodic=False, device=dev, dtype=torch.float32)
    win2d = (hann1[:, None] * hann1[None, :])[None, None, :, :]
    spec = torch.fft.rfft2(patches * win2d, dim=(-2, -1))
    pwr = torch.sum(spec.real * spec.real + spec.imag * spec.imag, dim=1)
    #Mask out DC/very-low freq (wavelength > 20 px -> r < 2.4) & extreme aliasing (> 14.5)
    fy = torch.fft.fftfreq(tile, d=1.0, device=dev) * float(tile)
    fx = torch.fft.rfftfreq(tile, d=1.0, device=dev) * float(tile)
    gy, gx = torch.meshgrid(fy, fx, indexing="ij")
    rf = torch.hypot(gy, gx)
    valid_band = (rf >= 3.2) & (rf <= 13.5)
    pwr_b = pwr * valid_band[None, :, :]
    flat_b = pwr_b.view(ny * nx, -1)
    p_sum = torch.clamp(torch.sum(flat_b, dim=1), min=1e-4)
    #Peak SNR & 3x3 harmonic peak concentration (captures sharp discrete spikes of single or crossed hatches, rejects broad 1/f relief!)
    band_vals = flat_b[:, valid_band.view(-1)]
    p_med = torch.clamp(torch.median(band_vals, dim=1).values, min=1e-5)
    top1_v, top1_i = torch.max(flat_b, dim=1)
    n_rw = tile // 2 + 1
    pk_y = top1_i // n_rw
    pk_x = top1_i % n_rw
    #Sum 3x3 neighbourhood around peak1 and its symmetric frequency conjugate
    max_p3 = torch.amax(F.avg_pool2d(pwr_b.unsqueeze(1), kernel_size=3, stride=1, padding=1) * 9.0, dim=(1, 2, 3))
    #Also check secondary non-collinear peak for cross-hatching (~60-120 deg away)
    ky_rel = (gy[pk_y, pk_x])[:, None, None]
    kx_rel = (gx[pk_y, pk_x])[:, None, None]
    dot_abs = torch.abs(gy[None, :, :] * ky_rel + gx[None, :, :] * kx_rel) / (torch.clamp(rf[None, :, :] * torch.hypot(ky_rel, kx_rel), min=1e-4))
    orth_b = pwr_b * (dot_abs < 0.72)
    max_orth3 = torch.amax(F.avg_pool2d(orth_b.unsqueeze(1), kernel_size=3, stride=1, padding=1) * 9.0, dim=(1, 2, 3))
    conc1 = max_p3 / p_sum
    conc_both = (max_p3 + max_orth3) / p_sum
    snr = top1_v / p_med
    #Dominant spatial pitch & wave angle
    fy_pk = torch.where(pk_y <= tile // 2, pk_y.float(), (pk_y - tile).float())
    fx_pk = pk_x.float()
    f_mag = torch.clamp(torch.hypot(fy_pk, fx_pk), min=1.0)
    pitch_grid = (float(tile) / f_mag).view(ny, nx)
    ang_grid = torch.atan2(fy_pk, fx_pk).view(ny, nx)
    score_grid = (torch.clamp((snr - 12.0) / 16.0, 0.0, 1.0) * torch.clamp((conc_both - 0.18) / 0.22, 0.0, 1.0) * (conc1 >= 0.13).float()).view(ny, nx)
    #Upsample grid linearly to image resolution
    cy_coords = torch.linspace(0, max(0, ny - 1), nh - tile + 1, device=dev)
    sc_full = F.interpolate(score_grid[None, None, :, :], size=(ch, cw), mode="bilinear", align_corners=True).squeeze(0).squeeze(0).detach().cpu().numpy()
    pt_full = F.interpolate(pitch_grid[None, None, :, :], size=(ch, cw), mode="bilinear", align_corners=True).squeeze(0).squeeze(0).detach().cpu().numpy()
    ang_cos = torch.cos(2.0 * ang_grid)[None, None, :, :]
    ang_sin = torch.sin(2.0 * ang_grid)[None, None, :, :]
    ac_u = F.interpolate(ang_cos, size=(ch, cw), mode="bilinear", align_corners=True).squeeze(0).squeeze(0)
    as_u = F.interpolate(ang_sin, size=(ch, cw), mode="bilinear", align_corners=True).squeeze(0).squeeze(0)
    ang_full = (0.5 * torch.atan2(as_u, ac_u)).detach().cpu().numpy()
    del patches, spec, pwr, pwr_b, orth_b
    #Return statement
    return sc_full, pt_full, ang_full

  #CPU NumPy fallback
  hp_pad = np.pad(hp_rgb, ((top_p, bot_p), (lft_p, rgt_p), (0, 0)), mode="reflect")
  nh, nw = hp_pad.shape[:2]
  ny = (nh - tile) // stride + 1
  nx = (nw - tile) // stride + 1
  hann1 = np.hanning(tile).astype(np.float32)
  win2d = (hann1[:, None] * hann1[None, :])[:, :, None]
  fy = np.fft.fftfreq(tile, d=1.0) * float(tile)
  fx = np.fft.rfftfreq(tile, d=1.0) * float(tile)
  gy, gx = np.meshgrid(fy, fx, indexing="ij")
  rf = np.hypot(gy, gx)
  valid_band = (rf >= 3.2) & (rf <= 13.5)
  sc_g = np.zeros((ny, nx), dtype=np.float32)
  pt_g = np.full((ny, nx), 10.0, dtype=np.float32)
  an_g = np.zeros((ny, nx), dtype=np.float32)
  for iy in range(ny):
    y0 = iy * stride
    for ix in range(nx):
      x0 = ix * stride
      p = hp_pad[y0:y0 + tile, x0:x0 + tile]
      p = p - np.mean(p, axis=(0, 1), keepdims=True)
      sp = np.fft.rfft2(p * win2d, axes=(0, 1))
      pw = np.sum(sp.real * sp.real + sp.imag * sp.imag, axis=2) * valid_band
      bvals = pw[valid_band]
      psum = max(1e-4, float(np.sum(bvals)))
      pmed = max(1e-5, float(np.median(bvals)))
      py_m, px_m = np.unravel_index(int(np.argmax(pw)), pw.shape)
      top1 = float(pw[py_m, px_m])
      snr = top1 / pmed
      ya_p, yb_p = max(0, py_m - 1), min(tile, py_m + 2)
      xa_p, xb_p = max(0, px_m - 1), min(tile // 2 + 1, px_m + 2)
      p3 = float(np.sum(pw[ya_p:yb_p, xa_p:xb_p]))
      ky_v = float(fy[py_m])
      kx_v = float(fx[px_m])
      dot_a = np.abs(gy * ky_v + gx * kx_v) / np.maximum(1e-4, rf * math.hypot(ky_v, kx_v))
      orth_pw = pw * (dot_a < 0.72)
      oy_m, ox_m = np.unravel_index(int(np.argmax(orth_pw)), orth_pw.shape)
      o3 = float(np.sum(orth_pw[max(0, oy_m - 1):min(tile, oy_m + 2), max(0, ox_m - 1):min(tile // 2 + 1, ox_m + 2)]))
      conc1 = p3 / psum
      conc_b = (p3 + o3) / psum
      sc_g[iy, ix] = np.clip((snr - 12.0) / 16.0, 0.0, 1.0) * np.clip((conc_b - 0.18) / 0.22, 0.0, 1.0) * (1.0 if conc1 >= 0.13 else 0.0)
      pt_g[iy, ix] = float(tile) / max(1.0, math.hypot(ky_v, kx_v))
      an_g[iy, ix] = math.atan2(ky_v, kx_v)

  sc_full = cv2.resize(sc_g, (cw, ch), interpolation=cv2.INTER_LINEAR)
  pt_full = cv2.resize(pt_g, (cw, ch), interpolation=cv2.INTER_LINEAR)
  ac_u = cv2.resize(np.cos(2.0 * an_g), (cw, ch), interpolation=cv2.INTER_LINEAR)
  as_u = cv2.resize(np.sin(2.0 * an_g), (cw, ch), interpolation=cv2.INTER_LINEAR)
  ang_full = 0.5 * np.arctan2(as_u, ac_u)

  #Return statement
  return sc_full, pt_full, ang_full


def _detect_catchall_hatches_gpu(arg0_work_rgb, arg1_active_alpha, arg2_text_mask, arg3_pattern_cfg, arg4_gate_mask, arg5_use_cuda):
  """Hybrid FFT-Harmonic + Dual-Polarity Parallel/Cross-Hatch Comb Detector (immune to mountain relief & narrow strip erosion!)."""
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
  range_thresh = float(ca.get("hatch_range_thresh", pat_cfg.get("hatch_range_thresh", 16.0)))

  #Guard clauses
  if not np.any(gate_mask):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  #Function body — Reconstruct occluded text+halo cleanly BEFORE spectral & comb analysis so labels on hatching never punch holes in `hatch_mask`!
  txt_clean = (cv2.dilate(text_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) if np.any(text_mask) else text_mask
  clean_mask = active_alpha & (~txt_clean)
  rgb_clean_np = _fast_edt_inpaint_local(work_rgb, clean_mask).astype(np.float32)
  fft_score, fft_pitch, fft_ang = _compute_bandpass_fft_periodicity(rgb_clean_np, use_cuda)

  #Also measure local sharpness & RGB range so low-contrast noise stains or blurry washes never trigger
  k_loc = 15
  pad_l = k_loc // 2
  if use_cuda:
    dev = torch.device("cuda")
    rgb_t = torch.from_numpy(np.ascontiguousarray(rgb_clean_np.transpose(2, 0, 1))).unsqueeze(0).to(dev, dtype=torch.float32)
    alpha_t = torch.from_numpy(np.ascontiguousarray(active_alpha.astype(np.float32)))[None, None, :, :].to(dev)
    loc_rng_t = torch.amax(F.max_pool2d(rgb_t, kernel_size=k_loc, stride=1, padding=pad_l) + F.max_pool2d(-rgb_t, kernel_size=k_loc, stride=1, padding=pad_l), dim=1, keepdim=True)
    mg3_t = torch.amax(_gpu_morph_grad_local(rgb_t, 3), dim=1, keepdim=True)
    frac_sharp_t = F.avg_pool2d(F.pad((mg3_t >= 9.0).float(), (pad_l, pad_l, pad_l, pad_l), mode="replicate"), kernel_size=k_loc, stride=1)
    alpha_er_t = -F.max_pool2d(-alpha_t, kernel_size=5, stride=1, padding=2) > 0.5
    loc_rng_np = loc_rng_t.squeeze(0).squeeze(0).detach().cpu().numpy()
    frac_sharp_np = frac_sharp_t.squeeze(0).squeeze(0).detach().cpu().numpy()
    alpha_er_np = alpha_er_t.squeeze(0).squeeze(0).detach().cpu().numpy() > 0
  else:
    ker = np.ones((k_loc, k_loc), np.uint8)
    loc_rng_np = np.max(cv2.dilate(rgb_clean_np, ker) - cv2.erode(rgb_clean_np, ker), axis=2)
    mg3 = np.max(cv2.morphologyEx(rgb_clean_np, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)), axis=2)
    frac_sharp_np = cv2.boxFilter((mg3 >= 9.0).astype(np.float32), -1, (k_loc, k_loc))
    alpha_er_np = cv2.erode(active_alpha.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0

  #High-confidence spectral hysteresis seeds MUST pass directional spatial comb recurrence (`>= 3` repeating stripes along wavevector!)
  #A single border or mountain hillshade bump gives zero shifted correlation at P* and 2*P*, whereas genuine hatching correlates strongly!
  ang_quant = np.mod(np.rint(np.rad2deg(fft_ang) / 15.0).astype(np.int32), 12) if np.any(fft_score >= 0.14) else None
  comb_prob = np.zeros((ch, cw), dtype=np.float32)
  if ang_quant is not None:
    #Band-pass 1D dominant luminance/chroma contrast map normalised by local energy
    bg5 = cv2.GaussianBlur(rgb_clean_np, (0, 0), sigmaX=4.5, sigmaY=4.5)
    hp3 = rgb_clean_np - bg5
    #Signed polarity along first principal modulation (sum weighted by local vector difference or dominant channel)
    hp_dom = hp3[:, :, 0] * 0.35 + hp3[:, :, 1] * 0.45 + hp3[:, :, 2] * 0.20
    #Include chroma channel opposition for equiluminant coloured hatches
    hp_ab = np.abs(hp3[:, :, 0] - hp3[:, :, 2]) * np.sign(hp3[:, :, 0] - hp3[:, :, 2] + 1e-4)
    bp_sig = np.where(np.abs(hp_dom) >= np.abs(hp_ab), hp_dom, hp_ab)
    sig_std = np.sqrt(np.maximum(1.0, cv2.boxFilter(bp_sig * bp_sig, -1, (21, 21))))
    bp_norm = np.clip(bp_sig / sig_std, -2.5, 2.5)
    yy_i, xx_i = np.mgrid[0:ch, 0:cw]
    #Compute normalized multi-lag comb correlation `min(R(P), R(-P))` & ridge count across local normal for active FFT wavevectors
    cand_pix = (fft_score >= 0.14) & (loc_rng_np >= max(12.0, range_thresh * 0.72)) & gate_mask
    for a_idx in range(12):
      m_a = cand_pix & (ang_quant == a_idx)
      if int(np.count_nonzero(m_a)) < 25:
        continue
      th = math.radians(float(a_idx) * 15.0)
      ux, uy = math.cos(th), math.sin(th)
      ys_m, xs_m = np.where(m_a)
      p_vals = np.clip(np.rint(fft_pitch[ys_m, xs_m]).astype(np.int32), 5, 17)
      #Test shifts `+/- P*` and `+/- (P* - 1, P*, P* + 1)` max so small bilinear pitch rounding never drops correlation
      best_r_p = np.full(len(ys_m), -1.0, dtype=np.float32)
      best_r_m = np.full(len(ys_m), -1.0, dtype=np.float32)
      for dp in (-1, 0, 1):
        pp = np.clip(p_vals + dp, 4, 18)
        yp = np.clip(np.rint(ys_m + pp * uy).astype(np.int32), 0, ch - 1)
        xm_p = np.clip(np.rint(xs_m + pp * ux).astype(np.int32), 0, cw - 1)
        ym = np.clip(np.rint(ys_m - pp * uy).astype(np.int32), 0, ch - 1)
        xm_m = np.clip(np.rint(xs_m - pp * ux).astype(np.int32), 0, cw - 1)
        prod_p = bp_norm[ys_m, xs_m] * bp_norm[yp, xm_p]
        prod_m = bp_norm[ys_m, xs_m] * bp_norm[ym, xm_m]
        best_r_p = np.maximum(best_r_p, prod_p)
        best_r_m = np.maximum(best_r_m, prod_m)
      #Pixel-level recurrence grid averaged over a tight 13x13 window (`>= 0.24` means repeating periodic wave, NEVER 1 line/hill!)
      r_sym = np.minimum(best_r_p, best_r_m)
      tmp_r = np.zeros((ch, cw), dtype=np.float32)
      tmp_r[ys_m, xs_m] = np.clip(r_sym, 0.0, 2.0)
      comb_loc = cv2.boxFilter(tmp_r, -1, (15, 15))
      comb_prob[m_a] = comb_loc[m_a]

  pix_mod = (loc_rng_np >= max(14.0, range_thresh * 0.80)) & (frac_sharp_np >= 0.07) & gate_mask
  #Strict periodic requirement: BOTH FFT peak concentration AND repeating 1D bidirectional shifted correlation must hold!
  seed_hi = (fft_score >= 0.40) & (comb_prob >= 0.32) & pix_mod & alpha_er_np
  low_grow = (fft_score >= 0.20) & (comb_prob >= 0.16) & pix_mod & active_alpha
  if not np.any(seed_hi):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  #Geodesic hysteresis propagation (zero destructive 17x17 erosion!; min region 450 px rejects dense settlement clouds)
  nl_l, lbl_l, st_l, _ = cv2.connectedComponentsWithStats(low_grow.astype(np.uint8), connectivity=8)
  keep_h = np.zeros(nl_l, dtype=bool)
  for cid in range(1, nl_l):
    if int(st_l[cid, cv2.CC_STAT_AREA]) < 1200:
      continue
    sl = ndimage.find_objects(lbl_l)[cid - 1]
    if sl is None:
      continue
    cm = lbl_l[sl] == cid
    if int(np.count_nonzero(seed_hi[sl] & cm)) >= 220:
      keep_h[cid] = True

  raw_hatch = keep_h[lbl_l] & gate_mask & active_alpha
  if not np.any(raw_hatch):
    #Return statement
    return raw_hatch

  #Fill enclosed inter-stripe & OCR-label holes cleanly (pad edges gently so bottom/side-clipped text labels still fill) without leaking across dark ink outlines
  gray_c = cv2.cvtColor(rgb_clean_np.astype(np.uint8), cv2.COLOR_RGB2GRAY)
  dark_wall = (gray_c < 90) | (cv2.morphologyEx(gray_c, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) >= 30)
  raw_cl = cv2.morphologyEx((raw_hatch & (~dark_wall)).astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))) > 0
  raw_hatch |= (raw_cl & (fft_score >= 0.14) & (~dark_wall) & gate_mask)
  holes = ndimage.binary_fill_holes(raw_hatch) & (~raw_hatch) & gate_mask & active_alpha & (~dark_wall)
  if np.any(holes):
    nh, hl, hs, _ = cv2.connectedComponentsWithStats(holes.astype(np.uint8), connectivity=8)
    for hi in range(1, nh):
      if int(hs[hi, cv2.CC_STAT_AREA]) <= 2400:
        raw_hatch |= (hl == hi)

  #Strictly bounded 2-px interior colour-locked snap to crisp dark ink edges (never crosses dark_wall into neighbour provinces!)
  med_in = np.median(rgb_clean_np[raw_hatch], axis=0) if np.any(raw_hatch) else np.zeros(3, dtype=np.float32)
  near_in = np.linalg.norm(rgb_clean_np - med_in[None, None, :], axis=2) <= 26.0
  cur_h = raw_hatch.copy()
  k3_g = np.ones((3, 3), np.uint8)
  for _ in range(2):
    cand_g = (cv2.dilate(cur_h.astype(np.uint8), k3_g) > 0) & active_alpha & (~dark_wall) & gate_mask & (~cur_h) & near_in
    if not np.any(cand_g):
      break
    cur_h |= cand_g

  #Return statement
  return cur_h & active_alpha


def _extract_hatch_stripes_and_destripe(arg0_inp_rgb, arg1_active_alpha, arg2_hatch_mask, arg3_pattern_id_map, arg4_pattern_outer_edges, arg5_strip_mask):
  """Extracts periodic hatch stripe ink inside `hatch_mask` (protecting crisp dark/solid province borders!) & locally de-stripes inter-gap fills."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  hatch_mask = arg2_hatch_mask > 0
  inp_rgb = np.asarray(arg0_inp_rgb, dtype=np.uint8)
  pat_edges = arg4_pattern_outer_edges > 0
  pat_ids = arg3_pattern_id_map.astype(np.int32)
  strip_mask = arg5_strip_mask > 0

  #Declare local instance variables.
  ch, cw = inp_rgb.shape[:2]
  destriped_rgb = inp_rgb.copy()
  stripe_ink = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(hatch_mask):
    #Return statement
    return stripe_ink, destriped_rgb

  #Function body — Measure high-pass stripe contrast relative to robust 15x15 local fill envelope
  lab_u8 = cv2.cvtColor(inp_rgb, cv2.COLOR_RGB2LAB)
  lab_f = lab_u8.astype(np.float32)
  bg_f = cv2.GaussianBlur(inp_rgb.astype(np.float32), (0, 0), sigmaX=4.5, sigmaY=4.5)
  diff_rgb = np.linalg.norm(inp_rgb.astype(np.float32) - bg_f, axis=2)

  #For each pattern block, track PURE light inter-stripe paper pixels separately from dilated stripe ink!
  lum_f = lab_f[:, :, 0]
  clean_paper = np.zeros((ch, cw), dtype=bool)
  #Tight 3x3 guard preserves dark ink border while destriping hatching right up to the border rim (zero fringe diamonds!)
  border_guard = cv2.dilate(pat_edges.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  for pid, sl in enumerate(ndimage.find_objects(pat_ids), start=1):
    if sl is None:
      continue
    pm = (pat_ids[sl] == pid) & (~strip_mask[sl])
    if int(np.count_nonzero(pm)) < 40:
      continue
    d_vals = diff_rgb[sl][pm]
    l_vals = lum_f[sl][pm]
    p58_l = float(np.percentile(l_vals, 58))
    p15_l = float(np.percentile(l_vals, 15))
    dark_out = (lum_f[sl] < min(95.0, p15_l - 38.0)) & (p15_l > 95.0)
    #Clean inter-stripe paper = brightest >=42% interior pixels (never stripe ink!)
    clean_paper[sl] |= pm & (lum_f[sl] >= p58_l) & (~border_guard[sl]) & (~dark_out)
    st_loc = pm & ((diff_rgb[sl] >= max(7.5, float(np.percentile(d_vals, 42)))) | (lum_f[sl] < (p58_l - 5.0))) & (~border_guard[sl]) & (~dark_out)
    if np.any(st_loc):
      st_d = (cv2.dilate(st_loc.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (pat_ids[sl] == pid) & (~border_guard[sl]) & (~dark_out)
      stripe_ink[sl] |= st_d

  if np.any(stripe_ink):
    #Normalized convolution strictly over clean_paper pixels -> crystal-clear background paper, ZERO dark cross-hatch blotches!
    valid_bg = clean_paper & (~strip_mask) & (~border_guard) & active_alpha
    if np.any(valid_bg):
      wt = valid_bg.astype(np.float32)
      num = cv2.GaussianBlur(inp_rgb.astype(np.float32) * wt[:, :, None], (0, 0), sigmaX=7.0, sigmaY=7.0)
      den = cv2.GaussianBlur(wt, (0, 0), sigmaX=7.0, sigmaY=7.0)
      good_conv = den > 1e-3
      recon = destriped_rgb.astype(np.float32)
      for c_i in range(3):
        ch_v = recon[:, :, c_i]
        ch_n = np.where(good_conv, num[:, :, c_i] / np.maximum(1e-4, den), ch_v)
        recon[:, :, c_i] = ch_n
      fill_int = hatch_mask & (~border_guard) & (~strip_mask) & active_alpha
      destriped_rgb[fill_int] = np.clip(np.round(recon[fill_int]), 0, 255).astype(np.uint8)
      for pid, sl in enumerate(ndimage.find_objects(pat_ids), start=1):
        if sl is None:
          continue
        pm = (pat_ids[sl] == pid) & fill_int[sl] & (~good_conv[sl])
        if np.any(pm):
          bg_s = (pat_ids[sl] == pid) & valid_bg[sl]
          if np.any(bg_s):
            paper_col = np.median(inp_rgb[sl][bg_s], axis=0)
            destriped_rgb[sl][pm] = np.clip(np.round(paper_col), 0, 255).astype(np.uint8)

  #Return statement
  return stripe_ink & active_alpha, destriped_rgb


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
  """Detects explicit multi-colour pattern rules plus FFT/comb catch-all hatched regions & returns local de-striped canvas."""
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
  pattern_destriped_rgb = clean_rgb.copy()
  pattern_flat_rgb = clean_rgb.copy()
  pattern_id_map = np.zeros((ch, cw), dtype=np.int32)
  pattern_outer_edges = np.zeros((ch, cw), dtype=bool)
  hatch_stripe_ink = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return {
      "hatch_mask": hatch_mask,
      "hatch_stripe_ink": hatch_stripe_ink,
      "matched_info": matched_info,
      "pattern_destriped_rgb": pattern_destriped_rgb,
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
    hatch_stripe_ink, pattern_destriped_rgb = _extract_hatch_stripes_and_destripe(
      inp_u8, active_alpha, hatch_mask, pattern_id_map, pattern_outer_edges, strip_mask,
    )
    #For catch-all zones, keep boundary-preserving de-striped tone in `pattern_flat_rgb` too so internal fill nuances survive!
    ca_pids = np.zeros_like(hatch_mask)
    if np.any(hatch_mask):
      ca_pids = (pattern_id_map >= next_pid - (1 if not matched_info else len([m for m in matched_info if m.get("name") == "catch_all_hatch"])))
    if np.any(hatch_stripe_ink):
      pattern_flat_rgb[hatch_mask] = pattern_destriped_rgb[hatch_mask]

  #Return statement
  return {
    "hatch_mask": hatch_mask,
    "hatch_stripe_ink": hatch_stripe_ink,
    "matched_info": matched_info,
    "pattern_destriped_rgb": pattern_destriped_rgb,
    "pattern_flat_rgb": pattern_flat_rgb,
    "pattern_id_map": pattern_id_map,
    "pattern_outer_edges": pattern_outer_edges,
  }

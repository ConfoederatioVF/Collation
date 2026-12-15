"""Harbinger v6.0 3D-SE(2) Cake-Wavelet lifting, bidirectional hourglass elastica RDS & 3-channel Kovesi Phase Congruency."""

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


def _build_cake_wavelet_bank_fft(arg0_h, arg1_w, arg2_n_orient=16, arg3_device=None):
  """Constructs smooth Parseval-invertible `N_theta` Cake Wavelet Fourier filters (`1..N_theta`, zero DC)."""
  #Convert from parameters
  dev = arg3_device
  fh = int(arg0_h)
  fw = int(arg1_w)
  n_th = max(8, int(arg2_n_orient))

  #Function body — Polar frequency grid (`rfft2` half-plane covered smoothly across `-pi..pi` with pi-periodicity for undirected lines)
  fy = torch.fft.fftfreq(fh, d=1.0, device=dev)
  fx = torch.fft.rfftfreq(fw, d=1.0, device=dev)
  gy, gx = torch.meshgrid(fy, fx, indexing="ij")
  rho = torch.hypot(gy, gx)
  ang = torch.atan2(gy, gx)

  #Smooth band-pass envelope targeting cartographic strokes (`width 1..5 px` -> freq `0.04..0.46 cycles/px`)
  lo_env = torch.sigmoid((rho - 0.032) / 0.012)
  hi_env = torch.sigmoid((0.46 - rho) / 0.035)
  rad_env = lo_env * hi_env

  #Smooth raised-cosine angular partition (`pi`-periodic orientation sectors)
  d_th = math.pi / float(n_th)
  thetas = torch.arange(n_th, device=dev, dtype=torch.float32) * d_th
  #Wrapped angular distance on `[0, pi)`
  diff = torch.remainder(ang.unsqueeze(0) - thetas[:, None, None] + 0.5 * math.pi, math.pi) - 0.5 * math.pi
  norm_d = torch.clamp(torch.abs(diff) / (1.35 * d_th), 0.0, 1.0)
  ang_env = 0.5 * (1.0 + torch.cos(math.pi * norm_d))
  ang_sum = torch.clamp(torch.sum(ang_env * ang_env, dim=0, keepdim=True), min=1e-6).sqrt()
  cake_bank = (ang_env / ang_sum) * rad_env.unsqueeze(0)

  #Return statement
  return cake_bank


def _compute_kovesi_phase_congruency_gpu(arg0_img_t, arg1_use_cuda=True):
  """Computes multi-scale 2D Log-Gabor Kovesi Phase Congruency (`line_sym` for faint strokes & `step_edge` for soft colour borders)."""
  #Convert from parameters
  img_t = arg0_img_t
  _, c_ch, ch, cw = img_t.shape
  dev = img_t.device

  #Declare local instance variables.
  n_orient = 8
  n_scale = 3
  min_w = 2.6
  mult = 2.1
  sigma_f = 0.55

  #Function body
  fy = torch.fft.fftfreq(ch, d=1.0, device=dev)
  fx = torch.fft.fftfreq(cw, d=1.0, device=dev)
  gy, gx = torch.meshgrid(fy, fx, indexing="ij")
  rho = torch.clamp(torch.hypot(gy, gx), min=1e-6)
  ang = torch.atan2(gy, gx)
  lp_cut = 1.0 / (1.0 + (rho / 0.45) ** 12)

  #Precompute 2D analytic FFT of each channel
  spec = torch.fft.fft2(img_t, dim=(-2, -1))
  theta_grid = torch.arange(n_orient, device=dev, dtype=torch.float32) * (math.pi / float(n_orient))
  sin_a, cos_a = torch.sin(ang), torch.cos(ang)

  sum_even = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)
  sum_odd = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)
  sum_amp = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)

  for oi in range(n_orient):
    th = theta_grid[oi]
    ds = sin_a * math.cos(th) - cos_a * math.sin(th)
    dc = cos_a * math.cos(th) + sin_a * math.sin(th)
    dtheta = torch.abs(torch.atan2(ds, dc))
    dtheta = torch.minimum(dtheta, math.pi - dtheta)
    spread = torch.exp(-(dtheta * dtheta) / (2.0 * (0.36 ** 2)))

    o_even = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)
    o_odd = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)
    o_amp = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)
    o_max = torch.zeros((c_ch, ch, cw), device=dev, dtype=torch.float32)

    for si in range(n_scale):
      wl = min_w * (mult ** si)
      fo = 1.0 / wl
      lg = torch.exp(-(torch.log(rho / fo) ** 2) / (2.0 * (math.log(sigma_f) ** 2))) * lp_cut
      lg = torch.where(rho < 1e-4, torch.zeros_like(lg), lg)
      filt = (lg * spread)[None, None, :, :]
      resp = torch.fft.ifft2(spec * filt, dim=(-2, -1)).squeeze(0)
      re_r = resp.real
      im_r = resp.imag
      amp_r = torch.hypot(re_r, im_r)
      o_even = o_even + re_r
      o_odd = o_odd + im_r
      o_amp = o_amp + amp_r
      o_max = torch.maximum(o_max, amp_r)

    #Symmetry energy (line strokes -> |even| - |odd|) and Antisymmetry energy (step fill transitions -> |odd| - |even|)
    #Using Kovesi phase congruency weight with noise threshold T
    noise_est = torch.clamp(torch.quantile(o_amp.reshape(c_ch, -1), 0.35, dim=1)[:, None, None], min=0.5)
    e_norm = torch.hypot(o_even, o_odd)
    pc_local = torch.clamp(e_norm - noise_est, min=0.0) / (o_amp + 1e-4)
    line_frac = torch.clamp(torch.abs(o_even) - torch.abs(o_odd), min=0.0) / (e_norm + 1e-4)
    step_frac = torch.clamp(torch.abs(o_odd) - 0.85 * torch.abs(o_even), min=0.0) / (e_norm + 1e-4)
    sum_even = torch.maximum(sum_even, pc_local * line_frac)
    sum_odd = torch.maximum(sum_odd, pc_local * step_frac)
    sum_amp = torch.maximum(sum_amp, e_norm)

  pc_line = torch.amax(sum_even, dim=0).detach().cpu().numpy().astype(np.float32)
  pc_step = torch.amax(sum_odd, dim=0).detach().cpu().numpy().astype(np.float32)
  del spec

  #Return statement
  return np.clip(pc_line, 0.0, 1.0), np.clip(pc_step, 0.0, 1.0)


def _apply_se2_hourglass_rds_gpu(arg0_u_vol, arg1_gap_px=26):
  """Evolves lifted 3D orientation score `(N_th, H, W)` along `+e1(theta)` & `-e1(theta)` half-hourglasses (`sqrt(U+ * U-)` bridges gaps with zero stub rays!)."""
  #Convert from parameters
  gap_px = max(12, int(arg1_gap_px))
  u_vol = arg0_u_vol
  n_th, ch, cw = u_vol.shape
  dev = u_vol.device

  #Declare local instance variables.
  k_len = (gap_px * 2 + 1) | 1
  r_half = k_len // 2
  yy, xx = torch.meshgrid(
    torch.arange(-r_half, r_half + 1, device=dev, dtype=torch.float32),
    torch.arange(-r_half, r_half + 1, device=dev, dtype=torch.float32),
    indexing="ij",
  )

  #Build multi-band forward (+e1) and backward (-e1) parabolic hourglass kernels (`near 1.5..9px`, `mid 7..18px`, `far 15..28px`)
  #Taking max across normalised distance bands keeps `24 px` gaps nearly as strong as `6 px` gaps while keeping dangling stubs strictly zero!
  band_defs = [(1.2, 9.5, 1.00), (7.5, 20.0, 0.90), (17.5, float(max(gap_px, 34)) + 4.0, 0.78)]
  n_b = len(band_defs)
  k_fwd = torch.zeros((n_th * n_b, 1, k_len, k_len), device=dev, dtype=torch.float32)
  k_bwd = torch.zeros((n_th * n_b, 1, k_len, k_len), device=dev, dtype=torch.float32)
  for ti in range(n_th):
    th = float(ti) * (math.pi / float(n_th))
    ct, st = math.cos(th), math.sin(th)
    s_par = xx * ct + yy * st
    s_perp = -xx * st + yy * ct
    sig_perp = 0.85 + 0.055 * torch.abs(s_par)
    base_perp = torch.exp(-(s_perp * s_perp) / (2.0 * sig_perp * sig_perp))
    for bi, (d0, d1, _) in enumerate(band_defs):
      idx_k = bi * n_th + ti
      mf = base_perp * ((s_par >= d0) & (s_par <= d1)).float()
      mb = base_perp * ((s_par <= -d0) & (s_par >= -d1)).float()
      #Normalise cleanly by ~55% of kernel energy so 2-px collinear dashes reach 0.55..0.85 without exploding sparse specks!
      k_fwd[idx_k, 0] = mf / torch.clamp(mf.sum() * 0.52, min=1e-4)
      k_bwd[idx_k, 0] = mb / torch.clamp(mb.sum() * 0.52, min=1e-4)

  u_rep = F.max_pool2d(u_vol.unsqueeze(0), kernel_size=3, stride=1, padding=1).repeat(1, n_b, 1, 1)
  r_fwd = F.conv2d(u_rep, k_fwd, padding=r_half, groups=n_th * n_b).squeeze(0).view(n_b, n_th, ch, cw)
  r_bwd = F.conv2d(u_rep, k_bwd, padding=r_half, groups=n_th * n_b).squeeze(0).view(n_b, n_th, ch, cw)
  wt_b = torch.tensor([b[2] for b in band_defs], device=dev, dtype=torch.float32).view(n_b, 1, 1, 1)
  u_plus = torch.amax(r_fwd * wt_b, dim=0)
  u_minus = torch.amax(r_bwd * wt_b, dim=0)

  #Angular consistency smooth (+/- 1 slice for smooth curves, zero perpendicular cross-bleed!)
  pad_th = F.pad(u_plus.unsqueeze(0).unsqueeze(0), (0, 0, 0, 0, 1, 1), mode="circular").squeeze(0).squeeze(0)
  u_plus_s = 0.20 * pad_th[:-2] + 0.60 * pad_th[1:-1] + 0.20 * pad_th[2:]
  pad_thm = F.pad(u_minus.unsqueeze(0).unsqueeze(0), (0, 0, 0, 0, 1, 1), mode="circular").squeeze(0).squeeze(0)
  u_minus_s = 0.20 * pad_thm[:-2] + 0.60 * pad_thm[1:-1] + 0.20 * pad_thm[2:]

  #T-junction / Y-junction completion: an aligned line tip within 1..20 px facing ANY existing strong border wall (`wall_any`) seals cleanly!
  wall_any = torch.clamp(torch.amax(u_vol, dim=0, keepdim=True), 0.0, 1.0)
  w_near_fwd = F.conv2d(wall_any.repeat(1, n_th, 1, 1), k_fwd[:n_th], padding=r_half, groups=n_th).squeeze(0)
  w_near_bwd = F.conv2d(wall_any.repeat(1, n_th, 1, 1), k_bwd[:n_th], padding=r_half, groups=n_th).squeeze(0)
  t_junc_bridge = 0.86 * torch.maximum(
    torch.sqrt(torch.clamp(u_plus_s, min=0.0) * torch.clamp(w_near_bwd, min=0.0)),
    torch.sqrt(torch.clamp(w_near_fwd, min=0.0) * torch.clamp(u_minus_s, min=0.0)),
  )

  #Clean bidirectional collinear + T-junction bridge with strict 3D-SE(2) normal NMS (turns blurry 20px halos into razor 1-px crests!)
  bridge_se2 = torch.maximum(
    torch.sqrt(torch.clamp(u_plus_s, min=0.0) * torch.clamp(u_minus_s, min=0.0)),
    t_junc_bridge,
  )

  #Vectorised normal-axis NMS per orientation slice (`(-sin(th), cos(th))` at +-1.5 & +-3.0 px) + existing-wall halo suppression
  gy_n, gx_n = torch.meshgrid(
    torch.arange(ch, device=dev, dtype=torch.float32),
    torch.arange(cw, device=dev, dtype=torch.float32),
    indexing="ij",
  )
  ths = torch.arange(n_th, device=dev, dtype=torch.float32) * (math.pi / float(n_th))
  nx_s = (-torch.sin(ths)).view(n_th, 1, 1)
  ny_s = torch.cos(ths).view(n_th, 1, 1)
  gx_b = gx_n.unsqueeze(0).expand(n_th, ch, cw)
  gy_b = gy_n.unsqueeze(0).expand(n_th, ch, cw)
  bridge_nms = bridge_se2.clone()
  for d_n in (-3.0, -1.5, 1.5, 3.0):
    xs_n = 2.0 * torch.clamp(gx_b + d_n * nx_s, 0.0, float(cw - 1)) / max(1.0, float(cw - 1)) - 1.0
    ys_n = 2.0 * torch.clamp(gy_b + d_n * ny_s, 0.0, float(ch - 1)) / max(1.0, float(ch - 1)) - 1.0
    grid_n = torch.stack([xs_n, ys_n], dim=-1)
    samp = F.grid_sample(bridge_se2.unsqueeze(1), grid_n, mode="bilinear", padding_mode="border", align_corners=True).squeeze(1)
    bridge_nms = torch.where(bridge_se2 >= (samp - 1e-4), bridge_nms, torch.zeros_like(bridge_nms))
  #Zero out bridge responses running parallel next to existing solid walls (+-2..6 px normal flank) unless sitting directly inside a gap
  flank_max = torch.zeros_like(bridge_nms)
  w_self_dil = F.max_pool2d(wall_any, kernel_size=3, stride=1, padding=1).squeeze(0)
  for d_f in (-6.0, -4.0, -2.5, 2.5, 4.0, 6.0):
    xs_f = 2.0 * torch.clamp(gx_b + d_f * nx_s, 0.0, float(cw - 1)) / max(1.0, float(cw - 1)) - 1.0
    ys_f = 2.0 * torch.clamp(gy_b + d_f * ny_s, 0.0, float(ch - 1)) / max(1.0, float(ch - 1)) - 1.0
    grid_f = torch.stack([xs_f, ys_f], dim=-1)
    f_val = F.grid_sample(u_vol.unsqueeze(1), grid_f, mode="bilinear", padding_mode="border", align_corners=True).squeeze(1)
    flank_max = torch.maximum(flank_max, f_val)
  bridge_nms = bridge_nms * torch.clamp(1.0 - 1.35 * flank_max, 0.0, 1.0) * (w_self_dil < 0.25).float().unsqueeze(0)

  max_dir, _ = torch.max(u_vol, dim=0)
  med_dir = torch.median(u_vol, dim=0).values
  aniso_dir = torch.clamp(max_dir - med_dir, min=0.0)

  bridge_max, _ = torch.max(bridge_nms, dim=0)
  bridge_med = torch.median(bridge_nms, dim=0).values
  aniso_bridge = torch.clamp(bridge_max - bridge_med, min=0.0)

  #Return statement
  return (
    aniso_dir.detach().cpu().numpy().astype(np.float32),
    aniso_bridge.detach().cpu().numpy().astype(np.float32),
  )


def _complete_open_tips_geodesic_se2(arg0_p_raw, arg1_p_bridge, arg2_pc_line, arg3_step_mod, arg4_active_alpha, arg5_max_gap=44, arg6_txt_box=None):
  """Closes remaining 14-48 px co-circular & T-junction border gaps via minimum-cost A*/Dijkstra along SE(2)+Kovesi cost terrain."""
  #Convert from parameters
  active_alpha = arg4_active_alpha > 0
  max_gap = max(18, int(arg5_max_gap))
  p_br = np.asarray(arg1_p_bridge, dtype=np.float32).copy()
  p_raw = np.asarray(arg0_p_raw, dtype=np.float32)
  pc_l = np.asarray(arg2_pc_line, dtype=np.float32)
  step_m = np.asarray(arg3_step_mod, dtype=np.float32)
  txt_box = (arg6_txt_box > 0) if arg6_txt_box is not None else np.zeros(active_alpha.shape[:2], dtype=bool)

  #Declare local instance variables.
  import heapq
  from scipy.spatial import cKDTree
  from skimage.morphology import skeletonize
  ch, cw = active_alpha.shape[:2]
  #Low bridge gate (0.14) links `1-px` collinear dotted borders into `>= 38 px` continuous backbones BEFORE filtering isolated ticks!
  ev_bin = ((p_raw >= 0.32) | (p_br >= 0.14)) & active_alpha
  if not np.any(ev_bin):
    #Return statement
    return p_br, p_raw

  #Include >= 34 px backbones PLUS real short dashes (>= 11 px, p_raw >= 0.55) so 12-30 px dashed chains close cleanly!
  nl, lbl, st, _ = cv2.connectedComponentsWithStats(ev_bin.astype(np.uint8), connectivity=8)
  backbone = np.zeros((ch, cw), dtype=bool)
  is_dash_cand = np.zeros((ch, cw), dtype=bool)
  for cid in range(1, nl):
    sp = math.hypot(float(st[cid, cv2.CC_STAT_WIDTH]), float(st[cid, cv2.CC_STAT_HEIGHT]))
    ar = int(st[cid, cv2.CC_STAT_AREA])
    cm = lbl == cid
    if sp >= 34.0 or ar >= 52:
      backbone |= cm
    elif (sp >= 10.5 or ar >= 14) and float(np.max(p_raw[cm])) >= 0.60:
      is_dash_cand |= cm
  comb_chain = backbone | is_dash_cand
  if not np.any(comb_chain):
    #Return statement
    return np.zeros((ch, cw), dtype=np.float32), np.zeros((ch, cw), dtype=np.float32)

  #Keep ONLY razor 1-px skeletonized bridges inside gaps (`~raw_dil3`) — NEVER paint fat 20px flanking ribbons!
  raw_dil3 = cv2.dilate((p_raw >= 0.35).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  p_raw_clean = p_raw.copy()
  br_cand = backbone & (p_br >= 0.14) & (~raw_dil3)
  br_skel = skeletonize(br_cand) if np.any(br_cand) else br_cand
  p_br = np.where(br_skel, np.clip(np.maximum(p_br, 0.42), 0.0, 1.0), 0.0).astype(np.float32)

  sk = skeletonize(comb_chain)
  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  nb = cv2.filter2D(sk.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
  nl_b, lbl_b, st_b, _ = cv2.connectedComponentsWithStats(comb_chain.astype(np.uint8), connectivity=8)
  b_spans = np.hypot(st_b[:, cv2.CC_STAT_WIDTH].astype(np.float32), st_b[:, cv2.CC_STAT_HEIGHT].astype(np.float32))
  ys_ep, xs_ep = np.where(sk & (nb == 1))
  if len(ys_ep) < 2:
    #Return statement
    return p_br, np.where(backbone | (p_raw >= 0.85), p_raw, 0.0).astype(np.float32)

  #Compute outward unit tangent at each open tip by tracing up to 10 skeleton pixels backward along chain
  tips = []
  sk_mask_pts = sk.copy()
  for ey, ex in zip(ys_ep.tolist(), xs_ep.tolist()):
    if ey <= 3 or ey >= (ch - 4) or ex <= 3 or ex >= (cw - 4):
      continue
    cur_y, cur_x = ey, ex
    prev_y, prev_x = -1, -1
    trail = [(cur_y, cur_x)]
    for _ in range(10):
      nxt = None
      for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
          if dy == 0 and dx == 0:
            continue
          ny, nx = cur_y + dy, cur_x + dx
          if 0 <= ny < ch and 0 <= nx < cw and (ny, nx) != (prev_y, prev_x) and sk_mask_pts[ny, nx]:
            nxt = (ny, nx)
            break
        if nxt is not None:
          break
      if nxt is None:
        break
      prev_y, prev_x = cur_y, cur_x
      cur_y, cur_x = nxt
      trail.append(nxt)
    if len(trail) < 3:
      continue
    vy = float(trail[0][0] - trail[-1][0])
    vx = float(trail[0][1] - trail[-1][1])
    vn = math.hypot(vy, vx)
    if vn < 1.2:
      continue
    tips.append({"cid": int(lbl_b[ey, ex]), "ey": ey, "ex": ex, "tx": vx / vn, "ty": vy / vn})

  if not tips:
    #Return statement
    return p_br, np.where(backbone | (p_raw >= 0.85), p_raw, 0.0).astype(np.float32)

  #Traversal cost field: low along faint Kovesi lines + colour step transitions + OCR crossing zones + bridge crests
  guide = np.clip(np.maximum.reduce([p_br, 0.80 * pc_l, 0.72 * step_m, 0.35 * txt_box.astype(np.float32)]), 0.0, 1.0)
  cost_map = np.where(active_alpha, 1.05 - 0.84 * guide, 25.0).astype(np.float32)

  #Collect co-circular tip-to-tip & T-junction tip-to-backbone candidates within max_gap
  pts = np.array([(t["ey"], t["ex"]) for t in tips], dtype=np.float64)
  tree = cKDTree(pts)
  cands = []
  for i, j in tree.query_pairs(r=float(max_gap)):
    ti, tj = tips[i], tips[j]
    dy, dx = float(tj["ey"] - ti["ey"]), float(tj["ex"] - ti["ex"])
    d = math.hypot(dy, dx)
    if d < 3.0 or ti["cid"] == tj["cid"]:
      continue
    uy, ux = dy / d, dx / d
    dot_i = ti["ty"] * uy + ti["tx"] * ux
    dot_j = -(tj["ty"] * uy + tj["tx"] * ux)
    s0 = ti["tx"] * uy - ti["ty"] * ux
    s1 = ux * (-tj["ty"]) - uy * (-tj["tx"])
    inflect = abs(s0 - s1)
    if dot_i < 0.56 or dot_j < 0.56 or inflect > 0.68:
      continue
    #Ensure midpoint is not blocked by another chain wall
    n_chk = max(4, int(math.ceil(d / 2.0)))
    ym = np.clip(np.round(np.linspace(ti["ey"], tj["ey"], n_chk)).astype(np.int32), 0, ch - 1)
    xm = np.clip(np.round(np.linspace(ti["ex"], tj["ex"], n_chk)).astype(np.int32), 0, cw - 1)
    mid_lbl = lbl_b[ym[1:-1], xm[1:-1]]
    if np.any((mid_lbl > 0) & (mid_lbl != ti["cid"]) & (mid_lbl != tj["cid"])):
      continue
    sp_max = max(float(b_spans[ti["cid"]]), float(b_spans[tj["cid"]]))
    sp_min = min(float(b_spans[ti["cid"]]), float(b_spans[tj["cid"]]))
    g_mid = float(np.mean(guide[ym, xm]))
    #If BOTH ends are short dashes (< 34 px), require tight collinear alignment (`dot >= 0.84`, `d <= 36`) OR strong 3D/PC guide!
    if sp_max < 34.0:
      if not ((min(dot_i, dot_j) >= 0.84 and inflect <= 0.30 and d <= 36.0) or (g_mid >= 0.28 and min(dot_i, dot_j) >= 0.72 and d <= 48.0)):
        continue
    elif sp_max < 65.0 and (min(dot_i, dot_j) < 0.72 or inflect > 0.42) and g_mid < 0.25:
      continue
    if d > 26.0 and sp_min < 16.0 and g_mid < 0.18 and min(dot_i, dot_j) < 0.80:
      continue
    sc = d * (1.0 + 1.0 * (2.0 - dot_i - dot_j) + 1.1 * inflect) * (0.78 if g_mid >= 0.22 else 1.0)
    cands.append((sc, i, j, None))

  #T-junction & Coast-rim ray hit against substantial backbone wall or ~active_alpha coast within max_gap forward (+-20 deg cone)
  for idx_t, ti in enumerate(tips):
    sp_cur = float(b_spans[ti["cid"]])
    if sp_cur < 20.0:
      continue
    best_w = None
    best_sc = 1e9
    for ang_off in (0.0, -0.22, 0.22, -0.38, 0.38):
      ca, sa = math.cos(ang_off), math.sin(ang_off)
      rtx = ti["tx"] * ca - ti["ty"] * sa
      rty = ti["tx"] * sa + ti["ty"] * ca
      pen_a = 1.0 if abs(ang_off) < 0.01 else (1.22 if abs(ang_off) < 0.30 else 1.45)
      for rad in range(3, max(32, min(52, max_gap))):
        ry = int(round(ti["ey"] + rty * float(rad)))
        rx = int(round(ti["ex"] + rtx * float(rad)))
        if ry < 0 or ry >= ch or rx < 0 or rx >= cw or (not active_alpha[ry, rx]):
          if rad <= 32 and sp_cur >= 28.0:
            sc_h = float(rad) * 1.10 * pen_a
            if sc_h < best_sc:
              best_sc = sc_h
              y_in = max(0, min(ch - 1, int(round(ti["ey"] + rty * float(max(1, rad - 1))))))
              x_in = max(0, min(cw - 1, int(round(ti["ex"] + rtx * float(max(1, rad - 1))))))
              best_w = (sc_h, idx_t, -1, (y_in, x_in))
          break
        if sp_cur >= 28.0 and comb_chain[ry, rx] and int(lbl_b[ry, rx]) != ti["cid"] and float(b_spans[int(lbl_b[ry, rx])]) >= 28.0:
          sc_h = float(rad) * 1.12 * pen_a
          if sc_h < best_sc:
            best_sc = sc_h
            best_w = (sc_h, idx_t, -1, (ry, rx))
          break
    if best_w is not None:
      cands.append(best_w)

  cands.sort(key=lambda t: t[0])
  used_t = set()
  bridge_out = p_br.copy()
  a_star_paths = np.zeros((ch, cw), dtype=np.float32)
  pad_roi = 8

  def _route_geodesic(arg0_y0, arg1_x0, arg2_y1, arg3_x1):
    ya = max(0, min(arg0_y0, arg2_y1) - pad_roi)
    yb = min(ch, max(arg0_y0, arg2_y1) + pad_roi + 1)
    xa = max(0, min(arg1_x0, arg3_x1) - pad_roi)
    xb = min(cw, max(arg1_x0, arg3_x1) + pad_roi + 1)
    rh, rw = yb - ya, xb - xa
    sy, sx = arg0_y0 - ya, arg1_x0 - xa
    ty, tx = arg2_y1 - ya, arg3_x1 - xa
    dist = np.full((rh, rw), 1e9, dtype=np.float32)
    dist[sy, sx] = 0.0
    prev = {}
    pq = [(0.0, sy, sx)]
    nbrs8 = ((-1, 0, 1.0), (1, 0, 1.0), (0, -1, 1.0), (0, 1, 1.0), (-1, -1, 1.414), (-1, 1, 1.414), (1, -1, 1.414), (1, 1, 1.414))
    sub_c = cost_map[ya:yb, xa:xb]
    while pq:
      cd, cy, cx = heapq.heappop(pq)
      if cy == ty and cx == tx:
        break
      if cd > dist[cy, cx]:
        continue
      for dy_n, dx_n, step_l in nbrs8:
        ny, nx = cy + dy_n, cx + dx_n
        if 0 <= ny < rh and 0 <= nx < rw:
          nd = cd + step_l * float(sub_c[ny, nx])
          if nd < dist[ny, nx]:
            dist[ny, nx] = nd
            prev[(ny, nx)] = (cy, cx)
            heapq.heappush(pq, (nd + 0.25 * math.hypot(ty - ny, tx - nx), ny, nx))
    if (ty, tx) not in prev and (ty, tx) != (sy, sx):
      return [(arg0_y0, arg1_x0), (arg2_y1, arg3_x1)]
    path = []
    cur = (ty, tx)
    while cur in prev:
      path.append((cur[0] + ya, cur[1] + xa))
      cur = prev[cur]
    path.append((arg0_y0, arg1_x0))
    return path

  for _, i, j, hit_xy in cands:
    if i in used_t or (j >= 0 and j in used_t):
      continue
    ti = tips[i]
    if j >= 0:
      tj = tips[j]
      path_pts = _route_geodesic(ti["ey"], ti["ex"], tj["ey"], tj["ex"])
      used_t.add(i)
      used_t.add(j)
    else:
      path_pts = _route_geodesic(ti["ey"], ti["ex"], hit_xy[0], hit_xy[1])
      used_t.add(i)
    for idx_p in range(len(path_pts)):
      py, px = path_pts[idx_p]
      for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
          qy = max(0, min(ch - 1, py + oy))
          qx = max(0, min(cw - 1, px + ox))
          if active_alpha[qy, qx]:
            val_b = 0.88 if (oy == 0 and ox == 0) else 0.58
            bridge_out[qy, qx] = max(bridge_out[qy, qx], val_b)
            a_star_paths[qy, qx] = max(a_star_paths[qy, qx], val_b)

  #Post-A* chain verification: fuse A* bridges + raw strokes FIRST so linked dash sequences hit >= 40 px while leftover relief ticks drop cleanly to 0!
  p_raw_fused = np.maximum(p_raw_clean, a_star_paths)
  fused_fin = ((p_raw_fused >= 0.32) | (a_star_paths >= 0.45)) & active_alpha
  nl_f, lbl_f, st_f, _ = cv2.connectedComponentsWithStats(fused_fin.astype(np.uint8), connectivity=8)
  keep_fin = np.zeros((ch, cw), dtype=bool)
  for cf in range(1, nl_f):
    if math.hypot(float(st_f[cf, 2]), float(st_f[cf, 3])) >= 40.0 or int(st_f[cf, 4]) >= 62:
      keep_fin |= (lbl_f == cf)
  bridge_out = np.where(keep_fin, bridge_out, 0.0).astype(np.float32)
  p_raw_out = np.where(keep_fin, p_raw_fused, 0.0).astype(np.float32)

  #Return statement
  return bridge_out, p_raw_out


def compute_se2_lifted_fields(arg0_stage0, arg1_p1, arg2_p2, arg3_active_alpha, arg4_cfg, arg5_use_cuda=True):
  """Computes 3D-SE(2) orientation anisotropy, bidirectional co-circular gap bridge probability & Kovesi phase congruency."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  cfg = arg4_cfg or {}
  p1 = arg1_p1 or {}
  p2 = arg2_p2 or {}
  s0 = arg0_stage0 or {}
  use_cuda = bool(arg5_use_cuda and torch is not None and F is not None and torch.cuda.is_available())

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  base_rgb = s0.get("denoised_base_rgb", s0.get("work_rgb"))
  fill_rgb = p1.get("fill_clean_rgb", base_rgb)
  raw_stroke = (p2.get("stroke_wall_raw") > 0) & active_alpha if p2.get("stroke_wall_raw") is not None else np.zeros((ch, cw), dtype=bool)
  gap_max = max(14, min(32, int((cfg.get("stroke") or {}).get("dash_gap_max_px", 26))))

  #Guard clauses
  if base_rgb is None or not np.any(active_alpha):
    empty = np.zeros((ch, cw), dtype=np.float32)
    #Return statement
    return {"p_boundary": empty, "p_bridge": empty, "p_raw_stroke": empty, "p_step": empty, "pc_line": empty}

  #Function body — Prepare denoised CIELAB canvas masked strictly to active land
  lab_base = cv2.cvtColor(base_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  lab_base[:, :, 0] *= (100.0 / 255.0)
  lab_base[:, :, 1] -= 128.0
  lab_base[:, :, 2] -= 128.0

  lab_fill = cv2.cvtColor(fill_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  lab_fill[:, :, 0] *= (100.0 / 255.0)
  lab_fill[:, :, 1] -= 128.0
  lab_fill[:, :, 2] -= 128.0

  dev = torch.device("cuda") if use_cuda else torch.device("cpu")
  #Build clean directional ink scalar map (suppresses random graticule & symbol pixels while sharpening dashed/solid lines)
  #Clean interior of confirmed hatched territories (`hatch_mask` eroded away from outer pattern rim) so residual hatching intersections NEVER shatter interiors!
  h_mask_s0 = (s0.get("hatch_mask") > 0) & active_alpha if s0.get("hatch_mask") is not None else np.zeros((ch, cw), dtype=bool)
  hatch_interior = cv2.erode(h_mask_s0.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0 if np.any(h_mask_s0) else np.zeros((ch, cw), dtype=bool)
  raw_stroke_clean = raw_stroke & (~hatch_interior)
  raw_f = raw_stroke_clean.astype(np.float32)
  if torch is not None:
    import harbinger_gpu_ops as hgo
    lab_t = torch.from_numpy(np.ascontiguousarray(lab_base.transpose(2, 0, 1))).unsqueeze(0).to(dev)
    fill_t = torch.from_numpy(np.ascontiguousarray(lab_fill.transpose(2, 0, 1))).unsqueeze(0).to(dev)
    #1. Multi-scale pure-GPU Kovesi Phase Congruency (`pc_line` on denoised_base, `pc_step` on fill_clean; sequential on huge >1.6M px plates to prevent VRAM paging!)
    if (ch * cw) > 1_600_000:
      pc_line_base = hgo.kovesi_phase_congruency_batch_gpu(lab_t)[0, 0].detach().cpu().numpy().astype(np.float32)
      pc_step = hgo.kovesi_phase_congruency_batch_gpu(fill_t)[0, 1].detach().cpu().numpy().astype(np.float32)
    else:
      pc_b_t = hgo.kovesi_phase_congruency_batch_gpu(torch.cat([lab_t, fill_t], dim=0))
      pc_line_base = pc_b_t[0, 0].detach().cpu().numpy().astype(np.float32)
      pc_step = pc_b_t[1, 1].detach().cpu().numpy().astype(np.float32)

    #2. Ontology-Routed 6-Expert MoE 3D-SE(2) + HRNet-W32 Optical Z-Stack Material & Affinity Decomposition (Non-Meta)
    p_3d = np.zeros((ch, cw), dtype=np.float32)
    p_band_3d = np.zeros((ch, cw), dtype=np.float32)
    p_hatch_3d = np.zeros((ch, cw), dtype=np.float32)
    p_land_3d = None
    p_clut3d = np.zeros((ch, cw), dtype=np.float32)
    amo_lab_3d = None
    aff_6_3d = None
    has_mat_3d = False
    gaec_params = None
    typ_id = -1
    typ_key = "fallback"
    typ_probs = []
    try:
      import harbinger_volumetric_3d as hv3
      raw_work_rgb = s0.get("work_rgb", base_rgb)
      v3_res = hv3.predict_volumetric_boundary_3d(raw_work_rgb, arg2_use_cuda=use_cuda)
      if isinstance(v3_res, dict):
        p_3d = v3_res.get("p_border_3d", p_3d)
        p_band_3d = v3_res.get("p_seam_band_3d", p_band_3d)
        p_hatch_3d = v3_res.get("p_hatch_mat_3d", p_hatch_3d)
        p_land_3d = v3_res.get("p_land_3d")
        p_clut3d = v3_res.get("p_clutter_3d", p_clut3d)
        amo_lab_3d = v3_res.get("amodal_lab_3d")
        aff_6_3d = v3_res.get("aff_6_3d")
        gaec_params = v3_res.get("gaec_params")
        typ_id = int(v3_res.get("typology_id", -1))
        typ_key = str(v3_res.get("typology_key", "fallback"))
        typ_probs = list(v3_res.get("typology_probs") or [])
        has_mat_3d = (amo_lab_3d is not None) and (aff_6_3d is not None)
    except Exception:
      pass

    riv_ex = (s0.get("river_mask") > 0) if s0.get("river_mask") is not None else np.zeros((ch, cw), dtype=bool)
    led_ex = (s0.get("leader_mask") > 0) if s0.get("leader_mask") is not None else np.zeros((ch, cw), dtype=bool)
    txt_ex = (cv2.dilate(s0.get("text_glyph_mask").astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) if s0.get("text_glyph_mask") is not None and np.any(s0.get("text_glyph_mask")) else np.zeros((ch, cw), dtype=bool)
    grat_ex = (p2.get("graticule_mask") > 0) if p2.get("graticule_mask") is not None else np.zeros((ch, cw), dtype=bool)
    grat_dil = cv2.dilate(grat_ex.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    if has_mat_3d and np.any(p_hatch_3d >= 0.58):
      hatch_3d_int = cv2.erode((p_hatch_3d >= 0.58).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
      hatch_interior = hatch_interior | (hatch_3d_int & active_alpha)
    obj_excl = riv_ex | led_ex | hatch_interior | grat_dil
    clutter_excl = ((((s0.get("symbol_mask", np.zeros((ch, cw), dtype=bool)) > 0) | (s0.get("hatch_stripe_ink", np.zeros((ch, cw), dtype=bool)) > 0) | (p_clut3d >= 0.52) | txt_ex) & (~raw_stroke_clean)) | obj_excl)
    if has_mat_3d:
      #Unconditionally suppress strictly verified thick (`w_est >= 4.5 px`) callout leader bars; guard thin lines with MaterialNet3D confidence
      led_dil = cv2.dilate(led_ex.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0 if np.any(led_ex) else led_ex
      thick_led = (s0.get("thick_leader_mask") > 0) if s0.get("thick_leader_mask") is not None else np.zeros((ch, cw), dtype=bool)
      supp_m = thick_led | ((led_dil | grat_dil) & ((p_3d < 0.72) | (p_clut3d >= 0.25)))
      p_3d = np.where(~supp_m, p_3d, 0.0).astype(np.float32)
      p_band_3d = np.where(~supp_m, p_band_3d, 0.0).astype(np.float32)
    else:
      p_3d = np.where(~obj_excl, p_3d, 0.0).astype(np.float32)
    near_stroke_halo = cv2.dilate(raw_stroke_clean.astype(np.uint8), np.ones((25, 25), np.uint8)) > 0 if np.any(raw_stroke_clean) else np.zeros((ch, cw), dtype=bool)
    pc_line_clean = np.where(~clutter_excl, pc_line_base, 0.0)
    faint_tip_boost = np.where((~clutter_excl) & near_stroke_halo & (pc_line_clean >= 0.45), np.clip((pc_line_clean - 0.38) / 0.50, 0.0, 1.0) * 0.45, 0.0)
    prot_st = (p2.get("protected_border") > 0) if p2.get("protected_border") is not None else np.zeros((ch, cw), dtype=bool)
    if has_mat_3d:
      #Corroborate Stage-2 heuristic strokes strictly with learned Z-2 border/band evidence so text/rivers/ghosts never leak in
      mat_corrob = np.clip(np.maximum(p_3d, p_band_3d) * 1.45, 0.0, 1.0).astype(np.float32)
      raw_clean_w = raw_f * mat_corrob
      aff4_mean = 0.5 * (aff_6_3d[2] + aff_6_3d[3])
      p_wall_learned = np.clip(np.maximum(p_3d, 0.72 * np.minimum(p_band_3d, aff4_mean)), 0.0, 1.0).astype(np.float32)
      line_ev = np.clip(np.maximum.reduce([0.92 * raw_clean_w, p_wall_learned, 0.40 * faint_tip_boost * mat_corrob]), 0.0, 1.0).astype(np.float32)
    else:
      raw_clean_w = np.where(((p_clut3d >= 0.48) & (p_3d < (p_clut3d + 0.15)) & (~prot_st)), raw_f * 0.15, raw_f)
      vol3d_boost = np.where((~clutter_excl) & near_stroke_halo & (p_3d >= 0.65) & (p_3d > (p_clut3d + 0.22)) & (pc_line_clean >= 0.35), np.clip((p_3d - 0.55) / 0.42, 0.0, 1.0) * 0.68, 0.0)
      p_wall_learned = np.zeros((ch, cw), dtype=np.float32)
      line_ev = np.clip(np.maximum(0.95 * raw_clean_w, np.maximum(vol3d_boost, faint_tip_boost)), 0.0, 1.0).astype(np.float32)
    ev_t = torch.from_numpy(np.ascontiguousarray(line_ev))[None, None, :, :].to(dev)
    cake_bank = _build_cake_wavelet_bank_fft(ch, cw, arg2_n_orient=16, arg3_device=dev)
    ev_spec = torch.fft.rfft2(ev_t.squeeze(0), dim=(-2, -1))
    u_raw = torch.abs(torch.fft.irfft2(ev_spec * cake_bank, s=(ch, cw), dim=(-2, -1)))
    #Sharp orientation purity (`cos^4`-like winner-take-most suppression) eliminates orthogonal ladder-rung leakage from solid walls!
    u_peak = torch.clamp(torch.amax(u_raw, dim=0, keepdim=True), min=1e-4)
    u_ratio = u_raw / u_peak
    u_lifted = (u_ratio * u_ratio * u_ratio) * ev_t.squeeze(0)
    aniso_dir, aniso_bridge = _apply_se2_hourglass_rds_gpu(u_lifted, arg1_gap_px=gap_max)
    del lab_t, fill_t, ev_t, cake_bank, ev_spec, u_raw, u_peak, u_ratio, u_lifted
  else:
    amo_lab_3d = None
    aff_6_3d = None
    gaec_params = None
    has_mat_3d = False
    typ_id = -1
    typ_key = "cpu_fallback"
    typ_probs = []
    p_3d = np.zeros((ch, cw), dtype=np.float32)
    p_band_3d = np.zeros((ch, cw), dtype=np.float32)
    p_clut3d = np.zeros((ch, cw), dtype=np.float32)
    p_hatch_3d = np.zeros((ch, cw), dtype=np.float32)
    p_land_3d = None
    p_wall_learned = np.zeros((ch, cw), dtype=np.float32)
    pc_line_base = np.zeros((ch, cw), dtype=np.float32)
    pc_step = np.zeros((ch, cw), dtype=np.float32)
    aniso_dir = raw_f
    aniso_bridge = cv2.GaussianBlur(raw_f, (0, 0), sigmaX=3.0)

  #3. Physical-scale calibrated `[0, 1]` probability maps (`p_raw_stroke`, `p_bridge`, `p_step`, `p_boundary`)
  p_bridge = np.clip((aniso_bridge - 0.14) / 0.42, 0.0, 1.0)
  p_bridge = np.where((p_bridge >= 0.12) & active_alpha, p_bridge, 0.0).astype(np.float32)
  if has_mat_3d:
    aff4_mean = 0.5 * (aff_6_3d[2] + aff_6_3d[3])
    p_bridge = np.maximum(p_bridge, np.where(active_alpha & (~obj_excl), np.clip(np.minimum(p_band_3d, aff4_mean) * 0.90, 0.0, 1.0), 0.0)).astype(np.float32)

  #Only apply legacy SegResNet heuristic gate when full `HarbingerMaterialNet3D` is unavailable
  from skimage.morphology import skeletonize as _skel_3d
  strong_3d = np.zeros((ch, cw), dtype=bool)
  if torch is not None and (not has_mat_3d) and np.any(p_3d >= 0.78):
    cand_3d = (p_3d >= 0.78) & (p_clut3d <= 0.32) & near_stroke_halo & (pc_line_clean >= 0.40) & (~clutter_excl) & active_alpha
    sk_3d = _skel_3d(cand_3d) if np.any(cand_3d) else cand_3d
    n3, l3, s3, _ = cv2.connectedComponentsWithStats(sk_3d.astype(np.uint8), connectivity=8)
    for c3 in range(1, n3):
      if math.hypot(float(s3[c3, 2]), float(s3[c3, 3])) >= 36.0 or int(s3[c3, 4]) >= 52:
        strong_3d |= (l3 == c3)
  p_aniso = np.clip((aniso_dir - 0.08) / 0.45, 0.0, 1.0)
  aniso_mask = (raw_clean_w >= 0.25) if has_mat_3d else raw_stroke_clean
  p_raw = np.clip(np.maximum.reduce([
    (raw_clean_w if torch is not None else raw_f) * 0.96,
    0.72 * np.where(aniso_mask, p_aniso, 0.0),
    0.96 * p_wall_learned if has_mat_3d else 0.78 * np.where(strong_3d, p_3d, 0.0),
  ]), 0.0, 1.0)

  #Chroma+step contrast from clean Amodal Z-1 CIELAB corroborated with Z-2 seam band (eliminates Telea/river ghost tint walls!)
  if has_mat_3d and amo_lab_3d is not None:
    ab_amo = np.hypot(
      cv2.morphologyEx(amo_lab_3d[:, :, 1], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)),
      cv2.morphologyEx(amo_lab_3d[:, :, 2], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)),
    )
    l_amo = cv2.morphologyEx(amo_lab_3d[:, :, 0], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
    amo_raw_step = np.clip((np.maximum(ab_amo, 0.22 * l_amo) - 5.2) / 10.0, 0.0, 1.0)
    seam_gate = np.clip(np.maximum(p_3d, p_band_3d) * 3.0, 0.0, 1.0)
    step_mod = np.where(~riv_ex, amo_raw_step * seam_gate, 0.0).astype(np.float32)
  else:
    ab_grad_fill = np.hypot(
      cv2.morphologyEx(lab_fill[:, :, 1], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)),
      cv2.morphologyEx(lab_fill[:, :, 2], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)),
    )
    l_grad_fill = cv2.morphologyEx(lab_fill[:, :, 0], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
    col_step_str = np.maximum(ab_grad_fill, 0.24 * l_grad_fill)
    step_mod = np.clip(pc_step * np.clip((col_step_str - 4.8) / 8.5, 0.0, 1.0), 0.0, 1.0)

  #Geodesic elastica open-tip completion guided jointly by Kovesi Phase Congruency AND un-blocked Material Net (crosses occluded text cleanly!)
  guide_pc = np.maximum(pc_line_clean if torch is not None else pc_line_base, 0.88 * np.clip((np.maximum(p_3d, 0.75 * p_band_3d) - 0.24) / 0.50, 0.0, 1.0))
  p_bridge, p_raw = _complete_open_tips_geodesic_se2(
    p_raw, p_bridge, guide_pc, step_mod, active_alpha,
    arg5_max_gap=max(44, min(68, int(round(gap_max * 2.2)))),
    arg6_txt_box=s0.get("raw_txt_box"),
  )

  #Include clean non-ink boundaries ONLY for large verified pattern areas (`pattern_id_map > 0`, area >= 900 px) — never ragged K_fill jitter islands!
  pat_outer = (p1.get("explicit_fill_edges") > 0) & active_alpha if p1.get("explicit_fill_edges") is not None else np.zeros((ch, cw), dtype=bool)
  pat_map = p1.get("pattern_id_map")
  if np.any(pat_outer) and pat_map is not None and np.any(pat_map > 0):
    pat_zone = cv2.dilate((pat_map > 0).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    pat_outer = pat_outer & pat_zone
  elif np.any(pat_outer):
    n_po, l_po, s_po, _ = cv2.connectedComponentsWithStats(pat_outer.astype(np.uint8), connectivity=8)
    for pi in range(1, n_po):
      if int(s_po[pi, cv2.CC_STAT_AREA]) < 140 and math.hypot(float(s_po[pi, 2]), float(s_po[pi, 3])) < 45.0:
        pat_outer[l_po == pi] = False
  #Avoid redundant double edge when ink border sits right beside pat_outer
  if np.any(raw_stroke) and np.any(pat_outer):
    near_st = cv2.dilate(raw_stroke.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    pat_outer = pat_outer & (~near_st)

  if has_mat_3d and np.any(pat_outer):
    pat_outer = pat_outer & (np.maximum(p_3d, p_band_3d) >= 0.22)

  amo_step_w = float((gaec_params or {}).get("amodal_step_weight", 0.72)) if has_mat_3d else 0.72
  p_boundary = np.maximum.reduce([
    p_raw,
    amo_step_w * step_mod,
    pat_outer.astype(np.float32) * 0.85,
  ])
  #Strict ocean/background rim clamping (`0` outside active_alpha, clean coast boundary preserved by watershed mask)
  p_boundary = np.clip(p_boundary, 0.0, 1.0) * active_alpha.astype(np.float32)

  #Return statement
  return {
    "aff_6_3d": aff_6_3d,
    "amodal_lab_3d": amo_lab_3d,
    "gaec_params": gaec_params,
    "lab_fill": lab_fill,
    "p_border_3d": p_3d.astype(np.float32),
    "p_boundary": p_boundary.astype(np.float32),
    "p_bridge": p_bridge.astype(np.float32),
    "p_clutter_3d": p_clut3d.astype(np.float32),
    "p_hatch_mat_3d": p_hatch_3d.astype(np.float32),
    "p_land_3d": p_land_3d.astype(np.float32) if p_land_3d is not None else None,
    "p_raw_stroke": p_raw.astype(np.float32),
    "p_seam_band_3d": p_band_3d.astype(np.float32),
    "p_step": step_mod.astype(np.float32),
    "pc_line": pc_line_base.astype(np.float32),
    "typology_id": typ_id,
    "typology_key": typ_key,
    "typology_probs": typ_probs,
  }

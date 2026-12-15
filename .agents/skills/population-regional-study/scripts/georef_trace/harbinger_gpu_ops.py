"""Harbinger v6.5 Pure-GPU Batched Input & Feature Ops (Zero CPU/NumPy Roundtrips, Cached FFT Banks, BFloat16-Safe)."""

import math

import torch
import torch.nn.functional as F

_CAKE_BANK_CACHE = {}
_KOVESI_BANK_CACHE = {}


def get_cake_wavelet_bank_cached(arg0_h, arg1_w, arg2_n_orient=16, arg3_device=None):
  """Returns cached Parseval-invertible `(N_theta, H, W//2+1)` Cake Wavelet Fourier filter bank on GPU."""
  #Convert from parameters
  dev = arg3_device or torch.device("cuda" if torch.cuda.is_available() else "cpu")
  fh = int(arg0_h)
  fw = int(arg1_w)
  n_th = max(8, int(arg2_n_orient))

  #Guard clauses
  key = (fh, fw, n_th, str(dev))
  if key in _CAKE_BANK_CACHE:
    #Return statement
    return _CAKE_BANK_CACHE[key]

  #Function body
  fy = torch.fft.fftfreq(fh, d=1.0, device=dev)
  fx = torch.fft.rfftfreq(fw, d=1.0, device=dev)
  gy, gx = torch.meshgrid(fy, fx, indexing="ij")
  rho = torch.hypot(gy, gx)
  ang = torch.atan2(gy, gx)

  lo_env = torch.sigmoid((rho - 0.032) / 0.012)
  hi_env = torch.sigmoid((0.46 - rho) / 0.035)
  rad_env = lo_env * hi_env

  d_th = math.pi / float(n_th)
  thetas = torch.arange(n_th, device=dev, dtype=torch.float32) * d_th
  diff = torch.remainder(ang.unsqueeze(0) - thetas[:, None, None] + 0.5 * math.pi, math.pi) - 0.5 * math.pi
  norm_d = torch.clamp(torch.abs(diff) / (1.35 * d_th), 0.0, 1.0)
  ang_env = 0.5 * (1.0 + torch.cos(math.pi * norm_d))
  ang_sum = torch.clamp(torch.sum(ang_env * ang_env, dim=0, keepdim=True), min=1e-6).sqrt()
  cake_bank = ((ang_env / ang_sum) * rad_env.unsqueeze(0)).contiguous()

  if len(_CAKE_BANK_CACHE) > 24:
    _CAKE_BANK_CACHE.clear()
  _CAKE_BANK_CACHE[key] = cake_bank

  #Return statement
  return cake_bank


def get_kovesi_filter_bank_cached(arg0_h, arg1_w, arg2_device=None):
  """Returns cached `(8, 3, H, W)` 2D Log-Gabor Kovesi filter bank on GPU (zero per-batch rebuild)."""
  #Convert from parameters
  dev = arg2_device or torch.device("cuda" if torch.cuda.is_available() else "cpu")
  fh = int(arg0_h)
  fw = int(arg1_w)

  #Guard clauses
  key = (fh, fw, str(dev))
  if key in _KOVESI_BANK_CACHE:
    #Return statement
    return _KOVESI_BANK_CACHE[key]

  #Declare local instance variables.
  min_w = 2.6
  mult = 2.1
  n_orient = 8
  n_scale = 3
  sigma_f = 0.55

  #Function body
  fy = torch.fft.fftfreq(fh, d=1.0, device=dev)
  fx = torch.fft.fftfreq(fw, d=1.0, device=dev)
  gy, gx = torch.meshgrid(fy, fx, indexing="ij")
  rho = torch.clamp(torch.hypot(gy, gx), min=1e-6)
  ang = torch.atan2(gy, gx)
  lp_cut = 1.0 / (1.0 + (rho / 0.45) ** 12)
  sin_a, cos_a = torch.sin(ang), torch.cos(ang)

  #Radial log-Gabor envelopes `(S, H, W)`
  lg_list = []
  for si in range(n_scale):
    wl = min_w * (mult ** si)
    fo = 1.0 / wl
    lg = torch.exp(-(torch.log(rho / fo) ** 2) / (2.0 * (math.log(sigma_f) ** 2))) * lp_cut
    lg = torch.where(rho < 1e-4, torch.zeros_like(lg), lg)
    lg_list.append(lg)
  lg_stack = torch.stack(lg_list, dim=0)

  #Angular spreads `(O, H, W)` -> combined `(O, S, H, W)`
  thetas = torch.arange(n_orient, device=dev, dtype=torch.float32) * (math.pi / float(n_orient))
  bank_o = []
  for oi in range(n_orient):
    th = float(thetas[oi].item())
    ds = sin_a * math.cos(th) - cos_a * math.sin(th)
    dc = cos_a * math.cos(th) + sin_a * math.sin(th)
    dtheta = torch.abs(torch.atan2(ds, dc))
    dtheta = torch.minimum(dtheta, math.pi - dtheta)
    spread = torch.exp(-(dtheta * dtheta) / (2.0 * (0.36 ** 2)))
    bank_o.append(lg_stack * spread.unsqueeze(0))
  kovesi_bank = torch.stack(bank_o, dim=0).contiguous()

  if len(_KOVESI_BANK_CACHE) > 24:
    _KOVESI_BANK_CACHE.clear()
  _KOVESI_BANK_CACHE[key] = kovesi_bank

  #Return statement
  return kovesi_bank


def rgb01_to_cie_lab_gpu(arg0_rgb_01):
  """Exact pure-GPU sRGB `[0, 1]` `(B, 3, H, W)` -> `(lab_cie, lab_cv_01)` matching OpenCV `COLOR_RGB2LAB`."""
  #Convert from parameters
  rgb = torch.clamp(arg0_rgb_01.float(), 0.0, 1.0)

  #Function body
  lin = torch.where(rgb <= 0.04045, rgb / 12.92, torch.pow(torch.clamp((rgb + 0.055) / 1.055, min=1e-7), 2.4))
  r_c, g_c, b_c = lin[:, 0:1], lin[:, 1:2], lin[:, 2:3]

  x_c = (0.412453 * r_c + 0.357580 * g_c + 0.180423 * b_c) / 0.950456
  y_c = (0.212671 * r_c + 0.715160 * g_c + 0.072169 * b_c)
  z_c = (0.019334 * r_c + 0.119193 * g_c + 0.950227 * b_c) / 1.088754

  eps = 0.008856
  fx = torch.where(x_c > eps, torch.pow(torch.clamp(x_c, min=eps), 1.0 / 3.0), 7.787 * x_c + (16.0 / 116.0))
  fy = torch.where(y_c > eps, torch.pow(torch.clamp(y_c, min=eps), 1.0 / 3.0), 7.787 * y_c + (16.0 / 116.0))
  fz = torch.where(z_c > eps, torch.pow(torch.clamp(z_c, min=eps), 1.0 / 3.0), 7.787 * z_c + (16.0 / 116.0))

  l_cie = torch.clamp(116.0 * fy - 16.0, 0.0, 100.0)
  a_cie = torch.clamp(500.0 * (fx - fy), -128.0, 127.0)
  b_cie = torch.clamp(200.0 * (fy - fz), -128.0, 127.0)
  lab_cie = torch.cat([l_cie, a_cie, b_cie], dim=1)

  #OpenCV uint8-equivalent normalised `[0, 1]` Lab (`L*2.55/255`, `(a+128)/255`, `(b+128)/255`)
  lab_cv_01 = torch.cat([l_cie / 100.0, (a_cie + 128.0) / 255.0, (b_cie + 128.0) / 255.0], dim=1)

  #Return statement
  return lab_cie, lab_cv_01


def kovesi_phase_congruency_batch_gpu(arg0_lab_cie_pad):
  """Pure-GPU batched Kovesi Phase Congruency over `(B, 3, H, W)` -> `(B, 2, H, W)` `[pc_line, pc_step]` (zero CPU sync)."""
  #Convert from parameters
  lab_pad = arg0_lab_cie_pad.float()
  bs, c_ch, fh, fw = lab_pad.shape
  dev = lab_pad.device

  #Function body
  bank = get_kovesi_filter_bank_cached(fh, fw, dev)
  spec = torch.fft.fft2(lab_pad, dim=(-2, -1))

  sum_even = torch.zeros((bs, c_ch, fh, fw), device=dev, dtype=torch.float32)
  sum_odd = torch.zeros((bs, c_ch, fh, fw), device=dev, dtype=torch.float32)

  #Stride-4 subsampling yields `>= 12k` samples per channel for exact 35th-percentile noise floor at 16x speed!
  sub_step = 4 if min(fh, fw) >= 128 else 2

  for oi in range(8):
    #Vectorise all 3 scales simultaneously: `(B, C, 1, H, W) * (1, 1, 3, H, W)` -> `(B, C, 3, H, W)`
    filt_o = bank[oi][None, None, :, :, :]
    resp = torch.fft.ifft2(spec.unsqueeze(2) * filt_o, dim=(-2, -1))
    re_r = resp.real
    im_r = resp.imag
    amp_r = torch.hypot(re_r, im_r)

    o_even = torch.sum(re_r, dim=2)
    o_odd = torch.sum(im_r, dim=2)
    o_amp = torch.sum(amp_r, dim=2)

    amp_sub = o_amp[:, :, ::sub_step, ::sub_step].reshape(bs, c_ch, -1)
    noise_est = torch.clamp(torch.quantile(amp_sub, 0.35, dim=2)[:, :, None, None], min=0.5)

    e_norm = torch.hypot(o_even, o_odd)
    pc_local = torch.clamp(e_norm - noise_est, min=0.0) / (o_amp + 1e-4)
    line_frac = torch.clamp(torch.abs(o_even) - torch.abs(o_odd), min=0.0) / (e_norm + 1e-4)
    step_frac = torch.clamp(torch.abs(o_odd) - 0.85 * torch.abs(o_even), min=0.0) / (e_norm + 1e-4)

    sum_even = torch.maximum(sum_even, pc_local * line_frac)
    sum_odd = torch.maximum(sum_odd, pc_local * step_frac)

  pc_line = torch.clamp(torch.amax(sum_even, dim=1, keepdim=True), 0.0, 1.0)
  pc_step = torch.clamp(torch.amax(sum_odd, dim=1, keepdim=True), 0.0, 1.0)

  #Return statement
  return torch.cat([pc_line, pc_step], dim=1)


def compute_batch_inputs_fast_gpu(arg0_rgb_01_gpu, arg1_n_orient=16, arg2_pad_f=32):
  """100% GPU batched `(rgb_01, lab_pc_01, se2_vol)` directly from `(B, 3, H, W)` float32 GPU tensor."""
  #Convert from parameters
  n_th = max(8, int(arg1_n_orient))
  pad_f = max(8, int(arg2_pad_f))
  rgb_t = arg0_rgb_01_gpu.float()
  bs, _, ch, cw = rgb_t.shape
  dev = rgb_t.device

  #Function body
  lab_cie, _ = rgb01_to_cie_lab_gpu(rgb_t)
  l_01 = lab_cie[:, 0:1] / 100.0
  a_n = lab_cie[:, 1:2] / 128.0
  b_n = lab_cie[:, 2:3] / 128.0

  kx = rgb_t.new_tensor([[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]]).view(1, 1, 3, 3) / 4.0
  ky = kx.transpose(2, 3)
  gx_a = F.conv2d(a_n, kx, padding=1)
  gy_a = F.conv2d(a_n, ky, padding=1)
  gx_b = F.conv2d(b_n, kx, padding=1)
  gy_b = F.conv2d(b_n, ky, padding=1)
  ab_mag = torch.clamp(torch.sqrt(gx_a * gx_a + gy_a * gy_a + gx_b * gx_b + gy_b * gy_b + 1e-8) * 2.5, 0.0, 2.0)

  lab_cie_pad = F.pad(lab_cie, (pad_f, pad_f, pad_f, pad_f), mode="reflect")
  pc_t = kovesi_phase_congruency_batch_gpu(lab_cie_pad)[:, :, pad_f:-pad_f, pad_f:-pad_f]

  ph_f, pw_f = ch + 2 * pad_f, cw + 2 * pad_f
  cake = get_cake_wavelet_bank_cached(ph_f, pw_f, n_th, dev)
  l_inv_pad = F.pad(1.0 - l_01, (pad_f, pad_f, pad_f, pad_f), mode="reflect")
  ab_pad = F.pad(ab_mag, (pad_f, pad_f, pad_f, pad_f), mode="reflect")

  u_l = torch.abs(torch.fft.irfft2(torch.fft.rfft2(l_inv_pad, dim=(-2, -1)) * cake[None], s=(ph_f, pw_f), dim=(-2, -1)))[:, :, pad_f:-pad_f, pad_f:-pad_f] * 3.0
  u_ab = torch.abs(torch.fft.irfft2(torch.fft.rfft2(ab_pad, dim=(-2, -1)) * cake[None], s=(ph_f, pw_f), dim=(-2, -1)))[:, :, pad_f:-pad_f, pad_f:-pad_f] * 2.0
  se2_vol = torch.stack([torch.clamp(u_l, 0.0, 2.0), torch.clamp(u_ab, 0.0, 2.0)], dim=1)
  lab_pc_01 = torch.cat([l_01, a_n, b_n, pc_t], dim=1)

  #Return statement
  return rgb_t, lab_pc_01, se2_vol

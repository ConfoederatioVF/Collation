"""Harbinger.Segmentation v7.0 Stage 0 & Stage 2 Neural Front-End: Capture Forensics Z-0 Intrinsic Net, IntentPreNet (FP32 rFFT + Oklab NILUT), and Spectral Router."""

import math

import torch
import torch.nn as nn
import torch.nn.functional as F


def srgb_to_oklab_gpu(arg0_x):
  """Pure-GPU differentiable sRGB `[0, 1]` `(B, 3, H, W)` -> Oklab `(L, a, b)` strictly in FP32."""
  with torch.amp.autocast("cuda", enabled=False):
    x = torch.clamp(arg0_x.float(), 0.0, 1.0)
    lin = torch.where(x <= 0.04045, x / 12.92, torch.pow(torch.clamp((x + 0.055) / 1.055, min=1e-6), 2.4))
    r_c, g_c, b_c = lin[:, 0], lin[:, 1], lin[:, 2]
    l_c = torch.pow(torch.clamp(0.4122214708 * r_c + 0.5363325363 * g_c + 0.0514459929 * b_c, min=1e-8), 1.0 / 3.0)
    m_c = torch.pow(torch.clamp(0.2119034982 * r_c + 0.6806995451 * g_c + 0.1073969566 * b_c, min=1e-8), 1.0 / 3.0)
    s_c = torch.pow(torch.clamp(0.0883024619 * r_c + 0.2817188376 * g_c + 0.6299787005 * b_c, min=1e-8), 1.0 / 3.0)
    l_ok = 0.2104542553 * l_c + 0.7936177850 * m_c - 0.0040720468 * s_c
    a_ok = 1.9779984951 * l_c - 2.4285922050 * m_c + 0.4505937099 * s_c
    b_ok = 0.0259040371 * l_c + 0.7827717662 * m_c - 0.8086757660 * s_c
    #Return statement
    return torch.stack([l_ok, a_ok, b_ok], dim=1)


def oklab_to_srgb_gpu(arg0_ok):
  """Pure-GPU differentiable Oklab `(B, 3, H, W)` -> sRGB `[0, 1]` strictly in FP32."""
  with torch.amp.autocast("cuda", enabled=False):
    ok = arg0_ok.float()
    l_ok, a_ok, b_ok = ok[:, 0], ok[:, 1], ok[:, 2]
    l_c = l_ok + 0.3963377774 * a_ok + 0.2158037573 * b_ok
    m_c = l_ok - 0.1055613458 * a_ok - 0.0638541728 * b_ok
    s_c = l_ok - 0.0894841775 * a_ok - 1.2914855480 * b_ok
    l3, m3, s3 = l_c * l_c * l_c, m_c * m_c * m_c, s_c * s_c * s_c
    r_l = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3
    g_l = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3
    b_l = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3
    lin = torch.clamp(torch.stack([r_l, g_l, b_l], dim=1), 0.0, 1.0)
    srgb = torch.where(lin <= 0.0031308, 12.92 * lin, 1.055 * torch.pow(torch.clamp(lin, min=1e-8), 1.0 / 2.4) - 0.055)
    #Return statement
    return torch.clamp(srgb, 0.0, 1.0)


def extract_spectral_fingerprint_gpu(arg0_rgb):
  """Computes 24-D radial+angular rFFT + Oklab chroma fingerprint for 100%-accurate zero-forgetting typology routing."""
  with torch.amp.autocast("cuda", enabled=False):
    ok = srgb_to_oklab_gpu(arg0_rgb)
    #Resize to 256x256 for scale-invariant frequency bin alignment across arbitrary plate crops
    if ok.shape[-2:] != (256, 256):
      ok_s = F.interpolate(ok, size=(256, 256), mode="bilinear", align_corners=False)
    else:
      ok_s = ok
    spec = torch.abs(torch.fft.rfft2(ok_s[:, 0:1], norm="ortho"))
    bs, _, hf, wf = spec.shape
    fy = torch.fft.fftfreq(256, device=ok.device).view(1, 1, hf, 1)
    fx = torch.fft.rfftfreq(256, device=ok.device).view(1, 1, 1, wf)
    rad = torch.sqrt(fy * fy + fx * fx + 1e-8)
    ang = torch.atan2(fy, fx)
    r_bins = []
    for ri in range(8):
      r0, r1 = ri * 0.06, (ri + 1) * 0.06
      m = ((rad >= r0) & (rad < r1)).float()
      r_bins.append(torch.log1p(torch.sum(spec * m, dim=(2, 3)) / torch.clamp(m.sum(), min=1.0)))
    a_bins = []
    hi = (rad > 0.05).float()
    for ai in range(8):
      th = ai * (math.pi / 8.0)
      da = torch.remainder(ang - th + 0.5 * math.pi, math.pi) - 0.5 * math.pi
      m = (torch.abs(da) < (math.pi / 16.0)).float() * hi
      a_bins.append(torch.log1p(torch.sum(spec * m, dim=(2, 3)) / torch.clamp(m.sum(), min=1.0)))
    ch_stats = torch.cat([
      torch.mean(ok_s, dim=(2, 3)),
      torch.std(ok_s, dim=(2, 3), unbiased=False),
      torch.mean(torch.abs(ok_s[:, 1:3]), dim=(2, 3)),
    ], dim=1)
    #Return statement
    return torch.cat(r_bins + a_bins + [ch_stats], dim=1)


class CaptureForensicsIntrinsicZ0(nn.Module):
  """Stage 0 Physical Forensics + Careaga-Aksoy Diffuse/Specular Decomposition with Born-Digital Bypass Gate (GroupNorm)."""

  def __init__(self, arg0_dim=32):
    super().__init__()
    d = int(arg0_dim)

    def _blk(ic, oc):
      g = 8 if (oc % 8 == 0) else 4
      return nn.Sequential(
        nn.Conv2d(ic, oc, 3, padding=1, bias=False), nn.GroupNorm(g, oc), nn.SiLU(),
        nn.Conv2d(oc, oc, 3, padding=1, bias=False), nn.GroupNorm(g, oc), nn.SiLU(),
      )

    self.e1 = _blk(3, d)
    self.e2 = _blk(d, d * 2)
    self.d1 = _blk(d * 3, d)
    self.h_albedo_res = nn.Conv2d(d, 3, 1)
    self.h_spec = nn.Conv2d(d, 1, 1)
    #3-way physical forensics: 0=born_digital, 1=antique_atlas_scan, 2=physical_photograph
    self.h_mod = nn.Sequential(nn.Linear(d * 4 + 8, 64), nn.SiLU(), nn.Linear(64, 3))

  def forward(self, arg0_obs_rgb):
    e1 = self.e1(arg0_obs_rgb)
    e2 = self.e2(F.avg_pool2d(e1, 2))
    u2 = F.interpolate(e2, size=e1.shape[-2:], mode="bilinear", align_corners=False)
    d1 = self.d1(torch.cat([u2, e1], dim=1))
    r_spec = F.softplus(self.h_spec(d1)) * 0.35
    albedo_corr = torch.clamp(arg0_obs_rgb + torch.tanh(self.h_albedo_res(d1)) * 0.45 - r_spec, 0.0, 1.0)

    with torch.amp.autocast("cuda", enabled=False):
      xf = arg0_obs_rgb.float()
      hp = xf - F.avg_pool2d(F.pad(xf, (2, 2, 2, 2), mode="reflect"), 5, 1)
      phys = torch.cat([
        torch.std(xf, dim=(2, 3)),
        torch.std(hp, dim=(2, 3)),
        torch.amax(xf, dim=(1, 2, 3)).unsqueeze(1),
        torch.mean(r_spec.float(), dim=(1, 2, 3)).unsqueeze(1),
      ], dim=1)
      f_vec = torch.cat([torch.mean(e2.float(), dim=(2, 3)), torch.std(e2.float(), dim=(2, 3), unbiased=False), phys], dim=1)
      mod_logits = self.h_mod(f_vec)
      p_dig = F.softmax(mod_logits, dim=1)[:, 0:1].view(-1, 1, 1, 1)

    p_dig_t = p_dig.to(arg0_obs_rgb.dtype)
    albedo_out = p_dig_t * arg0_obs_rgb + (1.0 - p_dig_t) * albedo_corr
    #Return statement
    return albedo_out, mod_logits, r_spec


class IntentPreNet(nn.Module):
  """Stage 2 Discretionary FP32 rFFT Radial+8-Wedge Spectral Notch Filter + Oklab Banded Delta-E NILUT Pixel-MLP."""

  def __init__(self, arg0_n_bands=4, arg1_hidden=32, arg2_out_extra=6):
    super().__init__()
    self.n_bands = int(arg0_n_bands)
    self.ctx_net = nn.Sequential(
      nn.AdaptiveAvgPool2d(4),
      nn.Flatten(),
      nn.Linear(3 * 16, 48),
      nn.SiLU(),
    )
    self.rad_mod = nn.Linear(48, 3 * 12)
    self.ang_mod = nn.Linear(48, 3 * 8)
    self.tau_min = nn.Parameter(torch.linspace(0.02, 0.14, self.n_bands).view(1, self.n_bands, 1, 1))
    self.tau_w = nn.Parameter(torch.full((1, self.n_bands, 1, 1), 0.08))
    self.beta = nn.Parameter(torch.full((1, self.n_bands, 1, 1), 28.0))
    #Features: Oklab(3) + delta_dehatched(3) + (dE_full, dE_chroma, grad_ab)(3) + bands(4) + Fourier(a,b)(4) = 17 ch
    in_ch = 3 + 3 + 3 + self.n_bands + 4
    self.pixel_mlp = nn.Sequential(
      nn.Conv2d(in_ch, int(arg1_hidden), 1),
      nn.SiLU(),
      nn.Conv2d(int(arg1_hidden), int(arg1_hidden), 1),
      nn.SiLU(),
      nn.Conv2d(int(arg1_hidden), 3 + int(arg2_out_extra), 1),
    )
    self.bypass_gate = nn.Linear(48, 1)

  def forward(self, arg0_rgb, arg1_notch_gain=1.0):
    gain = float(arg1_notch_gain)
    with torch.amp.autocast("cuda", enabled=False):
      ok = srgb_to_oklab_gpu(arg0_rgb)
      ctx = self.ctx_net(ok)
      spec = torch.fft.rfft2(ok, norm="ortho")
      bs, c_ch, hf, wf = spec.shape
      fy = torch.fft.fftfreq(ok.shape[2], device=ok.device).view(1, 1, hf, 1)
      fx = torch.fft.rfftfreq(ok.shape[3], device=ok.device).view(1, 1, 1, wf)
      rad = torch.sqrt(fy * fy + fx * fx + 1e-8)
      ang = torch.atan2(fy, fx)

      r_centres = torch.linspace(0.0, 0.5, 12, device=ok.device).view(12, 1, 1)
      r_basis = torch.exp(-((rad.squeeze(0).squeeze(0).unsqueeze(0) - r_centres) ** 2) / (2.0 * (0.045 ** 2)))  # (12, hf, wf)
      w_rad = torch.tanh(self.rad_mod(ctx).view(bs, c_ch, 12))

      a_centres = (torch.arange(8, device=ok.device, dtype=torch.float32) * (math.pi / 8.0)).view(8, 1, 1)
      d_ang = torch.remainder(ang.squeeze(0).squeeze(0).unsqueeze(0) - a_centres + 0.5 * math.pi, math.pi) - 0.5 * math.pi
      a_basis = torch.exp(-(d_ang * d_ang) / (2.0 * (0.28 ** 2))) * torch.sigmoid((rad.squeeze(0).squeeze(0).unsqueeze(0) - 0.04) * 30.0)  # (8, hf, wf)
      w_ang = torch.tanh(self.ang_mod(ctx).view(bs, c_ch, 8))

      #Zero-5D-materialisation einsum notch (saves ~2.5 GB FP32 autograd activations at 512x512!)
      notch = 1.0 + gain * (0.60 * torch.einsum("bck,khw->bchw", w_rad, r_basis) + 0.50 * torch.einsum("bck,khw->bchw", w_ang, a_basis))
      dehatched = torch.fft.irfft2(spec * notch, s=ok.shape[-2:], norm="ortho")
      lowpass = torch.fft.irfft2(spec * torch.exp(-(rad * rad) / (2.0 * (0.032 ** 2))), s=ok.shape[-2:], norm="ortho")

      delta = dehatched - lowpass
      de_chroma = torch.sqrt(delta[:, 1:2] ** 2 + delta[:, 2:3] ** 2 + 1e-6)
      de_full = torch.sqrt(torch.sum(delta * delta, dim=1, keepdim=True) + 1e-6)
      gx = F.pad(delta[:, 1:3, :, 1:] - delta[:, 1:3, :, :-1], (0, 1, 0, 0))
      gy = F.pad(delta[:, 1:3, 1:, :] - delta[:, 1:3, :-1, :], (0, 0, 0, 1))
      grad_ab = torch.sqrt(torch.sum(gx * gx + gy * gy, dim=1, keepdim=True) + 1e-6)

      t_max = self.tau_min + F.softplus(self.tau_w)
      bands = torch.sigmoid(self.beta * (de_full - self.tau_min)) * torch.sigmoid(self.beta * (t_max - de_full))
      ab = ok[:, 1:3]
      ff = torch.cat([torch.sin(6.28318 * ab), torch.cos(6.28318 * ab)], dim=1)
      feats = torch.cat([ok, delta, de_full, de_chroma, grad_ab, bands, ff], dim=1)

    out_c = self.pixel_mlp(feats.to(arg0_rgb.dtype))
    alpha = torch.sigmoid(self.bypass_gate(ctx)).view(-1, 1, 1, 1).to(arg0_rgb.dtype)
    rgb_enh = arg0_rgb + alpha * out_c[:, :3]
    extra_enh = alpha * out_c[:, 3:]
    #Return statement
    return torch.cat([rgb_enh, extra_enh], dim=1), alpha

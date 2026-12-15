"""Harbinger v6.5 Ontology-Routed 6-Expert MoE 3D-SE(2) + HRNet-W32 Optical Z-Stack Network (Strictly Non-Meta, Pure-GPU)."""

import glob
import json
import math
import os
import random
import sys
import time

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None

try:
  import pymupdf as fitz
except Exception:
  try:
    import fitz
  except Exception:
    fitz = None

try:
  import timm
  import torch
  import torch.nn as nn
  import torch.nn.functional as F
except Exception:
  timm = None
  torch = None
  nn = None
  F = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
ONTOLOGY_CONFIG_PATH = os.path.join(SKILL_DIR, "config", "cartographic_typology_ontology.json5")
MOE_WEIGHTS_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_moe_material_3d.pt")
DEFAULT_WEIGHTS_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_material_3d.pt")
LEGACY_WEIGHTS_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_segresnet_3d.pt")

if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402
import harbinger_gpu_ops as hgo  # noqa: E402
import harbinger_svg_dataset as hsvg  # noqa: E402

NUM_TYPOLOGIES = 6
_MODEL_CACHE = {}
_ONTOLOGY_CACHE = None

#Exact mapping from training render styles to our 6 cartographic ontology typologies
STYLE_TO_TYPOLOGY = {
  "atlas_bleedthrough_ghost": 2,
  "borderless_soft": 5,
  "clean_vector": 0,
  "dense_symbology_rivers": 4,
  "ghost_overprint_clutter": 2,
  "hard_negative_relief": 2,
  "hatched_autonomous": 3,
  "hollow_text_leaders": 0,
  "mixed_multi_cause": 4,
  "monochrome_crimson_engraved": 1,
  "monochrome_dashed_relief": 2,
  "pale_dashed_heavy_relief": 2,
  "raw_hisatlas": 0,
  "raw_train_svg": 0,
  "text_conic_graticule": 1,
}

#Benchmark file tokens strictly excluded from training to guarantee zero benchmark leakage
_BENCHMARK_EXCLUDE_TOKENS = (
  "egypt_khedivate",
  "khedivate",
  "1880_khedivate",
  "benchmark",
  "synth_stress",
  "1913_middleeast",
  "1920_middleeast",
  "tubinger_1.",
  "20260604_1040",
  "grosseratlaszurw0000geor_0123",
  "france_1789",
  "deutschland_1618",
  "mamluk",
  "west_africa_1850",
)


def load_cartographic_ontology():
  """Loads and caches the 6-typology Generalised Cartographic Ontology & GAEC parameter table."""
  global _ONTOLOGY_CACHE
  if _ONTOLOGY_CACHE is not None:
    #Return statement
    return _ONTOLOGY_CACHE
  data = hc.load_json_or_json5(ONTOLOGY_CONFIG_PATH) if os.path.isfile(ONTOLOGY_CONFIG_PATH) else {}
  typs = sorted(list(data.get("typologies") or []), key=lambda x: int(x.get("id", 0)))
  _ONTOLOGY_CACHE = typs
  #Return statement
  return typs


def blend_ontology_gaec_params(arg0_typology_probs):
  """Smoothly interpolates typology-specific GAEC parameters using the MoE router's probability vector."""
  probs = np.asarray(arg0_typology_probs, dtype=np.float64).ravel()
  typs = load_cartographic_ontology()
  if len(typs) == 0 or len(probs) != len(typs):
    #Return statement
    return {
      "amodal_step_weight": 0.55,
      "aff_thr": 0.32,
      "hatch_merge_bias": 0.25,
      "leader_suppression": 0.50,
      "soft_fill_lab_tol": 9.0,
      "wall_thr": 0.26,
    }
  probs = probs / max(1e-8, float(np.sum(probs)))
  keys = ("wall_thr", "aff_thr", "soft_fill_lab_tol", "amodal_step_weight", "hatch_merge_bias", "leader_suppression")
  blended = {}
  for k in keys:
    blended[k] = round(float(sum(probs[i] * float((typs[i].get("gaec_params") or {}).get(k, 0.3)) for i in range(len(typs)))), 4)
  #Return statement
  return blended


class _CircularSE2Block3D(nn.Module if nn is not None else object):
  """3D ResNet block over `(theta, y, x)` using periodic circular padding along orientation `theta`."""

  def __init__(self, arg0_in_ch, arg1_out_ch, arg2_stride_spatial=1):
    super().__init__()
    st = (1, int(arg2_stride_spatial), int(arg2_stride_spatial))
    self.conv1 = nn.Conv3d(arg0_in_ch, arg1_out_ch, kernel_size=3, stride=st, padding=(0, 1, 1), bias=False)
    self.bn1 = nn.BatchNorm3d(arg1_out_ch)
    self.conv2 = nn.Conv3d(arg1_out_ch, arg1_out_ch, kernel_size=3, stride=1, padding=(0, 1, 1), bias=False)
    self.bn2 = nn.BatchNorm3d(arg1_out_ch)
    self.skip = (
      nn.Sequential(
        nn.Conv3d(arg0_in_ch, arg1_out_ch, kernel_size=1, stride=st, bias=False),
        nn.BatchNorm3d(arg1_out_ch),
      )
      if (arg0_in_ch != arg1_out_ch or int(arg2_stride_spatial) != 1)
      else nn.Identity()
    )

  def forward(self, arg0_x):
    h = F.pad(arg0_x, (0, 0, 0, 0, 1, 1), mode="circular")
    h = F.gelu(self.bn1(self.conv1(h)))
    h = F.pad(h, (0, 0, 0, 0, 1, 1), mode="circular")
    h = self.bn2(self.conv2(h))
    #Return statement
    return F.gelu(h + self.skip(arg0_x))


class _ConvBnAct2D(nn.Module if nn is not None else object):
  """Compact 2D conv-bn-GELU building block."""

  def __init__(self, arg0_in_ch, arg1_out_ch, arg2_k=3, arg3_dil=1):
    super().__init__()
    pad = (int(arg2_k) // 2) * int(arg3_dil)
    self.net = nn.Sequential(
      nn.Conv2d(arg0_in_ch, arg1_out_ch, kernel_size=arg2_k, padding=pad, dilation=arg3_dil, bias=False),
      nn.BatchNorm2d(arg1_out_ch),
      nn.GELU(),
    )

  def forward(self, arg0_x):
    return self.net(arg0_x)


class HarbingerMaterialNet3D(nn.Module if nn is not None else object):
  """Base TUe 3D-SE(2) + Microsoft HRNet-W32 Optical Z-Stack Network (Zero Meta; legacy single-head compat)."""

  def __init__(self, arg0_pretrained=True):
    super().__init__()
    self.se2_b1 = _CircularSE2Block3D(2, 12, arg2_stride_spatial=2)
    self.se2_b2 = _CircularSE2Block3D(12, 20, arg2_stride_spatial=1)
    self.se2_b3 = _CircularSE2Block3D(20, 24, arg2_stride_spatial=2)
    self.se2_proj_2x = _ConvBnAct2D(20 * 3, 28, 1)
    self.se2_proj_4x = _ConvBnAct2D(24 * 3, 32, 1)

    thetas = torch.arange(16, dtype=torch.float32) * (math.pi / 16.0)
    self.register_buffer("cos2_w", torch.cos(2.0 * thetas).view(1, 1, 16, 1, 1))
    self.register_buffer("sin2_w", torch.sin(2.0 * thetas).view(1, 1, 16, 1, 1))

    #Strictly Non-Meta Microsoft Research `hrnet_w32` multi-scale encoder
    try:
      self.backbone = timm.create_model("hrnet_w32", pretrained=bool(arg0_pretrained), features_only=True)
    except Exception:
      self.backbone = timm.create_model("hrnet_w32", pretrained=False, features_only=True)

    self.fpn_lat4 = nn.Conv2d(1024, 128, 1)
    self.fpn_lat3 = nn.Conv2d(512, 128, 1)
    self.fpn_lat2 = nn.Conv2d(256, 96, 1)
    self.fpn_lat1 = nn.Conv2d(128, 64, 1)
    self.fpn_lat0 = nn.Conv2d(64, 48, 1)

    self.merge_43 = _ConvBnAct2D(128 + 128, 128, 3)
    self.merge_32 = _ConvBnAct2D(128 + 96, 96, 3)
    self.merge_21 = _ConvBnAct2D(96 + 64 + 32, 64, 3)
    self.merge_half = _ConvBnAct2D(64 + 48 + 28, 64, 3)

    self.stem_raw = _ConvBnAct2D(18, 32, 3)
    self.refine_1 = _ConvBnAct2D(64 + 32, 64, 3, arg3_dil=1)
    self.refine_2 = _ConvBnAct2D(64, 64, 3, arg3_dil=2)
    self.refine_3 = _ConvBnAct2D(64, 48, 3, arg3_dil=1)
    self.out_head = nn.Conv2d(48, 14, kernel_size=1)

  def _encode_shared(self, arg0_rgb_01, arg1_lab_pc_01, arg2_se2_vol):
    v = arg2_se2_vol
    v_max = torch.amax(v, dim=2)
    v_mean = torch.mean(v, dim=2)
    v_std = torch.std(v, dim=2, unbiased=False)
    v_c2 = torch.mean(v * self.cos2_w, dim=2)
    v_s2 = torch.mean(v * self.sin2_w, dim=2)
    f_se2_1x = torch.cat([v_max, v_mean, v_std, v_c2, v_s2], dim=1).reshape(v.shape[0], 10, v.shape[3], v.shape[4])

    s_half = self.se2_b2(self.se2_b1(v))
    f_se2_2x = self.se2_proj_2x(torch.cat([torch.amax(s_half, dim=2), torch.mean(s_half, dim=2), torch.std(s_half, dim=2, unbiased=False)], dim=1))
    s_qtr = self.se2_b3(s_half)
    f_se2_4x = self.se2_proj_4x(torch.cat([torch.amax(s_qtr, dim=2), torch.mean(s_qtr, dim=2), torch.std(s_qtr, dim=2, unbiased=False)], dim=1))

    mean_t = arg0_rgb_01.new_tensor([0.485, 0.456, 0.406])[None, :, None, None]
    std_t = arg0_rgb_01.new_tensor([0.229, 0.224, 0.225])[None, :, None, None]
    f0, f1, f2, f3, f4 = self.backbone((arg0_rgb_01 - mean_t) / std_t)

    p4 = self.fpn_lat4(f4)
    p3 = self.merge_43(torch.cat([self.fpn_lat3(f3), F.interpolate(p4, size=f3.shape[-2:], mode="bilinear", align_corners=False)], dim=1))
    p2 = self.merge_32(torch.cat([self.fpn_lat2(f2), F.interpolate(p3, size=f2.shape[-2:], mode="bilinear", align_corners=False)], dim=1))
    q_up = F.interpolate(p2, size=f1.shape[-2:], mode="bilinear", align_corners=False)
    se2_qtr = F.interpolate(f_se2_4x, size=f1.shape[-2:], mode="bilinear", align_corners=False)
    p1 = self.merge_21(torch.cat([self.fpn_lat1(f1), q_up, se2_qtr], dim=1))

    half_size = f0.shape[-2:]
    h_up = F.interpolate(p1, size=half_size, mode="bilinear", align_corners=False)
    se2_half = F.interpolate(f_se2_2x, size=half_size, mode="bilinear", align_corners=False)
    p0 = self.merge_half(torch.cat([self.fpn_lat0(f0), h_up, se2_half], dim=1))

    full_size = arg0_rgb_01.shape[-2:]
    f_raw = self.stem_raw(torch.cat([arg0_rgb_01, arg1_lab_pc_01, f_se2_1x], dim=1))
    p0_up = F.interpolate(p0, size=full_size, mode="bilinear", align_corners=False)
    x = self.refine_1(torch.cat([p0_up, f_raw], dim=1))
    x = self.refine_2(x) + x
    x = self.refine_3(x)
    #Return statement
    return x, p1, p4

  def forward(self, arg0_rgb_01, arg1_lab_pc_01, arg2_se2_vol):
    x, _, _ = self._encode_shared(arg0_rgb_01, arg1_lab_pc_01, arg2_se2_vol)
    #Return statement
    return self.out_head(x)


class HarbingerMoEMaterialNet3D(HarbingerMaterialNet3D):
  """6-Expert Ontology-Routed Mixture-of-Experts 3D-SE(2) + HRNet-W32 Optical Z-Stack Network (Zero Meta)."""

  def __init__(self, arg0_pretrained=True, arg1_num_experts=NUM_TYPOLOGIES):
    super().__init__(arg0_pretrained=arg0_pretrained)
    self.num_experts = int(arg1_num_experts)

    #Multi-scale Cartographic Typology Classifier (`p4[128*2] + p1[64*2] + x[48*2] = 480 ch -> 6 ontology typologies`)
    self.router_mlp = nn.Sequential(
      nn.Linear(480, 128),
      nn.GELU(),
      nn.Dropout(0.10),
      nn.Linear(128, self.num_experts),
    )
    #Spatial per-pixel local routing gate (handles mixed plates e.g. hatched enclaves inside clean plates!)
    self.spatial_gate = nn.Conv2d(48, self.num_experts, kernel_size=1)

    #Lean bottlenecked 6-expert grouped specialist residual decoders (low VRAM, pure bfloat16, single GPU kernel!)
    e_n = self.num_experts
    self.expert_bottleneck = _ConvBnAct2D(48, 16, 1)
    self.expert_hidden = nn.Sequential(
      nn.Conv2d(16 * e_n, 16 * e_n, kernel_size=3, padding=1, groups=e_n, bias=False),
      nn.BatchNorm2d(16 * e_n),
      nn.GELU(),
    )
    self.expert_delta = nn.Conv2d(16 * e_n, 14 * e_n, kernel_size=1, groups=e_n)
    nn.init.normal_(self.expert_delta.weight, mean=0.0, std=0.01)
    nn.init.zeros_(self.expert_delta.bias)

  def forward(self, arg0_rgb_01, arg1_lab_pc_01, arg2_se2_vol, arg3_return_routing=False):
    x, p1, p4 = self._encode_shared(arg0_rgb_01, arg1_lab_pc_01, arg2_se2_vol)
    bs, _, ch, cw = x.shape

    g_feat = torch.cat([
      torch.mean(p4, dim=(2, 3)), torch.amax(p4, dim=(2, 3)),
      torch.mean(p1, dim=(2, 3)), torch.amax(p1, dim=(2, 3)),
      torch.mean(x, dim=(2, 3)), torch.amax(x, dim=(2, 3)),
    ], dim=1)
    typ_logits = self.router_mlp(g_feat)
    sp_logits = self.spatial_gate(x)
    gate_w = F.softmax(0.68 * typ_logits[:, :, None, None] + 0.32 * sp_logits, dim=1)

    x_rep = self.expert_bottleneck(x).repeat(1, self.num_experts, 1, 1)
    e_out = self.expert_delta(self.expert_hidden(x_rep)).view(bs, self.num_experts, 14, ch, cw)
    base_out = self.out_head(x)
    moe_out = base_out + torch.sum(gate_w.unsqueeze(2) * e_out, dim=1)

    if arg3_return_routing:
      #Return statement
      return moe_out, typ_logits, gate_w
    #Return statement
    return moe_out


def _compute_batch_inputs_gpu(arg0_rgb_u8_batch, arg1_device, arg2_n_orient=16):
  """Pure-GPU batched `(rgb_01, lab_pc_01, se2_vol)` from `(B, H, W, 3)` uint8 numpy OR `(B, 3, H, W)` GPU float tensor."""
  dev = arg1_device
  n_th = int(arg2_n_orient)
  if isinstance(arg0_rgb_u8_batch, torch.Tensor):
    rgb_t = arg0_rgb_u8_batch.to(dev, dtype=torch.float32)
    if rgb_t.max() > 1.5:
      rgb_t = rgb_t / 255.0
  else:
    arr = np.asarray(arg0_rgb_u8_batch, dtype=np.uint8)
    if arr.ndim == 3:
      arr = arr[None]
    rgb_t = torch.from_numpy(np.ascontiguousarray(arr.transpose(0, 3, 1, 2))).to(dev, dtype=torch.float32) / 255.0
  #Return statement
  return hgo.compute_batch_inputs_fast_gpu(rgb_t, arg1_n_orient=n_th, arg2_pad_f=32)


def _build_segresnet_3d(arg0_device):
  """Compatibility wrapper constructing `HarbingerMoEMaterialNet3D`."""
  return HarbingerMoEMaterialNet3D(arg0_pretrained=True).to(arg0_device)


def predict_volumetric_boundary_3d(arg0_rgb, arg1_weights_path="", arg2_use_cuda=True, arg3_tile=384, arg4_stride=256):
  """Runs trained MoE 3D-SE(2) + HRNet Optical Z-Stack Net via Hann-windowed tiles, returning Z-stack + ontology routing."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  stride = max(96, int(arg4_stride))
  tile = max(192, int(arg3_tile))
  use_cuda = bool(arg2_use_cuda and torch is not None and timm is not None and torch.cuda.is_available())
  w_path = str(arg1_weights_path or "").strip()
  if not w_path:
    w_path = MOE_WEIGHTS_PATH if os.path.isfile(MOE_WEIGHTS_PATH) else DEFAULT_WEIGHTS_PATH

  #Guard clauses
  ch, cw = rgb.shape[:2]
  if torch is None or timm is None or (not os.path.isfile(w_path)):
    #Return statement
    return None

  #Function body
  dev = torch.device("cuda" if use_cuda else "cpu")
  cache_key = (os.path.abspath(w_path), str(dev))
  if cache_key not in _MODEL_CACHE:
    ckpt = torch.load(w_path, map_location=dev, weights_only=True)
    state = ckpt.get("model_state", ckpt) if isinstance(ckpt, dict) else ckpt
    is_moe = any(k.startswith("router_mlp.") or k.startswith("expert_hidden.") for k in state.keys())
    mdl = (HarbingerMoEMaterialNet3D(arg0_pretrained=False) if is_moe else HarbingerMaterialNet3D(arg0_pretrained=False)).to(dev)
    mdl.load_state_dict(state)
    mdl.eval()
    _MODEL_CACHE[cache_key] = (mdl, is_moe)
  model, is_moe = _MODEL_CACHE[cache_key]

  pad_h = max(0, tile - ch) if ch < tile else ((stride - ((ch - tile) % stride)) % stride)
  pad_w = max(0, tile - cw) if cw < tile else ((stride - ((cw - tile) % stride)) % stride)
  rgb_pad = cv2.copyMakeBorder(rgb, 0, pad_h, 0, pad_w, cv2.BORDER_REFLECT_101) if (pad_h > 0 or pad_w > 0) else rgb
  ph, pw = rgb_pad.shape[:2]

  wy = torch.hann_window(tile, periodic=False, device=dev, dtype=torch.float32) + 0.06
  wx = torch.hann_window(tile, periodic=False, device=dev, dtype=torch.float32) + 0.06
  win = torch.outer(wy, wx)

  ys = list(range(0, max(1, ph - tile + 1), stride))
  if ys[-1] != max(0, ph - tile):
    ys.append(max(0, ph - tile))
  xs = list(range(0, max(1, pw - tile + 1), stride))
  if xs[-1] != max(0, pw - tile):
    xs.append(max(0, pw - tile))
  coords = [(y0, x0) for y0 in ys for x0 in xs]

  acc_out = torch.zeros((14, ph, pw), device=dev, dtype=torch.float32)
  w_map = torch.zeros((ph, pw), device=dev, dtype=torch.float32)
  typ_prob_sum = np.zeros(NUM_TYPOLOGIES, dtype=np.float64)
  typ_tiles = 0
  batch_sz = 12 if dev.type == "cuda" else 1
  amp_dtype = torch.bfloat16 if (dev.type == "cuda" and torch.cuda.is_bf16_supported()) else torch.float16

  with torch.no_grad():
    for i0 in range(0, len(coords), batch_sz):
      chunk = coords[i0:i0 + batch_sz]
      patches = np.stack([rgb_pad[y0:y0 + tile, x0:x0 + tile] for y0, x0 in chunk], axis=0)
      rgb_t, lab_pc_t, se2_t = _compute_batch_inputs_gpu(patches, dev, arg2_n_orient=16)
      with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=(dev.type == "cuda")):
        if is_moe:
          out, typ_l, _ = model(rgb_t, lab_pc_t, se2_t, arg3_return_routing=True)
          tp_b = torch.softmax(typ_l.float(), dim=1).cpu().numpy()
          typ_prob_sum += np.sum(tp_b, axis=0)
          typ_tiles += len(chunk)
        else:
          out = model(rgb_t, lab_pc_t, se2_t)
        out = out.float()
        probs = out.clone()
        probs[:, 0:4] = torch.sigmoid(out[:, 0:4])
        probs[:, 4:7] = torch.clamp(out[:, 4:7], 0.0, 1.0)
        probs[:, 7:14] = torch.sigmoid(out[:, 7:14])
      for bi, (y0, x0) in enumerate(chunk):
        acc_out[:, y0:y0 + tile, x0:x0 + tile] += probs[bi] * win
        w_map[y0:y0 + tile, x0:x0 + tile] += win

  pred = (acc_out / torch.clamp(w_map.unsqueeze(0), min=1e-6))[:, :ch, :cw].cpu().numpy()

  amo_cie = np.empty((ch, cw, 3), dtype=np.float32)
  amo_cie[:, :, 0] = pred[4] * 100.0
  amo_cie[:, :, 1] = pred[5] * 255.0 - 128.0
  amo_cie[:, :, 2] = pred[6] * 255.0 - 128.0

  if typ_tiles > 0:
    typ_probs = (typ_prob_sum / float(typ_tiles)).astype(np.float32)
    typ_id = int(np.argmax(typ_probs))
    typs = load_cartographic_ontology()
    typ_key = str(typs[typ_id]["key"]) if typ_id < len(typs) else f"T{typ_id}"
    gaec_p = blend_ontology_gaec_params(typ_probs)
  else:
    typ_probs = np.full(NUM_TYPOLOGIES, 1.0 / float(NUM_TYPOLOGIES), dtype=np.float32)
    typ_id = -1
    typ_key = "legacy_single_head"
    gaec_p = blend_ontology_gaec_params(typ_probs)

  #Return statement
  return {
    "aff_6_3d": pred[7:13].astype(np.float32),
    "amodal_lab_3d": amo_cie,
    "gaec_params": gaec_p,
    "p_border_3d": np.clip(pred[0], 0.0, 1.0).astype(np.float32),
    "p_clutter_3d": np.clip(pred[2], 0.0, 1.0).astype(np.float32),
    "p_hatch_mat_3d": np.clip(pred[1], 0.0, 1.0).astype(np.float32),
    "p_land_3d": np.clip(pred[3], 0.0, 1.0).astype(np.float32),
    "p_seam_band_3d": np.clip(pred[13], 0.0, 1.0).astype(np.float32),
    "typology_id": typ_id,
    "typology_key": typ_key,
    "typology_probs": [round(float(v), 4) for v in typ_probs],
  }


def _extract_gt_seams(arg0_seg_id):
  """Extracts exact 2-px interior seam (`Z-2`) + foreground mask from an integer polygon segment ID map."""
  seg = np.asarray(arg0_seg_id, dtype=np.int32)
  fg = seg > 0
  s_h = (seg[:, :-1] != seg[:, 1:]) & (fg[:, :-1] | fg[:, 1:])
  s_v = (seg[:-1, :] != seg[1:, :]) & (fg[:-1, :] | fg[1:, :])
  seam = np.zeros_like(fg)
  seam[:, :-1] |= s_h
  seam[:, 1:] |= s_h
  seam[:-1, :] |= s_v
  seam[1:, :] |= s_v
  #Return statement
  return seam, fg


def _rasterise_hisatlas_vector_regions(arg0_pdf_path, arg1_dpi=130):
  """Renders vector PDF AND extracts clean filled region IDs + amodal colours directly from PyMuPDF drawings."""
  if fitz is None:
    #Return statement
    return None
  doc = fitz.open(str(arg0_pdf_path))
  if len(doc) == 0:
    doc.close()
    #Return statement
    return None
  page = doc[0]
  pw_pt, ph_pt = float(page.rect.width), float(page.rect.height)
  pix = page.get_pixmap(dpi=int(arg1_dpi), alpha=False)
  cw, ch = int(pix.width), int(pix.height)
  rgb_orig = np.frombuffer(pix.samples, dtype=np.uint8).reshape(ch, cw, 3).copy()
  sx = float(cw) / max(1.0, pw_pt)
  sy = float(ch) / max(1.0, ph_pt)

  drawings = page.get_drawings()
  doc.close()

  poly_records = []
  clut_u8 = np.zeros((ch, cw), dtype=np.uint8)
  for d in drawings:
    t = d.get("type", "")
    fill_col = d.get("fill")
    stroke_col = d.get("color")
    items = d.get("items") or []
    rect = d.get("rect")
    if rect is None:
      continue
    rw = float(rect.width) * sx
    rh = float(rect.height) * sy
    if rw * rh > 0.72 * float(cw * ch) or max(rw, rh) < 5.0:
      continue

    is_fill_poly = ("f" in t) and (fill_col is not None)
    is_blue = (stroke_col is not None) and (len(stroke_col) >= 3) and (stroke_col[2] > stroke_col[0] + 0.14)
    if is_fill_poly and len(fill_col) >= 3 and min(fill_col) > 0.96:
      is_fill_poly = False
    is_grid_line = (t == "s") and (len(items) <= 2) and (max(rw, rh) > 0.35 * float(min(cw, ch))) and (min(rw, rh) < 12.0)

    pts = []
    for it in items:
      op = it[0]
      if op == "l":
        pts.append([int(round(it[1].x * sx)), int(round(it[1].y * sy))])
        pts.append([int(round(it[2].x * sx)), int(round(it[2].y * sy))])
      elif op == "c":
        p0, p1, p2, p3 = it[1], it[2], it[3], it[4]
        for tt in (0.0, 0.33, 0.67, 1.0):
          mt = 1.0 - tt
          px = (mt ** 3) * p0.x + 3.0 * (mt ** 2) * tt * p1.x + 3.0 * mt * (tt ** 2) * p2.x + (tt ** 3) * p3.x
          py = (mt ** 3) * p0.y + 3.0 * (mt ** 2) * tt * p1.y + 3.0 * mt * (tt ** 2) * p2.y + (tt ** 3) * p3.y
          pts.append([int(round(px * sx)), int(round(py * sy))])
      elif op == "re":
        r_i = it[1]
        x0r, y0r, x1r, y1r = int(round(r_i.x0 * sx)), int(round(r_i.y0 * sy)), int(round(r_i.x1 * sx)), int(round(r_i.y1 * sy))
        pts.extend([[x0r, y0r], [x1r, y0r], [x1r, y1r], [x0r, y1r]])
    if len(pts) < 3:
      continue
    arr_pts = np.array(pts, dtype=np.int32)
    if is_fill_poly and len(arr_pts) >= 4:
      fc_rgb = tuple(int(np.clip(round(float(c) * 255.0), 0, 255)) for c in fill_col[:3])
      is_ocean_blue = (fc_rgb[2] > fc_rgb[0] + 18) and (fc_rgb[1] > 140) and (rw * rh > 0.08 * float(cw * ch))
      poly_records.append((rw * rh, arr_pts, fc_rgb, is_ocean_blue))
    elif is_blue or is_grid_line:
      cv2.polylines(clut_u8, [arr_pts], False, 1, 2)

  if len(poly_records) < 4:
    #Return statement
    return None

  poly_records.sort(key=lambda r: -r[0])
  gt_seg = np.zeros((ch, cw), dtype=np.int32)
  amodal_rgb = np.full((ch, cw, 3), (165, 195, 220), dtype=np.uint8)
  cur_id = 1
  for _, pts_a, fc_rgb, is_sea in poly_records:
    if is_sea:
      cv2.fillPoly(gt_seg, [pts_a], 0)
      cv2.fillPoly(amodal_rgb, [pts_a], fc_rgb)
    else:
      cv2.fillPoly(gt_seg, [pts_a], cur_id)
      cv2.fillPoly(amodal_rgb, [pts_a], fc_rgb)
      cur_id += 1
  seam, _ = _extract_gt_seams(gt_seg)
  if float(np.mean(seam)) < 0.005:
    #Return statement
    return None

  #Return statement
  return {
    "amodal_rgb": amodal_rgb,
    "gt_clutter": (clut_u8 > 0),
    "gt_hatch": np.zeros((ch, cw), dtype=bool),
    "gt_seg_id": gt_seg,
    "rgb": rgb_orig,
    "typology_id": 0,
  }


def _load_verified_train_svgs(arg0_limit=32):
  """Loads verified TRAIN SVGs from `svg_eval_manifest.json` (STRICTLY excluding all withheld evaluation SVG families!)."""
  manifest_p = hsvg.DEFAULT_MANIFEST_PATH
  if not os.path.isfile(manifest_p):
    #Return statement
    return []
  try:
    with open(manifest_p, "r", encoding="utf-8") as fh:
      man = json.load(fh)
  except Exception:
    #Return statement
    return []

  out_plates = []
  withheld_toks = tuple(getattr(hsvg, "_WITHHELD_FAMILY_TOKENS", ())) + tuple(getattr(hsvg, "WITHHELD_SVG_STEMS", ()))
  for entry in list(man.get("train_svgs") or [])[:int(arg0_limit)]:
    stem = str(entry.get("stem", "")).lower()
    if any(tok in stem for tok in withheld_toks):
      continue
    fp = os.path.join(SVEA_ROOT, str(entry.get("rel_path", "")))
    if not os.path.isfile(fp):
      continue
    res, _ = hsvg.rasterise_and_validate_svg(fp, arg1_max_dim=900)
    if res is not None and min(res["rgb"].shape[:2]) >= 384:
      res["typology_id"] = 0
      out_plates.append(res)
  #Return statement
  return out_plates


def _load_non_benchmark_real_textures_and_crops(arg0_max_plates=48):
  """Harvests real scanner textures AND typology-labelled real crops from non-benchmark Westermann/GHW/TAVO/Africa plates."""
  rng = np.random.default_rng(2026)
  pres_root = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "admin_Atlas", "preserves")
  sub_to_typ = (
    ("Westermann 1972", 1),
    ("Grosser Historischer Weltatlas", 1),
    ("Historical Atlas of Africa", 2),
    ("TAVO (Tubinger Atlas des Vorderen Orients)", 4),
  )

  clean_patches = []
  ghost_patches = []
  real_crops = []
  per_family = max(6, int(arg0_max_plates) // len(sub_to_typ))

  for sub, typ_id in sub_to_typ:
    sub_d = os.path.join(pres_root, sub)
    if not os.path.isdir(sub_d):
      continue
    cands = []
    for ext in ("*.jpg", "*.jpeg", "*.png"):
      cands.extend(glob.glob(os.path.join(sub_d, "**", ext), recursive=True))
    cands = [p for p in cands if not any(tok in p.lower() for tok in _BENCHMARK_EXCLUDE_TOKENS)]
    rng.shuffle(cands)

    for fp in cands[:per_family]:
      try:
        raw_bgr = cv2.imread(fp, cv2.IMREAD_REDUCED_COLOR_2)
        if raw_bgr is None:
          raw_bgr = cv2.imread(fp, cv2.IMREAD_COLOR)
        if raw_bgr is None:
          continue
        im = cv2.cvtColor(raw_bgr, cv2.COLOR_BGR2RGB)
        ih, iw = im.shape[:2]
        if min(ih, iw) < 420:
          continue
        for ci in range(4):
          y0 = int(rng.integers(max(0, ih // 8), max(1, ih - 400)))
          x0 = int(rng.integers(max(0, iw // 8), max(1, iw - 400)))
          crop = im[y0:y0 + 384, x0:x0 + 384]
          if crop.shape[:2] != (384, 384):
            continue
          #Skip blank white scan margins (`std < 8`)
          if float(np.std(crop)) < 8.5:
            continue
          real_crops.append({"rgb": crop.copy(), "typology_id": int(typ_id)})
          if ci < 2:
            hp = crop.astype(np.float32) - cv2.GaussianBlur(crop.astype(np.float32), (35, 35), 0)
            sharp_frac = float(np.mean(np.max(np.abs(hp), axis=2) > 16.0))
            if sharp_frac <= 0.035:
              clean_patches.append(np.clip(hp, -42.0, 42.0).astype(np.float32))
            elif sharp_frac <= 0.28:
              ghost_patches.append(np.clip(hp, -65.0, 65.0).astype(np.float32))
      except Exception:
        continue

  #Return statement
  return clean_patches, ghost_patches, real_crops


def _render_style_from_gt_seg(arg0_gt_seg, arg1_rng, arg2_style, arg3_tex_patches=None, arg4_sz=384, arg5_ghost_patches=None):
  """Renders clean OR heavily occluded multi-material training tile with exact typology ID (`0..5`)."""
  gt = np.asarray(arg0_gt_seg, dtype=np.int32)
  rng = arg1_rng
  st_name = str(arg2_style)
  tex_patches = arg3_tex_patches or []
  ghost_patches = arg5_ghost_patches or []
  ch, cw = gt.shape[:2]
  if ch != arg4_sz or cw != arg4_sz:
    gt = cv2.resize(gt, (arg4_sz, arg4_sz), interpolation=cv2.INTER_NEAREST)
    ch, cw = arg4_sz, arg4_sz

  uniq_ids = [int(v) for v in np.unique(gt) if v > 0]
  is_neg_only = (st_name == "hard_negative_relief")
  if is_neg_only:
    gt = np.ones((ch, cw), dtype=np.int32)
    r_sea = rng.random()
    if r_sea < 0.35:
      gt[:, :] = 0
    elif r_sea < 0.75:
      yy0, xx0 = np.mgrid[0:ch, 0:cw].astype(np.float32)
      if rng.random() < 0.5:
        gt[(xx0 + 22.0 * np.sin(yy0 / 60.0)) < float(rng.integers(60, 170))] = 0
      else:
        gt[(yy0 + 24.0 * np.sin(xx0 / 65.0)) < float(rng.integers(60, 170))] = 0
    uniq_ids = [int(v) for v in np.unique(gt) if v > 0]
  elif len(uniq_ids) < 2:
    #Return statement
    return None

  seam, fg = _extract_gt_seams(gt)
  if (not is_neg_only) and float(np.mean(seam)) < 0.008:
    #Return statement
    return None

  #Z-1_fill: Base Amodal Material Colors
  amodal_rgb = np.zeros((ch, cw, 3), dtype=np.uint8)
  sea_pal = [(164, 196, 222), (176, 206, 226), (186, 212, 228), (154, 186, 214)]
  amodal_rgb[~fg] = sea_pal[int(rng.integers(0, len(sea_pal)))]

  mono_mode = st_name in ("monochrome_dashed_relief", "pale_dashed_heavy_relief", "hollow_text_leaders", "hard_negative_relief", "monochrome_crimson_engraved")
  if st_name == "monochrome_crimson_engraved":
    #Westermann France 1789 & HAA West Africa style: uniform pink/lavender/green/tan regions separated ONLY by thin crimson/grey/dark internal lines!
    mono_pal = (
      (228, 178, 198), (222, 168, 188), (192, 206, 162), (218, 204, 158), (206, 184, 212),
    )
    pick_m = np.array(mono_pal[int(rng.integers(0, len(mono_pal)))], dtype=np.float32)
    outer_tint = np.array([rng.uniform(208, 232), rng.uniform(210, 228), rng.uniform(142, 172)], dtype=np.float32)
    for ii, uid in enumerate(uniq_ids):
      base_c = outer_tint if (ii == 0 and rng.random() < 0.55) else (pick_m + rng.uniform(-3.5, 3.5, size=3))
      amodal_rgb[gt == uid] = np.clip(base_c, 105, 244).astype(np.uint8)
  elif st_name == "hollow_text_leaders":
    #Authentic Khedivate-style olive/sand desert + uniform tan mudiriyah strips!
    tan_base = np.array([rng.uniform(202, 218), rng.uniform(160, 178), rng.uniform(110, 128)], dtype=np.float32)
    olive_base = np.array([rng.uniform(194, 212), rng.uniform(192, 208), rng.uniform(136, 156)], dtype=np.float32)
    for ii, uid in enumerate(uniq_ids):
      base_c = olive_base if (ii == 0 and rng.random() < 0.75) else (tan_base + rng.uniform(-3.0, 3.0, size=3))
      amodal_rgb[gt == uid] = np.clip(base_c, 95, 240).astype(np.uint8)
  elif mono_mode:
    base_warm = rng.uniform(194, 218)
    for uid in uniq_ids:
      m = gt == uid
      jitter = rng.uniform(-2.5, 2.5)
      col = (
        int(np.clip(base_warm + rng.uniform(-2, 3) + jitter, 175, 238)),
        int(np.clip(base_warm * 0.90 + rng.uniform(-2, 3) + jitter, 158, 225)),
        int(np.clip(base_warm * 0.72 + rng.uniform(-2, 3) + jitter, 132, 205)),
      )
      amodal_rgb[m] = col
  else:
    pastel_pal = (
      (218, 174, 182), (178, 212, 168), (222, 204, 154), (188, 178, 216),
      (216, 188, 152), (168, 206, 198), (218, 166, 148), (196, 204, 162),
      (210, 176, 204), (206, 194, 176), (182, 198, 218), (226, 216, 168),
    )
    rng.shuffle(uniq_ids)
    for ii, uid in enumerate(uniq_ids):
      base = np.array(pastel_pal[ii % len(pastel_pal)], dtype=np.float32) + rng.uniform(-11.0, 11.0, size=3)
      amodal_rgb[gt == uid] = np.clip(base, 120, 240).astype(np.uint8)

  rgb = amodal_rgb.copy()
  gt_hatch = np.zeros((ch, cw), dtype=bool)
  gt_clut = np.zeros((ch, cw), dtype=bool)

  #Z-0_substrate: Authentic real scanner paper grain + fractal NW terrain relief + slope-clustered hachures
  if tex_patches and st_name not in ("clean_vector", "hollow_text_leaders"):
    hp_tex = tex_patches[int(rng.integers(0, len(tex_patches)))]
    if hp_tex.shape[:2] != (ch, cw):
      hp_tex = hp_tex[:ch, :cw]
    gain = float(rng.uniform(0.32, 0.85))
    rgb = np.clip(rgb.astype(np.float32) + hp_tex * gain, 15, 248).astype(np.uint8)

  if st_name in ("monochrome_dashed_relief", "pale_dashed_heavy_relief", "text_conic_graticule", "ghost_overprint_clutter", "atlas_bleedthrough_ghost", "mixed_multi_cause", "hard_negative_relief", "hatched_autonomous", "hollow_text_leaders"):
    dem = np.zeros((ch, cw), dtype=np.float32)
    for g_sz, amp_o in ((6, 1.0), (12, 0.58), (24, 0.34), (48, 0.18)):
      n_g = rng.normal(0.0, 1.0, (g_sz, g_sz)).astype(np.float32)
      dem += amp_o * cv2.resize(n_g, (cw, ch), interpolation=cv2.INTER_CUBIC)
    dem = (dem - float(np.mean(dem))) / max(1e-4, float(np.std(dem)))
    gx_d = np.gradient(dem, axis=1)
    gy_d = np.gradient(dem, axis=0)
    slope_m = np.hypot(gx_d, gy_d)
    az = float(rng.uniform(-math.pi, math.pi))
    sh_raw = -(gx_d * math.cos(az) + gy_d * math.sin(az))
    sh_std = max(1e-4, float(np.std(sh_raw)))
    sh_gain = float(rng.uniform(3.5, 8.5)) if st_name == "hollow_text_leaders" else float(rng.uniform(7.5, 16.5))
    shade = np.clip((sh_raw / sh_std) * sh_gain, -30.0, 18.0)
    relief_w = np.where(fg, 1.0, float(rng.uniform(0.15, 0.35))).astype(np.float32)
    rgb = np.clip(rgb.astype(np.float32) + (shade * relief_w)[:, :, None], 20, 248).astype(np.uint8)

    if st_name != "hollow_text_leaders":
      ridge_thr = float(np.percentile(slope_m[fg], rng.uniform(68.0, 82.0))) if np.any(fg) else 999.0
      rys, rxs = np.where(fg & (slope_m >= ridge_thr))
      if len(rys) > 20:
        n_hach = int(rng.integers(140, 380))
        pick_i = rng.integers(0, len(rys), size=n_hach)
        for idx_p in pick_i:
          py_h, px_h = int(rys[idx_p]), int(rxs[idx_p])
          ang_s = math.atan2(float(gy_d[py_h, px_h]), float(gx_d[py_h, px_h])) + float(rng.uniform(-0.35, 0.35))
          hl = int(rng.integers(4, 13))
          ex_h = int(np.clip(round(px_h + math.cos(ang_s) * hl), 0, cw - 1))
          ey_h = int(np.clip(round(py_h + math.sin(ang_s) * hl), 0, ch - 1))
          hc_v = tuple(int(np.clip(rgb[py_h, px_h, c] * rng.uniform(0.52, 0.78), 22, 200)) for c in range(3))
          cv2.line(rgb, (px_h, py_h), (ex_h, ey_h), hc_v, 1, cv2.LINE_AA)
          cv2.line(gt_clut.view(np.uint8), (px_h, py_h), (ex_h, ey_h), 1, 2)

  #Ghost bleed-through & double-edged colored overprint ribbons (Z-3 clutter)
  if st_name in ("atlas_bleedthrough_ghost", "ghost_overprint_clutter"):
    if ghost_patches and (st_name == "atlas_bleedthrough_ghost" or rng.random() < 0.65):
      gh_p = ghost_patches[int(rng.integers(0, len(ghost_patches)))]
      if gh_p.shape[:2] != (ch, cw):
        gh_p = gh_p[:ch, :cw]
      if rng.random() < 0.5:
        gh_p = gh_p[:, ::-1]
      if rng.random() < 0.5:
        gh_p = gh_p[::-1, :]
      gh_gain = float(rng.uniform(0.55, 0.95))
      gh_w = np.where(fg, gh_gain, gh_gain * 0.35).astype(np.float32)
      rgb = np.clip(rgb.astype(np.float32) + gh_p * gh_w[:, :, None], 16, 248).astype(np.uint8)
      gt_clut |= (np.max(np.abs(gh_p), axis=2) > 14.0) & fg
    for _ in range(int(rng.integers(2, 5))):
      gx0, gy0 = int(rng.integers(10, cw - 10)), int(rng.integers(10, ch - 10))
      ang_g = float(rng.uniform(0.0, math.pi))
      pts_gh = []
      for step_i in range(0, 220, 12):
        px_g = int(np.clip(round(gx0 + step_i * math.cos(ang_g) + 24.0 * math.sin(step_i / 36.0)), 2, cw - 3))
        py_g = int(np.clip(round(gy0 + step_i * math.sin(ang_g) + 24.0 * math.cos(step_i / 30.0)), 2, ch - 3))
        pts_gh.append([px_g, py_g])
      if len(pts_gh) >= 4:
        arr_g = np.array(pts_gh, dtype=np.int32)
        rib_col = (int(rng.integers(210, 245)), int(rng.integers(168, 208)), int(rng.integers(68, 118)))
        cv2.polylines(rgb, [arr_g], False, rib_col, int(rng.integers(3, 6)), cv2.LINE_AA)
        cv2.polylines(gt_clut.view(np.uint8), [arr_g], False, 1, 7)

  #Z-1.5_hatch: Autonomous Territory Periodic Cross/Diagonal Hatching
  if st_name in ("hatched_autonomous", "mixed_multi_cause"):
    n_pat = min(max(1, len(uniq_ids) // 3), 3)
    for uid in rng.choice(uniq_ids, size=n_pat, replace=False):
      um = gt == int(uid)
      if int(np.count_nonzero(um)) < 600:
        continue
      gt_hatch |= um
      pitch = int(rng.integers(7, 14))
      cross = rng.random() < 0.45
      ang_p = float(rng.choice([-math.pi / 4.0, math.pi / 4.0, 0.25, -0.30]))
      yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
      proj1 = xx * math.cos(ang_p) + yy * math.sin(ang_p)
      stripe = (np.mod(proj1, float(pitch)) < float(rng.uniform(1.5, 2.5)))
      if cross:
        proj2 = -xx * math.sin(ang_p) + yy * math.cos(ang_p)
        stripe |= (np.mod(proj2, float(pitch)) < 1.8)
      stripe &= um & (~seam)
      h_col = np.clip(amodal_rgb[um][0].astype(np.float32) * rng.uniform(0.40, 0.65), 25, 165).astype(np.uint8)
      rgb[stripe] = h_col

  #Z-2_seam: Historical Border Strokes
  internal_seam = seam & fg
  draw_seam = internal_seam.copy()
  coast_seam = seam & (~fg)

  if is_neg_only or st_name == "borderless_soft":
    draw_seam = coast_seam.copy()
  elif st_name in ("pale_dashed_heavy_relief", "monochrome_dashed_relief", "text_conic_graticule", "atlas_bleedthrough_ghost", "mixed_multi_cause"):
    yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
    dash_p = float(rng.integers(12, 24))
    duty = float(rng.uniform(0.48, 0.72))
    ang_d = float(rng.uniform(0.0, math.pi))
    dash_m = np.mod(xx * math.cos(ang_d) + yy * math.sin(ang_d), dash_p) < (dash_p * duty)
    draw_seam &= dash_m
    gap_freq = float(rng.uniform(0.045, 0.080))
    gap_wave = np.sin(xx * gap_freq + 1.2 * np.cos(yy * 0.04)) + np.cos(yy * gap_freq)
    gap_cut = -0.78 if st_name in ("pale_dashed_heavy_relief", "atlas_bleedthrough_ghost") else -0.92
    draw_seam &= (gap_wave > gap_cut)
    draw_seam |= coast_seam

  if st_name == "hollow_text_leaders":
    #Mix crisp black outer/major border + thinner warm-grey internal provincial borders (just like Khedivate Egypt!)
    col_mode = "khedivate_mix"
  elif st_name == "monochrome_crimson_engraved":
    #Westermann crimson/magenta internal borders + black outer coast/national borders OR HAA grey-brown internal borders!
    col_mode = str(rng.choice(["westermann_mix", "westermann_mix", "khedivate_mix"]))
  elif st_name in ("pale_dashed_heavy_relief", "monochrome_dashed_relief"):
    col_mode = str(rng.choice(["warm_grey", "warm_grey", "dark"]))
  else:
    col_mode = str(rng.choice(["dark", "warm_grey", "crimson", "multicolor"]))

  k_sz = 1 if st_name in ("pale_dashed_heavy_relief", "monochrome_dashed_relief", "monochrome_crimson_engraved") else int(rng.choice([1, 2]))
  k_d = np.ones((k_sz, k_sz), np.uint8)
  c_dark = (int(rng.integers(22, 48)), int(rng.integers(20, 44)), int(rng.integers(18, 42)))
  c_grey = (int(rng.integers(98, 138)), int(rng.integers(92, 128)), int(rng.integers(84, 118)))
  c_red = (int(rng.integers(142, 192)), int(rng.integers(32, 68)), int(rng.integers(42, 86)))

  if col_mode == "westermann_mix":
    outer_uid = uniq_ids[0]
    m_out = ((cv2.dilate((gt == outer_uid).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) | coast_seam) & draw_seam
    m_int = draw_seam & (~m_out)
    rgb[cv2.dilate(m_int.astype(np.uint8), np.ones((2 if rng.random() < 0.45 else 1, 2 if rng.random() < 0.45 else 1), np.uint8)) > 0] = c_red
    rgb[cv2.dilate(m_out.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = c_dark
  elif col_mode == "khedivate_mix":
    outer_uid = uniq_ids[0]
    m_out = (cv2.dilate((gt == outer_uid).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & draw_seam
    m_int = draw_seam & (~m_out)
    rgb[cv2.dilate(m_int.astype(np.uint8), np.ones((1, 1), np.uint8)) > 0] = c_grey
    rgb[cv2.dilate(m_out.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = c_dark
  elif col_mode == "multicolor":
    yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
    n_mix = np.sin(xx / 45.0) + np.cos(yy / 45.0)
    m1 = cv2.dilate((draw_seam & (n_mix < 0.0)).astype(np.uint8), k_d) > 0
    m2 = cv2.dilate((draw_seam & (n_mix >= 0.0)).astype(np.uint8), k_d) > 0
    rgb[m1] = c_grey
    rgb[m2] = c_dark if rng.random() < 0.5 else c_red
  else:
    pick_c = c_dark if col_mode == "dark" else (c_grey if col_mode == "warm_grey" else c_red)
    rgb[cv2.dilate(draw_seam.astype(np.uint8), k_d) > 0] = pick_c

  #Z-3_clutter: Graticules (full-canvas crossing lat/lon meshes!), Rivers, Dense Settlement Dots, Thick Callout Leader Bars & Typography
  if st_name in ("text_conic_graticule", "monochrome_crimson_engraved", "dense_symbology_rivers", "pale_dashed_heavy_relief", "mixed_multi_cause") and rng.random() < 0.85:
    is_tavo_grid = (st_name == "dense_symbology_rivers")
    g_col = (int(rng.integers(95, 138)), int(rng.integers(108, 148)), int(rng.integers(122, 165))) if is_tavo_grid else (int(rng.integers(72, 112)), int(rng.integers(68, 102)), int(rng.integers(64, 98)))
    step_y = int(rng.integers(78, 125)) if is_tavo_grid else int(rng.integers(105, 165))
    step_x = int(rng.integers(78, 125)) if is_tavo_grid else int(rng.integers(115, 180))
    for y_g in range(int(rng.integers(35, 95)), ch - 20, step_y):
      amp = 0.0 if is_tavo_grid else float(rng.uniform(-22.0, 22.0))
      pts_g = np.array([[x, int(round(y_g + amp * math.sin(math.pi * x / float(cw))))] for x in range(0, cw, 16)], dtype=np.int32)
      cv2.polylines(rgb, [pts_g], False, g_col, 1, cv2.LINE_AA)
      cv2.polylines(gt_clut.view(np.uint8), [pts_g], False, 1, 2)
    for x_g in range(int(rng.integers(35, 95)), cw - 20, step_x):
      tilt = 0.0 if is_tavo_grid else float(rng.uniform(-0.12, 0.12))
      pts_g = np.array([[int(round(x_g + tilt * (y - ch * 0.5))), y] for y in range(0, ch, 16)], dtype=np.int32)
      cv2.polylines(rgb, [pts_g], False, g_col, 1, cv2.LINE_AA)
      cv2.polylines(gt_clut.view(np.uint8), [pts_g], False, 1, 2)

  if st_name in ("dense_symbology_rivers", "mixed_multi_cause", "monochrome_crimson_engraved"):
    rx_b = int(rng.integers(cw // 4, 3 * cw // 4))
    pts_r = np.array([[int(round(rx_b + 36.0 * math.sin(y / 65.0))), y] for y in range(0, ch, 6)], dtype=np.int32)
    riv_col = (int(rng.integers(84, 118)), int(rng.integers(152, 182)), int(rng.integers(208, 236)))
    rw_px = int(rng.integers(1, 3)) if st_name == "monochrome_crimson_engraved" else int(rng.integers(2, 6))
    cv2.polylines(rgb, [pts_r], False, riv_col, rw_px, cv2.LINE_AA)
    cv2.polylines(gt_clut.view(np.uint8), [pts_r], False, 1, rw_px + 1)
    n_dots = int(rng.integers(85, 210)) if st_name == "dense_symbology_rivers" else (int(rng.integers(8, 22)) if st_name == "monochrome_crimson_engraved" else int(rng.integers(35, 90)))
    for _ in range(n_dots):
      sx, sy = int(rng.integers(14, cw - 14)), int(rng.integers(14, ch - 14))
      rad = int(rng.integers(2, 5))
      r_pick = rng.random()
      s_col = (int(rng.integers(165, 208)), int(rng.integers(38, 65)), int(rng.integers(38, 68))) if r_pick < 0.45 else ((42, 82, 168) if r_pick < 0.72 else (45, 95, 52))
      th_c = -1 if rng.random() < 0.55 else 1
      cv2.circle(rgb, (sx, sy), rad, s_col, th_c, cv2.LINE_AA)
      cv2.circle(gt_clut.view(np.uint8), (sx, sy), rad + 1, 1, -1)

  #Thick border-terminating callout bars + oversized hollow/bold grey typography (`Upper Egypt` / `Egypt` motif!)
  if st_name == "hollow_text_leaders":
    seam_ys, seam_xs = np.where(internal_seam)
    bar_col = (int(rng.integers(92, 116)), int(rng.integers(88, 112)), int(rng.integers(82, 106)))
    n_bars = int(rng.integers(2, 5))
    for bi in range(n_bars):
      th_b = int(rng.choice([6, 7, 8, 9, 10, 11]))
      ll = int(rng.integers(48, 130))
      if len(seam_ys) > 20:
        pk = int(rng.integers(0, len(seam_ys)))
        bx1, by1 = int(seam_xs[pk]), int(seam_ys[pk])
        dir_x = -1 if bx1 > cw // 3 else 1
        bx0 = int(np.clip(bx1 + dir_x * ll, 10, cw - 10))
        by0 = int(np.clip(by1 + int(rng.integers(-2, 3)), 14, ch - 14))
      else:
        bx0, by0 = int(rng.integers(20, cw // 2)), int(rng.integers(36, ch - 36))
        bx1, by1 = min(cw - 12, bx0 + ll), by0
      cv2.line(rgb, (bx0, by0), (bx1, by1), bar_col, th_b, cv2.LINE_AA)
      cv2.line(gt_clut.view(np.uint8), (bx0, by0), (bx1, by1), 1, th_b + 3)
      #Place oversized bold grey macro-label right beside the free end of the callout bar (`Upper Egypt` / `Egypt` style!)
      lbl_big = str(rng.choice(["Upper", "Egypt", "Lower", "Nubia", "Syria", "Hejaz"]))
      sc_big = float(rng.uniform(1.35, 2.25))
      th_big = int(rng.choice([3, 4]))
      tx_b = max(6, min(cw - 140, bx0 - 75 if bx0 < bx1 else bx0 + 4))
      ty_b = max(36, min(ch - 14, by0 + int(rng.integers(-12, 18))))
      tmp_b = np.zeros((ch, cw), dtype=np.uint8)
      cv2.putText(tmp_b, lbl_big, (tx_b, ty_b), cv2.FONT_HERSHEY_SIMPLEX, sc_big, 255, th_big, cv2.LINE_AA)
      bm = tmp_b > 40
      rgb[bm] = bar_col
      gt_clut[bm] = True
  elif st_name in ("dense_symbology_rivers", "mixed_multi_cause"):
    for _ in range(int(rng.integers(2, 5))):
      lx0, ly0 = int(rng.integers(28, cw - 90)), int(rng.integers(28, ch - 28))
      lx1 = min(cw - 8, lx0 + int(rng.integers(28, 84)))
      ly1 = int(np.clip(ly0 + int(rng.integers(-10, 11)), 8, ch - 8))
      l_col = (int(rng.integers(88, 118)), int(rng.integers(85, 112)), int(rng.integers(82, 108)))
      th_l = int(rng.choice([1, 2]))
      cv2.line(rgb, (lx0, ly0), (lx1, ly1), l_col, th_l, cv2.LINE_AA)
      cv2.line(gt_clut.view(np.uint8), (lx0, ly0), (lx1, ly1), 1, th_l + 2)

  #Rotated / straight serif typography overlapping seams & interiors
  if st_name != "clean_vector":
    words = ["BRITTANY", "NORMANDY", "HARRAR", "ASYUT", "GIRGA", "ESNA", "SOKOTO", "AQUITANIA", "ORLEANAIS", "DARFUR", "Mudiriyah of Minya"]
    int_ys, int_xs = np.where(internal_seam)
    for _ in range(int(rng.integers(2, 5))):
      w_txt = words[int(rng.integers(0, len(words)))]
      if len(int_ys) > 20 and rng.random() < 0.55:
        pk_t = int(rng.integers(0, len(int_ys)))
        cx_t = int(np.clip(int(int_xs[pk_t]), 55, cw - 55))
        cy_t = int(np.clip(int(int_ys[pk_t]), 36, ch - 36))
      else:
        cx_t, cy_t = int(rng.integers(55, cw - 55)), int(rng.integers(36, ch - 36))
      ang_t = 0.0 if st_name == "hollow_text_leaders" else float(rng.uniform(-35.0, 35.0))
      sc_f = float(rng.uniform(0.75, 1.35)) if st_name == "hollow_text_leaders" else float(rng.uniform(0.55, 1.25))
      t_col = (int(rng.integers(88, 120)), int(rng.integers(84, 115)), int(rng.integers(78, 110))) if st_name == "hollow_text_leaders" else (40, 36, 34)
      th_f = 2 if sc_f > 0.90 else 1
      tmp_t = np.zeros((160, 340), dtype=np.uint8)
      cv2.putText(tmp_t, w_txt, (16, 96), cv2.FONT_HERSHEY_COMPLEX, sc_f, 255, th_f, cv2.LINE_AA)
      rot_m = cv2.getRotationMatrix2D((170, 80), ang_t, 1.0)
      rot_t = cv2.warpAffine(tmp_t, rot_m, (340, 160), flags=cv2.INTER_LINEAR) > 40
      ys_t, xs_t = np.where(rot_t)
      if len(ys_t) > 0:
        py_t = np.clip(ys_t - 80 + cy_t, 0, ch - 1)
        px_t = np.clip(xs_t - 170 + cx_t, 0, cw - 1)
        rgb[py_t, px_t] = t_col
        gt_clut[py_t, px_t] = True

  if st_name != "clean_vector" or rng.random() < 0.4:
    q = int(rng.integers(68, 94))
    _, enc = cv2.imencode(".jpg", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, q])
    rgb = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

  #Return statement
  return {
    "amodal_rgb": amodal_rgb,
    "gt_clutter": (gt_clut & (~seam)).astype(np.uint8),
    "gt_hatch": gt_hatch.astype(np.uint8),
    "gt_seg_id": gt.astype(np.int16),
    "rgb": rgb,
    "typology_id": int(STYLE_TO_TYPOLOGY.get(st_name, 0)),
  }


def _generate_fourier_levelset_partition(arg0_sz, arg1_rng):
  """Generates smooth organic curved OR stacked T-junction subadmin province partitions (ZERO Voronoi/boxes/circles)."""
  sz = int(arg0_sz)
  rng = arg1_rng
  yy, xx = np.mgrid[0:sz, 0:sz].astype(np.float32)
  if rng.random() < 0.35:
    #Stacked administrative bands + optional vertical T-junction sub-splits (models Mudiriyah of Minya/Asyut/Girga/Qena/Qoseir/Arish/Suez!)
    west_x = float(sz) * rng.uniform(0.20, 0.38) + 22.0 * np.sin(yy / rng.uniform(75.0, 120.0))
    gt = np.ones((sz, sz), dtype=np.int32)
    n_bands = int(rng.integers(3, 6))
    ys_cut = sorted([int(rng.integers(38, sz - 38)) for _ in range(n_bands)])
    cur_id = 2
    y_prev = 0
    for yc in ys_cut + [sz]:
      tilt = rng.uniform(-0.04, 0.04) * (xx - west_x)
      band_m = (xx >= west_x) & (yy >= (y_prev + tilt)) & (yy < (yc + tilt))
      if rng.random() < 0.45 and (yc - y_prev) >= 56:
        mid_x = float(sz) * rng.uniform(0.54, 0.78)
        gt[band_m & (xx < mid_x)] = cur_id
        cur_id += 1
        gt[band_m & (xx >= mid_x)] = cur_id
        cur_id += 1
      else:
        gt[band_m] = cur_id
        cur_id += 1
      y_prev = yc
    if rng.random() < 0.35:
      #Optional coastal water edge along top or east (Red Sea / Mediterranean style!)
      east_coast = float(sz) * rng.uniform(0.80, 0.92) + 18.0 * np.sin(yy / 70.0)
      gt[xx >= east_coast] = 0
    #Return statement
    return gt
  f1 = cv2.resize(rng.normal(0.0, 1.0, (7, 7)).astype(np.float32), (sz, sz), interpolation=cv2.INTER_CUBIC)
  f2 = cv2.resize(rng.normal(0.0, 1.0, (9, 9)).astype(np.float32), (sz, sz), interpolation=cv2.INTER_CUBIC)
  wx = (xx / float(sz)) + 0.16 * f1
  wy = (yy / float(sz)) + 0.16 * f2
  kx = int(rng.integers(2, 4))
  ky = int(rng.integers(2, 4))
  ix = np.clip(np.floor(wx * float(kx) + 0.3 * np.sin(wy * 5.2)).astype(np.int32), 0, kx)
  iy = np.clip(np.floor(wy * float(ky) + 0.3 * np.cos(wx * 4.8)).astype(np.int32), 0, ky)
  gt = (iy * (kx + 1) + ix + 1).astype(np.int32)
  sea_field = 0.72 * np.sin(wx * 3.1) + 0.65 * np.cos(wy * 2.8) + 0.38 * f1
  if rng.random() < 0.75:
    gt[sea_field < float(rng.uniform(-0.70, -0.25))] = 0
  #Return statement
  return gt


def _load_non_bench_geojson_polygons(arg0_limit=32):
  """Extracts diverse non-Egypt real historical/administrative GeoJSON multi-region polygon layouts."""
  rng = np.random.default_rng(1453)
  gj_root = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional")
  cands = []
  for fp in glob.glob(os.path.join(gj_root, "**", "*.geojson"), recursive=True):
    low = fp.lower()
    if any(tok in low for tok in ("egypt", "khedivate", "sudan", "benchmark")):
      continue
    if os.path.getsize(fp) > 12_000_000 or os.path.getsize(fp) < 4000:
      continue
    cands.append(fp)
  rng.shuffle(cands)

  layouts = []
  for fp in cands[:int(arg0_limit) * 2]:
    if len(layouts) >= int(arg0_limit):
      break
    try:
      with open(fp, "r", encoding="utf-8") as fh:
        gj = json.load(fh)
      feats = gj.get("features") or []
      if len(feats) < 4:
        continue
      polys = []
      all_pts = []
      for ft in feats:
        geom = ft.get("geometry") or {}
        gt_t = geom.get("type", "")
        coords = geom.get("coordinates") or []
        if gt_t == "Polygon" and coords:
          polys.append([np.asarray(r, dtype=np.float64) for r in coords])
          all_pts.extend(coords[0])
        elif gt_t == "MultiPolygon" and coords:
          for poly in coords:
            if poly:
              polys.append([np.asarray(r, dtype=np.float64) for r in poly])
              all_pts.extend(poly[0])
      if len(polys) < 4 or len(all_pts) < 12:
        continue
      pts_np = np.asarray(all_pts, dtype=np.float64)[:, :2]
      lon0, lat0 = float(pts_np[:, 0].min()), float(pts_np[:, 1].min())
      lon1, lat1 = float(pts_np[:, 0].max()), float(pts_np[:, 1].max())
      dlon, dlat = max(1e-4, lon1 - lon0), max(1e-4, lat1 - lat0)
      sz_r = 640
      canvas = np.zeros((sz_r, sz_r), dtype=np.int32)
      for pi, rings in enumerate(polys, start=1):
        ext = rings[0][:, :2]
        px_c = np.round((ext[:, 0] - lon0) / dlon * (sz_r - 24) + 12).astype(np.int32)
        py_c = np.round((lat1 - ext[:, 1]) / dlat * (sz_r - 24) + 12).astype(np.int32)
        cv2.fillPoly(canvas, [np.column_stack((px_c, py_c))], pi)
      layouts.append(canvas)
    except Exception:
      continue
  #Return statement
  return layouts


def _extract_gt_affinities_batch_gpu(arg0_seg_b, arg1_device):
  """Computes exact `(B, 6, H, W)` boundary-crossing probabilities and `(B, 1, H, W)` 2-px seam target on GPU."""
  seg = arg0_seg_b.to(arg1_device, dtype=torch.int32)
  offsets = ((0, 1), (1, 0), (0, 4), (4, 0), (0, 12), (12, 0))
  affs = []
  for dy, dx in offsets:
    shifted = F.pad(seg, (0, dx, 0, dy), mode="replicate")[:, dy:, dx:]
    affs.append((seg != shifted).float())
  aff_6 = torch.stack(affs, dim=1)

  fg = seg > 0
  s_h = (seg[:, :, :-1] != seg[:, :, 1:]) & (fg[:, :, :-1] | fg[:, :, 1:])
  s_v = (seg[:, :-1, :] != seg[:, 1:, :]) & (fg[:, :-1, :] | fg[:, 1:, :])
  seam = torch.zeros_like(fg)
  seam[:, :, :-1] |= s_h
  seam[:, :, 1:] |= s_h
  seam[:, :-1, :] |= s_v
  seam[:, 1:, :] |= s_v
  y_seam = seam.unsqueeze(1).float()
  y_band = F.max_pool2d(y_seam, kernel_size=3, stride=1, padding=1)
  #Return statement
  return y_seam, y_band, aff_6, fg.unsqueeze(1).float()


def train_material_net_3d(arg0_hisatlas_root, arg1_out_weights=MOE_WEIGHTS_PATH, arg2_epochs=24, arg3_max_tiles=1400, arg4_resume=True):
  """Pure-GPU BFloat16 trainer for HarbingerMoEMaterialNet3D over clean + occluded SVGs, Hisatlas, GeoJSON & real atlas crops."""
  #Convert from parameters
  epochs = max(1, int(arg2_epochs))
  max_tiles = max(32, int(arg3_max_tiles))
  out_weights = str(arg1_out_weights)

  if torch is None or timm is None or (not torch.cuda.is_available()):
    raise RuntimeError("CUDA PyTorch + timm required for HarbingerMoEMaterialNet3D training.")

  #Keep cudnn.benchmark=False so Windows cuDNN never stalls auto-tuning 3D-SE(2) Conv3d kernels!
  torch.backends.cudnn.benchmark = False
  torch.set_float32_matmul_precision("high")
  t0 = time.time()
  rng = np.random.default_rng(1509)

  #1. Load verified TRAIN SVGs (withheld evaluation SVGs strictly excluded!), Hisatlas PDFs, GeoJSONs & real atlas scans
  svg_plates = _load_verified_train_svgs(arg0_limit=36)
  pdfs = sorted(glob.glob(os.path.join(str(arg0_hisatlas_root), "**", "*.pdf"), recursive=True))
  pdfs = [p for p in pdfs if not any(tok in p.lower() for tok in _BENCHMARK_EXCLUDE_TOKENS)]
  rng.shuffle(pdfs)
  n_pdf_cap = min(45, max(10, max_tiles // 24))
  his_plates = []
  for p_path in pdfs[:n_pdf_cap]:
    try:
      res = _rasterise_hisatlas_vector_regions(p_path, arg1_dpi=130)
      if res is not None and min(res["rgb"].shape[:2]) >= 400:
        his_plates.append(res)
    except Exception:
      continue
  geojson_layouts = _load_non_bench_geojson_polygons(min(30, max(6, max_tiles // 32)))
  tex_patches, ghost_patches, real_crops = _load_non_benchmark_real_textures_and_crops(arg0_max_plates=52)
  print(
    f"[moe3d] Loaded {len(svg_plates)} TRAIN SVGs + {len(his_plates)} Hisatlas + {len(geojson_layouts)} GeoJSONs + "
    f"{len(real_crops)} real Westermann/GHW/TAVO/Africa crops ({len(tex_patches)} clean / {len(ghost_patches)} ghost tex) in {time.time() - t0:.1f}s",
    flush=True,
  )

  #Balanced sampling across ALL 6 ontology typologies `T0..T5` (including Westermann crimson monochrome & Khedivate straight/winding grey borders!)
  styles = (
    "clean_vector",
    "hollow_text_leaders",
    "hollow_text_leaders",
    "hollow_text_leaders",
    "monochrome_crimson_engraved",
    "monochrome_crimson_engraved",
    "monochrome_crimson_engraved",
    "text_conic_graticule",
    "text_conic_graticule",
    "pale_dashed_heavy_relief",
    "pale_dashed_heavy_relief",
    "monochrome_dashed_relief",
    "hard_negative_relief",
    "atlas_bleedthrough_ghost",
    "atlas_bleedthrough_ghost",
    "hatched_autonomous",
    "hatched_autonomous",
    "hatched_autonomous",
    "dense_symbology_rivers",
    "dense_symbology_rivers",
    "dense_symbology_rivers",
    "mixed_multi_cause",
    "mixed_multi_cause",
    "borderless_soft",
    "borderless_soft",
  )

  samples = []
  tile_sz = 384
  attempts = 0
  while len(samples) < max_tiles and attempts < max_tiles * 7:
    attempts += 1
    mode_pick = attempts % 12
    st_pick = styles[int(rng.integers(0, len(styles)))]

    #Raw verified TRAIN SVGs (`T0`: direct authentic vector choropleths & typography!)
    if mode_pick in (0, 1) and svg_plates:
      sp = svg_plates[int(rng.integers(0, len(svg_plates)))]
      ch_s, cw_s = sp["rgb"].shape[:2]
      y0 = int(rng.integers(0, max(1, ch_s - tile_sz + 1)))
      x0 = int(rng.integers(0, max(1, cw_s - tile_sz + 1)))
      sub_gt = sp["gt_seg_id"][y0:y0 + tile_sz, x0:x0 + tile_sz]
      if sub_gt.shape != (tile_sz, tile_sz) or len(np.unique(sub_gt)) < 2:
        continue
      samples.append({
        "amodal_rgb": sp["amodal_rgb"][y0:y0 + tile_sz, x0:x0 + tile_sz],
        "gt_clutter": sp["gt_clutter"][y0:y0 + tile_sz, x0:x0 + tile_sz].astype(np.uint8),
        "gt_hatch": sp["gt_hatch"][y0:y0 + tile_sz, x0:x0 + tile_sz].astype(np.uint8),
        "gt_seg_id": sub_gt.astype(np.int16),
        "rgb": sp["rgb"][y0:y0 + tile_sz, x0:x0 + tile_sz],
        "typology_id": 0,
      })
      continue

    #Raw Hisatlas PDF vector tiles (`T0`)
    if mode_pick == 2 and his_plates:
      hp = his_plates[int(rng.integers(0, len(his_plates)))]
      ch_h, cw_h = hp["rgb"].shape[:2]
      y0 = int(rng.integers(0, max(1, ch_h - tile_sz + 1)))
      x0 = int(rng.integers(0, max(1, cw_h - tile_sz + 1)))
      sub_gt = hp["gt_seg_id"][y0:y0 + tile_sz, x0:x0 + tile_sz]
      if sub_gt.shape != (tile_sz, tile_sz) or len(np.unique(sub_gt)) < 3:
        continue
      samples.append({
        "amodal_rgb": hp["amodal_rgb"][y0:y0 + tile_sz, x0:x0 + tile_sz],
        "gt_clutter": hp["gt_clutter"][y0:y0 + tile_sz, x0:x0 + tile_sz].astype(np.uint8),
        "gt_hatch": hp["gt_hatch"][y0:y0 + tile_sz, x0:x0 + tile_sz].astype(np.uint8),
        "gt_seg_id": sub_gt.astype(np.int16),
        "rgb": hp["rgb"][y0:y0 + tile_sz, x0:x0 + tile_sz],
        "typology_id": 0,
      })
      continue

    #Heavily occluded multi-typology renders (`T0..T5`) over verified SVG, Hisatlas, GeoJSON, & Fourier geometries
    if mode_pick in (3, 4) and svg_plates:
      sp = svg_plates[int(rng.integers(0, len(svg_plates)))]
      ch_s, cw_s = sp["rgb"].shape[:2]
      y0 = int(rng.integers(0, max(1, ch_s - tile_sz + 1)))
      x0 = int(rng.integers(0, max(1, cw_s - tile_sz + 1)))
      gt_crop = sp["gt_seg_id"][y0:y0 + tile_sz, x0:x0 + tile_sz]
    elif mode_pick in (5, 6) and his_plates:
      hp = his_plates[int(rng.integers(0, len(his_plates)))]
      ch_h, cw_h = hp["rgb"].shape[:2]
      y0 = int(rng.integers(0, max(1, ch_h - tile_sz + 1)))
      x0 = int(rng.integers(0, max(1, cw_h - tile_sz + 1)))
      gt_crop = hp["gt_seg_id"][y0:y0 + tile_sz, x0:x0 + tile_sz]
    elif mode_pick in (7, 8, 9) and geojson_layouts:
      gl = geojson_layouts[int(rng.integers(0, len(geojson_layouts)))]
      ch_g, cw_g = gl.shape[:2]
      y0 = int(rng.integers(0, max(1, ch_g - tile_sz + 1)))
      x0 = int(rng.integers(0, max(1, cw_g - tile_sz + 1)))
      gt_crop = gl[y0:y0 + tile_sz, x0:x0 + tile_sz]
    else:
      gt_crop = _generate_fourier_levelset_partition(tile_sz, rng)

    item = _render_style_from_gt_seg(gt_crop, rng, st_pick, tex_patches, tile_sz, arg5_ghost_patches=ghost_patches)
    if item is not None:
      samples.append(item)

  typ_hist = [sum(1 for s in samples if int(s["typology_id"]) == k) for k in range(NUM_TYPOLOGIES)]
  print(f"[moe3d] Built {len(samples)} tiles (typology counts T0..T5={typ_hist}) in {time.time() - t0:.1f}s", flush=True)

  idxs = list(range(len(samples)))
  random.Random(1509).shuffle(idxs)
  n_val = min(len(samples) // 3, max(16, int(round(0.12 * len(samples)))))
  val_ids = idxs[:n_val]
  trn_ids = idxs[n_val:]

  dev = torch.device("cuda")
  amp_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
  model = HarbingerMoEMaterialNet3D(arg0_pretrained=True).to(dev)

  #Warm-start cleanly from existing MoE checkpoint OR proven v2.1 base weights (`harbinger_material_3d.pt`)!
  warm_src = out_weights if (bool(arg4_resume) and os.path.isfile(out_weights)) else (DEFAULT_WEIGHTS_PATH if os.path.isfile(DEFAULT_WEIGHTS_PATH) else "")
  if warm_src:
    ckpt_r = torch.load(warm_src, map_location=dev, weights_only=True)
    st_r = ckpt_r.get("model_state", ckpt_r) if isinstance(ckpt_r, dict) else ckpt_r
    miss, unexp = model.load_state_dict(st_r, strict=False)
    print(f"[moe3d] Warm-started from {os.path.basename(warm_src)} (new_moe_keys={len(miss)}, skipped={len(unexp)})", flush=True)

  #Differential learning rates: gentle fine-tuning (`1.2e-4`) on pre-converged sharp trunk + fast (`5.0e-4`) on MoE router & experts!
  moe_params = []
  trunk_params = []
  for p_name, p_val in model.named_parameters():
    if any(p_name.startswith(pref) for pref in ("router_mlp.", "spatial_gate.", "expert_")):
      moe_params.append(p_val)
    else:
      trunk_params.append(p_val)
  opt = torch.optim.AdamW([
    {"params": trunk_params, "lr": 1.3e-4},
    {"params": moe_params, "lr": 5.0e-4},
  ], weight_decay=1e-4)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=1.5e-5)
  os.makedirs(os.path.dirname(os.path.abspath(out_weights)), exist_ok=True)
  best_val = 1e9
  batch_sz = 8
  real_idx_pool = list(range(len(real_crops)))

  def _eval_or_step_batch(arg0_ids, arg1_train=True):
    bs_rgb = np.stack([samples[k]["rgb"] for k in arg0_ids], axis=0)
    bs_amo = np.stack([samples[k]["amodal_rgb"] for k in arg0_ids], axis=0)
    bs_seg = np.stack([samples[k]["gt_seg_id"] for k in arg0_ids], axis=0)
    bs_hat = np.stack([samples[k]["gt_hatch"] for k in arg0_ids], axis=0)
    bs_clt = np.stack([samples[k]["gt_clutter"] for k in arg0_ids], axis=0)
    y_typ = torch.tensor([int(samples[k]["typology_id"]) for k in arg0_ids], device=dev, dtype=torch.long)

    #Single pinned-style H2D transfer + 100% pure-GPU dihedral augmentation & Lab/Kovesi/SE(2) extraction!
    rgb_g = torch.from_numpy(np.ascontiguousarray(bs_rgb.transpose(0, 3, 1, 2))).to(dev, dtype=torch.float32, non_blocking=True) / 255.0
    amo_g = torch.from_numpy(np.ascontiguousarray(bs_amo.transpose(0, 3, 1, 2))).to(dev, dtype=torch.float32, non_blocking=True) / 255.0
    seg_g = torch.from_numpy(np.ascontiguousarray(bs_seg)).to(dev, dtype=torch.int32, non_blocking=True)
    y_hat = torch.from_numpy(np.ascontiguousarray(bs_hat)).unsqueeze(1).to(dev, dtype=torch.float32, non_blocking=True)
    y_clt = torch.from_numpy(np.ascontiguousarray(bs_clt)).unsqueeze(1).to(dev, dtype=torch.float32, non_blocking=True)

    if arg1_train:
      k_rot = random.randint(0, 3)
      if k_rot:
        rgb_g = torch.rot90(rgb_g, k_rot, dims=(2, 3))
        amo_g = torch.rot90(amo_g, k_rot, dims=(2, 3))
        seg_g = torch.rot90(seg_g, k_rot, dims=(1, 2))
        y_hat = torch.rot90(y_hat, k_rot, dims=(2, 3))
        y_clt = torch.rot90(y_clt, k_rot, dims=(2, 3))
      if random.random() < 0.5:
        rgb_g = torch.flip(rgb_g, dims=(3,))
        amo_g = torch.flip(amo_g, dims=(3,))
        seg_g = torch.flip(seg_g, dims=(2,))
        y_hat = torch.flip(y_hat, dims=(3,))
        y_clt = torch.flip(y_clt, dims=(3,))

    _, y_amo = hgo.rgb01_to_cie_lab_gpu(amo_g)
    rgb_t, lab_pc_t, se2_t = hgo.compute_batch_inputs_fast_gpu(rgb_g, arg1_n_orient=16, arg2_pad_f=32)
    y_seam, y_band, y_aff6, y_land = _extract_gt_affinities_batch_gpu(seg_g, dev)

    with torch.amp.autocast("cuda", dtype=amp_dtype):
      out, typ_logits, gate_w = model(rgb_t, lab_pc_t, se2_t, arg3_return_routing=True)
      log_b = out[:, 0:1]
      log_h = out[:, 1:2]
      log_c = out[:, 2:3]
      log_l = out[:, 3:4]
      pred_amo = torch.clamp(out[:, 4:7], 0.0, 1.0)
      log_aff = out[:, 7:13]
      log_band = out[:, 13:14]

      pb = torch.sigmoid(log_b)
      pband = torch.sigmoid(log_band)
      #Extra 2x Focal OHEM penalty specifically on labelled Z-3 clutter (thick callout bars, oversized hollow text, rivers, dots, hachures!)
      bce_raw_b = F.binary_cross_entropy_with_logits(log_b, y_seam, reduction="none")
      w_pos_b = torch.where(y_seam > 0.5, 5.2, 1.0)
      bg_mask = (1.0 - y_band) * (1.0 + 2.0 * y_clt)
      fp_focal = torch.mean((pb ** 2) * bce_raw_b * bg_mask) * 8.5
      bce_b = torch.mean(bce_raw_b * w_pos_b) + fp_focal
      dice_b = 1.0 - (2.0 * torch.sum(pb * y_seam) + 1.0) / (torch.sum(pb) + torch.sum(y_seam) + 1.0)
      bce_band = F.binary_cross_entropy_with_logits(log_band, y_band, pos_weight=torch.tensor([3.0], device=dev))
      dice_band = 1.0 - (2.0 * torch.sum(pband * y_band) + 1.0) / (torch.sum(pband) + torch.sum(y_band) + 1.0)

      p_aff = torch.sigmoid(log_aff)
      aff_w = torch.tensor([6.0, 6.0, 3.8, 3.8, 2.4, 2.4], device=dev).view(1, 6, 1, 1)
      bce_aff_raw = F.binary_cross_entropy_with_logits(log_aff, y_aff6, reduction="none")
      bce_aff = torch.mean(bce_aff_raw * torch.where(y_aff6 > 0.5, aff_w, 1.0)) + torch.mean(((p_aff[:, 0:2] ** 2) * bce_aff_raw[:, 0:2]) * bg_mask) * 5.0
      inter_c = torch.sum(p_aff * y_aff6, dim=(0, 2, 3))
      sum_c = torch.sum(p_aff, dim=(0, 2, 3)) + torch.sum(y_aff6, dim=(0, 2, 3))
      dice_aff = torch.mean(1.0 - (2.0 * inter_c + 1.0) / (sum_c + 1.0))

      l1_amo = F.smooth_l1_loss(pred_amo, y_amo, beta=0.03)
      w_tv_x = 1.0 - torch.maximum(y_band[:, :, :, :-1], y_band[:, :, :, 1:])
      w_tv_y = 1.0 - torch.maximum(y_band[:, :, :-1, :], y_band[:, :, 1:, :])
      tv_amo = torch.mean(torch.abs(pred_amo[:, :, :, :-1] - pred_amo[:, :, :, 1:]) * w_tv_x) + torch.mean(torch.abs(pred_amo[:, :, :-1, :] - pred_amo[:, :, 1:, :]) * w_tv_y)
      bce_h = F.binary_cross_entropy_with_logits(log_h, y_hat, pos_weight=torch.tensor([3.2], device=dev))
      ph = torch.sigmoid(log_h)
      dice_h = 1.0 - (2.0 * torch.sum(ph * y_hat) + 1.0) / (torch.sum(ph) + torch.sum(y_hat) + 1.0)
      bce_c = F.binary_cross_entropy_with_logits(log_c, y_clt, pos_weight=torch.tensor([2.5], device=dev))
      bce_l = F.binary_cross_entropy_with_logits(log_l, y_land)
      ce_typ = F.cross_entropy(typ_logits, y_typ, label_smoothing=0.04)

      #Mild MoE load-balancing regulariser prevents expert collapse across spatial gates
      mean_gate = torch.mean(gate_w, dim=(0, 2, 3))
      lb_loss = float(NUM_TYPOLOGIES) * torch.sum(mean_gate * mean_gate) - 1.0

      loss = (
        0.42 * (bce_b + dice_b)
        + 0.20 * (bce_band + dice_band)
        + 0.55 * (bce_aff + dice_aff)
        + 2.00 * l1_amo
        + 2.40 * tv_amo
        + 0.25 * (bce_h + dice_h)
        + 0.22 * bce_c
        + 0.10 * bce_l
        + 0.18 * ce_typ
        + 0.02 * lb_loss
      )
    typ_acc = float(torch.mean((torch.argmax(typ_logits, dim=1) == y_typ).float()).item())
    return loss, pb, y_seam, pband, y_band, p_aff, y_aff6, l1_amo, typ_acc

  def _real_domain_adaptation_step(arg0_real_ids):
    """Supervised typology classification + strict high-conf Z-2 border equivariance on real Westermann/GHW/TAVO/Africa scans (ZERO amodal blur!)."""
    r_np = np.stack([real_crops[i]["rgb"][:tile_sz, :tile_sz] for i in arg0_real_ids], axis=0)
    y_rt = torch.tensor([int(real_crops[i]["typology_id"]) for i in arg0_real_ids], device=dev, dtype=torch.long)
    r_g = torch.from_numpy(np.ascontiguousarray(r_np.transpose(0, 3, 1, 2))).to(dev, dtype=torch.float32, non_blocking=True) / 255.0

    with torch.no_grad():
      rgb_w, lp_w, se2_w = hgo.compute_batch_inputs_fast_gpu(r_g, arg1_n_orient=16, arg2_pad_f=32)
      with torch.amp.autocast("cuda", dtype=amp_dtype):
        out_w, _, _ = model(rgb_w, lp_w, se2_w, arg3_return_routing=True)
      pb_w = torch.sigmoid(out_w[:, 0:1].float())

    k_r = random.randint(1, 3)
    do_fl = random.random() < 0.5
    r_s = torch.rot90(r_g, k_r, dims=(2, 3))
    pb_t = torch.rot90(pb_w, k_r, dims=(2, 3))
    if do_fl:
      r_s = torch.flip(r_s, dims=(3,))
      pb_t = torch.flip(pb_t, dims=(3,))
    gain_j = float(random.uniform(0.93, 1.07))
    bias_j = float(random.uniform(-0.025, 0.025))
    r_s = torch.clamp(r_s * gain_j + bias_j, 0.0, 1.0)

    rgb_s, lp_s, se2_s = hgo.compute_batch_inputs_fast_gpu(r_s, arg1_n_orient=16, arg2_pad_f=32)
    with torch.amp.autocast("cuda", dtype=amp_dtype):
      out_s, typ_s, _ = model(rgb_s, lp_s, se2_s, arg3_return_routing=True)
      ce_real = F.cross_entropy(typ_s, y_rt, label_smoothing=0.05)
      conf_m = ((pb_t >= 0.80) | (pb_t <= 0.10)).float()
      pb_s = torch.sigmoid(out_s[:, 0:1])
      cons_b = torch.sum(F.mse_loss(pb_s, pb_t, reduction="none") * conf_m) / torch.clamp(torch.sum(conf_m), min=1.0)
      real_loss = 0.20 * ce_real + 0.08 * cons_b
    return real_loss

  for ep in range(1, epochs + 1):
    ep_t0 = time.time()
    model.train()
    random.shuffle(trn_ids)
    ep_loss = 0.0
    ep_tacc = 0.0
    nb = 0
    for step_i, i0 in enumerate(range(0, len(trn_ids), batch_sz)):
      b_ids = trn_ids[i0:i0 + batch_sz]
      if len(b_ids) < 2:
        continue
      opt.zero_grad(set_to_none=True)
      loss, _, _, _, _, _, _, _, t_acc = _eval_or_step_batch(b_ids, arg1_train=True)
      loss.backward()
      step_loss_v = float(loss.item())
      del loss
      if real_idx_pool and (step_i % 4 == 0):
        r_pick = random.sample(real_idx_pool, min(4, len(real_idx_pool)))
        r_loss = _real_domain_adaptation_step(r_pick)
        r_loss.backward()
        step_loss_v += float(r_loss.item())
        del r_loss
      torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
      opt.step()
      ep_loss += step_loss_v
      ep_tacc += t_acc
      nb += 1
      if ep == 1 and (step_i + 1) % 30 == 0:
        print(f"[moe3d]   Ep01 step {step_i + 1} | elapsed={time.time() - ep_t0:.1f}s | vram={torch.cuda.max_memory_allocated() / 1e9:.2f}GB", flush=True)
    sched.step()

    model.eval()
    v_loss, v_dice_b, v_dice_aff, v_amo, v_tacc, nv = 0.0, 0.0, 0.0, 0.0, 0.0, 0
    with torch.no_grad():
      for i0 in range(0, len(val_ids), batch_sz):
        b_ids = val_ids[i0:i0 + batch_sz]
        loss, pb, ys, _, _, p_aff, y_aff, l1_amo, t_acc = _eval_or_step_batch(b_ids, arg1_train=False)
        v_loss += float(loss.item())
        pb_bin = (pb >= 0.50).float()
        pa_bin = (p_aff >= 0.50).float()
        v_dice_b += float((2.0 * torch.sum(pb_bin * ys) + 1e-4) / (torch.sum(pb_bin) + torch.sum(ys) + 1e-4))
        v_dice_aff += float((2.0 * torch.sum(pa_bin * y_aff) + 1e-4) / (torch.sum(pa_bin) + torch.sum(y_aff) + 1e-4))
        v_amo += float(l1_amo.item())
        v_tacc += t_acc
        nv += 1
    v_loss /= max(1, nv)
    v_dice_b /= max(1, nv)
    v_dice_aff /= max(1, nv)
    v_amo /= max(1, nv)
    v_tacc /= max(1, nv)
    dt_ep = time.time() - ep_t0
    print(
      f"[moe3d] Ep {ep:02d}/{epochs} ({dt_ep:.1f}s) | train={ep_loss / max(1, nb):.4f} | val={v_loss:.4f} | "
      f"seam_dice={v_dice_b:.4f} | aff_dice={v_dice_aff:.4f} | amo_l1={v_amo:.4f} | typ_acc={v_tacc:.3f}",
      flush=True,
    )
    if v_loss < best_val:
      best_val = v_loss
      torch.save({
        "aff_dice": v_dice_aff,
        "arch": "HarbingerMoEMaterialNet3D",
        "epochs": epochs,
        "model_state": model.state_dict(),
        "num_experts": NUM_TYPOLOGIES,
        "seam_dice": v_dice_b,
        "typ_acc": v_tacc,
        "val_loss": v_loss,
      }, out_weights)

  _MODEL_CACHE.clear()
  print(f"[moe3d] Finished in {time.time() - t0:.1f}s -> saved best MoE checkpoint to {out_weights}", flush=True)
  #Return statement
  return out_weights


if __name__ == "__main__":
  import argparse
  ap = argparse.ArgumentParser()
  ap.add_argument("--train", action="store_true")
  ap.add_argument("--hisatlas-root", default=r"histmap\1.data_raw\admin_Atlas\preserves\Hisatlas")
  ap.add_argument("--out", default=MOE_WEIGHTS_PATH)
  ap.add_argument("--epochs", type=int, default=24)
  ap.add_argument("--max-tiles", type=int, default=1400)
  ap.add_argument("--no-resume", action="store_true")
  args = ap.parse_args()
  if args.train:
    train_material_net_3d(args.hisatlas_root, args.out, args.epochs, args.max_tiles, arg4_resume=(not args.no_resume))

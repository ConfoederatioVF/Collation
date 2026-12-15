"""Harbinger v6.0 3D-SE(2) Volumetric Boundary Refinement Network (Non-Meta MONAI SegResNet)."""

import glob
import math
import os
import random
import sys
import time

import cv2
import numpy as np

try:
  import torch
  import torch.nn as nn
  import torch.nn.functional as F
  from monai.networks.nets import SegResNet
except Exception:
  torch = None
  nn = None
  F = None
  SegResNet = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
DEFAULT_WEIGHTS_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_segresnet_3d.pt")

if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_se2_lifting as hse2  # noqa: E402

_MODEL_CACHE = {}


def _build_segresnet_3d(arg0_device):
  """Constructs non-Meta MONAI 3D SegResNet (24 base filters) operating on lifted SE(2) (theta, y, x) orientation volumes."""
  model = SegResNet(
    spatial_dims=3,
    init_filters=24,
    in_channels=6,
    out_channels=2,
    blocks_down=(1, 2, 2, 2),
    blocks_up=(1, 1, 1),
    dropout_prob=0.08,
  ).to(arg0_device)

  #Return statement
  return model


def _build_lifted_volume_tensor(arg0_rgb, arg1_device, arg2_n_orient=8):
  """Builds 6-channel 3D `(6, N_th, H, W)` orientation-lifted feature volume directly on GPU from RGB canvas."""
  #Convert from parameters
  dev = arg1_device
  n_th = max(4, int(arg2_n_orient))
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)

  #Function body
  ch, cw = rgb.shape[:2]
  lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  l_norm = lab[:, :, 0] / 255.0
  a_norm = (lab[:, :, 1] - 128.0) / 128.0
  b_norm = (lab[:, :, 2] - 128.0) / 128.0

  #Compute oriented boundary energy across L* and chromatic gradient field via TU Eindhoven Cake Wavelets
  gx_a = cv2.Sobel(a_norm, cv2.CV_32F, 1, 0, ksize=3)
  gy_a = cv2.Sobel(a_norm, cv2.CV_32F, 0, 1, ksize=3)
  gx_b = cv2.Sobel(b_norm, cv2.CV_32F, 1, 0, ksize=3)
  gy_b = cv2.Sobel(b_norm, cv2.CV_32F, 0, 1, ksize=3)
  ab_mag = np.clip(np.hypot(np.hypot(gx_a, gy_a), np.hypot(gx_b, gy_b)) * 2.5, 0.0, 2.0).astype(np.float32)

  lab_t = torch.from_numpy(np.ascontiguousarray(lab.transpose(2, 0, 1))).unsqueeze(0).to(dev)
  lab_t[:, 0] *= (100.0 / 255.0)
  lab_t[:, 1] -= 128.0
  lab_t[:, 2] -= 128.0
  pc_line, _ = hse2._compute_kovesi_phase_congruency_gpu(lab_t, arg1_use_cuda=(dev.type == "cuda"))

  cake = hse2._build_cake_wavelet_bank_fft(ch, cw, arg2_n_orient=n_th, arg3_device=dev)
  l_t = torch.from_numpy(np.ascontiguousarray(1.0 - l_norm))[None, None, :, :].to(dev)
  ab_t = torch.from_numpy(np.ascontiguousarray(ab_mag))[None, None, :, :].to(dev)
  u_l = torch.abs(torch.fft.irfft2(torch.fft.rfft2(l_t.squeeze(0), dim=(-2, -1)) * cake, s=(ch, cw), dim=(-2, -1)))
  u_ab = torch.abs(torch.fft.irfft2(torch.fft.rfft2(ab_t.squeeze(0), dim=(-2, -1)) * cake, s=(ch, cw), dim=(-2, -1)))

  u_l = torch.clamp(u_l * 3.0, 0.0, 2.0)
  u_ab = torch.clamp(u_ab * 2.0, 0.0, 2.0)

  pc_t = torch.from_numpy(np.ascontiguousarray(pc_line)).to(dev).unsqueeze(0).expand(n_th, ch, cw)
  l_vol = torch.from_numpy(np.ascontiguousarray(l_norm)).to(dev).unsqueeze(0).expand(n_th, ch, cw)
  a_vol = torch.from_numpy(np.ascontiguousarray(a_norm)).to(dev).unsqueeze(0).expand(n_th, ch, cw)
  b_vol = torch.from_numpy(np.ascontiguousarray(b_norm)).to(dev).unsqueeze(0).expand(n_th, ch, cw)

  vol = torch.stack([u_l, u_ab, pc_t, l_vol, a_vol, b_vol], dim=0).to(torch.float32)

  #Return statement
  return vol


def predict_volumetric_boundary_3d(arg0_rgb, arg1_weights_path="", arg2_use_cuda=True, arg3_tile=256, arg4_stride=192):
  """Runs trained 3D MONAI SegResNet over `(N_th, H, W)` tiled volumes, returning crisp `(p_border_3d, p_clutter_3d)` probability maps."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  stride = max(64, int(arg4_stride))
  tile = max(128, int(arg3_tile))
  use_cuda = bool(arg2_use_cuda and torch is not None and torch.cuda.is_available())
  w_path = str(arg1_weights_path or DEFAULT_WEIGHTS_PATH).strip()

  #Guard clauses
  ch, cw = rgb.shape[:2]
  if torch is None or SegResNet is None or (not os.path.isfile(w_path)):
    #Return statement
    return None

  #Function body
  dev = torch.device("cuda" if use_cuda else "cpu")
  cache_key = (os.path.abspath(w_path), str(dev))
  if cache_key not in _MODEL_CACHE:
    mdl = _build_segresnet_3d(dev)
    ckpt = torch.load(w_path, map_location=dev, weights_only=True)
    state = ckpt.get("model_state", ckpt) if isinstance(ckpt, dict) else ckpt
    mdl.load_state_dict(state)
    mdl.eval()
    _MODEL_CACHE[cache_key] = mdl
  model = _MODEL_CACHE[cache_key]

  pad_h = max(0, tile - ch) if ch < tile else ((stride - ((ch - tile) % stride)) % stride)
  pad_w = max(0, tile - cw) if cw < tile else ((stride - ((cw - tile) % stride)) % stride)
  if pad_h > 0 or pad_w > 0:
    rgb_pad = cv2.copyMakeBorder(rgb, 0, pad_h, 0, pad_w, cv2.BORDER_REFLECT_101)
  else:
    rgb_pad = rgb

  ph, pw = rgb_pad.shape[:2]
  with torch.no_grad():
    vol = _build_lifted_volume_tensor(rgb_pad, dev, arg2_n_orient=8)
    acc_b = torch.zeros((ph, pw), device=dev, dtype=torch.float32)
    acc_c = torch.zeros((ph, pw), device=dev, dtype=torch.float32)
    w_map = torch.zeros((ph, pw), device=dev, dtype=torch.float32)

    #Smooth Hann blending window eliminates tile boundary seams cleanly
    wy = torch.hann_window(tile, periodic=False, device=dev, dtype=torch.float32) + 0.05
    wx = torch.hann_window(tile, periodic=False, device=dev, dtype=torch.float32) + 0.05
    win = torch.outer(wy, wx)

    ys = list(range(0, max(1, ph - tile + 1), stride))
    if ys[-1] != max(0, ph - tile):
      ys.append(max(0, ph - tile))
    xs = list(range(0, max(1, pw - tile + 1), stride))
    if xs[-1] != max(0, pw - tile):
      xs.append(max(0, pw - tile))

    coords = [(y0, x0) for y0 in ys for x0 in xs]
    batch_sz = 4 if dev.type == "cuda" else 1
    for i0 in range(0, len(coords), batch_sz):
      chunk = coords[i0:i0 + batch_sz]
      bt = torch.stack([vol[:, :, y0:y0 + tile, x0:x0 + tile] for y0, x0 in chunk], dim=0)
      with torch.amp.autocast("cuda", enabled=(dev.type == "cuda")):
        logits = model(bt)
        probs = torch.sigmoid(logits)
        #Pool across orientation slice D via weighted max+mean so 1D borders along any theta stay crisp!
        pb = 0.70 * torch.amax(probs[:, 0], dim=1) + 0.30 * torch.mean(probs[:, 0], dim=1)
        pc = torch.amax(probs[:, 1], dim=1)
      for bi, (y0, x0) in enumerate(chunk):
        acc_b[y0:y0 + tile, x0:x0 + tile] += pb[bi].float() * win
        acc_c[y0:y0 + tile, x0:x0 + tile] += pc[bi].float() * win
        w_map[y0:y0 + tile, x0:x0 + tile] += win

    p_b = (acc_b / torch.clamp(w_map, min=1e-4))[:ch, :cw].detach().cpu().numpy().astype(np.float32)
    p_c = (acc_c / torch.clamp(w_map, min=1e-4))[:ch, :cw].detach().cpu().numpy().astype(np.float32)

  #Return statement
  return {"p_border_3d": np.clip(p_b, 0.0, 1.0), "p_clutter_3d": np.clip(p_c, 0.0, 1.0)}


def _soft_erode(arg0_img):
  """Differentiable 2D morphological erosion for topology-preserving soft-clDice."""
  p1 = -F.max_pool2d(-arg0_img, (3, 1), (1, 1), (1, 0))
  p2 = -F.max_pool2d(-arg0_img, (1, 3), (1, 1), (0, 1))
  return torch.min(p1, p2)


def _soft_skel(arg0_img, arg1_iters=4):
  """Differentiable iterative topological skeletonisation."""
  img = arg0_img
  opened = F.max_pool2d(_soft_erode(img), 3, 1, 1)
  skel = F.relu(img - opened)
  for _ in range(max(1, int(arg1_iters)) - 1):
    img = _soft_erode(img)
    opened = F.max_pool2d(_soft_erode(img), 3, 1, 1)
    delta = F.relu(img - opened)
    skel = skel + F.relu(delta - skel * delta)
  return skel


def _soft_cldice_loss(arg0_prob, arg1_target, arg2_smooth=1.0):
  """Computes 1 - soft-clDice topological connectivity loss."""
  sp = _soft_skel(arg0_prob, 4)
  st = _soft_skel(arg1_target, 4)
  tprec = (torch.sum(sp * arg1_target) + arg2_smooth) / (torch.sum(sp) + arg2_smooth)
  tsens = (torch.sum(st * arg0_prob) + arg2_smooth) / (torch.sum(st) + arg2_smooth)
  cl_d = 2.0 * tprec * tsens / torch.clamp(tprec + tsens, min=1e-4)
  return 1.0 - cl_d


def _rasterise_hisatlas_vector_gt(arg0_pdf_path, arg1_dpi=130):
  """Extracts clean closed filled-polygon ('f'/'fs') boundaries from pure-vector Hisatlas PDFs (zero broken/graticule stroke noise in GT!)."""
  import pymupdf
  doc = pymupdf.open(arg0_pdf_path)
  pg = doc[0]
  if len(pg.get_images()) > 0:
    return None
  ds = pg.get_drawings()
  if len(ds) < 80:
    return None
  pix = pg.get_pixmap(dpi=int(arg1_dpi), alpha=False)
  rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy()
  ch, cw = rgb.shape[:2]
  sx = float(cw) / max(1.0, float(pg.rect.width))
  sy = float(ch) / max(1.0, float(pg.rect.height))

  gt_b = np.zeros((ch, cw), dtype=np.uint8)
  gt_clut = np.zeros((ch, cw), dtype=np.uint8)
  for d in ds:
    t = str(d.get("type", ""))
    rect = d.get("rect")
    items = d.get("items") or []
    if rect is None or not items:
      continue
    rw, rh = float(rect.width) * sx, float(rect.height) * sy
    if rw > 0.85 * float(cw) and rh > 0.85 * float(ch):
      continue
    if max(rw, rh) < 12.0:
      continue
    col = d.get("color")
    is_blue = bool(col and len(col) >= 3 and col[2] > 0.45 and col[0] < 0.30)
    is_fill_poly = (t in ("f", "fs")) and (len(items) >= 4) and (rw * rh >= 260.0)
    fill_col = d.get("fill")
    if is_fill_poly and fill_col and len(fill_col) >= 3 and min(fill_col) > 0.96:
      is_fill_poly = False
    is_curved_border = (t == "s") and (not is_blue) and (len(items) >= 5) and (max(rw, rh) >= 24.0)
    is_grid_line = (t == "s") and (len(items) <= 2) and (max(rw, rh) > 0.35 * float(min(cw, ch))) and (min(rw, rh) < 12.0)
    target_canvas = gt_b if (is_fill_poly or is_curved_border) else (gt_clut if (is_blue or is_grid_line) else None)
    if target_canvas is None:
      continue
    for it in items:
      op = it[0]
      if op == "l":
        p0, p1 = it[1], it[2]
        cv2.line(target_canvas, (int(round(p0.x * sx)), int(round(p0.y * sy))), (int(round(p1.x * sx)), int(round(p1.y * sy))), 255, 2)
      elif op == "c":
        p0, p1, p2, p3 = it[1], it[2], it[3], it[4]
        pts = []
        for tt in (0.0, 0.33, 0.67, 1.0):
          mt = 1.0 - tt
          px = (mt ** 3) * p0.x + 3.0 * (mt ** 2) * tt * p1.x + 3.0 * mt * (tt ** 2) * p2.x + (tt ** 3) * p3.x
          py = (mt ** 3) * p0.y + 3.0 * (mt ** 2) * tt * p1.y + 3.0 * mt * (tt ** 2) * p2.y + (tt ** 3) * p3.y
          pts.append((int(round(px * sx)), int(round(py * sy))))
        for ki in range(3):
          cv2.line(target_canvas, pts[ki], pts[ki + 1], 255, 2)

  gt_b[:6, :] = 0
  gt_b[-6:, :] = 0
  gt_b[:, :6] = 0
  gt_b[:, -6:] = 0
  if np.mean(gt_b > 0) < 0.008:
    return None
  return rgb, (gt_b > 0), (gt_clut > 0)


def _augment_hisatlas_crop(arg0_rgb, arg1_gt_b, arg2_clut, arg3_rng, arg4_ghost_rgb=None):
  """Applies realistic historical-atlas partial closures, OCR crossings, hillshading, ghost relief, hachures, graticules & hatching while keeping GT clean."""
  rgb = arg0_rgb.copy()
  gt_b = arg1_gt_b.copy()
  clut = arg2_clut.copy()
  rng = arg3_rng
  ch, cw = rgb.shape[:2]

  #0A. Procedural NW-315 mountain hillshading & smooth tonal illumination fields (`clut` only mildly depressed, never GT border!)
  if rng.random() < 0.70:
    low_n = rng.normal(0.0, 1.0, size=(12, 12)).astype(np.float32)
    hill_h = cv2.resize(low_n, (cw, ch), interpolation=cv2.INTER_CUBIC)
    gx_h = cv2.Sobel(hill_h, cv2.CV_32F, 1, 0, ksize=3)
    gy_h = cv2.Sobel(hill_h, cv2.CV_32F, 0, 1, ksize=3)
    shade = np.clip(1.0 + (-0.707 * gx_h - 0.707 * gy_h) * float(rng.uniform(0.18, 0.34)), 0.72, 1.18)
    rgb = np.clip(rgb.astype(np.float32) * shade[:, :, None], 0, 255).astype(np.uint8)

  #0B. Faded underlying background map texture blending (simulates overprinted old relief/plates like `synth_06`!)
  if arg4_ghost_rgb is not None and rng.random() < 0.35:
    alpha_g = float(rng.uniform(0.14, 0.28))
    rgb = np.clip((1.0 - alpha_g) * rgb.astype(np.float32) + alpha_g * arg4_ghost_rgb.astype(np.float32), 0, 255).astype(np.uint8)

  #1. Occasional dashed / faded border gaps along GT (12..40 px gaps preserved in GT = 1 -> learns gap closure!)
  if rng.random() < 0.65:
    gap_mask = np.zeros((ch, cw), dtype=bool)
    n_gaps = int(rng.integers(3, 11))
    ys_b, xs_b = np.where(gt_b)
    if len(ys_b) > 20:
      picks = rng.integers(0, len(ys_b), size=n_gaps)
      bg_med = np.median(rgb[~gt_b], axis=0) if np.any(~gt_b) else np.array([218.0, 200.0, 175.0])
      for idx_p in picks:
        cy, cx = int(ys_b[idx_p]), int(xs_b[idx_p])
        ang = float(rng.uniform(0.0, math.pi))
        hl = int(rng.integers(7, 21))
        dx, dy = int(round(math.cos(ang) * hl)), int(round(math.sin(ang) * hl))
        cv2.line(gap_mask.view(np.uint8), (cx - dx, cy - dy), (cx + dx, cy + dy), 1, int(rng.integers(5, 9)))
      gap_on_b = gap_mask & cv2.dilate(gt_b.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
      if np.any(gap_on_b):
        rgb[gap_on_b] = np.clip(bg_med + rng.normal(0.0, 4.0, size=(int(np.count_nonzero(gap_on_b)), 3)), 0, 255).astype(np.uint8)

  #2. Synthetic curved/straight dark & sepia graticule lines (`clutter = 1, gt_b` unaffected)
  if rng.random() < 0.70:
    g_col = tuple(int(c) for c in rng.integers(35, 110, size=3))
    n_g = int(rng.integers(1, 3))
    for _ in range(n_g):
      if rng.random() < 0.5:
        x0 = int(rng.integers(20, cw - 20))
        x1 = int(np.clip(x0 + int(rng.integers(-18, 19)), 0, cw - 1))
        cv2.line(rgb, (x0, 0), (x1, ch - 1), g_col, 1, cv2.LINE_AA)
        cv2.line(clut.view(np.uint8), (x0, 0), (x1, ch - 1), 1, 2)
      else:
        y0 = int(rng.integers(20, ch - 20))
        y1 = int(np.clip(y0 + int(rng.integers(-18, 19)), 0, ch - 1))
        cv2.line(rgb, (0, y0), (cw - 1, y1), g_col, 1, cv2.LINE_AA)
        cv2.line(clut.view(np.uint8), (0, y0), (cw - 1, y1), 1, 2)

  #3. Lehmann mountain slope hachure clusters & subtle NW hillshading (`clutter = 1, gt_b` untouched)
  if rng.random() < 0.75:
    n_h = int(rng.integers(35, 115))
    hx = rng.integers(10, cw - 10, size=n_h)
    hy = rng.integers(10, ch - 10, size=n_h)
    for px, py in zip(hx, hy):
      ang = float(rng.uniform(-0.9, 0.9) + (math.pi * 0.25 if rng.random() < 0.5 else -math.pi * 0.25))
      hl = int(rng.integers(4, 11))
      ex = int(np.clip(px + round(math.cos(ang) * hl), 0, cw - 1))
      ey = int(np.clip(py + round(math.sin(ang) * hl), 0, ch - 1))
      h_col = tuple(int(np.clip(rgb[py, px, c] * rng.uniform(0.58, 0.80), 25, 220)) for c in range(3))
      cv2.line(rgb, (int(px), int(py)), (ex, ey), h_col, 1, cv2.LINE_AA)
      cv2.line(clut.view(np.uint8), (int(px), int(py)), (ex, ey), 1, 2)

  #4. Hollow rings, solid town dots, pointer leader lines & extra labels (`clutter = 1`)
  if rng.random() < 0.70:
    for _ in range(int(rng.integers(4, 15))):
      sx, sy = int(rng.integers(15, cw - 15)), int(rng.integers(15, ch - 15))
      rad = int(rng.integers(3, 7))
      col_s = (int(rng.integers(150, 215)), int(rng.integers(25, 75)), int(rng.integers(25, 75))) if rng.random() < 0.6 else (30, 75, 165)
      thk = -1 if rng.random() < 0.55 else 1
      cv2.circle(rgb, (sx, sy), rad, col_s, thk, cv2.LINE_AA)
      cv2.circle(clut.view(np.uint8), (sx, sy), rad + 1, 1, -1)
    if rng.random() < 0.5:
      for _ in range(int(rng.integers(1, 4))):
        lx0, ly0 = int(rng.integers(20, cw - 40)), int(rng.integers(20, ch - 20))
        ang = float(rng.uniform(-0.3, 0.3))
        ll = int(rng.integers(24, 65))
        lx1, ly1 = int(np.clip(lx0 + round(math.cos(ang) * ll), 0, cw - 1)), int(np.clip(ly0 + round(math.sin(ang) * ll), 0, ch - 1))
        cv2.line(rgb, (lx0, ly0), (lx1, ly1), (85, 85, 85), int(rng.integers(1, 3)), cv2.LINE_AA)
        cv2.line(clut.view(np.uint8), (lx0, ly0), (lx1, ly1), 1, 3)

  #5. Occasional diagonal / cross-hatch polygon overlay (`clutter = 1`) inside a non-border blob + realistic tilted bold serif labels!
  if rng.random() < 0.40:
    rx0, ry0 = int(rng.integers(16, cw - 96)), int(rng.integers(16, ch - 96))
    rw_b, rh_b = int(rng.integers(48, 88)), int(rng.integers(48, 88))
    step_h = int(rng.integers(7, 13))
    for k in range(-rh_b, rw_b + rh_b, step_h):
      p1 = (max(0, rx0 + k), ry0)
      p2 = (max(0, rx0 + k - rh_b), min(ch - 1, ry0 + rh_b))
      cv2.line(rgb, p1, p2, (95, 75, 60), 1)
      cv2.line(clut.view(np.uint8), p1, p2, 1, 2)
  if rng.random() < 0.60:
    for lbl_s in ("NORMANDIE", "AQUITANIA", "HARRAR")[:int(rng.integers(1, 3))]:
      tx0, ty0 = int(rng.integers(24, cw - 110)), int(rng.integers(32, ch - 28))
      cv2.putText(rgb, lbl_s, (tx0, ty0), cv2.FONT_HERSHEY_COMPLEX, float(rng.uniform(0.45, 0.72)), (42, 36, 32), 1, cv2.LINE_AA)
      cv2.rectangle(clut.view(np.uint8), (tx0, max(0, ty0 - 16)), (min(cw - 1, tx0 + 95), min(ch - 1, ty0 + 4)), 1, -1)

  #6. Realistic subtle JPEG / paper warmth jitter
  if rng.random() < 0.50:
    q = int(rng.integers(70, 93))
    _, enc = cv2.imencode(".jpg", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, q])
    rgb = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

  #Return statement
  return rgb, gt_b, (clut & (~gt_b))


def train_volumetric_3d_on_hisatlas(arg0_hisatlas_root, arg1_out_weights=DEFAULT_WEIGHTS_PATH, arg2_epochs=18, arg3_max_pdfs=45):
  """Trains the non-Meta 3D MONAI SegResNet strictly on out-of-domain pure-vector Hisatlas PDFs + heavy augmentations."""
  #Convert from parameters
  epochs = max(4, int(arg2_epochs))
  hisatlas_root = str(arg0_hisatlas_root)
  max_pdfs = max(8, int(arg3_max_pdfs))
  out_weights = str(arg1_out_weights)

  #Guard clauses
  if torch is None or SegResNet is None or (not torch.cuda.is_available()):
    raise RuntimeError("CUDA PyTorch + MONAI required for 3D SegResNet training.")

  #Function body
  t0 = time.time()
  pdfs = sorted(glob.glob(os.path.join(hisatlas_root, "**", "*.pdf"), recursive=True))
  rng = np.random.default_rng(1509)
  rng.shuffle(pdfs)

  plates = []
  for p_path in pdfs:
    if len(plates) >= max_pdfs:
      break
    try:
      res = _rasterise_hisatlas_vector_gt(p_path, arg1_dpi=130)
      if res is not None and min(res[0].shape[:2]) >= 280:
        plates.append(res)
    except Exception:
      continue
  if len(plates) < 6:
    raise RuntimeError(f"Insufficient pure-vector Hisatlas PDFs extracted: {len(plates)}")
  print(f"[segresnet3d] Loaded {len(plates)} pure-vector Hisatlas plates in {time.time() - t0:.1f}s")

  #Pre-build 480 diverse `256x256` crops + precompute lifted 3D orientation tensors once (`float16` in RAM -> fast GPU epochs!)
  crops = []
  crop_sz = 256
  n_target_crops = 480
  attempts = 0
  while len(crops) < n_target_crops and attempts < n_target_crops * 4:
    attempts += 1
    rgb_full, gt_b_full, gt_r_full = plates[int(rng.integers(0, len(plates)))]
    ch, cw = rgb_full.shape[:2]
    y0 = int(rng.integers(0, max(1, ch - crop_sz)))
    x0 = int(rng.integers(0, max(1, cw - crop_sz)))
    sub_b = gt_b_full[y0:y0 + crop_sz, x0:x0 + crop_sz]
    b_frac = float(np.mean(sub_b))
    if b_frac < 0.006 or b_frac > 0.25:
      continue
    sub_rgb = rgb_full[y0:y0 + crop_sz, x0:x0 + crop_sz]
    sub_r = gt_r_full[y0:y0 + crop_sz, x0:x0 + crop_sz]
    #Pick unrelated ghost texture patch from another Hisatlas plate
    gr_full, _, _ = plates[int(rng.integers(0, len(plates)))]
    gy0 = int(rng.integers(0, max(1, gr_full.shape[0] - crop_sz)))
    gx0 = int(rng.integers(0, max(1, gr_full.shape[1] - crop_sz)))
    ghost_p = gr_full[gy0:gy0 + crop_sz, gx0:gx0 + crop_sz]
    aug_rgb, aug_b, aug_c = _augment_hisatlas_crop(sub_rgb, sub_b, sub_r, rng, arg4_ghost_rgb=ghost_p)
    crops.append((aug_rgb, aug_b.astype(np.float32), aug_c.astype(np.float32)))

  dev = torch.device("cuda")
  with torch.no_grad():
    pre_vols = [_build_lifted_volume_tensor(c[0], dev, 8).half().cpu() for c in crops]
    pre_yb = [torch.from_numpy(c[1]).unsqueeze(0) for c in crops]
    pre_yc = [torch.from_numpy(c[2]).unsqueeze(0) for c in crops]
  all_idx = list(range(len(crops)))
  n_val = max(32, int(round(0.12 * len(crops))))
  val_idx = all_idx[:n_val]
  trn_idx = all_idx[n_val:]
  print(f"[segresnet3d] Precomputed {len(trn_idx)} train + {len(val_idx)} val 3D SE(2) tensors in {time.time() - t0:.1f}s")

  model = _build_segresnet_3d(dev)
  opt = torch.optim.AdamW(model.parameters(), lr=1.8e-3, weight_decay=1e-4)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=6e-5)
  scaler = torch.amp.GradScaler("cuda")

  def _run_batch(arg0_indices):
    vols = torch.stack([pre_vols[i] for i in arg0_indices], dim=0).to(dev, dtype=torch.float32)
    yb = torch.stack([pre_yb[i] for i in arg0_indices], dim=0).to(dev)
    yc = torch.stack([pre_yc[i] for i in arg0_indices], dim=0).to(dev)
    with torch.amp.autocast("cuda"):
      logits = model(vols)
      log_b = torch.amax(logits[:, 0:1], dim=2)
      log_c = torch.amax(logits[:, 1:2], dim=2)
      pb = torch.sigmoid(log_b)
      #Balanced pos_weight=1.65 prevents false-positive explosion on rough hillshading while keeping borders crisp!
      bce_b = F.binary_cross_entropy_with_logits(log_b, yb, pos_weight=torch.tensor([1.65], device=dev))
      inter_b = torch.sum(pb * yb)
      dice_b = 1.0 - (2.0 * inter_b + 1.0) / (torch.sum(pb) + torch.sum(yb) + 1.0)
      cl_b = _soft_cldice_loss(pb.float(), yb.float())
      bce_c = F.binary_cross_entropy_with_logits(log_c, yc, pos_weight=torch.tensor([2.5], device=dev))
      loss = 0.40 * bce_b + 0.35 * dice_b + 0.25 * cl_b + 0.15 * bce_c
    return loss, pb, yb

  best_val = 1e9
  batch_sz = 8
  os.makedirs(os.path.dirname(os.path.abspath(out_weights)), exist_ok=True)
  for ep in range(1, epochs + 1):
    model.train()
    random.shuffle(trn_idx)
    ep_loss = 0.0
    nb = 0
    for i0 in range(0, len(trn_idx), batch_sz):
      batch_ids = trn_idx[i0:i0 + batch_sz]
      if len(batch_ids) < 2:
        continue
      opt.zero_grad(set_to_none=True)
      loss, _, _ = _run_batch(batch_ids)
      scaler.scale(loss).backward()
      scaler.step(opt)
      scaler.update()
      ep_loss += float(loss.item())
      nb += 1
    sched.step()

    model.eval()
    val_loss = 0.0
    val_dice = 0.0
    nv = 0
    with torch.no_grad():
      for i0 in range(0, len(val_idx), batch_sz):
        batch_ids = val_idx[i0:i0 + batch_sz]
        loss, pb, yb = _run_batch(batch_ids)
        val_loss += float(loss.item())
        pred_bin = (pb >= 0.50).float()
        d_s = float((2.0 * torch.sum(pred_bin * yb) + 1e-4) / (torch.sum(pred_bin) + torch.sum(yb) + 1e-4))
        val_dice += d_s
        nv += 1
    val_loss /= max(1, nv)
    val_dice /= max(1, nv)
    print(f"[segresnet3d] Ep {ep:02d}/{epochs} | train_loss={ep_loss / max(1, nb):.4f} | val_loss={val_loss:.4f} | val_dice={val_dice:.4f}", flush=True)
    if val_loss < best_val:
      best_val = val_loss
      torch.save({"model_state": model.state_dict(), "val_loss": val_loss, "val_dice": val_dice, "epochs": epochs}, out_weights)

  _MODEL_CACHE.clear()
  print(f"[segresnet3d] Finished in {time.time() - t0:.1f}s -> saved best checkpoint to {out_weights}")
  return out_weights


if __name__ == "__main__":
  import argparse
  ap = argparse.ArgumentParser()
  ap.add_argument("--train", action="store_true")
  ap.add_argument("--hisatlas-root", default=r"histmap\1.data_raw\admin_Atlas\preserves\Hisatlas")
  ap.add_argument("--out", default=DEFAULT_WEIGHTS_PATH)
  ap.add_argument("--epochs", type=int, default=18)
  ap.add_argument("--max-pdfs", type=int, default=48)
  args = ap.parse_args()
  if args.train:
    train_volumetric_3d_on_hisatlas(args.hisatlas_root, args.out, args.epochs, args.max_pdfs)

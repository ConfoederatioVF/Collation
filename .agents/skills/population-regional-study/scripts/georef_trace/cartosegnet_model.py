"""Harbinger-Next CartoSegNet dual-path full-resolution neural segmentation model (Trace v7)."""

import math
import os

import cv2
import numpy as np
from scipy import ndimage
from skimage.segmentation import watershed
import torch
import torch.nn as nn
import torch.nn.functional as F
from torchvision.models import ResNet34_Weights, resnet34


_MODEL_CACHE = {}


def extract_cartosegnet_input_9ch(arg0_rgb_u8):
  """Computes 9 full-resolution channels `[R, G, B, L*, a*, b*, blackhat, grad_ab, grad_lab]` in float32."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb_u8, dtype=np.uint8)

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]
  rgb_f = (rgb.astype(np.float32) / 255.0 - 0.5) * 2.0
  lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  l_n = (lab[:, :, 0] / 127.5) - 1.0
  a_n = (lab[:, :, 1] - 128.0) / 64.0
  b_n = (lab[:, :, 2] - 128.0) / 64.0

  gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
  bh5 = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))).astype(np.float32)
  bh11 = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))).astype(np.float32)
  bh_n = np.clip(np.maximum(bh5, bh11) / 48.0, 0.0, 2.0)

  gx_a = cv2.Sobel(lab[:, :, 1], cv2.CV_32F, 1, 0, ksize=3)
  gy_a = cv2.Sobel(lab[:, :, 1], cv2.CV_32F, 0, 1, ksize=3)
  gx_b = cv2.Sobel(lab[:, :, 2], cv2.CV_32F, 1, 0, ksize=3)
  gy_b = cv2.Sobel(lab[:, :, 2], cv2.CV_32F, 0, 1, ksize=3)
  gx_l = cv2.Sobel(lab[:, :, 0], cv2.CV_32F, 1, 0, ksize=3)
  gy_l = cv2.Sobel(lab[:, :, 0], cv2.CV_32F, 0, 1, ksize=3)
  grad_ab = np.clip(np.sqrt(gx_a * gx_a + gy_a * gy_a + gx_b * gx_b + gy_b * gy_b) / 36.0, 0.0, 2.5)
  grad_lab = np.clip(np.sqrt(gx_l * gx_l + gy_l * gy_l + gx_a * gx_a + gy_a * gy_a + gx_b * gx_b + gy_b * gy_b) / 56.0, 0.0, 2.5)

  feat = np.empty((9, ch, cw), dtype=np.float32)
  feat[0] = rgb_f[:, :, 0]
  feat[1] = rgb_f[:, :, 1]
  feat[2] = rgb_f[:, :, 2]
  feat[3] = l_n
  feat[4] = a_n
  feat[5] = b_n
  feat[6] = bh_n
  feat[7] = grad_ab
  feat[8] = grad_lab

  #Return statement
  return feat


class _ConvBlock(nn.Module):
  """Two-layer GroupNorm + SiLU residual-friendly decoder block."""

  def __init__(self, arg0_in_ch, arg1_out_ch):
    super().__init__()
    gn1 = min(8, arg1_out_ch)
    self.net = nn.Sequential(
      nn.Conv2d(arg0_in_ch, arg1_out_ch, 3, padding=1, bias=False),
      nn.GroupNorm(gn1, arg1_out_ch),
      nn.SiLU(inplace=True),
      nn.Conv2d(arg1_out_ch, arg1_out_ch, 3, padding=1, bias=False),
      nn.GroupNorm(gn1, arg1_out_ch),
      nn.SiLU(inplace=True),
    )

  def forward(self, arg0_x):
    return self.net(arg0_x)


class CartoSegNet(nn.Module):
  """Dual-path ResNet34 + Stride-1 full-res edge stem predicting borders, distractors, and 16-D region embeddings."""

  def __init__(self, arg0_in_ch=9, arg1_embed_dim=16, arg2_pretrained=True):
    super().__init__()
    #Full-resolution Stride-1 stem preserves 1-px political ink borders without spatial bottleneck loss
    self.hr_stem = _ConvBlock(arg0_in_ch, 32)

    weights = ResNet34_Weights.DEFAULT if arg2_pretrained else None
    try:
      enc = resnet34(weights=weights)
    except Exception:
      enc = resnet34(weights=None)

    old_w = enc.conv1.weight.data
    new_conv1 = nn.Conv2d(arg0_in_ch, 64, kernel_size=7, stride=2, padding=3, bias=False)
    with torch.no_grad():
      new_conv1.weight.zero_()
      c_copy = min(3, arg0_in_ch)
      new_conv1.weight[:, :c_copy] = old_w[:, :c_copy]
      if arg0_in_ch > 3:
        nn.init.kaiming_normal_(new_conv1.weight[:, 3:], mode="fan_out", nonlinearity="relu")
        new_conv1.weight[:, 3:] *= 0.25
    enc.conv1 = new_conv1

    self.enc0 = nn.Sequential(enc.conv1, enc.bn1, enc.relu)  #s2, 64 ch
    self.pool = enc.maxpool
    self.enc1 = enc.layer1  #s4, 64 ch
    self.enc2 = enc.layer2  #s8, 128 ch
    self.enc3 = enc.layer3  #s16, 256 ch
    self.enc4 = enc.layer4  #s32, 512 ch

    self.dec4 = _ConvBlock(512 + 256, 256)
    self.dec3 = _ConvBlock(256 + 128, 128)
    self.dec2 = _ConvBlock(128 + 64, 64)
    self.dec1 = _ConvBlock(64 + 64, 48)
    self.dec0 = _ConvBlock(48 + 32, 40)

    self.border_head = nn.Sequential(
      nn.Conv2d(40, 24, 3, padding=1, bias=False),
      nn.GroupNorm(4, 24),
      nn.SiLU(inplace=True),
      nn.Conv2d(24, 1, 1),
    )
    self.distractor_head = nn.Sequential(
      nn.Conv2d(40, 24, 3, padding=1, bias=False),
      nn.GroupNorm(4, 24),
      nn.SiLU(inplace=True),
      nn.Conv2d(24, 1, 1),
    )
    self.embed_head = nn.Sequential(
      nn.Conv2d(40, 32, 3, padding=1, bias=False),
      nn.GroupNorm(8, 32),
      nn.SiLU(inplace=True),
      nn.Conv2d(32, arg1_embed_dim, 1),
    )

  def forward(self, arg0_x):
    hr = self.hr_stem(arg0_x)
    s2 = self.enc0(arg0_x)
    s4 = self.enc1(self.pool(s2))
    s8 = self.enc2(s4)
    s16 = self.enc3(s8)
    s32 = self.enc4(s16)

    d4 = self.dec4(torch.cat([F.interpolate(s32, size=s16.shape[2:], mode="bilinear", align_corners=False), s16], dim=1))
    d3 = self.dec3(torch.cat([F.interpolate(d4, size=s8.shape[2:], mode="bilinear", align_corners=False), s8], dim=1))
    d2 = self.dec2(torch.cat([F.interpolate(d3, size=s4.shape[2:], mode="bilinear", align_corners=False), s4], dim=1))
    d1 = self.dec1(torch.cat([F.interpolate(d2, size=s2.shape[2:], mode="bilinear", align_corners=False), s2], dim=1))
    d0 = self.dec0(torch.cat([F.interpolate(d1, size=hr.shape[2:], mode="bilinear", align_corners=False), hr], dim=1))

    border_logits = self.border_head(d0)
    distractor_logits = self.distractor_head(d0)
    embed = F.normalize(self.embed_head(d0), p=2, dim=1, eps=1e-6)
    return border_logits, distractor_logits, embed


def load_cartosegnet(arg0_ckpt_path, arg1_device=None):
  """Loads and caches trained `CartoSegNet` checkpoint onto CUDA/CPU eval mode."""
  #Convert from parameters
  ckpt_path = os.path.abspath(str(arg0_ckpt_path or ""))
  dev = str(arg1_device or ("cuda" if torch.cuda.is_available() else "cpu"))

  #Guard clauses
  if not ckpt_path or not os.path.exists(ckpt_path):
    #Return statement
    return None, dev

  key = (ckpt_path, dev)
  if key not in _MODEL_CACHE:
    payload = torch.load(ckpt_path, map_location=dev, weights_only=False)
    embed_dim = int(payload.get("embed_dim", 16))
    model = CartoSegNet(arg0_in_ch=9, arg1_embed_dim=embed_dim, arg2_pretrained=False)
    model.load_state_dict(payload["model_state"])
    model.to(dev)
    model.eval()
    _MODEL_CACHE[key] = model

  #Return statement
  return _MODEL_CACHE[key], dev


@torch.no_grad()
def infer_cartosegnet_tiled(arg0_rgb_u8, arg1_model, arg2_device="cuda", arg3_tile=512, arg4_stride=384):
  """Runs overlapped Hann-blended FP16/BF16 CUDA inference returning `(p_border, p_distractor, embed_hwc)`."""
  #Convert from parameters
  dev = str(arg2_device or ("cuda" if torch.cuda.is_available() else "cpu"))
  model = arg1_model
  rgb = np.asarray(arg0_rgb_u8, dtype=np.uint8)
  stride = max(64, int(arg4_stride))
  tile = max(128, int(arg3_tile))

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]
  feat_np = extract_cartosegnet_input_9ch(rgb)
  feat_t = torch.from_numpy(feat_np).unsqueeze(0)

  pad_h = max(0, tile - ch)
  pad_w = max(0, tile - cw)
  if pad_h > 0 or pad_w > 0:
    feat_t = F.pad(feat_t, (0, pad_w, 0, pad_h), mode="reflect")
  _, _, ph, pw = feat_t.shape

  wy = torch.hann_window(tile + 2, dtype=torch.float32)[1:-1].clamp(min=0.05)
  wx = torch.hann_window(tile + 2, dtype=torch.float32)[1:-1].clamp(min=0.05)
  win = (wy[:, None] * wx[None, :]).to(dev)

  ys = list(range(0, max(1, ph - tile + 1), stride))
  if ys[-1] != ph - tile:
    ys.append(ph - tile)
  xs = list(range(0, max(1, pw - tile + 1), stride))
  if xs[-1] != pw - tile:
    xs.append(pw - tile)

  b_acc = torch.zeros((ph, pw), dtype=torch.float32, device=dev)
  d_acc = torch.zeros((ph, pw), dtype=torch.float32, device=dev)
  w_acc = torch.zeros((ph, pw), dtype=torch.float32, device=dev)
  e_acc = None

  amp_dtype = torch.bfloat16 if (dev.startswith("cuda") and torch.cuda.is_bf16_supported()) else torch.float16
  use_amp = dev.startswith("cuda")

  for y0 in ys:
    for x0 in xs:
      patch = feat_t[:, :, y0:y0 + tile, x0:x0 + tile].to(dev, non_blocking=True)
      with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=use_amp):
        bl, dl, emb = model(patch)
      bp = torch.sigmoid(bl[0, 0]).float()
      dp = torch.sigmoid(dl[0, 0]).float()
      em = emb[0].float()
      if e_acc is None:
        e_acc = torch.zeros((em.shape[0], ph, pw), dtype=torch.float32, device=dev)
      b_acc[y0:y0 + tile, x0:x0 + tile] += bp * win
      d_acc[y0:y0 + tile, x0:x0 + tile] += dp * win
      e_acc[:, y0:y0 + tile, x0:x0 + tile] += em * win.unsqueeze(0)
      w_acc[y0:y0 + tile, x0:x0 + tile] += win

  b_out = (b_acc / w_acc.clamp(min=1e-6))[:ch, :cw].cpu().numpy()
  d_out = (d_acc / w_acc.clamp(min=1e-6))[:ch, :cw].cpu().numpy()
  e_norm = F.normalize(e_acc[:, :ch, :cw] / w_acc[:ch, :cw].clamp(min=1e-6).unsqueeze(0), p=2, dim=0)
  e_out = e_norm.permute(1, 2, 0).cpu().numpy()

  #Return statement
  return b_out, d_out, e_out


def solve_regions_with_cartosegnet(arg0_rgb_u8, arg1_land_mask, arg2_seed_units, arg3_model, arg4_device="cuda", arg5_params=None):
  """Native-res Harbinger-Next solver: CartoSegNet + 16D prototype ambiguity + island completion + distractor snap."""
  #Convert from parameters
  land = np.asarray(arg1_land_mask) > 0
  model = arg3_model
  params = arg5_params or {}
  rgb = np.asarray(arg0_rgb_u8, dtype=np.uint8)
  seed_units = arg2_seed_units or []

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]
  blocker_id = 999999
  if not np.any(land) or not seed_units:
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), np.zeros((ch, cw), dtype=np.float32), np.zeros((ch, cw), dtype=np.float32)

  pb, pd, emb = infer_cartosegnet_tiled(rgb, model, arg2_device=arg4_device)
  lab_f = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)

  b_strong = pb > float(params.get("border_prob_thresh", 0.42))
  if np.any(b_strong):
    b_cl = cv2.morphologyEx(b_strong.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
    b_bridge = b_cl & (~b_strong) & (pd > 0.25)
    pb_eff = np.maximum(pb, np.where(b_bridge, 0.72, 0.0).astype(np.float32))
  else:
    pb_eff = pb

  #Suppress false barriers along non-border distractors (rivers/text) where political border prob is low
  dist_suppr = np.where((pd > 0.45) & (pb < 0.35), 0.35, 1.0).astype(np.float32)

  markers = np.zeros((ch, cw), dtype=np.int32)
  clean_mask = land & (pb_eff < 0.30) & (pd < 0.40)
  unit_emb_proto = {}
  unit_lab_proto = {}
  unit_seeds_map = {}

  for u in seed_units:
    uid = blocker_id if u.get("background_blocker") else int(u["id"])
    seeds = u.get("seeds") or []
    if not seeds:
      continue
    vecs = []
    labs = []
    rc_pts = []
    for sx_f, sy_f in seeds:
      lc = max(0, min(cw - 1, int(round(float(sx_f)))))
      lr = max(0, min(ch - 1, int(round(float(sy_f)))))
      rc_pts.append((lr, lc))
      ra, rb = max(0, lr - 3), min(ch, lr + 4)
      ca, cb = max(0, lc - 3), min(cw, lc + 4)
      if np.any(land[ra:rb, ca:cb]):
        markers[ra:rb, ca:cb] = np.where(land[ra:rb, ca:cb], uid, markers[ra:rb, ca:cb])
      else:
        markers[lr, lc] = uid
      pa, pb_r = max(0, lr - 10), min(ch, lr + 11)
      pc, pd_c = max(0, lc - 10), min(cw, lc + 11)
      sub_c = clean_mask[pa:pb_r, pc:pd_c]
      if not np.any(sub_c):
        sub_c = land[pa:pb_r, pc:pd_c]
      if np.any(sub_c):
        vecs.append(emb[pa:pb_r, pc:pd_c][sub_c])
        labs.append(lab_f[pa:pb_r, pc:pd_c][sub_c])
    unit_seeds_map[uid] = rc_pts
    if vecs:
      mv = np.mean(np.concatenate(vecs, axis=0), axis=0)
      nrm = float(np.linalg.norm(mv))
      if nrm > 1e-6:
        unit_emb_proto[uid] = (mv / nrm).astype(np.float32)
      unit_lab_proto[uid] = np.median(np.concatenate(labs, axis=0), axis=0).astype(np.float32)

  #Fix A: 16-D neural prototype ambiguity + Lab distance energy
  proto_uids = sorted(unit_emb_proto.keys())
  if len(proto_uids) >= 2:
    p_mat = np.stack([unit_emb_proto[u] for u in proto_uids], axis=0)  #U x 16
    sim_all = np.tensordot(emb, p_mat, axes=([2], [1]))  #H x W x U
    part = np.partition(sim_all, -2, axis=2)
    top1_sim = part[:, :, -1]
    top2_sim = part[:, :, -2]
    proto_ambig = 1.0 - np.clip((top1_sim - top2_sim) / 0.55, 0.0, 1.0)
  else:
    proto_ambig = np.zeros((ch, cw), dtype=np.float32)

  gx_e = cv2.Sobel(emb, cv2.CV_32F, 1, 0, ksize=3)
  gy_e = cv2.Sobel(emb, cv2.CV_32F, 0, 1, ksize=3)
  emb_grad = np.clip(np.sqrt(np.sum(gx_e * gx_e + gy_e * gy_e, axis=2)) / 1.5, 0.0, 2.0)

  #Keep proto_ambig active even across text/river distractors so labels never cause polygon leaks
  elev = (3.6 * pb_eff + 1.15 * emb_grad) * dist_suppr + 0.95 * proto_ambig
  ws = watershed(elev.astype(np.float32), markers, mask=land)

  #Fix B: Disconnected island / archipelago completion via 16-D embedding + Lab + geodesic proximity
  unassigned = land & (ws == 0)
  if np.any(unassigned) and proto_uids:
    nl_u, lbl_u, st_u, cent_u = cv2.connectedComponentsWithStats(unassigned.astype(np.uint8), connectivity=8)
    for ci in range(1, nl_u):
      comp = lbl_u == ci
      comp_clean = comp & clean_mask
      src = comp_clean if np.any(comp_clean) else comp
      ec = np.mean(emb[src], axis=0)
      nrm_c = float(np.linalg.norm(ec))
      if nrm_c > 1e-6:
        ec = ec / nrm_c
      lab_c = np.median(lab_f[src], axis=0)
      cx_c, cy_c = float(cent_u[ci][0]), float(cent_u[ci][1])
      best_uid = proto_uids[0]
      best_sc = -1e9
      for uid in proto_uids:
        e_sim = float(np.dot(ec, unit_emb_proto[uid]))
        lab_d = float(np.linalg.norm(lab_c - unit_lab_proto[uid]))
        pts_u = unit_seeds_map.get(uid) or [(cy_c, cx_c)]
        min_d = min(math.hypot(cy_c - pr, cx_c - pc) for pr, pc in pts_u)
        sc = 2.0 * e_sim - 0.022 * lab_d - 0.006 * min_d
        if sc > best_sc:
          best_sc = sc
          best_uid = uid
      ws[comp] = best_uid

  #Fix C: Distractor-crossing boundary snap using 16-D prototype similarity + 7x7 local consensus
  if len(proto_uids) >= 2 and np.any(ws > 0):
    pe = np.zeros((ch, cw), dtype=bool)
    pe[:, :-1] |= (ws[:, :-1] != ws[:, 1:]) & (ws[:, :-1] > 0) & (ws[:, 1:] > 0)
    pe[:-1, :] |= (ws[:-1, :] != ws[1:, :]) & (ws[:-1, :] > 0) & (ws[1:, :] > 0)
    b_band = (cv2.dilate(pe.astype(np.uint8), np.ones((5, 5), dtype=np.uint8)) > 0) & (pd > 0.32) & land & (ws > 0)
    bys, bxs = np.where(b_band)
    if len(bys) > 0:
      ws_ref = ws.copy()
      uid_set = set(proto_uids)
      for py, px in zip(bys.tolist(), bxs.tolist()):
        ra, rb = max(0, py - 3), min(ch, py + 4)
        ca, cb = max(0, px - 3), min(cw, px + 4)
        patch = ws[ra:rb, ca:cb]
        vals, cnts = np.unique(patch[patch > 0], return_counts=True)
        if len(vals) < 2:
          continue
        tot_n = float(np.sum(cnts))
        best_u = int(ws[py, px])
        best_v = -1e9
        epix = emb[py, px]
        for u_cand, cnt_cand in zip(vals.tolist(), cnts.tolist()):
          if u_cand not in uid_set:
            continue
          sc = float(np.dot(epix, unit_emb_proto[u_cand])) + 0.35 * (float(cnt_cand) / max(1.0, tot_n))
          if sc > best_v:
            best_v = sc
            best_u = u_cand
        ws_ref[py, px] = best_u
      ws = ws_ref

  ws[ws == blocker_id] = 0

  #Return statement
  return ws, pb, pd

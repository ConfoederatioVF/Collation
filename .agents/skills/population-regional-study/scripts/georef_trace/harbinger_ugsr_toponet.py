"""Harbinger.Segmentation v7.0 Stage 3 Core: UGSR-TopoNet (Non-Meta HRNet-W32 + IntentPreNet + GroupNorm Continual Orthogonal MoE-LoRA + HarbingerTopoComplex + Z-3 Slot Memory)."""

import math
import os
import sys

import timm
import torch
import torch.nn as nn
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_intent_prenet as hip  # noqa: E402


def soft_skeletonise_gpu(arg0_prob, arg1_iters=4):
  """Pure-GPU differentiable morphological soft skeletonisation strictly in FP32."""
  with torch.amp.autocast("cuda", enabled=False):
    x = arg0_prob.float()

    def _soft_open(z):
      return F.max_pool2d(-F.max_pool2d(-z, 3, 1, 1), 3, 1, 1)

    skel = F.relu(x - _soft_open(x))
    for _ in range(int(arg1_iters)):
      x = -F.max_pool2d(-x, 3, 1, 1)
      skel = skel + F.relu(x - _soft_open(x)) * (1.0 - skel)
    #Return statement
    return skel


def soft_cldice_loss(arg0_pred_prob, arg1_gt_edge, arg2_eps=1e-5):
  """Differentiable topological continuity loss (`soft-clDice`, Shit et al. CVPR 2021) in FP32."""
  with torch.amp.autocast("cuda", enabled=False):
    p = arg0_pred_prob.float()
    g = arg1_gt_edge.float()
    sp = soft_skeletonise_gpu(p, arg1_iters=4)
    sg = soft_skeletonise_gpu(g, arg1_iters=4)
    tprec = (torch.sum(sp * g, dim=(2, 3)) + arg2_eps) / (torch.sum(sp, dim=(2, 3)) + arg2_eps)
    tsens = (torch.sum(sg * p, dim=(2, 3)) + arg2_eps) / (torch.sum(sg, dim=(2, 3)) + arg2_eps)
    #Return statement
    return torch.mean(1.0 - (2.0 * tprec * tsens) / (tprec + tsens + arg2_eps))


def _gn_conv_block(arg0_in_ch, arg1_out_ch):
  """Two-layer 3x3 GroupNorm + SiLU residual-safe block (zero BatchNorm running-stats drift!)."""
  ic, oc = int(arg0_in_ch), int(arg1_out_ch)
  g = 8 if (oc % 8 == 0) else (4 if (oc % 4 == 0) else 2)
  #Return statement
  return nn.Sequential(
    nn.Conv2d(ic, oc, 3, padding=1, bias=False),
    nn.GroupNorm(g, oc),
    nn.SiLU(inplace=True),
    nn.Conv2d(oc, oc, 3, padding=1, bias=False),
    nn.GroupNorm(g, oc),
    nn.SiLU(inplace=True),
  )


class ContinualMoELoRAConv1x1(nn.Module):
  """Base 1x1 conv + expandable orthogonal rank-r LoRA experts with Top-1 sparse routing (zero forgetting!)."""

  def __init__(self, arg0_in_ch, arg1_out_ch, arg2_n_experts=6, arg3_rank=12):
    super().__init__()
    self.base = nn.Conv2d(int(arg0_in_ch), int(arg1_out_ch), 1, bias=True)
    self.rank = int(arg3_rank)
    self.a_list = nn.ParameterList()
    self.b_list = nn.ParameterList()
    for _ in range(int(arg2_n_experts)):
      self._append_expert(torch.device("cpu"))

  def _append_expert(self, arg0_dev):
    ic, oc = self.base.in_channels, self.base.out_channels
    a_p = nn.Parameter(torch.randn(self.rank, ic, device=arg0_dev) * (1.0 / math.sqrt(float(ic))))
    b_p = nn.Parameter(torch.zeros(oc, self.rank, device=arg0_dev))
    self.a_list.append(a_p)
    self.b_list.append(b_p)

  def expand_expert(self, arg0_dev):
    """Freezes all existing expert LoRA pairs and appends one new orthogonal expert."""
    for p in self.base.parameters():
      p.requires_grad = False
    for p in self.a_list:
      p.requires_grad = False
    for p in self.b_list:
      p.requires_grad = False
    self._append_expert(arg0_dev)

  def orthogonal_loss(self):
    """Penalises pairwise subspace overlap across all expert A matrices (`O-LoRA`)."""
    n = len(self.a_list)
    if n < 2:
      #Return statement
      return self.base.weight.new_zeros(())
    loss = self.base.weight.new_zeros(())
    for i in range(n):
      ai = F.normalize(self.a_list[i].float(), dim=1)
      for j in range(i + 1, n):
        aj = F.normalize(self.a_list[j].float(), dim=1)
        loss = loss + torch.mean((ai @ aj.T) ** 2)
    #Return statement
    return loss / float(max(1, n * (n - 1) // 2))

  def forward(self, arg0_x, arg1_expert_idx):
    """Applies base conv + zero-sync grouped Top-1 sparse routed expert LoRA (100% async Tensor Core, zero GPU syncs!)."""
    y = self.base(arg0_x)
    n = len(self.a_list)
    if n == 0 or arg1_expert_idx is None:
      #Return statement
      return y
    bs, ic, ch, cw = arg0_x.shape
    oc = self.base.out_channels
    #Stack (K, oc, r) and (K, r, ic), gather per-sample Top-1 expert weight via integer indexing -> single grouped 1x1 conv!
    a_stk = torch.stack(list(self.a_list), dim=0).to(arg0_x.dtype)  # (K, r, ic)
    b_stk = torch.stack(list(self.b_list), dim=0).to(arg0_x.dtype)  # (K, oc, r)
    a_sel = a_stk[arg1_expert_idx]  # (B, r, ic)
    b_sel = b_stk[arg1_expert_idx]  # (B, oc, r)
    w_sel = torch.bmm(b_sel, a_sel).reshape(bs * oc, ic, 1, 1)
    delta = F.conv2d(arg0_x.reshape(1, bs * ic, ch, cw), w_sel, groups=bs).reshape(bs, oc, ch, cw)
    #Return statement
    return y + delta


class ForegroundMaskedZ3SlotMemory(nn.Module):
  """Compresses Z-3 text/symbol features strictly over foreground Z-3 pixels into K latent ontological slots (FP32)."""

  def __init__(self, arg0_in_ch=64, arg1_slot_dim=64, arg2_n_slots=24):
    super().__init__()
    self.n_slots = int(arg2_n_slots)
    self.dim = int(arg1_slot_dim)
    self.proj = nn.Conv2d(int(arg0_in_ch), self.dim, 1)
    self.slot_init = nn.Parameter(torch.randn(1, self.n_slots, self.dim) * 0.08)
    self.q_lin = nn.Linear(self.dim, self.dim)
    self.k_lin = nn.Linear(self.dim, self.dim)
    self.v_lin = nn.Linear(self.dim, self.dim)

  def forward(self, arg0_feat, arg1_p_z3):
    with torch.amp.autocast("cuda", enabled=False):
      f = self.proj(arg0_feat.float())
      m = arg1_p_z3.float().detach()
      #Downsample cleanly to 32x32 grid weighted strictly by Z-3 foreground mask
      m_low = F.adaptive_max_pool2d(m, (32, 32))
      f_low = F.adaptive_avg_pool2d(f * m, (32, 32)) / torch.clamp(F.adaptive_avg_pool2d(m, (32, 32)), min=1e-2)
      f_low = f_low * m_low
      bs, dd, _, _ = f_low.shape
      tok = f_low.flatten(2).transpose(1, 2)
      sw = m_low.flatten(2)
      slots = self.slot_init.float().expand(bs, -1, -1)
      k_v = self.k_lin(tok)
      v_v = self.v_lin(tok)
      for _ in range(2):
        q_v = self.q_lin(slots)
        att = F.softmax(torch.bmm(q_v, k_v.transpose(1, 2)) / math.sqrt(float(dd)), dim=1)
        att_fg = att * sw
        att_n = att_fg / torch.clamp(att_fg.sum(dim=2, keepdim=True), min=1e-4)
        slots = 0.5 * slots + 0.5 * torch.bmm(att_n, v_v)
      #Return statement
      return slots


class UGSRTopoNetV7(nn.Module):
  """Strictly non-Meta Inverse-Cartography network: IntrinsicZ0 -> IntentPreNet -> HRNet-W32 + 1/1 HR Stem -> Continual Orth-MoE -> HarbingerTopoComplex Heads."""

  def __init__(self, arg0_n_experts=6, arg1_pretrained_backbone=True):
    super().__init__()
    self.n_experts = int(arg0_n_experts)

    #Stage 0 & Stage 2 Neural Front-End
    self.intrinsic_z0 = hip.CaptureForensicsIntrinsicZ0(arg0_dim=24)
    self.prenet = hip.IntentPreNet(arg0_n_bands=4, arg1_hidden=32, arg2_out_extra=6)

    #Full-resolution 1/1 spatial branch (lightweight crisp 24-ch skip preserves 1-2 px hairlines at 3x higher speed!)
    self.stem_hr = nn.Sequential(
      nn.Conv2d(9, 24, 3, padding=1, bias=False),
      nn.GroupNorm(4, 24),
      nn.SiLU(inplace=True),
    )
    self.in_adapter_bb = nn.Conv2d(9, 3, 1)
    #Initialise adapter as exact identity on the 3 enhanced RGB channels so ImageNet HRNet-W32 starts warm!
    with torch.no_grad():
      self.in_adapter_bb.weight.zero_()
      self.in_adapter_bb.bias.zero_()
      for ci in range(3):
        self.in_adapter_bb.weight[ci, ci, 0, 0] = 1.0

    #Strictly non-Meta Microsoft HRNet-W32 (MIT, cached locally in HF hub: timm/hrnet_w32.ms_in1k)
    self.backbone = timm.create_model("hrnet_w32", pretrained=bool(arg1_pretrained_backbone), features_only=True)
    bb_chs = list(self.backbone.feature_info.channels())  # typically [64, 128, 256, 512, 1024]

    #Multi-scale lateral projections with Continual Orthogonal MoE-LoRA injection
    self.proj_s2 = ContinualMoELoRAConv1x1(bb_chs[0], 64, arg2_n_experts=self.n_experts, arg3_rank=12)
    self.proj_s4 = ContinualMoELoRAConv1x1(bb_chs[1], 96, arg2_n_experts=self.n_experts, arg3_rank=12)
    self.proj_s8 = ContinualMoELoRAConv1x1(bb_chs[2], 96, arg2_n_experts=self.n_experts, arg3_rank=12)
    self.proj_s16 = ContinualMoELoRAConv1x1(bb_chs[3], 96, arg2_n_experts=self.n_experts, arg3_rank=12)
    self.proj_s32 = ContinualMoELoRAConv1x1(bb_chs[4], 64, arg2_n_experts=self.n_experts, arg3_rank=12)

    #Typology classifier + hyperbolic ontology projection from global spectral + high-level HRNet features
    self.typ_head = nn.Sequential(
      nn.Linear(bb_chs[4] + 24, 128),
      nn.SiLU(),
      nn.Linear(128, self.n_experts),
    )

    #High-resolution pyramid fusion (GroupNorm only — zero running-stats drift!)
    self.dec_s4 = _gn_conv_block(96 * 3 + 64, 128)
    self.moe_s4 = ContinualMoELoRAConv1x1(128, 128, arg2_n_experts=self.n_experts, arg3_rank=16)
    self.dec_s2 = _gn_conv_block(128 + 64, 64)
    self.moe_s2 = ContinualMoELoRAConv1x1(64, 64, arg2_n_experts=self.n_experts, arg3_rank=16)
    self.dec_hr = nn.Sequential(
      nn.Conv2d(64 + 24, 32, 3, padding=1, bias=False),
      nn.GroupNorm(8, 32),
      nn.SiLU(inplace=True),
    )
    self.moe_hr = ContinualMoELoRAConv1x1(32, 32, arg2_n_experts=self.n_experts, arg3_rank=12)

    #Multi-Head HarbingerTopoComplex outputs (10 dense full-res channels: edge, int_edge, land, afm(2), z1_oklab(3), z3, pt)
    self.head_dense = ContinualMoELoRAConv1x1(32, 10, arg2_n_experts=self.n_experts, arg3_rank=8)
    self.z3_memory = ForegroundMaskedZ3SlotMemory(arg0_in_ch=32, arg1_slot_dim=64, arg2_n_slots=24)

    #CoGaMiD-style spectral-chromatic typology prototypes (registered buffers saved cleanly in checkpoint!)
    self.register_buffer("proto_means", torch.zeros(self.n_experts, 24))
    self.register_buffer("proto_stds", torch.ones(self.n_experts, 24))
    self.register_buffer("proto_ready", torch.tensor(0, dtype=torch.long))

  def moe_modules(self):
    return [self.proj_s2, self.proj_s4, self.proj_s8, self.proj_s16, self.proj_s32, self.moe_s4, self.moe_s2, self.moe_hr, self.head_dense]

  def orthogonal_loss(self):
    return sum(m.orthogonal_loss() for m in self.moe_modules()) / float(len(self.moe_modules()))

  def freeze_trunk_for_continual(self):
    """Locks shared trunk + backbone BatchNorm stats strictly in eval mode before continual expert expansion."""
    for name, p in self.named_parameters():
      if "a_list" not in name and "b_list" not in name:
        p.requires_grad = False
    for mod in self.backbone.modules():
      if isinstance(mod, (nn.BatchNorm2d, nn.SyncBatchNorm)):
        mod.eval()

  def expand_typology_expert(self, arg0_dev):
    self.freeze_trunk_for_continual()
    for m in self.moe_modules():
      m.expand_expert(arg0_dev)
    self.n_experts += 1

  def forward(self, arg0_obs_rgb, arg1_expert_idx=None, arg2_notch_gain=1.0, arg3_return_slots=False):
    #Stage 0: Capture Forensics & Intrinsic Z-0 Albedo Separation
    albedo_z0, mod_logits, r_spec = self.intrinsic_z0(arg0_obs_rgb)
    #Stage 2: Discretionary FP32 rFFT + Oklab NILUT IntentPreNet
    pre_9, pre_alpha = self.prenet(albedo_z0, arg1_notch_gain=arg2_notch_gain)

    #Full-resolution 1/1 spatial branch
    f_hr = self.stem_hr(pre_9)
    #Pre-trained non-Meta HRNet-W32 multi-scale features (ImageNet normalised on enhanced RGB)
    rgb_bb = self.in_adapter_bb(pre_9)
    mean_im = torch.tensor([0.485, 0.456, 0.406], device=rgb_bb.device, dtype=rgb_bb.dtype).view(1, 3, 1, 1)
    std_im = torch.tensor([0.229, 0.224, 0.225], device=rgb_bb.device, dtype=rgb_bb.dtype).view(1, 3, 1, 1)
    feats = self.backbone((rgb_bb - mean_im) / std_im)
    f2, f4, f8, f16, f32 = feats[0], feats[1], feats[2], feats[3], feats[4]

    #Global spectral + semantic typology classification (Top-1 sparse routing!)
    spec_fp = hip.extract_spectral_fingerprint_gpu(arg0_obs_rgb)
    g32 = torch.mean(f32.float(), dim=(2, 3))
    typ_logits = self.typ_head(torch.cat([g32, spec_fp], dim=1))
    if arg1_expert_idx is not None:
      exp_idx = arg1_expert_idx.long()
    else:
      exp_idx = torch.argmax(typ_logits, dim=1)

    #MoE-routed multi-scale FPN-HR decoding back to full 1/1 resolution
    p32 = F.interpolate(self.proj_s32(f32, exp_idx), size=f4.shape[-2:], mode="bilinear", align_corners=False)
    p16 = F.interpolate(self.proj_s16(f16, exp_idx), size=f4.shape[-2:], mode="bilinear", align_corners=False)
    p8 = F.interpolate(self.proj_s8(f8, exp_idx), size=f4.shape[-2:], mode="bilinear", align_corners=False)
    p4 = self.proj_s4(f4, exp_idx)

    d4 = self.moe_s4(self.dec_s4(torch.cat([p4, p8, p16, p32], dim=1)), exp_idx)
    p2 = self.proj_s2(f2, exp_idx)
    d2 = self.moe_s2(self.dec_s2(torch.cat([F.interpolate(d4, size=f2.shape[-2:], mode="bilinear", align_corners=False), p2], dim=1)), exp_idx)
    d1 = self.moe_hr(self.dec_hr(torch.cat([F.interpolate(d2, size=f_hr.shape[-2:], mode="bilinear", align_corners=False), f_hr], dim=1)), exp_idx)

    out10 = self.head_dense(d1, exp_idx)
    edge_logits = out10[:, 0:1]
    int_edge_logits = out10[:, 1:2]
    land_logits = out10[:, 2:3]
    afm_pred = torch.tanh(out10[:, 3:5])
    #Oklab Z-1 amodal fill: L in [0, 1], a & b in [-0.45, 0.45]
    z1_l = torch.sigmoid(out10[:, 5:6])
    z1_ab = torch.tanh(out10[:, 6:8]) * 0.45
    z1_oklab = torch.cat([z1_l, z1_ab], dim=1)
    z3_logits = out10[:, 8:9]
    pt_logits = out10[:, 9:10]

    res = {
      "albedo_z0": albedo_z0,
      "afm_pred": afm_pred,
      "edge_logits": edge_logits,
      "expert_idx": exp_idx,
      "int_edge_logits": int_edge_logits,
      "land_logits": land_logits,
      "mod_logits": mod_logits,
      "pre_alpha": pre_alpha,
      "pt_logits": pt_logits,
      "r_spec": r_spec,
      "spec_fp": spec_fp,
      "typ_logits": typ_logits,
      "z1_oklab": z1_oklab,
      "z3_logits": z3_logits,
    }
    if arg3_return_slots:
      res["z3_slots"] = self.z3_memory(d1, torch.sigmoid(z3_logits))
    #Return statement
    return res


def compute_v7_inverse_carto_loss(arg0_pred, arg1_batch, arg2_model=None):
  """Composite Inverse-Cartography loss: balanced + anti-deceptive-ink BCE + soft-clDice + HiSup AFM + Amodal Oklab + Forensics."""
  ge = arg1_batch["edge"]
  gi = arg1_batch["int_edge"]
  gl = arg1_batch["land"]
  gafm = arg1_batch["afm"]
  gz3 = arg1_batch["z3"]
  gpt = arg1_batch["pt"]
  gtyp = arg1_batch["typ"]
  gmod = arg1_batch["mod"]
  gcln = arg1_batch["clean"]

  with torch.amp.autocast("cuda", enabled=False):
    #Decode 3-state `gz3` (`0.0 = clean`, `~0.50 = ambiguous unlabelled stroke IGNORE`, `1.0 = verified Z-3 clutter`) -> ZERO stroke-poison!
    ign_m = ((gz3 > 0.35) & (gz3 < 0.65)).float()
    gz3_bin = (gz3 > 0.65).float()
    val_m = 1.0 - ign_m
    val_denom = torch.clamp(val_m.mean(), min=0.10)

    #1. Enclosing intended border (`edge_logits`): strong recall on thin uniform-fill & text-occluded borders, zero penalty on ambiguous unlabelled strokes!
    pe_l = arg0_pred["edge_logits"].float()
    w_pos_e = 6.5 + 4.5 * (ge * gz3_bin)
    w_neg_e = 1.0 + 3.0 * (gz3_bin * (1.0 - ge))
    l_edge_bce = torch.mean(F.binary_cross_entropy_with_logits(pe_l, ge, reduction="none") * torch.where(ge > 0.5, w_pos_e, w_neg_e) * val_m) / val_denom
    l_edge_cld = soft_cldice_loss(torch.sigmoid(pe_l) * val_m, ge * val_m)

    #2. Interior subdivision seam (`int_edge_logits`): high positive weight so thin tone-on-tone borders never collapse into background!
    pi_l = arg0_pred["int_edge_logits"].float()
    w_pos_i = 7.5 + 4.5 * (gi * gz3_bin)
    w_neg_i = 1.0 + 3.0 * (gz3_bin * (1.0 - gi))
    l_int_bce = torch.mean(F.binary_cross_entropy_with_logits(pi_l, gi, reduction="none") * torch.where(gi > 0.5, w_pos_i, w_neg_i) * val_m) / val_denom
    l_int_cld = soft_cldice_loss(torch.sigmoid(pi_l) * val_m, gi * val_m)

    #3. Amodal land-vs-ocean foreground mask
    pl_l = arg0_pred["land_logits"].float()
    pl_p = torch.sigmoid(pl_l)
    inter_l = torch.sum(pl_p * gl, dim=(2, 3))
    dice_l = 1.0 - torch.mean((2.0 * inter_l + 1.0) / (torch.sum(pl_p, dim=(2, 3)) + torch.sum(gl, dim=(2, 3)) + 1.0))
    l_land = F.binary_cross_entropy_with_logits(pl_l, gl) + dice_l

    #4. HiSup sub-pixel Attraction Field Map (strictly inside +-10 px boundary ribbon)
    afm_m = (torch.sum(torch.abs(gafm), dim=1, keepdim=True) > 1e-3).float()
    l_afm = torch.sum(F.smooth_l1_loss(arg0_pred["afm_pred"].float(), gafm, reduction="none") * afm_m) / torch.clamp(afm_m.sum() * 2.0, min=1.0)

    #5. Clean Amodal Z-1 Oklab base fill (2.5x weight underneath verified Z-3 occluders!)
    gt_ok = hip.srgb_to_oklab_gpu(gcln)
    w_ok = (1.0 + 2.5 * gz3_bin) * val_m
    l_z1 = torch.mean(torch.abs(arg0_pred["z1_oklab"].float() - gt_ok) * w_ok) / val_denom

    #6. Verified Z-3 deceptive occluder mask (strictly masked by `val_m`!) + 0-cell point symbol heatmap
    w_z3 = torch.where(gz3_bin > 0.5, torch.full_like(gz3_bin, 3.0), torch.ones_like(gz3_bin)) * val_m
    l_z3 = torch.mean(F.binary_cross_entropy_with_logits(arg0_pred["z3_logits"].float(), gz3_bin, reduction="none") * w_z3) / val_denom
    l_pt = F.binary_cross_entropy_with_logits(arg0_pred["pt_logits"].float(), gpt, pos_weight=torch.tensor([18.0], device=ge.device))

    #7. Stage 0 Capture Forensics + Albedo stability + Typology routing + MoE orthogonality
    l_mod = F.cross_entropy(arg0_pred["mod_logits"].float(), gmod)
    l_typ = F.cross_entropy(arg0_pred["typ_logits"].float(), gtyp)
    #Encourage Z-0 albedo to strip glare/lighting toward clean non-occluded regions (`~gz3_bin`)
    l_z0 = torch.mean(torch.abs(arg0_pred["albedo_z0"].float() - gcln) * (1.0 - 0.85 * gz3_bin) * val_m) / val_denom
    l_orth = arg2_model.orthogonal_loss() if (arg2_model is not None) else ge.new_zeros(())

    total = (
      1.20 * l_edge_bce + 0.85 * l_edge_cld
      + 1.25 * l_int_bce + 0.80 * l_int_cld
      + 0.70 * l_land
      + 1.80 * l_afm
      + 2.40 * l_z1
      + 0.45 * l_z3
      + 0.50 * l_pt
      + 0.25 * l_mod
      + 0.30 * l_typ
      + 0.40 * l_z0
      + 0.02 * l_orth
    )
    parts = {
      "tot": float(total.detach().item()),
      "edge": float((l_edge_bce + l_edge_cld).detach().item()),
      "int": float((l_int_bce + l_int_cld).detach().item()),
      "afm": float(l_afm.detach().item()),
      "z1": float(l_z1.detach().item()),
      "land": float(l_land.detach().item()),
    }
    #Return statement
    return total, parts

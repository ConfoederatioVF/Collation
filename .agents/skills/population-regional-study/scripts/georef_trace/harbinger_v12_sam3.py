"""Harbinger.Segmentation v12 — Coupled Vanilla Meta SAM 3 + Stream-Specific CV Tricks 3-Stream Post-Processor.
Loads vanilla SAM 3 directly from ungated public Hugging Face mirrors (`jetjodh/sam3`, fallback `unsloth/sam3.1` / `1038lab/sam3`)
via native `transformers 5.14.1` (`Sam3TrackerModel` + `Sam3Model`), zero authentication required.
Generates three clean, NMS-deduplicated, watertight planar partitions:
  1. `L1_sam3_edge`     = Vanilla SAM 3 on CV-conditioned predicted edge cavities `R_edge_cv`,
  2. `L2_sam3_denoised` = Vanilla SAM 3 on CV-conditioned amodal denoised raster `R_denoised_cv`,
  3. `L3_sam3_raw`      = Vanilla SAM 3 on CV-conditioned raw raster `R_raw_cv` (later gated by `raw_overlay_max_faces = 1024`).
100% compliant with NO-GEOMETRIC-CLIPPING LAW: prompts strictly from data-driven cartographic cavity/colour interiors, never regular grids."""

import gc
import os
import sys

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage
import torch
from transformers import Sam3Model, Sam3Processor, Sam3TrackerModel, Sam3TrackerProcessor

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_v12_planar_overlay as hpo12  # noqa: E402


def oklab_to_srgb_u8(arg0_oklab, arg1_chroma_gain=1.0):
  """Exact analytical inverse Oklab `(3, H, W)` -> sRGB uint8 `(H, W, 3)` with optional gentle chroma gain for faint wash contrast."""
  ok = np.asarray(arg0_oklab, dtype=np.float32)
  l_c = ok[0]
  a_c = ok[1] * float(arg1_chroma_gain)
  b_c = ok[2] * float(arg1_chroma_gain)

  l_ = np.clip(l_c + 0.3963377774 * a_c + 0.2158037573 * b_c, 0.0, 1.5)
  m_ = np.clip(l_c - 0.1055613458 * a_c - 0.0638541728 * b_c, 0.0, 1.5)
  s_ = np.clip(l_c - 0.0894841775 * a_c - 1.2914855480 * b_c, 0.0, 1.5)

  lc, mc, sc = l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_
  r_lin = np.clip(+4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc, 0.0, 1.0)
  g_lin = np.clip(-1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc, 0.0, 1.0)
  b_lin = np.clip(-0.0041960863 * lc - 0.7034186147 * mc + 1.7076147010 * sc, 0.0, 1.0)

  def _enc(x):
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 1e-8), 1.0 / 2.4) - 0.055)

  rgb = np.stack([_enc(r_lin), _enc(g_lin), _enc(b_lin)], axis=-1)
  #Return statement
  return np.clip(np.round(rgb * 255.0), 0, 255).astype(np.uint8)


def render_cv_edge_stream(arg0_fields, arg1_cfg=None):
  """CV Trick 1 (`R_edge_cv`): converts Pass-1 predicted edges (`z_wall` + typed strokes) into crisp inverted high-contrast
  bright-cavity / dark-wall RGB with gentle hairline pinhole closing so vanilla SAM 3 recognises every enclosed chamber cleanly!"""
  cfg = (arg1_cfg or hpo12.load_v12_config()).get("cv_conditioning") or {}
  r_cl = int(cfg.get("edge_close_radius_px", 2))

  zw = np.asarray(arg0_fields["z_wall"], dtype=np.float32)
  p_w = 1.0 / (1.0 + np.exp(-np.clip(zw, -12.0, 12.0)))
  p_s = 1.0 / (1.0 + np.exp(-np.clip(np.asarray(arg0_fields.get("z_b_solid", zw), np.float32), -12.0, 12.0)))
  p_p = 1.0 / (1.0 + np.exp(-np.clip(np.asarray(arg0_fields.get("z_b_pattern", zw), np.float32), -12.0, 12.0)))
  p_m = 1.0 / (1.0 + np.exp(-np.clip(np.asarray(arg0_fields.get("z_b_material", zw), np.float32), -12.0, 12.0)))
  p_r = 1.0 / (1.0 + np.exp(-np.clip(np.asarray(arg0_fields.get("z_b_ribbon_ctr", zw), np.float32), -12.0, 12.0)))

  #Fast O(HW) non-maximum ridge crest thinning (kills blurry 6-15 px smoky halos so SAM 3 hugs the exact 1-2 px centreline!)
  wall_s = np.maximum(p_w, 0.85 * np.maximum(np.maximum(p_s, p_p), np.maximum(p_m, p_r))).astype(np.float32)
  #Directional 1-D local maxima along H, V, D1, D2 keep exact 1-2 px ridge peaks while suppressing off-crest haze
  pad_w = np.pad(wall_s, 1, mode="edge")
  is_peak = (
    ((wall_s >= pad_w[1:-1, :-2]) & (wall_s >= pad_w[1:-1, 2:]))
    | ((wall_s >= pad_w[:-2, 1:-1]) & (wall_s >= pad_w[2:, 1:-1]))
    | ((wall_s >= pad_w[:-2, :-2]) & (wall_s >= pad_w[2:, 2:]))
    | ((wall_s >= pad_w[:-2, 2:]) & (wall_s >= pad_w[2:, :-2]))
  )
  #Keep strong ridge crests + 1-px dilation of true ridges (`wall_s >= 0.42`) so 1-px lines stay watertight for SAM 3
  ridge_core = is_peak & (wall_s >= 0.32)
  k3 = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
  ridge_band = cv2.dilate(ridge_core.astype(np.uint8), k3) > 0
  wall_sharp = np.where(ridge_band, np.clip((wall_s - 0.25) / 0.55, 0.0, 1.0), np.clip((wall_s - 0.72) / 0.28, 0.0, 1.0))
  if r_cl > 0:
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r_cl + 1, 2 * r_cl + 1))
    wall_u8 = np.clip(wall_sharp * 255.0, 0, 255).astype(np.uint8)
    wall_cl = cv2.morphologyEx(wall_u8, cv2.MORPH_CLOSE, k).astype(np.float32) / 255.0
    #Only fill tiny 1-2 px pinholes strictly along closed bridges, without fattening crests
    wall_sharp = np.maximum(wall_sharp, 0.85 * np.where(wall_cl > 0.45, wall_cl, 0.0))

  #Inverted bright-ivory cavity / crisp dark-charcoal wall encoding + subtle typed tint on border strokes
  cav = 1.0 - wall_sharp
  r_ch = np.clip(244.0 * cav + 18.0 * wall_sharp * (1.0 - p_p), 0, 255)
  g_ch = np.clip(242.0 * cav + 14.0 * wall_sharp * (1.0 - p_r), 0, 255)
  b_ch = np.clip(236.0 * cav + 24.0 * wall_sharp * (1.0 - p_m), 0, 255)
  #Return statement
  return np.stack([r_ch, g_ch, b_ch], axis=-1).astype(np.uint8)


def render_cv_denoised_stream(arg0_fields, arg1_cfg=None):
  """CV Trick 2 (`R_denoised_cv`): converts Pass-1 glass-flat amodal `z1_oklab` to sRGB with edge-preserving smooth
  and gentle Oklab chroma gain (`1.25x`) so pale wash-on-wash boundaries pop sharply for vanilla SAM 3."""
  cfg = (arg1_cfg or hpo12.load_v12_config()).get("cv_conditioning") or {}
  c_gain = float(cfg.get("denoised_chroma_gain", 1.25))
  rgb_den = oklab_to_srgb_u8(arg0_fields["z1_oklab"], arg1_chroma_gain=c_gain)
  rgb_den = cv2.bilateralFilter(rgb_den, d=5, sigmaColor=10.0, sigmaSpace=8.0)
  #Return statement
  return rgb_den


def render_cv_raw_stream(arg0_rgb, arg1_cfg=None):
  """CV Trick 3 (`R_raw_cv`): mild LAB CLAHE contrast lift + fine edge-preserving grain suppression preserving 1-px strokes."""
  cfg = (arg1_cfg or hpo12.load_v12_config()).get("cv_conditioning") or {}
  clip_l = float(cfg.get("raw_clahe_clip", 1.8))
  bd = int(cfg.get("raw_bilateral_d", 5))
  sc = float(cfg.get("raw_bilateral_sigma_color", 18.0))
  ss = float(cfg.get("raw_bilateral_sigma_space", 12.0))

  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  sm = cv2.bilateralFilter(rgb, d=bd, sigmaColor=sc, sigmaSpace=ss)
  lab = cv2.cvtColor(sm, cv2.COLOR_RGB2LAB)
  clahe = cv2.createCLAHE(clipLimit=clip_l, tileGridSize=(8, 8))
  lab[:, :, 0] = clahe.apply(lab[:, :, 0])
  #Return statement
  return cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)


def _extract_cartographic_seed_points(arg0_tile_rgb, arg1_stream_kind, arg2_tile_fields=None, arg3_max_pts=140):
  """Extracts data-driven cartographic interior seed points `(N, 2)` `[x, y]` strictly from region interiors
  (100% NO-GEOMETRIC-CLIPPING compliant: NEVER uses regular lattices or geometric grids — uses cavity EDT peaks & flat-interior modes!)."""
  th, tw = arg0_tile_rgb.shape[:2]
  pts = []

  def _add_cc_edt_peaks(arg_free_mask, arg_min_area=36, arg_min_dist=18):
    nc, lbl, st, _ = cv2.connectedComponentsWithStats(arg_free_mask.astype(np.uint8), connectivity=4)
    if nc <= 1:
      return
    edt = ndimage.distance_transform_edt(arg_free_mask)
    #Primary interior peak per connected cavity/region
    areas = st[1:, cv2.CC_STAT_AREA]
    order = np.argsort(-areas)
    for idx in order:
      cid = int(idx) + 1
      if int(st[cid, cv2.CC_STAT_AREA]) < int(arg_min_area):
        break
      x0, y0, bw, bh = int(st[cid, cv2.CC_STAT_LEFT]), int(st[cid, cv2.CC_STAT_TOP]), int(st[cid, cv2.CC_STAT_WIDTH]), int(st[cid, cv2.CC_STAT_HEIGHT])
      sub_e = np.where(lbl[y0:y0 + bh, x0:x0 + bw] == cid, edt[y0:y0 + bh, x0:x0 + bw], -1.0)
      #Find local EDT maxima inside large/elongated regions so multi-lobed territories get clean interior prompts
      loc_m = (sub_e == ndimage.maximum_filter(sub_e, size=max(7, int(arg_min_dist)))) & (sub_e >= 2.0)
      ys_p, xs_p = np.where(loc_m)
      if len(ys_p) == 0:
        iy, ix = np.unravel_index(int(np.argmax(sub_e)), sub_e.shape)
        pts.append((float(x0 + ix), float(y0 + iy), float(sub_e[iy, ix])))
      else:
        vals = sub_e[ys_p, xs_p]
        ord_p = np.argsort(-vals)[:6]
        for pi in ord_p:
          pts.append((float(x0 + xs_p[pi]), float(y0 + ys_p[pi]), float(vals[pi])))

  if arg1_stream_kind == "edge":
    #Cavities where inverted edge map is bright (wall probability low)
    gray = cv2.cvtColor(arg0_tile_rgb, cv2.COLOR_RGB2GRAY)
    _add_cc_edt_peaks(gray > 140, arg_min_area=32, arg_min_dist=28)
    _add_cc_edt_peaks(gray > 95, arg_min_area=48, arg_min_dist=36)
  elif arg1_stream_kind == "denoised":
    #Homogeneous flat-colour interiors via Sobel gradient valleys on glass-flat denoised raster!
    lab = cv2.cvtColor(arg0_tile_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    gx = cv2.Sobel(lab, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(lab, cv2.CV_32F, 0, 1, ksize=3)
    gmag = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
    thr = max(12.0, float(np.percentile(gmag, 78)))
    _add_cc_edt_peaks(gmag < thr, arg_min_area=40, arg_min_dist=32)
    if arg2_tile_fields is not None and "p_mat" in arg2_tile_fields:
      m_id = np.argmax(arg2_tile_fields["p_mat"], axis=0)
      for mc in range(5):
        mm = (m_id == mc)
        if int(mm.sum()) >= 120:
          _add_cc_edt_peaks(mm, arg_min_area=120, arg_min_dist=48)
  else:
    #Raw raster: low-gradient interior valleys across two edge-sensitivity bands (catches pale green-on-green Low Countries!)
    lab = cv2.cvtColor(arg0_tile_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    gx = cv2.Sobel(lab, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(lab, cv2.CV_32F, 0, 1, ksize=3)
    gmag = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
    for pct in (62, 78):
      _add_cc_edt_peaks(gmag < max(10.0, float(np.percentile(gmag, pct))), arg_min_area=64, arg_min_dist=36)

  if not pts:
    return np.array([[tw * 0.5, th * 0.5]], dtype=np.float32)

  #Greedy spacing deduplication (prefer highest interior EDT clearance first -> zero duplicate prompts on same province!)
  pts.sort(key=lambda t: -t[2])
  kept = []
  min_sq = 14.0 * 14.0
  for px, py, _ in pts:
    if len(kept) >= int(arg3_max_pts):
      break
    if all(((px - kx) * (px - kx) + (py - ky) * (py - ky)) >= min_sq for kx, ky in kept):
      kept.append((px, py))
  #Return statement
  return np.array(kept, dtype=np.float32)


class VanillaSAM3PostProcessor:
  """Workstation-friendly wrapper around vanilla `Sam3TrackerModel` + `Sam3Model` loaded from ungated Hugging Face mirror (`jetjodh/sam3`)."""

  def __init__(self, arg0_dev=None, arg1_cfg=None):
    self.cfg = arg1_cfg or hpo12.load_v12_config()
    self.sam_cfg = self.cfg.get("sam3") or {}
    self.dev = torch.device(arg0_dev or ("cuda" if torch.cuda.is_available() else "cpu"))
    self.dtype = torch.bfloat16 if (self.dev.type == "cuda" and torch.cuda.is_bf16_supported()) else torch.float32
    self.repo_id = None
    self.tracker_model = None
    self.tracker_proc = None
    self.concept_model = None
    self.concept_proc = None

  def _resolve_and_load_tracker(self):
    if self.tracker_model is not None:
      return
    cands = [str(self.sam_cfg.get("primary_repo_id", "jetjodh/sam3"))] + list(self.sam_cfg.get("fallback_repo_ids") or [])
    last_err = None
    for repo in cands:
      try:
        self.tracker_proc = Sam3TrackerProcessor.from_pretrained(repo)
        self.tracker_model = Sam3TrackerModel.from_pretrained(repo, torch_dtype=self.dtype).to(self.dev).eval()
        self.repo_id = repo
        print(f"[v12-sam3] Loaded vanilla Sam3TrackerModel from ungated mirror '{repo}' ({self.dtype}) on {self.dev}", flush=True)
        return
      except Exception as e:
        last_err = e
        print(f"[v12-sam3] Mirror '{repo}' failed for Sam3TrackerModel ({type(e).__name__}: {str(e)[:120]}); trying next...", flush=True)
    raise RuntimeError(f"Could not load vanilla Sam3TrackerModel from any configured mirror: {last_err}")

  def _resolve_and_load_concept(self):
    if self.concept_model is not None:
      return
    repo = self.repo_id or str(self.sam_cfg.get("primary_repo_id", "jetjodh/sam3"))
    try:
      self.concept_proc = Sam3Processor.from_pretrained(repo)
      self.concept_model = Sam3Model.from_pretrained(repo, torch_dtype=self.dtype).to(self.dev).eval()
      print(f"[v12-sam3] Loaded vanilla Sam3Model (PCS concept pass) from '{repo}' ({self.dtype})", flush=True)
    except Exception as e:
      print(f"[v12-sam3] Concept model skipped ({type(e).__name__}: {str(e)[:120]}); continuing with PVS tracker only.", flush=True)
      self.concept_model = None

  def offload_to_cpu(self):
    """Frees GPU VRAM cleanly so Pass-1 HarbingerCartoVLM and Pass-2 SAM 3 never overlap in local VRAM (`<= 6.5 GB` peak!)."""
    if self.tracker_model is not None:
      self.tracker_model.to("cpu")
    if self.concept_model is not None:
      self.concept_model.to("cpu")
    gc.collect()
    if self.dev.type == "cuda":
      torch.cuda.empty_cache()

  def ensure_on_device(self, arg0_need_concept=False):
    self._resolve_and_load_tracker()
    if self.tracker_model is not None:
      self.tracker_model.to(self.dev)
    if arg0_need_concept:
      self._resolve_and_load_concept()
      if self.concept_model is not None:
        self.concept_model.to(self.dev)

  @torch.no_grad()
  def _segment_tile_pvs(self, arg0_tile_rgb, arg1_pts_xy, arg2_min_iou, arg3_min_stab, arg4_min_area, arg5_min_border_lab=0.0):
    """Runs vanilla `Sam3TrackerModel` with batched cartographic interior prompts (`get_image_embeddings` ONCE per tile!)."""
    th, tw = arg0_tile_rgb.shape[:2]
    pil_im = Image.fromarray(arg0_tile_rgb)
    lab_tile = cv2.cvtColor(arg0_tile_rgb, cv2.COLOR_RGB2LAB).astype(np.float32) if float(arg5_min_border_lab) > 0.0 else None
    k3_b = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
    #Encode tile image ONCE
    base_inp = self.tracker_proc(images=pil_im, return_tensors="pt")
    pix_v = base_inp["pixel_values"].to(self.dev, dtype=self.dtype)
    orig_sizes = base_inp["original_sizes"]
    with torch.amp.autocast("cuda", dtype=self.dtype, enabled=(self.dev.type == "cuda")):
      img_emb = self.tracker_model.get_image_embeddings(pix_v)

    ppb = int(self.sam_cfg.get("points_per_batch", 64))
    proposals = []
    n_pts = len(arg1_pts_xy)
    for i0 in range(0, n_pts, ppb):
      sub_pts = arg1_pts_xy[i0:i0 + ppb]
      #Shape expected by Sam3TrackerProcessor: `[batch=1, num_objects=B, num_pts=1, 2]`
      pts_list = [[[[float(px), float(py)]] for px, py in sub_pts]]
      lbl_list = [[[1] for _ in sub_pts]]
      p_inp = self.tracker_proc(images=pil_im, input_points=pts_list, input_labels=lbl_list, return_tensors="pt")
      in_pts = p_inp["input_points"].to(self.dev, dtype=self.dtype)
      in_lbl = p_inp["input_labels"].to(self.dev)
      with torch.amp.autocast("cuda", dtype=self.dtype, enabled=(self.dev.type == "cuda")):
        out = self.tracker_model(
          image_embeddings=img_emb,
          input_points=in_pts,
          input_labels=in_lbl,
          multimask_output=True,
        )
      #Upsample continuous logits to tile `(th, tw)` for exact stability score (`IoU(logit > +1.0, logit > -1.0)`)
      logits_list = self.tracker_proc.post_process_masks(out.pred_masks.float().cpu(), orig_sizes, binarize=False)
      logits_b = logits_list[0].numpy()  # (B_obj, 3, th, tw)
      ious_b = out.iou_scores[0].float().cpu().numpy()  # (B_obj, 3)

      for oi in range(logits_b.shape[0]):
        for mi in range(logits_b.shape[1]):
          pred_iou = float(ious_b[oi, mi])
          if pred_iou < float(arg2_min_iou):
            continue
          lg = logits_b[oi, mi]
          m_bin = lg > 0.0
          area = int(m_bin.sum())
          if area < int(arg4_min_area) or area > int(0.95 * th * tw):
            continue
          hi_m = lg > 1.0
          lo_m = lg > -1.0
          lo_sum = int(lo_m.sum())
          stab = float(hi_m.sum()) / float(max(1, lo_sum))
          if stab < float(arg3_min_stab):
            continue
          ys_m, xs_m = np.where(m_bin)
          y0m, y1m = int(ys_m.min()), int(ys_m.max()) + 1
          x0m, x1m = int(xs_m.min()), int(xs_m.max()) + 1
          cm_local = m_bin[y0m:y1m, x0m:x1m].copy()
          #Anti-flat-box boundary contrast check: rejects invisible 1-LSB tile-padding boxes in uniform flat sea/desert!
          if lab_tile is not None:
            by0, bx0 = max(0, y0m - 2), max(0, x0m - 2)
            by1, bx1 = min(th, y1m + 2), min(tw, x1m + 2)
            m_pad = m_bin[by0:by1, bx0:bx1].astype(np.uint8)
            in_b = (m_pad > 0) & (cv2.erode(m_pad, k3_b) == 0)
            out_b = (m_pad == 0) & (cv2.dilate(m_pad, k3_b) > 0)
            if np.any(in_b) and np.any(out_b):
              sub_l = lab_tile[by0:by1, bx0:bx1]
              d_lab = float(np.linalg.norm(sub_l[in_b].mean(axis=0) - sub_l[out_b].mean(axis=0)))
              if d_lab < float(arg5_min_border_lab):
                continue
          proposals.append({
            "crop_mask": cm_local,
            "bbox": (y0m, x0m, y1m, x1m),
            "area": area,
            "iou": pred_iou,
            "stab": stab,
          })
    #Return statement
    return proposals

  @torch.no_grad()
  def _segment_plate_pcs(self, arg0_rgb):
    """Whole-plate open-vocabulary `Sam3Model` PCS pass (catches large enclosing coastlines/sovereign seas cleanly!)."""
    if self.concept_model is None or self.concept_proc is None:
      return []
    ch, cw = arg0_rgb.shape[:2]
    max_d = 1024
    sc = min(1.0, float(max_d) / float(max(ch, cw)))
    nh, nw = max(64, int(round(ch * sc))), max(64, int(round(cw * sc)))
    im_s = cv2.resize(arg0_rgb, (nw, nh), interpolation=(cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR))
    pil_im = Image.fromarray(im_s)
    prompts = list(self.sam_cfg.get("concept_prompts") or ["map region", "colored territory", "island", "body of water"])
    thr = float(self.sam_cfg.get("concept_score_threshold", 0.32))
    min_a = int(self.sam_cfg.get("min_mask_area_px", 48))

    out_props = []
    #Encode whole-plate image features ONCE across all concept queries!
    base_inp = self.concept_proc(images=pil_im, text=prompts[0], return_tensors="pt")
    pix_v = base_inp["pixel_values"].to(self.dev, dtype=self.dtype)
    with torch.amp.autocast("cuda", dtype=self.dtype, enabled=(self.dev.type == "cuda")):
      vis_emb = self.concept_model.get_vision_features(pix_v)

    for txt in prompts:
      inp = self.concept_proc(images=pil_im, text=txt, return_tensors="pt")
      in_ids = inp["input_ids"].to(self.dev)
      att_m = inp["attention_mask"].to(self.dev)
      with torch.amp.autocast("cuda", dtype=self.dtype, enabled=(self.dev.type == "cuda")):
        out = self.concept_model(vision_embeds=vis_emb, input_ids=in_ids, attention_mask=att_m)
      res = self.concept_proc.post_process_instance_segmentation(out, threshold=thr, mask_threshold=0.5, target_sizes=[(ch, cw)])[0]
      masks_t = res.get("masks")
      scores_t = res.get("scores")
      if masks_t is None or len(masks_t) == 0:
        continue
      for mi in range(len(masks_t)):
        mb = masks_t[mi].cpu().numpy() > 0.5
        area = int(mb.sum())
        if area < min_a or area > int(0.95 * ch * cw):
          continue
        sc_v = float(scores_t[mi].item()) if scores_t is not None else 0.80
        ys_m, xs_m = np.where(mb)
        y0m, y1m = int(ys_m.min()), int(ys_m.max()) + 1
        x0m, x1m = int(xs_m.min()), int(xs_m.max()) + 1
        out_props.append({
          "crop_mask": mb[y0m:y1m, x0m:x1m].copy(),
          "bbox": (y0m, x0m, y1m, x1m),
          "area": area,
          "iou": min(0.98, 0.70 + 0.28 * sc_v),
          "stab": 0.90,
        })
    #Return statement
    return out_props

  def segment_stream_to_partition(self, arg0_rgb, arg1_stream_kind, arg2_fields=None, arg3_active_mask=None, arg4_use_concept=False):
    """Segments a full-resolution conditioned stream (`edge`, `denoised`, or `raw`) into a clean, NMS-deduplicated,
    watertight single-valued planar partition `(H, W)` + per-pixel `(iou_map, stab_map)`."""
    rgb = np.asarray(arg0_rgb, dtype=np.uint8)
    ch, cw = rgb.shape[:2]
    active = np.ones((ch, cw), dtype=bool) if arg3_active_mask is None else (np.asarray(arg3_active_mask) > 0)
    self.ensure_on_device(arg0_need_concept=bool(arg4_use_concept))

    ts = int(self.sam_cfg.get("tile_size", 1024))
    ov = int(self.sam_cfg.get("tile_overlap", 384))
    st = max(128, ts - ov)
    s_thrs = (self.sam_cfg.get("stream_thresholds") or {}).get(str(arg1_stream_kind)) or {}
    min_iou = float(s_thrs.get("min_pred_iou", self.sam_cfg.get("min_pred_iou", 0.50)))
    min_stab = float(s_thrs.get("min_stability_score", self.sam_cfg.get("min_stability_score", 0.66)))
    min_area = int(self.sam_cfg.get("min_mask_area_px", 64))
    nms_thr = float(self.sam_cfg.get("nms_iou_threshold", 0.85))
    max_pts_g = int(self.sam_cfg.get("max_prompts_global", 160))
    max_pts_t = int(self.sam_cfg.get("max_prompts_tile", 192))
    seam_rej = int(self.sam_cfg.get("interior_seam_reject_px", 8))
    seam_mgn = int(self.sam_cfg.get("interior_seam_margin_px", 4))
    min_b_lab = float((self.sam_cfg.get("min_border_lab_step") or {}).get(str(arg1_stream_kind), 0.0))

    def _starts(arg_len):
      if arg_len <= ts:
        return [0]
      xs = list(range(0, max(1, arg_len - ts + 1), st))
      if xs[-1] + ts < arg_len:
        xs.append(arg_len - ts)
      return xs

    ys = _starts(ch)
    xs = _starts(cw)
    all_props = []

    #1. Global whole-plate pass on downscaled plate (captures large multi-tile territories like Brandenburg/France/North Sea cleanly!)
    if max(ch, cw) > ts:
      g_sc = float(ts) / float(max(ch, cw))
      gh, gw = max(64, int(round(ch * g_sc))), max(64, int(round(cw * g_sc)))
      im_g = cv2.resize(rgb, (gw, gh), interpolation=cv2.INTER_AREA)
      pts_g = _extract_cartographic_seed_points(im_g, arg1_stream_kind, arg2_tile_fields=None, arg3_max_pts=max_pts_g)
      g_props = self._segment_tile_pvs(im_g, pts_g, min_iou, min_stab, max(16, int(min_area * g_sc * g_sc)), arg5_min_border_lab=min_b_lab)
      for gp in g_props:
        gy0, gx0, gy1, gx1 = gp["bbox"]
        fy0, fx0 = max(0, int(round(gy0 / g_sc))), max(0, int(round(gx0 / g_sc)))
        fy1, fx1 = min(ch, max(fy0 + 1, int(round(gy1 / g_sc)))), min(cw, max(fx0 + 1, int(round(gx1 / g_sc))))
        cm_up = cv2.resize(gp["crop_mask"].astype(np.uint8), (fx1 - fx0, fy1 - fy0), interpolation=cv2.INTER_NEAREST) > 0
        area_up = int(cm_up.sum())
        if area_up >= min_area:
          all_props.append({
            "crop_mask": cm_up, "bbox": (fy0, fx0, fy1, fx1),
            "area": area_up, "iou": gp["iou"], "stab": gp["stab"],
          })

    #2. High-res overlapping tiled PVS pass (captures fine micro-states, enclaves, and thin dashed/crimson borders!)
    for y0 in ys:
      for x0 in xs:
        y1, x1 = min(ch, y0 + ts), min(cw, x0 + ts)
        th_l, tw_l = y1 - y0, x1 - x0
        tile_rgb = rgb[y0:y1, x0:x1]
        t_fields = None
        if arg2_fields is not None and "p_mat" in arg2_fields:
          t_fields = {"p_mat": arg2_fields["p_mat"][:, y0:y1, x0:x1]}
        pts_t = _extract_cartographic_seed_points(tile_rgb, arg1_stream_kind, arg2_tile_fields=t_fields, arg3_max_pts=max_pts_t)
        t_props = self._segment_tile_pvs(tile_rgb, pts_t, min_iou, min_stab, min_area, arg5_min_border_lab=min_b_lab)
        for tp in t_props:
          ly0, lx0, ly1, lx1 = tp["bbox"]
          cm_t = tp["crop_mask"]
          #Strictly discard any tiled mask touching within `seam_mgn` px of an INTERIOR tile seam (eliminates artificial tile-seam boxes!)
          seam_bad = False
          if (y0 > 0) and (ly0 <= seam_mgn) and (int(cm_t[:max(1, seam_mgn + 1 - ly0), :].sum()) >= seam_rej):
            seam_bad = True
          elif (y1 < ch) and (ly1 >= th_l - seam_mgn) and (int(cm_t[-(max(1, ly1 - (th_l - seam_mgn) + 1)):, :].sum()) >= seam_rej):
            seam_bad = True
          elif (x0 > 0) and (lx0 <= seam_mgn) and (int(cm_t[:, :max(1, seam_mgn + 1 - lx0)].sum()) >= seam_rej):
            seam_bad = True
          elif (x1 < cw) and (lx1 >= tw_l - seam_mgn) and (int(cm_t[:, -(max(1, lx1 - (tw_l - seam_mgn) + 1)):].sum()) >= seam_rej):
            seam_bad = True
          if seam_bad:
            continue
          all_props.append({
            "crop_mask": cm_t,
            "bbox": (y0 + ly0, x0 + lx0, y0 + ly1, x0 + lx1),
            "area": tp["area"],
            "iou": tp["iou"],
            "stab": tp["stab"],
          })

    #3. Optional open-vocabulary PCS concept pass (`Sam3Model`) on denoised & raw streams
    if arg4_use_concept:
      all_props.extend(self._segment_plate_pcs(rgb))

    #4. Fast bbox-prefiltered Mask-IoU NMS deduplication (score = iou * stab)
    all_props.sort(key=lambda d: -(d["iou"] * d["stab"]))
    kept = []
    for cand in all_props:
      cy0, cx0, cy1, cx1 = cand["bbox"]
      dup = False
      for kp in kept:
        ky0, kx0, ky1, kx1 = kp["bbox"]
        iy0, ix0 = max(cy0, ky0), max(cx0, kx0)
        iy1, ix1 = min(cy1, ky1), min(cx1, kx1)
        if iy1 <= iy0 or ix1 <= ix0:
          continue
        #Quick area-ratio upper bound on IoU before mask intersection
        mn_a, mx_a = min(cand["area"], kp["area"]), max(cand["area"], kp["area"])
        if float(mn_a) / float(max(1, mx_a)) < nms_thr:
          continue
        inter = int((cand["crop_mask"][iy0 - cy0:iy1 - cy0, ix0 - cx0:ix1 - cx0] & kp["crop_mask"][iy0 - ky0:iy1 - ky0, ix0 - kx0:ix1 - kx0]).sum())
        if inter > 0:
          iou_v = float(inter) / float(cand["area"] + kp["area"] - inter)
          if iou_v >= nms_thr:
            dup = True
            break
      if not dup:
        kept.append(cand)

    #5. Watertight planar flattening: paint LARGEST-to-SMALLEST so enclaves & micro-states sit cleanly on top!
    part = np.zeros((ch, cw), dtype=np.int32)
    iou_map = np.full((ch, cw), 0.75, dtype=np.float32)
    stab_map = np.full((ch, cw), 0.80, dtype=np.float32)
    kept.sort(key=lambda d: -d["area"])
    for idx_k, kp in enumerate(kept, start=1):
      y0, x0, y1, x1 = kp["bbox"]
      cm = kp["crop_mask"] & active[y0:y1, x0:x1]
      part[y0:y1, x0:x1][cm] = idx_k
      iou_map[y0:y1, x0:x1][cm] = float(kp["iou"])
      stab_map[y0:y1, x0:x1][cm] = float(kp["stab"])

    #Fill any uncovered active background/crevices cleanly via 4-connected background label or nearest-label watershed
    uncov = active & (part == 0)
    if np.any(uncov):
      #Assign contiguous large uncovered areas (e.g. ocean/background not explicitly clicked) their own valid face IDs;
      #absorb tiny 1-3 px inter-mask gaps via nearest neighbour!
      nc_u, cc_u, st_u, _ = cv2.connectedComponentsWithStats(uncov.astype(np.uint8), connectivity=4)
      nxt_u = int(part.max()) + 1
      for ci in range(1, nc_u):
        if int(st_u[ci, cv2.CC_STAT_AREA]) >= min_area:
          part[cc_u == ci] = nxt_u
          nxt_u += 1
      still_u = active & (part == 0)
      if np.any(still_u) and np.any(part > 0):
        _, idx_nn = ndimage.distance_transform_edt(part == 0, return_indices=True)
        part[still_u] = part[idx_nn[0][still_u], idx_nn[1][still_u]]

    #Compact into contiguous 4-connected planar IDs AND absorb `< min_area` overlap-fringe confetti in O(HW)!
    out = np.zeros((ch, cw), dtype=np.int32)
    nxt = 1
    slices = ndimage.find_objects(part)
    for oid, sl in enumerate(slices, start=1):
      if sl is None:
        continue
      sm = (part[sl] == oid).astype(np.uint8)
      nc, cc, st_c, _ = cv2.connectedComponentsWithStats(sm, connectivity=4)
      for ci in range(1, nc):
        if int(st_c[ci, cv2.CC_STAT_AREA]) >= min_area:
          out[sl][cc == ci] = nxt
          nxt += 1

    #Absorb any tiny `< min_area` overlap-fringe specks cleanly into their nearest valid face (eliminates 3000+ dust specks!)
    dust = active & (out == 0)
    if np.any(dust) and np.any(out > 0):
      _, idx_d = ndimage.distance_transform_edt(out == 0, return_indices=True)
      out[dust] = out[idx_d[0][dust], idx_d[1][dust]]
    elif np.any(dust):
      out[dust] = 1

    #Re-verify strict 4-connectivity after dust absorption (fast O(HW) slice pass)
    final_out = np.zeros((ch, cw), dtype=np.int32)
    nxt_f = 1
    for oid, sl in enumerate(ndimage.find_objects(out), start=1):
      if sl is None:
        continue
      sm = (out[sl] == oid).astype(np.uint8)
      nc, cc = cv2.connectedComponents(sm, connectivity=4)
      if nc == 2:
        final_out[sl][sm > 0] = nxt_f
        nxt_f += 1
      else:
        for ci in range(1, nc):
          final_out[sl][cc == ci] = nxt_f
          nxt_f += 1

    #Return statement
    return final_out, iou_map, stab_map, len(kept)

  def run_all_three_streams(self, arg0_raw_rgb, arg1_fields, arg2_active_mask=None):
    """Generates CV-conditioned `R_edge_cv`, `R_denoised_cv`, `R_raw_cv` and segments ALL 3 with vanilla SAM 3!"""
    r_edge_cv = render_cv_edge_stream(arg1_fields, self.cfg)
    r_den_cv = render_cv_denoised_stream(arg1_fields, self.cfg)
    r_raw_cv = render_cv_raw_stream(arg0_raw_rgb, self.cfg)
    use_pcs = bool(self.sam_cfg.get("use_concept_pass", False))

    l1_edge, iou1, st1, n1 = self.segment_stream_to_partition(r_edge_cv, "edge", arg2_fields=arg1_fields, arg3_active_mask=arg2_active_mask, arg4_use_concept=False)
    l2_den, iou2, st2, n2 = self.segment_stream_to_partition(r_den_cv, "denoised", arg2_fields=arg1_fields, arg3_active_mask=arg2_active_mask, arg4_use_concept=use_pcs)
    l3_raw, iou3, st3, n3 = self.segment_stream_to_partition(r_raw_cv, "raw", arg2_fields=arg1_fields, arg3_active_mask=arg2_active_mask, arg4_use_concept=use_pcs)

    #Return statement
    return {
      "R_edge_cv": r_edge_cv,
      "R_denoised_cv": r_den_cv,
      "R_raw_cv": r_raw_cv,
      "L1_sam3_edge": l1_edge,
      "L2_sam3_denoised": l2_den,
      "L3_sam3_raw": l3_raw,
      "sam3_iou_map": np.maximum(np.maximum(iou1, iou2), iou3),
      "sam3_stab_map": np.maximum(np.maximum(st1, st2), st3),
      "raw_proposal_counts": {"edge": n1, "denoised": n2, "raw": n3},
      "partition_counts": {"L1": int(l1_edge.max()), "L2": int(l2_den.max()), "L3": int(l3_raw.max())},
    }

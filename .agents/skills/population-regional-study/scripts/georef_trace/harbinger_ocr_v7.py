"""Harbinger.Segmentation v7.0 Strictly Non-Meta Cartographic OCR (`CRAFT` + `CartoOrientNet` + `RapidOCR PP-OCRv4 SVTR` + NFKC/Wide-Track Normaliser)."""

import math
import os
import re
import sys
import unicodedata

import cv2
import numpy as np
import torch

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

ORIENT_WEIGHTS = os.path.join(SVEA_ROOT, ".agents/skills/population-regional-study/models/carto_orient_v1_1/orient_net.pt")

_RAPID_SINGLETON = None
_ORIENT_SINGLETON = None


def _get_rapid_rec():
  """Lazily initialises RapidOCR (PaddleOCR PP-OCRv4 SVTR ONNX — Apache-2.0, 100% zero-Meta)."""
  global _RAPID_SINGLETON
  if _RAPID_SINGLETON is None:
    from rapidocr_onnxruntime import RapidOCR
    _RAPID_SINGLETON = RapidOCR(use_det=False, use_cls=False, use_rec=True)
  #Return statement
  return _RAPID_SINGLETON


def _get_orient_net():
  """Lazily loads CartoOrientNet (Microsoft ResNet-18 4-way orientation classifier, 97.72% acc, zero-Meta)."""
  global _ORIENT_SINGLETON
  if _ORIENT_SINGLETON is not None:
    #Return statement
    return _ORIENT_SINGLETON
  if not os.path.isfile(ORIENT_WEIGHTS):
    #Return statement
    return None
  try:
    import timm
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ckpt = torch.load(ORIENT_WEIGHTS, map_location=dev, weights_only=False)
    mdl = timm.create_model("resnet18", pretrained=False, num_classes=4).to(dev)
    sd = ckpt.get("model_state", ckpt.get("state_dict", ckpt))
    mdl.load_state_dict(sd, strict=False)
    mdl.eval()
    _ORIENT_SINGLETON = (mdl, dev)
  except Exception:
    _ORIENT_SINGLETON = None
  #Return statement
  return _ORIENT_SINGLETON


def normalise_cartographic_text(arg0_raw):
  """NFKC-folds fullwidth SVTR outputs, collapses wide-tracked cartographic letter spacing (`K H I V A` -> `KHIVA`), and trims noise."""
  s = unicodedata.normalize("NFKC", str(arg0_raw or "")).strip()
  if not s:
    #Return statement
    return ""
  #Collapse wide-tracked single-letter runs (`R U S S I A` -> `RUSSIA`, `KHI V A` -> `KHIVA`) while preserving real multi-word phrases
  tokens = s.split()
  if len(tokens) >= 2:
    #If majority of tokens are 1-2 chars uppercase/letter fragments, collapse spaced wide tracking
    short_n = sum(1 for t in tokens if len(t) <= 2 and any(c.isalpha() for c in t))
    if short_n >= max(2, int(math.ceil(0.65 * len(tokens)))):
      s = "".join(tokens)
    else:
      #Collapse isolated single-letter trailing/interior wide-track splits (`KHI V A` -> `KHIVA`)
      merged = []
      buf = ""
      for t in tokens:
        if len(t) == 1 and t.isalpha() and t.isupper():
          buf += t
        else:
          if buf:
            if merged and len(merged[-1]) <= 4 and merged[-1].isupper():
              merged[-1] = merged[-1] + buf
            else:
              merged.append(buf)
            buf = ""
          merged.append(t)
      if buf:
        if merged and len(merged[-1]) <= 4 and merged[-1].isupper():
          merged[-1] = merged[-1] + buf
        else:
          merged.append(buf)
      s = " ".join(merged)
  s = re.sub(r"\s{2,}", " ", s).strip()
  #Return statement
  return s


def predict_crop_angle_deg(arg0_bgr):
  """Predicts canonical upright correction angle (`0`, `90`, `180`, `270`) using ResNet-18 CartoOrientNet."""
  pack = _get_orient_net()
  if pack is None:
    #Return statement
    return 0
  mdl, dev = pack
  rgb = cv2.cvtColor(cv2.resize(arg0_bgr, (128, 64), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
  x = torch.from_numpy(rgb.transpose(2, 0, 1)).unsqueeze(0).to(dev, dtype=torch.float32) / 255.0
  with torch.no_grad():
    cls_i = int(torch.argmax(mdl(x), dim=1).item())
  #Return statement
  return (0, 90, 180, 270)[cls_i]


def recognise_carto_crop(arg0_img_bgr_or_rgb, arg1_is_rgb=False, arg2_use_orient_vote=True):
  """Recognises a single rotated/wide-tracked cartographic label crop using strictly non-Meta RapidOCR PP-OCRv4 SVTR."""
  img = np.asarray(arg0_img_bgr_or_rgb, dtype=np.uint8)
  if img.ndim == 2:
    bgr = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
  elif arg1_is_rgb:
    bgr = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
  else:
    bgr = img
  if bgr.size == 0 or min(bgr.shape[:2]) < 4:
    #Return statement
    return "", 0.0

  ch, cw = bgr.shape[:2]
  if ch < 40:
    sc = 48.0 / float(max(1, ch))
    bgr = cv2.resize(bgr, (max(16, int(round(cw * sc))), 48), interpolation=cv2.INTER_CUBIC)
  bgr_p = cv2.copyMakeBorder(bgr, 6, 6, 10, 10, cv2.BORDER_REPLICATE)

  rec = _get_rapid_rec()
  cands = [bgr_p]
  if arg2_use_orient_vote:
    cands.append(cv2.rotate(bgr_p, cv2.ROTATE_180))
    if ch > int(1.35 * cw):
      cands.append(cv2.rotate(bgr_p, cv2.ROTATE_90_CLOCKWISE))
      cands.append(cv2.rotate(bgr_p, cv2.ROTATE_90_COUNTERCLOCKWISE))

  best_txt, best_sc = "", -1.0
  for im_c in cands:
    res, _ = rec(im_c)
    if res and len(res) > 0:
      raw_t = " ".join(str(r[0]) for r in res if r and len(r) >= 1)
      sc_v = float(np.mean([float(r[1]) for r in res if r and len(r) >= 2]))
      if sc_v > best_sc:
        best_sc = sc_v
        best_txt = raw_t

  norm_txt = normalise_cartographic_text(best_txt)
  #Return statement
  return norm_txt, max(0.0, float(best_sc))


def recognise_carto_batch(arg0_crops_rgb, arg1_use_orient_vote=True):
  """Batch-recognises a list of RGB word crops into `(text, confidence)` tuples (100% zero-Meta)."""
  out = []
  for crop in arg0_crops_rgb:
    out.append(recognise_carto_crop(crop, arg1_is_rgb=True, arg2_use_orient_vote=arg1_use_orient_vote))
  #Return statement
  return out

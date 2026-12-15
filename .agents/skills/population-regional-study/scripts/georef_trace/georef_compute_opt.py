"""Workstation-tuned compute governor, DCT-draft JPEG decoding, and AVX2 CV primitives (`georef_compute_opt`)."""

import ctypes
import json
import os
import re
import sys

import cv2
import numpy as np
from PIL import Image, ImageOps
from skimage.morphology import skeletonize

Image.MAX_IMAGE_PIXELS = None

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))


def _load_compute_limits(arg0_svea_root=None):
  """Loads workstation CPU/GPU constraints from `common/defines/geopng_compute.json5`."""
  #Convert from parameters
  svea_root = str(arg0_svea_root or SVEA_ROOT)

  #Declare local instance variables.
  cfg_path = os.path.join(svea_root, "common/defines/geopng_compute.json5")
  defaults = {"max_workers": 16, "priority_below_normal": True}

  #Guard clauses
  if not os.path.exists(cfg_path):
    #Return statement
    return defaults

  #Function body
  try:
    with open(cfg_path, "r", encoding="utf-8-sig") as fh:
      raw = fh.read()
    no_cmt = re.sub(r"//[^\r\n]*", "", raw)
    no_trail = re.sub(r",(\s*[}\]])", r"\1", no_cmt)
    #Quote unquoted JSON5 keys cleanly
    json_s = re.sub(r"([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:", r'\1"\2":', no_trail)
    parsed = json.loads(json_s)
    cpu = parsed.get("cpu") or {}
    defaults["max_workers"] = max(1, int(cpu.get("max_workers", 16)))
    defaults["priority_below_normal"] = bool(cpu.get("priority_below_normal", True))
  except Exception:
    pass

  #Return statement
  return defaults


def apply_workstation_compute_profile(arg0_max_workers=12):
  """Sets `BELOW_NORMAL` process priority and caps OpenCV/PyTorch worker pools per `geopng_compute.json5`."""
  #Convert from parameters
  req_workers = max(1, int(arg0_max_workers))

  #Declare local instance variables.
  limits = _load_compute_limits(SVEA_ROOT)
  host_cpus = os.cpu_count() or 8
  workers = max(1, min(req_workers, int(limits["max_workers"]), host_cpus))
  below_normal_ok = False

  #Function body
  if limits["priority_below_normal"] and sys.platform == "win32":
    try:
      kernel32 = ctypes.windll.kernel32
      kernel32.GetCurrentProcess.restype = ctypes.c_void_p
      kernel32.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
      kernel32.SetPriorityClass.restype = ctypes.c_int
      handle = kernel32.GetCurrentProcess()
      below_normal_ok = bool(kernel32.SetPriorityClass(handle, 0x00004000))
    except Exception:
      below_normal_ok = False

  cv_threads = min(12, workers)
  try:
    cv2.setNumThreads(cv_threads)
  except Exception:
    pass

  try:
    import torch
    torch.set_num_threads(cv_threads)
  except Exception:
    pass

  #Return statement
  return {
    "cv_threads": int(cv_threads),
    "max_workers": int(workers),
    "priority_below_normal": bool(below_normal_ok),
  }


def fast_edt_2d(arg0_fg_mask):
  """Computes fast C++ AVX2 L2 Euclidean distance transform on a 2D foreground boolean mask."""
  #Convert from parameters
  fg_u8 = (np.asarray(arg0_fg_mask) > 0).astype(np.uint8)

  #Guard clauses
  if fg_u8.size == 0:
    #Return statement
    return np.zeros(fg_u8.shape, dtype=np.float32)

  #Return statement
  return cv2.distanceTransform(fg_u8, cv2.DIST_L2, cv2.DIST_MASK_5)


def fast_skeletonize(arg0_mask):
  """Thinning/skeletonisation strictly on the tight foreground bbox (`0` work on empty margins)."""
  #Convert from parameters
  mask = np.asarray(arg0_mask) > 0

  #Declare local instance variables.
  ch, cw = mask.shape[:2]
  out = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(mask):
    #Return statement
    return out

  #Function body
  ys, xs = np.where(mask)
  y0 = max(0, int(ys.min()) - 1)
  y1 = min(ch, int(ys.max()) + 2)
  x0 = max(0, int(xs.min()) - 1)
  x1 = min(cw, int(xs.max()) + 2)
  sub = mask[y0:y1, x0:x1]

  if hasattr(cv2, "ximgproc") and hasattr(cv2.ximgproc, "thinning"):
    sub_sk = cv2.ximgproc.thinning((sub.astype(np.uint8) * 255), thinningType=cv2.ximgproc.THINNING_ZHANGSUEN) > 0
  else:
    sub_sk = skeletonize(sub) > 0

  out[y0:y1, x0:x1] = sub_sk

  #Return statement
  return out


def load_jpeg_fast_thumbnail(arg0_path, arg1_max_dim=360):
  """Decodes a JPEG at libjpeg DCT-draft scale before EXIF orientation for 30-50x faster optical triage."""
  #Convert from parameters
  in_path = str(arg0_path)
  max_dim = max(64, int(arg1_max_dim))

  #Function body
  with Image.open(in_path) as im:
    raw_w, raw_h = im.size
    exif = im.getexif()
    exif_orient = int(exif.get(274, 1)) if exif else 1
    try:
      im.draft("RGB", (max_dim, max_dim))
    except Exception:
      pass
    im_u = ImageOps.exif_transpose(im).convert("RGB")
    dw, dh = im_u.size
    scale = min(1.0, float(max_dim) / float(max(1, dw, dh)))
    tw = max(16, int(round(dw * scale)))
    th = max(16, int(round(dh * scale)))
    if (tw, th) != (dw, dh):
      im_u = im_u.resize((tw, th), Image.Resampling.BILINEAR)
    arr = np.array(im_u, dtype=np.uint8)

  if exif_orient in (5, 6, 7, 8):
    up_w, up_h = int(raw_h), int(raw_w)
  else:
    up_w, up_h = int(raw_w), int(raw_h)

  #Return statement
  return arr, [int(raw_w), int(raw_h)], [up_w, up_h], exif_orient


def load_jpeg_header_strip_fast(arg0_path, arg1_target_width=760, arg2_full_page=False):
  """Decodes header/footer title strips (or compact full-page TOC) via libjpeg DCT draft scaling."""
  #Convert from parameters
  full_page = bool(arg2_full_page)
  in_path = str(arg0_path)
  target_w = max(200, int(arg1_target_width))

  #Function body
  with Image.open(in_path) as im:
    try:
      im.draft("RGB", (target_w * 2, target_w * 2))
    except Exception:
      pass
    im_u = ImageOps.exif_transpose(im).convert("RGB")
    rgb = np.array(im_u, dtype=np.uint8)

  ch, cw = rgb.shape[:2]
  if full_page:
    sc = min(1.0, float(target_w) / float(max(1, ch, cw)))
    strip = cv2.resize(rgb, (max(32, int(round(cw * sc))), max(32, int(round(ch * sc)))), interpolation=cv2.INTER_AREA) if sc < 1.0 else rgb
  else:
    top_h = max(32, int(round(ch * 0.14)))
    bot_y = max(top_h, ch - max(32, int(round(ch * 0.10))))
    cat = np.vstack((rgb[:top_h, :], rgb[bot_y:, :]))
    sc = min(1.0, float(target_w) / float(max(1, cat.shape[1])))
    strip = cv2.resize(cat, (max(32, int(round(cat.shape[1] * sc))), max(32, int(round(cat.shape[0] * sc)))), interpolation=cv2.INTER_AREA) if sc < 1.0 else cat

  #Return statement
  return strip

"""Harbinger v3.5.1 hybrid CRAFT detector + CartoOrientNet 360 rectifier + CartoTrOCR v2 recogniser."""

import math
import os
import sys

import cv2
import numpy as np
from PIL import Image

try:
  import torch
  import torch.nn as nn
except Exception:
  torch = None
  nn = None

try:
  import torchvision.models as tvm
except Exception:
  tvm = None

try:
  import easyocr
except Exception:
  easyocr = None

try:
  from transformers import RobertaTokenizer, TrOCRProcessor, ViTImageProcessor, VisionEncoderDecoderModel
except Exception:
  RobertaTokenizer = None
  TrOCRProcessor = None
  ViTImageProcessor = None
  VisionEncoderDecoderModel = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_CARTO_ORIENT_DIR = os.path.abspath(os.path.join(TRACE_DIR, "../../models/carto_orient_v1_1"))
DEFAULT_CARTO_TROCR_DIR = os.path.abspath(os.path.join(TRACE_DIR, "../../models/carto_trocr_v2_1"))

_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)

_CRAFT_DETECTORS = {}
_ORIENT_MODELS = {}
_TROCR_MODELS = {}


def is_carto_trocr_available(arg0_model_dir=""):
  """Checks whether fine-tuned CartoTrOCR weights and Transformers runtime are available."""
  #Convert from parameters
  model_dir = str(arg0_model_dir or "").strip() or DEFAULT_CARTO_TROCR_DIR

  #Guard clauses
  if TrOCRProcessor is None or VisionEncoderDecoderModel is None or easyocr is None:
    #Return statement
    return False
  if not os.path.isdir(model_dir):
    #Return statement
    return False

  #Return statement
  return os.path.exists(os.path.join(model_dir, "config.json"))


def _get_craft_detector(arg0_use_cuda=True):
  """Returns cached detection-only EasyOCR CRAFT network (no CRNN weights loaded)."""
  #Convert from parameters
  use_gpu = bool(arg0_use_cuda and torch is not None and torch.cuda.is_available())
  key = "cuda" if use_gpu else "cpu"

  #Guard clauses
  if easyocr is None:
    #Return statement
    return None

  #Function body
  if key not in _CRAFT_DETECTORS:
    _CRAFT_DETECTORS[key] = easyocr.Reader(["en"], gpu=use_gpu, detector=True, recognizer=False, verbose=False)

  #Return statement
  return _CRAFT_DETECTORS[key]


def load_trocr_processor(arg0_model_dir=""):
  """Loads TrOCRProcessor with explicit `ViTImageProcessor` + `RobertaTokenizer` fallback for transformers 5.x."""
  #Convert from parameters
  model_dir = str(arg0_model_dir or "").strip() or DEFAULT_CARTO_TROCR_DIR

  #Guard clauses
  if TrOCRProcessor is None:
    #Return statement
    return None

  #Function body
  if ViTImageProcessor is not None and RobertaTokenizer is not None:
    try:
      img_proc = ViTImageProcessor.from_pretrained(model_dir)
      tok = RobertaTokenizer.from_pretrained(model_dir)
      #Return statement
      return TrOCRProcessor(image_processor=img_proc, tokenizer=tok)
    except Exception:
      pass

  #Return statement
  return TrOCRProcessor.from_pretrained(model_dir)


def _get_orient_model(arg0_orient_dir=""):
  """Loads cached `(model, device, input_size, min_short)` for 360-degree `CartoOrientNet` rectification."""
  #Convert from parameters
  orient_dir = str(arg0_orient_dir or "").strip() or DEFAULT_CARTO_ORIENT_DIR
  ckpt_path = orient_dir if orient_dir.lower().endswith(".pt") else os.path.join(orient_dir, "orient_net.pt")
  use_gpu = bool(torch is not None and torch.cuda.is_available())
  key = f"{ckpt_path}::{'cuda' if use_gpu else 'cpu'}"

  #Guard clauses
  if torch is None or nn is None or tvm is None or (not os.path.exists(ckpt_path)):
    #Return statement
    return None, "cpu", 160, 56

  #Function body
  if key not in _ORIENT_MODELS:
    device = torch.device("cuda" if use_gpu else "cpu")
    ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=True)
    in_sz = int(ckpt.get("input_size", 160))
    min_s = int(ckpt.get("min_short", 56))
    model = tvm.resnet18(weights=None)
    model.fc = nn.Linear(model.fc.in_features, 4)
    model.load_state_dict(ckpt["state_dict"], strict=True)
    if use_gpu:
      model = model.to(device=device, dtype=torch.bfloat16)
    else:
      model = model.to(device=device)
    model.eval()
    _ORIENT_MODELS[key] = (model, device, in_sz, min_s)

  #Return statement
  return _ORIENT_MODELS[key]


def _get_trocr_model(arg0_model_dir=""):
  """Loads cached `(processor, model, device)` tuple for fine-tuned or pretrained TrOCR on CUDA."""
  #Convert from parameters
  model_dir = str(arg0_model_dir or "").strip() or DEFAULT_CARTO_TROCR_DIR
  use_gpu = bool(torch is not None and torch.cuda.is_available())
  key = f"{model_dir}::{'cuda' if use_gpu else 'cpu'}"

  #Guard clauses
  if TrOCRProcessor is None or VisionEncoderDecoderModel is None or torch is None:
    #Return statement
    return None, None, "cpu"

  #Function body
  if key not in _TROCR_MODELS:
    device = torch.device("cuda" if use_gpu else "cpu")
    proc = load_trocr_processor(model_dir)
    model = VisionEncoderDecoderModel.from_pretrained(model_dir)
    cls_id = int(proc.tokenizer.cls_token_id)
    eos_id = int(proc.tokenizer.sep_token_id)
    pad_id = int(proc.tokenizer.pad_token_id)
    model.config.decoder_start_token_id = cls_id
    model.config.eos_token_id = eos_id
    model.config.pad_token_id = pad_id
    model.generation_config.decoder_start_token_id = cls_id
    model.generation_config.eos_token_id = eos_id
    model.generation_config.pad_token_id = pad_id
    model.generation_config.max_new_tokens = 32
    model.generation_config.num_beams = 1
    model.generation_config.no_repeat_ngram_size = 0
    if use_gpu:
      model = model.to(device=device, dtype=torch.bfloat16)
    else:
      model = model.to(device=device)
    model.eval()
    _TROCR_MODELS[key] = (proc, model, device)

  #Return statement
  return _TROCR_MODELS[key]


def _aabb_iomin_pts(arg0_b1, arg1_b2):
  """Computes intersection-over-minimum-area between two oriented 4-point quads."""
  a = np.asarray(arg0_b1, dtype=np.float32)
  b = np.asarray(arg1_b2, dtype=np.float32)
  ax0, ay0, ax1, ay1 = float(a[:, 0].min()), float(a[:, 1].min()), float(a[:, 0].max()), float(a[:, 1].max())
  bx0, by0, bx1, by1 = float(b[:, 0].min()), float(b[:, 1].min()), float(b[:, 0].max()), float(b[:, 1].max())
  ix0, iy0, ix1, iy1 = max(ax0, bx0), max(ay0, by0), min(ax1, bx1), min(ay1, by1)
  if ix1 <= ix0 or iy1 <= iy0:
    return 0.0
  inter = (ix1 - ix0) * (iy1 - iy0)
  min_area = max(1e-3, min((ax1 - ax0) * (ay1 - ay0), (bx1 - bx0) * (by1 - by0)))
  return inter / min_area


def _aabb_iou_pts(arg0_b1, arg1_b2):
  """Computes axis-aligned bounding-box IoU between two oriented 4-point quads."""
  a = np.asarray(arg0_b1, dtype=np.float32)
  b = np.asarray(arg1_b2, dtype=np.float32)
  ax0, ay0, ax1, ay1 = float(a[:, 0].min()), float(a[:, 1].min()), float(a[:, 0].max()), float(a[:, 1].max())
  bx0, by0, bx1, by1 = float(b[:, 0].min()), float(b[:, 1].min()), float(b[:, 0].max()), float(b[:, 1].max())
  ix0, iy0, ix1, iy1 = max(ax0, bx0), max(ay0, by0), min(ax1, bx1), min(ay1, by1)
  if ix1 <= ix0 or iy1 <= iy0:
    return 0.0
  inter = (ix1 - ix0) * (iy1 - iy0)
  union = max(1e-3, (ax1 - ax0) * (ay1 - ay0) + (bx1 - bx0) * (by1 - by0) - inter)
  return inter / union


def _boxes_from_craft_result(arg0_det_res):
  """Unpacks `detector.detect(...)` `(horizontal_list, free_list)` into `[TL, TR, BR, BL]` quads."""
  h_list, f_list = arg0_det_res
  quads = []
  if h_list and len(h_list) > 0:
    for box in h_list[0]:
      if len(box) < 4:
        continue
      x0, x1, y0, y1 = float(box[0]), float(box[1]), float(box[2]), float(box[3])
      if (x1 - x0) >= 6.0 and (y1 - y0) >= 6.0:
        quads.append([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
  if f_list and len(f_list) > 0:
    for q in f_list[0]:
      if len(q) >= 4:
        quads.append([[float(p[0]), float(p[1])] for p in q[:4]])
  return quads


def detect_text_quads_craft(arg0_rgb, arg1_text_cfg=None):
  """Runs fast multi-angle CRAFT text detection with pre-recognition NMS across configured angles."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  text_cfg = arg1_text_cfg or {}

  #Declare local instance variables.
  angles = [float(a) for a in (text_cfg.get("angles_deg") or [0, -45, 45, 90])]
  ch, cw = rgb.shape[:2]
  clahe_rescue = bool(text_cfg.get("clahe_rescue", False))
  detector = _get_craft_detector(True)
  ocr_max_dim = max(600, int(text_cfg.get("ocr_max_dim", 2600)))
  raw_dets = []
  width_ths = float(text_cfg.get("width_ths", 0.55))

  #Guard clauses
  if detector is None or ch < 16 or cw < 16:
    #Return statement
    return []

  #Function body
  craft_kw = {
    "add_margin": 0.08,
    "height_ths": 0.45,
    "link_threshold": 0.40,
    "low_text": 0.40,
    "width_ths": width_ths,
    "ycenter_ths": 0.45,
  }
  ds_orth = min(1.0, float(ocr_max_dim) / float(max(ch, cw))) if max(ch, cw) > ocr_max_dim else 1.0
  for ang in angles:
    ang_n = ((ang + 180.0) % 360.0) - 180.0
    if abs(ang_n) < 1e-3:
      in_0 = cv2.resize(rgb, (max(16, int(round(cw * ds_orth))), max(16, int(round(ch * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rgb
      for q in _boxes_from_craft_result(detector.detect(in_0, **craft_kw)):
        pts = [[int(np.clip(round(pt[0] / ds_orth), 0, cw - 1)), int(np.clip(round(pt[1] / ds_orth), 0, ch - 1))] for pt in q]
        raw_dets.append({"angle_deg": 0.0, "bbox": pts, "priority": 3})
    elif abs(ang_n - 90.0) < 1e-3:
      rot = cv2.rotate(rgb, cv2.ROTATE_90_CLOCKWISE)
      in_90 = cv2.resize(rot, (max(16, int(round(rot.shape[1] * ds_orth))), max(16, int(round(rot.shape[0] * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rot
      for q in _boxes_from_craft_result(detector.detect(in_90, **craft_kw)):
        pts = [[int(np.clip(round(pt[1] / ds_orth), 0, cw - 1)), int(np.clip(round(ch - 1 - (pt[0] / ds_orth)), 0, ch - 1))] for pt in q]
        raw_dets.append({"angle_deg": 90.0, "bbox": pts, "priority": 2})
    elif abs(ang_n + 90.0) < 1e-3:
      rot = cv2.rotate(rgb, cv2.ROTATE_90_COUNTERCLOCKWISE)
      in_m90 = cv2.resize(rot, (max(16, int(round(rot.shape[1] * ds_orth))), max(16, int(round(rot.shape[0] * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rot
      for q in _boxes_from_craft_result(detector.detect(in_m90, **craft_kw)):
        pts = [[int(np.clip(round(cw - 1 - (pt[1] / ds_orth)), 0, cw - 1)), int(np.clip(round(pt[0] / ds_orth), 0, ch - 1))] for pt in q]
        raw_dets.append({"angle_deg": -90.0, "bbox": pts, "priority": 2})
    else:
      rad = math.radians(ang_n)
      ca, sa = abs(math.cos(rad)), abs(math.sin(rad))
      nw = int(math.ceil(cw * ca + ch * sa))
      nh = int(math.ceil(cw * sa + ch * ca))
      rot_mat = cv2.getRotationMatrix2D((cw * 0.5, ch * 0.5), ang_n, 1.0)
      rot_mat[0, 2] += (nw * 0.5) - (cw * 0.5)
      rot_mat[1, 2] += (nh * 0.5) - (ch * 0.5)
      rot_rgb = cv2.warpAffine(rgb, rot_mat, (nw, nh), flags=cv2.INTER_LINEAR, borderValue=(255, 255, 255))
      ds = min(1.0, 2000.0 / float(max(nh, nw))) if max(nh, nw) > 2000 else 1.0
      det_img = cv2.resize(rot_rgb, (max(16, int(round(nw * ds))), max(16, int(round(nh * ds)))), interpolation=cv2.INTER_AREA) if ds < 1.0 else rot_rgb
      inv_mat = cv2.invertAffineTransform(rot_mat)
      for q in _boxes_from_craft_result(detector.detect(det_img, **craft_kw)):
        arr = np.asarray(q, dtype=np.float64) / ds
        ones = np.ones((arr.shape[0], 1), dtype=np.float64)
        mapped = np.hstack([arr, ones]) @ inv_mat.T
        pts = [[int(np.clip(round(p[0]), 0, cw - 1)), int(np.clip(round(p[1]), 0, ch - 1))] for p in mapped]
        raw_dets.append({"angle_deg": ang_n, "bbox": pts, "priority": 1})

  if clahe_rescue:
    lab_cl = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    lab_cl[:, :, 0] = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(lab_cl[:, :, 0])
    rgb_cl = cv2.cvtColor(lab_cl, cv2.COLOR_LAB2RGB)
    in_cl = cv2.resize(rgb_cl, (max(16, int(round(cw * ds_orth))), max(16, int(round(ch * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rgb_cl
    for q in _boxes_from_craft_result(detector.detect(in_cl, **craft_kw)):
      pts = [[int(np.clip(round(pt[0] / ds_orth), 0, cw - 1)), int(np.clip(round(pt[1] / ds_orth), 0, ch - 1))] for pt in q]
      raw_dets.append({"angle_deg": 0.0, "bbox": pts, "priority": 2})

  #Pre-recognition NMS prioritising 0 deg -> +-90 deg -> +-45 deg and clean horizontal aspect
  def _rank_key(arg_d):
    pts = np.asarray(arg_d["bbox"], dtype=np.float32)
    w_t = float(np.linalg.norm(pts[1] - pts[0]))
    h_t = float(np.linalg.norm(pts[3] - pts[0]))
    return (-int(arg_d["priority"]), -(w_t * max(1.0, min(h_t, 48.0))))

  raw_dets.sort(key=_rank_key)
  iou_cap = 0.55 if clahe_rescue else 0.65
  m_sc = min(1.0, 1200.0 / float(max(ch, cw)))
  mw = max(16, int(math.ceil(cw * m_sc)))
  mh = max(16, int(math.ceil(ch * m_sc)))
  mask_0 = np.zeros((mh, mw), dtype=np.uint8)
  kept = []
  for item in raw_dets:
    pts_f = np.asarray(item["bbox"], dtype=np.float32)
    if abs(float(item["angle_deg"])) >= 1.0:
      pts_m = np.round(pts_f * m_sc).astype(np.int32)
      rx0 = max(0, int(pts_m[:, 0].min()))
      ry0 = max(0, int(pts_m[:, 1].min()))
      rx1 = min(mw, int(pts_m[:, 0].max()) + 1)
      ry1 = min(mh, int(pts_m[:, 1].max()) + 1)
      if rx1 > rx0 and ry1 > ry0:
        roi_cand = np.zeros((ry1 - ry0, rx1 - rx0), dtype=np.uint8)
        cv2.fillConvexPoly(roi_cand, pts_m - np.array([[rx0, ry0]], dtype=np.int32), 1)
        cand_px = int(roi_cand.sum())
        if cand_px > 0:
          ov_px = int((roi_cand & (mask_0[ry0:ry1, rx0:rx1] > 0).astype(np.uint8)).sum())
          if (float(ov_px) / float(cand_px)) > 0.45:
            continue
    if any(
      (
        _aabb_iou_pts(item["bbox"], prev["bbox"]) > iou_cap or
        _aabb_iomin_pts(item["bbox"], prev["bbox"]) > 0.68
      )
      for prev in kept
    ):
      continue
    kept.append({"angle_deg": float(item["angle_deg"]), "bbox": item["bbox"]})
    if abs(float(item["angle_deg"])) < 1e-3:
      pts_m = np.round(pts_f * m_sc).astype(np.int32)
      pts_m[:, 0] = np.clip(pts_m[:, 0], 0, mw - 1)
      pts_m[:, 1] = np.clip(pts_m[:, 1], 0, mh - 1)
      cv2.fillConvexPoly(mask_0, pts_m, 1)

  #Return statement
  return kept


def extract_rectified_crop(arg0_rgb, arg1_quad, arg2_pad_ratio=0.16):
  """Perspective-warps an oriented `[TL, TR, BR, BL]` text quad into an upright padded RGB strip."""
  #Convert from parameters
  pad_ratio = max(0.0, min(0.45, float(arg2_pad_ratio)))
  pts = np.asarray(arg1_quad, dtype=np.float32)
  rgb = arg0_rgb

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]

  #Guard clauses
  if pts.shape[0] < 4:
    #Return statement
    return None

  #Function body
  w_top = float(np.linalg.norm(pts[1] - pts[0]))
  h_left = float(np.linalg.norm(pts[3] - pts[0]))
  #Cycle vertically oriented quads so the long text axis sits along horizontal x
  if h_left > (1.35 * w_top):
    pts = np.array([pts[3], pts[0], pts[1], pts[2]], dtype=np.float32)
    w_top = float(np.linalg.norm(pts[1] - pts[0]))
    h_left = float(np.linalg.norm(pts[3] - pts[0]))
  w_bot = float(np.linalg.norm(pts[2] - pts[3]))
  h_right = float(np.linalg.norm(pts[2] - pts[1]))
  w_box = max(w_top, w_bot, 4.0)
  h_box = max(h_left, h_right, 4.0)

  #Ensure `[TL, TR, BR, BL]` points read upright with generous end padding and tight vertical trim
  u_vec = (pts[1] - pts[0]) / max(1e-4, w_top)
  v_vec = (pts[3] - pts[0]) / max(1e-4, h_left)
  pad_x = max(5.0, max(pad_ratio, 0.24) * h_box)
  pad_y = max(2.0, 0.08 * h_box)

  src_q = np.array([
    pts[0] - u_vec * pad_x - v_vec * pad_y,
    pts[1] + u_vec * pad_x - v_vec * pad_y,
    pts[2] + u_vec * pad_x + v_vec * pad_y,
    pts[3] - u_vec * pad_x + v_vec * pad_y,
  ], dtype=np.float32)
  out_w = max(16, int(round(w_box + 2.0 * pad_x)))
  out_h = max(14, int(round(h_box + 2.0 * pad_y)))

  #Upscale tiny crops to >= 24 px tall and downscale oversized banners proportionally rather than right-truncating
  if out_h < 24:
    sc = 24.0 / float(out_h)
    out_w = max(18, int(round(out_w * sc)))
    out_h = 24
  if out_w > 960 or out_h > 240:
    sc_cap = min(960.0 / float(out_w), 240.0 / float(out_h))
    out_w = max(16, int(round(out_w * sc_cap)))
    out_h = max(14, int(round(out_h * sc_cap)))
  dst_q = np.array([[0.0, 0.0], [float(out_w - 1), 0.0], [float(out_w - 1), float(out_h - 1)], [0.0, float(out_h - 1)]], dtype=np.float32)

  mat = cv2.getPerspectiveTransform(src_q, dst_q)
  warp_flag = cv2.INTER_AREA if out_w < w_box else cv2.INTER_CUBIC
  #Clamp source only implicitly via replicate border so rotated quads near canvas edges never black-band
  warped = cv2.warpPerspective(rgb, mat, (out_w, out_h), flags=warp_flag, borderMode=cv2.BORDER_REPLICATE)
  if ch < 2 or cw < 2:
    return None

  #Return statement
  return warped


def _orient_tensor_rgb(arg0_rgb, arg1_size=160, arg2_min_short=56):
  """Formats crop into `arg1_size x arg1_size` tensor with a `>= arg2_min_short` floor matching `CartoOrientNet`."""
  arr = np.asarray(arg0_rgb, dtype=np.uint8)
  ch, cw = arr.shape[:2]
  sz = max(64, int(arg1_size))
  min_s = max(16, int(arg2_min_short))
  if ch < 4 or cw < 4:
    med = np.median(arr.reshape(-1, 3), axis=0)
  else:
    rim = np.concatenate([
      arr[0:2, :, :].reshape(-1, 3),
      arr[-2:, :, :].reshape(-1, 3),
      arr[:, 0:2, :].reshape(-1, 3),
      arr[:, -2:, :].reshape(-1, 3),
    ], axis=0)
    med = np.median(rim, axis=0)
  fill_c = (int(med[0]), int(med[1]), int(med[2]))
  sc = float(sz) / float(max(1, ch, cw))
  nw = max(min(sz, min_s), min(sz, int(round(cw * sc))))
  nh = max(min(sz, min_s), min(sz, int(round(ch * sc))))
  interp = cv2.INTER_AREA if (nw < cw and nh < ch) else cv2.INTER_LINEAR
  resized = cv2.resize(arr, (nw, nh), interpolation=interp)
  canvas = np.empty((sz, sz, 3), dtype=np.uint8)
  canvas[:, :] = fill_c
  y0 = (sz - nh) // 2
  x0 = (sz - nw) // 2
  canvas[y0:y0 + nh, x0:x0 + nw] = resized
  ten_np = ((canvas.astype(np.float32) / 255.0) - _IMAGENET_MEAN) / _IMAGENET_STD
  return torch.from_numpy(np.ascontiguousarray(ten_np.transpose(2, 0, 1)))


def _undo_cw_quarter_turn(arg0_rgb, arg1_pred_q):
  """Rotates `arg0_rgb` back to upright `0 deg` given predicted CW quadrant `arg1_pred_q in {0,1,2,3}`."""
  q_i = int(arg1_pred_q) % 4
  if q_i == 1:
    return np.ascontiguousarray(cv2.rotate(arg0_rgb, cv2.ROTATE_90_COUNTERCLOCKWISE))
  if q_i == 2:
    return np.ascontiguousarray(cv2.rotate(arg0_rgb, cv2.ROTATE_180))
  if q_i == 3:
    return np.ascontiguousarray(cv2.rotate(arg0_rgb, cv2.ROTATE_90_CLOCKWISE))
  return arg0_rgb


@torch.inference_mode()
def rectify_crops_orientation_360(arg0_crops_rgb, arg1_orient_dir=""):
  """Classifies `[0, 90, 180, 270]` CW rotation and returns `(upright_crops, pred_qs, orient_confs)`."""
  #Convert from parameters
  crops = list(arg0_crops_rgb or [])
  orient_dir = str(arg1_orient_dir or "")

  #Guard clauses
  if not crops:
    #Return statement
    return [], [], []

  #Function body
  model, device, in_sz, min_s = _get_orient_model(orient_dir)
  if model is None:
    #Return statement
    return list(crops), [0 for _ in crops], [1.0 for _ in crops]

  use_cuda = str(device).startswith("cuda")
  upright = []
  pred_qs = []
  confs = []
  for st_i in range(0, len(crops), 128):
    chunk = crops[st_i:st_i + 128]
    xb = torch.stack([_orient_tensor_rgb(c, in_sz, min_s) for c in chunk], dim=0).to(device, non_blocking=True)
    if use_cuda:
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        logits = model(xb)
    else:
      logits = model(xb)
    probs = torch.softmax(logits.float(), dim=-1)
    top_p, top_i = torch.max(probs, dim=-1)
    for c_rgb, q_t, p_t in zip(chunk, top_i.cpu().tolist(), top_p.cpu().tolist()):
      q_int = int(q_t) % 4
      upright.append(_undo_cw_quarter_turn(c_rgb, q_int))
      pred_qs.append(q_int)
      confs.append(round(float(p_t), 4))

  #Return statement
  return upright, pred_qs, confs


def _try_split_multiline_crop(arg0_upright_rgb):
  """Splits tall stacked multi-line text blocks along clear ink-projection valleys into ordered horizontal lines."""
  #Convert from parameters
  rgb = np.asarray(arg0_upright_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]

  #Guard clauses
  if ch < 34 or cw < 24 or (float(ch) / float(max(1, cw))) < 0.34:
    #Return statement
    return []

  #Function body
  gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
  rim = np.concatenate([gray[0:2, :].ravel(), gray[-2:, :].ravel(), gray[:, 0:2].ravel(), gray[:, -2:].ravel()])
  bg = float(np.median(rim)) if rim.size else float(np.median(gray))
  row_e = np.abs(gray - bg).mean(axis=1)
  row_e = cv2.GaussianBlur(row_e.reshape(-1, 1), (1, 3), 0).ravel()
  peak_all = float(row_e.max())
  if peak_all < 6.0:
    #Return statement
    return []

  y_lo = max(8, int(round(0.22 * ch)))
  y_hi = min(ch - 8, int(round(0.78 * ch)))
  if y_hi <= y_lo:
    #Return statement
    return []

  #Find up to 2 well-separated minima with strong ink peaks above and below
  splits = []
  cand_ys = list(range(y_lo, y_hi + 1))
  cand_ys.sort(key=lambda y: float(row_e[y]))
  for y_c in cand_ys:
    if any(abs(y_c - prev) < 12 for prev in splits):
      continue
    p_above = float(row_e[:y_c].max()) if y_c > 0 else 0.0
    p_below = float(row_e[y_c + 1:].max()) if y_c + 1 < ch else 0.0
    min_pk = min(p_above, p_below)
    if min_pk >= 0.45 * peak_all and float(row_e[y_c]) <= 0.30 * min_pk:
      splits.append(int(y_c))
      if len(splits) >= 2:
        break

  if not splits:
    #Return statement
    return []

  splits.sort()
  bounds = [0] + splits + [ch]
  parts = []
  for i in range(len(bounds) - 1):
    y0 = max(0, bounds[i] - 2)
    y1 = min(ch, bounds[i + 1] + 2)
    if (y1 - y0) >= 12:
      parts.append(np.ascontiguousarray(rgb[y0:y1, :, :]))

  #Return statement
  return parts if len(parts) >= 2 else []


@torch.inference_mode()
def recognise_crops_trocr(arg0_crops_rgb, arg1_options=None):
  """Zero-Meta v7.0 redirect: delegates directly to RapidOCR PP-OCRv4 SVTR (`harbinger_ocr_v7`), retiring RoBERTa/DeiT TrOCR."""
  import harbinger_ocr_v7 as hocr7
  crops = list(arg0_crops_rgb or [])
  if not crops:
    #Return statement
    return []
  #Return statement
  return hocr7.recognise_carto_batch(crops, arg1_use_orient_vote=True)


def _legacy_disabled_recognise_crops_trocr(arg0_crops_rgb, arg1_options=None):
  """Runs aspect-bucketed CUDA bfloat16 TrOCR decoding and returns `(text, prob)` pairs."""
  #Convert from parameters
  crops = list(arg0_crops_rgb or [])
  options = dict(arg1_options or {})

  #Guard clauses
  if not crops:
    #Return statement
    return []

  #Initialise options
  batch_size = max(1, int(options.get("batch_size", 64)))
  max_new_tokens = max(8, int(options.get("max_new_tokens", 32)))
  model_dir = str(options.get("model_dir") or "").strip() or DEFAULT_CARTO_TROCR_DIR

  #Function body
  proc, model, device = _get_trocr_model(model_dir)
  if proc is None or model is None:
    #Return statement
    return [("", 0.0) for _ in crops]

  eos_id = int(proc.tokenizer.sep_token_id)
  pad_id = int(proc.tokenizer.pad_token_id)
  use_cuda = str(device).startswith("cuda")

  #Sort by width/height aspect ratio so short single words use tight `max_new_tokens`
  aspects = [float(c.shape[1]) / float(max(1, c.shape[0])) for c in crops]
  order = sorted(range(len(crops)), key=lambda idx: aspects[idx])
  out_results = [("", 0.0) for _ in crops]

  for st_i in range(0, len(order), batch_size):
    b_idxs = order[st_i:st_i + batch_size]
    max_asp = max(aspects[idx] for idx in b_idxs)
    batch_max_tok = min(max_new_tokens, max(12, int(round(max_asp * 4.5)) + 6))
    pil_chunk = [Image.fromarray(np.asarray(crops[idx], dtype=np.uint8), mode="RGB") for idx in b_idxs]
    pv = proc(images=pil_chunk, return_tensors="pt").pixel_values.to(device, non_blocking=True)
    if use_cuda:
      pv = pv.to(dtype=torch.bfloat16)
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        out = model.generate(
          pv,
          decoder_start_token_id=int(proc.tokenizer.cls_token_id),
          eos_token_id=eos_id,
          max_new_tokens=batch_max_tok,
          no_repeat_ngram_size=0,
          num_beams=1,
          output_scores=True,
          pad_token_id=pad_id,
          return_dict_in_generate=True,
          use_cache=True,
        )
    else:
      out = model.generate(
        pv,
        decoder_start_token_id=int(proc.tokenizer.cls_token_id),
        eos_token_id=eos_id,
        max_new_tokens=batch_max_tok,
        no_repeat_ngram_size=0,
        num_beams=1,
        output_scores=True,
        pad_token_id=pad_id,
        return_dict_in_generate=True,
        use_cache=True,
      )

    seqs = out.sequences
    scores = out.scores or []
    texts = proc.batch_decode(seqs, skip_special_tokens=True)

    #Compute geometric-mean token probability from decoder step logits
    n_steps = len(scores)
    step_logp = []
    for t_i in range(n_steps):
      lp = torch.log_softmax(scores[t_i].float(), dim=-1)
      tok_col = seqs[:, t_i + 1]
      step_logp.append(lp.gather(1, tok_col.unsqueeze(1)).squeeze(1))

    for bi, txt in enumerate(texts):
      log_sum = 0.0
      tok_n = 0
      for t_i in range(n_steps):
        tid = int(seqs[bi, t_i + 1].item())
        if tid in (pad_id, eos_id):
          break
        log_sum += float(step_logp[t_i][bi].item())
        tok_n += 1
      prob = math.exp(log_sum / float(max(1, tok_n))) if tok_n > 0 else 0.0
      out_results[b_idxs[bi]] = (str(txt or "").strip(), round(float(max(0.0, min(1.0, prob))), 4))

  #Return statement
  return out_results


def _is_valid_text(arg0_txt):
  """Returns True when text is non-empty, not `<NOISE>`, and contains at least one alphanumeric rune."""
  s = str(arg0_txt or "").strip()
  return bool(s and s != "<NOISE>" and ("<NOISE>" not in s) and sum(c.isalnum() for c in s) > 0)


def run_hybrid_ocr(arg0_rgb, arg1_text_cfg=None):
  """Detects multi-angle CRAFT quads, rectifies 360-deg orientation, splits stacked labels, and decodes via CartoTrOCR."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  text_cfg = arg1_text_cfg or {}

  #Declare local instance variables.
  batch_size = max(1, int(text_cfg.get("trocr_batch_size", 64)))
  min_p0 = float(text_cfg.get("min_prob_0", 0.05))
  min_prot = float(text_cfg.get("min_prob_rot", 0.14))
  model_dir = str(text_cfg.get("ocr_model_dir") or "").strip() or DEFAULT_CARTO_TROCR_DIR
  orient_dir = str(text_cfg.get("orient_model_dir") or "").strip() or DEFAULT_CARTO_ORIENT_DIR

  #Function body
  det_quads = detect_text_quads_craft(rgb, text_cfg)
  if not det_quads:
    #Return statement
    return []

  raw_crops = []
  valid_quads = []
  for item in det_quads:
    crop = extract_rectified_crop(rgb, item["bbox"], arg2_pad_ratio=0.16)
    if crop is not None and crop.shape[0] >= 12 and crop.shape[1] >= 12:
      raw_crops.append(crop)
      valid_quads.append(item)

  if not raw_crops:
    #Return statement
    return []

  upright_crops, pred_qs, orient_confs = rectify_crops_orientation_360(raw_crops, orient_dir)
  preds = recognise_crops_trocr(upright_crops, {"batch_size": batch_size, "model_dir": model_dir})

  #Confidence-gated fallback batch for uncertain 180/90/270 flips, q_pred==2 verification, and stacked lines
  parts_map = {}
  retry_crops = []
  verify_180_flags = []
  for idx, (crop_u, q_pred, o_conf, (txt, prob)) in enumerate(zip(upright_crops, pred_qs, orient_confs, preds)):
    ch_u, cw_u = crop_u.shape[:2]
    asp_u = float(cw_u) / float(max(1, ch_u))
    uncertain = (q_pred == 2 and (o_conf < 0.99 or prob < 0.94)) or (o_conf < 0.88) or (not _is_valid_text(txt)) or (prob < 0.35)
    verify_180_flags.append(bool(uncertain))
    if uncertain:
      retry_crops.append(np.ascontiguousarray(cv2.rotate(crop_u, cv2.ROTATE_180)))
      if 0.55 <= asp_u <= 1.85 and o_conf < 0.85:
        retry_crops.append(np.ascontiguousarray(cv2.rotate(crop_u, cv2.ROTATE_90_CLOCKWISE)))
        retry_crops.append(np.ascontiguousarray(cv2.rotate(crop_u, cv2.ROTATE_90_COUNTERCLOCKWISE)))

    parts = _try_split_multiline_crop(crop_u)
    if len(parts) >= 2:
      parts_map[idx] = parts
      retry_crops.extend(parts)

  best_cands = []
  for idx, (txt, prob) in enumerate(preds):
    best_cands.append({"prob": float(prob), "q_eff": int(pred_qs[idx]), "text": txt})

  if retry_crops:
    retry_preds = recognise_crops_trocr(retry_crops, {"batch_size": batch_size, "model_dir": model_dir})
    m_pos = 0
    for idx, (crop_u, q_pred, o_conf, (txt, prob)) in enumerate(zip(upright_crops, pred_qs, orient_confs, preds)):
      ch_u, cw_u = crop_u.shape[:2]
      asp_u = float(cw_u) / float(max(1, ch_u))
      if verify_180_flags[idx]:
        r_txt, r_prob = retry_preds[m_pos]
        m_pos += 1
        cur = best_cands[idx]
        if q_pred == 2:
          #Comparing q=2 against unflipped q=0: revert to q=0 unless q=2 wins cleanly (resists all-caps 180 false flips)
          accept_q0 = _is_valid_text(r_txt) and ((not _is_valid_text(cur["text"])) or (float(r_prob) >= float(cur["prob"]) - 0.04))
          if accept_q0:
            best_cands[idx] = {"prob": float(r_prob), "q_eff": 0, "text": r_txt}
        else:
          min_gain = 0.03 if o_conf < 0.72 else 0.14
          if _is_valid_text(r_txt) and ((not _is_valid_text(cur["text"])) or (float(cur["prob"]) < 0.35 and float(r_prob) > float(cur["prob"]) + 0.05) or (len(r_txt.strip()) >= 3 and float(r_prob) > float(cur["prob"]) + min_gain)):
            best_cands[idx] = {"prob": float(r_prob), "q_eff": (q_pred + 2) % 4, "text": r_txt}
        if 0.55 <= asp_u <= 1.85 and o_conf < 0.85:
          for q_step in (3, 1):
            r_txt2, r_prob2 = retry_preds[m_pos]
            m_pos += 1
            cur = best_cands[idx]
            if _is_valid_text(r_txt2) and ((not _is_valid_text(cur["text"])) or (len(r_txt2.strip()) >= 3 and float(r_prob2) > float(cur["prob"]) + 0.16)):
              best_cands[idx] = {"prob": float(r_prob2), "q_eff": (q_pred + q_step) % 4, "text": r_txt2}
      parts = parts_map.get(idx)
      if parts:
        sub_res = retry_preds[m_pos:m_pos + len(parts)]
        m_pos += len(parts)
        kept_parts = [(t_p, p_p) for (t_p, p_p) in sub_res if _is_valid_text(t_p) and float(p_p) >= 0.45]
        if len(kept_parts) >= 2:
          joined_txt = " ".join(t_p for (t_p, _) in kept_parts)
          mean_p = sum(float(p_p) for (_, p_p) in kept_parts) / float(len(kept_parts))
          cur = best_cands[idx]
          cur_words = len(str(cur["text"] or "").split())
          if (not _is_valid_text(cur["text"])) or (len(kept_parts) > cur_words and mean_p >= 0.65) or (mean_p > float(cur["prob"]) + 0.04):
            best_cands[idx] = {"prob": round(mean_p, 4), "q_eff": int(q_pred), "text": joined_txt}

  out_boxes = []
  for item, cand in zip(valid_quads, best_cands):
    txt = cand["text"]
    prob = float(cand["prob"])
    if not _is_valid_text(txt):
      continue
    ang_base = float(item["angle_deg"])
    ang_eff = ((ang_base + float(cand["q_eff"]) * 90.0 + 180.0) % 360.0) - 180.0
    p_thr = min_p0 if abs(ang_eff) < 1e-3 else min_prot
    if prob < p_thr:
      continue
    out_boxes.append({"angle_deg": float(ang_eff), "bbox": item["bbox"], "prob": prob, "text": txt})

  #Return statement
  return out_boxes

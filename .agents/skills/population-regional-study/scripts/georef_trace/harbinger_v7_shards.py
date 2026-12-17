"""Harbinger.Segmentation v7.0 Offline Multi-Projection + SVG + Hisatlas Exact-GT LMDB Shard Builder & CUDA-Stream Prefetcher."""

import glob
import io
import json
import math
import os
import struct
import sys
import threading
import time
import zlib

import cv2
import lmdb
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import pymupdf
from pyproj import Transformer
from scipy import ndimage
import torch

Image.MAX_IMAGE_PIXELS = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_svg_dataset as hsvg  # noqa: E402

DEFAULT_LMDB_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards.lmdb")
CLIOPATRIA_PATH = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "polities_Cliopatria", "cliopatria.geojson", "cliopatria_polities_only.geojson")
HISATLAS_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "admin_Atlas", "preserves", "Hisatlas")
PRESERVES_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "admin_Atlas", "preserves")

#Strict zero-leakage tokens banned from Hisatlas / SVG training shards
_BANNED_SOURCE_TOKENS = (
  "egypt",
  "khedivate",
  "1913_middleeast",
  "1920_middleeast",
  "1913middleeast",
  "1920middleeast",
)

#6 authentic historical cartographic projections (PyProj PROJ4 definitions)
_PROJECTIONS = (
  ("mercator", "+proj=merc +datum=WGS84 +no_defs"),
  ("lcc", "+proj=lcc +lat_1={lat1} +lat_2={lat2} +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +no_defs"),
  ("aea", "+proj=aea +lat_1={lat1} +lat_2={lat2} +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +no_defs"),
  ("moll", "+proj=moll +lon_0={lon0} +datum=WGS84 +no_defs"),
  ("bonne", "+proj=bonne +lat_1={lat0_nz} +lon_0={lon0} +datum=WGS84 +no_defs"),
  ("sinu", "+proj=sinu +lon_0={lon0} +datum=WGS84 +no_defs"),
)

#Multilingual historical toponym pool (German, French, Arabic transliteration, Polish, Russian-Latin, English)
_TOPONYMS = (
  "BRANDENBURG", "SCHLESIEN", "BOHMEN", "BAYERN", "SACHSEN", "NORMANDIE", "BRETAGNE", "POITOU",
  "LANGUEDOC", "BOURGOGNE", "CHAMPAGNE", "PROVENCE", "GUYENNE", "AUVERGNE", "ORLEANAIS", "ANJOU",
  "al-Qalyubiya", "al-Garbiya", "as-Sarqiya", "ad-Daqahliya", "al-Bahnasawiya", "al-Fayyumiya",
  "SOKOTO", "BORNU", "KANO", "ASANTE", "DAHOMEY", "FUTA JALON", "MASINA", "MOSSI", "TUKOLOR",
  "KORDOFAN", "DONGOLA", "SENNAR", "HARRAR", "DARFUR", "EQUATORIA", "BERBER", "SAWAKIN",
  "Anatolia", "Karaman", "Erzrum", "Dulkadir", "Rumelia", "Morea", "Thessaly", "Bessarabia",
  "Wielkopolska", "Mazowsze", "Podolia", "Volhynia", "Galicia", "Transylvania", "Wallachia",
  "Kgr. Polen", "Hzm. Preussen", "Kfsm. Trier", "Fsm. Anhalt", "Markgrafschaft", "Bistum Munster",
  "Gouvernement", "Mudiriyah", "Vilayet", "Sanjak", "Eyalet", "Oblast", "Guberniya", "Monthon",
)

#Diverse authentic historical atlas fill palettes (RGB)
_PASTEL_PALETTES = (
  #Westermann / GHW muted historical washes
  ((232, 206, 174), (218, 198, 198), (202, 220, 192), (228, 222, 182), (196, 212, 222), (224, 194, 176), (214, 206, 224), (236, 216, 196)),
  #Khedivate / Ochre-tan uniform & subtle tints
  ((214, 172, 124), (212, 170, 122), (216, 174, 128), (210, 168, 120), (206, 194, 148), (198, 182, 142), (218, 178, 132), (204, 166, 126)),
  #TAVO / Archaeological alluvial pastels
  ((228, 214, 184), (204, 228, 198), (226, 200, 216), (236, 226, 178), (208, 216, 232), (222, 206, 196), (214, 226, 208), (234, 210, 190)),
  #HAA / Africa rich earth & savanna tones
  ((224, 192, 146), (196, 204, 152), (218, 166, 154), (202, 184, 208), (178, 202, 196), (232, 208, 158), (212, 176, 142), (188, 198, 174)),
  #Wikimedia / SVG crisp vivid pastels
  ((242, 210, 148), (184, 224, 172), (236, 178, 186), (178, 208, 236), (222, 196, 234), (244, 232, 164), (174, 222, 214), (238, 198, 166)),
)

_FONT_CACHE = {}


def _get_font(arg0_size, arg1_bold=False, arg2_italic=False):
  """Caches TrueType Windows fonts for fast multi-style cartographic text stamping."""
  key = (int(arg0_size), bool(arg1_bold), bool(arg2_italic))
  if key in _FONT_CACHE:
    #Return statement
    return _FONT_CACHE[key]
  sz = max(9, int(arg0_size))
  if arg1_bold and arg2_italic:
    cands = ("C:/Windows/Fonts/timesbi.ttf", "C:/Windows/Fonts/georgiaz.ttf", "C:/Windows/Fonts/arialbi.ttf")
  elif arg2_italic:
    cands = ("C:/Windows/Fonts/timesi.ttf", "C:/Windows/Fonts/georgiai.ttf", "C:/Windows/Fonts/ariali.ttf")
  elif arg1_bold:
    cands = ("C:/Windows/Fonts/timesbd.ttf", "C:/Windows/Fonts/georgiab.ttf", "C:/Windows/Fonts/arialbd.ttf")
  else:
    cands = ("C:/Windows/Fonts/times.ttf", "C:/Windows/Fonts/georgia.ttf", "C:/Windows/Fonts/arial.ttf")
  fnt = None
  for fp in cands:
    if os.path.isfile(fp):
      try:
        fnt = ImageFont.truetype(fp, sz)
        break
      except Exception:
        pass
  if fnt is None:
    fnt = ImageFont.load_default()
  _FONT_CACHE[key] = fnt
  #Return statement
  return fnt


def _fbm_2d(arg0_h, arg1_w, arg2_rng, arg3_sigmas=(36.0, 14.0, 5.0)):
  """Generates smooth zero-mean multi-octave spatial field in [-1, 1] for hillshading & illumination."""
  acc = np.zeros((int(arg0_h), int(arg1_w)), dtype=np.float32)
  w_sum = 0.0
  for idx_s, sig in enumerate(arg3_sigmas):
    wt = 0.55 ** idx_s
    #Generate coarse noise and upsample for 8x faster multi-octave terrain synthesis
    sh = max(8, int(round(arg0_h / max(1.0, sig * 0.45))))
    sw = max(8, int(round(arg1_w / max(1.0, sig * 0.45))))
    coarse = arg2_rng.standard_normal((sh, sw)).astype(np.float32)
    up = cv2.resize(coarse, (int(arg1_w), int(arg0_h)), interpolation=cv2.INTER_CUBIC)
    acc += wt * up
    w_sum += wt
  acc /= max(1e-6, w_sum)
  st = float(np.std(acc))
  #Return statement
  return np.clip(acc / (2.4 * max(1e-5, st)), -1.0, 1.0)


def compute_intent_gt_targets(arg0_face_id, arg1_afm_radius=10.0):
  """Computes exact enclosing edge, interior seam, land mask & HiSup Attraction Field Map (`int8`) from atomic `face_id`."""
  fid = np.asarray(arg0_face_id, dtype=np.int32)
  ch, cw = fid.shape[:2]
  fg = fid > 0

  h_diff = fid[:, :-1] != fid[:, 1:]
  v_diff = fid[:-1, :] != fid[1:, :]
  h_fg = fg[:, :-1] | fg[:, 1:]
  v_fg = fg[:-1, :] | fg[1:, :]
  h_int = fg[:, :-1] & fg[:, 1:] & h_diff
  v_int = fg[:-1, :] & fg[1:, :] & v_diff

  gt_edge = np.zeros((ch, cw), dtype=bool)
  gt_edge[:, :-1] |= (h_diff & h_fg)
  gt_edge[:, 1:] |= (h_diff & h_fg)
  gt_edge[:-1, :] |= (v_diff & v_fg)
  gt_edge[1:, :] |= (v_diff & v_fg)

  gt_int = np.zeros((ch, cw), dtype=bool)
  gt_int[:, :-1] |= h_int
  gt_int[:, 1:] |= h_int
  gt_int[:-1, :] |= v_int
  gt_int[1:, :] |= v_int

  #Exact HiSup Attraction Field Map: 2D offset vector pointing to nearest intended boundary within `arg1_afm_radius` px
  if np.any(gt_edge):
    yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
    dist_e, idx_e = ndimage.distance_transform_edt(~gt_edge, return_indices=True)
    rad = float(arg1_afm_radius)
    afm_m = (dist_e <= rad).astype(np.float32)
    dy = np.clip((idx_e[0].astype(np.float32) - yy) / rad, -1.0, 1.0) * afm_m
    dx = np.clip((idx_e[1].astype(np.float32) - xx) / rad, -1.0, 1.0) * afm_m
    gt_afm = np.stack([np.round(dy * 127.0), np.round(dx * 127.0)], axis=0).astype(np.int8)
  else:
    gt_afm = np.zeros((2, ch, cw), dtype=np.int8)

  #Return statement
  return (
    (gt_edge.astype(np.uint8) * 255),
    (gt_int.astype(np.uint8) * 255),
    (fg.astype(np.uint8) * 255),
    gt_afm,
  )


def _draw_rotated_text_and_mask(arg0_rgb, arg1_z3, arg2_text, arg3_xy, arg4_deg, arg5_font, arg6_col, arg7_spacing=0, arg8_halo=False):
  """Stamps anti-aliased rotated/wide-tracked cartographic label onto `arg0_rgb` and accumulates exact glyph mask in `arg1_z3`."""
  ch, cw = arg0_rgb.shape[:2]
  cx, cy = int(round(arg3_xy[0])), int(round(arg3_xy[1]))
  tmp = Image.new("RGBA", (420, 140), (0, 0, 0, 0))
  drw = ImageDraw.Draw(tmp)
  txt = (" " * int(arg7_spacing)).join(list(str(arg2_text))) if int(arg7_spacing) > 0 else str(arg2_text)
  if arg8_halo:
    for ox, oy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
      drw.text((210 + ox, 70 + oy), txt, font=arg5_font, fill=(240, 232, 214, 225), anchor="mm")
  drw.text((210, 70), txt, font=arg5_font, fill=tuple(int(c) for c in arg6_col) + (255,), anchor="mm")
  rot = tmp.rotate(float(arg4_deg), resample=Image.BICUBIC, expand=False)
  arr = np.asarray(rot, dtype=np.float32)
  a = arr[:, :, 3:4] / 255.0
  x0, y0 = cx - 210, cy - 70
  sx0, sy0 = max(0, -x0), max(0, -y0)
  dx0, dy0 = max(0, x0), max(0, y0)
  wc = min(420 - sx0, cw - dx0)
  hc = min(140 - sy0, ch - dy0)
  if wc <= 0 or hc <= 0:
    return
  patch = arg0_rgb[dy0:dy0 + hc, dx0:dx0 + wc].astype(np.float32)
  a_s = a[sy0:sy0 + hc, sx0:sx0 + wc]
  fg_s = arr[sy0:sy0 + hc, sx0:sx0 + wc, :3]
  arg0_rgb[dy0:dy0 + hc, dx0:dx0 + wc] = np.clip(patch * (1.0 - a_s) + fg_s * a_s, 0, 255).astype(np.uint8)
  arg1_z3[dy0:dy0 + hc, dx0:dx0 + wc] |= (a_s[:, :, 0] > 0.22)


def _harvest_real_preserves_spectra(arg0_max_plates=14):
  """Harvests real paper/halftone FFT amplitude spectra & texture patches from preserves/ for authentic FDA domain adaptation."""
  spectra = []
  textures = []
  cands = []
  for ext in ("*.jpg", "*.jpeg", "*.png", "*.tif", "*.tiff"):
    cands.extend(glob.glob(os.path.join(PRESERVES_DIR, "**", ext), recursive=True))
  rng = np.random.default_rng(1509)
  rng.shuffle(cands)
  for fp in cands:
    if len(spectra) >= int(arg0_max_plates):
      break
    low = fp.lower()
    if any(t in low for t in ("egypt", "khedivate", "p123", "france", "1618", "b_viii_13", "west_africa")):
      continue
    try:
      with Image.open(fp) as im:
        w0, h0 = im.size
        if min(w0, h0) < 600:
          continue
        #Take clean central 512x512 crop at native scan scale
        cx = max(0, (w0 - 512) // 2)
        cy = max(0, (h0 - 512) // 2)
        crop = np.asarray(im.crop((cx, cy, cx + 512, cy + 512)).convert("RGB"), dtype=np.float32)
      amp = np.abs(np.fft.rfft2(crop, axes=(0, 1))).astype(np.float32)
      spectra.append(amp)
      #High-pass relief/paper texture residual
      blur = cv2.GaussianBlur(crop, (0, 0), 9.0)
      textures.append(np.clip(crop - blur, -42.0, 42.0).astype(np.float32))
    except Exception:
      continue
  #Return statement
  return spectra, textures


def _apply_fda_amplitude_mix(arg0_rgb, arg1_ref_amp, arg2_beta=0.05, arg3_alpha=0.35):
  """Fourier Domain Adaptation (FDA): transfers low/mid-frequency paper & halftone colour cast without moving edges."""
  src_f = arg0_rgb.astype(np.float32)
  spec = np.fft.rfft2(src_f, axes=(0, 1))
  amp = np.abs(spec)
  pha = np.angle(spec)
  ch, cw_h = amp.shape[:2]
  bh = max(2, int(round(ch * float(arg2_beta))))
  bw = max(2, int(round(cw_h * float(arg2_beta))))
  mix = amp.copy()
  mix[:bh, :bw] = (1.0 - arg3_alpha) * amp[:bh, :bw] + arg3_alpha * arg1_ref_amp[:bh, :bw]
  mix[-bh:, :bw] = (1.0 - arg3_alpha) * amp[-bh:, :bw] + arg3_alpha * arg1_ref_amp[-bh:, :bw]
  rec = np.fft.irfft2(mix * np.exp(1j * pha), s=src_f.shape[:2], axes=(0, 1))
  #Return statement
  return np.clip(rec, 0, 255).astype(np.uint8)


def stylise_vector_tile(arg0_face_id, arg1_typology, arg2_rng, arg3_real_spectra=None, arg4_real_tex=None, arg5_base_clean_rgb=None):
  """Renders a 512x512 exact-GT vector `face_id` under typology `T0..T5` with heavy historical cartographic occlusions."""
  fid = np.asarray(arg0_face_id, dtype=np.int32)
  typ = int(arg1_typology)
  rng = arg2_rng
  ch, cw = fid.shape[:2]
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)

  gt_edge_u8, gt_int_u8, gt_land_u8, gt_afm = compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_edge = gt_edge_u8 > 0
  gt_int = gt_int_u8 > 0
  gt_land = gt_land_u8 > 0
  gt_coast = gt_edge & (~gt_int)
  f_ids = [int(v) for v in np.unique(fid) if v > 0]

  #1. Build clean Z-1 amodal albedo (`clean_rgb`)
  if arg5_base_clean_rgb is not None:
    clean_rgb = np.asarray(arg5_base_clean_rgb, dtype=np.uint8).copy()
  else:
    pal = _PASTEL_PALETTES[1] if (typ == 0 and rng.random() < 0.45) else _PASTEL_PALETTES[int(rng.integers(0, len(_PASTEL_PALETTES)))]
    ocean_cands = ((156, 188, 218), (168, 198, 220), (194, 214, 224), (218, 226, 228), (146, 180, 212))
    ocean_col = ocean_cands[int(rng.integers(0, len(ocean_cands)))]
    clean_rgb = np.full((ch, cw, 3), ocean_col, dtype=np.uint8)
    same_ochre = (typ == 0 and rng.random() < 0.40) or (typ == 2 and rng.random() < 0.55)
    base_ochre = pal[int(rng.integers(0, len(pal)))]
    for fi in f_ids:
      if same_ochre:
        jit = rng.integers(-4, 5, size=3)
        c = tuple(int(np.clip(base_ochre[k] + jit[k], 110, 245)) for k in range(3))
      else:
        bc = pal[(fi + int(rng.integers(0, 3))) % len(pal)]
        jit = rng.integers(-10, 11, size=3)
        c = tuple(int(np.clip(bc[k] + jit[k], 105, 246)) for k in range(3))
      clean_rgb[fid == fi] = c

  obs_rgb = clean_rgb.copy()
  z3_mask = np.zeros((ch, cw), dtype=bool)
  pt_hm = np.zeros((ch, cw), dtype=np.float32)

  #2. Apply typology-specific Z-1 washes, misregistration, hatching & Z-2 border styles
  #Optional border-hugging tint wash (classic Westermann / GHW style where interiors stay pale cream!)
  if typ == 1 and rng.random() < 0.55 and arg5_base_clean_rgb is None:
    parch = np.array([232, 224, 206], dtype=np.float32)
    dist_b = ndimage.distance_transform_edt(~gt_edge)
    rib_w = float(rng.uniform(7.0, 16.0))
    rib = np.clip(1.0 - dist_b / rib_w, 0.0, 1.0)[:, :, None]
    #Misregister chromolitho tint wash by (+-2..4 px)!
    sx_w, sy_w = int(rng.integers(-3, 4)), int(rng.integers(-3, 4))
    wash_src = np.roll(clean_rgb.astype(np.float32), shift=(sy_w, sx_w), axis=(0, 1))
    obs_f = obs_rgb.astype(np.float32)
    obs_f[gt_land] = parch * (1.0 - 0.72 * rib[gt_land]) + wash_src[gt_land] * (0.72 * rib[gt_land])
    obs_rgb = np.clip(obs_f, 0, 255).astype(np.uint8)
  elif typ in (1, 4, 5) and rng.random() < 0.35:
    #Subtle chromolithographic wash registration shift (+-2..3 px)
    sx_w, sy_w = int(rng.integers(-2, 3)), int(rng.integers(-2, 3))
    shifted = np.roll(obs_rgb, shift=(sy_w, sx_w), axis=(0, 1))
    obs_rgb = np.where(gt_land[:, :, None], (0.65 * shifted.astype(np.float32) + 0.35 * obs_rgb.astype(np.float32)).astype(np.uint8), obs_rgb)

  #T3 (and occasionally T1/T2): Hatched, cross-hatched & stippled autonomous provinces (Harar / Kabkabiya style!)
  if typ == 3 or (typ in (1, 2) and rng.random() < 0.25):
    n_hatch = max(1, min(len(f_ids), int(rng.integers(2, max(3, len(f_ids) // 2 + 1)))))
    hatch_fids = set(rng.choice(f_ids, size=n_hatch, replace=False).tolist()) if f_ids else set()
    for hf in hatch_fids:
      hm = fid == hf
      mode_h = int(rng.integers(0, 3))
      ang_h = float(rng.choice([30.0, 45.0, 60.0, 120.0, 135.0])) * math.pi / 180.0
      pitch = float(rng.uniform(5.5, 9.5))
      thk = float(rng.uniform(1.3, 2.5))
      u_p = xx * math.cos(ang_h) + yy * math.sin(ang_h)
      v_p = -xx * math.sin(ang_h) + yy * math.cos(ang_h)
      if mode_h == 0:
        pat = (np.mod(u_p, pitch) < thk) & hm
      elif mode_h == 1:
        pat = ((np.mod(u_p, pitch) < thk * 0.85) | (np.mod(v_p, pitch) < thk * 0.85)) & hm
      else:
        pat = ((np.mod(u_p, pitch) < thk) & (np.mod(v_p, pitch) < thk)) & hm
      stripe_col = (
        int(rng.integers(55, 175)),
        int(rng.integers(45, 130)),
        int(rng.integers(40, 125)),
      )
      obs_rgb[pat] = stripe_col
      z3_mask |= (pat & (~gt_edge))

  #3. Draw Z-2 coastlines & interior subdivision borders (multi-colour, dashed, dotted, faint grey, or borderless!)
  coast_col = (int(rng.integers(32, 85)), int(rng.integers(38, 92)), int(rng.integers(46, 106)))
  coast_k = int(rng.choice([1, 1, 3]))
  if np.any(gt_coast):
    cd = gt_coast if coast_k == 1 else (cv2.dilate(gt_coast.astype(np.uint8), np.ones((coast_k, coast_k), np.uint8)) > 0)
    obs_rgb[cd] = coast_col

  #Interior borders vary drastically by typology
  if np.any(gt_int):
    if typ == 5:
      #Borderless or heavily eroded faint dashed strokes (70% missing!)
      drop_p = float(rng.uniform(0.55, 1.0))
      b_cols = ((92, 86, 82), (138, 72, 74), (112, 108, 102))
    elif typ == 2:
      #Low-contrast grey/sepia gapped dashed borders (30-55% missing!)
      drop_p = float(rng.uniform(0.28, 0.55))
      b_cols = ((108, 104, 98), (76, 72, 68), (126, 118, 108))
    elif typ == 1:
      #Multicolour crimson + dark dashed & solid borders (Westermann / GHW!)
      drop_p = float(rng.uniform(0.20, 0.48))
      b_cols = ((176, 42, 46), (44, 40, 38), (136, 48, 92))
    elif typ == 4:
      #Thin crimson + charcoal borders (TAVO!)
      drop_p = float(rng.uniform(0.12, 0.35))
      b_cols = ((178, 38, 44), (54, 48, 52), (118, 42, 48))
    elif typ == 0:
      #Thin crisp grey or black borders (Khedivate / SVG!)
      drop_p = float(rng.uniform(0.0, 0.14))
      b_cols = ((116, 112, 106), (42, 40, 38), (94, 92, 88))
    else:
      #T3 hatched borders (mix solid + partial borderless)
      drop_p = float(rng.uniform(0.05, 0.45))
      b_cols = ((44, 42, 40), (146, 52, 54), (82, 78, 74))

    #Generate realistic dash cadence + irregular gaps along interior seams
    dash_freq = float(rng.uniform(0.22, 0.52))
    dash_ang = float(rng.uniform(0.0, math.pi))
    dash_wave = np.sin((xx * math.cos(dash_ang) + yy * math.sin(dash_ang)) * dash_freq + float(rng.uniform(0, 6.28)))
    #Also add wider organic gap pockets (simulating worn ink & text knockouts)
    gap_f = _fbm_2d(ch, cw, rng, (24.0, 10.0))
    vis_int = gt_int & (dash_wave > (drop_p * 1.8 - 0.9)) & (gap_f > (drop_p * 1.1 - 0.75))

    #Support multicolour border switching across provinces (different borders in crimson vs charcoal!)
    col_field = _fbm_2d(ch, cw, rng, (48.0, 18.0))
    c_a = b_cols[int(rng.integers(0, len(b_cols)))]
    c_b = b_cols[int(rng.integers(0, len(b_cols)))]
    thk_i = int(rng.choice([1, 1, 3]))
    m_a = (vis_int & (col_field >= 0.0)) if thk_i == 1 else (cv2.dilate((vis_int & (col_field >= 0.0)).astype(np.uint8), np.ones((thk_i, thk_i), np.uint8)) > 0)
    m_b = (vis_int & (col_field < 0.0)) if thk_i == 1 else (cv2.dilate((vis_int & (col_field < 0.0)).astype(np.uint8), np.ones((thk_i, thk_i), np.uint8)) > 0)
    obs_rgb[m_a] = c_a
    obs_rgb[m_b] = c_b

  #4. Add heavy Z-3 deceptive non-boundary occluders (rivers, conic graticules, settlement symbols, leader bars, rotated text!)
  #4a. Winding blue rivers & canals (T1, T4, T5)
  if typ in (1, 4, 5) or rng.random() < 0.35:
    n_riv = int(rng.integers(1, 4 if typ == 4 else 3))
    riv_mask = np.zeros((ch, cw), dtype=np.uint8)
    for _ in range(n_riv):
      horiz = rng.random() < 0.5
      p0 = float(rng.uniform(60, ch - 60))
      amp = float(rng.uniform(18, 65))
      frq = float(rng.uniform(55, 120))
      ph = float(rng.uniform(0, 6.28))
      if horiz:
        pts = np.array([[x, int(np.clip(p0 + amp * math.sin(x / frq + ph), 0, ch - 1))] for x in range(0, cw, 6)], dtype=np.int32)
      else:
        pts = np.array([[int(np.clip(p0 + amp * math.sin(y / frq + ph), 0, cw - 1)), y] for y in range(0, ch, 6)], dtype=np.int32)
      r_col = (int(rng.integers(72, 118)), int(rng.integers(138, 178)), int(rng.integers(198, 232)))
      r_thk = int(rng.integers(2, 5))
      cv2.polylines(obs_rgb, [pts], False, r_col, r_thk, cv2.LINE_AA)
      cv2.polylines(riv_mask, [pts], False, 1, r_thk + 1)
    z3_mask |= ((riv_mask > 0) & (~gt_edge))

  #4b. Conic / straight lat-lon graticules (T1, T2, T4)
  if typ in (1, 2, 4) or rng.random() < 0.30:
    grat_m = np.zeros((ch, cw), dtype=np.uint8)
    g_col = (int(rng.integers(68, 118)), int(rng.integers(64, 112)), int(rng.integers(64, 110)))
    step_g = int(rng.integers(105, 165))
    curv = float(rng.uniform(-18.0, 18.0))
    tilt = float(rng.uniform(-0.08, 0.08))
    for yb in range(int(rng.integers(45, 110)), ch - 25, step_g):
      pts = np.array([[x, int(np.clip(yb + curv * math.sin(math.pi * x / cw), 0, ch - 1))] for x in range(0, cw, 16)], dtype=np.int32)
      cv2.polylines(obs_rgb, [pts], False, g_col, 1, cv2.LINE_AA)
      cv2.polylines(grat_m, [pts], False, 1, 2)
    for xb in range(int(rng.integers(45, 110)), cw - 25, step_g):
      pts = np.array([[int(np.clip(xb + tilt * (y - ch * 0.5), 0, cw - 1)), y] for y in range(0, ch, 16)], dtype=np.int32)
      cv2.polylines(obs_rgb, [pts], False, g_col, 1, cv2.LINE_AA)
      cv2.polylines(grat_m, [pts], False, 1, 2)
    z3_mask |= ((grat_m > 0) & (~gt_edge))

  #4c. Dense 0-cell point symbols (town circles, hollow rings, triangles, diamonds, capital stars!) + index leader lines
  n_pts = int(rng.integers(28, 75)) if typ == 4 else int(rng.integers(4, 18))
  land_coords = np.argwhere(gt_land)
  if len(land_coords) > 80 and (typ != 0 or rng.random() < 0.45):
    sym_m = np.zeros((ch, cw), dtype=np.uint8)
    sel = rng.choice(len(land_coords), size=min(n_pts, len(land_coords)), replace=False)
    for idx_pt in sel:
      py, px = int(land_coords[idx_pt, 0]), int(land_coords[idx_pt, 1])
      kind_s = int(rng.integers(0, 4))
      rad_s = int(rng.integers(2, 6))
      s_col = ((188, 42, 46), (42, 38, 36), (52, 68, 162), (168, 74, 34))[int(rng.integers(0, 4))]
      if kind_s == 0:
        cv2.circle(obs_rgb, (px, py), rad_s, s_col, -1, cv2.LINE_AA)
      elif kind_s == 1:
        cv2.circle(obs_rgb, (px, py), rad_s + 1, s_col, 1, cv2.LINE_AA)
      elif kind_s == 2:
        tri = np.array([[px, py - rad_s], [px - rad_s, py + rad_s], [px + rad_s, py + rad_s]], dtype=np.int32)
        cv2.fillPoly(obs_rgb, [tri], s_col)
      else:
        cv2.rectangle(obs_rgb, (px - rad_s, py - rad_s), (px + rad_s, py + rad_s), s_col, 1)
      cv2.circle(sym_m, (px, py), rad_s + 2, 1, -1)
      #Stamp exact 0-cell Gaussian centre heatmap
      y0p, y1p = max(0, py - 7), min(ch, py + 8)
      x0p, x1p = max(0, px - 7), min(cw, px + 8)
      g_patch = np.exp(-(((yy[y0p:y1p, x0p:x1p] - py) ** 2 + (xx[y0p:y1p, x0p:x1p] - px) ** 2) / (2.0 * (2.2 ** 2))))
      pt_hm[y0p:y1p, x0p:x1p] = np.maximum(pt_hm[y0p:y1p, x0p:x1p], g_patch)
    z3_mask |= ((sym_m > 0) & (~gt_edge))

  #4d. Callout leader bars / thin index pointer lines (Khedivate Upper Egypt & TAVO style!)
  if typ in (0, 4) and rng.random() < 0.65:
    ldr_m = np.zeros((ch, cw), dtype=np.uint8)
    n_ldr = int(rng.integers(2, 6))
    for _ in range(n_ldr):
      x1 = int(rng.integers(30, cw - 30))
      y1 = int(rng.integers(30, ch - 30))
      x2 = int(np.clip(x1 + int(rng.integers(-95, 96)), 10, cw - 10))
      y2 = y1 if (typ == 0 and rng.random() < 0.7) else int(np.clip(y1 + int(rng.integers(-55, 56)), 10, ch - 10))
      l_thk = int(rng.integers(5, 9)) if typ == 0 else 1
      l_col = (104, 100, 96) if typ == 0 else (72, 76, 128)
      cv2.line(obs_rgb, (x1, y1), (x2, y2), l_col, l_thk, cv2.LINE_AA)
      cv2.line(ldr_m, (x1, y1), (x2, y2), 1, l_thk + 2)
    z3_mask |= ((ldr_m > 0) & (~gt_edge))

  #4e. Multilingual rotated, wide-tracked & oversized crossing typography
  n_txt = int(rng.integers(5, 13))
  seam_pts = np.argwhere(gt_edge)
  for ti in range(n_txt):
    word = _TOPONYMS[int(rng.integers(0, len(_TOPONYMS)))]
    #Stamp half the labels directly ON borders/junctions to teach amodal closure under text!
    if ti % 2 == 0 and len(seam_pts) > 20:
      sp = seam_pts[int(rng.integers(0, len(seam_pts)))]
      tx, ty = int(sp[1]), int(sp[0])
    else:
      tx, ty = int(rng.integers(45, cw - 45)), int(rng.integers(45, ch - 45))
    fsz = int(rng.integers(26, 44)) if (typ == 0 and ti < 2) else int(rng.integers(12, 24))
    deg = 0.0 if (typ == 0 and rng.random() < 0.7) else float(rng.uniform(-42.0, 42.0))
    spc = int(rng.integers(1, 3)) if (typ in (1, 2) and rng.random() < 0.45) else 0
    t_col = (int(rng.integers(95, 135)), int(rng.integers(92, 130)), int(rng.integers(88, 124))) if typ == 0 else (int(rng.integers(24, 68)), int(rng.integers(22, 62)), int(rng.integers(22, 58)))
    fnt = _get_font(fsz, arg1_bold=(rng.random() < 0.5), arg2_italic=(rng.random() < 0.35))
    _draw_rotated_text_and_mask(obs_rgb, z3_mask, word, (tx, ty), deg, fnt, t_col, arg7_spacing=spc, arg8_halo=(typ in (1, 4) and rng.random() < 0.35))

  #5. Relief, Lehmann slope hachures, verso bleed-through & Z-0 capture modality degradation!
  if typ in (1, 2, 5) or (typ == 3 and rng.random() < 0.45):
    rel_s = float(rng.uniform(0.75, 1.30)) if typ == 2 else float(rng.uniform(0.25, 0.75))
    n1 = _fbm_2d(ch, cw, rng, (46.0, 18.0, 7.0))
    n2 = _fbm_2d(ch, cw, rng, (38.0, 14.0))
    elev = ((1.0 - np.abs(n1)) ** 2.0) * np.clip((n2 + 0.25) * 1.4, 0.0, 1.0) * rel_s
    gy, gx = np.gradient(elev)
    hill = (-gx - gy) * 78.0
    of = obs_rgb.astype(np.float32)
    of[:, :, 0] += hill * 0.85 - elev * 12.0 * gt_land
    of[:, :, 1] += hill * 0.90 - elev * 16.0 * gt_land
    of[:, :, 2] += hill * 0.95 - elev * 22.0 * gt_land
    obs_rgb = np.clip(of, 0, 255).astype(np.uint8)

    #Lehmann slope hachures on steep terrain
    if typ == 2 or rng.random() < 0.45:
      slp = np.hypot(gx, gy)
      steep = np.argwhere(gt_land & (slp > float(np.percentile(slp[gt_land], 65) if np.any(gt_land) else 1.0)))
      if len(steep) > 40:
        n_tk = min(len(steep) // 6, int(rng.integers(250, 700)))
        h_mask = np.zeros((ch, cw), dtype=np.uint8)
        for idx_tk in rng.choice(len(steep), size=n_tk, replace=False):
          ty, tx = int(steep[idx_tk, 0]), int(steep[idx_tk, 1])
          ang_t = math.atan2(float(gy[ty, tx]), float(gx[ty, tx])) + float(rng.normal(0.0, 0.22))
          tl = float(rng.uniform(4.5, 13.0))
          p1 = (int(tx - 0.5 * tl * math.cos(ang_t)), int(ty - 0.5 * tl * math.sin(ang_t)))
          p2 = (int(tx + 0.5 * tl * math.cos(ang_t)), int(ty + 0.5 * tl * math.sin(ang_t)))
          cv2.line(h_mask, p1, p2, 1, 1)
        hm_b = h_mask > 0
        obs_rgb[hm_b] = np.clip(obs_rgb[hm_b].astype(np.float32) * 0.68, 0, 255).astype(np.uint8)
        z3_mask |= (hm_b & (~gt_edge))

  #Real-plate paper/relief texture blending or FDA spectral swap
  if arg4_real_tex and typ in (1, 2, 5) and rng.random() < 0.35:
    rt = arg4_real_tex[int(rng.integers(0, len(arg4_real_tex)))]
    obs_rgb = np.clip(obs_rgb.astype(np.float32) + rt * float(rng.uniform(0.35, 0.80)), 0, 255).astype(np.uint8)
  if arg3_real_spectra and typ != 0 and rng.random() < 0.22:
    ra = arg3_real_spectra[int(rng.integers(0, len(arg3_real_spectra)))]
    obs_rgb = _apply_fda_amplitude_mix(obs_rgb, ra, arg2_beta=0.04, arg3_alpha=float(rng.uniform(0.20, 0.40)))

  #Z-0 Physical capture modality: 0=born_digital, 1=antique_atlas_scan, 2=physical_photograph
  if typ == 0:
    mod_id = 0 if rng.random() < 0.72 else 1
  else:
    mod_id = int(rng.choice([0, 1, 1, 2]))

  of = obs_rgb.astype(np.float32) / 255.0
  if mod_id == 1:
    #Antique atlas scan: spine darkening + warm sepia paper tint + subtle verso bleed-through + paper grain
    xn = (xx / float(cw)) * 2.0 - 1.0
    fold = 0.72 + 0.28 * np.cos(xn * float(rng.uniform(0.8, 1.3)))
    warm = np.array([1.02, 0.96, 0.86], dtype=np.float32).reshape(1, 1, 3)
    of = of * fold[:, :, None] * warm
    if rng.random() < 0.35:
      #Faint horizontally flipped ghost bleed-through from reverse page
      of = 0.93 * of + 0.07 * of[:, ::-1, :]
    of += rng.normal(0.0, float(rng.uniform(0.012, 0.028)), size=of.shape).astype(np.float32)
  elif mod_id == 2:
    #Physical photograph: oblique directional lighting + Gaussian specular glare hotspot + halftone screen
    xn = (xx / float(cw)) * 2.0 - 1.0
    yn = (yy / float(ch)) * 2.0 - 1.0
    obliq = np.clip(0.82 + float(rng.uniform(-0.22, 0.22)) * xn + float(rng.uniform(-0.20, 0.20)) * yn, 0.52, 1.12)
    gx_c, gy_c = float(rng.uniform(-0.75, 0.75)), float(rng.uniform(-0.75, 0.75))
    glare = float(rng.uniform(0.18, 0.42)) * np.exp(-(((xn - gx_c) ** 2 + (yn - gy_c) ** 2) / (2.0 * (0.28 ** 2))))
    ht = 0.025 * np.sin(xx * 1.15) * np.sin(yy * 1.15)
    of = of * obliq[:, :, None] + glare[:, :, None] + ht[:, :, None]
    of += rng.normal(0.0, 0.018, size=of.shape).astype(np.float32)
  obs_rgb = np.clip(of * 255.0, 0, 255).astype(np.uint8)

  #Realistic lossy JPEG compression ringing on scans/photos & occasionally digital plates
  if mod_id > 0 or rng.random() < 0.40:
    jq = int(rng.integers(64, 86))
    ok_j, enc_j = cv2.imencode(".jpg", cv2.cvtColor(obs_rgb, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), jq])
    if ok_j:
      obs_rgb = cv2.cvtColor(cv2.imdecode(enc_j, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

  #Return statement
  return {
    "obs_rgb": obs_rgb,
    "clean_rgb": clean_rgb,
    "gt_edge": gt_edge_u8,
    "gt_int_edge": gt_int_u8,
    "gt_land": gt_land_u8,
    "gt_afm": gt_afm,
    "gt_z3": (z3_mask.astype(np.uint8) * 255),
    "gt_pt": np.clip(np.round(pt_hm * 255.0), 0, 255).astype(np.uint8),
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "typology_id": typ,
    "modality_id": mod_id,
  }


def _pack_shard(arg0_dict):
  """Packs a 512x512 shard dictionary into a single fast `zlib` level-1 compressed byte blob."""
  meta_b = json.dumps({
    "typ": int(arg0_dict["typology_id"]),
    "mod": int(arg0_dict["modality_id"]),
    "src": str(arg0_dict.get("source_kind", "")),
    "name": str(arg0_dict.get("source_name", "")),
  }).encode("utf-8")
  buf = io.BytesIO()
  buf.write(struct.pack("<I", len(meta_b)))
  buf.write(meta_b)
  for k in ("obs_rgb", "clean_rgb", "gt_edge", "gt_int_edge", "gt_land", "gt_afm", "gt_z3", "gt_pt", "gt_face_id"):
    buf.write(np.ascontiguousarray(arg0_dict[k]).tobytes())
  #Return statement
  return zlib.compress(buf.getvalue(), level=1)


def unpack_shard(arg0_blob, arg1_sz=512):
  """Unpacks a compressed LMDB shard blob back into NumPy arrays in <1.5 ms."""
  raw = zlib.decompress(arg0_blob)
  mlen = struct.unpack_from("<I", raw, 0)[0]
  off = 4
  meta = json.loads(raw[off:off + mlen].decode("utf-8"))
  off += mlen
  sz = int(arg1_sz)
  n1 = sz * sz
  n3 = n1 * 3
  obs = np.frombuffer(raw, dtype=np.uint8, count=n3, offset=off).reshape(sz, sz, 3); off += n3
  cln = np.frombuffer(raw, dtype=np.uint8, count=n3, offset=off).reshape(sz, sz, 3); off += n3
  edg = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  ied = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  lnd = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  afm = np.frombuffer(raw, dtype=np.int8, count=n1 * 2, offset=off).reshape(2, sz, sz); off += n1 * 2
  z3m = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  pth = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  fid = np.frombuffer(raw, dtype=np.uint16, count=n1, offset=off).reshape(sz, sz)
  #Return statement
  return {
    "obs_rgb": obs, "clean_rgb": cln, "gt_edge": edg, "gt_int_edge": ied,
    "gt_land": lnd, "gt_afm": afm, "gt_z3": z3m, "gt_pt": pth, "gt_face_id": fid,
    "typology_id": int(meta["typ"]), "modality_id": int(meta["mod"]),
    "source_kind": meta["src"], "source_name": meta["name"],
  }


def _reproject_cliopatria_tiles(arg0_count, arg1_sz, arg2_rng, arg3_real_spectra, arg4_real_tex):
  """Generates exact-GT multi-projection tiles directly from Cliopatria authentic historical vector MultiPolygons."""
  if not os.path.isfile(CLIOPATRIA_PATH):
    print(f"[shards] Cliopatria GeoJSON missing: {CLIOPATRIA_PATH}", flush=True)
    #Return statement
    return []
  t0 = time.perf_counter()
  with open(CLIOPATRIA_PATH, "r", encoding="utf-8") as fh:
    data = json.load(fh)
  feats = data.get("features") or []
  by_year = {}
  for f in feats:
    pr = f.get("properties") or {}
    yr = pr.get("FromYear")
    geom = f.get("geometry")
    if yr is None or geom is None:
      continue
    by_year.setdefault(int(yr), []).append(geom)
  good_years = [yr for yr, gs in by_year.items() if len(gs) >= 25]
  print(f"[shards] Loaded Cliopatria ({len(feats)} features across {len(good_years)} dense historical years) in {time.perf_counter() - t0:.1f}s", flush=True)

  #Regional view centres (Eurasia, Europe, MENA, India, China, Africa, Americas, SE Asia)
  view_windows = (
    (-10, 40, 35, 62), (10, 52, 22, 52), (45, 95, 10, 48), (75, 132, 12, 50),
    (-18, 46, -18, 36), (-100, -35, -35, 48), (92, 142, -10, 30), (-5, 35, 36, 60),
    (22, 62, 12, 46), (55, 110, 22, 56), (-12, 28, 38, 58), (15, 58, -32, 14),
  )

  blobs = []
  attempts = 0
  max_att = int(arg0_count) * 4
  sz = int(arg1_sz)
  while len(blobs) < int(arg0_count) and attempts < max_att:
    attempts += 1
    yr = int(good_years[int(arg2_rng.integers(0, len(good_years)))])
    w0, e0, s0, n0 = view_windows[int(arg2_rng.integers(0, len(view_windows)))]
    #Pick a random geographic sub-window safely inside view_windows bounds
    span_x = float(arg2_rng.uniform(12.0, min(34.0, max(13.0, (e0 - w0) * 0.85))))
    span_y = float(min(span_x * float(arg2_rng.uniform(0.75, 1.10)), max(11.0, (n0 - s0) * 0.85)))
    lo_x, hi_x = w0 + 0.3 * span_x, e0 - 0.3 * span_x
    lo_y, hi_y = max(-55.0, s0 + 0.3 * span_y), min(68.0, n0 - 0.3 * span_y)
    cx = float(arg2_rng.uniform(min(lo_x, hi_x), max(lo_x, hi_x) + 1e-3))
    cy = float(arg2_rng.uniform(min(lo_y, hi_y), max(lo_y, hi_y) + 1e-3))
    lon_min, lon_max = cx - 0.55 * span_x, cx + 0.55 * span_x
    lat_min, lat_max = max(-72.0, cy - 0.55 * span_y), min(76.0, cy + 0.55 * span_y)

    #Pick one of 6 authentic projections
    proj_name, proj_tmpl = _PROJECTIONS[int(arg2_rng.integers(0, len(_PROJECTIONS)))]
    lat0_nz = cy if abs(cy) >= 8.0 else (18.0 if cy >= 0 else -18.0)
    proj_str = proj_tmpl.format(
      lon0=round(cx, 2),
      lat0=round(cy, 2),
      lat0_nz=round(lat0_nz, 2),
      lat1=round(max(-70.0, cy - 0.25 * span_y), 2),
      lat2=round(min(74.0, cy + 0.25 * span_y), 2),
    )
    try:
      tr = Transformer.from_crs("EPSG:4326", proj_str, always_xy=True)
      #Project window frame points to determine projected bounds
      bx_g = np.linspace(lon_min, lon_max, 5)
      by_g = np.linspace(lat_min, lat_max, 5)
      gx_m, gy_m = np.meshgrid(bx_g, by_g)
      px_b, py_b = tr.transform(gx_m.ravel(), gy_m.ravel())
      if not (np.all(np.isfinite(px_b)) and np.all(np.isfinite(py_b))):
        continue
      x_lo, x_hi = float(np.min(px_b)), float(np.max(px_b))
      y_lo, y_hi = float(np.min(py_b)), float(np.max(py_b))
      if (x_hi - x_lo) < 1e3 or (y_hi - y_lo) < 1e3:
        continue
    except Exception:
      continue

    fid = np.zeros((sz, sz), dtype=np.int32)
    cur_id = 1
    for geom in by_year[yr]:
      gtype = geom.get("type")
      coords = geom.get("coordinates")
      if not coords:
        continue
      polys = [coords] if gtype == "Polygon" else (coords if gtype == "MultiPolygon" else [])
      drew_any = False
      for poly in polys:
        if not poly or not poly[0]:
          continue
        ext = np.asarray(poly[0], dtype=np.float64)
        if ext.ndim != 2 or len(ext) < 3:
          continue
        if float(ext[:, 0].max()) < lon_min - 4.0 or float(ext[:, 0].min()) > lon_max + 4.0:
          continue
        if float(ext[:, 1].max()) < lat_min - 4.0 or float(ext[:, 1].min()) > lat_max + 4.0:
          continue
        #Decimate huge rings lightly for fast rasterisation while staying sub-pixel exact at 512x512
        if len(ext) > 1200:
          step_v = max(1, len(ext) // 600)
          ext = ext[::step_v]
        px, py = tr.transform(ext[:, 0], ext[:, 1])
        ok = np.isfinite(px) & np.isfinite(py)
        if int(np.count_nonzero(ok)) < 3:
          continue
        ix = np.round((px[ok] - x_lo) / (x_hi - x_lo) * (sz - 1)).astype(np.int32)
        iy = np.round((y_hi - py[ok]) / (y_hi - y_lo) * (sz - 1)).astype(np.int32)
        ring_px = np.stack([ix, iy], axis=1)
        cv2.fillPoly(fid, [ring_px], cur_id)
        #Carve explicit polygon holes (enclaves / inland seas!)
        for hole in poly[1:]:
          h_arr = np.asarray(hole, dtype=np.float64)
          if h_arr.ndim == 2 and len(h_arr) >= 3:
            hx, hy = tr.transform(h_arr[:, 0], h_arr[:, 1])
            hok = np.isfinite(hx) & np.isfinite(hy)
            if int(np.count_nonzero(hok)) >= 3:
              h_px = np.stack([
                np.round((hx[hok] - x_lo) / (x_hi - x_lo) * (sz - 1)).astype(np.int32),
                np.round((y_hi - hy[hok]) / (y_hi - y_lo) * (sz - 1)).astype(np.int32),
              ], axis=1)
              cv2.fillPoly(fid, [h_px], 0)
        drew_any = True
      if drew_any:
        cur_id += 1

    #Relabel connected atomic polygons (`>= 240 px`) and enforce rich multi-region tiles (`>= 4` regions)
    clean_fid = np.zeros((sz, sz), dtype=np.int32)
    nxt = 1
    for oid in [int(v) for v in np.unique(fid) if v > 0]:
      om = (fid == oid).astype(np.uint8)
      if int(np.count_nonzero(om)) < 240:
        continue
      nc, lbl, st, _ = cv2.connectedComponentsWithStats(om, connectivity=4)
      for ci in range(1, nc):
        if int(st[ci, cv2.CC_STAT_AREA]) >= 240:
          clean_fid[lbl == ci] = nxt
          nxt += 1
    k_faces = nxt - 1
    land_frac = float(np.mean(clean_fid > 0))
    if k_faces < 4 or k_faces > 55 or land_frac < 0.18:
      continue

    typ = len(blobs) % 6
    tile = stylise_vector_tile(clean_fid, typ, arg2_rng, arg3_real_spectra, arg4_real_tex)
    tile["source_kind"] = f"cliopatria_{proj_name}"
    tile["source_name"] = f"yr_{yr}_k{k_faces}"
    blobs.append(_pack_shard(tile))
    if len(blobs) % 150 == 0:
      print(f"[shards] Cliopatria multi-projection progress: {len(blobs)}/{arg0_count} shards", flush=True)

  #Return statement
  return blobs


def _extract_svg_train_tiles(arg0_count, arg1_sz, arg2_rng, arg3_real_spectra, arg4_real_tex):
  """Generates exact-GT 512x512 shards strictly from the 27 audited TRAIN SVGs (ZERO withheld-eval family leakage!)."""
  man_p = hsvg.DEFAULT_MANIFEST_PATH
  if not os.path.isfile(man_p):
    #Return statement
    return []
  with open(man_p, "r", encoding="utf-8") as fh:
    man = json.load(fh)
  train_entries = list(man.get("train_svgs") or [])
  loaded = []
  for ent in train_entries:
    rel = str(ent.get("rel_path") or "")
    stem = str(ent.get("stem") or "").lower()
    if any(tok in stem for tok in hsvg._WITHHELD_FAMILY_TOKENS) or any(tok in rel.lower() for tok in _BANNED_SOURCE_TOKENS):
      continue
    fp = os.path.join(SVEA_ROOT, rel)
    res, reason = hsvg.rasterise_and_validate_svg(fp, arg1_max_dim=1024)
    if res is not None:
      loaded.append(res)
  print(f"[shards] Loaded {len(loaded)} verified non-withheld TRAIN SVGs for multi-scale shard extraction", flush=True)
  if not loaded:
    #Return statement
    return []

  blobs = []
  sz = int(arg1_sz)
  for idx_i in range(int(arg0_count)):
    src = loaded[idx_i % len(loaded)]
    rgb_full = src["rgb"]
    amo_full = src["amodal_rgb"]
    seg_full = src["gt_seg_id"].astype(np.int32)
    clut_full = src["gt_clutter"] > 0
    ch0, cw0 = seg_full.shape[:2]

    #Multi-scale crop OR full-plate letterbox-resize so model learns both full-SVG topology AND tiny-province scale!
    if idx_i % 3 == 0:
      #Full-plate aspect-preserving fit onto 512x512 (critical for tiny province complexes like Siam / Anatolia!)
      sc = float(sz) / float(max(ch0, cw0))
      nh, nw = max(32, int(round(ch0 * sc))), max(32, int(round(cw0 * sc)))
      rgb_r = cv2.resize(rgb_full, (nw, nh), interpolation=cv2.INTER_AREA)
      amo_r = cv2.resize(amo_full, (nw, nh), interpolation=cv2.INTER_AREA)
      seg_r = cv2.resize(seg_full.astype(np.int32), (nw, nh), interpolation=cv2.INTER_NEAREST)
      clt_r = cv2.resize(clut_full.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST) > 0
      bg_c = tuple(int(v) for v in np.median(rgb_r[0, :], axis=0))
      obs_c = np.full((sz, sz, 3), bg_c, dtype=np.uint8)
      amo_c = np.full((sz, sz, 3), bg_c, dtype=np.uint8)
      seg_c = np.zeros((sz, sz), dtype=np.int32)
      clt_c = np.zeros((sz, sz), dtype=bool)
      y0, x0 = (sz - nh) // 2, (sz - nw) // 2
      obs_c[y0:y0 + nh, x0:x0 + nw] = rgb_r
      amo_c[y0:y0 + nh, x0:x0 + nw] = amo_r
      seg_c[y0:y0 + nh, x0:x0 + nw] = seg_r
      clt_c[y0:y0 + nh, x0:x0 + nw] = clt_r
    else:
      #Random scale jitter (0.75..1.35) + random 512x512 crop focused on multi-region foreground
      sc = float(arg2_rng.uniform(0.75, 1.35))
      nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
      rgb_r = cv2.resize(rgb_full, (nw, nh), interpolation=cv2.INTER_LINEAR if sc > 1.0 else cv2.INTER_AREA)
      amo_r = cv2.resize(amo_full, (nw, nh), interpolation=cv2.INTER_LINEAR if sc > 1.0 else cv2.INTER_AREA)
      seg_r = cv2.resize(seg_full.astype(np.int32), (nw, nh), interpolation=cv2.INTER_NEAREST)
      clt_r = cv2.resize(clut_full.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST) > 0
      y0 = int(arg2_rng.integers(0, max(1, nh - sz + 1)))
      x0 = int(arg2_rng.integers(0, max(1, nw - sz + 1)))
      obs_c = rgb_r[y0:y0 + sz, x0:x0 + sz].copy()
      amo_c = amo_r[y0:y0 + sz, x0:x0 + sz].copy()
      seg_c = seg_r[y0:y0 + sz, x0:x0 + sz].copy()
      clt_c = clt_r[y0:y0 + sz, x0:x0 + sz].copy()

    #Random D4 flip/90-deg rotation augmentation
    if arg2_rng.random() < 0.5:
      obs_c = obs_c[:, ::-1].copy()
      amo_c = amo_c[:, ::-1].copy()
      seg_c = seg_c[:, ::-1].copy()
      clt_c = clt_c[:, ::-1].copy()
    rot_k = int(arg2_rng.integers(0, 4))
    if rot_k > 0:
      obs_c = np.rot90(obs_c, rot_k).copy()
      amo_c = np.rot90(amo_c, rot_k).copy()
      seg_c = np.rot90(seg_c, rot_k).copy()
      clt_c = np.rot90(clt_c, rot_k).copy()

    if len(np.unique(seg_c)) < 3:
      continue

    #Half clean SVG (teaching crisp T0/T5 vector boundary fidelity!) + half heavily occluded historical-atlas augmentations!
    if idx_i % 2 == 0:
      gt_e, gt_i, gt_l, gt_a = compute_intent_gt_targets(seg_c, arg1_afm_radius=10.0)
      #Mild real-SVG colour/JPEG jitter to generalise across all unseen SVG palettes!
      if arg2_rng.random() < 0.45:
        hue_shift = int(arg2_rng.integers(-22, 23))
        hsv_o = cv2.cvtColor(obs_c, cv2.COLOR_RGB2HSV).astype(np.int32)
        hsv_a = cv2.cvtColor(amo_c, cv2.COLOR_RGB2HSV).astype(np.int32)
        hsv_o[:, :, 0] = (hsv_o[:, :, 0] + hue_shift) % 180
        hsv_a[:, :, 0] = (hsv_a[:, :, 0] + hue_shift) % 180
        obs_c = cv2.cvtColor(hsv_o.astype(np.uint8), cv2.COLOR_HSV2RGB)
        amo_c = cv2.cvtColor(hsv_a.astype(np.uint8), cv2.COLOR_HSV2RGB)
      tile = {
        "obs_rgb": obs_c,
        "clean_rgb": amo_c,
        "gt_edge": gt_e,
        "gt_int_edge": gt_i,
        "gt_land": gt_l,
        "gt_afm": gt_a,
        "gt_z3": (clt_c.astype(np.uint8) * 255),
        "gt_pt": np.zeros((sz, sz), dtype=np.uint8),
        "gt_face_id": np.clip(seg_c, 0, 65535).astype(np.uint16),
        "typology_id": 0 if (idx_i % 4 == 0) else 5,
        "modality_id": 0,
      }
    else:
      typ = int(arg2_rng.choice([1, 2, 3, 4, 5]))
      tile = stylise_vector_tile(seg_c, typ, arg2_rng, arg3_real_spectra, arg4_real_tex, arg5_base_clean_rgb=amo_c)
    tile["source_kind"] = "svg_train"
    tile["source_name"] = str(src["stem"])
    blobs.append(_pack_shard(tile))

  #Return statement
  return blobs


def _rasterise_hisatlas_pdf(arg0_pdf_path, arg1_max_dim=1024):
  """Extracts exact filled vector polygon GT + rendered RGB from a pure-vector Hisatlas PDF via PyMuPDF."""
  try:
    pymupdf.TOOLS.mupdf_display_errors(False)
    doc = pymupdf.open(arg0_pdf_path)
    if len(doc) == 0:
      doc.close()
      return None
    page = doc[0]
    pw, ph = float(page.rect.width), float(page.rect.height)
    if min(pw, ph) < 50.0:
      doc.close()
      return None
    sc = float(arg1_max_dim) / float(max(pw, ph))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(sc, sc), alpha=False)
    cw, ch = int(pix.width), int(pix.height)
    rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(ch, cw, 3).copy()
    x0_pg, y0_pg = float(page.rect.x0), float(page.rect.y0)
    sx, sy = sc, sc
    drawings = page.get_drawings()
    doc.close()
  except Exception:
    return None

  if len(drawings) < 12 or min(ch, cw) < 384:
    return None

  rim = np.concatenate([rgb[0, :], rgb[-1, :], rgb[:, 0], rgb[:, -1]], axis=0)
  bg = tuple(int(v) for v in np.median(rim, axis=0))
  bg_is_blue = (bg[2] >= bg[0] + 24) and (bg[2] >= bg[1] + 6) and (bg[2] >= 185)
  canvas_a = float(cw * ch)
  polys = []
  clut = np.zeros((ch, cw), dtype=np.uint8)
  _FP = 16.0

  def _fp(ax, ay):
    return [int(round(((float(ax) - x0_pg) * sx - 0.5) * _FP)), int(round(((float(ay) - y0_pg) * sy - 0.5) * _FP))]

  for d in drawings:
    t = str(d.get("type") or "")
    fc = d.get("fill")
    rc = d.get("rect")
    items = d.get("items") or []
    if rc is None or not items:
      continue
    rw, rh = float(rc.width) * sx, float(rc.height) * sy
    if max(rw, rh) < 6.0:
      continue
    is_fill = ("f" in t) and (fc is not None) and (len(fc) >= 3)
    rings = []
    cur = []
    for it in items:
      op = it[0]
      if op == "l":
        pa = _fp(it[1].x, it[1].y)
        pb = _fp(it[2].x, it[2].y)
        if cur and cur[-1] != pa:
          if len(cur) >= 3:
            rings.append(np.array(cur, dtype=np.int32))
          cur = [pa, pb]
        else:
          if not cur:
            cur.append(pa)
          cur.append(pb)
      elif op == "c":
        p0, p1, p2, p3 = it[1], it[2], it[3], it[4]
        ps = _fp(p0.x, p0.y)
        if cur and cur[-1] != ps:
          if len(cur) >= 3:
            rings.append(np.array(cur, dtype=np.int32))
          cur = []
        for kt in range(13):
          tt = float(kt) / 12.0
          mt = 1.0 - tt
          px = (mt ** 3) * p0.x + 3.0 * (mt ** 2) * tt * p1.x + 3.0 * mt * (tt ** 2) * p2.x + (tt ** 3) * p3.x
          py = (mt ** 3) * p0.y + 3.0 * (mt ** 2) * tt * p1.y + 3.0 * mt * (tt ** 2) * p2.y + (tt ** 3) * p3.y
          cur.append(_fp(px, py))
      elif op == "re":
        r = it[1]
        rings.append(np.array([_fp(r.x0, r.y0), _fp(r.x1, r.y0), _fp(r.x1, r.y1), _fp(r.x0, r.y1)], dtype=np.int32))
    if len(cur) >= 3:
      rings.append(np.array(cur, dtype=np.int32))
    if not rings:
      continue

    if is_fill:
      f_rgb = tuple(int(np.clip(round(float(c) * 255.0), 0, 255)) for c in fc[:3])
      lum = 0.299 * f_rgb[0] + 0.587 * f_rgb[1] + 0.114 * f_rgb[2]
      sat = max(f_rgb) - min(f_rgb)
      areas = [abs(float(cv2.contourArea(rg))) / (_FP * _FP) for rg in rings if len(rg) >= 3]
      if not areas:
        continue
      max_a, sum_a = max(areas), sum(areas)
      if max_a < 220.0 or (lum < 110.0 and sat < 24 and max_a < 1800.0):
        for rg in rings:
          cv2.fillPoly(clut, [rg], 1, shift=4)
        continue
      if (lum < 35.0 and sat < 20) or min(f_rgb) >= 246:
        continue
      if len(rings) == 1 and sum_a > 0.85 * canvas_a and (sum_a / max(1.0, rw * rh)) > 0.93:
        continue
      if len(rings) == 1 and sum_a < 0.03 * canvas_a and (sum_a / max(1.0, rw * rh)) > 0.93 and min(rw, rh) <= 80.0:
        continue
      matches_sea = bg_is_blue and (max(abs(f_rgb[0] - bg[0]), abs(f_rgb[1] - bg[1]), abs(f_rgb[2] - bg[2])) <= 18)
      is_canon_sea = (f_rgb[2] >= f_rgb[1] + 10) and (f_rgb[2] >= f_rgb[0] + 34) and (f_rgb[1] >= f_rgb[0] + 16) and (f_rgb[0] <= 214) and (f_rgb[1] >= 190) and (f_rgb[2] >= 220)
      is_sea = matches_sea or is_canon_sea
      if sum_a >= 300.0:
        polys.append((sum_a, rings, f_rgb, is_sea))

  if len(polys) < 5:
    return None

  seg = np.zeros((ch, cw), dtype=np.int32)
  amo = np.full((ch, cw, 3), bg, dtype=np.uint8)
  cont = [r for r in polys if r[0] > 0.42 * canvas_a]
  prov = [r for r in polys if r[0] <= 0.42 * canvas_a]
  cid = 1
  for _, rings_a, f_rgb, is_sea in sorted(cont, key=lambda r: -r[0]) + prov:
    if is_sea:
      for rg in rings_a:
        cv2.fillPoly(seg, [rg], 0, shift=4)
        cv2.fillPoly(amo, [rg], f_rgb, shift=4)
    else:
      for rg in rings_a:
        cv2.fillPoly(seg, [rg], cid, shift=4)
        cv2.fillPoly(amo, [rg], f_rgb, shift=4)
      cid += 1

  #Split into atomic connected components
  clean = np.zeros((ch, cw), dtype=np.int32)
  nid = 1
  for oid in [int(v) for v in np.unique(seg) if v > 0]:
    om = (seg == oid).astype(np.uint8)
    if int(np.count_nonzero(om)) < 280:
      continue
    nc, lbl, st, _ = cv2.connectedComponentsWithStats(om, connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 280:
        clean[lbl == ci] = nid
        nid += 1
  k_at = nid - 1
  if k_at < 5 or k_at > 260 or float(np.mean(clean > 0)) < 0.14:
    return None

  #Verify alignment between rendered PDF gradients and extracted vector GT seams!
  seam, fg = hsvg._extract_gt_seams(clean)
  if np.any(~fg):
    amo[~fg] = np.median(rgb[~fg], axis=0).astype(np.uint8)
  lab_r = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  gx = cv2.Sobel(lab_r, cv2.CV_32F, 1, 0, ksize=3)
  gy = cv2.Sobel(lab_r, cv2.CV_32F, 0, 1, ksize=3)
  gm = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
  sd3 = cv2.dilate(seam.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  hit = float(np.mean(gm[sd3] >= 16.0)) if np.any(sd3) else 0.0
  if hit < 0.55:
    return None

  #3-state clutter (`255` = verified explicit glyph/river/grid, `128` = unexplained non-seam interior stroke IGNORE, `0` = clean)!
  amo_lab = cv2.cvtColor(amo, cv2.COLOR_RGB2LAB).astype(np.float32)
  ink_ambig = fg & (~sd3) & (np.linalg.norm(lab_r - amo_lab, axis=2) >= 28.0)
  gt_clut_tri = np.zeros((ch, cw), dtype=np.uint8)
  gt_clut_tri[ink_ambig & (~seam)] = 128
  gt_clut_tri[(clut > 0) & (~seam)] = 255
  #Return statement
  return {
    "rgb": rgb, "amodal_rgb": amo, "gt_seg_id": clean, "gt_clutter": gt_clut_tri,
    "stem": os.path.splitext(os.path.basename(arg0_pdf_path))[0], "k_regions": k_at,
  }


def _extract_hisatlas_tiles(arg0_count, arg1_sz, arg2_rng, arg3_real_spectra, arg4_real_tex):
  """Generates exact-GT 512x512 shards from verified Hisatlas pure-vector PDFs (both pristine & heavily occluded)."""
  pdfs = sorted(glob.glob(os.path.join(HISATLAS_DIR, "**", "*.pdf"), recursive=True))
  loaded = []
  for fp in pdfs:
    if any(tok in fp.lower() for tok in _BANNED_SOURCE_TOKENS):
      continue
    res = _rasterise_hisatlas_pdf(fp, arg1_max_dim=1024)
    if res is not None:
      loaded.append(res)
  print(f"[shards] Validated {len(loaded)}/{len(pdfs)} pure-vector Hisatlas PDFs for exact-GT shard generation", flush=True)
  if not loaded:
    #Return statement
    return []

  blobs = []
  sz = int(arg1_sz)
  for idx_i in range(int(arg0_count)):
    src = loaded[idx_i % len(loaded)]
    rgb_f, amo_f, seg_f, clt_f = src["rgb"], src["amodal_rgb"], src["gt_seg_id"], src["gt_clutter"]
    ch0, cw0 = seg_f.shape[:2]
    sc = float(arg2_rng.uniform(0.75, 1.30))
    nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
    rgb_r = cv2.resize(rgb_f, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)
    amo_r = cv2.resize(amo_f, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)
    seg_r = cv2.resize(seg_f.astype(np.int32), (nw, nh), interpolation=cv2.INTER_NEAREST)
    clt_r = cv2.resize(clt_f.astype(np.uint8), (nw, nh), interpolation=cv2.INTER_NEAREST) > 0
    y0 = int(arg2_rng.integers(0, max(1, nh - sz + 1)))
    x0 = int(arg2_rng.integers(0, max(1, nw - sz + 1)))
    obs_c = rgb_r[y0:y0 + sz, x0:x0 + sz].copy()
    amo_c = amo_r[y0:y0 + sz, x0:x0 + sz].copy()
    seg_c = seg_r[y0:y0 + sz, x0:x0 + sz].copy()
    clt_c = clt_r[y0:y0 + sz, x0:x0 + sz].copy()
    if len(np.unique(seg_c)) < 4:
      continue
    if idx_i % 2 == 0:
      gt_e, gt_i, gt_l, gt_a = compute_intent_gt_targets(seg_c, arg1_afm_radius=10.0)
      tile = {
        "obs_rgb": obs_c, "clean_rgb": amo_c, "gt_edge": gt_e, "gt_int_edge": gt_i,
        "gt_land": gt_l, "gt_afm": gt_a, "gt_z3": (clt_c.astype(np.uint8) * 255),
        "gt_pt": np.zeros((sz, sz), dtype=np.uint8), "gt_face_id": np.clip(seg_c, 0, 65535).astype(np.uint16),
        "typology_id": 0, "modality_id": 0,
      }
    else:
      typ = int(arg2_rng.choice([1, 2, 3, 4, 5]))
      tile = stylise_vector_tile(seg_c, typ, arg2_rng, arg3_real_spectra, arg4_real_tex, arg5_base_clean_rgb=amo_c)
    tile["source_kind"] = "hisatlas_pdf"
    tile["source_name"] = str(src["stem"])
    blobs.append(_pack_shard(tile))
  #Return statement
  return blobs


def build_lmdb_shards(arg0_lmdb_path=DEFAULT_LMDB_PATH, arg1_n_cliopatria=840, arg2_n_svg=540, arg3_n_hisatlas=540, arg4_sz=512):
  """Builds the complete offline multi-projection + SVG + Hisatlas LMDB training shard store."""
  t0 = time.perf_counter()
  os.makedirs(os.path.dirname(arg0_lmdb_path), exist_ok=True)
  rng = np.random.default_rng(15092026)

  spectra, texs = _harvest_real_preserves_spectra(arg0_max_plates=14)
  print(f"[shards] Harvested {len(spectra)} real preserves/ FDA spectra & relief textures", flush=True)

  blobs_svg = _extract_svg_train_tiles(arg2_n_svg, arg4_sz, rng, spectra, texs)
  blobs_his = _extract_hisatlas_tiles(arg3_n_hisatlas, arg4_sz, rng, spectra, texs)
  blobs_cli = _reproject_cliopatria_tiles(arg1_n_cliopatria, arg4_sz, rng, spectra, texs)

  all_blobs = blobs_svg + blobs_his + blobs_cli
  rng.shuffle(all_blobs)
  print(f"[shards] Writing {len(all_blobs)} total shards (SVG={len(blobs_svg)}, Hisatlas={len(blobs_his)}, Cliopatria={len(blobs_cli)}) -> {arg0_lmdb_path}", flush=True)

  env = lmdb.open(arg0_lmdb_path, map_size=int(6e9))
  with env.begin(write=True) as txn:
    txn.put(b"__meta__", json.dumps({
      "count": len(all_blobs),
      "size": int(arg4_sz),
      "n_svg": len(blobs_svg),
      "n_hisatlas": len(blobs_his),
      "n_cliopatria": len(blobs_cli),
    }).encode("utf-8"))
    for idx_b, blob in enumerate(all_blobs):
      txn.put(f"{idx_b:06d}".encode("ascii"), blob)
  env.sync()
  env.close()
  dt = time.perf_counter() - t0
  print(f"[shards] Built LMDB ({len(all_blobs)} shards) in {dt:.1f}s!", flush=True)
  #Return statement
  return {"count": len(all_blobs), "elapsed_sec": round(dt, 1), "path": arg0_lmdb_path}


class PinnedCUDAStreamPrefetcher:
  """Zero-spawn Windows PyTorch 2.5 async LMDB batch prefetcher overlapping CPU unpack with CUDA H2D transfer."""

  def __init__(self, arg0_lmdb_path, arg1_batch_size=8, arg2_dev="cuda", arg3_shuffle=True, arg4_seed=1509):
    self.lmdb_path = str(arg0_lmdb_path)
    self.batch_size = max(1, int(arg1_batch_size))
    self.dev = torch.device(arg2_dev)
    self.shuffle = bool(arg3_shuffle)
    self.rng = np.random.default_rng(int(arg4_seed))
    self.env = lmdb.open(self.lmdb_path, readonly=True, lock=False, readahead=False, meminit=False)
    with self.env.begin(write=False) as txn:
      meta = json.loads(txn.get(b"__meta__").decode("utf-8"))
    self.count = int(meta["count"])
    self.sz = int(meta["size"])
    self.stream = torch.cuda.Stream(device=self.dev) if self.dev.type == "cuda" else None

  def __len__(self):
    return self.count // self.batch_size

  def _fetch_batch_cpu(self, arg0_indices):
    bs, sz = len(arg0_indices), self.sz
    obs = np.empty((bs, 3, sz, sz), dtype=np.uint8)
    cln = np.empty((bs, 3, sz, sz), dtype=np.uint8)
    edg = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    ied = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    lnd = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    afm = np.empty((bs, 2, sz, sz), dtype=np.int8)
    z3m = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    pth = np.empty((bs, 1, sz, sz), dtype=np.uint8)
    typ = np.empty((bs,), dtype=np.int64)
    mod = np.empty((bs,), dtype=np.int64)
    with self.env.begin(write=False) as txn:
      for bi, idx_k in enumerate(arg0_indices):
        d = unpack_shard(txn.get(f"{int(idx_k):06d}".encode("ascii")), self.sz)
        obs[bi] = d["obs_rgb"].transpose(2, 0, 1)
        cln[bi] = d["clean_rgb"].transpose(2, 0, 1)
        edg[bi, 0] = d["gt_edge"]
        ied[bi, 0] = d["gt_int_edge"]
        lnd[bi, 0] = d["gt_land"]
        afm[bi] = d["gt_afm"]
        z3m[bi, 0] = d["gt_z3"]
        pth[bi, 0] = d["gt_pt"]
        typ[bi] = d["typology_id"]
        mod[bi] = d["modality_id"]
    #Return statement
    return {
      "obs_u8": torch.from_numpy(obs).pin_memory(),
      "clean_u8": torch.from_numpy(cln).pin_memory(),
      "edge_u8": torch.from_numpy(edg).pin_memory(),
      "int_edge_u8": torch.from_numpy(ied).pin_memory(),
      "land_u8": torch.from_numpy(lnd).pin_memory(),
      "afm_i8": torch.from_numpy(afm).pin_memory(),
      "z3_u8": torch.from_numpy(z3m).pin_memory(),
      "pt_u8": torch.from_numpy(pth).pin_memory(),
      "typ": torch.from_numpy(typ).pin_memory(),
      "mod": torch.from_numpy(mod).pin_memory(),
    }

  def _to_gpu(self, arg0_cpu_batch):
    dev = self.dev
    out = {}
    if self.stream is not None:
      with torch.cuda.stream(self.stream):
        out["obs"] = arg0_cpu_batch["obs_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["clean"] = arg0_cpu_batch["clean_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["edge"] = arg0_cpu_batch["edge_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["int_edge"] = arg0_cpu_batch["int_edge_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["land"] = arg0_cpu_batch["land_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["afm"] = arg0_cpu_batch["afm_i8"].to(dev, non_blocking=True).float() * (1.0 / 127.0)
        out["z3"] = arg0_cpu_batch["z3_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["pt"] = arg0_cpu_batch["pt_u8"].to(dev, non_blocking=True).float() * (1.0 / 255.0)
        out["typ"] = arg0_cpu_batch["typ"].to(dev, non_blocking=True)
        out["mod"] = arg0_cpu_batch["mod"].to(dev, non_blocking=True)
    else:
      out["obs"] = arg0_cpu_batch["obs_u8"].float() * (1.0 / 255.0)
      out["clean"] = arg0_cpu_batch["clean_u8"].float() * (1.0 / 255.0)
      out["edge"] = arg0_cpu_batch["edge_u8"].float() * (1.0 / 255.0)
      out["int_edge"] = arg0_cpu_batch["int_edge_u8"].float() * (1.0 / 255.0)
      out["land"] = arg0_cpu_batch["land_u8"].float() * (1.0 / 255.0)
      out["afm"] = arg0_cpu_batch["afm_i8"].float() * (1.0 / 127.0)
      out["z3"] = arg0_cpu_batch["z3_u8"].float() * (1.0 / 255.0)
      out["pt"] = arg0_cpu_batch["pt_u8"].float() * (1.0 / 255.0)
      out["typ"] = arg0_cpu_batch["typ"]
      out["mod"] = arg0_cpu_batch["mod"]
    #Return statement
    return out

  def __iter__(self):
    order = np.arange(self.count, dtype=np.int64)
    if self.shuffle:
      self.rng.shuffle(order)
    n_batches = self.count // self.batch_size
    if n_batches == 0:
      return
    #1-batch background CPU unpack thread overlapped with CUDA compute
    next_box = [None]

    def _bg_load(idx_slice):
      next_box[0] = self._fetch_batch_cpu(idx_slice)

    th = threading.Thread(target=_bg_load, args=(order[0:self.batch_size],))
    th.start()
    for bi in range(n_batches):
      th.join()
      cur_cpu = next_box[0]
      if bi + 1 < n_batches:
        s0 = (bi + 1) * self.batch_size
        th = threading.Thread(target=_bg_load, args=(order[s0:s0 + self.batch_size],))
        th.start()
      gpu_b = self._to_gpu(cur_cpu)
      if self.stream is not None:
        torch.cuda.current_stream(self.dev).wait_stream(self.stream)
      yield gpu_b

  def close(self):
    if self.env is not None:
      self.env.close()
      self.env = None


if __name__ == "__main__":
  build_lmdb_shards()

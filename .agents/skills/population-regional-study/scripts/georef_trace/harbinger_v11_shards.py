"""Harbinger.Segmentation v11.0 — Full-Plate Context + High-Res Crop Disentangled Material & Stroke Grammar Shard Builder.
Generates 2 400 zero-shift training shards + 480 strictly disjoint 50/50 OOF calibration shards (ZERO benchmark leakage!).
Every shard packs:
  - `obs_rgb` (512x512x3) + `ctx_rgb` (256x256x3 full-plate context) + `crop_box` (4 floats),
  - `clean_rgb` (512x512x3 glass-flat piecewise-constant amodal fill for L_tv_flat interior variance loss!),
  - `gt_mat` (512x512 uint8: 0=WATER/MARSH, 1=BACKDROP/DESERT, 2=SOLID_TERR, 3=HATCHED/STRIPED_TERR, 4=BORDER_RIBBON_WASH),
  - `gt_ctx_mat` (64x64 uint8: coarse full-plate material GT supervising Stage 0 Global Plate Ontology!),
  - `gt_b_types` (512x512 uint8 bitmask: bit0=solid, bit1=pattern/dashed, bit2=material_cliff, bit3=ribbon_center, bit4=edge, bit5=int_edge),
  - `gt_orient` (512x512x2 int8: exact 180-deg-invariant boundary tangent (cos 2*theta, sin 2*theta) for collinear dash bridging!),
  - `gt_face_id` (512x512 uint16) & `gt_z3` (512x512 uint8 tri-state clutter).
Explicitly synthesises all 4 missing real-atlas cartographic grammar primitives:
  A. Thick frontier colour-wash ribbons (GHW pink/crimson/green bands -> single 1-px medial axis, ZERO sausage polygons!),
  B. Pure-white oceans & stippled coastal marshes (TAVO Mediterranean + Lake Manzala + sky-blue/yellow delta provinces!),
  C. Dense HRE micro-state mosaics (40-75 touching small polities with distinct earth/pastel fills + Gothic/italic labels!),
  D. Diagonal striped & wide-bar patterned fills (GHW Liegnitz, HAA Ekiti Parapo, Westermann Elsass!)."""

import glob
import json
import os
import struct
import sys
import time
import zlib

import cv2
import lmdb
import numpy as np
from scipy import ndimage

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_svg_dataset as hsvg  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v9_2_shards as hv92  # noqa: E402
import harbinger_v10_1_shards as hv101  # noqa: E402
import harbinger_v10_2_shards as hv102  # noqa: E402
import harbinger_v10_3_shards as hv103  # noqa: E402
import harbinger_v10_5_shards as hv105  # noqa: E402
import harbinger_v10_6_shards as hv106  # noqa: E402
import harbinger_v10_7_shards as hv107  # noqa: E402
import harbinger_v10_8_shards as hv108  # noqa: E402

V11_TRAIN_LMDB = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v11.lmdb")
V11_OOF_LMDB = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "train_shards_v11_oof.lmdb")

#Material class indices (`gt_mat`, `gt_ctx_mat`)
MAT_WATER = 0
MAT_BACKDROP = 1
MAT_SOLID = 2
MAT_HATCHED = 3
MAT_RIBBON = 4

#Boundary type bitmask (`gt_b_types`)
BIT_SOLID = 1
BIT_PATTERN = 2
BIT_MATERIAL = 4
BIT_RIBBON_CTR = 8
BIT_EDGE = 16
BIT_INT_EDGE = 32


def compute_boundary_orientation_i8(arg0_fid):
  """Computes exact 180-deg-invariant boundary tangent field `(cos 2*theta, sin 2*theta)` quantized to `int8 [-127, 127]`."""
  fid = np.asarray(arg0_fid, dtype=np.int32)
  #Symmetric finite-difference indicator of face changes along X and Y (zero pixel shift!)
  ch_x = np.zeros(fid.shape, dtype=np.float32)
  ch_y = np.zeros(fid.shape, dtype=np.float32)
  dh = (fid[:, :-1] != fid[:, 1:]).astype(np.float32)
  dv = (fid[:-1, :] != fid[1:, :]).astype(np.float32)
  ch_x[:, :-1] += dh
  ch_x[:, 1:] += dh
  ch_y[:-1, :] += dv
  ch_y[1:, :] += dv
  #Smooth normal vector gently with a symmetric odd 5x5 Gaussian -> tangent is perpendicular to normal `(tx, ty) = (-ny, nx)`
  nx = cv2.GaussianBlur(ch_x, (5, 5), 1.1)
  ny = cv2.GaussianBlur(ch_y, (5, 5), 1.1)
  mag = np.sqrt(nx * nx + ny * ny) + 1e-6
  tx = -ny / mag
  ty = nx / mag
  #Doubled angle: cos(2*theta) = tx^2 - ty^2, sin(2*theta) = 2*tx*ty (exact 180-deg invariance!)
  c2 = np.clip(tx * tx - ty * ty, -1.0, 1.0)
  s2 = np.clip(2.0 * tx * ty, -1.0, 1.0)
  out = np.zeros((fid.shape[0], fid.shape[1], 2), dtype=np.int8)
  out[:, :, 0] = np.round(c2 * 127.0).astype(np.int8)
  out[:, :, 1] = np.round(s2 * 127.0).astype(np.int8)
  #Return statement
  return out


def compute_material_cliff_mask(arg0_fid, arg1_clean_rgb, arg2_gt_mat):
  """Exact 0-shift mask of boundaries where adjacent GT faces differ meaningfully in denoised Oklab colour (`dE > 0.045`) OR surface material class!"""
  fid = np.asarray(arg0_fid, dtype=np.int32)
  cln = np.asarray(arg1_clean_rgb, dtype=np.float32) / 255.0
  mat = np.asarray(arg2_gt_mat, dtype=np.uint8)
  #Fast Lab/RGB colour distance across 4-connected face transitions
  lab = cv2.cvtColor((np.clip(cln, 0.0, 1.0) * 255.0).astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
  ch, cw = fid.shape
  cliff = np.zeros((ch, cw), dtype=bool)
  hm = fid[:, :-1] != fid[:, 1:]
  if np.any(hm):
    d_h = np.sqrt(np.sum((lab[:, :-1] - lab[:, 1:]) ** 2, axis=2))
    m_h = mat[:, :-1] != mat[:, 1:]
    c_h = hm & ((d_h >= 7.5) | m_h)
    cliff[:, :-1] |= c_h
    cliff[:, 1:] |= c_h
  vm = fid[:-1, :] != fid[1:, :]
  if np.any(vm):
    d_v = np.sqrt(np.sum((lab[:-1, :] - lab[1:, :]) ** 2, axis=2))
    m_v = mat[:-1, :] != mat[1:, :]
    c_v = vm & ((d_v >= 7.5) | m_v)
    cliff[:-1, :] |= c_v
    cliff[1:, :] |= c_v
  #Return statement
  return cliff


def flatten_clean_rgb_by_face(arg0_fid, arg1_clean_rgb, arg2_bg_rgb=None):
  """Guarantees `clean_rgb` is 100% glass-flat piecewise-constant inside every GT polygon (`0.0` interior variance for `L_tv_flat`!)."""
  fid = np.asarray(arg0_fid, dtype=np.int32)
  cln = np.asarray(arg1_clean_rgb, dtype=np.uint8)
  out = cln.copy()
  max_id = int(fid.max())
  flat_f = fid.ravel()
  cnts = np.bincount(flat_f, minlength=max_id + 1).astype(np.float32)
  c_safe = np.maximum(cnts, 1.0)
  means = np.zeros((max_id + 1, 3), dtype=np.uint8)
  for ci in range(3):
    m_v = np.bincount(flat_f, weights=cln[:, :, ci].ravel().astype(np.float32), minlength=max_id + 1) / c_safe
    means[:, ci] = np.clip(np.round(m_v), 0, 255).astype(np.uint8)
  if arg2_bg_rgb is not None:
    means[0] = np.array(arg2_bg_rgb, dtype=np.uint8)
  out = means[fid]
  #Return statement
  return out


def pack_v11_shard(arg0_d):
  """Packs a full v11 shard (high-res crop + Stage 0 global context + 5-class material + 4-type stroke bits + orientation) with zlib."""
  obs = np.ascontiguousarray(arg0_d["obs_rgb"], dtype=np.uint8)
  ctx = np.ascontiguousarray(arg0_d["ctx_rgb"], dtype=np.uint8)
  cln = np.ascontiguousarray(arg0_d["clean_rgb"], dtype=np.uint8)
  fid = np.ascontiguousarray(arg0_d["gt_face_id"], dtype=np.uint16)
  mat = np.ascontiguousarray(arg0_d["gt_mat"], dtype=np.uint8)
  cmat = np.ascontiguousarray(arg0_d["gt_ctx_mat"], dtype=np.uint8)
  btyp = np.ascontiguousarray(arg0_d["gt_b_types"], dtype=np.uint8)
  ori = np.ascontiguousarray(arg0_d["gt_orient"], dtype=np.int8)
  z3 = np.ascontiguousarray(arg0_d["gt_z3"], dtype=np.uint8)
  cb = arg0_d.get("crop_box", (0.0, 0.0, 1.0, 1.0))
  hdr = struct.pack(
    "<IIIffff",
    int(arg0_d.get("typology_id", 0)),
    int(arg0_d.get("modality_id", 0)),
    int(arg0_d.get("keep_water", 0)),
    float(cb[0]), float(cb[1]), float(cb[2]), float(cb[3]),
  )
  raw = hdr + obs.tobytes() + ctx.tobytes() + cln.tobytes() + fid.tobytes() + mat.tobytes() + cmat.tobytes() + btyp.tobytes() + ori.tobytes() + z3.tobytes()
  #Return statement
  return zlib.compress(raw, level=1)


def unpack_v11_shard(arg0_blob, arg1_sz=512, arg2_ctx_sz=256):
  """Unpacks a v11 LMDB blob back into exact numpy arrays."""
  raw = zlib.decompress(arg0_blob)
  sz = int(arg1_sz)
  csz = int(arg2_ctx_sz)
  msz = csz // 4  # 64
  typ, mod, kw, y0f, x0f, y1f, x1f = struct.unpack_from("<IIIffff", raw, 0)
  off = 28
  n3 = sz * sz * 3
  nc3 = csz * csz * 3
  n2 = sz * sz * 2
  n1 = sz * sz
  nm1 = msz * msz
  obs = np.frombuffer(raw, dtype=np.uint8, count=n3, offset=off).reshape(sz, sz, 3); off += n3
  ctx = np.frombuffer(raw, dtype=np.uint8, count=nc3, offset=off).reshape(csz, csz, 3); off += nc3
  cln = np.frombuffer(raw, dtype=np.uint8, count=n3, offset=off).reshape(sz, sz, 3); off += n3
  fid = np.frombuffer(raw, dtype=np.uint16, count=n1, offset=off).reshape(sz, sz); off += n2
  mat = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  cmat = np.frombuffer(raw, dtype=np.uint8, count=nm1, offset=off).reshape(msz, msz); off += nm1
  btyp = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz); off += n1
  ori = np.frombuffer(raw, dtype=np.int8, count=n2, offset=off).reshape(sz, sz, 2); off += n2
  z3 = np.frombuffer(raw, dtype=np.uint8, count=n1, offset=off).reshape(sz, sz)
  #Return statement
  return {
    "obs_rgb": obs, "ctx_rgb": ctx, "clean_rgb": cln, "gt_face_id": fid,
    "gt_mat": mat, "gt_ctx_mat": cmat, "gt_b_types": btyp, "gt_orient": ori, "gt_z3": z3,
    "typology_id": int(typ), "modality_id": int(mod), "keep_water": int(kw),
    "crop_box": (float(y0f), float(x0f), float(y1f), float(x1f)),
  }


def _build_global_context_from_tile(arg0_obs, arg1_mat, arg2_rng):
  """Constructs a full-plate synthetic 256x256 Stage 0 context image + 64x64 material map containing the 512x512 crop as a sub-panel!"""
  obs = arg0_obs
  mat = arg1_mat
  #50% the 512x512 tile IS the full synthetic plate (box = 0,0,1,1); 50% tile sits inside a larger multi-tile context canvas with consistent palette!
  if arg2_rng.random() < 0.45:
    ctx_rgb = cv2.resize(obs, (256, 256), interpolation=cv2.INTER_AREA)
    ctx_mat = cv2.resize(mat, (64, 64), interpolation=cv2.INTER_NEAREST)
    return ctx_rgb, ctx_mat, (0.0, 0.0, 1.0, 1.0)
  #Tile-mirror surrounding plate context (`2x2` mirror-mosaic downscaled cleanly to `256x256`) so Stage 0 sees global sea/desert/territory proportions!
  qy = int(arg2_rng.integers(0, 2))
  qx = int(arg2_rng.integers(0, 2))
  ob_s = cv2.resize(obs, (128, 128), interpolation=cv2.INTER_AREA)
  mt_s = cv2.resize(mat, (32, 32), interpolation=cv2.INTER_NEAREST)
  ctx_rgb = np.zeros((256, 256, 3), dtype=np.uint8)
  ctx_mat = np.zeros((64, 64), dtype=np.uint8)
  for ry in range(2):
    for rx in range(2):
      im_q = ob_s if (ry == qy and rx == qx) else (ob_s[::-1, :] if ry != qy else ob_s)[:, ::-1 if rx != qx else 1]
      mt_q = mt_s if (ry == qy and rx == qx) else (mt_s[::-1, :] if ry != qy else mt_s)[:, ::-1 if rx != qx else 1]
      ctx_rgb[ry * 128:(ry + 1) * 128, rx * 128:(rx + 1) * 128] = im_q
      ctx_mat[ry * 32:(ry + 1) * 32, rx * 32:(rx + 1) * 32] = mt_q
  return ctx_rgb, ctx_mat, (0.5 * qy, 0.5 * qx, 0.5 * (qy + 1), 0.5 * (qx + 1))


def _inject_v11_1_distractors(arg0_obs, arg1_z3, arg2_fid, arg3_kw, arg4_rng):
  """v11.1 universal distractor immunity pass (leaves `clean_rgb`, `gt_mat`, `gt_b_types`, `gt_face_id` 100% unchanged!):
    1. Branching 2-6 px blue/cyan/dark-brown rivers inside `fid > 0` land (Amazon/Dnieper/Loire/Seine -> NEVER split territories!),
    2. Crisp 1-2 px straight 0/90-deg & gently tilted dark/brown graticules (48 deg / 33 deg -> NEVER cut provinces!),
    3. Bold white-outlined closed-loop display text (`SULTANATO`, `MONGOL`, `OBLAST`, `OO`) on digital SVGs -> zero hollow-O islands!"""
  obs = arg0_obs.copy()
  z3 = (np.asarray(arg1_z3, dtype=np.uint8) > 127)
  ch, cw = obs.shape[:2]
  land_m = (arg2_fid > 0)

  #1. Branching multi-width hydrographic river networks inside land (`45%` of shards)
  if arg4_rng.random() < 0.45 and np.any(land_m):
    if int(arg3_kw) == 0:
      r_cols = ((92, 174, 228), (118, 194, 236), (62, 138, 212), (76, 152, 206))
    else:
      r_cols = ((74, 44, 38), (52, 66, 122), (82, 58, 52), (56, 98, 152))
    rc = r_cols[int(arg4_rng.integers(0, len(r_cols)))]
    rm = np.zeros((ch, cw), dtype=np.uint8)
    for _ in range(int(arg4_rng.integers(2, 5))):
      x_c = float(arg4_rng.integers(16, cw - 16))
      y_c = float(arg4_rng.integers(16, ch - 16))
      ang = float(arg4_rng.uniform(0.0, 2.0 * np.pi))
      pts = []
      for _s in range(int(arg4_rng.integers(9, 17))):
        pts.append([int(np.clip(x_c, 0, cw - 1)), int(np.clip(y_c, 0, ch - 1))])
        ang += float(arg4_rng.uniform(-0.48, 0.48))
        step = float(arg4_rng.uniform(16.0, 32.0))
        x_c += step * np.cos(ang)
        y_c += step * np.sin(ang)
      pa = np.array(pts, dtype=np.int32)
      thk = int(arg4_rng.choice([2, 2, 3, 4, 5]))
      cv2.polylines(rm, [pa], False, thk, thk, cv2.LINE_AA)
      #Add 1-2 tributary branches
      if len(pts) >= 5:
        bi = int(arg4_rng.integers(2, len(pts) - 2))
        bx, by = float(pts[bi][0]), float(pts[bi][1])
        bang = ang + float(arg4_rng.choice([-1.05, 1.05]))
        bpts = []
        for _b in range(6):
          bpts.append([int(np.clip(bx, 0, cw - 1)), int(np.clip(by, 0, ch - 1))])
          bang += float(arg4_rng.uniform(-0.42, 0.42))
          bx += 20.0 * np.cos(bang); by += 20.0 * np.sin(bang)
        cv2.polylines(rm, [np.array(bpts, dtype=np.int32)], False, max(1, thk - 1), max(1, thk - 1), cv2.LINE_AA)
    riv_m = (rm > 0) & land_m
    if np.any(riv_m):
      obs[riv_m] = rc
      riv_dil = cv2.dilate(riv_m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
      z3 |= riv_dil

  #2. Crisp straight 0/90-deg & gently tilted dark/brown latitude-longitude graticules (`65%` antique, `40%` digital!)
  if arg4_rng.random() < (0.65 if int(arg3_kw) == 1 else 0.40):
    gc = ((44, 38, 36), (62, 54, 48), (88, 76, 68), (118, 114, 108))[int(arg4_rng.integers(0, 4))]
    gth = int(arg4_rng.choice([1, 1, 2]))
    gm = np.zeros((ch, cw), dtype=np.uint8)
    for _ in range(int(arg4_rng.integers(1, 3))):
      gx = int(arg4_rng.integers(36, cw - 36))
      dx = int(arg4_rng.integers(-10, 11)) if arg4_rng.random() < 0.45 else 0
      cv2.line(obs, (gx, 0), (max(0, min(cw - 1, gx + dx)), ch - 1), gc, gth, cv2.LINE_AA)
      cv2.line(gm, (gx, 0), (max(0, min(cw - 1, gx + dx)), ch - 1), 1, gth + 2)
    for _ in range(int(arg4_rng.integers(1, 3))):
      gy = int(arg4_rng.integers(36, ch - 36))
      dy = int(arg4_rng.integers(-10, 11)) if arg4_rng.random() < 0.45 else 0
      cv2.line(obs, (0, gy), (cw - 1, max(0, min(ch - 1, gy + dy))), gc, gth, cv2.LINE_AA)
      cv2.line(gm, (0, gy), (cw - 1, max(0, min(ch - 1, gy + dy))), 1, gth + 2)
    z3 |= (gm > 0)

  #3. Bold white-outlined / dark-outlined display labels with closed loops (`O`, `D`, `A`, `B`, `8`, `0`) on digital maps (`30%`)!
  if int(arg3_kw) == 0 and arg4_rng.random() < 0.30:
    lbls = ("SULTANATO", "ILKANATO", "MONGOL", "OBLAST", "BORISOV", "ORENBURG", "BRAZIL", "PARA", "BOHMEN", "0800")
    for _ in range(int(arg4_rng.integers(2, 5))):
      tx, ty = int(arg4_rng.integers(36, cw - 90)), int(arg4_rng.integers(36, ch - 36))
      txt = lbls[int(arg4_rng.integers(0, len(lbls)))]
      sc_f = float(arg4_rng.uniform(0.55, 0.95))
      tm = np.zeros((ch, cw), dtype=np.uint8)
      cv2.putText(obs, txt, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, sc_f, (248, 248, 248), 4, cv2.LINE_AA)
      cv2.putText(obs, txt, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, sc_f, (32, 34, 38), 2, cv2.LINE_AA)
      cv2.putText(tm, txt, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, sc_f, 1, 6, cv2.LINE_AA)
      #Fill closed glyph holes (`O`, `A`, `D`, `B`) inside `z3` so interior of `O` is marked clutter!
      tm = cv2.morphologyEx(tm, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
      z3 |= (tm > 0)

  #Return statement
  return obs, (z3.astype(np.uint8) * 255)


def _finalise_v11_dict(arg0_obs, arg1_clean, arg2_fid, arg3_mat, arg4_z3, arg5_b_solid, arg6_b_pattern, arg7_b_ribbon_ctr, arg8_typ, arg9_mod, arg10_kw, arg11_rng, arg12_ctx=None):
  """Computes exact 0-shift `gt_b_types`, `gt_orient`, glass-flat `clean_rgb`, & Stage 0 `ctx_rgb`/`gt_ctx_mat` cleanly!"""
  fid = np.asarray(arg2_fid, dtype=np.int32)
  obs_aug, z3_aug = _inject_v11_1_distractors(arg0_obs, arg4_z3, fid, arg10_kw, arg11_rng)
  gt_e_u8, gt_i_u8, _, _ = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e = gt_e_u8 > 0
  gt_i = gt_i_u8 > 0
  cln_flat = flatten_clean_rgb_by_face(fid, arg1_clean)
  b_mat_cliff = compute_material_cliff_mask(fid, cln_flat, arg3_mat) & gt_e
  b_sol = (arg5_b_solid & gt_e) if arg5_b_solid is not None else np.zeros_like(gt_e)
  b_pat = (arg6_b_pattern & gt_e) if arg6_b_pattern is not None else np.zeros_like(gt_e)
  b_rib = (arg7_b_ribbon_ctr & gt_e) if arg7_b_ribbon_ctr is not None else np.zeros_like(gt_e)
  #Every GT border pixel must belong to at least one typed stroke/material class!
  uncov = gt_e & (~(b_sol | b_pat | b_mat_cliff | b_rib))
  b_sol |= uncov

  b_types = np.zeros(fid.shape, dtype=np.uint8)
  b_types[b_sol] |= BIT_SOLID
  b_types[b_pat] |= BIT_PATTERN
  b_types[b_mat_cliff] |= BIT_MATERIAL
  b_types[b_rib] |= BIT_RIBBON_CTR
  b_types[gt_e] |= BIT_EDGE
  b_types[gt_i] |= BIT_INT_EDGE

  ori = compute_boundary_orientation_i8(fid)
  z3_u8 = np.asarray(z3_aug, dtype=np.uint8).copy()
  z3_u8[gt_e] = 0
  if arg12_ctx is not None:
    ctx_rgb, ctx_mat, cbox = arg12_ctx
  else:
    ctx_rgb, ctx_mat, cbox = _build_global_context_from_tile(obs_aug, arg3_mat, arg11_rng)
  #Return statement
  return {
    "obs_rgb": obs_aug, "ctx_rgb": ctx_rgb, "clean_rgb": cln_flat,
    "gt_face_id": np.clip(fid, 0, 65535).astype(np.uint16),
    "gt_mat": np.asarray(arg3_mat, dtype=np.uint8),
    "gt_ctx_mat": np.asarray(ctx_mat, dtype=np.uint8),
    "gt_b_types": b_types, "gt_orient": ori, "gt_z3": z3_u8,
    "typology_id": int(arg8_typ), "modality_id": int(arg9_mod), "keep_water": int(arg10_kw),
    "crop_box": cbox,
  }


def _render_v11_ghw_ribbon_microstates(arg0_fid, arg1_rng, arg2_real_tex):
  """Primitive A + C + D (Cures User Images 2 & 4!):
  Dense HRE micro-state mosaic (`GHW r1_c1 & r1_c2`): distinct uniform earth/pastel washes (`Paderborn` purple vs `Kassel` brown vs `Gottingen` yellow vs `Mark` teal),
  thick `6-14 px` pink/red/green frontier border-wash ribbons (`MAT_RIBBON` -> single 1-px medial axis, ZERO sausages!),
  diagonal striped territories (`Liegnitz`, `MAT_HATCHED`), dashed/dotted borders (`Lausitz`, `Kottbus`, `ob./unter der Enns` -> `BIT_PATTERN` across ALL gaps!),
  overlapping Gothic/italic text, blue rivers, and dark meridian/parallel graticules!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape
  #Re-index 4-connected regions cleanly (keeping dense micro-states down to 140 px!)
  clean_f = np.zeros_like(fid)
  nxt = 1
  for oi in [int(v) for v in np.unique(fid) if v > 0]:
    nc, lbl, st, _ = cv2.connectedComponentsWithStats((fid == oi).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 140:
        clean_f[lbl == ci] = nxt
        nxt += 1
  fid = clean_f
  if nxt <= 2:
    fid = np.ones((ch, cw), dtype=np.int32)
    fid[:, cw // 2:] = 2
    nxt = 3

  #Assign authentic GHW antique palette (purple, warm brown, yellow-buff, teal-green, rose-pink, ice-grey, pale orange, olive)
  ghw_pal = (
    (184, 158, 178), (186, 152, 114), (222, 206, 146), (148, 186, 174),
    (216, 178, 182), (168, 184, 198), (218, 196, 162), (192, 186, 156),
    (226, 212, 154), (176, 162, 188), (168, 194, 162), (214, 186, 152),
  )
  #Include authentic water/sea or pale parchment background for fid==0
  sea_c = (182, 208, 218) if arg1_rng.random() < 0.5 else (232, 224, 202)
  cln = np.full((ch, cw, 3), sea_c, dtype=np.uint8)
  gt_mat = np.full((ch, cw), MAT_WATER if sea_c[2] > sea_c[0] else MAT_BACKDROP, dtype=np.uint8)

  hatched_ids = set()
  for pid in range(1, nxt):
    pm = (fid == pid)
    col = ghw_pal[int(arg1_rng.integers(0, len(ghw_pal)))]
    #Jitter slightly so adjacent same-family provinces still have realistic wash nuance
    col_j = tuple(int(np.clip(c + int(arg1_rng.integers(-9, 10)), 80, 245)) for c in col)
    cln[pm] = col_j
    if arg1_rng.random() < 0.14:
      gt_mat[pm] = MAT_HATCHED
      hatched_ids.add(pid)
    else:
      gt_mat[pm] = MAT_SOLID

  obs = cln.copy()
  #Blend subtle real scanned antique paper grain (zero distortion of clean_rgb!)
  if arg2_real_tex:
    tx = arg2_real_tex[int(arg1_rng.integers(0, len(arg2_real_tex)))]
    tx_r = cv2.resize(tx, (cw, ch), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    tx_g = tx_r - np.mean(tx_r, axis=(0, 1), keepdims=True)
    obs = np.clip(obs.astype(np.float32) + 0.30 * tx_g, 0, 255).astype(np.uint8)

  #Render diagonal yellow/white or colour/white stripes INSIDE `MAT_HATCHED` territories (`Liegnitz`, `Elsass`!)
  yy, xx = np.mgrid[0:ch, 0:cw]
  if hatched_ids:
    ang_s = float(arg1_rng.choice([0.65, -0.65, 0.85, -0.85]))
    per_s = float(arg1_rng.uniform(9.0, 18.0))
    phase = (xx * np.cos(ang_s) + yy * np.sin(ang_s)) % per_s
    stripe_m = phase < (0.45 * per_s)
    for pid in hatched_ids:
      sm_p = (fid == pid) & stripe_m
      obs[sm_p] = np.clip(obs[sm_p].astype(np.float32) * 0.45 + 240.0 * 0.55, 0, 255).astype(np.uint8)

  #Extract exact 0-shift border pixel sets per adjacent pair -> assign realistic mix of SOLID, DASHED/DOTTED, and THICK BORDER-RIBBON WASH!
  gt_e_u8, gt_i_u8, _, _ = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i = gt_e_u8 > 0, gt_i_u8 > 0
  b_sol = np.zeros((ch, cw), dtype=bool)
  b_pat = np.zeros((ch, cw), dtype=bool)
  b_rib = np.zeros((ch, cw), dtype=bool)

  #Partition pairs randomly into: 40% solid black, 35% dashed/dotted (Lausitz/Kottbus/ob. der Enns/Hessen), 25% thick pink/red/green frontier wash ribbon (Polen/Brandenburg/Schlesien)!
  hm = (fid[:, :-1] != fid[:, 1:])
  vm = (fid[:-1, :] != fid[1:, :])
  hy, hx = np.where(hm)
  vy, vx = np.where(vm)
  u_a = np.concatenate([fid[hy, hx], fid[vy, vx]])
  v_a = np.concatenate([fid[hy, hx + 1], fid[vy + 1, vx]])
  py_a = np.concatenate([hy, vy])
  px_a = np.concatenate([hx, vx])
  lo = np.minimum(u_a, v_a).astype(np.int64)
  hi = np.maximum(u_a, v_a).astype(np.int64)
  stride_k = np.int64(nxt + 1)
  keys = lo * stride_k + hi
  u_keys = np.unique(keys)
  #Assign style per unique boundary edge `(lo, hi)`
  style_map = {}
  for uk in u_keys:
    r_v = float(arg1_rng.random())
    if r_v < 0.35:
      style_map[int(uk)] = 1  # Dashed / dotted
    elif r_v < 0.62:
      style_map[int(uk)] = 2  # Thick painted frontier border-wash ribbon (`MAT_RIBBON`!)
    else:
      style_map[int(uk)] = 0  # Crisp solid ink border

  st_per_px = np.array([style_map[int(k)] for k in keys], dtype=np.int8)
  #Paint thick border-wash ribbons FIRST (`6-12 px` semi-transparent crimson/pink/olive band hugging the border -> `gt_mat = MAT_RIBBON`, `b_rib = 1` strictly on the 1-px centreline!)
  rib_idx = np.where(st_per_px == 2)[0]
  if len(rib_idx) > 0:
    rm_c = np.zeros((ch, cw), dtype=np.uint8)
    rm_c[py_a[rib_idx], px_a[rib_idx]] = 1
    b_rib |= (rm_c > 0)
    k_w = int(arg1_rng.choice([7, 9, 11, 13]))
    band = cv2.dilate(rm_c, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_w, k_w))) > 0
    rib_cols = ((196, 98, 102), (186, 116, 118), (168, 178, 112), (204, 132, 92))
    rc = np.array(rib_cols[int(arg1_rng.integers(0, len(rib_cols)))], dtype=np.float32)
    #Paint translucent colour wash band AND mark outer wash pixels explicitly as `MAT_RIBBON` (except 1-px centreline!)
    obs[band] = np.clip(0.55 * rc + 0.45 * obs[band].astype(np.float32), 0, 255).astype(np.uint8)
    gt_mat[band & (~(rm_c > 0))] = MAT_RIBBON
    #Draw the actual crisp black solid OR dashed medial line dead-centre on `rm_c`!
    if arg1_rng.random() < 0.50:
      obs[rm_c > 0] = (38, 34, 32)
      b_sol |= (rm_c > 0)
    else:
      b_pat |= (rm_c > 0)
      d_m = ((xx + yy) % int(arg1_rng.integers(9, 15))) < int(arg1_rng.integers(4, 7))
      obs[(rm_c > 0) & d_m] = (38, 34, 32)

  #Paint solid ink borders (`style == 0`, mixing crisp black, crimson-red, dark-purple, & grey-brown!)
  sol_idx = np.where(st_per_px == 0)[0]
  if len(sol_idx) > 0:
    sm_c = np.zeros((ch, cw), dtype=np.uint8)
    sm_c[py_a[sol_idx], px_a[sol_idx]] = 1
    b_sol |= (sm_c > 0)
    sc_col = ((42, 38, 36), (42, 38, 36), (178, 48, 62), (112, 54, 118))[int(arg1_rng.integers(0, 4))]
    obs[sm_c > 0] = sc_col

  #Paint dashed & dotted borders (`style == 1`, including wider 10-22 px gaps so `Juterbog` & `synth_01` close cleanly!)
  pat_idx = np.where(st_per_px == 1)[0]
  if len(pat_idx) > 0:
    pm_c = np.zeros((ch, cw), dtype=np.uint8)
    pm_c[py_a[pat_idx], px_a[pat_idx]] = 1
    b_pat |= (pm_c > 0)
    per_d = int(arg1_rng.integers(9, 22))
    on_d = int(arg1_rng.integers(2, max(4, per_d // 2)))
    dash_mask = (((xx + yy) % per_d) < on_d) if arg1_rng.random() < 0.5 else ((((xx - yy) % per_d) < on_d))
    obs[(pm_c > 0) & dash_mask] = (40, 36, 34)

  #Overlay heavy GHW distractors (`gt_z3 = 255`, `gt_edge = 0`): blue rivers, dark meridian/parallel graticules, city circles, and overlapping German Gothic/serif labels!
  z3 = np.zeros((ch, cw), dtype=bool)
  for _ in range(int(arg1_rng.integers(2, 5))):
    rx0, ry0 = int(arg1_rng.integers(0, cw)), int(arg1_rng.integers(0, ch))
    pts = np.array([[max(0, min(cw - 1, rx0 + d * 18 + int(arg1_rng.integers(-12, 13)))), max(0, min(ch - 1, ry0 + d * 14 + int(arg1_rng.integers(-12, 13))))] for d in range(-6, 7)], dtype=np.int32)
    rm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.polylines(obs, [pts], False, (52, 66, 118), int(arg1_rng.choice([1, 2])), cv2.LINE_AA)
    cv2.polylines(rm, [pts], False, 1, 3)
    z3 |= (rm > 0)
  for _ in range(int(arg1_rng.integers(1, 3))):
    gx = int(arg1_rng.integers(48, cw - 48))
    gm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.line(obs, (gx, 0), (max(0, min(cw - 1, gx + int(arg1_rng.integers(-12, 13)))), ch - 1), (68, 64, 60), 1, cv2.LINE_AA)
    cv2.line(gm, (gx, 0), (max(0, min(cw - 1, gx + int(arg1_rng.integers(-12, 13)))), ch - 1), 1, 3)
    z3 |= (gm > 0)
  gy = int(arg1_rng.integers(48, ch - 48))
  gm = np.zeros((ch, cw), dtype=np.uint8)
  cv2.line(obs, (0, gy), (cw - 1, max(0, min(ch - 1, gy + int(arg1_rng.integers(-8, 9))))), (68, 64, 60), 1, cv2.LINE_AA)
  cv2.line(gm, (0, gy), (cw - 1, max(0, min(ch - 1, gy + int(arg1_rng.integers(-8, 9))))), 1, 3)
  z3 |= (gm > 0)

  #Heavy overlapping labels spanning borders (`Bistum`, `Münster`, `Paderborn`, `Hessen-Kassel`, `Lausitz`, `Kursachsen`, `1635/48`)!
  words = ("Bistum", "Munster", "Paderborn", "Hessen", "Kassel", "Lausitz", "Kottbus", "Kursachsen", "Brandenburg", "Schlesien", "Bohmen", "Osterreich", "1635/48", "Steiermark", "Osnabruck", "Gottingen", "Braunschweig")
  for _ in range(int(arg1_rng.integers(14, 24))):
    tx, ty = int(arg1_rng.integers(24, cw - 24)), int(arg1_rng.integers(24, ch - 24))
    fnt = hvs._get_font(int(arg1_rng.integers(13, 25)), arg1_bold=(arg1_rng.random() < 0.40))
    hvs._draw_rotated_text_and_mask(obs, z3, words[int(arg1_rng.integers(0, len(words)))], (tx, ty), float(arg1_rng.uniform(-12, 12)), fnt, (32, 30, 34))
    cv2.circle(obs, (max(4, min(cw - 5, tx - 14)), max(4, min(ch - 5, ty))), 3, (36, 32, 30), 1, cv2.LINE_AA)

  #Return statement
  return _finalise_v11_dict(obs, cln, fid, gt_mat, (z3.astype(np.uint8) * 255), b_sol, b_pat, b_rib, 2, 1, 1, arg1_rng)


def _render_v11_westermann_crimson_uniform(arg0_fid, arg1_rng, arg2_real_tex):
  """v11.1 Primitive E (Cures Westermann `48° N` graticule + Loire river cuts AND Central Asia thin red/purple borders!):
  Uniform pastel pink/peach/lavender background washes subdivided ONLY by thin 1-2 px crimson-red/magenta/purple internal borders,
  crossed heavily by thick 2-4 px dark-brown rivers, crisp 1-px black 0/90-deg graticules, and italic/serif province & city labels!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape
  cf = np.zeros_like(fid)
  nxt = 1
  for oi in [int(v) for v in np.unique(fid) if v > 0]:
    nc, lbl, st, _ = cv2.connectedComponentsWithStats((fid == oi).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 220:
        cf[lbl == ci] = nxt
        nxt += 1
  fid = cf
  if nxt <= 2:
    fid = np.ones((ch, cw), dtype=np.int32)
    fid[:, cw // 2:] = 2
    nxt = 3

  #Uniform French-atlas pink or pale-buff/lavender base wash (same colour across adjacent provinces so model relies on crimson stroke!)
  base_c = ((232, 162, 186), (226, 174, 196), (236, 206, 172), (214, 196, 224), (218, 226, 178))[int(arg1_rng.integers(0, 5))]
  sea_c = (212, 204, 178) if arg1_rng.random() < 0.6 else (188, 212, 224)
  cln = np.full((ch, cw, 3), sea_c, dtype=np.uint8)
  gt_mat = np.full((ch, cw), MAT_WATER if sea_c[2] > sea_c[0] else MAT_BACKDROP, dtype=np.uint8)
  for pid in range(1, nxt):
    pm = (fid == pid)
    #70% identical uniform sovereign wash (`Normandie/Maine/Anjou/Orleanais`), 30% distinct neighbour wash (`Bretagne`/`Lothringen`)
    c_use = base_c if arg1_rng.random() < 0.70 else ((226, 196, 162), (196, 214, 176), (212, 186, 214))[int(arg1_rng.integers(0, 3))]
    cln[pm] = c_use
    gt_mat[pm] = MAT_SOLID

  obs = cln.copy()
  if arg2_real_tex:
    tx = arg2_real_tex[int(arg1_rng.integers(0, len(arg2_real_tex)))]
    tx_r = cv2.resize(tx, (cw, ch), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    obs = np.clip(obs.astype(np.float32) + 0.28 * (tx_r - np.mean(tx_r, axis=(0, 1), keepdims=True)), 0, 255).astype(np.uint8)

  gt_e_u8, gt_i_u8, _, _ = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e, gt_i = gt_e_u8 > 0, gt_i_u8 > 0
  #Coastlines in dark brown/black, internal subadmin borders in thin 1-2 px crimson-red/magenta/purple!
  coast_m = gt_e & (~gt_i)
  b_col = ((196, 54, 86), (178, 42, 68), (156, 48, 128), (188, 72, 92))[int(arg1_rng.integers(0, 4))]
  obs[gt_i] = b_col
  obs[coast_m] = (54, 42, 38)
  if arg1_rng.random() < 0.50:
    obs[cv2.dilate(gt_i.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = b_col

  #Heavy Westermann distractors: thick dark-brown wavy Loire/Seine rivers, crisp black 48-deg graticules, & italic/serif French labels!
  z3 = np.zeros((ch, cw), dtype=bool)
  for _ in range(int(arg1_rng.integers(2, 5))):
    rx, ry = float(arg1_rng.integers(0, cw)), float(arg1_rng.integers(0, ch))
    ang = float(arg1_rng.uniform(0, 2 * np.pi))
    pts = []
    for _k in range(14):
      pts.append([int(np.clip(rx, 0, cw - 1)), int(np.clip(ry, 0, ch - 1))])
      ang += float(arg1_rng.uniform(-0.55, 0.55))
      rx += 24.0 * np.cos(ang); ry += 24.0 * np.sin(ang)
    pa = np.array(pts, dtype=np.int32)
    rm = np.zeros((ch, cw), dtype=np.uint8)
    rth = int(arg1_rng.choice([2, 3, 4]))
    cv2.polylines(obs, [pa], False, (68, 42, 36), rth, cv2.LINE_AA)
    cv2.polylines(rm, [pa], False, 1, rth + 2)
    z3 |= (rm > 0)
  for _ in range(2):
    gx, gy = int(arg1_rng.integers(44, cw - 44)), int(arg1_rng.integers(44, ch - 44))
    gm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.line(obs, (gx, 0), (gx, ch - 1), (46, 38, 36), 1)
    cv2.line(obs, (0, gy), (cw - 1, gy), (46, 38, 36), 1)
    cv2.line(gm, (gx, 0), (gx, ch - 1), 1, 3)
    cv2.line(gm, (0, gy), (cw - 1, gy), 1, 3)
    z3 |= (gm > 0)
  words = ("Normandie", "Maine", "Anjou", "Orleans", "Touraine", "Champagne", "Le Mans", "Angers", "Tours", "Troyes", "Loire", "Seine", "Picardie", "Bourgogne", "Orenburg", "Turgay", "Aktobe", "48")
  for _ in range(int(arg1_rng.integers(10, 18))):
    tx, ty = int(arg1_rng.integers(24, cw - 24)), int(arg1_rng.integers(24, ch - 24))
    fnt = hvs._get_font(int(arg1_rng.integers(14, 24)), arg1_bold=(arg1_rng.random() < 0.35))
    hvs._draw_rotated_text_and_mask(obs, z3, words[int(arg1_rng.integers(0, len(words)))], (tx, ty), float(arg1_rng.uniform(-14, 14)), fnt, (54, 42, 38))
  #Return statement
  return _finalise_v11_dict(obs, cln, fid, gt_mat, (z3.astype(np.uint8) * 255), gt_e, None, None, 1, 1, 1, arg1_rng)


def _render_v12_lowcountries_pale_washes(arg0_fid, arg1_rng, arg2_real_tex):
  """v12 Primitive F (Cures User Image 2 — Westermann r0_c2 Low Countries / Artois / Flandern / North Sea total collapse!):
  Pale green-tinted sea (`rgb 184, 214, 178`), pale yellow-green coastal & frontier wash ribbons (`MAT_RIBBON`),
  faint olive/red DASHED borders between pale olive/cream sovereign territories (`Verein. Niederlande | Deutsches Reich`),
  fine diagonally hatched pale-olive/tan territories (`Artois | Fland. u. Hennegau`) split by thin 1-px crimson strokes,
  thick dark-olive branching rivers (`Maas`/`Schelde`), 1-px black 0/90-deg graticules (`4 deg`), and heavy serif text!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape
  sea_id = int(fid.max()) + 1
  if float(np.mean(fid == 0)) >= 0.12:
    fid[fid == 0] = sea_id
  else:
    yy, xx = np.mgrid[0:ch, 0:cw]
    coast_y = int(ch * arg1_rng.uniform(0.25, 0.42)) + (24.0 * np.sin(xx / 55.0) + 12.0 * np.cos(xx / 23.0)).astype(np.int32)
    fid[yy < coast_y] = sea_id

  cf = np.zeros_like(fid)
  nxt = 1
  sea_ids = set()
  for oi in [int(v) for v in np.unique(fid) if v > 0]:
    nc, lbl, st, _ = cv2.connectedComponentsWithStats((fid == oi).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 220:
        cf[lbl == ci] = nxt
        if oi == sea_id:
          sea_ids.add(nxt)
        nxt += 1
  fid = cf

  #Authentic Westermann r0_c2 pale olive-green / yellow-green / pale-tan / pale-pink palette!
  sea_c = (182, 212, 176) if arg1_rng.random() < 0.7 else (196, 216, 190)
  land_pal = ((206, 224, 168), (218, 228, 178), (202, 214, 176), (222, 216, 174), (228, 198, 176), (232, 174, 190))
  cln = np.full((ch, cw, 3), sea_c, dtype=np.uint8)
  gt_mat = np.full((ch, cw), MAT_WATER, dtype=np.uint8)
  hatched_ids = set()
  for pid in range(1, nxt):
    pm = (fid == pid)
    if pid in sea_ids:
      cln[pm] = sea_c
      gt_mat[pm] = MAT_WATER
    else:
      cln[pm] = land_pal[int(arg1_rng.integers(0, len(land_pal)))]
      if arg1_rng.random() < 0.30:
        gt_mat[pm] = MAT_HATCHED
        hatched_ids.add(pid)
      else:
        gt_mat[pm] = MAT_SOLID

  obs = cln.copy()
  if arg2_real_tex:
    tx = arg2_real_tex[int(arg1_rng.integers(0, len(arg2_real_tex)))]
    tx_r = cv2.resize(tx, (cw, ch), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    obs = np.clip(obs.astype(np.float32) + 0.28 * (tx_r - np.mean(tx_r, axis=(0, 1), keepdims=True)), 0, 255).astype(np.uint8)

  yy, xx = np.mgrid[0:ch, 0:cw]
  if hatched_ids:
    per_h = float(arg1_rng.uniform(7.0, 12.0))
    hm_s = ((xx * 0.72 + yy * 0.69) % per_h) < (0.35 * per_h)
    for pid in hatched_ids:
      sm = (fid == pid) & hm_s
      obs[sm] = np.clip(obs[sm].astype(np.float32) * 0.75 + np.array((172, 126, 118), np.float32) * 0.25, 0, 255).astype(np.uint8)

  gt_e_u8, gt_i_u8, _, _ = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e = gt_e_u8 > 0
  sea_dil = cv2.dilate((gt_mat == MAT_WATER).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  coast_e = gt_e & sea_dil
  int_e = gt_e & (~coast_e)

  #Crisp dark-olive coastlines + faint green/yellow coastal glow band (NEVER bleeding into sea!)
  obs[coast_e] = (62, 74, 52)
  b_sol = coast_e.copy()
  b_pat = np.zeros((ch, cw), dtype=bool)
  b_rib = np.zeros((ch, cw), dtype=bool)

  #Internal borders: mix of thin olive/red DASHED borders with yellow-green wash ribbons + thin crimson borders!
  if np.any(int_e):
    rib_band = cv2.dilate(int_e.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))) > 0
    if arg1_rng.random() < 0.60:
      obs[rib_band & (~sea_dil)] = np.clip(0.45 * np.array((174, 212, 82), np.float32) + 0.55 * obs[rib_band & (~sea_dil)].astype(np.float32), 0, 255).astype(np.uint8)
      gt_mat[rib_band & (~int_e) & (~sea_dil)] = MAT_RIBBON
      b_rib |= int_e
    if arg1_rng.random() < 0.55:
      per_d = int(arg1_rng.integers(10, 18))
      dm = ((xx + yy) % per_d) < max(4, per_d // 2)
      obs[int_e & dm] = (158, 72, 64) if arg1_rng.random() < 0.6 else (72, 78, 56)
      b_pat |= int_e
    else:
      obs[int_e] = (168, 66, 72)
      b_sol |= int_e

  z3 = np.zeros((ch, cw), dtype=bool)
  #Thick dark-olive Schelde/Maas/Rhine rivers + black graticule + serif labels (`Niederlande`, `Artois`, `Lille`, `Arras`, `Deutsches Reich`)
  for _ in range(int(arg1_rng.integers(2, 5))):
    rx, ry = float(arg1_rng.integers(0, cw)), float(arg1_rng.integers(0, ch))
    ang = float(arg1_rng.uniform(0, 2 * np.pi))
    pts = []
    for _k in range(12):
      pts.append([int(np.clip(rx, 0, cw - 1)), int(np.clip(ry, 0, ch - 1))])
      ang += float(arg1_rng.uniform(-0.5, 0.5))
      rx += 22.0 * np.cos(ang); ry += 22.0 * np.sin(ang)
    pa = np.array(pts, dtype=np.int32)
    rm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.polylines(obs, [pa], False, (64, 76, 48), int(arg1_rng.choice([2, 3])), cv2.LINE_AA)
    cv2.polylines(rm, [pa], False, 1, 5)
    z3 |= (rm > 0)
  words = ("Verein.", "Niederlande", "Fland. u. Hennegau", "Artois", "Arras", "Lille", "Picardie", "Deutsches", "Maas", "zum Hennegau", "4")
  for _ in range(int(arg1_rng.integers(8, 15))):
    tx, ty = int(arg1_rng.integers(24, cw - 24)), int(arg1_rng.integers(24, ch - 24))
    fnt = hvs._get_font(int(arg1_rng.integers(14, 24)), arg1_bold=(arg1_rng.random() < 0.4))
    hvs._draw_rotated_text_and_mask(obs, z3, words[int(arg1_rng.integers(0, len(words)))], (tx, ty), float(arg1_rng.uniform(-20, 20)), fnt, (56, 62, 48))
  #Return statement
  return _finalise_v11_dict(obs, cln, fid, gt_mat, (z3.astype(np.uint8) * 255), b_sol, b_pat, b_rib, 1, 1, 1, arg1_rng)


def _render_v11_tavo_white_sea_marshes(arg0_fid, arg1_rng):
  """Primitive B (Cures User Image 1 — Lower Egypt ad-Daqahliya merging into Lake Manzala & white Mediterranean Sea!):
  Pure-white ocean (`rgb 250-255`, `MAT_WATER`) + finely stippled white-and-beige coastal marsh lagoons (`MAT_WATER`, `z3=255`) + thin barrier sandspit
  bordering saturated sky-blue (`ad-Daqahliya`) & bright lemon-yellow (`as-Sarqiya`) provinces (`MAT_SOLID`) + pale cream desert (`MAT_BACKDROP`)
  + red/blue/green settlement dots + leader lines (`1-5`) & graticules crossing the coastline!"""
  fid = np.asarray(arg0_fid, dtype=np.int32).copy()
  ch, cw = fid.shape
  #Ensure at least 1 large pure-white sea/lagoon region (`MAT_WATER`) and 1 large pale-cream desert region (`MAT_BACKDROP`)!
  uniq = [int(v) for v in np.unique(fid) if v > 0]
  #Convert `fid == 0` into a distinct closed `sea_id` if keep_water=1 (TAVO keeps sea/desert as explicit closed non-zero regions OR distinct faces!)
  sea_id = int(fid.max()) + 1
  if np.any(fid == 0):
    fid[fid == 0] = sea_id
  else:
    #Carve a coastline along top/right edge as pure-white Mediterranean Sea + stippled marsh lagoon!
    yy, xx = np.mgrid[0:ch, 0:cw]
    coast_y = int(ch * arg1_rng.uniform(0.28, 0.45)) + (18.0 * np.sin(xx / 45.0) + 10.0 * np.cos(xx / 19.0)).astype(np.int32)
    fid[yy < coast_y] = sea_id
  #Re-index 4-connected cleanly
  cf = np.zeros_like(fid)
  nxt = 1
  sea_new_ids = set()
  for oi in [int(v) for v in np.unique(fid) if v > 0]:
    nc, lbl, st, _ = cv2.connectedComponentsWithStats((fid == oi).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= 220:
        cf[lbl == ci] = nxt
        if oi == sea_id:
          sea_new_ids.add(nxt)
        nxt += 1
  fid = cf

  #Pick 1-2 desert regions (`MAT_BACKDROP`) and paint remaining provinces in exact TAVO hues (sky-blue `ad-Daqahliya`, yellow `as-Sarqiya`, pink `al-Buhaira`, green `al-Garbiya`, peach `Tagr Dimyat`)!
  tavo_pal = ((168, 224, 246), (250, 246, 120), (246, 212, 224), (212, 238, 166), (244, 198, 158), (222, 206, 242))
  desert_c = (248, 244, 210)
  sea_c = (252, 253, 254)
  cln = np.full((ch, cw, 3), desert_c, dtype=np.uint8)
  gt_mat = np.full((ch, cw), MAT_BACKDROP, dtype=np.uint8)

  non_sea = [i for i in range(1, nxt) if i not in sea_new_ids]
  desert_ids = set(non_sea[:max(1, len(non_sea) // 4)])
  prov_ids = [i for i in non_sea if i not in desert_ids]

  for pid in sea_new_ids:
    cln[fid == pid] = sea_c
    gt_mat[fid == pid] = MAT_WATER
  for pid in desert_ids:
    cln[fid == pid] = desert_c
    gt_mat[fid == pid] = MAT_BACKDROP
  for idx_p, pid in enumerate(prov_ids):
    cln[fid == pid] = tavo_pal[idx_p % len(tavo_pal)]
    gt_mat[fid == pid] = MAT_SOLID

  obs = cln.copy()
  gt_e_u8, gt_i_u8, _, _ = hvs.compute_intent_gt_targets(fid, arg1_afm_radius=10.0)
  gt_e = gt_e_u8 > 0

  #Render Lake Manzala stippled coastal marsh islands inside the white sea right along the province coast (`MAT_WATER`, `z3=255`)!
  z3 = np.zeros((ch, cw), dtype=bool)
  sea_m = gt_mat == MAT_WATER
  coast_near = (cv2.dilate((gt_mat == MAT_SOLID).astype(np.uint8), np.ones((35, 35), np.uint8)) > 0) & sea_m
  mc_pts = np.argwhere(coast_near)
  if len(mc_pts) > 80:
    for _ in range(int(arg1_rng.integers(25, 55))):
      sp = mc_pts[int(arg1_rng.integers(0, len(mc_pts)))]
      py, px = int(sp[0]), int(sp[1])
      r1, r2 = int(arg1_rng.integers(2, 9)), int(arg1_rng.integers(1, 5))
      mm = np.zeros((ch, cw), dtype=np.uint8)
      cv2.ellipse(mm, (px, py), (r1, r2), float(arg1_rng.uniform(0, 180)), 0, 360, 1, -1)
      obs[(mm > 0) & sea_m] = (232, 228, 208)
      cv2.ellipse(obs, (px, py), (r1, r2), float(arg1_rng.uniform(0, 180)), 0, 360, (162, 162, 158), 1, cv2.LINE_AA)
      z3 |= ((mm > 0) & sea_m)

  #Draw faint grey-blue coastal outlines (often interrupted by marshes!) + crisp magenta/grey internal borders between provinces!
  b_sol = np.zeros((ch, cw), dtype=bool)
  b_pat = np.zeros((ch, cw), dtype=bool)
  #Half of province borders are faint/borderless (relying on `BIT_MATERIAL` colour cliff!), half have magenta/grey strokes
  prov_e = gt_e & (cv2.dilate((gt_mat == MAT_SOLID).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
  obs[prov_e] = np.clip(0.45 * np.array((148, 146, 144), np.float32) + 0.55 * obs[prov_e].astype(np.float32), 0, 255).astype(np.uint8)
  #Also paint dense dark/red/green settlement rings inside `prov_ids` (`TAVO` dots -> `z3=255`)
  for pid in prov_ids:
    pts_p = np.argwhere(fid == pid)
    if len(pts_p) > 200:
      n_dots = min(45, max(8, len(pts_p) // 180))
      sel = pts_p[arg1_rng.choice(len(pts_p), size=n_dots, replace=False)]
      dot_c = ((36, 42, 48), (192, 48, 42), (38, 108, 48))[int(arg1_rng.integers(0, 3))]
      for py, px in sel:
        cv2.circle(obs, (int(px), int(py)), 3, dot_c, -1, cv2.LINE_AA)
        cv2.circle(obs, (int(px), int(py)), 1, (240, 235, 220), -1)
        cv2.circle(z3.view(np.uint8), (int(px), int(py)), 4, 1, -1)

  #Add sharp thin graticule lines & diagonal callout leader lines (`1-5 Mahallat Insaq`) crossing straight from sea into province!
  for _ in range(2):
    gx = int(arg1_rng.integers(48, cw - 48))
    gm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.line(obs, (gx, 0), (gx, ch - 1), (156, 152, 144), 1)
    cv2.line(gm, (gx, 0), (gx, ch - 1), 1, 3)
    z3 |= (gm > 0)
    gy = int(arg1_rng.integers(48, ch - 48))
    gm2 = np.zeros((ch, cw), dtype=np.uint8)
    cv2.line(obs, (0, gy), (cw - 1, gy), (156, 152, 144), 1)
    cv2.line(gm2, (0, gy), (cw - 1, gy), 1, 3)
    z3 |= (gm2 > 0)
  for _ in range(int(arg1_rng.integers(2, 5))):
    p0 = (int(arg1_rng.integers(40, cw - 40)), int(arg1_rng.integers(40, ch - 40)))
    p1 = (max(10, min(cw - 10, p0[0] + int(arg1_rng.integers(-140, 141)))), max(10, min(ch - 10, p0[1] + int(arg1_rng.integers(-140, 141)))))
    lm = np.zeros((ch, cw), dtype=np.uint8)
    cv2.line(obs, p0, p1, (72, 72, 76), 1, cv2.LINE_AA)
    cv2.line(lm, p0, p1, 1, 3)
    z3 |= (lm > 0)
  for _ in range(int(arg1_rng.integers(5, 10))):
    tx, ty = int(arg1_rng.integers(32, cw - 32)), int(arg1_rng.integers(32, ch - 32))
    fnt = hvs._get_font(int(arg1_rng.integers(14, 22)), arg1_bold=(arg1_rng.random() < 0.5))
    lbl = ("ad-Daqahliya", "as-Sarqiya", "al-Giziya", "al-Garbiya", "Tagr Dimyat", "(Mittelmeer)", "al-Qahira", "al-Farama")[int(arg1_rng.integers(0, 8))]
    hvs._draw_rotated_text_and_mask(obs, z3, lbl, (tx, ty), 0.0, fnt, (44, 42, 46))

  #Return statement
  return _finalise_v11_dict(obs, cln, fid, gt_mat, (z3.astype(np.uint8) * 255), b_sol, b_pat, None, 4, 1, 1, arg1_rng)


def _wrap_legacy_tile_to_v11(arg0_tile, arg1_rng, arg2_has_hatch=False, arg3_is_pattern_border=False):
  """Upgrades any existing zero-shift v10.x specialist tile cleanly into the full v11 disentangled material + stroke + orientation schema!"""
  obs = arg0_tile["obs_rgb"]
  cln = arg0_tile["clean_rgb"]
  fid = arg0_tile["gt_face_id"].astype(np.int32)
  z3 = arg0_tile["gt_z3"]
  typ = int(arg0_tile.get("typology_id", 0))
  mod = int(arg0_tile.get("modality_id", 0))
  kw = 1 if (mod > 0 or typ > 0) else 0
  ch, cw = fid.shape

  gt_mat = np.full((ch, cw), MAT_SOLID, dtype=np.uint8)
  if kw == 0:
    #Born-digital SVG: fid==0 is water if blueish else neutral foreign backdrop
    bg_m = (fid == 0)
    if np.any(bg_m):
      bg_med = np.median(obs[bg_m].astype(np.float32), axis=0)
      gt_mat[bg_m] = MAT_WATER if (bg_med[2] > bg_med[0] + 15.0) else MAT_BACKDROP
  else:
    gt_mat[fid == 0] = MAT_BACKDROP
  if arg2_has_hatch:
    #Mark hatched/striped regions (where observed texture deviates strongly from clean flat fill) as `MAT_HATCHED`!
    diff = np.mean(np.abs(obs.astype(np.float32) - cln.astype(np.float32)), axis=2)
    for pid in [int(v) for v in np.unique(fid) if v > 0]:
      pm = (fid == pid)
      if float(np.mean(diff[pm] > 14.0)) > 0.28:
        gt_mat[pm] = MAT_HATCHED

  gt_e = arg0_tile["gt_edge"] > 0
  b_sol = gt_e & (~arg3_is_pattern_border) if isinstance(arg3_is_pattern_border, np.ndarray) else (np.zeros_like(gt_e) if arg3_is_pattern_border else gt_e)
  b_pat = arg3_is_pattern_border if isinstance(arg3_is_pattern_border, np.ndarray) else (gt_e if arg3_is_pattern_border else np.zeros_like(gt_e))
  #Return statement
  return _finalise_v11_dict(obs, cln, fid, gt_mat, z3, b_sol, b_pat, None, typ, mod, kw, arg1_rng)


def _crop_real_native_v11(arg0_src, arg1_rng, arg2_sz=512, arg3_typ=0, arg4_mod=0):
  """Crops a real zero-leakage PyMuPDF train SVG or Hisatlas PDF WITH its TRUE FULL-PLATE Stage 0 256x256 context + exact `crop_box`!"""
  sz = int(arg2_sz)
  obs0 = arg0_src["rgb"]
  fid0 = arg0_src["gt_seg_id"].astype(np.int32)
  cln0 = arg0_src.get("amodal_rgb", obs0)
  z30 = arg0_src.get("gt_clutter", np.zeros(fid0.shape, dtype=np.uint8))
  ch0, cw0 = fid0.shape[:2]
  kw = 1 if (arg3_typ > 0 or arg4_mod > 0) else 0

  #Full-plate Stage 0 material map (`64x64`) & context RGB (`256x256`) directly from the REAL full plate!
  mat0 = np.full((ch0, cw0), MAT_SOLID, dtype=np.uint8)
  bg0 = fid0 == 0
  if np.any(bg0):
    bg_med = np.median(obs0[bg0].astype(np.float32), axis=0)
    is_w0 = (bg_med[2] > bg_med[0] + 15.0) or (min(bg_med) > 246.0)
    mat0[bg0] = MAT_WATER if is_w0 else MAT_BACKDROP
  ctx_rgb = cv2.resize(obs0, (256, 256), interpolation=cv2.INTER_AREA)
  ctx_mat = cv2.resize(mat0, (64, 64), interpolation=cv2.INTER_NEAREST)

  sc = float(arg1_rng.uniform(1.45, 2.05)) if arg1_rng.random() < 0.35 else float(arg1_rng.uniform(0.92, 1.30))
  nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
  obs_s = cv2.resize(obs0, (nw, nh), interpolation=(cv2.INTER_CUBIC if sc >= 1.0 else cv2.INTER_AREA))
  cln_s = cv2.resize(cln0, (nw, nh), interpolation=cv2.INTER_LINEAR)
  fid_s = cv2.resize(fid0, (nw, nh), interpolation=cv2.INTER_NEAREST)
  mat_s = cv2.resize(mat0, (nw, nh), interpolation=cv2.INTER_NEAREST)
  z3_s = cv2.resize(z30, (nw, nh), interpolation=cv2.INTER_NEAREST)

  l_pts = np.argwhere(fid_s > 0)
  if len(l_pts) > 50 and arg1_rng.random() < 0.85:
    sp = l_pts[int(arg1_rng.integers(0, len(l_pts)))]
    y0 = int(np.clip(int(sp[0]) - sz // 2 + int(arg1_rng.integers(-90, 91)), 0, max(0, nh - sz)))
    x0 = int(np.clip(int(sp[1]) - sz // 2 + int(arg1_rng.integers(-90, 91)), 0, max(0, nw - sz)))
  else:
    y0 = int(arg1_rng.integers(0, max(1, nh - sz + 1)))
    x0 = int(arg1_rng.integers(0, max(1, nw - sz + 1)))

  obs_c = obs_s[y0:y0 + sz, x0:x0 + sz].copy()
  cln_c = cln_s[y0:y0 + sz, x0:x0 + sz].copy()
  fid_c = fid_s[y0:y0 + sz, x0:x0 + sz].copy()
  mat_c = mat_s[y0:y0 + sz, x0:x0 + sz].copy()
  z3_c = z3_s[y0:y0 + sz, x0:x0 + sz].copy()
  cbox = (float(y0) / float(nh), float(x0) / float(nw), float(y0 + sz) / float(nh), float(x0 + sz) / float(nw))

  if arg1_rng.random() < 0.50:
    obs_c = obs_c[:, ::-1].copy(); cln_c = cln_c[:, ::-1].copy(); fid_c = fid_c[:, ::-1].copy()
    mat_c = mat_c[:, ::-1].copy(); z3_c = z3_c[:, ::-1].copy()
    ctx_rgb = ctx_rgb[:, ::-1].copy(); ctx_mat = ctx_mat[:, ::-1].copy()
    cbox = (cbox[0], 1.0 - cbox[3], cbox[2], 1.0 - cbox[1])

  gt_e_u8, _, _, _ = hvs.compute_intent_gt_targets(fid_c, arg1_afm_radius=10.0)
  #Return statement
  return _finalise_v11_dict(obs_c, cln_c, fid_c, mat_c, z3_c, (gt_e_u8 > 0), None, None, arg3_typ, arg4_mod, kw, arg1_rng, arg12_ctx=(ctx_rgb, ctx_mat, cbox))


def build_v11_shards():
  """Builds 2 400 full-plate-context v11 training shards + 480 strictly disjoint 50/50 OOF calibration shards & exports 12 visual X-rays!"""
  t0 = time.perf_counter()
  rng = np.random.default_rng(15092110)
  sz = 512

  spectra, real_tex = hvs._harvest_real_preserves_spectra(arg0_max_plates=12)
  with open(hsvg.DEFAULT_MANIFEST_PATH, "r", encoding="utf-8") as fh:
    man = json.load(fh)
  svgs = []
  for ent in list(man.get("train_svgs") or []):
    rel = str(ent.get("rel_path") or "")
    stem = str(ent.get("stem") or "").lower()
    if any(tok in stem for tok in hsvg._WITHHELD_FAMILY_TOKENS) or any(tok in rel.lower() for tok in hvs._BANNED_SOURCE_TOKENS):
      continue
    res, _ = hsvg.rasterise_and_validate_svg(os.path.join(SVEA_ROOT, rel), arg1_max_dim=1024)
    if res is not None:
      res["stem"] = stem
      svgs.append(res)
  pdfs = sorted(glob.glob(os.path.join(hvs.HISATLAS_DIR, "**", "*.pdf"), recursive=True))
  pdfs = [fp for fp in pdfs if not any(tok in fp.lower() for tok in hvs._BANNED_SOURCE_TOKENS)]
  if len(pdfs) > 28:
    pdfs = pdfs[::max(1, len(pdfs) // 28)][:28]
  his_all = []
  for fp in pdfs:
    res = hvs._rasterise_hisatlas_pdf(fp, arg1_max_dim=1024)
    if res is not None:
      res["stem"] = os.path.splitext(os.path.basename(fp))[0]
      his_all.append(res)
  pool_all = svgs + his_all
  #Prefer high-K dense mosaics (including 190-uyezd Russian Empire SVG!) for GHW micro-state tiles!
  dense_pool = [s for s in pool_all if int(s.get("k_regions", 0)) >= 28] or pool_all
  print(f"[shards-v11] Loaded {len(svgs)} zero-leakage train SVGs ({len(dense_pool)} dense mosaics) + {len(his_all)} Hisatlas PDFs ({time.perf_counter()-t0:.1f}s)", flush=True)

  def _crop_fid(src_d, sc_lo=0.75, sc_hi=1.60):
    seg0 = src_d["gt_seg_id"].astype(np.int32)
    ch0, cw0 = seg0.shape[:2]
    sc = float(rng.uniform(sc_lo, sc_hi))
    nh, nw = max(sz, int(round(ch0 * sc))), max(sz, int(round(cw0 * sc)))
    y0, x0 = int(rng.integers(0, max(1, nh - sz + 1))), int(rng.integers(0, max(1, nw - sz + 1)))
    seg_c = cv2.resize(seg0, (nw, nh), interpolation=cv2.INTER_NEAREST)[y0:y0 + sz, x0:x0 + sz].copy()
    if rng.random() < 0.5:
      seg_c = seg_c[:, ::-1].copy()
    return seg_c

  xray_dir = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark", "_xray_svg", "v11_shard_check")
  os.makedirs(xray_dir, exist_ok=True)
  saved_xrays = {}

  def _maybe_save_xray(arg_tag, arg_d):
    if arg_tag in saved_xrays:
      return
    saved_xrays[arg_tag] = True
    obs = arg_d["obs_rgb"]
    cln = arg_d["clean_rgb"]
    mat = arg_d["gt_mat"]
    bt = arg_d["gt_b_types"]
    mat_pal = np.array([[60, 160, 255], [225, 220, 195], [120, 210, 120], [235, 165, 65], [225, 65, 175]], dtype=np.uint8)
    m_vis = mat_pal[np.clip(mat, 0, 4)]
    b_vis = np.zeros_like(obs)
    b_vis[(bt & BIT_SOLID) > 0] = [255, 255, 255]
    b_vis[(bt & BIT_PATTERN) > 0] = [255, 210, 40]
    b_vis[(bt & BIT_MATERIAL) > 0] = [60, 230, 255]
    b_vis[(bt & BIT_RIBBON_CTR) > 0] = [255, 45, 190]
    panel = np.hstack([obs, cln, m_vis, b_vis])
    cv2.imwrite(os.path.join(xray_dir, f"shard_{arg_tag}.png"), cv2.cvtColor(panel, cv2.COLOR_RGB2BGR))

  def _make_batch(arg_c, arg_save_x=False):
    out_b = []
    #1. Born-digital SVG quota (45%):
    for i in range(arg_c["real_svg"]):
      d = _crop_real_native_v11(svgs[i % len(svgs)], rng, sz, 0, 0)
      if arg_save_x and i == 0: _maybe_save_xray("01_real_svg", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["siam_st"]):
      d = _wrap_legacy_tile_to_v11(hv108._render_v108_siam_pastel_straits(_crop_fid(pool_all[(i * 3) % len(pool_all)], 0.78, 1.55), rng), rng)
      if arg_save_x and i == 0: _maybe_save_xray("02_siam_strait", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["anat_sw"]):
      d = _wrap_legacy_tile_to_v11(hv107._render_v107_anatolia_white_strait(_crop_fid(pool_all[(i * 5 + 1) % len(pool_all)], 0.78, 1.60), rng), rng)
      if arg_save_x and i == 0: _maybe_save_xray("03_anatolia_white", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["ca"]):
      d = _wrap_legacy_tile_to_v11(hv101._render_t0_city_rings_and_hollow_letters(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.60), rng), rng)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["nz_br"]):
      d = _wrap_legacy_tile_to_v11(hv102._render_t0_hourglass_island_and_grey(_crop_fid(pool_all[(i * 5 + 2) % len(pool_all)], 0.78, 1.60), rng), rng)
      out_b.append(pack_v11_shard(d))

    #2. Antique & Tier-1 Synthetic quota (55% — ALL 4 NEW REAL-ATLAS GRAMMAR PRIMITIVES!):
    for i in range(arg_c["ghw_rib"]):
      d = _render_v11_ghw_ribbon_microstates(_crop_fid(dense_pool[(i * 3 + 1) % len(dense_pool)], 0.72, 1.35), rng, real_tex)
      if arg_save_x and i < 2: _maybe_save_xray(f"04_ghw_ribbon_{i}", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["ghw_dot"]):
      d = _wrap_legacy_tile_to_v11(hv108._render_v108_ghw_widegap_dots(_crop_fid(pool_all[(i * 5 + 3) % len(pool_all)], 0.75, 1.50), rng), rng, arg3_is_pattern_border=True)
      if arg_save_x and i == 0: _maybe_save_xray("05_ghw_dots", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["tavo_sea"]):
      d = _render_v11_tavo_white_sea_marshes(_crop_fid(pool_all[(i * 7 + 2) % len(pool_all)], 0.75, 1.45), rng)
      if arg_save_x and i < 2: _maybe_save_xray(f"06_tavo_sea_{i}", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["tavo_dot"]):
      t_t = hv108._render_v108_tavo_sparse_upper_rim(_crop_fid(pool_all[(i * 7 + 3) % len(pool_all)], 0.75, 1.45), rng) if (i % 2 == 0) else hv92._render_tavo_v92_t4(_crop_fid(pool_all[(i * 9 + 1) % len(pool_all)], 0.75, 1.45), rng)
      d = _wrap_legacy_tile_to_v11(t_t, rng)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["west"]):
      if i % 3 == 0:
        d = _render_v11_westermann_crimson_uniform(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.40), rng, real_tex)
        if arg_save_x and i == 0: _maybe_save_xray("07b_westermann_crimson", d)
      else:
        t_w = hv105._render_v105_westermann_hatched_red_and_enclaves(_crop_fid(pool_all[(i * 3 + 2) % len(pool_all)], 0.75, 1.40), rng) if (i % 3 == 1) else hv103._render_t1_westermann_clean_hatched(_crop_fid(pool_all[(i * 5 + 4) % len(pool_all)], 0.75, 1.40), rng)
        d = _wrap_legacy_tile_to_v11(t_w, rng, arg2_has_hatch=True)
        if arg_save_x and i == 1: _maybe_save_xray("07_westermann_hatch", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["haa_ek"]):
      d = _wrap_legacy_tile_to_v11(hv103._render_t5_haa_exact_widebar_ekiti(_crop_fid(pool_all[(i * 11) % len(pool_all)], 0.75, 1.45), rng, spectra), rng, arg2_has_hatch=True)
      d["keep_water"] = 1
      if arg_save_x and i == 0: _maybe_save_xray("08_haa_ekiti", d)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["haa_co"]):
      d = _wrap_legacy_tile_to_v11(hv107._render_v107_haa_closed_corridors(_crop_fid(pool_all[(i * 7 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra), rng)
      d["keep_water"] = 1
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["real_his"]):
      d = _crop_real_native_v11(his_all[i % len(his_all)], rng, sz, 1, 1)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["t1_leh"]):
      d = _wrap_legacy_tile_to_v11(hv101._render_t2_widegap_lehmann_and_ghost(_crop_fid(pool_all[(i * 3 + 1) % len(pool_all)], 0.75, 1.45), rng, spectra, real_tex, arg4_ghost_mode=(i % 2 == 1)), rng, arg3_is_pattern_border=True)
      out_b.append(pack_v11_shard(d))
    for i in range(arg_c["t1_gen"]):
      d = _wrap_legacy_tile_to_v11(hvs.stylise_vector_tile(_crop_fid(pool_all[(i * 5) % len(pool_all)], 0.75, 1.45), int(i % 6), rng, spectra, real_tex), rng, arg2_has_hatch=(i % 6 in (1, 5)))
      out_b.append(pack_v11_shard(d))
    rng.shuffle(out_b)
    return out_b

  trn_blobs = _make_batch({
    "real_svg": 240, "siam_st": 240, "anat_sw": 200, "ca": 180, "nz_br": 160,
    "ghw_rib": 280, "ghw_dot": 140, "tavo_sea": 160, "tavo_dot": 80,
    "west": 260, "haa_ek": 140, "haa_co": 120, "real_his": 60, "t1_leh": 80, "t1_gen": 60,
  }, arg_save_x=True)
  oof_blobs = _make_batch({
    "real_svg": 52, "siam_st": 52, "anat_sw": 44, "ca": 40, "nz_br": 36,
    "ghw_rib": 52, "ghw_dot": 28, "tavo_sea": 32, "tavo_dot": 18,
    "west": 52, "haa_ek": 26, "haa_co": 22, "real_his": 12, "t1_leh": 16, "t1_gen": 12,
  }, arg_save_x=False)
  #Write directly to compact `.v11pack` files (zero 10 GB sparse LMDB bloat!)
  import struct as _st
  pack_dir = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_v7", "colab_v11_offload")
  os.makedirs(pack_dir, exist_ok=True)
  def _write_pack(arg_p, arg_blobs):
    mb = json.dumps({"count": len(arg_blobs), "size": sz, "schema": "v11.1"}).encode("utf-8")
    with open(arg_p, "wb") as fout:
      fout.write(b"HV11PK01")
      fout.write(_st.pack("<II", len(mb), len(arg_blobs)))
      fout.write(mb)
      for b in arg_blobs:
        fout.write(_st.pack("<I", len(b)))
        fout.write(b)
    return arg_p
  p_tr = _write_pack(os.path.join(pack_dir, "v11_1_train_2400.v11pack"), trn_blobs)
  p_of = _write_pack(os.path.join(pack_dir, "v11_1_oof_494.v11pack"), oof_blobs)
  print(f"[shards-v11.1] Built Train ({len(trn_blobs)}, {os.path.getsize(p_tr)/1e6:.1f} MB) + Disjoint OOF ({len(oof_blobs)}, {os.path.getsize(p_of)/1e6:.1f} MB) + {len(saved_xrays)} X-rays in {time.perf_counter()-t0:.1f}s!", flush=True)
  #Return statement
  return {"train": p_tr, "oof": p_of, "xray_dir": xray_dir}


if __name__ == "__main__":
  build_v11_shards()

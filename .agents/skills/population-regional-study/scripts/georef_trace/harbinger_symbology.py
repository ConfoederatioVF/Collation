"""Harbinger v4.3 generalised multi-colour cartographic symbology denoiser with 1D dotted-border protection."""

import math

import cv2
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree


def _build_all_colour_symbol_ink(arg0_caches, arg1_active_alpha, arg2_excl_mask):
  """Extracts compact sharp symbology ink across ALL hues via flat-fill-masked background estimation (never poisoned by dense symbol clusters!)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  excl_m = arg2_excl_mask > 0

  #Declare local instance variables.
  ab_thin = caches.get("ab_thin_dev", caches["chroma_dev"])
  bg_drop = caches.get("bg_lum_drop", np.zeros_like(ab_thin))
  bh_ms = caches.get("blackhat_ms", caches["blackhat"])
  gray = caches["gray"]
  lab_u8 = caches.get("lab_u8")
  lab_grad = caches.get("lab_grad")
  if lab_grad is None:
    lab_grad = cv2.morphologyEx(gray, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).astype(np.float32)

  #Function body — Estimate flat province background strictly from low-gradient un-inked pixels (`lab_grad < 10`) so wall-to-wall TAVO symbol clouds NEVER poison the median!
  lab_f = caches["lab_f32"]
  if lab_u8 is not None:
    from scipy import ndimage as _ndi
    flat_bg = active_alpha & (~excl_m) & (lab_grad < 10.5)
    if int(np.count_nonzero(flat_bg)) >= 50:
      _, bg_idx = _ndi.distance_transform_edt(~flat_bg, return_indices=True)
      bg_est = lab_f[bg_idx[0], bg_idx[1]]
    else:
      bg_est = cv2.medianBlur(lab_u8, 31).astype(np.float32)
    loc_de = np.sqrt(
      ((lab_f[:, :, 0] - bg_est[:, :, 0]) * (100.0 / 255.0)) ** 2
      + (lab_f[:, :, 1] - bg_est[:, :, 1]) ** 2
      + (lab_f[:, :, 2] - bg_est[:, :, 2]) ** 2
    )
    loc_lum_drop = (bg_est[:, :, 0] - lab_f[:, :, 0]) * (100.0 / 255.0)
  else:
    loc_de = caches.get("bg_lab_dist", ab_thin)
    loc_lum_drop = bg_drop

  #Dark compact symbols + sharp chromatic symbols across ALL hues (raise chroma bar slightly so fine 1970s print halftone wash stays clean!)
  dark_ink = (bh_ms >= 14.0) & (gray < 192) & (loc_lum_drop >= 9.0) & (loc_de >= 12.0)
  chroma_ink = (loc_de >= 18.0) & (ab_thin >= 17.0) & (lab_grad >= 19.0)
  red_dot_ink = (
    (caches["hsv"][:, :, 1] >= 100)
    & ((caches["hsv"][:, :, 0] <= 14) | (caches["hsv"][:, :, 0] >= 166))
    & (caches["hsv"][:, :, 2] < 230)
    & (loc_de >= 18.0)
    & (loc_lum_drop >= 6.0)
  )
  raw_ink = (dark_ink | chroma_ink | red_dot_ink) & active_alpha & (~excl_m)
  if not np.any(raw_ink):
    #Return statement
    return raw_ink

  #Strip ONLY genuinely uniform solid wide regions (diameter > 22 px AND low interior gradient), preserving overlapping cluster blobs!
  dt = cv2.distanceTransform(raw_ink.astype(np.uint8), cv2.DIST_L2, 3)
  flat_thick = (dt > 11.0) & (lab_grad < 8.0)
  if np.any(flat_thick):
    nl_f, lbl_f, st_f, _ = cv2.connectedComponentsWithStats(flat_thick.astype(np.uint8), connectivity=8)
    drop_f = st_f[:, cv2.CC_STAT_AREA] >= 350
    drop_f[0] = False
    if np.any(drop_f):
      k_th = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23))
      raw_ink &= ~(cv2.dilate(drop_f[lbl_f].astype(np.uint8), k_th) > 0)

  #Return statement
  return raw_ink


def _extract_hollow_ring_and_cluster_symbols(arg0_ink_u8, arg1_active_alpha, arg2_max_hole_px=150):
  """Extracts hollow circles, triangles, squares, bullseyes & touching ring clusters via interior-hole rim peeling."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  ink_u8 = (arg0_ink_u8 > 0).astype(np.uint8)
  max_hole_px = max(24, int(arg2_max_hole_px))

  #Declare local instance variables.
  ch, cw = ink_u8.shape[:2]
  out_u8 = np.zeros((ch, cw), dtype=np.uint8)

  #Guard clauses
  if not np.any(ink_u8):
    #Return statement
    return out_u8 > 0

  #Function body — Find every small enclosed hole (radius 1..8 px) inside ink & peel ONLY its compact ink rim
  contours, hierarchy = cv2.findContours(ink_u8, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
  if hierarchy is None or not contours:
    #Return statement
    return out_u8 > 0
  hier = hierarchy[0]

  for idx, cnt in enumerate(contours):
    parent = int(hier[idx][3])
    if parent == -1:
      continue
    x, y, w, h = cv2.boundingRect(cnt)
    if w > 14 or h > 14 or w < 1 or h < 1:
      continue
    aspect = float(max(w, h)) / float(max(1, min(w, h)))
    if aspect > 1.70:
      continue
    xa_h, ya_h = max(0, x - 1), max(0, y - 1)
    xb_h, yb_h = min(cw, x + w + 1), min(ch, y + h + 1)
    hole_sub = np.zeros((yb_h - ya_h, xb_h - xa_h), dtype=np.uint8)
    cv2.drawContours(hole_sub, [cnt - np.array([[[xa_h, ya_h]]])], 0, 1, -1)
    hole_px = int(np.count_nonzero(hole_sub))
    if hole_px < 1 or hole_px > min(max_hole_px, 110):
      continue
    fill_rat = float(hole_px) / float(max(1, w * h))
    if hole_px >= 6 and fill_rat < 0.56:
      continue
    if hole_px >= 9:
      peri_h = float(cv2.arcLength(cnt, True))
      circ_h = (4.0 * math.pi * float(hole_px)) / max(1e-3, peri_h * peri_h)
      if circ_h < 0.70:
        continue

    #Peel surrounding ink ring (thickness 2..4 px proportional to hole size) without deleting long attached borders!
    rim = max(2, min(5, int(round(0.45 * float(max(w, h)) + 1.5))))
    xa, ya = max(0, x - rim - 1), max(0, y - rim - 1)
    xb, yb = min(cw, x + w + rim + 1), min(ch, y + h + rim + 1)
    loc_hole = np.zeros((yb - ya, xb - xa), dtype=np.uint8)
    cv2.drawContours(loc_hole, [cnt - np.array([[[xa, ya]]])], 0, 1, -1)
    k_rim = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rim + 1, 2 * rim + 1))
    loc_dil = cv2.dilate(loc_hole, k_rim)
    out_u8[ya:yb, xa:xb] |= (loc_dil & ink_u8[ya:yb, xa:xb]) | loc_hole

  #Return statement
  return (out_u8 > 0) & active_alpha


def _extract_detached_solid_symbols_on_lines(arg0_ink_u8, arg1_active_alpha):
  """Morphologically detaches >= 5 px solid circles, diamonds & squares sitting directly on top of thin border lines."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  ink_u8 = (arg0_ink_u8 > 0).astype(np.uint8)

  #Declare local instance variables.
  ch, cw = ink_u8.shape[:2]
  out_u8 = np.zeros((ch, cw), dtype=np.uint8)

  #Guard clauses
  if not np.any(ink_u8):
    #Return statement
    return out_u8 > 0

  #Function body — Opening with 5x5 ellipse strips 1-3 px border lines and leaves compact symbol cores intact
  dt_ink = cv2.distanceTransform(ink_u8, cv2.DIST_L2, 3)
  k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
  opened = cv2.morphologyEx(ink_u8, cv2.MORPH_OPEN, k5)
  if not np.any(opened):
    #Return statement
    return out_u8 > 0

  nl, lbl, st, _ = cv2.connectedComponentsWithStats(opened, connectivity=8)
  keep_ids = np.zeros(nl, dtype=bool)
  k3_d = np.ones((3, 3), np.uint8)
  k7_d = np.ones((7, 7), np.uint8)
  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    bw, bh = int(st[cid, cv2.CC_STAT_WIDTH]), int(st[cid, cv2.CC_STAT_HEIGHT])
    if area < 14 or area > 340 or bw > 24 or bh > 24:
      continue
    aspect = float(max(bw, bh)) / float(max(1, min(bw, bh)))
    if aspect > 1.65:
      continue
    x0, y0 = int(st[cid, 0]), int(st[cid, 1])
    sub = lbl[y0:y0 + bh, x0:x0 + bw] == cid
    ys, xs = np.where(sub)
    pts = np.column_stack((xs, ys)).astype(np.float32)
    hull = cv2.convexHull(pts).astype(np.int32)
    h_u8 = np.zeros((bh, bw), dtype=np.uint8)
    cv2.fillConvexPoly(h_u8, hull, 1)
    sol = float(area) / float(max(1, int(np.count_nonzero(h_u8))))
    if sol < 0.70:
      continue
    #CRITICAL Harbinger v5.0 guard: NEVER erase bends/beads of a continuous thick border (>= 4 px wide)!
    #A true circular/diamond city symbol on a line bulges sharply wider than its attached line (adj_r < 0.68 * blob_r).
    ya, yb = max(0, y0 - 4), min(ch, y0 + bh + 4)
    xa, xb = max(0, x0 - 4), min(cw, x0 + bw + 4)
    loc_core = (lbl[ya:yb, xa:xb] == cid).astype(np.uint8)
    blob_r = float(np.max(dt_ink[ya:yb, xa:xb][loc_core > 0]))
    ring_m = (cv2.dilate(loc_core, k7_d) > 0) & (cv2.dilate(loc_core, k3_d) == 0) & (ink_u8[ya:yb, xa:xb] > 0)
    if int(np.count_nonzero(ring_m)) >= 4:
      adj_r = float(np.percentile(dt_ink[ya:yb, xa:xb][ring_m], 75))
      if adj_r >= (0.68 * blob_r):
        continue
    keep_ids[cid] = True

  if np.any(keep_ids):
    core = keep_ids[lbl].astype(np.uint8)
    #Recover 1-px antialiased perimeter strictly within ink_u8
    out_u8 = cv2.dilate(core, np.ones((3, 3), np.uint8)) & ink_u8

  #Return statement
  return (out_u8 > 0) & active_alpha


def _protect_1d_dotted_border_chains(arg0_dot_records):
  """Returns indices of micro-dots belonging to genuine 1D rhythmic dotted administrative borders (NEVER erased as symbols!)."""
  #Convert from parameters
  dots = arg0_dot_records or []

  #Guard clauses
  if len(dots) < 4:
    #Return statement
    return set()

  #Function body — HDBSCAN 2D cloud guard + 1D opposite-neighbour adjacency graph with strict colour & rhythmic spacing check
  pts = np.array([(d["cy"], d["cx"]) for d in dots], dtype=np.float64)
  in_2d_cloud = np.zeros(len(dots), dtype=bool)
  if len(dots) >= 8:
    try:
      from sklearn.cluster import HDBSCAN
      cl_lbl = HDBSCAN(min_cluster_size=5, min_samples=3, cluster_selection_epsilon=18.0, copy=True).fit_predict(pts)
      for cid_h in np.unique(cl_lbl):
        if cid_h < 0:
          continue
        idx_h = np.where(cl_lbl == cid_h)[0]
        if len(idx_h) < 5:
          continue
        sub_pts = pts[idx_h] - np.mean(pts[idx_h], axis=0, keepdims=True)
        cov = np.cov(sub_pts.T)
        eigv = np.sort(np.maximum(1e-4, np.linalg.eigvalsh(cov)))
        elong = float(math.sqrt(eigv[1] / eigv[0]))
        #A dense isotropic cloud (aspect < 3.6 across >= 5 dots) is a 2D settlement cluster, NEVER a 1D dotted border!
        if elong < 3.6:
          in_2d_cloud[idx_h] = True
    except Exception:
      pass

  tree = cKDTree(pts)
  cos_opp = math.cos(math.radians(38.0))
  adj = {}

  for i, di in enumerate(dots):
    if in_2d_cloud[i]:
      continue
    nbrs = []
    for j in tree.query_ball_point((di["cy"], di["cx"]), r=22.0):
      if i == j or in_2d_cloud[j]:
        continue
      dj = dots[j]
      dy, dx = dj["cy"] - di["cy"], dj["cx"] - di["cx"]
      d_ij = math.hypot(dy, dx)
      if d_ij < 2.5:
        continue
      if float(np.linalg.norm(di["lab"] - dj["lab"])) > 24.0:
        continue
      nbrs.append((d_ij, dy / d_ij, dx / d_ij, j))
    if len(nbrs) < 2:
      continue
    nbrs.sort(key=lambda t: t[0])
    #Reject 2D settlement clouds: if >= 3 dots crowd inside 1.35 * second-nearest distance, it's a 2D cluster, not a 1D line!
    r_2d = max(7.0, 1.35 * nbrs[1][0])
    close_n = sum(1 for t in nbrs if t[0] <= r_2d)
    if close_n >= 4:
      continue
    top_n = nbrs[:4]
    best_pair, best_sc = None, 1e9
    for u in range(len(top_n)):
      for v in range(u + 1, len(top_n)):
        #Require nearly equal step spacing on both sides of the dot along the 1D chain
        d_u, d_v = top_n[u][0], top_n[v][0]
        if max(d_u, d_v) / max(1.0, min(d_u, d_v)) > 1.65:
          continue
        opp = -(top_n[u][1] * top_n[v][1] + top_n[u][2] * top_n[v][2])
        if opp >= cos_opp:
          sc = (d_u + d_v) * (1.0 + 1.5 * (1.0 - opp))
          if sc < best_sc:
            best_sc, best_pair = sc, (top_n[u][3], top_n[v][3])
    if best_pair is not None:
      for nb_j in best_pair:
        adj.setdefault(i, set()).add(nb_j)
        adj.setdefault(nb_j, set()).add(i)

  protected = set()
  seen = set()
  for st_i in adj:
    if st_i in seen:
      continue
    comp, stack = [], [st_i]
    seen.add(st_i)
    while stack:
      cur = stack.pop()
      comp.append(cur)
      for nb in adj.get(cur, ()):
        if nb not in seen:
          seen.add(nb)
          stack.append(nb)
    if len(comp) < 4:
      continue
    #Ensure 1D chain topology (almost all nodes have degree <= 2) and rhythmic spacing CV <= 0.34
    max_deg = max(len(adj.get(u, ())) for u in comp)
    if max_deg > 3:
      continue
    dists = []
    for u in comp:
      for v in adj.get(u, ()):
        if u < v:
          dists.append(math.hypot(dots[u]["cy"] - dots[v]["cy"], dots[u]["cx"] - dots[v]["cx"]))
    if len(dists) >= 3:
      cv = float(np.std(dists)) / max(1e-3, float(np.mean(dists)))
      if cv <= 0.34:
        protected.update(comp)

  #Return statement
  return protected


def _extract_isolated_micro_and_icon_symbols(arg0_ink_u8, arg1_caches, arg2_active_alpha):
  """Extracts micro-dots (down to area 3 px) and compact icons while protecting 1D rhythmic dotted border chains."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  caches = arg1_caches
  ink_u8 = (arg0_ink_u8 > 0).astype(np.uint8)

  #Declare local instance variables.
  ch, cw = ink_u8.shape[:2]
  out_u8 = np.zeros((ch, cw), dtype=np.uint8)

  #Guard clauses
  if not np.any(ink_u8):
    #Return statement
    return out_u8 > 0

  #Function body
  lab_cie = caches["lab_cie"]
  nl, lbl, st, cents = cv2.connectedComponentsWithStats(ink_u8, connectivity=8)
  micro_dots = []
  icon_ids = np.zeros(nl, dtype=bool)

  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    if area < 3 or area > 280:
      continue
    x, y, bw, bh = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    span = math.hypot(float(bw), float(bh))
    if span > 26.0:
      continue
    sub = lbl[y:y + bh, x:x + bw] == cid
    ys, xs = np.where(sub)
    pts = np.column_stack((xs, ys)).astype(np.float32)
    (_, _), (rw_r, rh_r), _ = cv2.minAreaRect(pts)
    r_len = max(float(rw_r), float(rh_r), 1.0)
    r_wid = max(1.0, min(float(rw_r), float(rh_r)))
    rot_asp = r_len / r_wid

    #Never touch clean elongated 1D border dash bars (rot_asp >= 2.05)
    if rot_asp >= 2.05 and area <= 120:
      continue

    if area <= 60 and r_len <= 11.5 and rot_asp < 1.65:
      med_lab = np.median(lab_cie[y:y + bh, x:x + bw][sub], axis=0)
      micro_dots.append({"cid": cid, "cx": float(cents[cid][0]), "cy": float(cents[cid][1]), "lab": med_lab})
    elif rot_asp < 1.80 and span <= 24.0:
      #Compact isolated solid square/diamond/circle/castle OR closed hollow town ring (`fill_holes > area`)!
      fill_r = float(area) / max(1.0, float(bw * bh))
      sub_filled = ndimage.binary_fill_holes(sub)
      f_area = int(np.count_nonzero(sub_filled))
      hull_fill_r = float(f_area) / max(1.0, float(bw * bh))
      is_hollow_ring = (f_area > int(round(1.20 * float(area)))) and (hull_fill_r >= 0.56) and (rot_asp < 1.50)
      if fill_r >= 0.34 or is_hollow_ring:
        icon_ids[cid] = True

  prot_idxs = _protect_1d_dotted_border_chains(micro_dots)
  for idx_d, rec in enumerate(micro_dots):
    if idx_d not in prot_idxs:
      icon_ids[rec["cid"]] = True

  if np.any(icon_ids):
    out_u8 = icon_ids[lbl].astype(np.uint8)

  #Return statement
  return (out_u8 > 0) & active_alpha


def detect_symbols_v4(arg0_caches, arg1_active_alpha, arg2_symbol_cfg, arg3_scale=1, arg4_text_exclude=None, arg5_legacy_shape_fn=None, arg6_color_rule_fn=None, arg7_eval_thresh_fn=None, arg8_extra_exclude=None):
  """Generalised Harbinger v4.3 symbology denoiser catching micro-dots, hollow rings, touching clusters, icons & on-line markers."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  extra_excl = (arg8_extra_exclude > 0) if arg8_extra_exclude is not None else None
  scale = max(1, int(arg3_scale))
  sym_cfg = arg2_symbol_cfg or {}
  text_excl = (arg4_text_exclude > 0) if arg4_text_exclude is not None else None

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  counts = {}
  excl_ocr = bool(sym_cfg.get("exclude_ocr_glyphs", True))
  excl_rules = sym_cfg.get("exclude_colour_ranges") or []
  mode = str(sym_cfg.get("mode", "all")).strip().lower()
  sym_mask = np.zeros((ch, cw), dtype=bool)
  detached_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return sym_mask, counts, detached_mask

  #Function body
  if excl_rules and arg6_color_rule_fn is not None:
    excl_m = arg6_color_rule_fn(
      caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
      excl_rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
    ) & active_alpha
  else:
    excl_m = np.zeros((ch, cw), dtype=bool)
  if excl_ocr and text_excl is not None:
    excl_m |= text_excl
  if extra_excl is not None:
    excl_m |= extra_excl

  all_ink = _build_all_colour_symbol_ink(caches, active_alpha, excl_m)

  #1. Declarative per-plate rules (backward-compatible)
  if mode in ("colour_ranges", "hybrid") and arg5_legacy_shape_fn is not None:
    for rule in (sym_cfg.get("rules") or []):
      if not isinstance(rule, dict):
        continue
      sh_name = str(rule.get("shape") or "circle_hollow").strip().lower()
      rad_px = rule.get("radius_px") or [3, 15]
      has_col_keys = any(k in rule for k in ("rgb", "hex", "hsv_min", "rgb_min", "lab_min", "max_gray", "min_gray", "min_sat", "max_sat", "blackhat_min", "chroma_dev_min", "min_r_minus_gb", "min_bg_lum_drop", "min_bg_lab_dist"))
      cand = (
        arg6_color_rule_fn(caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"], [rule], scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches)
        if (has_col_keys and arg6_color_rule_fn is not None) else all_ink
      ) & active_alpha & (~excl_m)
      hit = arg5_legacy_shape_fn(cand.astype(np.uint8), sh_name, rad_px)
      sym_mask |= hit
      counts[str(rule.get("label") or rule.get("name") or sh_name)] = int(np.count_nonzero(hit))

  #2. Generalised v4/v6 multi-colour catch-all symbology denoiser (honouring configured `shapes` & `radius_px`!)
  if mode in ("hybrid", "all"):
    ca = sym_cfg.get("catch_all") or {}
    ct_spec = ca.get("colour_threshold")
    ca_shapes = {str(s).strip().lower() for s in (ca.get("shapes") or ["circle_hollow", "circle_solid", "square"])}
    rad_range = ca.get("radius_px") or [2, 15]
    r_max_sym = max(6, int(round(float(rad_range[1]))))
    if ct_spec is not None and arg7_eval_thresh_fn is not None:
      ca_cand = arg7_eval_thresh_fn(caches, ct_spec, active_alpha, scale) & (~excl_m) & (~sym_mask)
    else:
      ca_cand = all_ink & (~sym_mask)

    #Archetype A: Hollow rings, bullseyes, hollow triangles/squares & touching ring clusters (peeled cleanly off borders!)
    if ("circle_hollow" in ca_shapes) or ("all" in ca_shapes):
      h_rings = _extract_hollow_ring_and_cluster_symbols(ca_cand.astype(np.uint8), active_alpha, arg2_max_hole_px=max(24, int(round(math.pi * r_max_sym * r_max_sym * 1.1))))
      sym_mask |= h_rings
      detached_mask |= h_rings
      counts["v4_hollow_rings"] = int(np.count_nonzero(h_rings))

    #Archetype B: Morphologically detached solid circles/diamonds/squares sitting directly ON border lines!
    if ("circle_solid" in ca_shapes) or ("square" in ca_shapes) or ("triangle" in ca_shapes) or ("all" in ca_shapes):
      det_solid = _extract_detached_solid_symbols_on_lines((ca_cand & (~sym_mask)).astype(np.uint8), active_alpha)
      sym_mask |= det_solid
      detached_mask |= det_solid
      counts["v4_detached_on_line"] = int(np.count_nonzero(det_solid))

    #Archetype C: Isolated micro-dots (area >= 3) & compact icons (with HDBSCAN + 1D rhythmic dotted-border chain protection!)
    iso_micro = _extract_isolated_micro_and_icon_symbols((ca_cand & (~sym_mask)).astype(np.uint8), caches, active_alpha)
    sym_mask |= iso_micro
    counts["v4_micro_and_icons"] = int(np.count_nonzero(iso_micro))

  if np.any(sym_mask):
    #Close tight 1-px interior pinches inside touching circle clusters without swelling halftone wash patches!
    cl_sym = (cv2.morphologyEx(sym_mask.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0) & all_ink
    sym_mask = (sym_mask | cl_sym) & active_alpha
    #Reject broad low-contrast halftone texture worms AND elongated coastal wave snakes (`span >= 42 & aspect >= 2.4`) so coastlines are NEVER eaten!
    nl_s, lbl_s, st_s, _ = cv2.connectedComponentsWithStats(sym_mask.astype(np.uint8), connectivity=8)
    drop_s = np.zeros(nl_s, dtype=bool)
    for cid_s in range(1, nl_s):
      area_s = int(st_s[cid_s, cv2.CC_STAT_AREA])
      x0_s, y0_s, bw_s, bh_s = int(st_s[cid_s, 0]), int(st_s[cid_s, 1]), int(st_s[cid_s, 2]), int(st_s[cid_s, 3])
      span_s = math.hypot(float(bw_s), float(bh_s))
      if span_s >= 38.0 or area_s >= 240:
        cm_s = lbl_s[y0_s:y0_s + bh_s, x0_s:x0_s + bw_s] == cid_s
        ys_s, xs_s = np.where(cm_s)
        pts_s = np.column_stack((xs_s, ys_s)).astype(np.float32)
        (_, _), (rw_s, rh_s), _ = cv2.minAreaRect(pts_s)
        asp_s = max(float(rw_s), float(rh_s), 1.0) / max(1.0, min(float(rw_s), float(rh_s)))
        fill_s = float(area_s) / max(1.0, float(bw_s * bh_s))
        p75_bg = float(np.percentile(caches["bg_lab_dist"][y0_s:y0_s + bh_s, x0_s:x0_s + bw_s][cm_s], 75))
        if (asp_s >= 2.35 and span_s >= 38.0 and fill_s < 0.36) or (area_s >= 280 and p75_bg < 22.0):
          drop_s[cid_s] = True
    if np.any(drop_s):
      sym_mask &= (~drop_s[lbl_s])

  #Return statement
  return sym_mask, counts, detached_mask

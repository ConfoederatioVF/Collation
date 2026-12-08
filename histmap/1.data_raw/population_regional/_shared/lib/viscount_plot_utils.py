"""Shared publication-grade plotting, Equal-Area bounds padding, bbox callout
placement, layout verification and European number formatting utilities for
Operation Viscount regional demographic studies.
"""

import math
import os

import matplotlib as mpl
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
from matplotlib.transforms import Bbox


def apply_human_colorbar_ticks (arg0_cbar, arg1_semantic=False, arg2_digits=2):
  """Applies plain European/semantic ticks to a LogNorm colorbar and clears minor scientific notation."""
  if arg0_cbar is None:
    return
  vmin = float(arg0_cbar.vmin) if hasattr(arg0_cbar, "vmin") and arg0_cbar.vmin is not None else 1e-4
  vmax = float(arg0_cbar.vmax) if hasattr(arg0_cbar, "vmax") and arg0_cbar.vmax is not None else 1e3
  fmt = euro_log_formatter(bool(arg1_semantic), int(arg2_digits))
  decades = [10.0 ** e for e in range(-6, 10) if vmin * 0.92 <= (10.0 ** e) <= vmax * 1.08]
  if len(decades) < 3:
    cands = []
    for e in range(-6, 10):
      for m in (1.0, 2.0, 5.0):
        t = m * (10.0 ** e)
        if vmin * 0.92 <= t <= vmax * 1.08:
          cands.append(t)
    if len(cands) >= 2:
      decades = cands
  if len(decades) >= 2:
    arg0_cbar.set_ticks(decades)
  axis_obj = arg0_cbar.ax.xaxis if getattr(arg0_cbar, "orientation", "vertical") == "horizontal" else arg0_cbar.ax.yaxis
  axis_obj.set_major_formatter(fmt)
  axis_obj.set_minor_formatter(mticker.NullFormatter())


def apply_human_log_ticks (arg0_ax, arg1_axes="both", arg2_semantic=True):
  """Applies plain European human log tick labels (no `10^k` scientific notation) and hides noisy minor log ticks."""
  if arg0_ax is None:
    return
  mode = str(arg1_axes or "both").lower()
  fmt = euro_log_formatter(bool(arg2_semantic))
  targets = []
  if mode in {"x", "both"} and hasattr(arg0_ax, "xaxis"):
    targets.append((arg0_ax.xaxis, arg0_ax.get_xlim()))
  if mode in {"y", "both"} and hasattr(arg0_ax, "yaxis"):
    targets.append((arg0_ax.yaxis, arg0_ax.get_ylim()))
  for axis_obj, lims in targets:
    lo = max(1e-12, min(float(lims[0]), float(lims[1])))
    hi = max(lo * 1.01, max(float(lims[0]), float(lims[1])))
    if math.log10(hi / lo) < 2.2:
      axis_obj.set_major_locator(mticker.LogLocator(base=10.0, subs=(1.0, 2.0, 5.0)))
    axis_obj.set_major_formatter(fmt)
    axis_obj.set_minor_formatter(mticker.NullFormatter())


def apply_viscount_style (arg0_ax=None, arg1_options=None, **kwargs):
  """Resets to default Matplotlib styling (DejaVu Sans, 4-sided boxed spines) with optional subtle grid."""
  opts = arg1_options if isinstance(arg1_options, dict) else {}
  if "grid" in kwargs:
    grid_enabled = bool(kwargs.pop("grid"))
  else:
    grid_enabled = bool(opts.get("grid", True))

  #Reset global rcParams strictly to Matplotlib defaults
  mpl.rcdefaults()
  plt.style.use("default")
  mpl.rcParams["savefig.dpi"] = 300

  if arg0_ax is not None:
    for spine_name in ("top", "right", "bottom", "left"):
      if spine_name in arg0_ax.spines:
        arg0_ax.spines[spine_name].set_visible(True)
    if grid_enabled:
      arg0_ax.grid(True, linestyle=":", linewidth=0.5, alpha=0.35)
    else:
      arg0_ax.grid(False)


def euro_log_formatter (arg0_semantic=True, arg1_digits=2):
  """Returns a Matplotlib FuncFormatter formatting positive log-axis ticks as plain European/semantic numerals (never `10^k`)."""
  use_semantic = bool(arg0_semantic)
  digits = int(arg1_digits)

  def _fmt (arg0_x, arg1_pos):
    val = float(arg0_x)
    if not math.isfinite(val) or val <= 0.0:
      return ""
    if val >= 1.0:
      if use_semantic:
        return format_semantic_population(val)
      if abs(val - round(val)) < 1e-6:
        return f"{int(round(val)):,}".replace(",", ".")
      return format_euro_number(val, digits)
    if val >= 1e-4:
      eff_digits = max(digits, 4 if val < 1e-3 else (3 if val < 1e-2 else digits))
      return format_euro_number(val, eff_digits)
    if val < 1e-9:
      return "0"
    return format_euro_number(val, max(digits, 6))

  #Return statement
  return mticker.FuncFormatter(_fmt)


def euro_tick_formatter (arg0_digits=2):
  """Returns a Matplotlib FuncFormatter formatting fractional axis ticks with European decimal commas."""
  digits = int(arg0_digits)

  #Return statement
  return mticker.FuncFormatter(lambda arg0_x, arg1_pos: format_euro_number(arg0_x, digits))


def format_euro_number (arg0_value, arg1_digits=2):
  """Formats numeric values using EN-GB European decimal commas (e.g. `58,88`)."""
  digits = int(arg1_digits)
  val = float(arg0_value)
  formatted = f"{val:,.{digits}f}"
  formatted = formatted.replace(",", "__THOUS__").replace(".", ",").replace("__THOUS__", ".")
  if "," in formatted:
    formatted = formatted.rstrip("0").rstrip(",")

  #Return statement
  return formatted


def format_mathtext_euro (arg0_value, arg1_digits=2):
  """Formats a numeric value with `{,}` European decimal comma for zero-space Matplotlib `$...$` MathText."""
  euro_str = format_euro_number(arg0_value, arg1_digits)

  #Return statement
  return euro_str.replace(",", "{,}")


def format_semantic_population (arg0_value):
  """Formats population magnitudes with semantic suffixes (`k`, `M`, `B`, `T`)."""
  val = float(arg0_value)
  abs_val = abs(val)
  if abs_val >= 1e12:
    return f"{format_euro_number(val / 1e12, 2)}T"
  if abs_val >= 1e9:
    return f"{format_euro_number(val / 1e9, 2)}B"
  if abs_val >= 1e6:
    return f"{format_euro_number(val / 1e6, 2)}M"
  if abs_val >= 1e3:
    return f"{format_euro_number(val / 1e3, 1)}k"

  #Return statement
  return f"{int(round(val)):,}".replace(",", ".")


def mute_rgb_hex (arg0_rgb, arg1_idx=0, arg2_blend=0.45):
  """Blends vivid areal-mask RGB tuples toward warm parchment for legible vector overlays."""
  fallback = [
    (91, 143, 185), (129, 178, 126), (221, 154, 102), (168, 134, 186),
    (204, 118, 114), (108, 174, 168), (195, 174, 105), (138, 152, 194)
  ]
  if isinstance(arg0_rgb, (list, tuple)) and len(arg0_rgb) >= 3:
    r0, g0, b0 = int(arg0_rgb[0]), int(arg0_rgb[1]), int(arg0_rgb[2])
  else:
    r0, g0, b0 = fallback[int(arg1_idx) % len(fallback)]
  t = max(0.0, min(1.0, float(arg2_blend)))
  rm = max(0, min(255, int(round((1.0 - t) * r0 + t * 244.0))))
  gm = max(0, min(255, int(round((1.0 - t) * g0 + t * 241.0))))
  bm = max(0, min(255, int(round((1.0 - t) * b0 + t * 234.0))))

  #Return statement
  return f"#{rm:02x}{gm:02x}{bm:02x}"


def pad_projected_bounds (arg0_bounds, arg1_target_aspect=1.48, arg2_pad_factor=1.14, arg3_min_span_km=280.0):
  """Symmetrically pads projected Equal-Area bounds (`[xmin, ymin, xmax, ymax]`) without ocean overextension."""
  x0, y0, x1, y1 = [float(v) for v in arg0_bounds]
  aspect = max(0.15, float(arg1_target_aspect))
  pad_f = max(1.0, float(arg2_pad_factor))
  min_span = max(10.0, float(arg3_min_span_km))

  cx = 0.5 * (x0 + x1)
  cy = 0.5 * (y0 + y1)
  w = max((x1 - x0) * pad_f, min_span)
  h = max((y1 - y0) * pad_f, min_span / aspect)
  if w / h > aspect:
    h = w / aspect
  else:
    w = h * aspect

  #Return statement
  return (cx - 0.5 * w, cx + 0.5 * w), (cy - 0.5 * h, cy + 0.5 * h)


def place_inbounds_callouts (arg0_fig, arg1_ax, arg2_items, arg3_proj=None, arg4_xlim=None, arg5_ylim=None, arg6_options=None):
  """Places callout annotations inside panel spines using live renderer bboxes with zero overlap."""
  opts = arg6_options if isinstance(arg6_options, dict) else {}
  max_labels = int(opts.get("max_labels", 8))
  min_sep_px = float(opts.get("min_sep_px", 36.0))
  fontsize = float(opts.get("fontsize", 6.4))
  margin_px = float(opts.get("margin_px", 6.0))
  dot_col = opts.get("dot_color", "#b91c1c")

  xlim = arg4_xlim if arg4_xlim is not None else arg1_ax.get_xlim()
  ylim = arg5_ylim if arg5_ylim is not None else arg1_ax.get_ylim()
  x0_lim, x1_lim = float(xlim[0]), float(xlim[1])
  y0_lim, y1_lim = float(ylim[0]), float(ylim[1])

  in_pts = []
  for it in arg2_items:
    if isinstance(it, dict):
      lbl = str(it.get("label", ""))
      raw_x = float(it.get("lon", it.get("x", 0.0)))
      raw_y = float(it.get("lat", it.get("y", 0.0)))
    else:
      lbl, raw_x, raw_y = str(it[0]), float(it[1]), float(it[2])
    if arg3_proj is not None and hasattr(arg3_proj, "fwd_pt"):
      px, py = arg3_proj.fwd_pt(raw_x, raw_y)
    else:
      px, py = raw_x, raw_y
    if x0_lim <= px <= x1_lim and y0_lim <= py <= y1_lim:
      in_pts.append((lbl, px, py))
  if not in_pts:
    return []

  arg0_fig.canvas.draw()
  rend = arg0_fig.canvas.get_renderer()
  ax_bb = arg1_ax.get_window_extent(rend)
  safe_bb = Bbox.from_extents(
    ax_bb.x0 + margin_px,
    ax_bb.y0 + margin_px,
    ax_bb.x1 - margin_px,
    ax_bb.y1 - margin_px
  )

  occupied = []
  for child_ax in arg1_ax.child_axes:
    if child_ax.get_visible():
      occupied.append(child_ax.get_window_extent(rend).expanded(1.04, 1.08))
  leg = arg1_ax.get_legend()
  if leg is not None and leg.get_visible():
    occupied.append(leg.get_window_extent(rend).expanded(1.04, 1.06))
  for t_ex in arg1_ax.texts:
    if t_ex.get_visible() and t_ex.get_text().strip():
      occupied.append(t_ex.get_window_extent(rend).expanded(1.05, 1.12))

  disp_pts = []
  placed_anchors = []
  for lbl, px, py in in_pts:
    dx_p, dy_p = arg1_ax.transData.transform((px, py))
    if any(((dx_p - axp) ** 2 + (dy_p - ayp) ** 2) ** 0.5 < min_sep_px for axp, ayp in placed_anchors):
      continue
    placed_anchors.append((dx_p, dy_p))
    disp_pts.append((lbl, px, py, dx_p, dy_p))
    occupied.append(Bbox.from_bounds(dx_p - 5.5, dy_p - 5.5, 11.0, 11.0))
    if len(disp_pts) >= max_labels:
      break

  import math
  offsets_px = []
  for rad in (28.0, 48.0, 72.0, 100.0):
    for ang_deg in (30, 150, 330, 210, 75, 105, 255, 285):
      ar = math.radians(ang_deg)
      offsets_px.append((rad * 1.15 * math.cos(ar), rad * 0.85 * math.sin(ar)))

  placed = []
  inv_trans = arg1_ax.transData.inverted()
  for lbl, px, py, dx_p, dy_p in disp_pts:
    t_obj = arg1_ax.text(
      px, py, lbl, fontsize=fontsize, color="#0f172a", ha="center", va="center", zorder=10.0,
      bbox=dict(boxstyle="round,pad=0.14", facecolor="white", edgecolor="#475569", alpha=0.95, linewidth=0.5)
    )
    chosen_bb = None
    chosen_xy = None
    for ox, oy in offsets_px:
      tx_w, ty_w = inv_trans.transform((dx_p + ox, dy_p + oy))
      t_obj.set_position((tx_w, ty_w))
      arg0_fig.canvas.draw()
      bb_cur = t_obj.get_window_extent(rend).expanded(1.05, 1.14)
      if not (bb_cur.x0 >= safe_bb.x0 and bb_cur.x1 <= safe_bb.x1 and bb_cur.y0 >= safe_bb.y0 and bb_cur.y1 <= safe_bb.y1):
        continue
      if any(bb_cur.overlaps(o_bb) for o_bb in occupied):
        continue
      chosen_bb = bb_cur
      chosen_xy = (tx_w, ty_w)
      break

    if chosen_xy is None:
      t_obj.remove()
      continue
    arg1_ax.plot([px, chosen_xy[0]], [py, chosen_xy[1]], color="#1e293b", linewidth=0.55, zorder=6.0)
    arg1_ax.scatter([px], [py], s=22.0, c=dot_col, edgecolors="white", linewidths=0.60, zorder=7.0)
    occupied.append(chosen_bb)
    placed.append(t_obj)

  #Return statement
  return placed


def save_viscount_figure (arg0_fig, arg1_output_path, arg2_dpi=300, arg3_options=None, **kwargs):
  """Saves a Matplotlib figure cleanly at print resolution after strict layout/occlusion verification."""
  opts = arg3_options if isinstance(arg3_options, dict) else {}
  dpi_val = int(kwargs.pop("dpi", arg2_dpi))
  bbox_mode = opts.get("bbox_inches", "tight")
  verify_enabled = bool(opts.get("verify_layout", True))
  strict_enabled = bool(opts.get("strict_layout", True))
  if verify_enabled:
    verify_panel_bounds_and_overlaps(
      arg0_fig,
      os.path.basename(str(arg1_output_path)),
      {"strict": strict_enabled}
    )
  out_dir = os.path.dirname(str(arg1_output_path))
  if out_dir:
    os.makedirs(out_dir, exist_ok=True)
  arg0_fig.savefig(arg1_output_path, dpi=dpi_val, bbox_inches=bbox_mode, facecolor="white")
  plt.close(arg0_fig)


def verify_panel_bounds_and_overlaps (arg0_fig, arg1_label="", arg2_options=None):
  """Audits rendered text, legends and child insets for panel/canvas bleeds and pairwise overlap."""
  opts = arg2_options if isinstance(arg2_options, dict) else {}
  tol = float(opts.get("tol_px", 2.5))
  strict = bool(opts.get("strict", False))

  arg0_fig.canvas.draw()
  rend = arg0_fig.canvas.get_renderer()
  fig_bb = arg0_fig.bbox
  child_set = {c_ax for p_ax in arg0_fig.axes for c_ax in p_ax.child_axes}
  top_axes = [(ax, ax.get_window_extent(rend)) for ax in arg0_fig.axes if ax not in child_set and ax.get_visible()]

  panel_bleeds = []
  canvas_bleeds = []
  overlaps = []

  def check_canvas (arg0_name, arg1_bb):
    if (
      arg1_bb.x0 < fig_bb.x0 - tol
      or arg1_bb.x1 > fig_bb.x1 + tol
      or arg1_bb.y0 < fig_bb.y0 - tol
      or arg1_bb.y1 > fig_bb.y1 + tol
    ):
      canvas_bleeds.append(f"{arg1_label}: '{arg0_name}' exceeds figure canvas bbox.")

  for ax in arg0_fig.axes:
    if not ax.get_visible():
      continue
    ax_bb = ax.get_window_extent(rend)
    local_boxes = []

    for child_ax in ax.child_axes:
      if child_ax.get_visible():
        c_bb = child_ax.get_window_extent(rend)
        local_boxes.append(("inset_axes", c_bb))

    leg = ax.get_legend()
    if leg is not None and leg.get_visible():
      leg_bb = leg.get_window_extent(rend)
      check_canvas("axes_legend", leg_bb)
      cx_l = 0.5 * (leg_bb.x0 + leg_bb.x1)
      cy_l = 0.5 * (leg_bb.y0 + leg_bb.y1)
      if ax_bb.x0 <= cx_l <= ax_bb.x1 and ax_bb.y0 <= cy_l <= ax_bb.y1:
        if (
          leg_bb.x0 < ax_bb.x0 - tol
          or leg_bb.x1 > ax_bb.x1 + tol
          or leg_bb.y0 < ax_bb.y0 - tol
          or leg_bb.y1 > ax_bb.y1 + tol
        ):
          panel_bleeds.append(f"{arg1_label}: interior axes legend crosses panel spine.")
      local_boxes.append(("legend", leg_bb))

    for t in ax.texts:
      if not t.get_visible():
        continue
      txt_s = t.get_text().strip()
      if not txt_s:
        continue
      bb = t.get_window_extent(rend)
      check_canvas(txt_s, bb)
      is_ext_header = False
      if t.get_transform() == ax.transAxes:
        px_a, py_a = t.get_position()
        if py_a > 1.0 or py_a < 0.0 or px_a > 1.0 or px_a < 0.0:
          is_ext_header = True
      if not is_ext_header:
        if (
          bb.x0 < ax_bb.x0 - tol
          or bb.x1 > ax_bb.x1 + tol
          or bb.y0 < ax_bb.y0 - tol
          or bb.y1 > ax_bb.y1 + tol
        ):
          panel_bleeds.append(f"{arg1_label}: label '{txt_s}' bleeds outside panel spine.")
        local_boxes.append((txt_s, bb))

    for i in range(len(local_boxes)):
      nm_i, bb_i = local_boxes[i]
      for x in range(i + 1, len(local_boxes)):
        nm_x, bb_x = local_boxes[x]
        if bb_i.overlaps(bb_x):
          inter_w = min(bb_i.x1, bb_x.x1) - max(bb_i.x0, bb_x.x0)
          inter_h = min(bb_i.y1, bb_x.y1) - max(bb_i.y0, bb_x.y0)
          if inter_w > 2.0 and inter_h > 2.0:
            overlaps.append(f"{arg1_label}: '{nm_i}' overlaps '{nm_x}' ({inter_w:.1f}x{inter_h:.1f} px).")

    for title_art in (ax.title, ax.xaxis.label, ax.yaxis.label):
      if title_art.get_visible() and title_art.get_text().strip():
        t_txt = title_art.get_text().strip()
        t_bb = title_art.get_window_extent(rend)
        check_canvas(t_txt, t_bb)
        for other_ax, o_bb in top_axes:
          if other_ax is ax or other_ax in ax.child_axes or ax in other_ax.child_axes:
            continue
          if t_bb.overlaps(o_bb):
            inter_w = min(t_bb.x1, o_bb.x1) - max(t_bb.x0, o_bb.x0)
            inter_h = min(t_bb.y1, o_bb.y1) - max(t_bb.y0, o_bb.y0)
            if inter_w > 4.0 and inter_h > 4.0:
              overlaps.append(f"{arg1_label}: '{t_txt}' overlaps adjacent panel.")
        if title_art is ax.title:
          for nm_loc, bb_loc in local_boxes:
            if t_bb.overlaps(bb_loc):
              inter_w = min(t_bb.x1, bb_loc.x1) - max(t_bb.x0, bb_loc.x0)
              inter_h = min(t_bb.y1, bb_loc.y1) - max(t_bb.y0, bb_loc.y0)
              if inter_w > 3.0 and inter_h > 3.0:
                overlaps.append(f"{arg1_label}: subplot title '{t_txt}' overlaps '{nm_loc}'.")

    # Check visible tick labels for pairwise overlap, axis-label overlap and adjacent panel collision
    for axis_tag, tick_list, axis_lbl in (
      ("xtick", ax.get_xticklabels(), ax.xaxis.label),
      ("ytick", ax.get_yticklabels(), ax.yaxis.label),
    ):
      t_boxes = []
      for tl in tick_list:
        if not tl.get_visible() or not tl.get_text().strip():
          continue
        tl_bb = tl.get_window_extent(rend)
        if tl_bb.width <= 0.5 or tl_bb.height <= 0.5:
          continue
        t_boxes.append((tl.get_text().strip(), tl_bb))
      for i in range(len(t_boxes)):
        nm_i, bb_i = t_boxes[i]
        for x in range(i + 1, len(t_boxes)):
          nm_x, bb_x = t_boxes[x]
          if bb_i.overlaps(bb_x):
            inter_w = min(bb_i.x1, bb_x.x1) - max(bb_i.x0, bb_x.x0)
            inter_h = min(bb_i.y1, bb_x.y1) - max(bb_i.y0, bb_x.y0)
            if inter_w > 2.5 and inter_h > 2.5:
              overlaps.append(f"{arg1_label}: {axis_tag} '{nm_i}' overlaps '{nm_x}' ({inter_w:.1f}x{inter_h:.1f} px).")
        if axis_lbl.get_visible() and axis_lbl.get_text().strip():
          al_bb = axis_lbl.get_window_extent(rend)
          if bb_i.overlaps(al_bb):
            inter_w = min(bb_i.x1, al_bb.x1) - max(bb_i.x0, al_bb.x0)
            inter_h = min(bb_i.y1, al_bb.y1) - max(bb_i.y0, al_bb.y0)
            if inter_w > 3.0 and inter_h > 3.0:
              overlaps.append(f"{arg1_label}: {axis_tag} '{nm_i}' overlaps axis label '{axis_lbl.get_text().strip()}'.")

  if getattr(arg0_fig, "_suptitle", None) is not None and arg0_fig._suptitle.get_visible():
    st_bb = arg0_fig._suptitle.get_window_extent(rend)
    check_canvas(arg0_fig._suptitle.get_text().strip(), st_bb)
    for ax_top, a_bb in top_axes:
      if st_bb.overlaps(a_bb):
        inter_w = min(st_bb.x1, a_bb.x1) - max(st_bb.x0, a_bb.x0)
        inter_h = min(st_bb.y1, a_bb.y1) - max(st_bb.y0, a_bb.y0)
        if inter_w > 3.0 and inter_h > 3.0:
          overlaps.append(f"{arg1_label}: suptitle overlaps subplot panel.")
      if ax_top.title.get_visible() and ax_top.title.get_text().strip():
        at_bb = ax_top.title.get_window_extent(rend)
        if st_bb.overlaps(at_bb):
          inter_w = min(st_bb.x1, at_bb.x1) - max(st_bb.x0, at_bb.x0)
          inter_h = min(st_bb.y1, at_bb.y1) - max(st_bb.y0, at_bb.y0)
          if inter_w > 3.0 and inter_h > 3.0:
            overlaps.append(f"{arg1_label}: suptitle overlaps subplot title '{ax_top.title.get_text().strip()}'.")

  for fl in arg0_fig.legends:
    if fl.get_visible():
      fl_bb = fl.get_window_extent(rend)
      check_canvas("figure_legend", fl_bb)
      for _ax, a_bb in top_axes:
        if fl_bb.overlaps(a_bb):
          inter_w = min(fl_bb.x1, a_bb.x1) - max(fl_bb.x0, a_bb.x0)
          inter_h = min(fl_bb.y1, a_bb.y1) - max(fl_bb.y0, a_bb.y0)
          if inter_w > 3.0 and inter_h > 3.0:
            overlaps.append(f"{arg1_label}: figure legend overlaps subplot panel.")

  result = {
    "canvas_bleeds": canvas_bleeds,
    "ok": (len(panel_bleeds) == 0 and len(canvas_bleeds) == 0 and len(overlaps) == 0),
    "overlaps": overlaps,
    "panel_bleeds": panel_bleeds
  }
  if not result["ok"] and strict:
    issues = panel_bleeds + canvas_bleeds + overlaps
    raise ValueError(f"Figure layout check failed ({len(issues)} issue(s)): " + " | ".join(issues[:5]))

  #Return statement
  return result


# ==============================================================================
# Relocated Subadmin QA Rendering & Domain Mask Helpers (Self-Contained Python)
# ==============================================================================

_SUBADMIN_GRID_W = 4320
_SUBADMIN_GRID_H = 2160
import re as _re
AHISTORICAL_FRONTIER_RE = _re.compile(
  r"\b(unadministered|sertoes\s+interiores|terra\s+das\s+amazonas|wild\s+coast|epi-jomon|ezochi|jurchen\s+frontier|tupi-tapuia\s+frontier|frontier\s+sphere|tribal\s+interior|no\s+man'?s\s+land|terras\s+nao\s+distribuidas|terra\s+incognita)\b",
  _re.IGNORECASE,
)


def _strip_json5_comments(arg0_text):
  """Strips // and /* */ comments and trailing commas from JSON5 text for stdlib json parsing."""
  out = []
  i = 0
  n = len(arg0_text)
  in_str = False
  quote_ch = ""
  while i < n:
    ch = arg0_text[i]
    if in_str:
      out.append(ch)
      if ch == "\\" and i + 1 < n:
        out.append(arg0_text[i + 1])
        i += 2
        continue
      if ch == quote_ch:
        in_str = False
      i += 1
      continue
    if ch in ('"', "'"):
      in_str = True
      quote_ch = ch
      out.append(ch)
      i += 1
      continue
    if ch == "/" and i + 1 < n and arg0_text[i + 1] == "/":
      while i < n and arg0_text[i] != "\n":
        i += 1
      continue
    if ch == "/" and i + 1 < n and arg0_text[i + 1] == "*":
      i += 2
      while i + 1 < n and not (arg0_text[i] == "*" and arg0_text[i + 1] == "/"):
        i += 1
      i += 2
      continue
    out.append(ch)
    i += 1
  cleaned = "".join(out)
  return _re.sub(r",(\s*[}\]])", r"\1", cleaned)


def is_ahistorical_frontier_unit(arg0_unit):
  """Returns True iff unit is an unadministered frontier placeholder rather than an attested polity."""
  if not isinstance(arg0_unit, dict):
    return False
  if arg0_unit.get("is_unadministered") or arg0_unit.get("is_ahistorical") or arg0_unit.get("is_unadministered_frontier"):
    return True
  if arg0_unit.get("is_recognised_tribal_polity") or arg0_unit.get("is_attested_frontier_province"):
    return False
  nm = str(arg0_unit.get("name") or arg0_unit.get("unit_name") or "")
  return bool(AHISTORICAL_FRONTIER_RE.search(nm))


def load_domain_land_mask(arg0_svea_root, arg1_macro_mask_path=None):
  """Loads a boolean 2160x4320 land mask from Hollinger `land_area_2026.png` (`> 0`) or NE-10m cache."""
  import numpy as np
  from PIL import Image
  mask = np.zeros((_SUBADMIN_GRID_H, _SUBADMIN_GRID_W), dtype=bool)
  hol_p = os.path.join(arg0_svea_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png")
  cache_npy = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_land_4320x2160.npy")
  if os.path.exists(hol_p):
    raw = np.asarray(Image.open(hol_p).convert("RGBA"), dtype=np.uint8)
    arr = raw.reshape(-1, 4).view(">f4").reshape(_SUBADMIN_GRID_H, _SUBADMIN_GRID_W)
    zero_rgba = (raw[:, :, 0] | raw[:, :, 1] | raw[:, :, 2] | raw[:, :, 3]) == 0
    mask = (~zero_rgba) & np.isfinite(arr) & (arr > 0.0)
  elif os.path.exists(cache_npy):
    mask = np.load(cache_npy)

  if arg1_macro_mask_path and os.path.exists(arg1_macro_mask_path):
    arr = np.array(Image.open(arg1_macro_mask_path).convert("RGBA"))
    dom = (arr[:, :, 3] > 0) & ((arr[:, :, 0].astype(np.int32) + arr[:, :, 1] + arr[:, :, 2]) > 0)
    return mask & dom
  return mask


def load_project_macro_domain_mask(arg0_svea_root, arg1_region):
  """Loads the unioned boolean 2160x4320 domain mask from a region's `*_areal_masks.json5`."""
  import json
  import numpy as np
  from PIL import Image
  reg = str(arg1_region or "").strip().upper()
  reg_dir = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional", reg)
  if not os.path.isdir(reg_dir):
    return None

  manifest_path = None
  for scan_d in [os.path.join(reg_dir, "manifests"), reg_dir]:
    if not os.path.isdir(scan_d):
      continue
    for fn in sorted(os.listdir(scan_d)):
      if _re.search(r"areal_masks.*\.json5?$", fn, _re.I):
        manifest_path = os.path.join(scan_d, fn)
        break
    if manifest_path:
      break
  if not manifest_path:
    return None

  with open(manifest_path, "r", encoding="utf-8") as fh:
    raw_txt = fh.read()
  try:
    manifest = json.loads(_strip_json5_comments(raw_txt))
  except Exception:
    manifest = {}

  mask_paths = []
  sub_srcs = manifest.get("substrata_sources") if isinstance(manifest, dict) else None
  if isinstance(sub_srcs, dict):
    for src in sub_srcs.values():
      if isinstance(src, dict) and src.get("domain_mask_png"):
        mask_paths.append(os.path.join(arg0_svea_root, src["domain_mask_png"]))
  if not mask_paths:
    for m in _re.findall(r'domain_mask_png["\']?\s*:\s*["\']([^"\']+)["\']', raw_txt):
      mask_paths.append(os.path.join(arg0_svea_root, m))
  if not mask_paths and isinstance(manifest, dict) and isinstance(manifest.get("macro_mask"), dict):
    mp = manifest["macro_mask"].get("mask_path")
    if mp:
      mask_paths.append(os.path.join(arg0_svea_root, mp))

  union_dom = None
  for mp in mask_paths:
    if not os.path.exists(mp):
      continue
    arr = np.array(Image.open(mp).convert("RGBA"))
    dom = (arr[:, :, 3] > 0) & ((arr[:, :, 0].astype(np.int32) + arr[:, :, 1] + arr[:, :, 2]) > 0)
    union_dom = dom if union_dom is None else (union_dom | dom)
  return union_dom


def _compute_antimeridian_shift(arg0_id_grid):
  """Returns horizontal roll offset for an antimeridian-crossing 2160x4320 grid, or 0."""
  import numpy as np
  col_active = np.any(arg0_id_grid > 0, axis=0)
  if not (np.any(col_active[:180]) and np.any(col_active[-180:])):
    return 0
  best_len = 0
  best_end = 0
  cur_len = 0
  for idx, active in enumerate(col_active):
    if not active:
      cur_len += 1
      if cur_len > best_len:
        best_len = cur_len
        best_end = idx + 1
    else:
      cur_len = 0
  if best_len < 360:
    return 0
  return -best_end


def _unwrap_antimeridian_grid(arg0_id_grid):
  """Rolls an antimeridian-crossing 2160x4320 grid horizontally so landmasses are contiguous."""
  import numpy as np
  sh = _compute_antimeridian_shift(arg0_id_grid)
  return np.roll(arg0_id_grid, sh, axis=1) if sh != 0 else arg0_id_grid


def _compute_core_and_outlier_bboxes(arg0_id_grid, arg1_pad=10):
  """Separates contiguous core landmass bbox from distant micro-island outlier bboxes."""
  import numpy as np
  from scipy import ndimage
  fg = arg0_id_grid > 0
  total_fg = int(np.sum(fg))
  labeled, n_comp = ndimage.label(fg, structure=np.ones((3, 3), dtype=int))
  if n_comp <= 1:
    ys, xs = np.where(fg)
    r0 = max(0, int(ys.min()) - arg1_pad)
    r1 = min(_SUBADMIN_GRID_H, int(ys.max()) + arg1_pad + 1)
    c0 = max(0, int(xs.min()) - arg1_pad)
    c1 = min(_SUBADMIN_GRID_W, int(xs.max()) + arg1_pad + 1)
    return (r0, r1, c0, c1), []

  sizes = np.bincount(labeled.ravel())
  slices = ndimage.find_objects(labeled)
  main_cid = int(np.argmax(sizes[1:])) + 1
  ms = slices[main_cid - 1]
  core_box = [ms[0].start, ms[0].stop, ms[1].start, ms[1].stop]
  core_cids = {main_cid}
  min_major_px = max(40, int(0.015 * total_fg))

  changed = True
  while changed:
    changed = False
    for cid in range(1, n_comp + 1):
      if cid in core_cids or slices[cid - 1] is None:
        continue
      sl = slices[cid - 1]
      r0, r1, c0, c1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
      near_v = (r1 >= core_box[0] - 144) and (r0 <= core_box[1] + 144)
      near_h = (c1 >= core_box[2] - 180) and (c0 <= core_box[3] + 180)
      if int(sizes[cid]) >= min_major_px or (near_v and near_h):
        core_cids.add(cid)
        core_box[0] = min(core_box[0], r0)
        core_box[1] = max(core_box[1], r1)
        core_box[2] = min(core_box[2], c0)
        core_box[3] = max(core_box[3], c1)
        changed = True

  core_px = sum(int(sizes[c]) for c in core_cids)
  if core_px < 0.85 * total_fg:
    ys, xs = np.where(fg)
    core_box = [int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1]
    outlier_boxes = []
  else:
    outliers = []
    for cid in range(1, n_comp + 1):
      if cid not in core_cids and slices[cid - 1] is not None and int(sizes[cid]) >= 2:
        sl = slices[cid - 1]
        outliers.append((int(sizes[cid]), sl[0].start, sl[0].stop, sl[1].start, sl[1].stop))
    outliers.sort(reverse=True)
    outlier_boxes = []
    for _, or0, or1, oc0, oc1 in outliers:
      merged = False
      for idx, ob in enumerate(outlier_boxes):
        if or1 >= ob[0] - 80 and or0 <= ob[1] + 80 and oc1 >= ob[2] - 100 and oc0 <= ob[3] + 100:
          outlier_boxes[idx] = [min(ob[0], or0), max(ob[1], or1), min(ob[2], oc0), max(ob[3], oc1)]
          merged = True
          break
      if not merged and len(outlier_boxes) < 2:
        outlier_boxes.append([or0, or1, oc0, oc1])

  core_padded = (
    max(0, core_box[0] - arg1_pad),
    min(_SUBADMIN_GRID_H, core_box[1] + arg1_pad),
    max(0, core_box[2] - arg1_pad),
    min(_SUBADMIN_GRID_W, core_box[3] + arg1_pad),
  )
  out_padded = [(max(0, ob[0] - 6), min(_SUBADMIN_GRID_H, ob[1] + 6), max(0, ob[2] - 6), min(_SUBADMIN_GRID_W, ob[3] + 6)) for ob in outlier_boxes]
  return core_padded, out_padded


def _build_panel_rgb(arg0_crop_ids, arg1_dens_by_id, arg2_vmin, arg3_vmax, arg4_palette, arg5_unassigned_land=None):
  """Builds crisp RGBA-derived RGB panels with 1px boundaries, grey null-pop and muted sand tint."""
  import numpy as np
  ocean_rgb = np.array([0.933, 0.945, 0.965], dtype=np.float32)
  sand_rgb = np.array([0.918, 0.902, 0.875], dtype=np.float32)
  null_rgb = np.array([0.78, 0.78, 0.78], dtype=np.float32)
  border_rgb = np.array([0.20, 0.20, 0.22], dtype=np.float32)

  ch, cw = arg0_crop_ids.shape
  mapped = np.where(arg0_crop_ids > 0, (arg0_crop_ids % (len(arg4_palette) - 1)) + 1, 0)
  panel0 = arg4_palette[mapped].copy()
  panel0[arg0_crop_ids == 0] = ocean_rgb
  if arg5_unassigned_land is not None:
    panel0[arg5_unassigned_land & (arg0_crop_ids == 0)] = sand_rgb

  diff_r = (arg0_crop_ids[:, :-1] > 0) & (arg0_crop_ids[:, 1:] > 0) & (arg0_crop_ids[:, :-1] != arg0_crop_ids[:, 1:])
  diff_d = (arg0_crop_ids[:-1, :] > 0) & (arg0_crop_ids[1:, :] > 0) & (arg0_crop_ids[:-1, :] != arg0_crop_ids[1:, :])
  b_mask = np.zeros((ch, cw), dtype=bool)
  b_mask[:, :-1] |= diff_r
  b_mask[:-1, :] |= diff_d
  panel0[b_mask] = border_rgb

  u_vals, inv = np.unique(arg0_crop_ids, return_inverse=True)
  lut = np.empty((len(u_vals), 3), dtype=np.float32)
  cmap = plt.get_cmap("viridis")
  span = max(1e-6, arg3_vmax - arg2_vmin)
  for idx_u, uid in enumerate(u_vals):
    if uid <= 0:
      lut[idx_u] = ocean_rgb
    else:
      dval = arg1_dens_by_id.get(int(uid))
      if dval is not None:
        t = min(1.0, max(0.0, (dval - arg2_vmin) / span))
        lut[idx_u] = cmap(t)[:3]
      else:
        lut[idx_u] = null_rgb
  panel1 = lut[inv].reshape((ch, cw, 3))
  panel1[b_mask] = border_rgb
  return panel0, panel1


def render_subadmin_qa_visual(arg0_region, arg1_year, arg2_png_path, arg3_meta_path, arg4_out_png):
  """Renders an unwrapped, latitude-aspect-corrected QA `.png` with micro-island insets and clear null shading."""
  import json
  import numpy as np
  from mpl_toolkits.axes_grid1.inset_locator import inset_axes
  from PIL import Image
  from scipy import ndimage

  rgba = np.array(Image.open(arg2_png_path).convert("RGBA"))
  fg = rgba[:, :, 3] > 0
  id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
  id_grid[~fg] = 0
  if not np.any(id_grid > 0):
    return None

  shift_cols = _compute_antimeridian_shift(id_grid)
  if shift_cols != 0:
    id_grid = np.roll(id_grid, shift_cols, axis=1)
  (r0, r1, c0, c1), outlier_boxes = _compute_core_and_outlier_bboxes(id_grid, arg1_pad=10)
  crop_ids = id_grid[r0:r1, c0:c1]

  with open(arg3_meta_path, "r", encoding="utf-8") as fh:
    meta = json.load(fh)
  units = meta.get("units", [])
  unassigned_land_crop = None
  if meta.get("has_unadministered_interior"):
    svea_root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../.."))
    dom_m = load_project_macro_domain_mask(svea_root, arg0_region)
    land_m = load_domain_land_mask(svea_root)
    if dom_m is not None and land_m is not None:
      dl = dom_m & land_m
      if shift_cols != 0:
        dl = np.roll(dl, shift_cols, axis=1)
      unassigned_land_crop = dl[r0:r1, c0:c1]

  full_lat_rows = 90.0 - (np.arange(_SUBADMIN_GRID_H) + 0.5) * (180.0 / _SUBADMIN_GRID_H)
  full_row_km2 = np.maximum(0.01, np.cos(np.deg2rad(full_lat_rows))) * 85.44
  core_ys, _ = np.where(crop_ids > 0)
  median_lat = 90.0 - (float(np.median(core_ys) + r0) + 0.5) * (180.0 / _SUBADMIN_GRID_H) if len(core_ys) > 0 else 0.0
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(median_lat)))

  fg_ys, fg_xs = np.where(id_grid > 0)
  fg_uids = id_grid[fg_ys, fg_xs]
  fg_km2 = full_row_km2[fg_ys]
  area_by_id = {}
  for uid_val, km2_val in zip(fg_uids, fg_km2):
    uid_i = int(uid_val)
    area_by_id[uid_i] = area_by_id.get(uid_i, 0.0) + float(km2_val)

  total_pop = 0.0
  enum_count = 0
  null_count = 0
  pop_by_id = {}
  name_by_id = {}
  dens_by_id = {}
  for u in units:
    uid = int(u["id"])
    name_by_id[uid] = str(u.get("name", uid))
    p = u.get("population")
    if p is not None and float(p) > 0:
      pop_f = float(p)
      pop_by_id[uid] = pop_f
      total_pop += pop_f
      enum_count += 1
      km2_u = area_by_id.get(uid, 0.0)
      if km2_u > 0:
        dens_by_id[uid] = math.log10(max(1e-3, pop_f / km2_u))
    elif p is not None and float(p) == 0:
      enum_count += 1
    else:
      null_count += 1

  dens_vals = list(dens_by_id.values())
  vmin = min(dens_vals) if dens_vals else -2.0
  vmax = max(dens_vals) if dens_vals else 2.0
  if abs(vmax - vmin) < 0.25:
    vmin -= 0.5
    vmax += 0.5

  palette = np.array([[0.933, 0.945, 0.965]] + [plt.cm.tab20(i % 20)[:3] for i in range(max(24, int(id_grid.max()) + 1))], dtype=np.float32)
  panel0, panel1 = _build_panel_rgb(crop_ids, dens_by_id, vmin, vmax, palette, unassigned_land_crop)

  crop_h, crop_w = crop_ids.shape
  panel_ratio = crop_w / max(1.0, crop_h * px_aspect)
  has_pop = total_pop > 0 and len(dens_vals) > 0

  if not has_pop:
    fig_w = 11.5
    fig_h = min(8.8, max(5.2, fig_w / max(0.45, panel_ratio) + 0.9))
    fig, ax0 = plt.subplots(1, 1, figsize=(fig_w, fig_h), dpi=140)
    axes = [ax0]
  elif panel_ratio >= 1.65:
    fig_w = 13.0
    p_h = min(5.4, max(3.6, fig_w / max(0.6, panel_ratio)))
    fig_h = 2.0 * p_h + 1.1
    fig, axes = plt.subplots(2, 1, figsize=(fig_w, fig_h), dpi=140)
  else:
    p_w = 6.6
    p_h = min(7.6, max(4.4, p_w / max(0.42, panel_ratio)))
    fig_w = 2.0 * p_w + 1.2
    fig_h = p_h + 1.0
    fig, axes = plt.subplots(1, 2, figsize=(fig_w, fig_h), dpi=140)

  lvl_raw = meta.get("adm_level")
  lvl_tag = f" ADM{int(lvl_raw)}" if lvl_raw is not None and str(lvl_raw).isdigit() else ""

  axes[0].imshow(panel0, interpolation="nearest", aspect=px_aspect)
  axes[0].set_title(f"{arg0_region}{lvl_tag} {arg1_year}: {len(units)} units (enum={enum_count}, null={null_count})", fontsize=10)
  axes[0].axis("off")

  if has_pop:
    axes[1].imshow(panel1, interpolation="nearest", aspect=px_aspect)
    axes[1].set_title(f"Log10 Density (pop={total_pop:,.0f}; grey=unenumerated)", fontsize=10)
    axes[1].axis("off")
    sm = plt.cm.ScalarMappable(cmap="viridis", norm=plt.Normalize(vmin=vmin, vmax=vmax))
    sm.set_array([])
    fig.colorbar(sm, ax=axes[1], fraction=0.038, pad=0.03)
  else:
    axes[0].set_title(f"{arg0_region}{lvl_tag} {arg1_year}: {len(units)} units (unenumerated boundaries, pop=0)", fontsize=10)

  if outlier_boxes:
    qh, qw = max(1, crop_h // 4), max(1, crop_w // 4)
    corner_scores = [
      ("lower left", int(np.sum(crop_ids[-qh:, :qw] > 0))),
      ("lower right", int(np.sum(crop_ids[-qh:, -qw:] > 0))),
      ("upper left", int(np.sum(crop_ids[:qh, :qw] > 0))),
      ("upper right", int(np.sum(crop_ids[:qh, -qw:] > 0))),
    ]
    corner_scores.sort(key=lambda item: item[1])
    for idx, (ir0, ir1, ic0, ic1) in enumerate(outlier_boxes[:2]):
      sub_ids = id_grid[ir0:ir1, ic0:ic1]
      ip0, _ = _build_panel_rgb(sub_ids, dens_by_id, vmin, vmax, palette)
      loc = corner_scores[idx][0]
      try:
        iax = inset_axes(axes[0], width="16%", height="16%", loc=loc, borderpad=0.5)
        iax.imshow(ip0, interpolation="nearest", aspect=px_aspect)
        iax.set_xticks([])
        iax.set_yticks([])
        iax.set_title("Islands", fontsize=6, pad=1.5)
      except Exception:
        pass

  top_uids = sorted(pop_by_id.keys(), key=lambda k: pop_by_id[k], reverse=True)[:12]
  if not top_uids:
    top_uids = sorted([int(u["id"]) for u in units if u.get("pixel_count", 0) > 0], key=lambda k: area_by_id.get(k, 0), reverse=True)[:8]
  placed_boxes = []
  min_dx = max(14.0, crop_w * 0.11)
  min_dy = max(10.0, crop_h * 0.07)
  for uid in top_uids:
    mask_u = crop_ids == uid
    if not np.any(mask_u):
      continue
    dt = ndimage.distance_transform_edt(mask_u)
    py, px = np.unravel_index(np.argmax(dt), dt.shape)
    if any(abs(px - bx) < min_dx and abs(py - by) < min_dy for bx, by in placed_boxes):
      continue
    placed_boxes.append((px, py))
    axes[0].text(px, py, name_by_id.get(uid, str(uid))[:18], fontsize=6.5, color="black", ha="center", va="center",
                 bbox={"boxstyle": "round,pad=0.14", "fc": "white", "alpha": 0.78, "lw": 0.35})
    if len(placed_boxes) >= 10:
      break

  src_lbl = ", ".join(meta.get("sources", []))[:95]
  fig.suptitle(f"{arg0_region}{lvl_tag} | {arg1_year} | Sources: {src_lbl}", fontsize=9.5)
  fig.subplots_adjust(top=0.90)
  os.makedirs(os.path.dirname(arg4_out_png), exist_ok=True)
  fig.savefig(arg4_out_png, bbox_inches="tight", pad_inches=0.12)
  plt.close(fig)
  return arg4_out_png


if __name__ == "__main__":
  import argparse
  _ap = argparse.ArgumentParser(description="VISCOUNT Matplotlib Plot & Subadmin QA Renderer")
  _ap.add_argument("--subadmin-qa", action="store_true")
  _ap.add_argument("--region", default="")
  _ap.add_argument("--year", type=int, default=0)
  _ap.add_argument("--png", default="")
  _ap.add_argument("--meta", default="")
  _ap.add_argument("--out", default="")
  _args = _ap.parse_args()
  if _args.subadmin_qa:
    render_subadmin_qa_visual(_args.region, _args.year, _args.png, _args.meta, _args.out)

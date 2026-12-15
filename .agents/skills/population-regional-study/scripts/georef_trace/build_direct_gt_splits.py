"""Builds zero-leakage 50/50 spatial checkerboard splits from manually verified direct-plate GT labels."""

import argparse
import json
import os
import statistics
import sys

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def build_checkerboard_splits(arg0_gt_dir):
  """Joins `raw_candidates.json` and `manual_labels.json` into zero-leakage train/val JSONL files."""
  #Convert from parameters
  gt_dir = str(arg0_gt_dir)
  raw_path = os.path.join(gt_dir, "raw_candidates.json")
  lbl_path = os.path.join(gt_dir, "manual_labels.json")

  #Function body
  with open(raw_path, "r", encoding="utf-8") as fh:
    raw_recs = json.load(fh)["records"]
  with open(lbl_path, "r", encoding="utf-8") as fh:
    lbl_map = json.load(fh)

  joined = []
  by_plate = {}
  for r in raw_recs:
    cid = str(r["id"])
    if cid not in lbl_map:
      raise KeyError(f"Missing manual label for {cid}")
    meta = lbl_map[cid]
    rec = {
      "angle_true_deg": int(meta.get("angle_true_deg", 0)),
      "category": str(r["plate"]),
      "craft_angle_deg": float(r.get("craft_angle_deg", 0.0)),
      "cx_norm": float(r["cx_norm"]),
      "cy_norm": float(r["cy_norm"]),
      "id": cid,
      "image": str(r["image"]),
      "is_clipped": bool(meta.get("is_clipped", False)),
      "text": str(meta["text"]),
    }
    joined.append(rec)
    by_plate.setdefault(rec["category"], []).append(rec)

  train_recs = []
  val_recs = []
  val_clean_recs = []
  per_plate = {}

  for plate, recs in sorted(by_plate.items()):
    med_x = float(statistics.median(r["cx_norm"] for r in recs))
    med_y = float(statistics.median(r["cy_norm"] for r in recs))
    p_tr = []
    p_va = []
    for r in recs:
      is_tr = ((r["cx_norm"] < med_x) == (r["cy_norm"] < med_y))
      if is_tr:
        p_tr.append(r)
      else:
        p_va.append(r)

    if len(p_tr) < 15 or len(p_va) < 15:
      raise ValueError(f"Plate {plate} failed >=15 checkerboard split check: train={len(p_tr)}, val={len(p_va)}")

    p_va_clean = [r for r in p_va if not r["is_clipped"]]
    train_recs.extend(p_tr)
    val_recs.extend(p_va)
    val_clean_recs.extend(p_va_clean)
    per_plate[plate] = {
      "clipped": sum(1 for r in recs if r["is_clipped"]),
      "med_x": round(med_x, 4),
      "med_y": round(med_y, 4),
      "noise": sum(1 for r in recs if r["text"] == "<NOISE>"),
      "total": len(recs),
      "train": len(p_tr),
      "val": len(p_va),
      "val_clean": len(p_va_clean),
    }

  tr_ids = {r["id"] for r in train_recs}
  va_ids = {r["id"] for r in val_recs}
  overlap = sorted(tr_ids & va_ids)
  if overlap:
    raise AssertionError(f"Non-zero train/val ID overlap: {overlap[:5]}")

  def _write_jsonl(arg_p, arg_rows):
    with open(arg_p, "w", encoding="utf-8") as fh:
      for row in arg_rows:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")

  _write_jsonl(os.path.join(gt_dir, "direct_plates_gt.jsonl"), joined)
  _write_jsonl(os.path.join(gt_dir, "train_direct_gt.jsonl"), train_recs)
  _write_jsonl(os.path.join(gt_dir, "val_direct_gt.jsonl"), val_recs)
  _write_jsonl(os.path.join(gt_dir, "val_direct_gt_clean.jsonl"), val_clean_recs)

  summary = {
    "overlap_count": len(overlap),
    "per_plate": per_plate,
    "total_gt": len(joined),
    "train_count": len(train_recs),
    "val_clean_count": len(val_clean_recs),
    "val_count": len(val_recs),
  }
  with open(os.path.join(gt_dir, "split_summary.json"), "w", encoding="utf-8") as fh:
    json.dump(summary, fh, indent=2, ensure_ascii=False)

  #Return statement
  return summary


def main():
  """CLI entrypoint writing stratified direct-plate checkerboard train/val JSONLs."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(4)
  parser = argparse.ArgumentParser(description="Build zero-leakage checkerboard splits for direct-plate GT.")
  parser.add_argument("--gt-dir", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/direct_gt"))
  args = parser.parse_args()
  rep = build_checkerboard_splits(args.gt_dir)
  print(json.dumps(rep, indent=2))


if __name__ == "__main__":
  main()

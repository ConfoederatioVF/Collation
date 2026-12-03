"""Standardised Python + CUDA runtime guard and preflight verifier for deprojection, SVG extraction, and Harbinger.Segmentation."""

import argparse
import importlib
import json
import os
import re
import sys

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
RUNTIME_CFG_PATH = os.path.join(
  SVEA_ROOT,
  ".agents/skills/population-regional-study/config/georef_runtime.json5",
)


def _strip_json5_comments(arg0_text):
  """Strips // line comments and trailing commas from JSON5 config safely."""
  #Convert from parameters
  raw_text = str(arg0_text or "")

  #Function body
  lines = []
  for ln in raw_text.splitlines():
    in_str = False
    esc = False
    out_chars = []
    idx = 0
    while idx < len(ln):
      ch = ln[idx]
      if esc:
        out_chars.append(ch)
        esc = False
        idx += 1
        continue
      if ch == "\\" and in_str:
        out_chars.append(ch)
        esc = True
        idx += 1
        continue
      if ch == "\"":
        in_str = not in_str
        out_chars.append(ch)
        idx += 1
        continue
      if not in_str and ch == "/" and idx + 1 < len(ln) and ln[idx + 1] == "/":
        break
      out_chars.append(ch)
      idx += 1
    lines.append("".join(out_chars))
  cleaned = "\n".join(lines)
  cleaned = re.sub(r",(\s*[}\]])", r"\1", cleaned)

  #Return statement
  return cleaned


def load_runtime_config(arg0_cfg_path=None):
  """Loads the single standardised runtime configuration from `georef_runtime.json5`."""
  #Convert from parameters
  cfg_path = str(arg0_cfg_path or RUNTIME_CFG_PATH)

  #Guard clauses
  if not os.path.exists(cfg_path):
    raise FileNotFoundError(f"Missing georef_runtime.json5 at {cfg_path}")

  #Function body
  with open(cfg_path, "r", encoding="utf-8-sig") as fh:
    raw = fh.read()
  cfg = json.loads(_strip_json5_comments(raw))

  #Return statement
  return cfg


def assert_standardised_runtime(arg0_allow_override=False):
  """Verifies current Python executable matches pinned `sam_env` interpreter unless overridden."""
  #Convert from parameters
  allow_override = bool(arg0_allow_override)

  #Guard clauses
  if allow_override or os.environ.get("SVEA_ALLOW_NONSTANDARD_PYTHON") == "1":
    #Return statement
    return {"ok": True, "overridden": True, "python_exe": os.path.abspath(sys.executable)}

  #Function body
  cfg = load_runtime_config()
  expected_exe = os.path.normcase(os.path.abspath(str(cfg.get("python_exe") or "")))
  actual_exe = os.path.normcase(os.path.abspath(sys.executable))
  if expected_exe and actual_exe != expected_exe:
    msg = (
      f"[verify_georef_env] Standardised runtime mismatch: running '{actual_exe}', "
      f"but georef_runtime.json5 requires '{expected_exe}' (env={cfg.get('env_name')})."
    )
    print(msg, file=sys.stderr)
    sys.exit(2)

  #Return statement
  return {"ok": True, "overridden": False, "python_exe": actual_exe}


def run_preflight_checks(arg0_cfg_path=None):
  """Verifies standardised interpreter, CUDA GPU availability, and all required packages."""
  #Convert from parameters
  cfg_path = arg0_cfg_path

  #Declare local instance variables.
  cfg = load_runtime_config(cfg_path)
  errors = []
  expected_exe = os.path.normcase(os.path.abspath(str(cfg.get("python_exe") or "")))
  actual_exe = os.path.normcase(os.path.abspath(sys.executable))
  packages = {}

  #Function body
  if expected_exe and actual_exe != expected_exe:
    errors.append(f"PYTHON_MISMATCH: expected {expected_exe}, got {actual_exe}")

  req_pkgs = list(cfg.get("required_packages") or [])
  for pkg in req_pkgs:
    try:
      mod = importlib.import_module(pkg)
      ver = getattr(mod, "__version__", getattr(mod, "VERSION", "ok"))
      packages[pkg] = str(ver)
    except Exception as exc:
      packages[pkg] = None
      errors.append(f"MISSING_PACKAGE:{pkg} ({exc})")

  cuda_ok = False
  cuda_dev = ""
  try:
    import torch
    cuda_ok = bool(torch.cuda.is_available())
    if cuda_ok:
      cuda_dev = str(torch.cuda.get_device_name(0))
  except Exception as exc:
    errors.append(f"TORCH_CUDA_ERROR: {exc}")

  if cfg.get("require_cuda", True) and not cuda_ok:
    errors.append("CUDA_UNAVAILABLE: require_cuda=true in georef_runtime.json5")

  gpu_hint = str(cfg.get("expected_gpu_hint") or "").strip().lower()
  if cuda_ok and gpu_hint and gpu_hint not in cuda_dev.lower():
    errors.append(f"GPU_MISMATCH: expected '{gpu_hint}' in '{cuda_dev}'")

  report = {
    "actual_python_exe": os.path.abspath(sys.executable),
    "cuda_available": cuda_ok,
    "cuda_device": cuda_dev,
    "env_name": str(cfg.get("env_name") or ""),
    "errors": errors,
    "ok": len(errors) == 0,
    "packages": packages,
    "python_exe": str(cfg.get("python_exe") or ""),
    "python_version": sys.version.split()[0],
    "version": str(cfg.get("version") or "8.0"),
  }

  #Return statement
  return report


def main():
  """CLI entrypoint running standardised runtime verification and optionally saving JSON report."""
  parser = argparse.ArgumentParser(description="Verify standardised Python+CUDA runtime for SVEA georeferencing & Harbinger.Segmentation.")
  parser.add_argument("--out-report", default="", help="Optional JSON report output path.")
  args = parser.parse_args()

  rep = run_preflight_checks()
  if args.out_report:
    out_abs = os.path.abspath(args.out_report)
    os.makedirs(os.path.dirname(out_abs), exist_ok=True)
    with open(out_abs, "w", encoding="utf-8") as fh:
      json.dump(rep, fh, indent=2)
  print(json.dumps(rep, indent=2))
  if not rep.get("ok"):
    sys.exit(2)


if __name__ == "__main__":
  main()

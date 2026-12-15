"""Globally balanced 6-family historical cartography OCR dataset builder for CartoTrOCR v3.5."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import glob
import io
import json
import math
import os
import random
import re
import sys
import time

import cv2
from fontTools.ttLib import TTFont
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
Image.MAX_IMAGE_PIXELS = None
import pymupdf

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
import preserve_triage as pt  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def _is_latin_carto_name(arg0_text):
  """Allows ASCII + Extended Latin / DMG / Vietnamese / European diacritics, filtering unshaped RTL/CJK."""
  for ch in str(arg0_text or ""):
    cp = ord(ch)
    ok = (
      (0x0020 <= cp <= 0x024F)
      or (0x02B0 <= cp <= 0x02FF)
      or (0x1E00 <= cp <= 0x1EFF)
      or (0x2010 <= cp <= 0x2027)
    )
    if not ok:
      return False
  return True

GLOBAL_ORTHOGRAPHY_BOOSTER = {
  "classical_latin": [
    "GALLIA NARBONENSIS", "HISPANIA TARRACONENSIS", "PANNONIA INFERIOR", "AEGYPTUS",
    "MACEDONIA", "NUMIDIA", "DACIA", "ASIA", "MOESIA", "ILLYRICUM", "BRITANNIA",
    "GERMANIA SUPERIOR", "AQUITANIA", "SYRIA", "CAPPADOCIA", "ARMENIA", "THRAKIEN",
    "CIVITAS", "REGNUM", "IMPERIUM ROMANUM", "XIII", "XVIII", "XIV", "MM",
  ],
  "western_northern_southern_europe": [
    "Île-de-France", "Besançon", "Briançon", "Côte-d'Or", "Pyrénées", "Languedoc",
    "Dauphiné", "Franche-Comté", "Orléanais", "Gascogne", "Saintonge", "Champagne",
    "Andalucía", "Cataluña", "Aragón", "León", "Guipúzcoa", "Vizcaya", "Córdoba",
    "São Paulo", "Maranhão", "Goiás", "Piauí", "Paraná", "Rio Grande do Sul",
    "Piemonte", "Lombardia", "Venezia", "Savoyen", "Genua", "Kirchestaat",
    "Østfold", "Skåne", "Sjælland", "Sør-Trøndelag", "Ångermanland", "Västerbotten",
    "'s-Gravenhage", "Zuid-Holland", "Brabant", "Friesland", "Vlaanderen",
  ],
  "central_eastern_europe_balkans": [
    "Preßburg", "Olmütz", "Leitmeritz", "Württemberg", "Straßburg", "Weißenfels",
    "Braunschweig-Grubenhagen", "Braunschweig-Lüneburg", "Blankenburg (Regenstein)",
    "Kurfürstentum", "Erzbistum", "Herzogtum", "Markgrafschaft", "Reichsstadt",
    "Hzm.", "Kfstm.", "Mgft.", "Ehzm.", "Kgr.", "Rst.", "Gft.", "Ftm.", "Bm.",
    "Łódź", "Wrocław", "Kraków", "Gdańsk", "Śląsk", "Čechy", "Plzeň", "Český Krumlov",
    "Gyulafehérvár", "Székesfehérvár", "Kőszeg", "Temeşvar", "Eğri", "Varat",
    "Bükreş", "Iași", "Brașov", "Constanța", "Tîrgu Mureș", "Bosnasaray",
    "Hırvatistan", "Diyarbakır", "Erzurum", "Kastamonu", "Hüdavendigâr", "Selanik",
  ],
  "mena_dmg_ottoman": [
    "Taġr al-Iskandarīya", "al-Ġarbīya", "aš-Šarqīya", "ad-Daqahlīya wal-Murtāḥīya",
    "al-Qāhira (Kairo)", "al-Fayyūmīya", "al-Bahnasāwīya", "al-Ušmūnain",
    "al-Manfalūṭīya", "al-Asyūṭīya", "al-Iḫmīmīya", "al-Qūṣīya",
    "Āḏarbaiǧān", "Ḫurāsān", "Niyābat al-Šām", "al-Ḥiǧāz", "Ṣafawiden",
    "Mamlūken", "Fāṭimiden", "Iḫšīdiden", "Ḥamdāniden", "Ġaznawiden",
    "ʿAintāb", "Ṭarābulus", "Bāb al-Mandab", "Qusṭanṭīnīya",
    "Mudiriyah of Gharbiya", "Mudiriyah of Daqahliya", "Governorate of Port-Sa'id",
    "Governorate of the Capital", "Vilayet of Danube", "Sanjak of Jerusalem",
    "Eyalet of Rumelia", "Eyalet of Baghdad", "Mamuret-ul-Aziz", "Dier ez-Zor",
  ],
  "africa_haa": [
    "SOKOTO CALIPHATE", "MOSSI STATES", "BORGU STATES", "SAMORI'S EMPIRE",
    "'TUKOLOR EMPIRE'", "Fada N'Gurma", "Abeokuta", "Ịjẹbu Ode", "Ọyọ",
    "Côte d'Ivoire", "Sénégal", "Haut-Sénégal-Niger", "Bahr al-Ghazal", "Equatoria",
    "Buganda", "Bunyoro", "Mwene Mutapa", "Zululand", "Bechuanaland", "Basutoland",
    "Futa Jalon", "Massina", "Tenkodogo", "Ouagadougou", "Damagaram",
    "Ma'muriyah of Monbuttu", "Kassala and Taka", "Funj Sultanate",
  ],
  "asia_americas_oceania": [
    "Ch'ing", "Szechwan", "Kwangtung", "Shantung", "Shensi", "Kansu",
    "Tōkyō", "Kyōto", "Hokkaidō", "Chosŏn", "Pyŏngyang", "Sŏul",
    "Rājputāna", "Mahārāṣṭra", "Bihār", "Oṛīsā", "Mysore", "Hyderābād",
    "Việt Nam", "Hà Nội", "Huế", "Sài Gòn", "Ayutthaya", "Mataram",
    "Nueva España", "Virreinato del Perú", "Río de la Plata", "Santa Fé",
    "Capitania de Pernambuco", "Grão-Pará", "Rupert's Land",
    "New South Wales", "Van Diemen's Land", "Terra Australis",
  ],
  "structural_keys": [
    "(1648)", "(1682-1685)", "(1815)", "(UK)", "(Fr.)", "(päpstl.)",
    "(österr.)", "(brit.)", "(span.)", "(port.)", "(niederl.)",
    "1 Ǧazīrat Banī Naṣr", "2 al-Minūfīya", "4 (part of Qena)",
    "principality of upper hungary", "königreich böhmen", "empire of ibadan",
  ],
}

DARK_INK_PALETTE = [
  (18, 18, 18),
  (34, 31, 28),
  (56, 46, 38),
  (86, 38, 22),
  (122, 24, 24),
  (24, 58, 118),
  (42, 62, 68),
  (28, 74, 48),
]

LIGHT_INK_PALETTE = [
  (248, 246, 238),
  (238, 236, 226),
  (252, 242, 210),
  (228, 236, 246),
]


def _collect_stratified_shard_toponyms(arg0_shards_dir, arg1_per_shard=2500):
  """Collects stratified unique toponyms evenly across ALL 14 Viscount macroregion shards."""
  #Convert from parameters
  per_shard = max(200, int(arg1_per_shard))
  shards_dir = str(arg0_shards_dir)

  #Declare local instance variables.
  by_region = {}
  pat = re.compile(rb'"(?:name|name_en|endonym)"\s*:\s*"([^"\\]{2,40})"')
  shard_paths = sorted(glob.glob(os.path.join(shards_dir, "*.jsonl")))

  #Guard clauses
  if not shard_paths:
    #Return statement
    return []

  #Function body
  def _scan_one(arg_sp):
    reg = os.path.splitext(os.path.basename(arg_sp))[0]
    seen_loc = set()
    out_loc = []
    #Scan full file evenly by taking all metadata lines until target reservoir cap
    with open(arg_sp, "rb") as fh:
      for raw_ln in fh:
        meta = pt._strip_json_coordinates_bytes(raw_ln)[:1600]
        for m_tok in pat.findall(meta):
          s_val = m_tok.decode("utf-8", errors="ignore").strip()
          if s_val and (s_val not in seen_loc) and (not any(ch in s_val for ch in "{}[]\\/<>|")) and (sum(c.isalpha() for c in s_val) >= 2) and _is_latin_carto_name(s_val):
            seen_loc.add(s_val)
            out_loc.append(s_val)
            if len(out_loc) >= (per_shard * 3):
              return reg, out_loc
    return reg, out_loc

  with ThreadPoolExecutor(max_workers=12) as ex:
    for reg, items in ex.map(_scan_one, shard_paths):
      rng_r = random.Random(hash(reg) & 0xffffffff)
      rng_r.shuffle(items)
      by_region[reg] = items[:per_shard]

  seen_global = set()
  merged = []
  #Round-robin across all 14 macroregions so proportions stay strictly balanced
  max_len = max((len(v) for v in by_region.values()), default=0)
  for idx in range(max_len):
    for reg in sorted(by_region.keys()):
      lst = by_region[reg]
      if idx < len(lst):
        w = lst[idx]
        if w not in seen_global:
          seen_global.add(w)
          merged.append((w, reg))

  #Return statement
  return merged


def _build_font_pool():
  """Builds expanded 60+ verified font pool across serif, antiqua, condensed sans, italic, and historical styles."""
  #Declare local instance variables.
  candidates = [
    ("LinLibertine_R_G.ttf", "serif"),
    ("LinLibertine_DR_G.ttf", "serif"),
    ("LinLibertine_RB_G.ttf", "serif_bold"),
    ("LinLibertine_RI_G.ttf", "serif_italic"),
    ("LinLibertine_RBI_G.ttf", "serif_italic"),
    ("LinLibertine_RZ_G.ttf", "serif_bold"),
    ("LinLibertine_RZI_G.ttf", "serif_italic"),
    ("LinBiolinum_R_G.ttf", "sans"),
    ("LinBiolinum_RB_G.ttf", "sans_bold"),
    ("LinBiolinum_RI_G.ttf", "sans_italic"),
    ("DejaVuSerif.ttf", "serif"),
    ("DejaVuSerif-Bold.ttf", "serif_bold"),
    ("DejaVuSerif-Italic.ttf", "serif_italic"),
    ("DejaVuSerif-BoldItalic.ttf", "serif_italic"),
    ("DejaVuSerifCondensed.ttf", "serif_narrow"),
    ("DejaVuSerifCondensed-Bold.ttf", "serif_narrow"),
    ("DejaVuSerifCondensed-Italic.ttf", "serif_italic"),
    ("DejaVuSerifCondensed-BoldItalic.ttf", "serif_italic"),
    ("LiberationSerif-Regular.ttf", "serif"),
    ("LiberationSerif-Bold.ttf", "serif_bold"),
    ("LiberationSerif-Italic.ttf", "serif_italic"),
    ("LiberationSerif-BoldItalic.ttf", "serif_italic"),
    ("TIMES.TTF", "serif"),
    ("TIMESBD.TTF", "serif_bold"),
    ("TIMESI.TTF", "serif_italic"),
    ("TIMESBI.TTF", "serif_italic"),
    ("GARA.TTF", "serif"),
    ("GARABD.TTF", "serif_bold"),
    ("GARAIT.TTF", "serif_italic"),
    ("BASKVILL.TTF", "serif"),
    ("BOOKOS.TTF", "serif"),
    ("BOOKOSB.TTF", "serif_bold"),
    ("BOOKOSI.TTF", "serif_italic"),
    ("BOOKOSBI.TTF", "serif_italic"),
    ("ANTQUAB.TTF", "serif_bold"),
    ("ANTQUABI.TTF", "serif_italic"),
    ("ANTQUAI.TTF", "serif_italic"),
    ("CENTAUR.TTF", "serif"),
    ("CENTURY.TTF", "serif"),
    ("GEORGIA.TTF", "serif"),
    ("GEORGIAB.TTF", "serif_bold"),
    ("GEORGIAI.TTF", "serif_italic"),
    ("GEORGIAZ.TTF", "serif_italic"),
    ("Caladea-Regular.ttf", "serif"),
    ("Caladea-Bold.ttf", "serif_bold"),
    ("Caladea-Italic.ttf", "serif_italic"),
    ("Caladea-BoldItalic.ttf", "serif_italic"),
    ("DejaVuSans.ttf", "sans"),
    ("DejaVuSans-Bold.ttf", "sans_bold"),
    ("DejaVuSans-Oblique.ttf", "sans_italic"),
    ("DejaVuSansCondensed.ttf", "sans_narrow"),
    ("DejaVuSansCondensed-Bold.ttf", "sans_narrow"),
    ("DejaVuSansCondensed-Oblique.ttf", "sans_italic"),
    ("LiberationSans-Regular.ttf", "sans"),
    ("LiberationSans-Bold.ttf", "sans_bold"),
    ("LiberationSans-Italic.ttf", "sans_italic"),
    ("LiberationSansNarrow-Regular.ttf", "sans_narrow"),
    ("LiberationSansNarrow-Bold.ttf", "sans_narrow"),
    ("LiberationSansNarrow-Italic.ttf", "sans_italic"),
    ("Carlito-Regular.ttf", "sans"),
    ("Carlito-Bold.ttf", "sans_bold"),
    ("Carlito-Italic.ttf", "sans_italic"),
    ("ARIALN.TTF", "sans_narrow"),
    ("ARIALNB.TTF", "sans_narrow"),
    ("ARIALNI.TTF", "sans_italic"),
    ("Candara.ttf", "sans"),
    ("Candarab.ttf", "sans_bold"),
    ("Candarai.ttf", "sans_italic"),
    ("FRAMDCN.TTF", "sans_narrow"),
    ("GOTHIC.TTF", "sans"),
    ("GOTHICB.TTF", "sans_bold"),
    ("GOTHICI.TTF", "sans_italic"),
    ("NotoSans-Regular.ttf", "sans"),
    ("NotoSans-Bold.ttf", "sans_bold"),
    ("NotoSans-Italic.ttf", "sans_italic"),
    ("Amiri-Bold.ttf", "serif_bold"),
    ("Amiri-BoldItalic.ttf", "serif_italic"),
  ]
  pool = []
  win_fonts = r"C:\Windows\Fonts"

  #Function body
  for fn, style in candidates:
    fp = os.path.join(win_fonts, fn)
    if not os.path.exists(fp):
      continue
    try:
      ttf = TTFont(fp)
      cmap = ttf.getBestCmap() or {}
      ttf.close()
      if len(cmap) > 100:
        pool.append({"cmap": set(cmap.keys()), "name": fn, "path": fp, "style": style})
    except Exception:
      continue

  #Return statement
  return pool


def _font_supports_text(arg0_font_entry, arg1_text):
  """Checks whether every non-whitespace glyph is present in the font cmap (zero tofu boxes)."""
  cmap = arg0_font_entry["cmap"]
  for ch in str(arg1_text or ""):
    if ch.isspace():
      continue
    if ord(ch) not in cmap:
      return False
  return True


def _sample_all_six_families(arg0_atlas_dir, arg1_rng, arg2_bg_target=3000, arg3_noise_target=1800):
  """Samples balanced backgrounds (~500/family) and `<NOISE>` patches equally across ALL 6 source families."""
  #Convert from parameters
  atlas_dir = str(arg0_atlas_dir)
  bg_target = max(600, int(arg2_bg_target))
  noise_target = max(400, int(arg3_noise_target))
  preserves_dir = os.path.join(atlas_dir, "preserves")
  rng = arg1_rng

  #Declare local instance variables.
  fam_sources = {
    "Direct_Plates": sorted(
      [p for p in glob.glob(os.path.join(atlas_dir, "*", "*.png")) + glob.glob(os.path.join(atlas_dir, "*", "*.jp*g")) if "preserves" not in p]
    ),
    "GHW": [],
    "HAA": [],
    "Hisatlas_JPG": [],
    "TAVO": [],
    "Westermann_1972": [],
  }

  #Function body
  #Pick stratified images across sub-folders of each preserve family
  for fam, sub, quota in [
    ("TAVO", "TAVO (Tubinger Atlas des Vorderen Orients)", 24),
    ("GHW", "Grosser Historischer Weltatlas", 24),
    ("HAA", "Historical Atlas of Africa", 22),
    ("Westermann_1972", "Westermann 1972", 24),
  ]:
    imgs = sorted(glob.glob(os.path.join(preserves_dir, sub, "**", "*.jp*g"), recursive=True))
    if imgs:
      fam_sources[fam] = [imgs[i] for i in np.linspace(0, len(imgs) - 1, min(quota, len(imgs)), dtype=int)]

  #Sample Hisatlas JPG scans equally across regional directories (excluding tiny website icons)
  his_dir = os.path.join(preserves_dir, "Hisatlas")
  for sub_d in sorted(os.listdir(his_dir)):
    if sub_d.lower() in ("icon", "css", "varia"):
      continue
    dp = os.path.join(his_dir, sub_d)
    if not os.path.isdir(dp):
      continue
    js = sorted(glob.glob(os.path.join(dp, "*.jp*g")))
    if js:
      fam_sources["Hisatlas_JPG"].append(js[len(js) // 2])
      if len(js) > 3:
        fam_sources["Hisatlas_JPG"].append(js[0])

  bg_per_fam = bg_target // len(fam_sources)
  noise_per_fam = int(round((noise_target * 0.65) / len(fam_sources)))
  bg_patches = []
  fam_bg_counts = {}
  noise_patches = []

  detector = htr._get_craft_detector(True)
  ker_txt = np.ones((25, 25), dtype=np.uint8)

  def _load_src_arr(arg_tup):
    idx_i, fp = arg_tup
    try:
      if fp.lower().endswith((".jpg", ".jpeg")):
        arr, _, _, _ = gco.load_jpeg_fast_thumbnail(fp, arg1_max_dim=1400)
      else:
        with Image.open(fp) as im:
          rgb = im.convert("RGB")
          sc = min(1.0, 1600.0 / float(max(rgb.size)))
          if sc < 1.0:
            rgb = rgb.resize((max(32, int(rgb.width * sc)), max(32, int(rgb.height * sc))), Image.Resampling.BILINEAR)
          arr = np.array(rgb, dtype=np.uint8)
      return idx_i, fp, arr
    except Exception:
      return idx_i, fp, None

  def _mine_fam(arg_fam):
    srcs = fam_sources[arg_fam]
    if not srcs:
      return arg_fam, [], []
    loc_bgs = []
    loc_noises = []
    per_img_bg = max(12, int(math.ceil(float(bg_per_fam) / float(len(srcs)))) + 4)
    per_img_ns = max(4, int(math.ceil(float(noise_per_fam) / float(len(srcs)))) + 2)

    with ThreadPoolExecutor(max_workers=12) as ex:
      decoded = list(ex.map(_load_src_arr, list(enumerate(srcs))))

    for idx_i, fp, arr in decoded:
      if arr is None:
        continue
      ch, cw = arr.shape[:2]
      if ch < 220 or cw < 280:
        continue
      text_forbidden = np.zeros((ch, cw), dtype=np.uint8)
      if detector is not None:
        try:
          h_l, f_l = detector.detect(arr, text_threshold=0.55, low_text=0.32, link_threshold=0.30, width_ths=0.55)
          for q in htr._boxes_from_craft_result((h_l, f_l)):
            pts = np.asarray(q, dtype=np.int32)
            cv2.fillPoly(text_forbidden, [pts], 1)
          text_forbidden = cv2.dilate(text_forbidden, ker_txt)
        except Exception:
          pass
      lrng = random.Random(4200 + idx_i + (hash(arg_fam) & 0xffff))
      gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
      edges = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0.7), 70, 190)
      trials = max(120, per_img_bg * 9)
      b_out = []
      n_out = []
      for _ in range(trials):
        if len(b_out) >= per_img_bg and len(n_out) >= per_img_ns:
          break
        pw = lrng.randint(140, 260)
        ph = lrng.randint(36, 78)
        if cw - pw <= 16 or ch - ph <= 16:
          continue
        x0 = lrng.randint(8, cw - pw - 8)
        y0 = lrng.randint(8, ch - ph - 8)
        if np.any(text_forbidden[y0:y0 + ph, x0:x0 + pw]):
          continue
        crop = arr[y0:y0 + ph, x0:x0 + pw]
        g_crop = gray[y0:y0 + ph, x0:x0 + pw]
        mean_v = float(np.mean(g_crop))
        if mean_v < 35.0 or mean_v > 252.0:
          continue
        ed_frac = float(np.mean(edges[y0:y0 + ph, x0:x0 + pw] > 0))
        std_val = float(np.std(g_crop))
        if ed_frac < 0.085 and std_val < 36.0 and len(b_out) < per_img_bg:
          b_out.append(cv2.resize(crop, (280, 72), interpolation=cv2.INTER_AREA))
        elif 0.030 <= ed_frac <= 0.145 and 12.0 <= std_val <= 54.0 and len(n_out) < per_img_ns:
          nw = lrng.randint(44, 136)
          nh = lrng.randint(24, 48)
          sub_c = crop[:min(nh, ph), :min(nw, pw)]
          sub_e = float(np.mean(edges[y0:y0 + sub_c.shape[0], x0:x0 + sub_c.shape[1]] > 0))
          if 0.025 <= sub_e <= 0.14:
            n_out.append(sub_c.copy())
      loc_bgs.extend(b_out)
      loc_noises.extend(n_out)
    return arg_fam, loc_bgs[:bg_per_fam], loc_noises[:noise_per_fam]

  for fk in sorted(fam_sources.keys()):
    fam_name, b_l, n_l = _mine_fam(fk)
    fam_bg_counts[fam_name] = len(b_l)
    bg_patches.extend(b_l)
    noise_patches.extend(n_l)

  if not bg_patches:
    raise RuntimeError("Failed to harvest real background patches from any atlas family.")

  #Add 35% synthetic cartographic `<NOISE>` crops (hatches, dotted/dashed borders, empty city circles, rivers)
  synth_noise_needed = max(300, noise_target - len(noise_patches))
  for ni in range(synth_noise_needed):
    bg = rng.choice(bg_patches).copy()
    nh, nw = rng.randint(24, 48), rng.randint(44, 140)
    patch = cv2.resize(bg, (nw, nh), interpolation=cv2.INTER_AREA)
    pil_p = Image.fromarray(patch)
    dr = ImageDraw.Draw(pil_p)
    ink_list = LIGHT_INK_PALETTE if float(np.mean(patch)) < 110.0 else DARK_INK_PALETTE
    col = rng.choice(ink_list)
    kind = ni % 5
    if kind == 0:
      y_m = rng.randint(nh // 3, (2 * nh) // 3)
      for x_i in range(4, nw - 4, rng.randint(6, 11)):
        dr.line([(x_i, y_m), (min(nw - 2, x_i + rng.randint(2, 4)), y_m)], fill=col, width=rng.randint(1, 2))
    elif kind == 1:
      cx, cy, rad = nw // 2, nh // 2, rng.randint(3, 6)
      dr.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=col, width=rng.randint(1, 2))
      if rng.random() < 0.4:
        dr.ellipse([cx - 1, cy - 1, cx + 1, cy + 1], fill=col)
    elif kind == 2:
      step = rng.randint(5, 9)
      for x_i in range(-nh, nw, step):
        dr.line([(x_i, 0), (x_i + nh // 2, nh)], fill=col, width=1)
    elif kind == 3:
      pts = [(x_i, int(nh * 0.5 + 4.0 * math.sin(0.15 * x_i))) for x_i in range(0, nw, 4)]
      dr.line(pts, fill=(44, 92, 152), width=rng.randint(1, 2))
    else:
      #Dense TAVO settlement dot cluster with zero text
      for _ in range(rng.randint(5, 11)):
        dx, dy = rng.randint(5, nw - 6), rng.randint(5, nh - 6)
        dr.ellipse([dx - 2, dy - 2, dx + 2, dy + 2], fill=rng.choice([(170, 35, 35), (42, 42, 42), (48, 115, 58)]))
    noise_patches.append(np.array(pil_p, dtype=np.uint8))

  rng.shuffle(bg_patches)
  rng.shuffle(noise_patches)

  #Return statement
  return bg_patches[:bg_target], noise_patches[:noise_target], fam_bg_counts


def _extract_hisatlas_pdf_crops(arg0_hisatlas_dir, arg1_train_cap=5500, arg2_val_cap=1000):
  """Extracts exact word & phrase crops from pure-vector Hisatlas PDFs across all folders (90/10 file split)."""
  #Convert from parameters
  hisatlas_dir = str(arg0_hisatlas_dir)
  train_cap = max(100, int(arg1_train_cap))
  val_cap = max(50, int(arg2_val_cap))

  #Declare local instance variables.
  pdf_paths = sorted(glob.glob(os.path.join(hisatlas_dir, "**", "*.pdf"), recursive=True))
  rng = random.Random(202612)

  #Function body
  text_pdfs = []
  for pp in pdf_paths:
    try:
      doc = pymupdf.open(pp)
      if len(doc) > 0 and len(doc[0].get_text("words") or []) > 10:
        text_pdfs.append(pp)
      doc.close()
    except Exception:
      continue

  val_pdfs = [p for idx, p in enumerate(text_pdfs) if (idx % 10 == 0)]
  train_pdfs = [p for idx, p in enumerate(text_pdfs) if (idx % 10 != 0)]

  def _mine_pdf_list(arg_list, arg_cap):
    #Cap per PDF so train spans ALL 17+ regional Hisatlas folders fairly
    per_pdf_cap = max(35, int(math.ceil(float(arg_cap) / float(max(1, len(arg_list))))) + 28)
    out_items = []
    text_counts = {}
    for pp in arg_list:
      if len(out_items) >= arg_cap:
        break
      rel = os.path.relpath(pp, hisatlas_dir).replace("\\", "/")
      loc_added = 0
      try:
        doc = pymupdf.open(pp)
      except Exception:
        continue
      for p_i in range(min(3, len(doc))):
        if loc_added >= per_pdf_cap:
          break
        page = doc[p_i]
        words = page.get_text("words") or []
        if len(words) < 6:
          continue
        zoom = rng.choice([2.0, 2.5, 3.0])
        pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
        img_rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)[:, :, :3]
        ih, iw = img_rgb.shape[:2]

        by_line = {}
        for w_tup in words:
          x0, y0, x1, y1, txt, blk, lno, _ = w_tup
          t_clean = re.sub(r"\s+", " ", str(txt or "").strip())
          if not t_clean or len(t_clean) > 40 or sum(c.isalnum() for c in t_clean) == 0:
            continue
          if (x1 - x0) * zoom < 12 or (y1 - y0) * zoom < 10:
            continue
          by_line.setdefault((int(blk), int(lno)), []).append((float(x0), float(y0), float(x1), float(y1), t_clean))

        cand_boxes = []
        for l_words in by_line.values():
          l_words.sort(key=lambda t: t[0])
          for i_w, (wx0, wy0, wx1, wy1, wt) in enumerate(l_words):
            cand_boxes.append((wx0, wy0, wx1, wy1, wt, "hisatlas_word"))
            if i_w + 1 < len(l_words):
              nx0, ny0, nx1, ny1, nt = l_words[i_w + 1]
              wh = max(1.0, wy1 - wy0)
              if (nx0 - wx1) <= 0.85 * wh and abs(ny0 - wy0) <= 0.45 * wh and (nx1 - wx0) <= 12.0 * wh:
                merged = f"{wt} {nt}"
                if len(merged) <= 42:
                  cand_boxes.append((min(wx0, nx0), min(wy0, ny0), max(wx1, nx1), max(wy1, ny1), merged, "hisatlas_phrase"))

        rng.shuffle(cand_boxes)
        for bx0, by0, bx1, by1, lbl, cat in cand_boxes:
          norm_k = lbl.lower()
          if text_counts.get(norm_k, 0) >= 6:
            continue
          if re.fullmatch(r"\d{8}", lbl) and text_counts.get("__dates", 0) > 80:
            continue
          pad_h = max(2, int(round((by1 - by0) * zoom * rng.uniform(0.08, 0.22))))
          pad_w = max(3, int(round((by1 - by0) * zoom * rng.uniform(0.10, 0.28))))
          px0 = max(0, int(math.floor(bx0 * zoom)) - pad_w)
          py0 = max(0, int(math.floor(by0 * zoom)) - pad_h)
          px1 = min(iw, int(math.ceil(bx1 * zoom)) + pad_w)
          py1 = min(ih, int(math.ceil(by1 * zoom)) + pad_h)
          if (px1 - px0) < 14 or (py1 - py0) < 12 or (px1 - px0) > 720 or (py1 - py0) > 160:
            continue
          crop = img_rgb[py0:py1, px0:px1]
          if float(np.std(crop)) < 5.0:
            continue
          text_counts[norm_k] = text_counts.get(norm_k, 0) + 1
          if re.fullmatch(r"\d{8}", lbl):
            text_counts["__dates"] = text_counts.get("__dates", 0) + 1
          out_items.append({"category": cat, "crop": crop.copy(), "source": f"Hisatlas/{rel}", "text": lbl})
          loc_added += 1
          if loc_added >= per_pdf_cap or len(out_items) >= arg_cap:
            break
      doc.close()
    return out_items[:arg_cap]

  val_records = _mine_pdf_list(val_pdfs, val_cap)
  train_records = _mine_pdf_list(train_pdfs, train_cap)

  #Return statement
  return train_records, val_records


def _pick_background_for_mode(arg0_cat, arg1_bg_patches, arg2_rng):
  """Selects an appropriate natural background patch (dark vs light/mid) matching the target style."""
  #Convert from parameters
  bg_patches = arg1_bg_patches
  cat = str(arg0_cat)
  rng = arg2_rng

  #Function body
  for _ in range(16):
    p = rng.choice(bg_patches)
    med = np.median(p.reshape(-1, 3), axis=0)
    lum = float(0.299 * med[0] + 0.587 * med[1] + 0.114 * med[2])
    if cat == "dark_bg_light_ink":
      if lum < 105.0:
        return p
    elif lum >= 105.0:
      return p
  #Synthetic dark fill fallback only if dark real crop missed in 16 draws
  if cat == "dark_bg_light_ink":
    p = rng.choice(bg_patches).astype(np.float32) * rng.uniform(0.28, 0.48)
    return np.clip(p, 18, 102).astype(np.uint8)
  return rng.choice(bg_patches)


def _apply_halftone_dot_screen(arg0_arr, arg1_rng):
  """Applies subtle physical offset-lithography Ben-Day halftone modulation (`Westermann`/`GHW`)."""
  arr = arg0_arr.astype(np.float32)
  ch, cw = arr.shape[:2]
  period = float(arg1_rng.choice([3.5, 4.0, 4.5, 5.0]))
  ang = arg1_rng.uniform(0.25, 0.65)
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  xr = xx * math.cos(ang) + yy * math.sin(ang)
  yr = -xx * math.sin(ang) + yy * math.cos(ang)
  mod = 0.5 * (np.sin(2.0 * math.pi * xr / period) * np.sin(2.0 * math.pi * yr / period))
  amp = arg1_rng.uniform(7.0, 14.0)
  return np.clip(arr + (mod[:, :, None] * amp), 0, 255).astype(np.uint8)


def _split_multiline_label(arg0_text, arg1_rng):
  """Splits a multi-word cartographic name cleanly into 2 balanced stacked lines when possible."""
  txt = str(arg0_text or "").strip()
  parts = txt.split()
  if len(parts) == 2:
    return parts[0], parts[1]
  if len(parts) == 3:
    if len(parts[0]) + len(parts[1]) <= len(parts[2]) + 3:
      return f"{parts[0]} {parts[1]}", parts[2]
    return parts[0], f"{parts[1]} {parts[2]}"
  if len(parts) >= 4:
    mid = len(parts) // 2
    return " ".join(parts[:mid]), " ".join(parts[mid:])
  if "-" in txt and len(txt) >= 8:
    idx_h = txt.find("-")
    if 2 <= idx_h <= len(txt) - 4:
      return txt[:idx_h + 1], txt[idx_h + 1:]
  prefixes = ["Province of", "District of", "County of", "Republic of", "Kingdom of", "Vilayet of", "Sanjak of", "Eyalet of", "Mudiriyah of", "Governorate of"]
  pref = arg1_rng.choice(prefixes)
  return pref, txt


def _render_synthetic_map_crop(arg0_text, arg1_category, arg2_font_pool, arg3_bg_patches, arg4_rng):
  """Renders one globally generalised cartographic crop across all 12 typography & degradation modes."""
  #Convert from parameters
  bg_patches = arg3_bg_patches
  cat = str(arg1_category)
  font_pool = arg2_font_pool
  rng = arg4_rng
  text = str(arg0_text)

  #Function body
  is_clean_dig = (cat == "clean_digital_carto")
  is_multiline = (cat == "multiline_stacked")
  is_wide_slant = (cat == "wide_angle_slanted")
  if is_multiline:
    if "\n" in text:
      line1, line2 = text.split("\n", 1)
    else:
      line1, line2 = _split_multiline_label(text, rng)
    text = f"{line1} {line2}".strip()
  else:
    line1, line2 = text, ""

  compat = [f for f in font_pool if _font_supports_text(f, text)]
  if not compat:
    #Return statement
    return None
  f_entry = rng.choice(compat)
  if is_clean_dig:
    font_sz = rng.choice([rng.randint(12, 16), rng.randint(17, 34), rng.randint(17, 34)])
  else:
    font_sz = rng.randint(15, 32)
  font = ImageFont.truetype(f_entry["path"], font_sz)

  tracked = (cat == "letter_spaced_halftone") or ((not is_multiline) and len(text) <= 20 and rng.random() < (0.18 if is_clean_dig else 0.14))
  curved = (cat == "curved_arc") or ((not is_clean_dig) and (not is_multiline) and len(text) >= 5 and rng.random() < 0.10)
  underlined = (cat == "city_dot_underlined" and rng.random() < 0.45) or ((not is_clean_dig) and (not is_multiline) and rng.random() < 0.05)
  white_halo = (cat == "white_halo") or (is_clean_dig and rng.random() < 0.22) or ((not is_clean_dig) and rng.random() < 0.14)
  low_contrast = (cat == "low_contrast") or ((not is_clean_dig) and rng.random() < 0.10)

  track_px = int(round(font_sz * rng.uniform(0.24, 0.85))) if (tracked and not curved and not is_multiline) else 0
  arc_amp = (rng.choice([-1.0, 1.0]) * float(font_sz) * rng.uniform(0.25, 0.55)) if curved else 0.0

  tmp_img = Image.new("RGB", (960, 220), (255, 255, 255))
  tmp_draw = ImageDraw.Draw(tmp_img)
  if is_multiline:
    bb1 = tmp_draw.textbbox((0, 0), line1, font=font)
    bb2 = tmp_draw.textbbox((0, 0), line2, font=font)
    w1, h1 = max(10, int(bb1[2] - bb1[0]) + 4), max(10, int(bb1[3] - bb1[1]) + 4)
    w2, h2 = max(10, int(bb2[2] - bb2[0]) + 4), max(10, int(bb2[3] - bb2[1]) + 4)
    line_gap = rng.randint(2, max(4, int(round(0.32 * font_sz))))
    tw = max(w1, w2) + 4
    th = h1 + line_gap + h2 + 4
    char_adv = []
  elif track_px > 0 or curved:
    cur_x = 0
    max_y = font_sz + 8
    char_adv = []
    for ch_s in text:
      cb = tmp_draw.textbbox((0, 0), ch_s, font=font)
      cw_c = max(2, int(cb[2] - cb[0]) + (1 if curved else 0))
      max_y = max(max_y, int(cb[3] - cb[1]) + 6)
      char_adv.append((ch_s, cur_x, cw_c))
      cur_x += cw_c + track_px
    tw = max(14, cur_x - track_px)
    th = max_y + int(round(abs(arc_amp))) + 6
  else:
    bb = tmp_draw.textbbox((0, 0), text, font=font)
    tw = max(14, int(bb[2] - bb[0]) + 6)
    th = max(14, int(bb[3] - bb[1]) + 8)
    char_adv = []

  pad_l = rng.randint(10, 26)
  pad_r = rng.randint(10, 26)
  pad_t = rng.randint(7, 16) + (int(round(abs(arc_amp) * 0.5)) if curved else 0)
  pad_b = rng.randint(7, 16) + (4 if underlined else 0)

  add_symbol = False if is_clean_dig else ((cat == "city_dot_underlined") or (rng.random() < 0.20))
  sym_side = rng.choice(["left", "right", "below"])
  if add_symbol:
    if sym_side == "left":
      pad_l += rng.randint(9, 17)
    elif sym_side == "right":
      pad_r += rng.randint(9, 17)
    else:
      pad_b += rng.randint(6, 12)

  cw = min(780, tw + pad_l + pad_r)
  ch = min(190, th + pad_t + pad_b)
  if is_clean_dig and rng.random() < 0.45:
    #Clean flat cartographic pastel/digital swatch matching vector-like digital plates
    flat_cols = [
      (235, 224, 198), (221, 200, 152), (242, 236, 224), (218, 230, 196),
      (236, 196, 178), (206, 224, 236), (235, 118, 102), (176, 192, 132),
      (94, 104, 122), (246, 245, 240),
    ]
    base_c = rng.choice(flat_cols)
    bg_res = np.full((ch, cw, 3), base_c, dtype=np.uint8)
  else:
    bg_raw = _pick_background_for_mode(cat, bg_patches, rng)
    bg_res = cv2.resize(bg_raw, (cw, ch), interpolation=cv2.INTER_LINEAR)

  #Subtle exposure glare/vignette variation (disabled on clean_digital_carto)
  if (not is_clean_dig) and rng.random() < 0.45:
    grad = np.linspace(rng.uniform(0.86, 1.06), rng.uniform(0.86, 1.10), cw, dtype=np.float32)[None, :, None]
    bg_res = np.clip(bg_res.astype(np.float32) * grad, 0, 255).astype(np.uint8)

  if (not is_clean_dig) and ((cat == "letter_spaced_halftone" and rng.random() < 0.70) or rng.random() < 0.14):
    bg_res = _apply_halftone_dot_screen(bg_res, rng)

  bg_mean_rgb = np.median(bg_res.reshape(-1, 3), axis=0)
  bg_lum = float(0.299 * bg_mean_rgb[0] + 0.587 * bg_mean_rgb[1] + 0.114 * bg_mean_rgb[2])

  #Pick adaptive ink matching background brightness & mode
  if cat == "dark_bg_light_ink" or bg_lum < 105.0:
    ink = rng.choice(LIGHT_INK_PALETTE)
    stroke_fill = (25, 25, 28) if white_halo else None
  else:
    base_ink = rng.choice(DARK_INK_PALETTE)
    if low_contrast:
      alpha_k = rng.uniform(0.32, 0.58)
      ink = tuple(int(round((1.0 - alpha_k) * bg_mean_rgb[ci] + alpha_k * base_ink[ci])) for ci in range(3))
    else:
      ink = base_ink
    stroke_fill = (248, 248, 245) if white_halo else None

  pil_c = Image.fromarray(bg_res, mode="RGB")
  dr = ImageDraw.Draw(pil_c)
  border_col = rng.choice([(40, 36, 34), (118, 34, 34), (42, 74, 130), (68, 52, 42)])

  #Draw crossing borders/rivers/graticules behind text (never on clean_digital_carto)
  if (not is_clean_dig) and (cat == "border_crossing" or rng.random() < 0.25):
    b_type = rng.choice(["dotted", "dashed", "solid", "river", "graticule"])
    y_a = rng.randint(2, max(3, ch - 3))
    y_b = rng.randint(2, max(3, ch - 3))
    x_a = rng.randint(0, cw // 3)
    x_b = rng.randint((2 * cw) // 3, cw)
    if b_type == "dotted":
      steps = max(4, (x_b - x_a) // rng.randint(6, 10))
      for si in range(steps + 1):
        t = float(si) / float(max(1, steps))
        px, py = int(x_a + t * (x_b - x_a)), int(y_a + t * (y_b - y_a))
        dr.ellipse([px - 1, py - 1, px + 1, py + 1], fill=border_col)
    elif b_type == "dashed":
      steps = max(3, (x_b - x_a) // 14)
      for si in range(0, steps, 2):
        t0, t1 = float(si) / float(max(1, steps)), min(1.0, float(si + 1) / float(max(1, steps)))
        dr.line([(x_a + t0 * (x_b - x_a), y_a + t0 * (y_b - y_a)), (x_a + t1 * (x_b - x_a), y_a + t1 * (y_b - y_a))], fill=border_col, width=rng.randint(1, 2))
    elif b_type == "river":
      pts = [(int(x_a + t * (x_b - x_a)), int(y_a + t * (y_b - y_a) + 3.0 * math.sin(10.0 * t))) for t in np.linspace(0, 1, 14)]
      dr.line(pts, fill=(44, 92, 152), width=rng.randint(1, 2))
    elif b_type == "graticule":
      xg = rng.randint(cw // 4, (3 * cw) // 4)
      dr.line([(xg, 0), (xg, ch)], fill=(95, 92, 86), width=1)
      dr.line([(0, ch // 2), (cw, ch // 2)], fill=(95, 92, 86), width=1)
    else:
      dr.line([(x_a, y_a), (x_b, y_b)], fill=border_col, width=1)

  #Draw city markers (`o`, `•`, `◎`, `■`, TAVO dot clusters) excluded from label
  if add_symbol:
    rad = rng.randint(3, 5)
    if sym_side == "below":
      cx = pad_l + tw // 2 + rng.randint(-12, 12)
      cy = ch - rad - rng.randint(2, 5)
    else:
      cy = ch // 2 + rng.randint(-4, 4)
      cx = (pad_l - rad - rng.randint(2, 5)) if sym_side == "left" else (pad_l + tw + rad + rng.randint(2, 5))
    cx = max(rad + 2, min(cw - rad - 2, cx))
    cy = max(rad + 2, min(ch - rad - 2, cy))
    sym_kind = rng.choice(["hollow", "solid", "double", "square", "cluster"])
    if sym_kind == "hollow":
      dr.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=ink, width=rng.randint(1, 2))
    elif sym_kind == "double":
      dr.ellipse([cx - rad - 1, cy - rad - 1, cx + rad + 1, cy + rad + 1], outline=ink, width=1)
      dr.ellipse([cx - 2, cy - 2, cx + 2, cy + 2], fill=ink)
    elif sym_kind == "square":
      dr.rectangle([cx - rad + 1, cy - rad + 1, cx + rad - 1, cy + rad - 1], fill=ink)
    elif sym_kind == "cluster":
      for _ in range(rng.randint(2, 4)):
        ox, oy = rng.randint(-8, 8), rng.randint(-6, 6)
        dr.ellipse([cx + ox - 2, cy + oy - 2, cx + ox + 2, cy + oy + 2], outline=ink, fill=rng.choice([(170, 40, 40), (48, 120, 58), ink]))
    else:
      dr.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=ink)

  text_x = pad_l
  text_y = pad_t + (int(round(max(0.0, -arc_amp * 0.5))) if curved else 0)
  st_w = rng.randint(1, 2) if (white_halo and stroke_fill is not None and not low_contrast) else 0
  draw_kw = {"stroke_fill": stroke_fill, "stroke_width": st_w} if st_w > 0 else {}

  if is_multiline:
    x1_pos = pad_l + (max(0, (tw - w1) // 2) if rng.random() < 0.7 else 0)
    x2_pos = pad_l + (max(0, (tw - w2) // 2) if rng.random() < 0.7 else 0)
    dr.text((x1_pos, pad_t), line1, font=font, fill=ink, **draw_kw)
    dr.text((x2_pos, pad_t + h1 + line_gap), line2, font=font, fill=ink, **draw_kw)
  elif char_adv:
    for ch_s, x_off, _ in char_adv:
      u = (float(x_off) / float(max(1, tw))) * 2.0 - 1.0
      y_shift = int(round(arc_amp * (u * u - 0.5))) if curved else 0
      dr.text((text_x + x_off, text_y + y_shift), ch_s, font=font, fill=ink, **draw_kw)
  else:
    dr.text((text_x, text_y), text, font=font, fill=ink, **draw_kw)

  if underlined and not curved:
    y_u = min(ch - 3, text_y + font_sz + 2)
    dr.line([(text_x, y_u), (min(cw - 4, text_x + tw - 2), y_u)], fill=ink, width=1)

  if is_wide_slant:
    ang = rng.choice([-1.0, 1.0]) * rng.uniform(10.0, 26.0)
    med_c = tuple(int(v) for v in bg_mean_rgb)
    pil_c = pil_c.rotate(ang, resample=Image.Resampling.BILINEAR, expand=True, fillcolor=med_c)
  elif (not is_clean_dig) and rng.random() < 0.30:
    ang = rng.uniform(-9.0, 9.0)
    if abs(ang) > 0.8:
      med_c = tuple(int(v) for v in bg_mean_rgb)
      pil_c = pil_c.rotate(ang, resample=Image.Resampling.BILINEAR, expand=True, fillcolor=med_c)

  if is_clean_dig and font_sz <= 16 and rng.random() < 0.45:
    #Simulate tiny downscaled/aliased digital map labels (`1880 Khedivate` Delta & `1899 Ottoman`)
    sw_d = max(12, int(round(pil_c.width * 0.78)))
    sh_d = max(10, int(round(pil_c.height * 0.78)))
    pil_c = pil_c.resize((sw_d, sh_d), Image.Resampling.BILINEAR).resize((pil_c.width, pil_c.height), Image.Resampling.BILINEAR)
  elif (not is_clean_dig) and rng.random() < 0.25:
    pil_c = pil_c.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.2, 0.75)))

  if (not is_clean_dig) and rng.random() < 0.45:
    buf = io.BytesIO()
    pil_c.save(buf, format="JPEG", quality=rng.randint(55, 94))
    buf.seek(0)
    pil_c = Image.open(buf).convert("RGB")

  #Return statement
  return np.array(pil_c, dtype=np.uint8)


def _write_sample_sheet(arg0_records, arg1_crops_dir, arg2_out_png):
  """Writes a visual audit contact sheet spanning Hisatlas and all 10 global synthesis modes."""
  #Convert from parameters
  crops_dir = str(arg1_crops_dir)
  out_png = str(arg2_out_png)
  records = list(arg0_records or [])

  #Declare local instance variables.
  by_cat = {}
  for rec in records:
    by_cat.setdefault(rec.get("category", "other"), []).append(rec)

  cats = [
    "hisatlas_word", "clean_digital_carto", "multiline_stacked", "wide_angle_slanted",
    "standard_global", "white_halo", "low_contrast", "dark_bg_light_ink",
    "curved_arc", "letter_spaced_halftone", "city_dot_underlined", "border_crossing",
    "multilingual_diacritics", "noise_reject",
  ]
  picked = []
  for cat in cats:
    picked.extend(by_cat.get(cat, [])[:4])
  picked = picked[:56]
  if not picked:
    return

  cols = 4
  rows = int(math.ceil(len(picked) / float(cols)))
  cell_w, cell_h = 350, 88
  sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (246, 245, 240))
  dr = ImageDraw.Draw(sheet)
  try:
    lbl_font = ImageFont.truetype(r"C:\Windows\Fonts\DejaVuSans.ttf", 12)
  except Exception:
    lbl_font = ImageFont.load_default()

  for idx, rec in enumerate(picked):
    r_i, c_i = divmod(idx, cols)
    x0, y0 = c_i * cell_w, r_i * cell_h
    with Image.open(os.path.join(crops_dir, rec["image"])) as im:
      crop = im.convert("RGB")
    scale = min(float(cell_w - 16) / max(1, crop.width), float(cell_h - 30) / max(1, crop.height))
    nw, nh = max(8, int(round(crop.width * scale))), max(8, int(round(crop.height * scale)))
    sheet.paste(crop.resize((nw, nh), Image.Resampling.BILINEAR), (x0 + 8, y0 + 24))
    dr.rectangle([x0 + 2, y0 + 2, x0 + cell_w - 3, y0 + cell_h - 3], outline=(195, 192, 184), width=1)
    dr.text((x0 + 6, y0 + 4), f"[{rec.get('category', '')[:13]}] {rec['text'][:30]}", font=lbl_font, fill=(20, 20, 20))

  os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
  sheet.save(out_png)


def build_dataset(arg0_out_root, arg1_options=None):
  """Builds globally balanced train/val JSONLs, PNG crops, statistics, and visual audit contact sheet."""
  #Convert from parameters
  options = dict(arg1_options or {})
  out_root = str(arg0_out_root)

  #Initialise options
  hisatlas_train_cap = int(options.get("hisatlas_train", 5500))
  hisatlas_val_cap = int(options.get("hisatlas_val", 1000))
  synth_train_cap = int(options.get("synth_train", 30900))
  synth_val_cap = int(options.get("synth_val", 2160))

  #Declare local instance variables.
  atlas_dir = os.path.join(SVEA_ROOT, "histmap/1.data_raw/admin_Atlas")
  crops_dir = os.path.join(out_root, "crops")
  hisatlas_dir = os.path.join(atlas_dir, "preserves/Hisatlas")
  rng = random.Random(20261214)
  shards_dir = os.path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/shards")
  t0 = time.perf_counter()

  #Function body
  os.makedirs(crops_dir, exist_ok=True)
  print("[dataset] Mining global Hisatlas vector PDF crops ...", flush=True)
  his_train, his_val = _extract_hisatlas_pdf_crops(hisatlas_dir, hisatlas_train_cap, hisatlas_val_cap)
  print(f"[dataset] Hisatlas mined: train={len(his_train)}, val={len(his_val)}", flush=True)

  print("[dataset] Streaming stratified toponyms from all 14 macroregions & sampling 6 atlas families ...", flush=True)
  strat_names = _collect_stratified_shard_toponyms(shards_dir, 2500)
  font_pool = _build_font_pool()
  bg_patches, noise_patches, fam_bg_counts = _sample_all_six_families(atlas_dir, rng, 3000, 1800)
  print(f"[dataset] Stratified names={len(strat_names)} | fonts={len(font_pool)} | bg={len(bg_patches)} {fam_bg_counts} | noise={len(noise_patches)}", flush=True)

  #Strict 90/10 word split for zero string memorisation leakage on shard names
  val_pairs = [p for i, p in enumerate(strat_names) if (i % 10 == 0)]
  train_pairs = [p for i, p in enumerate(strat_names) if (i % 10 != 0)]

  #Flatten curated multilingual booster pairs (capped <= 15% of synthetic crops)
  booster_all = []
  for b_cat, w_list in GLOBAL_ORTHOGRAPHY_BOOSTER.items():
    for w in w_list:
      booster_all.append((w, b_cat))
  rng.shuffle(booster_all)
  val_boosters = booster_all[::6]
  train_boosters = [b for i, b in enumerate(booster_all) if (i % 6 != 0)]

  n_val_noise = min(180, max(120, len(noise_patches) // 10))
  val_noises = noise_patches[:n_val_noise]
  train_noises = noise_patches[n_val_noise:]

  val_cats = [
    "clean_digital_carto", "multiline_stacked", "wide_angle_slanted",
    "standard_global", "white_halo", "low_contrast", "dark_bg_light_ink",
    "curved_arc", "letter_spaced_halftone", "city_dot_underlined", "border_crossing",
    "multilingual_diacritics",
  ]

  synth_val = [{"category": "noise_reject", "crop": np_arr, "source": "all_families_noise", "text": "<NOISE>"} for np_arr in val_noises]
  per_val_cat = max(40, (synth_val_cap - len(synth_val)) // len(val_cats))
  vrng = random.Random(3031)
  for vc in val_cats:
    made = 0
    while made < per_val_cat:
      if vc == "multilingual_diacritics" and val_boosters:
        word, _ = vrng.choice(val_boosters)
      elif vrng.random() < 0.14 and val_boosters:
        word, _ = vrng.choice(val_boosters)
      else:
        word, _ = vrng.choice(val_pairs)
      if vc == "letter_spaced_halftone" and len(word) <= 18 and vrng.random() < 0.70:
        word = word.upper()
      if vc == "multiline_stacked":
        l1, l2 = _split_multiline_label(word, vrng)
        render_in = f"{l1}\n{l2}"
        lbl_out = f"{l1} {l2}".strip()
      else:
        render_in = word
        lbl_out = word
      crop = _render_synthetic_map_crop(render_in, vc, font_pool, bg_patches, vrng)
      if crop is not None:
        synth_val.append({"category": vc, "crop": crop, "source": "synthetic_global", "text": lbl_out})
        made += 1

  #Weighted sampling: 25% clean_digital_carto, 10% multiline_stacked, 10% wide_angle_slanted, 55% remaining 9 stress modes
  train_cat_weights = [
    ("clean_digital_carto", 0.25),
    ("multiline_stacked", 0.10),
    ("wide_angle_slanted", 0.10),
    ("standard_global", 0.07),
    ("white_halo", 0.06),
    ("low_contrast", 0.06),
    ("dark_bg_light_ink", 0.06),
    ("curved_arc", 0.06),
    ("letter_spaced_halftone", 0.06),
    ("city_dot_underlined", 0.06),
    ("border_crossing", 0.06),
    ("multilingual_diacritics", 0.06),
  ]
  cat_names_tr = [c for c, _ in train_cat_weights]
  cat_probs_tr = [w for _, w in train_cat_weights]
  synth_train = [{"category": "noise_reject", "crop": np_arr, "source": "all_families_noise", "text": "<NOISE>"} for np_arr in train_noises]
  trng = random.Random(7071)
  while len(synth_train) < synth_train_cap:
    vc = trng.choices(cat_names_tr, weights=cat_probs_tr, k=1)[0]
    if (vc == "multilingual_diacritics" or trng.random() < 0.14) and train_boosters:
      word, _ = trng.choice(train_boosters)
    else:
      word, _ = trng.choice(train_pairs)
    if vc == "letter_spaced_halftone" and len(word) <= 18 and trng.random() < 0.70:
      word = word.upper()
    if vc == "multiline_stacked":
      l1, l2 = _split_multiline_label(word, trng)
      render_in = f"{l1}\n{l2}"
      lbl_out = f"{l1} {l2}".strip()
    else:
      render_in = word
      lbl_out = word
    crop = _render_synthetic_map_crop(render_in, vc, font_pool, bg_patches, trng)
    if crop is not None:
      synth_train.append({"category": vc, "crop": crop, "source": "synthetic_global", "text": lbl_out})

  all_splits = {
    "train": his_train + synth_train,
    "val_hisatlas": his_val,
    "val_synth": synth_val,
  }
  for k_sp in all_splits:
    rng.shuffle(all_splits[k_sp])

  written = {}
  idx_global = 0
  save_tasks = []
  for sp_name, items in all_splits.items():
    out_recs = []
    for item in items:
      idx_global += 1
      fname = f"{sp_name}_{idx_global:06d}.png"
      save_tasks.append((os.path.join(crops_dir, fname), item["crop"]))
      out_recs.append({"category": item["category"], "image": fname, "source": item["source"], "text": item["text"]})
    with open(os.path.join(out_root, f"{sp_name}.jsonl"), "w", encoding="utf-8") as fh:
      for r in out_recs:
        fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    written[sp_name] = out_recs

  def _save_one_png(arg_tup):
    fp_p, arr_p = arg_tup
    Image.fromarray(arr_p, mode="RGB").save(fp_p, compress_level=2)

  with ThreadPoolExecutor(max_workers=12) as ex:
    list(ex.map(_save_one_png, save_tasks))

  ds_tag = os.path.basename(os.path.normpath(out_root))
  sheet_name = "dataset_sample_sheet_v2.png" if "v2" in ds_tag else "dataset_sample_sheet.png"
  sheet_path = os.path.join(os.path.dirname(out_root), sheet_name)
  _write_sample_sheet(written["train"] + written["val_synth"], crops_dir, sheet_path)

  stats = {
    "bg_patches_by_family": fam_bg_counts,
    "bg_patches_total": len(bg_patches),
    "counts": {k: len(v) for k, v in written.items()},
    "elapsed_sec": round(float(time.perf_counter() - t0), 2),
    "fonts_verified": len(font_pool),
    "sample_sheet": sheet_path,
    "shard_toponyms_stratified": len(strat_names),
    "val_synth_categories": {
      c: sum(1 for r in written["val_synth"] if r["category"] == c)
      for c in sorted({r["category"] for r in written["val_synth"]})
    },
  }
  with open(os.path.join(out_root, "dataset_stats.json"), "w", encoding="utf-8") as fh:
    json.dump(stats, fh, indent=2, ensure_ascii=False)

  #Return statement
  return stats


def main():
  """CLI entrypoint building the globally generalised 6-family CartoTrOCR dataset."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  default_out = os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/dataset")
  parser = argparse.ArgumentParser(description="Build globally balanced CartoTrOCR dataset.")
  parser.add_argument("--out", default=default_out)
  parser.add_argument("--hisatlas-train", type=int, default=5500)
  parser.add_argument("--hisatlas-val", type=int, default=1000)
  parser.add_argument("--synth-train", type=int, default=24500)
  parser.add_argument("--synth-val", type=int, default=1800)
  args = parser.parse_args()

  stats = build_dataset(
    args.out,
    arg1_options={
      "hisatlas_train": args.hisatlas_train,
      "hisatlas_val": args.hisatlas_val,
      "synth_train": args.synth_train,
      "synth_val": args.synth_val,
    },
  )
  print(json.dumps(stats, indent=2, ensure_ascii=False))


if __name__ == "__main__":
  main()

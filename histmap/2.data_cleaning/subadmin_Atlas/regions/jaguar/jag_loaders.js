//Import libraries
let fs = require("fs");
let path = require("path");
let readline = require("readline");

let lib = require("../region_extractor_lib.js");
let jh = require("./jag_helpers.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

/**
 * Loads active CENTAUR ADM1 colonial footprints along JAGUAR's northern seam.
 * @alias jaguar.jag_loaders.loadCentaurMasks
 * @returns {Promise<Object>}
 */
async function loadCentaurMasks () {
  //Declare local instance variables.
  let alta_cal_parts = [];
  let buckets = {};
  let cent_path = path.join(sc.SHARDS_DIR, "CENTAUR.jsonl");
  let crk_uids = new Set([
    "CENTAUR_COL_ARIZPE_SONORA",
    "CENTAUR_COL_ALTA_CALIFORNIA",
    "CENTAUR_COL_NUEVA_VIZCAYA_US",
    "CENTAUR_COL_SPANISH_TEXAS"
  ]);
  let epochs = {
    1600: uf_time.dateToTs(1600, 7, 1),
    1705: uf_time.dateToTs(1705, 7, 1),
    1750: uf_time.dateToTs(1750, 7, 1),
    1790: uf_time.dateToTs(1790, 7, 1),
    1800: uf_time.dateToTs(1800, 7, 1),
    1805: uf_time.dateToTs(1805, 7, 1)
  };
  let epoch_yrs = Object.keys(epochs).map((arg0_k) => Number(arg0_k));
  let non_crk_buckets = {};
  let out_m = { non_crk: {} };

  for (let i = 0; i < epoch_yrs.length; i++) {
    let yr = epoch_yrs[i];
    buckets[yr] = [];
    non_crk_buckets[yr] = [];
  }
  if (!fs.existsSync(cent_path)) {
    for (let i = 0; i < epoch_yrs.length; i++) {
      let yr = epoch_yrs[i];
      out_m[yr] = null;
      out_m.non_crk[yr] = null;
    }
    out_m.alta_cal_1804 = null;
    //Return statement
    return out_m;
  }

  let rl = readline.createInterface({
    input: fs.createReadStream(cent_path, { encoding: "utf8" }),
    crlfDelay: Infinity
  });
  for await (let line of rl) {
    let s = line.trim();
    if (!s) continue;
    let rec = JSON.parse(s);
    if ((rec.adm_level !== undefined ? rec.adm_level : 1) !== 1) continue;
    let uid = rec.entity_uid || "";
    let is_alta_cal = (uid === "CENTAUR_COL_ALTA_CALIFORNIA");
    let is_crk = crk_uids.has(uid);
    let tl = rec.timeline || [];
    let cur_g = null;

    for (let i = 0; i < tl.length; i++) {
      let ev = tl[i];
      if (ev.geom !== null && ev.geom !== undefined && ev.geom !== "SAME") {
        cur_g = ev.geom;
      } else if (ev.geom === null) {
        cur_g = null;
      }
      if (!cur_g || ev.state_id === null || ev.state_id === undefined) continue;
      let t0 = Number(ev.ts);
      let t1 = (i + 1 < tl.length) ? Number(tl[i + 1].ts) : jh.END_TS;
      let shp_g = null;

      for (let x = 0; x < epoch_yrs.length; x++) {
        let yr = epoch_yrs[x];
        let yts = epochs[yr];
        if (t0 <= yts && yts < t1) {
          if (!shp_g) shp_g = await lib.repairGeom(cur_g);
          if (shp_g) {
            let b = GeosFramework.bounds(shp_g);
            if (b && b[1] <= 43.0 && b[2] >= -126.0) {
              buckets[yr].push(shp_g);
              if (!is_crk) non_crk_buckets[yr].push(shp_g);
              if (is_alta_cal && yr === 1805) alta_cal_parts.push(shp_g);
            }
          }
        }
      }
    }
  }

  for (let i = 0; i < epoch_yrs.length; i++) {
    let yr = epoch_yrs[i];
    out_m[yr] = await jh.safeUnion(buckets[yr]);
    out_m.non_crk[yr] = await jh.safeUnion(non_crk_buckets[yr]);
  }
  out_m.alta_cal_1804 = await jh.safeUnion(alta_cal_parts);

  //Return statement
  return out_m;
}

/**
 * Returns active Spanish America (S4191) footprints minus CENTAUR at colonial epochs.
 * @alias jaguar.jag_loaders.loadDefactoS4191Masks
 * @param {Object} arg0_idx
 * @param {Object} arg1_centaur_masks
 * @returns {Promise<Object>}
 */
async function loadDefactoS4191Masks (arg0_idx, arg1_centaur_masks) {
  //Convert from parameters
  let centaur_masks = arg1_centaur_masks;
  let idx = arg0_idx;

  //Declare local instance variables.
  let buckets = {};
  let cand_geoms = idx._tree.search(-126.0, 5.0, -58.5, 42.5);
  let epochs = {
    1600: uf_time.dateToTs(1600, 7, 1),
    1705: uf_time.dateToTs(1705, 7, 1),
    1750: uf_time.dateToTs(1750, 7, 1),
    1790: uf_time.dateToTs(1790, 7, 1),
    1800: uf_time.dateToTs(1800, 7, 1),
    1805: uf_time.dateToTs(1805, 7, 1)
  };
  let epoch_yrs = Object.keys(epochs).map((arg0_k) => Number(arg0_k));
  let jag_bbox = GeosFramework.makeBox(-126.0, 5.0, -58.5, 42.5);
  let non_crk = (centaur_masks && typeof centaur_masks === "object") ? (centaur_masks.non_crk || centaur_masks) : {};
  let out = {};
  let raw_out = {};

  for (let i = 0; i < epoch_yrs.length; i++) buckets[epoch_yrs[i]] = [];
  for (let i = 0; i < cand_geoms.length; i++) {
    let gi = Number(cand_geoms[i]);
    let iv_idxs = idx._geom_to_intervals[gi] || [];
    let s4191_ivs = [];
    for (let x = 0; x < iv_idxs.length; x++) {
      let iv = idx.intervals[iv_idxs[x]];
      if (Number(iv.state_id) === 4191) s4191_ivs.push(iv);
    }
    if (s4191_ivs.length === 0) continue;
    let active_yrs = [];
    for (let x = 0; x < epoch_yrs.length; x++) {
      let yr = epoch_yrs[x];
      let yts = epochs[yr];
      if (s4191_ivs.some((arg0_iv) => arg0_iv.t_start <= yts && yts < arg0_iv.t_end)) {
        active_yrs.push(yr);
      }
    }
    if (active_yrs.length === 0) continue;
    let g_clip = await jh.safeClip(idx.getGeom(gi), jag_bbox);
    if (!g_clip) continue;
    for (let x = 0; x < active_yrs.length; x++) {
      buckets[active_yrs[x]].push(g_clip);
    }
  }
  for (let i = 0; i < epoch_yrs.length; i++) {
    let yr = epoch_yrs[i];
    let u_raw = await jh.safeUnion(buckets[yr]);
    let cm = non_crk[yr] || null;
    raw_out[yr] = u_raw;
    out[yr] = (u_raw && cm) ? await jh.safeDiff(u_raw, cm) : u_raw;
  }
  out.raw = raw_out;

  //Return statement
  return out;
}

/**
 * Loads JAGUAR sovereign masks, geoBoundaries ADM1/ADM2, OHM specials, and HGIS datasets.
 * @alias jaguar.jag_loaders.loadBaseGeometries
 * @param {Object} arg0_defacto_idx
 * @param {Object} arg1_tables
 * @returns {Promise<Object>}
 */
async function loadBaseGeometries (arg0_defacto_idx, arg1_tables) {
  //Convert from parameters
  let defacto_idx = arg0_defacto_idx;
  let tables = arg1_tables || {};

  //Declare local instance variables.
  let c_gj = null;
  let countries = {};
  let country_boxes = [];
  let country_geoms = [];
  let country_tree = null;
  let data = {};
  let t_stage = 0;

  console.log("[extract_jaguar] Loading vector HGIS sources...");

  // 1. JAGUAR country footprints (disjoint from CENTAUR & QUIPU)
  c_gj = lib.loadJson(path.join(jh.JAGUAR_GIS_DIR, "jaguar_countries.geojson"));
  for (let i = 0; i < (c_gj.features || []).length; i++) {
    let ft = c_gj.features[i];
    let nm = ft.properties.ADMIN;
    let g = await lib.repairGeom(ft.geometry);
    if (g) {
      countries[nm] = g;
      country_geoms.push(g);
      let b = GeosFramework.bounds(g);
      country_boxes.push(b || [0, 0, 0, 0]);
    }
  }
  data.countries = countries;
  country_tree = GeosFramework.buildSpatialIndex(country_boxes);

  let clipToJag = async (arg0_g) => {
    let g = await lib.repairGeom(arg0_g);
    if (!g) return null;
    let gb = GeosFramework.bounds(g);
    if (!gb) return null;
    let hit_idxs = country_tree.search(gb[0], gb[1], gb[2], gb[3]);
    if (hit_idxs.length === 0) return null;
    let parts = [];
    for (let i = 0; i < hit_idxs.length; i++) {
      let c_poly = country_geoms[Number(hit_idxs[i])];
      if (await GeosFramework.intersects(g, c_poly)) {
        let inter = await jh.safeClip(g, c_poly);
        if (inter) parts.push(inter);
      }
    }
    return parts.length > 0 ? await jh.safeUnion(parts) : null;
  };

  let raw_cm = await loadCentaurMasks();
  data.centaur_masks = {};
  data.centaur_non_crk_masks = {};
  let cm_keys = Object.keys(raw_cm);
  for (let i = 0; i < cm_keys.length; i++) {
    let k = cm_keys[i];
    if (/^\d+$/.test(k)) {
      let yr = Number(k);
      data.centaur_masks[yr] = raw_cm[k] ? await jh.safeDiff(raw_cm[k], countries.Mexico) : null;
    }
  }
  let non_crk_keys = Object.keys(raw_cm.non_crk || {});
  for (let i = 0; i < non_crk_keys.length; i++) {
    let k = non_crk_keys[i];
    if (/^\d+$/.test(k)) {
      let yr = Number(k);
      data.centaur_non_crk_masks[yr] = raw_cm.non_crk[k] ? await jh.safeDiff(raw_cm.non_crk[k], countries.Mexico) : null;
    }
  }
  data.centaur_alta_cal_1804 = raw_cm.alta_cal_1804;
  data.s4191_masks = await loadDefactoS4191Masks(defacto_idx, data.centaur_non_crk_masks);

  // 2. geoBoundaries ADM1, ADM2 & Caribbean ADM0
  t_stage = Date.now();
  let iso_to_country = {
    BLZ: "Belize", CRI: "Costa Rica", CUB: "Cuba", DOM: "Dominican Republic",
    GTM: "Guatemala", HND: "Honduras", HTI: "Haiti", MEX: "Mexico",
    NIC: "Nicaragua", PAN: "Panama", SLV: "El Salvador"
  };
  let gb_dir = path.join(jh.JAGUAR_RAW_DIR, "geoboundaries");
  let gb_adm1 = {};
  let adm1_isos = [
    "ATG", "BHS", "BLZ", "BRB", "CRI", "CUB", "DMA", "DOM", "GRD", "GTM",
    "HND", "HTI", "JAM", "KNA", "LCA", "MEX", "NIC", "PAN", "SLV", "TTO", "VCT"
  ];
  for (let i = 0; i < adm1_isos.length; i++) {
    let iso = adm1_isos[i];
    let gj = lib.loadJson(path.join(gb_dir, `${iso}_ADM1.geojson`));
    let c_clip = countries[iso_to_country[iso] || ""] || null;
    let rows = [];
    for (let x = 0; x < (gj.features || []).length; x++) {
      let ft = gj.features[x];
      let nm = String((ft.properties && ft.properties.shapeName) || "").trim();
      let g = await lib.repairGeom(ft.geometry);
      if (c_clip && g) g = await jh.safeClip(g, c_clip);
      if (g && (await GeosFramework.area(g)) > 1e-6) {
        rows.push({ idx: x, name: nm, norm: jh.normKey(nm), geom: g });
      }
    }
    gb_adm1[iso] = rows;
  }
  data.gb_adm1 = gb_adm1;

  let gb_adm2 = {};
  let skip_adm2_norms = new Set(["null", "none", "lago de amatitlan", "lago de atitlan", "lago de yojoa"]);
  let adm2_isos = ["BLZ", "CRI", "CUB", "DOM", "GTM", "HND", "HTI", "JAM", "MEX", "NIC", "PAN", "PRI", "SLV"];
  for (let i = 0; i < adm2_isos.length; i++) {
    let iso = adm2_isos[i];
    let gj = lib.loadJson(path.join(gb_dir, `${iso}_ADM2.geojson`));
    let rows = [];
    for (let x = 0; x < (gj.features || []).length; x++) {
      let ft = gj.features[x];
      let nm = String((ft.properties && ft.properties.shapeName) || "").trim().replace(/\s+/g, " ");
      let nk = jh.normKey(nm);
      if (!nm || skip_adm2_norms.has(nk)) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (g && iso === "JAM") {
        let gs = await GeosFramework.simplify(g, 0.0004);
        g = (gs ? await lib.repairGeom(gs) : null) || g;
      }
      if (g && (await GeosFramework.area(g)) > 1e-7) {
        rows.push({ idx: x, name: nm, norm: nk, geom: g });
      }
    }
    gb_adm2[iso] = rows;
  }
  data.gb_adm2 = gb_adm2;

  let gb_extra = {};
  let extra_specs = tables.extra_specs || [
    ["CRI_ADM3", "CRI_ADM3.geojson", 0.0004],
    ["PAN_ADM3", "PAN_ADM3.geojson", 0.0004],
    ["HTI_ADM3", "HTI_ADM3.geojson", 0.0],
    ["PRI_ADM3", "PRI_ADM3.geojson", 0.0003],
    ["GLP_ADM4", "GLP_ADM4.geojson", 0.0003],
    ["MTQ_ADM3", "MTQ_ADM3.geojson", 0.0003],
    ["MTQ_ADM4", "MTQ_ADM4.geojson", 0.0003]
  ];
  for (let i = 0; i < extra_specs.length; i++) {
    let [key, fn, simp_tol] = extra_specs[i];
    let ep = path.join(gb_dir, fn);
    if (!fs.existsSync(ep)) {
      gb_extra[key] = [];
      continue;
    }
    let gj = lib.loadJson(ep);
    let rows = [];
    for (let x = 0; x < (gj.features || []).length; x++) {
      let ft = gj.features[x];
      let nm = String((ft.properties && ft.properties.shapeName) || "").trim().replace(/\s+/g, " ");
      let nk = jh.normKey(nm);
      if (!nm || skip_adm2_norms.has(nk)) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (g && simp_tol > 0) {
        let gs = await GeosFramework.simplify(g, simp_tol);
        g = (gs ? await lib.repairGeom(gs) : null) || g;
      }
      if (g && (await GeosFramework.area(g)) > 1e-7) {
        rows.push({ idx: x, name: nm, norm: nk, geom: g, iso: String((ft.properties && ft.properties.shapeISO) || "") });
      }
    }
    gb_extra[key] = rows;
  }
  data.gb_extra = gb_extra;

  let slv_csv_p = path.join(
    lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "JAGUAR", "_shared",
    "settlements", "sources", "raw", "hdx_cod_ps", "central_america_slv_slv_admpop_adm3_2024.csv"
  );
  let slv_dist_to_mun = {};
  if (fs.existsSync(slv_csv_p)) {
    let csv_rows = jh.parseCsvRecords(fs.readFileSync(slv_csv_p, "utf8"));
    for (let i = 0; i < csv_rows.length; i++) {
      let r = csv_rows[i];
      let d3 = jh.normKey(r.ADM3_ES || "");
      let m2 = String(r.ADM2_ES || "").trim().replace(/\s+/g, " ");
      if (d3 && m2) slv_dist_to_mun[d3] = m2;
    }
  }
  data.slv_dist_to_mun = slv_dist_to_mun;
  console.log(`[extract_jaguar] Loaded geoBoundaries ADM1/ADM2/ADM3 in ${((Date.now() - t_stage) / 1000).toFixed(1)}s`);

  let loadAdm0 = async (arg0_iso) => {
    let gj = lib.loadJson(path.join(gb_dir, `${arg0_iso}_ADM0.geojson`));
    let parts = [];
    for (let i = 0; i < (gj.features || []).length; i++) {
      let rg = await lib.repairGeom(gj.features[i].geometry);
      if (rg) parts.push(rg);
    }
    return await jh.safeUnion(parts);
  };

  let vir_full = countries["United States Virgin Islands"] || (await loadAdm0("VIR"));
  let bes_full = countries["Caribbean Netherlands"] || (await loadAdm0("BES"));
  data.islands = {
    ABW: countries.Aruba || (await loadAdm0("ABW")),
    CUW: countries["Curaçao"] || (await loadAdm0("CUW")),
    BES_BON: await jh.filterPartsByBounds(bes_full, -69.0, 11.8, -67.8, 12.6),
    BES_SSS: await jh.filterPartsByBounds(bes_full, -63.6, 17.2, -62.7, 17.8),
    SXM_MAF: await jh.safeUnion([countries["Sint Maarten"], countries["Saint Martin"]]),
    SXM: countries["Sint Maarten"] || null,
    MAF: countries["Saint Martin"] || null,
    GLP: await loadAdm0("GLP"),
    MTQ: await loadAdm0("MTQ"),
    BLM: countries["Saint Barthelemy"] || (await loadAdm0("BLM")),
    VIR_STX: await jh.filterPartsByBounds(vir_full, -65.5, 17.4, -64.3, 18.0),
    VIR_STT_STJ: await jh.filterPartsByBounds(vir_full, -65.5, 18.01, -64.3, 18.6),
    CYM: await loadAdm0("CYM"),
    TCA: await loadAdm0("TCA"),
    VGB: await loadAdm0("VGB"),
    AIA: await loadAdm0("AIA"),
    MSR: await loadAdm0("MSR"),
    PRI: await jh.safeUnion(gb_adm2.PRI.map((arg0_u) => arg0_u.geom)),
    JAM: await jh.safeUnion(gb_adm1.JAM.map((arg0_u) => arg0_u.geom)),
    BRB: await jh.safeUnion(gb_adm1.BRB.map((arg0_u) => arg0_u.geom)),
    ATG: await jh.safeUnion(gb_adm1.ATG.filter((arg0_u) => arg0_u.norm !== "redonda").map((arg0_u) => arg0_u.geom)),
    KNA: await jh.safeUnion(gb_adm1.KNA.map((arg0_u) => arg0_u.geom)),
    DMA: await jh.safeUnion(gb_adm1.DMA.map((arg0_u) => arg0_u.geom)),
    LCA: await jh.safeUnion(gb_adm1.LCA.map((arg0_u) => arg0_u.geom)),
    VCT: await jh.safeUnion(gb_adm1.VCT.map((arg0_u) => arg0_u.geom)),
    GRD: await jh.safeUnion(gb_adm1.GRD.map((arg0_u) => arg0_u.geom)),
    TTO: await jh.safeUnion(gb_adm1.TTO.map((arg0_u) => arg0_u.geom))
  };

  // 3. OHM special polygons
  t_stage = Date.now();
  let ohm_gj = lib.loadJson(path.join(jh.JAGUAR_RAW_DIR, "ohm_jaguar_boundaries.geojson"));
  let ohm_special = {};
  for (let i = 0; i < (ohm_gj.features || []).length; i++) {
    let ft = ohm_gj.features[i];
    let p = ft.properties || {};
    let raw_nm = String(p.name || "").trim();
    let sd = String(p.start_date || "");
    if (raw_nm === "Panama Canal Zone" && sd.startsWith("1935")) {
      let g = await clipToJag(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.0005) ohm_special.panama_canal_zone = g;
    } else if (raw_nm === "Saint-Domingue" && sd.startsWith("1697")) {
      let g = await clipToJag(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.0005) ohm_special.saint_domingue_1697 = g;
    } else if (raw_nm === "Mosquito Kingdom" && sd.startsWith("1740")) {
      let g = await clipToJag(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.0005) ohm_special.mosquito_kingdom = g;
    } else if (raw_nm === "Settlement of British Honduras" && sd.startsWith("1841")) {
      let g = await clipToJag(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.0005) ohm_special.british_honduras_early = g;
    } else if (raw_nm === "Territorio de Quintana Roo" && sd.startsWith("1902")) {
      let g = await clipToJag(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.0005) ohm_special.quintana_roo_1902 = g;
    } else if (raw_nm === "Estado de Los Altos" && sd.startsWith("1838")) {
      let g = await clipToJag(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.0005) ohm_special.los_altos_1838 = g;
    } else if (raw_nm === "Sonora" && sd === "1830") {
      let g = await lib.repairGeom(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.05) ohm_special.ohm_sonora_gila = g;
    } else if (raw_nm === "Arizpe" && sd === "1788") {
      let g = await lib.repairGeom(ft.geometry);
      if (g && (await GeosFramework.area(g)) >= 0.05) ohm_special.ohm_arizpe = g;
    }
  }
  data.ohm_special = ohm_special;
  console.log(`[extract_jaguar] Loaded OHM specials (${Object.keys(ohm_special).length}) in ${((Date.now() - t_stage) / 1000).toFixed(1)}s`);

  // 4. HGIS de las Indias
  t_stage = Date.now();
  let skip_lcg_ids = new Set(["NECL04", "NECL06", "NECL07", "NECL14"]);
  let lcg_rows = lib.readSqliteRows(path.join(jh.JAGUAR_RAW_DIR, "hgis_indias", "the_geom.gpkg"), 'SELECT ILCG_ID, geom FROM "LCG"');
  let lcg_geoms_full = {};
  for (let i = 0; i < lcg_rows.length; i++) {
    let row = lcg_rows[i];
    let pid = String(row.ILCG_ID || "").trim();
    if (!pid || skip_lcg_ids.has(pid) || pid.startsWith("EXNA") || pid.startsWith("EXCA")) continue;
    let g = await jh.parseGpkgWkb(row.geom);
    if (!g) continue;
    let b = GeosFramework.bounds(g);
    if (!b || b[2] < -126.0 || b[0] > -58.5 || b[3] < 5.0 || b[1] > 42.8) continue;
    let gc = await lib.repairGeom(g);
    if (gc && (await GeosFramework.area(gc)) > 0.0002) lcg_geoms_full[pid] = gc;
  }
  data.necl05_geom = lcg_geoms_full.NECL05 || null;
  console.log(`[extract_jaguar] Loaded HGIS Indias LCG (${Object.keys(lcg_geoms_full).length}) in ${((Date.now() - t_stage) / 1000).toFixed(1)}s`);

  let niveles = [];
  let niv_rows = jh.parseCsvRecords(fs.readFileSync(path.join(jh.JAGUAR_RAW_DIR, "hgis_indias", "Niveles.tab"), "utf8"));
  for (let i = 0; i < niv_rows.length; i++) {
    let r = niv_rows[i];
    let pid = String(r.Polygon_ID || "").trim();
    if (!lcg_geoms_full[pid]) continue;
    let s_yr = parseInt(r.START || "0", 10);
    let e_yr = parseInt(r.END || "0", 10);
    if (Number.isNaN(s_yr) || Number.isNaN(e_yr)) continue;
    niveles.push({
      pid: pid,
      start: s_yr,
      end: e_yr,
      nivel: String(r.Nivel || "").trim(),
      entidad: String(r.Entidad_ID || "").trim(),
      nombre: String(r.Nombre || "").trim()
    });
  }

  let allowed_sa_d = new Set([
    "PRNGPA00", "PRNGVE00", "PRNGDA00", "PRVETR00", "JUNGPAPB",
    "JUNGPA", "JUNGVE", "JUNGDA", "PTNGPA", "PTNGVE", "PTNGDA", "FRNGCUXX"
  ]);
  let skip_non_jag_pfx = [
    "PRQU", "PRLI", "PRBA", "PRCH", "PRCC", "JUQU", "JULI", "JUBA", "JUCH", "JUCC",
    "PTQU", "PTLI", "PTBA", "PTCH", "PTCC", "PRVE", "JUVE", "PTVE", "PRNG", "JUNG", "PTNG",
    "JUSDFL", "PTSDFL", "PRSDFL", "PRSDLU", "JUSDLU", "PTSDLU", "PRGDTX", "JUGDTX", "PTGDTX",
    "PRGDNM", "JUGDNM", "PTGDNM", "AU", "SU", "INVECA"
  ];
  let allowed_sa_pfx = ["JUNGPA", "JUNGVE", "JUNGDA", "PTNGPA", "PTNGVE", "PTNGDA"];

  let dissolveIndias = async (arg0_yr, arg1_nivel, arg2_mask) => {
    let buckets = new Map();
    let names = new Map();
    for (let i = 0; i < niveles.length; i++) {
      let r = niveles[i];
      if (r.nivel === arg1_nivel && r.start <= arg0_yr && arg0_yr <= r.end) {
        let eid_r = r.entidad;
        let has_skip = skip_non_jag_pfx.some((arg0_p) => eid_r.startsWith(arg0_p));
        let has_allow = allowed_sa_d.has(eid_r) || allowed_sa_pfx.some((arg0_p) => eid_r.startsWith(arg0_p));
        if (has_skip && !has_allow) continue;
        if (!buckets.has(eid_r)) buckets.set(eid_r, []);
        buckets.get(eid_r).push(lcg_geoms_full[r.pid]);
        if (!names.has(eid_r)) names.set(eid_r, r.nombre);
      }
    }
    let out = {};
    let max_hole = (arg1_nivel === "Provincia" || arg1_nivel === "Intendencia" || arg1_nivel === "Fronteras") ? 5.0 : 0.35;
    for (let [eid, glist] of buckets.entries()) {
      let ug = await jh.safeUnion(glist);
      if (ug && arg2_mask) {
        if (!(await GeosFramework.intersects(arg2_mask, ug))) continue;
        if (!(await GeosFramework.contains(arg2_mask, ug))) ug = await jh.safeClip(ug, arg2_mask);
      }
      if (ug && (await approxKm2(ug)) >= 25.0) {
        out[eid] = { geom: await jh.stripSmallInteriors(ug, max_hole), nombre: names.get(eid) };
      }
    }
    return out;
  };

  let jag_south_mask = await jh.safeUnion([
    countries.Guatemala, countries.Belize, countries["El Salvador"],
    countries.Honduras, countries.Nicaragua, countries["Costa Rica"], countries.Panama,
    countries.Cuba, countries["Dominican Republic"], countries.Haiti, countries["Puerto Rico"],
    countries.Jamaica, countries["Trinidad and Tobago"]
  ]);
  data.jag_south_mask = jag_south_mask;
  let jag_mainland_and_carib = await jh.safeUnion([countries.Mexico, jag_south_mask]);
  let north_s4191_cap = GeosFramework.makeBox(-125.0, 22.0, -96.5, 42.8);
  let north_ext_union = await jh.safeUnion([jag_mainland_and_carib, north_s4191_cap]);

  let t_ind = Date.now();
  data.indias_prov = {
    1600: await dissolveIndias(1600, "Provincia", north_ext_union),
    1705: await dissolveIndias(1705, "Provincia", north_ext_union),
    1750: await dissolveIndias(1750, "Provincia", north_ext_union),
    1790: await dissolveIndias(1790, "Provincia", north_ext_union)
  };
  data.indias_int = { 1790: await dissolveIndias(1790, "Intendencia", north_ext_union) };
  data.indias_front = {
    1600: await dissolveIndias(1600, "Fronteras", north_ext_union),
    1705: await dissolveIndias(1705, "Fronteras", north_ext_union),
    1750: await dissolveIndias(1750, "Fronteras", north_ext_union),
    1790: await dissolveIndias(1790, "Fronteras", north_ext_union)
  };

  let dissolveIndiasPmFull = async (arg0_yr) => {
    let pm = await dissolveIndias(arg0_yr, "Provincia_menor", north_ext_union);
    let extra_nivs = ["Jurisdiccion", "Partido"];
    for (let i = 0; i < extra_nivs.length; i++) {
      let extra = await dissolveIndias(arg0_yr, extra_nivs[i], north_ext_union);
      let ekeys = Object.keys(extra);
      for (let x = 0; x < ekeys.length; x++) {
        let eid_x = ekeys[x];
        if (!pm[eid_x] && (eid_x.startsWith("JUNEYU") || eid_x.startsWith("JUGUCY") || eid_x.startsWith("JUGUCH"))) {
          pm[eid_x] = extra[eid_x];
        }
      }
    }
    return pm;
  };

  data.indias_pm = {
    1600: await dissolveIndias(1600, "Provincia_menor", north_ext_union),
    1705: await dissolveIndiasPmFull(1705),
    1750: await dissolveIndiasPmFull(1750)
  };
  data.indias_jur90 = await dissolveIndias(1790, "Jurisdiccion", north_ext_union);
  console.log(`[extract_jaguar] Dissolved Indias Prov/Int/PM/Jur in ${((Date.now() - t_ind) / 1000).toFixed(1)}s`);

  let dissolveIndiasPartidos = async (arg0_yr) => {
    let allowed_sa = ["PTNGPA", "PTNGVE", "PTNGDA", "JUNGPA", "JUNGVE", "JUNGDA", "PRNGPA", "PRNGVE", "PRNGDA"];
    let skip_part_exact_pfx = ["PR", "FR", "AU", "SU", "IN"];
    let skip_part_north_pfx = ["JUSDFL", "PTSDFL", "JUGDNM", "PTGDNM", "JUGDTX", "PTGDTX", "JUSDLU", "PTSDLU"];
    let skip_part_sa_pfx = ["JUQU", "JUVE", "JUNG", "JUCC", "PTQU", "PTVE", "PTNG", "PTCC", "PTCH", "PTLI", "PTBA"];
    let buckets = new Map();
    for (let i = 0; i < niveles.length; i++) {
      let r = niveles[i];
      if (r.nivel === "Partido" && r.start <= arg0_yr && arg0_yr <= r.end) {
        let eid = r.entidad;
        if (skip_part_exact_pfx.some((arg0_p) => eid.startsWith(arg0_p))) continue;
        if (skip_part_north_pfx.some((arg0_p) => eid.startsWith(arg0_p))) continue;
        if (skip_part_sa_pfx.some((arg0_p) => eid.startsWith(arg0_p)) && !allowed_sa.some((arg0_a) => eid.startsWith(arg0_a))) continue;
        let k = `${eid}\u0000${r.nombre}`;
        if (!buckets.has(k)) buckets.set(k, { eid: eid, nombre: r.nombre, gs: [] });
        buckets.get(k).gs.push(lcg_geoms_full[r.pid]);
      }
    }
    let out = [];
    let pan_mask = countries.Panama;
    let yr_s4191 = (data.s4191_masks.raw && data.s4191_masks.raw[arg0_yr]) || data.s4191_masks[arg0_yr] || null;
    for (let entry of buckets.values()) {
      let ug = await jh.safeUnion(entry.gs);
      if (!ug) continue;
      if (entry.eid.startsWith("PTNG") || entry.eid.startsWith("JUNG")) {
        ug = await jh.safeClip(ug, pan_mask);
      } else {
        let b = GeosFramework.bounds(ug);
        if (b && b[3] > 34.0 && yr_s4191) ug = await jh.safeClip(ug, yr_s4191);
      }
      if (ug && (await approxKm2(ug)) >= 15.0) {
        out.push({ eid: entry.eid, nombre: entry.nombre, geom: await jh.stripSmallInteriors(ug, 0.25) });
      }
    }
    return out;
  };

  let t_pt = Date.now();
  data.indias_partido = {
    1705: await dissolveIndiasPartidos(1705),
    1750: await dissolveIndiasPartidos(1750),
    1790: await dissolveIndiasPartidos(1790)
  };
  console.log(`[extract_jaguar] Dissolved Indias Partidos in ${((Date.now() - t_pt) / 1000).toFixed(1)}s`);

  // demografia_territorios.gpkg
  let demo_sdo = {};
  let demo_gpkg = path.join(jh.JAGUAR_RAW_DIR, "hgis_indias", "demografia_territorios.gpkg");
  if (fs.existsSync(demo_gpkg)) {
    let d_rows = lib.readSqliteRows(
      demo_gpkg,
      "SELECT it_Entidad_ID, it_Label, it_Nivel, it_START_, geom FROM demografia_territorios WHERE it_REG='SDO' AND it_Nivel IN ('Jurisdiccion','Partido')"
    );
    let demo_buckets = new Map();
    let demo_meta = new Map();
    for (let i = 0; i < d_rows.length; i++) {
      let row = d_rows[i];
      let eid = String(row.it_Entidad_ID || "").trim();
      if (!eid) continue;
      let g = await jh.parseGpkgWkb(row.geom);
      if (!g || (await approxKm2(g)) < 5.0) continue;
      let yr_d = parseInt(row.it_START_ || "1754", 10);
      let prev = demo_meta.get(eid);
      if (!prev || yr_d >= prev.year) {
        demo_meta.set(eid, { label: String(row.it_Label || "").trim(), nivel: String(row.it_Nivel || "").trim(), year: yr_d });
        demo_buckets.set(eid, [g]);
      }
    }
    let cub_or_pri = await jh.safeUnion([countries.Cuba, data.islands.PRI]);
    for (let [eid, gs] of demo_buckets.entries()) {
      let ug = await jh.safeClip(await jh.safeUnion(gs), cub_or_pri);
      if (ug && (await approxKm2(ug)) >= 10.0) {
        let meta_d = demo_meta.get(eid);
        demo_sdo[eid] = { geom: ug, label: meta_d.label, nivel: meta_d.nivel, year: meta_d.year };
      }
    }
  }
  data.demo_sdo = demo_sdo;

  // 5. DECM 16c Mexico & SE Frontier
  t_stage = Date.now();
  let mex_geom = countries.Mexico;
  let decm_dir = path.join(jh.JAGUAR_RAW_DIR, "decm_16c_mexico");
  let acuna_polys = new Map();
  let acuna_dir = path.join(decm_dir, "primarysources", "DECM_Gazetteer_primarysources", "New version Spring 2021");
  if (fs.existsSync(acuna_dir)) {
    let ac_files = fs.readdirSync(acuna_dir).filter((arg0_f) => /^Acuna_.*_polygons\.shp$/.test(arg0_f)).sort();
    for (let i = 0; i < ac_files.length; i++) {
      let rows = await jh.readShpRows(path.join(acuna_dir, ac_files[i]));
      for (let x = 0; x < rows.length; x++) {
        let rec = rows[x].properties || {};
        let pnm = String(rec.Placename || "").trim();
        if (!pnm) continue;
        let sg_ac = await lib.repairGeom(rows[x].geometry);
        if (!sg_ac || !(await GeosFramework.intersects(mex_geom, sg_ac))) continue;
        let g = (await GeosFramework.contains(mex_geom, sg_ac)) ? sg_ac : await jh.safeClip(sg_ac, mex_geom);
        if (g) {
          let g_area = await GeosFramework.area(g);
          if (g_area >= 0.01) {
            let prev_ap = acuna_polys.get(pnm);
            if (!prev_ap || g_area > prev_ap.area) {
              acuna_polys.set(pnm, { name: pnm, type: String(rec.Type || "").trim(), geom: g, area: g_area });
            }
          }
        }
      }
    }
  }
  data.acuna_polys = Array.from(acuna_polys.values()).map((arg0_v) => ({ name: arg0_v.name, type: arg0_v.type, geom: arg0_v.geom }));
  console.log(`[extract_jaguar]   DECM Acuna (${data.acuna_polys.length}) in ${((Date.now() - t_stage) / 1000).toFixed(1)}s`);

  let se_polys = {};
  let gsef_poly_p = path.join(decm_dir, "secondarysources", "DECM_Gazetteer_secondarysources", "Gerhard_SEFrontier_polygons.shp");
  if (fs.existsSync(gsef_poly_p)) {
    let rows = await jh.readShpRows(gsef_poly_p);
    for (let i = 0; i < rows.length; i++) {
      let rec = rows[i].properties || {};
      let pnm = String(rec.Placename || "").trim();
      if (!pnm || pnm === "New England") continue;
      let g = await clipToJag(rows[i].geometry);
      if (g && (await GeosFramework.area(g)) >= 0.05) se_polys[pnm] = g;
    }
  }
  data.gerhard_se_polys = se_polys;

  let decm_pts = {};
  let pt_sources = [
    [path.join("secondarysources", "DECM_Gazetteer_secondarysources", "Gerhard_NewSpain.shp"), "gerhard_ns"],
    [path.join("secondarysources", "DECM_Gazetteer_secondarysources", "Gerhard_SEFrontier.shp"), "gerhard_se"],
    [path.join("secondarysources", "DECM_Gazetteer_secondarysources", "MorenoToscano.shp"), "moreno"]
  ];
  for (let i = 0; i < pt_sources.length; i++) {
    let [rel_fn, src_tag] = pt_sources[i];
    let fp = path.join(decm_dir, rel_fn);
    if (!fs.existsSync(fp)) continue;
    let rows = await jh.readShpRows(fp);
    let pts = [];
    let seen_xy = new Set();
    for (let x = 0; x < rows.length; x++) {
      let rec = rows[x].properties || {};
      let pnm = String(rec.Placename || rec.ModernName || "").trim();
      let geom = rows[x].geometry;
      if (!pnm || !geom || !geom.coordinates) continue;
      let coords = geom.type === "MultiPoint" ? geom.coordinates[0] : geom.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      let key_xy = `${coords[0].toFixed(2)},${coords[1].toFixed(2)}`;
      if (seen_xy.has(key_xy)) continue;
      seen_xy.add(key_xy);
      pts.push({ name: pnm, x: coords[0], y: coords[1], src: src_tag });
    }
    decm_pts[src_tag] = pts;
  }
  data.decm_pts = decm_pts;

  // 6. Academic Mexico & All 11 Traced Vector Plates
  let acad_dir = path.join(jh.JAGUAR_RAW_DIR, "academic_mexico_panama");
  let bex_gj = lib.loadJson(path.join(acad_dir, "bexar_mexico_1824_regions.geojson"));
  data.bexar_1824 = [];
  for (let i = 0; i < (bex_gj.features || []).length; i++) {
    let f = bex_gj.features[i];
    let nm = String((f.properties && f.properties.ADM1_ES) || "").trim();
    let g = await jh.safeClip(f.geometry, countries.Mexico);
    if (g && (await approxKm2(g)) >= 25.0) {
      data.bexar_1824.push({ name: nm, norm: jh.normKey(nm), geom: g });
    }
  }

  let kctcs_gj = lib.loadJson(path.join(acad_dir, "kctcs_mexico_1836.geojson"));
  let kctcs_masks = {};
  for (let i = 0; i < (kctcs_gj.features || []).length; i++) {
    let f = kctcs_gj.features[i];
    let nm = String((f.properties && f.properties.Name) || "").trim();
    let g = await lib.repairGeom(f.geometry);
    if (g) kctcs_masks[nm] = g;
  }
  data.kctcs_1836 = kctcs_masks;

  let lurtz_st_gj = lib.loadJson(path.join(acad_dir, "lurtz_mexico_1900_states.geojson"));
  data.lurtz_states = [];
  for (let i = 0; i < (lurtz_st_gj.features || []).length; i++) {
    let f = lurtz_st_gj.features[i];
    let nm = String((f.properties && f.properties.St_1900) || "").trim();
    let g = await jh.safeClip(f.geometry, countries.Mexico);
    if (g && (await GeosFramework.area(g)) > 0.002) {
      data.lurtz_states.push({ name: nm, norm: jh.normKey(nm), geom: g });
    }
  }

  let lurtz_dt_gj = lib.loadJson(path.join(acad_dir, "lurtz_mexico_1900_districts.geojson"));
  data.lurtz_districts = [];
  for (let i = 0; i < (lurtz_dt_gj.features || []).length; i++) {
    let f = lurtz_dt_gj.features[i];
    let d_nm = String((f.properties && f.properties.Distrito_D) || "").trim();
    let e_nm = String((f.properties && f.properties.Estado_Sta) || "").trim();
    if (!d_nm) continue;
    let g_raw = await lib.repairGeom(f.geometry);
    if (!g_raw) continue;
    let g = (await GeosFramework.contains(mex_geom, g_raw)) ? g_raw : await jh.safeClip(g_raw, mex_geom);
    if (g && (await GeosFramework.area(g)) > 0.0001) {
      data.lurtz_districts.push({ district: d_nm, state: e_nm, geom: g });
    }
  }

  let snapLurtzBorder = async (arg0_items) => {
    let cov = await jh.safeUnion(arg0_items.map((arg0_it) => arg0_it.geom));
    let gap = cov ? await jh.safeDiff(countries.Mexico, cov) : null;
    if (!gap) return;
    let pcs = jh.splitPolygons(gap);
    let adds = new Map();
    for (let i = 0; i < pcs.length; i++) {
      let pc = pcs[i];
      if ((await GeosFramework.area(pc)) < 0.0003) continue;
      let best_i = 0;
      let best_d = Infinity;
      for (let x = 0; x < arg0_items.length; x++) {
        let d = await GeosFramework.distance(arg0_items[x].geom, pc);
        if (d < best_d) {
          best_d = d;
          best_i = x;
        }
      }
      if (best_d <= 0.5) {
        if (!adds.has(best_i)) adds.set(best_i, []);
        adds.get(best_i).push(pc);
      }
    }
    for (let [k, plist] of adds.entries()) {
      arg0_items[k].geom = await jh.safeUnion([arg0_items[k].geom].concat(plist));
    }
  };

  await snapLurtzBorder(data.lurtz_states);
  await snapLurtzBorder(data.lurtz_districts);

  let mainland_jag = await jh.safeUnion([
    countries.Mexico, countries.Guatemala, countries.Belize,
    countries["El Salvador"], countries.Honduras, countries.Nicaragua,
    countries["Costa Rica"], countries.Panama
  ]);

  let loadPlate = async (arg0_pid, arg1_clip) => {
    let gp = path.join(jh.JAGUAR_PLATES_DIR, arg0_pid, `traced_${arg0_pid}.geojson`);
    let gj = lib.loadJson(gp);
    let out = [];
    for (let i = 0; i < (gj.features || []).length; i++) {
      let ft = gj.features[i];
      let pr = ft.properties || {};
      let nm = String(pr.name || "").trim();
      if (!nm) continue;
      let g = await jh.safeClip(ft.geometry, arg1_clip);
      if (g && (await GeosFramework.area(g)) > 0.0002) {
        out.push({ id: Number(pr.id || out.length + 1), name: nm, geom: g });
      }
    }
    return out;
  };

  data.maya_600bce = await loadPlate("maya_world_600bce", mainland_jag);
  data.maya_100_200ce = await loadPlate("maya_world_100_200ce", mainland_jag);
  data.maya_300ce = await loadPlate("maya_world_300ce", mainland_jag);
  data.maya_535ce = await loadPlate("maya_world_535ce", mainland_jag);
  data.toltec_1000ce = await loadPlate("toltec_culture_1000ce", mainland_jag);
  data.maya_1221_1441ce = await loadPlate("maya_world_1221_1441ce", mainland_jag);
  data.yucatan_1500 = await loadPlate("yucatan_cacicazgos_1500_svg", countries.Mexico);
  data.mesoamerica_16c = await loadPlate("mesoamerica_16c_prehispanic_svg", mainland_jag);
  data.aztec_1519 = await loadPlate("aztec_empire_1519_svg", countries.Mexico);
  data.taino_1500 = await loadPlate("hispaniola_taino_1500_svg", await jh.safeUnion([countries.Haiti, countries["Dominican Republic"]]));
  let mx40_raw = await loadPlate("mexico_1836_1846_svg", countries.Mexico);
  data.mexico_1836 = [];
  for (let i = 0; i < mx40_raw.length; i++) {
    let r = mx40_raw[i];
    if (jh.normKey(r.name).indexOf("nuevo mexico") === -1 && (await approxKm2(r.geom)) >= 25.0) {
      data.mexico_1836.push(r);
    }
  }

  data.baja_unified = await jh.safeUnion(
    gb_adm1.MEX.filter((arg0_u) => arg0_u.norm === "baja california" || arg0_u.norm === "baja california sur").map((arg0_u) => arg0_u.geom)
  );
  console.log(`[extract_jaguar] Loaded DECM + Academic + All 11 Plates in ${((Date.now() - t_stage) / 1000).toFixed(1)}s`);

  //Return statement
  return data;
}

module.exports = {
  loadBaseGeometries: loadBaseGeometries,
  loadCentaurMasks: loadCentaurMasks,
  loadDefactoS4191Masks: loadDefactoS4191Masks
};

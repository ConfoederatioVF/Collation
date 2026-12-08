//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  caEnglishName,
  cleanCaName,
  collapseIntervals,
  decodeGpkgWkb,
  fastPrepGeom,
  parseCsvRows,
  qcEndonym,
  RAW_CC,
  RAW_SH,
  restoreQcDiacritics,
  TS_2026_END
} = require("./helpers.js");

//Initialise functions
{
  let bboxesOverlap = function (arg0_b1, arg1_b2) {
    if (!arg0_b1 || !arg1_b2) return true;
    //Return statement
    return !(arg0_b1[2] < arg1_b2[0] || arg0_b1[0] > arg1_b2[2] || arg0_b1[3] < arg1_b2[1] || arg0_b1[1] > arg1_b2[3]);
  };

  /**
   * Builds Canadian historical & modern Census Division entities (1851-2026, adm_level=2).
   * @alias centaur.canada_adm23.buildCanadaCdEntities
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildCanadaCdEntities = async function (arg0_meta, arg1_tables) {
    //Convert from parameters
    let meta = arg0_meta;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let cmap_gid = {};
    let cmap_yr = {};
    let conc_p = path.join(RAW_SH, "ca_geouid_concordance_cd.csv");
    let conc = fs.existsSync(conc_p) ? parseCsvRows(conc_p) : [];
    let gj71_cache = null;
    let gj_spans = [
      [1851, lib.ts(1851, 1, 1), lib.ts(1861, 1, 1)],
      [1861, lib.ts(1861, 1, 1), lib.ts(1871, 4, 2)],
      [1871, lib.ts(1871, 4, 2), lib.ts(1881, 4, 4)]
    ];
    let grouped = {};
    let nwt_region_names = meta.nwt_region_names || {};
    let placeholders = new Set(["NB995", "NS996", "PE997", "NL998", "NT999", "BC999", "MB999"]);
    let pr_map = {
      "10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC", "35": "ON",
      "46": "MB", "47": "SK", "48": "AB", "59": "BC", "60": "YT", "61": "NT", "62": "NU"
    };
    let qc_fixes = meta.quebec_cd_endonym_fixes || {};
    let srcs = meta.sources;
    let unicen_spans = [
      [1881, lib.ts(1881, 4, 4), lib.ts(1891, 4, 6)],
      [1891, lib.ts(1891, 4, 6), lib.ts(1901, 3, 31)],
      [1901, lib.ts(1901, 3, 31), lib.ts(1911, 6, 1)],
      [1911, lib.ts(1911, 6, 1), lib.ts(1921, 6, 1)],
      [1921, lib.ts(1921, 6, 1), lib.ts(1931, 6, 1)],
      [1931, lib.ts(1931, 6, 1), lib.ts(1941, 6, 2)],
      [1941, lib.ts(1941, 6, 2), lib.ts(1951, 6, 1)],
      [1951, lib.ts(1951, 6, 1), lib.ts(1981, 6, 3)],
      [1981, lib.ts(1981, 6, 3), lib.ts(1986, 6, 3)],
      [1986, lib.ts(1986, 6, 3), lib.ts(1991, 6, 4)],
      [1991, lib.ts(1991, 6, 4), lib.ts(1996, 5, 14)],
      [1996, lib.ts(1996, 5, 14), lib.ts(1999, 4, 1)],
      [1996, lib.ts(1999, 4, 1), lib.ts(2001, 5, 15)],
      [2001, lib.ts(2001, 5, 15), lib.ts(2006, 5, 16)],
      [2006, lib.ts(2006, 5, 16), lib.ts(2011, 5, 10)],
      [2011, lib.ts(2011, 5, 10), lib.ts(2016, 5, 10)],
      [2016, lib.ts(2016, 5, 10), lib.ts(2021, 5, 11)],
      [2021, lib.ts(2021, 5, 11), TS_2026_END]
    ];

    for (let i = 0; i < conc.length; i++) {
      let r = conc[i];
      if (r.geosid && r.geoname) {
        let g_s = String(r.geosid).trim();
        let n_s = cleanCaName(r.geoname, tables);
        if (cmap_gid[g_s] === undefined) cmap_gid[g_s] = n_s;
        if (r.time) cmap_yr[`${parseInt(r.time, 10)}|${g_s}`] = n_s;
      }
    }

    for (let i = 0; i < gj_spans.length; i++) {
      let [yr, ts0, ts1] = gj_spans[i];
      let gj_p = path.join(RAW_CC, `ca_cd_${yr}.geojson`);
      if (!fs.existsSync(gj_p)) continue;
      let gj = lib.loadJson(gj_p);
      if (yr === 1871) gj71_cache = gj;
      let feats = gj.features || [];
      for (let x = 0; x < feats.length; x++) {
        let feat = feats[x];
        let props = feat.properties || {};
        let gid = String(props.geosid || "").trim();
        if (!gid || placeholders.has(gid)) continue;
        let pr = gid.slice(0, 2);
        let nm = cleanCaName(props.geoname || gid, tables);
        if (gid === "QC084") nm = "Quebec City";
        else if (gid === "QC085") nm = "Montreal City";
        else if (gid === "ON058") nm = "Peterborough North";
        if (pr === "QC") nm = restoreQcDiacritics(nm);
        let g = await fastPrepGeom(feat.geometry);
        if (!g) continue;
        let nm_en = caEnglishName(nm, pr, yr);
        let endo = (pr === "QC") ? qcEndonym(nm, qc_fixes) : nm_en;
        let norm_k = nm_en.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let key = `HIST_${pr}_${norm_k}`;
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push({
          t_start: ts0, t_end: ts1, geom: g,
          name: `${nm_en} (${pr})`, endonym: endo,
          adm_level: 2, source: srcs.borealis_ccri,
          is_island: pr === "PE" || nm_en.toLowerCase().includes("madeleine") || nm_en.toLowerCase().includes("cape breton")
        });
      }
    }

    if (gj71_cache) {
      let feats71 = gj71_cache.features || [];
      for (let i = 0; i < feats71.length; i++) {
        let feat = feats71[i];
        let props = feat.properties || {};
        let gid = String(props.geosid || "").trim();
        let pr = gid.slice(0, 2);
        if (placeholders.has(gid) || !["NB", "NS", "PE"].includes(pr)) continue;
        let nm = cleanCaName(props.geoname || gid, tables);
        let g = await fastPrepGeom(feat.geometry);
        if (!g) continue;
        let norm_k = nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let key = `HIST_${pr}_${norm_k}`;
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push({
          t_start: lib.ts(1851, 1, 1),
          t_end: lib.ts(1871, 4, 2),
          geom: g, name: `${nm} (${pr})`, endonym: nm,
          adm_level: 2, source: srcs.borealis_ccri,
          is_island: pr === "PE" || nm.toLowerCase().includes("cape breton")
        });
      }
    }

    let ts_nu = lib.ts(1999, 4, 1);
    for (let i = 0; i < unicen_spans.length; i++) {
      let [yr, ts0, ts1] = unicen_spans[i];
      let gp = path.join(RAW_SH, `ca_cd_${yr}.gpkg`);
      if (!fs.existsSync(gp)) continue;
      let meta_rows = lib.readSqliteRows(gp, "SELECT table_name, column_name FROM gpkg_geometry_columns LIMIT 1");
      if (!meta_rows || meta_rows.length === 0) continue;
      let tname = meta_rows[0].table_name;
      let gcol = meta_rows[0].column_name;
      let rows = lib.readSqliteRows(gp, `SELECT geosid, geoname, ${gcol} FROM ${tname} WHERE in_canada=1 AND is_placeholder=0`);
      for (let x = 0; x < rows.length; x++) {
        let row = rows[x];
        let blob = row[gcol];
        if (!blob) continue;
        let raw_g = await decodeGpkgWkb(blob);
        let g = await fastPrepGeom(raw_g);
        if (!g) continue;
        let gid = String(row.geosid || "").trim();
        if (yr === 1996 && ts0 >= ts_nu && ["6104", "6105", "6108"].includes(gid)) gid = `62${gid.slice(2)}`;
        let nm = cleanCaName(row.geoname, tables);
        if (!nm || nm === gid || /^\d+$/.test(nm) || nm.length <= 4) {
          let nm_conc = cmap_yr[`${yr}|${gid}`] || cmap_gid[gid] || "";
          if (nm_conc) nm = cleanCaName(nm_conc, tables);
        }
        if (!nm) continue;
        let pr = gid.slice(0, 2);
        if (pr === "24") {
          nm = restoreQcDiacritics(nm);
          if (yr >= 1981) nm = qcEndonym(nm, qc_fixes);
        }
        let pr_sfx = pr_map[pr] || "CA";
        let nm_en = caEnglishName(nm, pr, yr);
        let endo = (pr === "24") ? qcEndonym(nm, qc_fixes) : nm_en;
        if (yr >= 2011 && nwt_region_names[gid]) {
          nm_en = nwt_region_names[gid].name;
          endo = nwt_region_names[gid].endonym;
        } else if (gid === "2466" && nm_en.toLowerCase().includes("unorgani")) {
          nm_en = "Territories of Abitibi, Ashuanipi and Mistassini";
          endo = "Territoires d'Abitibi, d'Ashuanipi et de Mistassini";
        } else if (gid === "6105" && nm_en.toLowerCase().includes("unorgani")) {
          nm_en = "Districts of Mackenzie, Keewatin and Franklin";
          endo = "Districts of Mackenzie, Keewatin and Franklin";
        }
        let norm_k = nm_en.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let cd_iv = {
          t_start: ts0, t_end: ts1, geom: g,
          name: `${nm_en} (${pr_sfx})`, endonym: endo,
          adm_level: 2, source: srcs.unicen_statcan,
          is_island: pr === "11" || gid === "2401" || nm_en.toLowerCase().includes("madeleine")
        };
        if (ts0 >= lib.ts(1949, 4, 1) || (ts0 >= lib.ts(1932, 1, 1) && pr !== "10")) {
          cd_iv.state_id_override = 7192;
        } else if (yr >= 1881 && yr <= 1921 && ts1 <= lib.ts(1931, 12, 1)
          && (["11", "12", "13", "24", "35", "46", "59"].includes(pr) || (yr >= 1911 && ["47", "48", "60"].includes(pr)))) {
          cd_iv.state_id_override = 6578;
        }
        let gk = `${gid}_${norm_k}`;
        if (!grouped[gk]) grouped[gk] = [];
        grouped[gk].push(cd_iv);
      }
    }

    let entities = [];
    let keys = Object.keys(grouped).sort();
    for (let i = 0; i < keys.length; i++) {
      let key = keys[i];
      let collapsed = await collapseIntervals(grouped[key]);
      entities.push({
        entity_uid: `CENTAUR_CA_ADM2_${key}`,
        adm_level: 2,
        is_island: collapsed.some(function (iv) { return Boolean(iv.is_island); }),
        allow_remote: false,
        intervals: collapsed
      });
    }
    //Return statement
    return entities;
  };

  /**
   * Builds attested pre-1851 Canadian ADM2 units (New France seigneurial parishes 1663-1791, LC/UC/Maritime counties 1759-1850).
   * @alias centaur.canada_adm23.buildPre1851CanadaAdm2
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   * @param {Function} arg2_poly_rel
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildPre1851CanadaAdm2 = async function (arg0_meta, arg1_tables, arg2_poly_rel) {
    //Convert from parameters
    let meta = arg0_meta;
    let polyRel = arg2_poly_rel;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let cd51 = {};
    let cd71 = {};
    let entities = [];
    let lc_map = tables.lc_map || {};
    let mar_specs = [
      ["NS", lib.ts(1759, 1, 1), {
        Hants: ["NS188"], Kings: ["NS189"], Annapolis: ["NS190"], Digby: ["NS191"],
        Yarmouth: ["NS192"], Shelburne: ["NS193"], Queens: ["NS194"], Lunenburg: ["NS195"],
        Halifax: ["NS196", "NS197"], Cumberland: ["NS198"], Colchester: ["NS199"],
        Pictou: ["NS200"], Antigonish: ["NS201"], Guysborough: ["NS202"], Inverness: ["NS203"],
        Victoria: ["NS204"], "Cape Breton": ["NS205"], Richmond: ["NS206"]
      }],
      ["NB", lib.ts(1784, 8, 16), {
        "Saint John": ["NB174"], Charlotte: ["NB175"], Kings: ["NB176"], Queens: ["NB177"],
        Sunbury: ["NB178"], York: ["NB179", "NB180", "NB181"],
        Northumberland: ["NB182", "NB183", "NB184", "NB185"], Westmorland: ["NB186", "NB187"]
      }],
      ["PE", lib.ts(1769, 6, 28), {
        Prince: ["PE001"], Queens: ["PE002"], Kings: ["PE003"]
      }]
    ];
    let qc_fixes = meta.quebec_cd_endonym_fixes || {};
    let srcs = meta.sources;
    let ts_1763 = lib.ts(1763, 2, 10);
    let ts_1791 = lib.ts(1791, 12, 26);
    let ts_1851 = lib.ts(1851, 1, 1);
    let uc_map = tables.uc_map || {};

    let p51 = path.join(RAW_CC, "ca_cd_1851.geojson");
    if (fs.existsSync(p51)) {
      let feats51 = lib.loadJson(p51).features || [];
      for (let i = 0; i < feats51.length; i++) {
        let gid = String((feats51[i].properties || {}).geosid || "").trim();
        let g = await lib.repairGeom(feats51[i].geometry);
        if (gid && g) cd51[gid] = g;
      }
    }

    let p71 = path.join(RAW_CC, "ca_cd_1871.geojson");
    if (fs.existsSync(p71)) {
      let feats71 = lib.loadJson(p71).features || [];
      for (let i = 0; i < feats71.length; i++) {
        let gid = String((feats71[i].properties || {}).geosid || "").trim();
        let g = await lib.repairGeom(feats71[i].geometry);
        if (gid && g) cd71[gid] = g;
      }
    }

    let lc_keys = Object.keys(lc_map).sort();
    for (let i = 0; i < lc_keys.length; i++) {
      let c_nm = lc_keys[i];
      let [gids, endo] = lc_map[c_nm];
      let parts = [];
      for (let x = 0; x < gids.length; x++) {
        if (cd51[gids[x]]) parts.push(cd51[gids[x]]);
      }
      if (parts.length === 0) continue;
      let gc_lc = await fastPrepGeom(await lib.uGeoms(parts));
      if (gc_lc) {
        let slug = c_nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        entities.push({
          entity_uid: `CENTAUR_CA_ADM2_PRE51_LC_${slug}`,
          adm_level: 2, is_island: false, allow_remote: false,
          intervals: [{
            t_start: ts_1791, t_end: ts_1851, geom: gc_lc,
            name: `${c_nm} (LC)`, endonym: endo,
            adm_level: 2, source: srcs.preconfed_ca_hgis, state_id_override: 4684
          }]
        });
      }
    }

    let uc_keys = Object.keys(uc_map).sort();
    for (let i = 0; i < uc_keys.length; i++) {
      let c_nm = uc_keys[i];
      let gids = uc_map[c_nm];
      let parts = [];
      for (let x = 0; x < gids.length; x++) {
        if (cd51[gids[x]]) parts.push(cd51[gids[x]]);
      }
      if (parts.length === 0) continue;
      let gc_uc = await fastPrepGeom(await lib.uGeoms(parts));
      if (gc_uc) {
        let slug = c_nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        entities.push({
          entity_uid: `CENTAUR_CA_ADM2_PRE51_UC_${slug}`,
          adm_level: 2, is_island: false, allow_remote: false,
          intervals: [{
            t_start: ts_1791, t_end: ts_1851, geom: gc_uc,
            name: `${c_nm} (UC)`, endonym: c_nm,
            adm_level: 2, source: srcs.preconfed_ca_hgis, state_id_override: 4684
          }]
        });
      }
    }

    for (let i = 0; i < mar_specs.length; i++) {
      let [pr_m, ts_m0, m_dict] = mar_specs[i];
      let m_keys = Object.keys(m_dict).sort();
      for (let x = 0; x < m_keys.length; x++) {
        let c_nm = m_keys[x];
        let gids = m_dict[c_nm];
        let parts = [];
        for (let y = 0; y < gids.length; y++) {
          if (cd71[gids[y]]) parts.push(cd71[gids[y]]);
        }
        if (parts.length === 0) continue;
        let gm = await fastPrepGeom(await lib.uGeoms(parts));
        if (gm) {
          let slug = c_nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
          let mar_ivs = (ts_m0 < ts_1763 && ts_1763 < ts_1851)
            ? [
              { t_start: ts_m0, t_end: ts_1763, geom: gm, name: `${c_nm} (${pr_m})`, endonym: c_nm, adm_level: 2, source: srcs.preconfed_ca_hgis },
              { t_start: ts_1763, t_end: ts_1851, geom: gm, name: `${c_nm} (${pr_m})`, endonym: c_nm, adm_level: 2, source: srcs.preconfed_ca_hgis, state_id_override: 4684 }
            ]
            : [{ t_start: ts_m0, t_end: ts_1851, geom: gm, name: `${c_nm} (${pr_m})`, endonym: c_nm, adm_level: 2, source: srcs.preconfed_ca_hgis, state_id_override: 4684 }];
          entities.push({
            entity_uid: `CENTAUR_CA_ADM2_PRE51_${pr_m}_${slug}`,
            adm_level: 2,
            is_island: pr_m === "PE" || ["Cape Breton", "Richmond", "Inverness", "Victoria"].includes(c_nm),
            allow_remote: false,
            intervals: mar_ivs
          });
        }
      }
    }

    let g_can = await fastPrepGeom(await polyRel(2861307), 0.005);
    let g_can_bb = g_can ? lib.GeosFramework.bounds(g_can) : null;
    let csd51_p = path.join(RAW_SH, "ca_csd", "ca_csd_1851.gpkg");
    if (fs.existsSync(csd51_p)) {
      let rows51 = lib.readSqliteRows(csd51_p, "SELECT geosid, geoname, geom FROM data WHERE no_data=0 AND is_placeholder=0 AND substr(geosid,1,2)='24'");
      let ts_nf0 = lib.ts(1663, 1, 1);
      let ts_nf_1683 = lib.ts(1683, 1, 1);
      let post1783_qc_cds = new Set(["2404", "2408", "2415", "2416", "2420", "2428", "2429", "2430"]);
      let post1783_qc_tokens = tables._post1783_qc_tokens || [];
      for (let i = 0; i < rows51.length; i++) {
        let row = rows51[i];
        let gid_s = String(row.geosid);
        if (post1783_qc_cds.has(gid_s.slice(0, 4))) continue;
        let nm_s = cleanCaName(row.geoname || row.geosid, tables);
        let nm_l = nm_s.toLowerCase();
        if (post1783_qc_tokens.some(function (w) { return nm_l.includes(w); })) continue;
        let g_raw = await decodeGpkgWkb(row.geom);
        if (!g_raw) continue;
        if (g_can) {
          let r_bb = lib.GeosFramework.bounds(g_raw);
          if (!bboxesOverlap(g_can_bb, r_bb)) continue;
          if (!(await lib.GeosFramework.intersects(g_can, g_raw))) continue;
        }
        let g_par = await fastPrepGeom(g_raw, 0.0004);
        if (!g_par) continue;
        nm_s = restoreQcDiacritics(nm_s);
        let endo = qcEndonym(nm_s, qc_fixes);
        let ts_start_nf = ((gid_s.startsWith("2420") && gid_s !== "2420018") || gid_s === "2427028") ? ts_nf_1683 : ts_nf0;
        entities.push({
          entity_uid: `CENTAUR_NF_PARISH_${row.geosid}`,
          adm_level: 2,
          is_island: nm_l.includes("orléans") || nm_l.includes("orleans") || nm_l.includes("jésus") || nm_l.includes("montréal"),
          allow_remote: false,
          intervals: [
            { t_start: ts_start_nf, t_end: ts_1763, geom: g_par, name: `${nm_s} (New France/QC)`, endonym: endo, adm_level: 2, source: srcs.preconfed_ca_hgis, state_id_override: 4427 },
            { t_start: ts_1763, t_end: ts_1791, geom: g_par, name: `${nm_s} (New France/QC)`, endonym: endo, adm_level: 2, source: srcs.preconfed_ca_hgis, state_id_override: 4684 }
          ]
        });
      }
    }

    //Return statement
    return entities;
  };

  /**
   * Builds Canadian Census Subdivision (ADM3) timelines from Borealis UNI-CEN (1851-2026) using concordance chaining.
   * @alias centaur.canada_adm23.buildCanadaCsdEntities
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildCanadaCsdEntities = async function (arg0_meta, arg1_tables) {
    //Convert from parameters
    let meta = arg0_meta;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let csd_dir = path.join(RAW_SH, "ca_csd");
    let conc_p = path.join(csd_dir, "ca_csd_concordance.csv");
    if (!fs.existsSync(conc_p)) return [];

    let cmap_yr = {};
    let conc = parseCsvRows(conc_p);
    let csd_spans = [
      [1851, lib.ts(1851, 1, 1), lib.ts(1861, 1, 1)],
      [1861, lib.ts(1861, 1, 1), lib.ts(1871, 4, 2)],
      [1871, lib.ts(1871, 4, 2), lib.ts(1881, 4, 4)],
      [1881, lib.ts(1881, 4, 4), lib.ts(1891, 4, 6)],
      [1891, lib.ts(1891, 4, 6), lib.ts(1901, 3, 31)],
      [1901, lib.ts(1901, 3, 31), lib.ts(1911, 6, 1)],
      [1911, lib.ts(1911, 6, 1), lib.ts(1921, 6, 1)],
      [1921, lib.ts(1921, 6, 1), lib.ts(1931, 6, 1)],
      [1931, lib.ts(1931, 6, 1), lib.ts(1941, 6, 2)],
      [1941, lib.ts(1941, 6, 2), lib.ts(1951, 6, 1)],
      [1951, lib.ts(1951, 6, 1), lib.ts(1981, 6, 3)],
      [1981, lib.ts(1981, 6, 3), lib.ts(1986, 6, 3)],
      [1986, lib.ts(1986, 6, 3), lib.ts(1991, 6, 4)],
      [1991, lib.ts(1991, 6, 4), lib.ts(1996, 5, 14)],
      [1996, lib.ts(1996, 5, 14), lib.ts(1999, 4, 1)],
      [1996, lib.ts(1999, 4, 1), lib.ts(2001, 5, 15)],
      [2001, lib.ts(2001, 5, 15), lib.ts(2006, 5, 16)],
      [2006, lib.ts(2006, 5, 16), lib.ts(2011, 5, 10)],
      [2011, lib.ts(2011, 5, 10), lib.ts(2016, 5, 10)],
      [2016, lib.ts(2016, 5, 10), lib.ts(2021, 5, 11)],
      [2021, lib.ts(2021, 5, 11), TS_2026_END]
    ];
    let grouped = {};
    let parent_ptr = {};
    let pr_map = {
      "10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC", "35": "ON",
      "46": "MB", "47": "SK", "48": "AB", "59": "BC", "60": "YT", "61": "NT", "62": "NU"
    };
    let qc_fixes = meta.quebec_cd_endonym_fixes || {};
    let root_cache = {};
    let srcs = meta.sources;
    let ts_1867 = lib.ts(1867, 7, 1);
    let ts_1873 = lib.ts(1873, 7, 1);
    let ts_1931 = lib.ts(1931, 12, 11);
    let ts_nu = lib.ts(1999, 4, 1);

    for (let i = 0; i < conc.length; i++) {
      let r = conc[i];
      if (!r.time || !r.geosid) continue;
      let yr_r = parseInt(r.time, 10);
      let gid_r = String(r.geosid).trim();
      if (r.geoname) cmap_yr[`${yr_r}|${gid_r}`] = cleanCaName(r.geoname, tables);
      if (r.geosid_prev && r.time_prev) {
        let gp_str = String(r.geosid_prev).replace(/\.0$/, "").trim();
        parent_ptr[`${yr_r}|${gid_r}`] = [parseInt(r.time_prev, 10), gp_str];
      }
    }

    let findRoot = function (arg0_yr, arg1_gid) {
      let key = `${arg0_yr}|${arg1_gid}`;
      if (root_cache[key] !== undefined) return root_cache[key];
      let cur_k = key;
      let seen = new Set();
      while (parent_ptr[cur_k] && !seen.has(cur_k)) {
        seen.add(cur_k);
        let [ny, ng] = parent_ptr[cur_k];
        cur_k = `${ny}|${ng}`;
      }
      let parts = cur_k.split("|");
      let res = `${parts[0]}_${parts[1]}`;
      root_cache[key] = res;
      //Return statement
      return res;
    };

    for (let i = 0; i < csd_spans.length; i++) {
      let [yr, ts0, ts1] = csd_spans[i];
      let gp = path.join(csd_dir, `ca_csd_${yr}.gpkg`);
      if (!fs.existsSync(gp)) continue;
      let info_rows = lib.readSqliteRows(gp, "PRAGMA table_info(data)");
      let gpkg_cols = new Set(info_rows.map(function (c) { return c.name; }));
      let sel_sql = gpkg_cols.has("srcid")
        ? "SELECT geosid, geoname, srcid, geom FROM data WHERE no_data=0 AND is_placeholder=0"
        : "SELECT geosid, geoname, '' AS srcid, geom FROM data WHERE no_data=0 AND is_placeholder=0";
      let rows = lib.readSqliteRows(gp, sel_sql);
      for (let x = 0; x < rows.length; x++) {
        let row = rows[x];
        if (!row.geom) continue;
        let g_raw = await decodeGpkgWkb(row.geom);
        let g = await fastPrepGeom(g_raw, 0.0008);
        if (!g) continue;
        let gid = String(row.geosid || "").trim();
        let gid_use = (yr === 1996 && ts0 >= ts_nu && ["6104", "6105", "6108"].includes(gid.slice(0, 4))) ? `62${gid.slice(2)}` : gid;
        let nm = cleanCaName(row.geoname, tables) || cmap_yr[`${yr}|${gid}`] || gid;
        if (!nm || nm === gid || /^\d+$/.test(nm)) nm = cmap_yr[`${yr}|${gid}`] || "";
        if (!nm || nm === gid || /^\d+$/.test(nm)) {
          let src_tok = String(row.srcid || "").trim();
          nm = `Subdivision ${src_tok || gid}`;
        }
        let pr = gid_use.slice(0, 2);
        if (pr === "24") nm = restoreQcDiacritics(nm);
        let pr_sfx = pr_map[pr] || "CA";
        let endo = (pr === "24") ? qcEndonym(nm, qc_fixes) : nm;
        let root_k = findRoot(yr, gid);
        if (!grouped[root_k]) grouped[root_k] = [];
        if (ts0 < ts_1931 && ts_1931 < ts1) {
          grouped[root_k].push({ t_start: ts0, t_end: ts_1931, geom: g, name: `${nm} (${pr_sfx})`, endonym: endo, adm_level: 3, source: srcs.unicen_statcan_csd, state_id_override: 6578, is_island: pr === "11" });
          grouped[root_k].push({ t_start: ts_1931, t_end: ts1, geom: g, name: `${nm} (${pr_sfx})`, endonym: endo, adm_level: 3, source: srcs.unicen_statcan_csd, state_id_override: 7192, is_island: pr === "11" });
          continue;
        }
        let csd_sid = null;
        if (ts1 <= ts_1867 || (pr === "11" && ts1 <= ts_1873)) csd_sid = 4684;
        else if (ts0 >= ts_1931) csd_sid = 7192;
        else if (ts0 >= ts_1867) csd_sid = 6578;
        let iv_csd = {
          t_start: ts0, t_end: ts1, geom: g,
          name: `${nm} (${pr_sfx})`, endonym: endo,
          adm_level: 3, source: srcs.unicen_statcan_csd,
          is_island: pr === "11"
        };
        if (csd_sid !== null) iv_csd.state_id_override = csd_sid;
        grouped[root_k].push(iv_csd);
      }
    }

    let entities = [];
    let keys = Object.keys(grouped).sort();
    for (let i = 0; i < keys.length; i++) {
      let root_k = keys[i];
      let collapsed = await collapseIntervals(grouped[root_k]);
      entities.push({
        entity_uid: `CENTAUR_CA_ADM3_${root_k}`,
        adm_level: 3,
        is_island: collapsed.some(function (iv) { return Boolean(iv.is_island); }),
        allow_remote: false,
        intervals: collapsed
      });
    }
    //Return statement
    return entities;
  };

  module.exports = {
    buildCanadaCdEntities: buildCanadaCdEntities,
    buildCanadaCsdEntities: buildCanadaCsdEntities,
    buildPre1851CanadaAdm2: buildPre1851CanadaAdm2
  };
}

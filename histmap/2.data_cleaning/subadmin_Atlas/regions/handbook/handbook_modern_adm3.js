//Import modules
let fs = require("node:fs");
let path = require("node:path");
let shapefile = require("shapefile");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let hu = require(path.join(__dirname, "handbook_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

//Initialise functions
{
  let pad4 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(4, "0");
  };

  let asArray = function (arg0_v) {
    if (arg0_v === undefined || arg0_v === null) return [];
    //Return statement
    return Array.isArray(arg0_v) ? arg0_v : [arg0_v];
  };

  let extractXmlText = function (arg0_node) {
    if (arg0_node === undefined || arg0_node === null) return "";
    if (typeof arg0_node === "string" || typeof arg0_node === "number") return String(arg0_node);
    if (Array.isArray(arg0_node)) return arg0_node.map(extractXmlText).join("");
    if (typeof arg0_node === "object") {
      if (arg0_node["#text"] !== undefined) return String(arg0_node["#text"]);
      let out = "";
      for (let [k, v] of Object.entries(arg0_node)) {
        if (!k.startsWith("@_")) out += extractXmlText(v);
      }
      //Return statement
      return out;
    }
    //Return statement
    return "";
  };

  /**
   * Extracts modern post-1950 ADM3 sub-districts (bakhsh, nahiyas, shiyakhas, imadats, communes).
   * @alias handbook_modern_adm3.extractModernAdm3
   */
  let extractModernAdm3 = async function (arg0_store, _arg1_hb_union, arg2_esh, arg3_meta, arg4_endo, arg5_gb1) {
    let store = arg0_store;
    let esh_geom = arg2_esh;
    let meta = arg3_meta;
    let endo_res = arg4_endo;
    let gb1 = arg5_gb1 || {};

    let src_gb3 = meta.sources.geoboundaries_adm3;
    let src_gadm = meta.sources.gadm_adm;
    let src_egy3 = meta.sources.egypt_1996_zenodo;

    // 1. Egypt Shiyakhas / Qaryas
    let p_egy3 = path.join(hu.HB_CC, "scraped_v2", "zen13789329_egypt.shp");
    let ts_egy3 = uf_time.dateToTs(1952, 7, 23);
    let sec_en_by_code = {};
    let dbf_sec = path.join(hu.HB_CC, "scraped_v2", "zen13789329_egy_sec.dbf");
    if (fs.existsSync(dbf_sec)) {
      let src_dbf = await shapefile.openDbf(dbf_sec, { encoding: "cp1256" });
      while (true) {
        let rec = await src_dbf.read();
        if (rec.done) break;
        let row_s = rec.value || {};
        let sc_code = String(row_s.SEC_CODE || "").trim().slice(0, 4);
        let sc_en = hu.cleanLatinDisplay(String(row_s.SEC_E_NAM || row_s.ENAME || ""));
        if (sc_code && sc_en) sec_en_by_code[sc_code] = sc_en;
      }
    }

    let egy3_names = {};
    let egy3_feats = await hu.loadEgyptUtmShp(p_egy3, null, 0.12);
    for (let i = 0; i < egy3_feats.length; i++) {
      let [pr, g] = egy3_feats[i];
      let disp = hu.cleanLatinDisplay(String(pr.NAME || "").trim());
      if (!disp || disp.toLowerCase().includes("zemam")) continue;
      let sc_code = String(pr.SEC_CODE || "").trim().slice(0, 4);
      let par_en = sec_en_by_code[sc_code] || "";
      let endo = String(pr.ARABIC_NAM || "").trim() || disp;
      let dk = disp.toLowerCase();
      if (!egy3_names[dk]) egy3_names[dk] = [];
      egy3_names[dk].push([disp, endo, par_en, g]);
    }
    let idx_e3 = 0;
    for (let k of Object.keys(egy3_names).sort()) {
      let grp = egy3_names[k];
      let multi = grp.length > 1;
      let seen_e3 = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, endo, par_en, g] = grp[i];
        let lbl = (multi && par_en) ? `${disp} (${par_en})` : disp;
        let lk = lbl.toLowerCase();
        seen_e3[lk] = (seen_e3[lk] || 0) + 1;
        if (seen_e3[lk] > 1) lbl = `${lbl} #${seen_e3[lk]}`;
        hu.addInterval(store, `HB_EGY_A3_${pad4(idx_e3)}`, {
          adm_level: 3, endonym: endo, geom: g, name: lbl, source: src_egy3, t_end: null, t_start: ts_egy3
        });
        idx_e3++;
      }
    }

    // 2. Iran Bakhsh
    let irn2_items = [];
    let irn2_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "IRN_ADM2.geojson"), null, 0.5);
    for (let i = 0; i < irn2_feats.length; i++) {
      let nm2 = hu.cleanLatinDisplay(irn2_feats[i][0].shapeName || "");
      if (nm2) irn2_items.push([nm2, irn2_feats[i][1]]);
    }
    let irn2_tree = (irn2_items.length > 0)
      ? GeosFramework.buildSpatialIndex(irn2_items.map(function (it) { return GeosFramework.bounds(it[1]); }))
      : null;
    let irn3_by_key = {};
    let irn3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "IRN_ADM3.geojson"), null, 0.12);
    for (let i = 0; i < irn3_feats.length; i++) {
      let [pr3, g3] = irn3_feats[i];
      let raw_fa = String(pr3.shapeName || "").trim();
      if (!raw_fa) continue;
      let lat = hu.translitPersianArabic(raw_fa, true);
      let par = "";
      if (irn2_tree) {
        let rp = await GeosFramework.representativePoint(g3);
        if (rp) {
          let hits_rp = irn2_tree.search(rp[0], rp[1], rp[0], rp[1]);
          for (let ci = 0; ci < hits_rp.length; ci++) {
            if (lib.pointInGeojson(rp[0], rp[1], irn2_items[hits_rp[ci]][1])) {
              par = irn2_items[hits_rp[ci]][0];
              break;
            }
          }
        }
        if (!par) {
          let bb3 = GeosFramework.bounds(g3);
          let best_a = 0.0;
          if (bb3) {
            let hits3 = irn2_tree.search(bb3[0], bb3[1], bb3[2], bb3[3]);
            for (let ci = 0; ci < hits3.length; ci++) {
              let [nm2, g2] = irn2_items[hits3[ci]];
              if (await GeosFramework.intersects(g3, g2)) {
                let inter = await GeosFramework.intersection(g3, g2);
                let ia = inter ? await GeosFramework.area(inter) : 0.0;
                if (ia > best_a) { best_a = ia; par = nm2; }
              }
            }
          }
        }
      }
      let disp = (par && ["markazi", "central", "district"].includes(lat.toLowerCase())) ? `${lat} (${par})` : lat;
      let dk = disp.toLowerCase();
      if (!irn3_by_key[dk]) irn3_by_key[dk] = [];
      irn3_by_key[dk].push([disp, raw_fa, par, g3]);
    }

    let idx_i3 = 0;
    let ts_irn3 = uf_time.dateToTs(1956, 1, 1);
    for (let k of Object.keys(irn3_by_key).sort()) {
      let grp = irn3_by_key[k];
      let multi = grp.length > 1;
      let seen_i3 = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, raw_fa, par, g3] = grp[i];
        let lbl = (multi && par && !disp.toLowerCase().includes(par.toLowerCase())) ? `${disp} (${par})` : disp;
        let lk = lbl.toLowerCase();
        seen_i3[lk] = (seen_i3[lk] || 0) + 1;
        if (seen_i3[lk] > 1) lbl = `${lbl} #${seen_i3[lk]}`;
        hu.addInterval(store, `HB_IRN_A3_${pad4(idx_i3)}`, {
          adm_level: 3, endonym: raw_fa, geom: g3, name: lbl, source: src_gb3, t_end: null, t_start: ts_irn3
        }, { is_island: hu.ISLAND_RE.test(lbl) });
        idx_i3++;
      }
    }

    // 3. Syria Nahiyas
    let syr3_seen = {};
    let ts_syr3 = uf_time.dateToTs(1950, 1, 1);
    let syr3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "SYR_ADM3.geojson"), null, 0.12);
    for (let idx_s3 = 0; idx_s3 < syr3_feats.length; idx_s3++) {
      let [pr3, g3] = syr3_feats[idx_s3];
      let disp = hu.cleanLatinDisplay(pr3.shapeName || "");
      if (!disp) continue;
      let dk = disp.toLowerCase();
      syr3_seen[dk] = (syr3_seen[dk] || 0) + 1;
      let lbl = (syr3_seen[dk] > 1) ? `${disp} #${syr3_seen[dk]}` : disp;
      hu.addInterval(store, `HB_SYR_A3_${pad4(idx_s3)}`, {
        adm_level: 3, endonym: endo_res.resolveModernAdm2("SYR", disp, g3),
        geom: g3, name: lbl, source: src_gb3, t_end: null, t_start: ts_syr3
      }, { is_island: hu.ISLAND_RE.test(lbl) });
    }

    // 4. Algeria Communes
    let dza1_items = Object.entries(gb1.DZA || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
    let dza1_tree = (dza1_items.length > 0)
      ? GeosFramework.buildSpatialIndex(dza1_items.map(function (it) { return GeosFramework.bounds(it[1]); }))
      : null;
    let dza3_groups = {};
    let dza3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "DZA_ADM3.geojson"), null, 0.12);
    for (let i = 0; i < dza3_feats.length; i++) {
      let [pr3, g3] = dza3_feats[i];
      let raw_d3 = String(pr3.shapeName || "").trim();
      if (raw_d3 && /^[? ]+$/.test(raw_d3)) {
        let rp3 = await GeosFramework.representativePoint(g3);
        if (rp3 && 1.50 <= rp3[0] && rp3[0] <= 1.80 && 35.50 <= rp3[1] && rp3[1] <= 35.75) raw_d3 = "Ammari";
      }
      let disp = hu.cleanLatinDisplay(raw_d3);
      if (!disp) continue;
      let par = "";
      if (dza1_tree) {
        let rp = await GeosFramework.representativePoint(g3);
        if (rp) {
          let hits = dza1_tree.search(rp[0], rp[1], rp[0], rp[1]);
          for (let ci = 0; ci < hits.length; ci++) {
            if (lib.pointInGeojson(rp[0], rp[1], dza1_items[hits[ci]][1])) {
              par = dza1_items[hits[ci]][0];
              break;
            }
          }
        }
      }
      let dk = disp.toLowerCase();
      if (!dza3_groups[dk]) dza3_groups[dk] = [];
      dza3_groups[dk].push([disp, par, g3]);
    }
    let ts_dza3 = uf_time.dateToTs(1962, 7, 5);
    let idx_d3 = 0;
    for (let k of Object.keys(dza3_groups).sort()) {
      let grp = dza3_groups[k];
      let multi = grp.length > 1;
      let seen_d3 = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, par, g3] = grp[i];
        let lbl = (multi && par && !disp.toLowerCase().includes(par.toLowerCase())) ? `${disp} (${par})` : disp;
        let lk = lbl.toLowerCase();
        seen_d3[lk] = (seen_d3[lk] || 0) + 1;
        if (seen_d3[lk] > 1) lbl = `${lbl} #${seen_d3[lk]}`;
        let endo = (disp === "Ammari") ? "عمارى" : endo_res.resolveModernAdm2("DZA", disp, g3);
        hu.addInterval(store, `HB_DZA_A3_${pad4(idx_d3)}`, {
          adm_level: 3, endonym: endo, geom: g3, name: lbl, source: src_gb3, t_end: null, t_start: ts_dza3
        });
        idx_d3++;
      }
    }

    // 5. Tunisia Imadats
    let tun_ar_to_en = {};
    let p_tun_x = path.join(hu.HB_CC, "scraped_hdx_zenodo", "hdx_cod-ps-tun_tun_adminboundaries_tabulardata.xlsx");
    if (fs.existsSync(p_tun_x)) {
      let zf = lib.openZip(p_tun_x);
      let sst = [];
      let sst_ent = zf.getEntry("xl/sharedStrings.xml");
      if (sst_ent) {
        let sst_xml = lib.parseXml(sst_ent.getData().toString("utf8"), { ignoreAttributes: false, trimValues: false });
        let sis = asArray((sst_xml.sst || {}).si);
        for (let i = 0; i < sis.length; i++) sst.push(extractXmlText(sis[i]));
      }
      let shs = zf.getEntries().map(function (e) { return e.entryName; })
        .filter(function (n) { return n.startsWith("xl/worksheets/sheet") && n.endsWith(".xml"); })
        .sort();
      if (shs.length > 0) {
        let sh_xml = lib.parseXml(zf.getEntry(shs[shs.length - 1]).getData().toString("utf8"), { ignoreAttributes: false, trimValues: false });
        let row_elems = asArray(((sh_xml.worksheet || {}).sheetData || {}).row);
        for (let i = 1; i < row_elems.length; i++) {
          let cells = asArray(row_elems[i].c);
          let vals = cells.map(function (c) {
            if (c.v === undefined || c.v === null) return "";
            return (c["@_t"] === "s") ? (sst[parseInt(c.v, 10)] || "") : String(c.v);
          });
          if (vals.length >= 4 && vals[1].trim() && vals[0].trim()) {
            tun_ar_to_en[vals[1].trim()] = [vals[0].trim(), vals[2].trim()];
          }
        }
      }
    }

    let tun3_groups = {};
    let tun3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "TUN_ADM3.geojson"), null, 0.12);
    for (let i = 0; i < tun3_feats.length; i++) {
      let [pr3, g3] = tun3_feats[i];
      let raw_ar = String(pr3.shapeName || "").trim();
      if (!raw_ar) continue;
      let hit = tun_ar_to_en[raw_ar];
      let disp = hit ? hu.cleanLatinDisplay(hit[0]) : hu.translitPersianArabic(raw_ar, false);
      let par = hit ? hu.cleanLatinDisplay(hit[1]) : "";
      if (!disp) disp = hu.translitPersianArabic(raw_ar, false);
      let dk = disp.toLowerCase();
      if (!tun3_groups[dk]) tun3_groups[dk] = [];
      tun3_groups[dk].push([disp, raw_ar, par, g3]);
    }
    let ts_tun3 = uf_time.dateToTs(1956, 3, 20);
    let idx_t3 = 0;
    for (let k of Object.keys(tun3_groups).sort()) {
      let grp = tun3_groups[k];
      let multi = grp.length > 1;
      let seen_t3 = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, raw_ar, par, g3] = grp[i];
        let lbl = (multi && par && !disp.toLowerCase().includes(par.toLowerCase())) ? `${disp} (${par})` : disp;
        let lk = lbl.toLowerCase();
        seen_t3[lk] = (seen_t3[lk] || 0) + 1;
        if (seen_t3[lk] > 1) lbl = `${lbl} #${seen_t3[lk]}`;
        hu.addInterval(store, `HB_TUN_A3_${pad4(idx_t3)}`, {
          adm_level: 3, endonym: raw_ar, geom: g3, name: lbl, source: src_gb3, t_end: null, t_start: ts_tun3
        }, { is_island: hu.ISLAND_RE.test(lbl) });
        idx_t3++;
      }
    }

    // 6. Lebanon Municipalities
    let lbn3_groups = {};
    let lbn3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "gadm41_LBN_3.geojson"), null, 0.08);
    for (let i = 0; i < lbn3_feats.length; i++) {
      let [pr3, g3] = lbn3_feats[i];
      let disp = hu.cleanLatinDisplay(pr3.NAME_3 || "");
      if (!disp || disp.toLowerCase() === "na") continue;
      let par = hu.cleanLatinDisplay(pr3.NAME_2 || "");
      let dk = disp.toLowerCase();
      if (!lbn3_groups[dk]) lbn3_groups[dk] = [];
      lbn3_groups[dk].push([disp, par, g3]);
    }
    let ts_lbn3 = uf_time.dateToTs(1950, 1, 1);
    let idx_l3 = 0;
    for (let k of Object.keys(lbn3_groups).sort()) {
      let grp = lbn3_groups[k];
      let multi = grp.length > 1;
      let seen_l3 = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, par, g3] = grp[i];
        let lbl = (multi && par && !disp.toLowerCase().includes(par.toLowerCase())) ? `${disp} (${par})` : disp;
        let lk = lbl.toLowerCase();
        seen_l3[lk] = (seen_l3[lk] || 0) + 1;
        if (seen_l3[lk] > 1) lbl = `${lbl} #${seen_l3[lk]}`;
        hu.addInterval(store, `HB_LBN_A3_${pad4(idx_l3)}`, {
          adm_level: 3, endonym: endo_res.resolveModernAdm2("LBN", disp, g3),
          geom: g3, name: lbl, source: src_gadm, t_end: null, t_start: ts_lbn3
        });
        idx_l3++;
      }
    }

    // 7. Morocco Communes
    let hcp_ar_map = {};
    let p_hcp = path.join(hu.HB_CC, "hcp_morocco_communes.csv");
    if (fs.existsSync(p_hcp)) {
      let csv_rows = hu.parseCsvRows(fs.readFileSync(p_hcp, "utf8"));
      for (let i = 0; i < csv_rows.length; i++) {
        let nf = hu.normKey(csv_rows[i].name_fr || "");
        let na = String(csv_rows[i].name_ar || "").trim();
        if (nf && na && hcp_ar_map[nf] === undefined) hcp_ar_map[nf] = na;
      }
    }
    let mar_clip = GeosFramework.makeBox(-20.0, 27.666667, 5.0, 40.0);
    let mar_drop_kws = ["dakhla", "oued ed dahab", "oued ed-dahab", "aousserd", "boujdour", "laayoune", "laâyoune", "tarfaya", "es semara", "smara"];
    let mar3_groups = {};
    let mar3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "gadm41_MAR_4.geojson"), null, 0.12);
    for (let i = 0; i < mar3_feats.length; i++) {
      let [pr3, g3] = mar3_feats[i];
      let disp = hu.cleanLatinDisplay(pr3.NAME_4 || "");
      if (!disp || disp.toLowerCase() === "na") continue;
      let par2 = hu.cleanLatinDisplay(pr3.NAME_2 || "");
      if (mar_drop_kws.some(function (dk) { return disp.toLowerCase().includes(dk) || par2.toLowerCase().includes(dk); })) continue;
      if (!(await GeosFramework.contains(mar_clip, g3))) {
        g3 = await lib.clipGeom(g3, mar_clip);
        if (!g3) continue;
      }
      if (esh_geom && (await GeosFramework.intersects(g3, esh_geom))) g3 = await hu.safeDiff(g3, esh_geom);
      if (!g3 || (await lib.approxKm2(g3)) < 0.12) continue;
      let dk = disp.toLowerCase();
      if (!mar3_groups[dk]) mar3_groups[dk] = [];
      mar3_groups[dk].push([disp, par2, g3]);
    }
    let ts_mar3 = uf_time.dateToTs(1956, 3, 2);
    let idx_m3 = 0;
    for (let k of Object.keys(mar3_groups).sort()) {
      let grp = mar3_groups[k];
      let multi = grp.length > 1;
      let seen_m3 = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, par2, g3] = grp[i];
        let lbl = (multi && par2 && !disp.toLowerCase().includes(par2.toLowerCase())) ? `${disp} (${par2})` : disp;
        let lk = lbl.toLowerCase();
        seen_m3[lk] = (seen_m3[lk] || 0) + 1;
        if (seen_m3[lk] > 1) lbl = `${lbl} #${seen_m3[lk]}`;
        let endo = hcp_ar_map[hu.normKey(disp)] || endo_res.resolveModernAdm2("MAR", disp, g3);
        hu.addInterval(store, `HB_MAR_A3_${pad4(idx_m3)}`, {
          adm_level: 3, endonym: endo, geom: g3, name: lbl, source: src_gadm, t_end: null, t_start: ts_mar3
        });
        idx_m3++;
      }
    }
  };

  let handbook_modern_adm3 = {
    extractModernAdm3: extractModernAdm3
  };

  if (typeof global !== "undefined") global.handbook_modern_adm3 = handbook_modern_adm3;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_modern_adm3;
}

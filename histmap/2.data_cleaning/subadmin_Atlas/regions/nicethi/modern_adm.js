//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let nc = require(path.resolve(__dirname, "./common.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let TABLES = nc.NICETHI_TABLES;

//Exported module
{
  let modern_adm = {
    /**
     * Extracts crisp modern ADM2 polygons across all NICETHI territories.
     * @alias modern_adm.extractModernAdm2
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_adm1
     * @returns {Promise<void>}
     */
    async extractModernAdm2 (arg0_store, arg1_meta, arg2_adm1) {
      //Convert from parameters
      let store = arg0_store;
      let meta = arg1_meta;
      let adm1 = arg2_adm1;

      //Declare local instance variables.
      let fixes = meta.adm2_name_fixes;
      let som_all_sids = ((meta.country_allow_state_ids || {}).SOM) || [];
      let som_non_sl_sids = som_all_sids.map(function (s) { return Math.trunc(s); }).filter(function (s) {
        return s !== 6167 && s !== 7423 && s !== 7644;
      });
      let somaliland_regs = new Set(["Awdal", "Woqooyi Galbeed", "Togdheer", "Sanaag", "Sool"]);
      let src = meta.sources;
      let water_re = /^(?:lake|lago|lac)\s+|^(?:water\s*body|waterbody|open water|unknown(?:_\d+)?)$|\b(?:lac sal[eé]|water\s*body|waterbody)\b/i;

      let pickBestParent = async function (geom, pair_list) {
        if (!pair_list || pair_list.length === 0) return null;
        let best_nm = pair_list[0][0];
        let best_area = -1.0;
        for (let i = 0; i < pair_list.length; i++) {
          let pnm = pair_list[i][0];
          let pg = pair_list[i][1];
          let area = 0.0;
          if (await GeosFramework.intersects(geom, pg)) {
            let inter = await lib.clipGeom(geom, pg);
            area = inter ? nc.geomAreaSync(inter) : 0.0;
          }
          if (area > best_area) {
            best_area = area;
            best_nm = pnm;
          }
        }
        return best_nm;
      };

      for (let [iso, y0] of Object.entries(TABLES.adm2_starts).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let by_nm = {};
        let src_k = "";
        if (iso === "NGA") {
          let gj = lib.loadJson(path.join(nc.NI_HDX, "hdx_codab_nga_adm2.geojson"));
          src_k = "hdx_codab";
          let raw_items = [];
          let cnt = {};
          for (let i = 0; i < (gj.features || []).length; i++) {
            let f = gj.features[i];
            let pr = f.properties || {};
            let nm = nc.cleanDisplay(pr.ADM2_EN, fixes);
            let par = nc.cleanDisplay(pr.ADM1_EN, meta.adm1_name_fixes);
            let g = await lib.repairGeom(f.geometry);
            if (nm && g) {
              raw_items.push([nm, par, g]);
              cnt[nm] = (cnt[nm] || 0) + 1;
            }
          }
          for (let i = 0; i < raw_items.length; i++) {
            let nm = raw_items[i][0];
            let par = raw_items[i][1];
            let g = raw_items[i][2];
            let disp = (cnt[nm] > 1 && par) ? `${nm} (${par})` : nm;
            if (!by_nm[disp]) by_nm[disp] = [];
            by_nm[disp].push(g);
          }
        } else {
          let p_gb = path.join(nc.NI_GB, `${iso}_ADM2.geojson`);
          if (!fs.existsSync(p_gb)) continue;
          src_k = "geoboundaries_adm2";
          let gj = lib.loadJson(p_gb);
          let raw_feats = [];
          let cnt = {};
          let nam_a1 = (iso === "NAM") ? Object.entries(adm1.NAM || {}) : [];
          let nam_dup_cnt = {};
          let moz_skip = new Set(["Ilha Licom", "Ilha Risunodo", "Lago Niassa"]);
          let tcd_lac_keep = new Set(["Lac Wey", "Lac Léré", "Lac Iro"]);
          for (let i = 0; i < (gj.features || []).length; i++) {
            let f = gj.features[i];
            let raw_nm = String((f.properties || {}).shapeName || "").trim();
            if (iso === "MOZ" && moz_skip.has(raw_nm)) continue;
            let nm = nc.cleanDisplay(raw_nm, fixes);
            if (iso === "BFA" && nm === "Bale") nm = "Balé";
            if (iso === "GNB" && nm.startsWith("Setor de ")) {
              nm = nm.slice(9).trim();
              if (fixes[nm]) nm = fixes[nm];
            }
            let is_tcd_lac = (iso === "TCD" && tcd_lac_keep.has(nm));
            if (!nm || (!is_tcd_lac && (water_re.test(nm) || water_re.test(raw_nm)))) continue;
            let g = await lib.repairGeom(f.geometry);
            if (!g || (await lib.approxKm2(g)) < 0.2) continue;
            if (iso === "NAM") {
              let rp = await GeosFramework.representativePoint(g);
              if (rp && ((nm === "Luderitz" && rp[1] > -24.0) || (nm === "Kalahari" && rp[1] > -20.0))) {
                let best_p = (nam_a1.length > 0) ? (await pickBestParent(g, nam_a1)) : "Northern Namibia";
                nam_dup_cnt[best_p] = (nam_dup_cnt[best_p] || 0) + 1;
                nm = `${best_p} Constituency ${nam_dup_cnt[best_p]}`;
              }
            }
            raw_feats.push([nm, g]);
            cnt[nm] = (cnt[nm] || 0) + 1;
          }
          if ((iso === "BDI" || iso === "CPV") && adm1[iso]) {
            let a1_list = Object.entries(adm1[iso]);
            for (let i = 0; i < raw_feats.length; i++) {
              let nm = raw_feats[i][0];
              let g = raw_feats[i][1];
              let disp = (cnt[nm] > 1 && a1_list.length > 0) ? `${nm} (${await pickBestParent(g, a1_list)})` : nm;
              if (!by_nm[disp]) by_nm[disp] = [];
              by_nm[disp].push(g);
            }
          } else {
            for (let i = 0; i < raw_feats.length; i++) {
              let nm = raw_feats[i][0];
              let g = raw_feats[i][1];
              if (!by_nm[nm]) by_nm[nm] = [];
              by_nm[nm].push(g);
            }
          }
        }

        let som_a1_list = (iso === "SOM" && adm1.SOM) ? Object.entries(adm1.SOM) : [];
        let sorted_units = Object.entries(by_nm).sort(function (a, b) { return a[0].localeCompare(b[0]); });
        for (let idx = 0; idx < sorted_units.length; idx++) {
          let disp = sorted_units[idx][0];
          let ug = await nc.uUnion(sorted_units[idx][1]);
          if (!ug || (await lib.approxKm2(ug)) < 0.2) continue;
          let is_isl = nc.ISLAND_ISOS.has(iso) || nc.ISLAND_UNIT_RE.test(disp);
          let is_rem = nc.REMOTE_ISOS.has(iso) || nc.REMOTE_UNIT_RE.test(disp);
          let uid = `NI_${iso}_A2_${String(idx).padStart(4, "0")}`;
          let allow_sids = null;
          if (iso === "SOM" && som_a1_list.length > 0) {
            let par_som = await pickBestParent(ug, som_a1_list);
            if (!somaliland_regs.has(par_som)) allow_sids = som_non_sl_sids;
          }
          if (iso === "SSD") {
            nc.addInterval(store, uid, {
              adm_level: 2,
              endonym: `${disp} County`,
              geom: ug,
              name: disp,
              source: src[src_k],
              t_end: null,
              t_start: nc.ts(2011, 7, 9)
            }, { allow_remote_polity: is_rem, is_island: is_isl });
          } else {
            nc.addInterval(store, uid, {
              adm_level: 2,
              endonym: nc.resolveAdm2Endonym(iso, disp, meta),
              geom: ug,
              name: disp,
              source: src[src_k],
              t_end: null,
              t_start: nc.ts(y0, 1, 1)
            }, { allow_remote_polity: is_rem, allow_sids: allow_sids, is_island: is_isl });
          }
        }
      }

      let reu2 = lib.loadJson(path.join(nc.NI_GADM, "gadm41_REU_2.geojson"));
      let reu_feats = reu2.features || [];
      for (let idx = 0; idx < reu_feats.length; idx++) {
        let f = reu_feats[idx];
        let nm = nc.cleanDisplay((f.properties || {}).NAME_2, fixes);
        let g = await lib.repairGeom(f.geometry);
        if (nm && g) {
          nc.addInterval(store, `NI_REU_A2_${String(idx).padStart(3, "0")}`, {
            adm_level: 2,
            endonym: nc.resolveAdm2Endonym("REU", nm, meta),
            geom: g,
            name: nm,
            source: src.gadm_adm,
            t_end: null,
            t_start: nc.ts(1960, 1, 1)
          }, { allow_remote_polity: true, is_island: true });
        }
      }
    },

    /**
     * Loads clean modern ADM1 polygons across all 49 continental/island NICETHI territories.
     * @alias modern_adm.loadModernAdm1Polys
     *
     * @param {Object} arg0_meta
     * @param {Object} arg1_countries
     * @returns {Promise<Object>}
     */
    async loadModernAdm1Polys (arg0_meta, arg1_countries) {
      //Convert from parameters
      let meta = arg0_meta;

      //Declare local instance variables.
      let adm1 = {};
      let fixes = meta.adm1_name_fixes;
      let gb_files = fs.readdirSync(nc.NI_GB).sort();

      for (let i = 0; i < gb_files.length; i++) {
        let fn = gb_files[i];
        if (!fn.endsWith("_ADM1.geojson")) continue;
        let iso = fn.slice(0, 3);
        if (nc.EXCLUDED_ISOS.has(iso) || iso === "NER" || iso === "MLI" || iso === "COD") continue;
        let gj = lib.loadJson(path.join(nc.NI_GB, fn));
        let by_nm = {};
        for (let x = 0; x < (gj.features || []).length; x++) {
          let f = gj.features[x];
          let pr = f.properties || {};
          if (iso === "NAM" && String(pr.shapeISO || "") === "AO-CNN") continue;
          let nm = nc.cleanDisplay(pr.shapeName, fixes);
          if (!nm) continue;
          let g = await lib.repairGeom(f.geometry);
          if (g && (await lib.approxKm2(g)) >= 0.2) {
            if (!by_nm[nm]) by_nm[nm] = [];
            by_nm[nm].push(g);
          }
        }
        adm1[iso] = {};
        for (let [nm, gs] of Object.entries(by_nm)) {
          let u = await nc.uUnion(gs);
          if (u) adm1[iso][nm] = u;
        }
      }

      let cod_hdx = lib.loadJson(path.join(nc.NI_HDX, "hdx_codab_cod_adm1.geojson"));
      adm1.COD = {};
      for (let i = 0; i < (cod_hdx.features || []).length; i++) {
        let f = cod_hdx.features[i];
        let nm = nc.cleanDisplay((f.properties || {}).adm1_name, fixes);
        let g = await lib.repairGeom(f.geometry);
        if (nm && g) adm1.COD[nm] = adm1.COD[nm] ? (await nc.uUnion([adm1.COD[nm], g])) : g;
      }

      let ner_gj = lib.loadJson(path.join(nc.NI_GB, "NER_ADM2.geojson"));
      let ner_groups = {};
      for (let i = 0; i < (ner_gj.features || []).length; i++) {
        let f = ner_gj.features[i];
        let nk = nc.normKey((f.properties || {}).shapeName);
        let reg_nm = TABLES.ner_dept_to_reg[nk];
        let g = await lib.repairGeom(f.geometry);
        if (reg_nm && g) {
          if (!ner_groups[reg_nm]) ner_groups[reg_nm] = [];
          ner_groups[reg_nm].push(g);
        }
      }
      adm1.NER = {};
      for (let [nm, gs] of Object.entries(ner_groups)) {
        let u = await nc.uUnion(gs);
        if (u) adm1.NER[nm] = u;
      }

      let mli_hdx = lib.loadJson(path.join(nc.NI_HDX, "hdx_codab_mli_adm1.geojson"));
      adm1.MLI = {};
      for (let i = 0; i < (mli_hdx.features || []).length; i++) {
        let f = mli_hdx.features[i];
        let nm = nc.cleanDisplay((f.properties || {}).ADM1_FR, fixes);
        if (nm === "Menaka") nm = "Ménaka";
        let g = await lib.repairGeom(f.geometry);
        if (nm && g) adm1.MLI[nm] = g;
      }

      let moz2_gj = lib.loadJson(path.join(nc.NI_GB, "MOZ_ADM2.geojson"));
      for (let i = 0; i < (moz2_gj.features || []).length; i++) {
        let f = moz2_gj.features[i];
        if (nc.normKey((f.properties || {}).shapeName) === "cidade de maputo") {
          let mc = await lib.repairGeom(f.geometry);
          if (mc && adm1.MOZ && adm1.MOZ.Maputo) {
            adm1.MOZ["Maputo City"] = mc;
            adm1.MOZ.Maputo_incl_city = adm1.MOZ.Maputo;
            adm1.MOZ.Maputo = (await nc.safeDiff(adm1.MOZ.Maputo, mc)) || adm1.MOZ.Maputo;
          }
          break;
        }
      }

      let gadm_specs = [
        ["ATF", "gadm41_ATF_1.geojson", "NAME_1"],
        ["MYT", "gadm41_MYT_1.geojson", "NAME_1"],
        ["REU", "gadm41_REU_1.geojson", "NAME_1"]
      ];
      for (let i = 0; i < gadm_specs.length; i++) {
        let iso = gadm_specs[i][0];
        let fn = gadm_specs[i][1];
        let key_col = gadm_specs[i][2];
        let gj = lib.loadJson(path.join(nc.NI_GADM, fn));
        adm1[iso] = {};
        for (let x = 0; x < (gj.features || []).length; x++) {
          let f = gj.features[x];
          let nm = nc.cleanDisplay((f.properties || {})[key_col], fixes);
          let g = await lib.repairGeom(f.geometry);
          if (nm && g) adm1[iso][nm] = adm1[iso][nm] ? (await nc.uUnion([adm1[iso][nm], g])) : g;
        }
      }

      let shn_gj = lib.loadJson(path.join(nc.NI_GADM, "gadm41_SHN_2.geojson"));
      adm1.SHN = {};
      for (let i = 0; i < (shn_gj.features || []).length; i++) {
        let f = shn_gj.features[i];
        let nm = nc.cleanDisplay((f.properties || {}).NAME_2, meta.adm2_name_fixes);
        if (nm === "Ascension" || nm === "Tristan da Cunha") continue;
        let g = await lib.repairGeom(f.geometry);
        if (nm && g) adm1.SHN[nm] = g;
      }

      let iot_gj = lib.loadJson(path.join(nc.NI_GADM, "gadm41_IOT_0.geojson"));
      if ((iot_gj.features || []).length > 0) {
        let g_chagos = await lib.repairGeom(iot_gj.features[0].geometry);
        if (g_chagos) adm1.IOT = { "Chagos Archipelago": g_chagos };
      }

      //Return statement
      return adm1;
    }
  };

  module.exports = modern_adm;
}

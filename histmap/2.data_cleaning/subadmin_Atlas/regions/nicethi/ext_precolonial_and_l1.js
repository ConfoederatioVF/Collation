//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let eh = require(path.join(__dirname, "ext_helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let TABLES = eh.NICETHI_TABLES;

//Initialise functions
{
  let makePoly = function (arg0_ring) {
    let ring = arg0_ring.slice();
    let first = ring[0];
    let last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    //Return statement
    return { coordinates: [ring], type: "Polygon" };
  };

  let nicethi_ext_part1 = {
    /**
     * Ingests all missing pre-colonial plate units, 5 new traced plates, and sovereign L1 gap polities.
     * @alias nicethi_ext_part1.A_add_missing_precolonial_and_new_plates
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_defacto
     * @param {Object} arg3_h
     *
     * @returns {Promise<number>}
     */
    async A_add_missing_precolonial_and_new_plates (arg0_store, arg1_meta, arg2_defacto, arg3_h) {
      //Convert from parameters
      let defacto = arg2_defacto;
      let h = arg3_h;
      let meta = arg1_meta;
      let store = arg0_store;

      //Declare local instance variables
      let added = 0;
      let existing_names = eh.existingPlateNames(store);
      let hist_endos = meta.historical_endonyms || {};
      let plate_cache = new Map();
      let sources = meta.sources;
      let ts = h.ts;

      let getPlate = async function (arg_pid) {
        if (!plate_cache.has(arg_pid)) {
          plate_cache.set(arg_pid, await h.load_plate_feats(arg_pid));
        }
        return plate_cache.get(arg_pid);
      };

      let emitPl = async function (arg_tag, arg_pid, arg_feat_nm, arg_disp_nm, arg_t0, arg_t1, arg_sids, arg_src_key, arg_clip_sov, arg_lvl, arg_allow_dup) {
        let allow_dup = Boolean(arg_allow_dup);
        let clip_sov = (arg_clip_sov !== undefined) ? arg_clip_sov : true;
        let lvl = (arg_lvl !== undefined) ? arg_lvl : 1;
        if (!allow_dup && existing_names.has(arg_disp_nm.toLowerCase().trim())) return 0;
        let feats = await getPlate(arg_pid);
        let g = feats[arg_feat_nm];
        if (!g) return 0;
        let endo = hist_endos[arg_disp_nm] || hist_endos[arg_feat_nm] || arg_disp_nm;
        let scite = sources[arg_src_key || arg_pid];
        let slug = arg_disp_nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 26);
        let uid = `NI_PLX_${arg_tag}_${slug}`;
        let c = await eh.emitUnitAcrossEpochs(
          store, uid, g, arg_disp_nm, endo, lvl, scite,
          ts(arg_t0[0], arg_t0[1], arg_t0[2]),
          ts(arg_t1[0], arg_t1[1], arg_t1[2]),
          arg_sids, defacto, h, clip_sov
        );
        added += c;
        return c;
      };

      //Function body
      let existing_missing = TABLES.existing_missing || [];
      for (let i = 0; i < existing_missing.length; i++) {
        let r = existing_missing[i];
        await emitPl(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8]);
      }

      let wa11_specs = [
        ["Takrur (Sunghana)", "Takrur (Lower Senegal)", [1000, 1, 1], [1240, 1, 1], [2075, 2511], true],
        ["Ghana Core (Awdaghust, Kumbi-Saleh and Awgham)", "Ghana Core (Kumbi-Saleh and Awgham)", [1000, 1, 1], [1240, 1, 1], [1680, 3202, 2742], true],
        ["Songhay of the Zas (Kawkaw)", "Gao of the Zas (Kawkaw)", [1000, 1, 1], [1285, 1, 1], [2120], true],
        ["Kanem (Njimi)", "Kanem Core (Njimi)", [1000, 1, 1], [1381, 1, 1], [2002], true],
        ["Almoravid Western Sahara (Azugi)", "Azugi and Tagant Marches (Almoravid)", [1054, 1, 1], [1148, 1, 1], [2511], true]
      ];
      for (let i = 0; i < wa11_specs.length; i++) {
        let r = wa11_specs[i];
        await emitPl("WA1100", "west_africa_1100", r[0], r[1], r[2], r[3], r[4], "west_africa_1100", r[5], 1, true);
      }

      let wa16_specs = TABLES.wa16_specs || [];
      for (let i = 0; i < wa16_specs.length; i++) {
        let r = wa16_specs[i];
        await emitPl("WA1600", "west_africa_1600", r[0], r[1], r[2], r[3], r[4], "west_africa_1600", r[5], 1, true);
      }

      let sa30_specs = TABLES.sa30_specs || [];
      for (let i = 0; i < sa30_specs.length; i++) {
        let r = sa30_specs[i];
        await emitPl("SA1830", "south_africa_1830", r[0], r[1], r[2], r[3], r[4], "south_africa_1830", r[5], 1, true);
      }

      let wa50_specs = TABLES.wa50_specs || [];
      for (let i = 0; i < wa50_specs.length; i++) {
        let r = wa50_specs[i];
        await emitPl("WA1850", "west_africa_1850", r[0], r[1], r[2], r[3], r[4], "west_africa_1850", r[5], 1, true);
      }

      let ab60_specs = TABLES.ab60_specs || [];
      for (let i = 0; i < ab60_specs.length; i++) {
        let r = ab60_specs[i];
        await emitPl("AB1860", "abyssinia_1860", r[0], r[1], r[2], r[3], r[4], "abyssinia_1860", r[5], 1, true);
      }

      let emitPolityGapRegions = async function (arg_tag, arg_sids, arg_y0, arg_y1, arg_regions, arg_src_key, arg_lvl) {
        let lvl = (arg_lvl !== undefined) ? arg_lvl : 1;
        let t0 = ts(arg_y0, 1, 1);
        let t1 = ts(arg_y1, 1, 1);
        let scite = sources[arg_src_key];
        for (let idx_r = 0; idx_r < arg_regions.length; idx_r++) {
          let [nm, endo, box_geom] = arg_regions[idx_r];
          let idx_s = String(idx_r).padStart(2, "0");
          let slug = nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 22);
          let uid = `NI_HISTX_${arg_tag}_${idx_s}_${slug}`;
          added += await eh.emitUnitAcrossEpochs(store, uid, box_geom, nm, endo, lvl, scite, t0, t1, arg_sids, defacto, h, true);
        }
      };

      await emitPolityGapRegions("DIA2742", [2742], 1137, 1241, [
        ["Diarra Core (Kingi and Nioro)", "Diarra (Kingi)", GeosFramework.makeBox(-12.5, 14.0, -7.5, 20.5)],
        ["Bakunu and Sahel Marches", "Bakunu (Sahel)", GeosFramework.makeBox(-7.5, 14.0, -4.0, 20.5)]
      ], "west_africa_1100");
      await emitPolityGapRegions("SOS2949", [2949], 1180, 1241, [
        ["Kaniaga and Beledugu (Sosso Core)", "Sosso (Kaniaga)", GeosFramework.makeBox(-10.5, 12.5, -5.5, 16.5)],
        ["Upper Niger Tributaries (Sosso)", "Manden (Sosso)", GeosFramework.makeBox(-12.0, 9.5, -5.5, 12.5)]
      ], "west_africa_1100");
      await emitPolityGapRegions("MDB2871", [2871], 1137, 1879, [
        ["Hamasien and Serae Highlands (Medri Bahri)", "ምድሪ ባሕሪ (ሓማሴን)", makePoly([[35.8, 15.2], [36.4, 15.9], [37.2, 16.8], [38.2, 17.6], [39.1, 17.7], [39.35, 16.4], [39.05, 15.4], [39.3, 14.3], [38.2, 14.25], [37.2, 14.55], [36.3, 14.45]])],
        ["Akele Guzai and Sahil Coast (Medri Bahri)", "ምድሪ ባሕሪ (ኣከለ ጉዛይ)", makePoly([[39.3, 14.3], [39.05, 15.4], [39.35, 16.4], [39.1, 17.7], [42.5, 18.0], [42.5, 13.5], [39.3, 13.5]])]
      ], "abyssinia_1300");
      await emitPolityGapRegions("WAR3272", [3272], 1298, 1885, [
        ["Las Khorey and Sanaag Coast (Warsangali)", "Saldanadda Warsangali", GeosFramework.makeBox(46.0, 9.5, 51.5, 12.2)]
      ], "abyssinia_1510");
      await emitPolityGapRegions("GEL5113", [5113], 1690, 1908, [
        ["Lower Shabelle and Afgooye (Geledi)", "Saldanadda Geledi (Afgooye)", makePoly([[42.8, 0.5], [43.4, 1.3], [43.8, 2.0], [44.3, 2.6], [44.9, 3.2], [45.7, 3.8], [46.8, 4.1], [46.8, 0.5]])],
        ["Bay, Bakool and Upper Shabelle (Geledi)", "Saldanadda Geledi (Baay)", makePoly([[41.0, 0.5], [42.8, 0.5], [43.4, 1.3], [43.8, 2.0], [44.3, 2.6], [44.9, 3.2], [45.7, 3.8], [46.8, 4.1], [46.8, 5.8], [41.0, 5.8]])]
      ], "abyssinia_1510");
      await emitPolityGapRegions("KAA4440", [4440], 1537, 1868, [
        ["Kansala Core (Gabu and Rio Geba)", "Kaabu (Kansala)", GeosFramework.makeBox(-16.5, 10.5, -13.5, 12.8)],
        ["Middle Casamance and Upper Gambia (Kaabu)", "Kaabu (Casamance)", GeosFramework.makeBox(-16.8, 12.8, -11.5, 14.2)]
      ], "west_africa_1600");
      await emitPolityGapRegions("FAZ4239", [4239], 1500, 1686, [
        ["Fazughli and Blue Nile Foothills", "مملكة فازوغلي", GeosFramework.makeBox(33.0, 9.0, 36.2, 13.0)]
      ], "abyssinia_1510");
      await emitPolityGapRegions("UUK4520", [4520], 1550, 1915, [
        ["Oukwanyama Core (Ondjiva and Ovambo)", "Oukwanyama", GeosFramework.makeBox(14.5, -18.5, 18.2, -16.0)]
      ], "central_africa_1700");
      await emitPolityGapRegions("MAH6652", [6652], 1885, 1899, [
        ["Upper Nile and Equatoria (Mahdist South)", "أعالي النيل والاستوائية", GeosFramework.makeBox(24.0, 3.5, 36.0, 12.0)]
      ], "abyssinia_1880");

      //Return statement
      return added;
    },

    /**
     * Loads clean modern ADM2 features grouped by ISO code (filtering waterbodies & relabelling northern NAM glitches).
     * @alias nicethi_ext_part1.loadAdm2ByIso
     *
     * @param {Object} arg0_meta
     * @param {Object} arg1_h
     * @param {Object|null} [arg2_adm1=null]
     *
     * @returns {Promise<Object>}
     */
    async loadAdm2ByIso (arg0_meta, arg1_h, arg2_adm1) {
      let fixes = arg0_meta.adm2_name_fixes || {};
      let gb_dir = arg1_h.NI_GB;
      let nam_a1 = Object.entries((arg2_adm1 || {}).NAM || {});
      let nam_dup_cnt = {};
      let out = {};

      let files = fs.readdirSync(gb_dir).filter(function (fn) { return fn.endsWith("_ADM2.geojson"); }).sort();
      for (let fi = 0; fi < files.length; fi++) {
        let fn = files[fi];
        let iso = fn.split("_")[0];
        let gj = lib.loadJson(path.join(gb_dir, fn));
        let feats = [];
        let raw_list = gj.features || [];
        for (let i = 0; i < raw_list.length; i++) {
          let f = raw_list[i];
          let raw_nm = String((f.properties || {}).shapeName || "");
          let nm = arg1_h.clean_display(raw_nm, fixes);
          let is_tcd_lac = (iso === "TCD" && (nm === "Lac Wey" || nm === "Lac Léré" || nm === "Lac Iro"));
          if (!nm || (!is_tcd_lac && (eh.WATERBODY_ADM_RE.test(nm) || eh.WATERBODY_ADM_RE.test(raw_nm)))) continue;
          let g = await arg1_h.repair_geom(f.geometry);
          if (!g) continue;
          g = await GeosFramework.simplify(g, 0.0015, true);
          if (!g) continue;
          if (iso === "NAM") {
            let rp = await GeosFramework.representativePoint(g);
            if (rp && ((nm === "Luderitz" && rp[1] > -24.0) || (nm === "Kalahari" && rp[1] > -20.0))) {
              let best_p = "Northern Namibia";
              if (nam_a1.length > 0) {
                let best_a = -1.0;
                for (let ni = 0; ni < nam_a1.length; ni++) {
                  let [pnm, pg] = nam_a1[ni];
                  let area_ov = 0.0;
                  if (await GeosFramework.intersects(g, pg)) {
                    let inter = await GeosFramework.intersection(g, pg);
                    area_ov = inter ? await GeosFramework.area(inter) : 0.0;
                  }
                  if (area_ov > best_a) { best_a = area_ov; best_p = pnm; }
                }
              }
              nam_dup_cnt[best_p] = (nam_dup_cnt[best_p] || 0) + 1;
              nm = `${best_p} Constituency ${nam_dup_cnt[best_p]}`;
            }
          }
          feats.push([nm, g]);
        }
        if (feats.length > 0) out[iso] = feats;
      }

      //Return statement
      return out;
    },

    /**
     * Dissolves ADM2 `(name, geom)` list into attested historical clusters cleanly.
     * @alias nicethi_ext_part1.dissolveAdm2Clusters
     *
     * @param {Array<Array>} arg0_iso_feats
     * @param {Array<Array>} arg1_clusters
     *
     * @returns {Promise<Array<Array>>}
     */
    async dissolveAdm2Clusters (arg0_iso_feats, arg1_clusters) {
      let by_nm = new Map();
      for (let i = 0; i < arg0_iso_feats.length; i++) {
        let [nm, g] = arg0_iso_feats[i];
        if (by_nm.has(nm)) {
          let u = await lib.uGeoms([by_nm.get(nm), g]);
          if (u) by_nm.set(nm, u);
        } else {
          by_nm.set(nm, g);
        }
      }

      let res = [];
      let used = new Set();
      for (let ci = 0; ci < arg1_clusters.length; ci++) {
        let [disp_nm, endo, keys] = arg1_clusters[ci];
        let gs = [];
        for (let ki = 0; ki < keys.length; ki++) {
          let k = keys[ki];
          if (by_nm.has(k)) {
            gs.push(by_nm.get(k));
            used.add(k);
          } else {
            for (let [bnm, bg] of by_nm.entries()) {
              if (bnm.toLowerCase().includes(k.toLowerCase())) {
                gs.push(bg);
                used.add(bnm);
              }
            }
          }
        }
        if (gs.length > 0) {
          let u = gs.length > 1 ? await lib.uGeoms(gs) : gs[0];
          if (u) res.push([disp_nm, endo, u]);
        }
      }

      let leftover = [];
      for (let [nm, g] of by_nm.entries()) {
        if (!used.has(nm)) leftover.push(g);
      }
      if (leftover.length > 0 && res.length > 0) {
        for (let li = 0; li < leftover.length; li++) {
          let lg = leftover[li];
          let best_i = 0;
          let best_d = Infinity;
          for (let ri = 0; ri < res.length; ri++) {
            let d = await GeosFramework.distance(res[ri][2], lg);
            if (d < best_d) { best_d = d; best_i = ri; }
          }
          let merged = await lib.uGeoms([res[best_i][2], lg]);
          if (merged) res[best_i] = [res[best_i][0], res[best_i][1], merged];
        }
      }

      //Return statement
      return res;
    },

    /**
     * Fills all 1890-2011 colonial & early independence L1 gaps using OHM + attested colonial provinces.
     * @alias nicethi_ext_part1.B_fill_colonial_and_early_indep_l1
     *
     * @returns {Promise<Array>} `[added, adm2_by_iso]`
     */
    async B_fill_colonial_and_early_indep_l1 (arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_h) {
      let adm1 = arg2_adm1;
      let defacto = arg3_defacto;
      let h = arg4_h;
      let meta = arg1_meta;
      let store = arg0_store;

      let added = 0;
      let adm2_by_iso = await this.loadAdm2ByIso(meta, h, adm1);
      let hist_endos = meta.historical_endonyms || {};
      let sources = meta.sources;
      let col_src = sources.colonial_lineages || sources.colonial_1900;
      let ts = h.ts;
      console.log(`[nicethi_adm123_ext]   Step B.1: loaded ADM2 (${Object.keys(adm2_by_iso).length} ISOs)`);

      let adm1Union = async function (arg_iso, arg_names) {
        let mp = adm1[arg_iso] || {};
        let keys = Object.keys(mp);
        if (keys.length === 0) return null;
        let gs = [];
        if (!arg_names) {
          for (let i = 0; i < keys.length; i++) gs.push(mp[keys[i]]);
        } else {
          for (let i = 0; i < arg_names.length; i++) {
            if (mp[arg_names[i]]) gs.push(mp[arg_names[i]]);
          }
        }
        if (gs.length === 0) return null;
        let ug = await h.u_union(gs);
        if (!ug) return null;
        //Return statement
        return await GeosFramework.simplify(ug, 0.0015, true);
      };

      let ohm_path = path.join(path.dirname(h.NI_GB), "..", "ohm_africa_boundaries.geojson");
      let ohm_targets = TABLES.ohm_targets || [];
      if (fs.existsSync(ohm_path)) {
        let ohm_gj = lib.loadJson(ohm_path);
        let by_nm_ohm = new Map();
        let ohm_feats = ohm_gj.features || [];
        for (let i = 0; i < ohm_feats.length; i++) {
          let feat = ohm_feats[i];
          let pr = feat.properties || {};
          let lvl = String(pr.admin_level || "");
          if (lvl === "3" || lvl === "4" || lvl === "5") {
            let enm = String(pr.name_en || pr.name || "").trim();
            if (!by_nm_ohm.has(enm)) by_nm_ohm.set(enm, []);
            by_nm_ohm.get(enm).push(feat);
          }
        }
        for (let ti = 0; ti < ohm_targets.length; ti++) {
          let [t_nm, d0, d1, sids, endo] = ohm_targets[ti];
          let matched_feats = by_nm_ohm.get(t_nm) || [];
          for (let idx_o = 0; idx_o < matched_feats.length; idx_o++) {
            let feat = matched_feats[idx_o];
            let g = await h.repair_geom(feat.geometry);
            if (!g) continue;
            g = await GeosFramework.simplify(g, 0.0015, true);
            if (!g) continue;
            let pr = feat.properties || {};
            let s_dt = h.parse_date_ts(pr.start_date, d0[0]) || ts(d0[0], d0[1], d0[2]);
            let e_dt = h.parse_date_ts(pr.end_date, d1[0], true) || ts(d1[0], d1[1], d1[2]);
            let ea = Math.max(ts(d0[0], d0[1], d0[2]), s_dt);
            let eb = Math.min(ts(d1[0], d1[1], d1[2]), e_dt);
            if (eb <= ea) continue;
            let idx_s = String(idx_o).padStart(2, "0");
            let uid = `NI_OHMX_${t_nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 24)}_${idx_s}`;
            let ohm_src = sources.ohm || sources.ohm_africa || col_src;
            added += await eh.emitUnitAcrossEpochs(store, uid, g, t_nm, hist_endos[t_nm] || endo, 1, ohm_src, ea, eb, sids, defacto, h, true);
          }
        }
      }
      console.log(`[nicethi_adm123_ext]   Step B.2: OHM targets (+${added})`);

      let emitColMacro = async function (arg_tag, arg_t0, arg_t1, arg_sids, arg_items, arg_src, arg_min_step_days) {
        let min_step_days = (arg_min_step_days !== undefined) ? arg_min_step_days : 180;
        let src = arg_src || col_src;
        console.log(`    [col_macro] ${arg_tag} (${arg_items.length} units)`);
        let t0 = ts(arg_t0[0], arg_t0[1], arg_t0[2]);
        let t1 = ts(arg_t1[0], arg_t1[1], arg_t1[2]);
        for (let i = 0; i < arg_items.length; i++) {
          let [nm, endo, g] = arg_items[i];
          if (!g) continue;
          let idx_s = String(i).padStart(2, "0");
          let uid = `NI_COL_${arg_tag}_${idx_s}_${nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 22)}`;
          added += await eh.emitUnitAcrossEpochs(store, uid, g, nm, endo, 1, src, t0, t1, arg_sids, defacto, h, true, null, min_step_days);
        }
      };

      let hodh_box = GeosFramework.makeBox(-11.8, 15.35, -4.8, 22.8);
      let hodh_west = await GeosFramework.intersection(hodh_box, GeosFramework.makeBox(-11.8, 15.35, -8.5, 20.5));
      let mli_kayes = await adm1Union("MLI", ["Kayes", "Nioro", "Kita"]);
      let mli_mopti = await adm1Union("MLI", ["Mopti", "Bandiagara", "Douentza", "Tombouctou", "Taoudénit", "Gao", "Kidal", "Ménaka"]);
      await emitColMacro("MLI6792_H", [1902, 10, 1], [1944, 7, 5], [6792], [
        ["Kayes and Nioro Military Region", "Région de Kayes et Nioro (Soudan français)", await h.u_union([mli_kayes, hodh_west].filter(Boolean))],
        ["Bamako and Ségou Middle Niger", "Région de Bamako et Ségou", await adm1Union("MLI", ["Bamako", "Koulikoro", "Dioïla", "Nara", "Ségou", "San"])],
        ["Sikasso and Koutiala South", "Région de Sikasso et Koutiala", await adm1Union("MLI", ["Sikasso", "Koutiala", "Bougouni"])],
        ["Mopti, Timbuktu and Hodh Command", "Territoire militaire de Tombouctou et Hodh", await h.u_union([mli_mopti, hodh_box].filter(Boolean))]
      ]);
      await emitColMacro("MLI6792", [1944, 7, 5], [1960, 9, 22], [6792, 7418, 7421, 7440], [
        ["Kayes and Nioro Military Region", "Région de Kayes et Nioro (Soudan français)", mli_kayes],
        ["Bamako and Ségou Middle Niger", "Région de Bamako et Ségou", await adm1Union("MLI", ["Bamako", "Koulikoro", "Dioïla", "Nara", "Ségou", "San"])],
        ["Sikasso and Koutiala South", "Région de Sikasso et Koutiala", await adm1Union("MLI", ["Sikasso", "Koutiala", "Bougouni"])],
        ["Mopti, Timbuktu and Gao Sahelian Command", "Territoire militaire de Tombouctou et Gao", mli_mopti]
      ]);

      await emitColMacro("NER7147", [1922, 10, 13], [1964, 7, 17], [7147, 7430], [
        ["Western Niger (Niamey and Dosso Cercles)", "Cercles de Niamey et Dosso", await adm1Union("NER", ["Niamey", "Tillabéri", "Dosso"])],
        ["Central Niger (Tahoua, Maradi and Zinder)", "Cercles de Tahoua, Maradi et Zinder", await adm1Union("NER", ["Tahoua", "Maradi", "Zinder"])],
        ["Eastern and Saharan Niger (Agadez, Diffa and Bilma)", "Cercles d'Agadez et du Manga", await adm1Union("NER", ["Agadez", "Diffa"])]
      ]);

      let uv_specs = [
        ["UV19", [1919, 3, 1], [1932, 9, 5], [7075]],
        ["UV47", [1947, 9, 4], [1984, 8, 4], [7075, 7415, 7431, 7616]]
      ];
      for (let uvi = 0; uvi < uv_specs.length; uvi++) {
        let [tag_v, d0_v, d1_v, s_v] = uv_specs[uvi];
        await emitColMacro(tag_v, d0_v, d1_v, s_v, [
          ["Central Mossi (Ouagadougou and Tenkodogo)", "Cercles de Ouagadougou et Tenkodogo", await adm1Union("BFA", ["Centre", "Centre-Est", "Centre-Ouest", "Centre-Sud", "Plateau Central"])],
          ["Western Volta (Bobo-Dioulasso and Black Volta)", "Cercles de Bobo-Dioulasso et Gaoua", await adm1Union("BFA", ["Hauts-Bassins", "Boucle du Mouhoun", "Cascades", "Sud-Ouest"])],
          ["Northern and Eastern Volta (Yatenga, Dori and Fada)", "Cercles de Ouahigouya, Dori et Fada N'Gurma", await adm1Union("BFA", ["Nord", "Sahel", "Centre-Nord", "Est"])]
        ]);
      }

      await emitColMacro("TCD6876", [1906, 2, 11], [1960, 8, 11], [6876, 6908, 7237], [
        ["Borkou-Ennedi-Tibesti Military Region (Chad)", "Région du Borkou-Ennedi-Tibesti", await adm1Union("TCD", ["Borkou", "Ennedi-Est", "Ennedi-Ouest", "Tibesti"])],
        ["Kanem, Batha and Chari-Baguirmi", "Région du Chari-Baguirmi et Kanem", await adm1Union("TCD", ["Kanem", "Lac", "Bahr el Gazel", "Hadjer-Lamis", "Chari-Baguirmi", "N'Djamena", "Batha", "Guéra"])],
        ["Ouaddaï, Wadi Fira and Salamat", "Région du Ouaddaï et Salamat", await adm1Union("TCD", ["Ouaddaï", "Wadi Fira", "Sila", "Salamat"])],
        ["Logone, Mayo-Kebbi and Moyen-Chari", "Région du Logone et Moyen-Chari", await adm1Union("TCD", ["Logone Occidental", "Logone Oriental", "Tandjilé", "Mayo-Kebbi Est", "Mayo-Kebbi Ouest", "Moyen-Chari", "Mandoul"])]
      ]);
      await emitColMacro("CAF6780", [1910, 1, 15], [1960, 8, 13], [6780, 6908, 7241], [
        ["Western Ubangi (Lobaye, Sangha and Nana)", "Circonscription de l'Oubangui Occidental", await adm1Union("CAF", ["Bangui", "Ombella-M'Poko", "Lobaye", "Sangha-Mbaéré", "Mambéré-Kadéï", "Nana-Mambéré", "Ouham-Pendé"])],
        ["Central Ubangi (Ouham, Ouaka and Kémo)", "Circonscription du Centre-Oubangui", await adm1Union("CAF", ["Ouham", "Kémo", "Nana-Grébizi", "Ouaka", "Bamingui-Bangoran"])],
        ["Eastern Ubangi (Kotto, Mbomou and Vakaga)", "Circonscription du Haut-Oubangui", await adm1Union("CAF", ["Basse-Kotto", "Haute-Kotto", "Mbomou", "Haut-Mbomou", "Vakaga"])]
      ]);
      await emitColMacro("COG6289", [1910, 1, 15], [1967, 1, 1], [6289, 7244, 7436], [
        ["Kouilou, Niari and Bouenza", "Région du Kouilou et Niari", await adm1Union("COG", ["Pointe-Noire", "Kouilou", "Niari", "Lékoumou", "Bouenza"])],
        ["Pool and Plateaux", "Région du Pool et des Plateaux", await adm1Union("COG", ["Brazzaville", "Pool", "Plateaux"])],
        ["Cuvette, Sangha and Likouala", "Région de la Sangha et Alima-Likouala", await adm1Union("COG", ["Cuvette", "Cuvette-Ouest", "Sangha", "Likouala"])]
      ]);
      await emitColMacro("GAB6768", [1910, 1, 15], [1975, 1, 1], [6768, 7246, 7439], [
        ["Estuaire and Ogooué Maritime", "Région de l'Estuaire et Ogooué-Maritime", await adm1Union("GAB", ["Estuaire", "Moyen-Ogooué", "Ogooué-Maritime"])],
        ["Woleu-Ntem and Ogooué-Ivindo", "Région du Woleu-Ntem et Ivindo", await adm1Union("GAB", ["Woleu-Ntem", "Ogooué-Ivindo"])],
        ["Ngounié, Nyanga and Haut-Ogooué", "Région de la Ngounié et Haut-Ogooué", await adm1Union("GAB", ["Ngounié", "Nyanga", "Ogooué-Lolo", "Haut-Ogooué"])]
      ]);
      await emitColMacro("CMR6972", [1916, 3, 4], [1972, 6, 2], [6972, 6971, 7419, 7449], [
        ["Littoral and West Cameroon Regions", "Régions du Littoral et de l'Ouest", await adm1Union("CMR", ["Littoral", "West", "South-West", "North-West"])],
        ["Centre-South and East Cameroon", "Régions du Centre-Sud et de l'Est", await adm1Union("CMR", ["Centre", "South", "East"])],
        ["North Cameroon (Adamawa, Benue and Mandara)", "Région du Nord-Cameroun", await adm1Union("CMR", ["Adamaoua", "North", "Far North"])]
      ]);
      await emitColMacro("TZA7098", [1919, 6, 28], [1966, 1, 1], [7098, 7450, 7460, 7469, 7475], [
        ["Lake Province (Tanganyika)", "Lake Province", await adm1Union("TZA", ["Kagera", "Geita", "Mwanza", "Mara", "Simiyu", "Shinyanga"])],
        ["Western Province (Tanganyika)", "Western Province", await adm1Union("TZA", ["Kigoma", "Tabora", "Katavi"])],
        ["Northern Province (Tanganyika)", "Northern Province", await adm1Union("TZA", ["Arusha", "Manyara", "Kilimanjaro"])],
        ["Tanga Province (Tanganyika)", "Tanga Province", await adm1Union("TZA", ["Tanga"])],
        ["Eastern Province (Tanganyika)", "Eastern Province", await adm1Union("TZA", ["Dar es Salaam", "Pwani", "Morogoro"])],
        ["Central Province (Tanganyika)", "Central Province", await adm1Union("TZA", ["Dodoma", "Singida"])],
        ["Southern Highlands Province", "Southern Highlands Province", await adm1Union("TZA", ["Iringa", "Njombe", "Mbeya", "Songwe", "Rukwa"])],
        ["Southern Province (Tanganyika)", "Southern Province", await adm1Union("TZA", ["Lindi", "Mtwara", "Ruvuma"])]
      ]);
      await emitColMacro("NAM7085", [1915, 7, 9], [1992, 8, 31], [6967, 7085, 7499, 7500, 7513, 7529, 7572, 7581, 7582, 7603, 7604, 7633], [
        ["Northern Communal Reserves (Ovambo, Kavango, Caprivi)", "Ovamboland, Kavango en Oos-Caprivi", await adm1Union("NAM", ["Kunene", "Cunene", "Omusati", "Oshana", "Ohangwena", "Oshikoto", "Kavango", "Caprivi"])],
        ["Central Police Zone (Windhoek, Omaruru and Otjiwarongo)", "Sentrale Gebied (Suidwes-Afrika)", await adm1Union("NAM", ["Erongo", "Otjozondjupa", "Omaheke", "Khomas"])],
        ["Southern Police Zone (Namaqualand and Keetmanshoop)", "Suidelike Gebied (Suidwes-Afrika)", await adm1Union("NAM", ["Hardap", "Karas"])]
      ]);

      let ago_items = [
        ["Distrito do Bié e Moxico", "Distrito do Bié e Moxico", await adm1Union("AGO", ["Bié", "Moxico", "Huambo"])],
        ["Distrito da Huíla e Cuando Cubango", "Distrito da Huíla e Cuando Cubango", await adm1Union("AGO", ["Huíla", "Namibe", "Cunene", "Cuando Cubango"])],
        ["Distrito de Luanda e Cuanza", "Distrito de Luanda e Cuanza", await adm1Union("AGO", ["Luanda", "Bengo", "Cuanza Norte", "Cuanza Sul"])],
        ["Distrito de Benguela e Lobito", "Distrito de Benguela", await adm1Union("AGO", ["Benguela"])],
        ["Distrito do Congo e Lunda", "Distrito do Congo e Lunda", await adm1Union("AGO", ["Cabinda", "Zaire", "Uíge", "Malanje", "Lunda Norte", "Lunda Sul"])]
      ];
      await emitColMacro("AGO4591_COL", [1914, 1, 1], [1951, 10, 20], [4591], ago_items, col_src, 3650);
      await emitColMacro("AGO7373_COL", [1951, 10, 20], [1978, 1, 1], [7373, 7553], ago_items, col_src, 1825);
      await emitColMacro("MOZ4261_COL", [1891, 6, 11], [1975, 6, 25], [4261], [
        ["Território de Manica e Sofala", "Companhia de Moçambique (Manica e Sofala)", await adm1Union("MOZ", ["Manica", "Sofala"])],
        ["Distrito de Quelimane (Zambézia)", "Distrito da Zambézia", await adm1Union("MOZ", ["Zambézia"])],
        ["Território do Niassa e Cabo Delgado", "Companhia do Niassa", await adm1Union("MOZ", ["Niassa", "Cabo Delgado"])],
        ["Distrito de Tete (Moçambique)", "Distrito de Tete", await adm1Union("MOZ", ["Tete"])],
        ["Distrito de Moçambique (Nampula)", "Distrito de Moçambique", await adm1Union("MOZ", ["Nampula"])],
        ["Distrito de Inhambane e Sul do Save", "Sul do Save (Inhambane, Gaza e Lourenço Marques)", await adm1Union("MOZ", ["Inhambane", "Gaza", "Maputo"])]
      ], col_src, 3650);
      await emitColMacro("TGO6981_COL", [1914, 8, 26], [1966, 1, 1], [6981, 7420], [
        ["South Togoland (Maritime and Plateaux)", "Sud-Togo (Lomé et Atakpamé)", await adm1Union("TGO", ["Maritime Region", "Plateaux Region"])],
        ["North Togoland (Centrale, Kara and Savanes)", "Nord-Togo (Sokodé et Mango)", await adm1Union("TGO", ["Centrale Region", "Kara Region", "Savanes Region"])]
      ]);
      await emitColMacro("ZMB6873", [1911, 8, 17], [1964, 10, 24], [6873, 7382], [
        ["Barotseland Protectorate", "Barotseland Protectorate", await adm1Union("ZMB", ["Western"])],
        ["North-Western and Copperbelt Provinces", "Western Province (Northern Rhodesia)", await adm1Union("ZMB", ["North-Western", "Copperbelt"])],
        ["Central and Southern Provinces (Northern Rhodesia)", "Central and Southern Provinces", await adm1Union("ZMB", ["Central", "Lusaka", "Southern"])],
        ["Northern and Luapula Provinces (Tanganyika-Awemba)", "Northern and Luapula Provinces", await adm1Union("ZMB", ["Northern", "Luapula", "Muchinga"])],
        ["Eastern Province (Fort Jameson)", "Eastern Province", await adm1Union("ZMB", ["Eastern"])]
      ]);
      await emitColMacro("GNQ7498", [1968, 10, 12], [1990, 1, 1], [7498], [
        ["Bioko and Annobón (Macías Nguema Biyogo)", "Provincia de Bioko", await adm1Union("GNQ", ["Bioko Norte", "Bioko Sur", "Annobón"])],
        ["Litoral Río Muni (Bata)", "Provincia del Litoral (Río Muni)", await adm1Union("GNQ", ["Litoral Province", "Centro Sur Province"])],
        ["Interior Río Muni (Evinayong and Ebebiyín)", "Provincia de Kié-Ntem y Wele-Nzas", await adm1Union("GNQ", ["Kié-Ntem Province", "Wele-Nzas Province"])]
      ]);

      let eri_all = await adm1Union("ERI");
      let eth_tig = await adm1Union("ETH", ["Tigray"]);
      let som_all = await adm1Union("SOM");
      let eth_som = await adm1Union("ETH", ["Somali"]);
      await emitColMacro("AOI7211", [1936, 5, 9], [1941, 11, 27], [7211], [
        ["Governatorato dell'Eritrea", "Governatorato dell'Eritrea", await h.u_union([eri_all, eth_tig].filter(Boolean))],
        ["Governatorato dell'Amara", "Governatorato dell'Amara", await adm1Union("ETH", ["Amhara"])],
        ["Governatorato dello Scioa", "Governatorato dello Scioa", await adm1Union("ETH", ["Addis Ababa"])],
        ["Governatorato di Harar", "Governatorato di Harar", await adm1Union("ETH", ["Harari", "Dire Dawa", "Afar"])],
        ["Governatorato dei Galla e Sidama", "Governatorato dei Galla e Sidama", await adm1Union("ETH", ["Oromia", "Gambela", "Benishangul-Gumuz", "Sidama", "South Ethiopia", "South West Ethiopia", "Central Ethiopia", "Southern Nations, Nationalities, and Peoples' Region"])],
        ["Governatorato della Somalia", "Governatorato della Somalia", await h.u_union([som_all, eth_som].filter(Boolean))]
      ]);
      await emitColMacro("SOM6775", [1908, 4, 5], [1987, 1, 1], [6775, 6167, 6816, 7255, 7256, 7367, 7423, 7426, 7504], [
        ["British Somaliland / Northern Regions", "Gobolka Waqooyi (Somaliland)", await adm1Union("SOM", ["Awdal", "Woqooyi Galbeed", "Togdheer", "Sanaag", "Sool"])],
        ["Migiurtinia and Mudug (Puntland)", "Migiurtinia e Mudugh", await adm1Union("SOM", ["Bari", "Nugaal", "Mudug", "Galgaduud"])],
        ["Benadir, Hiiraan and Shebelle", "Benadir e Basso Scebeli", await adm1Union("SOM", ["Hiiraan", "Middle Shebelle", "Banadir", "Lower Shebelle"])],
        ["Upper and Lower Juba (Oltre Giuba)", "Alto e Basso Giuba", await adm1Union("SOM", ["Bakool", "Bay", "Gedo", "Middle Juba", "Lower Juba"])]
      ]);
      await emitColMacro("ERI6654", [1900, 1, 1], [1952, 9, 15], [6654, 7263], [
        ["Hamasien, Serae and Akele Guzai (Eritrean Highlands)", "ሓማሴን፡ ሰራየን ኣከለ ጉዛይን", await adm1Union("ERI", ["Maekel Region", "Debub Region"])],
        ["Gash-Barka and Senhit Western Lowlands", "ባርካ፡ ጋሽን ሰንሒትን", await adm1Union("ERI", ["Anseba Region", "Gash-Barka Region"])],
        ["Semhar and Denkel Red Sea Coast", "ሰምሃርን ደንከልን", await adm1Union("ERI", ["Northern Red Sea Region", "Southern Red Sea Region"])]
      ]);

      await emitColMacro("KEN7108", [1902, 1, 1], [1963, 12, 12], [6819, 7108], [
        ["Coast and Jubaland Maritime Belt (Kenya)", "Coast Province (Kenya)", await adm1Union("KEN", ["Mombasa", "Kwale", "Kilifi", "Tana River", "Lamu", "Taita Taveta"])],
        ["Central Highlands and Nairobi (Kenya)", "Central Province (Kenya)", await adm1Union("KEN", ["Nairobi", "Kiambu", "Murang'a", "Nyeri", "Kirinyaga", "Nyandarua", "Embu", "Meru", "Tharaka-Nithi"])],
        ["Rift Valley and Southern Provinces (Kenya)", "Rift Valley and Southern Provinces", await adm1Union("KEN", ["Turkana", "West Pokot", "Samburu", "Trans Nzoia", "Uasin Gishu", "Elgeyo-Marakwet", "Nandi", "Baringo", "Laikipia", "Nakuru", "Narok", "Kajiado", "Kericho", "Bomet", "Kitui", "Machakos", "Makueni"])],
        ["Nyanza Province (Kenya)", "Nyanza Province", await adm1Union("KEN", ["Siaya", "Kisumu", "Homa Bay", "Migori", "Kisii", "Nyamira", "Kakamega", "Vihiga", "Bungoma", "Busia"])],
        ["Northern Frontier District (Kenya)", "Northern Frontier Province", await adm1Union("KEN", ["Marsabit", "Isiolo", "Mandera", "Wajir", "Garissa"])]
      ]);
      await emitColMacro("UGA6813", [1900, 3, 10], [1962, 10, 9], [6813], [
        ["Buganda Province", "Buganda Kingdom Province", await adm1Union("UGA", ["Central Region", "Central"])],
        ["Eastern Province (Uganda Protectorate)", "Eastern Province", await adm1Union("UGA", ["Eastern Region", "Eastern"])],
        ["Northern Province (Uganda Protectorate)", "Northern Province", await adm1Union("UGA", ["Northern Region", "Northern"])],
        ["Western Province (Uganda Protectorate)", "Western Province", await adm1Union("UGA", ["Western Region", "Western"])]
      ]);
      await emitColMacro("SSD6866", [1899, 1, 19], [2011, 7, 9], [6866, 7160, 7396, 7501, 7761], [
        ["Bahr el Ghazal (Southern Sudan)", "بحر الغزال", await adm1Union("SSD", ["Northern Bahr el Ghazal", "Western Bahr el Ghazal", "Lakes", "Warrap"])],
        ["Equatoria (Southern Sudan)", "الاستوائية", await adm1Union("SSD", ["Central Equatoria", "Eastern Equatoria", "Western Equatoria"])],
        ["Upper Nile (Southern Sudan)", "أعالي النيل", await adm1Union("SSD", ["Jonglei", "Unity", "Upper Nile"])]
      ]);

      await emitColMacro("CIV6290_I", [1960, 8, 7], [1991, 1, 1], [7432, 7620], [
        ["Département du Nord (Korhogo)", "Département du Nord", await adm1Union("CIV", ["Savanes", "Denguélé", "Woroba", "Zanzan"])],
        ["Département du Centre (Bouaké)", "Département du Centre", await adm1Union("CIV", ["Vallée du Bandama", "Yamoussoukro", "Lacs"])],
        ["Département de l'Ouest (Daloa and Man)", "Département de l'Ouest", await adm1Union("CIV", ["Montagnes", "Sassandra-Marahoué", "Bas-Sassandra", "Gôh-Djiboua"])],
        ["Département du Sud (Abidjan)", "Département du Sud", await adm1Union("CIV", ["Abidjan", "Lagunes", "Comoé"])]
      ]);
      await emitColMacro("GIN7411", [1958, 10, 2], [1990, 1, 1], [7411, 7600], [
        ["Basse-Guinée (Guinée Maritime)", "Basse-Guinée", await adm1Union("GIN", ["Conakry", "Kindia", "Boké"])],
        ["Moyenne-Guinée (Fouta Djallon)", "Moyenne-Guinée", await adm1Union("GIN", ["Labé", "Mamou"])],
        ["Haute-Guinée (Kankan and Faranah)", "Haute-Guinée", await adm1Union("GIN", ["Faranah", "Kankan"])],
        ["Guinée Forestière", "Guinée Forestière", await adm1Union("GIN", ["Nzérékoré"])]
      ]);
      await emitColMacro("GNQ7177", [1900, 6, 27], [1990, 1, 1], [5494, 5495, 7177, 7498], [
        ["Fernando Pó / Bioko and Annobón", "Provincia de Fernando Poo / Bioko", await adm1Union("GNQ", ["Bioko Norte", "Bioko Sur", "Annobón"])],
        ["Litoral Río Muni (Bata)", "Distrito Litoral de Río Muni", await adm1Union("GNQ", ["Litoral Province", "Centro Sur Province"])],
        ["Interior Río Muni (Evinayong and Ebebiyín)", "Distrito Interior de Río Muni", await adm1Union("GNQ", ["Kié-Ntem Province", "Wele-Nzas Province"])]
      ]);
      await emitColMacro("BDI7487", [1962, 7, 1], [1982, 9, 24], [7487, 7099, 5027], [
        ["Bujumbura and Bubanza Provinces", "Intara ya Bujumbura na Bubanza", await adm1Union("BDI", ["Bujumbura Mairie", "Bujumbura Rural", "Bubanza", "Cibitoke"])],
        ["Ngozi, Muyinga and Muramvya", "Intara ya Ngozi na Muyinga", await adm1Union("BDI", ["Ngozi", "Kayanza", "Muyinga", "Kirundo", "Muramvya", "Mwaro", "Karuzi"])],
        ["Gitega, Ruyigi and Bururi", "Intara ya Gitega na Bururi", await adm1Union("BDI", ["Gitega", "Ruyigi", "Cankuzo", "Rutana", "Bururi", "Makamba", "Rumonge"])]
      ]);

      //Return statement
      return [added, adm2_by_iso];
    }
  };

  module.exports = nicethi_ext_part1;
}

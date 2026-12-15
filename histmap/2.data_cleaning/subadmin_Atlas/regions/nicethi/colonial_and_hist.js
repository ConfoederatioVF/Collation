//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let nc = require(path.resolve(__dirname, "./common.js"));

//Initialise constants
let DAY_MINUTES = lib.uf_time.DAY_MINUTES;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let TABLES = nc.NICETHI_TABLES;

//Exported module
{
  let colonial_and_hist = {
    /**
     * Constructs authentic 1900 colonial and imperial provinces/cercles clipped to `DefactoIndex`.
     * @alias colonial_and_hist.extract1900ColonialDivisions
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_adm1
     * @param {Object} arg3_defacto
     * @param {Object} arg4_ni_union
     * @returns {Promise<void>}
     */
    async extract1900ColonialDivisions (arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_ni_union) {
      //Convert from parameters
      let store = arg0_store;
      let meta = arg1_meta;
      let adm1 = arg2_adm1;
      let defacto = arg3_defacto;
      let ni_union = arg4_ni_union;

      //Declare local instance variables.
      let by_sid = {};
      let crk = meta.cross_region_keys;
      let pol_cache = {};
      let src_1900 = meta.sources.colonial_1900;
      let ts1900 = nc.ts(1900, 7, 1);

      for (let i = 0; i < defacto.intervals.length; i++) {
        let iv = defacto.intervals[i];
        if (iv.t_start <= ts1900 && ts1900 < iv.t_end) {
          let sid = Math.trunc(iv.state_id);
          if (!by_sid[sid]) by_sid[sid] = [];
          by_sid[sid].push(defacto.getGeom(iv.geom_idx));
        }
      }

      let ni_clip_fast = (await lib.repairGeom(await GeosFramework.simplify(ni_union, 0.002, true))) || ni_union;
      let clipToNiFast = async function (arg_g) {
        if (!arg_g) return null;
        if (await GeosFramework.covers(ni_clip_fast, arg_g)) return arg_g;
        if (!(await GeosFramework.intersects(ni_clip_fast, arg_g))) return null;
        let b = GeosFramework.bounds(arg_g);
        let bx = await GeosFramework.buffer(GeosFramework.makeBox(b[0], b[1], b[2], b[3]), 0.05);
        let loc_ni = await lib.clipGeom(ni_clip_fast, bx);
        //Return statement
        return await lib.clipGeom(arg_g, loc_ni);
      };

      let polGeom = async function (sid, use_ni_clip) {
        let clip_flag = (use_ni_clip !== undefined) ? Boolean(use_ni_clip) : true;
        let key = `${sid}:${clip_flag ? 1 : 0}`;
        if (!(key in pol_cache)) {
          let gs = by_sid[sid];
          let u = gs ? (await nc.uUnion(gs)) : null;
          pol_cache[key] = (u && clip_flag) ? (await clipToNiFast(u)) : u;
        }
        return pol_cache[key];
      };

      let admUnion = async function () {
        let gs = [];
        for (let r = 0; r < arguments.length; r++) {
          let ref = arguments[r];
          let iso = ref[0];
          let names = ref[1];
          let mp = adm1[iso] || {};
          if (names === null || names === undefined) {
            for (let v of Object.values(mp)) gs.push(v);
          } else {
            for (let i = 0; i < names.length; i++) {
              let nm = names[i];
              if (mp[nm]) {
                gs.push(mp[nm]);
              } else {
                let nk = nc.normKey(nm);
                for (let [k, v] of Object.entries(mp)) {
                  if (nc.normKey(k) === nk) {
                    gs.push(v);
                    break;
                  }
                }
              }
            }
          }
        }
        return nc.uUnion(gs);
      };

      let absorbUncoveredIntoParts = async function (arg0_gp, arg1_parts) {
        let clipped = [];
        for (let i = 0; i < arg1_parts.length; i++) {
          let nm = arg1_parts[i][0];
          let endo = arg1_parts[i][1];
          let raw_g = arg1_parts[i][2];
          let g = raw_g ? (await nc.safeClip(raw_g, arg0_gp)) : null;
          if (g && (await lib.approxKm2(g)) >= 1.0) clipped.push([nm, endo, g]);
        }
        if (clipped.length === 0) return [];
        if (clipped.length === 1) return [[clipped[0][0], clipped[0][1], arg0_gp]];
        let cov = await nc.uUnion(clipped.map(function (c) { return c[2]; }));
        let uncov = await nc.safeDiff(arg0_gp, cov);
        if (!uncov || (await lib.approxKm2(uncov)) < 0.5) {
          let res = [];
          for (let i = 0; i < clipped.length; i++) {
            if (clipped[i][2] && (await lib.approxKm2(clipped[i][2])) >= 5.0) res.push(clipped[i]);
          }
          return res;
        }

        let pts = [];
        let pt_owners = [];
        let pt_boxes = [];
        for (let idx_i = 0; idx_i < clipped.length; idx_i++) {
          let cg = clipped[idx_i][2];
          let raw_polys = (cg.type === "Polygon")
            ? [cg]
            : (cg.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
          let big_polys = raw_polys.filter(function (p) { return nc.geomAreaSync(p) >= 0.01; }).sort(function (a, b) {
            return nc.geomAreaSync(b) - nc.geomAreaSync(a);
          }).slice(0, 6);
          if (big_polys.length === 0 && raw_polys.length > 0) {
            let best_p = raw_polys.reduce(function (a, b) { return nc.geomAreaSync(b) > nc.geomAreaSync(a) ? b : a; });
            big_polys = [best_p];
          }
          for (let p_idx = 0; p_idx < big_polys.length; p_idx++) {
            let poly = big_polys[p_idx];
            let coords = (poly.coordinates && poly.coordinates[0]) ? poly.coordinates[0] : [];
            let step = Math.max(1, Math.floor(coords.length/16));
            for (let k = 0; k < coords.length; k += step) {
              let x = coords[k][0];
              let y = coords[k][1];
              pts.push([x, y]);
              pt_owners.push(idx_i);
              pt_boxes.push([x, y, x, y]);
            }
            let rp = await GeosFramework.representativePoint(poly);
            if (rp) {
              pts.push(rp);
              pt_owners.push(idx_i);
              pt_boxes.push([rp[0], rp[1], rp[0], rp[1]]);
            }
          }
        }

        let gp_b = GeosFramework.bounds(arg0_gp);
        let env_box = GeosFramework.makeBox(gp_b[0], gp_b[1], gp_b[2], gp_b[3]);
        let pt_tree = GeosFramework.buildSpatialIndex(pt_boxes);
        let v_cells = await nc.voronoiDiagram(pts, env_box);
        let cell_by_owner = {};
        for (let c_idx = 0; c_idx < v_cells.length; c_idx++) {
          let cell = v_cells[c_idx];
          if (!(await GeosFramework.intersects(uncov, cell))) continue;
          let cb = GeosFramework.bounds(cell);
          let cand_ids = pt_tree.search(cb[0], cb[1], cb[2], cb[3]);
          let best_i = null;
          for (let x = 0; x < cand_ids.length; x++) {
            let j = cand_ids[x];
            let pt_gj = { coordinates: pts[j], type: "Point" };
            if (await GeosFramework.contains(cell, pt_gj)) {
              best_i = pt_owners[j];
              break;
            }
          }
          if (best_i === null && pts.length > 0) {
            let cp = await GeosFramework.centroid(cell);
            let best_d = Infinity;
            for (let j = 0; j < pts.length; j++) {
              let dx = pts[j][0] - (cp ? cp[0] : cb[0]);
              let dy = pts[j][1] - (cp ? cp[1] : cb[1]);
              let d2 = dx*dx + dy*dy;
              if (d2 < best_d) {
                best_d = d2;
                best_i = pt_owners[j];
              }
            }
          }
          if (best_i === null) continue;
          let inter = await lib.clipGeom(cell, uncov);
          if (inter && (await lib.approxKm2(inter)) >= 0.05) {
            if (!cell_by_owner[best_i]) cell_by_owner[best_i] = [];
            cell_by_owner[best_i].push(inter);
          }
        }

        for (let [idx_str, add_gs] of Object.entries(cell_by_owner)) {
          let idx_i = Math.trunc(Number(idx_str));
          let merged = await nc.uUnion([clipped[idx_i][2]].concat(add_gs));
          if (merged) {
            let buf_pos = await GeosFramework.buffer(merged, 1e-4);
            let buf_neg = buf_pos ? (await GeosFramework.buffer(buf_pos, -1e-4)) : null;
            let rep_m = buf_neg ? (await lib.repairGeom(buf_neg)) : null;
            if (rep_m) merged = rep_m;
            clipped[idx_i][2] = (await nc.safeClip(merged, arg0_gp)) || merged;
          }
        }
        let out_parts = [];
        for (let i = 0; i < clipped.length; i++) {
          if (clipped[i][2] && (await lib.approxKm2(clipped[i][2])) >= 5.0) out_parts.push(clipped[i]);
        }
        return out_parts;
      };

      let emit1900 = async function (tag, sid, t0_t, t1_t, parts, opts) {
        let o = opts || {};
        let allow_sids = o.allow_sids || null;
        let clip_to_pol = (o.clip_to_pol !== undefined) ? Boolean(o.clip_to_pol) : true;
        let isl_default = Boolean(o.isl_default);
        let rem_default = Boolean(o.rem_default);
        let subtract_g = o.subtract_g || null;
        let use_ni_clip = (o.use_ni_clip !== undefined) ? Boolean(o.use_ni_clip) : true;

        let sids_list = allow_sids ? allow_sids.map(function (s) { return Math.trunc(s); }) : [Math.trunc(sid)];
        let gp = null;
        if (allow_sids) {
          let p_gs = [];
          for (let i = 0; i < sids_list.length; i++) {
            let pg = await polGeom(sids_list[i], use_ni_clip);
            if (pg) p_gs.push(pg);
          }
          gp = await nc.uUnion(p_gs);
        } else {
          gp = await polGeom(sid, use_ni_clip);
        }
        if (!gp || (await lib.approxKm2(gp)) < 10.0) return;
        if (subtract_g) {
          gp = await nc.safeDiff(gp, subtract_g);
          if (!gp || (await lib.approxKm2(gp)) < 10.0) return;
        }
        let t0 = nc.ts(t0_t[0], t0_t[1], t0_t[2]);
        let t1 = nc.ts(t1_t[0], t1_t[1], t1_t[2]);
        let final_parts = [];
        if (clip_to_pol) {
          final_parts = await absorbUncoveredIntoParts(gp, parts);
        } else {
          for (let i = 0; i < parts.length; i++) {
            if (parts[i][2]) final_parts.push([parts[i][0], parts[i][1], await nc.safeClip(parts[i][2], ni_union)]);
          }
        }
        for (let idx_p = 0; idx_p < final_parts.length; idx_p++) {
          let nm = final_parts[idx_p][0];
          let endo = final_parts[idx_p][1];
          let g = final_parts[idx_p][2];
          if (!g || (await lib.approxKm2(g)) < 5.0) continue;
          let is_isl = isl_default || nc.ISLAND_UNIT_RE.test(nm);
          let is_rem = rem_default || nc.REMOTE_UNIT_RE.test(nm);
          let uid = `NI_C1900_${tag}_${String(idx_p).padStart(2, "0")}_${nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 28)}`;
          nc.addInterval(store, uid, {
            adm_level: 1,
            endonym: endo,
            geom: g,
            name: nm,
            source: src_1900,
            t_end: t1,
            t_start: t0
          }, {
            allow_remote_polity: is_rem,
            allow_sids: sids_list,
            cross_region_key: crk[nm.toLowerCase()],
            is_island: is_isl
          });
        }
      };

      // 1. French Sudan / AOF
      await emit1900("AOF6792", 6792, [1890, 8, 18], [1902, 10, 1], [
        ["Kayes and Bafoulabé", "Cercle de Kayes et de Bafoulabé", await admUnion(["MLI", ["Kayes"]], ["SEN", ["Tambacounda", "Kédougou"]])],
        ["Bamako and Koulikoro", "Cercle de Bamako", await admUnion(["MLI", ["Bamako", "Koulikoro"]])],
        ["Ségou and Sikasso", "Cercles de Ségou et de Sikasso", await admUnion(["MLI", ["Ségou", "Sikasso"]])],
        ["First Military Territory (Timbuktu and Hodh)", "1er Territoire militaire (Tombouctou et Hodh)", await admUnion(["MLI", ["Mopti", "Tombouctou", "Gao", "Kidal", "Ménaka"]], ["MRT", ["Hodh ech Chargui", "Hodh el Gharbi"]])],
        ["Second Military Territory (Bobo-Dioulasso and Mossi)", "2e Territoire militaire (Haute-Volta)", await admUnion(["BFA", null])],
        ["Third Military Territory (Zinder and Say)", "3e Territoire militaire (Zinder)", await admUnion(["NER", null])]
      ], { use_ni_clip: true });

      // 2. Congo Free State & early Belgian Congo
      await emit1900("CFS6688", 6688, [1888, 8, 1], [1933, 1, 1], [
        ["Bas-Congo and Cataractes", "District du Bas-Congo et des Cataractes", await admUnion(["COD", ["Kongo-Central"]])],
        ["Stanley-Pool and Kwango", "District du Stanley-Pool et du Kwango", await admUnion(["COD", ["Kinshasa", "Kwango", "Kwilu"]])],
        ["Lac Léopold II", "District du Lac Léopold II", await admUnion(["COD", ["Maï-Ndombe"]])],
        ["Équateur and Bangala", "District de l'Équateur et des Bangala", await admUnion(["COD", ["Équateur", "Mongala", "Sud-Ubangi", "Nord-Ubangi", "Tshuapa"]])],
        ["Uele", "District de l'Uele", await admUnion(["COD", ["Bas-Uele", "Haut-Uele"]])],
        ["Stanley-Falls and Aruwimi", "District des Stanley-Falls et de l'Aruwimi", await admUnion(["COD", ["Tshopo", "Ituri", "Nord-Kivu", "Sud-Kivu", "Maniema"]])],
        ["Lualaba-Kasaï", "District du Lualaba-Kasaï", await admUnion(["COD", ["Kasaï", "Kasaï-Central", "Kasaï-Oriental", "Lomami", "Sankuru"]])],
        ["Katanga (CSK)", "Comité spécial du Katanga", await admUnion(["COD", ["Haut-Katanga", "Haut-Lomami", "Lualaba", "Tanganyika"]])]
      ], { allow_sids: [6688, 6918] });

      // 3. Ethiopian Empire
      let eth2_gj = lib.loadJson(path.join(nc.NI_GB, "ETH_ADM2.geojson"));
      let eth2_by_nm = {};
      for (let i = 0; i < (eth2_gj.features || []).length; i++) {
        let f = eth2_gj.features[i];
        let znm = nc.cleanDisplay((f.properties || {}).shapeName, meta.adm2_name_fixes);
        let g = await lib.repairGeom(f.geometry);
        if (znm && g) eth2_by_nm[znm] = eth2_by_nm[znm] ? (await nc.uUnion([eth2_by_nm[znm], g])) : g;
      }
      let eth_1900_parts = [];
      for (let i = 0; i < TABLES.eth_1900_defs.length; i++) {
        let d = TABLES.eth_1900_defs[i];
        eth_1900_parts.push([d[0], d[1], await nc.uUnion(d[2].filter(function (z) { return Boolean(eth2_by_nm[z]); }).map(function (z) { return eth2_by_nm[z]; }))]);
      }
      await emit1900("ETH3505", 3505, [1889, 3, 10], [1936, 5, 9], eth_1900_parts);

      // 4. German East Africa
      await emit1900("GEA6683", 6683, [1891, 1, 1], [1919, 6, 28], [
        ["Tanga and Usambara Districts", "Bezirk Tanga und Usambara", await admUnion(["TZA", ["Tanga", "Kilimanjaro", "Arusha", "Manyara"]])],
        ["Dar es Salaam and Lindi Coast", "Bezirk Daressalam und Lindi", await admUnion(["TZA", ["Dar es Salaam", "Pwani", "Morogoro", "Lindi", "Mtwara"]])],
        ["Tabora and Lake Victoria Districts", "Bezirk Tabora und Muansa", await admUnion(["TZA", ["Tabora", "Dodoma", "Singida", "Shinyanga", "Simiyu", "Mwanza", "Mara", "Geita", "Kagera"]])],
        ["Iringa and Langenburg Districts", "Bezirk Iringa und Langenburg", await admUnion(["TZA", ["Iringa", "Njombe", "Mbeya", "Rukwa", "Katavi", "Kigoma", "Ruvuma"]])]
      ]);

      // 5. German South West Africa
      await emit1900("GSWA6661", 6661, [1890, 1, 1], [1915, 7, 9], [
        ["Amboland and Caprivi", "Amboland und Caprivizipfel", await admUnion(["NAM", ["Kunene", "Omusati", "Oshana", "Ohangwena", "Oshikoto", "Kavango", "Caprivi"]])],
        ["Damaraland (Windhuk)", "Damaraland (Bezirk Windhuk)", await admUnion(["NAM", ["Erongo", "Otjozondjupa", "Khomas", "Omaheke"]])],
        ["Great Namaqualand", "Groß-Namaland", await admUnion(["NAM", ["Hardap", "Karas"]])]
      ]);

      // 6. Cape Colony core provinces
      let sa90_plate = await nc.loadPlateFeats("south_africa_1890");
      let cape_excl = await nc.uUnion([
        "Emigrant Tembuland", "Tembuland", "Transkei", "East Griqualand",
        "Pondoland", "Port St. Johns (Cape Colony)", "Walvis Bay (Cape Colony)"
      ].map(function (k) { return sa90_plate[k]; }).filter(Boolean));
      let cape_parts = [
        ["Western Province (Cape Colony)", "Westelike Provinsie (Kaapstad)", await admUnion(["ZAF", ["Western Cape"]])],
        ["Northern Cape and Griqualand West", "Griekwaland-Wes en Noordwes-Kaap", await admUnion(["ZAF", ["Northern Cape", "North West"]])],
        ["Eastern Province (Albany and Grahamstown)", "Oostelike Provinsie (Albanie)", await admUnion(["ZAF", ["Eastern Cape"]])]
      ];
      await emit1900("CAPE1800", 5582, [1795, 9, 15], [1879, 1, 1], cape_parts);
      await emit1900("CAPE5582", 5582, [1879, 1, 1], [1910, 5, 31], cape_parts, { subtract_g: cape_excl });

      // 7. French Congo, Ubangi-Shari, Chad
      await emit1900("AEF6289", 6289, [1891, 1, 1], [1903, 12, 29], [
        ["Moyen-Congo (Brazzaville)", "Territoire du Moyen-Congo", await admUnion(["COG", null], ["CMR", ["East", "South"]])],
        ["Haut-Oubangui (French Congo)", "Territoire du Haut-Oubangui", await admUnion(["CAF", null])]
      ]);
      await emit1900("UBG6780", 6780, [1894, 7, 13], [1960, 8, 13], [
        ["Western Ubangi-Shari (Sangha-Mambéré)", "Cercle de la Mambéré-Sangha", await admUnion(["CAF", ["Mambéré-Kadéï", "Nana-Mambéré", "Sangha-Mbaéré", "Lobaye"]])],
        ["Central Ubangi-Shari (Bangui and Ouham)", "Cercle du Bangui et de l'Ouham", await admUnion(["CAF", ["Bangui", "Ombella-M'Poko", "Ouham", "Ouham-Pendé", "Kémo", "Nana-Grébizi", "Ouaka"]])],
        ["Eastern Ubangi-Shari (Mbomou and Haut-Kotto)", "Cercle du Mbomou et du Haut-Kotto", await admUnion(["CAF", ["Basse-Kotto", "Mbomou", "Haut-Mbomou", "Haute-Kotto", "Bamingui-Bangoran", "Vakaga"]])]
      ]);
      await emit1900("TCD6876", 6876, [1900, 4, 22], [1906, 2, 11], [
        ["Chari-Baguirmi Protectorate", "Circonscription du Chari-Baguirmi", await admUnion(["TCD", ["Chari-Baguirmi", "Hadjer-Lamis", "N'Djamena Region", "Logone Occidental", "Logone Oriental", "Tandjilé", "Mayo-Kebbi Est", "Mayo-Kebbi Ouest", "Moyen-Chari", "Mandoul", "Salamat", "Guéra"]])],
        ["Kanem and Borkou Military Territory", "Circonscription du Kanem et du Borkou", await admUnion(["TCD", ["Kanem", "Lac", "Bahr el Gazel", "Borkou", "Tibesti", "Ennedi-Est", "Ennedi-Ouest", "Batha", "Ouaddaï", "Sila", "Wadi Fira"]])]
      ]);

      // 7b. French Congo 1903-1910 Decree divisions (Gabon, Moyen-Congo, Oubangui-Chari) from Gate-II-approved 1905 Africa vector plate
      // Clean handoff to GAB6768 / COG6289 / CAF6780 on 1910-01-15 (AEF federation decree)
      let af05_path = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "NICETHI", "_shared", "subadmin", "parsed", "africa_1905_gapfill", "africa_1905_gapfill.geojson");
      if (fs.existsSync(af05_path)) {
        let af05_feats = (lib.loadJson(af05_path).features || []);
        let src_af05 = meta.sources.africa_1905_preserves || src_1900;
        let ubang_u = await admUnion(["CAF", null]);
        let cmr_u = await admUnion(["CMR", null]);
        let gnq_u = await admUnion(["GNQ", null]);
        let af05_by_nm = {};
        for (let i = 0; i < af05_feats.length; i++) {
          let pr = af05_feats[i].properties || {};
          let nm_a = String(pr.name || "").trim();
          let ga = await lib.repairGeom(af05_feats[i].geometry);
          if (nm_a && ga) af05_by_nm[nm_a] = { endonym: String(pr.endonym || nm_a).trim(), geom: ga };
        }
        let g_gab = null;
        if (af05_by_nm["Colony of Gabon"]) {
          g_gab = await nc.safeClip(af05_by_nm["Colony of Gabon"].geom, ni_union);
          if (g_gab && gnq_u) g_gab = await nc.safeDiff(g_gab, gnq_u);
          if (g_gab && (await lib.approxKm2(g_gab)) >= 50.0) {
            nc.addInterval(store, "NI_AF1905_COLONY_OF_GABON", {
              adm_level: 1,
              endonym: af05_by_nm["Colony of Gabon"].endonym,
              geom: g_gab,
              name: "Colony of Gabon",
              source: src_af05,
              t_end: nc.ts(1910, 1, 15),
              t_start: nc.ts(1906, 1, 1)
            }, { allow_sids: [6289, 6768] });
          }
        }
        let g_mc = null;
        if (af05_by_nm["Colony of Moyen-Congo"]) {
          let mc_excl = await nc.uUnion([ubang_u, cmr_u, gnq_u, g_gab].filter(Boolean));
          g_mc = await nc.safeClip(af05_by_nm["Colony of Moyen-Congo"].geom, ni_union);
          if (g_mc && mc_excl) g_mc = await nc.safeDiff(g_mc, mc_excl);
          if (g_mc && (await lib.approxKm2(g_mc)) >= 50.0) {
            nc.addInterval(store, "NI_AF1905_COLONY_OF_MOYEN_CONGO", {
              adm_level: 1,
              endonym: af05_by_nm["Colony of Moyen-Congo"].endonym,
              geom: g_mc,
              name: "Colony of Moyen-Congo",
              source: src_af05,
              t_end: nc.ts(1910, 1, 15),
              t_start: nc.ts(1903, 12, 29)
            }, { allow_sids: [6289] });
          }
        }
        if (af05_by_nm["Colony of Oubangui-Chari"]) {
          let oc_excl = await nc.uUnion([cmr_u, gnq_u, g_gab, g_mc].filter(Boolean));
          let g_oc = await nc.safeClip(af05_by_nm["Colony of Oubangui-Chari"].geom, ni_union);
          if (g_oc && oc_excl) g_oc = await nc.safeDiff(g_oc, oc_excl);
          if (g_oc && (await lib.approxKm2(g_oc)) >= 50.0) {
            nc.addInterval(store, "NI_AF1905_COLONY_OF_OUBANGUI_CHARI", {
              adm_level: 1,
              endonym: af05_by_nm["Colony of Oubangui-Chari"].endonym,
              geom: g_oc,
              name: "Colony of Oubangui-Chari",
              source: src_af05,
              t_end: nc.ts(1910, 1, 15),
              t_start: nc.ts(1903, 12, 29)
            }, { allow_sids: [6289] });
          }
        }
      }

      // 8. Colony of Angola & interior kingdoms
      await emit1900("AGO4591", 4591, [1885, 2, 26], [1978, 1, 1], [
        ["Distrito de Luanda", "Distrito de Luanda", await admUnion(["AGO", ["Luanda", "Bengo", "Cuanza Norte", "Cuanza Sul"]])],
        ["Distrito da Lunda e Malanje", "Distrito da Lunda e Malanje", await admUnion(["AGO", ["Malanje", "Lunda Norte", "Lunda Sul", "Moxico"]])],
        ["Distrito de Benguela", "Distrito de Benguela", await admUnion(["AGO", ["Benguela", "Huambo", "Bié"]])],
        ["Distrito de Moçâmedes e Huíla", "Distrito de Moçâmedes e Huíla", await admUnion(["AGO", ["Namibe", "Huíla", "Cunene", "Cuando Cubango"]])]
      ], { allow_sids: [4591, 4746, 5136, 5315, 5732, 7373, 7553] });
      await emit1900("AGO_N4591", 4591, [1914, 1, 1], [1978, 1, 1], [
        ["Distrito do Congo e Cabinda", "Distrito do Congo e Cabinda", await admUnion(["AGO", ["Cabinda", "Zaire", "Uíge"]])]
      ], { allow_sids: [4591, 6682, 7373, 7553] });

      // 9. Ivory Coast & Sanwi
      await emit1900("CIV6290", 6290, [1893, 3, 10], [1960, 8, 7], [
        ["Cercles of Grand-Bassam and Lahou", "Cercles du Sud (Grand-Bassam et Lahou)", await admUnion(["CIV", ["Abidjan", "Lagunes", "Comoé", "Bas-Sassandra", "Gôh-Djiboua"]])],
        ["Cercles of Baoulé and Bandama", "Cercles du Centre (Baoulé et Bandama)", await admUnion(["CIV", ["Lacs", "Yamoussoukro", "Vallée du Bandama", "Sassandra-Marahoué"]])],
        ["Cercles of Kong, Odienné and Bobo", "Cercles du Nord et de l'Ouest (Kong et Odienné)", await admUnion(["CIV", ["Savanes", "Zanzan", "Denguélé", "Woroba", "Montagnes"]], ["BFA", ["Cascades", "Hauts-Bassins", "Sud-Ouest", "Boucle du Mouhoun", "Centre-Ouest"]], ["GIN", ["Kankan", "Nzérékoré"]], ["MLI", ["Sikasso"]])]
      ], { allow_sids: [6290, 6304] });

      // 10. French Madagascar + Mahafaly/Menabe
      await emit1900("MDG5472", 5472, [1896, 8, 6], [1946, 1, 1], [
        ["Province of Tananarive and Betsileo", "Province de Tananarive", await admUnion(["MDG", ["Analamanga", "Bongolava", "Itasy", "Vakinankaratra", "Amoron'i Mania", "Atsimo-Atsinanana", "Matsiatra Ambony", "Ihorombe", "Vatovavy-Fitovinany"]])],
        ["Province of Tamatave", "Province de Tamatave", await admUnion(["MDG", ["Alaotra-Mangoro", "Analanjirofo", "Atsinanana"]])],
        ["Province of Diégo-Suarez", "Province de Diégo-Suarez", await admUnion(["MDG", ["Diana", "Sava"]])],
        ["Province of Majunga", "Province de Majunga", await admUnion(["MDG", ["Betsiboka", "Boeny", "Melaky", "Sofia"]])],
        ["Menabe (Morondava)", "Menabe (Morondava)", await admUnion(["MDG", ["Menabe"]])],
        ["Mahafaly (Atsimo-Andrefana)", "Mahafaly (Toliara)", await admUnion(["MDG", ["Atsimo-Andrefana"]])],
        ["Androy and Anosy", "Faritany Androy sy Anosy", await admUnion(["MDG", ["Androy", "Anosy"]])]
      ], { allow_sids: [5472, 4507, 6507], isl_default: true, rem_default: true });

      // 11. Nigeria, Sokoto & Adamawa 1900
      await emit1900("SOK5817", 5817, [1885, 1, 1], [1903, 3, 13], [
        ["Western Sokoto and Kebbi Emirates", "إمارتا صكتو وكيبي", await admUnion(["NGA", ["Sokoto", "Zamfara", "Kebbi", "Niger"]], ["NER", ["Dosso", "Tahoua", "Maradi", "Zinder", "Diffa"]], ["BEN", ["Alibori"]])],
        ["Central Emirates (Katsina, Kano and Zaria)", "إمارات كنو وكتسينا وزازو", await admUnion(["NGA", ["Katsina", "Kano", "Jigawa", "Kaduna", "Plateau", "Nasarawa", "Abuja Federal Capital Territory", "Benue"]])],
        ["Eastern Emirates (Bauchi, Gombe and Northern Cameroon)", "إمارات باوتشي وغومبي وأدماوا", await admUnion(["NGA", ["Bauchi", "Gombe", "Yobe", "Borno", "Taraba", "Adamawa"]], ["CMR", ["Far North", "North", "Adamaoua"]], ["TCD", ["Mayo-Kebbi Ouest", "Mayo-Kebbi Est", "Lac"]])]
      ]);
      await emit1900("ADA5913", 5913, [1810, 1, 1], [1901, 10, 1], [
        ["Yola and Muri (Western Adamawa)", "Yola and Muri (Adamawa)", await admUnion(["NGA", ["Adamawa", "Taraba", "Gombe", "Bauchi", "Borno"]])],
        ["Garoua and Maroua (Northern Adamawa)", "Garoua and Maroua", await admUnion(["CMR", ["North", "Far North"]], ["TCD", ["Mayo-Kebbi Ouest", "Mayo-Kebbi Est"]])],
        ["Banyo and Western Adamawa", "Banyo and Western Adamawa", await admUnion(["CMR", ["West", "North-West", "Centre"]])],
        ["Ngaoundéré and Tibati (Central Adamawa)", "Ngaoundéré and Tibati", await admUnion(["CMR", ["Adamaoua", "East"]], ["CAF", ["Nana-Mambéré", "Mambéré-Kadéï"]])]
      ]);
      let gwa_n = await admUnion(["NGA", ["Kebbi", "Sokoto"]], ["NER", ["Dosso"]]);
      await emit1900("GWA6824", 6824, [1896, 1, 1], [1903, 4, 1], [
        ["Argungu and Northern Gwandu", "غواندو الشمالية (أرغونغو)", await nc.splitRegion(gwa_n, 2.0, 12.1, 7.0, 15.0)],
        ["Birnin Kebbi and Southern Gwandu", "غواندو الجنوبية (برنين كيبي)", await nc.splitRegion(gwa_n, 2.0, 9.0, 7.0, 12.1)],
        ["Kontagora and Borgu Marches", "كونتاغورا وبورغو", await admUnion(["NGA", ["Niger", "Kwara"]], ["BEN", ["Alibori", "Borgou"]])]
      ]);
      let aro_g = await admUnion(["NGA", ["Abia", "Ebonyi", "Cross River", "Akwa Ibom", "Imo", "Enugu", "Rivers"]]);
      await emit1900("ARO5063", 5063, [1800, 1, 1], [1902, 4, 1], [
        ["Western Aro and Igbo Heartland", "Arochukwu West", await nc.splitRegion(aro_g, 5.0, 4.0, 7.75, 8.0)],
        ["Cross River and Ibibio Coast", "Arochukwu and Cross River", await nc.splitRegion(aro_g, 7.75, 4.0, 10.0, 8.0)]
      ]);
      await emit1900("WUK6796", 6796, [1891, 1, 1], [1901, 1, 1], [
        ["Wukari Core (Kwararafa)", "Wukari (Kwararafa)", await admUnion(["NGA", ["Taraba", "Adamawa"]])],
        ["Benue Valley Districts", "Benue Valley", await admUnion(["NGA", ["Benue", "Nasarawa", "Plateau"]])]
      ]);
      await emit1900("NGA6795", 6795, [1900, 1, 1], [1914, 1, 1], [
        ["Nupe, Ilorin and Kabba Provinces", "Nupe and Kabba Provinces", await admUnion(["NGA", ["Niger", "Kwara", "Kogi", "Kebbi", "Sokoto", "Zamfara"]])],
        ["Benue and Nasarawa Provinces", "Benue and Nasarawa Provinces", await admUnion(["NGA", ["Benue", "Nasarawa", "Plateau", "Taraba", "Abuja Federal Capital Territory", "Kaduna", "Katsina", "Kano", "Jigawa"]])],
        ["Bornu and Bauchi Provinces", "Bornu and Bauchi Provinces", await admUnion(["NGA", ["Borno", "Yobe", "Bauchi", "Gombe", "Adamawa"]])]
      ], { allow_sids: [6795, 5817] });
      await emit1900("NGA6871", 6871, [1900, 1, 1], [1914, 1, 1], [
        ["Western and Central Provinces (Benin and Warri)", "Western and Central Divisions (Southern Nigeria)", await admUnion(["NGA", ["Edo", "Delta", "Ondo", "Ekiti", "Ogun"]])],
        ["Eastern and Cross River Provinces (Calabar)", "Eastern and Cross River Divisions (Southern Nigeria)", await admUnion(["NGA", ["Rivers", "Bayelsa", "Akwa Ibom", "Cross River", "Abia", "Imo", "Anambra", "Enugu", "Ebonyi"]])]
      ]);
      await emit1900("LAG6529", 6529, [1886, 1, 1], [1906, 3, 1], [
        ["Colony of Lagos (Island and Coast)", "Colony of Lagos", await admUnion(["NGA", ["Lagos"]])],
        ["Yoruba Protectorate (Abeokuta, Ibadan and Oyo)", "Yoruba Protectorate", await admUnion(["NGA", ["Ogun", "Oyo", "Osun", "Ondo", "Ekiti"]])]
      ]);

      // 12. Rhodesias & Nyasaland
      await emit1900("ZMB6870", 6870, [1899, 11, 28], [1911, 8, 17], [
        ["Barotseland District", "Barotseland District", await admUnion(["ZMB", ["Western", "North-Western"]], ["AGO", ["Moxico", "Cuando Cubango"]])],
        ["Batoka and Kafue Districts", "Batoka and Kafue Districts", await admUnion(["ZMB", ["Southern", "Lusaka", "Central", "Copperbelt"]], ["ZWE", ["Matabeleland North", "Mashonaland West"]])]
      ]);
      await emit1900("ZMB6873", 6873, [1891, 5, 14], [1911, 8, 17], [
        ["Tanganyika and Mweru Districts", "Tanganyika and Mweru Districts", await admUnion(["ZMB", ["Northern", "Luapula", "Muchinga"]])],
        ["East Luangwa District", "East Luangwa District (Fort Jameson)", await admUnion(["ZMB", ["Eastern"]])]
      ], { allow_sids: [6784, 6873, 5097] });
      await emit1900("ZWE6784", 6784, [1890, 1, 1], [1953, 9, 3], [
        ["Mashonaland", "Mashonaland", await admUnion(["ZWE", ["Harare", "Mashonaland Central", "Mashonaland East", "Mashonaland West", "Manicaland"]])],
        ["Matabeleland", "Matabeleland", await admUnion(["ZWE", ["Bulawayo", "Matabeleland North", "Matabeleland South", "Midlands", "Masvingo"]])]
      ], { allow_sids: [6784, 7151] });
      await emit1900("MWI6800", 6800, [1892, 1, 1], [1953, 9, 3], [
        ["Northern Nyasaland Districts", "Northern Nyasaland", await admUnion(["MWI", ["Northern Region"]], ["MOZ", ["Niassa"]])],
        ["Central Nyasaland Districts", "Central Nyasaland", await admUnion(["MWI", ["Central Region"]], ["MOZ", ["Tete"]])],
        ["Southern Nyasaland (Shire Highlands)", "Southern Nyasaland (Blantyre and Zomba)", await admUnion(["MWI", ["Southern Region"]], ["MOZ", ["Zambézia"]])]
      ], { allow_sids: [6800, 6912] });

      // 13. Mozambique 4 Crown Districts
      await emit1900("MOZ4261", 4261, [1891, 6, 11], [1975, 6, 25], [
        ["Distrito de Moçambique (Nampula)", "Distrito de Moçambique", await admUnion(["MOZ", ["Nampula"]])],
        ["Distrito de Tete", "Distrito de Tete", await admUnion(["MOZ", ["Tete"]])],
        ["Distrito de Inhambane", "Distrito de Inhambane", await admUnion(["MOZ", ["Inhambane"]])],
        ["Distrito de Lourenço Marques (Gaza e Maputo)", "Distrito de Lourenço Marques", await admUnion(["MOZ", ["Gaza", "Maputo", "Maputo City"]])]
      ]);

      // 14. Horn of Africa 1900
      await emit1900("SOM6829", 6829, [1889, 2, 8], [1925, 7, 1], [
        ["Residenza di Mogadiscio e Benadir", "Commissariato del Benadir", await admUnion(["SOM", ["Banadir", "Lower Shebelle", "Middle Shebelle"]])],
        ["Alto Giuba e Hiiraan", "Commissariato dell'Alto Giuba", await admUnion(["SOM", ["Bay", "Bakool", "Gedo", "Hiiraan"]])],
        ["Basso Giuba, Mudug e Nogal", "Commissariato di Mudug e Basso Giuba", await admUnion(["SOM", ["Lower Juba", "Middle Juba", "Galgaduud", "Mudug", "Nugaal", "Bari"]])]
      ], { allow_sids: [6785, 6829, 7211] });
      await emit1900("SML6167", 6167, [1887, 7, 20], [1960, 6, 26], [
        ["Berbera and Hargeisa Districts", "Western Somaliland Districts", await admUnion(["SOM", ["Awdal", "Woqooyi Galbeed"]])],
        ["Burao and Erigavo Districts", "Eastern Somaliland Districts", await admUnion(["SOM", ["Togdheer", "Sanaag", "Sool"]])]
      ], { allow_sids: [6167, 6314] });
      await emit1900("ERI6654", 6654, [1890, 1, 1], [1936, 6, 1], [
        ["Commissariato dell'Altopiano (Asmara e Seraè)", "Commissariato dell'Altopiano (Asmara)", await admUnion(["ERI", ["Maekel Region", "Debub Region", "Anseba Region"]])],
        ["Commissariato di Cheren e Gasc-Setit", "Commissariato del Gasc-Setit", await admUnion(["ERI", ["Gash-Barka Region"]])],
        ["Commissariato di Massaua e Assab", "Commissariato di Massaua e Assab", await admUnion(["ERI", ["Northern Red Sea Region", "Southern Red Sea Region"]])]
      ]);
      await emit1900("DJI6297", 6297, [1884, 6, 24], [1977, 6, 27], [
        ["Cercle d'Obock et Tadjourah", "Cercle d'Obock et Tadjourah", await admUnion(["DJI", ["Obock", "Tadjourah"]])],
        ["Cercle de Djibouti et Ali-Sabieh", "Cercle de Djibouti et Dikhil", await admUnion(["DJI", ["Djibouti", "Arta", "Ali Sabieh", "Dikhil"]])]
      ]);

      // 15. South Africa Boer Republics, Natal, Basutoland & Swaziland
      await emit1900("SAR6435", 6435, [1880, 1, 1], [1910, 5, 31], [
        ["Witwatersrand and Pretoria", "Distrikte Pretoria en Witwatersrand", await admUnion(["ZAF", ["Gauteng", "North West"]])],
        ["Eastern and Northern Transvaal", "Oos- en Noord-Transvaal", await admUnion(["ZAF", ["Mpumalanga", "Limpopo"]])]
      ], { allow_sids: [6435, 6924, 6868] });
      let ofs_g = await admUnion(["ZAF", ["Free State"]]);
      let zaf2_path = path.join(nc.NI_GB, "ZAF_ADM2.geojson");
      let zaf2_mp = {};
      if (fs.existsSync(zaf2_path)) {
        let zaf2_gj = lib.loadJson(zaf2_path);
        for (let i = 0; i < (zaf2_gj.features || []).length; i++) {
          let ff = zaf2_gj.features[i];
          let znm = String((ff.properties || {}).shapeName || "").trim();
          let zg = ff.geometry ? (await lib.repairGeom(ff.geometry)) : null;
          if (znm && zg) zaf2_mp[znm] = zg;
        }
      }
      let ofs_e_src = await nc.uUnion(["Fezile Dabi", "Thabo Mofutsanyane"].filter(function (k) { return Boolean(zaf2_mp[k]); }).map(function (k) { return zaf2_mp[k]; }));
      let ofs_e = ofs_e_src ? (await nc.safeClip(ofs_g, ofs_e_src)) : (await nc.splitRegion(ofs_g, 27.0, -32.0, 31.0, -25.0));
      let ofs_w = ofs_e ? (await nc.safeDiff(ofs_g, ofs_e)) : (await nc.splitRegion(ofs_g, 20.0, -32.0, 27.0, -25.0));
      await emit1900("OFS6877", 6877, [1854, 2, 23], [1910, 5, 31], [
        ["Western Orange Free State (Bloemfontein)", "Distrik Bloemfontein", ofs_w],
        ["Eastern Orange Free State (Winburg and Harrismith)", "Distrikte Winburg en Harrismith", ofs_e]
      ], { allow_sids: [6448, 6877, 6868] });
      let nat_g = await admUnion(["ZAF", ["KwaZulu-Natal"]]);
      await emit1900("NAT6299", 6299, [1856, 7, 15], [1910, 5, 31], [
        ["Natal Proper (Pietermaritzburg and Durban)", "Natal Colony", await nc.splitRegion(nat_g, 27.0, -32.0, 34.0, -28.6)],
        ["Zululand", "Zululand", await nc.splitRegion(nat_g, 27.0, -28.6, 34.0, -26.0)]
      ]);
      await emit1900("LSO6308", 6308, [1884, 3, 18], [1980, 1, 1], [
        ["Northern Basutoland (Leribe and Berea)", "Northern Basutoland", await admUnion(["LSO", ["Butha-Buthe District", "Leribe District", "Berea District", "Mokhotlong District"]])],
        ["Southern Basutoland (Maseru and Mafeteng)", "Southern Basutoland", await admUnion(["LSO", ["Maseru District", "Mafeteng District", "Mohale's Hoek District", "Quthing District", "Qacha's Nek District", "Thaba-Tseka District"]])]
      ], { allow_sids: [6308, 7486] });
      await emit1900("SWZ5320", 5320, [1890, 1, 1], [1968, 9, 6], [
        ["Highveld Districts (Mbabane and Manzini)", "Highveld Districts", await admUnion(["SWZ", ["Hhohho", "Manzini"]])],
        ["Lowveld Districts (Stegi and Hlatikulu)", "Lowveld Districts", await admUnion(["SWZ", ["Lubombo", "Shiselweni"]])]
      ]);

      // 16. West & Central African 1900 colonies & sultanates
      await emit1900("GIN6799", 6799, [1891, 12, 17], [1958, 10, 2], [
        ["Basse-Guinée (Conakry and Boké)", "Basse-Guinée", await admUnion(["GIN", ["Conakry", "Kindia", "Boké"]])],
        ["Moyenne-Guinée (Fouta-Djallon)", "Fouta-Djallon", await admUnion(["GIN", ["Labé", "Mamou"]])],
        ["Haute-Guinée and Guinée Forestière", "Haute-Guinée et Guinée Forestière", await admUnion(["GIN", ["Faranah", "Kankan", "Nzérékoré"]])]
      ]);
      await emit1900("SEN4942", 4942, [1895, 1, 1], [1960, 8, 20], [
        ["Cercles du Fleuve (Saint-Louis and Podor)", "Cercles de Saint-Louis et de Podor", await admUnion(["SEN", ["Saint-Louis", "Louga", "Matam"]])],
        ["Cercles de Dakar, Thiès and Sine-Saloum", "Cercles de Dakar, Thiès et Sine-Saloum", await admUnion(["SEN", ["Dakar", "Thiès", "Diourbel", "Fatick", "Kaolack", "Kaffrine"]])],
        ["Cercles de Casamance and Bakel", "Cercles de Casamance et de Bakel", await admUnion(["SEN", ["Ziguinchor", "Sédhiou", "Kolda", "Tambacounda", "Kédougou"]])]
      ], { allow_sids: [4942, 7418, 7421] });
      await emit1900("BEN6666", 6666, [1894, 6, 22], [1960, 8, 1], [
        ["Bas-Dahomey (Porto-Novo and Cotonou)", "Bas-Dahomey", await admUnion(["BEN", ["Ouémé", "Plateau", "Atlantique", "Littoral", "Mono", "Kouffo"]])],
        ["Moyen- and Haut-Dahomey (Abomey and Borgou)", "Haut-Dahomey", await admUnion(["BEN", ["Zou", "Collines", "Donga", "Atakora", "Borgou", "Alibori"]])]
      ]);
      await emit1900("LBR6331", 6331, [1847, 7, 16], [1964, 1, 1], [
        ["Liberian Coastal Counties", "Liberian Coastal Counties", await admUnion(["LBR", ["Montserrado", "Bomi", "Margibi", "Grand Cape Mount", "Grand Bassa", "Rivercess", "Sinoe", "Grand Kru", "Maryland"]])],
        ["Liberian Hinterland Provinces", "Liberian Hinterland Provinces", await admUnion(["LBR", ["Lofa", "Gbarpolu", "Bong", "Nimba", "Grand Gedeh", "River Gee"]])]
      ]);
      await emit1900("TGO6669", 6669, [1884, 7, 5], [1914, 8, 26], [
        ["South Togoland (Lomé and Aného)", "Süd-Togo (Lome und Anecho)", await admUnion(["TGO", ["Maritime Region", "Plateaux Region"]])],
        ["North Togoland (Sokodé and Mangu)", "Nord-Togo (Sokodé und Sansane-Mangu)", await admUnion(["TGO", ["Centrale Region", "Kara Region", "Savanes Region"]])]
      ]);
      await emit1900("GHA4804", 4804, [1874, 7, 24], [1957, 3, 6], [
        ["Gold Coast Colony (Accra and Cape Coast)", "Gold Coast Colony", await admUnion(["GHA", ["Greater Accra Region", "Central Region", "Western Region", "Western North Region", "Eastern Region"]])],
        ["Northern Territories of the Gold Coast", "Northern Territories", await admUnion(["GHA", ["Northern Region", "Savannah Region", "North East Region", "Upper East Region", "Upper West Region"]])]
      ]);
      await emit1900("SLE5537", 5537, [1896, 8, 31], [1961, 4, 27], [
        ["Colony of Sierra Leone (Freetown)", "Colony of Sierra Leone", await admUnion(["SLE", ["Western Area"]])],
        ["Northern Province (Sierra Leone Protectorate)", "Northern Province", await admUnion(["SLE", ["Northern"]])],
        ["Southern and Eastern Provinces (Sierra Leone)", "Southern and Eastern Provinces", await admUnion(["SLE", ["Southern", "Eastern"]])]
      ]);
      await emit1900("KEN6819", 6819, [1895, 7, 1], [1963, 12, 12], [
        ["Seyidie and Tanaland Provinces (Coast)", "Seyidie and Tanaland Provinces", await admUnion(["KEN", ["Mombasa", "Kwale", "Kilifi", "Tana River", "Lamu", "Taita Taveta"]])],
        ["Ukamba and Kenia Provinces", "Ukamba and Kenia Provinces", await admUnion(["KEN", ["Nairobi", "Kiambu", "Murang'a", "Nyeri", "Kirinyaga", "Embu", "Tharaka", "Meru", "Machakos", "Makueni", "Kitui"]])],
        ["Naivasha, Kisumu and Northern Frontier", "Naivasha, Kisumu and Northern Provinces", await admUnion(["KEN", ["Nakuru", "Narok", "Kajiado", "Baringo", "Laikipia", "Samburu", "Turkana", "West Pokot", "Trans Nzoia", "Uasin Gishu", "Elgeyo-Marakwet", "Nandi", "Kericho", "Bomet", "Kakamega", "Vihiga", "Bungoma", "Busia", "Siaya", "Kisumu", "Homa Bay", "Migori", "Kisii", "Nyamira", "Marsabit", "Isiolo", "Wajir", "Mandera", "Garissa"]])]
      ], { allow_sids: [6819, 7108] });
      await emit1900("UGA6813", 6813, [1894, 6, 18], [1962, 10, 9], [
        ["Buganda Kingdom Province", "Obwakabaka bwa Buganda", await admUnion(["UGA", ["Central Region"]])],
        ["Western Province (Uganda)", "Western Province", await admUnion(["UGA", ["Western Region"]])],
        ["Eastern Province (Uganda)", "Eastern Province", await admUnion(["UGA", ["Eastern Region"]])],
        ["Northern Province (Uganda)", "Northern Province", await admUnion(["UGA", ["Northern Region"]])]
      ]);
      await emit1900("CMR6670", 6670, [1884, 7, 14], [1916, 3, 4], [
        ["Coastal Districts (Duala and Victoria)", "Küstengebiet (Duala und Victoria)", await admUnion(["CMR", ["Littoral", "South-West", "South", "Centre", "West"]])],
        ["Adamaua and Lake Chad Residency", "Residentur Adamaua und Tschadsee", await admUnion(["CMR", ["North-West", "Adamaoua", "North", "Far North", "East"]])]
      ]);
      await emit1900("GNB4145", 4145, [1886, 5, 12], [1975, 1, 1], [
        ["Coastal Concelhos (Bissau and Bolama)", "Concelhos de Bissau e Bolama", await admUnion(["GNB", ["Bissau", "Biombo", "Bolama", "Cacheu", "Quinara"]])],
        ["Interior Circunscrições (Bafatá and Gabú)", "Circunscrições de Bafatá e Gabú", await admUnion(["GNB", ["Bafatá", "Gabú", "Oio", "Tombali"]])]
      ], { allow_sids: [4145, 7536] });
      await emit1900("GNQ5494", 5494, [1885, 1, 1], [1968, 10, 12], [
        ["Fernando Póo and Annobón", "Distrito de Fernando Poo y Annobón", await admUnion(["GNQ", ["Bioko Norte", "Bioko Sur", "Annobón"]])],
        ["Litoral Río Muni (Bata)", "Distrito Litoral de Río Muni", await admUnion(["GNQ", ["Litoral Province", "Centro Sur Province"]])],
        ["Interior Río Muni (Evinayong and Ebebiyín)", "Distrito Interior de Río Muni", await admUnion(["GNQ", ["Kié-Ntem Province", "Wele-Nzas Province"]])]
      ], { allow_sids: [5494, 5495, 7177] });
      let bwa_excl = await nc.uUnion([
        "Bakwena (Bechuanaland Protectorate)", "Bakgatla (Bechuanaland Protectorate)",
        "Bangwaketse (Bechuanaland Protectorate)", "Barolong (Bechuanaland Protectorate)",
        "Ghanzi Crown Lands (Bechuanaland)", "Bamangwato (Bechuanaland Protectorate)"
      ].map(function (k) { return sa90_plate[k]; }).filter(Boolean));
      await emit1900("BWA6684", 6684, [1885, 3, 23], [1966, 9, 30], [
        ["Ngamiland and Chobe Crown Lands", "Ngamiland and Chobe", await admUnion(["BWA", ["North-West District", "Chobe District"]])],
        ["Northern and Kalahari Crown Lands", "Northern Kalahari Crown Lands", await admUnion(["BWA", ["Central District", "Ghanzi District", "Kgalagadi District", "North-East District"]])]
      ], { subtract_g: bwa_excl });
      await emit1900("GMB4953", 4953, [1889, 1, 1], [1965, 2, 18], [
        ["Colony of Bathurst", "Colony of Bathurst", await admUnion(["GMB", ["Banjul", "Kanifing"]])],
        ["Gambia Protectorate", "Gambia Protectorate", await admUnion(["GMB", ["Brikama", "Mansakonko", "Kerewan", "Kuntaur", "Janjanbureh", "Basse"]])]
      ]);
      await emit1900("CPV4107", 4107, [1890, 1, 1], [1975, 7, 5], [
        ["Barlavento Islands", "Comarca de Barlavento", await admUnion(["CPV", ["Boa Vista", "Sal", "São Vicente", "Paul", "Porto Novo", "Ribeira Grande", "Ribeira Brava", "Tarrafal de São Nicolau"]])],
        ["Sotavento Islands", "Comarca de Sotavento", await admUnion(["CPV", ["Maio", "Praia", "Ribeira Grande de Santiago", "Santa Catarina", "Santa Cruz", "São Domingos", "São Lourenço dos Órgãos", "São Miguel", "São Salvador do Mundo", "Tarrafal", "Brava", "Mosteiros", "São Filipe", "Santa Catarina do Fogo"]])]
      ], { isl_default: true, rem_default: true });
      await emit1900("KUTI6834", 6834, [1897, 8, 28], [1912, 12, 17], [
        ["Dar al-Kuti Core (Ndele)", "دار الكوتي (نديلي)", await admUnion(["CAF", ["Bamingui-Bangoran", "Haute-Kotto", "Nana-Grébizi"]])],
        ["Dar Runga and Vakaga", "دار رونغا وفكاغا", await admUnion(["CAF", ["Vakaga"]], ["TCD", ["Salamat"]])]
      ]);
      await emit1900("BAG6835", 6835, [1897, 9, 20], [1902, 1, 1], [
        ["Bagirmi Core (Massenya)", "سلطنة باقرمي (ماسينيا)", await admUnion(["TCD", ["Chari-Baguirmi", "Guéra", "Hadjer-Lamis"]])],
        ["Southern Bagirmi Tributaries", "مناطق باقرمي الجنوبية", await admUnion(["TCD", ["Tandjilé", "Mayo-Kebbi Est", "Moyen-Chari", "Mandoul"]])]
      ]);

      let mb_g = await admUnion(["AGO", ["Moxico", "Cuando Cubango"]], ["ZMB", ["Western", "North-Western"]]);
      await emit1900("MBA5085", 5085, [1850, 1, 1], [1915, 1, 1], [
        ["Northern Mbunda (Upper Lungwebungu)", "Mbunda Norte", await nc.splitRegion(mb_g, 16.0, -14.5, 25.0, -10.0)],
        ["Southern Mbunda (Cuando and Cuito)", "Mbunda Sul", await nc.splitRegion(mb_g, 16.0, -18.5, 25.0, -14.5)]
      ]);
      let sil_g = await admUnion(["TCD", ["Sila", "Salamat", "Ouaddaï"]]);
      await emit1900("SIL4725", 4725, [1850, 1, 1], [1917, 1, 1], [
        ["Western Dar Sila (Goz Beïda)", "دار سيلا الغربية", await nc.splitRegion(sil_g, 19.0, 11.2, 21.6, 15.0)],
        ["Eastern Dar Sila (Adé and Tissi)", "دار سيلا الشرقية", await nc.splitRegion(sil_g, 21.6, 11.2, 24.0, 15.0)],
        ["Dar Runga Borderland", "دار رونغا", await nc.splitRegion(sil_g, 19.0, 8.0, 24.0, 11.2)]
      ]);
      let bun_g = await admUnion(["SEN", ["Tambacounda", "Kédougou", "Matam"]]);
      await emit1900("BUN6484", 6484, [1859, 1, 1], [1906, 1, 1], [
        ["Upper Bundu (Senoudébou)", "إمامة بوندو العليا", await nc.splitRegion(bun_g, -15.0, 13.7, -11.0, 16.0)],
        ["Lower Bundu (Koussan)", "إمامة بوندو السفلى", await nc.splitRegion(bun_g, -15.0, 12.0, -11.0, 13.7)]
      ]);

      // 17. Pre-1900 crisp ADM1 partitions clipped to major DefactoIndex kingdoms & empires (1000-1900)
      let polGeomAtTs = async function (sid, t_q, use_ni_clip) {
        let clip_flag = (use_ni_clip !== undefined) ? Boolean(use_ni_clip) : true;
        let gs = [];
        for (let i = 0; i < defacto.intervals.length; i++) {
          let iv = defacto.intervals[i];
          if (Math.trunc(iv.state_id) === sid && iv.t_start <= t_q && t_q < iv.t_end) {
            gs.push(defacto.getGeom(iv.geom_idx));
          }
        }
        let u = (gs.length > 0) ? (await nc.uUnion(gs)) : null;
        if (!u) return null;
        return clip_flag ? (await clipToNiFast(u)) : u;
      };

      let emitHist = async function (tag, sid, ts_yr, t0_t, t1_t, parts, src_key, opts) {
        let o = opts || {};
        let allow_sids = o.allow_sids || null;
        let use_ni_clip = (o.use_ni_clip !== undefined) ? Boolean(o.use_ni_clip) : true;
        let subtract_g = o.subtract_g || null;
        let sids_list = allow_sids ? allow_sids.map(function (s) { return Math.trunc(s); }) : [Math.trunc(sid)];
        let t0 = nc.ts(t0_t[0], t0_t[1], t0_t[2]);
        let t1 = nc.ts(t1_t[0], t1_t[1], t1_t[2]);
        let scite = meta.sources[src_key];
        let sid_set = new Set(sids_list);
        let raw_cuts = new Set([t0, t1]);
        let min_step = 20*365*DAY_MINUTES;
        for (let i = 0; i < defacto.intervals.length; i++) {
          let iv = defacto.intervals[i];
          if (sid_set.has(Math.trunc(iv.state_id))) {
            if (t0 + min_step < iv.t_start && iv.t_start < t1 - min_step) raw_cuts.add(Math.trunc(iv.t_start));
            if (t0 + min_step < iv.t_end && iv.t_end < t1 - min_step) raw_cuts.add(Math.trunc(iv.t_end));
          }
        }
        let sorted_raw = Array.from(raw_cuts).sort(function (a, b) { return a - b; });
        let cuts_sorted = [t0];
        for (let i = 0; i < sorted_raw.length; i++) {
          let c = sorted_raw[i];
          if (c - cuts_sorted[cuts_sorted.length - 1] >= min_step && t1 - c >= min_step) cuts_sorted.push(c);
        }
        cuts_sorted.push(t1);

        let epochs = [];
        for (let i = 0; i < cuts_sorted.length - 1; i++) {
          let a = cuts_sorted[i];
          let b = cuts_sorted[i + 1];
          if (b - a < 30*DAY_MINUTES) continue;
          let t_mid = Math.floor((a + b)/2);
          let gp_e = null;
          if (sids_list.length > 1) {
            let p_gs = [];
            for (let s_idx = 0; s_idx < sids_list.length; s_idx++) {
              let pg = await polGeomAtTs(sids_list[s_idx], t_mid, use_ni_clip);
              if (pg) p_gs.push(pg);
            }
            gp_e = await nc.uUnion(p_gs);
          } else {
            gp_e = await polGeomAtTs(sid, t_mid, use_ni_clip);
          }
          if (!gp_e || (await lib.approxKm2(gp_e)) < 10.0) continue;
          if (subtract_g) {
            gp_e = await nc.safeDiff(gp_e, subtract_g);
            if (!gp_e || (await lib.approxKm2(gp_e)) < 10.0) continue;
          }
          if (
            epochs.length > 0
            && !(await sc.isGeomMateriallyChanged(epochs[epochs.length - 1][2], gp_e))
            && a <= epochs[epochs.length - 1][1] + 30*DAY_MINUTES
          ) {
            epochs[epochs.length - 1][1] = b;
          } else {
            epochs.push([a, b, gp_e]);
          }
        }
        if (epochs.length === 0) {
          let gp_fb = await polGeomAtTs(sid, nc.ts(ts_yr, 1, 1), use_ni_clip);
          if (!gp_fb || (await lib.approxKm2(gp_fb)) < 10.0) return;
          if (subtract_g) gp_fb = await nc.safeDiff(gp_fb, subtract_g);
          if (gp_fb && (await lib.approxKm2(gp_fb)) >= 10.0) epochs = [[t0, t1, gp_fb]];
        }
        for (let e_i = 0; e_i < epochs.length; e_i++) {
          let ea = epochs[e_i][0];
          let eb = epochs[e_i][1];
          let gp_e = epochs[e_i][2];
          let abs_parts = await absorbUncoveredIntoParts(gp_e, parts);
          for (let idx_p = 0; idx_p < abs_parts.length; idx_p++) {
            let nm = abs_parts[idx_p][0];
            let endo = abs_parts[idx_p][1];
            let g = abs_parts[idx_p][2];
            if (!g || (await lib.approxKm2(g)) < 5.0) continue;
            let uid = `NI_HIST_${tag}_${String(idx_p).padStart(2, "0")}_${nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 24)}`;
            nc.addInterval(store, uid, {
              adm_level: 1,
              endonym: endo,
              geom: g,
              name: nm,
              source: scite,
              t_end: eb,
              t_start: ea
            }, {
              allow_remote_polity: nc.REMOTE_UNIT_RE.test(nm),
              allow_sids: sids_list,
              cross_region_key: crk[nm.toLowerCase()],
              is_island: nc.ISLAND_UNIT_RE.test(nm)
            });
          }
        }
      };

      await emitHist("GHA1680", 1680, 1000, [1000, 1, 1], [1241, 1, 1], [
        ["Wagadu Core (Kumbi Saleh and Aukar)", "واغادو (كمبي صالح)", await admUnion(["MLI", ["Kayes", "Koulikoro"]], ["SEN", ["Matam", "Tambacounda"]])],
        ["Diafunu and Sosso Tributaries", "ديافونو وسوسو", await admUnion(["MLI", ["Mopti", "Tombouctou", "Ségou"]])],
        ["Bambuk and Gajaaga (Upper Senegal)", "بامبوك وغاغا", await admUnion(["MLI", ["Bamako", "Sikasso"]], ["SEN", ["Kédougou"]], ["GIN", null])]
      ], "west_africa_1300", { use_ni_clip: true });
      await emitHist("ALM2511", 2511, 1100, [1054, 1, 1], [1148, 1, 1], [
        ["Awdaghust and Tagant Marches", "أودغست وتكانت", await admUnion(["MLI", ["Kayes", "Tombouctou"]])],
        ["Senegal River Marches (Galam)", "المرابطون (نهر السنغال)", await admUnion(["SEN", ["Saint-Louis", "Matam", "Tambacounda"]])]
      ], "west_africa_1300", { use_ni_clip: true });
      await emitHist("SHW2184", 2184, 1000, [1000, 1, 1], [1286, 1, 1], [
        ["Walasma and Eastern Showa", "سلطنة شوا (المخزومي)", await admUnion(["ETH", ["Harari", "Dire Dawa", "Somali", "Afar"]])],
        ["Western Showa and Dawaro Marches", "دوارو وشوا الغربية", await admUnion(["ETH", ["Oromia", "Amhara", "Southern Nations, Nationalities, and Peoples' Region"]])]
      ], "abyssinia_1300");
      await emitHist("IGO1903", 1903, 1000, [1000, 1, 1], [1181, 1, 1], [
        ["Northern Igodomigodo (Edo Core)", "Igodomigodo (Ọ̀rẹ̀)", await admUnion(["NGA", ["Edo", "Ondo"]])],
        ["Southern Benin River Districts", "Benin River Districts", await admUnion(["NGA", ["Delta"]])]
      ], "west_africa_1500");
      await emitHist("NRI2570", 2570, 1100, [1044, 1, 1], [1900, 1, 1], [
        ["Northern Nri (Anambra and Awka)", "Èzè Nrì (Anambra)", await admUnion(["NGA", ["Anambra", "Enugu", "Ebonyi"]])],
        ["Southern Nri (Orlu and Owerri)", "Nrì (Imo na Abia)", await admUnion(["NGA", ["Imo", "Abia", "Rivers"]])]
      ], "bight_benin_1800");

      await emitHist("KAN2002", 2002, 1100, [1000, 1, 1], [1381, 1, 1], [
        ["Kanem Core (Njimi and Bahr el Gazel)", "كانم (نجيمي)", await admUnion(["TCD", ["Kanem", "Lac", "Bahr el Gazel", "Batha", "Guéra"]])],
        ["Borkou, Tibesti and Kawar", "بوركو وتيبستي وكوار", await admUnion(["TCD", ["Borkou", "Tibesti", "Ennedi-Est", "Ennedi-Ouest"]], ["NER", ["Agadez"]])],
        ["Bornu and Lake Chad West", "برنو وبحيرة تشاد", await admUnion(["NGA", ["Borno", "Yobe", "Jigawa", "Bauchi", "Gombe"]], ["NER", ["Diffa", "Zinder"]], ["CMR", ["Far North"]], ["TCD", ["Chari-Baguirmi", "Hadjer-Lamis", "N'Djamena Region"]])]
      ], "west_africa_1300", { use_ni_clip: true });
      await emitHist("BRN3856", 3856, 1500, [1381, 1, 1], [1780, 1, 1], [
        ["Ngazargamu Core (Bornu and Yobe)", "برنو (نغازارغامو)", await admUnion(["NGA", ["Borno", "Yobe", "Jigawa", "Bauchi", "Gombe", "Adamawa"]])],
        ["Kanem and Diffa Provinces", "كانم وديفا", await admUnion(["NER", ["Diffa", "Zinder", "Agadez"]], ["TCD", ["Kanem", "Lac", "Bahr el Gazel", "Batha", "Borkou", "Tibesti"]])],
        ["Mandara and Logone Marches", "مندرة ولوغون", await admUnion(["CMR", ["Far North", "North"]], ["TCD", ["Chari-Baguirmi", "Hadjer-Lamis", "N'Djamena Region", "Logone Occidental", "Logone Oriental", "Mayo-Kebbi Est"]])]
      ], "west_africa_1500", { use_ni_clip: true });
      let bb18_plate = await nc.loadPlateFeats("bight_benin_1800");
      let bb18_excl = await nc.uUnion(["Borno", "Bagirmi", "Mandara"].map(function (k) { return bb18_plate[k]; }).filter(Boolean));
      await emitHist("BRN3856_K", 3856, 1800, [1780, 1, 1], [1893, 1, 1], [
        ["Kanem (Mao and Chittati)", "كانم (ماو)", await admUnion(["TCD", ["Kanem", "Lac", "Bahr el Gazel"]])],
        ["Bahr el Gazel and Borkou Marches", "بحر الغزال وبوركو", await admUnion(["TCD", ["Batha", "Guéra", "Borkou", "Tibesti", "Ennedi-Est", "Ennedi-Ouest"]])]
      ], "bight_benin_1800", { subtract_g: bb18_excl });
      await emitHist("BRN3856_R", 3856, 1900, [1893, 1, 1], [1900, 4, 22], [
        ["Dikwa and Bornu Provinces (Rabih)", "سلطنة برنو (ديكوا)", await admUnion(["NGA", ["Borno", "Yobe"]], ["CMR", ["Far North", "North"]])],
        ["Chari, Kanem and Hadjer-Lamis (Rabih)", "إقليم شاري وكانم", await admUnion(["TCD", ["Chari-Baguirmi", "Hadjer-Lamis", "N'Djamena Region", "Lac", "Kanem", "Bahr el Gazel", "Guéra", "Logone Occidental", "Logone Oriental", "Mayo-Kebbi Est", "Mayo-Kebbi Ouest"]])]
      ], "colonial_1900");

      let daj_tun = [["DAJ3154", 3154, 1300, 1201, 1501], ["TUN4086", 4086, 1600, 1451, 1651]];
      for (let i = 0; i < daj_tun.length; i++) {
        let dt = daj_tun[i];
        await emitHist(dt[0], dt[1], dt[2], [dt[3], 1, 1], [dt[4], 1, 1], [
          ["Dar Sila and Western Darfur Border", "دار سيلا ووداي", await admUnion(["TCD", ["Ouaddaï", "Sila", "Salamat", "Wadi Fira", "Ennedi-Est", "Ennedi-Ouest"]])],
          ["Central Chad (Batha and Guéra)", "البطحة وقيرا", await admUnion(["TCD", ["Batha", "Guéra", "Borkou", "Moyen-Chari", "Chari-Baguirmi"]])]
        ], "west_africa_1300", { use_ni_clip: true });
      }

      await emitHist("MAL3158_A", 3158, 1300, [1235, 1, 1], [1431, 1, 1], [
        ["Manden and Upper Niger", "Manden (ماندن)", await admUnion(["MLI", ["Koulikoro", "Bamako", "Sikasso", "Ségou"]], ["GIN", null], ["CIV", ["Savanes", "Denguélé"]])],
        ["Galam, Bambuk and Senegambia", "تكرور وبامبوك", await admUnion(["MLI", ["Kayes"]], ["SEN", null], ["GMB", null], ["GNB", null])],
        ["Timbuktu, Macina and Walata", "تومبوكتو وماسينا", await admUnion(["MLI", ["Mopti", "Tombouctou"]], ["BFA", ["Sahel", "Nord", "Boucle du Mouhoun"]])],
        ["Gao and Eastern Songhay", "غاو وصنغاي", await admUnion(["MLI", ["Gao", "Kidal", "Ménaka"]], ["NER", ["Tillabéri", "Dosso", "Niamey", "Tahoua"]])]
      ], "west_africa_1300", { use_ni_clip: true });
      await emitHist("MAL3158_B", 3158, 1600, [1431, 1, 1], [1671, 1, 1], [
        ["Manden Core (Kangaba and Bamako)", "Manden (ماندن)", await admUnion(["MLI", ["Koulikoro", "Bamako", "Sikasso", "Ségou"]], ["GIN", null])],
        ["Western Mali (Kaarta and Bambuk)", "كارتا وبامبوك", await admUnion(["MLI", ["Kayes"]], ["SEN", ["Tambacounda", "Kédougou", "Matam"]], ["MLI", ["Mopti", "Tombouctou"]])]
      ], "west_africa_1500", { allow_sids: [3158, 2588], use_ni_clip: true });

      await emitHist("SON4026", 4026, 1500, [1431, 1, 1], [1591, 1, 1], [
        ["Timbuktu and Kurmina", "تومبوكتو وكورمينا", await admUnion(["MLI", ["Tombouctou", "Mopti", "Ségou", "Koulikoro"]])],
        ["Gao Core (Kukiya)", "غاو (كوكيا)", await admUnion(["MLI", ["Gao", "Kidal", "Ménaka"]])],
        ["Dendi and Air Provinces", "دنـدي وأير", await admUnion(["NER", null], ["BEN", ["Alibori", "Atakora"]])],
        ["Western Songhay (Kaarta and Yatenga)", "كارتا وياتنغا", await admUnion(["MLI", ["Kayes", "Sikasso"]], ["BFA", null])]
      ], "west_africa_1500", { use_ni_clip: true });
      let tmb_specs = [["TMB4626", 4626, 1600, 1591, 1604], ["TMB4692", 4692, 1700, 1604, 1834]];
      for (let i = 0; i < tmb_specs.length; i++) {
        let ts_item = tmb_specs[i];
        await emitHist(ts_item[0], ts_item[1], ts_item[2], [ts_item[3], 1, 1], [ts_item[4], 1, 1], [
          ["Timbuktu and Djenné Garrison", "باشوية تومبوكتو", await admUnion(["MLI", ["Tombouctou", "Mopti", "Ségou"]])],
          ["Bamba and Gao Riverine Command", "بامبا وغاو", await admUnion(["MLI", ["Gao", "Kidal", "Ménaka"]])],
          ["Dendi and Western Niger Marches", "دنـدي والنيجر الغربي", await admUnion(["NER", ["Tillabéri", "Dosso", "Niamey", "Tahoua", "Agadez"]], ["BFA", ["Sahel", "Est"]])]
        ], "west_africa_1700", { use_ni_clip: true });
      }

      await emitHist("FUL4187", 4187, 1600, [1491, 1, 1], [1777, 1, 1], [
        ["Futa Tooro Core (Ferlana and Bosséa)", "فوتو تورو", await admUnion(["SEN", ["Saint-Louis", "Matam", "Louga", "Diourbel"]])],
        ["Bundu and Upper Senegal (Bakel)", "بوندو وباكل", await admUnion(["SEN", ["Tambacounda", "Kédougou", "Kaffrine", "Kaolack"]], ["MLI", ["Kayes"]], ["GMB", null])]
      ], "west_africa_1700", { use_ni_clip: true });
      await emitHist("WAD4821", 4821, 1800, [1636, 1, 1], [1913, 1, 1], [
        ["Northern Wadai (Dar Tama and Wadi Fira)", "دار تاما ووادي فيرا", await admUnion(["TCD", ["Wadi Fira", "Ennedi-Est", "Ennedi-Ouest"]])],
        ["Wadai Core (Abéché and Batha)", "سلطنة وداي (أبشي)", await admUnion(["TCD", ["Ouaddaï", "Batha", "Guéra"]])],
        ["Southern Wadai (Sila and Salamat)", "سلطنة وداي الجنوبية (سيلا وسلامات)", await admUnion(["TCD", ["Sila", "Salamat"]])]
      ], "colonial_1900", { use_ni_clip: true });
      let mor_specs = [["MOR4320", 4320, 1600, 1591, 1660], ["MOR4785", 4785, 1700, 1660, 1880]];
      for (let i = 0; i < mor_specs.length; i++) {
        let ms_item = mor_specs[i];
        await emitHist(ms_item[0], ms_item[1], ms_item[2], [ms_item[3], 1, 1], [ms_item[4], 1, 1], [
          ["Taoudenni and Western Timbuktu Sahara", "تودني وتومبوكتو الغربية", await admUnion(["MLI", ["Tombouctou"]])],
          ["Adrar des Ifoghas and Azawagh", "أدرار إيفوغاس وأزواغ", await admUnion(["MLI", ["Kidal", "Gao", "Ménaka"]], ["NER", ["Agadez", "Tahoua"]])]
        ], "west_africa_1700", { use_ni_clip: true });
      }

      await emitHist("MAR4161", 4161, 1600, [1481, 1, 1], [1892, 1, 1], [
        ["Kalonga (Lake Malawi and Central Maravi)", "Kalonga", await admUnion(["MWI", ["Central Region", "Northern Region"]], ["MOZ", ["Niassa"]], ["TZA", ["Ruvuma"]])],
        ["Undi (Tete and Eastern Maravi)", "Undi", await admUnion(["ZMB", ["Eastern", "Muchinga"]], ["MOZ", ["Tete"]])],
        ["Lundu (Shire and Lower Zambezi Maravi)", "Lundu", await admUnion(["MWI", ["Southern Region"]], ["MOZ", ["Zambézia", "Nampula"]])]
      ], "southern_africa_1750");
      await emitHist("MAT4413", 4413, 1700, [1531, 1, 1], [1901, 1, 1], [
        ["Lower Matamba (Cambo and Wamba)", "Matamba", await admUnion(["AGO", ["Uíge", "Cuanza Norte", "Malanje"]], ["COD", ["Kwango"]])],
        ["Upper Matamba (Cuango and Lui)", "Matamba (Cuango)", await admUnion(["AGO", ["Lunda Norte", "Lunda Sul", "Cuanza Sul", "Bié"]])]
      ], "central_africa_1700", { allow_sids: [4413, 5315] });
      await emitHist("ANG4591_E", 4591, 1750, [1576, 1, 1], [1885, 2, 26], [
        ["Reino de Angola (Luanda e Golungo)", "Reino de Angola (Luanda)", await admUnion(["AGO", ["Luanda", "Bengo", "Cuanza Norte", "Malanje"]])],
        ["Reino de Benguela (Caconda e Bié)", "Reino de Benguela", await admUnion(["AGO", ["Cuanza Sul", "Benguela", "Huambo", "Bié", "Namibe", "Huíla"]])]
      ], "central_africa_1700");

      await emitHist("ETH3505_H", 3505, 1700, [1415, 1, 1], [1868, 1, 1], eth_1900_parts, "abyssinia_1510");

      await emitHist("AJU3603", 3603, 1500, [1301, 1, 1], [1701, 1, 1], [
        ["Benadir Coast (Mogadishu and Merca)", "سلطنة أجوران (بنادر)", await admUnion(["SOM", ["Banadir", "Lower Shebelle", "Middle Shebelle"]])],
        ["Middle Shabelle and Mudug", "شبيلي الوسطى ومودوغ", await admUnion(["SOM", ["Hiiraan", "Galgaduud", "Mudug"]])],
        ["Upper Juba and Ogaden (Afgoye and Qallafo)", "جوبا العليا وأوغادين", await admUnion(["SOM", ["Bay", "Bakool", "Gedo", "Middle Juba", "Lower Juba"]], ["ETH", ["Somali"]], ["KEN", ["Mandera", "Wajir", "Garissa"]])]
      ], "abyssinia_1510");
      await emitHist("KIL2074", 2074, 1100, [1000, 1, 1], [1589, 5, 2], [
        ["Kilwa Kisiwani and Mafia Coast", "كلوة كيسيواني ومافيا", await admUnion(["TZA", ["Lindi", "Mtwara", "Pwani", "Dar es Salaam", "Tanga", "Morogoro", "Ruvuma", "Zanzibar Urban-West", "Zanzibar North", "Zanzibar South and Central", "North Pemba", "South Pemba"]], ["KEN", ["Kwale", "Mombasa", "Kilifi"]])],
        ["Sofala and Angoche Gold Coast", "سفالة وأنغوشي", await admUnion(["MOZ", ["Cabo Delgado", "Nampula", "Zambézia", "Sofala", "Inhambane"]])]
      ], "east_africa_1885");
      let kil_specs = [["KIL4299", 4299, 1650, 1506, 1699], ["OMN2032", 2032, 1800, 1700, 1856]];
      for (let i = 0; i < kil_specs.length; i++) {
        let ks_item = kil_specs[i];
        await emitHist(ks_item[0], ks_item[1], ks_item[2], [ks_item[3], 1, 1], [ks_item[4], 1, 1], [
          ["Mombasa, Pemba and Zanzibar", "مومباسا وزنجبار", await admUnion(["KEN", ["Mombasa", "Kwale", "Kilifi", "Lamu", "Tana River"]], ["TZA", ["Tanga", "Zanzibar Urban-West", "Zanzibar North", "Zanzibar South and Central", "North Pemba", "South Pemba"]])],
          ["Mrima and Kilwa Kisiwani Coast", "مريما وكلوة", await admUnion(["TZA", ["Pwani", "Dar es Salaam", "Lindi", "Mtwara", "Morogoro", "Ruvuma"]], ["MOZ", ["Cabo Delgado"]])]
        ], "east_africa_1885");
      }

      await emitHist("ZIM2446", 2446, 1100, [1001, 1, 1], [1481, 1, 1], [
        ["Great Zimbabwe Core (Masvingo)", "Dzimbabwe (Masvingo)", await admUnion(["ZWE", ["Masvingo", "Midlands", "Matabeleland South", "Bulawayo"]])],
        ["Northern Plateau and Manica", "Mbire neManyika", await admUnion(["ZWE", ["Harare", "Mashonaland East", "Mashonaland Central", "Mashonaland West", "Manicaland", "Matabeleland North"]], ["MOZ", ["Manica", "Sofala"]])]
      ], "southern_africa_1750");
      await emitHist("MUT4025", 4025, 1500, [1431, 1, 1], [1760, 1, 1], [
        ["Dande and Chidima (Zambezi Core)", "Dande naChidima", await admUnion(["ZWE", ["Mashonaland Central", "Mashonaland West", "Mashonaland East", "Harare"]], ["MOZ", ["Tete"]])],
        ["Manyika and Teve", "Manyika naTeve", await admUnion(["ZWE", ["Manicaland"]], ["MOZ", ["Manica", "Sofala"]])],
        ["Guruuswa and Southern Plateau", "Guruuswa", await admUnion(["ZWE", ["Midlands", "Masvingo", "Matabeleland North", "Matabeleland South", "Bulawayo"]], ["BWA", ["North-East District", "Central District"]])]
      ], "southern_africa_1750", { allow_sids: [4025, 4950] });
      await emitHist("ROZ4950", 4950, 1700, [1661, 1, 1], [1867, 1, 1], [
        ["Butua Core (Danamombe and Khami)", "Butua (Guruuswa)", await admUnion(["ZWE", ["Matabeleland North", "Matabeleland South", "Bulawayo", "Midlands"]])],
        ["Masvingo and Eastern Rozwi Vassals", "Rozwi (Mbire naManyika)", await admUnion(["ZWE", ["Masvingo", "Manicaland", "Mashonaland East", "Mashonaland Central", "Mashonaland West", "Harare"]])]
      ], "southern_africa_1750");

      let bar_nw = await admUnion(["ZMB", ["Western", "North-Western"]], ["AGO", ["Moxico", "Cuando Cubango"]]);
      let bulozi_mask = {
        coordinates: [[
          [19.0, -18.6], [20.7, -16.4], [21.15, -15.1], [21.45, -14.35],
          [22.35, -13.95], [23.3, -13.85], [24.4, -14.15], [25.65, -14.4],
          [26.5, -15.0], [26.5, -18.6], [19.0, -18.6]
        ]],
        type: "Polygon"
      };
      await emitHist("BAR4901", 4901, 1750, [1651, 1, 1], [1890, 6, 26], [
        ["Bulozi Core (Lealui and Nalolo)", "Bulozi (Luyana)", await nc.safeClip(bar_nw, bulozi_mask)],
        ["Luvale and Kasempa", "Luvale naKasempa", await nc.safeDiff(bar_nw, bulozi_mask)],
        ["Toka-Leya and Kafue Basin", "Toka-Leya", await admUnion(["ZMB", ["Southern", "Lusaka", "Central", "Copperbelt"]], ["NAM", ["Caprivi", "Kavango"]], ["ZWE", ["Matabeleland North"]])]
      ], "central_africa_1700");
      await emitHist("KAZ5298", 5298, 1800, [1741, 1, 1], [1900, 1, 1], [
        ["Luapula Valley (Lunda ya Kazembe)", "Lunda ya Kazembe", await admUnion(["ZMB", ["Luapula"]])],
        ["Mweru, Tanganyika and Muchinga", "Mweru naMuchinga", await admUnion(["ZMB", ["Northern", "Muchinga", "Central", "Copperbelt"]], ["COD", ["Haut-Katanga", "Tanganyika", "Haut-Lomami"]])]
      ], "southern_africa_1750");
      await emitHist("MOZ4261_E", 4261, 1600, [1506, 1, 1], [1752, 1, 1], [
        ["Capitania de Moçambique (Ilha)", "Capitania de Moçambique", await admUnion(["MOZ", ["Nampula", "Cabo Delgado", "Niassa"]])],
        ["Capitania dos Rios de Sena (Tete)", "Capitania dos Rios de Sena", await admUnion(["MOZ", ["Tete", "Zambézia"]])],
        ["Capitania de Sofala e Inhambane", "Capitania de Sofala e Inhambane", await admUnion(["MOZ", ["Sofala", "Manica", "Inhambane", "Gaza", "Maputo", "Maputo City"]])]
      ], "southern_africa_1750");
    }
  };

  module.exports = colonial_and_hist;
}

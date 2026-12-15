//Import modules
let fs = require("node:fs");
let path = require("node:path");
let shapefile = require("shapefile");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let qh = require(path.resolve(__dirname, "./helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let ROOT_DIR = lib.SVEA_ROOT;
let TABLES = qh.TABLES;

//Exported module
{
  let quipu_post_indep = {
    /**
     * Resolves clean English and Spanish ADM1 names for a given country.
     * @alias quipu_post_indep.lookupAdm1Names
     */
    lookupAdm1Names (arg0_raw, arg1_country, arg2_meta) {
      let nk = qh.stripAccents(qh.fixMojibake(arg0_raw));
      if (nk === "amazonas") nk = `amazonas ${arg1_country.toLowerCase()}`;
      else if (nk === "rio negro" && arg1_country === "URY") nk = "rio negro uy";
      let clean_map = arg2_meta.adm1_clean_map || {};
      if (clean_map[nk]) return [clean_map[nk][0], clean_map[nk][1]];

      let diac_fixes = arg2_meta.spanish_diacritic_fixes || {};
      let clean = qh.cleanSpanishTitle(diac_fixes[arg0_raw] || arg0_raw);
      clean = clean.replace(/Bolivar/g, "Bolívar").replace(/Bio-Bío/g, "Biobío");
      let pfx_pairs = [
        ["Comisaría del ", "Commissariate of "],
        ["Comisaría de ", "Commissariate of "],
        ["Intendencia del ", "Intendancy of "],
        ["Intendencia de ", "Intendancy of "],
        ["Departamento del ", "Department of "],
        ["Departamento de ", "Department of "],
        ["Provincia del ", "Province of "],
        ["Provincia de ", "Province of "],
        ["Territorio Nacional del ", "National Territory of "],
        ["Territorio Nacional de ", "National Territory of "]
      ];
      for (let i = 0; i < pfx_pairs.length; i++) {
        if (clean.startsWith(pfx_pairs[i][0])) {
          let tail = clean.slice(pfx_pairs[i][0].length).trim();
          return [`${pfx_pairs[i][1]}${tail}`, clean];
        }
      }
      if (clean.startsWith("Commissariat of ")) {
        let tail = clean.slice("Commissariat of ".length).trim();
        return [`Commissariate of ${tail}`, `Comisaría de ${tail}`];
      }
      //Return statement
      return [clean, clean];
    },

    /**
     * Extracts non-overlapping post-independence ADM1 across COL, VEN, ECU, PER, BOL, CHL, ARG, URY, FLK.
     * @alias quipu_post_indep.extractPostAdm1
     */
    async extractPostAdm1 (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_ohm_feats, arg6_pan_mask) {
      let gb_dir = path.join(qh.RAW_DIR, "geoboundaries");
      let src_gb = arg3_meta.sources.geoboundaries;
      let src_ohm = arg3_meta.sources.ohm_post;
      let src_con = arg3_meta.sources.conicet_arg;
      let remote_keys = new Set(arg3_meta.remote_polity_keys || []);
      let all_sids = new Set((arg2_idx.polities || []).map(function (p) { return Math.trunc(p.state_id); }));
      let excl_map = {};
      for (let [iso, sids] of Object.entries(qh.COUNTRY_ALLOWED_SIDS)) {
        let ex = new Set(arg4_supp);
        for (let s of all_sids) {
          if (!sids.has(s)) ex.add(s);
        }
        excl_map[iso] = ex;
      }

      let country_masks = {};
      let gb_adm1 = {};
      let iso_specs = [
        ["COL", 1991], ["VEN", 1864], ["ECU", 2007], ["PER", 1980],
        ["BOL", 1938], ["CHL", 2018], ["URY", 1885], ["ARG", 1990]
      ];
      let valp_box = GeosFramework.makeBox(qh.CLIP_VALPARAISO_LON, -60.0, -50.0, 0.0);
      for (let i = 0; i < iso_specs.length; i++) {
        let iso = iso_specs[i][0];
        let mod_yr = iso_specs[i][1];
        let feats = await qh.readGeojsonFeats(path.join(gb_dir, `${iso}_ADM1.geojson`));
        let cleaned = [];
        for (let x = 0; x < feats.length; x++) {
          let raw_nm = (feats[x][0] || {}).shapeName || "";
          let nk = qh.stripAccents(qh.fixMojibake(raw_nm));
          let geom = feats[x][1];
          if (iso === "BOL" && (arg3_meta.excluded_modern_units.bol_adm1 || []).includes(nk)) continue;
          if (iso === "PER" && (arg3_meta.excluded_modern_units.per_adm1 || []).includes(nk)) continue;
          if (iso === "CHL" && nk.includes("valparaiso")) geom = await lib.clipGeom(geom, valp_box);
          let g = await qh.safeUnion([geom]);
          if (g) cleaned.push([raw_nm, nk, g]);
        }
        gb_adm1[iso] = [mod_yr, cleaned];
        country_masks[iso] = await lib.uGeoms(cleaned.map(function (c) { return c[2]; }));
      }

      let conicet_zip = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "subadmin", "raw_sources", "national_hgis", "conicet_arg_1869_2022", "Base_deptos_1869-2022.zip");
      let arg_nks = new Set(gb_adm1.ARG[1].map(function (x) { return x[1]; }));
      if (!arg_nks.has("ciudad autonoma de buenos aires")) {
        let shp_rows = await qh.readZipShpFeats(conicet_zip, "Departamentos_2022_INDEC.shp", "cp1252");
        let caba_geoms = shp_rows.filter(function (pair) { return String((pair[0] || {}).cpr || "").trim() === "02"; }).map(function (pair) { return pair[1]; });
        let caba_union = await qh.safeUnion(caba_geoms);
        if (caba_union) {
          gb_adm1.ARG[1].push(["Ciudad Autónoma de Buenos Aires", "ciudad autonoma de buenos aires", caba_union]);
          country_masks.ARG = await lib.uGeoms([country_masks.ARG, caba_union]);
        }
      }

      let excl_bol_per_nk = new Set((arg3_meta.excluded_modern_units.bol_adm1 || []).concat(arg3_meta.excluded_modern_units.per_adm1 || []));
      let ven_items = {};
      for (let i = 0; i < gb_adm1.VEN[1].length; i++) {
        let item = gb_adm1.VEN[1][i];
        ven_items[item[1]] = [item[0], item[2]];
      }

      for (let [iso, pair] of Object.entries(gb_adm1)) {
        let mod_yr = pair[0];
        let items = pair[1];
        for (let i = 0; i < items.length; i++) {
          let raw_nm = items[i][0];
          let nk = items[i][1];
          let g = items[i][2];
          let [en_nm, es_nm] = this.lookupAdm1Names(raw_nm, iso, arg3_meta);
          let is_isl = remote_keys.has(nk) || nk.includes("nueva esparta") || nk.includes("tierra del fuego") || nk.includes("chiloe") || nk.includes("margarita");
          let allow_rem = Array.from(remote_keys).some(function (rk) { return nk.includes(rk); });
          if (iso === "VEN" && (nk === "la guaira" || nk === "vargas")) {
            await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::${iso}_MOD_ADM1_${qh.slugify(nk)}`, [{
              adm_level: 1, endonym: es_nm, geom: g, name: en_nm, source: src_gb, t_end: lib.ts(2026, 1, 1), t_start: lib.ts(1998, 12, 31)
            }], 1, is_isl, allow_rem, excl_map[iso]);
            continue;
          }
          if (iso === "VEN" && nk === "distrito capital") {
            let varg_g = (ven_items["la guaira"] || ven_items.vargas || [null, null])[1];
            let g_df = varg_g ? (await qh.safeUnion([g, varg_g])) : g;
            await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::${iso}_MOD_ADM1_${qh.slugify(nk)}`, [
              { adm_level: 1, endonym: "Distrito Federal", geom: g_df, name: "Federal District (Caracas)", source: src_gb, t_end: lib.ts(1998, 12, 31), t_start: lib.ts(1864, 4, 22) },
              { adm_level: 1, endonym: es_nm, geom: g, name: en_nm, source: src_gb, t_end: lib.ts(2026, 1, 1), t_start: lib.ts(1998, 12, 31) }
            ], 1, is_isl, allow_rem, excl_map[iso]);
            continue;
          }
          let t0_iv = lib.ts(mod_yr, 1, 1);
          if (iso === "COL" && nk.includes("san andres")) t0_iv = lib.ts(1886, 8, 5);
          else if (iso === "VEN") t0_iv = lib.ts(1864, 4, 22);
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::${iso}_MOD_ADM1_${qh.slugify(nk)}`, [{
            adm_level: 1,
            endonym: es_nm,
            geom: g,
            name: en_nm,
            source: (iso !== "ARG" || !nk.includes("ciudad autonoma")) ? src_gb : `${src_gb}; ${src_con}`,
            t_end: lib.ts(2026, 1, 1),
            t_start: t0_iv
          }], 1, is_isl, allow_rem, excl_map[iso]);
        }
      }

      // 2. CONICET historical Argentine provinces (1869..1990)
      let arg_prov_names = TABLES.arg_prov_names || {};
      let conicet_adm1_eras = [
        ["1869", "Departamentos_1869.shp", [1869, 9, 15], [1895, 5, 10]],
        ["1895", "Departamentos_1895.shp", [1895, 5, 10], [1914, 6, 1]],
        ["1914", "Departamentos_1914.shp", [1914, 6, 1], [1947, 5, 10]],
        ["1947", "Departamentos_1947_2026v2.shp", [1947, 5, 10], [1990, 1, 1]]
      ];
      let terr_pcs = new Set(["22", "26", "34", "42", "54", "58", "62", "78", "94"]);
      let ant_skip = ["antart", "malvin", "atlantico sur", "georgia", "sandwich"];
      for (let e_i = 0; e_i < conicet_adm1_eras.length; e_i++) {
        let era = conicet_adm1_eras[e_i];
        let yr_tag = era[0];
        let by_pc = {};
        let rows = await qh.readZipShpFeats(conicet_zip, era[1], "utf-8");
        for (let i = 0; i < rows.length; i++) {
          let rec = rows[i][0];
          let g = rows[i][1];
          let pc = String(rec.PROV_COD || "").trim().padStart(2, "0");
          let dnm = qh.stripAccents(qh.fixMojibake(rec.DEPTO || ""));
          if (pc === "94" && ant_skip.some(function (k) { return dnm.includes(k); })) continue;
          let terr = String(rec.TERR1947 || "").trim();
          let key_pc = (yr_tag === "1947" && terr && terr.toLowerCase().includes("comodoro")) ? "CR" : pc;
          if (!by_pc[key_pc]) by_pc[key_pc] = [];
          by_pc[key_pc].push(g);
        }
        for (let [pc, gl] of Object.entries(by_pc).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          let g = await qh.safeUnion(gl);
          if (!g) continue;
          let raw_pnm = (pc === "CR") ? "Gobernación Militar de Comodoro Rivadavia" : (arg_prov_names[pc] || `Province ${pc}`);
          if (terr_pcs.has(pc) && (yr_tag === "1869" || yr_tag === "1895" || yr_tag === "1914")) {
            raw_pnm = (raw_pnm !== "Chaco") ? `Territorio Nacional de ${raw_pnm}` : "Territorio Nacional del Chaco";
          }
          let [en_nm, es_nm] = this.lookupAdm1Names(raw_pnm, "ARG", arg3_meta);
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::ARG_CONICET_${yr_tag}_PROV_${pc}`, [{
            adm_level: 1,
            endonym: es_nm,
            geom: g,
            name: en_nm,
            source: src_con,
            t_end: lib.ts(era[3][0], era[3][1], era[3][2]),
            t_start: lib.ts(era[2][0], era[2][1], era[2][2])
          }], 1, (pc === "94" && yr_tag !== "1869"), false, excl_map.ARG);
        }
      }

      // 3. IPUMS Chile 1960 & 1982 ADM1
      let ipums_dir = path.join(qh.RAW_DIR, "national_hgis", "ipums_international");
      let src_ipcl = arg3_meta.sources.ipums_chl;
      let cl1960_by_nm = {};
      let cl60_rows = await qh.readZipShpFeats(path.join(ipums_dir, "geo1_cl1960.zip"), "geo1_cl1960", "latin1");
      for (let i = 0; i < cl60_rows.length; i++) {
        let anm = qh.fixMojibake(cl60_rows[i][0].ADMIN_NAME || "");
        if (anm.toLowerCase().includes("water")) continue;
        if (!cl1960_by_nm[anm]) cl1960_by_nm[anm] = [];
        cl1960_by_nm[anm].push(cl60_rows[i][1]);
      }
      for (let [anm, gl] of Object.entries(cl1960_by_nm).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let g = await qh.safeUnion(gl);
        if (!g) continue;
        let nk = qh.stripAccents(anm);
        let [en_nm, es_nm] = this.lookupAdm1Names(anm, "CHL", arg3_meta);
        if (nk === "tarapaca") {
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, "QUIPU::PER_TARAPACA_PRE1883", [{
            adm_level: 1, endonym: "Departamento de Tarapacá", geom: g, name: "Tarapacá (Peru)", source: src_ipcl, t_end: lib.ts(1883, 10, 20), t_start: lib.ts(1825, 1, 1)
          }], 1, false, false, excl_map.PER);
        } else if (nk === "antofagasta") {
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, "QUIPU::BOL_LITORAL_PRE1884", [{
            adm_level: 1, endonym: "Departamento del Litoral", geom: g, name: "Litoral", source: src_ipcl, t_end: lib.ts(1884, 4, 4), t_start: lib.ts(1825, 8, 6)
          }], 1, false, false, excl_map.BOL);
        }
        let g_cl = await lib.clipGeom(g, valp_box);
        if (g_cl) {
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::CHL1960_${qh.slugify(nk)}`, [{
            adm_level: 1, endonym: es_nm, geom: g_cl, name: en_nm, source: src_ipcl, t_end: lib.ts(1974, 7, 13), t_start: lib.ts(1928, 1, 1)
          }], 1, (nk.includes("valparaiso") || nk.includes("chiloe")), nk.includes("valparaiso"), excl_map.CHL);
        }
      }

      let chl_by_nk = {};
      for (let i = 0; i < gb_adm1.CHL[1].length; i++) {
        let item = gb_adm1.CHL[1][i];
        chl_by_nk[item[1]] = [item[0], item[2]];
      }
      let biobio_pre2018 = (chl_by_nk["region de nuble"] && chl_by_nk["region del biobio"])
        ? (await qh.safeUnion([chl_by_nk["region del biobio"][1], chl_by_nk["region de nuble"][1]]))
        : null;
      for (let [nk, pair] of Object.entries(chl_by_nk)) {
        if (nk === "region de nuble") continue;
        let g_use = (nk === "region del biobio" && biobio_pre2018) ? biobio_pre2018 : pair[1];
        let [en_nm, es_nm] = this.lookupAdm1Names(pair[0], "CHL", arg3_meta);
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::CHL1974_${qh.slugify(nk)}`, [{
          adm_level: 1, endonym: es_nm, geom: g_use, name: en_nm, source: `${src_ipcl}; ${src_gb}`, t_end: lib.ts(2018, 1, 1), t_start: lib.ts(1974, 7, 13)
        }], 1, nk.includes("valparaiso"), nk.includes("valparaiso"), excl_map.CHL);
      }

      // 4. OHM Historical post-1820 ADM1
      let country_handover = {};
      for (let [iso, pair] of Object.entries(gb_adm1)) country_handover[iso] = pair[0];
      country_handover.CHL = 1928;
      country_handover.ARG = 1869;
      let dispute_terms = ["dispute", "claimed", "claim", "neutral territory", "beneficios mutuos", "patagonia colonial", "falkland islands dependencies", "gobernacion militar de islas malvinas", "cisplatina"];
      let ohm_grouped = {};
      let seen_ohm_post = new Set();
      let panama_box = GeosFramework.makeBox(-83.5, 6.8, -77.15, 9.8);
      let t_pan_end = lib.ts(1903, 11, 3);
      let t_col_1915 = lib.ts(1915, 1, 1);
      let defacto_1900_col = await qh.loadDefactoSaMask(arg2_idx, lib.ts(1900, 7, 1), new Set([6747]));
      if (defacto_1900_col) {
        defacto_1900_col = await lib.diffGeom(await lib.clipGeom(defacto_1900_col, GeosFramework.makeBox(-80.0, -4.6, -66.0, 13.0)), arg6_pan_mask);
      }
      let pan_nks = new Set(["istmo", "estado de panama", "panama"]);

      for (let i = 0; i < arg5_ohm_feats.length; i++) {
        let props = arg5_ohm_feats[i][0];
        let geom = arg5_ohm_feats[i][1];
        if (String(props.admin_level || "") !== "4") continue;
        let nm = String(props.name || "").trim();
        let nk = qh.stripAccents(nm);
        if (!nm || dispute_terms.some(function (dt) { return nk.includes(dt); })) continue;
        let st_s = String(props.start_date || "").trim();
        let en_s = String(props.end_date || "").trim();
        let cp = await GeosFramework.centroid(geom);
        let dedup_k = `${nk}|${st_s}|${en_s}|${cp ? cp[0].toFixed(1) : "0"}|${cp ? cp[1].toFixed(1) : "0"}`;
        if (seen_ohm_post.has(dedup_k)) continue;
        seen_ohm_post.add(dedup_k);
        let m_yr = /^(\d{4})/.exec(st_s);
        if (!m_yr) continue;
        let y0 = Math.trunc(Number(m_yr[1]));
        if (y0 < 1815) continue;
        let ts0 = qh.parseOhmDate(st_s, y0, false);
        let ts1 = qh.parseOhmDate(props.end_date, 2026, true);
        if (ts1 <= ts0) continue;

        if (pan_nks.has(nk) && ts0 < t_pan_end && (await GeosFramework.intersects(geom, panama_box))) {
          ts0 = Math.max(ts0, lib.ts(1830, 5, 19));
          ts1 = Math.min(ts1, t_pan_end);
          if (nk === "estado de panama") ts1 = Math.min(ts1, lib.ts(1886, 8, 5));
          if (ts1 <= ts0) continue;
          let g_clip = await qh.safeUnion([geom]);
          if (g_clip && qh.geomAreaSync(g_clip) >= 0.002) {
            if (!ohm_grouped["COL|panama col"]) ohm_grouped["COL|panama col"] = [];
            ohm_grouped["COL|panama col"].push([ts0, ts1, "Panamá", g_clip]);
          }
          continue;
        }

        let best_iso = null;
        let best_frac = 0.0;
        let g_area = Math.max(qh.geomAreaSync(geom), 1e-9);
        for (let [iso, cmask] of Object.entries(country_masks)) {
          if (!cmask || !(await GeosFramework.intersects(geom, cmask))) continue;
          let inter = await lib.clipGeom(geom, cmask);
          let ov = inter ? (qh.geomAreaSync(inter)/g_area) : 0.0;
          if (ov > best_frac) {
            best_frac = ov;
            best_iso = iso;
          }
        }
        if (!best_iso || best_frac < 0.25 || best_iso === "ARG") continue;
        let handoff_ts = (best_iso === "VEN") ? lib.ts(1864, 4, 22) : lib.ts(country_handover[best_iso], 1, 1);
        if (best_iso === "COL" || best_iso === "VEN" || best_iso === "ECU") ts0 = Math.max(ts0, lib.ts(1830, 5, 19));
        else if (best_iso === "URY") ts0 = Math.max(ts0, lib.ts(1828, 8, 27));
        ts1 = Math.min(ts1, handoff_ts);
        if (ts1 <= ts0) continue;
        if ((best_iso === "PER" || best_iso === "BOL") && excl_bol_per_nk.has(nk)) continue;
        if (best_iso === "CHL" && nk === "litoral") continue;
        let col_mask = (best_iso === "COL" && ts1 <= t_col_1915 && defacto_1900_col) ? defacto_1900_col : country_masks[best_iso];
        let g_clip = await qh.safeUnion([await lib.clipGeom(geom, col_mask)]);
        if (!g_clip || qh.geomAreaSync(g_clip) < 0.002) continue;
        let gkey = `${best_iso}|${nk}`;
        if (!ohm_grouped[gkey]) ohm_grouped[gkey] = [];
        ohm_grouped[gkey].push([ts0, ts1, nm, g_clip]);
      }

      // Bridge Colombia 1886..1915 OHM gap
      let t_1886 = lib.ts(1886, 8, 5);
      let t_1910 = lib.ts(1910, 1, 1);
      let col_post1904_splits = [];
      let col_dept_succ_ts = {};
      let col_skip_nks = new Set([
        "departamento de antioquia", "departamento de bolivar", "departamento de boyaca",
        "departamento de cauca", "departamento de cundinamarca", "departamento de magdalena",
        "departamento de santander", "departamento de tolima", "panama col"
      ]);
      for (let [gkey, it_list] of Object.entries(ohm_grouped)) {
        let sep = gkey.indexOf("|");
        if (gkey.slice(0, sep) !== "COL") continue;
        let nk_k = gkey.slice(sep + 1);
        if (col_skip_nks.has(nk_k)) continue;
        let sorted_its = it_list.slice().sort(function (a, b) { return a[0] - b[0]; });
        let t_first = sorted_its[0][0];
        if (lib.uf_time.tsToDate(t_first)[0] >= 1905) {
          col_post1904_splits.push([t_first, sorted_its[0][3]]);
          col_dept_succ_ts[nk_k] = t_first;
        }
      }

      let other_1886_nks = new Set([
        "departamento de antioquia", "departamento de bolivar", "departamento de boyaca",
        "departamento de cauca", "departamento de cundinamarca", "departamento de magdalena", "departamento de tolima"
      ]);
      let other_1886 = [];
      for (let [gkey, its] of Object.entries(ohm_grouped)) {
        let sep = gkey.indexOf("|");
        if (gkey.slice(0, sep) === "COL" && other_1886_nks.has(gkey.slice(sep + 1))) {
          for (let i = 0; i < its.length; i++) other_1886.push(its[i][3]);
        }
      }
      let other_1886_u = other_1886.length > 0 ? (await lib.uGeoms(other_1886)) : null;
      let bridge_specs = TABLES.bridge_specs || [];
      for (let i = 0; i < bridge_specs.length; i++) {
        let dep_k = bridge_specs[i][0];
        let succ_k = bridge_specs[i][1];
        let gk = `COL|${dep_k}`;
        if (!ohm_grouped[gk]) continue;
        let its = ohm_grouped[gk].slice().sort(function (a, b) { return a[0] - b[0]; });
        let last = its[its.length - 1];
        let last_ts1 = last[1];
        let last_nm = last[2];
        let last_g = last[3];
        let succ_ts = col_dept_succ_ts[succ_k] || t_1910;
        if (dep_k === "departamento de santander" && last_ts1 < t_1886) {
          let g_s86 = other_1886_u ? (await qh.safeUnion([await lib.diffGeom(last_g, other_1886_u)])) : last_g;
          if (g_s86 && qh.geomAreaSync(g_s86) > 0.01) {
            ohm_grouped[gk].push([last_ts1, t_1886, last_nm, g_s86]);
            last_ts1 = t_1886;
            last_g = g_s86;
          }
        }
        if (last_ts1 < succ_ts) {
          let cuts_set = new Set([last_ts1, succ_ts]);
          for (let x = 0; x < col_post1904_splits.length; x++) {
            let ts_sp = col_post1904_splits[x][0];
            if (last_ts1 < ts_sp && ts_sp < succ_ts) cuts_set.add(ts_sp);
          }
          let cuts = Array.from(cuts_set).sort(function (a, b) { return a - b; });
          for (let ci = 0; ci < cuts.length - 1; ci++) {
            let ca = cuts[ci];
            let cb = cuts[ci + 1];
            let active_children = col_post1904_splits.filter(function (sp) { return sp[0] <= ca; }).map(function (sp) { return sp[1]; });
            let g_rem = active_children.length > 0 ? (await qh.safeUnion([await lib.diffGeom(last_g, await lib.uGeoms(active_children))])) : last_g;
            if (g_rem && qh.geomAreaSync(g_rem) > 0.02) ohm_grouped[gk].push([ca, cb, last_nm, g_rem]);
          }
        }
      }

      let t_1830_ngr = lib.ts(1830, 5, 19);
      let col_early_states = [];
      for (let i = 0; i < Math.min(7, bridge_specs.length); i++) {
        let gk = `COL|${bridge_specs[i][0]}`;
        if (ohm_grouped[gk]) {
          let first_it = ohm_grouped[gk].slice().sort(function (a, b) { return a[0] - b[0]; })[0];
          col_early_states.push([bridge_specs[i][0], first_it[0], first_it[2], first_it[3]]);
        }
      }
      for (let i = 0; i < col_early_states.length; i++) {
        let ces = col_early_states[i];
        let dep_k = ces[0];
        let t_first = ces[1];
        if (t_first > t_1830_ngr) {
          let cuts_s = new Set([t_1830_ngr, t_first]);
          for (let x = 0; x < col_early_states.length; x++) {
            let tf = col_early_states[x][1];
            if (t_1830_ngr < tf && tf < t_first) cuts_s.add(tf);
          }
          let cuts_e = Array.from(cuts_s).sort(function (a, b) { return a - b; });
          for (let ci = 0; ci < cuts_e.length - 1; ci++) {
            let ca = cuts_e[ci];
            let cb = cuts_e[ci + 1];
            let act_other = col_early_states.filter(function (o) { return o[0] !== dep_k && o[1] <= ca; }).map(function (o) { return o[3]; });
            let g_e = act_other.length > 0 ? (await qh.safeUnion([await lib.diffGeom(ces[3], await lib.uGeoms(act_other))])) : ces[3];
            if (g_e && qh.geomAreaSync(g_e) > 0.02) ohm_grouped[`COL|${dep_k}`].push([ca, cb, ces[2], g_e]);
          }
        }
      }

      let t_ven_end = lib.ts(1864, 4, 22);
      let ven_guay_parts = gb_adm1.VEN[1].filter(function (x) { return x[1] === "bolivar" || x[1] === "delta amacuro"; }).map(function (x) { return x[2]; });
      if (ven_guay_parts.length > 0) {
        let g_guay = await qh.safeUnion(ven_guay_parts);
        if (g_guay && qh.geomAreaSync(g_guay) > 0.05) {
          if (!ohm_grouped["VEN|guayana"]) ohm_grouped["VEN|guayana"] = [];
          ohm_grouped["VEN|guayana"].push([t_1830_ngr, t_ven_end, "Guayana", g_guay]);
        }
      }

      let gb_per_map = {};
      for (let i = 0; i < gb_adm1.PER[1].length; i++) gb_per_map[gb_adm1.PER[1][i][1]] = gb_adm1.PER[1][i][2];
      let per_folds = [
        ["la libertad", [
          ["cajamarca", lib.ts(1825, 4, 26), lib.ts(1855, 2, 11)],
          ["piura", lib.ts(1825, 4, 26), lib.ts(1861, 3, 30)],
          ["tumbes", lib.ts(1825, 4, 26), lib.ts(1861, 3, 30)],
          ["lambayeque", lib.ts(1825, 4, 26), lib.ts(1874, 11, 1)]
        ]],
        ["piura", [["tumbes", lib.ts(1861, 3, 30), lib.ts(1942, 11, 25)]]],
        ["lima", [["ica", lib.ts(1825, 4, 26), lib.ts(1866, 1, 30)]]],
        ["junin", [
          ["huanuco", lib.ts(1825, 4, 26), lib.ts(1869, 1, 24)],
          ["pasco", lib.ts(1825, 4, 26), lib.ts(1944, 4, 27)]
        ]]
      ];
      for (let i = 0; i < per_folds.length; i++) {
        let par_nk = per_folds[i][0];
        let dep_specs = per_folds[i][1];
        let gk = `PER|${par_nk}`;
        if (!ohm_grouped[gk]) continue;
        let par_items = ohm_grouped[gk].slice().sort(function (a, b) { return a[0] - b[0]; });
        let extra_cuts = new Set();
        for (let x = 0; x < dep_specs.length; x++) {
          extra_cuts.add(dep_specs[x][1]);
          extra_cuts.add(dep_specs[x][2]);
        }
        let new_par_items = [];
        for (let x = 0; x < par_items.length; x++) {
          let ts0_p = par_items[x][0];
          let ts1_p = par_items[x][1];
          let nm_p = par_items[x][2];
          let g_p = par_items[x][3];
          let sub_s = new Set([ts0_p, ts1_p]);
          for (let c of extra_cuts) {
            if (ts0_p < c && c < ts1_p) sub_s.add(c);
          }
          let sub_cuts = Array.from(sub_s).sort(function (a, b) { return a - b; });
          for (let ci = 0; ci < sub_cuts.length - 1; ci++) {
            let ca = sub_cuts[ci];
            let cb = sub_cuts[ci + 1];
            let extras = dep_specs.filter(function (ds) { return gb_per_map[ds[0]] && ds[1] <= ca && ca < ds[2]; }).map(function (ds) { return gb_per_map[ds[0]]; });
            let g_comb = g_p;
            if (extras.length > 0) {
              let other_per = [];
              for (let [ok, oits] of Object.entries(ohm_grouped)) {
                let o_sep = ok.indexOf("|");
                if (ok.slice(0, o_sep) === "PER" && ok.slice(o_sep + 1) !== par_nk) {
                  for (let oi = 0; oi < oits.length; oi++) {
                    if (oits[oi][0] < cb && oits[oi][1] > ca) other_per.push(oits[oi][3]);
                  }
                }
              }
              let ex_u = await lib.uGeoms(extras);
              if (other_per.length > 0 && ex_u) ex_u = await lib.diffGeom(ex_u, await lib.uGeoms(other_per));
              if (ex_u) g_comb = await qh.safeUnion([g_p, ex_u]);
            }
            if (g_comb && qh.geomAreaSync(g_comb) > 0.01) new_par_items.push([ca, cb, nm_p, g_comb]);
          }
        }
        ohm_grouped[gk] = new_par_items;
      }

      for (let [gkey, items] of Object.entries(ohm_grouped).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (items.length === 0) continue;
        let sep = gkey.indexOf("|");
        let iso = gkey.slice(0, sep);
        let nk = gkey.slice(sep + 1);
        items.sort(function (a, b) { return a[0] - b[0]; });
        let [en_nm, es_nm] = this.lookupAdm1Names(items[0][2], iso, arg3_meta);
        let split_k = null;
        if (iso === "ECU" && nk === "oriente") split_k = arg3_meta.preta_split_keys.ecu_oriente;
        else if (iso === "ECU" && nk === "napo pastaza") split_k = arg3_meta.preta_split_keys.ecu_napo_pastaza;
        else if (iso === "ECU" && nk === "santiago zamora") split_k = arg3_meta.preta_split_keys.ecu_santiago_zamora;
        else if (iso === "PER" && (nk === "cusco" || nk === "cuzco")) {
          let t_1912 = lib.ts(1912, 12, 26);
          let pre_ivs = [];
          let post_ivs = [];
          for (let i = 0; i < items.length; i++) {
            let it = items[i];
            if (it[0] < t_1912) pre_ivs.push({ adm_level: 1, endonym: es_nm, geom: it[3], name: en_nm, source: src_ohm, t_end: Math.min(it[1], t_1912), t_start: it[0] });
            if (it[1] > t_1912) post_ivs.push({ adm_level: 1, endonym: es_nm, geom: it[3], name: en_nm, source: src_ohm, t_end: it[1], t_start: Math.max(it[0], t_1912) });
          }
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, "QUIPU::PER_OHM_CUSCO_PRE1912", pre_ivs, 1, false, false, excl_map.PER, arg3_meta.preta_split_keys.per_cusco);
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, "QUIPU::PER_OHM_CUSCO_POST1912", post_ivs, 1, false, false, excl_map.PER);
          continue;
        }
        let ivs = [];
        for (let i = 0; i < items.length; i++) {
          let ts0 = items[i][0];
          let ts1 = items[i][1];
          if (ivs.length > 0 && ts0 < ivs[ivs.length - 1].t_end) ts0 = ivs[ivs.length - 1].t_end;
          if (ts1 > ts0) ivs.push({ adm_level: 1, endonym: es_nm, geom: items[i][3], name: en_nm, source: src_ohm, t_end: ts1, t_start: ts0 });
        }
        let is_isl = remote_keys.has(nk) || nk.includes("nueva esparta") || nk.includes("chiloe");
        let allow_rem = Array.from(remote_keys).some(function (rk) { return nk.includes(rk); });
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::${iso}_OHM_${qh.slugify(nk)}`, ivs, 1, is_isl, allow_rem, excl_map[iso], split_k);
      }

      // 5. Falkland Islands
      let flk_path = path.join(gb_dir, "FLK_ADM0.geojson");
      if (fs.existsSync(flk_path)) {
        let flk_feats = await qh.readGeojsonFeats(flk_path);
        let flk_raw = await qh.safeUnion(flk_feats.map(function (x) { return x[1]; }));
        if (flk_raw) {
          let src_flk = arg3_meta.sources.flk_sgs;
          let excl_flk = new Set(arg4_supp);
          for (let s of all_sids) {
            if (s !== 4191 && s !== 5920 && s !== 6213) excl_flk.add(s);
          }
          for (let [fk_key, fk_cfg] of Object.entries(arg3_meta.falkland_divisions)) {
            let fg = await qh.safeUnion([await lib.clipGeom(flk_raw, GeosFramework.makeBox(fk_cfg.lon_min, -53.5, fk_cfg.lon_max, -50.5))]);
            if (fg && qh.geomAreaSync(fg) > 0.01) {
              await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::FLK_ADM1_${qh.slugify(fk_key)}`, [{
                adm_level: 1, endonym: fk_cfg.endonym, geom: fg, name: fk_cfg.name, source: src_flk, t_end: lib.ts(2026, 1, 1), t_start: lib.ts(1800, 1, 1)
              }], 1, true, true, excl_flk);
            }
          }
        }
      }

      //Return statement
      return country_masks;
    },

    /**
     * Extracts CONICET Argentina (1869-2026), IPUMS Chile (1960-1974), and geoBoundaries ADM2.
     * @alias quipu_post_indep.extractPostAdm2
     */
    async extractPostAdm2 (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_masks) {
      let gb_dir = path.join(qh.RAW_DIR, "geoboundaries");
      let src_gb = arg3_meta.sources.geoboundaries;
      let src_con = arg3_meta.sources.conicet_arg;
      let src_ipcl = arg3_meta.sources.ipums_chl;
      let all_sids = new Set((arg2_idx.polities || []).map(function (p) { return Math.trunc(p.state_id); }));
      let excl_map = {};
      for (let [iso, sids] of Object.entries(qh.COUNTRY_ALLOWED_SIDS)) {
        let ex = new Set(arg4_supp);
        for (let s of all_sids) {
          if (!sids.has(s)) ex.add(s);
        }
        excl_map[iso] = ex;
      }

      let conicet_zip = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "subadmin", "raw_sources", "national_hgis", "conicet_arg_1869_2022", "Base_deptos_1869-2022.zip");
      let arg_prov_labels = TABLES.arg_prov_labels || {};
      let conicet_regimes = TABLES.conicet_regimes || [];
      let ant_skip = ["antart", "malvin", "atlantico sur", "georgia", "sandwich"];
      for (let i = 0; i < conicet_regimes.length; i++) {
        let reg_item = conicet_regimes[i];
        let yr_tag = reg_item[0];
        let d0 = reg_item[2];
        let d1 = reg_item[3];
        let grouped = {};
        let rows = await qh.readZipShpFeats(conicet_zip, reg_item[1], "utf-8");
        for (let x = 0; x < rows.length; x++) {
          let rec = rows[x][0];
          let pc = String(rec.PROV_COD || "").trim().padStart(2, "0");
          let raw_nm = String(rec.DEPTO || "").trim();
          let nk = qh.stripAccents(qh.fixMojibake(raw_nm));
          if (!nk || (pc === "94" && ant_skip.some(function (k) { return nk.includes(k); }))) continue;
          let gkey = `${pc}|${raw_nm}`;
          if (!grouped[gkey]) grouped[gkey] = [];
          grouped[gkey].push(rows[x][1]);
        }
        for (let [gkey, gl] of Object.entries(grouped).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          let sep = gkey.indexOf("|");
          let pc = gkey.slice(0, sep);
          let raw_nm = gkey.slice(sep + 1);
          let g = await qh.safeUnion(gl);
          if (!g) continue;
          let [en_nm, es_nm] = qh.resolveConicetName(raw_nm, pc, arg_prov_labels[pc] || "Argentina", arg3_meta);
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::ARG_CONICET_${yr_tag}_${pc}_${qh.slugify(en_nm)}`, [{
            adm_level: 2,
            endonym: es_nm,
            geom: g,
            name: en_nm,
            source: src_con,
            t_end: lib.ts(d1[0], d1[1], d1[2]),
            t_start: lib.ts(d0[0], d0[1], d0[2])
          }], 2, (pc === "94" && yr_tag !== "1869"), false, excl_map.ARG);
        }
      }

      let ipums_dir = path.join(qh.RAW_DIR, "national_hgis", "ipums_international");
      let valp_box = GeosFramework.makeBox(qh.CLIP_VALPARAISO_LON, -60.0, -50.0, 0.0);
      let ip_specs = [
        ["geo2_cl1960.zip", "1960", [1960, 1, 1], [1970, 1, 1]],
        ["geo2_cl1970.zip", "1970", [1970, 1, 1], [1974, 7, 13]]
      ];
      for (let i = 0; i < ip_specs.length; i++) {
        let sp = ip_specs[i];
        let cl_by_nm = {};
        let rows = await qh.readZipShpFeats(path.join(ipums_dir, sp[0]), sp[0].slice(0, -4), "latin1");
        for (let x = 0; x < rows.length; x++) {
          let nm = qh.fixMojibake(rows[x][0].ADMIN_NAME || "");
          if (!nm || nm.toLowerCase().includes("water") || qh.stripAccents(nm).includes("pascua")) continue;
          if (!cl_by_nm[nm]) cl_by_nm[nm] = [];
          cl_by_nm[nm].push(rows[x][1]);
        }
        for (let [nm, gl] of Object.entries(cl_by_nm).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          let clipped = [];
          for (let x = 0; x < gl.length; x++) {
            let cg = await lib.clipGeom(gl[x], valp_box);
            if (cg) clipped.push(cg);
          }
          let g = await qh.safeUnion(clipped);
          if (!g) continue;
          let [en_nm, es_nm] = qh.resolveAdm2Name(nm, arg3_meta);
          let nk_nm = qh.stripAccents(nm);
          let is_rem = nk_nm.includes("valparaiso");
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::CHL_IPUMS_${sp[1]}_${qh.slugify(en_nm)}`, [{
            adm_level: 2,
            endonym: es_nm,
            geom: g,
            name: en_nm,
            source: src_ipcl,
            t_end: lib.ts(sp[3][0], sp[3][1], sp[3][2]),
            t_start: lib.ts(sp[2][0], sp[2][1], sp[2][2])
          }], 2, is_rem || nk_nm.includes("chiloe"), is_rem, excl_map.CHL);
        }
      }

      let mod2_specs = [["BOL", 1960], ["CHL", 1974], ["COL", 1964], ["ECU", 1962], ["PER", 1961], ["URY", 2010], ["VEN", 1961]];
      let rem_k_list = ["galapagos", "san andres", "providencia", "valparaiso", "dependencias", "isabela", "santa cruz", "san cristobal"];
      for (let i = 0; i < mod2_specs.length; i++) {
        let iso = mod2_specs[i][0];
        let mod_yr = mod2_specs[i][1];
        let cmask = arg5_masks[iso];
        let feats = await qh.readGeojsonFeats(path.join(gb_dir, `${iso}_ADM2.geojson`));
        let excl_list = new Set((arg3_meta.excluded_modern_units || {})[`${iso.toLowerCase()}_adm2`] || []);
        let seen_uids = {};
        for (let x = 0; x < feats.length; x++) {
          let raw_nm = (feats[x][0] || {}).shapeName || "";
          let nk = qh.stripAccents(qh.fixMojibake(raw_nm));
          if (!nk || excl_list.has(nk)) continue;
          let geom = feats[x][1];
          if (nk.includes("valparaiso") && iso === "CHL") geom = await lib.clipGeom(geom, valp_box);
          if (!geom || !(await GeosFramework.intersects(geom, cmask))) continue;
          let inter = await lib.clipGeom(geom, cmask);
          let ov = inter ? (qh.geomAreaSync(inter)/Math.max(qh.geomAreaSync(geom), 1e-9)) : 0.0;
          if (ov < 0.45) continue;
          let g = await qh.safeUnion([(iso === "BOL" || iso === "PER" || iso === "VEN") ? inter : geom]);
          if (!g) continue;
          let [en_nm, es_nm] = qh.resolveAdm2Name(raw_nm, arg3_meta);
          let base_uid = `QUIPU::${iso}_MOD_ADM2_${qh.slugify(en_nm)}`;
          seen_uids[base_uid] = (seen_uids[base_uid] || 0) + 1;
          let uid = (seen_uids[base_uid] === 1) ? base_uid : `${base_uid}_${seen_uids[base_uid]}`;
          let cp = await GeosFramework.centroid(g);
          let cx = cp ? cp[0] : 0.0;
          let cy = cp ? cp[1] : 0.0;
          let is_rem = rem_k_list.some(function (rk) { return nk.includes(rk); })
            && (iso === "ECU" || iso === "COL" || iso === "CHL" || iso === "VEN")
            && !(iso === "ECU" && nk.includes("santa cruz") && cx > -85.0);
          if (iso === "ECU" && cx < -85.0) is_rem = true;
          if (iso === "COL" && cx < -79.5 && cy > 11.0) is_rem = true;
          if (iso === "CHL" && nk.includes("valparaiso")) is_rem = true;
          let is_isl = is_rem || nk.includes("chiloe") || nk.includes("nueva esparta");
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, uid, [{
            adm_level: 2, endonym: es_nm, geom: g, name: en_nm, source: src_gb, t_end: lib.ts(2026, 1, 1), t_start: lib.ts(mod_yr, 1, 1)
          }], 2, is_isl, is_rem, excl_map[iso]);
        }
      }
    },

    /**
     * Extracts modern ADM3 divisions across Peru, Ecuador, Venezuela, Chile, Western Bolivia, and Argentina.
     * @alias quipu_post_indep.extractPostAdm3
     */
    async extractPostAdm3 (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_masks) {
      let all_sids = new Set((arg2_idx.polities || []).map(function (p) { return Math.trunc(p.state_id); }));
      let excl_map = {};
      for (let [iso, sids] of Object.entries(qh.COUNTRY_ALLOWED_SIDS)) {
        let ex = new Set(arg4_supp);
        for (let s of all_sids) {
          if (!sids.has(s)) ex.add(s);
        }
        excl_map[iso] = ex;
      }

      let fastEmitModern = async function (arg_iso, arg_uid, arg_geom, arg_en, arg_es, arg_d0, opts) {
        let o = opts || {};
        let simp = (o.simp !== undefined) ? o.simp : 0.002;
        let g_use = await lib.repairGeom(arg_geom);
        if (!g_use) return;
        if (simp > 0.0 && qh.geomAreaSync(g_use) > 0.0005) {
          let gs = await lib.repairGeom(await GeosFramework.simplify(g_use, simp, true));
          if (gs) g_use = gs;
        }
        g_use = await qh.safeUnion([g_use]);
        if (!g_use) return;
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, arg_uid, [{
          adm_level: 3,
          endonym: arg_es,
          geom: g_use,
          name: arg_en,
          source: o.src || "",
          t_end: lib.ts(2026, 1, 1),
          t_start: lib.ts(arg_d0[0], arg_d0[1], arg_d0[2])
        }], 3, Boolean(o.is_isl), Boolean(o.allow_rem), excl_map[arg_iso]);
      };

      // 1. Peru Distritos
      let per_zip = path.join(qh.RAW_DIR, "hdx_cod_ab", "per_admin_boundaries.geojson.zip");
      let preta_per = new Set((arg3_meta.excluded_modern_units || {}).per_adm1 || []);
      let src_per3 = arg3_meta.sources.inei_peru_adm3;
      if (fs.existsSync(per_zip)) {
        let z = lib.openZip(per_zip);
        let per3 = JSON.parse(z.readAsText("per_admin3.geojson")).features || [];
        for (let i = 0; i < per3.length; i++) {
          let ft = per3[i];
          let p = ft.properties || {};
          if (preta_per.has(qh.stripAccents(p.adm1_name || ""))) continue;
          let g = await lib.repairGeom(ft.geometry);
          if (!g || !(await GeosFramework.intersects(g, arg5_masks.PER))) continue;
          let pc = String(p.adm3_pcode || "").trim();
          let raw_nm = qh.cleanSpanishTitle(p.adm3_name || "");
          let [en_nm, es_nm] = qh.resolveAdm2Name(raw_nm, arg3_meta);
          await fastEmitModern("PER", `QUIPU::PER_ADM3_${pc}`, await lib.clipGeom(g, arg5_masks.PER), en_nm, es_nm, [1961, 1, 1], { src: src_per3 });
        }
      }

      // 2. Ecuador Parroquias
      let ecu_zip = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "settlements", "sources", "raw", "nso_ecuador", "ecu_adm_2024.zip");
      let src_ecu3 = arg3_meta.sources.inec_ecuador_adm3;
      if (fs.existsSync(ecu_zip)) {
        let rows = await qh.readZipShpFeats(ecu_zip, "adm3", "utf-8");
        for (let i = 0; i < rows.length; i++) {
          let rec = rows[i][0];
          let g = rows[i][1];
          let pc = String(rec.ADM3_PCODE || "").trim();
          let raw_nm = qh.cleanSpanishTitle(rec.ADM3_ES || "");
          let prov_nk = qh.stripAccents(rec.ADM1_ES || "");
          let [en_nm, es_nm] = qh.resolveAdm2Name(raw_nm, arg3_meta);
          let cp = await GeosFramework.centroid(g);
          let is_rem = prov_nk.includes("galapagos") || (cp && cp[0] < -85.0);
          await fastEmitModern("ECU", `QUIPU::ECU_ADM3_${pc}`, g, en_nm, es_nm, [1990, 1, 1], { allow_rem: is_rem, is_isl: is_rem, src: src_ecu3 });
        }
      }

      // 3. Venezuela Parroquias
      let ven_zip = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "settlements", "sources", "raw", "nso_venezuela", "ven_adm_boundaries.geojson.zip");
      let src_ven3 = arg3_meta.sources.ine_ven_adm3;
      if (fs.existsSync(ven_zip)) {
        let z = lib.openZip(ven_zip);
        let vn = z.getEntries().find(function (e) { return e.entryName.includes("admin3"); }).entryName;
        let ven3 = JSON.parse(z.readAsText(vn)).features || [];
        for (let i = 0; i < ven3.length; i++) {
          let ft = ven3[i];
          let p = ft.properties || {};
          let g = await lib.repairGeom(ft.geometry);
          if (!g || !(await GeosFramework.intersects(g, arg5_masks.VEN))) continue;
          let g_clip = await lib.clipGeom(g, arg5_masks.VEN);
          if (!g_clip || (qh.geomAreaSync(g_clip)/Math.max(qh.geomAreaSync(g), 1e-9)) < 0.45) continue;
          let pc = String(p.adm3_pcode || "").trim();
          let raw_nm = qh.cleanSpanishTitle(p.adm3_name || "");
          let adm1_nk = qh.stripAccents(p.adm1_name || "");
          let [en_nm, es_nm] = qh.resolveAdm2Name(raw_nm, arg3_meta);
          let is_rem = adm1_nk.includes("dependencias federales");
          let is_isl = is_rem || adm1_nk.includes("nueva esparta");
          await fastEmitModern("VEN", `QUIPU::VEN_ADM3_${pc}`, g_clip, en_nm, es_nm, [1989, 1, 1], { allow_rem: is_rem, is_isl: is_isl, src: src_ven3 });
        }
      }

      // 4. Chile Comunas
      let chl_zip = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "settlements", "sources", "raw", "nso_chile", "chl_admin_boundaries.geojson.zip");
      let src_chl3 = arg3_meta.sources.ine_chl_adm3;
      let valp_box = GeosFramework.makeBox(qh.CLIP_VALPARAISO_LON, -60.0, -50.0, 0.0);
      if (fs.existsSync(chl_zip)) {
        let z = lib.openZip(chl_zip);
        let cn = z.getEntries().find(function (e) { return e.entryName.includes("admin3"); }).entryName;
        let chl3 = JSON.parse(z.readAsText(cn)).features || [];
        for (let i = 0; i < chl3.length; i++) {
          let ft = chl3[i];
          let p = ft.properties || {};
          let raw_nm = qh.cleanSpanishTitle(p.adm3_name || "");
          let nk = qh.stripAccents(raw_nm);
          if (!nk || nk.includes("pascua") || nk.includes("rapa nui")) continue;
          let g = await lib.repairGeom(ft.geometry);
          if (!g) continue;
          let cp = await GeosFramework.centroid(g);
          if (nk.includes("valparaiso") || nk.includes("juan fernandez") || (cp && cp[0] < -80.0)) g = await lib.clipGeom(g, valp_box);
          if (!g) continue;
          cp = await GeosFramework.centroid(g);
          let pc = String(p.adm3_pcode || "").trim();
          let adm2_nk = qh.stripAccents(p.adm2_name || "");
          let [en_nm, es_nm] = qh.resolveAdm2Name(raw_nm, arg3_meta);
          let is_rem = nk.includes("juan fernandez") || (cp && cp[0] < -76.0);
          let is_isl = is_rem || adm2_nk.includes("chiloe") || adm2_nk.includes("tierra del fuego");
          await fastEmitModern("CHL", `QUIPU::CHL_ADM3_${pc}`, g, en_nm, es_nm, [1974, 7, 13], { allow_rem: is_rem, is_isl: is_isl, src: src_chl3 });
        }
      }

      // 5. Western Bolivia Andean Municipios
      let bol_mun_path = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "PRETA", "_shared", "censuses", "ingest", "bolivia_2024_municipios_bolivia_2024.geojson");
      let src_bol3 = arg3_meta.sources.ine_bol_adm3;
      if (fs.existsSync(bol_mun_path)) {
        let andean_deps = new Set(["01", "02", "03", "04", "05", "06"]);
        let b_feats = await qh.readGeojsonFeats(bol_mun_path);
        for (let i = 0; i < b_feats.length; i++) {
          let props = b_feats[i][0];
          let idep = String(props.idep || "").trim().padStart(2, "0");
          if (!andean_deps.has(idep)) continue;
          let iprov = String(props.iprov || "").trim().padStart(2, "0");
          let imun = String(props.imun || "").trim().padStart(2, "0");
          let mun_raw = qh.cleanSpanishTitle(props.nombre_mun || "").replace(/^TIOC[- ]+/g, "").trim();
          if (!mun_raw) continue;
          let [en_nm, es_nm] = qh.resolveAdm2Name(mun_raw, arg3_meta);
          await fastEmitModern("BOL", `QUIPU::BOL_ADM3_${idep}_${iprov}_${imun}`, b_feats[i][1], en_nm, `Municipio de ${es_nm}`, [1994, 4, 20], { src: src_bol3 });
        }
      }

      // 6. Argentina Fracciones Censales
      let arg_parq = path.join(ROOT_DIR, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "settlements", "sources", "raw", "nso_argentina", "radios-2022.parquet");
      let conicet_zip = path.join(qh.RAW_DIR, "national_hgis", "conicet_arg_1869_2022", "Base_deptos_1869-2022.zip");
      let src_arg3 = arg3_meta.sources.indec_arg_adm3;
      if (fs.existsSync(arg_parq) && fs.existsSync(conicet_zip)) {
        let z = lib.openZip(conicet_zip);
        let dbf_ent = z.getEntries().find(function (e) { return e.entryName.includes("2022_INDEC.dbf"); });
        let dmap = {};
        if (dbf_ent) {
          let dbf_src = await shapefile.openDbf(dbf_ent.getData(), { encoding: "cp1252" });
          while (true) {
            let dr = await dbf_src.read();
            if (dr.done) break;
            let v = dr.value || {};
            dmap[String(v.cde || "").padStart(5, "0")] = [String(v.jur || "").trim(), String(v.nam || "").trim()];
          }
        }
        let { DuckDBInstance } = require("@duckdb/node-api");
        let instance = await DuckDBInstance.create(":memory:");
        let conn = await instance.connect();
        let reader = await conn.runAndReadAll(`SELECT PROV, DEPTO, FRACC, geometry FROM read_parquet('${arg_parq.replace(/'/g, "''")}')`);
        let rows_p = reader.getRowObjects();
        let groups_p = {};
        for (let i = 0; i < rows_p.length; i++) {
          let rp = rows_p[i];
          let pv = String(rp.PROV || "").padStart(2, "0");
          let dp = String(rp.DEPTO || "").padStart(3, "0");
          let fr = String(rp.FRACC || "").padStart(2, "0");
          let k = `${pv}_${dp}_${fr}`;
          let raw_bytes = (rp.geometry && rp.geometry.bytes) ? rp.geometry.bytes : rp.geometry;
          let g_wkb = raw_bytes ? (await GeosFramework.wkbToGeojson(Buffer.from(raw_bytes))) : null;
          let g_rep = g_wkb ? (await lib.repairGeom(g_wkb)) : null;
          if (g_rep) {
            if (!groups_p[k]) groups_p[k] = [];
            groups_p[k].push(g_rep);
          }
        }
        for (let [k, gs] of Object.entries(groups_p)) {
          let g_u = await lib.uGeoms(gs);
          let g = g_u ? (await lib.repairGeom(await GeosFramework.simplify(g_u, 0.002, true))) : null;
          if (!g) continue;
          let pts = k.split("_");
          let pair = dmap[pts[0] + pts[1]] || ["Argentina", `Depto ${pts[1]}`];
          let fr_num = /^\d+$/.test(pts[2]) ? String(Math.trunc(Number(pts[2]))) : pts[2];
          let en_nm = `Census Fraction ${fr_num} (${pair[1]}, ${pair[0]})`;
          let es_nm = `Fracción Censal ${fr_num} (${pair[1]}, ${pair[0]})`;
          await fastEmitModern("ARG", `QUIPU::ARG_ADM3_${k}`, g, en_nm, es_nm, [2018, 1, 1], { is_isl: (pts[0] === "94"), simp: 0.0, src: src_arg3 });
        }
      }
    }
  };

  module.exports = quipu_post_indep;
}

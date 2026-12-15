//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let qh = require(path.resolve(__dirname, "./helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;

//Exported module
{
  let quipu_pre_col_hgis = {
    /**
     * Extracts 6 Spanish Colonial Audiencias (1542-1701) and OHM Colonial L2 divisions.
     * @alias quipu_pre_col_hgis.extract1600Audiencias
     */
    async extract1600Audiencias (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_col_l2_feats, arg6_pan_mask, arg7_tri_mask) {
      let p_1600 = path.join(qh.PLATES_DIR, "plate_1600_audiencias_peru", "plate_1600_audiencias_peru.geojson");
      let src = arg3_meta.sources.plate_1600;
      let sa_domain = await lib.diffGeom(await lib.diffGeom(GeosFramework.makeBox(-85.0, -58.0, -45.0, 12.6), arg6_pan_mask), arg7_tri_mask);
      let def_1543 = await qh.loadDefactoSaMask(arg2_idx, lib.ts(1543, 7, 1), new Set([4191, 4400]));
      let def_1600 = await qh.loadDefactoSaMask(arg2_idx, lib.ts(1600, 7, 1), new Set([4191]));
      let def_1700 = await qh.loadDefactoSaMask(arg2_idx, lib.ts(1700, 7, 1), new Set([4191, 4664]));
      let sa_1600_mask = await lib.clipGeom(await lib.uGeoms([def_1543, def_1600].filter(Boolean)), sa_domain);
      let sa_1700_mask = def_1700 ? (await lib.clipGeom(def_1700, sa_domain)) : sa_1600_mask;

      let raw_aud = {};
      let feats_1600 = await qh.readGeojsonFeats(p_1600);
      for (let i = 0; i < feats_1600.length; i++) {
        let nm = String((feats_1600[i][0] || {}).name || "").trim();
        if (!arg3_meta.audiencias_1600[nm]) continue;
        let g_clean = await qh.cleanPlateGeom(feats_1600[i][1], 0.25, 0.15);
        if (g_clean) raw_aud[nm] = g_clean;
      }

      let ep1_map = {};
      let ep2_map = {};
      for (let [nm, g] of Object.entries(raw_aud)) {
        let c1 = await qh.safeUnion([await lib.clipGeom(g, sa_1600_mask)]);
        if (c1) ep1_map[nm] = c1;
        let c2 = await qh.safeUnion([await lib.clipGeom(g, sa_1700_mask)]);
        if (c2) ep2_map[nm] = c2;
      }
      ep1_map = await qh.fillGapsByNeighbor(ep1_map, sa_1600_mask, 0.005, 10.0);
      ep2_map = await qh.fillGapsByNeighbor(ep2_map, sa_1700_mask, 0.005, 10.0);

      let t_split_1650 = lib.ts(1650, 1, 1);
      for (let [nm, cfg] of Object.entries(arg3_meta.audiencias_1600)) {
        let t0 = lib.ts(cfg.t_start[0], cfg.t_start[1], cfg.t_start[2]);
        let t1 = lib.ts(cfg.t_end[0], cfg.t_end[1], cfg.t_end[2]);
        let ivs = [];
        if (ep1_map[nm] && t0 < t_split_1650) {
          ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: cfg.endonym, geom: ep1_map[nm], name: cfg.name, source: src, t_end: Math.min(t1, t_split_1650), t_start: t0 });
        }
        if (ep2_map[nm] && t1 > t_split_1650) {
          ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: cfg.endonym, geom: ep2_map[nm], name: cfg.name, source: src, t_end: t1, t_start: Math.max(t0, t_split_1650) });
        }
        if (ivs.length > 0) {
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::ESP1600_${qh.slugify(nm)}`, ivs, 1, false, false, arg4_supp, cfg.split_key);
        }
      }

      let src_col = arg3_meta.sources.ohm_colonial;
      let col_l2_cfg = arg3_meta.ohm_colonial_l2;
      let grouped_col = {};
      for (let i = 0; i < arg5_col_l2_feats.length; i++) {
        let props = arg5_col_l2_feats[i][0];
        let geom = arg5_col_l2_feats[i][1];
        let nm = String(props.name || "").trim();
        if (!col_l2_cfg[nm]) continue;
        let st_s = String(props.start_date || "").trim();
        let m_yr = /^(\d{4})/.exec(st_s);
        if (!m_yr) continue;
        let y0 = Math.trunc(Number(m_yr[1]));
        let ts0 = qh.parseOhmDate(st_s, y0, false);
        let ts1 = qh.parseOhmDate(props.end_date, 1701, true);
        let cfg = col_l2_cfg[nm];
        let c0 = Math.max(ts0, lib.ts(cfg.start[0], cfg.start[1], cfg.start[2]));
        let c1 = Math.min(ts1, lib.ts(cfg.end[0], cfg.end[1], cfg.end[2]));
        if (c1 <= c0) continue;
        if (c0 < t_split_1650) {
          let g_u1 = await qh.safeUnion([await lib.clipGeom(geom, sa_1600_mask)]);
          if (g_u1 && qh.geomAreaSync(g_u1) > 0.01) {
            if (!grouped_col[nm]) grouped_col[nm] = [];
            grouped_col[nm].push([c0, Math.min(c1, t_split_1650), g_u1]);
          }
        }
        if (c1 > t_split_1650) {
          let g_u2 = await qh.safeUnion([await lib.clipGeom(geom, sa_1700_mask)]);
          if (g_u2 && qh.geomAreaSync(g_u2) > 0.01) {
            if (!grouped_col[nm]) grouped_col[nm] = [];
            grouped_col[nm].push([Math.max(c0, t_split_1650), c1, g_u2]);
          }
        }
      }

      for (let [nm, items] of Object.entries(grouped_col).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let cfg = col_l2_cfg[nm];
        items.sort(function (a, b) { return a[0] - b[0]; });
        let ivs = [];
        for (let i = 0; i < items.length; i++) {
          let c0 = items[i][0];
          let c1 = items[i][1];
          if (ivs.length > 0 && c0 < ivs[ivs.length - 1].t_end) c0 = ivs[ivs.length - 1].t_end;
          if (c1 > c0) {
            ivs.push({ adm_level: 2, endonym: cfg.endonym, geom: items[i][2], name: cfg.name, source: src_col, t_end: c1, t_start: c0 });
          }
        }
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::ESP1600_L2_${qh.slugify(nm)}`, ivs, 2, Boolean(cfg.island), false, arg4_supp);
      }
    },

    /**
     * Extracts 1821 Argentina and 1824 Gran Colombia crisp SVG-vector plates.
     * @alias quipu_pre_col_hgis.extract1820Plates
     */
    async extract1820Plates (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_pan_mask) {
      let p1821 = path.join(qh.PLATES_DIR, "plate_1821_argentina", "plate_1821_argentina.geojson");
      let src_arg = arg3_meta.sources.plate_1821_arg;
      let all_sids = new Set((arg2_idx.polities || []).map(function (p) { return Math.trunc(p.state_id); }));
      let excl_arg = new Set(arg4_supp);
      for (let sid of all_sids) {
        if (!qh.COUNTRY_ALLOWED_SIDS.ARG.has(sid)) excl_arg.add(sid);
      }
      let feats_21 = await qh.readGeojsonFeats(p1821);
      for (let i = 0; i < feats_21.length; i++) {
        let nm = String((feats_21[i][0] || {}).name || "").trim();
        if (!arg3_meta.arg_1821_provinces[nm]) continue;
        let pair = arg3_meta.arg_1821_provinces[nm];
        let g = await qh.safeUnion([feats_21[i][1]]);
        if (!g) continue;
        if (nm === "Banda Oriental") {
          let ex_bo = new Set(excl_arg);
          ex_bo.add(6111);
          ex_bo.add(6122);
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, "QUIPU::ARG1821_BANDA_ORIENTAL", [{
            adm_level: 1, endonym: pair[1], geom: g, name: pair[0], source: src_arg, t_end: lib.ts(1821, 7, 18), t_start: lib.ts(1820, 1, 1)
          }], 1, false, false, ex_bo);
        } else {
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::ARG1821_${qh.slugify(nm)}`, [{
            adm_level: 1, endonym: pair[1], geom: g, name: pair[0], source: src_arg, t_end: lib.ts(1869, 9, 15), t_start: lib.ts(1820, 1, 1)
          }], 1, false, false, excl_arg);
        }
      }

      let p1824 = path.join(qh.PLATES_DIR, "plate_1824_gran_colombia", "plate_1824_gran_colombia.geojson");
      let src_gc = arg3_meta.sources.plate_1824_gc;
      let excl_gc = new Set(arg4_supp);
      for (let sid of all_sids) {
        if (sid !== 6089) excl_gc.add(sid);
      }
      let feats_24 = await qh.readGeojsonFeats(p1824);
      for (let i = 0; i < feats_24.length; i++) {
        let nm = String((feats_24[i][0] || {}).name || "").trim();
        if (!arg3_meta.gran_colombia_1824_depts[nm]) continue;
        let pair = arg3_meta.gran_colombia_1824_depts[nm];
        let g = await qh.safeUnion([await lib.diffGeom(feats_24[i][1], arg5_pan_mask)]);
        if (!g) continue;
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::GC1824_${qh.slugify(nm)}`, [{
          adm_level: 1, allow_large_constituent: true, endonym: pair[1], geom: g, name: pair[0], source: src_gc, t_end: lib.ts(1830, 5, 19), t_start: lib.ts(1824, 6, 25)
        }], 1, false, false, excl_gc);
      }

      // Early Gran Colombia (1819-1824) & Republic of Chile (1818-1826) from Gate-II-approved 1827 vector plate
      let p1827 = path.join(qh.PARSED_DIR, "quipu_1827_grancolombia_chile", "quipu_1827_grancolombia_chile.geojson");
      if (fs.existsSync(p1827)) {
        let src_27 = arg3_meta.sources.plate_1827_gc_chl || src_gc;
        let excl_chl = new Set(arg4_supp);
        for (let sid of all_sids) {
          if (!qh.COUNTRY_ALLOWED_SIDS.CHL.has(sid)) excl_chl.add(sid);
        }
        let gc_south_depts = new Set(["Department of Ecuador", "Department of Guayaquil", "Department of Azuay"]);
        let feats_27 = await qh.readGeojsonFeats(p1827);
        for (let i = 0; i < feats_27.length; i++) {
          let pr = feats_27[i][0] || {};
          let nm = String(pr.name || "").trim();
          let endo = String(pr.endonym || nm).trim();
          let g_raw = feats_27[i][1];
          if (!nm || !g_raw) continue;
          if (nm.startsWith("Department of ")) {
            let g_gc = await qh.safeUnion([await lib.diffGeom(g_raw, arg5_pan_mask)]);
            if (!g_gc) continue;
            let t0_gc = gc_south_depts.has(nm) ? lib.ts(1821, 8, 19) : lib.ts(1819, 12, 17);
            await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::GC1819_${qh.slugify(nm)}`, [{
              adm_level: 1, allow_large_constituent: true, endonym: endo, geom: g_gc, name: nm, source: src_27, t_end: lib.ts(1824, 6, 25), t_start: t0_gc
            }], 1, false, false, excl_gc);
          } else if (nm.startsWith("Province of ")) {
            let g_cl = await qh.safeUnion([g_raw]);
            if (!g_cl) continue;
            let is_chilo = nm.toLowerCase().includes("chilo");
            let is_valdiv = nm.toLowerCase().includes("valdiv");
            let t0_cl = is_chilo ? lib.ts(1826, 1, 19) : (is_valdiv ? lib.ts(1820, 2, 4) : lib.ts(1818, 2, 12));
            await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::CHL1818_${qh.slugify(nm)}`, [{
              adm_level: 1, endonym: endo, geom: g_cl, name: nm, source: src_27, t_end: lib.ts(1826, 1, 31), t_start: t0_cl
            }], 1, is_chilo, is_chilo, excl_chl);
          }
        }
      }
    },

    /**
     * Extracts HGIS de las Indias ADM1 (Provincias/Intendencias/Frontiers) and ADM2 (Jurisdicciones/Partidos) 1701-1825.
     * @alias quipu_pre_col_hgis.extractHgisIndias
     */
    async extractHgisIndias (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_pan_mask, arg6_tri_mask) {
      let hdir = path.join(qh.RAW_DIR, "hgis_indias");
      let sa_regs = new Set(["VEN", "NGR", "QUI", "PER", "CHA", "CHL", "RPL"]);
      let poly_geom = {};
      let poly_reg = {};
      let lcg_rows = lib.readSqliteRows(path.join(hdir, "the_geom.gpkg"), 'SELECT ILCG_ID, Region, geom FROM "LCG"');
      for (let i = 0; i < lcg_rows.length; i++) {
        let reg = String(lcg_rows[i].Region || "").trim();
        if (!sa_regs.has(reg)) continue;
        let g = await qh.parseGpkgWkb(lcg_rows[i].geom);
        if (g) {
          poly_geom[lcg_rows[i].ILCG_ID] = g;
          poly_reg[lcg_rows[i].ILCG_ID] = reg;
        }
      }

      let [preta_excl_mask, preta_mis_mask] = await qh.loadPretaMasks1800();
      let ts_1800 = lib.ts(1800, 7, 1);
      let defacto_1800_sa = await qh.loadDefactoSaMask(arg2_idx, ts_1800, new Set([4191, 4664]));
      let excl_eids = new Set(arg3_meta.hgis_excluded_entities || []);
      let frontier_cfg = arg3_meta.hgis_frontier_entities || {};
      let bol_lowland_eids = new Set([
        "JUCCCBCH", "JUCCCBMO", "JUCCCBSC", "PRCCCBSC",
        "MICCCBCG", "MICCCBMO", "MICCCBBA", "MICCCBPA", "MICCCBYU"
      ]);
      let raw_niv_rows = qh.parseTsvDicts(fs.readFileSync(path.join(hdir, "Niveles.tab"), "utf8"));
      let bol_lowland_pids = new Set();
      for (let i = 0; i < raw_niv_rows.length; i++) {
        if (bol_lowland_eids.has(String(raw_niv_rows[i].Entidad_ID || "").trim())) {
          bol_lowland_pids.add(String(raw_niv_rows[i].Polygon_ID || "").trim());
        }
      }

      let rows_adm1 = {};
      let rows_adm2 = {};
      let seen_adm2_keys = new Set();
      let skip_bad_words = ["panama", "veragua", "darien", "portobelo", "trinidad", "paraguay", "misiones orientales", "moxos", "chiquitos"];
      let skip_mi_words = ["moxos", "baures", "chiriguanos", "pampas", "yuracarees"];

      for (let i = 0; i < raw_niv_rows.length; i++) {
        let r = raw_niv_rows[i];
        let pid = String(r.Polygon_ID || "").trim();
        if (!poly_geom[pid]) continue;
        let eid = String(r.Entidad_ID || "").trim();
        let niv = String(r.Nivel || "").trim();
        let nom = String(r.Nombre || "").trim();
        if (pid === "FRED03" && eid === "EXPO0000") {
          eid = "FREDCAXX";
          niv = "Fronteras";
          nom = "Pais de la Canela";
        }
        if (eid === "FRCEPAXX") eid = "FRCEXXXX";
        if (!eid || !nom || excl_eids.has(eid) || eid === "JURPMAMA" || eid.startsWith("EX") || eid.startsWith("PM")) continue;
        if (eid === "PRCCCB00" && bol_lowland_pids.has(pid)) continue;
        let is_front = Boolean(frontier_cfg[eid]);
        if (eid.startsWith("FR") && !is_front) continue;
        let nom_low = qh.stripAccents(nom);
        if (!is_front && skip_bad_words.some(function (b) { return nom_low.includes(b); })) continue;
        let st = Number(r.START);
        let en = Number(r.END);
        if (!Number.isFinite(st) || !Number.isFinite(en)) continue;
        st = Math.trunc(st);
        en = Math.trunc(en);
        if (is_front) {
          st = Math.max(1701, st);
          if (niv === "Partido" || niv === "Fronteras" || niv === "Provincia_menor" || niv === "Provincia") {
            if (!rows_adm2[pid]) rows_adm2[pid] = [];
            if (!rows_adm1[pid]) rows_adm1[pid] = [];
            rows_adm2[pid].push([st, en, niv, eid, nom]);
            rows_adm1[pid].push([st, en, niv, eid, nom]);
            seen_adm2_keys.add(`${pid}|${eid}|${st}|${en}`);
          }
        } else if (niv === "Intendencia" || niv === "Provincia") {
          if (!rows_adm1[pid]) rows_adm1[pid] = [];
          rows_adm1[pid].push([st, en, niv, eid, nom]);
        } else if (niv === "Jurisdiccion" || niv === "Partido") {
          if (eid.startsWith("PR")) continue;
          if (eid.startsWith("MI") && skip_mi_words.some(function (k) { return nom_low.includes(k); })) continue;
          if (!rows_adm2[pid]) rows_adm2[pid] = [];
          rows_adm2[pid].push([st, en, niv, eid, nom]);
          seen_adm2_keys.add(`${pid}|${eid}|${st}|${en}`);
        }
      }

      let demo_gpkg = path.join(hdir, "demografia_territorios.gpkg");
      if (fs.existsSync(demo_gpkg)) {
        let demo_rows = lib.readSqliteRows(
          demo_gpkg,
          'SELECT it_REG, it_Entidad_ID, it_Nivel, Niveles_merge_Nombre, Niveles_merge_START, Niveles_merge_END_, geom FROM "demografia_territorios"'
        );
        let demo_idx = 0;
        let seen_eid_se = new Set(Array.from(seen_adm2_keys).map(function (k) { return k.split("|").slice(1).join("|"); }));
        for (let i = 0; i < demo_rows.length; i++) {
          let dr = demo_rows[i];
          let reg = String(dr.it_REG || "").trim();
          let eid = String(dr.it_Entidad_ID || "").trim();
          let niv = String(dr.it_Nivel || "").trim();
          let nom = String(dr.Niveles_merge_Nombre || "").trim();
          if (!sa_regs.has(reg) || !eid || !nom || excl_eids.has(eid) || eid.startsWith("EX") || eid.startsWith("PM") || eid.startsWith("FR") || eid.startsWith("PR")) continue;
          if (niv !== "Jurisdiccion" && niv !== "Partido" && niv !== "Provincia_menor") continue;
          let nom_low = qh.stripAccents(nom);
          if (skip_bad_words.some(function (b) { return nom_low.includes(b); })) continue;
          let st = Number(dr.Niveles_merge_START);
          let en = Number(dr.Niveles_merge_END_);
          if (!Number.isFinite(st) || !Number.isFinite(en)) continue;
          st = Math.trunc(st);
          en = Math.trunc(en);
          if (seen_eid_se.has(`${eid}|${st}|${en}`)) continue;
          let dg = await qh.parseGpkgWkb(dr.geom);
          if (!dg) continue;
          demo_idx += 1;
          let dpid = `DEMO_${demo_idx}`;
          poly_geom[dpid] = dg;
          poly_reg[dpid] = reg;
          if (!rows_adm2[dpid]) rows_adm2[dpid] = [];
          rows_adm2[dpid].push([st, en, niv, eid, nom]);
        }
      }

      let hgisCleanNames = function (arg0_raw, arg1_nivel) {
        let fixes = arg3_meta.spanish_diacritic_fixes || {};
        let fixed = qh.cleanSpanishTitle(fixes[arg0_raw] || arg0_raw);
        let en = fixed;
        let endo = fixed;
        if (arg1_nivel === "Intendencia") {
          en = `Intendancy of ${fixed}`;
          endo = `Intendencia de ${fixed}`;
        } else if (arg1_nivel === "Provincia") {
          if (fixed === "Perú") {
            en = "Province of Peru (Lima Core)";
            endo = "Provincia del Perú";
          } else if (fixed === "Nuevo Reino de Granada") {
            en = "Province of Santa Fe (New Kingdom of Granada)";
            endo = "Provincia de Santa Fe (Nuevo Reino de Granada)";
          } else if (fixed === "Río de la Plata") {
            en = "Province of Río de la Plata";
            endo = "Provincia del Río de la Plata";
          } else if (fixed === "Chile") {
            en = "Province of Chile";
            endo = "Provincia de Chile";
          } else {
            en = `Province of ${fixed}`;
            endo = `Provincia de ${fixed}`;
          }
        } else if (arg1_nivel === "Jurisdiccion") {
          en = fixed;
          endo = (fixed.startsWith("Villa") || fixed.startsWith("Isla") || fixed.startsWith("Pueblos")) ? fixed : `Corregimiento de ${fixed}`;
        } else {
          en = fixed;
          endo = (fixed.startsWith("Valles") || fixed.startsWith("Llanos") || fixed.startsWith("Guayana") || fixed.startsWith("Alto") || fixed.startsWith("Bajo")) ? fixed : `Partido de ${fixed}`;
        }
        return [qh.normaliseSpanishParticles(en), qh.normaliseSpanishParticles(endo)];
      };

      let isl_eids = new Set(["PRVEIM00", "PRCHCH00", "JUCHCOJF", "JURPMAMA", "JUQUGQPU"]);
      let rem_eids = new Set(["JUCHCOJF", "JURPMAMA"]);
      let preta_eids = new Set(["PRRPBA00", "PRVEGU00", "PRQUQU00", "PRRPMIMI"]);
      let broad_eids = new Set(["SUCH0000", "PRPELI00", "PRNGSF00"]);
      let hgis_extra_excl = new Set([4196, 5434, 5944, 6020, 6046, 6099, 6122, 6240]);
      for (let s of arg4_supp) hgis_extra_excl.add(s);

      let buildTierTimelines = async function (arg_rows_by_poly, arg_adm_level) {
        let by_eid_raw = {};
        for (let [pid, items] of Object.entries(arg_rows_by_poly)) {
          let reg = poly_reg[pid];
          let cuts_set = new Set();
          for (let i = 0; i < items.length; i++) {
            cuts_set.add(Math.max(1701, items[i][0]));
            cuts_set.add(Math.min(1809, items[i][1] + 1));
          }
          let cuts = Array.from(cuts_set).sort(function (a, b) { return a - b; });
          if (cuts.length < 2) continue;
          for (let i = 0; i < cuts.length - 1; i++) {
            let y0 = cuts[i];
            let y1 = cuts[i + 1];
            let cands = items.filter(function (it) { return it[0] <= y0 && it[1] >= y1 - 1; });
            if (cands.length === 0) continue;
            cands.sort(function (a, b) {
              if (arg_adm_level === 1) {
                let p1 = (a[2] === "Intendencia") ? 0 : ((a[2] === "Provincia" && !frontier_cfg[a[3]]) ? 1 : 2);
                let p2 = (b[2] === "Intendencia") ? 0 : ((b[2] === "Provincia" && !frontier_cfg[b[3]]) ? 1 : 2);
                if (p1 !== p2) return p1 - p2;
                let b1 = (broad_eids.has(a[3]) && a[2] === "Provincia") ? 1 : 0;
                let b2 = (broad_eids.has(b[3]) && b[2] === "Provincia") ? 1 : 0;
                if (b1 !== b2) return b1 - b2;
                return a[3].localeCompare(b[3]);
              }
              let rankNv = function (nv) {
                if (nv === "Jurisdiccion") return 0;
                if (nv === "Partido") return 1;
                if (nv === "Provincia_menor") return 2;
                return 3;
              };
              let p1 = rankNv(a[2]);
              let p2 = rankNv(b[2]);
              if (p1 !== p2) return p1 - p2;
              let f1 = (a[3].startsWith("MI") || a[3].startsWith("FR")) ? 1 : 0;
              let f2 = (b[3].startsWith("MI") || b[3].startsWith("FR")) ? 1 : 0;
              if (f1 !== f2) return f1 - f2;
              return a[3].localeCompare(b[3]);
            });
            let best = cands[0];
            if (!by_eid_raw[best[3]]) by_eid_raw[best[3]] = [];
            by_eid_raw[best[3]].push([y0, y1, best[2], best[4], reg, poly_geom[pid]]);
          }
        }

        let src = arg3_meta.sources.hgis_indias;
        let built = {};
        for (let [eid, raw_slices] of Object.entries(by_eid_raw).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          let cut_s = new Set();
          for (let i = 0; i < raw_slices.length; i++) {
            cut_s.add(raw_slices[i][0]);
            cut_s.add(raw_slices[i][1]);
          }
          let all_cuts = Array.from(cut_s).sort(function (a, b) { return a - b; });
          if (all_cuts.length < 2) continue;
          let is_isl = isl_eids.has(eid);
          let allow_rem = rem_eids.has(eid);
          let is_front = Boolean(frontier_cfg[eid]);
          let raw_ivs = [];
          for (let i = 0; i < all_cuts.length - 1; i++) {
            let c0 = all_cuts[i];
            let c1 = all_cuts[i + 1];
            let act = raw_slices.filter(function (s) { return s[0] <= c0 && s[1] >= c1; });
            if (act.length === 0) continue;
            let g = await qh.safeUnion(act.map(function (x) { return x[5]; }));
            if (!g) continue;
            g = await qh.cleanPlateGeom(g, 0.002, 0.5);
            if (!g) continue;
            let g_a = Math.max(qh.geomAreaSync(g), 1e-9);
            let pan_i = await lib.clipGeom(g, arg5_pan_mask);
            let tri_i = await lib.clipGeom(g, arg6_tri_mask);
            let pan_ov = pan_i ? (qh.geomAreaSync(pan_i)/g_a) : 0.0;
            let tri_ov = tri_i ? (qh.geomAreaSync(tri_i)/g_a) : 0.0;
            if (pan_ov > 0.30 || tri_ov > 0.30) continue;
            if (pan_ov > 0.0 || tri_ov > 0.0) {
              g = await qh.safeUnion([await lib.diffGeom(await lib.diffGeom(g, arg5_pan_mask), arg6_tri_mask)]);
              if (!g) continue;
            }
            if ((is_front || preta_eids.has(eid)) && preta_excl_mask && (await GeosFramework.intersects(g, preta_excl_mask))) {
              g = await qh.safeUnion([await lib.diffGeom(g, preta_excl_mask)]);
              if (!g) continue;
            }
            if (eid === "PRRPBA00" && preta_mis_mask && (await GeosFramework.intersects(g, preta_mis_mask))) {
              g = await qh.safeUnion([await lib.diffGeom(g, preta_mis_mask)]);
              if (!g) continue;
            }
            if (!is_isl && defacto_1800_sa && (c1 > 1777 || is_front)) {
              let diff_sa = await lib.diffGeom(g, defacto_1800_sa);
              if (diff_sa && qh.geomAreaSync(diff_sa) > 0.05) {
                g = await qh.safeUnion([await lib.clipGeom(g, defacto_1800_sa)]);
                if (!g) continue;
              }
            }
            let reg_counts = {};
            let best_rk = null;
            let best_rc = -1;
            for (let x = 0; x < act.length; x++) {
              let rk = `${act[x][4]}|${act[x][2]}|${act[x][3]}`;
              reg_counts[rk] = (reg_counts[rk] || 0) + 1;
              if (reg_counts[rk] > best_rc) {
                best_rc = reg_counts[rk];
                best_rk = [act[x][4], act[x][2], act[x][3]];
              }
            }
            let reg = best_rk[0];
            let niv = best_rk[1];
            let nom = best_rk[2];
            let ts0 = lib.ts(c0, 1, 1);
            let ts1 = (c1 >= 1809)
              ? lib.ts.apply(null, (arg3_meta.hgis_reg_end_dates || {})[reg] || [1816, 1, 1])
              : lib.ts(c1, 1, 1);
            let pair = is_front ? frontier_cfg[eid] : hgisCleanNames(nom, niv);
            raw_ivs.push({
              adm_level: arg_adm_level,
              allow_large_constituent: (arg_adm_level === 1),
              endonym: pair[1],
              geom: g,
              name: pair[0],
              source: src,
              t_end: ts1,
              t_start: ts0
            });
          }
          if (raw_ivs.length === 0) continue;
          raw_ivs.sort(function (a, b) { return a.t_start - b.t_start; });
          let merged = [];
          for (let i = 0; i < raw_ivs.length; i++) {
            let iv = raw_ivs[i];
            let prev = merged.length > 0 ? merged[merged.length - 1] : null;
            if (prev && prev.t_end >= iv.t_start && prev.name === iv.name && (await GeosFramework.equalsExact(prev.geom, iv.geom, 0.002))) {
              prev.t_end = Math.max(prev.t_end, iv.t_end);
            } else {
              if (prev && prev.t_end > iv.t_start) iv.t_start = prev.t_end;
              if (iv.t_end > iv.t_start) merged.push(iv);
            }
          }
          let split_k = (arg_adm_level === 1) ? (arg3_meta.hgis_split_entities || {})[eid] : null;
          built[eid] = { allow_rem: allow_rem, excl: hgis_extra_excl, is_isl: is_isl, merged: merged, split_k: split_k };
        }

        if (defacto_1800_sa) {
          let target_1800 = await lib.diffGeom(await lib.diffGeom(defacto_1800_sa, arg5_pan_mask), arg6_tri_mask);
          if (preta_excl_mask) target_1800 = await lib.diffGeom(target_1800, preta_excl_mask);
          let chl_path = path.join(qh.RAW_DIR, "geoboundaries", "CHL_ADM1.geojson");
          let chl_crest = null;
          if (fs.existsSync(chl_path)) {
            let chl_feats = await qh.readGeojsonFeats(chl_path);
            let crest_box = GeosFramework.makeBox(-72.0, -34.0, -68.0, -28.0);
            let clipped_chl = [];
            for (let i = 0; i < chl_feats.length; i++) {
              let cc = await lib.clipGeom(chl_feats[i][1], crest_box);
              if (cc) clipped_chl.push(cc);
            }
            chl_crest = await lib.uGeoms(clipped_chl);
          }
          let act_1800 = {};
          let act_iv_ref = {};
          for (let [eid, obj] of Object.entries(built)) {
            for (let i = 0; i < obj.merged.length; i++) {
              let iv = obj.merged[i];
              if (iv.t_start <= ts_1800 && ts_1800 < iv.t_end) {
                act_1800[eid] = iv.geom;
                act_iv_ref[eid] = iv;
                break;
              }
            }
          }
          if (Object.keys(act_1800).length > 0 && target_1800) {
            let sj_box = GeosFramework.makeBox(-70.6, -32.8, -67.7, -29.4);
            let sj_b = GeosFramework.bounds(sj_box);
            let curr_u = await lib.uGeoms(Object.values(act_1800));
            let miss_all = await lib.diffGeom(target_1800, curr_u);
            let sj_parts = [];
            if (miss_all) {
              let mps = (miss_all.type === "Polygon") ? [miss_all] : (miss_all.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
              for (let i = 0; i < mps.length; i++) {
                let ma = qh.geomAreaSync(mps[i]);
                if (ma >= 0.01 && ma <= 8.0) {
                  let rp = await GeosFramework.representativePoint(mps[i]);
                  if (rp && rp[0] >= sj_b[0] && rp[0] <= sj_b[2] && rp[1] >= sj_b[1] && rp[1] <= sj_b[3]) sj_parts.push(mps[i]);
                }
              }
            }
            if (sj_parts.length > 0 && chl_crest) {
              let miss_sj = await lib.uGeoms(sj_parts);
              let west_p = await qh.safeUnion([await lib.clipGeom(miss_sj, chl_crest)]);
              let east_p = await qh.safeUnion([await lib.diffGeom(miss_sj, chl_crest)]);
              let w_key = (arg_adm_level === 1) ? "PRCHSA00" : (act_1800.JUCHSAAC ? "JUCHSAAC" : "JUCHCOSE");
              let e_key = (arg_adm_level === 1) ? "PRRPCO00" : "JURPCOSJ";
              if (west_p && act_1800[w_key]) act_1800[w_key] = await qh.safeUnion([act_1800[w_key], west_p]);
              if (east_p && act_1800[e_key]) act_1800[e_key] = await qh.safeUnion([act_1800[e_key], east_p]);
            }
            let zone_boxes = [[-76.0, -4.5, -64.0, 4.5], [-64.5, -25.0, -60.5, -20.5], [-62.0, 0.5, -57.0, 9.5]];
            act_1800 = await qh.fillGapsByNeighbor(act_1800, target_1800, 0.005, 6.0, async function (arg_p) {
              let rp = await GeosFramework.representativePoint(arg_p);
              if (!rp) return false;
              return zone_boxes.some(function (zb) { return rp[0] >= zb[0] && rp[0] <= zb[2] && rp[1] >= zb[1] && rp[1] <= zb[3]; });
            }, true);
            for (let [eid, iv] of Object.entries(act_iv_ref)) {
              if (act_1800[eid]) iv.geom = act_1800[eid];
            }
          }
        }

        let uid_pfx = (arg_adm_level === 1) ? "HGIS18C_ADM1" : "HGIS18C_ADM2";
        for (let [eid, obj] of Object.entries(built).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::${uid_pfx}_${eid}`, obj.merged, arg_adm_level, obj.is_isl, obj.allow_rem, obj.excl, obj.split_k);
        }
      };

      await buildTierTimelines(rows_adm1, 1);
      await buildTierTimelines(rows_adm2, 2);
    },

    /**
     * Extracts Inca Empire (1439-1533) Suyus (ADM1) and Huamanis (ADM2) from OHM + `traced_1500`.
     * @alias quipu_pre_col_hgis.extractInca
     */
    async extractInca (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_ohm_feats) {
      let src = arg3_meta.sources.ohm_inca;
      let t_start = lib.ts(1439, 1, 1);
      let t_end = lib.ts(1533, 8, 29);
      let suyu_geoms = {};
      let huam_geoms = {};

      for (let i = 0; i < arg5_ohm_feats.length; i++) {
        let props = arg5_ohm_feats[i][0];
        let geom = arg5_ohm_feats[i][1];
        let nm = String(props.name || "").trim();
        let st = String(props.start_date || "").trim();
        let lv = String(props.admin_level || "").trim();
        if (arg3_meta.inca_suyus[nm] && st === "1438") {
          if (!suyu_geoms[nm]) suyu_geoms[nm] = [];
          suyu_geoms[nm].push(geom);
        } else if (arg3_meta.inca_huamanis[nm] && (st === "1438" || st === "1525") && lv === "4") {
          let hk = `${nm}|${st}`;
          if (!huam_geoms[hk]) huam_geoms[hk] = [];
          huam_geoms[hk].push(geom);
        }
      }

      let tr1500_path = path.join(qh.PARSED_DIR, "traced", "traced_1500.geojson");
      if (fs.existsSync(tr1500_path)) {
        let tr_feats = await qh.readGeojsonFeats(tr1500_path);
        for (let i = 0; i < tr_feats.length; i++) {
          let nm = String((tr_feats[i][0] || {}).name || "").trim();
          if (arg3_meta.inca_suyus[nm] && (!suyu_geoms[nm] || suyu_geoms[nm].length === 0)) {
            if (!suyu_geoms[nm]) suyu_geoms[nm] = [];
            suyu_geoms[nm].push(tr_feats[i][1]);
          }
        }
      }

      let ts_1500 = lib.ts(1500, 7, 1);
      let u4040 = await qh.loadDefactoSaMask(arg2_idx, ts_1500, new Set([4040]));
      let suyu_map = {};
      for (let [nm, gl] of Object.entries(suyu_geoms)) {
        let g = await qh.safeUnion(gl);
        if (g) suyu_map[nm] = u4040 ? (await qh.safeUnion([await lib.clipGeom(g, u4040)])) : g;
      }
      if (u4040) {
        suyu_map = await qh.fillGapsByNeighbor(suyu_map, u4040, 0.005, 25.0);
        let qos_g = suyu_map.Qosqo;
        if (qos_g) {
          for (let k of Object.keys(suyu_map)) {
            if (k !== "Qosqo" && suyu_map[k] && (await GeosFramework.intersects(suyu_map[k], qos_g))) {
              suyu_map[k] = await qh.safeUnion([await lib.diffGeom(suyu_map[k], qos_g)]);
            }
          }
        }
      }

      for (let [nm, info] of Object.entries(arg3_meta.inca_suyus)) {
        let g = suyu_map[nm];
        if (!g) continue;
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::INCA_SUYU_${qh.slugify(nm)}`, [{
          adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src, t_end: t_end, t_start: t_start
        }], 1, false, false, arg4_supp, info.split_key);
      }

      let huam_1439_map = {};
      let huam_1525_map = {};
      for (let [hk, gl] of Object.entries(huam_geoms)) {
        let sep = hk.lastIndexOf("|");
        let nm = hk.slice(0, sep);
        let st = hk.slice(sep + 1);
        let g = await qh.safeUnion(gl);
        if (!g) continue;
        if (st === "1525") huam_1525_map[nm] = g;
        else huam_1439_map[nm] = g;
      }
      if (u4040 && Object.keys(huam_1439_map).length > 0) {
        huam_1439_map = await qh.fillGapsByNeighbor(huam_1439_map, u4040, 0.005, 10.0, null, true);
      }
      let by_name = {};
      for (let [nm, g] of Object.entries(huam_1439_map)) {
        if (!by_name[nm]) by_name[nm] = [];
        by_name[nm].push([t_start, g]);
      }
      for (let [nm, g] of Object.entries(huam_1525_map)) {
        if (!by_name[nm]) by_name[nm] = [];
        by_name[nm].push([lib.ts(1525, 1, 1), g]);
      }
      for (let [nm, items] of Object.entries(by_name).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let pair = arg3_meta.inca_huamanis[nm];
        let ivs = items.map(function (it) {
          return { adm_level: 2, endonym: pair[1], geom: it[1], name: pair[0], source: src, t_end: t_end, t_start: it[0] };
        });
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::INCA_HUAMANI_${qh.slugify(nm)}`, ivs, 2, false, false, arg4_supp, (arg3_meta.inca_huamani_splits || {})[nm]);
      }
    },

    /**
     * Extracts Pre-Inca polities (Tiwanaku, Wari, Chimor 1000-1439) and Muisca Confederation (1451-1538).
     * @alias quipu_pre_col_hgis.extractPreInca
     */
    async extractPreInca (arg0_records, arg1_excluded, arg2_idx, arg3_meta, arg4_supp, arg5_ca_feats) {
      let src_pre = arg3_meta.sources.ohm_preinca;
      let pre_cfg = arg3_meta.pre_inca_polities;
      let by_nm = {};
      for (let i = 0; i < arg5_ca_feats.length; i++) {
        let props = arg5_ca_feats[i][0];
        let geom = arg5_ca_feats[i][1];
        let nm = String(props.name || "").trim();
        let st = String(props.start_date || "").trim();
        if (pre_cfg[nm] && st !== "1438") {
          if (!by_nm[nm]) by_nm[nm] = [];
          by_nm[nm].push(geom);
        }
      }

      for (let [nm, gl] of Object.entries(by_nm).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let cfg = pre_cfg[nm];
        let g = await qh.safeUnion(gl);
        if (!g) continue;
        let sid_p = Math.trunc(cfg.state_id);
        if (nm === "Tiahuanaco") {
          let def_tiah = await qh.loadDefactoSaMask(arg2_idx, lib.ts(1000, 7, 1), new Set([sid_p]));
          if (def_tiah) {
            let clip_t = await lib.clipGeom(def_tiah, GeosFramework.makeBox(-72.0, -23.4, -65.0, -13.0));
            if (clip_t) g = await qh.safeUnion([g, clip_t]);
          }
        } else if (nm === "Wari") {
          let def_wari = await qh.loadDefactoSaMask(arg2_idx, lib.ts(1100, 7, 1), new Set([sid_p]));
          if (def_wari) g = await qh.safeUnion([g, def_wari]);
        }
        let ts0 = lib.ts(cfg.t_start[0], cfg.t_start[1], cfg.t_start[2]);
        let ts1 = lib.ts(cfg.t_end[0], cfg.t_end[1], cfg.t_end[2]);
        await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::PREINCA_${qh.slugify(nm)}`, [{
          adm_level: 1,
          allow_large_constituent: true,
          endonym: cfg.endonym,
          geom: g,
          name: cfg.name,
          source: src_pre,
          state_id_override: sid_p,
          t_end: ts1,
          t_start: ts0
        }], 1, false, false, arg4_supp);
      }

      let ts_1500 = lib.ts(1500, 7, 1);
      let cands_4076 = arg2_idx.queryActiveCandidates(GeosFramework.makeBox(-76.0, 3.0, -71.0, 8.0), ts_1500, 0.0);
      let m4076_parts = cands_4076.filter(function (c) { return Math.trunc(c[0].state_id) === 4076; }).map(function (c) { return c[1]; });
      if (m4076_parts.length > 0) {
        let u4076 = await lib.uGeoms(m4076_parts);
        let hdir = path.join(qh.RAW_DIR, "hgis_indias");
        let ngr_rows = lib.readSqliteRows(path.join(hdir, "the_geom.gpkg"), 'SELECT ILCG_ID, Region, geom FROM "LCG"');
        let ngr_lcg = {};
        for (let i = 0; i < ngr_rows.length; i++) {
          if (ngr_rows[i].Region === "NGR") ngr_lcg[ngr_rows[i].ILCG_ID] = await qh.parseGpkgWkb(ngr_rows[i].geom);
        }
        let zipa_eids = new Set(["JUNGSFBZ", "JUNGSFCA", "JUNGSFGV", "JUNGSFSF", "JUNGSFUB", "JUNGSFZI"]);
        let zipa_pids = new Set();
        let niv_rows = qh.parseTsvDicts(fs.readFileSync(path.join(hdir, "Niveles.tab"), "utf8"));
        for (let i = 0; i < niv_rows.length; i++) {
          let eid = String(niv_rows[i].Entidad_ID || "").trim();
          let pid = String(niv_rows[i].Polygon_ID || "").trim();
          if (zipa_eids.has(eid) && ngr_lcg[pid]) zipa_pids.add(pid);
        }
        let zipa_raw = await lib.uGeoms(Array.from(zipa_pids).map(function (p) { return ngr_lcg[p]; }).filter(Boolean));
        let zipa_g = await qh.safeUnion([await lib.clipGeom(u4076, zipa_raw)]);
        let zaca_g = await qh.safeUnion([await lib.diffGeom(u4076, zipa_raw)]);
        let src_mui = arg3_meta.sources.muisca_hgis;
        let ts_m0 = lib.ts(1451, 1, 1);
        let ts_m1 = lib.ts(1538, 8, 6);
        let pairs = [
          ["BACATA_ZIPAZGO", "Zipazgo of Bacatá (Muisca)", "Zipazgo de Bacatá", zipa_g],
          ["HUNZA_ZACAZGO", "Zacazgo of Hunza (Muisca)", "Zacazgo de Hunza", zaca_g]
        ];
        for (let i = 0; i < pairs.length; i++) {
          let pr = pairs[i];
          if (pr[3] && qh.geomAreaSync(pr[3]) > 0.05) {
            await qh.emitRecord(arg0_records, arg1_excluded, arg2_idx, `QUIPU::MUISCA_${pr[0]}`, [{
              adm_level: 1,
              endonym: pr[2],
              geom: pr[3],
              name: pr[1],
              source: src_mui,
              state_id_override: 4076,
              t_end: ts_m1,
              t_start: ts_m0
            }], 1, false, false, arg4_supp);
          }
        }
      }
    }
  };

  module.exports = quipu_pre_col_hgis;
}

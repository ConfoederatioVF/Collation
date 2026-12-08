//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "preta_metadata.json5");
let PRETA_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "PRETA");
let PRETA_SUBADMIN = path.join(PRETA_DIR, "_shared", "subadmin");
let PRETA_CENSUS = path.join(PRETA_DIR, "_shared", "censuses", "ingest");
let PRETA_PLATES = path.join(PRETA_SUBADMIN, "parsed", "plates");
let PRETA_RAW = path.join(PRETA_SUBADMIN, "raw_sources");
let QUIPU_RAW = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "subadmin", "raw_sources");
let TABLES = lib.loadRegionTables("preta");
let END_TS = lib.uf_time.dateToTs(2026, 1, 2);

//Exported module
{
  let preta_loaders = {
    END_TS,
    META_PATH,
    PRETA_CENSUS,
    PRETA_DIR,
    PRETA_PLATES,
    PRETA_RAW,
    PRETA_SUBADMIN,
    QUIPU_RAW,
    TABLES,

    /**
     * Returns `(canonical_slug, english_name, portuguese_endonym)` for a historical/modern Brazilian state.
     * @alias preta_loaders.braStateNames
     *
     * @param {string} arg0_raw_name
     * @param {number} arg1_year
     * @param {Object} arg2_meta
     * @returns {Array<string>}
     */
    braStateNames (arg0_raw_name, arg1_year, arg2_meta) {
      let nk = this.normKey(arg0_raw_name);
      if ((nk === "distrito federal" || nk === "districto federal") && arg1_year < 1960) {
        nk = "districto federal";
      } else if (nk === "distrito federal" && arg1_year >= 1960) {
        nk = "brasilia";
      }
      let canon_map = TABLES.canon_map || {};
      let st_map = arg2_meta.bra_states || {};
      let rec = st_map[nk];
      if (!rec) {
        let slug = nk.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        return [slug, arg0_raw_name, arg0_raw_name];
      }
      let nm = rec.name;
      let endo = rec.rep;
      if (arg1_year < 1889) {
        endo = rec.imp;
      } else if (arg1_year < 1988 && rec.terr && (nk.includes("territorio") || nm.startsWith("Territory") || nm.includes("Fernando de Noronha"))) {
        endo = rec.terr;
      }
      let slug = canon_map[nk] || this.normKey(nm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      //Return statement
      return [slug, nm, endo];
    },

    /**
     * Computes planar shoelace area synchronously on a polygonal GeoJSON object.
     * @alias preta_loaders.geomAreaSync
     *
     * @param {Object|null} arg0_geom
     * @returns {number}
     */
    geomAreaSync (arg0_geom) {
      if (!arg0_geom || !arg0_geom.coordinates) return 0.0;
      let polyArea = function (rings) {
        if (!rings || rings.length === 0) return 0.0;
        let a = Math.abs(lib.ringSignedArea(rings[0]));
        for (let h = 1; h < rings.length; h++) a -= Math.abs(lib.ringSignedArea(rings[h]));
        return Math.max(0.0, a);
      };
      if (arg0_geom.type === "Polygon") return polyArea(arg0_geom.coordinates);
      if (arg0_geom.type === "MultiPolygon") {
        let tot = 0.0;
        for (let i = 0; i < arg0_geom.coordinates.length; i++) tot += polyArea(arg0_geom.coordinates[i]);
        return tot;
      }
      //Return statement
      return 0.0;
    },

    /**
     * Tests topological equality (`GEOSEquals`) between two geometries safely.
     * @alias preta_loaders.geomEquals
     *
     * @param {Object|null} arg0_a
     * @param {Object|null} arg1_b
     * @returns {Promise<boolean>}
     */
    async geomEquals (arg0_a, arg1_b) {
      if (!arg0_a || !arg1_b) return false;
      let { geos, helpers } = await GeosFramework.initGeos();
      let pa = 0;
      let pb = 0;
      try {
        pa = helpers.geojsonToGeosGeom(arg0_a, geos);
        pb = helpers.geojsonToGeosGeom(arg1_b, geos);
        //Return statement
        return geos.GEOSEquals(pa, pb) === 1;
      } catch (e) {
        return false;
      } finally {
        if (pb) geos.GEOSGeom_destroy(pb);
        if (pa) geos.GEOSGeom_destroy(pa);
      }
    },

    /**
     * Drops tiny detached polygon sliver components while retaining the main core.
     * @alias preta_loaders.keepSignificantComponents
     *
     * @param {Object|null} arg0_geom
     * @param {number} [arg1_min_deg2=0.02]
     * @returns {Promise<Object|null>}
     */
    async keepSignificantComponents (arg0_geom, arg1_min_deg2) {
      let min_deg2 = (arg1_min_deg2 !== undefined) ? arg1_min_deg2 : 0.02;
      let g = await lib.repairGeom(arg0_geom);
      if (!g || g.type === "Polygon") return g;
      let self = this;
      let polys = (g.coordinates || []).map(function (c) {
        return { coordinates: c, type: "Polygon" };
      }).sort(function (a, b) {
        return self.geomAreaSync(b) - self.geomAreaSync(a);
      });
      if (polys.length === 0) return null;
      let kept = polys.filter(function (p) { return self.geomAreaSync(p) >= min_deg2; });
      if (kept.length === 0) kept = [polys[0]];
      //Return statement
      return lib.uGeoms(kept);
    },

    /**
     * Loads all crisp vector HGIS sources for PRETA.
     * @alias preta_loaders.loadBaseGeometries
     *
     * @returns {Promise<Object>}
     */
    async loadBaseGeometries () {
      console.log("[extract_preta] Loading crisp vector HGIS sources...");
      let t0 = Date.now();
      let data = {};
      let gb_dir = path.join(PRETA_RAW, "geoboundaries");
      let q_gb_dir = path.join(QUIPU_RAW, "geoboundaries");

      let bra_raw = await this.loadGeojsonGrouped(path.join(gb_dir, "BRA_ADM1.geojson"));
      data.bra_adm1 = {};
      for (let [k, v] of Object.entries(bra_raw)) data.bra_adm1[k] = await this.stripSmallInteriors(v);
      data.pry_adm1 = await this.loadGeojsonGrouped(path.join(gb_dir, "PRY_ADM1.geojson"));
      data.guy_adm1 = await this.loadGeojsonGrouped(path.join(gb_dir, "GUY_ADM1.geojson"));
      data.sur_adm1 = await this.loadGeojsonGrouped(path.join(gb_dir, "SUR_ADM1.geojson"));
      let per_raw = await this.loadGeojsonGrouped(path.join(q_gb_dir, "PER_ADM1.geojson"));
      data.per_adm1 = {};
      for (let [k, v] of Object.entries(per_raw)) data.per_adm1[k] = await this.stripSmallInteriors(v);

      let self = this;
      let loadRawFeats = async function (arg0_path, arg1_name_prop) {
        let prop = arg1_name_prop || "shapeName";
        let gj = lib.loadJson(arg0_path);
        let rows = [];
        let feats = gj.features || [];
        for (let idx = 0; idx < feats.length; idx++) {
          let ft = feats[idx];
          let p = ft.properties || {};
          let nm = String(p[prop] || "").replace(/\s+/g, " ").trim();
          if (!nm || !ft.geometry) continue;
          let g = await lib.repairGeom(ft.geometry);
          if (g && self.geomAreaSync(g) > 1e-8) {
            rows.push({ geom: g, idx: idx, name: nm, props: p });
          }
        }
        return rows;
      };

      data.bra_adm2 = await loadRawFeats(path.join(gb_dir, "BRA_ADM2.geojson"));
      data.pry_adm2 = await loadRawFeats(path.join(gb_dir, "PRY_ADM2.geojson"));
      data.guy_adm2 = await loadRawFeats(path.join(gb_dir, "GUY_ADM2.geojson"));
      data.sur_adm2 = await loadRawFeats(path.join(gb_dir, "SUR_ADM2.geojson"));
      data.per_adm2 = await loadRawFeats(path.join(q_gb_dir, "PER_ADM2.geojson"));

      let guy2_gj = lib.loadJson(path.join(gb_dir, "gadm41_GUY_2.json"));
      data.guy_adm3 = [];
      for (let idx = 0; idx < (guy2_gj.features || []).length; idx++) {
        let ft = guy2_gj.features[idx];
        let p = ft.properties || {};
        let nm_raw = String(p.NAME_2 || "").trim();
        if (!nm_raw || !ft.geometry) continue;
        let g = await lib.repairGeom(ft.geometry);
        if (g && this.geomAreaSync(g) > 1e-8) data.guy_adm3.push({ geom: g, idx: idx, name: nm_raw, props: p });
      }

      let per3_gj = lib.loadJson(path.join(gb_dir, "gadm41_PER_3.json"));
      data.per_adm3 = [];
      let amz_gadm_depts = new Set(["Amazonas", "Loreto", "MadredeDios", "SanMartín", "Ucayali"]);
      for (let idx = 0; idx < (per3_gj.features || []).length; idx++) {
        let ft = per3_gj.features[idx];
        let p = ft.properties || {};
        if (!amz_gadm_depts.has(String(p.NAME_1 || "").trim())) continue;
        let nm_raw = String(p.NAME_3 || "").trim();
        if (!nm_raw || !ft.geometry) continue;
        let g = await lib.repairGeom(ft.geometry);
        if (g && this.geomAreaSync(g) > 1e-8) data.per_adm3.push({ geom: g, idx: idx, name: nm_raw, props: p });
      }

      let guf_gj = lib.loadJson(path.join(PRETA_RAW, "guf_communes.geojson"));
      data.guf_communes = {};
      for (let i = 0; i < (guf_gj.features || []).length; i++) {
        let ft = guf_gj.features[i];
        let p = ft.properties || {};
        let code = String(p.code || "").trim();
        let nom = String(p.nom || "").trim();
        let g = ft.geometry ? (await lib.repairGeom(ft.geometry)) : null;
        if (code && nom && g && this.geomAreaSync(g) > 1e-8) {
          data.guf_communes[code] = { code: code, geom: g, name: nom };
        }
      }

      data.bol24_depts = await this.loadGeojsonGrouped(
        path.join(PRETA_CENSUS, "bolivia_2024_departamentos_bolivia.geojson"),
        "nombre_dep"
      );
      let bol_mun_gj = lib.loadJson(path.join(PRETA_CENSUS, "bolivia_2024_municipios_bolivia_2024.geojson"));
      data.bol24_muns = [];
      let low_bol = new Set(["Beni", "Pando", "Santa Cruz"]);
      for (let idx = 0; idx < (bol_mun_gj.features || []).length; idx++) {
        let ft = bol_mun_gj.features[idx];
        let p = ft.properties || {};
        let dep = String(p.nombre_dep || "").trim();
        if (!low_bol.has(dep)) continue;
        let g = ft.geometry ? (await lib.repairGeom(ft.geometry)) : null;
        if (g && this.geomAreaSync(g) > 1e-8) {
          data.bol24_muns.push({
            dep: dep,
            geom: g,
            idep: String(p.idep || "").trim(),
            idx: idx,
            imun: String(p.imun || "").trim(),
            iprov: String(p.iprov || "").trim(),
            mun: String(p.nombre_mun || "").trim(),
            prov: String(p.nombre_prov || "").trim()
          });
        }
      }

      let aw_gj = lib.loadJson(path.join(PRETA_RAW, "amazon_basin_watershed.geojson"));
      data.amazon_ws = await lib.repairGeom(aw_gj.features[0].geometry);
      let uw_gj = lib.loadJson(path.join(PRETA_RAW, "ucayali_southern_amazon_watershed.geojson"));
      data.ucayali_ws = await lib.repairGeom(uw_gj.features[0].geometry);

      let bra_u = await lib.uGeoms(Object.values(data.bra_adm1));
      let noronha_g = await lib.uGeoms(data.bra_adm2.filter(function (r) { return r.name === "Fernando de Noronha"; }).map(function (r) { return r.geom; }));
      data.noronha_geom = noronha_g;
      let guy_u = await lib.uGeoms(Object.values(data.guy_adm1));
      let sur_u = await lib.uGeoms(Object.values(data.sur_adm1));
      let guf_u = await lib.uGeoms(Object.values(data.guf_communes).map(function (v) { return v.geom; }));
      let pry_u = await lib.uGeoms(Object.values(data.pry_adm1));
      let bol_preta_u = await lib.uGeoms(["Beni", "Pando", "Santa Cruz"].map(function (k) { return data.bol24_depts[k]; }).filter(Boolean));
      let per_preta_u = await lib.uGeoms(["Amazonas", "Loreto", "San Martín", "Madre de Dios", "Ucayali"].map(function (k) { return data.per_adm1[k]; }).filter(Boolean));
      data.preta_modern_env = await lib.uGeoms([bra_u, noronha_g, guy_u, sur_u, guf_u, pry_u, bol_preta_u, per_preta_u].filter(Boolean));
      let aw_clip = await lib.clipGeom(data.amazon_ws, GeosFramework.makeBox(-79.5, -22.0, -48.0, 2.5));
      data.preta_hist_env = await lib.uGeoms([data.preta_modern_env, aw_clip].filter(Boolean));

      let geobr_yrs = [1872, 1900, 1911, 1920, 1933, 1940, 1950, 1960, 1970, 1980, 1991];
      data.geobr = {};
      let geobr_muns = {};
      let total_muns = 0;
      for (let i = 0; i < geobr_yrs.length; i++) {
        let yr = geobr_yrs[i];
        data.geobr[yr] = await this.loadGeobrYear(yr);
        let fp_m = path.join(PRETA_RAW, "geobr_muns", `municipality_${yr}.gpkg`);
        let contents_rows = lib.readSqliteRows(fp_m, "SELECT table_name FROM gpkg_contents");
        let tbl_m = contents_rows[0].table_name;
        let sql_m = `SELECT code_muni, name_muni, abbrev_state, geom FROM '${tbl_m}'`;
        let rows_m = lib.readSqliteRows(fp_m, sql_m);
        let m_rows = [];
        for (let x = 0; x < rows_m.length; x++) {
          let r = rows_m[x];
          if (r.code_muni === null || r.code_muni === undefined || r.name_muni === null || r.name_muni === undefined) continue;
          let cm_num = Number(r.code_muni);
          if (!Number.isFinite(cm_num)) continue;
          let cm_i = Math.round(cm_num);
          if (cm_i <= 0) continue;
          let nm_s = String(r.name_muni).replace(/\s+/g, " ").trim();
          if (!nm_s) continue;
          let g_m = await this.parseGpkgWkb(r.geom);
          if (!g_m || this.geomAreaSync(g_m) <= 1e-8) continue;
          let g_s = await lib.repairGeom(await GeosFramework.simplify(g_m, 0.0007, true));
          if (g_s) {
            m_rows.push({ code: cm_i, geom: g_s, name: nm_s, uf: String(r.abbrev_state || "").trim() });
          }
        }
        geobr_muns[yr] = m_rows;
        total_muns += m_rows.length;
      }
      console.log(`[extract_preta] Loaded geobr_muns (${total_muns} rows) in ${((Date.now() - t0)/1000).toFixed(1)}s`);
      data.geobr_muns = geobr_muns;

      data.sidra_dist_2010 = new Set(lib.loadJson(path.join(PRETA_CENSUS, "ibge_sidra_distritos_2010.json")));
      data.sidra_dist_2022 = lib.loadJson(path.join(PRETA_CENSUS, "ibge_sidra_distritos_2022.json"));
      let d_fp = path.join(PRETA_RAW, "ibge_distritos_2022", "BR_distritos_CD2022.gpkg");
      let d_tbl = lib.readSqliteRows(d_fp, "SELECT table_name FROM gpkg_contents")[0].table_name;
      let d_rows = lib.readSqliteRows(d_fp, `SELECT CD_DIST, NM_DIST, CD_MUN, NM_UF, geom FROM '${d_tbl}' WHERE CD_DIST IS NOT NULL`);
      let raw_dist = {};
      let dist_meta = {};
      for (let i = 0; i < d_rows.length; i++) {
        let r = d_rows[i];
        let cd_s = String(r.CD_DIST).trim();
        if (!cd_s || cd_s === "None" || !r.NM_DIST) continue;
        let g_d = await this.parseGpkgWkb(r.geom);
        if (g_d && this.geomAreaSync(g_d) > 1e-8) {
          if (!raw_dist[cd_s]) raw_dist[cd_s] = [];
          raw_dist[cd_s].push(g_d);
          dist_meta[cd_s] = {
            cd_mun: String(r.CD_MUN).trim(),
            name: String(r.NM_DIST).replace(/\s+/g, " ").trim(),
            uf: String(r.NM_UF || "").trim()
          };
        }
      }
      let bra_adm3 = {};
      for (let [cd_s, gs] of Object.entries(raw_dist)) {
        let g_u = (gs.length === 1) ? gs[0] : (await lib.uGeoms(gs));
        if (!g_u) continue;
        let g_s = await lib.repairGeom(await GeosFramework.simplify(g_u, 0.0007, true));
        if (g_s) bra_adm3[cd_s] = Object.assign({}, dist_meta[cd_s], { cd_dist: cd_s, geom: g_s });
      }
      console.log(`[extract_preta] Loaded bra_adm3 (${Object.keys(bra_adm3).length} districts) in ${((Date.now() - t0)/1000).toFixed(1)}s`);
      data.bra_adm3 = bra_adm3;

      let cap_gj = lib.loadJson(path.join(PRETA_PLATES, "capitanias_cintra_1534", "traced_capitanias_1600.geojson"));
      data.cap_1534 = [];
      for (let i = 0; i < (cap_gj.features || []).length; i++) {
        let ft = cap_gj.features[i];
        if (!ft.geometry) continue;
        data.cap_1534.push({
          code: String(ft.properties.code),
          geom: await lib.repairGeom(ft.geometry),
          name: String(ft.properties.name)
        });
      }
      let b50_gj = lib.loadJson(path.join(PRETA_PLATES, "brasil_colonial_1750", "traced_brasil_1750.geojson"));
      data.bra_1750 = {};
      for (let i = 0; i < (b50_gj.features || []).length; i++) {
        let ft = b50_gj.features[i];
        if (!ft.geometry) continue;
        data.bra_1750[String(ft.properties.name)] = await this.stripSmallInteriors(await lib.repairGeom(ft.geometry), 1.5);
      }

      let ohm_feats = [];
      let ohm_files = ["ohm_preta_al4_cache.geojson", "ohm_preta_extra_cache.geojson"];
      for (let fi = 0; fi < ohm_files.length; fi++) {
        let fp = path.join(PRETA_RAW, ohm_files[fi]);
        if (!fs.existsSync(fp)) continue;
        let ogj = lib.loadJson(fp);
        for (let i = 0; i < (ogj.features || []).length; i++) {
          let ft = ogj.features[i];
          let p = ft.properties || {};
          let g = ft.geometry ? (await lib.repairGeom(ft.geometry)) : null;
          if (!g || this.geomAreaSync(g) < 0.001) continue;
          let y0 = p.y0;
          let y1 = p.y1;
          let yr0 = 0.0;
          let yr1 = 0.0;
          let t0_ts = 0;
          let t1_ts = 0;
          if (y0 !== undefined && y0 !== null && y1 !== undefined && y1 !== null) {
            yr0 = Number(y0);
            yr1 = Number(y1);
            t0_ts = (yr0 > -5000) ? this.ts(Math.trunc(yr0), 1, 1) : this.ts(1400, 1, 1);
            t1_ts = (yr1 >= 90000) ? END_TS : this.ts(Math.trunc(yr1), 1, 1);
          } else {
            t0_ts = this.parseOhmDateTs(p.start_date, false) || this.ts(1400, 1, 1);
            t1_ts = this.parseOhmDateTs(p.end_date, true) || END_TS;
            yr0 = Number(lib.uf_time.tsToDate(t0_ts)[0]);
            yr1 = (t1_ts >= END_TS) ? 99999.0 : Number(lib.uf_time.tsToDate(t1_ts)[0]);
          }
          ohm_feats.push({
            al: String(p.al || "4"),
            geom: g,
            name: String(p.name || "").trim(),
            t_end: t1_ts,
            t_start: t0_ts,
            y0: yr0,
            y1: yr1
          });
        }
      }
      data.ohm = ohm_feats;

      let lcg_levels = {};
      let lcg_tab = path.join(QUIPU_RAW, "national_hgis", "hgis_indias_1701_1808", "LCG_All_levels.tab");
      let lcg_lines = fs.readFileSync(lcg_tab, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
      for (let i = 0; i < lcg_lines.length; i++) {
        let ln = lcg_lines[i].trim().replace(/^"+|"+$/g, "");
        if (!ln) continue;
        let parts = ln.split(";");
        if (parts.length >= 8 && parts[0] !== "ID") {
          let k = parts[1].trim();
          if (!lcg_levels[k]) lcg_levels[k] = new Set();
          lcg_levels[k].add(parts[7].trim());
        }
      }

      let hgis_provs = {};
      let hgis_sub = {};
      let hgis_partidos = {};
      let preta_bbox = GeosFramework.makeBox(-80.0, -34.5, -34.0, 9.2);
      let indias_fp = path.join(QUIPU_RAW, "hgis_indias", "the_geom.gpkg");
      let indias_rows = lib.readSqliteRows(indias_fp, "SELECT Region, Province_1, Name, ILCG_ID, geom FROM LCG");
      let skip_names = new Set(["Lago Titicaca", "Lago Poopo", "Paraguay-indif", "Chaco Sur", "Llanos de Manso", "Llanos de Manso-Oran"]);
      let valid_regs = new Set(["CHA", "RPL", "QUI", "PER"]);
      let trujillo_subs = new Set(["Chachapoyas", "Moyobamba", "Luya y Chillaos", "Luya y Chillaos a Pimpincos"]);
      let part_targets = new Set([
        "RPL|Paraguay", "RPL|Misiones", "RPL|Chaco", "QUI|Maynas", "QUI|Quijos",
        "QUI|Jaen", "CHA|Moxos", "CHA|Chiquitos", "PER|Paititi"
      ]);

      for (let i = 0; i < indias_rows.length; i++) {
        let r = indias_rows[i];
        let reg = String(r.Region || "").trim();
        let ilcg_s = String(r.ILCG_ID || "").trim();
        let nivs = lcg_levels[ilcg_s] || new Set();
        let nm_s = String(r.Name || "").trim();
        let prov_s = String(r.Province_1 || reg).trim();
        let is_frontier_keep = (prov_s === "Paititi") || (prov_s === "Chaco" && nm_s === "Chaco Boreal") || (nm_s === "Guaycurus");
        if (nivs.size > 0 && !is_frontier_keep) {
          if ((nivs.has("Fronteras") || nivs.has("Extranjero")) && !nivs.has("Jurisdiccion") && !nivs.has("Intendencia")) continue;
          if (!nivs.has("Jurisdiccion") && !nivs.has("Intendencia") && !nivs.has("Partido")) continue;
        }
        if (prov_s === "Caguan" || skip_names.has(nm_s) || !valid_regs.has(reg)) continue;
        let parsed_g = await this.parseGpkgWkb(r.geom);
        let g = await lib.clipGeom(parsed_g, preta_bbox);
        if (!g || this.geomAreaSync(g) <= 0.002) continue;
        if (reg === "PER" && prov_s === "Trujillo" && trujillo_subs.has(nm_s)) {
          let sub_k = nm_s.includes("Luya") ? "Luya y Chillaos" : nm_s;
          hgis_sub[sub_k] = hgis_sub[sub_k] ? (await lib.uGeoms([hgis_sub[sub_k], g])) : g;
        } else {
          let key = `${reg}|${prov_s}`;
          hgis_provs[key] = hgis_provs[key] ? (await lib.uGeoms([hgis_provs[key], g])) : g;
          if (part_targets.has(key)) {
            let part_nm = nm_s.replace(/[-_ ]+(?:2|f)$/i, "");
            if (key === "PER|Paititi" && part_nm.toLowerCase().includes("playa de los ahorcados")) continue;
            let pkey = `${reg}|${prov_s}|${part_nm}`;
            if (!hgis_partidos[pkey]) hgis_partidos[pkey] = [];
            hgis_partidos[pkey].push(g);
          }
        }
      }
      data.hgis_provs = hgis_provs;
      data.hgis_sub = hgis_sub;
      let part_map = {};
      for (let [k, v] of Object.entries(hgis_partidos)) {
        let u = await lib.uGeoms(v);
        if (u) part_map[k] = u;
      }
      let om_k = "QUI|Maynas|Omagua";
      if (part_map[om_k] && data.ucayali_ws) {
        let om_north = await lib.diffGeom(part_map[om_k], data.ucayali_ws);
        if (om_north) part_map[om_k] = om_north;
      }
      data.hgis_partidos = part_map;
      if (hgis_provs["RPL|Chaco"]) {
        let chaco_hist = await lib.clipGeom(hgis_provs["RPL|Chaco"], GeosFramework.makeBox(-64.5, -25.5, -57.0, -17.5));
        data.preta_chaco_env = chaco_hist ? (await lib.uGeoms([data.preta_hist_env, chaco_hist])) : data.preta_hist_env;
      } else {
        data.preta_chaco_env = data.preta_hist_env;
      }

      let hdx_pry = {};
      let pry_csv = this.parseCsvDicts(fs.readFileSync(path.join(PRETA_CENSUS, "hdx_cod-ps-pry_pry_admpop_adm2_2023.csv"), "utf8"));
      for (let i = 0; i < pry_csv.length; i++) {
        let nm = String(pry_csv[i].ADM2_NAME || "").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
        nm = nm.replace(/Dr\./g, "Doctor ").replace(/\s+/g, " ").trim();
        if (nm) hdx_pry[this.normKey(nm)] = nm;
      }
      data.hdx_pry_adm2 = hdx_pry;

      let hdx_sur = {};
      let sur_csv = this.parseCsvDicts(fs.readFileSync(path.join(PRETA_CENSUS, "hdx_cod-ps-sur_sur_admpop_adm2_v2.csv"), "utf8"));
      for (let i = 0; i < sur_csv.length; i++) {
        let nm = String(sur_csv[i].ADM2_NL || "").trim();
        let adm1 = String(sur_csv[i].ADM1_NL || "").trim();
        if (nm) hdx_sur[`${this.normKey(adm1)}|${this.normKey(nm)}`] = nm;
      }
      data.hdx_sur_adm2 = hdx_sur;

      let ibge_muns = lib.loadJson(path.join(PRETA_CENSUS, "ibge_municipios.json"));
      data.ibge_mun_names = new Set(ibge_muns.map(function (m) { return m.nome; }));
      let ibge_by_nk = {};
      let ibge_uf_by_nk = {};
      for (let i = 0; i < ibge_muns.length; i++) {
        let m = ibge_muns[i];
        let nk = this.normKey(m.nome);
        if (!ibge_by_nk[nk]) ibge_by_nk[nk] = new Set();
        ibge_by_nk[nk].add(m.nome);
        let uf_obj = ((m.microrregiao || {}).mesorregiao || {}).UF || ((m["regiao-imediata"] || {})["regiao-intermediaria"] || {}).UF;
        if (uf_obj && uf_obj.nome) {
          if (!ibge_uf_by_nk[nk]) ibge_uf_by_nk[nk] = new Set();
          ibge_uf_by_nk[nk].add(uf_obj.nome);
        }
      }
      data.ibge_by_nk = {};
      for (let [k, s] of Object.entries(ibge_by_nk)) data.ibge_by_nk[k] = Array.from(s).sort();
      data.ibge_uf_by_nk = {};
      for (let [k, s] of Object.entries(ibge_uf_by_nk)) data.ibge_uf_by_nk[k] = Array.from(s).sort();

      console.log(`[extract_preta] Loaded all vector sources in ${((Date.now() - t0)/1000).toFixed(1)}s`);
      //Return statement
      return data;
    },

    /**
     * Loads IBGE `geobr` historical Brazilian state GeoPackage for `arg0_year`.
     * @alias preta_loaders.loadGeobrYear
     *
     * @param {number} arg0_year
     * @returns {Promise<Object>}
     */
    async loadGeobrYear (arg0_year) {
      let fp = path.join(PRETA_RAW, "geobr_states", `ststate_${arg0_year}.gpkg`);
      let tbl_rows = lib.readSqliteRows(fp, "SELECT name FROM sqlite_master WHERE type='table'");
      let tbl = tbl_rows.map(function (r) { return r.name; }).find(function (n) {
        return !n.startsWith("gpkg_") && !n.startsWith("rtree_") && !n.startsWith("sqlite_");
      });
      let col_rows = lib.readSqliteRows(fp, `PRAGMA table_info(${tbl})`);
      let nm_col = col_rows.map(function (c) { return c.name; }).find(function (n) {
        return n.toLowerCase().includes("name");
      });
      let rows = lib.readSqliteRows(fp, `SELECT ${nm_col}, geom FROM ${tbl}`);
      let out = {};
      for (let i = 0; i < rows.length; i++) {
        let g = await this.parseGpkgWkb(rows[i].geom);
        if (!g) continue;
        g = await this.stripSmallInteriors(g, 1.5);
        let key = String(rows[i][nm_col] || "").replace(/\s+/g, " ").trim();
        if (key && g) out[key] = out[key] ? (await lib.uGeoms([out[key], g])) : g;
      }
      //Return statement
      return out;
    },

    /**
     * Loads GeoJSON features grouped and unioned by `arg1_prop`.
     * @alias preta_loaders.loadGeojsonGrouped
     *
     * @param {string} arg0_path
     * @param {string} [arg1_prop="shapeName"]
     * @returns {Promise<Object>}
     */
    async loadGeojsonGrouped (arg0_path, arg1_prop) {
      let prop = arg1_prop || "shapeName";
      let gj = lib.loadJson(arg0_path);
      let by_nm = {};
      let feats = gj.features || [];
      for (let i = 0; i < feats.length; i++) {
        let ft = feats[i];
        let p = ft.properties || {};
        let nm = String(p[prop] || "").trim();
        if (!nm || !ft.geometry) continue;
        let g = await lib.repairGeom(ft.geometry);
        if (g && this.geomAreaSync(g) > 1e-8) {
          if (!by_nm[nm]) by_nm[nm] = [];
          by_nm[nm].push(g);
        }
      }
      let out = {};
      for (let [nm, gs] of Object.entries(by_nm)) {
        let u = await lib.uGeoms(gs);
        if (u) out[nm] = u;
      }
      //Return statement
      return out;
    },

    /**
     * Returns ASCII-folded lowercase alphanumeric key for deterministic lookups.
     * @alias preta_loaders.normKey
     *
     * @param {string} arg0_s
     * @returns {string}
     */
    normKey (arg0_s) {
      let s = String(arg0_s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
      //Return statement
      return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    },

    /**
     * Parses RFC4180 CSV text into an array of keyed row objects.
     * @alias preta_loaders.parseCsvDicts
     *
     * @param {string} arg0_text
     * @returns {Array<Object>}
     */
    parseCsvDicts (arg0_text) {
      let text = String(arg0_text || "").replace(/^\uFEFF/, "");
      let rows = [];
      let cur = [];
      let field = "";
      let in_quotes = false;
      for (let i = 0; i < text.length; i++) {
        let ch = text[i];
        if (in_quotes) {
          if (ch === "\"" && text[i + 1] === "\"") {
            field += "\"";
            i++;
          } else if (ch === "\"") {
            in_quotes = false;
          } else {
            field += ch;
          }
        } else {
          if (ch === "\"") {
            in_quotes = true;
          } else if (ch === ",") {
            cur.push(field);
            field = "";
          } else if (ch === "\r" || ch === "\n") {
            if (ch === "\r" && text[i + 1] === "\n") i++;
            cur.push(field);
            rows.push(cur);
            cur = [];
            field = "";
          } else {
            field += ch;
          }
        }
      }
      if (field.length > 0 || cur.length > 0) {
        cur.push(field);
        rows.push(cur);
      }
      if (rows.length < 2) return [];
      let headers = rows[0];
      let out = [];
      for (let r = 1; r < rows.length; r++) {
        if (rows[r].length === 1 && rows[r][0] === "") continue;
        let obj = {};
        for (let c = 0; c < headers.length; c++) obj[headers[c]] = (rows[r][c] !== undefined) ? rows[r][c] : "";
        out.push(obj);
      }
      //Return statement
      return out;
    },

    /**
     * Parses a GeoPackage WKB geometry blob into a valid polygonal GeoJSON object.
     * @alias preta_loaders.parseGpkgWkb
     *
     * @param {Buffer|Uint8Array} arg0_blob
     * @returns {Promise<Object|null>}
     */
    async parseGpkgWkb (arg0_blob) {
      if (!arg0_blob || arg0_blob.length < 12) return null;
      let buf = Buffer.isBuffer(arg0_blob) ? arg0_blob : Buffer.from(arg0_blob);
      if (buf[0] !== 0x47 || buf[1] !== 0x50) return null;
      let eb_map = [0, 32, 48, 48, 64];
      let eb = eb_map[(buf[3] >> 1) & 0x07] || 0;
      if (8 + eb >= buf.length) return null;
      let gj = await GeosFramework.wkbToGeojson(buf.subarray(8 + eb));
      //Return statement
      return gj ? (await lib.repairGeom(gj)) : null;
    },

    /**
     * Parses OHM date strings into UF timestamps.
     * @alias preta_loaders.parseOhmDateTs
     *
     * @param {*} arg0_str
     * @param {boolean} [arg1_is_end=false]
     * @returns {number|null}
     */
    parseOhmDateTs (arg0_str, arg1_is_end) {
      let is_end = Boolean(arg1_is_end);
      if (arg0_str === null || arg0_str === undefined) return is_end ? END_TS : null;
      let s = String(arg0_str).trim();
      let low = s.toLowerCase();
      if (!s || low === "none" || low === "null" || low === "nan") return is_end ? END_TS : null;
      let parsed = lib.uf_time.parseDateStr(s, 1, 1);
      if (!parsed) return is_end ? END_TS : null;
      let y = parsed[0];
      let m = parsed[1];
      let d = parsed[2];
      let is_leap = (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0));
      let mdays = [31, is_leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      d = Math.min(Math.max(1, d), mdays[m - 1]);
      //Return statement
      return lib.uf_time.dateToTs(y, m, d);
    },

    /**
     * Strips tiny interior enclave/reservoir holes smaller than `arg1_max_deg2`.
     * @alias preta_loaders.stripSmallInteriors
     *
     * @param {Object|null} arg0_geom
     * @param {number} [arg1_max_deg2=0.15]
     * @returns {Promise<Object|null>}
     */
    async stripSmallInteriors (arg0_geom, arg1_max_deg2) {
      let max_deg2 = (arg1_max_deg2 !== undefined) ? arg1_max_deg2 : 0.15;
      let g = await lib.repairGeom(arg0_geom);
      if (!g) return null;
      let polys = (g.type === "Polygon") ? [g.coordinates] : (g.coordinates || []);
      let cleaned = [];
      for (let i = 0; i < polys.length; i++) {
        let rings = polys[i];
        if (!rings || rings.length === 0) continue;
        let out_rings = [rings[0]];
        for (let h = 1; h < rings.length; h++) {
          if (Math.abs(lib.ringSignedArea(rings[h])) >= max_deg2) out_rings.push(rings[h]);
        }
        cleaned.push({ coordinates: out_rings, type: "Polygon" });
      }
      //Return statement
      return lib.uGeoms(cleaned);
    },

    /**
     * Shorthand wrapper around `uf_time.dateToTs`.
     * @alias preta_loaders.ts
     *
     * @param {number} arg0_y
     * @param {number} [arg1_m=1]
     * @param {number} [arg2_d=1]
     * @returns {number}
     */
    ts (arg0_y, arg1_m, arg2_d) {
      let m = (arg1_m !== undefined) ? arg1_m : 1;
      let d = (arg2_d !== undefined) ? arg2_d : 1;
      //Return statement
      return lib.uf_time.dateToTs(Math.trunc(arg0_y), Math.trunc(m), Math.trunc(d));
    }
  };

  module.exports = preta_loaders;
}

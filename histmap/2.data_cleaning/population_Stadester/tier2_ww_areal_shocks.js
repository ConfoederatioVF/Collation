//Applies historical areal WWI and WWII rate-of-change adjustments to Tier-2 smaller settlements via
//contemporaneous historical sub-administrative GeoJSON polygons and chapter research series.
//Streams one shard at a time (Pass 1 + Pass 2) and mirrors across TRANS, STAD5, and Dataview cleanly.

let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

let {
  DV_DIR,
  REGISTRY_PATH,
  STAD5_DIR,
  StadesterShardStreamUtils,
  TRANS_DIR
} = require("./stadester_shard_stream_utils.js");

let POP_REG_DIR = path.join(global.main_dir, "histmap/1.data_raw/population_regional");

//WWI & WWII historical chapter specs across belligerent and affected VISCOUNT macroregions
let WW_CHAPTER_SPECS = [
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "MAGNETIC"], region: "MAGNETIC", stem: "world_wars_and_interwar_europe" },
  { citations: ["SHK_S90_Prost2014", "POLARIS"], region: "POLARIS", stem: "russian_civil_war" },
  { citations: ["SHK_S97_Weinberg1994", "SHK_S97_Krivosheev1997", "POLARIS"], region: "POLARIS", stem: "soviet_lenin_stalin" },
  { citations: ["SHK_S90_Prost2014", "SHK_S90_Afkhami2020", "HANDBOOK"], region: "HANDBOOK", stem: "ottoman_empire_mena" },
  { citations: ["SHK_S90_Afkhami2020", "HANDBOOK"], region: "HANDBOOK", stem: "safavid_afsharid_qajar_iran" },
  { citations: ["SHK_S97_Weinberg1994", "HANDBOOK"], region: "HANDBOOK", stem: "modern_iran" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "HANDBOOK"], region: "HANDBOOK", stem: "mandates_levant_iraq_cyprus" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "HANDBOOK"], region: "HANDBOOK", stem: "colonial_north_africa" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "HANDBOOK"], region: "HANDBOOK", stem: "khedivate_british_egypt" },
  { citations: ["SHK_S90_Prost2014", "HANDBOOK"], region: "HANDBOOK", stem: "russian_transcaucasia" },
  { citations: ["SHK_S97_Weinberg1994", "SHK_S97_Krivosheev1997", "HANDBOOK"], region: "HANDBOOK", stem: "soviet_postsoviet_transcaucasia" },
  { citations: ["SHK_S97_Weinberg1994", "HANDBOOK"], region: "HANDBOOK", stem: "republic_of_turkey" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "CASTLE"], region: "CASTLE", stem: "meiji_and_imperial_japan" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "CASTLE"], region: "CASTLE", stem: "korea_under_japanese_occupation" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "INDUS"], region: "INDUS", stem: "british_india_1857_to_partition" },
  { citations: ["SHK_S97_Weinberg1994", "JADE"], region: "JADE", stem: "republican_and_transitional_era" },
  { citations: ["SHK_S97_Weinberg1994", "SHK_S97_Krivosheev1997", "JADE"], region: "JADE", stem: "mongolia_modern_era" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "french_indochina" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "konbaung_and_british_burma" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "dutch_east_indies" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "spanish_and_american_philippines" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "british_malaya_singapore_borneo_brunei" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "portuguese_timor" },
  { citations: ["SHK_S97_Weinberg1994", "MANDALA"], region: "MANDALA", stem: "rattanakosin_siam" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Krivosheev1997", "SARAY"], region: "SARAY", stem: "civil_war_basmachi_and_early_soviet" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "NICETHI"], region: "NICETHI", stem: "colonial_east_africa" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "NICETHI"], region: "NICETHI", stem: "colonial_horn_sudan" },
  { citations: ["SHK_S90_Prost2014", "SHK_S89_AOFAnnuaire1936", "NICETHI"], region: "NICETHI", stem: "colonial_west_sahel" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "NICETHI"], region: "NICETHI", stem: "colonial_equatoria_congo" },
  { citations: ["SHK_S97_Weinberg1994", "AUSTRAL"], region: "AUSTRAL", stem: "colonial_new_guinea" },
  { citations: ["SHK_S97_Weinberg1994", "AUSTRAL"], region: "AUSTRAL", stem: "colonial_island_melanesia" },
  { citations: ["SHK_S97_Weinberg1994", "AUSTRAL"], region: "AUSTRAL", stem: "colonial_micronesia" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "AUSTRAL"], region: "AUSTRAL", stem: "modern_australia" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "AUSTRAL"], region: "AUSTRAL", stem: "colonial_new_zealand" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "CENTAUR"], region: "CENTAUR", stem: "united_states_post_independence" },
  { citations: ["SHK_S90_Prost2014", "SHK_S97_Weinberg1994", "CENTAUR"], region: "CENTAUR", stem: "canada_post_confederation" }
];

let Tier2WwArealShocks = {
  /**
   * Auto-derives WWI (`S90`, 1914..1921) and/or WWII (`S97`, 1937..1950) anchor windows directly from a
   * historical subregion's benchmark population series, returning only windows genuinely spanned by research.
   *
   * @param {Object} arg0_pop_map
   *
   * @returns {Array<Object>}
   */
  deriveWindowsForSubregion: function (arg0_pop_map) {
    //Convert from parameters
    let pop_map = arg0_pop_map || {};
    let yrs = Object.keys(pop_map)
      .map(Number)
      .filter(function (y) { return Number.isFinite(y) && Number(pop_map[String(y)]) > 0; })
      .sort(function (a, b) { return a - b; });

    //Guard clause
    if (yrs.length < 2) return [];

    let min_y = yrs[0];
    let max_y = yrs[yrs.length - 1];
    let windows = [];

    //1. WWI (S90) window: require span <=1914..>=1918 and at least one census/archive anchor in 1913..1924
    let has_s90_pt = yrs.some(function (y) { return y >= 1913 && y <= 1924; });
    if (min_y <= 1914 && max_y >= 1918 && has_s90_pt) {
      let pre_cand = yrs.filter(function (y) { return y >= 1910 && y <= 1917; });
      let post_cand = yrs.filter(function (y) { return y >= 1918 && y <= 1926; });
      if (post_cand.length > 0) {
        let pre_anchor = pre_cand.includes(1914) ? 1914 :
          (pre_cand.length > 0 ? Math.min(1914, pre_cand[pre_cand.length - 1]) : 1914);
        let post_anchor = post_cand.includes(1921) ? 1921 : post_cand[0];
        if (post_anchor > pre_anchor) {
          let t_yrs = [];
          for (let y = Math.max(1915, pre_anchor + 1); y <= Math.min(1922, post_anchor); y++) t_yrs.push(y);
          if (t_yrs.length > 0)
            windows.push({ id: "S90", post_anchor: post_anchor, pre_anchor: pre_anchor, target_years: t_yrs });
        }
      }
    }

    //2. WWII (S97) window: require span <=1940..>=1944 and at least one census/archive anchor in 1936..1951
    let has_s97_pt = yrs.some(function (y) { return y >= 1936 && y <= 1951; });
    if (min_y <= 1940 && max_y >= 1944 && has_s97_pt) {
      let pre_cand = yrs.filter(function (y) { return y >= 1935 && y <= 1941; });
      let post_cand = yrs.filter(function (y) { return y >= 1944 && y <= 1951; });
      if (post_cand.length > 0) {
        let raw_pre = pre_cand.includes(1939) ? 1939 :
          (pre_cand.includes(1940) ? 1940 :
            (pre_cand.length > 0 ? pre_cand[pre_cand.length - 1] : 1939));
        let pre_anchor = raw_pre < 1937 ? 1938 : raw_pre;
        let post_anchor = post_cand.includes(1945) ? 1945 :
          (post_cand.includes(1947) ? 1947 : post_cand[0]);
        if (post_anchor > pre_anchor) {
          let t_yrs = [];
          for (let y = Math.max(1938, pre_anchor + 1); y <= post_anchor; y++) {
            if (y < 1975) t_yrs.push(y);
          }
          if (t_yrs.length > 0)
            windows.push({ id: "S97", post_anchor: post_anchor, pre_anchor: pre_anchor, target_years: t_yrs });
        }
      }
    }

    //Return statement
    return windows;
  },


  /**
   * Finds a chapter `<stem>.json5`, `<stem>_settlements.json`, and historical GeoJSON inside `POP_REG_DIR/<region>`.
   *
   * @param {string} arg0_region
   * @param {string} arg1_stem
   *
   * @returns {{ gj_path: string, j5_path: string, sett_path: string }|null}
   */
  findChapterAssets: function (arg0_region, arg1_stem) {
    //Convert from parameters
    let reg = arg0_region;
    let stem = arg1_stem;
    let reg_dir = path.join(POP_REG_DIR, reg);
    if (!fs.existsSync(reg_dir)) return null;

    //Declare local instance variables
    let j5_path = "";
    let sett_path = "";

    let walk = function (arg0_d) {
      if (j5_path) return;
      let ents = fs.readdirSync(arg0_d, { withFileTypes: true });
      for (let i = 0; i < ents.length; i++) {
        let ent = ents[i];
        let fp = path.join(arg0_d, ent.name);
        if (ent.isDirectory()) {
          if (!ent.name.startsWith("_") && ent.name !== "figures" && ent.name !== "papers") walk(fp);
        } else if (ent.name === `${stem}.json5`) {
          j5_path = fp;
          let sp = path.join(arg0_d, `${stem}_settlements.json`);
          if (fs.existsSync(sp)) sett_path = sp;
          return;
        }
      }
    };
    walk(reg_dir);
    if (!j5_path) return null;

    let gj_cands = [
      path.join(reg_dir, "_shared/gis/chapter_subregions", `${stem}_subregions.geojson`),
      path.join(reg_dir, "_shared/gis", `${stem}_subregions.geojson`),
      path.join(reg_dir, "_shared/gis", `${stem}_polygons.geojson`)
    ];
    let gj_path = gj_cands.find(function (p) { return fs.existsSync(p); }) || "";
    if (!gj_path) return null;

    //Return statement
    return { gj_path: gj_path, j5_path: j5_path, sett_path: sett_path };
  },


  /**
   * Smoothly log-interpolates a regional or city population series at `arg1_year`.
   *
   * @param {Object} arg0_pop_map
   * @param {number} arg1_year
   *
   * @returns {number|null}
   */
  interpolatePopSeries: function (arg0_pop_map, arg1_year) {
    //Convert from parameters
    let pop_map = arg0_pop_map || {};
    let target_yr = Number(arg1_year);
    let yrs = Object.keys(pop_map).map(Number).filter(Number.isFinite).sort(function (a, b) { return a - b; });
    if (yrs.length === 0) return null;

    let exact = pop_map[String(target_yr)];
    if (exact !== undefined && exact !== null && Number.isFinite(Number(exact))) return Number(exact);
    if (target_yr <= yrs[0]) return Number(pop_map[String(yrs[0])]);
    if (target_yr >= yrs[yrs.length - 1]) return Number(pop_map[String(yrs[yrs.length - 1])]);

    for (let i = 0; i < yrs.length - 1; i++) {
      let y0 = yrs[i], y1 = yrs[i + 1];
      if (y0 <= target_yr && target_yr <= y1) {
        let p0 = Number(pop_map[String(y0)]);
        let p1 = Number(pop_map[String(y1)]);
        let t = (target_yr - y0) / (y1 - y0);
        if (!(p0 > 0) || !(p1 > 0)) return p0 + (p1 - p0) * t;
        return p0 * Math.pow(p1 / p0, t);
      }
    }
    return null;
  },


  /**
   * Jordan curve point-in-ring test against historical polygons (NO-GEOMETRIC-CLIPPING LAW compliant).
   *
   * @param {number} arg0_lng
   * @param {number} arg1_lat
   * @param {Array<Array<number>>} arg2_ring
   *
   * @returns {boolean}
   */
  pointInRing: function (arg0_lng, arg1_lat, arg2_ring) {
    let inside = false;
    let x = arg0_lng;
    let y = arg1_lat;
    for (let i = 0, j = arg2_ring.length - 1; i < arg2_ring.length; j = i++) {
      let xi = arg2_ring[i][0], yi = arg2_ring[i][1];
      let xj = arg2_ring[j][0], yj = arg2_ring[j][1];
      let intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  },


  /**
   * Checks whether `(lng, lat)` lies inside a GeoJSON Polygon or MultiPolygon feature.
   *
   * @param {number} arg0_lng
   * @param {number} arg1_lat
   * @param {Object} arg2_geometry
   *
   * @returns {boolean}
   */
  pointInGeometry: function (arg0_lng, arg1_lat, arg2_geometry) {
    let geom = arg2_geometry;
    if (!geom || !geom.coordinates) return false;

    let checkPoly = function (arg0_rings) {
      if (!arg0_rings || arg0_rings.length === 0) return false;
      if (!Tier2WwArealShocks.pointInRing(arg0_lng, arg1_lat, arg0_rings[0])) return false;
      for (let h = 1; h < arg0_rings.length; h++) {
        if (Tier2WwArealShocks.pointInRing(arg0_lng, arg1_lat, arg0_rings[h])) return false;
      }
      return true;
    };

    if (geom.type === "Polygon") return checkPoly(geom.coordinates);
    if (geom.type === "MultiPolygon") {
      for (let p = 0; p < geom.coordinates.length; p++) {
        if (checkPoly(geom.coordinates[p])) return true;
      }
    }
    return false;
  },


  /**
   * Preloads all active WWI/WWII historical chapter descriptors and GeoJSON features grouped by macroregion.
   *
   * @returns {Map<string, Array<Object>>}
   */
  loadActiveChaptersByRegion: function () {
    let by_region = new Map();

    for (let i = 0; i < WW_CHAPTER_SPECS.length; i++) {
      let spec = WW_CHAPTER_SPECS[i];
      let assets = this.findChapterAssets(spec.region, spec.stem);
      if (!assets) continue;

      let j5_data = JSON5.parse(fs.readFileSync(assets.j5_path, "utf8"));
      let reg_container = j5_data.regions || j5_data.subregions || {};
      let regions_raw = Array.isArray(reg_container)
        ? reg_container
        : Object.entries(reg_container).map(function (e) { return Object.assign({ id: e[0] }, e[1]); });

      let region_by_id = new Map();
      let region_windows = new Map();
      let has_any_window = false;
      for (let r = 0; r < regions_raw.length; r++) {
        let r_obj = regions_raw[r];
        let rid = String(r_obj.id || r_obj.region_id || r_obj.region_key || "");
        if (!rid) continue;
        region_by_id.set(rid, r_obj);
        let wins = this.deriveWindowsForSubregion(r_obj.population);
        if (wins.length > 0) {
          region_windows.set(rid, wins);
          has_any_window = true;
        }
      }
      if (!has_any_window) continue;

      let gj = JSON.parse(fs.readFileSync(assets.gj_path, "utf8"));
      let features = (gj.features || []).map(function (f) {
        let p = f.properties || {};
        let fid = String(p.region_id || p.id || p.region_key || p.subregion_id || "");
        return { geometry: f.geometry, id: fid };
      }).filter(function (f) { return f.id && region_by_id.has(f.id); });

      let ch_reg_lookup = new Map();
      if (assets.sett_path) {
        let s_raw = JSON.parse(fs.readFileSync(assets.sett_path, "utf8"));
        let s_arr = Array.isArray(s_raw) ? s_raw : Object.entries(s_raw).map(function (e) { return Object.assign({ key: e[0] }, e[1]); });
        for (let s_i = 0; s_i < s_arr.length; s_i++) {
          let sr = s_arr[s_i];
          if (sr && sr.key && sr.region_id && region_by_id.has(String(sr.region_id))) {
            ch_reg_lookup.set(sr.key, String(sr.region_id));
          }
        }
      }

      if (!by_region.has(spec.region)) by_region.set(spec.region, []);
      by_region.get(spec.region).push({
        ch_reg_lookup: ch_reg_lookup,
        chapter: `${spec.region}:${spec.stem}`,
        citations: spec.citations,
        features: features,
        region: spec.region,
        region_by_id: region_by_id,
        region_windows: region_windows,
        stats: {
          adjusted: 0,
          chapter: `${spec.region}:${spec.stem}`,
          polygons: features.length,
          subregions: {}
        }
      });
    }

    //Return statement
    return by_region;
  },


  /**
   * Executes streaming Pass 1 + Pass 2 Tier-2 WWI/WWII historical areal rate adjustments (`--apply` or dry-run).
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Object}
   */
  runArealShocks: function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};
    let apply_mode = Boolean(options.apply);
    let dv_dir = options.dv_dir ? path.resolve(options.dv_dir) : DV_DIR;
    let out_report = options.out_report ? path.resolve(options.out_report) :
      path.join(global.main_dir, "tests/diagnostics/ww1_ww2_tier2_areal_shocks/tier2_ww_areal_report.json");
    let read_dir = options.stad_dir ? path.resolve(options.stad_dir) : STAD5_DIR;
    let trans_dir = options.trans_dir ? path.resolve(options.trans_dir) : TRANS_DIR;

    //Declare local instance variables
    let buf_years = StadesterShardStreamUtils.getBufferYears();
    let chapters_by_region = this.loadActiveChaptersByRegion();
    let cur_src_map = global.StadesterSourceMap.readSourceMap(read_dir) || { sources: {} };
    let cur_old_dict = cur_src_map.sources || {};
    let dens_lists = StadesterShardStreamUtils.initDensityLists(buf_years);
    let dirty_keys_by_shard = new Map();
    let { manifest: cur_man, shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(read_dir);
    let registry = JSON5.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));

    let cit_to_tmp_id = new Map();
    let tmp_id_to_cit = new Map();
    let tmp_seq = 0;
    let unique_cits_set = new Set();

    let assignTmpCitIds = function (arg0_cits) {
      let out = [];
      for (let c of arg0_cits) {
        if (!c) continue;
        unique_cits_set.add(c);
        if (!cit_to_tmp_id.has(c)) {
          tmp_seq++;
          let ts = String(tmp_seq);
          cit_to_tmp_id.set(c, ts);
          tmp_id_to_cit.set(ts, c);
        }
        out.push(cit_to_tmp_id.get(c));
      }
      return out.join(";");
    };

    let report = {
      apply_mode: apply_mode,
      chapters: [],
      cities_adjusted_total: 0,
      cities_initial: 0,
      deletions: 0,
      sample_adjustments: [],
      tier1_protected_skipped: 0,
      unique_sources_after: 0
    };

    //1. Pass 1: Stream one shard at a time
    console.log(`[Tier2WwArealShocks] Streaming ${shard_files.length} shards (apply=${apply_mode})...`);
    for (let i = 0; i < shard_files.length; i++) {
      let sf = shard_files[i];
      let fp = path.join(read_dir, sf.fn);
      let obj = JSON.parse(fs.readFileSync(fp, "utf8"));
      let dirty_set = new Set();
      let region_code = sf.proj_code;
      let reg_chapters = chapters_by_region.get(region_code) || [];

      for (let ck of Object.keys(obj)) {
        let c = obj[ck];
        if (!c || typeof c !== "object") continue;
        report.cities_initial++;

        let resolved_cits = StadesterShardStreamUtils.resolveCleanCitations(c, region_code, cur_old_dict, registry, []);
        let extra_cits = [];
        let city_adjusted_any = false;

        if (reg_chapters.length > 0 && c.population && typeof c.population === "object") {
          let pops = Object.values(c.population).map(Number).filter(Number.isFinite);
          let max_pop = pops.length > 0 ? Math.max.apply(null, pops) : 0;
          let has_tier1_shock = c._war_displacement === true ||
            (Array.isArray(c._shock_years) && c._shock_years.some(function (y) {
              return (y >= 1914 && y <= 1921) || (y >= 1937 && y <= 1950);
            }) && !c._tier2_ww_areal);
          let is_tier1 = max_pop >= 25000 || has_tier1_shock;

          if (is_tier1) {
            report.tier1_protected_skipped++;
          } else {
            let lat = (Array.isArray(c.coords) && c.coords.length >= 2) ? Number(c.coords[0]) : NaN;
            let lng = (Array.isArray(c.coords) && c.coords.length >= 2) ? Number(c.coords[1]) : NaN;
            let applied_window_ids = new Set();

            for (let ch_i = 0; ch_i < reg_chapters.length; ch_i++) {
              if (applied_window_ids.has("S90") && applied_window_ids.has("S97")) break;
              let ch = reg_chapters[ch_i];
              let rid = ch.ch_reg_lookup.get(ck) || "";
              if (!rid && ch.features.length > 0 && Number.isFinite(lat) && Number.isFinite(lng)) {
                for (let f_i = 0; f_i < ch.features.length; f_i++) {
                  if (this.pointInGeometry(lng, lat, ch.features[f_i].geometry)) {
                    rid = ch.features[f_i].id;
                    break;
                  }
                }
              }
              if (!rid || !ch.region_windows.has(rid)) continue;

              let subreg_obj = ch.region_by_id.get(rid);
              let sub_pop_map = subreg_obj.population || {};
              let windows = ch.region_windows.get(rid);

              if (!ch.stats.subregions[rid]) {
                ch.stats.subregions[rid] = {
                  adjusted_cities: 0,
                  after_sum_end: 0,
                  before_sum_end: 0,
                  end_year: null,
                  pre_year: null,
                  subreg_ratio: null
                };
              }

              let city_mod_here = false;
              for (let w_i = 0; w_i < windows.length; w_i++) {
                let win = windows[w_i];
                if (applied_window_ids.has(win.id)) continue;
                let reg_pre = this.interpolatePopSeries(sub_pop_map, win.pre_anchor);
                let reg_post = this.interpolatePopSeries(sub_pop_map, win.post_anchor);
                if (!(reg_pre > 0) || !(reg_post > 0)) continue;
                let reg_end_ratio = reg_post / reg_pre;

                //Require city to already exist at or before pre_anchor AND still be inhabited near pre_anchor (avoid resurrecting extinct prehistoric/ancient/medieval sites!)
                let city_yrs = Object.keys(c.population).map(Number).filter(function (y) {
                  return Number.isFinite(y) && Number(c.population[String(y)]) > 0;
                });
                let city_max_yr = city_yrs.length > 0 ? Math.max.apply(null, city_yrs) : -9999;
                let city_min_yr = city_yrs.length > 0 ? Math.min.apply(null, city_yrs) : 9999;
                if (city_min_yr > win.pre_anchor + 2) continue;
                if (city_max_yr < win.pre_anchor - 50) continue;

                let city_pre = this.interpolatePopSeries(c.population, win.pre_anchor);
                if (!(city_pre > 0)) continue;

                let city_post_cur = Number(c.population[String(win.post_anchor)]);
                let cur_ratio = (Number.isFinite(city_post_cur) && city_post_cur > 0) ? (city_post_cur / city_pre) : null;

                if (cur_ratio === null || Math.abs(cur_ratio - reg_end_ratio) > 0.03) {
                  applied_window_ids.add(win.id);
                  ch.stats.subregions[rid].pre_year = win.pre_anchor;
                  ch.stats.subregions[rid].end_year = win.post_anchor;
                  ch.stats.subregions[rid].subreg_ratio = Number(reg_end_ratio.toFixed(4));
                  if (cur_ratio !== null) ch.stats.subregions[rid].before_sum_end += city_post_cur;

                  let new_end_val = Math.round(Math.max(10, city_pre * reg_end_ratio));
                  ch.stats.subregions[rid].after_sum_end += new_end_val;

                  if (report.sample_adjustments.length < 40) {
                    report.sample_adjustments.push({
                      chapter: ch.chapter,
                      city_key: ck,
                      new_val: new_end_val,
                      old_val: cur_ratio !== null ? city_post_cur : null,
                      pre_val: Math.round(city_pre),
                      pre_year: win.pre_anchor,
                      subregion: rid,
                      subregion_ratio: Number(reg_end_ratio.toFixed(4)),
                      target_year: win.post_anchor
                    });
                  }

                  if (apply_mode) {
                    for (let ty_i = 0; ty_i < win.target_years.length; ty_i++) {
                      let ty = win.target_years[ty_i];
                      if (ty >= 1975) continue; //Protect 1975-2026 GHS-POP
                      let r_ty = this.interpolatePopSeries(sub_pop_map, ty);
                      if (r_ty > 0) {
                        let existing = c.population[String(ty)];
                        if (existing === undefined || cur_ratio === null || Math.abs((existing / city_pre) - (r_ty / reg_pre)) > 0.03) {
                          c.population[String(ty)] = Math.round(Math.max(10, city_pre * (r_ty / reg_pre)));
                        }
                      }
                    }
                    c._tier2_ww_areal = true;
                    if (!Array.isArray(c._shock_years)) c._shock_years = [];
                    if (c._shock_years.indexOf(win.post_anchor) === -1) c._shock_years.push(win.post_anchor);
                    c._shock_years.sort(function (a, b) { return a - b; });
                    for (let c_i = 0; c_i < ch.citations.length; c_i++) extra_cits.push(ch.citations[c_i]);
                  }
                  city_mod_here = true;
                }
              }

              if (city_mod_here) {
                ch.stats.adjusted++;
                ch.stats.subregions[rid].adjusted_cities++;
                city_adjusted_any = true;
              }
            }
          }
        }

        if (city_adjusted_any) {
          report.cities_adjusted_total++;
          dirty_set.add(ck);
          if (apply_mode && extra_cits.length > 0) {
            resolved_cits = StadesterShardStreamUtils.resolveCleanCitations(c, region_code, cur_old_dict, registry, extra_cits);
          }
        }

        if (apply_mode) {
          c.source = assignTmpCitIds(resolved_cits);
          if (c.sources !== undefined) delete c.sources;
          if (c._granular_sources !== undefined) delete c._granular_sources;
          StadesterShardStreamUtils.recordCityDensities(c, buf_years, dens_lists);
        }
      }

      if (apply_mode) {
        dirty_keys_by_shard.set(sf.fn, dirty_set);
        let entries = Object.entries(obj);
        obj = null;
        StadesterShardStreamUtils.streamWriteSingleShardAtomic(path.join(trans_dir, sf.fn), entries);
        entries = null;
      } else {
        obj = null;
      }
      if (typeof global.gc === "function") global.gc();
    }

    for (let ch_list of chapters_by_region.values()) {
      for (let ch of ch_list) {
        report.chapters.push(ch.stats);
        console.log(`[Tier2WwArealShocks] ${ch.stats.chapter}: polygons=${ch.stats.polygons}, adjusted=${ch.stats.adjusted}`);
      }
    }

    //2. Pass 2 (only on --apply): recompute density/buffers + global sorted source map + mirror all 3 dirs
    if (apply_mode) {
      let mirror_res = StadesterShardStreamUtils.runPass2DensityAndSourceMirror({
        buf_years: buf_years,
        cur_man: cur_man,
        dens_lists: dens_lists,
        dirty_keys_by_shard: dirty_keys_by_shard,
        dv_dir: dv_dir,
        shard_files: shard_files,
        stad5_dir: read_dir,
        tmp_id_to_cit: tmp_id_to_cit,
        trans_dir: trans_dir,
        unique_cits_set: unique_cits_set
      });
      report.unique_sources_after = mirror_res.unique_sources;
    }

    fs.mkdirSync(path.dirname(out_report), { recursive: true });
    fs.writeFileSync(out_report, JSON.stringify(report, null, 2));
    console.log(`[Tier2WwArealShocks] Done: apply=${apply_mode}, cities_adjusted_total=${report.cities_adjusted_total}, tier1_protected_skipped=${report.tier1_protected_skipped}`);

    //Return statement
    return report;
  }
};

if (require.main === module) {
  let apply_flag = process.argv.includes("--apply");
  Tier2WwArealShocks.runArealShocks({ apply: apply_flag });
}

module.exports = { Tier2WwArealShocks };

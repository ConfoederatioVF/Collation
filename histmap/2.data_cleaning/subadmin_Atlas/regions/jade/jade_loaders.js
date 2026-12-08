//Import modules
let fs = require("node:fs");
let path = require("node:path");
let shapefile = require("shapefile");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let J_ADM3 = require(path.join(__dirname, "..", "jade_adm3_helpers.js"));
let ju = require(path.join(__dirname, "jade_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let JADE_SHARED_DIR = J_ADM3.JADE_SHARED_DIR;
let GIS_CACHE_DIR = J_ADM3.GIS_CACHE_DIR;
let RAW_SOURCES_DIR = J_ADM3.RAW_SOURCES_DIR;
let SUBADMIN_HGIS_DIR = path.join(JADE_SHARED_DIR, "subadmin");
let GEOREF_DIR = path.join(SUBADMIN_HGIS_DIR, "georef");

let HARTWELL_EXISTING_EN_SUFFIXES = new Set([
  "zhou", "fu", "jun", "jian", "lu", "dao", "sheng", "xingsheng", "dusi", "ting",
  "wei", "suo", "zhilizhou", "si", "xuanfusi", "xuanweishisi", "anfusi", "changguansi",
  "daduhufu", "duhufu", "dudufu", "jiedushisi", "xiadi", "xian", "cheng", "bu", "chu"
]);
let HARTWELL_ZH_END_RE = /[州府軍監道路省司衛所城堡寨鎮廳縣洞處坪局蕃部院國峒]$/;
let WHOLE_TAIWAN_CHGIS_SYS_IDS = new Set([
  "90028", "90029", "90041", "90042", "90043", "90044", "90045", "90046", "90047"
]);

//Initialise functions
{
  /**
   * Loads an Auditor-verified lossless traced GeoJSON from `georef/traced_<plate_id>.geojson`.
   * @alias jade_loaders.loadTracedPlate
   */
  let loadTracedPlate = async function (arg0_plate_id) {
    let fp = path.join(GEOREF_DIR, `traced_${arg0_plate_id}.geojson`);
    let gj = JSON.parse(fs.readFileSync(fp, "utf8"));
    let feats = gj.features || [];
    let out = [];
    for (let i = 0; i < feats.length; i++) {
      let f = feats[i];
      let pr = f.properties || {};
      let nm = String(pr.name || "").replace(/`/g, "'").trim().replace(/\s+/g, " ");
      let g = await lib.repairGeom(f.geometry);
      if (nm && g) out.push({ geometry: g, name: nm });
    }
    //Return statement
    return out;
  };

  /**
   * Returns `{ name: geometry }` object for a traced plate.
   * @alias jade_loaders.tracedByName
   */
  let tracedByName = async function (arg0_plate_id) {
    let recs = await loadTracedPlate(arg0_plate_id);
    let buckets = {};
    for (let i = 0; i < recs.length; i++) {
      let nm = recs[i].name;
      if (!buckets[nm]) buckets[nm] = [];
      buckets[nm].push(recs[i].geometry);
    }
    let out = {};
    for (let [nm, gs] of Object.entries(buckets)) {
      let u = await lib.uGeoms(gs);
      if (u) out[nm] = u;
    }
    //Return statement
    return out;
  };

  /**
   * Loads a geoBoundaries GeoJSON into `{ shapeName: geometry }`.
   * @alias jade_loaders.loadGbGeojson
   */
  let loadGbGeojson = async function (arg0_fn) {
    let fp = path.join(RAW_SOURCES_DIR, arg0_fn);
    let gj = JSON.parse(fs.readFileSync(fp, "utf8"));
    let feats = gj.features || [];
    let buckets = {};
    for (let i = 0; i < feats.length; i++) {
      let f = feats[i];
      let nm = String((f.properties || {}).shapeName || "").trim();
      if (nm === "Guangzhou Province") nm = "Guangdong Province";
      let g = await lib.repairGeom(f.geometry);
      if (nm && g) {
        if (!buckets[nm]) buckets[nm] = [];
        buckets[nm].push(g);
      }
    }
    let out = {};
    for (let [nm, gs] of Object.entries(buckets)) {
      let u = await lib.uGeoms(gs);
      if (u) out[nm] = u;
    }
    //Return statement
    return out;
  };

  /**
   * Loads CHGIS v6 time-series prefectural polygons with exact `BEG_YR..END_YR` intervals.
   * @alias jade_loaders.loadChgisTimeSeries
   */
  let loadChgisTimeSeries = async function () {
    let zp = path.join(GIS_CACHE_DIR, "chgis_v6_pref_pgn_v6_time_pref_pgn_utf_wgs84.zip");
    let feats = await lib.loadZipShapefileFeatures(zp, null, "utf8");
    let out = [];
    for (let i = 0; i < feats.length; i++) {
      let [rec, g] = feats[i];
      let sys_id = String(rec.SYS_ID || "").trim();
      if (WHOLE_TAIWAN_CHGIS_SYS_IDS.has(sys_id)) continue;
      let byr = parseInt(rec.BEG_YR, 10);
      let eyr = parseInt(rec.END_YR, 10);
      if (!Number.isFinite(byr) || !Number.isFinite(eyr)) continue;
      let nm = ju.cleanLatin(rec.NAME_PY);
      let endo = String(rec.NAME_FT || rec.NAME_CH || "").trim();
      if (nm === "Fenfen Ting" || endo === "紛芬廳") {
        nm = "Suifen Ting";
        endo = "綏芬廳";
      }
      if (!nm || !endo || lib.sc.BAD_NAME_RE.test(nm)) continue;
      if ((await lib.approxKm2(g)) < 5.0) continue;
      out.push({
        beg: byr !== 0 ? byr : -221,
        end: eyr !== 0 ? eyr : 1911,
        endonym: endo,
        geometry: g,
        name: nm,
        sys_id: sys_id
      });
    }
    //Return statement
    return out;
  };

  /**
   * Loads CHGIS v6 1820 or 1911 shapefile (`prov` or `pref`), reprojecting Xian80 if needed.
   * @alias jade_loaders.loadChgisSnapshotShapefile
   */
  let loadChgisSnapshotShapefile = async function (arg0_zip_name) {
    let zp = path.join(GIS_CACHE_DIR, arg0_zip_name);
    let zf = lib.openZip(zp);
    let entries = zf.getEntries();
    let shp_ent = entries.find(function (e) { return !e.isDirectory && e.entryName.endsWith(".shp"); });
    if (!shp_ent) return [];
    let base = shp_ent.entryName.slice(0, -4);
    let dbf_ent = entries.find(function (e) { return e.entryName === `${base}.dbf`; });
    let src = await shapefile.open(shp_ent.getData(), dbf_ent ? dbf_ent.getData() : undefined, { encoding: "utf8" });
    let out = [];

    while (true) {
      let rec_it = await src.read();
      if (rec_it.done) break;
      if (!rec_it.value || !rec_it.value.geometry) continue;
      let rec = rec_it.value.properties || {};
      let nm = ju.cleanLatin(rec.NAME_PY);
      let endo = String(rec.NAME_FT || rec.NAME_CH || "").trim();
      if (nm === "Fenfen Ting" || endo === "紛芬廳") {
        nm = "Suifen Ting";
        endo = "綏芬廳";
      }
      if (!nm || !endo || lib.sc.BAD_NAME_RE.test(nm)) continue;
      let g = await lib.reprojectXian80Geom(rec_it.value.geometry);
      if (!g || (await lib.approxKm2(g)) < 5.0) continue;
      out.push({
        endonym: endo,
        geometry: g,
        lev1_ch: String(rec.LEV1_CH || "").trim(),
        lev1_py: ju.cleanLatin(rec.LEV1_PY),
        name: nm
      });
    }
    //Return statement
    return out;
  };

  /**
   * Loads one or more shapefiles from `v5_Hartwell_2010.zip` with clean Latin & Traditional Hanzi.
   * @alias jade_loaders.loadHartwellLayer
   */
  let loadHartwellLayer = async function (arg0_shp_paths, arg1_append_type, arg2_zh_suffixes, arg3_min_km2) {
    let append_type = (arg1_append_type !== undefined) ? Boolean(arg1_append_type) : true;
    let zh_map = arg2_zh_suffixes || {};
    let min_km2 = (arg3_min_km2 !== undefined) ? arg3_min_km2 : 5.0;

    let zp = path.join(GIS_CACHE_DIR, "v5_Hartwell_2010.zip");
    let zf = lib.openZip(zp);
    let entry_map = {};
    let entries = zf.getEntries();
    for (let i = 0; i < entries.length; i++) entry_map[entries[i].entryName] = entries[i];

    let out = [];
    let sorted_paths = arg0_shp_paths.slice().sort();
    for (let pi = 0; pi < sorted_paths.length; pi++) {
      let sn = sorted_paths[pi];
      let shp_ent = entry_map[sn];
      if (!shp_ent) continue;
      let dbf_ent = entry_map[`${sn.slice(0, -4)}.dbf`];
      let is_yuan_lu = sn.endsWith("v5_1290_chin_chn_1290_l.shp") || sn.endsWith("v5_1290_circ_lb_1290_l.shp");
      let src = await shapefile.open(shp_ent.getData(), dbf_ent ? dbf_ent.getData() : undefined, { encoding: "big5" });

      while (true) {
        let rec_it = await src.read();
        if (rec_it.done) break;
        if (!rec_it.value || !rec_it.value.geometry) continue;
        let rec = rec_it.value.properties || {};
        let code = String(rec.CODE || "").trim();
        let nm_raw = ju.cleanLatin(rec.H_PINYIN_N);
        let adm_ty = ju.cleanLatin(rec.H_ADMIN_TY);
        let endo = String(rec.H_UNICODE_ || "").trim().replace(/ㄦ/g, "兒");
        if ((!endo || endo.includes("\ufffd")) && rec.H_CHIN_PRF !== undefined) {
          endo = String(rec.H_CHIN_PRF || "").trim().replace(/ㄦ/g, "兒");
        }
        let ty_low = adm_ty.toLowerCase();
        let is_yuan_prot = ["Y910000000001", "Y920000000001", "Y930000000001"].includes(code);
        if (
          !nm_raw
          || nm_raw === "00"
          || /^\d+$/.test(nm_raw)
          || nm_raw.toLowerCase().includes("aboriginal")
          || ty_low.includes("independent")
          || (ty_low.includes("dependent") && !is_yuan_prot)
          || ty_low.includes("hanguo")
          || ["Y940000000001", "M000000000000"].includes(code)
          || (is_yuan_lu && code === "Y450000000001")
          || !endo
          || endo.includes("\ufffd")
        ) {
          continue;
        }

        if (["盧", "盧州", "盧州路"].includes(endo) && !code.startsWith("L")) {
          endo = `廬${endo.slice(1)}`;
        } else if (["務", "務州", "務州路"].includes(endo)) {
          endo = `婺${endo.slice(1)}`;
        } else if (endo === "凊州") {
          endo = "清州";
        } else if (endo === "雃" && String(rec.H_CHIN_PRF || "").trim() === "雅") {
          endo = "雅";
        } else if (endo === "永寧宣撫四") {
          endo = "永寧宣撫司";
        }

        let nm_low_words = nm_raw.toLowerCase().split(/\s+/);
        let last_word = nm_low_words.length > 0 ? nm_low_words[nm_low_words.length - 1] : "";
        let nm_compact = nm_raw.toLowerCase().replace(/[^a-z]/g, "");
        let ty_compact = ty_low.replace(/[^a-z]/g, "");
        let has_existing_suffix = (nm_low_words.length >= 2 && HARTWELL_EXISTING_EN_SUFFIXES.has(last_word));
        let disp = nm_raw;
        let skip_tys = new Set(["tributary state", "xiang", "chengfangxiang", "xiadi", "hanguo (khanate)", "chu"]);
        if (append_type && adm_ty && !nm_compact.includes(ty_compact) && !has_existing_suffix && !skip_tys.has(ty_low)) {
          disp = `${nm_raw} ${adm_ty}`;
        } else if (ty_low === "tributary state") {
          disp = nm_raw.replace(/\s+tributary\s+state$/i, "").trim();
        } else if (!adm_ty && endo === "霫") {
          disp = "Xi (Xiwu)";
          endo = "霫部";
        }

        if (zh_map && zh_map[adm_ty] && (endo.length === 1 || !HARTWELL_ZH_END_RE.test(endo))) {
          endo = endo + zh_map[adm_ty];
        }

        let g = await lib.reprojectXian80Geom(rec_it.value.geometry);
        if (!g || (await lib.approxKm2(g)) < min_km2) continue;
        out.push({
          code: code,
          endonym: endo,
          geometry: g,
          name: disp,
          prov_ch: String(rec.H_CHINPROV || "").trim().replace(/ㄦ/g, "兒"),
          prov_py: ju.cleanLatin(rec.H_PROVINCE),
          raw_py: nm_raw
        });
      }
    }
    //Return statement
    return out;
  };

  /**
   * Lists shapefile paths inside `v5_Hartwell_2010.zip` matching `arg0_substr`.
   * @alias jade_loaders.listHartwellShps
   */
  let listHartwellShps = function (arg0_substr) {
    let zp = path.join(GIS_CACHE_DIR, "v5_Hartwell_2010.zip");
    let zf = lib.openZip(zp);
    let entries = zf.getEntries();
    let out = [];
    for (let i = 0; i < entries.length; i++) {
      let en = entries[i].entryName;
      if (en.endsWith(".shp") && en.includes(arg0_substr)) out.push(en);
    }
    //Return statement
    return out.sort();
  };

  /**
   * Builds Colonial (1895-1945), Pre-2010 (25 units), 2010-2014, and 2014-2026 Taiwan polygons.
   * @alias jade_loaders.buildTaiwanRegimes
   */
  let buildTaiwanRegimes = async function (arg0_gb_twn1) {
    let adm1 = Object.assign({}, arg0_gb_twn1);
    let p2 = path.join(RAW_SOURCES_DIR, "gb_TWN_ADM2.geojson");
    let gj2 = JSON.parse(fs.readFileSync(p2, "utf8"));

    let tc_city_set = new Set(["Beitun District", "Central District", "East District", "Nantun District", "North District", "South District", "West District", "Xitun District"]);
    let tn_city_set = new Set(["Annan", "Anping", "Eastern District", "North District", "South District", "West Central District"]);
    let kh_city_set = new Set(["Cianjhen", "Gushan", "Lingya", "Nanzi", "Qianjin", "Qijin", "Sanmin", "Siaogang", "Xinxing", "Yancheng", "Zuoying"]);

    let split_buckets = {};
    let pushSplit = function (k, g) {
      if (!split_buckets[k]) split_buckets[k] = [];
      split_buckets[k].push(g);
    };

    let feats2 = gj2.features || [];
    for (let i = 0; i < feats2.length; i++) {
      let f = feats2[i];
      let dnm = String((f.properties || {}).shapeName || "").trim();
      let g = await lib.repairGeom(f.geometry);
      if (!g) continue;
      let rp = await GeosFramework.representativePoint(g);
      if (!rp) continue;
      let rp_pt = { coordinates: rp, type: "Point" };
      if (adm1.Taichung && (await GeosFramework.contains(adm1.Taichung, rp_pt))) {
        pushSplit(tc_city_set.has(dnm) ? "Taichung City" : "Taichung County", g);
      } else if (adm1.Tainan && (await GeosFramework.contains(adm1.Tainan, rp_pt))) {
        pushSplit(tn_city_set.has(dnm) ? "Tainan City" : "Tainan County", g);
      } else if (adm1.Kaohsiung && (await GeosFramework.contains(adm1.Kaohsiung, rp_pt))) {
        pushSplit(kh_city_set.has(dnm) ? "Kaohsiung City" : "Kaohsiung County", g);
      }
    }

    let pre2010 = {};
    for (let [k, g] of Object.entries(adm1)) {
      if (k === "New Taipei") pre2010["Taipei County"] = g;
      else if (k === "Taipei") pre2010["Taipei City"] = g;
      else if (k === "Taoyuan") pre2010["Taoyuan County"] = g;
      else if (["Taichung", "Tainan", "Kaohsiung"].includes(k)) {
        for (let sub_k of [`${k} City`, `${k} County`]) {
          if (split_buckets[sub_k] && split_buckets[sub_k].length > 0) {
            pre2010[sub_k] = await lib.uGeoms(split_buckets[sub_k]);
          }
        }
      } else {
        pre2010[k] = g;
      }
    }

    let reg_2010_2014 = {};
    for (let [k, g] of Object.entries(adm1)) {
      reg_2010_2014[k === "Taoyuan" ? "Taoyuan County" : k] = g;
    }
    let reg_2014_2026 = Object.assign({}, adm1);

    let col_raw = {
      "Boko Cho": adm1.Penghu || null,
      "Karenko Cho": adm1["Hualien County"] || null,
      "Shinchiku Shu": await lib.uGeoms(["Taoyuan", "Hsinchu", "Hsinchu County", "Miaoli County"].map(function (k) { return adm1[k]; })),
      "Taichu Shu": await lib.uGeoms(["Taichung", "Changhua County", "Nantou County"].map(function (k) { return adm1[k]; })),
      "Taihoku Shu": await lib.uGeoms(["Taipei", "New Taipei", "Keelung", "Yilan County"].map(function (k) { return adm1[k]; })),
      "Tainan Shu": await lib.uGeoms(["Yunlin County", "Chiayi", "Chiayi County", "Tainan"].map(function (k) { return adm1[k]; })),
      "Taito Cho": adm1["Taitung County"] || null,
      "Takao Shu": await lib.uGeoms(["Kaohsiung", "Pingtung County"].map(function (k) { return adm1[k]; }))
    };
    let colonial = {};
    for (let [k, v] of Object.entries(col_raw)) {
      if (v) {
        let rep = await lib.repairGeom(v);
        if (rep) colonial[k] = rep;
      }
    }

    //Return statement
    return {
      colonial: colonial,
      pre2010: pre2010,
      reg_2010_2014: reg_2010_2014,
      reg_2014_2026: reg_2014_2026
    };
  };

  /**
   * Builds clean non-overlapping Tier-1 Tibet Triad (`utsang`, `kham`, `amdo`).
   * @alias jade_loaders.buildTibetTriad
   */
  let buildTibetTriad = async function (arg0_chgis_1820_pref, arg1_chgis_1911_pref, arg2_hw_zh) {
    let utsang_hw = await loadHartwellLayer(["v5_Hartwell/v5_1391_pref_wsx_1391_p.shp"], true, arg2_hw_zh);
    let kham_hw = await loadHartwellLayer(["v5_Hartwell/v5_1391_pref_dg_1391_p.shp"], true, arg2_hw_zh);
    let utsang_g = utsang_hw.length > 0 ? await lib.uGeoms(utsang_hw.map(function (r) { return r.geometry; })) : null;
    let kham_g = kham_hw.length > 0 ? await lib.uGeoms(kham_hw.map(function (r) { return r.geometry; })) : null;

    let ch_xz = arg0_chgis_1820_pref.filter(function (r) { return r.name === "Xizang" || r.name === "Xizangdifang"; }).map(function (r) { return r.geometry; });
    let ch_kh = arg1_chgis_1911_pref.filter(function (r) { return ["Xizangkangbu", "Dengke Fu", "Baan Fu", "Kangding Fu"].includes(r.name); }).map(function (r) { return r.geometry; });
    let ch_qh = arg0_chgis_1820_pref.filter(function (r) { return r.lev1_ch === "青海" || r.name === "Qinghai"; }).map(function (r) { return r.geometry; });
    let amdo_g = ch_qh.length > 0 ? await lib.uGeoms(ch_qh) : null;

    if (ch_xz.length > 0) utsang_g = await lib.uGeoms((utsang_g ? [utsang_g] : []).concat(ch_xz));
    if (ch_kh.length > 0) kham_g = await lib.uGeoms((kham_g ? [kham_g] : []).concat(ch_kh));

    if (kham_g && amdo_g) kham_g = (await ju.safeDiff(kham_g, amdo_g)) || kham_g;
    kham_g = await ju.dropFarStrayParts(kham_g, 5.5, null, null, 35.5, null);
    if (utsang_g && amdo_g) utsang_g = (await ju.safeDiff(utsang_g, amdo_g)) || utsang_g;
    if (utsang_g && kham_g) utsang_g = (await ju.safeDiff(utsang_g, kham_g)) || utsang_g;

    //Return statement
    return { amdo: amdo_g, kham: kham_g, utsang: utsang_g };
  };

  /**
   * Builds historical Steppe, Xinjiang & Manchuria geometry pool from verified vectors.
   * @alias jade_loaders.buildSteppePool
   */
  let buildSteppePool = async function (arg0_chgis_1820_pref, arg1_chgis_1911_pref) {
    let m1636 = await tracedByName("mongolia_1636_svg");
    let m1911 = await tracedByName("qing_mongolia_1911_svg");
    let q1689 = await tracedByName("qing_1689");
    let t600 = await tracedByName("turkic_ew_600");

    let w_steppe = await lib.uGeoms([m1636["Altan Khanate (Khotogoid)"], m1636["Zasagt Khanate"], m1911["Khovd Frontier"], m1911["Zasagtu Khan Aimag"]]);
    let c_steppe = await lib.uGeoms([m1636["Tusheet Khanate (with Alasha & Tumeds)"], m1911["Sain Noyon Khan Aimag"], m1911["Tushiyetu Khan Aimag"], m1911["Khovsgol Uriankhai"]]);
    let e_steppe = await lib.uGeoms([m1636["Setsen Khanate (with Barga)"], m1911["Setsen Khan Aimag"], m1911["Dariganga Pasture"]]);
    let inner_w = await lib.uGeoms([m1911["Ejene Torghud"], m1911["Alashan Oolod"], m1911["Yeke Juu League (Ordos)"], m1911["Ulaanqab League"], m1911["Guihua Tumed (Suiyuan)"]]);
    let inner_e = await lib.uGeoms([m1911.Chahar, m1911["Shilingol League"], m1911["Juu Uda League"], m1911["Josotu League"], m1911["Jirim League"]]);

    if (inner_w && inner_e) inner_w = (await ju.safeDiff(inner_w, inner_e)) || inner_w;
    if (c_steppe) {
      for (let mk of [w_steppe, inner_w, inner_e]) {
        if (mk) c_steppe = (await ju.safeDiff(c_steppe, mk)) || c_steppe;
      }
    }
    c_steppe = await ju.dropFarStrayParts(c_steppe, 7.5);
    if (e_steppe) {
      for (let mk of [c_steppe, inner_w, inner_e]) {
        if (mk) e_steppe = (await ju.safeDiff(e_steppe, mk)) || e_steppe;
      }
    }

    let xj_by_nm = {};
    let altai_gs = [];
    for (let i = 0; i < arg1_chgis_1911_pref.length; i++) {
      let r = arg1_chgis_1911_pref[i];
      if (r.lev1_ch === "新疆") xj_by_nm[r.name] = r.geometry;
      if (r.name.toLowerCase().includes("ertai")) altai_gs.push(r.geometry);
    }
    let dz_list = ["Dihua Fu", "Zhenxi Ting", "Ku'erkalawusu Ting", "Yili Fu", "Ta'erbahatai Ting", "Jinghe Ting"].map(function (k) { return xj_by_nm[k]; }).concat(altai_gs);
    let dzungar_basin = (await lib.uGeoms(dz_list)) || (await lib.uGeoms([m1636["Dzungar Khanate"], q1689["Dzungar Khanate"]]));
    let turfan_g = (await lib.uGeoms([xj_by_nm["Tulufan Ting"], xj_by_nm["Hami Ting"]])) || m1636["Turfan Khanate"] || null;
    let yarkent_g = (await lib.uGeoms(["Wensu Fu", "Yanqi Fu", "Kuche Zhou", "Wushi Ting", "Shule Fu", "Shache Fu", "Hetian Zhou", "Yingjisha'er Ting"].map(function (k) { return xj_by_nm[k]; }))) || m1636["Yarkent Khanate"] || null;

    if (w_steppe && dzungar_basin) w_steppe = (await ju.safeDiff(w_steppe, dzungar_basin)) || w_steppe;
    if (dzungar_basin) {
      for (let sub_g of [turfan_g, yarkent_g]) {
        if (sub_g) dzungar_basin = (await ju.safeDiff(dzungar_basin, sub_g)) || dzungar_basin;
      }
    }
    if (turfan_g && yarkent_g) yarkent_g = (await ju.safeDiff(yarkent_g, turfan_g)) || yarkent_g;

    let manchuria_n = m1636["Daurs, Solon & Heilongjiang Peoples"] || t600.Shiwei || null;
    let manchuria_s = m1636["Qing Empire (with Chahars, Khorchin, Hohhot & Ordos)"] || null;
    if (manchuria_n) {
      for (let mk of [e_steppe, inner_e]) {
        if (mk) manchuria_n = (await ju.safeDiff(manchuria_n, mk)) || manchuria_n;
      }
    }
    if (manchuria_s) {
      manchuria_s = (await lib.clipGeom(manchuria_s, GeosFramework.makeBox(120.0, 38.5, 136.0, 52.0))) || manchuria_s;
      for (let mk of [manchuria_n, inner_e, inner_w]) {
        if (mk) manchuria_s = (await ju.safeDiff(manchuria_s, mk)) || manchuria_s;
      }
      manchuria_s = await ju.dropFarStrayParts(manchuria_s, 6.0, null, null, null, 120.5);
    }

    let hexi_oirat = await lib.uGeoms([q1689["Ejin Torghut & Alxa Oirat"], m1636["Tumeds (Hexi)"], m1911["Ejene Torghud"], m1911["Alashan Oolod"]]);
    if (hexi_oirat) {
      for (let mk of [inner_w, dzungar_basin, turfan_g, yarkent_g]) {
        if (mk) hexi_oirat = (await ju.safeDiff(hexi_oirat, mk)) || hexi_oirat;
      }
      hexi_oirat = await ju.dropFarStrayParts(hexi_oirat, 9.0, 0.50);
    }
    if (inner_w && inner_e) inner_w = (await ju.safeDiff(inner_w, inner_e)) || inner_w;
    let yinshan_rim = await lib.uGeoms(["Shilingol League", "Ulaanqab League", "Chahar", "Juu Uda League", "Josotu League", "Jirim League"].map(function (k) { return m1911[k]; }));
    let yunnan_g = await lib.uGeoms(arg0_chgis_1820_pref.filter(function (r) { return r.lev1_ch === "云南"; }).map(function (r) { return r.geometry; }));
    let xixia_g = await lib.uGeoms(arg0_chgis_1820_pref.filter(function (r) {
      return r.lev1_ch === "甘肃" || ["Alashanelute Qi", "Ejinatuerhute Qi", "Yikezhao Meng"].includes(r.name);
    }).map(function (r) { return r.geometry; }));

    //Return statement
    return {
      c_steppe: c_steppe,
      dzungar_basin: dzungar_basin,
      e_steppe: e_steppe,
      hexi_oirat: hexi_oirat,
      inner_e: inner_e,
      inner_w: inner_w,
      manchuria_n: manchuria_n,
      manchuria_s: manchuria_s,
      turfan: turfan_g,
      w_steppe: w_steppe,
      xixia: xixia_g,
      yarkent: yarkent_g,
      yinshan_rim: yinshan_rim,
      yunnan: yunnan_g
    };
  };

  /**
   * Groups CHGIS v6 time-series records by `(name, endonym, spatial_cluster)` with globally unique `entity_uid`s.
   * @alias jade_loaders.groupNonOverlappingChgis
   */
  let groupNonOverlappingChgis = async function (arg0_records, arg1_era_tag, arg2_t_min, arg3_t_max, arg4_adm_level, arg5_source) {
    let buckets = new Map();
    for (let i = 0; i < arg0_records.length; i++) {
      let r = arg0_records[i];
      let b_yr = Math.max(arg2_t_min, r.beg);
      let e_yr = Math.min(arg3_t_max, r.end + 1);
      if (e_yr <= b_yr) continue;
      let rp = await GeosFramework.representativePoint(r.geometry);
      if (!rp) continue;
      let b_key = `${r.name}\x00${r.endonym}`;
      if (!buckets.has(b_key)) buckets.set(b_key, { endo: r.endonym, items: [], nm: r.name });
      buckets.get(b_key).items.push([b_yr, e_yr, r.geometry, rp]);
    }

    let sorted_keys = Array.from(buckets.keys()).sort();
    let grouped = [];
    let uid_seq = {};
    let isl_kws = ["dinghai", "chongming", "taiwan", "penghu", "qiongzhou"];

    for (let ki = 0; ki < sorted_keys.length; ki++) {
      let b_obj = buckets.get(sorted_keys[ki]);
      let nm = b_obj.nm;
      let endo = b_obj.endo;
      let items = b_obj.items.slice().sort(function (a, b) {
        return (a[0] !== b[0]) ? (a[0] - b[0]) : (a[1] - b[1]);
      });

      let clusters = [];
      for (let ii = 0; ii < items.length; ii++) {
        let it = items[ii];
        let placed = false;
        for (let ci = 0; ci < clusters.length; ci++) {
          let cl = clusters[ci];
          let last = cl[cl.length - 1];
          let dist = Math.hypot(last[3][0] - it[3][0], last[3][1] - it[3][1]);
          if (dist < 1.2 && it[0] >= last[1]) {
            cl.push(it);
            placed = true;
            break;
          }
        }
        if (!placed) clusters.push([it]);
      }

      let uid_nm = nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      let is_isl = isl_kws.some(function (k) { return uid_nm.includes(k); });
      for (let ci = 0; ci < clusters.length; ci++) {
        let cl = clusters[ci];
        uid_seq[uid_nm] = (uid_seq[uid_nm] || 0) + 1;
        let c_idx = uid_seq[uid_nm];
        let ivs = [];
        for (let x = 0; x < cl.length; x++) {
          let [b_yr, e_yr, g] = cl[x];
          ivs.push({
            adm_level: arg4_adm_level,
            endonym: endo,
            geom: g,
            name: nm,
            source: arg5_source,
            t_end: ju.ts(e_yr, 1, 1),
            t_start: ju.ts(b_yr, 1, 1)
          });
        }
        grouped.push([`jade_${arg1_era_tag}_${uid_nm}_${c_idx}`, ivs, is_isl, false]);
      }
    }

    //Return statement
    return grouped;
  };

  let jade_loaders = {
    buildSteppePool: buildSteppePool,
    buildTaiwanRegimes: buildTaiwanRegimes,
    buildTibetTriad: buildTibetTriad,
    groupNonOverlappingChgis: groupNonOverlappingChgis,
    listHartwellShps: listHartwellShps,
    loadChgisSnapshotShapefile: loadChgisSnapshotShapefile,
    loadChgisTimeSeries: loadChgisTimeSeries,
    loadGbGeojson: loadGbGeojson,
    loadHartwellLayer: loadHartwellLayer,
    loadTracedPlate: loadTracedPlate,
    tracedByName: tracedByName
  };

  if (typeof global !== "undefined") global.jade_loaders = jade_loaders;
  if (typeof module !== "undefined" && module.exports) module.exports = jade_loaders;
}

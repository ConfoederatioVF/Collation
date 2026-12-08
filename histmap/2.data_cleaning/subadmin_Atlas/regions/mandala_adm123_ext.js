"use strict";

/**
 * Protocol 9.0 ADM1/ADM2/ADM3 coverage extensions for MANDALA.
 * @module regions/mandala_adm123_ext
 */

let fs = require("node:fs");
let path = require("node:path");
let lib = require("./region_extractor_lib");
let mc = require("./mandala/man_common");

let GeosFramework = lib.GeosFramework;
let repairGeom = lib.repairGeom;
let ts = lib.ts;

let BAD_NAME_RE = /(?:\bdisput|\bunknown\b|\bnull\b|\bnone\b|^\s*$|\?|\bwater\b|\blake\b|\bocean\b|^\d+$)/i;
let PAPUA_KEYS = [
  "papua", "irian", "nieuw-guinea", "nieuwe guinea", "manokwari", "fakfak",
  "mimika", "merauke", "hollandia", "schouten", "sorong", "jayapura", "biak",
  "nabire", "merauke", "wamena", "paniai", "yapen", "waropen"
];


/**
 * Normalises name into lowercase `[a-z0-9]` slug matching `mandala_adm123_ext.py`.
 * @alias regions.mandala_adm123_ext.extNormKey
 * @param {string} arg0_text
 * @returns {string}
 */
function extNormKey (arg0_text) {
  //Return statement
  return String(arg0_text || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}


/**
 * Splits mashed CamelCase GADM labels into spaced words.
 * @alias regions.mandala123_ext.splitCamel
 * @param {string} arg0_text
 * @returns {string}
 */
function splitCamel (arg0_text) {
  let txt = String(arg0_text || "").trim();
  if (!txt) return "";
  txt = txt.replace(/([a-z\u00e0-\u1ef9])([A-Z\u00c0-\u1ef8])/g, "$1 $2");
  txt = txt.replace(/([A-Z\u00c0-\u1ef8])([A-Z\u00c0-\u1ef8][a-z\u00e0-\u1ef9])/g, "$1 $2");
  //Return statement
  return txt.replace(/\s+/g, " ").trim();
}


/**
 * Cleans entity label and returns empty string if invalid/disputed/numeric.
 * @alias regions.mandala_adm123_ext.cleanLabel
 * @param {string} arg0_text
 * @returns {string}
 */
function cleanLabel (arg0_text) {
  let txt = String(arg0_text || "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  if (!txt || txt.toUpperCase() === "NA") return "";
  if (BAD_NAME_RE.test(txt)) return "";
  //Return statement
  return txt;
}


/**
 * Returns `true` if label references West New Guinea (belongs to AUSTRAL).
 * @alias regions.mandala_adm123_ext.isPapuaText
 * @param {string} arg0_text
 * @returns {boolean}
 */
function isPapuaText (arg0_text) {
  let low = extNormKey(arg0_text);
  //Return statement
  return PAPUA_KEYS.some((arg0_pk) => low.indexOf(arg0_pk) !== -1);
}


/**
 * Appends an entity specification in the exact schema used by `extract_mandala.js`.
 * @alias regions.mandala_adm123_ext.addSpec
 */
function addSpec (
  arg0_specs,
  arg1_uid,
  arg2_adm_level,
  arg3_intervals,
  arg4_is_island,
  arg5_allow_remote,
  arg6_crk
) {
  if (!arg3_intervals || arg3_intervals.length === 0) return;
  arg0_specs.push({
    adm_level: Math.trunc(arg2_adm_level),
    allow_remote_polity: Boolean(arg5_allow_remote),
    cross_region_key: arg6_crk !== undefined ? arg6_crk : null,
    entity_uid: arg1_uid,
    exclude_sids: new Set(),
    intervals: arg3_intervals,
    is_island: Boolean(arg4_is_island)
  });
}


/**
 * Fast C-level geometry simplification prior to timeline normalisation.
 * @alias regions.mandala_adm123_ext.fastGeom
 * @param {Object|null} arg0_gj
 * @param {number} [arg1_tol=0.0015]
 * @returns {Promise<Object|null>}
 */
async function fastGeom (arg0_gj, arg1_tol) {
  let tol = arg1_tol !== undefined ? arg1_tol : 0.0015;
  let gm = await repairGeom(arg0_gj);
  if (!gm) return null;
  let gm_s = await GeosFramework.simplify(gm, tol, true);
  let rep_s = gm_s ? await repairGeom(gm_s) : null;
  //Return statement
  return rep_s || gm;
}


/**
 * Splits `[t0, t1)` along canonical sovereign regime transitions with `state_id_override`.
 * @alias regions.mandala_adm123_ext.splitRegimes
 */
function splitRegimes (arg0_country, arg1_t0, arg2_t1, arg3_geom, arg4_name, arg5_endo, arg6_lvl, arg7_src) {
  let tables = mc.getMandalaTables();
  let regimes = tables._REGIMES || {};
  let t_end_max = ts(2026, 1, 2);
  let t1 = (arg2_t1 !== null && arg2_t1 !== undefined) ? Math.trunc(arg2_t1) : t_end_max;
  let t0 = Math.trunc(arg1_t0);
  let rows = regimes[arg0_country] || [];
  let out = [];

  for (let i = 0; i < rows.length; i++) {
    let [d0, d1, sid] = rows[i];
    let rt0 = ts(d0[0], d0[1], d0[2]);
    let rt1 = d1 ? ts(d1[0], d1[1], d1[2]) : t_end_max;
    let sa = Math.max(t0, rt0);
    let sb = Math.min(t1, rt1);
    if (sb <= sa) continue;
    let iv = {
      adm_level: Math.trunc(arg6_lvl),
      endonym: arg5_endo,
      geom: arg3_geom,
      name: arg4_name,
      source: arg7_src,
      t_end: (arg2_t1 === null && sb >= t_end_max) ? null : sb,
      t_start: sa
    };
    if (sid !== null && sid !== undefined) iv.state_id_override = sid;
    out.push(iv);
  }
  //Return statement
  return out;
}


/**
 * Extends pre-existing `specs` timestamps backwards smoothly without duplicating UIDs.
 * @alias regions.mandala_adm123_ext.extendExistingSpecs
 * @param {Array<Object>} arg0_specs
 * @param {Object} arg1_meta
 * @returns {Promise<void>}
 */
async function extendExistingSpecs (arg0_specs, arg1_meta) {
  let tables = mc.getMandalaTables();
  let pyu_starts = tables.pyu_starts || {
    MMR_PRE_PYU_THATON: -200,
    MMR_PRE_PYU_BEIKTHANO: -150,
    MMR_PRE_PYU_SRIKSETRA: -50,
    MMR_PRE_PYU_HALIN: -50,
    MMR_PRE_PYU_BINNAKA: -50,
    MMR_PRE_PYU_MAINGMAW: -50,
    MMR_PRE_PYU_TAGAUNG: 150,
    MMR_PRE_PYU_ARAKAN: 350,
    MMR_PRE_PYU_PAGAN: 850
  };
  let lower_burma_1872 = new Set([
    "akyab", "kyaukpyu", "sandoway", "rangoon", "hanthawaddy", "pegu",
    "tharrawaddy", "prome", "bassein", "henzada", "myaungmya", "maubin",
    "pyapon", "toungoo", "thaton", "amherst", "tavoy", "mergui", "salween"
  ]);
  let upper_burma_1886 = new Set([
    "mandalay", "kyaukse", "meiktila", "myingyan", "yamethin", "shwebo",
    "sagaing", "lowerchindwin", "upperchindwin", "katha", "bhamo",
    "myitkyina", "rubymines", "pakokku", "minbu", "magwe", "thayetmyo"
  ]);
  let java_prov_pfxs = ["jogjakarta_", "middenjava_", "oostjava_", "soerakarta_", "westjava_"];
  let srcs = arg1_meta.sources || {};
  let src_raf = srcs.raffles_1815;
  let src_pre900 = srcs.hgis_pre900;
  let src_mon1900 = srcs.siam_1900;
  let src_fic = srcs.french_indochina;
  let src_burma = srcs.burma_1931;
  let cochin_keys = ["bienhoa", "giadinh", "dinhtuong", "vinhlong", "angiang", "hatien"];
  let vnm_mod_start = ts(1976, 7, 2);
  let tha_mod_start = ts(1933, 12, 9);
  let idn_1900 = ts(1900, 1, 1);
  let idn_1971 = ts(1971, 1, 1);
  let pyu_entries = Object.entries(pyu_starts);

  for (let i = 0; i < arg0_specs.length; i++) {
    let sp = arg0_specs[i];
    let uid = String(sp.entity_uid || "").split("::").pop();
    let ivs = sp.intervals || [];
    if (ivs.length === 0) continue;

    for (let x = 0; x < pyu_entries.length; x++) {
      let [pfx_uid, syr] = pyu_entries[x];
      if (uid.startsWith(pfx_uid)) {
        let t0_old = Math.trunc(ivs[0].t_start);
        let t0_new = ts(syr, 1, 1);
        if (t0_new < t0_old) {
          let pre_iv = Object.assign({}, ivs[0], { t_start: t0_new, t_end: t0_old, source: src_pre900 });
          ivs.unshift(pre_iv);
        }
        break;
      }
    }

    if (uid.startsWith("VNM_CHAMPA_")) {
      let t0_old = Math.trunc(ivs[0].t_start);
      let t0_new = ts(192, 1, 1);
      if (t0_new < t0_old) {
        let pre_iv = Object.assign({}, ivs[0], { t_start: t0_new, t_end: t0_old, source: src_pre900 });
        ivs.unshift(pre_iv);
      }
    }

    if (uid.startsWith("IDN_DEI2_")) {
      let sub = uid.slice("IDN_DEI2_".length);
      if (java_prov_pfxs.some((arg0_p) => sub.startsWith(arg0_p)) && Math.trunc(ivs[0].t_start) >= idn_1900) {
        let pre_iv = Object.assign({}, ivs[0], { t_start: ts(1815, 1, 1), t_end: Math.trunc(ivs[0].t_start), source: src_raf });
        ivs.unshift(pre_iv);
      }
    }

    if (uid.startsWith("IDN_ADM2_") && Math.trunc(ivs[0].t_start) === idn_1971) {
      ivs[0].t_start = ts(1950, 8, 17);
      ivs[0].state_id_override = 7370;
    }

    if (uid.startsWith("MMR_1931_")) {
      let nk = extNormKey(String(ivs[0].name || "").replace("District", ""));
      let t0_old = Math.trunc(ivs[0].t_start);
      let target_y = null;
      if (lower_burma_1872.has(nk)) target_y = 1872;
      else if (upper_burma_1886.has(nk)) target_y = 1886;
      if (target_y !== null && ts(target_y, 1, 1) < t0_old) {
        let pre_iv = Object.assign({}, ivs[0], { t_start: ts(target_y, 1, 1), t_end: t0_old, source: src_burma });
        ivs.unshift(pre_iv);
      }
    }

    if (uid.startsWith("THA_ADM1_") && Math.trunc(ivs[0].t_start) === tha_mod_start) {
      let pre_iv = Object.assign({}, ivs[0], {
        t_start: ts(1909, 3, 10),
        t_end: Math.trunc(ivs[0].t_start),
        adm_level: 2,
        source: src_mon1900
      });
      ivs.unshift(pre_iv);
    }

    if (uid.startsWith("VNM_NGUYEN_")) {
      let last = ivs[ivs.length - 1];
      let t_last = Math.trunc(last.t_end !== null && last.t_end !== undefined ? last.t_end : ts(1885, 1, 1));
      let nm_k = extNormKey(String(last.name || "").replace("Province", ""));
      let is_cochin = cochin_keys.some((arg0_ck) => nm_k.indexOf(arg0_ck) !== -1);
      let t_join = is_cochin ? ts(1862, 6, 5) : ts(1887, 10, 17);
      if (t_last < vnm_mod_start) {
        if (t_join > t_last) last.t_end = t_join;
        let post_iv = Object.assign({}, last, {
          t_start: Math.min(t_last, t_join),
          t_end: vnm_mod_start,
          adm_level: 2,
          source: src_fic
        });
        ivs.push(post_iv);
      }
    }

    if (uid.startsWith("VNM_ADM2_") && Math.trunc(ivs[0].t_start) >= vnm_mod_start) {
      let t_split_54 = ts(1954, 7, 21);
      let cy = 16.0;
      if (ivs[0].geom) {
        let c = await GeosFramework.centroid(ivs[0].geom);
        if (c) cy = Number(c[1]);
      }
      ivs[0].state_id_override = 7565;
      let pre_div = Object.assign({}, ivs[0], {
        t_start: t_split_54,
        t_end: Math.trunc(ivs[0].t_start),
        adm_level: 3,
        source: src_fic
      });
      if (cy >= 17.0) pre_div.state_id_override = 7385;
      else delete pre_div.state_id_override;
      ivs.unshift(pre_div);
    }
  }
}


/**
 * Adds historically attested classical and ancient L1 divisions (`-200..950` CE).
 * @alias regions.mandala_adm123_ext.buildPre900L1Specs
 */
async function buildPre900L1Specs (arg0_meta, arg1_mg, arg2_specs) {
  let src = arg0_meta.sources.hgis_pre900;
  let gb_a1 = arg1_mg.gb_adm1 || arg1_mg;
  let vnm = gb_a1.VNM || {};
  let khm = gb_a1.KHM || {};
  let lao = gb_a1.LAO || {};
  let tha = gb_a1.THA || {};
  let idn = gb_a1.IDN || {};
  let mys = gb_a1.MYS || {};

  let u = async (arg0_map, arg1_keys) => await mc.uGeoms(arg1_keys.map((arg0_k) => arg0_map[arg0_k]));

  let vnm_delta = await u(vnm, [
    "Ha Noi", "Hai Phong", "Hai Duong", "Hung Yen", "Bac Ninh", "Ha Nam",
    "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Quang Ninh", "Bac Giang"
  ]);
  let vnm_high = await u(vnm, [
    "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai",
    "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien"
  ]);
  let vnm_jiuzhen = await u(vnm, ["Thanh Hoa", "Nghe An", "Ha Tinh"]);
  let vnm_rinan = await u(vnm, ["Quang Binh", "Quang Tri", "Thua Thien Hue"]);
  let vnm_cochin = await u(vnm, [
    "Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh",
    "Ba Ria-Vung Tau", "Long An", "Tien Giang", "Ben Tre", "Tra Vinh",
    "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho",
    "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau"
  ]);

  let early_l1 = [
    ["VNM_ANT_JIAOZHI", -200, 968, vnm_delta, "Jiaozhi / Giao Chi (Red River Core)", "Giao Chỉ (交趾)", false],
    ["VNM_ANT_VIETBAC", -200, 968, vnm_high, "Northern Viet Highlands (Tay Bac–Viet Bac)", "Việt Bắc – Tây Bắc", false],
    ["VNM_ANT_JIUZHEN", -111, 968, vnm_jiuzhen, "Jiuzhen / Cuu Chan (Thanh–Nghe–Tinh)", "Cửu Chân (九真)", false],
    ["VNM_ANT_RINAN", -111, 550, vnm_rinan, "Rinan / Nhat Nam (Binh–Tri–Thien)", "Nhật Nam (日南)", false],
    ["KHM_ANT_OCEO", 100, 750, vnm_cochin, "Funan / Oc Eo Mekong Delta", "ហ្វូណន (អូរកែវ)", false],
    ["KHM_ANT_VYADHAPURA", 100, 900, await u(khm, ["Takeo", "Kandal", "Phnom Penh", "Prey Veng", "Svay Rieng", "Kampot", "Kep", "Preah Sihanouk", "Koh Kong", "Kampong Speu", "Kampong Cham", "Tbong Khmum"]), "Vyadhapura / Lower Cambodia", "វ្យាធបុរៈ", false],
    ["KHM_ANT_TONLESAP", 400, 900, await u(khm, ["Siem Reap", "Bantey Meanchey", "Battambang", "Pailin", "Oddar Meanchey", "Pursat", "Kampong Chhnang", "Kampong Thom", "Preah Vihear"]), "Tonle Sap / Bhavapura Basin", "ភវបុរៈ", false],
    ["KHM_ANT_LANDCHENLA", 550, 900, await mc.uGeoms(["Stung Treng", "Kratie", "Mondulkiri", "Ratanakiri Province"].map((arg0_k) => khm[arg0_k]).concat(["Champasak", "Attapeu", "Xekong", "Salavan"].map((arg0_k) => lao[arg0_k]))), "Land Chenla / Shreshthapura", "ចេនឡាដីគោក", false],
    ["THA_ANT_LAVO", 450, 950, await u(tha, ["Lopburi Province", "Phra Nakhon Si Ayutthaya Province", "Saraburi Province", "Sing Buri Province", "Ang Thong Province", "Bangkok", "Nonthaburi Province", "Pathum Thani Province", "Samut Prakan Province", "Chon Buri Province", "Chachoengsao Province", "Nakhon Nayok Province", "Prachin Buri Province", "Sa Kaeo Province", "Rayong Province", "Chanthaburi Province", "Trat Province"]), "Lavo Kingdom Core", "ละโว้", false],
    ["THA_ANT_SUPHANNAPHUM", 500, 950, await u(tha, ["Nakhon Pathom Province", "Suphan Buri Province", "Kanchanaburi Province", "Ratchaburi Province", "Samut Sakhon Province", "Samut Songkhram Province", "Phetchaburi Province", "Prachuap Khiri Khan Province", "Chai Nat Province", "Uthai Thani Province"]), "Dvaravati West (Nakhon Pathom–Suphannaphum)", "ทวารวดี (นครปฐม)", false],
    ["THA_ANT_SITHEP", 500, 950, await u(tha, ["Phetchabun Province", "Nakhon Sawan Province", "Phichit Province", "Phitsanulok Province", "Sukhothai Province", "Kamphaeng Phet Province", "Tak Province", "Nakhon Ratchasima Province", "Chaiyaphum Province"]), "Si Thep and Pasak Dvaravati Sphere", "เมืองศรีเทพ", false],
    ["THA_ANT_HARIPHUNCHAI", 660, 950, await u(tha, ["Lamphun Province", "Chiang Mai Province", "Lampang Province", "Mae Hong Son Province"]), "Hariphunchai Realm", "หริภุญชัย", false],
    ["THA_ANT_NGOENYANG", 638, 950, await u(tha, ["Chiang Rai Province", "Phayao Province", "Phrae Province", "Nan Province", "Uttaradit Province"]), "Ngoenyang (Chiang Saen)", "หิรัญนครเงินยาง", false],
    ["THA_ANT_PANPAN", 300, 950, await u(tha, ["Chumphon Province", "Ranong Province", "Surat Thani Province", "Phangnga Province", "Phuket Province", "Krabi Province", "Nakhon Si Thammarat Province", "Trang Province", "Phatthalung Province"]), "Pan Pan and Early Tambralinga", "ตามพรลิงค์", false],
    ["THA_ANT_LANGKASUKA", 100, 950, await u(tha, ["Songkhla Province", "Pattani Province", "Yala Province", "Narathiwat Province", "Satun Province"]), "Langkasuka Realm", "ลังกาสุกะ", false],
    ["MYS_ANT_KEDAH", -200, 950, await u(mys, ["Kedah", "Perlis", "Penang"]), "Ancient Kedah (Kadaram / Kataha)", "കടാരം / Kedah Tua", false],
    ["MYS_ANT_GANGGA", 200, 950, await u(mys, ["Perak", "Selangor", "Negeri Sembilan", "Malacca"]), "Gangga Negara (Dinding–Perak)", "Gangga Negara", false],
    ["MYS_ANT_PAHANG", 100, 950, await u(mys, ["Kelantan", "Terengganu", "Pahang", "Johor"]), "Chi Tu and Old Pahang Realm", "Chih-tu / Inderapura", false],
    ["IDN_ANT_TARUMA_W", 150, 932, await u(idn, ["Banten", "Jakarta Special Capital Region"]), "Western Tarumanagara (Salakanagara–Sunda)", "Tarumanagara Kulon", true],
    ["IDN_ANT_GALUH_E", 400, 932, await repairGeom(idn["West Java"]), "Eastern Tarumanagara and Galuh", "Karajaan Galuh", true],
    ["IDN_ANT_KALINGGA", 600, 1000, await u(idn, ["Central Java", "Special Region of Yogyakarta"]), "Kalingga and Mataram Core", "Medang i Bhumi Mataram", true],
    ["IDN_ANT_KANJURUHAN", 700, 1000, await repairGeom(idn["East Java"]), "Kanjuruhan and East Java Medang", "Medang Watugaluh", true],
    ["IDN_ANT_SRIVIJAYA_PALEMBANG", 550, 950, await u(idn, ["South Sumatra", "Bangka-Belitung Islands", "Lampung", "Bengkulu"]), "Srivijaya Palembang Heartlands", "Śrīvijaya (Palembang)", true],
    ["IDN_ANT_MELAYU_JAMBI", 600, 950, await u(idn, ["Jambi", "Riau", "Riau Islands", "West Sumatra"]), "Melayu Jambi and Minangkabau Interior", "Malayu (Jambi)", true],
    ["IDN_ANT_KUTAI", 400, 950, await u(idn, ["East Kalimantan", "North Kalimantan", "South Kalimantan"]), "Kutai Martadipura and Eastern Borneo", "Kutai Martadipura", true],
    ["IDN_ANT_TANJUNGPURA", 800, 950, await u(idn, ["West Kalimantan", "Central Kalimantan"]), "Tanjungpura Kingdom", "Tanjungpura", true]
  ];

  for (let i = 0; i < early_l1.length; i++) {
    let [uid_sfx, y0, y1, gm, nm, endo, is_isl] = early_l1[i];
    if (!gm) continue;
    addSpec(
      arg2_specs,
      `MANDALA::${uid_sfx}`,
      1,
      [{ t_start: ts(y0, 1, 1), t_end: ts(y1, 1, 1), geom: gm, name: nm, endonym: endo, adm_level: 1, source: src }],
      is_isl
    );
  }
}


/**
 * Parses earliest attested municipal founding/census years from `wd_pop_philippines_munis.json`.
 * @alias regions.mandala_adm123_ext.loadPhlInceptions
 * @returns {Object}
 */
function loadPhlInceptions () {
  let p = path.join(mc.CENSUS_CACHE, "wd_pop_philippines_munis.json");
  let out = {};
  if (!fs.existsSync(p)) return out;
  let data = JSON.parse(fs.readFileSync(p, "utf8"));
  for (let i = 0; i < data.length; i++) {
    let row = data[i];
    let lbl = extNormKey((row.itemLabel || {}).value || "");
    if (!lbl) continue;
    let inc = String((row.inception || {}).value || "").slice(0, 4);
    let dt = String((row.date || {}).value || "").slice(0, 4);
    let yrs = [];
    if (/^\d{4}$/.test(inc)) yrs.push(parseInt(inc, 10));
    if (/^\d{4}$/.test(dt)) yrs.push(parseInt(dt, 10));
    if (yrs.length === 0) continue;
    let yr_min = Math.min.apply(null, yrs);
    if (out[lbl] === undefined || yr_min < out[lbl]) out[lbl] = yr_min;
  }
  //Return statement
  return out;
}


/**
 * Loads simplified geoBoundaries polygons and registers uniform ADM2/ADM3 specs.
 * @alias regions.mandala_adm123_ext.addGbFeatures
 */
async function addGbFeatures (
  arg0_specs,
  arg1_gj_name,
  arg2_uid_prefix,
  arg3_adm_level,
  arg4_start_date,
  arg5_source,
  arg6_end_date,
  arg7_is_island,
  arg8_simplify_tol,
  arg9_country
) {
  let p = path.join(mc.SHARED_GB, arg1_gj_name);
  if (!fs.existsSync(p)) return 0;
  let tol = arg8_simplify_tol !== undefined ? arg8_simplify_tol : 0.0012;
  let tables = mc.getMandalaTables();
  let regimes = tables._REGIMES || {};
  let feats = (JSON.parse(fs.readFileSync(p, "utf8"))).features || [];
  let seen = {};
  let added = 0;
  let t_start = ts(arg4_start_date[0], arg4_start_date[1], arg4_start_date[2]);
  let t_end = arg6_end_date ? ts(arg6_end_date[0], arg6_end_date[1], arg6_end_date[2]) : null;

  for (let i = 0; i < feats.length; i++) {
    let ft = feats[i];
    let props = ft.properties || {};
    let nm = cleanLabel(props.shapeName);
    if (!nm) continue;
    let gm = await fastGeom(ft.geometry, tol);
    if (!gm) continue;
    let nk = extNormKey(nm).slice(0, 28) || "unit";
    seen[nk] = (seen[nk] || 0) + 1;
    let uid_sfx = seen[nk] === 1 ? nk : `${nk}_${seen[nk]}`;
    let ivs = null;
    if (arg9_country && regimes[arg9_country]) {
      ivs = splitRegimes(arg9_country, t_start, t_end, gm, nm, nm, arg3_adm_level, arg5_source);
    } else {
      ivs = [{
        t_start,
        t_end,
        geom: gm,
        name: nm,
        endonym: nm,
        adm_level: Math.trunc(arg3_adm_level),
        source: arg5_source
      }];
    }
    addSpec(arg0_specs, `MANDALA::${arg2_uid_prefix}_${uid_sfx}`, arg3_adm_level, ivs, Boolean(arg7_is_island));
    added += 1;
  }
  //Return statement
  return added;
}


/**
 * Adds all missing ADM2 layers and full Southeast Asian ADM3 hierarchy.
 * @alias regions.mandala_adm123_ext.buildL2AndAdm3Specs
 */
async function buildL2AndAdm3Specs (arg0_meta, arg1_specs) {
  let srcs = arg0_meta.sources || {};
  let ts_end = null;

  //1. Additional ADM2 layers
  await addGbFeatures(arg1_specs, "gb_KHM_ADM2.geojson", "KHM_ADM2", 2, [1953, 11, 9], srcs.gb_khm_adm2, null, false, 0.0012, "KHM");
  await addGbFeatures(arg1_specs, "gb_LAO_ADM2.geojson", "LAO_ADM2", 2, [1953, 11, 9], srcs.gb_lao_adm2, null, false, 0.0012, "LAO");
  await addGbFeatures(arg1_specs, "gb_BRN_ADM2.geojson", "BRN_ADM2", 2, [1906, 1, 1], srcs.gb_brn_adm2, null, true, 0.0008, "BRN");
  await addGbFeatures(arg1_specs, "gb_SGP_ADM2.geojson", "SGP_ADM2", 2, [1991, 1, 1], srcs.gb_sgp_adm2, null, true, 0.0006, "SGP");
  await addGbFeatures(arg1_specs, "gb_TLS_ADM2.geojson", "TLS_ADM2", 2, [1913, 1, 1], srcs.gb_tls_adm2, null, true, 0.0010, "TLS");

  //2. Philippines Municipalities & Cities
  let phl_p = path.join(mc.SHARED_GB, "gb_PHL_ADM3.geojson");
  if (fs.existsSync(phl_p)) {
    let phl_inc = loadPhlInceptions();
    let phl_feats = (JSON.parse(fs.readFileSync(phl_p, "utf8"))).features || [];
    let seen_p = {};
    let ts_46 = ts(1946, 7, 4);
    let ts_72 = ts(1972, 9, 24);
    for (let i = 0; i < phl_feats.length; i++) {
      let ft = phl_feats[i];
      let nm = cleanLabel((ft.properties || {}).shapeName);
      if (!nm) continue;
      let gm = await fastGeom(ft.geometry, 0.0012);
      if (!gm) continue;
      let nk = extNormKey(nm).slice(0, 26) || "mun";
      seen_p[nk] = (seen_p[nk] || 0) + 1;
      let uid = `MANDALA::PHL_MUN_${seen_p[nk] === 1 ? nk : `${nk}_${seen_p[nk]}`}`;
      let c_pt = await GeosFramework.centroid(gm);
      let cx = c_pt ? Number(c_pt[0]) : 120.0;
      let is_kalayaan_spratly = (nk === "kalayaan" && cx < 117.0);
      let inc_yr = is_kalayaan_spratly ? 1978 : (phl_inc[nk] !== undefined ? phl_inc[nk] : 1946);
      let start_yr = Math.max(1946, Math.min(2024, inc_yr));
      let t_start = is_kalayaan_spratly ? ts(1978, 6, 11) : Math.max(ts_46, ts(start_yr, 1, 1));
      let nm_pre = nm.replace(/^(?:Science\s+)?City\s+of\s+/i, "").trim() || nm;
      let ivs = [];
      if (t_start < ts_72) {
        let spl = splitRegimes("PHL", t_start, ts_72, gm, nm_pre, nm_pre, 2, srcs.gb_phl_adm3);
        for (let x = 0; x < spl.length; x++) ivs.push(spl[x]);
      }
      ivs.push({
        t_start: Math.max(t_start, ts_72),
        t_end: ts_end,
        geom: gm,
        name: nm,
        endonym: nm,
        adm_level: 3,
        source: srcs.gb_phl_adm3,
        state_id_override: 7323
      });
      addSpec(arg1_specs, uid, ivs[0].adm_level, ivs, true, is_kalayaan_spratly);
    }
  }

  //3. Myanmar Townships
  let mmr_p = path.join(mc.SHARED_GB, "gb_MMR_ADM3.geojson");
  let mm_csv_p = path.join(mc.CENSUS_CACHE, "mm_gh_myanmar-townships.csv");
  let naypyidaw_tsh = new Set(["detkhinathiri", "oketarathiri", "pokebathiri", "zabuthiri", "zayyarthiri"]);
  let shan_kayah_tsh = new Set();
  if (fs.existsSync(mm_csv_p)) {
    let rows = mc.parseCsvRecords(mm_csv_p);
    for (let i = 0; i < rows.length; i++) {
      let row = rows[i];
      let reg_nm = String(row.Region || "").toLowerCase();
      let tsh_raw = row[" Township"] !== undefined ? row[" Township"] : (row.Township || "");
      let tsh_nm = extNormKey(tsh_raw);
      if (tsh_nm && (reg_nm.indexOf("shan") !== -1 || reg_nm.indexOf("kayah") !== -1 || reg_nm.indexOf("kachin") !== -1)) {
        shan_kayah_tsh.add(tsh_nm);
      }
    }
  }
  if (fs.existsSync(mmr_p)) {
    let mmr_feats = (JSON.parse(fs.readFileSync(mmr_p, "utf8"))).features || [];
    let seen_m = {};
    for (let i = 0; i < mmr_feats.length; i++) {
      let ft = mmr_feats[i];
      let nm = cleanLabel((ft.properties || {}).shapeName);
      if (!nm) continue;
      let gm = await fastGeom(ft.geometry, 0.0012);
      if (!gm) continue;
      let nk = extNormKey(nm).slice(0, 26) || "tsh";
      seen_m[nk] = (seen_m[nk] || 0) + 1;
      let uid = `MANDALA::MMR_ADM3_${seen_m[nk] === 1 ? nk : `${nk}_${seen_m[nk]}`}`;
      let c_pt = await GeosFramework.centroid(gm);
      let cx = c_pt ? Number(c_pt[0]) : 96.0;
      let cy = c_pt ? Number(c_pt[1]) : 20.0;
      let is_hill = shan_kayah_tsh.has(nk) || (cx >= 96.4 && cy >= 19.0) || (cy >= 24.5 && cx >= 96.5);
      let t_start = ts(1948, 1, 4);
      if (naypyidaw_tsh.has(nk)) t_start = ts(2006, 3, 27);
      else if (is_hill) t_start = ts(1959, 4, 29);
      let ivs_m = splitRegimes("MMR", t_start, null, gm, nm, nm, 3, srcs.gb_mmr_adm3);
      addSpec(arg1_specs, uid, 3, ivs_m);
    }
  }

  //4. Malaysia Mukims
  let mys_p = path.join(mc.SHARED_GB, "gb_MYS_ADM3.geojson");
  if (fs.existsSync(mys_p)) {
    let mys_feats = (JSON.parse(fs.readFileSync(mys_p, "utf8"))).features || [];
    let seen_my = {};
    let ts_63 = ts(1963, 9, 16);
    let toTitle = (arg0_s) => arg0_s.toLowerCase().replace(/\b[a-z]/g, (arg0_ch) => arg0_ch.toUpperCase());
    for (let i = 0; i < mys_feats.length; i++) {
      let ft = mys_feats[i];
      let raw_nm = String((ft.properties || {}).shapeName || "").trim();
      let nm = cleanLabel(raw_nm === raw_nm.toUpperCase() ? toTitle(raw_nm) : raw_nm);
      if (!nm) continue;
      let gm = await fastGeom(ft.geometry, 0.0012);
      if (!gm) continue;
      let nk = extNormKey(nm).slice(0, 26) || "mukim";
      seen_my[nk] = (seen_my[nk] || 0) + 1;
      let uid = `MANDALA::MYS_ADM3_${seen_my[nk] === 1 ? nk : `${nk}_${seen_my[nk]}`}`;
      let c_pt = await GeosFramework.centroid(gm);
      let is_east = (c_pt ? Number(c_pt[0]) : 102.0) > 106.0;
      let ivs = [];
      if (!is_east) {
        ivs.push({ t_start: ts(1957, 8, 31), t_end: ts_63, geom: gm, name: nm, endonym: nm, adm_level: 3, source: srcs.gb_mys_adm3, state_id_override: 7404 });
      }
      ivs.push({ t_start: ts_63, t_end: ts_end, geom: gm, name: nm, endonym: nm, adm_level: 3, source: srcs.gb_mys_adm3, state_id_override: 7464 });
      addSpec(arg1_specs, uid, 3, ivs, is_east);
    }
  }

  //5. Cambodia Khum/Sangkat
  await addGbFeatures(arg1_specs, "gb_KHM_ADM3.geojson", "KHM_ADM3", 3, [1953, 11, 9], srcs.gb_khm_adm3, null, false, 0.0015, "KHM");

  //6. Volkstelling 1930 DEI ADM3
  let vt_shp = path.join(mc.RAW_SOURCES, "vt1930_map1930.shp");
  let vt_csv = path.join(mc.RAW_SOURCES, "vt1930_data_administrative_units.csv");
  if (fs.existsSync(vt_shp) && fs.existsSync(vt_csv)) {
    let vt_meta = {};
    let rows = mc.parseCsvRecords(vt_csv);
    for (let i = 0; i < rows.length; i++) {
      let row = rows[i];
      let k = `${String(row.AREA_2 || "").trim()}\u0000${String(row.CODE_2 || "").trim()}\u0000${String(row.NAME_2 || "").trim()}`;
      vt_meta[k] = row;
    }
    let shp_feats = await lib.loadShapefileFeatures(vt_shp, undefined, "latin1");
    let grouped = {};
    for (let i = 0; i < shp_feats.length; i++) {
      let [rec, gm] = shp_feats[i];
      let a2 = String(rec.AREA_2 || "").trim();
      let c2 = String(rec.CODE_2 || "").trim();
      let n2 = String(rec.NAME_2 || "").trim();
      if (isPapuaText(`${a2} ${n2}`)) continue;
      let k = `${a2}\u0000${c2}\u0000${n2}`;
      let meta_r = vt_meta[k];
      if (!meta_r) continue;
      let adm_txt = [meta_r.adm0, meta_r.adm1, meta_r.adm2, meta_r.adm3].map((arg0_v) => String(arg0_v || "")).join(" ");
      if (isPapuaText(adm_txt)) continue;
      if (gm) {
        if (!grouped[k]) grouped[k] = [a2, c2, n2, []];
        grouped[k][3].push(gm);
      }
    }
    let grp_keys = Object.keys(grouped).sort((a, b) => a.localeCompare(b));
    for (let i = 0; i < grp_keys.length; i++) {
      let k = grp_keys[i];
      let [a2, c2, n2, g_list] = grouped[k];
      let meta_r = vt_meta[k];
      let nm = cleanLabel(meta_r.adm3 || n2);
      if (!nm) continue;
      let gm_u = await mc.uGeoms(g_list);
      if (!gm_u) continue;
      let gm = (await GeosFramework.simplify(gm_u, 0.0015, true)) || gm_u;
      let c_pt = await GeosFramework.centroid(gm);
      let cx_vt = c_pt ? Number(c_pt[0]) : 110.0;
      let cy_vt = c_pt ? Number(c_pt[1]) : 0.0;
      if (isPapuaText(`${meta_r.adm1 || ""} ${meta_r.adm2 || ""} ${nm}`)) continue;
      if (cx_vt > 134.8 || (cx_vt > 130.6 && -4.8 < cy_vt && cy_vt < 0.5 && extNormKey(nm).indexOf("seran") === -1)) continue;
      let is_java = String(meta_r.adm0 || "").startsWith("JAVA");
      let t_start = is_java ? ts(1900, 1, 1) : ts(1920, 1, 1);
      let uid = `MANDALA::IDN_VT30_A3_${extNormKey(a2).slice(0, 8)}_${c2}_${extNormKey(nm).slice(0, 18)}`;
      let bnd = GeosFramework.bounds(gm);
      let is_sangihe_talaud = Boolean(bnd && bnd[3] > 3.5 && bnd[0] > 124.0);
      addSpec(
        arg1_specs,
        uid,
        3,
        [{ t_start, t_end: ts(1949, 12, 27), geom: gm, name: `${nm} (DEI)`, endonym: nm, adm_level: 3, source: srcs.vt1930_districts, state_id_override: 5626 }],
        true,
        is_sangihe_talaud
      );
    }
  }

  //7. Modern IDN Kecamatan
  let idn_p = path.join(mc.SHARED_GB, "gadm41_IDN_ADM3.geojson");
  if (fs.existsSync(idn_p)) {
    let hdx_idn = mc.readXlsxSheet(path.join(mc.CENSUS_CACHE, "hdx_idn_idn_adminboundaries_tabulardata.xlsx"), "ADM3");
    let by_code = {};
    for (let i = 0; i < hdx_idn.length; i++) {
      let r = hdx_idn[i];
      if (r.ADM3_PCODE) by_code[String(r.ADM3_PCODE).replace("ID", "").trim()] = r;
    }
    let idn_feats = (JSON.parse(fs.readFileSync(idn_p, "utf8"))).features || [];
    let seen_i = {};
    for (let i = 0; i < idn_feats.length; i++) {
      let ft = idn_feats[i];
      let pr = ft.properties || {};
      let p1 = String(pr.NAME_1 || "");
      if (isPapuaText(p1)) continue;
      let cc3 = String(pr.CC_3 || "").trim();
      let hr = by_code[cc3];
      let raw_nm = (hr && hr.ADM3_EN) ? hr.ADM3_EN : splitCamel(pr.NAME_3 || "");
      let nm = cleanLabel(raw_nm);
      if (!nm) continue;
      let gm = await fastGeom(ft.geometry, 0.0018);
      if (!gm) continue;
      let nk = extNormKey(`${p1}_${nm}`).slice(0, 28) || "kec";
      seen_i[nk] = (seen_i[nk] || 0) + 1;
      let uid = `MANDALA::IDN_ADM3_${seen_i[nk] === 1 ? nk : `${nk}_${seen_i[nk]}`}`;
      let is_maluku = p1.toLowerCase().indexOf("maluku") !== -1;
      let idn_ivs = is_maluku
        ? [
          { t_start: ts(1950, 8, 17), t_end: ts(1950, 11, 5), geom: gm, name: nm, endonym: nm, adm_level: 3, source: srcs.gadm_idn_adm3 },
          { t_start: ts(1950, 11, 5), t_end: ts_end, geom: gm, name: nm, endonym: nm, adm_level: 3, source: srcs.gadm_idn_adm3, state_id_override: 7370 }
        ]
        : [{ t_start: ts(1950, 8, 17), t_end: ts_end, geom: gm, name: nm, endonym: nm, adm_level: 3, source: srcs.gadm_idn_adm3, state_id_override: 7370 }];
      addSpec(arg1_specs, uid, 3, idn_ivs, true, is_maluku);
    }
  }

  //8. Modern THA Tambon
  let tha_p = path.join(mc.SHARED_GB, "gadm41_THA_ADM3.geojson");
  if (fs.existsSync(tha_p)) {
    let hdx_tha = mc.readXlsxSheet(path.join(mc.CENSUS_CACHE, "hdx_tha_tha_adminboundaries_tabulardata.xlsx"), "ADM3");
    let tha_lk = {};
    for (let i = 0; i < hdx_tha.length; i++) {
      let r = hdx_tha[i];
      let k2 = extNormKey(r.ADM3_EN || "");
      if (k2) tha_lk[`${extNormKey(r.ADM2_EN || "")}\u0000${k2}`] = r;
    }
    let tha_feats = (JSON.parse(fs.readFileSync(tha_p, "utf8"))).features || [];
    let seen_t = {};
    for (let i = 0; i < tha_feats.length; i++) {
      let ft = tha_feats[i];
      let pr = ft.properties || {};
      let n3 = String(pr.NAME_3 || "").trim();
      let n2 = String(pr.NAME_2 || "").trim();
      let n1 = String(pr.NAME_1 || "").trim();
      let base_raw = (!n3 || n3.toUpperCase() === "NA") ? n2 : n3;
      let hr = tha_lk[`${extNormKey(n2)}\u0000${extNormKey(base_raw)}`];
      let nm = cleanLabel((hr && hr.ADM3_EN) ? hr.ADM3_EN : splitCamel(base_raw));
      if (!nm) continue;
      let endo = (hr && hr.ADM3_TH) ? hr.ADM3_TH : nm;
      let gm = await fastGeom(ft.geometry, 0.0018);
      if (!gm) continue;
      let nk = extNormKey(`${n1}_${n2}_${nm}`).slice(0, 28) || "tambon";
      seen_t[nk] = (seen_t[nk] || 0) + 1;
      let uid = `MANDALA::THA_ADM3_${seen_t[nk] === 1 ? nk : `${nk}_${seen_t[nk]}`}`;
      addSpec(arg1_specs, uid, 3, [{
        t_start: ts(1960, 1, 1), t_end: ts_end, geom: gm, name: nm, endonym: endo,
        adm_level: 3, source: srcs.gadm_tha_adm3, state_id_override: 7197
      }]);
    }
  }

  //9. Modern VNM Xa/Phuong/Thi tran
  let vnm_p = path.join(mc.SHARED_GB, "gadm41_VNM_ADM3.geojson");
  if (fs.existsSync(vnm_p)) {
    let vnm_feats = (JSON.parse(fs.readFileSync(vnm_p, "utf8"))).features || [];
    let seen_v = {};
    for (let i = 0; i < vnm_feats.length; i++) {
      let ft = vnm_feats[i];
      let pr = ft.properties || {};
      let raw_nm = splitCamel(pr.NAME_3 || "");
      let nm = cleanLabel(raw_nm);
      if (!nm) continue;
      let tp = splitCamel(pr.TYPE_3 || "");
      let endo = tp ? `${tp} ${nm}`.trim() : nm;
      let gm = await fastGeom(ft.geometry, 0.0018);
      if (!gm) continue;
      let nk = extNormKey(`${pr.NAME_1 || ""}_${pr.NAME_2 || ""}_${nm}`).slice(0, 28) || "xa";
      seen_v[nk] = (seen_v[nk] || 0) + 1;
      let uid = `MANDALA::VNM_ADM3_${seen_v[nk] === 1 ? nk : `${nk}_${seen_v[nk]}`}`;
      addSpec(arg1_specs, uid, 3, [{
        t_start: ts(1976, 7, 2), t_end: ts_end, geom: gm, name: nm, endonym: endo,
        adm_level: 3, source: srcs.gadm_vnm_adm3, state_id_override: 7565
      }]);
    }
  }

  //10. Modern TLS Suco
  let tls_p = path.join(mc.SHARED_GB, "gadm41_TLS_ADM3.geojson");
  if (fs.existsSync(tls_p)) {
    let tls_feats = (JSON.parse(fs.readFileSync(tls_p, "utf8"))).features || [];
    let seen_tl = {};
    for (let i = 0; i < tls_feats.length; i++) {
      let ft = tls_feats[i];
      let pr = ft.properties || {};
      let nm = cleanLabel(splitCamel(pr.NAME_3 || ""));
      if (!nm) continue;
      let gm = await fastGeom(ft.geometry, 0.0012);
      if (!gm) continue;
      let nk = extNormKey(`${pr.NAME_2 || ""}_${nm}`).slice(0, 26) || "suco";
      seen_tl[nk] = (seen_tl[nk] || 0) + 1;
      let uid = `MANDALA::TLS_ADM3_${seen_tl[nk] === 1 ? nk : `${nk}_${seen_tl[nk]}`}`;
      addSpec(
        arg1_specs,
        uid,
        3,
        splitRegimes("TLS", ts(1976, 7, 17), null, gm, nm, nm, 3, srcs.gadm_tls_adm3),
        true
      );
    }
  }
}


/**
 * Applies all Protocol 9.0 L1 pre-900, L2 continuity, and ADM3 extensions to `specs`.
 * @alias regions.mandala_adm123_ext.applyMandalaAdm123Extensions
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_specs
 * @returns {Promise<void>}
 */
async function applyMandalaAdm123Extensions (arg0_meta, arg1_mg, arg2_specs) {
  await extendExistingSpecs(arg2_specs, arg0_meta);
  await buildPre900L1Specs(arg0_meta, arg1_mg, arg2_specs);
  await buildL2AndAdm3Specs(arg0_meta, arg2_specs);
}

if (require.main === module) {
  console.log("mandala_adm123_ext.js exports applyMandalaAdm123Extensions(meta, mg, specs). Run extract_mandala.js for full MANDALA build.");
}

module.exports = {
  addGbFeatures,
  addSpec,
  applyMandalaAdm123Extensions,
  buildL2AndAdm3Specs,
  buildPre900L1Specs,
  cleanLabel,
  extNormKey,
  extendExistingSpecs,
  fastGeom,
  isPapuaText,
  loadPhlInceptions,
  splitCamel,
  splitRegimes
};

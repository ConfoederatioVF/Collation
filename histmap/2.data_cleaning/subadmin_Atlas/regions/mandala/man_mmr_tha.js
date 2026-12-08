"use strict";

/**
 * MANDALA extractors for Myanmar and Thailand.
 * @module mandala/man_mmr_tha
 */

let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib");
let mc = require("./man_common");

let END_TS = mc.END_TS;
let GeosFramework = lib.GeosFramework;
let addEntity = mc.addEntity;
let findNearestAdminKey = mc.findNearestAdminKey;
let loadGbGeojson = mc.loadGbGeojson;
let loadTracedPlate = mc.loadTracedPlate;
let normKey = mc.normKey;
let safeDiff = mc.safeDiff;
let safeInter = mc.safeInter;
let simp = mc.simp;
let ts = mc.ts;
let uGeoms = mc.uGeoms;


/**
 * Builds Myanmar premodern, colonial, and modern ADM1 & ADM2 specs.
 * @alias mandala.man_mmr_tha.buildMyanmarSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Object} arg2_base_idx
 * @param {Array<Object>} arg3_specs
 * @returns {Promise<void>}
 */
async function buildMyanmarSpecs (arg0_meta, arg1_mg, arg2_base_idx, arg3_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let base_idx = arg2_base_idx;
  let specs = arg3_specs;
  let src = meta.sources;
  let tables = mc.getMandalaTables();

  let excl_mm = new Set([3820, 4824, 5510, 7197, 3747, 3583, 4546, 4648, 3318, 1565, 6142, 3953, 3768, 6758, 4561, 5043, 4538, 5995, 4230, 3381, 5295]);
  let shan_karenni_sids = new Set([6771, 6772, 5667, 6278, 6391]);
  for (let sid = 6695; sid < 6746; sid++) shan_karenni_sids.add(sid);
  let unionSets = (arg0_a, arg1_b) => new Set(Array.from(arg0_a).concat(Array.from(arg1_b)));

  let mm3 = mg.mmr_adm3 || {};
  let mm_adm1 = {};
  let ne_mm = (mg.ne_adm1 || {}).Myanmar || {};
  let ne_entries = Object.entries(ne_mm);
  for (let i = 0; i < ne_entries.length; i++) {
    mm_adm1[ne_entries[i][0]] = await simp(ne_entries[i][1], 0.0006);
  }
  let mm_npt = await uGeoms(Object.values(mm3).filter((arg0_v) => arg0_v.region === "Naypyidaw Union Territory").map((arg0_v) => arg0_v.geometry));
  if (mm_npt) {
    mm_adm1.Mandalay = await safeDiff(mm_adm1.Mandalay, mm_npt);
    mm_adm1.Naypyidaw = await simp(mm_npt, 0.0005);
  }

  let twn_overrides = tables.twn_overrides || {};
  let valid_dists = new Set(Object.keys(meta.mmr_modern_adm2_endonyms || {}));
  let dist_geoms = {};
  let unassigned = [];
  let mm3_gb_path = path.join(mc.SHARED_GB, "gb_MMR_ADM3.geojson");
  let mm3_features = fs.existsSync(mm3_gb_path)
    ? await loadGbGeojson(mm3_gb_path, 0.0005)
    : Object.entries(mm3).map(([k, v]) => [k, v.geometry]);

  let name_counts = {};
  for (let i = 0; i < mm3_features.length; i++) {
    let tnm = mm3_features[i][0];
    name_counts[tnm] = (name_counts[tnm] || 0) + 1;
  }
  for (let i = 0; i < mm3_features.length; i++) {
    let [tnm, tg] = mm3_features[i];
    if (name_counts[tnm] > 1) {
      unassigned.push([tnm, tg]);
      continue;
    }
    let info = mm3[tnm] || {};
    let d = info.district || "";
    if (twn_overrides[tnm]) d = twn_overrides[tnm][1];
    if (valid_dists.has(d)) {
      if (!dist_geoms[d]) dist_geoms[d] = [];
      dist_geoms[d].push(tg);
    } else {
      unassigned.push([tnm, tg]);
    }
  }
  let dist_polys = {};
  let d_keys = Object.keys(dist_geoms);
  for (let i = 0; i < d_keys.length; i++) {
    let d = d_keys[i];
    dist_polys[d] = await simp(await uGeoms(dist_geoms[d]), 0.0005);
  }
  for (let i = 0; i < unassigned.length; i++) {
    let [_tnm, tg] = unassigned[i];
    let rp = await GeosFramework.representativePoint(tg);
    if (!rp) continue;
    let nearest_d = await findNearestAdminKey(Object.entries(dist_polys), rp);
    dist_geoms[nearest_d].push(tg);
    dist_polys[nearest_d] = await simp(await uGeoms(dist_geoms[nearest_d]), 0.0005);
  }

  let uDist = async (arg0_names) => await uGeoms(arg0_names.map((arg0_d) => dist_polys[arg0_d]).filter(Boolean));
  let mm_north_arakan = await uDist(["Sittwe", "Maungdaw", "Mrauk-U"]);
  let mm_south_arakan = await uDist(["Kyaukpyu", "Thandwe"]);
  let mm_bagan_core = await uDist(["Mandalay", "Pyinoolwin", "Kyaukse", "Myingyan", "Nyaung-U", "Meiktila", "Yamethin", "Dekkhina(South Naypyidaw)", "Ottara(North Naypyidaw)", "Magway", "Minbu", "Pakokku"]);
  let mm_north_irr = await uGeoms([mm_adm1.Sagaing, mm_adm1.Kachin]);
  let mm_mid_prome = await uDist(["Pyay", "Thayarwady", "Thayet", "Gangaw", "Falam", "Hakha", "Mindat"]);
  let mm_delta_pegu = await uGeoms([mm_adm1.Ayeyarwady, mm_adm1.Yangon, dist_polys.Bago, dist_polys.Taungoo]);
  let mm_tenas = await uGeoms([mm_adm1.Mon, mm_adm1.Kayin, mm_adm1.Tanintharyi]);
  let mm_kachin_n = await uDist(["Putao", "Myitkyina"]);
  let mm_kachin_s = await uDist(["Bhamo", "Mohnyin"]);
  let mm_chindwin_n = await uDist(["Hkamti", "Kale", "Mawlaik", "Katha"]);
  let mm_sagaing_core = await uDist(["Sagaing", "Shwebo", "Kanbalu", "Monywa", "Yinmabin", "Tamu"]);

  let mm_pyu_sriksetra = await uDist(["Pyay", "Thayarwady", "Thayet"]);
  let mm_pyu_beikthano = await uDist(["Magway", "Minbu", "Pakokku", "Myingyan"]);
  let mm_bagan_pre = await uDist(["Mandalay", "Pyinoolwin", "Kyaukse", "Nyaung-U", "Meiktila", "Yamethin", "Dekkhina(South Naypyidaw)", "Ottara(North Naypyidaw)"]);
  let mm_chin_pre = await uDist(["Falam", "Hakha", "Mindat", "Gangaw"]);
  let mm_thaton_core = await uGeoms([mm_delta_pegu, mm_adm1.Mon, mm_adm1.Kayin]);
  let mm_tenas_isthmus = mm_adm1.Tanintharyi;

  let pre_defs = [
    ["PYU_TAGAUNG", "Tagaung and Northern Irrawaddy", "တကောင်းပြည်", await uGeoms([mm_sagaing_core, mm_chindwin_n]), ts(950, 1, 1), ts(1044, 1, 1), src.pyu_thaton, unionSets(excl_mm, [2264, 1648])],
    ["PYU_SRIKSETRA", "Sri Ksetra (Pyu Heartland)", "သရေခေတ္တရာ (ပျူနိုင်ငံ)", mm_pyu_sriksetra, ts(950, 1, 1), ts(1044, 1, 1), src.pyu_thaton, unionSets(excl_mm, [1648, 2116, 1394])],
    ["PYU_BEIKTHANO", "Beikthano (Upper Pyu Basin)", "ဗိဿနိုး (ပျူနိုင်ငံ)", mm_pyu_beikthano, ts(950, 1, 1), ts(1044, 1, 1), src.pyu_thaton, unionSets(excl_mm, [1648, 2116, 1518])],
    ["BAGAN_EARLY", "Pagan (Early Principality)", "ပုဂံပြည် (အစောပိုင်း)", mm_bagan_pre, ts(950, 1, 1), ts(1044, 1, 1), src.pyu_thaton, unionSets(excl_mm, [1648, 1394])],
    ["CHIN_PRE", "Chin Hills and Yaw Marches", "ချင်းတောင်တန်း–ယောနယ်", mm_chin_pre, ts(950, 1, 1), ts(1287, 7, 1), src.pyu_thaton, unionSets(excl_mm, [1518, 1464, 1394])],
    ["MON_THATON", "Thaton and Lower Burma (Suvannabhumi)", "သုဝဏ္ဏဘူမိ (သထုံပြည်)", mm_thaton_core, ts(950, 1, 1), ts(1057, 1, 1), src.pyu_thaton, unionSets(excl_mm, [1345, 2197, 2116, 1648])],
    ["TENAS_ISTHMUS", "Tenasserim Isthmus (Kra Marches)", "တနင်္သာရီ ကမ်းရိုးတန်း", mm_tenas_isthmus, ts(950, 1, 1), ts(1057, 1, 1), src.pyu_thaton, unionSets(excl_mm, [1394, 2116])],
    ["ARK_NORTH", "Northern Arakan (Vesali and Dhanyawadi)", "ဓညဝတီ–ဝေသာလီ (မြောက်ဦး)", mm_north_arakan, ts(950, 1, 1), ts(1044, 1, 1), src.pyu_thaton, new Set([2116])],
    ["ARK_NORTH_POST", "Northern Arakan (Launggyet Principality)", "လောင်းကြက်–ဓညဝတီ", mm_north_arakan, ts(1287, 7, 1), ts(1364, 9, 1), src.pyu_thaton, new Set([2116, 3804, 3557])],
    ["ARK_SOUTH", "Southern Arakan (Thandwe and Rammawadi)", "ရမ္မာဝတီ (သံတွဲ)", mm_south_arakan, ts(950, 1, 1), ts(1044, 1, 1), src.pyu_thaton, new Set([2116])],
    ["ARK_SOUTH_POST", "Southern Arakan (Thandwe Principality)", "ရမ္မာဝတီ–သံတွဲ", mm_south_arakan, ts(1287, 7, 1), ts(1364, 9, 1), src.pyu_thaton, new Set([2116, 3804, 3557])],
    ["KACHIN_N", "Nmai Hka and Hkamti Long (Upper Irrawaddy)", "မေခ–ခန္တီးလုံ (မြောက်ပိုင်းတောင်တန်း)", mm_kachin_n, ts(950, 1, 1), ts(1555, 1, 1), src.ming_tusi_burma, new Set([2116])],
    ["KACHIN_S", "Bhamo and Mohnyin Marches (Luchuan–Mengyang)", "ဗန်းမော်–မိုးညှင်း (မြောက်ပိုင်းစော်ဘွားနယ်)", mm_kachin_s, ts(950, 1, 1), ts(1044, 1, 1), src.ming_tusi_burma, new Set()],
    ["KACHIN_S_POST", "Bhamo and Mohnyin Marches (Mengyang Tusi)", "မိုးညှင်း–ဗန်းမော် (မင်းမင်းတုစီနယ်)", mm_kachin_s, ts(1287, 7, 1), ts(1555, 1, 1), src.ming_tusi_burma, new Set()]
  ];
  for (let i = 0; i < pre_defs.length; i++) {
    let [slug, nm, endo, zg, t0, t1, s_src, ex_set] = pre_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::MMR_PRE_${slug}`, 1, [{
        t_start: t0, t_end: t1, geom: zg, name: nm, endonym: endo, adm_level: 1, source: s_src
      }], false, false, null, ex_set);
    }
  }

  //2. Pagan Empire 1044-1287
  let p_pagan = await loadTracedPlate("pagan_1200_svg");
  let pagan_union = await uGeoms(Object.values(p_pagan));
  let s2116_cands = base_idx.queryActiveCandidates(GeosFramework.makeBox(91.0, 8.0, 101.0, 28.0), ts(1150, 7, 1), 0.0);
  let s2116_parts = [];
  for (let i = 0; i < s2116_cands.length; i++) {
    let [iv, poly] = s2116_cands[i];
    if (Number(iv.state_id) === 2116 && poly) s2116_parts.push(poly);
  }
  let s2116_union = await uGeoms(s2116_parts);
  let all_mm_mask = await uGeoms([mm_bagan_core, mm_north_irr, mm_mid_prome, mm_delta_pegu, mm_tenas, mm_north_arakan, mm_south_arakan]);
  let pagan_domain = await uGeoms([s2116_union, await safeInter(pagan_union, all_mm_mask)]);
  if (s2116_union && pagan_union) {
    let s_buf = await GeosFramework.buffer(s2116_union, 0.15, 8);
    pagan_domain = await safeInter(pagan_union, s_buf);
  }
  let pagan_provs = [
    ["CORE", "Pagan and Kyaukse Royal Heartland", "ပုဂံ–ကျောက်ဆည် ဗဟိုမင်းနေပြည်", mm_bagan_core],
    ["NORTH", "Northern Irrawaddy Frontier (Tagaung and Shwebo)", "တကောင်း–ရွှေဘို မြောက်ပိုင်းတိုင်း", await uGeoms([mm_sagaing_core, mm_chindwin_n, mm_kachin_s])],
    ["PROME", "Middle Irrawaddy and Prome Marches", "ပြည်–သရက် အလယ်ပိုင်းတိုင်း", mm_mid_prome],
    ["DELTA", "Hanthawaddy Pegu and Irrawaddy Delta", "ဟံသာဝတီ–ပဲခူးတိုင်း", mm_delta_pegu],
    ["TENAS", "Thaton and Tenasserim Coast", "သထုံ–တနင်္သာရီ ကမ်းရိုးတန်းတိုင်း", mm_tenas],
    ["ARAKAN", "Arakan Tributary Province", "ရခိုင် ပဏ္ဍာတိုင်း", await uGeoms([mm_north_arakan, mm_south_arakan])]
  ];
  for (let i = 0; i < pagan_provs.length; i++) {
    let [slug, nm, endo, mask] = pagan_provs[i];
    let pg = (pagan_domain && mask) ? await safeInter(pagan_domain, mask) : mask;
    if (pg && (await GeosFramework.area(pg)) > 0.05) {
      let t0_p = (slug === "DELTA" || slug === "TENAS") ? ts(1057, 1, 1) : ts(1044, 1, 1);
      addEntity(specs, `MANDALA::MMR_PAGAN_${slug}`, 1, [{
        t_start: t0_p, t_end: ts(1287, 7, 1), geom: pg, name: nm, endonym: endo, adm_level: 1, source: src.pagan_1200
      }], false, false, null, new Set([1648, 2264]));
    }
  }

  //3. Post-Bagan Era 1287-1555
  let p_b450 = await loadTracedPlate("burma_1450_svg");
  let ava_plate = p_b450["Kingdom of Ava"];
  let pegu_plate = p_b450["Hanthawaddy Pegu"];
  let mrauk_plate = p_b450["Kingdom of Mrauk-U (Arakan)"];
  let ava_sagaing = await uGeoms([mm_sagaing_core, mm_chindwin_n]);
  let ava_c1 = ava_plate ? await safeInter(ava_plate, mm_bagan_core) : mm_bagan_core;
  let ava_c2 = ava_plate ? await safeInter(ava_plate, ava_sagaing) : ava_sagaing;
  let ava_c3 = ava_plate ? await safeInter(ava_plate, mm_mid_prome) : mm_mid_prome;

  let postbagan_defs = [
    ["MYIN_KYAUKSE", "Myinsaing and Pinya Heartland", "မြင်စိုင်း–ပင်းယ နေပြည်တော်", ava_c1 || mm_bagan_core],
    ["SAGAING_CHIND", "Sagaing and Chindwin Basin", "စစ်ကိုင်း–ချင်းတွင်းနယ်", ava_c2 || ava_sagaing],
    ["PROME_MINBU", "Prome and Minbu River Marches", "ပြည်–မင်းဘူးနယ်", ava_c3 || mm_mid_prome]
  ];
  for (let i = 0; i < postbagan_defs.length; i++) {
    let [slug, nm, endo, zg] = postbagan_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::MMR_POSTBAGAN_${slug}`, 1, [{
        t_start: ts(1287, 7, 1), t_end: ts(1364, 9, 1), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.ava_1450
      }], false, false, null, new Set([3820, 3557, 1648, 2066, 3381]));
    }
  }

  let ava1450_defs = [
    ["AVA_CORE", "Ava Royal Heartland (Kyaukse and Bagan)", "အင်းဝ–ကျောက်ဆည် နေပြည်တော်", ava_c1 || mm_bagan_core],
    ["AVA_SAGAING", "Sagaing and Upper Chindwin (Ava)", "စစ်ကိုင်း–ချင်းတွင်း အင်းဝနယ်", ava_c2 || ava_sagaing],
    ["AVA_PROME", "Prome and Toungoo Marches (Ava)", "ပြည်–တောင်ငူ အင်းဝစားနယ်", ava_c3 || mm_mid_prome]
  ];
  for (let i = 0; i < ava1450_defs.length; i++) {
    let [slug, nm, endo, zg] = ava1450_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::MMR_1450_${slug}`, 1, [{
        t_start: ts(1364, 9, 1), t_end: ts(1555, 1, 22), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.ava_1450
      }], false, false, null, new Set([3557, 4024, 3747]));
    }
  }

  let thayarwady_lower = ava_plate ? await safeDiff(await uDist(["Pyay", "Thayarwady"]), ava_plate) : null;
  let han_pegu_g = await uGeoms([pegu_plate ? await safeInter(pegu_plate, mm_delta_pegu) : null, mm_delta_pegu, thayarwady_lower]);
  let han_defs = [
    ["HAN_PEGU", "Hanthawaddy Pegu and Irrawaddy Delta", "ဟံသာဝတီ ပဲခူး–ဧရာဝတီ", han_pegu_g || mm_delta_pegu, ts(1555, 1, 1)],
    ["HAN_MARTABAN", "Martaban and Tenasserim (Hanthawaddy)", "မုတ္တမ–တနင်္သာရီ မွန်နယ်", mm_tenas, ts(1541, 5, 1)]
  ];
  for (let i = 0; i < han_defs.length; i++) {
    let [slug, nm, endo, zg, t1] = han_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::MMR_1450_${slug}`, 1, [{
        t_start: ts(1287, 7, 1), t_end: t1, geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.ava_1450
      }], false, false, null, new Set([3804, 3598]));
    }
  }

  let mrauk_defs = [
    ["MRAUKU_N", "Northern Arakan (Mrauk-U Royal Core)", "မြောက်ဦး–ဓညဝတီ နေပြည်တော်", mm_north_arakan],
    ["MRAUKU_S", "Southern Arakan (Thandwe and Ramree)", "ရမ္မာဝတီ–သံတွဲနယ်", mm_south_arakan]
  ];
  for (let i = 0; i < mrauk_defs.length; i++) {
    let [slug, nm, endo, mask] = mrauk_defs[i];
    let fg = (mrauk_plate && mask) ? await safeInter(mrauk_plate, mask) : mask;
    if (fg) {
      addEntity(specs, `MANDALA::MMR_MRAUKU_${slug}`, 1, [
        { t_start: ts(1364, 9, 1), t_end: ts(1555, 1, 22), geom: fg, name: nm, endonym: endo, adm_level: 1, source: src.ava_1450 },
        { t_start: ts(1555, 1, 22), t_end: ts(1785, 1, 2), geom: mask, name: nm, endonym: endo, adm_level: 1, source: src.ava_1450 }
      ], false, false, null, new Set([3804, 3557, 3805]));
    }
  }

  //4. Toungoo / Konbaung Provinces (1541-1885)
  let upper_core_mm = await uGeoms([mm_adm1.Mandalay, mm_adm1.Naypyidaw, mm_adm1.Sagaing, mm_adm1.Magway, mm_adm1.Chin]);
  let upper_kachin = mm_adm1.Kachin;
  let lower_pegu = await uGeoms([mm_adm1.Yangon, mm_adm1.Bago, mm_adm1.Ayeyarwady]);
  let tenasserim = await uGeoms([mm_adm1.Mon, mm_adm1.Kayin, mm_adm1.Tanintharyi]);

  if (upper_core_mm) {
    addEntity(specs, "MANDALA::MMR_HIST_UPPER", 1, [
      { t_start: ts(1555, 1, 22), t_end: ts(1752, 4, 1), geom: upper_core_mm, name: "Upper Burma (Toungoo Heartland)", endonym: "အညာဒေသ (တောင်ငူ–အင်းဝ)", adm_level: 1, source: src.burma_1931 },
      { t_start: ts(1754, 2, 1), t_end: ts(1885, 11, 29), geom: upper_core_mm, name: "Upper Burma (Konbaung Royal Core)", endonym: "ရတနာပုံ–အမရပူရ နေပြည်တော်", adm_level: 1, source: src.burma_1931 }
    ], false, false, null, excl_mm);
  }
  if (upper_kachin) {
    addEntity(specs, "MANDALA::MMR_HIST_KACHIN", 1, [
      { t_start: ts(1555, 1, 22), t_end: ts(1752, 4, 1), geom: upper_kachin, name: "Mogaung and Upper Irrawaddy Marches", endonym: "မိုးကောင်း–ကချင်မြောက်ပိုင်းနယ်", adm_level: 1, source: src.burma_1931 },
      { t_start: ts(1754, 2, 1), t_end: ts(1885, 11, 29), geom: upper_kachin, name: "Bhamo and Mogaung Governorship (Konbaung)", endonym: "ဗန်းမော်–မိုးကောင်းမြို့ဝန်နယ်", adm_level: 1, source: src.burma_1931 }
    ], false, false, null, new Set([5510, 7197, 3747, 3583, 6758]));
  }
  if (lower_pegu) {
    addEntity(specs, "MANDALA::MMR_HIST_PEGU", 1, [
      { t_start: ts(1555, 1, 1), t_end: ts(1740, 1, 1), geom: lower_pegu, name: "Hanthawaddy Province (Toungoo Lower Burma)", endonym: "ဟံသာဝတီ ပဲခူးတိုင်း", adm_level: 1, source: src.burma_1931 },
      { t_start: ts(1757, 5, 6), t_end: ts(1852, 12, 20), geom: lower_pegu, name: "Hanthawaddy Province (Konbaung Lower Burma)", endonym: "ဟံသာဝတီမြို့ဝန်နယ်", adm_level: 1, source: src.burma_1931 }
    ], false, false, null, excl_mm);
  }
  if (tenasserim) {
    addEntity(specs, "MANDALA::MMR_HIST_TENASSERIM", 1, [
      { t_start: ts(1541, 5, 1), t_end: ts(1759, 1, 1), geom: tenasserim, name: "Martaban and Tenasserim (Toungoo)", endonym: "မုတ္တမ–တနင်္သာရီ တောင်ငူနယ်", adm_level: 1, source: src.burma_1931 },
      { t_start: ts(1760, 1, 1), t_end: ts(1826, 2, 24), geom: tenasserim, name: "Martaban and Tenasserim (Konbaung)", endonym: "မုတ္တမ–တနင်္သာရီနယ်", adm_level: 1, source: src.burma_1931 }
    ], false, false, null, excl_mm);
  }
  let hist_arakans = [
    ["N", "North Arakan Province (Konbaung Dhanyawadi)", "ဓညဝတီ မြောက်ဦးမြို့ဝန်နယ်", mm_north_arakan],
    ["S", "South Arakan Province (Konbaung Thandwe)", "ရမ္မာဝတီ သံတွဲမြို့ဝန်နယ်", mm_south_arakan]
  ];
  for (let i = 0; i < hist_arakans.length; i++) {
    let [slug, nm, endo, mask] = hist_arakans[i];
    if (mask) {
      addEntity(specs, `MANDALA::MMR_HIST_ARAKAN_${slug}`, 1, [{
        t_start: ts(1785, 1, 2), t_end: ts(1826, 2, 24), geom: mask, name: nm, endonym: endo, adm_level: 1, source: src.burma_1931
      }], false, false, null, excl_mm);
    }
  }

  //5. British Burma ADM1 Divisions (1826-1948)
  let col_div_endo = meta.mmr_colonial_div_endonyms || {};
  let col_divs = [
    ["Arakan Division", ts(1826, 2, 24), ts(1948, 1, 4), mm_adm1.Rakhine],
    ["Tenasserim Division", ts(1826, 2, 24), ts(1948, 1, 4), tenasserim],
    ["Pegu Division", ts(1852, 12, 20), ts(1948, 1, 4), await uGeoms([mm_adm1.Yangon, mm_adm1.Bago])],
    ["Irrawaddy Division", ts(1881, 1, 1), ts(1948, 1, 4), mm_adm1.Ayeyarwady],
    ["Magwe Division", ts(1886, 1, 1), ts(1948, 1, 4), await uGeoms([mm_adm1.Magway, mm_adm1.Chin])],
    ["Mandalay Division", ts(1886, 1, 1), ts(1948, 1, 4), await uGeoms([mm_adm1.Mandalay, mm_adm1.Naypyidaw])],
    ["Sagaing Division", ts(1886, 1, 1), ts(1948, 1, 4), await uGeoms([mm_adm1.Sagaing, mm_adm1.Kachin])],
    ["Federated Shan States", ts(1886, 1, 1), ts(1948, 1, 4), mm_adm1.Shan],
    ["Karenni States", ts(1892, 1, 1), ts(1948, 1, 4), mm_adm1.Kayah]
  ];
  let col_excl = unionSets(excl_mm, shan_karenni_sids);
  for (let i = 0; i < col_divs.length; i++) {
    let [dnm, t0, t1, dg] = col_divs[i];
    if (!dg) continue;
    let ivs = [];
    if (t0 < ts(1858, 8, 2)) {
      ivs.push({ t_start: t0, t_end: ts(1858, 8, 2), geom: dg, name: dnm, endonym: col_div_endo[dnm], adm_level: 1, source: src.burma_1931 });
      ivs.push({ t_start: ts(1858, 8, 2), t_end: t1, geom: dg, name: dnm, endonym: col_div_endo[dnm], adm_level: 1, source: src.burma_1931 });
    } else {
      ivs.push({ t_start: t0, t_end: t1, geom: dg, name: dnm, endonym: col_div_endo[dnm], adm_level: 1, source: src.burma_1931 });
    }
    addEntity(specs, `MANDALA::MMR_COLDIV_${normKey(dnm)}`, 1, ivs, false, false, null, col_excl);
  }

  //6. Burma 1931 Districts + Shan Sawbwa States
  let p_b31 = await loadTracedPlate("burma_1931_shan_districts");
  let b31_meta = meta.burma_1931_endonyms || {};
  let kp_mask = await uGeoms(Object.entries(mm3).filter(([k, v]) => v.district === "Kyaukpyu" || k === "Munaung").map((arg0_e) => arg0_e[1].geometry));
  let kp_buf = kp_mask ? await GeosFramework.buffer(kp_mask, 0.08, 8) : null;
  let shan_groups = { SHAN_N: [], SHAN_E: [], SHAN_S: [], KARENNI: [] };
  let b31_entries = Object.entries(p_b31);
  for (let i = 0; i < b31_entries.length; i++) {
    let [raw_nm, fg] = b31_entries[i];
    let rlow = raw_nm.toLowerCase();
    let is_shan_karenni = (rlow.indexOf("shan)") !== -1) || (rlow.indexOf("karenni)") !== -1);
    if (rlow.indexOf("kyaukpyu") !== -1 && rlow.indexOf("sandoway") !== -1 && kp_buf) {
      let g_kp = await safeInter(fg, kp_buf);
      let g_sd = await safeDiff(fg, kp_buf);
      let kp_pairs = [["Kyaukpyu District", g_kp], ["Sandoway District", g_sd]];
      for (let x = 0; x < kp_pairs.length; x++) {
        let [sub_key, sg] = kp_pairs[x];
        if (sg) {
          let info = b31_meta[sub_key];
          addEntity(specs, `MANDALA::MMR_1931_${normKey(sub_key)}`, 2, [{
            t_start: ts(1920, 1, 1), t_end: ts(1948, 1, 4), geom: sg, name: info.name, endonym: info.endonym, adm_level: 2, source: src.burma_1931
          }], false, false, null, col_excl);
        }
      }
      continue;
    }
    let info = b31_meta[raw_nm];
    if (is_shan_karenni) {
      if (rlow.indexOf("karenni)") !== -1) {
        shan_groups.KARENNI.push(fg);
      } else {
        let rp_s = await GeosFramework.representativePoint(fg);
        let rx = rp_s ? rp_s[0] : 97.0;
        let ry = rp_s ? rp_s[1] : 21.0;
        if (ry >= 22.0 || rlow.indexOf("northern shan") !== -1) shan_groups.SHAN_N.push(fg);
        else if (rx >= 98.2 || rlow.indexOf("kengtung") !== -1) shan_groups.SHAN_E.push(fg);
        else shan_groups.SHAN_S.push(fg);
      }
      addEntity(specs, `MANDALA::MMR_1931_${normKey(raw_nm).slice(0, 26)}`, 2, [
        { t_start: ts(1287, 7, 1), t_end: ts(1886, 1, 1), geom: fg, name: info.name, endonym: info.endonym, adm_level: 2, source: src.ava_1450 },
        { t_start: ts(1886, 1, 1), t_end: ts(1948, 1, 4), geom: fg, name: info.name, endonym: info.endonym, adm_level: 2, source: src.burma_1931 }
      ], false, false, null, new Set([5510, 7197, 3747, 6758]));
    } else {
      addEntity(specs, `MANDALA::MMR_1931_${normKey(raw_nm).slice(0, 26)}`, 2, [{
        t_start: ts(1920, 1, 1), t_end: ts(1948, 1, 4), geom: fg, name: info.name, endonym: info.endonym, adm_level: 2, source: src.burma_1931
      }], false, false, null, col_excl);
    }
  }

  let shan_defs = [
    ["SHAN_N", "Northern Shan Principalities (Hsenwi–Hsipaw)", "မြောက်ပိုင်း ရှမ်းစော်ဘွားနယ်များ (သိန္နီ–သီပေါ)", ts(1886, 1, 1)],
    ["SHAN_E", "Eastern Shan Principalities (Kengtung–Mong Nai)", "အရှေ့ပိုင်း ရှမ်းစော်ဘွားနယ်များ (ကျိုင်းတုံ–မိုင်းနဲ)", ts(1886, 1, 1)],
    ["SHAN_S", "Southern Shan Principalities (Yawnghwe–Myelat)", "တောင်ပိုင်း ရှမ်းစော်ဘွားနယ်များ (ညောင်ရွှေ–မြေလတ်)", ts(1886, 1, 1)],
    ["KARENNI", "Karenni Principalities (Kantarawadi–Bawlakhe)", "ကရင်နီ စော်ဘွားနယ်များ", ts(1892, 1, 1)]
  ];
  for (let i = 0; i < shan_defs.length; i++) {
    let [sgk, snm, sendo, st1] = shan_defs[i];
    let sg_u = await simp(await uGeoms(shan_groups[sgk]), 0.0007);
    if (sg_u) {
      addEntity(specs, `MANDALA::MMR_PRE_ADM1_${sgk}`, 1, [{
        t_start: ts(1287, 7, 1), t_end: st1, geom: sg_u, name: snm, endonym: sendo, adm_level: 1, source: src.ava_1450
      }], false, false, null, new Set([5510, 7197, 3747, 6758, 3804, 3805, 5388]));
    }
  }

  //7. Post-1948 Myanmar ADM1
  let m1_meta = meta.mmr_modern_adm1 || {};
  let mm1_keys = Object.keys(mm_adm1).sort();
  for (let i = 0; i < mm1_keys.length; i++) {
    let snm = mm1_keys[i];
    let sg = mm_adm1[snm];
    if (!sg) continue;
    if (snm === "Naypyidaw") {
      addEntity(specs, "MANDALA::MMR_ADM1_NAYPYIDAW", 1, [{
        t_start: ts(2006, 3, 27), t_end: END_TS, geom: sg, name: m1_meta.Naypyidaw.name_2006, endonym: m1_meta.Naypyidaw.endo_2006, adm_level: 1, source: src.dop_mmr
      }], false, false, null, excl_mm);
      continue;
    }
    if (snm === "Mon") {
      addEntity(specs, "MANDALA::MMR_ADM1_MON", 1, [{
        t_start: ts(1974, 1, 3), t_end: END_TS, geom: sg, name: m1_meta.Mon.name_1974, endonym: m1_meta.Mon.endo_1974, adm_level: 1, source: src.dop_mmr
      }], false, false, null, excl_mm);
      continue;
    }
    if (snm === "Tanintharyi") {
      let g_pre74 = await uGeoms([sg, mm_adm1.Mon]);
      addEntity(specs, "MANDALA::MMR_ADM1_TANINTHARYI", 1, [
        { t_start: ts(1948, 1, 4), t_end: ts(1974, 1, 3), geom: g_pre74, name: m1_meta.Tanintharyi.name_1948, endonym: m1_meta.Tanintharyi.endo_1948, adm_level: 1, source: src.dop_mmr },
        { t_start: ts(1974, 1, 3), t_end: ts(2010, 8, 20), geom: sg, name: m1_meta.Tanintharyi.name_1948, endonym: m1_meta.Tanintharyi.endo_1948, adm_level: 1, source: src.dop_mmr },
        { t_start: ts(2010, 8, 20), t_end: END_TS, geom: sg, name: m1_meta.Tanintharyi.name_2010, endonym: m1_meta.Tanintharyi.endo_2010, adm_level: 1, source: src.dop_mmr }
      ], false, false, null, excl_mm);
      continue;
    }
    if (snm === "Mandalay") {
      let g_pre06 = await uGeoms([sg, mm_adm1.Naypyidaw]);
      addEntity(specs, "MANDALA::MMR_ADM1_MANDALAY", 1, [
        { t_start: ts(1948, 1, 4), t_end: ts(2006, 3, 27), geom: g_pre06, name: m1_meta.Mandalay.name_1948, endonym: m1_meta.Mandalay.endo_1948, adm_level: 1, source: src.dop_mmr },
        { t_start: ts(2006, 3, 27), t_end: ts(2010, 8, 20), geom: sg, name: m1_meta.Mandalay.name_1948, endonym: m1_meta.Mandalay.endo_1948, adm_level: 1, source: src.dop_mmr },
        { t_start: ts(2010, 8, 20), t_end: END_TS, geom: sg, name: m1_meta.Mandalay.name_2010, endonym: m1_meta.Mandalay.endo_2010, adm_level: 1, source: src.dop_mmr }
      ], false, false, null, excl_mm);
      continue;
    }
    let info = m1_meta[snm];
    let ivs = [];
    if (info && info.name_1948) {
      let t_mid = info.name_1974 ? ts(1974, 1, 3) : (info.name_1952 ? ts(1952, 1, 15) : ts(2010, 8, 20));
      ivs.push({ t_start: ts(1948, 1, 4), t_end: t_mid, geom: sg, name: info.name_1948, endonym: info.endo_1948, adm_level: 1, source: src.dop_mmr });
      if (info.name_1974) {
        ivs.push({ t_start: ts(1974, 1, 3), t_end: END_TS, geom: sg, name: info.name_1974, endonym: info.endo_1974, adm_level: 1, source: src.dop_mmr });
      } else if (info.name_1952) {
        ivs.push({ t_start: ts(1952, 1, 15), t_end: END_TS, geom: sg, name: info.name_1952, endonym: info.endo_1952, adm_level: 1, source: src.dop_mmr });
      } else {
        ivs.push({ t_start: ts(2010, 8, 20), t_end: END_TS, geom: sg, name: info.name_2010, endonym: info.endo_2010, adm_level: 1, source: src.dop_mmr });
      }
    }
    addEntity(specs, `MANDALA::MMR_ADM1_${normKey(snm).toUpperCase()}`, 1, ivs, false, false, null, excl_mm);
  }

  //8. Post-1948 Myanmar ADM2 Districts
  let m2_meta = meta.mmr_modern_adm2_endonyms || {};
  let dp_keys = Object.keys(dist_polys).sort();
  let isl_dists = new Set(["Kyaukpyu", "Myeik", "Kawthoung", "South Yangon"]);
  for (let i = 0; i < dp_keys.length; i++) {
    let dnm = dp_keys[i];
    let dg = dist_polys[dnm];
    let info = m2_meta[dnm];
    let is_isl = isl_dists.has(dnm);
    addEntity(specs, `MANDALA::MMR_ADM2_${normKey(dnm).toUpperCase()}`, 2, [{
      t_start: ts(1948, 1, 4), t_end: END_TS, geom: dg, name: info.name, endonym: info.endonym, adm_level: 2, source: src.dop_mmr, is_island: is_isl
    }], is_isl, false, null, excl_mm);
  }
}


/**
 * Builds Thailand pre-Ayutthaya, Ayutthaya 1468, OHM/Rattanakosin 1800, 1900/1915 Monthons, and ADM1+ADM2 specs.
 * @alias mandala.man_mmr_tha.buildThailandSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_ohm
 * @param {Object} arg3_hdx
 * @param {Array<Object>} arg4_specs
 * @returns {Promise<void>}
 */
async function buildThailandSpecs (arg0_meta, arg1_mg, arg2_ohm, arg3_hdx, arg4_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let ohm = arg2_ohm;
  let hdx = arg3_hdx;
  let specs = arg4_specs;
  let src = meta.sources;
  let tables = mc.getMandalaTables();

  let excl_tha = new Set([
    6758, 6544, 6663, 6664, 6477, 7214, 7343, 7383, 7384, 5933, 2868, 3951, 550, 2946, 4403, 7306, 7545,
    6827, 6919, 6920, 6921, 6922, 6693, 6620, 6619, 6621, 6766, 6154, 7317, 7344, 7404, 7464,
    6771, 6772, 5667, 6278, 6391
  ]);
  for (let sid = 6695; sid < 6746; sid++) excl_tha.add(sid);

  let simplifyMap = async (arg0_raw) => {
    let out = {};
    let entries = Object.entries(arg0_raw || {});
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = await simp(entries[i][1], 0.0005);
    return out;
  };
  let tha_raw = await simplifyMap((mg.gb_adm1 || {}).THA);
  let khm_raw = await simplifyMap((mg.gb_adm1 || {}).KHM);
  let uMap = async (arg0_m, arg1_ks) => await uGeoms(arg1_ks.map((arg0_k) => arg0_m[arg0_k]));

  //1. Pre-Ayutthaya Kingdoms
  let pre_groups = [
    ["HARI_CORE", "Hariphunchai Royal Basin (Lamphun and Chiang Mai)", "หริภุญชัย (ลำพูน–เชียงใหม่)", await uMap(tha_raw, ["Chiang Mai Province", "Lamphun Province", "Mae Hong Son Province"]), ts(950, 1, 1), ts(1292, 1, 1), [2004, 2116, 2264]],
    ["HARI_LAMP", "Lampang and Western Ranges (Khelang)", "เขลางค์นคร (ลำปาง)", await uMap(tha_raw, ["Lampang Province", "Tak Province"]), ts(950, 1, 1), ts(1292, 1, 1), [2004, 2116, 2264]],
    ["HARI_N", "Chiang Rai and Nan Headwaters (Yonok)", "โยนก–น่าน (เชียงราย–แพร่–น่าน)", await uMap(tha_raw, ["Chiang Rai Province", "Phayao Province", "Phrae Province", "Nan Province", "Uttaradit Province"]), ts(950, 1, 1), ts(1292, 1, 1), [2004, 2116, 2264]],
    ["LAVO_LOP", "Lavo Royal Core (Lopburi and Lower Chao Phraya)", "อาณาจักรละโว้ (ลพบุรี)", await uMap(tha_raw, ["Lopburi Province", "Phra Nakhon Si Ayutthaya Province", "Saraburi Province", "Sing Buri Province", "Ang Thong Province", "Chai Nat Province", "Nakhon Nayok Province", "Prachin Buri Province", "Pathum Thani Province", "Nonthaburi Province", "Bangkok", "Samut Prakan Province", "Chachoengsao Province"]), ts(950, 1, 1), ts(1351, 3, 4), [2197, 2116]],
    ["LAVO_SUP", "Suphannaphum Domain (Suphanburi)", "สุพรรณภูมิ (สุพรรณบุรี)", await uMap(tha_raw, ["Suphan Buri Province", "Nakhon Pathom Province", "Kanchanaburi Province", "Samut Sakhon Province", "Samut Songkhram Province"]), ts(950, 1, 1), ts(1351, 3, 4), [2197, 2116]],
    ["LAVO_PHET", "Phetchaburi and Western Gulf Coast", "เมืองเพชรบุรี–ราชบุรี", await uMap(tha_raw, ["Ratchaburi Province", "Phetchaburi Province", "Prachuap Khiri Khan Province"]), ts(950, 1, 1), ts(1351, 3, 4), [2197, 2116]],
    ["TAMB_N", "Chaiya and Upper Isthmus (Tambralinga)", "เมืองไชยา–ชุมพร (ตามพรลิงก์)", await uMap(tha_raw, ["Chumphon Province", "Ranong Province", "Surat Thani Province", "Phangnga Province", "Phuket Province", "Krabi Province"]), ts(950, 1, 1), ts(1320, 1, 1), [1758, 2004, 3358]],
    ["TAMB_C", "Nakhon Si Thammarat Core (Tambralinga)", "เมืองนครศรีธรรมราช (ตามพรลิงก์)", await uMap(tha_raw, ["Nakhon Si Thammarat Province", "Trang Province", "Phatthalung Province"]), ts(950, 1, 1), ts(1320, 1, 1), [1758, 2004, 3358]],
    ["TAMB_S", "Songkhla and Langkasuka Marches", "เมืองสงขลา–ลังกาสุกะ", await uMap(tha_raw, ["Songkhla Province", "Satun Province", "Pattani Province", "Yala Province", "Narathiwat Province"]), ts(950, 1, 1), ts(1320, 1, 1), [1758, 2004, 3358]],
    ["SUKH_CORE", "Sukhothai and Phitsanulok Core (Si Satchanalai)", "สุโขทัย–ศรีสัชนาลัย", await uMap(tha_raw, ["Sukhothai Province", "Uttaradit Province", "Phitsanulok Province", "Phichit Province", "Kamphaeng Phet Province", "Tak Province"]), ts(1238, 1, 1), ts(1438, 1, 1), [2068, 3583, 1758, 3747]],
    ["SUKH_SOUTH", "Phra Bang and Phetchabun Marches (Sukhothai)", "พระบาง (นครสวรรค์)–เพชรบูรณ์", await uMap(tha_raw, ["Nakhon Sawan Province", "Uthai Thani Province", "Phetchabun Province"]), ts(1238, 1, 1), ts(1438, 1, 1), [2068, 3583, 1758, 3747]]
  ];
  for (let i = 0; i < pre_groups.length; i++) {
    let [slug, nm, endo, zg, t0, t1, ex] = pre_groups[i];
    if (zg) {
      addEntity(specs, `MANDALA::THA_PRE_${slug}`, 1, [{
        t_start: t0, t_end: t1, geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.ohm_mainland
      }], false, false, null, new Set(ex));
    }
  }

  //2. Ayutthaya 1468 Huamueang
  let p_ayu = await loadTracedPlate("ayutthaya_1468_huamueang");
  let ayu_endo = meta.ayutthaya_1468_endonyms || {};
  let malay_vassals = new Set(["Kedah (Ayutthaya Vassal)", "Pattani (Ayutthaya Vassal)", "Kelantan and Terengganu (Ayutthaya Vassal)", "Perak (Ayutthaya Southern Vassal)"]);
  let early_ayu_core = new Set([
    "Phra Nakhon Si Ayutthaya (Ratchathani)", "Mueang Lopburi (Lawo)", "Mueang Suphanburi", "Mueang Chainat",
    "Mueang Singburi and Inburi", "Mueang Chai Badan (Saraburi)", "Mueang Phetchaburi", "Mueang Kanchanaburi and Ratchaburi",
    "Mueang Prachinburi", "Mueang Chachoengsao and Nakhon Nayok", "Mueang Chonburi and Rayong", "Mueang Chanthaburi and Trat",
    "Mueang Kui Buri and Pran Buri", "Mueang Chumphon and Chaiya", "Mueang Nakhon Si Thammarat (Ligor)", "Mueang Phatthalung", "Mueang Songkhla"
  ]);
  let ayu_excl = new Set(Array.from(excl_tha).concat([2004, 3773, 3853, 3583, 4648, 4027, 4632]));
  let ayu_entries = Object.entries(ayu_endo);
  for (let i = 0; i < ayu_entries.length; i++) {
    let [raw_nm, th_nm] = ayu_entries[i];
    let g = p_ayu[raw_nm];
    if (!g) continue;
    if (malay_vassals.has(raw_nm)) {
      addEntity(specs, `MANDALA::THA_AYU_${normKey(raw_nm).slice(0, 24)}`, 1, [{
        t_start: ts(1468, 1, 1), t_end: ts(1511, 8, 24), geom: g, name: raw_nm, endonym: th_nm, adm_level: 1, source: src.ayutthaya_1468
      }], false, false, null, new Set([3805, 3557]));
      continue;
    }
    let t0_ayu = early_ayu_core.has(raw_nm) ? ts(1351, 3, 4) : ts(1468, 1, 1);
    addEntity(specs, `MANDALA::THA_AYU_${normKey(raw_nm).slice(0, 24)}`, 1, [{
      t_start: t0_ayu, t_end: ts(1767, 4, 7), geom: g, name: raw_nm, endonym: th_nm, adm_level: 1, source: src.ayutthaya_1468
    }], false, false, null, ayu_excl);
  }

  //3. OHM Lan Na & Isan Mueang
  let ohm_siam_endo = meta.ohm_siam_endonyms || {};
  let ohm_groups = {};
  for (let i = 0; i < ohm.length; i++) {
    let f = ohm[i];
    if (f.admin_level !== "3" && f.admin_level !== "4") continue;
    let nm = f.name;
    if (ohm_siam_endo[nm]) {
      let sy = Math.max(1292, Math.trunc(f.start_year));
      let ey = Math.min(1893, Math.trunc(f.end_year) < 9000 ? Math.trunc(f.end_year) : 1893);
      if (ey > sy) {
        if (!ohm_groups[nm]) ohm_groups[nm] = [];
        ohm_groups[nm].push([sy, ey, await simp(f.geometry, 0.0006)]);
      }
    }
  }
  let ohm_excl = new Set(Array.from(excl_tha).filter((arg0_x) => arg0_x !== 3583 && arg0_x !== 4648));
  let og_keys = Object.keys(ohm_groups).sort();
  for (let i = 0; i < og_keys.length; i++) {
    let nm = og_keys[i];
    let segs = ohm_groups[nm].slice().sort((a, b) => a[0] - b[0]);
    let ivs = [];
    for (let x = 0; x < segs.length; x++) {
      let [sy, ey, sg] = segs[x];
      if (ivs.length > 0 && sy < ivs[ivs.length - 1].t_end) sy = ivs[ivs.length - 1].t_end;
      if (ey <= sy) continue;
      ivs.push({
        t_start: ts(sy, 1, 1), t_end: ts(ey, 1, 1), geom: sg, name: nm, endonym: ohm_siam_endo[nm], adm_level: 1, source: src.ohm_mainland
      });
    }
    if (ivs.length > 0) addEntity(specs, `MANDALA::THA_OHM_${normKey(nm).slice(0, 24)}`, 1, ivs, false, false, null, ohm_excl);
  }

  let p_s1540 = await loadTracedPlate("sea_1540_svg");
  let p_s1750 = await loadTracedPlate("sea_1750_svg");
  let lanna_mask_n = await uMap(tha_raw, ["Chiang Mai Province", "Mae Hong Son Province", "Chiang Rai Province", "Phayao Province"]);
  let lanna_mask_s = await uMap(tha_raw, ["Lampang Province", "Lamphun Province", "Phrae Province", "Nan Province"]);
  let lanna_1540 = p_s1540["Lan Na"];
  let lanna_1750 = p_s1750["Lan Na"];
  let lanna_sups = [
    ["LN_NW", "Chiang Mai and Mae Hong Son (Lan Na)", "นครเชียงใหม่–แม่ฮ่องสอน (ล้านนา)", lanna_mask_n],
    ["LN_SE", "Lampang, Phrae and Nan (Lan Na)", "นครลำปาง–แพร่–น่าน (ล้านนา)", lanna_mask_s]
  ];
  for (let i = 0; i < lanna_sups.length; i++) {
    let [slug, nm, endo, mask] = lanna_sups[i];
    let g_1540 = (lanna_1540 && mask) ? await safeInter(lanna_1540, mask) : mask;
    let g_1750 = (lanna_1750 && mask) ? await safeInter(lanna_1750, mask) : mask;
    if (g_1540 || g_1750) {
      addEntity(specs, `MANDALA::THA_LANNA_SUP_${slug}`, 1, [
        { t_start: ts(1292, 1, 1), t_end: ts(1650, 1, 1), geom: g_1540 || g_1750, name: nm, endonym: endo, adm_level: 1, source: src.sea_1540 },
        { t_start: ts(1650, 1, 1), t_end: ts(1893, 1, 1), geom: g_1750 || g_1540, name: nm, endonym: endo, adm_level: 1, source: src.sea_1750 }
      ], false, false, null, ohm_excl);
    }
  }

  //4. Thonburi & Early Rattanakosin (1767-1893)
  let ohm_1800_parts = [];
  for (let i = 0; i < ohm.length; i++) {
    let f = ohm[i];
    if (ohm_siam_endo[f.name]) {
      let sy = Math.trunc(f.start_year);
      let ey = Math.trunc(f.end_year) < 9000 ? Math.trunc(f.end_year) : 1893;
      if (sy <= 1800 && 1800 <= ey && f.geometry) ohm_1800_parts.push(f.geometry);
    }
  }
  let ohm_1800_siam = await uGeoms(ohm_1800_parts);
  let rat_defs = [
    ["KRUNGTHEP", "Krung Thep and Lower Chao Phraya (Rattanakosin)", "กรุงเทพมหานคร–ลุ่มน้ำเจ้าพระยา", await uMap(tha_raw, ["Bangkok", "Nonthaburi Province", "Pathum Thani Province", "Samut Prakan Province", "Samut Sakhon Province", "Samut Songkhram Province", "Nakhon Pathom Province", "Phra Nakhon Si Ayutthaya Province", "Ang Thong Province", "Sing Buri Province", "Chai Nat Province", "Lopburi Province", "Saraburi Province", "Suphan Buri Province"]), ts(1767, 4, 7)],
    ["WEST", "Ratchaburi and Kanchanaburi Frontier (Siam)", "หัวเมืองตะวันตก (ราชบุรี–กาญจนบุรี–เพชรบุรี)", await uMap(tha_raw, ["Kanchanaburi Province", "Ratchaburi Province", "Phetchaburi Province", "Prachuap Khiri Khan Province", "Tak Province"]), ts(1767, 4, 7)],
    ["EAST", "Prachinburi and Chanthaburi (Eastern Siam)", "หัวเมืองตะวันออก (ปราจีนบุรี–จันทบุรี–ตราด)", await uMap(tha_raw, ["Nakhon Nayok Province", "Prachin Buri Province", "Sa Kaeo Province", "Chachoengsao Province", "Chon Buri Province", "Rayong Province", "Chanthaburi Province", "Trat Province"]), ts(1767, 4, 7)],
    ["NORTH_C", "Phitsanulok and Nakhon Sawan (Upper Central Siam)", "หัวเมืองเหนือ (พิษณุโลก–นครสวรรค์–สุโขทัย)", await uMap(tha_raw, ["Nakhon Sawan Province", "Uthai Thani Province", "Kamphaeng Phet Province", "Sukhothai Province", "Phitsanulok Province", "Phichit Province", "Uttaradit Province", "Phetchabun Province"]), ts(1767, 4, 7)],
    ["KHORAT", "Nakhon Ratchasima and Upper Khorat (Rattanakosin)", "เมืองนครราชสีมาและหัวเมืองอีสาน", await uMap(tha_raw, ["Nakhon Ratchasima Province", "Chaiyaphum Province", "Buri Ram Province", "Surin Province", "Si Sa Ket Province", "Khon Kaen Province", "Loei Province"]), ts(1767, 4, 7)],
    ["SOUTH", "Chumphon, Ligor and Southern Huamueang (Siam)", "หัวเมืองปักษ์ใต้ (ชุมพร–นครศรีธรรมราช–สงขลา–ปัตตานี)", await uMap(tha_raw, ["Chumphon Province", "Ranong Province", "Surat Thani Province", "Phangnga Province", "Phuket Province", "Krabi Province", "Nakhon Si Thammarat Province", "Trang Province", "Phatthalung Province", "Songkhla Province", "Satun Province", "Pattani Province", "Yala Province", "Narathiwat Province"]), ts(1767, 4, 7)],
    ["BURAPHA_PRE", "Inner Cambodia Tributary Provinces (Battambang and Siem Reap)", "เขมรส่วนใน (พระตะบอง–เสียมราฐ)", await uMap(khm_raw, ["Battambang", "Siem Reap", "Bantey Meanchey", "Oddar Meanchey", "Pailin"]), ts(1795, 1, 1)]
  ];
  let rat_excl = new Set(Array.from(excl_tha).concat([4632, 5442, 5500, 5499]));
  for (let i = 0; i < rat_defs.length; i++) {
    let [slug, nm, endo, zg, t0_r] = rat_defs[i];
    if (!zg) continue;
    let g_clean = (ohm_1800_siam && (slug === "KHORAT" || slug === "NORTH_C")) ? await safeDiff(zg, ohm_1800_siam) : zg;
    if (g_clean && (await GeosFramework.area(g_clean)) > 0.05) {
      addEntity(specs, `MANDALA::THA_RAT1800_${slug}`, 1, [{
        t_start: t0_r, t_end: ts(1893, 1, 1), geom: g_clean, name: nm, endonym: endo, adm_level: 1, source: src.rattanakosin_1800
      }], false, false, null, rat_excl);
    }
  }

  //5. Siam 1900 Monthons
  let p_m00 = await loadTracedPlate("siam_1900_monthon");
  let m_endo = meta.siam_monthon_endonyms || {};
  let m00_union = await uGeoms(Object.values(p_m00));
  let tha_border_fills = {
    "Monthon Phayap": await uMap(tha_raw, ["Mae Hong Son Province", "Chiang Mai Province", "Chiang Rai Province", "Lamphun Province", "Lampang Province", "Phayao Province", "Nan Province", "Phrae Province"]),
    "Monthon Nakhon Sawan": await uMap(tha_raw, ["Tak Province", "Nakhon Sawan Province", "Kamphaeng Phet Province", "Uthai Thani Province", "Chai Nat Province"]),
    "Monthon Ratchaburi": await uMap(tha_raw, ["Kanchanaburi Province", "Ratchaburi Province", "Phetchaburi Province", "Prachuap Khiri Khan Province", "Samut Songkhram Province"]),
    "Monthon Chumphon": await uMap(tha_raw, ["Chumphon Province", "Surat Thani Province"]),
    "Monthon Phuket": await uMap(tha_raw, ["Ranong Province", "Phangnga Province", "Phuket Province", "Krabi Province", "Trang Province", "Satun Province"]),
    "Monthon Pattani (Seven Malay States)": await uMap(tha_raw, ["Pattani Province", "Yala Province", "Narathiwat Province"])
  };
  let m00_keys = Object.keys(p_m00).sort();
  for (let i = 0; i < m00_keys.length; i++) {
    let raw_nm = m00_keys[i];
    let g = p_m00[raw_nm];
    let info = m_endo[raw_nm];
    if (tha_border_fills[raw_nm] && m00_union) {
      let extra = await safeDiff(tha_border_fills[raw_nm], m00_union);
      if (extra && (await GeosFramework.area(extra)) > 0.005) g = await uGeoms([g, extra]);
    }
    addEntity(specs, `MANDALA::THA_M1900_${normKey(raw_nm).slice(0, 22)}`, 1, [{
      t_start: ts(1893, 1, 1), t_end: ts(1909, 3, 10), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.siam_1900, state_id_override: 5510
    }]);
  }

  //6. Siam 1915 Monthons
  let p_m15 = await loadTracedPlate("siam_monthon_1915_svg");
  let m15_keys = Object.keys(p_m15).sort();
  for (let i = 0; i < m15_keys.length; i++) {
    let raw_nm = m15_keys[i];
    let info = m_endo[raw_nm];
    addEntity(specs, `MANDALA::THA_M1915_${normKey(raw_nm).slice(0, 22)}`, 1, [{
      t_start: ts(1909, 3, 10), t_end: ts(1933, 12, 9), geom: p_m15[raw_nm], name: info.name, endonym: info.endonym, adm_level: 1, source: src.siam_1915
    }], false, false, null, excl_tha);
  }

  //7. Modern Thailand 77 Changwats
  let tha1_hdx = hdx.tha1 || {};
  function thaDisp (arg0_raw) {
    let clean = arg0_raw.replace(/\s+Province$/, "").trim();
    if (clean === "Bangkok") return ["Bangkok", "กรุงเทพมหานคร"];
    if (clean === "Phangnga") clean = "Phang Nga";
    let th_stem = tha1_hdx[normKey(clean)] || tha1_hdx[normKey(arg0_raw)];
    if (!th_stem) throw new Error(`Missing Thai HDX endonym for ${arg0_raw}`);
    return [`${clean} Province`, `จังหวัด${th_stem}`];
  }
  let tha_splits = tables.tha_splits || {};
  let children_of = {};
  let spl_entries = Object.entries(tha_splits);
  for (let i = 0; i < spl_entries.length; i++) {
    let [ch, [dt_s, par]] = spl_entries[i];
    let [y, m, d] = dt_s.split("-").map((arg0_x) => parseInt(arg0_x, 10));
    if (!children_of[par]) children_of[par] = [];
    children_of[par].push([ts(y, m, d), ch]);
  }

  let tha_keys = Object.keys(tha_raw).sort();
  for (let i = 0; i < tha_keys.length; i++) {
    let raw_nm = tha_keys[i];
    let pg = tha_raw[raw_nm];
    let [disp_nm, endo_nm] = thaDisp(raw_nm);
    let is_isl = normKey(disp_nm).startsWith("phuket");
    if (tha_splits[raw_nm]) {
      let [y, m, d] = tha_splits[raw_nm][0].split("-").map((arg0_x) => parseInt(arg0_x, 10));
      addEntity(specs, `MANDALA::THA_ADM1_${normKey(disp_nm).toUpperCase()}`, 1, [{
        t_start: ts(y, m, d), t_end: END_TS, geom: pg, name: disp_nm, endonym: endo_nm, adm_level: 1, source: src.nso_tha, is_island: is_isl
      }], is_isl, false, null, excl_tha);
      continue;
    }
    if (children_of[raw_nm]) {
      let evs = children_of[raw_nm].slice().sort((a, b) => a[0] - b[0]);
      let pt_set = new Set([ts(1933, 12, 9), END_TS]);
      for (let x = 0; x < evs.length; x++) pt_set.add(evs[x][0]);
      let pts = Array.from(pt_set).sort((a, b) => a - b);
      let ivs = [];
      for (let x = 0; x < pts.length - 1; x++) {
        let [t0, t1] = [pts[x], pts[x + 1]];
        let active_ch = evs.filter(([dt]) => t0 < dt).map(([, ch]) => tha_raw[ch]);
        let cur_g = await uGeoms([pg].concat(active_ch));
        ivs.push({ t_start: t0, t_end: t1, geom: cur_g, name: disp_nm, endonym: endo_nm, adm_level: 1, source: src.nso_tha, is_island: is_isl });
      }
      addEntity(specs, `MANDALA::THA_ADM1_${normKey(disp_nm).toUpperCase()}`, 1, ivs, is_isl, false, null, excl_tha);
      continue;
    }
    addEntity(specs, `MANDALA::THA_ADM1_${normKey(disp_nm).toUpperCase()}`, 1, [{
      t_start: ts(1933, 12, 9), t_end: END_TS, geom: pg, name: disp_nm, endonym: endo_nm, adm_level: 1, source: src.nso_tha, is_island: is_isl
    }], is_isl, false, null, excl_tha);
  }

  //8. Thailand 928 Amphoes / Khet
  let tha_gb2 = await loadGbGeojson(path.join(mc.SHARED_GB, "gb_THA_ADM2.geojson"), 0.0004);
  let tha2_by_a1 = hdx.tha2_by_a1 || {};
  let tha2_any = hdx.tha2_any || {};
  let tha_items = Object.entries(tha_raw);
  let seen_uid = new Set();
  let isl_keys = ["samui", "phangan", "lanta", "chang", "yao", "sichang", "phuket"];
  for (let idx = 0; idx < tha_gb2.length; idx++) {
    let [anm, ag] = tha_gb2[idx];
    let rp = await GeosFramework.representativePoint(ag);
    if (!rp) continue;
    let adm1_raw = await findNearestAdminKey(tha_items, rp);
    let a1_clean = adm1_raw.replace(/\s+Province$/, "").trim();
    if (a1_clean === "Phangnga") a1_clean = "Phang Nga";
    let nk2 = normKey(anm);
    let th_stem = tha2_by_a1[`${normKey(a1_clean)}\u0000${nk2}`] || tha2_any[nk2];
    if (!th_stem) throw new Error(`Missing Thai HDX ADM2 endonym for (${a1_clean}, ${anm})`);
    let is_bkk = normKey(a1_clean) === "bangkok";
    let disp_a = `${anm} District`;
    let endo_a = is_bkk ? `เขต${th_stem}` : `อำเภอ${th_stem}`;
    let uid = `MANDALA::THA_ADM2_${normKey(a1_clean)}_${nk2}`;
    if (seen_uid.has(uid)) uid = `${uid}_${idx}`;
    seen_uid.add(uid);
    let is_isl = isl_keys.some((arg0_k) => nk2.indexOf(arg0_k) !== -1);
    addEntity(specs, uid, 2, [{
      t_start: ts(1945, 8, 15), t_end: END_TS, geom: ag, name: disp_a, endonym: endo_a, adm_level: 2, source: src.nso_tha, is_island: is_isl
    }], is_isl, is_isl, null, excl_tha);
  }
}

module.exports = {
  buildMyanmarSpecs,
  buildThailandSpecs
};

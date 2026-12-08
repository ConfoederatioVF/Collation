"use strict";

/**
 * MANDALA extractors for Vietnam, Cambodia, and Laos.
 * @module mandala/man_vnm_khm_lao
 */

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
 * Builds Vietnam Dai Co Viet/Ly/Tran, Champa, Ming Jiaozhi, Le-Trinh-Nguyen, Nguyen 1838, FIC, DRV/RVN, and Modern ADM1+ADM2 specs.
 * @alias mandala.man_vnm_khm_lao.buildVietnamSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_ohm
 * @param {Object} arg3_hdx
 * @param {Array<Object>} arg4_specs
 * @returns {Promise<void>}
 */
async function buildVietnamSpecs (arg0_meta, arg1_mg, arg2_ohm, arg3_hdx, arg4_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let ohm = arg2_ohm;
  let hdx = arg3_hdx;
  let specs = arg4_specs;
  let src = meta.sources;

  let excl_vnm = new Set([
    2289, 1821, 4824, 5510, 5500, 4632, 7383, 7384, 7361, 6929, 7174, 3820, 5174,
    7545, 7301, 7562, 7590, 7628, 7510, 6544, 7306, 7557, 7323, 6891, 7210, 4374, 6853, 6764, 7464
  ]);
  let filterSet = (arg0_s, arg1_drop) => new Set(Array.from(arg0_s).filter((arg0_x) => !arg1_drop.includes(arg0_x)));
  let vnm_raw = {};
  let v_entries = Object.entries((mg.gb_adm1 || {}).VNM || {});
  for (let i = 0; i < v_entries.length; i++) vnm_raw[v_entries[i][0]] = await simp(v_entries[i][1], 0.0005);
  let uV = async (arg0_ks) => await uGeoms(arg0_ks.map((arg0_k) => vnm_raw[arg0_k]));

  //1. Ly/Tran/Ho Circuits (968-1407)
  let p_ly = await loadTracedPlate("daiviet_1085_ly");
  let ly_entries = Object.entries(meta.vnm_ly_1085 || {});
  for (let i = 0; i < ly_entries.length; i++) {
    let [raw_nm, info] = ly_entries[i];
    let g = p_ly[raw_nm];
    if (g) {
      addEntity(specs, `MANDALA::VNM_LY_${normKey(raw_nm).slice(0, 22)}`, 1, [{
        t_start: ts(968, 1, 1), t_end: ts(1407, 6, 16), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.ly_1085
      }], false, false, null, new Set([1821, 2004, 2264, 3455]));
    }
  }

  //1b. Champa Kingdom Realms (950-1832)
  let ch_indra = await uV(["Quang Binh", "Quang Tri", "Thua Thien Hue", "Da Nang", "Quang Nam"]);
  let ch_vijaya = await uV(["Quang Ngai", "Binh Dinh", "Kon Tum", "Gia Lai"]);
  let ch_kauth_n = vnm_raw["Phu Yen"];
  let ch_kauth_s = await uV(["Khanh Hoa", "Dak Lak"]);
  let ch_pandu = await uV(["Ninh Thuan", "Binh Thuan", "Dak Nong", "Lam Dong"]);
  let p_s1540 = await loadTracedPlate("sea_1540_svg");
  let champa_1540 = p_s1540.Champa;
  let champa_defs = [
    ["CHAMPA_INDRA", "Indrapura and Amaravati (Northern Champa)", "占城因陀羅補羅 (Amaravati)", ch_indra, ts(950, 1, 1), ts(1402, 1, 1)],
    ["CHAMPA_VIJAYA", "Vijaya Domain (Central Champa)", "占城毘闍耶 (Vijaya)", ch_vijaya, ts(950, 1, 1), ts(1471, 3, 22)],
    ["CHAMPA_KAUTH_PHUYEN", "Northern Kauthara (Phu Yen Champa)", "占城古笪羅北境 (Phú Yên)", ch_kauth_n, ts(950, 1, 1), ts(1611, 1, 1)],
    ["CHAMPA_KAUTHARA", "Kauthara Principality (Nha Trang)", "占城古笪羅 (Kauthara)", ch_kauth_s, ts(950, 1, 1), ts(1653, 1, 1)],
    ["CHAMPA_PANDU", "Panduranga Principality (Thuan Thanh)", "順城鎮賓童龍 (Panduranga)", ch_pandu, ts(950, 1, 1), ts(1832, 1, 1)]
  ];
  let ch_excl = new Set([2004, 2374, 2482, 3302, 3911, 4027, 4632]);
  for (let i = 0; i < champa_defs.length; i++) {
    let [slug, nm, endo, zg, t0, t1] = champa_defs[i];
    if (!zg) continue;
    let ivs = [{ t_start: t0, t_end: Math.min(t1, ts(1471, 3, 22)), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.champa_regions }];
    if (t1 > ts(1471, 3, 22)) {
      let g_post = (champa_1540 && slug === "CHAMPA_PANDU") ? await safeInter(champa_1540, zg) : zg;
      ivs.push({ t_start: ts(1471, 3, 22), t_end: t1, geom: g_post || zg, name: nm, endonym: endo, adm_level: 1, source: src.sea_1540 });
    }
    addEntity(specs, `MANDALA::VNM_${slug}`, 1, ivs, false, false, null, ch_excl);
  }

  //2. Ming Jiaozhi Province (1407-1427)
  let rrd_keys = ["Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh", "Bac Giang", "Phu Tho", "Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien"];
  for (let i = 0; i < ohm.length; i++) {
    let f = ohm[i];
    if (Math.trunc(f.ohm_id) === 2918504) {
      let jz_g = await simp(f.geometry, 0.0006);
      let rrd_mask = await uV(rrd_keys);
      let tnt_mask = await uV(["Thanh Hoa", "Nghe An", "Ha Tinh", "Quang Binh"]);
      let jz_parts = [
        ["NORTH", "Jiaozhi Northern Prefectures (Ming)", "交趾承宣布政使司北圻諸府", rrd_mask],
        ["SOUTH", "Thanh-Nghe Prefectures (Ming Jiaozhi)", "交趾清化乂安諸府", tnt_mask]
      ];
      for (let x = 0; x < jz_parts.length; x++) {
        let [slug, nm, endo, mask] = jz_parts[x];
        let sg = (await safeInter(jz_g, mask)) || mask;
        if (sg) {
          addEntity(specs, `MANDALA::VNM_MING_JIAOZHI_${slug}`, 1, [{
            t_start: ts(1407, 6, 16), t_end: ts(1428, 4, 29), geom: sg, name: nm, endonym: endo, adm_level: 1, source: src.ming_jiaozhi
          }], false, false, null, new Set([2004, 2374, 2482, 3302, 3911, 4015, 4027]));
        }
      }
      break;
    }
  }

  //3. Le Thua Tuyen & Trinh/Nguyen Tran/Dinh (1428-1831)
  let vnm_adm2_gb = await loadGbGeojson(path.join(mc.SHARED_GB, "gb_VNM_ADM2.geojson"), 0.0004);
  let vnm_items = Object.entries(vnm_raw);
  let vnm_adm2_parsed = [];
  for (let i = 0; i < vnm_adm2_gb.length; i++) {
    let [anm, ag] = vnm_adm2_gb[i];
    if (normKey(anm) === "truongsa") {
      vnm_adm2_parsed.push(["Khanh Hoa", anm, ag]);
      continue;
    }
    let rp = await GeosFramework.representativePoint(ag);
    if (!rp) continue;
    let adm1 = await findNearestAdminKey(vnm_items, rp);
    vnm_adm2_parsed.push([adm1, anm, ag]);
  }

  let ha_tay_keys = new Set([
    "bavi", "chuongmy", "danphuong", "hoaiduc", "myduc", "phuxuyen", "phuctho",
    "quocoai", "thachthat", "thanhoai", "thuongtin", "unghoa", "hadong", "sontay"
  ]);
  let vnm_ha_tay = await uGeoms(
    vnm_adm2_parsed.filter(([a1, anm]) => a1 === "Ha Noi" && ha_tay_keys.has(normKey(anm))).map((arg0_e) => arg0_e[2])
  );
  let vnm_hanoi_old = vnm_ha_tay ? await safeDiff(vnm_raw["Ha Noi"], vnm_ha_tay) : vnm_raw["Ha Noi"];

  let le_provs = [
    ["THANGLONG", "Thang Long Capital (Phung Thien)", "Thang Long Capital (Phung Thien)", "奉天府 (Thăng Long)", "東京奉天府 (Đàng Ngoài)", await uGeoms([vnm_hanoi_old]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["SONNAM", "Son Nam Circuit", "Son Nam Province (Dang Ngoai)", "山南承宣 (Thừa tuyên Sơn Nam)", "山南鎮 (Trấn Sơn Nam)", await uV(["Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Hung Yen"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["HAIDUONG", "Hai Duong Circuit", "Hai Duong Province (Dang Ngoai)", "海陽承宣 (Thừa tuyên Hải Dương)", "海陽鎮 (Trấn Hải Dương)", await uV(["Hai Duong", "Hai Phong"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["KINHBAC", "Kinh Bac Circuit", "Kinh Bac Province (Dang Ngoai)", "京北承宣 (Thừa tuyên Kinh Bắc)", "京北鎮 (Trấn Kinh Bắc)", await uV(["Bac Ninh", "Bac Giang"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["SONTAY", "Son Tay Circuit", "Son Tay Province (Dang Ngoai)", "山西承宣 (Thừa tuyên Sơn Tây)", "山西鎮 (Trấn Sơn Tây)", await uGeoms([vnm_raw["Vinh Phuc"], vnm_raw["Phu Tho"], vnm_ha_tay]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["ANQUANG", "An Quang Circuit (Quang Ninh)", "An Quang Province (Dang Ngoai)", "安廣承宣 (Thừa tuyên An Quảng)", "安廣鎮 (Trấn An Quảng)", vnm_raw["Quang Ninh"], ts(1428, 4, 29), ts(1831, 11, 1)],
    ["THAINGUYEN", "Thai Nguyen Circuit", "Thai Nguyen Province (Dang Ngoai)", "太原承宣 (Thừa tuyên Thái Nguyên)", "太原鎮 (Trấn Thái Nguyên)", await uV(["Thai Nguyen", "Bac Kan"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["LANGSON", "Lang Son Circuit", "Lang Son Province (Dang Ngoai)", "諒山承宣 (Thừa tuyên Lạng Sơn)", "諒山鎮 (Trấn Lạng Sơn)", vnm_raw["Lang Son"], ts(1428, 4, 29), ts(1831, 11, 1)],
    ["CAOBANG", "Cao Bang Marches", "Cao Bang Province (Mac and Trinh)", "高平鎮 (Trấn Cao Bằng)", "高平鎮 (Trấn Cao Bằng)", vnm_raw["Cao Bang"], ts(1428, 4, 29), ts(1831, 11, 1)],
    ["TUYENQUANG", "Tuyen Quang Circuit", "Tuyen Quang Province (Bau and Trinh)", "宣光承宣 (Thừa tuyên Tuyên Quang)", "宣光鎮 (Trấn Tuyên Quang)", await uV(["Tuyen Quang", "Ha Giang"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["HUNGHOA", "Hung Hoa Circuit (Northwest Marches)", "Hung Hoa Province (Dang Ngoai)", "興化承宣 (Thừa tuyên Hưng Hóa)", "興化鎮 (Trấn Hưng Hóa)", await uV(["Hoa Binh", "Yen Bai", "Lao Cai", "Son La", "Lai Chau", "Dien Bien"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["THANHHOA", "Thanh Hoa Circuit", "Thanh Hoa Province (Dang Ngoai)", "清化承宣 (Thừa tuyên Thanh Hóa)", "清華鎮 (Trấn Thanh Hóa)", vnm_raw["Thanh Hoa"], ts(1428, 4, 29), ts(1831, 11, 1)],
    ["NGHEAN", "Nghe An Circuit", "Nghe An Province (Dang Ngoai)", "乂安承宣 (Thừa tuyên Nghệ An)", "乂安鎮 (Trấn Nghệ An)", await uV(["Nghe An", "Ha Tinh"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["THUANHOA", "Thuan Hoa Circuit", "Thuan Hoa Garrison (Dang Trong)", "順化承宣 (Thừa tuyên Thuận Hóa)", "順化營 (Dinh Thuận Hóa)", await uV(["Quang Binh", "Quang Tri", "Thua Thien Hue"]), ts(1428, 4, 29), ts(1831, 11, 1)],
    ["QUANGNAM", "Quang Nam Circuit", "Quang Nam Garrison (Dang Trong)", "廣南承宣 (Thừa tuyên Quảng Nam)", "廣南營 (Dinh Quảng Nam)", await uV(["Da Nang", "Quang Nam", "Quang Ngai", "Binh Dinh", "Kon Tum", "Gia Lai"]), ts(1471, 3, 22), ts(1831, 11, 1)],
    ["PHUYEN", "Phu Yen Garrison (Dang Trong)", "Phu Yen Garrison (Dang Trong)", "富安鎮 (Phủ Phú Yên)", "富安營 (Dinh Phú Yên)", vnm_raw["Phu Yen"], ts(1611, 1, 1), ts(1831, 11, 1)],
    ["KHANHHOA", "Khanh Hoa and Dak Lak (Dang Trong)", "Khanh Hoa and Dak Lak (Dang Trong)", "慶和營 (Dinh Khánh Hòa)", "慶和營 (Dinh Khánh Hòa)", await uV(["Khanh Hoa", "Dak Lak"]), ts(1653, 1, 1), ts(1831, 11, 1)],
    ["GIADINH_E", "Tran Bien and Gia Dinh (Eastern Nam Bo)", "Gia Dinh and Bien Hoa (Dang Trong)", "嘉定府藩鎮 (Gia Định)", "嘉定城鎮邊 (Phủ Gia Định)", await uV(["Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh", "Ba Ria-Vung Tau"]), ts(1698, 1, 1), ts(1831, 11, 1)],
    ["GIADINH_W", "Dinh Tuong and Vinh Long (Mekong Delta)", "Dinh Tuong and Ha Tien (Dang Trong)", "定祥永隆鎮 (Đồng bằng Cửu Long)", "定祥河僊鎮 (Đàng Trong)", await uV(["Long An", "Tien Giang", "Ben Tre", "Tra Vinh", "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho", "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau"]), ts(1698, 1, 1), ts(1831, 11, 1)]
  ];
  let t_trinh_split = ts(1600, 1, 1);
  let excl_le = filterSet(excl_vnm, [1821]);
  for (let i = 0; i < le_provs.length; i++) {
    let [slug, nm_pre, nm_post, endo_pre, endo_post, zg, t0, t1] = le_provs[i];
    if (!zg) continue;
    let ivs = [];
    if (t0 < t_trinh_split && t_trinh_split < t1) {
      ivs.push({ t_start: t0, t_end: t_trinh_split, geom: zg, name: nm_pre, endonym: endo_pre, adm_level: 1, source: src.le_trinh_nguyen });
      ivs.push({ t_start: t_trinh_split, t_end: t1, geom: zg, name: nm_post, endonym: endo_post, adm_level: 1, source: src.le_trinh_nguyen });
    } else if (t1 <= t_trinh_split) {
      ivs.push({ t_start: t0, t_end: t1, geom: zg, name: nm_pre, endonym: endo_pre, adm_level: 1, source: src.le_trinh_nguyen });
    } else {
      ivs.push({ t_start: t0, t_end: t1, geom: zg, name: nm_post, endonym: endo_post, adm_level: 1, source: src.le_trinh_nguyen });
    }
    addEntity(specs, `MANDALA::VNM_LE_${slug}`, 1, ivs, false, false, null, excl_le);
  }

  let rrd_g = await uV(rrd_keys);
  let tnt_g = await uV(["Thanh Hoa", "Nghe An", "Ha Tinh"]);
  let thuan_g = await uV(["Quang Binh", "Quang Tri", "Thua Thien Hue", "Da Nang", "Quang Nam", "Quang Ngai", "Binh Dinh", "Phu Yen", "Khanh Hoa", "Ninh Thuan", "Binh Thuan", "Kon Tum", "Gia Lai", "Dak Lak", "Dak Nong", "Lam Dong"]);
  let nambo_g = await uV(["Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh", "Ba Ria-Vung Tau", "Long An", "Tien Giang", "Ben Tre", "Tra Vinh", "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho", "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau"]);

  //4. Nguyen Minh Mang 1838
  let p_ng = await loadTracedPlate("nguyen_1838_svg");
  let cochin_east = ["bienhoa", "giadinh", "dinhtuong"];
  let cochin_west = ["vinhlong", "angiang", "hatien"];
  let excl_coch = filterSet(excl_vnm, [6535]);
  let ng_entries = Object.entries(meta.vnm_nguyen_1838 || {});
  for (let i = 0; i < ng_entries.length; i++) {
    let [raw_nm, info] = ng_entries[i];
    let g = p_ng[raw_nm];
    if (!g) continue;
    let nk = normKey(raw_nm);
    if (nk.indexOf("trantay") !== -1) {
      addEntity(specs, `MANDALA::VNM_NGUYEN_${nk.slice(0, 22)}`, 1, [{
        t_start: ts(1835, 1, 1), t_end: ts(1841, 10, 1), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.nguyen_1838, state_id_override: 5785
      }]);
    } else if (cochin_east.some((arg0_ck) => nk.indexOf(arg0_ck) !== -1)) {
      addEntity(specs, `MANDALA::VNM_NGUYEN_${nk.slice(0, 22)}`, 1, [{
        t_start: ts(1831, 11, 1), t_end: ts(1862, 6, 5), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.nguyen_1838, state_id_override: 5785
      }]);
      addEntity(specs, `MANDALA::VNM_COCHIN_${nk.slice(0, 22)}`, 1, [{
        t_start: ts(1862, 6, 5), t_end: ts(1887, 10, 17), geom: g, name: `${info.name} (French Cochinchina)`,
        endonym: `Province de ${info.name.replace(" Province", "")} (Cochinchine)`, adm_level: 1, source: src.french_indochina
      }], false, false, null, excl_coch);
    } else if (cochin_west.some((arg0_ck) => nk.indexOf(arg0_ck) !== -1)) {
      addEntity(specs, `MANDALA::VNM_NGUYEN_${nk.slice(0, 22)}`, 1, [{
        t_start: ts(1831, 11, 1), t_end: ts(1867, 6, 25), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.nguyen_1838, state_id_override: 5785
      }]);
      addEntity(specs, `MANDALA::VNM_COCHIN_${nk.slice(0, 22)}`, 1, [{
        t_start: ts(1867, 6, 25), t_end: ts(1887, 10, 17), geom: g, name: `${info.name} (French Cochinchina)`,
        endonym: `Province de ${info.name.replace(" Province", "")} (Cochinchine)`, adm_level: 1, source: src.french_indochina
      }], false, false, null, excl_coch);
    } else {
      addEntity(specs, `MANDALA::VNM_NGUYEN_${nk.slice(0, 22)}`, 1, [{
        t_start: ts(1831, 11, 1), t_end: ts(1885, 6, 9), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.nguyen_1838, state_id_override: 5785
      }]);
    }
  }

  let tonk_delta = await uV(["Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen", "Quang Ninh"]);
  let tonk_high = tonk_delta ? await safeDiff(rrd_g, tonk_delta) : null;
  let prot_excl = filterSet(excl_vnm, [6663, 6664]);
  let prot_defs = [
    ["TONK_D", "Tonkin Delta (French Protectorate)", "Protectorat du Tonkin (Bắc Kỳ)", tonk_delta],
    ["TONK_H", "Tonkin Highlands (French Protectorate)", "Territoires militaires du Tonkin", tonk_high],
    ["ANNAM_N", "Northern Annam (Thanh-Nghe-Tinh)", "Protectorat d'Annam (Bắc Trung Kỳ)", tnt_g],
    ["ANNAM_C", "Central and Southern Annam", "Protectorat d'Annam (Nam Trung Kỳ)", thuan_g]
  ];
  for (let i = 0; i < prot_defs.length; i++) {
    let [slug, nm, endo, zg] = prot_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::VNM_PROT85_${slug}`, 1, [{
        t_start: ts(1885, 6, 9), t_end: ts(1887, 10, 17), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.french_indochina
      }], false, false, null, prot_excl);
    }
  }

  //5. French Indochina (1887-1954)
  let excl_fic = new Set(Array.from(excl_vnm).concat([6535, 6664]));
  addEntity(specs, "MANDALA::VNM_FIC_COCHINCHINA", 1, [
    { t_start: ts(1887, 10, 17), t_end: ts(1949, 6, 14), geom: nambo_g, name: "Cochinchina (French Colony)", endonym: "Cochinchine française (Nam Kỳ)", adm_level: 1, source: src.french_indochina },
    { t_start: ts(1949, 6, 14), t_end: ts(1954, 7, 21), geom: nambo_g, name: "South Vietnam (Nam Phan)", endonym: "Nam Phần Việt Nam", adm_level: 1, source: src.french_indochina }
  ], false, false, null, excl_fic);
  addEntity(specs, "MANDALA::VNM_FIC_TONKIN", 1, [
    { t_start: ts(1887, 10, 17), t_end: ts(1949, 6, 14), geom: rrd_g, name: "Tonkin (French Protectorate)", endonym: "Protectorat du Tonkin (Bắc Kỳ)", adm_level: 1, source: src.french_indochina },
    { t_start: ts(1949, 6, 14), t_end: ts(1954, 7, 21), geom: rrd_g, name: "North Vietnam (Bac Phan)", endonym: "Bắc Phần Việt Nam", adm_level: 1, source: src.french_indochina }
  ], false, false, null, excl_fic);
  let annam_g = await uGeoms([tnt_g, thuan_g]);
  addEntity(specs, "MANDALA::VNM_FIC_ANNAM", 1, [
    { t_start: ts(1887, 10, 17), t_end: ts(1949, 6, 14), geom: annam_g, name: "Annam (French Protectorate)", endonym: "Protectorat d'Annam (Trung Kỳ)", adm_level: 1, source: src.french_indochina },
    { t_start: ts(1949, 6, 14), t_end: ts(1954, 7, 21), geom: annam_g, name: "Central Vietnam (Trung Phan)", endonym: "Trung Phần Việt Nam", adm_level: 1, source: src.french_indochina }
  ], false, false, null, excl_fic);

  //6. Divided Vietnam Regional Sub-divisions (1954-1976)
  let div_defs = [
    ["DRV_MIDLANDS", "Northern Midlands and Mountains (DRV)", "Vùng Trung du và Miền núi Bắc Bộ", await uV(["Hoa Binh", "Thai Nguyen", "Tuyen Quang", "Yen Bai", "Lao Cai", "Ha Giang", "Cao Bang", "Lang Son", "Bac Kan", "Son La", "Lai Chau", "Dien Bien", "Phu Tho", "Bac Giang", "Quang Ninh"]), 7394],
    ["DRV_DELTA", "Red River Delta (DRV)", "Đồng bằng sông Hồng", await uV(["Ha Noi", "Hai Phong", "Hai Duong", "Bac Ninh", "Ha Nam", "Nam Dinh", "Ninh Binh", "Thai Binh", "Vinh Phuc", "Hung Yen"]), 7394],
    ["DRV_NC", "North Central Coast (DRV)", "Khu Bốn (Bắc Trung Bộ)", await uV(["Thanh Hoa", "Nghe An", "Ha Tinh", "Quang Binh"]), 7394],
    ["RVN_CH", "Central Highlands (RVN)", "Cao nguyên Trung phần", await uV(["Kon Tum", "Gia Lai", "Dak Lak", "Dak Nong", "Lam Dong"]), 7385],
    ["RVN_SC", "Central Coast (RVN)", "Trung phần Duyên hải", await uV(["Quang Tri", "Thua Thien Hue", "Da Nang", "Quang Nam", "Quang Ngai", "Binh Dinh", "Phu Yen", "Khanh Hoa", "Ninh Thuan", "Binh Thuan"]), 7385],
    ["RVN_NAMBO", "Nam Phan (Southern Vietnam RVN)", "Nam Phần Việt Nam Cộng hòa", nambo_g, 7385]
  ];
  for (let i = 0; i < div_defs.length; i++) {
    let [slug, nm, endo, zg, sid_ex] = div_defs[i];
    if (zg) {
      let ex = new Set(excl_vnm);
      ex.add(sid_ex);
      addEntity(specs, `MANDALA::VNM_DIV_${slug}`, 1, [{
        t_start: ts(1954, 7, 21), t_end: ts(1976, 7, 2), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.gso_vnm
      }], false, false, null, ex);
    }
  }

  //7. Unified Vietnam ADM1 Provinces (1976-2026)
  let vnm1_hdx = hdx.vnm1 || {};
  let hist_endo = meta.vnm_hist_adm1_endonyms || {};
  function vnEndo (arg0_name) {
    if (hist_endo[arg0_name]) return hist_endo[arg0_name];
    let nk = normKey(arg0_name);
    if (vnm1_hdx[nk]) return vnm1_hdx[nk];
    throw new Error(`Missing Vietnam ADM1 endonym for ${arg0_name}`);
  }
  let merged_provs = [
    ["Nghe Tinh", ["Nghe An", "Ha Tinh"], ts(1976, 7, 2), ts(1991, 8, 12)],
    ["Binh Tri Thien", ["Quang Binh", "Quang Tri", "Thua Thien Hue"], ts(1976, 7, 2), ts(1989, 6, 30)],
    ["Ha Nam Ninh", ["Ha Nam", "Nam Dinh", "Ninh Binh"], ts(1976, 7, 2), ts(1991, 12, 26)],
    ["Ha Son Binh", ["Hoa Binh"], ts(1976, 7, 2), ts(1991, 8, 12)],
    ["Ha Tuyen", ["Ha Giang", "Tuyen Quang"], ts(1976, 7, 2), ts(1991, 8, 12)],
    ["Hoang Lien Son", ["Lao Cai", "Yen Bai"], ts(1976, 7, 2), ts(1991, 8, 12)],
    ["Nghia Binh", ["Quang Ngai", "Binh Dinh"], ts(1976, 7, 2), ts(1989, 6, 30)],
    ["Phu Khanh", ["Phu Yen", "Khanh Hoa"], ts(1976, 7, 2), ts(1989, 6, 30)],
    ["Thuan Hai", ["Ninh Thuan", "Binh Thuan"], ts(1976, 7, 2), ts(1991, 12, 26)],
    ["Gia Lai-Kon Tum", ["Gia Lai", "Kon Tum"], ts(1976, 7, 2), ts(1991, 8, 12)],
    ["Cuu Long", ["Vinh Long", "Tra Vinh"], ts(1976, 7, 2), ts(1991, 12, 26)],
    ["Hau Giang (Historical)", ["Can Tho", "Hau Giang", "Soc Trang"], ts(1976, 7, 2), ts(1991, 12, 26)],
    ["Bac Thai", ["Bac Kan", "Thai Nguyen"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Ha Bac", ["Bac Giang", "Bac Ninh"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Hai Hung", ["Hai Duong", "Hung Yen"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Song Be", ["Binh Duong", "Binh Phuoc"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Vinh Phu", ["Vinh Phuc", "Phu Tho"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Quang Nam-Da Nang", ["Quang Nam", "Da Nang"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Minh Hai", ["Bac Lieu", "Ca Mau"], ts(1976, 7, 2), ts(1997, 1, 1)],
    ["Nam Ha", ["Ha Nam", "Nam Dinh"], ts(1991, 12, 26), ts(1997, 1, 1)]
  ];
  for (let i = 0; i < merged_provs.length; i++) {
    let [mnm, parts, t0, t1] = merged_provs[i];
    let p_gs = parts.map((arg0_p) => vnm_raw[arg0_p]);
    if (mnm === "Ha Son Binh") p_gs.push(vnm_ha_tay);
    let mg_geom = await uGeoms(p_gs);
    if (mg_geom) {
      let clean_mnm = mnm === "Hau Giang (Historical)" ? "Hau Giang" : mnm;
      addEntity(specs, `MANDALA::VNM_HIST_${normKey(mnm).toUpperCase()}`, 1, [{
        t_start: t0, t_end: t1, geom: mg_geom, name: clean_mnm, endonym: vnEndo(clean_mnm), adm_level: 1, source: src.gso_vnm
      }], false, false, null, excl_vnm);
    }
  }
  if (vnm_ha_tay) {
    addEntity(specs, "MANDALA::VNM_ADM1_HATAY", 1, [{
      t_start: ts(1991, 8, 12), t_end: ts(2008, 8, 1), geom: vnm_ha_tay, name: "Ha Tay", endonym: "Tỉnh Hà Tây", adm_level: 1, source: src.gso_vnm
    }], false, false, null, excl_vnm);
  }
  addEntity(specs, "MANDALA::VNM_ADM1_HANOI", 1, [
    { t_start: ts(1976, 7, 2), t_end: ts(2008, 8, 1), geom: vnm_hanoi_old, name: "Ha Noi", endonym: "Thành phố Hà Nội", adm_level: 1, source: src.gso_vnm },
    { t_start: ts(2008, 8, 1), t_end: END_TS, geom: vnm_raw["Ha Noi"], name: "Ha Noi", endonym: "Thành phố Hà Nội", adm_level: 1, source: src.gso_vnm }
  ], false, false, null, excl_vnm);

  let vnm_start_dates = {
    "Quang Binh": ts(1989, 6, 30), "Quang Tri": ts(1989, 6, 30), "Thua Thien Hue": ts(1989, 6, 30),
    "Quang Ngai": ts(1989, 6, 30), "Binh Dinh": ts(1989, 6, 30),
    "Phu Yen": ts(1989, 6, 30), "Khanh Hoa": ts(1989, 6, 30),
    "Nghe An": ts(1991, 8, 12), "Ha Tinh": ts(1991, 8, 12),
    "Hoa Binh": ts(1991, 8, 12), "Ha Giang": ts(1991, 8, 12), "Tuyen Quang": ts(1991, 8, 12),
    "Lao Cai": ts(1991, 8, 12), "Yen Bai": ts(1991, 8, 12),
    "Gia Lai": ts(1991, 8, 12), "Kon Tum": ts(1991, 8, 12),
    "Ninh Binh": ts(1991, 12, 26), "Ninh Thuan": ts(1991, 12, 26), "Binh Thuan": ts(1991, 12, 26),
    "Vinh Long": ts(1991, 12, 26), "Tra Vinh": ts(1991, 12, 26), "Soc Trang": ts(1991, 12, 26),
    "Bac Kan": ts(1997, 1, 1), "Thai Nguyen": ts(1997, 1, 1),
    "Bac Giang": ts(1997, 1, 1), "Bac Ninh": ts(1997, 1, 1),
    "Binh Duong": ts(1997, 1, 1), "Binh Phuoc": ts(1997, 1, 1),
    "Ca Mau": ts(1997, 1, 1), "Bac Lieu": ts(1997, 1, 1),
    "Da Nang": ts(1997, 1, 1), "Quang Nam": ts(1997, 1, 1),
    "Ha Nam": ts(1997, 1, 1), "Nam Dinh": ts(1997, 1, 1),
    "Hai Duong": ts(1997, 1, 1), "Hung Yen": ts(1997, 1, 1),
    "Phu Tho": ts(1997, 1, 1), "Vinh Phuc": ts(1997, 1, 1),
    "Dien Bien": ts(2004, 1, 1), "Dak Nong": ts(2004, 1, 1), "Hau Giang": ts(2004, 1, 1)
  };
  let vnm_2004_parents = {
    "Lai Chau": ["Dien Bien", ts(1976, 7, 2), ts(2004, 1, 1)],
    "Dak Lak": ["Dak Nong", ts(1976, 7, 2), ts(2004, 1, 1)],
    "Can Tho": ["Hau Giang", ts(1991, 12, 26), ts(2004, 1, 1)]
  };
  let isl_provs = new Set(["Kien Giang", "Ba Ria-Vung Tau", "Khanh Hoa", "Quang Ninh", "Hai Phong"]);
  let v_keys = Object.keys(vnm_raw).sort();
  for (let i = 0; i < v_keys.length; i++) {
    let pnm = v_keys[i];
    if (pnm === "Ha Noi") continue;
    let pg = vnm_raw[pnm];
    let endo = vnEndo(pnm);
    let is_isl = isl_provs.has(pnm);
    if (vnm_2004_parents[pnm]) {
      let [ch, t_base, t_split] = vnm_2004_parents[pnm];
      let g_pre = await uGeoms([pg, vnm_raw[ch]]);
      addEntity(specs, `MANDALA::VNM_ADM1_${normKey(pnm).toUpperCase()}`, 1, [
        { t_start: t_base, t_end: t_split, geom: g_pre, name: pnm, endonym: endo, adm_level: 1, source: src.gso_vnm, is_island: is_isl },
        { t_start: t_split, t_end: END_TS, geom: pg, name: pnm, endonym: endo, adm_level: 1, source: src.gso_vnm, is_island: is_isl }
      ], is_isl, is_isl, null, excl_vnm);
      continue;
    }
    let t0 = vnm_start_dates[pnm] !== undefined ? vnm_start_dates[pnm] : ts(1976, 7, 2);
    addEntity(specs, `MANDALA::VNM_ADM1_${normKey(pnm).toUpperCase()}`, 1, [{
      t_start: t0, t_end: END_TS, geom: pg, name: pnm, endonym: endo, adm_level: 1, source: src.gso_vnm, is_island: is_isl
    }], is_isl, is_isl, null, excl_vnm);
  }

  //8. Vietnam 708 ADM2 Districts (1976-2026)
  let v2_by_a1 = hdx.vnm2_by_a1 || {};
  let v2_any = hdx.vnm2_any || {};
  let seen_v2 = new Set();
  let isl_v2_keys = ["phuquoc", "condao", "cathai", "bachlongvi", "lyson", "condon", "kiengiang", "kiengluong", "truongsa", "hoangsa"];
  for (let idx = 0; idx < vnm_adm2_parsed.length; idx++) {
    let [adm1, anm, ag] = vnm_adm2_parsed[idx];
    let nk2 = normKey(anm);
    let vi_nm = v2_by_a1[`${normKey(adm1)}\u0000${nk2}`] || v2_any[nk2];
    if (!vi_nm) throw new Error(`Missing Vietnam ADM2 endonym for (${adm1}, ${anm})`);
    vi_nm = vi_nm.trim().replace(/^TP\.\s*/, "Thành phố ").replace(/^TX\.\s*/, "Thị xã ");
    let disp_a = /^Quan\s+\d+$/.test(anm) ? anm.replace("Quan ", "District ") : anm;
    let uid = `MANDALA::VNM_ADM2_${normKey(adm1)}_${nk2}`;
    if (seen_v2.has(uid)) uid = `${uid}_${idx}`;
    seen_v2.add(uid);
    let is_isl = isl_v2_keys.some((arg0_k) => nk2.indexOf(arg0_k) !== -1);
    addEntity(specs, uid, 2, [{
      t_start: ts(1976, 7, 2), t_end: END_TS, geom: ag, name: disp_a, endonym: vi_nm, adm_level: 2, source: src.gso_vnm, is_island: is_isl
    }], is_isl, is_isl, null, excl_vnm);
  }
}


/**
 * Builds Khmer Empire, Post-Angkor Cambodia, Lan Xang, Three Lao Kingdoms, and Modern KHM+LAO ADM1.
 * @alias mandala.man_vnm_khm_lao.buildCambodiaLaosSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_ohm
 * @param {Array<Object>} arg3_specs
 * @returns {Promise<void>}
 */
async function buildCambodiaLaosSpecs (arg0_meta, arg1_mg, arg2_ohm, arg3_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let specs = arg3_specs;
  let src = meta.sources;

  let excl_kl = new Set([5510, 7197, 3747, 5785, 7385, 7394, 7565, 6535, 6663, 6664, 5481, 3583, 4546, 4648, 6771, 6772, 5667, 6278, 6391]);
  for (let sid = 6695; sid < 6746; sid++) excl_kl.add(sid);
  let excl_khm = new Set(Array.from(excl_kl).concat([7306, 7384, 7557, 7303, 7296, 7359, 7386, 5785, 6535, 6664, 7565]));
  let excl_lao = new Set(Array.from(excl_kl).concat([7545, 7301, 7562, 7590, 7628, 7510, 6544]));

  let simpMap = async (arg0_m) => {
    let out = {};
    let ents = Object.entries(arg0_m || {});
    for (let i = 0; i < ents.length; i++) out[ents[i][0]] = await simp(ents[i][1], 0.0005);
    return out;
  };
  let khm_raw = await simpMap((mg.gb_adm1 || {}).KHM);
  let lao_raw = await simpMap((mg.gb_adm1 || {}).LAO);
  let tha_raw = await simpMap((mg.gb_adm1 || {}).THA);
  let vnm_raw = await simpMap((mg.gb_adm1 || {}).VNM);
  let uM = async (arg0_m, arg1_ks) => await uGeoms(arg1_ks.map((arg0_k) => arg0_m[arg0_k]));

  let p_s1540 = await loadTracedPlate("sea_1540_svg");
  let p_s1750 = await loadTracedPlate("sea_1750_svg");

  //1. Khmer Empire Viceroyalties
  let tonle = await uM(khm_raw, ["Siem Reap", "Bantey Meanchey", "Oddar Meanchey", "Preah Vihear", "Kampong Thom", "Battambang", "Pailin", "Pursat"]);
  let low_mk = await uM(khm_raw, ["Phnom Penh", "Kandal", "Takeo", "Prey Veng", "Svay Rieng", "Kampong Cham", "Tbong Khmum", "Kampong Chhnang", "Kampong Speu", "Kampot", "Kep", "Koh Kong", "Preah Sihanouk", "Kratie", "Stung Treng", "Mondulkiri", "Ratanakiri Province"]);
  let khorat = await uM(tha_raw, ["Nakhon Ratchasima Province", "Buri Ram Province", "Surin Province", "Si Sa Ket Province", "Ubon Ratchathani Province", "Chaiyaphum Province", "Khon Kaen Province", "Roi Et Province", "Maha Sarakham Province"]);
  let angkor_excl = new Set([1758, 2197, 3747, 3773, 3853, 4027, 4632]);
  let ang_core = [
    ["ANGKOR", "Angkor and Tonle Sap Core", "ក្រុងយសោធរបុរៈ (អង្គរ)", tonle],
    ["SAMBOR", "Lower Mekong and Sambor", "សម្ភុបុរៈ (សំបូរ)", low_mk],
    ["PHIMAI", "Phimai Viceroyalty (Khorat)", "វិមាយបុរៈ (ភិមាយ)", khorat]
  ];
  for (let i = 0; i < ang_core.length; i++) {
    let [slug, nm, endo, zg] = ang_core[i];
    if (zg) {
      addEntity(specs, `MANDALA::KHM_ANGKOR_${slug}`, 1, [{
        t_start: ts(900, 1, 1), t_end: ts(1432, 1, 1), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.angkor_viceroyalties
      }], false, false, null, angkor_excl);
    }
  }

  let apogee_excl = new Set([1758, 2197, 1821, 3358, 3747, 3773, 4015, 2482, 3302]);
  let apogee_defs = [
    ["EAST_SEA", "Chanthaburi and Eastern Seaboard (Angkor)", "ចន្ទបុរី–តំបន់ឆ្នេរខាងកើត", await uM(tha_raw, ["Chanthaburi Province", "Trat Province", "Sa Kaeo Province", "Prachin Buri Province", "Chachoengsao Province", "Chon Buri Province", "Rayong Province"]), ts(1005, 1, 1), ts(1351, 3, 4)],
    ["MID_MK", "Middle Mekong and Champasak (Angkor)", "ចម្ប៉ាសាក់–ទន្លេមេគង្គកណ្តាល", await uM(lao_raw, ["Champasak", "Attapeu", "Xekong", "Salavan", "Savannakhet", "Khammouane"]), ts(980, 1, 1), ts(1354, 1, 1)],
    ["N_ISAN", "Northern Khorat Plateau (Angkor)", "វាលទំនាបគោរាជភាគខាងជើង", await uM(tha_raw, ["Kalasin", "Mukdahan Province", "Yasothon Province", "Amnat Charoen Province", "Nakhon Phanom Province", "Sakon Nakhon Province", "Udon Thani Province", "Nong Khai Province", "Bueng Kan Province", "Nong Bua Lam Phu Province", "Loei Province"]), ts(1005, 1, 1), ts(1354, 1, 1)],
    ["PREY_NOKOR", "Prey Nokor and Mekong Delta (Khmer)", "ព្រៃនគរ និងដីសណ្តទន្លេមេគង្គ", await uM(vnm_raw, ["Ho Chi Minh", "Dong Nai", "Binh Duong", "Binh Phuoc", "Tay Ninh", "Ba Ria-Vung Tau", "Long An", "Tien Giang", "Ben Tre", "Tra Vinh", "Vinh Long", "Dong Thap", "An Giang", "Kien Giang", "Can Tho", "Hau Giang", "Soc Trang", "Bac Lieu", "Ca Mau"]), ts(900, 1, 1), ts(1757, 1, 1)]
  ];
  for (let i = 0; i < apogee_defs.length; i++) {
    let [slug, nm, endo, zg, t0_a, t1_a] = apogee_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::KHM_APOGEE_${slug}`, 1, [{
        t_start: t0_a, t_end: t1_a, geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.angkor_viceroyalties
      }], false, false, null, apogee_excl);
    }
  }

  //2. Post-Angkor Cambodia (1432-1863)
  let khm_lovek = await uM(khm_raw, ["Phnom Penh", "Kandal", "Kampong Chhnang", "Kampong Speu", "Takeo", "Kampot", "Kep", "Koh Kong", "Preah Sihanouk"]);
  let khm_angkor = await uM(khm_raw, ["Siem Reap", "Battambang", "Bantey Meanchey", "Oddar Meanchey", "Pailin", "Pursat"]);
  let khm_baphnom = await uM(khm_raw, ["Prey Veng", "Svay Rieng", "Kampong Cham", "Tbong Khmum"]);
  let khm_sambor = await uM(khm_raw, ["Kampong Thom", "Preah Vihear", "Kratie", "Stung Treng", "Mondulkiri", "Ratanakiri Province"]);
  let khm_1540 = p_s1540.Cambodia;
  let khm_1750 = p_s1750.Cambodia;
  let postang_defs = [
    ["LOVEK", "Longvek and Oudong Royal Domain", "រាជធានីលង្វែក–ឧដុង្គ", khm_lovek, ts(1863, 8, 11)],
    ["BATTAMBANG", "Angkor and Battambang Province", "ខេត្តបាត់ដំបង–សៀមរាប", khm_angkor, ts(1795, 1, 1)],
    ["BAPHNOM", "Ba Phnom and Eastern Mekong", "ខេត្តបាភ្នំ–មេគង្គខាងកើត", khm_baphnom, ts(1863, 8, 11)],
    ["SAMBOR", "Sambor and Kompong Svay", "ស្រុកកំពង់ស្វាយ–សម្ភុបុរៈ", khm_sambor, ts(1863, 8, 11)]
  ];
  for (let i = 0; i < postang_defs.length; i++) {
    let [slug, nm, endo, zg, t1_k] = postang_defs[i];
    if (!zg) continue;
    let g_50 = await uGeoms([khm_1540 ? await safeInter(khm_1540, zg) : null, zg]);
    let g_75 = await uGeoms([khm_1750 ? await safeInter(khm_1750, zg) : null, zg]);
    let ivs = [];
    let t_split = ts(1650, 1, 1);
    if (t1_k > t_split) {
      ivs.push({ t_start: ts(1432, 1, 1), t_end: t_split, geom: g_50, name: nm, endonym: endo, adm_level: 1, source: src.sea_1540 });
      ivs.push({ t_start: t_split, t_end: Math.min(t1_k, ts(1835, 1, 1)), geom: g_75, name: nm, endonym: endo, adm_level: 1, source: src.sea_1750 });
      if (t1_k > ts(1841, 10, 1)) {
        ivs.push({ t_start: ts(1841, 10, 1), t_end: t1_k, geom: g_75, name: nm, endonym: endo, adm_level: 1, source: src.post_angkor_khm });
      }
    } else {
      ivs.push({ t_start: ts(1432, 1, 1), t_end: ts(1650, 1, 1), geom: g_50, name: nm, endonym: endo, adm_level: 1, source: src.sea_1540 });
      ivs.push({ t_start: ts(1650, 1, 1), t_end: t1_k, geom: g_75, name: nm, endonym: endo, adm_level: 1, source: src.sea_1750 });
    }
    addEntity(specs, `MANDALA::KHM_POSTANG_${slug}`, 1, ivs, false, false, null, new Set([3747, 5510, 4015, 5543, 5785]));
  }

  //3. Pre-Lan Xang, Lan Xang & Three Lao Kingdoms
  let lp_g = await uM(lao_raw, ["Luang Prabang", "Phongsaly", "Luang Namtha", "Bokeo", "Oudomxay", "Xaignabouli", "Houaphan"]);
  let vt_g = await uM(lao_raw, ["Vientiane", "Vientiane Capital", "Xaisomboun", "Bolikhamsai", "Khammouane"]);
  let xp_g = lao_raw.Xiangkhouang;
  let cp_g = await uM(lao_raw, ["Savannakhet", "Salavan", "Champasak", "Xekong", "Attapeu"]);
  let p_ayu = await loadTracedPlate("ayutthaya_1468_huamueang");
  let ayu_union = await uGeoms(Object.values(p_ayu));
  let lx_1540 = p_s1540["Lan Xang"];
  let isan_all = await uM(tha_raw, [
    "Loei Province", "Nong Khai Province", "Bueng Kan Province", "Udon Thani Province", "Nong Bua Lam Phu Province",
    "Sakon Nakhon Province", "Nakhon Phanom Province", "Mukdahan Province", "Kalasin", "Maha Sarakham Province",
    "Roi Et Province", "Yasothon Province", "Amnat Charoen Province", "Ubon Ratchathani Province", "Si Sa Ket Province",
    "Khon Kaen Province", "Chaiyaphum Province", "Surin Province", "Buri Ram Province"
  ]);
  let isan_lx = await safeDiff(lx_1540 ? await safeInter(lx_1540, isan_all) : isan_all, ayu_union);
  if (!isan_lx || (await GeosFramework.area(isan_lx)) < 0.5) isan_lx = await safeDiff(isan_all, ayu_union);

  let pre_lao = [
    ["PRE_LP", "Xieng Dong Xieng Thong (Mueang Sua)", "ເມືອງຊວາ (ຊຽງດົງຊຽງທອງ)", lp_g],
    ["PRE_VT", "Sikhottabong and Vientiane Basin", "ສີໂຄດຕະບອງ–ວຽງຈັນ", vt_g],
    ["PRE_XP", "Muang Phuan (Xiangkhouang)", "ເມືອງພວນ (ຊຽງຂວາງ)", xp_g]
  ];
  for (let i = 0; i < pre_lao.length; i++) {
    let [slug, nm, endo, zg] = pre_lao[i];
    if (zg) {
      addEntity(specs, `MANDALA::LAO_PRE_${slug}`, 1, [{
        t_start: ts(1000, 1, 1), t_end: ts(1354, 1, 1), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.sea_1540
      }], false, false, null, new Set([2482, 3302, 2068]));
    }
  }

  let lx_defs = [
    ["LP", "Xieng Dong Xieng Thong (Luang Prabang)", "ຊຽງດົງຊຽງທອງ (ຫຼວງພະບາງ)", lp_g],
    ["VT", "Vientiane Royal Core", "ວຽງຈັນ", vt_g],
    ["MP", "Muang Phuan (Xiangkhouang)", "ເມືອງພວນ (ຊຽງຂວາງ)", xp_g],
    ["CP", "Champasak (Southern Lan Xang)", "ຈຳປາສັກ", cp_g]
  ];
  for (let i = 0; i < lx_defs.length; i++) {
    let [slug, nm, endo, zg] = lx_defs[i];
    if (zg) {
      addEntity(specs, `MANDALA::LAO_LANXANG_${slug}`, 1, [{
        t_start: ts(1354, 1, 1), t_end: ts(1707, 1, 1), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.sea_1540
      }], false, false, null, new Set([2004, 3747, 3853, 4027, 4632, 4015]));
    }
  }
  if (isan_lx) {
    addEntity(specs, "MANDALA::LAO_LANXANG_ISAN", 1, [{
      t_start: ts(1354, 1, 1), t_end: ts(1707, 1, 1), geom: isan_lx,
      name: "Right Bank Mekong Marches (Lan Xang Isan)", endonym: "ຝັ່ງຂວາແມ່ນ້ຳຂອງ (ລ້ານຊ້າງ)",
      adm_level: 1, source: src.sea_1540
    }], false, false, null, new Set([2004, 3747, 3853, 4027, 4632]));
  }

  let lao_1707_divs = [
    ["LP_UP", "Upper Mekong (Phongsaly and Luang Namtha)", "ເໜືອຫຼວງພະບາງ (ຜົ້ງສາລີ–ຫຼວງນ້ຳທາ)", await uM(lao_raw, ["Phongsaly", "Luang Namtha", "Bokeo", "Oudomxay"])],
    ["LP_CORE", "Luang Prabang Royal Domain", "ອານາຈັກຫຼວງພະບາງ (ໃຈກາງ)", await uM(lao_raw, ["Luang Prabang", "Houaphan"])],
    ["LP_XAI", "Xaignabouli (Chaiyaburi)", "ໄຊຍະບູລີ (ລ້ານຊ້າງ)", lao_raw.Xaignabouli],
    ["MP_1750", "Muang Phuan (Xiangkhouang Principality)", "ເມືອງພວນ (ຊຽງຂວາງ)", xp_g],
    ["VT_CORE", "Vientiane Royal Core", "ອານາຈັກວຽງຈັນ (ໃຈກາງ)", await uM(lao_raw, ["Vientiane", "Vientiane Capital", "Xaisomboun"])],
    ["VT_SIKHOT", "Sikhottabong (Bolikhamsai and Khammouane)", "ສີໂຄດຕະບອງ (ບໍລິຄຳໄຊ–ຄຳມ່ວນ)", await uM(lao_raw, ["Bolikhamsai", "Khammouane"])],
    ["CP_SAVAN", "Savannakhet and Salavan (Champasak)", "ສະຫວັນນະເຂດ–ສາລະວັນ", await uM(lao_raw, ["Savannakhet", "Salavan"])],
    ["CP_CORE", "Champasak, Attapeu and Xekong", "ອານາຈັກຈຳປາສັກ (ອັດຕະປື–ເຊກອງ)", await uM(lao_raw, ["Champasak", "Attapeu", "Xekong"])]
  ];
  for (let i = 0; i < lao_1707_divs.length; i++) {
    let [slug, nm, endo, zg] = lao_1707_divs[i];
    if (zg) {
      addEntity(specs, `MANDALA::LAO_1750_${slug}`, 1, [{
        t_start: ts(1707, 1, 1), t_end: ts(1893, 10, 3), geom: zg, name: nm, endonym: endo, adm_level: 1, source: src.sea_1750
      }], false, false, null, new Set([4632, 4015, 5543, 5785, 6758]));
    }
  }

  //4. Cambodia Colonial & Modern ADM1 (1863-2026)
  let khm_endo = meta.khm_adm1_endonyms || {};
  let nw_provs = new Set(["Battambang", "Siem Reap"]);
  let khm_splits = {
    "Koh Kong": [ts(1958, 1, 13), "Kampot"],
    "Ratanakiri Province": [ts(1959, 2, 17), "Stung Treng"],
    "Preah Sihanouk": [ts(1960, 1, 1), "Kampot"],
    Mondulkiri: [ts(1961, 12, 30), "Kratie"],
    "Preah Vihear": [ts(1962, 7, 30), "Kampong Thom"],
    "Bantey Meanchey": [ts(1988, 1, 1), "Battambang"],
    Kep: [ts(1995, 1, 1), "Kampot"],
    Pailin: [ts(1998, 1, 1), "Battambang"],
    "Oddar Meanchey": [ts(1999, 1, 1), "Siem Reap"],
    "Tbong Khmum": [ts(2013, 12, 31), "Kampong Cham"]
  };
  let khm_children = {};
  let kh_spl_entries = Object.entries(khm_splits);
  for (let i = 0; i < kh_spl_entries.length; i++) {
    let [ch_k, [dt_k, par_k]] = kh_spl_entries[i];
    if (!khm_children[par_k]) khm_children[par_k] = [];
    khm_children[par_k].push([dt_k, ch_k]);
  }
  let isl_khm = new Set(["Kep", "Preah Sihanouk", "Koh Kong", "Kampot"]);
  let khm_keys = Object.keys(khm_raw).sort();
  for (let i = 0; i < khm_keys.length; i++) {
    let knm = khm_keys[i];
    let kg = khm_raw[knm];
    let info = khm_endo[knm];
    let is_isl = isl_khm.has(knm);
    let t0 = khm_splits[knm] ? khm_splits[knm][0] : (nw_provs.has(knm) ? ts(1907, 3, 23) : ts(1863, 8, 11));
    if (khm_children[knm]) {
      let evs = khm_children[knm].slice().sort((a, b) => a[0] - b[0]);
      let pt_set = new Set([t0, END_TS]);
      for (let x = 0; x < evs.length; x++) if (evs[x][0] > t0) pt_set.add(evs[x][0]);
      let pts = Array.from(pt_set).sort((a, b) => a - b);
      let ivs_k = [];
      for (let x = 0; x < pts.length - 1; x++) {
        let [sa, sb] = [pts[x], pts[x + 1]];
        let active_ch = evs.filter(([dt_c, ch_c]) => sa < dt_c && khm_raw[ch_c]).map(([, ch_c]) => khm_raw[ch_c]);
        let cur_g = await uGeoms([kg].concat(active_ch));
        ivs_k.push({ t_start: sa, t_end: sb, geom: cur_g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.nis_khm, is_island: is_isl });
      }
      addEntity(specs, `MANDALA::KHM_ADM1_${normKey(knm).toUpperCase()}`, 1, ivs_k, is_isl, false, null, excl_khm);
      continue;
    }
    addEntity(specs, `MANDALA::KHM_ADM1_${normKey(knm).toUpperCase()}`, 1, [{
      t_start: t0, t_end: END_TS, geom: kg, name: info.name, endonym: info.endonym, adm_level: 1, source: src.nis_khm, is_island: is_isl
    }], is_isl, false, null, excl_khm);
  }

  //5. Laos Colonial & Modern ADM1 (1893-2026)
  let lao_endo = meta.lao_adm1_endonyms || {};
  let lao_splits = {
    Oudomxay: [ts(1961, 1, 1), "Luang Prabang"],
    Bokeo: [ts(1983, 1, 1), "Luang Namtha"],
    Bolikhamsai: [ts(1983, 1, 1), "Vientiane"],
    Xekong: [ts(1984, 1, 1), "Salavan"],
    "Vientiane Capital": [ts(1989, 1, 1), "Vientiane"],
    Xaisomboun: [ts(2013, 12, 13), "Vientiane"]
  };
  let lao_children = {};
  let l_spl_entries = Object.entries(lao_splits);
  for (let i = 0; i < l_spl_entries.length; i++) {
    let [ch_l, [dt_l, par_l]] = l_spl_entries[i];
    if (!lao_children[par_l]) lao_children[par_l] = [];
    lao_children[par_l].push([dt_l, ch_l]);
  }
  let lao_keys = Object.keys(lao_raw).sort();
  for (let i = 0; i < lao_keys.length; i++) {
    let lnm = lao_keys[i];
    let lg = lao_raw[lnm];
    let info = lao_endo[lnm];
    let t0 = lao_splits[lnm] ? lao_splits[lnm][0] : (lnm === "Xaignabouli" ? ts(1904, 2, 13) : ts(1893, 10, 3));
    if (lao_children[lnm]) {
      let evs = lao_children[lnm].slice().sort((a, b) => a[0] - b[0]);
      let pt_set = new Set([t0, END_TS]);
      for (let x = 0; x < evs.length; x++) if (evs[x][0] > t0) pt_set.add(evs[x][0]);
      let pts = Array.from(pt_set).sort((a, b) => a - b);
      let ivs_l = [];
      for (let x = 0; x < pts.length - 1; x++) {
        let [sa, sb] = [pts[x], pts[x + 1]];
        let active_ch = evs.filter(([dt_c, ch_c]) => sa < dt_c && lao_raw[ch_c]).map(([, ch_c]) => lao_raw[ch_c]);
        let cur_g = await uGeoms([lg].concat(active_ch));
        ivs_l.push({ t_start: sa, t_end: sb, geom: cur_g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.lsb_lao });
      }
      addEntity(specs, `MANDALA::LAO_ADM1_${normKey(lnm).toUpperCase()}`, 1, ivs_l, false, false, null, excl_lao);
      continue;
    }
    addEntity(specs, `MANDALA::LAO_ADM1_${normKey(lnm).toUpperCase()}`, 1, [{
      t_start: t0, t_end: END_TS, geom: lg, name: info.name, endonym: info.endonym, adm_level: 1, source: src.lsb_lao
    }], false, false, null, excl_lao);
  }
}

module.exports = {
  buildCambodiaLaosSpecs,
  buildVietnamSpecs
};

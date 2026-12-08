//Import modules
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  geomDiff,
  geomIntersect,
  GIS_CACHE,
  HIST_LAYERS,
  loadGeojson,
  OHM_PATH,
  parseOhmTs,
  PLATES_DIR,
  repairAntimeridian,
  resolveAndEmit,
  splitAndSubtract,
  union1897
} = require("./helpers.js");

//Initialise functions
{
  let uParts = async function (arg0_parts) {
    let valid = (arg0_parts || []).filter(Boolean);
    //Return statement
    return valid.length > 0 ? await lib.uGeoms(valid) : null;
  };

  /**
   * Extracts Kievan Rus', Volga Bulgaria, Rus' appanages, Golden Horde uluses, Novgorod pyatiny, and Tsardom razryady (980-1708).
   * @alias polaris.kievan_petrine.extractKievanAndMediaeval
   *
   * @param {Array<Object>} arg0_records
   * @param {Array<Object>} arg1_excl
   * @param {Object} arg2_df
   * @param {Object} arg3_meta
   * @param {Object} arg4_tables
   * @param {Object} arg5_masks
   *
   * @returns {Promise<void>}
   */
  let extractKievanAndMediaeval = async function (arg0_records, arg1_excl, arg2_df, arg3_meta, arg4_tables, arg5_masks) {
    //Convert from parameters
    let df = arg2_df;
    let excl = arg1_excl;
    let masks = arg5_masks;
    let meta = arg3_meta;
    let records = arg0_records;
    let tables = arg4_tables;

    //Declare local instance variables
    let e97_feats = loadGeojson(path.join(HIST_LAYERS, "empire_boundaries_1897_census.geojson"));
    let kr_geoms = [];
    let kr_meta = meta.kievan_rus_meta;
    let src_chr = meta.sources.rus_chronicles_hgis;
    let src_gh = meta.sources.golden_horde_uluses;
    let src_kr = meta.sources.kievan_rus_1015;
    let src_pya = meta.sources.novgorod_pyatiny;
    let src_tsar = meta.sources.tsardom_razryady;
    let src_vb = meta.sources.volga_bulgaria_1000;

    //1. Volga Bulgaria (980-1236)
    let vb_feats = loadGeojson(path.join(PLATES_DIR, "traced_volga_bulgaria_1000.geojson"));
    let g_vb = (vb_feats.length > 0) ? await lib.repairGeom(vb_feats[0].geometry) : null;
    if (g_vb) {
      await resolveAndEmit(
        records, excl, "POL_VB_1000",
        [{ t_start: lib.ts(980, 1, 1), t_end: lib.ts(1236, 9, 1), geom: g_vb, name: "Volga Bulgaria", endonym: "Идел Болгары", adm_level: 1, source: src_vb }],
        df, meta, tables, { exclude_state_ids: [2133, 2024, 2432, 3452] }
      );
    }

    //2. Kievan Rus' 11th-13th century Principalities
    let kr_end_map = {
      "Novgorod Republic": lib.ts(1478, 1, 15),
      "Principality of Polotsk": lib.ts(1307, 1, 1),
      "Principality of Smolensk": lib.ts(1404, 6, 26),
      "Principality of Tmutarakan": lib.ts(1133, 1, 1),
      "Principality of Halych and Volhynia": lib.ts(1340, 1, 1),
      "Principality of Kiev": lib.ts(1362, 1, 1),
      "Principality of Pereyaslavl": lib.ts(1362, 1, 1),
      "Principality of Chernigov": lib.ts(1362, 1, 1)
    };
    let kr_excl_all = [2290, 2459, 2460, 2432, 2133, 2469, 3902, 2149, 2966, 3277];
    let kr_prior = [];
    let kr_feats = loadGeojson(path.join(PLATES_DIR, "traced_kievan_rus_1015.geojson"));
    for (let i = 0; i < kr_feats.length; i++) {
      let ft = kr_feats[i];
      let raw_nm = String((ft.properties || {}).name || "").trim();
      let m = kr_meta[raw_nm];
      if (!m) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      kr_geoms.push(g);
      let t_end = (kr_end_map[raw_nm] !== undefined) ? kr_end_map[raw_nm] : lib.ts(1240, 12, 6);
      kr_prior.push([lib.ts(980, 1, 1), t_end, g]);
      let slug = m.name.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
      let uid = `POL_KR_${String(i + 1).padStart(2, "0")}_${slug}`;
      let excl_kr = m.name.includes("Polotsk") ? kr_excl_all.filter(function (x) { return x !== 2460; }) : kr_excl_all;
      await resolveAndEmit(
        records, excl, uid,
        [{ t_start: lib.ts(980, 1, 1), t_end: t_end, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_kr }],
        df, meta, tables, { exclude_state_ids: excl_kr, allow_remote_polity: m.name.includes("Novgorod") }
      );
    }
    let kr_union = await uParts(kr_geoms);

    //3. Pre-1240 peripheral Rus' principalities & Pontic-Caspian Steppe
    let pre1240_defs = [
      ["POL_RUS_PRE_RYAZAN", "Principality of Murom-Ryazan", "Рязанское княжество", ["ryazanskaya", "tulskaya"], lib.ts(1097, 1, 1), lib.ts(1240, 12, 6)],
      ["POL_RUS_PRE_VYATKA", "Vyatka Land", "Вятская земля", ["vyatskaya"], lib.ts(1181, 1, 1), lib.ts(1547, 1, 16)],
      ["POL_RUS_PRE_TUROV", "Principality of Turov and Pinsk", "Турава-Пінскае княства", ["minskaya", "grodnenskaya"], lib.ts(1050, 1, 1), lib.ts(1320, 1, 1)],
      ["POL_RUS_PRE_ALANIA", "Kingdom of Alania", "Алания", ["terskaya"], lib.ts(980, 1, 1), lib.ts(1239, 1, 1)]
    ];
    let vb_prior = g_vb ? [[lib.ts(980, 1, 1), lib.ts(1236, 9, 1), g_vb]] : [];
    let pre_excl_parts = [kr_union, g_vb].filter(Boolean);
    let vyatka_geom = null;

    for (let i = 0; i < pre1240_defs.length; i++) {
      let [uid, nm, endo, subs, t0, t1] = pre1240_defs[i];
      let g = await union1897(e97_feats, subs);
      if (!g) continue;
      let segs = null;
      if (uid === "POL_RUS_PRE_VYATKA") {
        vyatka_geom = g;
        segs = await splitAndSubtract(g, t0, t1, vb_prior.concat(kr_prior));
      } else {
        segs = await splitAndSubtract(g, t0, t1, kr_prior.concat(vb_prior));
        if (uid === "POL_RUS_PRE_RYAZAN" || uid === "POL_RUS_PRE_ALANIA") pre_excl_parts.push(g);
      }
      let ivs_pre = segs.map(function (s) {
        return { t_start: s[0], t_end: s[1], geom: s[2], name: nm, endonym: endo, adm_level: 1, source: src_chr };
      });
      if (ivs_pre.length > 0) {
        await resolveAndEmit(records, excl, uid, ivs_pre, df, meta, tables, { exclude_state_ids: [2432, 3452, 3455] });
      }
    }

    let steppe_excl_geom = await uParts(pre_excl_parts);
    let steppe_defs = [
      [
        "POL_STEPPE_DNIEPER", ["khersonskaya", "ekaterinoslavskaya", "tavricheskaya", "poltavskaya", "kharkovskaya"],
        lib.ts(980, 1, 1), lib.ts(1068, 1, 1), "Western Pecheneg Hordes", "Бәҗәнәк урдалары",
        lib.ts(1068, 1, 1), lib.ts(1240, 12, 6), "Dnieper-Donets Cumania", "Половецкая степь (Лукоморье)"
      ],
      [
        "POL_STEPPE_DON_AZOV", ["donskogo", "kubanskaya", "stavropolskaya", "chernomorskaya", "dagestanskaya"],
        lib.ts(980, 1, 1), lib.ts(1068, 1, 1), "Azov-Don Pecheneg Hordes", "Азак бәҗәнәкләре",
        lib.ts(1068, 1, 1), lib.ts(1240, 12, 6), "Don Cumania (Sharukanid Confederation)", "Донская Половецкая земля"
      ],
      [
        "POL_STEPPE_LOWER_VOLGA", ["saratovskaya", "astrakhanskaya", "voronezhskaya", "tambovskaya", "penzenskaya"],
        lib.ts(980, 1, 1), lib.ts(1068, 1, 1), "Lower Volga Oghuz-Pecheneg Steppe", "Түбән Идел даласы",
        lib.ts(1068, 1, 1), lib.ts(1240, 12, 6), "Lower Volga Kipchak Wing (Saqsin)", "Саксин кипчаклары"
      ],
      [
        "POL_STEPPE_YAIK", ["samarskaya", "orenburgskaya", "ufimskaya"],
        lib.ts(980, 1, 1), lib.ts(1055, 1, 1), "Western Kimek-Bashkir Steppe", "Кимак-башкорт даласы",
        lib.ts(1055, 1, 1), lib.ts(1240, 12, 6), "Yaik-Bashkir Kipchak Wing", "Җаек кипчаклары"
      ]
    ];
    for (let i = 0; i < steppe_defs.length; i++) {
      let [uid, subs, a0, a1, nm_a, endo_a, b0, b1, nm_b, endo_b] = steppe_defs[i];
      let gs = await union1897(e97_feats, subs);
      if (gs && steppe_excl_geom) gs = await geomDiff(gs, steppe_excl_geom);
      if (gs) {
        await resolveAndEmit(
          records, excl, uid,
          [
            { t_start: a0, t_end: a1, geom: gs, name: nm_a, endonym: endo_a, adm_level: 1, source: src_gh },
            { t_start: b0, t_end: b1, geom: gs, name: nm_b, endonym: endo_b, adm_level: 1, source: src_gh }
          ],
          df, meta, tables, { exclude_state_ids: [2137, 2353, 2290] }
        );
      }
    }

    //4. Golden Horde Uluses, Rus' Appanages & GDL Lands
    let ohm_feats = loadGeojson(OHM_PATH);
    let ohmUnion = async function (arg0_ids) {
      let id_set = new Set(arg0_ids);
      let parts = [];
      for (let i = 0; i < ohm_feats.length; i++) {
        if (id_set.has(String((ohm_feats[i].properties || {}).ohm_id || ""))) {
          let rg = await lib.repairGeom(ohm_feats[i].geometry);
          if (rg) parts.push(rg);
        }
      }
      //Return statement
      return uParts(parts);
    };
    let vod_geom = await ohmUnion(["2693545"]);
    let qasim_geom = await ohmUnion(["2849497"]);
    let astr_geom = await ohmUnion(["2849496"]);
    let sam_geom = await ohmUnion(["2743089"]);
    let sich_geom = await ohmUnion(["2692681"]);
    let ing_geom = await ohmUnion(["2692525", "2851889"]);

    //5 Novgorod Pyatiny (1478-1708)
    let uez_feats = loadGeojson(path.join(HIST_LAYERS, "imperiia_districts_uezdy.geojson"));
    let uezSubUnion = async function (arg0_kw_list) {
      let parts = [];
      let adm_kws = ["novgorod", "pskov", "olonets", "sanktpeterburg", "tver"];
      for (let i = 0; i < uez_feats.length; i++) {
        let p = uez_feats[i].properties || {};
        let a2 = String(p.Admin_2nd || "").toLowerCase();
        let nt = String(p.Name_trs || "").toLowerCase();
        if (adm_kws.some(function (a) { return a2.includes(a); }) && arg0_kw_list.some(function (k) { return nt.includes(k); })) {
          let ug = await repairAntimeridian(uez_feats[i].geometry);
          if (ug) parts.push(ug);
        }
      }
      let res = await uParts(parts);
      if (res && vod_geom) res = await geomDiff(res, vod_geom);
      //Return statement
      return res;
    };

    let pyatiny_defs = [
      ["POL_PYA_SHELONSKAYA", "Shelonskaya Pyatina", "Шелонская пятина", ["gdov", "luga", "porkhov", "staraia rus"]],
      ["POL_PYA_DEREVSKAYA", "Derevskaya Pyatina", "Деревская пятина", ["novgorod", "kresttsy", "valdaj", "kholm"]],
      ["POL_PYA_OBONEZHSKAYA", "Obonezhskaya Pyatina", "Обонежская пятина", ["tikhvin", "ladejnoe", "olonets", "petrozavodsk", "povenets", "vytegra", "pudozh", "kargapol"]],
      ["POL_PYA_BEZHETSKAYA", "Bezhetskaya Pyatina", "Бежецкая пятина", ["borovichi", "ustiuzhna", "cherepovets", "belozersk", "kirilov", "bezhetsk", "ves'egonsk"]]
    ];
    let pyatiny_geoms = vod_geom ? [vod_geom] : [];
    for (let i = 0; i < pyatiny_defs.length; i++) {
      let [uid, nm, endo, kws] = pyatiny_defs[i];
      let gp = await uezSubUnion(kws);
      if (gp) {
        pyatiny_geoms.push(gp);
        await resolveAndEmit(
          records, excl, uid,
          [{ t_start: lib.ts(1478, 1, 15), t_end: lib.ts(1708, 12, 29), geom: gp, name: nm, endonym: endo, adm_level: 1, source: src_pya }],
          df, meta, tables, { exclude_state_ids: [2149, 2966, 3902, 3277, 4578] }
        );
      }
    }
    let pyatiny_union = await uParts(pyatiny_geoms);

    let med_masks_pre1547 = kr_prior.concat(vb_prior);
    if (qasim_geom) med_masks_pre1547.push([lib.ts(1452, 1, 1), lib.ts(1681, 1, 1), qasim_geom]);
    if (astr_geom) med_masks_pre1547.push([lib.ts(1466, 1, 1), lib.ts(1557, 1, 1), astr_geom]);
    if (pyatiny_union) med_masks_pre1547.push([lib.ts(1478, 1, 15), lib.ts(1708, 12, 29), pyatiny_union]);

    let med_excl = [3455, 3825, 3820, 4824, 3910, 4814, 3277, 3902, 2149, 2966, 3797, 2404, 3867];
    let med_defs = [
      ["POL_MED_MOSCOW", "Grand Duchy of Vladimir and Moscow", "Великое княжество Московское", ["moskovskaya", "vladimirskaya", "kaluzhskaya", "kostromskaya"], lib.ts(1240, 12, 6), lib.ts(1547, 1, 16), src_chr],
      ["POL_MED_NIZHNY", "Principality of Nizhny Novgorod-Suzdal", "Нижегородско-Суздальское княжество", ["nizhegorodskaya"], lib.ts(1341, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_MED_PERM", "Principality of Great Perm", "Пермь Великая", ["permskaya"], lib.ts(1240, 12, 6), lib.ts(1547, 1, 16), src_chr],
      ["POL_MED_PSKOV", "Pskov Republic", "Псковская вечевая республика", ["pskovskaya"], lib.ts(1348, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_GH_BULGAR", "Bulgar Ulus (Kazan Khanate)", "Болгар олысы (Казан ханлыгы)", ["kazanskaya", "simbirskaya"], lib.ts(1236, 9, 1), lib.ts(1552, 10, 2), src_gh],
      ["POL_GH_SARAI", "Sarai Ulus (Lower Volga)", "Сарай олысы (Түбән Идел)", ["saratovskaya", "penzenskaya", "astrakhanskaya"], lib.ts(1240, 12, 6), lib.ts(1556, 7, 2), src_gh],
      ["POL_GH_DON_STEPPE", "Golden Horde Don-Tsna Steppe", "Түбән Дон-Цна олысы", ["voronezhskaya", "tambovskaya"], lib.ts(1240, 12, 6), lib.ts(1547, 1, 16), src_gh],
      ["POL_GH_WILD_FIELDS", "Desht-i Kipchak Wild Fields", "Дешт-и Кипчак (Кыргый дала)", ["kharkovskaya", "poltavskaya", "kurskaya"], lib.ts(1240, 12, 6), lib.ts(1362, 1, 1), src_gh],
      ["POL_GH_BASHKIR", "Bashkir Ulus (Yaik Steppe)", "Башкорт олысы", ["ufimskaya", "orenburgskaya", "samarskaya"], lib.ts(1240, 12, 6), lib.ts(1557, 1, 1), src_gh],
      ["POL_GH_DON_CAUC", "Golden Horde Don and Azov Ulus", "Азак-Дон олысы", ["donskogo", "kubanskaya", "stavropolskaya", "terskaya", "chernomorskaya", "dagestanskaya"], lib.ts(1240, 12, 6), lib.ts(1547, 1, 16), src_gh],
      ["POL_GDL_POLOTSK", "Polotsk and Vitebsk Lands (GDL)", "Полацкая і Віцебская землі", ["vitebskaya"], lib.ts(1307, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_GDL_MINSK", "Minsk and Mstislavl Lands (GDL)", "Менская і Мсціслаўская землі", ["minskaya", "mogilevskaya"], lib.ts(1320, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_GDL_GRODNO", "Black Ruthenia and Grodno (GDL)", "Чорная Русь (Гарадзеншчына)", ["grodnenskaya"], lib.ts(1320, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_GDL_VOLHYNIA", "Principality of Volhynia", "Волинське князівство", ["volynskaya"], lib.ts(1340, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_GDL_PODOLIA", "Podolian Land", "Подільська земля", ["podolskaya"], lib.ts(1362, 1, 1), lib.ts(1547, 1, 16), src_chr],
      ["POL_GDL_KYIV_CHERN", "Kyiv and Chernihiv Lands (GDL)", "Київська і Чернігівська землі", ["kiyevskaya", "chernigovskaya", "poltavskaya", "kharkovskaya", "kurskaya", "orlovskaya"], lib.ts(1362, 1, 1), lib.ts(1547, 1, 16), src_chr]
    ];
    for (let i = 0; i < med_defs.length; i++) {
      let [uid, nm, endo, subs, t0, t1, src_u] = med_defs[i];
      let g = await union1897(e97_feats, subs);
      if (!g) continue;
      let extra_m = (vyatka_geom && nm.includes("Perm")) ? [[lib.ts(1181, 1, 1), lib.ts(1547, 1, 16), vyatka_geom]] : [];
      let segs = await splitAndSubtract(g, t0, t1, med_masks_pre1547.concat(extra_m));
      let ivs_m = segs.map(function (s) {
        return { t_start: s[0], t_end: s[1], geom: s[2], name: nm, endonym: endo, adm_level: 1, source: src_u };
      });
      if (ivs_m.length > 0) {
        await resolveAndEmit(
          records, excl, uid, ivs_m, df, meta, tables,
          { exclude_state_ids: med_excl, allow_remote_polity: nm.includes("Perm") }
        );
      }
    }

    let med_multi_defs = [
      ["POL_MED_ROSTOV", ["yaroslavskaya"], [
        [lib.ts(1240, 12, 6), lib.ts(1474, 1, 1), "Principality of Rostov and Yaroslavl", "Ростовское и Ярославское княжества", src_chr],
        [lib.ts(1474, 1, 1), lib.ts(1547, 1, 16), "Yaroslavl and Rostov Uyezds", "Ярославский и Ростовский уезды", src_chr]
      ], false],
      ["POL_MED_TVER", ["tverskaya"], [
        [lib.ts(1247, 1, 1), lib.ts(1485, 9, 12), "Grand Duchy of Tver", "Великое княжество Тверское", src_chr],
        [lib.ts(1485, 9, 12), lib.ts(1547, 1, 16), "Tver Uyezd", "Тверской уезд", src_chr]
      ], false],
      ["POL_MED_RYAZAN", ["ryazanskaya", "tulskaya"], [
        [lib.ts(1240, 12, 6), lib.ts(1521, 1, 1), "Grand Principality of Ryazan", "Великое княжество Рязанское", src_chr],
        [lib.ts(1521, 1, 1), lib.ts(1547, 1, 16), "Ryazan Uyezd", "Рязанский уезд", src_chr]
      ], false],
      ["POL_GH_CRIMEA", ["tavricheskaya", "ekaterinoslavskaya", "khersonskaya"], [
        [lib.ts(1240, 12, 6), lib.ts(1475, 6, 1), "Crimean Ulus of the Golden Horde", "Кырым олысы", src_gh],
        [lib.ts(1475, 6, 1), lib.ts(1547, 1, 16), "Crimean Khanate", "Къырым ханлыгъы", src_gh]
      ], false],
      ["POL_MED_POMORYE", ["arkhangelskaya", "vologodskaya", "olonetskaya"], [
        [lib.ts(980, 1, 1), lib.ts(1478, 1, 15), "Zavolochye and Dvina Land", "Заволочье (Двинская земля)", src_chr],
        [lib.ts(1478, 1, 15), lib.ts(1547, 1, 16), "Dvina Land and Northern Pomorye", "Двинская земля и Поморье", src_chr]
      ], true]
    ];
    for (let i = 0; i < med_multi_defs.length; i++) {
      let [uid, subs, segs, allow_rem] = med_multi_defs[i];
      let g_base = await union1897(e97_feats, subs);
      if (!g_base) continue;
      let ivs_mm = [];
      for (let x = 0; x < segs.length; x++) {
        let [t0, t1, nm, endo, src_u] = segs[x];
        let clipped_segs = await splitAndSubtract(g_base, t0, t1, med_masks_pre1547);
        for (let y = 0; y < clipped_segs.length; y++) {
          ivs_mm.push({ t_start: clipped_segs[y][0], t_end: clipped_segs[y][1], geom: clipped_segs[y][2], name: nm, endonym: endo, adm_level: 1, source: src_u });
        }
      }
      if (ivs_mm.length > 0) {
        await resolveAndEmit(
          records, excl, uid, ivs_mm, df, meta, tables,
          { exclude_state_ids: med_excl, allow_remote_polity: allow_rem }
        );
      }
    }

    //Siberia / Tyumen Khanate
    let g_sib_pre = await union1897(e97_feats, ["tobolskaya", "tomskaya"]);
    if (g_sib_pre && masks.sibir1500_clip) g_sib_pre = await geomIntersect(g_sib_pre, masks.sibir1500_clip);
    if (g_sib_pre) {
      await resolveAndEmit(
        records, excl, "POL_GH_SIBIR",
        [{ t_start: lib.ts(1240, 12, 6), t_end: lib.ts(1582, 10, 26), geom: g_sib_pre, name: "Tyumen and Siberian Khanate", endonym: "Себер ханлыгы", adm_level: 1, source: src_gh }],
        df, meta, tables, { exclude_state_ids: med_excl, allow_remote_polity: true }
      );
    }

    //5. Tsardom of Russia Razryady & PLC/GDL Voivodeships (1547-1795)
    let tsar_meta = meta.tsardom_era_meta;
    let het_feats = loadGeojson(path.join(HIST_LAYERS, "cossack_hetmanate_1649.geojson"));
    let het_geom = (het_feats.length > 0) ? await lib.repairGeom(het_feats[0].geometry) : null;
    let tsar_diff = await uParts([pyatiny_union, sam_geom, qasim_geom, sich_geom, ing_geom]);
    let sib_tsar_clip = await uParts([masks.rus1600_clip, masks.rus1700_clip]);

    let tsar_post1708_masks = [];
    if (het_geom) tsar_post1708_masks.push([lib.ts(1654, 1, 18), lib.ts(1764, 11, 21), het_geom]);
    let p08_feats = loadGeojson(path.join(PLATES_DIR, "traced_russia_1708.geojson"));
    for (let i = 0; i < p08_feats.length; i++) {
      let pg = await lib.repairGeom(p08_feats[i].geometry);
      if (pg) tsar_post1708_masks.push([lib.ts(1708, 12, 29), lib.ts(1727, 1, 1), pg]);
    }
    let pre_meta_ts = meta.pre1815_imperial_meta;
    let pre15_feats = loadGeojson(path.join(GIS_CACHE, "imperial_russia_pre_1815_polygons.geojson"));
    for (let i = 0; i < pre15_feats.length; i++) {
      let p_ft = pre15_feats[i];
      let pfid = String((p_ft.properties || {}).id || "");
      let pm = pre_meta_ts[pfid];
      if (!pm) continue;
      let pg = await repairAntimeridian(p_ft.geometry);
      if (pg) {
        tsar_post1708_masks.push([
          lib.ts(pm.t_start[0], pm.t_start[1], pm.t_start[2]),
          lib.ts(pm.t_end[0], pm.t_end[1], pm.t_end[2]),
          pg
        ]);
      }
    }

    let sib_far_ids = new Set(["siberia_yeniseysk_angara_ilimsk_portage", "siberia_transbaikal_dauria_nerchinsk", "siberia_lena_yakutsk_alaas_core", "siberia_arctic_kolyma_okhotsk_kamchatka"]);
    let tsar_prior = [];
    let tsar_feats = loadGeojson(path.join(GIS_CACHE, "tsardom_of_russia_polygons.geojson"));
    for (let i = 0; i < tsar_feats.length; i++) {
      let ft = tsar_feats[i];
      let fid = String((ft.properties || {}).id || "");
      let m = tsar_meta[fid];
      if (!m) continue;
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      if (tsar_diff && !fid.startsWith("crimean") && !fid.startsWith("siberia")) g = await geomDiff(g, tsar_diff);
      if (g && (fid.startsWith("siberia_") || fid.startsWith("steppe_") || fid.startsWith("muscovy_bashkir_")) && sib_tsar_clip) {
        let clip_target = (sib_far_ids.has(fid) && masks.rus1700_clip) ? masks.rus1700_clip : sib_tsar_clip;
        g = await geomIntersect(g, clip_target);
      }
      if (!g || (await lib.approxKm2(g)) < 200.0) continue;
      let t0_f = lib.ts(m.t_start[0], m.t_start[1], m.t_start[2]);
      let t1_f = lib.ts(m.t_end[0], m.t_end[1], m.t_end[2]);
      let segs_ts = await splitAndSubtract(g, t0_f, t1_f, tsar_post1708_masks.concat(tsar_prior));
      let ivs_ts = segs_ts.map(function (s) {
        return { t_start: s[0], t_end: s[1], geom: s[2], name: m.name, endonym: m.endonym, adm_level: 1, source: src_tsar };
      });
      if (ivs_ts.length === 0) continue;
      for (let x = 0; x < ivs_ts.length; x++) tsar_prior.push([ivs_ts[x].t_start, ivs_ts[x].t_end, ivs_ts[x].geom]);
      let excl_ts = [4824, 3820, 3825, 3910, 4814, 4125, 4235, 4332, 3867];
      if (fid.startsWith("gdl_") || fid.startsWith("crown_") || fid.startsWith("courland_") || fid.startsWith("livonia_") || fid.startsWith("hetmanate_right_")) {
        excl_ts = excl_ts.concat([5230]);
      }
      await resolveAndEmit(
        records, excl, `POL_TSAR_${fid.toUpperCase()}`, ivs_ts, df, meta, tables,
        { allow_remote_polity: Boolean(m.allow_remote), exclude_state_ids: excl_ts }
      );
    }

    //6. Cossack Hetmanate 1649
    if (het_geom) {
      await resolveAndEmit(
        records, excl, "POL_HETMANATE_1649",
        [{ t_start: lib.ts(1654, 1, 18), t_end: lib.ts(1764, 11, 21), geom: het_geom, name: "Cossack Hetmanate", endonym: "Гетьманщина (Військо Запорозьке)", adm_level: 1, source: meta.sources.cossack_hetmanate }],
        df, meta, tables
      );
    }
  };

  /**
   * Extracts 1708-1727 Petrine Governorates, 1727-1775 Provincial gaps, and 1775-1815 Pre-1815 Gubernii.
   * @alias polaris.kievan_petrine.extractPetrine1708
   */
  let extractPetrine1708 = async function (arg0_records, arg1_excl, arg2_df, arg3_meta, arg4_tables, arg5_masks) {
    //Convert from parameters
    let df = arg2_df;
    let excl = arg1_excl;
    let masks = arg5_masks;
    let meta = arg3_meta;
    let records = arg0_records;
    let tables = arg4_tables;

    //Declare local instance variables
    let e97_feats = loadGeojson(path.join(HIST_LAYERS, "empire_boundaries_1897_census.geojson"));
    let irr_feats = loadGeojson(path.join(HIST_LAYERS, "tsardom_irregular_regions.geojson"));
    let meta_08 = meta.russia_1708_meta;
    let src_08 = meta.sources.petrine_1708;
    let src_27 = meta.sources.petrine_1727;
    let src_pre15 = meta.sources.imperial_pre1815;

    let arch_parts = [];
    let sib_parts = [];
    let sib_kws = ["tobolskaya", "tomskaya", "eniseyskaya", "irkutskaya", "zabaykalskaya", "yakutskaya"];
    for (let i = 0; i < e97_feats.length; i++) {
      let ft = e97_feats[i];
      let nm = String((ft.properties || {}).NAMEENG || "").toLowerCase();
      if (nm.includes("arkhangelskaya")) arch_parts.push(await repairAntimeridian(ft.geometry));
      if (sib_kws.some(function (k) { return nm.includes(k); })) sib_parts.push(await repairAntimeridian(ft.geometry));
    }
    for (let i = 0; i < irr_feats.length; i++) {
      let ft = irr_feats[i];
      let nm = String((ft.properties || {}).Name_eng || "").toLowerCase();
      if (nm.includes("kamchatka") || nm.includes("okhotsk") || nm.includes("chukotka")) {
        sib_parts.push(await repairAntimeridian(ft.geometry));
      }
    }
    let arch_ext = await uParts(arch_parts);
    let sib_ext = await uParts(sib_parts);
    let sib_1708_clip = await uParts([masks.rus1700_clip, masks.rus1800_clip, masks.chukotka_180_patch]);

    let het_feats_08 = loadGeojson(path.join(HIST_LAYERS, "cossack_hetmanate_1649.geojson"));
    let het_geom_08 = (het_feats_08.length > 0) ? await lib.repairGeom(het_feats_08[0].geometry) : null;

    //1. Peter I's 8 Governorates (1708-1727)
    let petrine_1708_geoms = {};
    let p08_feats = loadGeojson(path.join(PLATES_DIR, "traced_russia_1708.geojson"));
    for (let i = 0; i < p08_feats.length; i++) {
      let ft = p08_feats[i];
      let raw_nm = String((ft.properties || {}).name || "").trim();
      let m = meta_08[raw_nm];
      if (!m) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      if (het_geom_08) {
        g = await geomDiff(g, het_geom_08);
        if (!g) continue;
      }
      if (raw_nm.toLowerCase().includes("archangel") && arch_ext) {
        g = await uParts([g, arch_ext]);
      } else if (raw_nm.toLowerCase().includes("siber") && sib_ext) {
        g = await uParts([g, sib_ext]);
        if (g && sib_1708_clip) g = await geomIntersect(g, sib_1708_clip);
      }
      if (!g) continue;
      petrine_1708_geoms[raw_nm] = g;
      let uid = `POL_1708_${String(i + 1).padStart(2, "0")}_${m.name.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;
      await resolveAndEmit(
        records, excl, uid,
        [{ t_start: lib.ts(1708, 12, 29), t_end: lib.ts(1727, 1, 1), geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_08 }],
        df, meta, tables, { allow_remote_polity: Boolean(m.allow_remote), exclude_state_ids: [4824, 4814, 4125] }
      );
    }

    //2. Pre-1815 Russian Empire Namestnichestva & Gubernii (1775-1815)
    let pre_meta = meta.pre1815_imperial_meta;
    let rus1800_clip = masks.rus1800_clip;
    let pre_excl = [4824, 4125, 4332, 4235, 3867];
    let pre1815_geoms = {};
    let pre_feats = loadGeojson(path.join(GIS_CACHE, "imperial_russia_pre_1815_polygons.geojson"));
    for (let i = 0; i < pre_feats.length; i++) {
      let ft = pre_feats[i];
      let fid = String((ft.properties || {}).id || "");
      let m = pre_meta[fid];
      if (!m) continue;
      let g = await repairAntimeridian(ft.geometry);
      if (!g) continue;
      if ((fid.startsWith("siberia_") || fid.startsWith("southern_urals_") || fid.startsWith("lower_volga_")
        || fid.startsWith("caucasian_line_") || fid.startsWith("north_arkhangelsk_")) && rus1800_clip) {
        g = await geomIntersect(g, rus1800_clip);
      }
      if (!g || (await lib.approxKm2(g)) < 200.0) continue;
      pre1815_geoms[fid] = g;
      await resolveAndEmit(
        records, excl, `POL_PRE1815_${fid.toUpperCase()}`,
        [{
          t_start: lib.ts(m.t_start[0], m.t_start[1], m.t_start[2]),
          t_end: lib.ts(m.t_end[0], m.t_end[1], m.t_end[2]),
          geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_pre15
        }],
        df, meta, tables, { allow_remote_polity: Boolean(m.allow_remote), exclude_state_ids: pre_excl }
      );
    }

    //3. 1727-1775 Russian Empire Provincial Divisions
    let t27_0 = lib.ts(1727, 1, 1);
    let t27_1 = lib.ts(1775, 11, 7);
    let masks_1727 = [];
    if (het_geom_08) masks_1727.push([lib.ts(1654, 1, 18), lib.ts(1764, 11, 21), het_geom_08]);
    let ohm_1727_oids = new Set([
      "2854576", "2854577", "2854617", "2854625", "2854627", "2854638",
      "2692681", "2849499", "2692530", "2696427", "2696428", "2696429",
      "2696430", "2696431", "2696433", "2696435", "2696436", "2696437",
      "2743088", "2743089", "2743090"
    ]);
    let ohm_feats = loadGeojson(OHM_PATH);
    for (let i = 0; i < ohm_feats.length; i++) {
      let ft = ohm_feats[i];
      let p = ft.properties || {};
      if (!ohm_1727_oids.has(String(p.ohm_id || ""))) continue;
      let s0 = parseOhmTs(p.start_date, 1700, false);
      let s1 = parseOhmTs(p.end_date, 2026, true);
      if (s1 <= t27_0 || s0 >= t27_1) continue;
      let gohm = await repairAntimeridian(ft.geometry);
      if (gohm) masks_1727.push([Math.max(t27_0, s0), Math.min(t27_1, s1), gohm]);
    }
    let tsar_feats = loadGeojson(path.join(GIS_CACHE, "tsardom_of_russia_polygons.geojson"));
    for (let i = 0; i < tsar_feats.length; i++) {
      let ft = tsar_feats[i];
      let fid_ts = String((ft.properties || {}).id || "");
      if (fid_ts.startsWith("courland_") || fid_ts.startsWith("gdl_") || fid_ts.startsWith("crown_") || fid_ts.startsWith("hetmanate_right_")) {
        let gts = await repairAntimeridian(ft.geometry);
        if (gts) masks_1727.push([t27_0, t27_1, gts]);
      }
    }

    let g08_ing = petrine_1708_geoms["Ingermanland Governorate"];
    let g08_azov = petrine_1708_geoms["Azov Governorate"];
    let g15_cnb = pre1815_geoms.central_non_black_earth_industrial;
    let g15_wapp = pre1815_geoms.western_approach_smolensk_kaluga_tver;
    let g15_nbe = pre1815_geoms.northern_black_earth_tula_ryazan_orel;
    let g15_sbe = pre1815_geoms.southern_black_earth_kursk_voronezh_tambov;
    let g15_lakes = pre1815_geoms.lakes_novgorod_pskov_and_olonets;
    let g15_nark = pre1815_geoms.north_arkhangelsk_and_vologda;
    let g15_nural = pre1815_geoms.northern_urals_perm_and_vyatka;

    let nov_27 = await uParts([
      g15_lakes,
      g08_ing ? await geomIntersect(g08_ing, lib.GeosFramework.makeBox(30.0, 55.5, 39.2, 62.5)) : null,
      g15_wapp ? await geomIntersect(g15_wapp, lib.GeosFramework.makeBox(30.5, 56.2, 38.0, 59.5)) : null
    ]);
    let ark_27 = await uParts([
      petrine_1708_geoms["Archangelgorod Governorate"],
      g15_nark ? await geomIntersect(g15_nark, lib.GeosFramework.makeBox(37.5, 58.2, 52.0, 62.5)) : null,
      g15_cnb ? await geomIntersect(g15_cnb, lib.GeosFramework.makeBox(41.5, 57.7, 52.0, 59.8)) : null,
      g15_nural ? await geomIntersect(g15_nural, lib.GeosFramework.makeBox(45.0, 57.0, 49.0, 60.0)) : null
    ]);
    let mos_27 = await uParts([
      petrine_1708_geoms["Moscow Governorate"],
      g15_cnb,
      g15_wapp,
      g08_ing ? await geomIntersect(g08_ing, lib.GeosFramework.makeBox(37.5, 55.5, 46.5, 59.5)) : null,
      g15_nbe ? await geomIntersect(g15_nbe, lib.GeosFramework.makeBox(35.5, 53.3, 42.5, 55.6)) : null
    ]);
    let bel_27 = await uParts([
      g15_sbe,
      g15_nbe ? await geomIntersect(g15_nbe, lib.GeosFramework.makeBox(32.5, 51.5, 39.2, 53.6)) : null
    ]);

    let prov_1727_defs = [
      ["POL_1727_ESTLAND", "Reval (Estonia) Governorate", "Ревельская губерния", pre1815_geoms.ostsee_estland_governorate, t27_0, t27_1, false],
      ["POL_1727_LIVLAND", "Riga (Livonia) Governorate", "Рижская губерния", pre1815_geoms.ostsee_livland_governorate, t27_0, t27_1, false],
      ["POL_1727_VYBORG", "Vyborg Governorate", "Выборгская губерния", pre1815_geoms.old_finland_vyborg_governorate, lib.ts(1744, 1, 1), t27_1, false],
      ["POL_1727_STP", "Saint Petersburg Governorate", "Санкт-Петербургская губерния", pre1815_geoms.capital_st_petersburg_governorate, t27_0, t27_1, false],
      ["POL_1727_SMOLENSK", "Smolensk Governorate (1727-1775)", "Смоленская губерния", petrine_1708_geoms["Smolensk Governorate"], t27_0, t27_1, false],
      ["POL_1727_NOVGOROD", "Novgorod Governorate (1727-1775)", "Новгородская губерния", nov_27, t27_0, t27_1, false],
      ["POL_1727_ARKHANGEL", "Arkhangelogorod Governorate (1727-1775)", "Архангелогородская губерния", ark_27, t27_0, t27_1, true],
      ["POL_1727_MOSCOW", "Moscow Governorate (1727-1775)", "Московская губерния", mos_27, t27_0, t27_1, false],
      ["POL_1727_BELGOROD", "Belgorod Governorate", "Белгородская губерния", bel_27, t27_0, t27_1, false],
      ["POL_1727_MALOROSSIYA", "Little Russia Governorate", "Малороссийская губерния", het_geom_08, lib.ts(1764, 11, 21), t27_1, false],
      ["POL_1727_KIEV", "Kiev Governorate (1727-1775)", "Киевская губерния", petrine_1708_geoms["Kiev Governorate"], t27_0, t27_1, false],
      ["POL_1727_SIBERIA", "Siberia Governorate (1727-1775)", "Сибирская губерния", petrine_1708_geoms["Siberia Governorate"], t27_0, t27_1, true]
    ];
    for (let i = 0; i < prov_1727_defs.length; i++) {
      let [uid, nm, endo, g_base, sa0, sa1, is_rem] = prov_1727_defs[i];
      if (!g_base) continue;
      let segs27 = await splitAndSubtract(g_base, sa0, sa1, masks_1727);
      let ivs27 = segs27.map(function (s) {
        return { t_start: s[0], t_end: s[1], geom: s[2], name: nm, endonym: endo, adm_level: 1, source: src_27 };
      });
      if (ivs27.length > 0) {
        for (let x = 0; x < ivs27.length; x++) masks_1727.push([ivs27[x].t_start, ivs27[x].t_end, ivs27[x].geom]);
        await resolveAndEmit(
          records, excl, uid, ivs27, df, meta, tables,
          { allow_remote_polity: is_rem, exclude_state_ids: pre_excl }
        );
      }
    }

    masks.petrine_1727_cover = await uParts(masks_1727.map(function (m) { return m[2]; }));
    masks.voronezh_1727_ext = await uParts([
      g15_nbe ? await geomIntersect(g15_nbe, lib.GeosFramework.makeBox(37.0, 51.5, 44.5, 54.5)) : null,
      g08_azov ? await geomIntersect(g08_azov, lib.GeosFramework.makeBox(37.0, 50.5, 44.5, 54.5)) : null
    ]);
  };

  module.exports = {
    extractKievanAndMediaeval: extractKievanAndMediaeval,
    extractPetrine1708: extractPetrine1708
  };
}

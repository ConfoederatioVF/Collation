//Import libraries
let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");

let sc = lib.sc;

/**
 * Extracts Iberia and Italy historical and modern hierarchies.
 * @alias magnetic.mag_sec_iberia_italy.extractSpainPortugalItaly
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractSpainPortugalItaly (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();
  let ts = lib.ts;

  // Spain 1500 Reinos
  let es_1500 = mc.loadGeojsonFeatures(mc.findGeojson("spain_reinos_1500_euratlas.geojson"));
  let es_1500_endo = tables.es_1500_endo || {};
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    es_1500, "MAG_ES_1500", ts(1450), ts(1600), 1, "spain_reinos_1500",
    (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let ln = mc.cleanName(p.long_name || p.short_name || "");
      return es_1500_endo[ln] ? es_1500_endo[ln] : [ln, ln];
    },
    null, null, null, null, null, true
  );

  // Spain 1700-1833 Antiguo Regimen
  let es_1812 = mc.loadGeojsonFeatures(mc.findGeojson("spain_provincias_1812_antiguo_regimen_33prov.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    es_1812, "MAG_ES_1812", ts(1600), ts(1833), 1, "spain_1812_ar",
    (arg0_ft) => {
      let pr = mc.cleanName((arg0_ft.properties && arg0_ft.properties.Provincia) || "");
      if (pr === "Mancha") return ["La Mancha", "Provincia de La Mancha"];
      if (pr === "Islas Baleares") return ["Balearic Islands", "Provincia de las Islas Baleares"];
      if (pr === "Islas Canarias") return ["Canary Islands", "Provincia de Canarias"];
      return [`${pr} Province`, `Provincia de ${pr}`];
    },
    null, null, null, null, null, true
  );

  // Spain 1833-1978 Provinces & 1978-2026 CCAA + Provinces ADM2
  let es_prov = mc.loadGeojsonFeatures(mc.findGeojson("spain_provinces.geojson"));
  let es_prv_clean = meta.es_provinces_clean;
  let esPrvNm = (arg0_ft) => {
    let raw_orig = mc.fixMojibake((arg0_ft.properties && arg0_ft.properties.name) || "");
    if (!raw_orig || raw_orig === "Ceuta" || raw_orig === "Melilla") return null;
    if (es_prv_clean[raw_orig]) return [es_prv_clean[raw_orig].name, es_prv_clean[raw_orig].endonym];
    let nm = mc.cleanName(raw_orig);
    return [nm, `Provincia de ${nm}`];
  };
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    es_prov, "MAG_ES_PRV_HIST", ts(1833), ts(1978), 2, "spain_modern", esPrvNm,
    null, null, null, null, null, true
  );
  let ccaa_map = meta.spain_ccaa;
  let ccaa_geoms = new Map();
  for (let i = 0; i < es_prov.length; i++) {
    let ft = es_prov[i];
    let code = String((ft.properties && ft.properties.cod_ccaa) || "").padStart(2, "0");
    if (ccaa_map[code]) {
      let g = await mc.cleanSimpleGeom(ft.geometry);
      if (g) {
        if (!ccaa_geoms.has(code)) ccaa_geoms.set(code, []);
        ccaa_geoms.get(code).push(g);
      }
    }
  }
  for (let code of Array.from(ccaa_geoms.keys()).sort()) {
    let info = ccaa_map[code];
    let g = await mc.unionGeoms(ccaa_geoms.get(code));
    if (!g) continue;
    let iv = {
      t_start: ts(1978), t_end: null, geom: g,
      name: info.name, endonym: info.endonym, adm_level: 1,
      source: sc.cleanSourceString(meta.sources.spain_modern),
      is_island: Boolean(info.island), allow_remote: Boolean(info.remote)
    };
    await mc.resolveAndAppend(out, excluded, `MAG_ES_CCAA_${code}`, [iv], proxy, meta, Boolean(info.island), Boolean(info.remote));
  }
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    es_prov, "MAG_ES_PRV_MOD", ts(1978), null, 2, "spain_modern", esPrvNm,
    null, null, null, null, null, true
  );

  // Portugal 1500-1835 & 1835-2026
  let pt_1500 = mc.loadGeojsonFeatures(mc.findGeojson("portugal_provincias_1500_euratlas.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    pt_1500, "MAG_PT_1500", ts(1450), ts(1835), 1, "portugal_1500",
    (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let nm = mc.cleanName(p.long_name || p.short_name || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );
  let pt_dist = mc.loadGeojsonFeatures(mc.findGeojson("portugal_distritos.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    pt_dist, "MAG_PT_DIST", ts(1835), null, 2, "portugal_modern",
    (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let nm = mc.cleanName(p.name || p.distrito || p.NAME_1 || "");
      if (!nm) return null;
      let nl = nm.toLowerCase();
      if (nl.indexOf("açores") !== -1 || nl.indexOf("azores") !== -1) return ["Azores", "Região Autónoma dos Açores"];
      if (nl.indexOf("madeira") !== -1) return ["Madeira", "Região Autónoma da Madeira"];
      return [`${nm} District`, `Distrito de ${nm}`];
    },
    null, null, null, null, null, true
  );
  let n3_pt = mc.loadGeojsonFeatures(mc.findGeojson("eurostat_nuts3_2024_03m.geojson")).filter(
    (arg0_ft) => arg0_ft.properties && (arg0_ft.properties.NUTS_ID === "PT200" || arg0_ft.properties.NUTS_ID === "PT300")
  );
  for (let i = 0; i < n3_pt.length; i++) {
    let ft = n3_pt[i];
    let pid = ft.properties.NUTS_ID.slice(0, 4);
    let [pnm, pendo] = (pid === "PT20") ? ["Azores", "Região Autónoma dos Açores"] : ["Madeira", "Região Autónoma da Madeira"];
    let iv = {
      t_start: ts(1835), t_end: null, geom: await mc.cleanSimpleGeom(ft.geometry),
      name: pnm, endonym: pendo, adm_level: 2,
      source: sc.cleanSourceString(meta.sources.portugal_modern),
      is_island: true, allow_remote: true
    };
    await mc.resolveAndAppend(out, excluded, `MAG_PT_${pid}`, [iv], proxy, meta, true, true);
  }

  // Italy 1231/1450-1796 Euratlas + Naples Giustizierati
  let it_1500 = mc.loadGeojsonFeatures(mc.findGeojson("italy_states_giustizierati_1500_euratlas.geojson"));
  let sav_clip_feats = mc.loadGeojsonFeatures(mc.findGeojson("savoy_1780_historical_gis_chambru_savoy_provinces_b1780.geojson"));
  let sav_gs = [];
  for (let i = 0; i < sav_clip_feats.length; i++) {
    if (sav_clip_feats[i].geometry) {
      let g = await mc.cleanSimpleGeom(sav_clip_feats[i].geometry);
      if (g) sav_gs.push(g);
    }
  }
  let sav_u = await mc.unionGeoms(sav_gs);
  let it1500_clean = meta.italy_1500_clean;
  let it1500_skip = new Set(["Kingdom of Sicily", "Kingdom of Sardinia", "Republic of San Marino", "Lordship of Monaco"]);
  let naples_giust = new Set([
    "Terra di Lavoro under French Occupation", "Molise under French Occupation",
    "Inner Abruzzi French Occupation", "Outer Abruzzi under French Occupation",
    "Principato under French Occupation", "Province of Capitanata",
    "Province of Bari", "Province of Otranto", "Province of Basilicata",
    "Province of Calabria", "Duchy of Benevento"
  ]);
  let it1500_grouped = new Map();
  for (let i = 0; i < it_1500.length; i++) {
    let ft = it_1500[i];
    let p = ft.properties || {};
    let ln = mc.cleanName(p.long_name || p.short_name || "");
    if (!ln || it1500_skip.has(ln)) continue;
    let g = await mc.cleanSimpleGeom(ft.geometry);
    if (!g) continue;
    let en = null;
    let endo = null;
    let isl = false;
    if (it1500_clean[ln]) {
      en = it1500_clean[ln].name;
      endo = it1500_clean[ln].endonym;
      isl = Boolean(it1500_clean[ln].island);
    } else {
      let clean_ln = ln.replace(/\s+(under\s+)?French\s+Occupation$/i, "").trim();
      en = clean_ln;
      endo = clean_ln;
    }
    let y0_it = naples_giust.has(ln) ? 1231 : 1450;
    let gk = `${en}\u0000${endo}\u0000${isl ? "1" : "0"}\u0000${y0_it}`;
    if (!it1500_grouped.has(gk)) it1500_grouped.set(gk, { en: en, endo: endo, isl: isl, y0_it: y0_it, gs: [] });
    it1500_grouped.get(gk).gs.push(g);
  }
  let it1500_src = sc.cleanSourceString(meta.sources.italy_1500);
  for (let gk of Array.from(it1500_grouped.keys()).sort()) {
    let entry = it1500_grouped.get(gk);
    let ug = await mc.unionGeoms(entry.gs);
    if (!ug) continue;
    if (entry.en === "Duchy of Savoy" && sav_u) {
      let pied = await mc.diffGeom(ug, sav_u);
      let ivs = [{ t_start: ts(entry.y0_it), t_end: ts(1700), geom: ug, name: entry.en, endonym: entry.endo, adm_level: 1, source: it1500_src, is_island: entry.isl }];
      if (pied) ivs.push({ t_start: ts(1700), t_end: ts(1796), geom: pied, name: "Piedmont (Savoy)", endonym: "Principato di Piemonte", adm_level: 1, source: it1500_src, is_island: false });
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_IT_1500", entry.en), ivs, proxy, meta, entry.isl);
    } else {
      let iv = { t_start: ts(entry.y0_it), t_end: ts(1796), geom: ug, name: entry.en, endonym: entry.endo, adm_level: 1, source: it1500_src, is_island: entry.isl };
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_IT_1500", entry.en), [iv], proxy, meta, entry.isl);
    }
  }

  // Sicily Valli, Sardinia Capi, Napoleonic & Restoration
  let p1861_feats = mc.loadGeojsonFeatures(mc.findGeojson("province_1861.geojson"));
  let p61_groups = new Map();
  for (let i = 0; i < p1861_feats.length; i++) {
    let pnm = mc.cleanName((p1861_feats[i].properties && p1861_feats[i].properties.DEN_PROV) || "");
    let pg = await mc.cleanSimpleGeom(p1861_feats[i].geometry);
    if (pnm && pg) {
      if (!p61_groups.has(pnm)) p61_groups.set(pnm, []);
      p61_groups.get(pnm).push(pg);
    }
  }
  let p61_by_name = {};
  for (let [pnm, gs] of p61_groups.entries()) p61_by_name[pnm] = await mc.unionGeoms(gs);

  let sicily_valli = [
    ["Val di Mazara", ["Palermo", "Trapani", "Girgenti"]],
    ["Val Demone", ["Messina", "Catania"]],
    ["Val di Noto", ["Noto", "Caltanissetta"]]
  ];
  for (let i = 0; i < sicily_valli.length; i++) {
    let [v_nm, parts] = sicily_valli[i];
    let gs = parts.filter((arg0_k) => Boolean(p61_by_name[arg0_k])).map((arg0_k) => p61_by_name[arg0_k]);
    if (gs.length > 0) {
      let iv = { t_start: ts(1091), t_end: ts(1817), geom: await mc.unionGeoms(gs), name: v_nm, endonym: v_nm, adm_level: 1, source: it1500_src, is_island: true };
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_IT_SIC_VAL", v_nm), [iv], proxy, meta, true);
    }
  }
  let sard_capi = [["Capo di Cagliari", ["Cagliari"]], ["Capo di Sassari", ["Sassari"]]];
  for (let i = 0; i < sard_capi.length; i++) {
    let [c_nm, parts] = sard_capi[i];
    let gs = parts.filter((arg0_k) => Boolean(p61_by_name[arg0_k])).map((arg0_k) => p61_by_name[arg0_k]);
    if (gs.length > 0) {
      let iv = { t_start: ts(1324), t_end: ts(1859), geom: await mc.unionGeoms(gs), name: c_nm, endonym: c_nm, adm_level: 1, source: it1500_src, is_island: true };
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_IT_SAR_CAP", c_nm), [iv], proxy, meta, true);
    }
  }

  let sic_provs = new Set(["Palermo", "Trapani", "Girgenti", "Messina", "Catania", "Noto", "Siracusa", "Caltanissetta"]);
  let lomb_provs = new Set(["Bergamo", "Brescia", "Como", "Cremona", "Milano", "Pavia", "Sondrio"]);
  let sard_provs = new Set(["Cagliari", "Sassari"]);
  let ven_provs = new Set(["Belluno", "Mantova", "Padova", "Rovigo", "Treviso", "Udine", "Venezia", "Verona", "Vicenza"]);
  let demo_src = sc.cleanSourceString(meta.sources.italy_demopast);

  let p1871_feats = mc.loadGeojsonFeatures(mc.findGeojson("province_1871.geojson"));
  let p71_groups = new Map();
  for (let i = 0; i < p1871_feats.length; i++) {
    let pnm = mc.cleanName((p1871_feats[i].properties && p1871_feats[i].properties.DEN_PROV) || "");
    let pg = await mc.cleanSimpleGeom(p1871_feats[i].geometry);
    if (pnm && pg) {
      if (!p71_groups.has(pnm)) p71_groups.set(pnm, []);
      p71_groups.get(pnm).push(pg);
    }
  }
  let p71_by_name = {};
  for (let [pnm, gs] of p71_groups.entries()) p71_by_name[pnm] = await mc.unionGeoms(gs);

  for (let pnm of Object.keys(p71_by_name).sort()) {
    if (sic_provs.has(pnm) || sard_provs.has(pnm)) continue;
    let pg = p71_by_name[pnm];
    let ivs_n = [{ t_start: ts(1796), t_end: ts(1815), geom: pg, name: pnm, endonym: `Provincia di ${pnm}`, adm_level: 1, source: demo_src }];
    if (pnm === "Roma") {
      ivs_n.push({ t_start: ts(1815), t_end: ts(1871), geom: pg, name: pnm, endonym: `Provincia di ${pnm}`, adm_level: 1, source: demo_src });
    } else if (ven_provs.has(pnm)) {
      ivs_n.push({ t_start: ts(1866), t_end: ts(1871), geom: pg, name: pnm, endonym: `Provincia di ${pnm}`, adm_level: 1, source: demo_src });
    }
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_IT_NAP", pnm), ivs_n, proxy, meta);
  }

  for (let pnm of Object.keys(p61_by_name).sort()) {
    let pg = p61_by_name[pnm];
    let y0 = sic_provs.has(pnm) ? 1817 : ((lomb_provs.has(pnm) || sard_provs.has(pnm)) ? 1859 : 1815);
    let isl = sic_provs.has(pnm) || sard_provs.has(pnm);
    let iv = { t_start: ts(y0), t_end: ts(1861), geom: pg, name: pnm, endonym: `Provincia di ${pnm}`, adm_level: 1, source: demo_src, is_island: isl };
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_IT_REST", pnm), [iv], proxy, meta, isl);
  }

  let demo_periods = tables.demo_periods || [];
  for (let i = 0; i < demo_periods.length; i++) {
    let [fn, y0, y1, adm_l] = demo_periods[i];
    let t0_dp = Array.isArray(y0) ? ts(y0[0], y0[1], y0[2]) : ts(y0);
    let t1_dp = Array.isArray(y1) ? ts(y1[0], y1[1], y1[2]) : ts(y1);
    let yr_tag = Array.isArray(y0) ? y0[0] : y0;
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(fn));
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_IT_DP_${yr_tag}_${i}`, t0_dp, t1_dp, adm_l, "italy_demopast",
      (arg0_ft) => {
        let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.DEN_PROV) || "");
        if (nm.toLowerCase().startsWith("forl") && nm !== "Forlì") nm = "Forlì";
        return [nm, `Provincia di ${nm}`];
      },
      null, null, null, null, null, true
    );
  }
}

module.exports = {
  extractSpainPortugalItaly: extractSpainPortugalItaly
};

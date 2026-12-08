"use strict";

/**
 * Extracts, harmonises, and spatially joins MANDALA HGIS vectors with `atlas_defacto.naissance`.
 * @module regions/extract_mandala
 */

let fs = require("node:fs");
let path = require("node:path");
let lib = require("./region_extractor_lib");
let mc = require("./mandala/man_common");
let adm123_ext = require("./mandala_adm123_ext");
let mmr_tha = require("./mandala/man_mmr_tha");
let vnm_khm_lao = require("./mandala/man_vnm_khm_lao");
let idn_tls = require("./mandala/man_idn_tls");
let mys_phl = require("./mandala/man_mys_phl");
let disjoint = require("./mandala/man_disjoint");

let DefactoIndex = lib.DefactoIndex;
let sc = lib.sc;


/**
 * Executes MANDALA subadministrative vector extraction, resolves Defacto timelines, enforces L1 disjointness, and writes shard JSONL.
 * @alias regions.extract_mandala.main
 * @returns {Promise<void>}
 */
async function main () {
  let t0 = Date.now();
  let meta = sc.loadJson5(mc.META_PATH);
  let base_idx = await DefactoIndex.load();
  let suppressed = mc.buildGlobalExcludedIds(base_idx, meta);
  let defacto_idx = new mc.DefactoFilterProxy(base_idx, suppressed);

  let mg = JSON.parse(fs.readFileSync(path.join(mc.PARSED_DIR, "modern_geoms.json"), "utf8"));
  let base_ohm = JSON.parse(fs.readFileSync(path.join(mc.PARSED_DIR, "ohm_geoms.json"), "utf8"));
  let ohm_geoms = await mc.loadOhmArchive(base_ohm);
  let hdx = mc.buildHdxLookups();

  let specs = [];
  await mmr_tha.buildMyanmarSpecs(meta, mg, base_idx, specs);
  await mmr_tha.buildThailandSpecs(meta, mg, ohm_geoms, hdx, specs);
  await vnm_khm_lao.buildVietnamSpecs(meta, mg, ohm_geoms, hdx, specs);
  await vnm_khm_lao.buildCambodiaLaosSpecs(meta, mg, ohm_geoms, specs);
  await idn_tls.buildIndonesiaTimorSpecs(meta, mg, ohm_geoms, specs);
  await mys_phl.buildMalaysiaSgpBrnSpecs(meta, mg, ohm_geoms, specs);
  await mys_phl.buildPhilippinesSpecs(meta, mg, ohm_geoms, specs);
  await adm123_ext.applyMandalaAdm123Extensions(meta, mg, specs);

  //Enforce strictly unique entity_uid across all specs
  let seen_uids = new Set();
  for (let i = 0; i < specs.length; i++) {
    let sp = specs[i];
    let base_u = sp.entity_uid;
    let u = base_u;
    let n_dup = 2;
    while (seen_uids.has(u)) {
      u = `${base_u}_${n_dup}`;
      n_dup += 1;
    }
    sp.entity_uid = u;
    seen_uids.add(u);
  }

  console.log(`[extract_mandala] Built ${specs.length} raw entity specs in ${((Date.now() - t0)/1000.0).toFixed(1)}s; resolving DefactoIndex...`);

  let records = [];
  let excluded = [];
  let t_res = Date.now();
  for (let idx = 0; idx < specs.length; idx++) {
    let sp = specs[idx];
    let proxy = defacto_idx;
    if (sp.exclude_sids && sp.exclude_sids.size > 0) {
      let comb = new Set(suppressed);
      let ex_arr = Array.from(sp.exclude_sids);
      for (let x = 0; x < ex_arr.length; x++) comb.add(ex_arr[x]);
      proxy = new mc.DefactoFilterProxy(base_idx, comb);
    }
    let [tl, reason] = await sc.resolveTimelineWithDefacto(
      sp.intervals,
      proxy,
      sp.is_island,
      sp.allow_remote_polity,
      true
    );
    if (tl) tl = mc.healShortDefactoGaps(tl);
    let first_act = tl ? tl.find((arg0_e) => arg0_e.geom !== null && arg0_e.geom !== undefined) : null;
    if (!first_act) {
      excluded.push({ entity_uid: sp.entity_uid, reason: reason || "empty_resolved_timeline" });
      continue;
    }
    records.push({
      entity_uid: sp.entity_uid,
      region: "MANDALA",
      adm_level: Math.trunc(first_act.adm_level),
      is_island: sp.is_island,
      allow_remote_polity: sp.allow_remote_polity,
      cross_region_key: sp.cross_region_key,
      timeline: tl
    });
    if ((idx + 1)%500 === 0) {
      console.log(`  [extract_mandala] Resolved ${idx + 1}/${specs.length} (${((Date.now() - t_res)/1000.0).toFixed(1)}s)`);
    }
  }

  let t_disj = Date.now();
  records = await disjoint.enforceResolvedL1Disjointness(records, excluded, base_idx, meta);
  console.log(`[extract_mandala] Enforced epoch-wise L1 disjointness across ${records.length} entities in ${((Date.now() - t_disj)/1000.0).toFixed(1)}s`);

  let shard_path = sc.writeShardJsonl("MANDALA", records, excluded);
  console.log(`[extract_mandala] Wrote ${records.length} entities (excluded=${excluded.length}) -> ${shard_path} in ${((Date.now() - t0)/1000.0).toFixed(1)}s`);
}

if (require.main === module) {
  main().catch((arg0_err) => {
    console.error(arg0_err);
    process.exit(1);
  });
}

module.exports = {
  DefactoFilterProxy: mc.DefactoFilterProxy,
  applyMandalaAdm123Extensions: adm123_ext.applyMandalaAdm123Extensions,
  buildCambodiaLaosSpecs: vnm_khm_lao.buildCambodiaLaosSpecs,
  buildGlobalExcludedIds: mc.buildGlobalExcludedIds,
  buildHdxLookups: mc.buildHdxLookups,
  buildIndonesiaTimorSpecs: idn_tls.buildIndonesiaTimorSpecs,
  buildMalaysiaSgpBrnSpecs: mys_phl.buildMalaysiaSgpBrnSpecs,
  buildMyanmarSpecs: mmr_tha.buildMyanmarSpecs,
  buildPhilippinesSpecs: mys_phl.buildPhilippinesSpecs,
  buildThailandSpecs: mmr_tha.buildThailandSpecs,
  buildVietnamSpecs: vnm_khm_lao.buildVietnamSpecs,
  enforceResolvedL1Disjointness: disjoint.enforceResolvedL1Disjointness,
  healShortDefactoGaps: mc.healShortDefactoGaps,
  l1PriorityTier: disjoint.l1PriorityTier,
  loadOhmArchive: mc.loadOhmArchive,
  main
};

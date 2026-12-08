//Import libraries
let core = require("./magnetic/mag_adm23_core.js");
let hist = require("./magnetic/mag_adm23_hist.js");
let lau = require("./magnetic/mag_adm23_lau.js");
let mc = require("./magnetic/mag_common.js");

/**
 * Runs all supplemental MAGNETIC ADM1/2/3 and gap-closing extractors.
 * @alias regions.magnetic_adm23_layers.extractAdm23AndGapLayers
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractAdm23AndGapLayers (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  console.log("6/6 Extracting supplemental ADM1/2/3 & Eurostat LAU layers...");
  await hist.extractAncientAndMedievalGaps(out, excluded, proxy, meta);
  await hist.extractHistoricalGapsAndAdm3(out, excluded, proxy, meta);
  await lau.extractModernNuts2TrAndLau(out, excluded, proxy, meta);
}

module.exports = {
  appendFastSovereignLayer: core.appendFastSovereignLayer,
  CYR_TO_LATIN: mc.CYR_TO_LATIN,
  extractAdm23AndGapLayers: extractAdm23AndGapLayers,
  extractAncientAndMedievalGaps: hist.extractAncientAndMedievalGaps,
  extractHistoricalGapsAndAdm3: hist.extractHistoricalGapsAndAdm3,
  extractModernNuts2TrAndLau: lau.extractModernNuts2TrAndLau,
  findRawFile: mc.findRawFile,
  getSovereignSpans: core.getSovereignSpans,
  GREEK_TO_LATIN: mc.GREEK_TO_LATIN,
  loadGeonamesAdminLookup: core.loadGeonamesAdminLookup,
  loadJsonFeatures: mc.loadJsonFeatures,
  loadLauRows: core.loadLauRows,
  parseGpkgGeom: mc.parseGpkgGeom,
  RAW_ROOT: mc.RAW_ROOT,
  resolveSidsAtPoints: core.resolveSidsAtPoints,
  SETTLEMENT_RAW: mc.SETTLEMENT_RAW,
  SUBADMIN_RAW: mc.SUBADMIN_RAW,
  toLatinName: mc.toLatinName
};

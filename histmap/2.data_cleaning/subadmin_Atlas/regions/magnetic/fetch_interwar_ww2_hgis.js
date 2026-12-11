"use strict";

/**
 * Fetches and caches OpenHistoricalMap (OHM) and open historical GIS vector datasets
 * for 1919-1946 Europe (Weimar Germany, Nazi Reich, Occupied Europe, and Allied Zones).
 * @module regions/magnetic/fetch_interwar_ww2_hgis
 */

let fs = require("node:fs");
let https = require("node:https");
let path = require("node:path");

let lib = require("../region_extractor_lib.js");

let GeosFramework = lib.GeosFramework;

let OVERPASS_URL = "https://overpass-api.openhistoricalmap.org/api/interpreter";
let TARGET_DIR = path.resolve(
  __dirname,
  "../../../../1.data_raw/population_regional/MAGNETIC/_shared/subadmin/raw_sources/scraped_interwar_ww2"
);

let DE_ADM1_IDS = [
  //Prussian Provinces & Berlin
  2691482, 2855667, 2855640, 2691479, 2855639, 2855636, 2692539, 2693088,
  2828868, 2828870, 2694718, 2691470, 2693217, 2694035, 2942206, 2694044,
  2691582, 2694831, 2806722, 2694818, 2694830, 2694829, 2694823,
  2691484, 2747844, 2747846, 2857457, 2747845,
  2694764, 2694765, 2747834, 2693612, 2693611, 2693608, 2693606,
  2692587, 2806726, 2748641, 2745182, 2806983, 2806719, 2694853,
  2856589, 2856588, 2808176, 2856587, 2745195, 2745194,
  2856511, 2856514, 2856513, 2856525, 2692830,
  2745233, 2745100, 2691489, 2745181, 2748671, 2857503, 2806982, 2856531, 2856521,
  2690428, 2746246, 2690378, 2690504, 2690503, 2747935, 2747934, 2971828,
  2746247, 2690499, 2745180, 2690500, 2690497, 2690498,
  2661247, 2894236, 2691579, 2694651,
  //Non-Prussian Weimar / Nazi / Allied Länder
  2687406, 2694418, 2661374, 2693420, 2856995, 2856996, 2856997, 2687408, 2687407,
  2661248, 2661277, 2661270, 2661278, 2661279,
  2690433, 2746244, 2690505, 2690506, 2690501, 2690502, 2690508, 2690516, 2690514, 2692929,
  2696236, 2856631, 2856885, 2696202, 2745091, 2745193, 2856617, 2856610,
  2696185, 2696197, 2696187, 2696188, 2693286, 2693287, 2692300, 2912260, 2912259, 2695309,
  2856581, 2856580, 2856579, 2691487, 2806979, 2856533,
  2691493, 2691492, 2690429, 2690418, 2690425, 2690424,
  2694820, 2694119, 2691477, 2694819, 2856526, 2856527, 2808181,
  2693616, 2857111, 2691970, 2691491,
  //Saar, Danzig, Memel, Reichsgaue & CdZ territories
  2690373, 2690513, 2693419, 2690512, 2690511,
  2971093, 2696571, 2691478, 2691476,
  2856864, 2747833, 2693604, 2855331,
  2746369, 2746450, 2857440, 2852309, 2746445, 2746449, 2746447,
  2857454, 2857459, 2857453, 2857455, 2857484,
  2914132, 2748547, 2748515, 2748511, 2747936
];

let DE_ADM2_RB_IDS = [
  2696314, 2856642, 2696315, 2856646, 2856645, 2696313, 2856644,
  2692545, 2855668, 2693151, 2748668, 2748670,
  2747841, 2692665, 2855500, 2855483, 2828869, 2800142,
  2694699, 2694237, 2855361, 2856615, 2856611,
  2931497, 2806713, 2806725, 2694043,
  2692544, 2692574, 2692541, 2693089,
  2835572, 2807859, 2807856, 2807857, 2807858, 2807861,
  2693638, 2745608, 2745609, 2745612, 2693605,
  2692543, 2692542, 2692627, 2694034, 2693223, 2692626,
  2692659, 2806714, 2855501, 2855484, 2696105, 2741366,
  2835571, 2808339, 2828867, 2855645, 2855646,
  2694883, 2806724, 2748642, 2806718, 2745196,
  2747842, 2693610, 2693609, 2857478, 2693607,
  2748669, 2800566, 2744910, 2692658, 2693637, 2692655,
  2695348, 2748672, 2694101, 2691469, 2694604, 2692538,
  2746248, 2745611, 2741374, 2692540,
  2698373, 2698372, 2698357, 2698365, 2745211
];

let OCCUPIED_AND_ALLIED_IDS = [
  //General Government & Distrikte
  2693083, 2693084, 2744640, 2744639, 2741364, 2744638, 2744637,
  //Bezirk Bialystok & Protektorat
  2693091, 2693087, 2704750,
  //RK Ostland & RK Ukraine
  2692529, 2693111, 2693110, 2693109, 2693108,
  2693267, 2693261, 2693262, 2693263, 2696482, 2693264, 2696481, 2693265, 2693266,
  //Italy OZAK, OZAV, Compartimenti, Corsica
  2961565, 2879989, 2855621, 2956709,
  2805375, 2880146, 2750931, 2879991, 2851388, 2799651, 2851789, 2750814,
  //Transnistria partial OHM judete
  2698191, 2698192, 2698193,
  //Austria interwar & Allied zones
  2747803, 2858754, 2746370, 2684077, 2928473, 2852310, 2742908, 2746440, 2684073,
  2746442, 2746443, 2746444, 2747810,
  //Poland 1938-1939 & 1945-1946 Recovered Territories
  2741460, 2741458, 2857456, 2695694, 2695693,
  2808187, 2808188, 2808192, 2808189, 2808193, 2808190, 2808191,
  //Czechoslovakia interwar Lands
  2856852, 2856853, 2856854, 2857449, 2857483,
  //Yugoslavia interwar Pokrajine & 1946 Republics
  2858102, 2858103, 2858098, 2858750, 2858746, 2858747, 2855625, 2694631,
  //Kaliningrad 1946
  2693414
];

let HU_RO_L5_IDS = [
  2746362, 2747437, 2747633, 2747634, 2829020, 2829027, 2829030, 2829034, 2829035, 2829036,
  2829042, 2829045, 2829047, 2829048, 2829049, 2829058, 2829206, 2829207, 2829215, 2829216,
  2829217, 2829219, 2829220, 2829221, 2829222, 2829224, 2829348, 2829350, 2829352, 2829357,
  2829407, 2829443, 2829444, 2829445, 2829450, 2829454, 2829459, 2829509, 2829510, 2829519,
  2829521, 2829524, 2829525, 2829528, 2829529, 2829530, 2829533, 2829558, 2829593, 2829741,
  2829770, 2829773, 2829774, 2830016, 2830017, 2928117, 2928925, 2928926, 2928927, 2928928,
  2928929, 2928930, 2928931, 2928932, 2928933, 2928934, 2928935, 2928936, 2928937, 2928938,
  2928939, 2928940, 2929719, 2929720, 2940712, 2943619, 2943652
];

let DE_KREISE_L6_IDS = [
  //German, Danzig, Memel, Sudetenland, Wartheland L6 Kreise (1919-1945)
  2661371, 2661376, 2664981, 2687050, 2687053, 2687055, 2687057, 2687058, 2691466, 2691494,
  2691579, 2691580, 2691581, 2692548, 2692549, 2692550, 2692554, 2692563, 2692565, 2692566,
  2692568, 2692589, 2692590, 2692593, 2692595, 2692636, 2692637, 2692638, 2692639, 2692640,
  2692642, 2692643, 2692648, 2692672, 2692674, 2692675, 2693090, 2693101, 2693105, 2693106,
  2693107, 2693143, 2693147, 2693148, 2693149, 2693150, 2693152, 2693155, 2693156, 2693157,
  2693158, 2693160, 2693162, 2693163, 2693164, 2693166, 2693167, 2693168, 2693170, 2693171,
  2693172, 2693173, 2693176, 2693177, 2693205, 2693212, 2693222, 2693289, 2693290, 2693291,
  2693327, 2693328, 2693333, 2693342, 2693345, 2693478, 2693479, 2693486, 2693491, 2693492,
  2693501, 2693502, 2693507, 2693511, 2693516, 2693526, 2693530, 2693532, 2693558, 2693561,
  2693562, 2693563, 2693564, 2693571, 2693572, 2693582, 2693588, 2693592, 2693594, 2693597,
  2693598, 2693600, 2693635, 2693636, 2693639, 2693774, 2694028, 2694036, 2694037, 2694039,
  2694042, 2694045, 2694046, 2694054, 2694055, 2694072, 2694073, 2694075, 2694077, 2694096,
  2694098, 2694105, 2694111, 2694113, 2694114, 2694115, 2694116, 2694122, 2694123, 2694124,
  2694125, 2694129, 2694131, 2694132, 2694133, 2694134, 2694142, 2694144, 2694145, 2694146,
  2694147, 2694148, 2694149, 2694206, 2694234, 2694235, 2694236, 2694238, 2694274, 2694277,
  2694279, 2694281, 2694282, 2694284, 2694285, 2694286, 2694288, 2694395, 2694397, 2694400,
  2694597, 2694624, 2694651, 2694655, 2694657, 2694695, 2694710, 2694711, 2694712, 2694713,
  2694715, 2694717, 2694723, 2694725, 2694727, 2694822, 2694824, 2694825, 2694826, 2694827,
  2694828, 2694877, 2695060, 2695061, 2695070, 2695071, 2695214, 2695221, 2695310, 2695312,
  2695317, 2695319, 2695322, 2695331, 2695332, 2695341, 2695344, 2695453, 2695454, 2696316,
  2696319, 2696320, 2696444, 2697594, 2697596, 2697600, 2697614, 2698243, 2698245, 2698246,
  2698249, 2698304, 2698310, 2698323, 2698324, 2698341, 2698358, 2698359, 2698360, 2698364,
  2698366, 2698367, 2698368, 2698369, 2698370, 2698371, 2741376, 2743985, 2743986, 2743987,
  2743989, 2745173, 2745592, 2745627, 2745659, 2745714, 2745715, 2745879, 2745880, 2745881,
  2746259, 2746260, 2746261, 2746262, 2746264, 2746315, 2746321, 2746322, 2747938, 2748074,
  2748473, 2851976, 2851838, 2851977, 2895620, 2665050, 2895623, 2895622, 2895621, 2879775,
  2803198, 2693636, 2926941, 2869405, 2888173, 2801176, 2899614, 2806980, 2852121
];


/**
 * Sends a POST query to OHM Overpass API and returns parsed JSON response.
 * @alias magnetic.fetch_interwar_ww2_hgis.postOverpass
 * @param {string} arg0_query
 * @returns {Promise<Object>}
 */
function postOverpass (arg0_query) {
  //Convert from parameters
  let query = arg0_query;

  //Declare local instance variables.
  let payload = `data=${encodeURIComponent(query)}`;

  //Return statement
  return new Promise((resolve, reject) => {
    let req = https.request(OVERPASS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(payload),
        "User-Agent": "SVEA-HGIS-Fetcher/1.0"
      },
      timeout: 180000
    }, (arg0_res) => {
      let chunks = [];
      arg0_res.on("data", (arg0_c) => chunks.push(arg0_c));
      arg0_res.on("end", () => {
        let body = Buffer.concat(chunks).toString("utf8");
        if (arg0_res.statusCode !== 200) {
          reject(new Error(`Overpass HTTP ${arg0_res.statusCode}: ${body.slice(0, 300)}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(new Error(`Overpass JSON parse error: ${err.message}`));
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Overpass request timed out")));
    req.write(payload);
    req.end();
  });
}


/**
 * Pauses execution cleanly for rate-limiting between Overpass batches.
 * @alias magnetic.fetch_interwar_ww2_hgis.sleepMs
 * @param {number} arg0_ms
 * @returns {Promise<void>}
 */
function sleepMs (arg0_ms) {
  return new Promise((resolve) => setTimeout(resolve, arg0_ms));
}


/**
 * Stitches ordered or unordered OSM way node chains into closed coordinate rings.
 * @alias magnetic.fetch_interwar_ww2_hgis.stitchRings
 * @param {Array<Array<number>>} arg0_way_node_lists
 * @param {Map<number, Array<number>>} arg1_node_coords
 * @returns {Array<Array<Array<number>>>}
 */
function stitchRings (arg0_way_node_lists, arg1_node_coords) {
  //Convert from parameters
  let node_coords = arg1_node_coords;
  let way_lists = arg0_way_node_lists;

  //Declare local instance variables.
  let pool = [];
  let rings = [];

  for (let i = 0; i < way_lists.length; i++) {
    let nds = way_lists[i];
    if (!nds || nds.length < 2) continue;
    pool.push(nds.slice());
  }

  while (pool.length > 0) {
    let cur = pool.pop();
    let changed = true;
    while (changed && cur[0] !== cur[cur.length - 1]) {
      changed = false;
      let head = cur[0];
      let tail = cur[cur.length - 1];
      for (let i = 0; i < pool.length; i++) {
        let cand = pool[i];
        let c0 = cand[0];
        let c1 = cand[cand.length - 1];
        if (tail === c0) {
          cur = cur.concat(cand.slice(1));
          pool.splice(i, 1);
          changed = true;
          break;
        } else if (tail === c1) {
          cur = cur.concat(cand.slice(0, -1).reverse());
          pool.splice(i, 1);
          changed = true;
          break;
        } else if (head === c1) {
          cur = cand.slice(0, -1).concat(cur);
          pool.splice(i, 1);
          changed = true;
          break;
        } else if (head === c0) {
          cur = cand.slice(1).reverse().concat(cur);
          pool.splice(i, 1);
          changed = true;
          break;
        }
      }
    }

    let coords = [];
    for (let i = 0; i < cur.length; i++) {
      let pt = node_coords.get(cur[i]);
      if (pt) coords.push(pt);
    }
    if (coords.length >= 4) {
      let f = coords[0];
      let l = coords[coords.length - 1];
      if (f[0] !== l[0] || f[1] !== l[1]) coords.push([f[0], f[1]]);
      rings.push(coords);
    }
  }

  //Return statement
  return rings;
}


/**
 * Computes signed ring shoelace area for winding/nesting classification.
 * @alias magnetic.fetch_interwar_ww2_hgis.ringArea
 * @param {Array<Array<number>>} arg0_ring
 * @returns {number}
 */
function ringArea (arg0_ring) {
  let ring = arg0_ring;
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    s += ring[i][0]*ring[i + 1][1] - ring[i + 1][0]*ring[i][1];
  }
  //Return statement
  return Math.abs(s)*0.5;
}


/**
 * Checks whether point `[x, y]` lies inside linear ring.
 * @alias magnetic.fetch_interwar_ww2_hgis.pointInRing
 * @param {number} arg0_x
 * @param {number} arg1_y
 * @param {Array<Array<number>>} arg2_ring
 * @returns {boolean}
 */
function pointInRing (arg0_x, arg1_y, arg2_ring) {
  let x = arg0_x;
  let y = arg1_y;
  let ring = arg2_ring;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    let xi = ring[i][0];
    let yi = ring[i][1];
    let xj = ring[j][0];
    let yj = ring[j][1];
    if ((yi > y) !== (yj > y)) {
      let xint = xj + (y - yj)*(xi - xj)/(yj - yi);
      if (x < xint) inside = !inside;
    }
  }
  //Return statement
  return inside;
}


/**
 * Assembles one Overpass relation element into a validated GeoJSON Feature.
 * @alias magnetic.fetch_interwar_ww2_hgis.relationToFeature
 * @param {Object} arg0_rel
 * @param {Map<number, Array<number>>} arg1_ways
 * @param {Map<number, Array<number>>} arg2_nodes
 * @returns {Promise<Object|null>}
 */
async function relationToFeature (arg0_rel, arg1_ways, arg2_nodes) {
  //Convert from parameters
  let nodes = arg2_nodes;
  let rel = arg0_rel;
  let ways = arg1_ways;

  //Declare local instance variables.
  let inner_ways = [];
  let outer_ways = [];

  for (let i = 0; i < (rel.members || []).length; i++) {
    let m = rel.members[i];
    if (m.type !== "way") continue;
    let nds = ways.get(m.ref);
    if (!nds) continue;
    if (m.role === "inner") inner_ways.push(nds);
    else outer_ways.push(nds);
  }

  let outers = stitchRings(outer_ways, nodes);
  let inners = stitchRings(inner_ways, nodes);
  if (outers.length === 0) return null;

  outers.sort((arg0_a, arg1_b) => ringArea(arg1_b) - ringArea(arg0_a));
  let poly_coords = outers.map((arg0_r) => [arg0_r]);
  for (let i = 0; i < inners.length; i++) {
    let h_ring = inners[i];
    let hx = h_ring[0][0];
    let hy = h_ring[0][1];
    let assigned = false;
    for (let x = poly_coords.length - 1; x >= 0; x--) {
      if (pointInRing(hx, hy, poly_coords[x][0])) {
        poly_coords[x].push(h_ring);
        assigned = true;
        break;
      }
    }
    if (!assigned && poly_coords.length > 0) poly_coords[0].push(h_ring);
  }

  let raw_geom = (poly_coords.length === 1)
    ? { type: "Polygon", coordinates: poly_coords[0] }
    : { type: "MultiPolygon", coordinates: poly_coords };

  let valid_geom = await GeosFramework.buffer(raw_geom, 0);
  if (!valid_geom || (valid_geom.type !== "Polygon" && valid_geom.type !== "MultiPolygon")) {
    valid_geom = raw_geom;
  }

  let t = rel.tags || {};
  let props = {
    ohm_id: rel.id,
    name: t.name || "",
    name_en: t["name:en"] || "",
    name_de: t["name:de"] || "",
    admin_level: t.admin_level || "",
    start_date: t.start_date || "",
    end_date: t.end_date || "",
    wikidata: t.wikidata || ""
  };

  //Return statement
  return {
    type: "Feature",
    properties: props,
    geometry: valid_geom
  };
}


/**
 * Fetches a batched list of OHM relation IDs, stitches polygon geometry, and writes GeoJSON.
 * @alias magnetic.fetch_interwar_ww2_hgis.fetchRelationBatchToGeojson
 * @param {Array<number>} arg0_ids
 * @param {string} arg1_out_name
 * @returns {Promise<void>}
 */
async function fetchRelationBatchToGeojson (arg0_ids, arg1_out_name) {
  //Convert from parameters
  let ids = Array.from(new Set(arg0_ids)).sort((arg0_a, arg1_b) => arg0_a - arg1_b);
  let out_path = path.join(TARGET_DIR, arg1_out_name);

  if (fs.existsSync(out_path) && fs.statSync(out_path).size > 1024) {
    console.log(`[skip] ${arg1_out_name} already cached.`);
    return;
  }

  let features = [];
  let chunk_size = 25;

  for (let i = 0; i < ids.length; i += chunk_size) {
    let slice = ids.slice(i, i + chunk_size);
    let q = `[out:json][timeout:180];\n(\n  relation(id:${slice.join(",")});\n);\nout body;\n>;\nout skel qt;\n`;
    console.log(`[fetch] ${arg1_out_name}: batch ${Math.floor(i/chunk_size) + 1}/${Math.ceil(ids.length/chunk_size)} (${slice.length} rels)...`);

    let data = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        data = await postOverpass(q);
        break;
      } catch (err) {
        console.warn(`  attempt ${attempt} failed: ${err.message}`);
        await sleepMs(4000*attempt);
      }
    }
    if (!data || !data.elements) {
      throw new Error(`Failed Overpass batch for ${arg1_out_name}`);
    }

    let nodes = new Map();
    let ways = new Map();
    let rels = [];
    for (let x = 0; x < data.elements.length; x++) {
      let el = data.elements[x];
      if (el.type === "node") nodes.set(el.id, [Number(el.lon.toFixed(5)), Number(el.lat.toFixed(5))]);
      else if (el.type === "way") ways.set(el.id, el.nodes || []);
      else if (el.type === "relation") rels.push(el);
    }

    for (let x = 0; x < rels.length; x++) {
      let ft = await relationToFeature(rels[x], ways, nodes);
      if (ft) features.push(ft);
      else console.warn(`  [warn] empty/unstitchable relation ${rels[x].id} (${(rels[x].tags || {}).name || ""})`);
    }
    await sleepMs(2000);
  }

  fs.mkdirSync(TARGET_DIR, { recursive: true });
  fs.writeFileSync(out_path, JSON.stringify({
    type: "FeatureCollection",
    features: features
  }), "utf8");
  console.log(`[saved] ${arg1_out_name}: ${features.length} features -> ${out_path}`);
}


/**
 * Executes all OHM vector acquisitions for 1919-1946 MAGNETIC enrichment.
 * @alias magnetic.fetch_interwar_ww2_hgis.main
 * @returns {Promise<void>}
 */
async function main () {
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  await fetchRelationBatchToGeojson(DE_ADM1_IDS, "ohm_de_1919_1946_adm1.geojson");
  await fetchRelationBatchToGeojson(DE_ADM2_RB_IDS, "ohm_de_1919_1946_adm2_rb.geojson");
  await fetchRelationBatchToGeojson(OCCUPIED_AND_ALLIED_IDS, "ohm_occupied_europe_1939_1946.geojson");
  await fetchRelationBatchToGeojson(HU_RO_L5_IDS, "ohm_hu_ro_1919_1946.geojson");
  await fetchRelationBatchToGeojson(DE_KREISE_L6_IDS, "ohm_de_1919_1945_adm3_kreise.geojson");
  console.log("[fetch_interwar_ww2_hgis] All OHM acquisitions complete.");
}

if (require.main === module) {
  main().catch((arg0_err) => {
    console.error(arg0_err);
    process.exit(1);
  });
}

module.exports = {
  main: main
};

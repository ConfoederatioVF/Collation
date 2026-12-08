//Generates Hollinger union max land-area GeoPNG and disjoint multi-source palaeocoastline shelf owner map.
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");

let W = 4320;
let H = 2160;
let N = W*H;

let DOMAINS = [
  { code: 1, key: "CENTAUR_NA", mask: "histmap/1.data_raw/population_regional/CENTAUR/_shared/sites_northern_america/config/centaur_na_domain_mask.png" },
  { code: 2, key: "CENTAUR_HP", mask: "histmap/1.data_raw/population_regional/CENTAUR/_shared/sites_hawaii_polynesia/config/centaur_hp_domain_mask.png" },
  { code: 3, key: "POLARIS_RU", mask: "histmap/1.data_raw/population_regional/POLARIS/_shared/sites_ia_ras/config/polaris_russia_domain_mask.png" },
  { code: 4, key: "POLARIS_BU", mask: "histmap/1.data_raw/population_regional/POLARIS/_shared/sites_belarus_ukraine/config/polaris_bu_domain_mask.png" },
  { code: 5, key: "PRETA", mask: "histmap/1.data_raw/population_regional/PRETA/_shared/sites_preta_amazon_brazil/config/preta_domain_mask.png" },
  { code: 6, key: "JADE", mask: "histmap/1.data_raw/population_regional/JADE/_shared/sites_east_asia/config/jade_domain_mask.png" },
  { code: 7, key: "INDUS", mask: "histmap/1.data_raw/population_regional/INDUS/_shared/sites_indus_south_asia/config/indus_domain_mask.png" },
  { code: 8, key: "CASTLE", mask: "histmap/1.data_raw/population_regional/CASTLE/_shared/sites_korea_japan/config/castle_domain_mask.png" },
  { code: 9, key: "MANDALA", mask: "histmap/1.data_raw/population_regional/MANDALA/_shared/sites_mandala_southeast_asia/config/mandala_domain_mask.png" },
  { code: 10, key: "SARAY", mask: "histmap/1.data_raw/population_regional/SARAY/_shared/sites_saray_central_asia/config/saray_domain_mask.png" },
  { code: 11, key: "HANDBOOK", mask: "histmap/1.data_raw/population_regional/HANDBOOK/_shared/sites_handbook_mena/config/handbook_domain_mask.png" },
  { code: 12, key: "MAGNETIC", mask: "histmap/1.data_raw/population_regional/MAGNETIC/_shared/sites_magnetic_europe/config/magnetic_domain_mask.png" },
  { code: 13, key: "QUIPU", mask: "histmap/1.data_raw/population_regional/QUIPU/_shared/sites_quipu_andes_cone/config/quipu_domain_mask.png" },
  { code: 14, key: "JAGUAR", mask: "histmap/1.data_raw/population_regional/JAGUAR/_shared/sites_jaguar_mesoamerica/config/jaguar_domain_mask.png" },
  { code: 15, key: "AUSTRAL", mask: "histmap/1.data_raw/population_regional/AUSTRAL/_shared/sites_austral_oceania/config/austral_domain_mask.png" },
  { code: 16, key: "NICETHI", mask: "histmap/1.data_raw/population_regional/NICETHI/_shared/sites_nicethi_africa/config/nicethi_domain_mask.png" }
];

/**
 * Rebuilds `hollinger_max_la.png`, `hollinger_paleoshelf_owner.png`, and `hollinger_paleoshelf_manifest.json`.
 *
 * @param {Object} [arg0_options]
 *  @param {string} [arg0_options.root_dir]
 *
 * @returns {{ max_pos: number, summary: Array<Object> }}
 */
function buildHollingerPaleoshelfCache (arg0_options) {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {};

  //Declare local instance variables
  let root_dir = path.resolve(options.root_dir || path.resolve(__dirname, "../../../.."));
  let cache_dir = path.join(root_dir, "histmap/3.data_transform/population_Substrata.viscount/config");
  let holl_dir = path.join(root_dir, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
  let epoch_years = [-10000, -8000, -6000, -4000, -2000, 0, 1500, 1900, 2026];
  let max_la = new Float32Array(N);

  //Function body
  for (let y_i = 0; y_i < epoch_years.length; y_i++) {
    let fp = path.join(holl_dir, `land_area_${epoch_years[y_i]}.png`);
    if (!fs.existsSync(fp))
      throw new Error(`Missing Hollinger land_area file: ${fp}`);

    let png = PNG.sync.read(fs.readFileSync(fp));
    let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);

    for (let i = 0; i < N; i++) {
      let p4 = i*4;
      if ((png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2] | png.data[p4 + 3]) === 0) continue;
      let v = dv.getFloat32(p4, false);
      if (Number.isFinite(v) && v > max_la[i]) max_la[i] = v;
    }
  }

  let out_la = new PNG({ width: W, height: H, colorType: 6 });
  let dv_out = new DataView(out_la.data.buffer, out_la.data.byteOffset, out_la.data.byteLength);
  let max_pos = 0;
  for (let i = 0; i < N; i++) {
    if (max_la[i] > 0) {
      dv_out.setFloat32(i*4, max_la[i], false);
      max_pos++;
    }
  }
  fs.writeFileSync(path.join(cache_dir, "hollinger_max_la.png"), PNG.sync.write(out_la, { colorType: 6, deflateLevel: 6, filterType: 0 }));

  //Stamp base domain owners in precedence order + multi-source BFS over exposed shelf (max_la > 0)
  let added_by_code = {};
  let dcs = [0, 0, -1, 1, -1, 1, -1, 1];
  let dist = new Uint8Array(N).fill(255);
  let drs = [-1, 1, 0, 0, -1, -1, 1, 1];
  let manifest_map = {};
  let owner = new Uint8Array(N);
  let queue = [];

  for (let d = 0; d < DOMAINS.length; d++) {
    let dom = DOMAINS[d];
    let m_abs = path.resolve(root_dir, dom.mask);
    if (!fs.existsSync(m_abs))
      throw new Error(`Missing domain_mask_png: ${m_abs}`);

    manifest_map[dom.mask] = dom.code;
    let png = PNG.sync.read(fs.readFileSync(m_abs));
    for (let i = 0; i < N; i++) {
      let p4 = i*4;
      if (png.data[p4 + 3] > 0 && (png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2]) !== 0) {
        if (owner[i] === 0) {
          owner[i] = dom.code;
          dist[i] = 0;
          queue.push(i);
        }
      }
    }
  }

  let qh = 0;
  while (qh < queue.length) {
    let idx = queue[qh++];
    let d_curr = dist[idx];
    if (d_curr >= 35) continue;
    let r = Math.floor(idx/W);
    let c = idx % W;
    let o_curr = owner[idx];

    for (let k = 0; k < 8; k++) {
      let nr = r + drs[k];
      if (nr < 0 || nr >= H) continue;
      let lat = 90.0 - (nr + 0.5)*180.0/H;
      if (lat < -60.0) continue;
      let nc = (c + dcs[k] + W) % W;
      let nidx = nr*W + nc;

      if (owner[nidx] === 0 && max_la[nidx] > 0) {
        owner[nidx] = o_curr;
        dist[nidx] = d_curr + 1;
        queue.push(nidx);
        added_by_code[o_curr] = (added_by_code[o_curr] || 0) + 1;
      }
    }
  }

  let out_own = new PNG({ width: W, height: H, colorType: 6 });
  for (let i = 0; i < N; i++) {
    if (owner[i] > 0) {
      let p4 = i*4;
      out_own.data[p4] = owner[i];
      out_own.data[p4 + 3] = 255;
    }
  }
  fs.writeFileSync(path.join(cache_dir, "hollinger_paleoshelf_owner.png"), PNG.sync.write(out_own, { colorType: 6, deflateLevel: 6, filterType: 0 }));

  let summary = DOMAINS.map((d) => ({
    code: d.code,
    key: d.key,
    mask: d.mask,
    shelf_px_added: added_by_code[d.code] || 0
  }));
  fs.writeFileSync(path.join(cache_dir, "hollinger_paleoshelf_manifest.json"), JSON.stringify({
    generated_at_gmt0: new Date().toISOString(),
    max_la_positive_pixels: max_pos,
    masks: manifest_map,
    summary: summary
  }, null, 2));

  //Return statement
  return { max_pos, summary };
}

if (require.main === module) {
  console.log(JSON.stringify(buildHollingerPaleoshelfCache(), null, 2));
}

module.exports = { DOMAINS, buildHollingerPaleoshelfCache };

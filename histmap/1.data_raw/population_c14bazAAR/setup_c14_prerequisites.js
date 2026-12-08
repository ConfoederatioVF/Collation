//Import libraries
let fs = require("node:fs");
let path = require("node:path");
let { PNG } = require("pngjs");

/**
 * Downloads and parses IntCal20/SHCal20 calibration curve tables into JSON.
 * @alias c14bazAAR.downloadAndParseIntcal
 *
 * @param {string} arg0_url
 * @param {string} arg1_output_json_path
 */
async function downloadAndParseIntcal (arg0_url, arg1_output_json_path) {
  let url = arg0_url;
  let output_json_path = arg1_output_json_path;
  console.log(`Downloading calibration curve from ${url} ...`);
  let resp = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  let raw_text = await resp.text();

  let cal_bp = [];
  let c14_age = [];
  let sigma = [];
  let delta_14c = [];
  let delta_sigma = [];

  for (let raw_line of raw_text.split(/\r?\n/)) {
    let line = raw_line.trim();
    if (!line || line.startsWith("#")) continue;
    let parts = line.replace(/,/g, " ").split(/\s+/).filter(Boolean);
    if (parts.length < 3) continue;
    let cbp = Number(parts[0]);
    let c14 = Number(parts[1]);
    let sig = Number(parts[2]);
    if (!Number.isFinite(cbp) || !Number.isFinite(c14) || !Number.isFinite(sig)) continue;
    cal_bp.push(cbp);
    c14_age.push(c14);
    sigma.push(sig);
    if (parts.length >= 5) {
      let d14 = Number(parts[3]);
      let dsig = Number(parts[4]);
      if (Number.isFinite(d14) && Number.isFinite(dsig)) {
        delta_14c.push(d14);
        delta_sigma.push(dsig);
      }
    }
  }

  let curve_data = { c14_age: c14_age, cal_bp: cal_bp, sigma: sigma };
  if (delta_14c.length > 0) {
    curve_data.delta_14c = delta_14c;
    curve_data.delta_sigma = delta_sigma;
  }
  fs.mkdirSync(path.dirname(output_json_path), { recursive: true });
  fs.writeFileSync(output_json_path, JSON.stringify(curve_data), "utf8");
  console.log(`Saved ${cal_bp.length} calibration points to ${output_json_path}`);
}


/**
 * Rasterises a closed 2D integer polygon `[px, py][]` into an `Int32Array(width*height)` with value `val`.
 * @alias c14bazAAR.fillPolyInt32
 */
function fillPolyInt32 (arg0_img, arg1_width, arg2_height, arg3_pts, arg4_val) {
  let img = arg0_img;
  let width = arg1_width;
  let height = arg2_height;
  let pts = arg3_pts;
  let val = arg4_val;
  if (!pts || pts.length < 3) return;

  let min_y = height - 1;
  let max_y = 0;
  for (let i = 0; i < pts.length; i++) {
    let py = pts[i][1];
    if (py < min_y) min_y = py;
    if (py > max_y) max_y = py;
  }
  min_y = Math.max(0, min_y);
  max_y = Math.min(height - 1, max_y);

  //Rasterise edges with Bresenham so thin fingers/peninsulas match cv2.fillPoly boundary hits
  for (let i = 0; i < pts.length; i++) {
    let x0 = pts[i][0];
    let y0 = pts[i][1];
    let nxt = pts[(i + 1) % pts.length];
    let x1 = nxt[0];
    let y1 = nxt[1];
    let dx = Math.abs(x1 - x0);
    let dy = -Math.abs(y1 - y0);
    let sx = x0 < x1 ? 1 : -1;
    let sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let cx = x0, cy = y0;
    while (true) {
      if (cy >= 0 && cy < height && cx >= 0 && cx < width) img[cy*width + cx] = val;
      if (cx === x1 && cy === y1) break;
      let e2 = 2*err;
      if (e2 >= dy) { err += dy; cx += sx; }
      if (e2 <= dx) { err += dx; cy += sy; }
    }
  }

  for (let y = min_y; y <= max_y; y++) {
    let nodes = [];
    let j = pts.length - 1;
    for (let i = 0; i < pts.length; i++) {
      let xi = pts[i][0], yi = pts[i][1];
      let xj = pts[j][0], yj = pts[j][1];
      if ((yi < y && yj >= y) || (yj < y && yi >= y))
        nodes.push(xi + (y - yi)*(xj - xi)/(yj - yi));
      j = i;
    }
    nodes.sort((a, b) => a - b);
    for (let k = 0; k + 1 < nodes.length; k += 2) {
      let x_start = Math.max(0, Math.ceil(nodes[k]));
      let x_end = Math.min(width - 1, Math.floor(nodes[k + 1]));
      let row_off = y*width;
      for (let x = x_start; x <= x_end; x++) img[row_off + x] = val;
    }
  }
}


/**
 * Rasterises WMO basin GeoJSON polygons onto `4320x2160` int32 RGBA GeoPNG + metadata JSON.
 * @alias c14bazAAR.rasterizeWmoBb
 */
function rasterizeWmoBb (arg0_basins_geojson_path, arg1_output_png_path, arg2_output_meta_path) {
  let data = JSON.parse(fs.readFileSync(arg0_basins_geojson_path, "utf8"));
  let width = 4320;
  let height = 2160;
  let img = new Int32Array(width*height);
  let metadata = {};
  let features = data.features || [];
  console.log(`Processing ${features.length} watershed basin features ...`);

  let processPoly = (arg0_poly, arg1_wmobb) => {
    if (!arg0_poly || !arg0_poly[0]) return;
    let exterior = arg0_poly[0];
    let pts = [];
    for (let i = 0; i < exterior.length; i++) {
      let lon = exterior[i][0];
      let lat = exterior[i][1];
      let px = Math.max(0, Math.min(width - 1, Math.round((lon + 180.0)/360.0*width)));
      let py = Math.max(0, Math.min(height - 1, Math.round((90.0 - lat)/180.0*height)));
      pts.push([px, py]);
    }
    if (pts.length >= 3) fillPolyInt32(img, width, height, pts, arg1_wmobb);
  };

  for (let i = 0; i < features.length; i++) {
    let f = features[i];
    let props = f.properties || {};
    let wmobb = Number(props.WMOBB);
    metadata[String(wmobb)] = {
      basin: props.WMOBB_BASIN || "",
      name: props.WMOBB_NAME || "",
      objectid: Number(props.OBJECTID || 0),
      region: props.REGNAME || "",
      region_num: Number(props.REGNUMBER || 0),
      sub_area: Number(props.SUM_SUB_AREA || 0),
      subbasin: props.WMOBB_SUBBASIN || "",
      wmobb: wmobb
    };
    let geom = f.geometry || {};
    if (geom.type === "Polygon") processPoly(geom.coordinates, wmobb);
    else if (geom.type === "MultiPolygon") {
      for (let p = 0; p < geom.coordinates.length; p++) processPoly(geom.coordinates[p], wmobb);
    }
  }

  fs.mkdirSync(path.dirname(arg2_output_meta_path), { recursive: true });
  fs.writeFileSync(arg2_output_meta_path, JSON.stringify(metadata, null, 2), "utf8");

  let png = new PNG({ height: height, width: width });
  let u32 = new Uint32Array(img.buffer);
  for (let i = 0; i < u32.length; i++) {
    let v = u32[i];
    let o = i*4;
    png.data[o] = (v >>> 24) & 0xff;
    png.data[o + 1] = (v >>> 16) & 0xff;
    png.data[o + 2] = (v >>> 8) & 0xff;
    png.data[o + 3] = v & 0xff;
  }
  fs.mkdirSync(path.dirname(arg1_output_png_path), { recursive: true });
  fs.writeFileSync(arg1_output_png_path, PNG.sync.write(png));
  console.log(`Saved WMO basin raster to ${arg1_output_png_path}`);
}


/**
 * CLI entrypoint for IntCal/SHCal download and WMO basin rasterisation.
 * @alias c14bazAAR.setupPrerequisites
 */
async function main () {
  let base_dir = path.resolve(__dirname, "..", "..", "..");
  let config_dir = path.join(base_dir, "histmap", "2.data_cleaning", "population_c14bazAAR", "config");
  await downloadAndParseIntcal("https://intcal.org/curves/intcal20.14c", path.join(config_dir, "intcal20.json"));
  await downloadAndParseIntcal("https://intcal.org/curves/shcal20.14c", path.join(config_dir, "shcal20.json"));
  let basins_path = path.join(base_dir, "histmap", "1.data_raw", "watersheds_WMO", "wmobb_basins.json");
  rasterizeWmoBb(basins_path, path.join(config_dir, "wmobb_raster.png"), path.join(config_dir, "wmobb_metadata.json"));
  console.log("Prerequisites setup complete!");
}

module.exports = {
  downloadAndParseIntcal: downloadAndParseIntcal,
  fillPolyInt32: fillPolyInt32,
  main: main,
  rasterizeWmoBb: rasterizeWmoBb
};

if (require.main === module) {
  main().catch((e) => {
    console.error("[population_c14bazAAR/setup_c14_prerequisites] Failed:", e);
    process.exit(1);
  });
}

//Initialise functions
{
  if (!global.population_Stadester_regions) global.population_Stadester_regions = {};

  let _cached_index = null;
  let _deg_to_rad = Math.PI/180;

  /**
   * Builds a Y-strip accelerated edge index for a closed GeoJSON linear ring.
   * @alias population_Stadester_regions.buildRingIndex
   *
   * @param {Array<Array<number>>} arg0_ring
   * @param {number} [arg1_strip_deg=0.25]
   *
   * @returns {Object}
   */
  population_Stadester_regions.buildRingIndex = function (arg0_ring, arg1_strip_deg) {
    //Convert from parameters
    let ring = arg0_ring;
    let strip_deg = (arg1_strip_deg) ? arg1_strip_deg : 0.25;

    //Declare local instance variables
    let max_lat = -90;
    let max_lon = -180;
    let min_lat = 90;
    let min_lon = 180;
    let strips = new Map();

    //Guard clauses
    if (!Array.isArray(ring) || ring.length < 3) return null;

    //Function body
    for (let i = 0; i < ring.length; i++) {
      let lon = ring[i][0];
      let lat = ring[i][1];
      if (lat < min_lat) min_lat = lat;
      if (lat > max_lat) max_lat = lat;
      if (lon < min_lon) min_lon = lon;
      if (lon > max_lon) max_lon = lon;
    }

    for (let i = 0, x = ring.length - 1; i < ring.length; x = i++) {
      let ax = ring[x][0];
      let ay = ring[x][1];
      let bx = ring[i][0];
      let by = ring[i][1];
      if (ay === by) continue;

      let e_min_y = Math.min(ay, by);
      let e_max_y = Math.max(ay, by);
      let inv_dy = (bx - ax)/(by - ay);
      let s0 = Math.floor(e_min_y/strip_deg);
      let s1 = Math.floor(e_max_y/strip_deg);
      let edge_obj = { ax: ax, ay: ay, bx: bx, by: by, inv_dy: inv_dy };

      for (let s = s0; s <= s1; s++) {
        let bucket = strips.get(s);
        if (!bucket) {
          bucket = [];
          strips.set(s, bucket);
        }
        bucket.push(edge_obj);
      }
    }

    //Return statement
    return {
      max_lat: max_lat,
      max_lon: max_lon,
      min_lat: min_lat,
      min_lon: min_lon,
      strip_deg: strip_deg,
      strips: strips
    };
  };


  /**
   * Classifies a `[lat, lng]` coordinate into canonical `{ region, angel_region, clark_region, adm0, method }`.
   * Uses exact Natural Earth 10m Admin-0 polygon containment first, falling back to spherical
   * inverse-distance-weighted kNN-binning against densified coastline segments for coastal,
   * atoll, and palaeocoastline settlements currently offshore.
   * @alias population_Stadester_regions.classifyCoords
   *
   * @param {Array<number>} arg0_coords
   * @param {Object} [arg1_options]
   *
   * @returns {Object}
   */
  population_Stadester_regions.classifyCoords = function (arg0_coords, arg1_options) {
    //Convert from parameters
    let coords = arg0_coords;
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let index;
    let lat;
    let lng;

    //Guard clauses
    if (!Array.isArray(coords) || coords.length < 2) return null;
    lat = parseFloat(coords[0]);
    lng = parseFloat(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    //Function body
    lat = Math.min(90, Math.max(-90, lat));
    lng = ((((lng + 180)%360) + 360)%360) - 180;
    index = population_Stadester_regions.getIndex(options);

    let cell_lat = Math.min(89, Math.max(-90, Math.floor(lat)));
    let cell_lon = Math.min(179, Math.max(-180, Math.floor(lng)));
    let cell_key = (cell_lat + 90)*360 + (cell_lon + 180);
    let candidates = index.pip_grid.get(cell_key);

    if (candidates) {
      for (let i = 0; i < candidates.length; i++) {
        let poly = index.polygons[candidates[i]];
        if (population_Stadester_regions.pointInPolygon(lng, lat, poly)) {
          //Return statement
          return {
            adm0: poly.adm0,
            angel_region: poly.angel_region,
            clark_region: poly.clark_region,
            method: "pip",
            region: poly.region
          };
        }
      }
    }

    //Return statement
    return population_Stadester_regions.classifyKnnSpherical(lat, lng, index);
  };


  /**
   * Classifies an offshore coordinate via spherical kNN-binning against densified polygon
   * coastline segments, weighting the k closest distinct polygon hits by inverse squared
   * unit-sphere chord distance.
   * @alias population_Stadester_regions.classifyKnnSpherical
   *
   * @param {number} arg0_lat
   * @param {number} arg1_lng
   * @param {Object} arg2_index
   *
   * @returns {Object}
   */
  population_Stadester_regions.classifyKnnSpherical = function (arg0_lat, arg1_lng, arg2_index) {
    //Convert from parameters
    let lat = arg0_lat;
    let lng = arg1_lng;
    let index = arg2_index;

    //Declare local instance variables
    let best_per_poly = new Map();
    let cos_lat = Math.cos(lat*_deg_to_rad);
    let cell_lat = Math.min(89, Math.max(-90, Math.floor(lat)));
    let cell_lon = Math.min(179, Math.max(-180, Math.floor(lng)));
    let k = index.knn_k;
    let max_expand = 180;
    let qx = cos_lat*Math.cos(lng*_deg_to_rad);
    let qy = cos_lat*Math.sin(lng*_deg_to_rad);
    let qz = Math.sin(lat*_deg_to_rad);

    //Function body
    for (let step = 0; step <= max_expand; step++) {
      let min_la = Math.max(-90, cell_lat - step);
      let max_la = Math.min(89, cell_lat + step);

      for (let la = min_la; la <= max_la; la++) {
        let on_lat_edge = (la === cell_lat - step || la === cell_lat + step);
        let lo_span = (Math.abs(la) >= 85) ? 180 : Math.min(180, step);

        for (let d_lo = -lo_span; d_lo <= lo_span; d_lo++) {
          if (step > 0 && !on_lat_edge && d_lo !== -lo_span && d_lo !== lo_span) continue;
          let lo = ((((cell_lon + d_lo + 180)%360) + 360)%360) - 180;
          let seg_ids = index.seg_grid.get((la + 90)*360 + (lo + 180));
          if (!seg_ids) continue;

          for (let i = 0; i < seg_ids.length; i++) {
            let sid = seg_ids[i];
            let base = sid*6;
            let ax = index.seg_coords[base];
            let ay = index.seg_coords[base + 1];
            let az = index.seg_coords[base + 2];
            let bx = index.seg_coords[base + 3];
            let by = index.seg_coords[base + 4];
            let bz = index.seg_coords[base + 5];
            let d2 = population_Stadester_regions.pointToSegmentSq3d(qx, qy, qz, ax, ay, az, bx, by, bz);
            let poly_idx = index.seg_poly[sid];
            let prev = best_per_poly.get(poly_idx);
            if (prev === undefined || d2 < prev) best_per_poly.set(poly_idx, d2);
          }
        }
      }

      if (best_per_poly.size >= k && step >= 1) {
        let sorted_d2 = Array.from(best_per_poly.values()).sort(function (a, b) { return a - b; });
        let kth_d2 = sorted_d2[k - 1];
        let min_shell_rad = Math.max(0, (step - 1)*_deg_to_rad)*Math.max(0.05, cos_lat);
        let shell_chord2 = 4*Math.sin(min_shell_rad/2)*Math.sin(min_shell_rad/2);
        if (kth_d2 <= shell_chord2 || step >= 15) break;
      }
    }

    let entries = Array.from(best_per_poly.entries()).sort(function (a, b) { return a[1] - b[1]; });
    let top_entries = entries.slice(0, Math.min(k, entries.length));
    let angel_weights = {};
    let clark_weights = {};
    let region_weights = {};

    for (let i = 0; i < top_entries.length; i++) {
      let poly = index.polygons[top_entries[i][0]];
      let d2 = top_entries[i][1];
      let w = 1/(d2 + 1e-12);
      region_weights[poly.region] = (region_weights[poly.region] || 0) + w;
      angel_weights[poly.angel_region] = (angel_weights[poly.angel_region] || 0) + w;
      clark_weights[poly.clark_region] = (clark_weights[poly.clark_region] || 0) + w;
    }

    let pickMax = function (arg0_map) {
      let best_k = null;
      let best_v = -1;
      let keys = Object.keys(arg0_map);
      for (let i = 0; i < keys.length; i++) {
        if (arg0_map[keys[i]] > best_v) {
          best_v = arg0_map[keys[i]];
          best_k = keys[i];
        }
      }
      return best_k;
    };

    let nearest_poly = index.polygons[top_entries[0][0]];
    let nearest_km = 2*6371*Math.asin(Math.min(1, Math.sqrt(top_entries[0][1])/2));

    //Return statement
    return {
      adm0: nearest_poly.adm0,
      angel_region: pickMax(angel_weights),
      clark_region: pickMax(clark_weights),
      knn_nearest_km: Math.round(nearest_km*100)/100,
      method: "knn",
      region: pickMax(region_weights)
    };
  };


  /**
   * Builds and caches the GeoJSON Point-in-Polygon and spherical coastline kNN spatial index.
   * @alias population_Stadester_regions.getIndex
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Object}
   */
  population_Stadester_regions.getIndex = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Guard clauses
    if (_cached_index && !options.force_rebuild) return _cached_index;

    //Declare local instance variables
    let cfg_obj = population_Stadester_regions.loadMaskConfig(options);
    let fs_mod = (typeof fs !== "undefined") ? fs : require("fs");
    let geojson_path = population_Stadester_regions.resolveDataPath(options.geojson_path || cfg_obj.geojson_path);
    let gj = JSON.parse(fs_mod.readFileSync(geojson_path, "utf8"));
    let knn_k = cfg_obj.knn_k || 5;
    let max_seg_deg = cfg_obj.knn_max_segment_deg || 0.25;
    let pip_grid = new Map();
    let polygons = [];
    let seg_coords_list = [];
    let seg_grid = new Map();
    let seg_poly_list = [];
    let strip_deg = cfg_obj.y_strip_deg || 0.25;

    //Function body
    let addPolygon = function (arg0_poly_coords, arg1_adm0, arg2_part_idx) {
      let adm0 = arg1_adm0;
      let part_idx = arg2_part_idx;
      let poly_coords = arg0_poly_coords;
      let overrides = cfg_obj.multipart_overrides && cfg_obj.multipart_overrides[adm0];
      let meta = (overrides && overrides[String(part_idx)]) ? overrides[String(part_idx)] : cfg_obj.adm0_regions[adm0];
      if (!meta) return;

      let exterior = population_Stadester_regions.buildRingIndex(poly_coords[0], strip_deg);
      if (!exterior) return;

      let holes = [];
      for (let h = 1; h < poly_coords.length; h++) {
        let hole_idx = population_Stadester_regions.buildRingIndex(poly_coords[h], strip_deg);
        if (hole_idx) holes.push(hole_idx);
      }

      let poly_idx = polygons.length;
      polygons.push({
        adm0: adm0,
        angel_region: meta.angel_region,
        clark_region: meta.clark_region,
        exterior: exterior,
        holes: holes,
        part_idx: part_idx,
        region: meta.region
      });

      let la0 = Math.max(-90, Math.floor(exterior.min_lat));
      let la1 = Math.min(89, Math.floor(exterior.max_lat));
      let lo0 = Math.max(-180, Math.floor(exterior.min_lon));
      let lo1 = Math.min(179, Math.floor(exterior.max_lon));

      for (let la = la0; la <= la1; la++) {
        for (let lo = lo0; lo <= lo1; lo++) {
          let ck = (la + 90)*360 + (lo + 180);
          let arr = pip_grid.get(ck);
          if (!arr) {
            arr = [];
            pip_grid.set(ck, arr);
          }
          arr.push(poly_idx);
        }
      }

      let ring = poly_coords[0];
      for (let i = 0; i < ring.length - 1; i++) {
        let a_lon = ring[i][0];
        let a_lat = ring[i][1];
        let b_lon = ring[i + 1][0];
        let b_lat = ring[i + 1][1];
        let d_lon = b_lon - a_lon;
        let d_lat = b_lat - a_lat;
        let span = Math.max(Math.abs(d_lon), Math.abs(d_lat));
        if (span === 0) continue;
        if (Math.abs(d_lon) > 180) continue;

        let n_sub = Math.max(1, Math.ceil(span/max_seg_deg));
        for (let s = 0; s < n_sub; s++) {
          let t0 = s/n_sub;
          let t1 = (s + 1)/n_sub;
          let p0_lon = a_lon + d_lon*t0;
          let p0_lat = a_lat + d_lat*t0;
          let p1_lon = a_lon + d_lon*t1;
          let p1_lat = a_lat + d_lat*t1;

          let c0 = Math.cos(p0_lat*_deg_to_rad);
          let c1 = Math.cos(p1_lat*_deg_to_rad);
          let sid = seg_poly_list.length;
          seg_poly_list.push(poly_idx);
          seg_coords_list.push(
            c0*Math.cos(p0_lon*_deg_to_rad), c0*Math.sin(p0_lon*_deg_to_rad), Math.sin(p0_lat*_deg_to_rad),
            c1*Math.cos(p1_lon*_deg_to_rad), c1*Math.sin(p1_lon*_deg_to_rad), Math.sin(p1_lat*_deg_to_rad)
          );

          let mid_lat = Math.min(89, Math.max(-90, Math.floor((p0_lat + p1_lat)/2)));
          let mid_lon = Math.min(179, Math.max(-180, Math.floor((p0_lon + p1_lon)/2)));
          let sk = (mid_lat + 90)*360 + (mid_lon + 180);
          let s_arr = seg_grid.get(sk);
          if (!s_arr) {
            s_arr = [];
            seg_grid.set(sk, s_arr);
          }
          s_arr.push(sid);
        }
      }
    };

    for (let i = 0; i < gj.features.length; i++) {
      let feat = gj.features[i];
      let adm0 = feat.properties && feat.properties.ADM0_A3;
      let geom = feat.geometry;
      if (!adm0 || !geom) continue;

      if (geom.type === "Polygon") {
        addPolygon(geom.coordinates, adm0, 0);
      } else if (geom.type === "MultiPolygon") {
        for (let p = 0; p < geom.coordinates.length; p++)
          addPolygon(geom.coordinates[p], adm0, p);
      }
    }

    _cached_index = {
      knn_k: knn_k,
      pip_grid: pip_grid,
      polygons: polygons,
      seg_coords: new Float64Array(seg_coords_list),
      seg_grid: seg_grid,
      seg_poly: new Int32Array(seg_poly_list)
    };

    //Return statement
    return _cached_index;
  };


  /**
   * Loads the canonical `region_masks_config.json5` mapping table.
   * @alias population_Stadester_regions.loadMaskConfig
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Object}
   */
  population_Stadester_regions.loadMaskConfig = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let cfg_path;
    let fs_mod = (typeof fs !== "undefined") ? fs : require("fs");
    let json5_mod = (typeof JSON5 !== "undefined") ? JSON5 : require("json5");
    let path_mod = (typeof path !== "undefined") ? path : require("path");

    //Guard clauses
    if (!options.config_path && global.population_Stadester_config && global.population_Stadester_config.region_masks_config)
      return global.population_Stadester_config.region_masks_config;

    //Function body
    let candidates = [
      options.config_path || null,
      (typeof __dirname !== "undefined") ? path_mod.resolve(__dirname, "config", "region_masks_config.json5") : null,
      path_mod.resolve(process.cwd(), "histmap/2.data_cleaning/population_Stadester/config/region_masks_config.json5")
    ];
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i] && fs_mod.existsSync(candidates[i])) {
        cfg_path = candidates[i];
        break;
      }
    }

    if (!cfg_path) {
      console.error("[population_Stadester_regions] Missing region_masks_config.json5.");
      return { adm0_regions: {}, multipart_overrides: {} };
    }

    let parsed = json5_mod.parse(fs_mod.readFileSync(cfg_path, "utf8"));
    if (global.population_Stadester_config)
      global.population_Stadester_config.region_masks_config = parsed;

    //Return statement
    return parsed;
  };


  /**
   * Tests whether `(lng, lat)` lies inside a polygon (exterior ring minus holes).
   * @alias population_Stadester_regions.pointInPolygon
   *
   * @param {number} arg0_lng
   * @param {number} arg1_lat
   * @param {Object} arg2_poly
   *
   * @returns {boolean}
   */
  population_Stadester_regions.pointInPolygon = function (arg0_lng, arg1_lat, arg2_poly) {
    //Convert from parameters
    let lng = arg0_lng;
    let lat = arg1_lat;
    let poly = arg2_poly;

    //Guard clauses
    if (!population_Stadester_regions.pointInRing(lng, lat, poly.exterior)) return false;

    //Function body
    for (let i = 0; i < poly.holes.length; i++) {
      if (population_Stadester_regions.pointInRing(lng, lat, poly.holes[i])) return false;
    }

    //Return statement
    return true;
  };


  /**
   * Tests whether `(lng, lat)` lies inside an indexed linear ring via Y-strip ray casting.
   * @alias population_Stadester_regions.pointInRing
   *
   * @param {number} arg0_lng
   * @param {number} arg1_lat
   * @param {Object} arg2_ring_idx
   *
   * @returns {boolean}
   */
  population_Stadester_regions.pointInRing = function (arg0_lng, arg1_lat, arg2_ring_idx) {
    //Convert from parameters
    let lng = arg0_lng;
    let lat = arg1_lat;
    let ring_idx = arg2_ring_idx;

    //Guard clauses
    if (lat < ring_idx.min_lat || lat > ring_idx.max_lat || lng < ring_idx.min_lon || lng > ring_idx.max_lon)
      return false;

    //Declare local instance variables
    let edges = ring_idx.strips.get(Math.floor(lat/ring_idx.strip_deg));
    let inside = false;

    if (!edges) return false;

    //Function body
    for (let i = 0; i < edges.length; i++) {
      let e = edges[i];
      if ((e.ay > lat) !== (e.by > lat)) {
        let cross_x = e.ax + (lat - e.ay)*e.inv_dy;
        if (lng < cross_x) inside = !inside;
      }
    }

    //Return statement
    return inside;
  };


  /**
   * Computes squared Euclidean distance on the unit sphere from query point Q to segment AB.
   * @alias population_Stadester_regions.pointToSegmentSq3d
   *
   * @param {number} arg0_qx
   * @param {number} arg1_qy
   * @param {number} arg2_qz
   * @param {number} arg3_ax
   * @param {number} arg4_ay
   * @param {number} arg5_az
   * @param {number} arg6_bx
   * @param {number} arg7_by
   * @param {number} arg8_bz
   *
   * @returns {number}
   */
  population_Stadester_regions.pointToSegmentSq3d = function (arg0_qx, arg1_qy, arg2_qz, arg3_ax, arg4_ay, arg5_az, arg6_bx, arg7_by, arg8_bz) {
    //Convert from parameters
    let qx = arg0_qx;
    let qy = arg1_qy;
    let qz = arg2_qz;
    let ax = arg3_ax;
    let ay = arg4_ay;
    let az = arg5_az;
    let bx = arg6_bx;
    let by = arg7_by;
    let bz = arg8_bz;

    //Declare local instance variables
    let abx = bx - ax;
    let aby = by - ay;
    let abz = bz - az;
    let ab2 = abx*abx + aby*aby + abz*abz;
    let dx;
    let dy;
    let dz;
    let t = 0;

    //Function body
    if (ab2 > 0) {
      let dot = (qx - ax)*abx + (qy - ay)*aby + (qz - az)*abz;
      t = Math.min(1, Math.max(0, dot/ab2));
    }
    dx = qx - (ax + t*abx);
    dy = qy - (ay + t*aby);
    dz = qz - (az + t*abz);

    //Return statement
    return dx*dx + dy*dy + dz*dz;
  };


  /**
   * Resolves a repository-relative path against `__dirname` and `process.cwd()`.
   * @alias population_Stadester_regions.resolveDataPath
   *
   * @param {string} arg0_rel_path
   *
   * @returns {string}
   */
  population_Stadester_regions.resolveDataPath = function (arg0_rel_path) {
    //Convert from parameters
    let rel_path = arg0_rel_path;

    //Declare local instance variables
    let fs_mod = (typeof fs !== "undefined") ? fs : require("fs");
    let path_mod = (typeof path !== "undefined") ? path : require("path");

    //Guard clauses
    if (!rel_path) return "";
    if (path_mod.isAbsolute(rel_path) && fs_mod.existsSync(rel_path)) return rel_path;

    //Function body
    let candidates = [
      path_mod.resolve(process.cwd(), rel_path),
      (typeof __dirname !== "undefined") ? path_mod.resolve(__dirname, "..", "..", "..", rel_path) : null
    ];
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i] && fs_mod.existsSync(candidates[i])) return candidates[i];
    }

    //Return statement
    return path_mod.resolve(process.cwd(), rel_path);
  };
}

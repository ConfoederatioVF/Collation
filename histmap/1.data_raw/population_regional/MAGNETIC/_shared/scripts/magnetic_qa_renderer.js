//Import modules
let fs = require("node:fs");
let path = require("node:path");

let sharp = require("sharp");

let GRID_H = 2160;
let GRID_W = 4320;

let TAB20_PALETTE = [
  [31, 119, 180], [174, 199, 232], [255, 127, 14], [255, 187, 120],
  [44, 160, 44], [152, 223, 138], [214, 39, 40], [255, 152, 150],
  [148, 103, 189], [197, 176, 213], [140, 86, 75], [196, 156, 148],
  [227, 119, 194], [247, 182, 210], [127, 127, 127], [199, 199, 199],
  [188, 189, 34], [219, 219, 141], [23, 190, 207], [158, 218, 229]
];

let VIRIDIS_STOPS = [
  [68, 1, 84], [72, 40, 120], [62, 73, 137], [49, 104, 142],
  [38, 130, 142], [31, 158, 137], [53, 183, 121], [110, 206, 88],
  [181, 222, 43], [253, 231, 37]
];

//Initialise functions
{
  let magnetic_qa_renderer = {
    /**
     * Escapes XML special characters for crisp SVG labels.
     * @alias magnetic_qa_renderer.escapeXml
     *
     * @param {string} arg0_str
     *
     * @returns {string}
     */
    escapeXml (arg0_str) {
      //Convert from parameters
      let s = String(arg0_str || "");

      //Return statement
      return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
    },


    /**
     * Evaluates Viridis colourbar RGB at normalised fraction `t` in `[0, 1]`.
     * @alias magnetic_qa_renderer.interpolateViridis
     *
     * @param {number} arg0_t
     *
     * @returns {Array<number>}
     */
    interpolateViridis (arg0_t) {
      //Convert from parameters
      let t = Math.min(1.0, Math.max(0.0, Number(arg0_t)));

      //Declare local instance variables.
      let max_s = VIRIDIS_STOPS.length - 1;
      let pos = t*max_s;
      let lo = Math.min(max_s - 1, Math.floor(pos));
      let frac = pos - lo;
      let c0 = VIRIDIS_STOPS[lo];
      let c1 = VIRIDIS_STOPS[lo + 1];

      //Return statement
      return [
        Math.round(c0[0] + (c1[0] - c0[0])*frac),
        Math.round(c0[1] + (c1[1] - c0[1])*frac),
        Math.round(c0[2] + (c1[2] - c0[2])*frac)
      ];
    },


    /**
     * Renders fast composite QA PNG (`qa_magnetic_<yr>.png`) via sharp + SVG header.
     * @alias magnetic_qa_renderer.renderCompositeQaPng
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Array<Object>} arg1_units
     * @param {number} arg2_year
     * @param {string} arg3_out_path
     */
    async renderCompositeQaPng (arg0_id_grid, arg1_units, arg2_year, arg3_out_path) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let out_path = arg3_out_path;
      let units = arg1_units || [];
      let year = Number(arg2_year);

      //Declare local instance variables.
      let r0 = Math.floor((90.0 - 72.0)*12.0);
      let r1 = Math.floor((90.0 - 34.0)*12.0);
      let c0 = Math.floor((-26.0 + 180.0)*12.0);
      let c1 = Math.floor((36.0 + 180.0)*12.0);
      let cw = c1 - c0;
      let ch = r1 - r0;
      let rgb = Buffer.alloc(cw*ch*3);
      let n_enum = 0;

      for (let i = 0; i < units.length; i++) {
        if (units[i].population !== null && units[i].population !== undefined) n_enum++;
      }

      //Function body
      for (let rr = 0; rr < ch; rr++) {
        let src_off = (r0 + rr)*GRID_W + c0;
        let dst_off = rr*cw*3;

        for (let cc = 0; cc < cw; cc++) {
          let uid = id_grid[src_off + cc];
          let d = dst_off + cc*3;

          if (uid <= 0) {
            rgb[d] = 235;
            rgb[d + 1] = 240;
            rgb[d + 2] = 246;
          } else {
            let h = ((uid*2654435761) >>> 0);

            rgb[d] = 55 + (h % 170);
            rgb[d + 1] = 55 + ((h >> 8) % 170);
            rgb[d + 2] = 55 + ((h >> 16) % 170);
          }
        }
      }

      let target_w = 1040;
      let target_h = 640;
      let pad_x = 30;
      let top_h = 46;
      let map_buf = await sharp(rgb, { raw: { width: cw, height: ch, channels: 3 } })
        .resize(target_w, target_h, { fit: "fill", kernel: sharp.kernel.nearest })
        .png({ compressionLevel: 2 })
        .toBuffer();

      let full_w = target_w + 2*pad_x;
      let full_h = target_h + top_h + 24;
      let title = this.escapeXml(`MAGNETIC Sub-Admin QA (${year}) - ${units.length} units, ${n_enum} enumerated`);
      let svg_bg = Buffer.from(
        `<svg width="${full_w}" height="${full_h}">` +
        `<rect width="${full_w}" height="${full_h}" fill="#f7f9fc"/>` +
        `<text x="${full_w/2}" y="29" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="18" font-weight="600" fill="#18202c">${title}</text>` +
        `</svg>`
      );

      fs.mkdirSync(path.dirname(out_path), { recursive: true });
      await sharp(svg_bg)
        .composite([{ input: map_buf, left: pad_x, top: top_h }])
        .png({ compressionLevel: 3 })
        .toFile(out_path);
    },


    /**
     * Renders dual-panel per-level QA visual (`qa_adm<L>_<yr>.png`) with grey null shading & labels.
     * @alias magnetic_qa_renderer.renderDualPanelQaPng
     *
     * @param {number} arg0_year
     * @param {number} arg1_lvl
     * @param {Int32Array} arg2_id_grid
     * @param {Array<Object>} arg3_units
     * @param {Array<string>} arg4_sources
     * @param {string} arg5_out_path
     */
    async renderDualPanelQaPng (arg0_year, arg1_lvl, arg2_id_grid, arg3_units, arg4_sources, arg5_out_path) {
      //Convert from parameters
      let id_grid = arg2_id_grid;
      let lvl = Number(arg1_lvl);
      let out_path = arg5_out_path;
      let sources = arg4_sources || [];
      let units = arg3_units || [];
      let year = Number(arg0_year);

      //Declare local instance variables.
      let r0 = Math.floor((90.0 - 72.0)*12.0);
      let r1 = Math.floor((90.0 - 34.0)*12.0);
      let c0 = Math.floor((-26.0 + 180.0)*12.0);
      let c1 = Math.floor((36.0 + 180.0)*12.0);

      for (let r = 0; r < GRID_H; r++) {
        let row_off = r*GRID_W;

        for (let c = 0; c < GRID_W; c++) {
          if (id_grid[row_off + c] > 0) {
            if (r - 10 < r0) r0 = Math.max(0, r - 10);
            if (r + 11 > r1) r1 = Math.min(GRID_H, r + 11);
            if (c - 10 < c0) c0 = Math.max(0, c - 10);
            if (c + 11 > c1) c1 = Math.min(GRID_W, c + 11);
          }
        }
      }
      let cw = Math.max(10, c1 - c0);
      let ch = Math.max(10, r1 - r0);
      let max_uid = 0;

      for (let i = 0; i < units.length; i++) {
        if ((units[i].id | 0) > max_uid) max_uid = units[i].id | 0;
      }

      //Compute exact pixel areas and log10 densities
      let area_km2 = new Float64Array(max_uid + 1);
      let row_km2 = new Float64Array(GRID_H);

      for (let r = 0; r < GRID_H; r++) {
        let lat_rad = (90.0 - (r + 0.5)*(180.0/GRID_H))*(Math.PI/180.0);

        row_km2[r] = Math.max(0.01, Math.cos(lat_rad))*85.44;
      }
      for (let r = 0; r < GRID_H; r++) {
        let ro = r*GRID_W;
        let rk = row_km2[r];

        for (let c = 0; c < GRID_W; c++) {
          let uid = id_grid[ro + c];

          if (uid > 0 && uid <= max_uid) area_km2[uid] += rk;
        }
      }

      let total_pop = 0;
      let enum_count = 0;
      let null_count = 0;
      let dens_val = new Float64Array(max_uid + 1);
      let has_dens = new Uint8Array(max_uid + 1);
      let vmin = Infinity;
      let vmax = -Infinity;
      let name_by_id = {};
      let label_rank = [];

      for (let i = 0; i < units.length; i++) {
        let u = units[i];
        let uid = u.id | 0;

        name_by_id[uid] = String(u.name || uid);
        if (u.population !== null && u.population !== undefined && Number(u.population) > 0) {
          let pf = Number(u.population);

          total_pop += pf;
          enum_count++;
          if (area_km2[uid] > 0) {
            let lv = Math.log10(Math.max(1e-3, pf/area_km2[uid]));

            dens_val[uid] = lv;
            has_dens[uid] = 1;
            if (lv < vmin) vmin = lv;
            if (lv > vmax) vmax = lv;
          }
          label_rank.push({ uid: uid, score: pf });
        } else if (u.population === 0) {
          enum_count++;
          label_rank.push({ uid: uid, score: area_km2[uid] });
        } else {
          null_count++;
          label_rank.push({ uid: uid, score: area_km2[uid]*0.5 });
        }
      }
      if (!Number.isFinite(vmin)) {
        vmin = -2.0;
        vmax = 2.0;
      } else if (Math.abs(vmax - vmin) < 0.25) {
        vmin -= 0.5;
        vmax += 0.5;
      }
      let span = Math.max(1e-6, vmax - vmin);
      let d_rgb_lut = new Uint8Array((max_uid + 1)*3);

      for (let uid = 1; uid <= max_uid; uid++) {
        let off = uid*3;

        if (has_dens[uid]) {
          let col = this.interpolateViridis((dens_val[uid] - vmin)/span);

          d_rgb_lut[off] = col[0];
          d_rgb_lut[off + 1] = col[1];
          d_rgb_lut[off + 2] = col[2];
        } else {
          d_rgb_lut[off] = 199;
          d_rgb_lut[off + 1] = 199;
          d_rgb_lut[off + 2] = 199;
        }
      }

      let p0 = Buffer.alloc(cw*ch*3);
      let p1 = Buffer.alloc(cw*ch*3);
      let sum_x = new Float64Array(max_uid + 1);
      let sum_y = new Float64Array(max_uid + 1);
      let px_cnt_crop = new Int32Array(max_uid + 1);

      for (let rr = 0; rr < ch; rr++) {
        let gr = r0 + rr;
        let gro = gr*GRID_W;

        for (let cc = 0; cc < cw; cc++) {
          let gc = c0 + cc;
          let uid = id_grid[gro + gc];
          let d = (rr*cw + cc)*3;

          if (uid <= 0) {
            p0[d] = 232;
            p0[d + 1] = 238;
            p0[d + 2] = 246;
            p1[d] = 232;
            p1[d + 1] = 238;
            p1[d + 2] = 246;
          } else {
            let is_border = (cc + 1 < cw && id_grid[gro + gc + 1] > 0 && id_grid[gro + gc + 1] !== uid) ||
              (rr + 1 < ch && id_grid[(gr + 1)*GRID_W + gc] > 0 && id_grid[(gr + 1)*GRID_W + gc] !== uid);

            if (is_border) {
              p0[d] = 51;
              p0[d + 1] = 51;
              p0[d + 2] = 56;
              p1[d] = 51;
              p1[d + 1] = 51;
              p1[d + 2] = 56;
            } else {
              let tc = TAB20_PALETTE[uid % 20];

              p0[d] = tc[0];
              p0[d + 1] = tc[1];
              p0[d + 2] = tc[2];
              let loff = uid*3;

              p1[d] = d_rgb_lut[loff];
              p1[d + 1] = d_rgb_lut[loff + 1];
              p1[d + 2] = d_rgb_lut[loff + 2];
            }
            if (uid <= max_uid) {
              sum_x[uid] += cc;
              sum_y[uid] += rr;
              px_cnt_crop[uid]++;
            }
          }
        }
      }

      let mid_lat = 90.0 - (0.5*(r0 + r1))*(180.0/GRID_H);
      let px_aspect = 1.0/Math.max(0.32, Math.cos(mid_lat*(Math.PI/180.0)));
      let panel_w = 660;
      let panel_h = Math.min(820, Math.max(420, Math.round((panel_w/cw)*ch*px_aspect)));
      let sx = panel_w/cw;
      let sy = panel_h/ch;

      let buf0 = await sharp(p0, { raw: { width: cw, height: ch, channels: 3 } })
        .resize(panel_w, panel_h, { fit: "fill", kernel: sharp.kernel.nearest })
        .png({ compressionLevel: 2 })
        .toBuffer();
      let buf1 = await sharp(p1, { raw: { width: cw, height: ch, channels: 3 } })
        .resize(panel_w, panel_h, { fit: "fill", kernel: sharp.kernel.nearest })
        .png({ compressionLevel: 2 })
        .toBuffer();

      label_rank.sort(function (arg0_a, arg1_b) { return arg1_b.score - arg0_a.score; });
      let placed = [];
      let label_svg = "";
      let top_pad = 68;
      let left_x = 24;
      let right_x = left_x + panel_w + 26;
      let full_w = right_x + panel_w + 92;
      let full_h = top_pad + panel_h + 26;

      for (let i = 0; i < label_rank.length && placed.length < 9; i++) {
        let uid = label_rank[i].uid;

        if (px_cnt_crop[uid] <= 0) continue;
        let lx = left_x + (sum_x[uid]/px_cnt_crop[uid])*sx;
        let ly = top_pad + (sum_y[uid]/px_cnt_crop[uid])*sy;

        if (placed.some(function (arg0_p) { return Math.abs(arg0_p[0] - lx) < 92 && Math.abs(arg0_p[1] - ly) < 26; })) continue;
        placed.push([lx, ly]);
        let txt = this.escapeXml(name_by_id[uid].slice(0, 18));
        let bw = Math.max(46, txt.length*6.2 + 10);

        label_svg += `<rect x="${(lx - bw/2).toFixed(1)}" y="${(ly - 8).toFixed(1)}" width="${bw.toFixed(1)}" height="16" rx="3" fill="#ffffff" fill-opacity="0.82" stroke="#444444" stroke-width="0.6"/>` +
          `<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="10.5" fill="#111111">${txt}</text>`;
      }

      let cb_x = right_x + panel_w + 18;
      let cb_y = top_pad + 40;
      let cb_h = panel_h - 80;
      let src_str = this.escapeXml(sources.join(", ").slice(0, 105));
      let t_main = this.escapeXml(`MAGNETIC ADM${lvl} | ${year} | Sources: ${src_str}`);
      let t_left = this.escapeXml(`MAGNETIC ADM${lvl} ${year}: ${units.length} units (enum=${enum_count}, null=${null_count})`);
      let pop_fmt = Math.round(total_pop).toLocaleString("en-US");
      let t_right = this.escapeXml(`Log10 Density (pop=${pop_fmt}; grey=unenumerated)`);
      let grad_stops = "";

      for (let si = 0; si < VIRIDIS_STOPS.length; si++) {
        let rev = VIRIDIS_STOPS[VIRIDIS_STOPS.length - 1 - si];
        let pct = Math.round((si/(VIRIDIS_STOPS.length - 1))*100);

        grad_stops += `<stop offset="${pct}%" stop-color="rgb(${rev[0]},${rev[1]},${rev[2]})"/>`;
      }

      let svg_doc = Buffer.from(
        `<svg width="${full_w}" height="${full_h}">` +
        `<defs><linearGradient id="vg" x1="0" y1="0" x2="0" y2="1">${grad_stops}</linearGradient></defs>` +
        `<rect width="${full_w}" height="${full_h}" fill="#f7f9fc"/>` +
        `<text x="${full_w/2}" y="24" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="600" fill="#111827">${t_main}</text>` +
        `<text x="${left_x + panel_w/2}" y="52" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="600" fill="#1f2937">${t_left}</text>` +
        `<text x="${right_x + panel_w/2}" y="52" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="13" font-weight="600" fill="#1f2937">${t_right}</text>` +
        `<rect x="${cb_x}" y="${cb_y}" width="18" height="${cb_h}" fill="url(#vg)" stroke="#333333" stroke-width="0.8"/>` +
        `<text x="${cb_x + 24}" y="${cb_y + 10}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#1f2937">${vmax.toFixed(1)}</text>` +
        `<text x="${cb_x + 24}" y="${cb_y + cb_h/2 + 4}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#1f2937">${((vmin + vmax)/2).toFixed(1)}</text>` +
        `<text x="${cb_x + 24}" y="${cb_y + cb_h}" font-family="DejaVu Sans, Arial, sans-serif" font-size="11" fill="#1f2937">${vmin.toFixed(1)}</text>` +
        `</svg>`
      );

      let svg_labels = Buffer.from(`<svg width="${full_w}" height="${full_h}">${label_svg}</svg>`);

      fs.mkdirSync(path.dirname(out_path), { recursive: true });
      await sharp(svg_doc)
        .composite([
          { input: buf0, left: left_x, top: top_pad },
          { input: buf1, left: right_x, top: top_pad },
          { input: svg_labels, left: 0, top: 0 }
        ])
        .png({ compressionLevel: 3 })
        .toFile(out_path);
    },


    /**
     * Writes GeoPNG (`rgb24_big_endian`) and enriched metadata JSON for one year.
     * @alias magnetic_qa_renderer.writeRasterAndMeta
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Array<Object>} arg1_units
     * @param {Int32Array|null} arg2_px_counts
     * @param {string} arg3_png_path
     * @param {string} arg4_meta_path
     * @param {number} arg5_year
     * @param {number|null} arg6_adm_level
     * @param {boolean} arg7_write_png
     * @param {string|null} arg8_copy_png_from
     *
     * @returns {Promise<Object>}
     */
    async writeRasterAndMeta (
      arg0_id_grid,
      arg1_units,
      arg2_px_counts,
      arg3_png_path,
      arg4_meta_path,
      arg5_year,
      arg6_adm_level,
      arg7_write_png,
      arg8_copy_png_from
    ) {
      //Convert from parameters
      let adm_level = arg6_adm_level;
      let copy_from = arg8_copy_png_from;
      let id_grid = arg0_id_grid;
      let meta_path = arg4_meta_path;
      let png_path = arg3_png_path;
      let px_counts = arg2_px_counts;
      let units = arg1_units || [];
      let write_png = Boolean(arg7_write_png);
      let year = Number(arg5_year);

      //Declare local instance variables.
      let pix_n = GRID_H*GRID_W;

      //Function body
      fs.mkdirSync(path.dirname(png_path), { recursive: true });
      if (write_png) {
        let rgba = Buffer.alloc(pix_n*4);

        for (let i = 0; i < pix_n; i++) {
          let uid = id_grid[i];

          if (uid > 0) {
            let off = i*4;

            rgba[off] = (uid >> 16) & 255;
            rgba[off + 1] = (uid >> 8) & 255;
            rgba[off + 2] = uid & 255;
            rgba[off + 3] = 255;
          }
        }
        await sharp(rgba, { raw: { width: GRID_W, height: GRID_H, channels: 4 } })
          .png({ compressionLevel: 1 })
          .toFile(png_path);
      } else if (copy_from && copy_from !== png_path) {
        fs.copyFileSync(copy_from, png_path);
      }

      if (!px_counts) {
        let max_u = 0;

        for (let i = 0; i < pix_n; i++) {
          if (id_grid[i] > max_u) max_u = id_grid[i];
        }
        px_counts = new Int32Array(max_u + 1);
        for (let i = 0; i < pix_n; i++) {
          if (id_grid[i] > 0) px_counts[id_grid[i]]++;
        }
      }

      let clean_units = [];
      let src_set = new Set();

      for (let i = 0; i < units.length; i++) {
        let u = units[i];
        let uid = u.id | 0;
        let pc = (uid > 0 && uid < px_counts.length) ? px_counts[uid] : 0;

        if (pc === 0) continue;
        let src_s = String(u.source || "attested_hgis");

        src_set.add(src_s);
        let rec = {
          id: uid,
          code: String(u.entity_uid || uid),
          name: String(u.name || `Unit_${uid}`).replace(/\s+/g, " ").trim(),
          population: (u.population === null || u.population === undefined) ? null : Math.round(Number(u.population)*100)/100,
          source: src_s,
          source_year: year,
          border_source: String(u.border_source || "primary_hgis"),
          is_island: Boolean(u.is_island),
          is_city_state: Boolean(u.is_city_state),
          is_survey_border: Boolean(u.is_survey_border),
          historically_invariant_border: Boolean(u.historically_invariant_border),
          pixel_count: pc,
          adm_level: Number(adm_level !== null && adm_level !== undefined ? adm_level : (u.adm_level || 1)),
          entity_uid: u.entity_uid || "",
          population_reliability: u.population_reliability || (u.population !== null && u.population !== undefined ? "scholarly_estimate" : "unenumerated"),
          enumeration_source: u.enumeration_source || src_s,
          enumeration_year: year,
          enumeration_method: u.enumeration_method || (u.population !== null && u.population !== undefined ? "direct_primary_tabulation" : "unenumerated_boundaries_only")
        };

        if (u.parent_unit_name) rec.parent_unit_name = String(u.parent_unit_name);
        if (u.uncertainty_pct !== null && u.uncertainty_pct !== undefined) rec.uncertainty_pct = Number(u.uncertainty_pct);
        clean_units.push(rec);
      }

      let meta = {
        schema_version: "3.0_attested_subadmin",
        encoding: "rgb24_big_endian",
        region: "MAGNETIC",
        year: year,
        sources: Array.from(src_set).sort(),
        unit_count: clean_units.length,
        units: clean_units
      };

      if (adm_level !== null && adm_level !== undefined) meta.adm_level = Number(adm_level);
      fs.writeFileSync(meta_path, JSON.stringify(meta, null, 2), "utf8");

      //Return statement
      return { clean_units: clean_units, sources: meta.sources };
    }
  };

  module.exports = { magnetic_qa_renderer: magnetic_qa_renderer };
}

//Import modules
let fs = require("fs");
let path = require("path");
let sharp = require("sharp");
let { viscount_adm123_qa_check } = require("./viscount_adm123_qa_check");
let { viscount_audit_utils } = require("./viscount_audit_utils");

//Initialise functions
{
  let areal_masks_auditor = {
    /**
     * Audits a full project areal-masks manifest plus HGIS provenance, HYDE `subadmin_hgis` coverage,
     * and Pass-2 separate `mask_auditor` sign-off.
     * @alias areal_masks_auditor.auditManifest
     *
     * @param {string} arg0_manifest_path
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async auditManifest (arg0_manifest_path, arg1_options) {
      //Convert from parameters
      let manifest_path = path.resolve(arg0_manifest_path);
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let errors = [];
      let manifest_dir = path.dirname(manifest_path);
      let project_dir = (path.basename(manifest_dir).toLowerCase() === "manifests") ? path.dirname(manifest_dir) : manifest_dir;
      let per_mask = [];
      let svea_root = viscount_audit_utils.findSveaRoot(manifest_path);
      let profiles = viscount_audit_utils.loadSkillProfiles(svea_root);
      let hgis_policy = (profiles && profiles.hgis_policy) ? profiles.hgis_policy : {};
      let proj_key = viscount_audit_utils.resolveProjectKey(manifest_path, svea_root);
      let proj_def = (proj_key && profiles.macro_region_defaults) ? (profiles.macro_region_defaults[proj_key] || {}) : {};
      let warnings = [];

      //Function body
      let data = viscount_audit_utils.loadJsonOrJson5(manifest_path);
      let has_micro_islands = Boolean(
        options.has_micro_islands ||
        proj_def.has_micro_islands ||
        (data.geography_profile && data.geography_profile.has_micro_islands)
      );

      //Collect mask definitions from standard Viscount manifest keys
      let raw_items = [];
      let list_keys = ["specialist_masks", "masks", "chapter_masks", "areal_masks"];
      for (let i = 0; i < list_keys.length; i++) {
        let v = data[list_keys[i]];
        if (Array.isArray(v)) {
          for (let x = 0; x < v.length; x++) raw_items.push(v[x]);
        } else if (v && typeof v === "object") {
          let ks = Object.keys(v);
          for (let x = 0; x < ks.length; x++)
            if (v[ks[x]] && typeof v[ks[x]] === "object") raw_items.push(Object.assign({ id: ks[x] }, v[ks[x]]));
        }
      }

      if (raw_items.length === 0) {
        let found = viscount_audit_utils.walkFiles(project_dir, function (arg0_p, arg1_n) {
          return /_areal_mask\.png$/i.test(arg1_n);
        });
        for (let i = 0; i < found.length; i++)
          raw_items.push({ path: found[i] });
      }

      //Build modern Admin-0 edge map once for pre-1945 modern-border leakage checks
      let ne_edge_grid = this.buildModernBorderEdgeGrid(svea_root);

      let seen_paths = new Set();
      for (let i = 0; i < raw_items.length; i++) {
        let item = raw_items[i];
        if (!item || typeof item !== "object") continue;
        let rel_p = item.mask_png || item.mask_path || item.path || item.file || "";
        if (!rel_p) continue;
        let abs_p = path.isAbsolute(rel_p) ? rel_p :
          (fs.existsSync(path.join(project_dir, rel_p)) ? path.join(project_dir, rel_p) :
            (fs.existsSync(path.join(manifest_dir, rel_p)) ? path.join(manifest_dir, rel_p) :
              (svea_root ? path.join(svea_root, rel_p) : path.resolve(project_dir, rel_p))));
        if (seen_paths.has(abs_p)) continue;
        seen_paths.add(abs_p);

        let dom = Array.isArray(item.domain) ? item.domain :
          (Array.isArray(item.years) ? item.years : null);
        let end_yr = (dom && dom.length >= 2) ? Number(dom[1]) : 9999;
        let is_admin1 = Boolean(item.is_admin1 || (Number.isFinite(end_yr) && end_yr >= 1945));

        let res = await this.auditSingleMask(abs_p, {
          domain: dom,
          has_micro_islands: has_micro_islands,
          hgis_policy: hgis_policy,
          is_admin1: is_admin1,
          ne_edge_grid: ne_edge_grid,
          render_overlays: Boolean(options.render_overlays)
        });
        errors.push(...res.errors);
        warnings.push(...res.warnings);
        per_mask.push(Object.assign({ file: path.basename(abs_p), domain: dom }, res.stats));
      }

      //1. Scan project _shared scripts & manifests for banned HGIS sources (EU4/Vic2/aourednik)
      this.auditBannedHgisSources(project_dir, hgis_policy, errors);

      //2. Audit subadmin HYDE overlapping window coverage & historical validity
      let subadmin_stats = await this.auditSubadminHgisWindows(project_dir, hgis_policy, errors, warnings, options, ne_edge_grid);

      //3. Enforce Pass-2 separate mask_auditor sign-off when required
      let signoff_ok = this.auditSeparateAuditorSignoff(project_dir, per_mask, Boolean(options.require_auditor_signoff), errors, warnings);

      //Return statement
      return {
        errors: errors,
        has_micro_islands: has_micro_islands,
        mask_count: per_mask.length,
        per_mask: per_mask,
        project: proj_key || "UNKNOWN",
        signoff_ok: signoff_ok,
        subadmin_stats: subadmin_stats,
        warnings: warnings
      };
    },

    /**
     * Scans project scripts and HGIS manifests for banned videogame maps or aourednik historical-basemaps.
     * @alias areal_masks_auditor.auditBannedHgisSources
     *
     * @param {string} arg0_project_dir
     * @param {Object} arg1_policy
     * @param {Array<string>} arg2_errors
     */
    auditBannedHgisSources (arg0_project_dir, arg1_policy, arg2_errors) {
      //Convert from parameters
      let errors = arg2_errors;
      let policy = arg1_policy || {};
      let project_dir = arg0_project_dir;

      //Declare local instance variables
      let banned = Array.isArray(policy.banned_hgis_sources) ? policy.banned_hgis_sources :
        ["eu4", "vic2", "victoria2", "ck2", "ck3", "hoi4", "paradox", "aourednik", "historical-basemaps"];
      let shared_dir = path.join(project_dir, "_shared");

      //Guard clauses
      if (!fs.existsSync(shared_dir)) return;

      //Function body
      let files = viscount_audit_utils.walkFiles(shared_dir, function (arg0_p, arg1_n) {
        return /\.(?:py|js|json5)$/i.test(arg1_n) && !/summary_cache|enumerations/i.test(arg1_n);
      });
      for (let i = 0; i < files.length; i++) {
        let fp = files[i];
        let stat = fs.statSync(fp);
        if (stat.size > 2*1024*1024) continue;
        let txt = fs.readFileSync(fp, "utf8");
        let lines = txt.split(/\r?\n/);
        for (let ln_i = 0; ln_i < lines.length; ln_i++) {
          let line = lines[ln_i];
          if (/^\s*(?:#|\/\/|\*)/.test(line)) continue;
          if (/ban|forbid|exclude|reject|skip|never/i.test(line)) continue;
          let low = line.toLowerCase();
          for (let b = 0; b < banned.length; b++) {
            let tok = String(banned[b] || "").toLowerCase();
            if (!tok) continue;
            let re = new RegExp(`(?:^|[^a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`, "i");
            if (re.test(low)) {
              errors.push(`[BANNED_HGIS] ${path.relative(project_dir, fp)}:${ln_i + 1} references banned source "${tok}" (use OHM + academic HGIS or atlas_dejure.naissance).`);
              break;
            }
          }
        }
      }
    },

    /**
     * Verifies `_shared/mask_audit_signoff.json` signed by a strictly separate Pass-2 `mask_auditor`.
     * @alias areal_masks_auditor.auditSeparateAuditorSignoff
     *
     * @param {string} arg0_project_dir
     * @param {Array<Object>} arg1_per_mask
     * @param {boolean} arg2_required
     * @param {Array<string>} arg3_errors
     * @param {Array<string>} arg4_warnings
     *
     * @returns {boolean}
     */
    auditSeparateAuditorSignoff (arg0_project_dir, arg1_per_mask, arg2_required, arg3_errors, arg4_warnings) {
      //Convert from parameters
      let errors = arg3_errors;
      let per_mask = Array.isArray(arg1_per_mask) ? arg1_per_mask : [];
      let project_dir = arg0_project_dir;
      let required = Boolean(arg2_required);
      let warnings = arg4_warnings;

      //Declare local instance variables
      let man_signoff = path.join(project_dir, "manifests/mask_audit_signoff.json");
      let signoff_path = fs.existsSync(man_signoff) ? man_signoff : path.join(project_dir, "_shared/mask_audit_signoff.json");

      //Guard clauses
      if (!fs.existsSync(signoff_path)) {
        if (required)
          errors.push(`[PASS2_AUDITOR] Missing required separate Pass-2 mask auditor sign-off: ${signoff_path}`);
        else
          warnings.push(`Separate Pass-2 mask auditor sign-off not yet present (${signoff_path}).`);
        return false;
      }

      //Function body
      let obj = viscount_audit_utils.loadJsonOrJson5(signoff_path);
      let pass2_count = Number(obj.pass2_subagents_used || 0);
      if (pass2_count > 2)
        errors.push(`[PASS2_CAP] Pass-2 mask population used ${pass2_count} subagents (> hard cap of 2).`);
      if (!obj.verified_by_separate_auditor || !obj.auditor_role || obj.auditor_role === obj.builder_role)
        errors.push("[PASS2_AUDITOR] mask_audit_signoff.json must confirm strictly separate mask_builder and read-only mask_auditor roles.");

      let crops = Array.isArray(obj.inspected_crops) ? obj.inspected_crops : [];
      let seen_notes = new Set();
      let dup_notes = 0;
      for (let i = 0; i < crops.length; i++) {
        let note = String((crops[i] && crops[i].notes) || "").trim();
        if (note.length < 40)
          errors.push(`[PASS2_AUDITOR] Crop entry ${i + 1} has insufficient audit notes (< 40 chars).`);
        else if (seen_notes.has(note))
          dup_notes++;
        else
          seen_notes.add(note);
      }
      if (dup_notes > 0)
        errors.push(`[PASS2_AUDITOR] ${dup_notes} duplicate/copy-pasted crop audit notes detected in mask_audit_signoff.json.`);
      if (required && crops.length < Math.min(per_mask.length, 1))
        errors.push(`[PASS2_AUDITOR] mask_audit_signoff.json lists only ${crops.length} inspected crops.`);

      //Return statement
      return errors.length === 0;
    },

    /**
     * Audits a single `4320x2160` areal mask PNG for starvation, synthetic boxes, scanlines,
     * straight-line cuts, pre-1945 modern-border leakage, vector companion presence, and settlement containment.
     * @alias areal_masks_auditor.auditSingleMask
     *
     * @param {string} arg0_mask_path
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async auditSingleMask (arg0_mask_path, arg1_options) {
      //Convert from parameters
      let mask_path = arg0_mask_path;
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let errors = [];
      let has_micro_islands = Boolean(options.has_micro_islands);
      let is_admin1 = Boolean(options.is_admin1);
      let policy = options.hgis_policy || {};
      let warnings = [];

      //Guard clauses
      if (!fs.existsSync(mask_path))
        return { errors: [`Missing mask PNG: ${mask_path}`], stats: { active_px: 0 }, warnings: warnings };

      //Function body
      let png = viscount_audit_utils.decodeRgbaPng(mask_path);
      let buf = png.data;
      let h = png.height;
      let w = png.width;
      let valid = new Uint8Array(w*h);

      let active_px = 0;
      let min_r = h;
      let max_r = -1;
      let min_c = w;
      let max_c = -1;
      let rgb_counts = new Map();
      let rgb_bounds = new Map();

      for (let r = 0; r < h; r++) {
        let row_off = r*w;
        for (let c = 0; c < w; c++) {
          let idx = row_off + c;
          let p4 = idx*4;
          let a = buf[p4 + 3];
          let rv = buf[p4];
          let gv = buf[p4 + 1];
          let bv = buf[p4 + 2];
          if (a > 0 && (rv + gv + bv) > 0) {
            valid[idx] = 1;
            active_px++;
            if (r < min_r) min_r = r;
            if (r > max_r) max_r = r;
            if (c < min_c) min_c = c;
            if (c > max_c) max_c = c;
            let ck = (rv << 16) | (gv << 8) | bv;
            rgb_counts.set(ck, (rgb_counts.get(ck) || 0) + 1);
            let bnd = rgb_bounds.get(ck);
            if (!bnd) {
              rgb_bounds.set(ck, [r, r, c, c]);
            } else {
              if (r < bnd[0]) bnd[0] = r;
              if (r > bnd[1]) bnd[1] = r;
              if (c < bnd[2]) bnd[2] = c;
              if (c > bnd[3]) bnd[3] = c;
            }
          }
        }
      }

      if (active_px === 0)
        return { errors: [`Areal mask ${path.basename(mask_path)} contains 0 active pixels.`], stats: { active_px: 0 }, warnings: warnings };

      let bbox_area = (max_r - min_r + 1)*(max_c - min_c + 1);
      let bbox_fill = active_px/Math.max(1, bbox_area);
      let is_micro_sheet = has_micro_islands && active_px < 1500;
      if (active_px >= 100 && !is_micro_sheet && !is_admin1 && bbox_fill > 0.96) {
        errors.push(
          `[GEOMETRY] Mask ${path.basename(mask_path)} has rectangular box fill ratio ${bbox_fill.toFixed(3)} (> 0.96); ` +
          "masks must follow watersheds, OHM/academic HGIS polygons or real GIS layers."
        );
      }

      //Scanline artefact detection (alternating empty rows strictly between populated rows)
      let scanline_gaps = 0;
      for (let r = min_r + 1; r < max_r; r++) {
        let row_cnt = 0;
        let prev_cnt = 0;
        let next_cnt = 0;
        for (let c = min_c; c <= max_c; c++) {
          if (valid[r*w + c]) row_cnt++;
          if (valid[(r - 1)*w + c]) prev_cnt++;
          if (valid[(r + 1)*w + c]) next_cnt++;
        }
        if (row_cnt === 0 && prev_cnt >= 15 && next_cnt >= 15) scanline_gaps++;
      }
      if (scanline_gaps >= 2)
        errors.push(`[TOPOLOGY_SCANLINE] Mask ${path.basename(mask_path)} exhibits ${scanline_gaps} horizontal scanline gap row(s).`);

      //Interior sliver check & pre-1945 modern border edge correlation
      let sliver_min_px = Number(policy.sliver_min_px) || 4;
      let tiny_sliver_colors = 0;
      rgb_counts.forEach(function (arg0_cnt) {
        if (arg0_cnt > 0 && arg0_cnt < sliver_min_px) tiny_sliver_colors++;
      });
      if (tiny_sliver_colors >= 6)
        warnings.push(`[TOPOLOGY_SLIVER] Mask ${path.basename(mask_path)} contains ${tiny_sliver_colors} micro-sliver colour fragments (< ${sliver_min_px} px).`);

      let modern_border_iou = 0.0;
      if (!is_admin1 && options.ne_edge_grid && active_px >= 400) {
        let mask_int_edges = 0;
        let overlap_edges = 0;
        let ne_edges = options.ne_edge_grid;
        for (let r = Math.max(1, min_r); r < Math.min(h - 1, max_r); r++) {
          let row_off = r*w;
          for (let c = Math.max(1, min_c); c < Math.min(w - 1, max_c); c++) {
            let idx = row_off + c;
            if (!valid[idx]) continue;
            let p4 = idx*4;
            let cur_c = (buf[p4] << 16) | (buf[p4 + 1] << 8) | buf[p4 + 2];
            let r_idx = idx + 1;
            let d_idx = idx + w;
            let is_int_edge = false;
            if (valid[r_idx]) {
              let rp4 = r_idx*4;
              if (((buf[rp4] << 16) | (buf[rp4 + 1] << 8) | buf[rp4 + 2]) !== cur_c) is_int_edge = true;
            }
            if (!is_int_edge && valid[d_idx]) {
              let dp4 = d_idx*4;
              if (((buf[dp4] << 16) | (buf[dp4 + 1] << 8) | buf[dp4 + 2]) !== cur_c) is_int_edge = true;
            }
            if (is_int_edge) {
              mask_int_edges++;
              if (ne_edges[idx] || ne_edges[idx - 1] || ne_edges[idx + 1] || ne_edges[idx - w] || ne_edges[idx + w])
                overlap_edges++;
            }
          }
        }
        if (mask_int_edges >= 120) {
          modern_border_iou = overlap_edges/mask_int_edges;
          let max_iou = Number(policy.max_modern_border_edge_iou_pre1945) || 0.62;
          if (modern_border_iou > max_iou) {
            warnings.push(
              `[MODERN_BORDER_LEAK] Pre-1945 mask ${path.basename(mask_path)} shares ${(modern_border_iou*100).toFixed(1)}% of interior edges with modern 2025 Admin-0 borders (> ${(max_iou*100).toFixed(0)}%); confirm optically via Pass-2 mask_auditor.`
            );
          }
        }
      }

      //Sibling JSON5 RGB sub-region starvation & box check
      let cfg_path = mask_path.replace(/_areal_mask\.png$/i, ".json5");
      let zero_rgb_regions = [];
      if (fs.existsSync(cfg_path)) {
        let cfg = viscount_audit_utils.loadJsonOrJson5(cfg_path);
        let sub_list = [];
        let sub_keys = ["regions", "subregions", "sub_regions", "zones"];
        for (let i = 0; i < sub_keys.length; i++) {
          let vk = cfg[sub_keys[i]];
          if (Array.isArray(vk)) { sub_list = vk; break; }
          if (vk && typeof vk === "object") {
            let ks = Object.keys(vk);
            for (let x = 0; x < ks.length; x++)
              if (vk[ks[x]] && typeof vk[ks[x]] === "object") sub_list.push(Object.assign({ id: ks[x] }, vk[ks[x]]));
            break;
          }
        }
        for (let i = 0; i < sub_list.length; i++) {
          let sub = sub_list[i];
          if (!sub || typeof sub !== "object") continue;
          let rgb = sub.rgb || sub.color || sub.colour;
          if (Array.isArray(rgb) && rgb.length >= 3) {
            let ck = ((Number(rgb[0]) & 255) << 16) | ((Number(rgb[1]) & 255) << 8) | (Number(rgb[2]) & 255);
            let cnt = rgb_counts.get(ck) || 0;
            if (cnt === 0) {
              zero_rgb_regions.push(sub.id || sub.name || JSON.stringify(rgb));
            } else if (cnt >= 150 && !is_micro_sheet && !is_admin1) {
              let bnd = rgb_bounds.get(ck);
              let sub_fill = cnt/Math.max(1, (bnd[1] - bnd[0] + 1)*(bnd[3] - bnd[2] + 1));
              if (sub_fill > 0.92)
                errors.push(`[GEOMETRY] Sub-region "${sub.id || rgb}" in ${path.basename(mask_path)} has synthetic box fill ratio ${sub_fill.toFixed(3)} (> 0.92).`);
            }
          }
        }
        if (zero_rgb_regions.length > 0)
          errors.push(`[STARVATION] Sub-region(s) declared in ${path.basename(cfg_path)} have 0 pixels: ${zero_rgb_regions.slice(0, 5).join(", ")}`);
      }

      //Sibling settlements containment & optional fast sharp bbox crop overlay
      let sett_path = mask_path.replace(/_areal_mask\.png$/i, "_settlements.json");
      let inside_count = 0;
      let total_setts = 0;
      let pts_render = [];
      if (fs.existsSync(sett_path)) {
        let sdata = viscount_audit_utils.loadJsonOrJson5(sett_path);
        let rows = Array.isArray(sdata) ? sdata : Object.values(sdata || {});
        let rad = has_micro_islands ? 5 : 2;
        for (let i = 0; i < rows.length; i++) {
          let c = rows[i];
          if (!c || !Array.isArray(c.coords) || c.coords.length < 2) continue;
          let lat = Number(c.coords[0]);
          let lon = Number(c.coords[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
          total_setts++;
          let r = Math.min(h - 1, Math.max(0, Math.floor((90.0 - lat)*h/180.0)));
          let col = Math.min(w - 1, Math.max(0, Math.floor((lon + 180.0)*w/360.0)));
          let hit = false;
          for (let dr = -rad; dr <= rad && !hit; dr++) {
            let rr = r + dr;
            if (rr < 0 || rr >= h) continue;
            for (let dc = -rad; dc <= rad; dc++) {
              let cc = col + dc;
              if (cc >= 0 && cc < w && valid[rr*w + cc]) { hit = true; break; }
            }
          }
          if (hit) inside_count++;
          if (options.render_overlays) pts_render.push({ col: col, hit: hit, row: r });
        }
        if (total_setts > 0 && inside_count === 0)
          errors.push(`[CONTAINMENT] 0/${total_setts} settlements fall inside ${path.basename(mask_path)}.`);
      }

      if (options.render_overlays) {
        let ov_dir = path.join(path.dirname(mask_path), "overlays_qa");
        let stem = path.basename(mask_path).replace(/_areal_mask\.png$/i, "");
        await this.renderBboxOverlayCrop(mask_path, [min_r, max_r, min_c, max_c], pts_render, path.join(ov_dir, `verify_${stem}_overlay.png`));
      }

      //Return statement
      return {
        errors: errors,
        stats: {
          active_px: active_px,
          bbox_fill: Number(bbox_fill.toFixed(4)),
          inside_settlements: inside_count,
          modern_border_edge_overlap: Number(modern_border_iou.toFixed(4)),
          scanline_gaps: scanline_gaps,
          total_settlements: total_setts
        },
        warnings: warnings
      };
    },

    /**
     * Checks `subadmin_hgis` HYDE window coverage (`-10000..2026`), contemporaneous HGIS provenance,
     * pre-1945 modern-border leakage, sliver spikes, placeholders, visual QA PNGs, and separate auditor sign-off.
     * @alias areal_masks_auditor.auditSubadminHgisWindows
     *
     * @param {string} arg0_project_dir
     * @param {Object} arg1_policy
     * @param {Array<string>} arg2_errors
     * @param {Array<string>} arg3_warnings
     * @param {Object} [arg4_options]
     * @param {Uint8Array|null} [arg5_ne_edge_grid]
     *
     * @returns {Promise<Object>}
     */
    async auditSubadminHgisWindows (arg0_project_dir, arg1_policy, arg2_errors, arg3_warnings, arg4_options, arg5_ne_edge_grid) {
      //Convert from parameters
      let errors = arg2_errors;
      let ne_edge_grid = arg5_ne_edge_grid || null;
      let options = arg4_options || {};
      let policy = arg1_policy || {};
      let project_dir = arg0_project_dir;
      let warnings = arg3_warnings;

      //Declare local instance variables
      let audit_subadmin = Boolean(options.audit_subadmin || options.require_subadmin_hyde || options.require_subadmin_signoff);
      let banned_sources = Array.isArray(policy.banned_hgis_sources) ? policy.banned_hgis_sources :
        ["eu4", "vic2", "victoria2", "ck2", "ck3", "hoi4", "paradox", "aourednik", "historical-basemaps", "nunn_murdock", "hydrobasins_l6"];
      let proj_key = path.basename(project_dir).toUpperCase();
      let sub_dir = path.join(project_dir, "_shared/subadmin");
      let rdir = path.join(sub_dir, "rasters");

      //Guard clauses
      if (!fs.existsSync(rdir)) {
        if (audit_subadmin)
          errors.push(`[SUBADMIN_MISSING] Missing required subadmin rasters directory: ${rdir}`);
        return { present: false, raster_count: 0 };
      }

      //Function body
      let files = fs.readdirSync(rdir).filter(function (arg0_f) { return /^subadmin_id_-?\d+\.png$/i.test(arg0_f); });
      let yrs = new Set();
      for (let i = 0; i < files.length; i++) {
        let m = files[i].match(/^subadmin_id_(-?\d+)\.png$/i);
        if (m) yrs.add(Number(m[1]));
      }

      let skipped_path = path.join(sub_dir, "subadmin_skipped_years.json");
      let skipped_map = new Map();
      if (fs.existsSync(skipped_path)) {
        let sk_raw = viscount_audit_utils.loadJsonOrJson5(skipped_path);
        let sk_list = Array.isArray(sk_raw) ? sk_raw : (Array.isArray(sk_raw && sk_raw.skipped_years) ? sk_raw.skipped_years : []);
        for (let i = 0; i < sk_list.length; i++) {
          let row = sk_list[i];
          if (row && Number.isFinite(Number(row.year))) {
            skipped_map.set(Number(row.year), {
              allow_interior_gap: Boolean(row.allow_interior_gap),
              reason: String(row.reason || "").trim()
            });
          }
        }
      }

      let sorted_pre = Array.from(yrs).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let min_present_yr = sorted_pre.length > 0 ? sorted_pre[0] : 9999;
      let max_present_yr = sorted_pre.length > 0 ? sorted_pre[sorted_pre.length - 1] : -99999;
      let interior_gaps = [];
      let missing = [];
      let pushMissingIfUnjustified = function (arg0_y) {
        if (yrs.has(arg0_y)) return;
        let sk_row = skipped_map.get(arg0_y);
        let reason = sk_row ? sk_row.reason : "";
        let is_interior = (arg0_y > min_present_yr && arg0_y < max_present_yr);
        if (is_interior && policy.forbid_interior_century_gaps !== false) {
          if (!(sk_row && sk_row.allow_interior_gap && reason.length >= 40)) {
            interior_gaps.push(arg0_y);
            return;
          }
        }
        if (policy.allow_skip_pre_state_years !== false && reason.length >= 15) return;
        missing.push(arg0_y);
      };

      if (audit_subadmin) {
        for (let y = -10000; y <= Number(policy.hyde_centennial_end || 1700); y += 100) pushMissingIfUnjustified(y);
      } else {
        for (let y = 1500; y <= Number(policy.hyde_centennial_end || 1700); y += 100) pushMissingIfUnjustified(y);
      }
      for (let y = 1710; y <= Number(policy.hyde_decennial_end || 1950); y += 10) pushMissingIfUnjustified(y);
      let ann_start = Number(policy.hyde_annual_start || 1951);
      let ann_end = Number(policy.hyde_annual_end || 2026);
      for (let y = ann_start; y <= ann_end; y++) pushMissingIfUnjustified(y);

      if (interior_gaps.length > 0) {
        let msg = `[SUBADMIN_INTERIOR_YEAR_GAP] Unjustified interior HYDE gap(s) between ${min_present_yr} and ${max_present_yr}: ${interior_gaps.slice(0, 12).join(", ")}`;
        if (audit_subadmin) errors.push(msg);
        else warnings.push(msg);
      }
      if (missing.length > 0) {
        let msg = `[SUBADMIN_HYDE] Missing ${missing.length} required/unjustified HYDE subadmin_id_<year>.png raster(s): ${missing.slice(0, 10).join(", ")}`;
        if (audit_subadmin) errors.push(msg);
        else warnings.push(msg);
      }

      if (!audit_subadmin)
        return { missing_count: missing.length, present: true, raster_count: files.length, skipped_count: skipped_map.size };

      //Validate QA visual PNGs directory, century/decade coverage, plot geometry/deadspace, and separate read-only auditor sign-off
      let qa_dir = path.join(sub_dir, "qa_visuals");
      let qa_pngs = fs.existsSync(qa_dir) ?
        fs.readdirSync(qa_dir).filter(function (arg0_f) { return /\.png$/i.test(arg0_f); }) : [];
      if (policy.require_subadmin_visual_qa_pngs !== false && yrs.size > 0 && qa_pngs.length === 0)
        errors.push(`[SUBADMIN_QA_PNG] Missing visual QA renders in ${qa_dir}.`);

      let qa_yrs = new Set();
      for (let q = 0; q < qa_pngs.length; q++) {
        if (/contact/i.test(qa_pngs[q])) continue;
        let qm = qa_pngs[q].match(/(-?\d+)/);
        if (qm) qa_yrs.add(Number(qm[1]));
      }
      let missing_qa_yrs = [];
      for (let i = 0; i < sorted_pre.length; i++) {
        let yq = sorted_pre[i];
        let need_cen = (policy.require_qa_every_attested_century !== false && yq <= 1700);
        let need_dec = (policy.require_qa_every_decade_1710_1950 !== false && yq >= 1710 && yq <= 1950 && yq % 10 === 0);
        if ((need_cen || need_dec) && !qa_yrs.has(yq))
          missing_qa_yrs.push(yq);
      }
      if (missing_qa_yrs.length > 0)
        errors.push(`[SUBADMIN_QA_YEAR_GAP] Missing qa_visuals renders for ${missing_qa_yrs.length} attested century/decade year(s): ${missing_qa_yrs.slice(0, 12).join(", ")}`);

      let max_qa_aspect = Number(policy.max_qa_aspect_ratio || 3.0);
      let max_qa_white = Number(policy.max_qa_white_deadspace_ratio || 0.72);
      let min_qa_long = Number(policy.min_qa_long_edge_px || 900);
      let min_qa_short = Number(policy.min_qa_short_edge_px || 420);
      for (let q = 0; q < qa_pngs.length; q++) {
        let qp = path.join(qa_dir, qa_pngs[q]);
        try {
          let qraw = await sharp(qp).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          let qw = qraw.info.width;
          let qh = qraw.info.height;
          let qbuf = qraw.data;
          let q_long = Math.max(qw, qh);
          let q_short = Math.min(qw, qh);
          let q_aspect = q_long/Math.max(1, q_short);
          let white_px = 0;
          let total_qpx = qw*qh;
          for (let p = 0; p < total_qpx; p++) {
            let off = p*3;
            if (qbuf[off] >= 250 && qbuf[off + 1] >= 250 && qbuf[off + 2] >= 250) white_px++;
          }
          let white_ratio = white_px/Math.max(1, total_qpx);
          if (q_long < min_qa_long || q_short < min_qa_short || q_aspect > max_qa_aspect || white_ratio > max_qa_white) {
            errors.push(
              `[SUBADMIN_QA_DISTORTED] QA visual ${qa_pngs[q]} failed clarity check (${qw}x${qh}, aspect=${q_aspect.toFixed(2)}, white=${(white_ratio*100).toFixed(1)}%).`
            );
          }
        } catch (err) {
          errors.push(`[SUBADMIN_QA_DISTORTED] Failed reading QA visual ${qa_pngs[q]}: ${err.message}`);
        }
      }

      //Validate split rasters/adm{1,2,3}/ and qa_visuals/adm{1,2,3}/ when present (non-breaking if absent)
      let has_split_dirs = [1, 2, 3].some(function (arg0_l) {
        return fs.existsSync(path.join(rdir, `adm${arg0_l}`));
      });
      if (has_split_dirs) {
        let lvl_chk = viscount_adm123_qa_check.verifyPerLevelRastersAndQa(proj_key, sub_dir, { require_labelled_vector: false });
        if (!lvl_chk.ok) {
          for (let ei = 0; ei < lvl_chk.errors.length; ei++)
            errors.push(`[SUBADMIN_LEVEL_QA] ${lvl_chk.errors[ei]}`);
        }
        for (let lvl = 1; lvl <= 3; lvl++) {
          let r_lvl = path.join(rdir, `adm${lvl}`);
          let q_lvl = path.join(qa_dir, `adm${lvl}`);
          if (fs.existsSync(r_lvl)) {
            let l_files = fs.readdirSync(r_lvl);
            let l_re = new RegExp(`^subadmin_adm${lvl}_id_(-?\\d+)\\.png$`, "i");
            for (let li = 0; li < l_files.length; li++) {
              let lm = l_files[li].match(l_re);
              if (!lm) continue;
              let lyr = lm[1];
              let mpath = path.join(r_lvl, `subadmin_adm${lvl}_meta_${lyr}.json`);
              if (!fs.existsSync(mpath)) continue;
              let lmeta = viscount_audit_utils.loadJsonOrJson5(mpath);
              if (Number(lmeta.adm_level) !== lvl)
                errors.push(`[SUBADMIN_LEVEL_META] ${mpath} has adm_level=${lmeta.adm_level} (expected ${lvl}).`);
              if (lmeta.encoding !== "rgb24_big_endian")
                errors.push(`[SUBADMIN_LEVEL_META] ${mpath} has invalid encoding="${lmeta.encoding}".`);
              let lunits = Array.isArray(lmeta.units) ? lmeta.units : [];
              if (lunits.length === 0)
                errors.push(`[SUBADMIN_LEVEL_META] ${mpath} has 0 units.`);
            }
          }
          if (fs.existsSync(q_lvl)) {
            let ql_pngs = fs.readdirSync(q_lvl).filter(function (arg0_f) { return /\.png$/i.test(arg0_f); });
            for (let qi = 0; qi < ql_pngs.length; qi++) {
              let q_fn = ql_pngs[qi];
              if (!/^qa_adm\d+_-?\d+\.png$/i.test(q_fn)) continue;
              let q_full = path.join(q_lvl, q_fn);
              try {
                let qm = await sharp(q_full).metadata();
                if (!qm || !qm.width || !qm.height || qm.width < 600 || qm.height < 300)
                  errors.push(`[SUBADMIN_LEVEL_QA] Individual QA plot ${q_fn} (${qm?.width}x${qm?.height}) too small.`);
              } catch (err) {
                errors.push(`[SUBADMIN_LEVEL_QA] Failed reading individual QA plot ${q_fn}: ${err.message}`);
              }
            }
          }
        }
      }

      let signoff_path = path.join(sub_dir, "subadmin_audit_signoff.json");
      if (options.require_subadmin_signoff) {
        if (!fs.existsSync(signoff_path)) {
          errors.push(`[SUBADMIN_AUDITOR] Missing required subadmin auditor sign-off: ${signoff_path}`);
        } else {
          let so = viscount_audit_utils.loadJsonOrJson5(signoff_path);
          let insp = Array.isArray(so.inspected_visual_pngs) ? so.inspected_visual_pngs : [];
          if (so.status !== "APPROVED" || !so.verified_by_separate_auditor || !so.auditor_role || so.auditor_role === so.worker_role || !so.auditor_conv_id || so.auditor_conv_id === "PENDING_AUDITOR" || so.auditor_conv_id === so.worker_conv_id)
            errors.push("[SUBADMIN_AUDITOR] subadmin_audit_signoff.json must confirm APPROVED status from a strictly separate non-placeholder read-only auditor.");
          if (so.schema_version !== "8.0_harbinger_vlm")
            errors.push(`[SUBADMIN_AUDITOR] Stale pre-8.0 subadmin_audit_signoff.json (${so.schema_version || "missing"}) is invalid under Protocol 8.0 zero-grandfathering re-audit.`);
          if (so.schema_version === "8.0_harbinger_vlm" && Array.isArray(so.traced_overlays) && so.traced_overlays.length > 0) {
            if (!Array.isArray(so.inspected_overlay_pngs) || so.inspected_overlay_pngs.length === 0)
              errors.push("[SUBADMIN_AUDITOR] 8.0_harbinger_vlm sign-off must record inspected_overlay_pngs for all plate-traced/SVG eras.");
            for (let oi = 0; oi < so.traced_overlays.length; oi++) {
              let ov_e = so.traced_overlays[oi] || {};
              let straight_only = Boolean(ov_e.survey_straight_only);
              if (!straight_only && Number(ov_e.hr_scale || 1) < 2)
                errors.push(`[SUBADMIN_AUDITOR] 8.0_harbinger_vlm overlay year=${ov_e.year} fails hr_scale>=2.`);
              if (Number(ov_e.simplify_tol_deg || 0) > 0.0008)
                errors.push(`[SUBADMIN_AUDITOR] 8.0_harbinger_vlm overlay year=${ov_e.year} exceeds simplify_tol_deg <= 0.0008 (${ov_e.simplify_tol_deg}).`);
              if (!straight_only && ov_e.native_resolution_normalised === false)
                errors.push(`[SUBADMIN_AUDITOR] 8.0_harbinger_vlm overlay year=${ov_e.year} is not native-resolution normalised.`);
              if (!straight_only && (!ov_e.blind_overlay_png || !fs.existsSync(String(ov_e.blind_overlay_png))))
                errors.push(`[SUBADMIN_AUDITOR] 8.0_harbinger_vlm overlay year=${ov_e.year} missing blind_overlay_png.`);
              if (!straight_only && (!ov_e.zoom_crops_png || !fs.existsSync(String(ov_e.zoom_crops_png))))
                errors.push(`[SUBADMIN_AUDITOR] 8.0_harbinger_vlm overlay year=${ov_e.year} missing zoom_crops_png.`);
              if (Number(ov_e.sovereign_collapse_count || 0) > 0)
                errors.push(`[SUBADMIN_SOVEREIGN_COLLAPSE] 8.0_harbinger_vlm overlay year=${ov_e.year} collapsed ${ov_e.sovereign_collapse_count} unit(s) into sovereign/compound blobs.`);
              if (ov_e.report_path && fs.existsSync(String(ov_e.report_path))) {
                try {
                  let rj = viscount_audit_utils.loadJsonOrJson5(String(ov_e.report_path));
                  let rf = Array.isArray(rj && rj.fail_reasons) ? rj.fail_reasons : [];
                  if (Number((rj && rj.sovereign_collapse_count) || 0) > 0 || rf.includes("SUBADMIN_SOVEREIGN_COLLAPSE"))
                    errors.push(`[SUBADMIN_SOVEREIGN_COLLAPSE] Trace report ${ov_e.report_path} flagged collapsed sovereign/compound polygons.`);
                } catch (_err) {}
              }
            }
          }
          let manifest_p = path.join(sub_dir, "plate_manifest.json5");
          if (fs.existsSync(manifest_p)) {
            try {
              let pman = viscount_audit_utils.loadJsonOrJson5(manifest_p);
              let plist = Array.isArray(pman && pman.plates) ? pman.plates : (Array.isArray(pman && pman.eras) ? pman.eras : []);
              for (let pi = 0; pi < plist.length; pi++) {
                let pe = plist[pi] || {};
                if (pe.acquisition_tier === "raster_traced" && pe.hgis_and_svg_checked_unavailable !== true)
                  errors.push(`[SUBADMIN_ACQUISITION_TIER] plate_manifest entry #${pi + 1} (${pe.plate_id || pe.year || "?"}) uses raster_traced without hgis_and_svg_checked_unavailable: true.`);
              }
            } catch (merr) {
              errors.push(`[SUBADMIN_ACQUISITION_TIER] Failed parsing plate_manifest.json5: ${merr.message}`);
            }
          }
          if (insp.length === 0)
            errors.push("[SUBADMIN_AUDITOR] subadmin_audit_signoff.json must record inspected_visual_pngs with non-empty notes.");
          let seen_so_notes = new Set();
          for (let i = 0; i < insp.length; i++) {
            let item = insp[i] || {};
            let ntxt = String(item.notes || "").trim();
            let png_ref = String(item.file || item.path || "").trim();
            if (ntxt.length < 30)
              errors.push(`[SUBADMIN_AUDITOR] Inspected visual note #${i + 1} is shorter than 30 chars.`);
            else if (seen_so_notes.has(ntxt))
              errors.push(`[SUBADMIN_AUDITOR] Duplicate visual inspection note in subadmin_audit_signoff.json.`);
            seen_so_notes.add(ntxt);
            if (!png_ref || (!fs.existsSync(png_ref) && !fs.existsSync(path.join(qa_dir, path.basename(png_ref)))))
              errors.push(`[SUBADMIN_AUDITOR] Listed QA PNG does not exist on disk: ${png_ref}`);
          }
        }
      }

      //Scan region _shared/*subadmin*.py build scripts for active Voronoi/KDTree border synthesis or banned atlas_dejure
      let svea_root_p = viscount_audit_utils.findSveaRoot(project_dir);
      let shared_root = path.join(project_dir, "_shared");
      let py_scripts = fs.existsSync(shared_root) ? viscount_audit_utils.walkFiles(shared_root, function (arg0_p, arg1_n) {
        if (arg0_p.includes("__pycache__") || arg0_p.includes("raw_sources") || arg0_p.includes("ohm_cache")) return false;
        return /subadmin.*\.py$/i.test(arg1_n);
      }) : [];
      if (policy.forbid_voronoi_subadmin !== false) {
        let vor_rx = /(?:scipy\.spatial\.Voronoi|\bVoronoi\s*\(|\bcKDTree\s*\(|\bKDTree\s*\(|\bvoronoi_|\bThiessen\b|return_indices\s*=\s*True)/;
        for (let s_i = 0; s_i < py_scripts.length; s_i++) {
          let s_lines = fs.readFileSync(py_scripts[s_i], "utf8").split(/\r?\n/);
          for (let ln = 0; ln < s_lines.length; ln++) {
            let trimmed = s_lines[ln].trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            if (vor_rx.test(trimmed)) {
              errors.push(`[SUBADMIN_VORONOI] Active script ${path.basename(py_scripts[s_i])}:L${ln + 1} invokes Voronoi/KDTree border synthesis.`);
              break;
            }
          }
        }
      }
      if (policy.forbid_atlas_dejure_subadmin !== false) {
        for (let s_i = 0; s_i < py_scripts.length; s_i++) {
          let s_lines = fs.readFileSync(py_scripts[s_i], "utf8").split(/\r?\n/);
          for (let ln = 0; ln < s_lines.length; ln++) {
            let trimmed = s_lines[ln].trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            if (/ban|forbid|exclude|reject|skip|never/i.test(trimmed)) continue;
            if (/\batlas_dejure\b/i.test(trimmed)) {
              errors.push(`[SUBADMIN_DEJURE] Active script ${path.basename(py_scripts[s_i])}:L${ln + 1} references banned atlas_dejure layer.`);
              break;
            }
          }
        }
      }

      //Inspect every non-skipped year metadata + paired PNG raster
      let domain_grid = this.buildProjectDomainGrid(project_dir, svea_root_p);
      let land_grid = await this.buildLandGrid(svea_root_p);
      let peer_cfg = (policy.dynamic_frontier_peers && policy.dynamic_frontier_peers[proj_key]) ? policy.dynamic_frontier_peers[proj_key] : null;
      let peer_domain_grid = null;
      if (peer_cfg && Array.isArray(peer_cfg.allowed_peers) && peer_cfg.allowed_peers.length > 0 && svea_root_p) {
        peer_domain_grid = new Uint8Array(4320*2160);
        if (domain_grid) peer_domain_grid.set(domain_grid);
        for (let pi = 0; pi < peer_cfg.allowed_peers.length; pi++) {
          let pk = String(peer_cfg.allowed_peers[pi] || "").toUpperCase();
          let pdir = path.join(path.dirname(project_dir), pk);
          let pgrid = this.buildProjectDomainGrid(pdir, svea_root_p);
          if (pgrid) {
            for (let px = 0; px < 4320*2160; px++)
              if (pgrid[px]) peer_domain_grid[px] = 1;
          }
        }
      }
      let sorted_yrs = Array.from(yrs).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let kiepert_cutoff = Number(policy.forbid_cross_era_kiepert_after_year || 650);
      let max_axis_cut = Number(policy.max_collinear_straight_edge_px || policy.max_axis_aligned_cut_px || 22);
      let max_box_fill = Number(policy.max_subadmin_unit_bbox_fill || 0.94);
      let max_dup_pop = Number(policy.max_duplicate_identical_pop_units || 3);
      let max_density = Number(policy.max_sliver_pop_density_per_km2 || 25000);
      let max_hole_px = Number(policy.max_multi_pixel_hole_px || 2);
      let max_outside_leak = Number(policy.max_outside_domain_leak_ratio || 0.02);
      let max_survey_wobble = Number(policy.max_survey_border_wobble_px || 2.0);
      let min_modern_enum = Number(policy.min_modern_enumerated_unit_ratio || 0.50);
      let min_non_island_px = Number(policy.min_non_island_unit_px || 4);
      let max_border_iou = Number(policy.max_modern_border_edge_iou_pre1945 || 0.62);
      let scanline_err_count = 0;

      let bfs_queue = new Int32Array(4320*2160);
      let ahist_errs = 0;
      let dejure_errs = 0;
      let dual_atlas_errs = 0;
      let ethno_sov_errs = 0;
      let dup_unit_errs = 0;
      let partial_emp_errs = 0;
      let hole_errs = 0;
      let exclave_errs = 0;
      let straight_box_errs = 0;
      let wobble_errs = 0;

      for (let yi = 0; yi < sorted_yrs.length; yi++) {
        let yr = sorted_yrs[yi];
        let png_path = path.join(rdir, `subadmin_id_${yr}.png`);
        let meta_path = path.join(rdir, `subadmin_meta_${yr}.json`);
        if (!fs.existsSync(meta_path)) {
          errors.push(`[SUBADMIN_META] Missing subadmin_meta_${yr}.json for raster subadmin_id_${yr}.png.`);
          continue;
        }
        let meta = viscount_audit_utils.loadJsonOrJson5(meta_path);
        if (meta.schema_version && meta.schema_version !== "3.0_attested_subadmin")
          errors.push(`[SUBADMIN_SCHEMA] ${yr} uses outdated schema_version="${meta.schema_version}" (expected "3.0_attested_subadmin").`);
        if (meta.encoding && meta.encoding !== "rgb24_big_endian")
          errors.push(`[SUBADMIN_ENCODING] ${yr} uses invalid encoding="${meta.encoding}" (expected "rgb24_big_endian").`);

        let units_raw = meta.units;
        let units = [];
        if (Array.isArray(units_raw)) {
          units = units_raw;
        } else if (units_raw && typeof units_raw === "object") {
          let ukeys = Object.keys(units_raw);
          for (let k = 0; k < ukeys.length; k++)
            units.push(Object.assign({ id_key: ukeys[k] }, units_raw[ukeys[k]]));
        }
        if (units.length === 0) {
          errors.push(`[SUBADMIN_EMPTY] Year ${yr} has 0 units in subadmin_meta_${yr}.json.`);
          continue;
        }

        let unit_by_id = new Map();
        let pop_hist = new Map();
        let meta_text_blob = JSON.stringify(meta.sources || meta.source_tag || meta.dataset || "").toLowerCase();
        for (let b = 0; b < banned_sources.length; b++) {
          let tok = String(banned_sources[b] || "").toLowerCase();
          let re = new RegExp(`(?:^|[^a-z0-9])${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`, "i");
          if (re.test(meta_text_blob))
            errors.push(`[SUBADMIN_BANNED] Year ${yr} cites banned source "${tok}".`);
        }

        let anach_reported = 0;
        let enumerated_units = 0;
        let has_defacto_tag = false;
        let has_dejure_tag = false;
        let has_ethno_tag = false;
        let has_voronoi_tag = false;
        let nonlatin_reported = 0;
        let seen_norm_names = new Set();
        let sov_fallback_units = 0;
        let unenum_emp_units = 0;
        let yr_meta_blob = JSON.stringify(meta.sources || meta.source || meta.border_source || meta.source_tag || "").toLowerCase();
        if (/(?:voronoi|thiessen|nearest_seed|synthetic_split|delaunay)/i.test(yr_meta_blob))
          has_voronoi_tag = true;
        if (/(?:atlas_dejure|de_jure)/i.test(yr_meta_blob))
          has_dejure_tag = true;
        if (/(?:atlas_defacto|de_facto)/i.test(yr_meta_blob))
          has_defacto_tag = true;
        if (/(?:attested_ethnographic_sphere|ethnographic_sphere)/i.test(yr_meta_blob))
          has_ethno_tag = true;

        for (let u = 0; u < units.length; u++) {
          let unit = units[u] || {};
          let uid = Number(unit.id !== undefined ? unit.id : (unit.rgb_id !== undefined ? unit.rgb_id : unit.id_key));
          if (Number.isFinite(uid) && uid > 0) unit_by_id.set(uid, unit);

          let uname = String(unit.name || unit.unit_name || "").trim();
          let usrc = String(unit.source || unit.source_dataset || unit.source_tag || unit.dataset || "").toLowerCase();
          let ubsrc = String(unit.border_source || "").toLowerCase();
          let uid_str = String(unit.code || unit.unit_code || unit.id_key || "").toLowerCase();

          if (/^\d+$/.test(uname) || /settlement established in/i.test(uname)) {
            if (nonlatin_reported++ < 3)
              errors.push(`[SUBADMIN_NAME] Year ${yr} contains invalid/note unit name "${uname}".`);
          }
          if (/[\u0600-\u06FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(uname) || /[\uD801][\uDC80-\uDCAF]/.test(uname)) {
            if (nonlatin_reported++ < 3)
              errors.push(`[SUBADMIN_SCRIPT] Year ${yr} contains non-Latin unit name "${uname}" (requires contemporaneous English-language Latin transliteration).`);
          }

          let norm_uname = uname.toLowerCase().replace(/^the\s+/, "").replace(/\s+/g, " ").trim();
          if (norm_uname && seen_norm_names.has(norm_uname)) {
            if (dup_unit_errs++ < 6)
              errors.push(`[SUBADMIN_DUPLICATE_UNIT] Year ${yr} contains duplicate unit name "${uname}".`);
          } else if (norm_uname) {
            seen_norm_names.add(norm_uname);
          }

          let combined = `${usrc} ${ubsrc} ${uid_str}`;
          if (/^(?:mrd_|eco0_)/i.test(uid_str) || /nunn_murdock|hydrobasins|aourednik|historical-basemaps/i.test(combined)) {
            if (anach_reported++ < 3)
              errors.push(`[SUBADMIN_BANNED] Year ${yr} unit "${uname}" references banned Murdock/HydroBASINS/aourednik source (${usrc || uid_str}).`);
          }
          if (/(?:voronoi|thiessen|nearest_seed|synthetic_split|delaunay)/i.test(combined))
            has_voronoi_tag = true;
          if (/(?:atlas_dejure|de_jure)/i.test(combined))
            has_dejure_tag = true;
          if (/(?:atlas_defacto|de_facto)/i.test(combined))
            has_defacto_tag = true;
          if (/(?:attested_ethnographic_sphere|ethnographic_sphere)/i.test(combined) || (/\btribes\b/i.test(uname) && !unit.is_recognised_tribal_polity))
            has_ethno_tag = true;
          if (
            ubsrc === "ahistorical_frontier" ||
            unit.is_unadministered ||
            unit.is_ahistorical ||
            unit.is_unadministered_frontier ||
            (
              !unit.is_attested_frontier_province &&
              !unit.is_recognised_tribal_polity &&
              /\b(unadministered|sertoes\s+interiores|terra\s+das\s+amazonas|wild\s+coast|epi-jomon|ezochi|jurchen\s+frontier|tupi-tapuia\s+frontier|frontier\s+sphere|tribal\s+interior|no\s+man'?s\s+land|terras\s+nao\s+distribuidas|terra\s+incognita)\b/i.test(uname)
            )
          ) {
            if (ahist_errs++ < 6)
              errors.push(`[SUBADMIN_AHISTORICAL_FRONTIER_FILL] Year ${yr} unit "${uname}" is an ahistorical frontier filler (leave unadministered areas uid=0 + has_unadministered_interior=true).`);
          }
          if (/(?:atlas_defacto|atlas_dejure|cshapes|cliopatria|polity_fallback|sovereign)/i.test(combined))
            sov_fallback_units++;
          if (yr > kiepert_cutoff && (/kiepert|^kp_/i.test(combined))) {
            if (anach_reported++ < 3)
              errors.push(`[SUBADMIN_ANACHRONISM] Year ${yr} (> ${kiepert_cutoff} AD) stamps Kiepert classical unit "${uname}".`);
          }
          if (unit.border_source !== "border_pool_reconstructed") {
            let sm = combined.match(/(?:hgis_de_las_indias_|def_|ohm_|ind_|eu_)(\d{4})/);
            if (sm && Number(sm[1]) > yr + 15) {
              if (anach_reported++ < 3)
                errors.push(`[SUBADMIN_ANACHRONISM] Year ${yr} stamps later ${sm[1]} dataset tag "${combined.trim()}" onto "${uname}".`);
            }
          }

          let raw_upop = unit.population !== undefined ? unit.population : (unit.pop !== undefined ? unit.pop : unit.target_pop);
          if (unit.linked_entity_id) {
            if (!Array.isArray(unit.split_across_regions) || unit.split_across_regions.length < 2) {
              errors.push(`[SUBADMIN_SPLIT_META] Year ${yr} unit "${uname}" has linked_entity_id="${unit.linked_entity_id}" without split_across_regions (>= 2).`);
            } else if (proj_key && !unit.split_across_regions.includes(proj_key)) {
              errors.push(`[SUBADMIN_SPLIT_META] Year ${yr} unit "${uname}" split_across_regions omits ${proj_key}.`);
            }
            let sh = Number(unit.split_share);
            if (!Number.isFinite(sh) || sh <= 0 || sh >= 1) {
              errors.push(`[SUBADMIN_SPLIT_SHARE] Year ${yr} linked unit "${uname}" has invalid split_share=${unit.split_share}.`);
            } else if (unit.full_entity_population !== null && unit.full_entity_population !== undefined && raw_upop !== null && raw_upop !== undefined) {
              let full_p = Number(unit.full_entity_population);
              let part_p = Number(raw_upop);
              let exp_p = full_p*sh;
              if (Number.isFinite(full_p) && Number.isFinite(part_p) && Math.abs(part_p - exp_p) > Math.max(2.0, full_p*1e-3))
                errors.push(`[SUBADMIN_SPLIT_MASS] Year ${yr} linked unit "${uname}" population=${part_p} diverges from full*share=${exp_p.toFixed(1)}.`);
            }
          }
          if (raw_upop !== null && raw_upop !== undefined && Number.isFinite(Number(raw_upop))) {
            enumerated_units++;
            let upop = Number(raw_upop);
            if (upop >= 1000 && Math.round(upop) % 1000 === 0) {
              let pk = Math.round(upop);
              pop_hist.set(pk, (pop_hist.get(pk) || 0) + 1);
            }
          } else if (/(?:ottoman|sublime ottoman|russian empire|byelorussian ssr|belorusskaya ssr|ukrayinska rsr|great ming|great qing|princely states)/i.test(uname)) {
            unenum_emp_units++;
          }
        }

        if (has_voronoi_tag && policy.forbid_voronoi_subadmin !== false)
          errors.push(`[SUBADMIN_VORONOI] Year ${yr} cites banned Voronoi/synthetic border synthesis.`);
        if (has_dejure_tag && policy.forbid_atlas_dejure_subadmin !== false && dejure_errs++ < 8)
          errors.push(`[SUBADMIN_DEJURE] Year ${yr} cites banned atlas_dejure source in subadministrative raster.`);
        if (has_dejure_tag && has_defacto_tag && policy.forbid_atlas_dual_layer_subadmin !== false && dual_atlas_errs++ < 6)
          errors.push(`[SUBADMIN_DUAL_ATLAS] Year ${yr} mixes atlas_dejure and atlas_defacto layers.`);
        if (has_ethno_tag && policy.forbid_ethnographic_sphere_subadmin !== false && ethno_sov_errs++ < 8)
          errors.push(`[SUBADMIN_SOVEREIGN_OR_ETHNO] Year ${yr} includes banned ethnographic_sphere or unrecognised tribal unit.`);
        if (units.length === 1 && sov_fallback_units === 1 && policy.forbid_sovereign_only_subadmin !== false && ethno_sov_errs++ < 8)
          errors.push(`[SUBADMIN_SOVEREIGN_OR_ETHNO] Year ${yr} contains only 1 monolithic sovereign fallback unit.`);
        if (yr >= 1500 && units.length >= 10 && enumerated_units === 1 && unenum_emp_units > 0 && partial_emp_errs++ < 6)
          errors.push(`[SUBADMIN_PARTIAL_IMPERIAL_ENUM] Year ${yr} enumerates only 1/${units.length} units alongside unenumerated imperial bloc(s).`);

        if (yr >= 1900 && enumerated_units === 0) {
          errors.push(`[SUBADMIN_UNPOPULATED_MODERN] Modern year ${yr} has 0/${units.length} enumerated units.`);
        } else if (yr >= 1900 && (enumerated_units/units.length) < min_modern_enum) {
          warnings.push(`[SUBADMIN_UNPOPULATED_MODERN] Modern year ${yr} has ${enumerated_units}/${units.length} enumerated units (< ${(min_modern_enum*100).toFixed(0)}%; unenumerated divisions left null).`);
        } else if (yr >= 1700 && yr < 1900 && enumerated_units === 0) {
          warnings.push(`[SUBADMIN_UNPOPULATED_EARLY_MODERN] Year ${yr} has 0/${units.length} enumerated units; verify no contemporaneous census/revision exists.`);
        }

        pop_hist.forEach(function (arg0_cnt, arg1_val) {
          if (arg0_cnt > max_dup_pop)
            errors.push(`[SUBADMIN_PLACEHOLDER] Year ${yr} assigns identical round population ${arg1_val} to ${arg0_cnt} units (> ${max_dup_pop}).`);
        });

        //Decode paired PNG raster with fast libvips raw buffer
        let raw_meta = await sharp(png_path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        let buf = raw_meta.data;
        let w = raw_meta.info.width;
        let h = raw_meta.info.height;
        if (w !== 4320 || h !== 2160) {
          errors.push(`[SUBADMIN_DIM] Year ${yr} PNG dimensions ${w}x${h} != 4320x2160.`);
          continue;
        }

        let px_counts = new Map();
        let unit_bounds = new Map();
        let area_km2_map = new Map();
        let row_cos_table = new Float64Array(h);
        for (let r = 0; r < h; r++) {
          let lat_rad = ((90.0 - (r + 0.5)*180.0/h)*Math.PI)/180.0;
          row_cos_table[r] = Math.max(0.01, Math.cos(lat_rad))*85.44;
        }

        let id_grid = new Uint32Array(w*h);
        let min_r = h;
        let max_r = -1;
        let min_c = w;
        let max_c = -1;
        let outside_dom_px = 0;
        let total_fg_px = 0;
        let eff_domain = domain_grid;
        if (peer_domain_grid && peer_cfg && yr >= Number(peer_cfg.start_year) && yr <= Number(peer_cfg.end_year))
          eff_domain = peer_domain_grid;

        for (let r = 0; r < h; r++) {
          let row_off = r*w;
          let cell_km2 = row_cos_table[r];
          for (let c = 0; c < w; c++) {
            let idx = row_off + c;
            let p4 = idx*4;
            if (buf[p4 + 3] === 0) continue;
            let uid = (buf[p4] << 16) | (buf[p4 + 1] << 8) | buf[p4 + 2];
            if (uid === 0) continue;
            id_grid[idx] = uid;
            total_fg_px++;
            if (eff_domain && eff_domain[idx] === 0) outside_dom_px++;
            if (r < min_r) min_r = r;
            if (r > max_r) max_r = r;
            if (c < min_c) min_c = c;
            if (c > max_c) max_c = c;
            px_counts.set(uid, (px_counts.get(uid) || 0) + 1);
            area_km2_map.set(uid, (area_km2_map.get(uid) || 0) + cell_km2);
            let ub = unit_bounds.get(uid);
            if (!ub) {
              unit_bounds.set(uid, [r, r, c, c]);
            } else {
              if (r < ub[0]) ub[0] = r;
              if (r > ub[1]) ub[1] = r;
              if (c < ub[2]) ub[2] = c;
              if (c > ub[3]) ub[3] = c;
            }
          }
        }

        if (max_r < min_r) {
          errors.push(`[SUBADMIN_EMPTY_PNG] Year ${yr} subadmin_id_${yr}.png has 0 foreground pixels.`);
          continue;
        }

        if (eff_domain && total_fg_px >= 100 && (outside_dom_px/total_fg_px) > max_outside_leak) {
          errors.push(
            `[SUBADMIN_DOMAIN_LEAK] Year ${yr} spills ${((outside_dom_px/total_fg_px)*100).toFixed(1)}% of pixels outside regional domain mask (> ${(max_outside_leak*100).toFixed(0)}%).`
          );
        }

        //Check horizontal scanline gaps, multi-pixel interior land holes, inland exclaves, and straight box cuts
        let br0 = Math.max(0, min_r - 1);
        let br1 = Math.min(h - 1, max_r + 1);
        let bc0 = Math.max(0, min_c - 1);
        let bc1 = Math.min(w - 1, max_c + 1);
        let bh = br1 - br0 + 1;
        let bw = bc1 - bc0 + 1;
        let bh_bw = bh*bw;

        //1) Flood-fill exterior 0-pixels from padded bbox border -> unvisited 0-pixels inside land_grid are interior holes
        let ext_vis = new Uint8Array(bh_bw);
        let qh = 0;
        let qt = 0;
        for (let lc = 0; lc < bw; lc++) {
          let top_i = lc;
          if (id_grid[br0*w + bc0 + lc] === 0 && !ext_vis[top_i]) { ext_vis[top_i] = 1; bfs_queue[qt++] = top_i; }
          let bot_i = (bh - 1)*bw + lc;
          if (id_grid[br1*w + bc0 + lc] === 0 && !ext_vis[bot_i]) { ext_vis[bot_i] = 1; bfs_queue[qt++] = bot_i; }
        }
        for (let lr = 0; lr < bh; lr++) {
          let left_i = lr*bw;
          if (id_grid[(br0 + lr)*w + bc0] === 0 && !ext_vis[left_i]) { ext_vis[left_i] = 1; bfs_queue[qt++] = left_i; }
          let right_i = lr*bw + (bw - 1);
          if (id_grid[(br0 + lr)*w + bc1] === 0 && !ext_vis[right_i]) { ext_vis[right_i] = 1; bfs_queue[qt++] = right_i; }
        }
        while (qh < qt) {
          let cur = bfs_queue[qh++];
          let lr = (cur / bw) | 0;
          let lc = cur - lr*bw;
          let gr = br0 + lr;
          let gc = bc0 + lc;
          if (lr > 0 && !ext_vis[cur - bw] && id_grid[(gr - 1)*w + gc] === 0) { ext_vis[cur - bw] = 1; bfs_queue[qt++] = cur - bw; }
          if (lr + 1 < bh && !ext_vis[cur + bw] && id_grid[(gr + 1)*w + gc] === 0) { ext_vis[cur + bw] = 1; bfs_queue[qt++] = cur + bw; }
          if (lc > 0 && !ext_vis[cur - 1] && id_grid[gr*w + gc - 1] === 0) { ext_vis[cur - 1] = 1; bfs_queue[qt++] = cur - 1; }
          if (lc + 1 < bw && !ext_vis[cur + 1] && id_grid[gr*w + gc + 1] === 0) { ext_vis[cur + 1] = 1; bfs_queue[qt++] = cur + 1; }
        }

        let small_hole_max = 0;
        let small_hole_tot = 0;
        let small_hole_pos = null;
        let large_void_max = 0;
        let large_void_pos = null;
        for (let lr = 1; lr < bh - 1; lr++) {
          let row_base = lr*bw;
          let grow = (br0 + lr)*w + bc0;
          for (let lc = 1; lc < bw - 1; lc++) {
            let li = row_base + lc;
            if (ext_vis[li] || id_grid[grow + lc] !== 0) continue;
            if (land_grid && !land_grid[grow + lc]) { ext_vis[li] = 1; continue; }
            ext_vis[li] = 1;
            qh = 0;
            qt = 0;
            bfs_queue[qt++] = li;
            while (qh < qt) {
              let c2 = bfs_queue[qh++];
              let r2 = (c2 / bw) | 0;
              let l2 = c2 - r2*bw;
              let g2 = (br0 + r2)*w + bc0 + l2;
              if (r2 > 0 && !ext_vis[c2 - bw] && id_grid[g2 - w] === 0 && (!land_grid || land_grid[g2 - w])) { ext_vis[c2 - bw] = 1; bfs_queue[qt++] = c2 - bw; }
              if (r2 + 1 < bh && !ext_vis[c2 + bw] && id_grid[g2 + w] === 0 && (!land_grid || land_grid[g2 + w])) { ext_vis[c2 + bw] = 1; bfs_queue[qt++] = c2 + bw; }
              if (l2 > 0 && !ext_vis[c2 - 1] && id_grid[g2 - 1] === 0 && (!land_grid || land_grid[g2 - 1])) { ext_vis[c2 - 1] = 1; bfs_queue[qt++] = c2 - 1; }
              if (l2 + 1 < bw && !ext_vis[c2 + 1] && id_grid[g2 + 1] === 0 && (!land_grid || land_grid[g2 + 1])) { ext_vis[c2 + 1] = 1; bfs_queue[qt++] = c2 + 1; }
            }
            if (qt <= 80) {
              small_hole_tot += qt;
              if (qt > small_hole_max) {
                small_hole_max = qt;
                small_hole_pos = [br0 + lr, bc0 + lc];
              }
            } else if (qt > large_void_max) {
              large_void_max = qt;
              large_void_pos = [br0 + lr, bc0 + lc];
            }
          }
        }
        if ((small_hole_max >= max_hole_px || small_hole_tot > 6) && hole_errs++ < 8) {
          let hlat = small_hole_pos ? (90.0 - (small_hole_pos[0] + 0.5)*180.0/h).toFixed(1) : "0";
          let hlon = small_hole_pos ? (-180.0 + (small_hole_pos[1] + 0.5)*360.0/w).toFixed(1) : "0";
          errors.push(`[SUBADMIN_MULTI_PX_HOLE] Year ${yr} contains enclosed interior land hole (max_comp=${small_hole_max} px, total=${small_hole_tot} px near (${hlat}, ${hlon})).`);
        }
        if (large_void_max > 80) {
          let has_valid_unadmin = Boolean(
            meta &&
            meta.has_unadministered_interior === true &&
            typeof meta.unadministered_interior_note === "string" &&
            meta.unadministered_interior_note.trim().length >= 12
          );
          if (!has_valid_unadmin && hole_errs++ < 8) {
            let vlat = large_void_pos ? (90.0 - (large_void_pos[0] + 0.5)*180.0/h).toFixed(1) : "0";
            let vlon = large_void_pos ? (-180.0 + (large_void_pos[1] + 0.5)*360.0/w).toFixed(1) : "0";
            errors.push(`[SUBADMIN_MULTI_PX_HOLE] Year ${yr} has enclosed >80 px interior void (${large_void_max} px near (${vlat}, ${vlon})) without has_unadministered_interior=true + >=12-char unadministered_interior_note.`);
          }
        }

        //2) Single-pass BFS connected component check for unattested detached inland exclaves
        let fg_vis = new Uint8Array(bh_bw);
        let unit_comps = new Map();
        for (let lr = 0; lr < bh; lr++) {
          let row_base = lr*bw;
          let grow = (br0 + lr)*w + bc0;
          for (let lc = 0; lc < bw; lc++) {
            let li = row_base + lc;
            if (fg_vis[li]) continue;
            let cid = id_grid[grow + lc];
            if (cid === 0) continue;
            fg_vis[li] = 1;
            qh = 0;
            qt = 0;
            bfs_queue[qt++] = li;
            let nbr_other = 0;
            let nbr_zero = 0;
            while (qh < qt) {
              let c2 = bfs_queue[qh++];
              let r2 = (c2 / bw) | 0;
              let l2 = c2 - r2*bw;
              let g2 = (br0 + r2)*w + bc0 + l2;
              if (r2 > 0) {
                let ni = id_grid[g2 - w];
                if (ni === cid && !fg_vis[c2 - bw]) { fg_vis[c2 - bw] = 1; bfs_queue[qt++] = c2 - bw; }
                else if (ni === 0) nbr_zero++;
                else if (ni !== cid) nbr_other++;
              }
              if (r2 + 1 < bh) {
                let ni = id_grid[g2 + w];
                if (ni === cid && !fg_vis[c2 + bw]) { fg_vis[c2 + bw] = 1; bfs_queue[qt++] = c2 + bw; }
                else if (ni === 0) nbr_zero++;
                else if (ni !== cid) nbr_other++;
              }
              if (l2 > 0) {
                let ni = id_grid[g2 - 1];
                if (ni === cid && !fg_vis[c2 - 1]) { fg_vis[c2 - 1] = 1; bfs_queue[qt++] = c2 - 1; }
                else if (ni === 0) nbr_zero++;
                else if (ni !== cid) nbr_other++;
              }
              if (l2 + 1 < bw) {
                let ni = id_grid[g2 + 1];
                if (ni === cid && !fg_vis[c2 + 1]) { fg_vis[c2 + 1] = 1; bfs_queue[qt++] = c2 + 1; }
                else if (ni === 0) nbr_zero++;
                else if (ni !== cid) nbr_other++;
              }
            }
            let clist = unit_comps.get(cid);
            let cent_obj = { nbr_other: nbr_other, nbr_zero: nbr_zero, r: br0 + lr, c: bc0 + lc, size: qt };
            if (!clist) unit_comps.set(cid, [cent_obj]);
            else clist.push(cent_obj);
          }
        }

        let yr_exclaves = [];
        unit_comps.forEach(function (arg0_comps, arg1_uid) {
          if (arg0_comps.length <= 1) return;
          let uo = unit_by_id.get(arg1_uid);
          if (uo && (uo.is_attested_exclave || uo.is_island)) return;
          let max_sz = 0;
          let max_idx = 0;
          for (let ci = 0; ci < arg0_comps.length; ci++) {
            if (arg0_comps[ci].size > max_sz) { max_sz = arg0_comps[ci].size; max_idx = ci; }
          }
          for (let ci = 0; ci < arg0_comps.length; ci++) {
            if (ci === max_idx) continue;
            let comp = arg0_comps[ci];
            let tb = comp.nbr_other + comp.nbr_zero;
            let is_inland = (comp.size === 1) ?
              (comp.nbr_zero === 0 && comp.nbr_other >= 3) :
              (tb > 0 && (comp.nbr_other/tb) >= 0.85 && comp.size <= 35);
            if (is_inland) {
              yr_exclaves.push(`${(uo && uo.name) || arg1_uid}(${comp.size}px@${(90.0 - (comp.r + 0.5)*180.0/h).toFixed(1)},${(-180.0 + (comp.c + 0.5)*360.0/w).toFixed(1)})`);
            }
          }
        });
        if (yr_exclaves.length > 0 && exclave_errs++ < 8) {
          errors.push(`[SUBADMIN_INLAND_EXCLAVE] Year ${yr} has ${yr_exclaves.length} detached inland exclave(s): ${yr_exclaves.slice(0, 4).join(", ")}`);
        }

        //3) Check horizontal single-row interior scanline gaps & unnatural axis-aligned box cuts
        let pinhole_count = 0;
        let scanline_gaps = 0;
        let max_straight_run = 0;
        let straight_desc = "";
        let isCutExempt = function (arg0_id) {
          if (arg0_id === 0) return false;
          let uo = unit_by_id.get(arg0_id);
          return Boolean(uo && (uo.is_survey_border || uo.is_historically_straight_parallel || uo.historically_invariant_border || uo.is_island));
        };
        let isEligibleCutEdge = function (arg0_idx, arg1_other_idx, arg2_a, arg3_b) {
          if (arg2_a === arg3_b || (arg2_a === 0 && arg3_b === 0)) return false;
          if (isCutExempt(arg2_a) || isCutExempt(arg3_b)) return false;
          if (arg2_a > 0 && arg3_b > 0) return true;
          let zero_idx = arg2_a === 0 ? arg0_idx : arg1_other_idx;
          if (land_grid && (!land_grid[arg0_idx] || !land_grid[arg1_other_idx])) return false;
          if (eff_domain && eff_domain[zero_idx] !== 1) return false;
          return true;
        };
        for (let r = min_r + 1; r < max_r; r++) {
          let row_off = r*w;
          let bridges = 0;
          let run_len = 0;
          let run_top = -1;
          let run_bot = -1;
          for (let c = min_c; c <= max_c; c++) {
            let idx = row_off + c;
            if (id_grid[idx] === 0 && id_grid[idx - w] !== 0 && id_grid[idx + w] !== 0) {
              bridges++;
              if (c > 0 && c + 1 < w && id_grid[idx - 1] !== 0 && id_grid[idx + 1] !== 0)
                pinhole_count++;
            }
            let a = id_grid[idx];
            let b = id_grid[idx + w];
            if (isEligibleCutEdge(idx, idx + w, a, b)) {
              if (a === run_top && b === run_bot) {
                run_len++;
              } else {
                run_top = a;
                run_bot = b;
                run_len = 1;
              }
              if (run_len > max_straight_run) {
                max_straight_run = run_len;
                let u_a = unit_by_id.get(a);
                let u_b = unit_by_id.get(b);
                straight_desc = `${(u_a && u_a.name) || a}|${(u_b && u_b.name) || b}`;
              }
            } else {
              run_len = 0;
              run_top = -1;
            }
          }
          if (bridges >= 15) scanline_gaps++;
        }
        for (let c = min_c; c < max_c; c++) {
          let run_len = 0;
          let run_l = -1;
          let run_r = -1;
          for (let r = min_r; r <= max_r; r++) {
            let idx = r*w + c;
            let a = id_grid[idx];
            let b = id_grid[idx + 1];
            if (isEligibleCutEdge(idx, idx + 1, a, b)) {
              if (a === run_l && b === run_r) {
                run_len++;
              } else {
                run_l = a;
                run_r = b;
                run_len = 1;
              }
              if (run_len > max_straight_run) {
                max_straight_run = run_len;
                let u_a = unit_by_id.get(a);
                let u_b = unit_by_id.get(b);
                straight_desc = `${(u_a && u_a.name) || a}|${(u_b && u_b.name) || b}`;
              }
            } else {
              run_len = 0;
              run_l = -1;
            }
          }
        }
        if (max_straight_run >= max_axis_cut && straight_box_errs++ < 8)
          errors.push(`[SUBADMIN_STRAIGHT_BOX_CUT] Year ${yr} exhibits collinear axis-aligned cut of ${max_straight_run} px (>= ${max_axis_cut}) between ${straight_desc}.`);
        if (scanline_gaps > 0) {
          scanline_err_count++;
          errors.push(`[SUBADMIN_SCANLINE] Year ${yr} subadmin_id_${yr}.png exhibits ${scanline_gaps} horizontal scanline gap row(s).`);
        }
        if (pinhole_count > 12) {
          errors.push(`[SUBADMIN_HOLE] Year ${yr} subadmin_id_${yr}.png contains ${pinhole_count} enclosed interior pinhole gaps (> 12).`);
        }

        //4) Surveyed border wobble check (`canonical_survey_lines` or survey-flagged unit edges)
        let survey_worst_wob = 0;
        let survey_worst_lbl = "";
        if (Array.isArray(meta.canonical_survey_lines) && meta.canonical_survey_lines.length > 0) {
          for (let sl_i = 0; sl_i < meta.canonical_survey_lines.length; sl_i++) {
            let sl_spec = meta.canonical_survey_lines[sl_i];
            if (!sl_spec) continue;
            let axis = sl_spec.axis;
            let s_val = Number(sl_spec.value || 0);
            let tol_deg = Number(sl_spec.tol_deg || 0.45);
            if (axis === "lon" && Array.isArray(sl_spec.lat_range) && sl_spec.lat_range.length >= 2) {
              let c_line = Math.round((s_val + 180.0)/360.0*w);
              let lat_lo = Math.min(Number(sl_spec.lat_range[0]), Number(sl_spec.lat_range[1]));
              let lat_hi = Math.max(Number(sl_spec.lat_range[0]), Number(sl_spec.lat_range[1]));
              let r_a = Math.max(min_r, Math.round((90.0 - lat_hi)/180.0*h) + 3);
              let r_b = Math.min(max_r, Math.round((90.0 - lat_lo)/180.0*h) - 3);
              let tol_px = Math.max(3, Math.round(tol_deg*(w/360.0)));
              let ca = Math.max(0, c_line - tol_px);
              let cb = Math.min(w - 2, c_line + tol_px);
              let active_rows = 0;
              let max_line_dev = 0;
              for (let rr = r_a; rr < r_b; rr++) {
                let row_best = -1;
                for (let cc = ca; cc <= cb; cc++) {
                  let u1 = id_grid[rr*w + cc];
                  let u2 = id_grid[rr*w + cc + 1];
                  if (u1 > 0 && u2 > 0 && u1 !== u2) {
                    let d = Math.abs((cc + 1) - c_line);
                    if (row_best < 0 || d < row_best) row_best = d;
                  }
                }
                if (row_best >= 0) {
                  active_rows++;
                  if (row_best > max_line_dev) max_line_dev = row_best;
                }
              }
              if (active_rows >= 8 && max_line_dev > survey_worst_wob) {
                survey_worst_wob = max_line_dev;
                survey_worst_lbl = `lon=${s_val}`;
              }
            } else if (axis === "lat" && Array.isArray(sl_spec.lon_range) && sl_spec.lon_range.length >= 2) {
              let r_line = Math.round((90.0 - s_val)/180.0*h);
              let lon_lo = Math.min(Number(sl_spec.lon_range[0]), Number(sl_spec.lon_range[1]));
              let lon_hi = Math.max(Number(sl_spec.lon_range[0]), Number(sl_spec.lon_range[1]));
              let c_a = Math.max(min_c, Math.round((lon_lo + 180.0)/360.0*w) + 3);
              let c_b = Math.min(max_c, Math.round((lon_hi + 180.0)/360.0*w) - 3);
              let tol_px = Math.max(3, Math.round(tol_deg*(h/180.0)));
              let ra = Math.max(0, r_line - tol_px);
              let rb = Math.min(h - 2, r_line + tol_px);
              let active_cols = 0;
              let max_line_dev = 0;
              for (let cc = c_a; cc < c_b; cc++) {
                let col_best = -1;
                for (let rr = ra; rr <= rb; rr++) {
                  let u1 = id_grid[rr*w + cc];
                  let u2 = id_grid[(rr + 1)*w + cc];
                  if (u1 > 0 && u2 > 0 && u1 !== u2) {
                    let d = Math.abs((rr + 1) - r_line);
                    if (col_best < 0 || d < col_best) col_best = d;
                  }
                }
                if (col_best >= 0) {
                  active_cols++;
                  if (col_best > max_line_dev) max_line_dev = col_best;
                }
              }
              if (active_cols >= 8 && max_line_dev > survey_worst_wob) {
                survey_worst_wob = max_line_dev;
                survey_worst_lbl = `lat=${s_val}`;
              }
            }
          }
        } else {
          let survey_uids = new Set();
          unit_by_id.forEach(function (arg0_u, arg1_uid) {
            if (arg0_u && (arg0_u.is_survey_border || arg0_u.is_historically_straight_parallel))
              survey_uids.add(arg1_uid);
          });
          if (survey_uids.size > 0) {
            let pair_vert = new Map();
            let pair_horiz = new Map();
            for (let r = min_r; r <= max_r; r++) {
              let roff = r*w;
              for (let c = min_c; c < max_c; c++) {
                let u1 = id_grid[roff + c];
                let u2 = id_grid[roff + c + 1];
                if (u1 > 0 && u2 > 0 && u1 !== u2 && (survey_uids.has(u1) || survey_uids.has(u2))) {
                  let pk = u1 < u2 ? `${u1}_${u2}` : `${u2}_${u1}`;
                  let arr = pair_vert.get(pk);
                  if (!arr) { arr = []; pair_vert.set(pk, arr); }
                  arr.push([r, c + 1]);
                }
                if (r < max_r) {
                  let d2 = id_grid[roff + w + c];
                  if (u1 > 0 && d2 > 0 && u1 !== d2 && (survey_uids.has(u1) || survey_uids.has(d2))) {
                    let pk2 = u1 < d2 ? `${u1}_${d2}` : `${d2}_${u1}`;
                    let arr2 = pair_horiz.get(pk2);
                    if (!arr2) { arr2 = []; pair_horiz.set(pk2, arr2); }
                    arr2.push([c, r + 1]);
                  }
                }
              }
            }
            let measureRunWobble = function (arg0_pairs) {
              let worst_loc = 0;
              if (!arg0_pairs || arg0_pairs.length < 25) return 0;
              arg0_pairs.sort(function (arg0_a, arg1_b) { return arg0_a[0] - arg1_b[0]; });
              let chunks = [];
              let ch_start = 0;
              for (let i = 1; i <= arg0_pairs.length; i++) {
                if (i === arg0_pairs.length || arg0_pairs[i][0] - arg0_pairs[i - 1][0] > 2.5) {
                  chunks.push(arg0_pairs.slice(ch_start, i));
                  ch_start = i;
                }
              }
              for (let ci = 0; ci < chunks.length; ci++) {
                let ch = chunks[ci];
                if (ch.length < 25) continue;
                let ut = [];
                let mv = [];
                for (let k = 0; k < ch.length; k++) {
                  let v = ch[k][1];
                  if (ut.length === 0 || ch[k][0] !== ut[ut.length - 1]) {
                    ut.push(ch[k][0]);
                    mv.push([v, 1, v, v]);
                  } else {
                    let slot = mv[mv.length - 1];
                    slot[0] += v;
                    slot[1] += 1;
                    if (v < slot[2]) slot[2] = v;
                    if (v > slot[3]) slot[3] = v;
                  }
                }
                if (ut.length < 25) continue;
                let multi_cnt = 0;
                let max_spread = 0;
                for (let k = 0; k < mv.length; k++) {
                  if (mv[k][1] > 1) multi_cnt++;
                  if (mv[k][3] - mv[k][2] > max_spread) max_spread = mv[k][3] - mv[k][2];
                }
                if (multi_cnt > 0.15*ut.length || max_spread > 4.0) continue;
                let mean_v = mv.map(function (arg0_x) { return arg0_x[0]/arg0_x[1]; });
                let sorted_v = mean_v.slice().sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
                let med_v = sorted_v[(sorted_v.length / 2) | 0];
                let bs = 0;
                let be = 0;
                let cs = -1;
                for (let k = 0; k < mean_v.length; k++) {
                  if (Math.abs(mean_v[k] - med_v) <= 8.0) {
                    if (cs < 0) cs = k;
                  } else if (cs >= 0) {
                    if (k - cs > be - bs) { bs = cs; be = k; }
                    cs = -1;
                  }
                }
                if (cs >= 0 && mean_v.length - cs > be - bs) { bs = cs; be = mean_v.length; }
                if (be - bs < 25 || (be - bs) < 0.78*ut.length) continue;
                let sub_t = ut.slice(bs, be);
                let sub_v = mean_v.slice(bs, be);
                let sv_min = sub_v[0];
                let sv_max = sub_v[0];
                for (let k = 1; k < sub_v.length; k++) {
                  if (sub_v[k] < sv_min) sv_min = sub_v[k];
                  if (sub_v[k] > sv_max) sv_max = sub_v[k];
                }
                if (sv_max - sv_min > 22.0) continue;
                let linFit = function (arg0_t, arg1_v) {
                  let mt = 0;
                  let mv2 = 0;
                  for (let k = 0; k < arg0_t.length; k++) { mt += arg0_t[k]; mv2 += arg1_v[k]; }
                  mt /= arg0_t.length;
                  mv2 /= arg0_t.length;
                  let num = 0;
                  let den = 0;
                  for (let k = 0; k < arg0_t.length; k++) {
                    num += (arg0_t[k] - mt)*(arg1_v[k] - mv2);
                    den += (arg0_t[k] - mt)*(arg0_t[k] - mt);
                  }
                  let sl = den > 0 ? num/den : 0;
                  return { ic: mv2 - sl*mt, sl: sl };
                };
                let full_fit = linFit(sub_t, sub_v);
                if (Math.abs(full_fit.sl) > 0.06) continue;
                let pad = Math.max(3, Math.round(0.10*sub_v.length));
                let ct = sub_v.length > 2*pad + 12 ? sub_t.slice(pad, sub_t.length - pad) : sub_t;
                let cv = sub_v.length > 2*pad + 12 ? sub_v.slice(pad, sub_v.length - pad) : sub_v;
                let cfit = linFit(ct, cv);
                let csorted = cv.slice().sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
                let cmed = csorted[(csorted.length / 2) | 0];
                let wmax = 0;
                for (let k = 0; k < cv.length; k++) {
                  let dmed = Math.abs(cv[k] - cmed);
                  let dres = Math.abs(cv[k] - (cfit.sl*ct[k] + cfit.ic));
                  if (dmed > wmax) wmax = dmed;
                  if (dres > wmax) wmax = dres;
                }
                if (wmax > worst_loc) worst_loc = wmax;
              }
              return worst_loc;
            };
            pair_vert.forEach(function (arg0_pts, arg1_pk) {
              let wv = measureRunWobble(arg0_pts);
              if (wv > survey_worst_wob) { survey_worst_wob = wv; survey_worst_lbl = `${arg1_pk}_V`; }
            });
            pair_horiz.forEach(function (arg0_pts, arg1_pk) {
              let wh = measureRunWobble(arg0_pts);
              if (wh > survey_worst_wob) { survey_worst_wob = wh; survey_worst_lbl = `${arg1_pk}_H`; }
            });
          }
        }
        if (survey_worst_wob > max_survey_wobble && wobble_errs++ < 8) {
          errors.push(`[SUBADMIN_SURVEY_EDGE_WOBBLE] Year ${yr} survey border (${survey_worst_lbl}) wobbles by ${survey_worst_wob.toFixed(2)} px (> ${max_survey_wobble.toFixed(1)} px; supply canonical_survey_lines to snap).`);
        }

        //Check sliver sizes, synthetic bounding-box divisions, density explosions, and unmapped pixel IDs
        let box_errs = 0;
        let sliver_errs = 0;
        let density_errs = 0;
        px_counts.forEach(function (arg0_px, arg1_uid) {
          let uobj = unit_by_id.get(arg1_uid);
          if (!uobj) {
            if (sliver_errs++ < 3)
              errors.push(`[SUBADMIN_UNMAPPED] Year ${yr} pixel ID ${arg1_uid} missing from subadmin_meta_${yr}.json.`);
            return;
          }
          if (!uobj.is_island && !uobj.is_city_state && arg0_px < min_non_island_px) {
            if (sliver_errs++ < 3)
              errors.push(`[SUBADMIN_SLIVER] Year ${yr} non-island unit "${uobj.name || arg1_uid}" is only ${arg0_px} px (< ${min_non_island_px}).`);
          }
          if (arg0_px >= 80 && !uobj.is_island && !uobj.is_city_state && !uobj.is_survey_border && !uobj.historically_invariant_border) {
            let ub = unit_bounds.get(arg1_uid);
            if (ub) {
              let span_c = ub[3] - ub[2] + 1;
              if (span_c < w*0.5) {
                let bfill = arg0_px/Math.max(1, (ub[1] - ub[0] + 1)*span_c);
                if (bfill > max_box_fill && box_errs++ < 3) {
                  errors.push(`[SUBADMIN_BOX_CUT] Year ${yr} unit "${uobj.name || arg1_uid}" has rectangular bbox fill ${bfill.toFixed(3)} (> ${max_box_fill}).`);
                }
              }
            }
          }
          let upop = Number(uobj.population !== undefined ? uobj.population : (uobj.pop !== undefined ? uobj.pop : uobj.target_pop));
          let km2 = area_km2_map.get(arg1_uid) || 1;
          if (!uobj.is_city_state && Number.isFinite(upop) && upop > 0 && (upop/km2) > max_density) {
            if (density_errs++ < 3)
              errors.push(`[SUBADMIN_DENSITY] Year ${yr} unit "${uobj.name || arg1_uid}" has impossible density ${(upop/km2).toFixed(0)}/km² (${arg0_px} px, pop ${upop}).`);
          }
        });

        //Check pre-1945 modern Admin-0 border leakage on non-invariant divisions
        if (yr < 1945 && ne_edge_grid && (yi % 4 === 0 || yr === 1700 || yr === 1800 || yr === 1900)) {
          let int_edges = 0;
          let ov_edges = 0;
          for (let r = Math.max(1, min_r); r < Math.min(h - 1, max_r); r++) {
            let row_off = r*w;
            for (let c = Math.max(1, min_c); c < Math.min(w - 1, max_c); c++) {
              let idx = row_off + c;
              let cid = id_grid[idx];
              if (cid === 0) continue;
              let rid = id_grid[idx + 1];
              let did = id_grid[idx + w];
              let checkPair = function (arg0_other) {
                if (arg0_other === 0 || arg0_other === cid) return;
                let ua = unit_by_id.get(cid);
                let ub = unit_by_id.get(arg0_other);
                if (ua && ub && ua.historically_invariant_border && ub.historically_invariant_border) return;
                int_edges++;
                if (ne_edge_grid[idx] || ne_edge_grid[idx - 1] || ne_edge_grid[idx + 1] || ne_edge_grid[idx - w] || ne_edge_grid[idx + w])
                  ov_edges++;
              };
              checkPair(rid);
              checkPair(did);
            }
          }
          if (int_edges >= 120 && (ov_edges/int_edges) > max_border_iou) {
            errors.push(
              `[SUBADMIN_MODERN_BORDER] Pre-1945 year ${yr} shares ${((ov_edges/int_edges)*100).toFixed(1)}% of internal borders with modern Admin-0 (> ${(max_border_iou*100).toFixed(0)}%).`
            );
          }
        }
      }

      //Check traced GeoJSON polygons for coarse hand-typed chords or triangle decimation
      let gj_files = [];
      let walkGj = function (arg0_dir) {
        if (!fs.existsSync(arg0_dir)) return;
        let ents = fs.readdirSync(arg0_dir, { withFileTypes: true });
        for (let i = 0; i < ents.length; i++) {
          let ent = ents[i];
          let fp = path.join(arg0_dir, ent.name);
          if (ent.isDirectory()) {
            if (!/^tmp/i.test(ent.name) && ent.name !== "raw_sources") walkGj(fp);
          } else if (/^traced_.*\.geojson$/i.test(ent.name)) {
            gj_files.push(fp);
          }
        }
      };
      walkGj(sub_dir);
      let decim_errs = 0;
      for (let gi = 0; gi < gj_files.length; gi++) {
        try {
          let gj = JSON.parse(fs.readFileSync(gj_files[gi], "utf8"));
          let feats = Array.isArray(gj.features) ? gj.features : [];
          for (let fi = 0; fi < feats.length; fi++) {
            let ft = feats[fi] || {};
            let pr = ft.properties || {};
            if (pr.is_survey_border || pr.is_historically_straight_parallel) continue;
            let gm = ft.geometry || {};
            let polys = gm.type === "Polygon" ? [gm.coordinates] : (gm.type === "MultiPolygon" ? gm.coordinates : []);
            let area_deg2 = 0.0;
            let perim = 0.0;
            let n_verts = 0;
            let segs = [];
            for (let pi = 0; pi < polys.length; pi++) {
              let ext = (polys[pi] && polys[pi][0]) ? polys[pi][0] : [];
              if (ext.length < 4) continue;
              n_verts += ext.length - 1;
              let s_area = 0.0;
              for (let vi = 0; vi < ext.length - 1; vi++) {
                let x0 = Number(ext[vi][0]);
                let y0 = Number(ext[vi][1]);
                let x1 = Number(ext[vi + 1][0]);
                let y1 = Number(ext[vi + 1][1]);
                s_area += (x0*y1 - x1*y0);
                let ln = Math.hypot(x1 - x0, y1 - y0);
                segs.push(ln);
                perim += ln;
              }
              area_deg2 += 0.5*Math.abs(s_area);
            }
            if (area_deg2 < 0.08 || segs.length === 0 || perim <= 1e-6) continue;
            segs.sort(function (a, b) { return a - b; });
            let p75_ch = segs[Math.min(segs.length - 1, Math.floor(0.75*(segs.length - 1)))];
            let vpd = n_verts/perim;
            if ((vpd < 2.2 || (area_deg2 >= 2.5 && n_verts < 20) || (perim >= 3.0 && p75_ch > 0.55)) && decim_errs++ < 12) {
              errors.push(`[SUBADMIN_COARSE_DECIMATION] "${pr.name || pr.id || "unit"}" in ${path.basename(gj_files[gi])} is coarsely decimated (area=${area_deg2.toFixed(2)}, verts=${n_verts}, verts/deg=${vpd.toFixed(2)}, p75_chord=${p75_ch.toFixed(2)}); re-trace via Harbinger+VLM --trace-scale 3.`);
            }
          }
        } catch (e) {}
      }

      //Return statement
      return {
        missing_count: missing.length,
        present: true,
        qa_png_count: qa_pngs.length,
        raster_count: files.length,
        scanline_err_count: scanline_err_count,
        skipped_count: skipped_map.size
      };
    },

    /**
     * Loads the canonical `4320x2160` HYDE `land_area.png` boolean land mask via `sharp`.
     * @alias areal_masks_auditor.buildLandGrid
     *
     * @param {string} arg0_svea_root
     *
     * @returns {Promise<Uint8Array|null>}
     */
    async buildLandGrid (arg0_svea_root) {
      //Convert from parameters
      let svea_root = arg0_svea_root;

      //Guard clauses
      if (!svea_root) return null;

      //Declare local instance variables
      let land_path = path.join(svea_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png");
      if (!fs.existsSync(land_path)) return null;

      //Function body
      let raw = await sharp(land_path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      if (raw.info.width !== 4320 || raw.info.height !== 2160) return null;
      let dv = new DataView(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength);
      let grid = new Uint8Array(4320*2160);
      for (let i = 0; i < grid.length; i++) {
        let val = dv.getFloat32(i*4, false);
        if (Number.isFinite(val) && val > 0) grid[i] = 1;
      }

      //Return statement
      return grid;
    },

    /**
     * Builds a `4320x2160` boolean grid of the project's unioned `domain_mask_png` (or `macro_mask`).
     * @alias areal_masks_auditor.buildProjectDomainGrid
     *
     * @param {string} arg0_project_dir
     * @param {string} arg1_svea_root
     *
     * @returns {Uint8Array|null}
     */
    buildProjectDomainGrid (arg0_project_dir, arg1_svea_root) {
      //Convert from parameters
      let project_dir = arg0_project_dir;
      let svea_root = arg1_svea_root;

      //Guard clauses
      if (!project_dir || !fs.existsSync(project_dir)) return null;

      //Declare local instance variables
      let files = fs.readdirSync(project_dir).sort();
      let manifest_path = "";

      //Function body
      for (let i = 0; i < files.length; i++)
        if (/areal_masks.*\.json5?$/i.test(files[i])) {
          manifest_path = path.join(project_dir, files[i]);
          break;
        }
      if (!manifest_path) return null;

      let data = viscount_audit_utils.loadJsonOrJson5(manifest_path);
      let mask_paths = [];
      let srcs = data.substrata_sources || {};
      let skeys = Object.keys(srcs);
      for (let i = 0; i < skeys.length; i++) {
        let s = srcs[skeys[i]];
        if (s && s.domain_mask_png) mask_paths.push(s.domain_mask_png);
      }
      if (mask_paths.length === 0 && data.macro_mask && data.macro_mask.mask_path)
        mask_paths.push(data.macro_mask.mask_path);
      if (mask_paths.length === 0) return null;

      let grid = new Uint8Array(4320*2160);
      let loaded_any = false;
      for (let i = 0; i < mask_paths.length; i++) {
        let rel = mask_paths[i];
        let abs_p = path.isAbsolute(rel) ? rel : (svea_root ? path.join(svea_root, rel) : path.join(project_dir, rel));
        if (!fs.existsSync(abs_p)) continue;
        let png = viscount_audit_utils.decodeRgbaPng(abs_p);
        if (png.width !== 4320 || png.height !== 2160) continue;
        loaded_any = true;
        for (let px = 0; px < 4320*2160; px++) {
          let p4 = px*4;
          if (png.data[p4 + 3] > 0 && (png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2]) !== 0)
            grid[px] = 1;
        }
      }

      //Return statement
      return loaded_any ? grid : null;
    },

    /**
     * Builds a `4320x2160` boolean grid of modern Natural Earth Admin-0 border edge pixels (cached).
     * @alias areal_masks_auditor.buildModernBorderEdgeGrid
     *
     * @param {string} arg0_svea_root
     *
     * @returns {Uint8Array|null}
     */
    buildModernBorderEdgeGrid (arg0_svea_root) {
      //Guard clauses
      if (!arg0_svea_root) return null;
      let ne_path = path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_admin_0_countries.geojson");
      if (!fs.existsSync(ne_path)) return null;

      //Declare local instance variables
      let h = 2160;
      let w = 4320;
      let grid = new Uint8Array(w*h);

      //Function body
      let gj = JSON.parse(fs.readFileSync(ne_path, "utf8"));
      let feats = Array.isArray(gj.features) ? gj.features : [];
      let drawRing = function (arg0_ring) {
        for (let i = 1; i < arg0_ring.length; i++) {
          let x0 = (arg0_ring[i - 1][0] + 180.0)*w/360.0;
          let y0 = (90.0 - arg0_ring[i - 1][1])*h/180.0;
          let x1 = (arg0_ring[i][0] + 180.0)*w/360.0;
          let y1 = (90.0 - arg0_ring[i][1])*h/180.0;
          let steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
          if (steps > 400) continue;
          for (let s = 0; s <= steps; s++) {
            let t = s/steps;
            let c = Math.min(w - 1, Math.max(0, Math.floor(x0 + (x1 - x0)*t)));
            let r = Math.min(h - 1, Math.max(0, Math.floor(y0 + (y1 - y0)*t)));
            grid[r*w + c] = 1;
          }
        }
      };

      for (let i = 0; i < feats.length; i++) {
        let g = feats[i] && feats[i].geometry;
        if (!g || !g.coordinates) continue;
        if (g.type === "Polygon" && g.coordinates[0]) drawRing(g.coordinates[0]);
        else if (g.type === "MultiPolygon") {
          for (let p = 0; p < g.coordinates.length; p++)
            if (g.coordinates[p][0]) drawRing(g.coordinates[p][0]);
        }
      }

      //Return statement
      return grid;
    },

    /**
     * Parses CLI arguments for `audit_areal_masks.js`.
     * @alias areal_masks_auditor.parseCliArgs
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {Object}
     */
    parseCliArgs (arg0_argv) {
      //Convert from parameters
      let argv = Array.isArray(arg0_argv) ? arg0_argv : [];

      //Declare local instance variables
      let args = {
        audit_subadmin: false,
        has_micro_islands: false,
        render_overlays: false,
        require_auditor_signoff: false,
        require_subadmin_hyde: false,
        require_subadmin_signoff: false,
        target: ""
      };

      //Function body
      for (let i = 0; i < argv.length; i++) {
        let tok = String(argv[i] || "");
        if (tok === "--audit-subadmin") args.audit_subadmin = true;
        else if (tok === "--render-overlays") args.render_overlays = true;
        else if (tok === "--require-auditor-signoff") args.require_auditor_signoff = true;
        else if (tok === "--require-subadmin-hyde") args.require_subadmin_hyde = true;
        else if (tok === "--require-subadmin-signoff") args.require_subadmin_signoff = true;
        else if (tok === "--has-micro-islands") args.has_micro_islands = true;
        else if (!tok.startsWith("--") && !args.target) args.target = tok;
      }

      //Return statement
      return args;
    },

    /**
     * Fast `sharp` bbox crop overlay renderer for optical `read_file` visual QA (`< 80 ms` per mask).
     * @alias areal_masks_auditor.renderBboxOverlayCrop
     *
     * @param {string} arg0_mask_path
     * @param {Array<number>} arg1_bounds
     * @param {Array<Object>} arg2_points
     * @param {string} arg3_out_path
     *
     * @returns {Promise<void>}
     */
    async renderBboxOverlayCrop (arg0_mask_path, arg1_bounds, arg2_points, arg3_out_path) {
      //Convert from parameters
      let bounds = arg1_bounds;
      let mask_path = arg0_mask_path;
      let out_path = arg3_out_path;
      let points = Array.isArray(arg2_points) ? arg2_points : [];

      //Declare local instance variables
      let r0 = Math.max(0, bounds[0] - 16);
      let r1 = Math.min(2160, bounds[1] + 17);
      let c0 = Math.max(0, bounds[2] - 20);
      let c1 = Math.min(4320, bounds[3] + 21);
      let cw = Math.max(1, c1 - c0);
      let ch = Math.max(1, r1 - r0);
      let scale = Math.min(4, Math.max(1, Math.floor(1200/Math.max(cw, ch))));
      let ow = cw*scale;
      let oh = ch*scale;

      //Function body
      fs.mkdirSync(path.dirname(out_path), { recursive: true });
      let circles = [];
      let stride = Math.max(1, Math.floor(points.length/2500));
      for (let i = 0; i < points.length; i += stride) {
        let pt = points[i];
        let x = (pt.col - c0 + 0.5)*scale;
        let y = (pt.row - r0 + 0.5)*scale;
        if (x < 0 || x > ow || y < 0 || y > oh) continue;
        let col = pt.hit ? "#1f77b4" : "#d62728";
        circles.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${pt.hit ? 2.2 : 3.5}" fill="${col}" stroke="#ffffff" stroke-width="0.5"/>`);
      }
      let svg = Buffer.from(`<svg width="${ow}" height="${oh}" xmlns="http://www.w3.org/2000/svg">${circles.join("")}</svg>`);

      await sharp(mask_path)
        .extract({ height: ch, left: c0, top: r0, width: cw })
        .resize(ow, oh, { kernel: sharp.kernel.nearest })
        .flatten({ background: { b: 248, g: 245, r: 240 } })
        .composite([{ input: svg, left: 0, top: 0 }])
        .png()
        .toFile(out_path);
    },

    /**
     * Resolves a target path into a manifest path or single mask path.
     * @alias areal_masks_auditor.resolveTarget
     *
     * @param {string} arg0_target
     *
     * @returns {{ mode: string, path: string }|null}
     */
    resolveTarget (arg0_target) {
      //Convert from parameters
      let abs_p = path.resolve(arg0_target || ".");

      //Guard clauses
      if (!fs.existsSync(abs_p)) return null;

      //Function body
      let st = fs.statSync(abs_p);
      if (st.isFile()) {
        if (/\.json5?$/i.test(abs_p)) return { mode: "manifest", path: abs_p };
        if (/_areal_mask\.png$/i.test(abs_p)) return { mode: "single", path: abs_p };
        return null;
      }
      let files = fs.readdirSync(abs_p).sort();
      for (let i = 0; i < files.length; i++)
        if (/areal_masks.*\.json5?$/i.test(files[i]))
          return { mode: "manifest", path: path.join(abs_p, files[i]) };
      let man_dir = path.join(abs_p, "manifests");
      if (fs.existsSync(man_dir) && fs.statSync(man_dir).isDirectory()) {
        let m_files = fs.readdirSync(man_dir).sort();
        for (let i = 0; i < m_files.length; i++)
          if (/areal_masks.*\.json5?$/i.test(m_files[i]))
            return { mode: "manifest", path: path.join(man_dir, m_files[i]) };
      }
      for (let i = 0; i < files.length; i++)
        if (/_areal_mask\.png$/i.test(files[i]))
          return { mode: "single", path: path.join(abs_p, files[i]) };

      //Return statement
      return null;
    }
  };

  if (require.main === module) {
    let cli = areal_masks_auditor.parseCliArgs(process.argv.slice(2));
    let resolved = areal_masks_auditor.resolveTarget(cli.target);
    if (!resolved) {
      console.error(`[audit_areal_masks] Could not resolve areal mask or manifest from: ${cli.target}`);
      process.exit(1);
    }
    let run = (resolved.mode === "manifest") ?
      areal_masks_auditor.auditManifest(resolved.path, cli) :
      areal_masks_auditor.auditSingleMask(resolved.path, cli);
    run.then(function (arg0_res) {
      let warns = arg0_res.warnings || [];
      let errs = arg0_res.errors || [];
      for (let i = 0; i < Math.min(40, warns.length); i++) console.log(`[WARN] ${warns[i]}`);
      for (let i = 0; i < Math.min(40, errs.length); i++) console.error(`[FAIL] ${errs[i]}`);
      console.log(`[audit_areal_masks] Summary: masks=${arg0_res.mask_count || 1}, errors=${errs.length}, warnings=${warns.length}`);
      process.exit(errs.length > 0 ? 1 : 0);
    }).catch(function (arg0_err) {
      console.error("[audit_areal_masks] Fatal error:", arg0_err);
      process.exit(1);
    });
  } else if (typeof module !== "undefined" && module.exports) {
    module.exports = { areal_masks_auditor: areal_masks_auditor };
  }
}

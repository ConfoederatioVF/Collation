//Import libraries
let fs = require("fs");
let path = require("path");

let MONO_FONT_SUBSTRINGS = [
  "lmmono",
  "courier",
  "consolas",
  "inconsolata",
  "dejavusansmono",
  "cmtt",
  "lmtt",
  "firacode",
  "jetbrainsmono"
];

let QQ_PATTERN = /(?:Table|Figure|Fig\.|Section|Eq\.|\[\s*)\?\?|\?\?\s*\]|(?<![A-Za-z0-9?])\?\?(?![A-Za-z0-9?])/g;

/**
 * Checks whether a PDF font name matches any monospace fallback substring.
 * @alias pdf_geometry_probe.isMonoFont
 *
 * @param {string} arg0_font_name
 *
 * @returns {boolean}
 */
function isMonoFont (arg0_font_name) {
  //Convert from parameters
  let lower = String(arg0_font_name || "").toLowerCase();

  //Function body
  for (let i = 0; i < MONO_FONT_SUBSTRINGS.length; i++)
    if (lower.includes(MONO_FONT_SUBSTRINGS[i])) return true;

  //Return statement
  return false;
}

/**
 * Extracts text blocks, individual lines with spans, plain page text, and bounding boxes
 * from a MuPDF `Page` using `StructuredText.walk`.
 * @alias pdf_geometry_probe.extractPageStructure
 *
 * @param {Object} arg0_page
 *
 * @returns {{ blocks: Array<Object>, lines: Array<Object>, max_x1: number, plain_text: string }}
 */
function extractPageStructure (arg0_page) {
  //Convert from parameters
  let page = arg0_page;

  //Declare local instance variables.
  let blocks = [];
  let cur_block = null;
  let cur_line = null;
  let lines = [];
  let max_x1 = 0;
  let st = page.toStructuredText("preserve-whitespace");
  let text_parts = [];

  //Function body
  try {
    st.walk({
      beginTextBlock (arg0_bbox) {
        cur_block = { bbox: arg0_bbox, lines: [] };
        blocks.push(cur_block);
      },
      endTextBlock () {
        if (cur_block && cur_block.lines.length > 0) text_parts.push("\n");
        cur_block = null;
      },
      beginLine (arg0_bbox) {
        cur_line = { bbox: arg0_bbox, spans_map: new Map(), spans: [], text_chars: [] };
      },
      onChar (arg0_chr, arg1_origin, arg2_font, arg3_size) {
        if (!cur_line) return;
        cur_line.text_chars.push(arg0_chr);
        let fname = arg2_font ? arg2_font.getName() : "";
        let fsize = Number(arg3_size) || 0;
        let skey = `${fname}\0${fsize.toFixed(2)}`;
        let span = cur_line.spans_map.get(skey);

        if (!span) {
          span = { font: fname, size: fsize, text: "" };
          cur_line.spans_map.set(skey, span);
          cur_line.spans.push(span);
        }
        span.text += arg0_chr;
      },
      endLine () {
        if (!cur_line) return;
        let full_text = cur_line.text_chars.join("");
        let rec = { bbox: cur_line.bbox, spans: cur_line.spans, text: full_text };
        if (cur_block) cur_block.lines.push(rec);
        lines.push(rec);
        text_parts.push(`${full_text}\n`);
        cur_line = null;
      }
    });
  } finally {
    if (typeof st.destroy === "function") st.destroy();
  }

  for (let i = 0; i < blocks.length; i++) {
    let bx1 = Number(blocks[i].bbox[2]) || 0;
    if (bx1 > max_x1) max_x1 = bx1;
  }

  //Return statement
  return {
    blocks: blocks,
    lines: lines,
    max_x1: max_x1,
    plain_text: text_parts.join("")
  };
}

/**
 * Extracts all BaseFont names registered on a PDF page's `Resources/Font` dictionary.
 * @alias pdf_geometry_probe.getPageFontNames
 *
 * @param {Object|null} arg0_pdf_doc
 * @param {number} arg1_page_idx
 *
 * @returns {Array<string>}
 */
function getPageFontNames (arg0_pdf_doc, arg1_page_idx) {
  //Convert from parameters
  let pdf_doc = arg0_pdf_doc;
  let page_idx = arg1_page_idx;

  //Guard clause
  if (!pdf_doc) return [];

  //Declare local instance variables.
  let names = [];

  //Function body
  try {
    let page_obj = pdf_doc.findPage(page_idx);
    let resources = page_obj ? page_obj.get("Resources") : null;
    let fonts_obj = resources ? resources.get("Font") : null;

    if (fonts_obj && typeof fonts_obj.forEach === "function")
      fonts_obj.forEach((arg0_val, arg1_key) => {
        try {
          let bf = arg0_val ? arg0_val.get("BaseFont") : null;
          let nm = bf ? bf.asName() : String(arg1_key);
          if (nm) names.push(nm);
        } catch (e) {}
      });
  } catch (e) {}

  //Return statement
  return names;
}

/**
 * Returns `(orphaned_list, shallow_list)` for Page-1 bottom Jost-Bold / Abstract headings.
 * @alias pdf_geometry_probe.probePage1OrphanedHeadings
 *
 * @param {Array<Object>} arg0_lines
 * @param {number} arg1_page_h
 *
 * @returns {{ orphaned: Array<Object>, shallow: Array<Object> }}
 */
function probePage1OrphanedHeadings (arg0_lines, arg1_page_h) {
  //Convert from parameters
  let lines = arg0_lines;
  let page_h = arg1_page_h;

  //Declare local instance variables.
  let visual_lines = [];

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let ln = lines[i];
    let line_text = (ln.text || "").trim();
    if (!line_text) continue;

    let y0 = Number(ln.bbox[1]);
    let y1 = Number(ln.bbox[3]);
    if (y0 > page_h - 45.0 && (/^\d+$/.test(line_text) || line_text.length < 40)) continue;

    let max_size = 0.0;
    let is_jost_bold = false;

    for (let x = 0; x < ln.spans.length; x++) {
      let sp = ln.spans[x];
      let sz = Number(sp.size) || 0.0;
      if (sz > max_size) max_size = sz;

      let fl = String(sp.font || "").toLowerCase();
      if (fl.includes("jost") && fl.includes("bold") && sz >= 10.3) is_jost_bold = true;
    }

    let is_caption = /^(?:Figure|Fig\.?|Table|Note|Source)\s*\d*\s*[:.]/i.test(line_text);
    visual_lines.push({
      is_caption: is_caption,
      is_jost_bold: is_jost_bold,
      max_size: max_size,
      text: line_text,
      y0: y0,
      y1: y1
    });
  }

  let orphaned = [];
  let shallow = [];

  for (let i = 0; i < visual_lines.length; i++) {
    let line_info = visual_lines[i];
    if (line_info.is_caption) continue;

    let is_abstract_hdr = /^(?:\d+(?:\.\d+)*\.?\s+)?abstract$/i.test(line_info.text) && line_info.max_size >= 10.3;
    let is_bottom_section_hdr = line_info.is_jost_bold && line_info.max_size <= 14.5 && line_info.y0 >= page_h*0.52;
    if (!is_abstract_hdr && !is_bottom_section_hdr) continue;

    let body_lines_below = 0;
    for (let x = 0; x < visual_lines.length; x++) {
      let below = visual_lines[x];
      if (below === line_info || below.y0 <= line_info.y1 - 1.0) continue;
      if (below.is_caption || below.is_jost_bold) continue;
      if (below.text.length >= 25) body_lines_below++;
    }

    let rec = {
      body_lines_below: body_lines_below,
      text: line_info.text,
      y0: Math.round(line_info.y0*10)/10
    };
    if (body_lines_below < 2) orphaned.push(rec);
    else if (body_lines_below === 2) shallow.push(rec);
  }

  //Return statement
  return { orphaned: orphaned, shallow: shallow };
}

/**
 * Measures interior vertical ink occupancy across body pages (excluding title/final/Sources pages).
 * @alias pdf_geometry_probe.probeDeadspace
 *
 * @param {Object} arg0_mupdf
 * @param {Object} arg1_doc
 * @param {Array<Object>} arg2_page_structs
 *
 * @returns {{ deadspace_errors: Array<Object>, deadspace_warnings: Array<Object> }}
 */
function probeDeadspace (arg0_mupdf, arg1_doc, arg2_page_structs) {
  //Convert from parameters
  let mupdf = arg0_mupdf;
  let doc = arg1_doc;
  let page_structs = arg2_page_structs;

  //Declare local instance variables.
  let pages = page_structs.length;
  if (pages < 3) return { deadspace_errors: [], deadspace_warnings: [] };

  let deadspace_errors = [];
  let deadspace_warnings = [];
  let in_sources_section = false;

  //Function body
  for (let page_idx = 1; page_idx < pages - 1; page_idx++) {
    let txt = page_structs[page_idx].plain_text || "";
    if (/^\s*(?:Sources|Footnotes|Appendix)\s*$/m.test(txt)) {
      in_sources_section = true;
      continue;
    }
    if (in_sources_section) continue;

    let next_txt = (page_structs[page_idx + 1].plain_text || "").trimStart();
    if (/^(?:Sources|Appendix)\b/.test(next_txt)) continue;

    let page = doc.loadPage(page_idx);
    let bounds = page.getBounds();
    let page_h = Number(bounds[3]) - Number(bounds[1]);
    let top_m = 68.0;
    let bot_m = page_h - 68.0;
    let printable_h = Math.max(1.0, bot_m - top_m);
    let intervals = [];

    let blks = page_structs[page_idx].blocks;
    for (let b = 0; b < blks.length; b++) {
      let bb = blks[b].bbox;
      let y0 = Math.max(top_m, Math.min(bot_m, Number(bb[1])));
      let y1 = Math.max(top_m, Math.min(bot_m, Number(bb[3])));
      if (y1 - y0 >= 3.0) intervals.push([y0, y1]);
    }

    let dev = new mupdf.Device({
      fillImage (arg0_img, arg1_ctm) {
        let ys = [arg1_ctm[5], arg1_ctm[1] + arg1_ctm[5], arg1_ctm[3] + arg1_ctm[5], arg1_ctm[1] + arg1_ctm[3] + arg1_ctm[5]];
        let y0 = Math.max(top_m, Math.min(bot_m, Math.min(...ys)));
        let y1 = Math.max(top_m, Math.min(bot_m, Math.max(...ys)));
        if (y1 - y0 >= 8.0) intervals.push([y0, y1]);
      },
      fillPath (arg0_path, arg1_even_odd, arg2_ctm) {
        let rb = arg0_path.getBounds(null, arg2_ctm);
        let y0 = Math.max(top_m, Math.min(bot_m, Number(rb[1])));
        let y1 = Math.max(top_m, Math.min(bot_m, Number(rb[3])));
        let w = Number(rb[2]) - Number(rb[0]);
        if (y1 - y0 >= 4.0 && w >= 20.0) intervals.push([y0, y1]);
      },
      strokePath (arg0_path, arg1_stroke, arg2_ctm) {
        let rb = arg0_path.getBounds(arg1_stroke, arg2_ctm);
        let y0 = Math.max(top_m, Math.min(bot_m, Number(rb[1])));
        let y1 = Math.max(top_m, Math.min(bot_m, Number(rb[3])));
        let w = Number(rb[2]) - Number(rb[0]);
        if (y1 - y0 >= 4.0 && w >= 20.0) intervals.push([y0, y1]);
      }
    });

    try {
      page.run(dev, mupdf.Matrix.identity);
    } finally {
      if (typeof dev.close === "function") dev.close();
      if (typeof dev.destroy === "function") dev.destroy();
    }

    if (intervals.length === 0) {
      deadspace_errors.push({ blank: true, max_gap_pct: 100.0, occ_pct: 0.0, page: page_idx + 1 });
      continue;
    }

    intervals.sort((a, b) => (a[0] !== b[0]) ? a[0] - b[0] : a[1] - b[1]);
    let merged = [[intervals[0][0], intervals[0][1]]];
    for (let x = 1; x < intervals.length; x++) {
      let prev = merged[merged.length - 1];
      let cur = intervals[x];
      if (cur[0] <= prev[1] + 6.0) prev[1] = Math.max(prev[1], cur[1]);
      else merged.push([cur[0], cur[1]]);
    }

    let occupied_pt = 0;
    for (let x = 0; x < merged.length; x++) occupied_pt += (merged[x][1] - merged[x][0]);
    let occ_ratio = occupied_pt/printable_h;
    let gaps = [merged[0][0] - top_m, bot_m - merged[merged.length - 1][1]];
    for (let x = 0; x < merged.length - 1; x++) gaps.push(merged[x + 1][0] - merged[x][1]);
    let max_gap_ratio = (gaps.length > 0) ? Math.max(...gaps)/printable_h : 0.0;

    if (occ_ratio < 0.35 || max_gap_ratio > 0.55) {
      deadspace_errors.push({
        blank: false,
        max_gap_pct: Math.round(max_gap_ratio*1000)/10,
        occ_pct: Math.round(occ_ratio*1000)/10,
        page: page_idx + 1
      });
    } else if (occ_ratio < 0.48) {
      deadspace_warnings.push({
        occ_pct: Math.round(occ_ratio*1000)/10,
        page: page_idx + 1
      });
    }
  }

  //Return statement
  return { deadspace_errors: deadspace_errors, deadspace_warnings: deadspace_warnings };
}

/**
 * Inspects one compiled PDF via `mupdf` WASM and returns geometry/typography metrics.
 * @alias pdf_geometry_probe.probeSinglePdf
 *
 * @param {Object} arg0_mupdf
 * @param {string} arg1_pdf_path
 *
 * @returns {Object}
 */
function probeSinglePdf (arg0_mupdf, arg1_pdf_path) {
  //Convert from parameters
  let mupdf = arg0_mupdf;
  let pdf_path = arg1_pdf_path;

  //Declare local instance variables.
  let doc = null;

  //Function body
  try {
    doc = mupdf.Document.openDocument(fs.readFileSync(pdf_path), "application/pdf");
  } catch (e) {
    return { error: String(e && e.message ? e.message : e), pages: 0 };
  }

  let continued_banners = 0;
  let max_x1 = 0.0;
  let mono_pages = [];
  let mono_single_page_spans = 0;
  let p1_chars = 0;
  let p1_orphaned = [];
  let p1_shallow = [];
  let pages = doc.countPages();
  let page_structs = [];
  let pdf_doc = null;
  let qq_pages = [];
  let tofu_chars = 0;

  try {
    try {
      pdf_doc = doc.asPDF();
    } catch (e) {
      pdf_doc = null;
    }

    for (let page_idx = 0; page_idx < pages; page_idx++) {
      let page = doc.loadPage(page_idx);
      let ps = extractPageStructure(page);
      page_structs.push(ps);
      if (ps.max_x1 > max_x1) max_x1 = ps.max_x1;

      if (page_idx === 0) {
        let bounds0 = page.getBounds();
        let page_h0 = Number(bounds0[3]) - Number(bounds0[1]);
        p1_chars = ps.plain_text.trim().length;
        let p1_hdrs = probePage1OrphanedHeadings(ps.lines, page_h0);
        p1_orphaned = p1_hdrs.orphaned;
        p1_shallow = p1_hdrs.shallow;
      }

      let font_names = getPageFontNames(pdf_doc, page_idx);
      let has_mono = font_names.some(isMonoFont);
      if (!has_mono) {
        outer_line_loop:
        for (let l = 0; l < ps.lines.length; l++)
          for (let s = 0; s < ps.lines[l].spans.length; s++)
            if (isMonoFont(ps.lines[l].spans[s].font)) {
              has_mono = true;
              break outer_line_loop;
            }
      }
      if (has_mono) mono_pages.push(page_idx + 1);

      let page_text = ps.plain_text;
      if (page_text.includes("(Continued from previous page)")) continued_banners++;

      for (let c = 0; c < page_text.length; c++) {
        let code = page_text.charCodeAt(c);
        if (code === 0xFFFD || code === 0) tofu_chars++;
      }

      let qq_matches = page_text.match(QQ_PATTERN);
      if (qq_matches && qq_matches.length > 0)
        qq_pages.push({ count: qq_matches.length, page: page_idx + 1 });
    }

    if (mono_pages.length === 1) {
      let mp_lines = page_structs[mono_pages[0] - 1].lines;
      for (let l = 0; l < mp_lines.length; l++) {
        let spans = mp_lines[l].spans;
        for (let s = 0; s < spans.length; s++)
          if (spans[s].text.trim() && isMonoFont(spans[s].font)) mono_single_page_spans++;
      }
    }

    let { deadspace_errors, deadspace_warnings } = probeDeadspace(mupdf, doc, page_structs);
    let qq_hits = qq_pages.reduce((acc, item) => acc + item.count, 0);

    //Return statement
    return {
      continued_banners: continued_banners,
      deadspace_errors: deadspace_errors,
      deadspace_warnings: deadspace_warnings,
      error: null,
      is_blank_page1: pages >= 1 && p1_chars < 80,
      max_x1: Math.round(max_x1*100)/100,
      mono_pages: mono_pages,
      mono_single_page_spans: mono_single_page_spans,
      p1_chars: p1_chars,
      page1_orphaned_headings: p1_orphaned,
      page1_shallow_headings: p1_shallow,
      pages: pages,
      qq_hits: qq_hits,
      qq_pages: qq_pages,
      tofu_chars: tofu_chars
    };
  } finally {
    if (doc && typeof doc.destroy === "function") doc.destroy();
  }
}

/**
 * Probes an array of PDF file paths using `mupdf` WASM and returns `{ [abs_path]: metrics }`.
 * @alias pdf_geometry_probe.probePdfBatch
 *
 * @param {Array<string>} arg0_pdf_paths
 *
 * @returns {Promise<Object>}
 */
async function probePdfBatch (arg0_pdf_paths) {
  //Convert from parameters
  let pdf_paths = Array.isArray(arg0_pdf_paths) ? arg0_pdf_paths : [];

  //Guard clause
  if (pdf_paths.length === 0) return {};

  //Declare local instance variables.
  let mupdf = await import("mupdf");
  let results = {};

  //Function body
  for (let i = 0; i < pdf_paths.length; i++) {
    let abs_p = path.resolve(String(pdf_paths[i]));
    results[abs_p] = probeSinglePdf(mupdf, abs_p);
  }

  //Return statement
  return results;
}

module.exports = {
  MONO_FONT_SUBSTRINGS: MONO_FONT_SUBSTRINGS,
  probeDeadspace: probeDeadspace,
  probePage1OrphanedHeadings: probePage1OrphanedHeadings,
  probePdfBatch: probePdfBatch,
  probeSinglePdf: probeSinglePdf
};

if (require.main === module) {
  let args = process.argv.slice(2);
  let manifest_path = null;
  let pdf_list = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--manifest" && i + 1 < args.length) {
      manifest_path = args[++i];
    } else if (!args[i].startsWith("-")) {
      pdf_list.push(args[i]);
    }
  }

  if (manifest_path && fs.existsSync(manifest_path)) {
    let data = JSON.parse(fs.readFileSync(manifest_path, "utf8"));
    if (Array.isArray(data))
      for (let i = 0; i < data.length; i++) pdf_list.push(String(data[i]));
  }

  probePdfBatch(pdf_list).then((arg0_results) => {
    process.stdout.write(`${JSON.stringify(arg0_results)}\n`);
  }).catch((arg0_err) => {
    console.error(`[pdf_geometry_probe] Failed:`, arg0_err);
    process.exit(1);
  });
}

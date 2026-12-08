let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

/**
 * Compares `population_regional/_intellte/` assets against upstream Project 1746 Intellte rticles template files.
 * Reports exact matches, upstream drift, and Viscount-specific extensions without overwriting Viscount enhancements.
 *
 * @param {Object} [arg0_options]
 *  @param {string} [arg0_options.intellte_root="E:/Active Projects/Project 1746 - Intellte"]
 *
 * @returns {{ checked: number, matches: Array<string>, drifted: Array<string> }}
 */
function checkIntellteDrift (arg0_options) {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {};

  //Declare local instance variables
  let checked = 0;
  let drifted = [];
  let intellte_root = path.resolve(options.intellte_root || "E:/Active Projects/Project 1746 - Intellte");
  let local_dir = __dirname;
  let matches = [];
  let pairs = [
    { local: "crd-mla-numeric.csl", upstream: "core/rticles/intellte/skeleton/crd-mla-numeric.csl" },
    { local: "crd_logo.png", upstream: "core/rticles/intellte/resources/crd_logo.png" },
    { local: "intellte.cls", upstream: "core/rticles/intellte/skeleton/intellte.cls" },
    { local: "template.tex", upstream: "core/rticles/intellte/resources/template.tex" }
  ];

  //Function body
  for (let i = 0; i < pairs.length; i++) {
    let dst_abs = path.join(local_dir, pairs[i].local);
    let src_abs = path.join(intellte_root, pairs[i].upstream);
    if (!fs.existsSync(src_abs) || !fs.existsSync(dst_abs)) continue;
    checked++;
    let h_dst = crypto.createHash("sha256").update(fs.readFileSync(dst_abs)).digest("hex");
    let h_src = crypto.createHash("sha256").update(fs.readFileSync(src_abs)).digest("hex");
    if (h_dst === h_src) matches.push(pairs[i].local);
    else drifted.push(pairs[i].local);
  }

  //Return statement
  return { checked: checked, drifted: drifted, matches: matches };
}

if (require.main === module) {
  let res = checkIntellteDrift();
  console.log("[_intellte/sync_from_intellte]", res);
}

module.exports = { checkIntellteDrift };

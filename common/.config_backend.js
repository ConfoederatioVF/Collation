global.config = {};
config.actions = {};
config.defines = {};
config.features = {};
config.localisation = {};
config.mapmodes = {};

//Load common/defines/nwm_defines.json5 into config.defines.NWM
{
  let local_fs = global.fs || require("fs");
  let local_json5 = global.JSON5 || require("json5");
  let local_path = global.path || require("path");
  let candidate_paths = [];
  let nwm_defines_path = "";

  if (typeof __dirname !== "undefined")
    candidate_paths.push(local_path.join(__dirname, "defines", "nwm_defines.json5"));
  if (global.main_dir)
    candidate_paths.push(local_path.join(global.main_dir, "common", "defines", "nwm_defines.json5"));
  candidate_paths.push(local_path.join(process.cwd(), "common", "defines", "nwm_defines.json5"));

  for (let i = 0; i < candidate_paths.length; i++)
    if (local_fs.existsSync(candidate_paths[i])) {
      nwm_defines_path = candidate_paths[i];
      break;
    }

  if (nwm_defines_path) {
    try {
      let nwm_raw = local_fs.readFileSync(nwm_defines_path, "utf8");
      let nwm_parsed = local_json5.parse(nwm_raw);

      if (nwm_parsed && Array.isArray(nwm_parsed.years))
        config.defines.NWM = nwm_parsed;
    } catch (e) {
      console.error("[config_backend] Failed to parse nwm_defines.json5:", e);
    }
  }
}
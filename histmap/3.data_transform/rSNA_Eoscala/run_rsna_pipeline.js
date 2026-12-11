'use strict'

let path = require('path')
let { spawnSync } = require('child_process')
let { loadRsnaConfigs } = require('./rsna_config')
let { runStageA } = require('./A_ingest_br_mitchell')
let { runStageB } = require('./B_align_wid')
let { runStageBRegions } = require('./B_wid_regional_fallbacks')
let { runStageC } = require('./C_align_global_collaboratory')
let { runStageD } = require('./D_vectorise_and_join_masks')
let { runStageDLink } = require('./D_link_defacto_states')
let { runStageE } = require('./E_harmonise_and_build_store')
let { runStageF } = require('./F_export_rsna_rasters')

/**
 * Standalone entry point for the rSNA_Eoscala historical national accounting pipeline.
 * Functionally independent of NWM.js and wealth_income_WID.js.
 *
 * @returns {Promise<void>}
 */
async function main () {
  let argv = process.argv.slice(2)
  let stage_filter = null
  let run_qa = argv.includes('--qa')

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--stage' && argv[i + 1])
      stage_filter = argv[i + 1].toUpperCase().split(',')
  }

  let shouldRun = function (arg0_stage) {
    return !stage_filter || stage_filter.includes(arg0_stage)
  }

  let t0 = Date.now()
  console.log('[rSNA_Eoscala] Starting standalone national accounting pipeline...')

  if (shouldRun('A')) runStageA()
  if (shouldRun('B')) await runStageB()
  if (shouldRun('B_REGIONS')) await runStageBRegions()
  if (shouldRun('C')) runStageC()
  if (shouldRun('D')) runStageD()
  if (shouldRun('D_LINK')) runStageDLink()
  if (shouldRun('E')) runStageE()
  if (shouldRun('F')) await runStageF()

  if (run_qa) {
    let cfg = loadRsnaConfigs()
    let qa_script = path.join(cfg.qa_dir, 'qa_rsna_coverage.py')
    let py = spawnSync('python', [qa_script, '--output-root', cfg.output_root, '--qa-dir', cfg.qa_dir], {
      encoding: 'utf8',
    })
    if (py.stdout) console.log(py.stdout.trim())
    if (py.stderr) console.error(py.stderr.trim())
  }

  console.log(`[rSNA_Eoscala] Pipeline finished in ${((Date.now() - t0) / 1000).toFixed(1)}s.`)
}

main().catch((arg0_err) => {
  console.error('[rSNA_Eoscala] Fatal error:', arg0_err)
  process.exit(1)
})

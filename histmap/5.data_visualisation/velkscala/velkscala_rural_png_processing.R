#' Entrypoint for Velkscala rural and periurban population plots and animated GIF
#'
#' Ported from Stadestér `stadester_rural_png_processing.R` to process canonical
#' final Velkscala `float32` GeoPNG rasters across all 219 timesteps.

local({
  cmd_args <- commandArgs(trailingOnly = FALSE)
  file_flag <- grep("^--file=", cmd_args, value = TRUE)
  script_dir <- if (length(file_flag) > 0L) {
    normalizePath(dirname(sub("^--file=", "", file_flag[1L])), winslash = "/", mustWork = FALSE)
  } else {
    normalizePath(getwd(), winslash = "/", mustWork = FALSE)
  }

  source(file.path(script_dir, "velkscala_gif_pipeline.R"), local = FALSE)
  opts <- parseCliOptions(commandArgs(trailingOnly = TRUE))
  runVelkscalaLayerPipeline("rural", opts)
})

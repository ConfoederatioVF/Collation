#' Master runner for all Velkscala population heatmaps, benchmark grids, and GIFs
#'
#' Executes urban, rural, and total population visualisation pipelines sequentially
#' using the shared `velkscala_gif_pipeline.R` module.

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
  target_layers <- c("urban", "rural", "population")

  for (layer_key in target_layers) {
    message(sprintf("=== Running Velkscala visualisation layer: %s ===", layer_key))
    runVelkscalaLayerPipeline(layer_key, opts)
    invisible(gc(FALSE))
  }
})

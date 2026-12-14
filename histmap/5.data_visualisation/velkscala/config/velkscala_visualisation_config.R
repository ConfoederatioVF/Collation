#' Build Velkscala visualisation configuration
#'
#' Returns the canonical paths, CRS definitions, layer metadata, log-scale
#' bounds, benchmark epochs, and animation settings for Velkscala visualisations.
#'
#' @param arg0_base_dir Character path to `histmap/5.data_visualisation/velkscala`.
#' @return Named list containing all visualisation configuration options.
getVelkscalaVisualisationConfig <- function (arg0_base_dir) {
  #Convert from parameters
  base_dir <- normalizePath(arg0_base_dir, winslash = "/", mustWork = FALSE)

  #Declare local instance variables
  input_root <- normalizePath(
    file.path(base_dir, "..", "..", "2.data_cleaning", "population_Velkscala"),
    winslash = "/",
    mustWork = FALSE
  )
  output_root <- file.path(base_dir, "output")

  #Return statement
  return(list(
    benchmark_years = c(
      -10000L, -5000L, -3000L, -1000L, 0L, 500L,
      1000L, 1500L, 1750L, 1850L, 1950L, 2026L
    ),
    crs = list(
      equal_earth = "+proj=eqearth +datum=WGS84",
      wgs84 = "EPSG:4326"
    ),
    gif = list(
      base_1yr_cs = 10L,
      chronological_pacing = TRUE,
      compressed_presets = list(
        list(colors = 128L, fuzz = "2%", resize = NULL),
        list(colors = 128L, fuzz = "3%", resize = "1440x840"),
        list(colors = 128L, fuzz = "3%", resize = "1280x747"),
        list(colors = 96L, fuzz = "4%", resize = "1200x700"),
        list(colors = 96L, fuzz = "5%", resize = "1080x630"),
        list(colors = 64L, fuzz = "5%", resize = "960x560"),
        list(colors = 64L, fuzz = "6%", resize = "840x490")
      ),
      compressed_suffix = "_20mb",
      compressed_target_mb = 20,
      density_exponent = log10(3),
      dispose = "background",
      final_frame_hold_cs = 150L,
      fps = 5L,
      loop = 0L,
      max_delay_cs = 120L,
      min_delay_cs = 8L,
      optimize = FALSE,
      prehistory_scale = 0.16
    ),
    grid = list(
      bg = "white",
      ncol = 4L,
      nrow = 3L,
      tile_geometry = "900x525+6+6",
      tile_scale = "900x525"
    ),
    input_root = input_root,
    layers = list(
      population = list(
        input_subdir = "population_rasters",
        min_display_value = 0.1,
        output_prefix = "velkscala_population_",
        output_subdir = "velkscala_population_heatmaps",
        point_size = 0.1,
        raster_prefix = "population_",
        scale_breaks = c(1, 10, 100, 1e3, 1e4, 1e5, 1e6, 5e6),
        scale_limits = c(1, 5e6),
        subtitle_label = "Total Population"
      ),
      rural = list(
        input_subdir = "population_rural_rasters",
        min_display_value = 0.1,
        output_prefix = "velkscala_rural_",
        output_subdir = "velkscala_rural_heatmaps",
        point_size = 0.1,
        raster_prefix = "population_rural_",
        scale_breaks = c(1, 10, 100, 1e3, 1e4, 1e5, 1e6, 5e6),
        scale_limits = c(1, 5e6),
        subtitle_label = "Rural & Periurban Population"
      ),
      urban = list(
        input_subdir = "population_urban_rasters",
        min_display_value = 1,
        output_prefix = "velkscala_urban_",
        output_subdir = "velkscala_urban_heatmaps",
        point_size = 0.4,
        raster_prefix = "population_urban_",
        scale_breaks = c(1, 10, 100, 1e3, 1e4, 1e5, 1e6, 5e6),
        scale_limits = c(1, 5e6),
        subtitle_label = "Urban Population"
      )
    ),
    output_root = output_root,
    plot = list(
      dpi = 150L,
      height_in = 7,
      palette = "plasma",
      width_in = 12
    ),
    workers = 8L
  ))
}

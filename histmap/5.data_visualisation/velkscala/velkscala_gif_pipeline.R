#' Build a 4x3 benchmark showcase grid PNG for a Velkscala layer
#'
#' Selects rendered frames matching `arg2_config$benchmark_years`, scales each
#' panel uniformly, and arranges them into a 4x3 montage asset.
#'
#' @param arg0_plot_dir Character path to directory containing rendered frame PNGs.
#' @param arg1_layer_cfg Named list for the active layer configuration.
#' @param arg2_config Named list returned by `getVelkscalaVisualisationConfig()`.
#' @param arg3_output_path Character path for the output benchmark grid PNG.
#' @return Character path written, or `NULL` if fewer than 2 benchmark frames exist.
buildVelkscalaBenchmarkGrid <- function (arg0_plot_dir, arg1_layer_cfg, arg2_config, arg3_output_path) {
  #Convert from parameters
  config <- arg2_config
  layer_cfg <- arg1_layer_cfg
  output_path <- arg3_output_path
  plot_dir <- arg0_plot_dir

  #Declare local instance variables
  benchmark_paths <- file.path(
    plot_dir,
    paste0(layer_cfg$output_prefix, config$benchmark_years, ".png")
  )
  existing_paths <- benchmark_paths[file.exists(benchmark_paths)]

  #Guard clause
  if (length(existing_paths) < 2L) {
    message(sprintf(
      "[Velkscala] Skipping benchmark grid (%s): fewer than 2 benchmark frames found.",
      layer_cfg$output_prefix
    ))
    return(NULL)
  }

  #Function body
  img_stack <- magick::image_read(existing_paths)
  scaled_stack <- magick::image_scale(img_stack, config$grid$tile_scale)
  tile_spec <- paste0(config$grid$ncol, "x", config$grid$nrow)
  montage_img <- magick::image_montage(
    scaled_stack,
    geometry = config$grid$tile_geometry,
    tile = tile_spec,
    bg = config$grid$bg
  )

  magick::image_write(montage_img, path = output_path, format = "png")
  rm(img_stack, scaled_stack, montage_img)
  invisible(gc(FALSE))
  message(sprintf("[Velkscala] Benchmark grid saved: %s", output_path))

  #Return statement
  return(output_path)
}


#' Build a chronological animated GIF from rendered Velkscala PNG frames
#'
#' Sorts frame paths numerically by year, builds an animated GIF via `magick`
#' (falling back to the CLI `magick.exe` if needed), and writes it to disk.
#'
#' @param arg0_png_paths Character vector of rendered frame PNG file paths.
#' @param arg1_raster_prefix Character filename prefix preceding the integer year.
#' @param arg2_gif_path Character path for the output animated GIF.
#' @param arg3_gif_cfg Named list containing `fps`, `loop`, `dispose`, and `optimize`.
#' @return Character path to the written GIF, or `NULL` if no input PNGs exist.
buildVelkscalaChronologicalGif <- function (arg0_png_paths, arg1_raster_prefix, arg2_gif_path, arg3_gif_cfg) {
  #Convert from parameters
  gif_cfg <- arg3_gif_cfg
  gif_path <- arg2_gif_path
  png_paths <- arg0_png_paths[file.exists(arg0_png_paths)]
  raster_prefix <- arg1_raster_prefix

  #Guard clause
  if (length(png_paths) == 0L) {
    message("[Velkscala] Skipping GIF creation: no input PNGs found.")
    return(NULL)
  }

  #Declare local instance variables
  year_pattern <- paste0("^", raster_prefix, "|\\.png$")
  years <- suppressWarnings(as.numeric(gsub(year_pattern, "", basename(png_paths))))
  valid_idx <- !is.na(years)
  ord <- order(years[valid_idx])
  ordered_pngs <- png_paths[valid_idx][ord]
  ordered_years <- years[valid_idx][ord]
  delays_cs <- computeVelkscalaFrameDelaysCs(ordered_years, gif_cfg)
  total_sec <- sum(delays_cs) / 100

  #Function body
  message(sprintf(
    "[Velkscala] Assembling GIF (%d frames, %.1fs total, %d..%d cs/frame) -> %s",
    length(ordered_pngs),
    total_sec,
    min(delays_cs),
    max(delays_cs),
    gif_path
  ))

  use_variable_delays <- length(unique(delays_cs)) > 1L
  gif_ok <- FALSE

  if (!use_variable_delays) {
    gif_ok <- tryCatch({
      img_list <- magick::image_read(ordered_pngs)
      gif_obj <- magick::image_animate(
        img_list,
        fps = gif_cfg$fps,
        loop = gif_cfg$loop,
        dispose = gif_cfg$dispose,
        optimize = isTRUE(gif_cfg$optimize)
      )
      magick::image_write(gif_obj, path = gif_path)
      rm(img_list, gif_obj)
      invisible(gc(FALSE))
      TRUE
    }, error = function (arg0_err) {
      message(sprintf("[Velkscala] R magick GIF assembly failed (%s); falling back to CLI magick.exe...", arg0_err$message))
      FALSE
    })
  }

  if (!gif_ok) {
    magick_exe <- Sys.which("magick")
    if (!nzchar(magick_exe)) {
      cand <- "C:/Program Files/ImageMagick-7.1.1-Q16-HDRI/magick.exe"
      if (file.exists(cand)) magick_exe <- cand
    }
    if (!nzchar(magick_exe)) {
      stop("Unable to build GIF: both R magick and CLI magick.exe failed or are unavailable.")
    }

    dispose_flag <- if (identical(tolower(gif_cfg$dispose), "background")) "Background" else "Previous"

    if (use_variable_delays) {
      mgk_file <- tempfile(pattern = "velkscala_gif_", fileext = ".mgk")
      on.exit(unlink(mgk_file), add = TRUE)
      norm_pngs <- normalizePath(ordered_pngs, winslash = "/", mustWork = TRUE)
      norm_gif <- normalizePath(gif_path, winslash = "/", mustWork = FALSE)

      script_lines <- c(
        sprintf("-loop %d", as.integer(gif_cfg$loop)),
        sprintf("-dispose %s", dispose_flag),
        sprintf('-delay %d "%s"', delays_cs, norm_pngs),
        if (isTRUE(gif_cfg$optimize)) "-layers Optimize" else character(0L),
        sprintf('-write "%s"', norm_gif)
      )
      writeLines(script_lines, mgk_file)
      status <- system2(magick_exe, args = c("-script", mgk_file))
      if (!identical(status, 0L)) {
        stop(sprintf("CLI magick.exe -script exited with status %s while building %s", status, gif_path))
      }
    } else {
      list_file <- tempfile(pattern = "velkscala_frames_", fileext = ".txt")
      on.exit(unlink(list_file), add = TRUE)
      writeLines(sprintf('"%s"', normalizePath(ordered_pngs, winslash = "/", mustWork = TRUE)), list_file)
      delay_cs <- delays_cs[1L]

      cli_args <- c(
        "-delay", as.character(delay_cs),
        "-loop", as.character(gif_cfg$loop),
        "-dispose", dispose_flag,
        paste0("@", list_file),
        gif_path
      )
      status <- system2(magick_exe, args = cli_args)
      if (!identical(status, 0L)) {
        stop(sprintf("CLI magick.exe exited with status %s while building %s", status, gif_path))
      }
    }
  }

  message(sprintf("[Velkscala] GIF saved: %s", gif_path))

  #Return statement
  return(gif_path)
}


#' Verify required R packages for the Velkscala visualisation pipeline
#'
#' Checks that every required package is installed and stops with an explicit
#' message pointing to R-4.5.0 if any dependency is missing.
#'
#' @return Invisibly returns `TRUE` when all packages are installed.
checkRequiredPackages <- function () {
  #Declare local instance variables
  installed <- rownames(installed.packages())
  required_pkgs <- c(
    "ggplot2", "magick", "parallel", "png", "ragg",
    "rnaturalearth", "rnaturalearthdata", "scales", "sf"
  )
  missing_pkgs <- setdiff(required_pkgs, installed)

  #Guard clause
  if (length(missing_pkgs) > 0L) {
    stop(sprintf(
      "Missing required R packages: %s. Run with C:/Program Files/R/R-4.5.0/bin/Rscript.exe where these packages are installed.",
      paste(missing_pkgs, collapse = ", ")
    ))
  }

  #Return statement
  return(invisible(TRUE))
}


#' Compute per-frame GIF delays in centiseconds scaled by chronological data density
#'
#' Slows coarse 100-year AD frames (`0..1700 AD`, e.g. `1 AD–1700 AD`) relative to
#' decennial (`1710..1950 AD`) and annual (`1951..2026 AD`) eras using a power-law
#' of local timestep span, with optional prehistory scaling for BC frames and a
#' final-frame hold. Returns uniform delays from `fps` when `chronological_pacing`
#' is disabled.
#'
#' @param arg0_years Numeric vector of sorted frame years.
#' @param arg1_gif_cfg Named list of GIF settings from `config$gif`.
#' @return Integer vector of centisecond frame delays matching `arg0_years`.
computeVelkscalaFrameDelaysCs <- function (arg0_years, arg1_gif_cfg) {
  #Convert from parameters
  gif_cfg <- if (is.list(arg1_gif_cfg)) arg1_gif_cfg else list()
  years <- as.numeric(arg0_years)

  #Declare local instance variables
  base_1yr_cs <- if (!is.null(gif_cfg$base_1yr_cs)) as.numeric(gif_cfg$base_1yr_cs) else 10
  density_exp <- if (!is.null(gif_cfg$density_exponent)) as.numeric(gif_cfg$density_exponent) else log10(3)
  fps_val <- if (!is.null(gif_cfg$fps) && gif_cfg$fps > 0) as.numeric(gif_cfg$fps) else 5
  max_cs <- if (!is.null(gif_cfg$max_delay_cs)) as.numeric(gif_cfg$max_delay_cs) else 120
  min_cs <- if (!is.null(gif_cfg$min_delay_cs)) as.numeric(gif_cfg$min_delay_cs) else 8
  n <- length(years)
  prehist_scale <- if (!is.null(gif_cfg$prehistory_scale)) as.numeric(gif_cfg$prehistory_scale) else 0.16

  #Guard clause
  if (n == 0L) {
    return(integer(0L))
  }
  if (!isTRUE(gif_cfg$chronological_pacing)) {
    return(rep(max(1L, as.integer(round(100 / fps_val))), n))
  }

  #Function body
  dt_yr <- numeric(n)
  dt_yr[1L] <- if (n >= 2L) max(1, abs(years[2L] - years[1L])) else 1
  if (n >= 2L) {
    for (i in 2L:n) {
      dt_yr[i] <- max(1, abs(years[i] - years[i - 1L]))
    }
  }

  raw_cs <- pmin(max_cs, pmax(min_cs, base_1yr_cs * (dt_yr ^ density_exp)))
  bc_mask <- years < 0
  if (any(bc_mask)) {
    raw_cs[bc_mask] <- pmax(min_cs, raw_cs[bc_mask] * prehist_scale)
  }

  delays_cs <- as.integer(round(raw_cs))
  if (!is.null(gif_cfg$final_frame_hold_cs) && !is.na(gif_cfg$final_frame_hold_cs)) {
    delays_cs[n] <- max(min_cs, as.integer(round(as.numeric(gif_cfg$final_frame_hold_cs))))
  }

  #Return statement
  return(delays_cs)
}


#' Compress a rendered Velkscala GIF to stay under a target megabyte threshold
#'
#' Iteratively tests ordered ImageMagick palette/fuzz/resolution presets from
#' highest fidelity downward using `-coalesce` + `-layers Optimize` and stops
#' once the output file is at or below `compressed_target_mb` (`20 * 1e6` bytes).
#'
#' @param arg0_src_gif_path Character path to the full-resolution source GIF.
#' @param arg1_dst_gif_path Character path for the compressed output GIF.
#' @param arg2_gif_cfg Named list of GIF settings from `config$gif`.
#' @return Named list containing `path`, `preset`, and `size_bytes`.
compressVelkscalaGifToTargetMb <- function (arg0_src_gif_path, arg1_dst_gif_path, arg2_gif_cfg) {
  #Convert from parameters
  dst_gif_path <- arg1_dst_gif_path
  gif_cfg <- if (is.list(arg2_gif_cfg)) arg2_gif_cfg else list()
  src_gif_path <- arg0_src_gif_path

  #Declare local instance variables
  loop_val <- if (!is.null(gif_cfg$loop)) as.integer(gif_cfg$loop) else 0L
  magick_exe <- Sys.which("magick")
  norm_dst <- normalizePath(dst_gif_path, winslash = "/", mustWork = FALSE)
  norm_src <- normalizePath(src_gif_path, winslash = "/", mustWork = TRUE)
  presets <- if (is.list(gif_cfg$compressed_presets) && length(gif_cfg$compressed_presets) > 0L) {
    gif_cfg$compressed_presets
  } else {
    list(
      list(colors = 128L, fuzz = "2%", resize = NULL),
      list(colors = 128L, fuzz = "3%", resize = "1440x840"),
      list(colors = 128L, fuzz = "3%", resize = "1280x747"),
      list(colors = 96L, fuzz = "4%", resize = "1200x700"),
      list(colors = 96L, fuzz = "5%", resize = "1080x630"),
      list(colors = 64L, fuzz = "5%", resize = "960x560"),
      list(colors = 64L, fuzz = "6%", resize = "840x490")
    )
  }
  target_mb <- if (!is.null(gif_cfg$compressed_target_mb) && gif_cfg$compressed_target_mb > 0) {
    as.numeric(gif_cfg$compressed_target_mb)
  } else {
    20
  }
  target_bytes <- target_mb * 1e6

  #Guard clause
  if (!file.exists(src_gif_path)) {
    stop(sprintf("Source GIF not found for compression: %s", src_gif_path))
  }
  if (!nzchar(magick_exe)) {
    cand <- "C:/Program Files/ImageMagick-7.1.1-Q16-HDRI/magick.exe"
    if (file.exists(cand)) magick_exe <- cand
  }
  if (!nzchar(magick_exe)) {
    stop("Unable to compress GIF: ImageMagick CLI magick.exe is unavailable.")
  }

  #Function body
  src_size <- as.numeric(file.info(src_gif_path)$size)
  start_idx <- if (!is.na(src_size) && src_size > (2.2 * target_bytes) && length(presets) >= 2L) 2L else 1L

  for (idx in seq.int(start_idx, length(presets))) {
    preset <- presets[[idx]]
    mgk_file <- tempfile(pattern = "velkscala_compress_", fileext = ".mgk")
    resize_line <- if (!is.null(preset$resize) && nzchar(preset$resize)) {
      sprintf("-filter Lanczos -resize %s", preset$resize)
    } else {
      character(0L)
    }
    script_lines <- c(
      sprintf('"%s"', norm_src),
      "-coalesce",
      resize_line,
      sprintf("-dither None -colors %d", as.integer(preset$colors)),
      sprintf("-fuzz %s", preset$fuzz),
      "-layers Optimize",
      sprintf("-loop %d", loop_val),
      sprintf('-write "%s"', norm_dst)
    )
    writeLines(script_lines, mgk_file)
    status <- system2(magick_exe, args = c("-script", mgk_file))
    unlink(mgk_file)

    if (!identical(status, 0L) || !file.exists(dst_gif_path)) {
      stop(sprintf("CLI magick.exe -script exited with status %s while compressing %s", status, dst_gif_path))
    }

    out_size <- as.numeric(file.info(dst_gif_path)$size)
    resize_label <- if (!is.null(preset$resize) && nzchar(preset$resize)) preset$resize else "1800x1050"
    message(sprintf(
      "[Velkscala] Compressed preset %d (%s, %d colors, fuzz %s) -> %.2f MB (%s)",
      idx,
      resize_label,
      as.integer(preset$colors),
      preset$fuzz,
      out_size / 1e6,
      basename(dst_gif_path)
    ))

    if (!is.na(out_size) && out_size <= target_bytes) {
      #Return statement
      return(list(
        path = dst_gif_path,
        preset = preset,
        size_bytes = out_size
      ))
    }
  }

  final_size <- as.numeric(file.info(dst_gif_path)$size)
  stop(sprintf(
    "Unable to compress %s under %.2f MB; smallest achieved size was %.2f MB.",
    dst_gif_path,
    target_mb,
    final_size / 1e6
  ))
}


#' Decode a Velkscala big-endian IEEE-754 float32 RGBA GeoPNG
#'
#' Reads an RGBA PNG file where each pixel stores a big-endian 32-bit float
#' across R, G, B, A bytes and returns a row-major numeric vector and dimensions.
#'
#' @param arg0_png_path Character path to the input Velkscala GeoPNG raster.
#' @return Named list with `ncol`, `nrow`, and numeric `values`.
decodeVelkscalaFloat32Png <- function (arg0_png_path) {
  #Convert from parameters
  png_path <- arg0_png_path

  #Declare local instance variables
  img <- png::readPNG(png_path)
  dims <- dim(img)

  #Guard clause
  if (is.null(dims) || length(dims) < 3L || dims[3L] < 4L) {
    stop(sprintf("Expected 4-channel RGBA PNG at %s", png_path))
  }

  #Function body
  raw_vec <- as.raw(round(as.vector(aperm(img[, , 1:4, drop = FALSE], c(3L, 2L, 1L))) * 255))
  vals <- readBin(
    raw_vec,
    what = "double",
    n = dims[1L] * dims[2L],
    size = 4L,
    endian = "big"
  )
  vals[!is.finite(vals) | vals <= 0] <- 0

  #Return statement
  return(list(
    ncol = dims[2L],
    nrow = dims[1L],
    values = vals
  ))
}


#' Extract non-zero raster cells and project coordinates to Equal Earth
#'
#' Filters decoded raster cells at or above `arg1_min_value`, converts row-major
#' indices to WGS84 cell centres, projects to Equal Earth via `sf::sf_project`,
#' and sorts ascending by value so highest-population cells draw last.
#'
#' @param arg0_decoded Named list returned by `decodeVelkscalaFloat32Png()`.
#' @param arg1_min_value Numeric minimum cell value threshold to plot.
#' @param arg2_crs_cfg Named list containing `wgs84` and `equal_earth` CRS strings.
#' @return Data frame with columns `x`, `y`, `value` sorted ascending by `value`.
extractEqualEarthPixels <- function (arg0_decoded, arg1_min_value, arg2_crs_cfg) {
  #Convert from parameters
  crs_cfg <- arg2_crs_cfg
  decoded <- arg0_decoded
  min_value <- arg1_min_value

  #Declare local instance variables
  idx <- which(decoded$values >= min_value)

  #Guard clause
  if (length(idx) == 0L) {
    return(data.frame(x = numeric(0), y = numeric(0), value = numeric(0)))
  }

  #Function body
  cols <- ((idx - 1L) %% decoded$ncol) + 1L
  rows <- ((idx - 1L) %/% decoded$ncol) + 1L
  lons <- -180 + (cols - 0.5) * (360 / decoded$ncol)
  lats <- 90 - (rows - 0.5) * (180 / decoded$nrow)

  xy <- sf::sf_project(
    from = crs_cfg$wgs84,
    to = crs_cfg$equal_earth,
    pts = cbind(lons, lats)
  )
  keep <- is.finite(xy[, 1L]) & is.finite(xy[, 2L])

  if (!any(keep)) {
    return(data.frame(x = numeric(0), y = numeric(0), value = numeric(0)))
  }

  vals_sub <- decoded$values[idx[keep]]
  ord <- order(vals_sub)

  #Return statement
  return(data.frame(
    x = xy[keep, 1L][ord],
    y = xy[keep, 2L][ord],
    value = vals_sub[ord]
  ))
}


#' Format an integer model year into compact historical BC/AD notation
#'
#' Maps negative years to `BC` (with no space), model year `0` to `"1AD"`, and
#' positive years to `AD` (with no space).
#'
#' @param arg0_year Integer or numeric year.
#' @return Character string such as `"10000BC"`, `"500BC"`, `"1AD"`, `"1000AD"`, or `"2026AD"`.
formatDisplayYear <- function (arg0_year) {
  #Convert from parameters
  yr <- as.integer(arg0_year)

  #Return statement
  if (yr < 0L) {
    return(paste0(abs(yr), "BC"))
  } else if (yr == 0L) {
    return("1AD")
  } else {
    return(paste0(abs(yr), "AD"))
  }
}


#' Load and reproject Natural Earth basemap layers to Equal Earth
#'
#' @param arg0_crs_cfg Named list containing `equal_earth` CRS definition.
#' @return Named list with `coastlines`, `graticules`, and `land` `sf` objects.
loadEqualEarthBasemap <- function (arg0_crs_cfg) {
  #Convert from parameters
  crs_cfg <- arg0_crs_cfg

  #Declare local instance variables
  coastlines_sf <- rnaturalearth::ne_coastline(scale = "medium", returnclass = "sf")
  graticules_sf <- sf::st_graticule(lat = seq(-80, 80, 20), lon = seq(-180, 180, 30))
  prev_s2 <- sf::sf_use_s2(FALSE)
  on.exit(sf::sf_use_s2(prev_s2), add = TRUE)
  raw_countries <- sf::st_make_valid(rnaturalearth::ne_countries(scale = "medium", returnclass = "sf"))
  land_unioned <- tryCatch({
    sf::st_union(sf::st_buffer(raw_countries, 0))
  }, error = function (arg0_e) {
    raw_countries
  })
  lakes_df <- data.frame(x = numeric(0), y = numeric(0))
  small_islands_df <- data.frame(x = numeric(0), y = numeric(0))

  #Load precomputed topological inland-lake coordinates (`land_area <= 0` disconnected from ocean)
  script_dir <- resolveVelkscalaScriptDir()
  lake_candidates <- c(
    file.path(script_dir, "config", "inland_lakes_coords.csv"),
    file.path(getwd(), "histmap", "5.data_visualisation", "velkscala", "config", "inland_lakes_coords.csv")
  )
  lake_path <- lake_candidates[file.exists(lake_candidates)][1L]

  if (!is.na(lake_path)) {
    lake_raw <- utils::read.csv(lake_path, stringsAsFactors = FALSE)
    if (nrow(lake_raw) > 0L) {
      xy_lake <- sf::sf_project(
        from = crs_cfg$wgs84,
        to = crs_cfg$equal_earth,
        pts = as.matrix(lake_raw[, c("lon", "lat")])
      )
      keep_lake <- is.finite(xy_lake[, 1L]) & is.finite(xy_lake[, 2L])
      if (any(keep_lake)) {
        lakes_df <- data.frame(x = xy_lake[keep_lake, 1L], y = xy_lake[keep_lake, 2L])
      }
    }
    rm(lake_raw)
  }

  #Load precomputed 5-arcmin Hollinger small-island/coastal-fringe land silhouette omitted by NE-medium
  #Prevents -0.95 luminance white-ocean-to-indigo flashes whenever island population crosses min_display_value (1.0)
  land_eq <- sf::st_transform(land_unioned, crs = crs_cfg$equal_earth)
  isl_candidates <- c(
    file.path(script_dir, "config", "small_islands_coords.csv"),
    file.path(getwd(), "histmap", "5.data_visualisation", "velkscala", "config", "small_islands_coords.csv")
  )
  isl_path <- isl_candidates[file.exists(isl_candidates)][1L]

  if (!is.na(isl_path)) {
    isl_raw <- utils::read.csv(isl_path, stringsAsFactors = FALSE)
    if (nrow(isl_raw) > 0L) {
      xy_isl <- sf::sf_project(
        from = crs_cfg$wgs84,
        to = crs_cfg$equal_earth,
        pts = as.matrix(isl_raw[, c("lon", "lat")])
      )
      keep_isl <- is.finite(xy_isl[, 1L]) & is.finite(xy_isl[, 2L])
      if (any(keep_isl)) {
        small_islands_df <- data.frame(x = xy_isl[keep_isl, 1L], y = xy_isl[keep_isl, 2L])
      }
    }
    rm(isl_raw)
  }

  #Return statement
  return(list(
    coastlines = sf::st_transform(coastlines_sf, crs = crs_cfg$equal_earth),
    graticules = sf::st_transform(graticules_sf, crs = crs_cfg$equal_earth),
    lakes = lakes_df,
    land = land_eq,
    small_islands = small_islands_df
  ))
}


#' Parse command-line flags for Velkscala visualisation entrypoints
#'
#' Supports `--years=...`, `--min-year=...`, `--max-year=...`, `--workers=...`,
#' `--fps=...`, `--overwrite`, `--skip-gif`, `--skip-grid`, and `--optimize-gif`.
#'
#' @param arg0_args Character vector from `commandArgs(trailingOnly = TRUE)`.
#' @return Named list of parsed options.
parseCliOptions <- function (arg0_args) {
  #Convert from parameters
  args <- if (length(arg0_args) > 0L) arg0_args else character(0L)

  #Declare local instance variables
  opts <- list(
    compressed_only = FALSE,
    fps = NULL,
    max_year = NULL,
    min_year = NULL,
    optimize_gif = FALSE,
    overwrite = FALSE,
    skip_compressed_gif = FALSE,
    skip_gif = FALSE,
    skip_grid = FALSE,
    workers = NULL,
    years = NULL
  )

  #Function body
  for (arg in args) {
    if (grepl("^--years=", arg)) {
      raw_yrs <- sub("^--years=", "", arg)
      opts$years <- as.integer(strsplit(raw_yrs, ",", fixed = TRUE)[[1L]])
    } else if (grepl("^--min-year=", arg)) {
      opts$min_year <- as.integer(sub("^--min-year=", "", arg))
    } else if (grepl("^--max-year=", arg)) {
      opts$max_year <- as.integer(sub("^--max-year=", "", arg))
    } else if (grepl("^--workers=", arg)) {
      opts$workers <- as.integer(sub("^--workers=", "", arg))
    } else if (grepl("^--fps=", arg)) {
      opts$fps <- as.integer(sub("^--fps=", "", arg))
    } else if (identical(arg, "--compressed-only")) {
      opts$compressed_only <- TRUE
    } else if (identical(arg, "--overwrite")) {
      opts$overwrite <- TRUE
    } else if (identical(arg, "--skip-compressed-gif")) {
      opts$skip_compressed_gif <- TRUE
    } else if (identical(arg, "--skip-gif")) {
      opts$skip_gif <- TRUE
    } else if (identical(arg, "--skip-grid")) {
      opts$skip_grid <- TRUE
    } else if (identical(arg, "--optimize-gif")) {
      opts$optimize_gif <- TRUE
    }
  }

  #Return statement
  return(opts)
}


#' Render a single Velkscala GeoPNG timestep to an Equal Earth map PNG
#'
#' @param arg0_file_path Character path to input GeoPNG raster.
#' @param arg1_layer_cfg Named list for the active layer configuration.
#' @param arg2_basemap Named list returned by `loadEqualEarthBasemap()`.
#' @param arg3_config Named list returned by `getVelkscalaVisualisationConfig()`.
#' @param arg4_output_path Character path for the rendered PNG plot.
#' @return Named list with `output_path` and `year`.
renderVelkscalaFrame <- function (arg0_file_path, arg1_layer_cfg, arg2_basemap, arg3_config, arg4_output_path) {
  #Convert from parameters
  basemap <- arg2_basemap
  config <- arg3_config
  file_path <- arg0_file_path
  layer_cfg <- arg1_layer_cfg
  output_path <- arg4_output_path

  #Declare local instance variables
  decoded <- decodeVelkscalaFloat32Png(file_path)
  year_str <- gsub(paste0("^", layer_cfg$raster_prefix, "|\\.png$"), "", basename(file_path))
  year_num <- as.integer(year_str)
  display_year <- formatDisplayYear(year_num)
  pixel_data <- extractEqualEarthPixels(decoded, layer_cfg$min_display_value, config$crs)
  anchor_df <- data.frame(
    x = 0,
    y = 0,
    value = layer_cfg$scale_limits[1L]
  )
  min_lim <- layer_cfg$scale_limits[1L]
  sub1_data <- pixel_data[pixel_data$value < min_lim, , drop = FALSE]
  main_data <- pixel_data[pixel_data$value >= min_lim, , drop = FALSE]
  if (nrow(sub1_data) > 0L && layer_cfg$min_display_value < min_lim) {
    denom <- log10(min_lim) - log10(layer_cfg$min_display_value)
    sub1_data$fade_alpha <- pmin(1, pmax(0, (log10(sub1_data$value) - log10(layer_cfg$min_display_value)) / denom))
  }

  #Function body
  p <- ggplot2::ggplot() +
    ggplot2::geom_sf(
      data = basemap$graticules,
      color = "gray50",
      linetype = "solid",
      linewidth = 0.25
    ) +
    ggplot2::geom_sf(
      data = basemap$land,
      fill = "black",
      color = "black",
      linewidth = 0.25
    ) +
    {
      if (!is.null(basemap$small_islands) && nrow(basemap$small_islands) > 0L) {
        ggplot2::geom_point(
          data = basemap$small_islands,
          ggplot2::aes(x = x, y = y),
          color = "black",
          shape = 15,
          size = max(layer_cfg$point_size, 0.15),
          inherit.aes = FALSE
        )
      }
    } +
    ggplot2::geom_sf(
      data = basemap$coastlines,
      color = "gray20",
      linewidth = 0.2
    ) +
    {
      if (!is.null(basemap$lakes) && nrow(basemap$lakes) > 0L) {
        ggplot2::geom_point(
          data = basemap$lakes,
          ggplot2::aes(x = x, y = y),
          color = "white",
          shape = 15,
          size = 0.1,
          inherit.aes = FALSE
        )
      }
    } +
    ggplot2::geom_point(
      data = anchor_df,
      ggplot2::aes(x = x, y = y, color = value),
      alpha = 0,
      size = 0,
      show.legend = TRUE
    ) +
    {
      if (nrow(sub1_data) > 0L && "fade_alpha" %in% names(sub1_data)) {
        list(
          ggplot2::geom_point(
            data = sub1_data,
            ggplot2::aes(x = x, y = y, alpha = fade_alpha),
            color = "#0D0887",
            shape = 15,
            size = layer_cfg$point_size,
            show.legend = FALSE,
            inherit.aes = FALSE
          ),
          ggplot2::scale_alpha_identity()
        )
      }
    } +
    {
      if (nrow(main_data) > 0L) {
        ggplot2::geom_point(
          data = main_data,
          ggplot2::aes(x = x, y = y, color = value),
          shape = 15,
          size = layer_cfg$point_size
        )
      }
    } +
    ggplot2::scale_color_viridis_c(
      option = config$plot$palette,
      trans = "log10",
      na.value = "transparent",
      name = "Population",
      limits = layer_cfg$scale_limits,
      breaks = layer_cfg$scale_breaks,
      labels = scales::label_number(scale_cut = scales::cut_si(""), accuracy = .1),
      oob = scales::squish,
      guide = ggplot2::guide_colorbar(
        barheight = grid::unit(120, "pt"),
        barwidth = grid::unit(10, "pt")
      )
    ) +
    ggplot2::coord_sf(crs = config$crs$equal_earth, expand = FALSE) +
    ggplot2::labs(
      title = paste("Year:", display_year),
      subtitle = paste0(layer_cfg$subtitle_label, "\n(Maximum Gridcell Value)")
    ) +
    ggplot2::theme_minimal() +
    ggplot2::theme(
      plot.background = ggplot2::element_rect(fill = "white", color = NA),
      panel.background = ggplot2::element_rect(fill = "white", color = NA),
      panel.grid = ggplot2::element_blank(),
      axis.text = ggplot2::element_blank(),
      axis.ticks = ggplot2::element_blank(),
      axis.title = ggplot2::element_blank(),
      plot.title = ggplot2::element_text(hjust = 0.5),
      plot.subtitle = ggplot2::element_text(hjust = 0.5)
    )

  tmp_output_path <- paste0(output_path, ".tmp.png")
  ggplot2::ggsave(
    filename = tmp_output_path,
    plot = p,
    device = ragg::agg_png,
    width = config$plot$width_in,
    height = config$plot$height_in,
    units = "in",
    dpi = config$plot$dpi,
    limitsize = FALSE
  )
  file.rename(tmp_output_path, output_path)

  rm(decoded, pixel_data, p)

  #Return statement
  return(list(
    output_path = output_path,
    year = year_num
  ))
}


#' Resolve the Velkscala visualisation directory robustly
#'
#' @return Normalised directory path containing the Velkscala R scripts.
resolveVelkscalaScriptDir <- function () {
  #Declare local instance variables
  cmd_args <- commandArgs(trailingOnly = FALSE)
  file_flag <- grep("^--file=", cmd_args, value = TRUE)

  #Function body
  if (length(file_flag) > 0L) {
    script_path <- sub("^--file=", "", file_flag[1L])
    return(normalizePath(dirname(script_path), winslash = "/", mustWork = FALSE))
  }

  for (i in rev(seq_len(sys.nframe()))) {
    ofile <- sys.frame(i)$ofile
    if (!is.null(ofile) && nzchar(ofile)) {
      return(normalizePath(dirname(ofile), winslash = "/", mustWork = FALSE))
    }
  }

  #Return statement
  return(normalizePath(getwd(), winslash = "/", mustWork = FALSE))
}


#' Execute the full frame-rendering, grid, and GIF pipeline for one layer
#'
#' @param arg0_layer_key Character layer key: `"population"`, `"rural"`, or `"urban"`.
#' @param arg1_options Optional named list of CLI options from `parseCliOptions()`.
#' @return Named list summarising generated frames, GIF path, and benchmark grid path.
runVelkscalaLayerPipeline <- function (arg0_layer_key, arg1_options = list()) {
  #Convert from parameters
  layer_key <- arg0_layer_key
  options <- if (is.list(arg1_options)) arg1_options else list()

  #Function body
  checkRequiredPackages()

  base_dir <- resolveVelkscalaScriptDir()
  config_path <- file.path(base_dir, "config", "velkscala_visualisation_config.R")
  if (!file.exists(config_path)) {
    stop(sprintf("Configuration file not found: %s", config_path))
  }
  source(config_path, local = TRUE)
  config <- getVelkscalaVisualisationConfig(base_dir)

  if (!layer_key %in% names(config$layers)) {
    stop(sprintf("Unknown Velkscala layer '%s'. Expected one of: %s", layer_key, paste(names(config$layers), collapse = ", ")))
  }

  if (!is.null(options$fps) && !is.na(options$fps) && options$fps > 0L) {
    config$gif$fps <- options$fps
    config$gif$chronological_pacing <- FALSE
  }
  if (isTRUE(options$optimize_gif)) {
    config$gif$optimize <- TRUE
  }

  layer_cfg <- config$layers[[layer_key]]
  input_dir <- file.path(config$input_root, layer_cfg$input_subdir)
  output_plot_dir <- file.path(config$output_root, layer_cfg$output_subdir)
  gif_path <- file.path(config$output_root, paste0(layer_cfg$output_prefix, "chronological.gif"))
  compressed_suffix <- if (!is.null(config$gif$compressed_suffix)) config$gif$compressed_suffix else "_20mb"
  compressed_gif_path <- file.path(config$output_root, paste0(layer_cfg$output_prefix, "chronological", compressed_suffix, ".gif"))
  grid_path <- file.path(config$output_root, paste0(layer_cfg$output_prefix, "benchmark_grid.png"))

  if (isTRUE(options$compressed_only)) {
    if (!file.exists(gif_path)) {
      stop(sprintf("Cannot compress missing source GIF: %s", gif_path))
    }
    comp_res <- compressVelkscalaGifToTargetMb(
      arg0_src_gif_path = gif_path,
      arg1_dst_gif_path = compressed_gif_path,
      arg2_gif_cfg = config$gif
    )
    #Return statement
    return(list(
      compressed_gif_path = comp_res$path,
      frame_paths = character(0L),
      gif_path = gif_path,
      grid_path = NULL,
      layer = layer_key
    ))
  }

  if (!dir.exists(input_dir)) {
    stop(sprintf("Input raster directory not found: %s", input_dir))
  }
  if (!dir.exists(output_plot_dir)) {
    dir.create(output_plot_dir, recursive = TRUE)
  }

  in_pattern <- paste0("^", layer_cfg$raster_prefix, "-?\\d+\\.png$")
  file_list <- list.files(path = input_dir, pattern = in_pattern, full.names = TRUE)
  if (length(file_list) == 0L) {
    stop(sprintf("No rasters matching %s found in %s", in_pattern, input_dir))
  }

  years_vec <- as.integer(gsub(paste0("^", layer_cfg$raster_prefix, "|\\.png$"), "", basename(file_list)))
  ord <- order(years_vec)
  file_list <- file_list[ord]
  years_vec <- years_vec[ord]

  keep <- rep(TRUE, length(years_vec))
  if (!is.null(options$years) && length(options$years) > 0L) {
    keep <- keep & (years_vec %in% options$years)
  }
  if (!is.null(options$min_year) && !is.na(options$min_year)) {
    keep <- keep & (years_vec >= options$min_year)
  }
  if (!is.null(options$max_year) && !is.na(options$max_year)) {
    keep <- keep & (years_vec <= options$max_year)
  }

  selected_files <- file_list[keep]
  selected_years <- years_vec[keep]
  if (length(selected_files) == 0L) {
    stop("No Velkscala raster timesteps matched the requested year filters.")
  }

  target_outputs <- file.path(output_plot_dir, paste0(layer_cfg$output_prefix, selected_years, ".png"))
  pending_mask <- if (isTRUE(options$overwrite)) rep(TRUE, length(target_outputs)) else !file.exists(target_outputs)
  pending_indices <- which(pending_mask)

  message(sprintf(
    "[Velkscala:%s] %d timesteps selected (%d to %d); %d to render (%d cached).",
    layer_key,
    length(selected_files),
    min(selected_years),
    max(selected_years),
    length(pending_indices),
    length(selected_files) - length(pending_indices)
  ))

  if (length(pending_indices) > 0L) {
    detected_cores <- parallel::detectCores(logical = TRUE)
    if (is.na(detected_cores)) detected_cores <- 4L
    requested_workers <- if (!is.null(options$workers) && !is.na(options$workers)) options$workers else config$workers
    n_workers <- max(1L, min(as.integer(requested_workers), max(1L, detected_cores - 2L), length(pending_indices)))

    jobs <- lapply(pending_indices, function (arg0_i) {
      list(
        in_path = selected_files[arg0_i],
        out_path = target_outputs[arg0_i],
        year = selected_years[arg0_i]
      )
    })

    if (length(jobs) >= 4L && n_workers > 1L) {
      message(sprintf("[Velkscala:%s] Launching %d parallel R workers...", layer_key, n_workers))
      pipeline_path <- file.path(base_dir, "velkscala_gif_pipeline.R")
      .velkscala_basemap <- loadEqualEarthBasemap(config$crs)
      cl <- parallel::makeCluster(n_workers)
      on.exit(try(parallel::stopCluster(cl), silent = TRUE), add = TRUE)

      parallel::clusterExport(
        cl,
        varlist = c("config", "layer_cfg", "pipeline_path", ".velkscala_basemap"),
        envir = environment()
      )
      parallel::clusterEvalQ(cl, {
        suppressPackageStartupMessages({
          library(ggplot2)
          library(png)
          library(ragg)
          library(rnaturalearth)
          library(rnaturalearthdata)
          library(scales)
          library(sf)
        })
        source(pipeline_path, local = FALSE)
        NULL
      })

      parallel::parLapplyLB(cl, jobs, function (arg0_job) {
        renderVelkscalaFrame(
          arg0_file_path = arg0_job$in_path,
          arg1_layer_cfg = layer_cfg,
          arg2_basemap = .velkscala_basemap,
          arg3_config = config,
          arg4_output_path = arg0_job$out_path
        )
        invisible(gc(FALSE))
        return(arg0_job$out_path)
      })
      parallel::stopCluster(cl)
      on.exit(NULL, add = FALSE)
    } else {
      basemap <- loadEqualEarthBasemap(config$crs)
      for (job in jobs) {
        message(sprintf("[Velkscala:%s] Rendering year %s...", layer_key, formatDisplayYear(job$year)))
        renderVelkscalaFrame(
          arg0_file_path = job$in_path,
          arg1_layer_cfg = layer_cfg,
          arg2_basemap = basemap,
          arg3_config = config,
          arg4_output_path = job$out_path
        )
        invisible(gc(FALSE))
      }
    }
  }

  out_grid <- NULL
  if (!isTRUE(options$skip_grid)) {
    out_grid <- buildVelkscalaBenchmarkGrid(
      arg0_plot_dir = output_plot_dir,
      arg1_layer_cfg = layer_cfg,
      arg2_config = config,
      arg3_output_path = grid_path
    )
  }

  out_gif <- NULL
  out_compressed_gif <- NULL
  if (!isTRUE(options$skip_gif)) {
    out_gif <- buildVelkscalaChronologicalGif(
      arg0_png_paths = target_outputs,
      arg1_raster_prefix = layer_cfg$output_prefix,
      arg2_gif_path = gif_path,
      arg3_gif_cfg = config$gif
    )
    if (!isTRUE(options$skip_compressed_gif) && !is.null(out_gif)) {
      comp_res <- compressVelkscalaGifToTargetMb(
        arg0_src_gif_path = out_gif,
        arg1_dst_gif_path = compressed_gif_path,
        arg2_gif_cfg = config$gif
      )
      out_compressed_gif <- comp_res$path
    }
  }

  #Return statement
  return(list(
    compressed_gif_path = out_compressed_gif,
    frame_paths = target_outputs,
    gif_path = out_gif,
    grid_path = out_grid,
    layer = layer_key
  ))
}

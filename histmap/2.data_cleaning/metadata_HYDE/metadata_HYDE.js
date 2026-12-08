global.metadata_HYDE = class {
	/**
	 * Deprecated: resolves to epoch-latest signed float32_be Hollinger land_area_2026.png.
	 * Use `landuse_Hollinger.getLandAreaRasterPath(year)` or `landuse_Hollinger.loadLandAreaGrid(year)` directly.
	 */
	static get input_raster_land_area () {
		if (global.landuse_Hollinger && typeof landuse_Hollinger.getLandAreaRasterPath === "function")
			return landuse_Hollinger.getLandAreaRasterPath(2026);
		return `${h1}/landuse_Hollinger/landarea/3.rasters/land_area_2026.png`;
	}

	static get file_land_area () {
		return this.input_raster_land_area;
	}
};
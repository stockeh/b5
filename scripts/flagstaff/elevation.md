# Flagstaff terrain and roadside structures

Rebuild from the repository root. The first command caches the source GeoTIFFs under `build/flagstaff/elevation` and checks every encoded sample against its decoded value. The second draws the inset at 5 metres per pixel.

```sh
uv run scripts/flagstaff/elevation.py
uv run scripts/flagstaff/elevation_relief.py
```

After rebuilding the [road alignment](route.md), run `uv run scripts/flagstaff/elevation_check.py` to compare overlapping samples and verify native coverage along the route. Pass `--returns` to also compare the opening area with the 2020 ground-class laser returns. This option retrieves LAZ tiles using the forest builder's cache.

The four near crops agree on all 1,049,729 shared samples. The minimum coverage margin around the 12,205 road samples, including the runout, is 199.5 m. At 596,672 ground returns in the 500 × 800 m opening area, the median absolute difference from the bilinearly interpolated grid is 0.018 m and the 95th percentile is 0.148 m. Both measurements derive from one survey and quantify internal consistency.

## Terrain

The [USGS 3DEP one-metre bare-earth product](https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e) supplies four overlapping crops of [the 2020 DRCOG survey](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/CO_DRCOG_2020_B20/TIFF/USGS_1M_13_x47y443_CO_DRCOG_2020_B20.tif). The crops retain the original sample centres around the entire driven route. A separate 2 m crop of the same tile preserves the [Flatiron silhouettes](terrain.md). An 8 m average covers the surrounding relief. The [southern](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/CO_DRCOG_2020_B20/TIFF/USGS_1M_13_x47y442_CO_DRCOG_2020_B20.tif) and [western](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/CO_DRCOG_2020_B20/TIFF/USGS_1M_13_x46y443_CO_DRCOG_2020_B20.tif) tiles extend that 8 m grid to the peaks visible from Walker Ranch. For the 1,600 cells shared with these two crops, the central survey tile supplies both height values. Beyond this, the horizon follows 1 arc-second USGS DEMs resampled on a 32 m grid covering 32.768 km on each side. The archive URLs are in `public/flagstaff/elevation.json`.

On the upper approach, [ridge lighting](../../components/flagstaff/ridge-light.ts) traces parallel sunlight across these elevation fields. A ridge receives warm side light where its surveyed normal faces the sun and the terrain between it and the sun permits light through. The highlight depends on local prominence and aerial reflectance. The colour and intensity are estimates. Compare 11,854 m and 11,888 m on the full drive to video seconds 1153 and 1156.

Coordinates use UTM zone 13N metres with x increasing eastward from E 475000 and z increasing southward from N 4430000. Heights use NAVD88. The source's NAD83 grid aligns with the default local WGS84 transformation to within a millimetre numerically. Survey and datum uncertainty remain. The road, graded shoulders, tree cover and structures are separate geometry.

Each grid stores unsigned 16-bit heights. A sample's elevation in metres is `offset + scale * code`. Precision is 1 cm for the near crops, 2 cm for the 8 m grid and 5 cm for the horizon. These are storage increments. Real-world accuracy also depends on source quality, spatial resolution and interpolation. To keep the files small we difference along both axes modulo 65536, zigzag encode the residuals and gzip their low and high byte planes. Use `elevation_codec.read_grid` in Python and `readElevation` in Three.js. The first grid containing a point takes precedence.

## Buildings and overhead lines

The opening buildings in `components/flagstaff/houses.ts` use outlines estimated from [public DRCOG laser returns](https://usgs-lidar-public.s3.amazonaws.com/CO_DRCOG_1_2020/ept.json) and [USGS imagery](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer). The forest builder's `cover` and `cloud` functions retrieve those returns. To repeat the measurements, clip the local coordinates to x 10–510 m and z 1540–2340 m, retain elevated first surfaces above the bare earth, then inspect 0.5 m cells and transverse slices across continuous roof planes. The long west wing has a flat roof near 1774.4 m. The east wing rolls down from about 1755.35 m. A later roof slopes toward Boulder at roughly one metre down per three metres across. The openings, finishes, utility runs, fences and masonry are artistic estimates from the first minute of the video. No parcel ownership information was used.

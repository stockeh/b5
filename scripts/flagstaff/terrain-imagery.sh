#!/bin/sh
# Run from the repository root. Requires curl and ImageMagick 7.
# USGS The National Map, Imagery Only (CONUS NAIP)
# https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer
# Request in UTM 13N so the outputs align to the DEM with no map labels.
set -eu
url=https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export
output=public/flagstaff
work=$(mktemp -d)
trap 'rm -f "$work"/*.jpg; rmdir "$work"' EXIT
mkdir -p "$output"
download() {
  curl -fsSL --retry 3 --max-time 180 \
    "$url?f=image&bbox=$2&bboxSR=32613&imageSR=32613&format=jpg&size=$3&compressionQuality=$4" \
    -o "$work/$1.jpg"
  test "$(magick identify -format '%w,%h' "$work/$1.jpg")" = "$3"
}
download near 473336,4427056,476280,4429104 2944,2048 93
download west 468856,4421808,475000,4428464 3072,3328 90
download far 458616,4411568,491384,4444336 4096,4096 85
download city 474872,4426416,479992,4431536 2560,2560 89
cp "$work/near.jpg" "$output/terrain-near.jpg"
magick "$work/west.jpg" -resize 2304x2496 -quality 78 "$output/terrain-west.jpg"
magick "$work/far.jpg" -resize 2304x2304 -quality 76 "$output/terrain-far.jpg"
for area in near west; do
  magick "$output/terrain-$area.jpg" -resize 50% -quality 76 "$output/terrain-$area-mobile.webp"
done
# Reserve the right 7/16 of the regional atlas for the Boulder city grid.
# Retain the separate, square far image for Blender's projected UVs.
magick "$output/terrain-far.jpg" \( "$work/city.jpg" -resize '1792x2304!' \) \
  +append -quality 73 "$output/terrain-regional.webp"
magick "$output/terrain-regional.webp" -resize 50% -quality 71 "$output/terrain-regional-mobile.webp"

# GADM 4.10 Processing Pipeline

## Overview

Processes the GADM 4.10 database into per-country, per-level GeoJSON files for the D3 globe application. Uses a **dissolve-from-finest** strategy to guarantee topology preservation between administrative levels.

## Prerequisites

- **ogr2ogr** (GDAL) - extracts per-country data from the GPKG
- **mapshaper** (`npm install -g mapshaper`) - simplifies and dissolves
- **jq** - JSON verification

## Usage

```bash
# Process all countries
./scripts/gadm_to_clean.sh

# Process specific countries only (for testing)
COUNTRIES_FILTER="FRA,DEU" ./scripts/gadm_to_clean.sh

# Custom parameters
SIMPLIFY_PERCENT="2%" MIN_ISLAND_AREA="1km2" ./scripts/gadm_to_clean.sh

# Custom input/output paths
./scripts/gadm_to_clean.sh scripts/input/gadm_410.gpkg scripts/output
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `COUNTRIES_FILTER` | (all) | Comma-separated GID_0 codes (e.g. `FRA,DEU,USA`) |
| `SIMPLIFY_PERCENT` | `1%` | Percentage of removable vertices to retain |
| `MIN_ISLAND_AREA` | `5km2` | Remove islands smaller than this |
| `COORD_PRECISION` | `0.0001` | Coordinate precision (~11m) |
| `NODE_MEMORY` | `4096` | Node.js heap size in MB for mapshaper |
| `TMP_DIR` | `/tmp/gadm_processing` | Temporary extraction directory |

## Source Data

| File | Size | Description |
|------|------|-------------|
| `input/gadm_410.gpkg` | 2.76 GB | Single-layer GPKG with finest-level features. Each feature carries the full GID hierarchy (GID_0 through GID_5). **This is the input used by the script.** |
| `input/gadm_410-levels.gpkg` | 4.98 GB | Multi-layer GPKG with independently-drawn boundaries per level. Not used (causes topology misalignment). |

## Output Structure

```
output/
  gadm41_ADM_0.json              # Global: all country outlines merged
  ABW/
    gadm41_ABW_0.json            # Country only (no subdivisions)
  FRA/
    gadm41_FRA_0.json            # 1 feature  - country (dissolved)
    gadm41_FRA_1.json            # 13 features - regions (dissolved)
    gadm41_FRA_2.json            # 96 features - departments (dissolved)
    gadm41_FRA_3.json            # 350 features - arrondissements (dissolved)
    gadm41_FRA_4.json            # 3728 features - cantons (dissolved)
    gadm41_FRA_5.json            # 36611 features - communes (simplified finest)
  DEU/
    gadm41_DEU_0.json .. gadm41_DEU_4.json
  ...
```

## How Topology is Preserved

### The Problem

When each administrative level (ADM_0, ADM_1, ADM_2...) is simplified independently, shared boundaries between levels diverge. Country outlines no longer match the union of their subdivisions.

Previous approaches that failed:
- Per-level simplification with mapshaper (boundaries diverge)
- Clipping levels against each other (artifacts, complex, unreliable)
- Multi-layer `combine-files` (independently-drawn geometries can't be reconciled)

### The Solution: Dissolve-from-Finest

1. **Extract** the finest-level features per country from `gadm_410.gpkg` using ogr2ogr
2. **Simplify once** in mapshaper. Mapshaper's arc-node model means shared boundaries between adjacent polygons are stored as single arcs and simplified once.
3. **Dissolve upward** through the GID hierarchy:
   - Dissolve on `GID_4` to produce ADM_4 from ADM_5
   - Dissolve on `GID_3` to produce ADM_3
   - ... down to dissolve on `GID_0` to produce ADM_0

Since each coarser level is derived by merging geometries from the simplified finest level, parent boundaries are **mathematically guaranteed** to be the exact union of child boundaries.

## Pipeline Phases

1. **Validate** - check dependencies and input file
2. **Discover** - SQL query to get all countries, feature counts, and max admin level
3. **Extract** - ogr2ogr per country to temporary GeoJSON (resumable)
4. **Simplify + Dissolve** - mapshaper per country: simplify finest level, dissolve upward
5. **Global ADM_0** - merge all per-country ADM_0 files into one
6. **Shapefile -> GeoJSON** - ogr2ogr conversion, then ring winding normalization
7. **Verify** - check all expected output files exist

Both extraction and processing phases support **resume**: they skip countries that already have output files. To reprocess a country, delete its output folder.

## Ring Winding: RFC 7946 vs d3-geo

**Do not add `-lco RFC7946=YES` to the ogr2ogr conversion in phase 4b.**

The two standards disagree on winding order:

| Convention | Exterior rings | Holes |
|---|---|---|
| RFC 7946 (GeoJSON spec) | counter-clockwise | clockwise |
| d3-geo (spherical) | **clockwise** | counter-clockwise |

d3 treats a polygon's interior as the region to the *left* of its edges on the
sphere. A counter-clockwise exterior ring therefore describes "the whole globe
except this shape": `d3.geoPath` fills the entire sphere and the country reads
as a hole punched in it. Since the sphere has finite area, both windings are
valid polygons to d3 - there is no error, only a silent inversion.

Shapefiles already store exterior rings clockwise, so the default ogr2ogr
GeoJSON writer produces exactly what d3 wants. Passing `RFC7946=YES` reverses
them and breaks rendering.

### normalize_winding.mjs

Correct winding out of ogr2ogr is necessary but not sufficient: rounding to
`COORD_PRECISION` (4 decimals) collapses sub-metre slivers into degenerate
rings whose signed area can flip sign. A single one of these - invisible at any
usable zoom - is enough to fill the globe.

Phase 4b therefore pipes every converted file through `normalize_winding.mjs`,
which rewrites each ring to the d3 convention (exterior clockwise, holes
counter-clockwise). It is idempotent and safe to run by hand:

```bash
node scripts/normalize_winding.mjs $(find scripts/output -name '*.json')
```

#### Degenerate rings

Reversing a ring only helps when it still *has* a winding. Rounding can also
collapse a sliver until its three remaining points are exactly collinear - a
ring of zero area. `d3.geoArea` reports such a ring as covering the entire
sphere, so one of them fills the globe just like a reversed ring, but no
reversal can fix it.

`normalize_winding.mjs` therefore also drops rings whose shoelace area is zero
(and the polygon, or the whole feature, when nothing is left). This was found
in `IDN/gadm41_IDN_4.json`, where the sub-district `Kelupak Mata` rounded down
to the collinear triangle below and made the file report 510 million km2:

```
[96.8069,4.6807] -> [96.8072,4.6813] -> [96.8075,4.6819] -> close
```

Note that `-filter-islands` cannot catch these: the degeneracy is created by
the output rounding, which happens after every mapshaper cleanup step.

To check a file renders as a country rather than as the globe, compare its
spherical area against the real one - a reversed file returns roughly the area
of the Earth (~510 million km2):

```bash
node --input-type=module -e '
import * as d3 from "d3-geo";
import {readFileSync} from "node:fs";
const j = JSON.parse(readFileSync("scripts/output/gadm41_ADM_0.json", "utf8"));
console.log(Math.round(d3.geoArea(j) * 6371 * 6371).toLocaleString(), "km2");
'
```

## Legacy Notes

Previous experimental commands are preserved here for reference.

<details>
<summary>Old approaches (deprecated)</summary>

### Per-level extraction from multi-layer GPKG

```bash
ogr2ogr -f "ESRI Shapefile" adm0.shp gadm_410-levels.gpkg ADM_0
mapshaper adm0.shp -simplify 0.1% -o adm0_simplified.shp
ogr2ogr -f "GeoJSON" adm0.json adm0_simplified.shp
```

This approach simplifies each level independently, breaking boundary alignment between levels.

### Clipping approach

```bash
mapshaper adm0_s.json adm1_s.json -clip adm1_s.json -o adm1_c.json
mapshaper adm1_c.json adm2_s.json -clip adm2_s.json -o adm2_c.json
```

Attempted to fix topology by clipping each level to the next. Produced artifacts.

### GRASS GIS approach

```bash
v.import input=gadm_410.gpkg output=gadm_raw
v.generalize input=gadm_raw output=gadm_simplified method=douglas threshold=0.05
```

GRASS preserves topology within a layer but has no dissolve-by-field workflow for hierarchical multi-pass operations.

</details>

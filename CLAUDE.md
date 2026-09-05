# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Interactive D3.js globe visualization displaying hierarchical administrative subdivisions (ADM_0 through ADM_5) from the GADM (Global Administrative Areas) database. Designed for educational purposes with zoom, drag, search, and drill-down capabilities.

## Development Commands

```bash
# Start development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```

## Architecture

### Frontend Application (`src/main.js`)
- **Projection**: D3 orthographic projection (globe view) centered at [-0.2, -46]
- **Interactions**:
  - Drag to rotate globe (custom drag handler)
  - Zoom with mouse wheel (scale extent: 400-100000)
  - Click regions to drill down to next administrative level
  - Hover to display region names in tooltip
  - Reset button returns to initial view
- **Data Loading**: Fetches GeoJSON from `scripts/output/` directory
- **Rendering**: SVG-based with D3 geoPath generator

### Data Processing Pipeline (`scripts/`)

Uses a **dissolve-from-finest** strategy: simplify the finest administrative level per country, then dissolve upward to derive coarser levels. This guarantees topology preservation between ADM levels.

**Key Script: `gadm_to_clean.sh`**
```bash
# Process all countries (requires ogr2ogr, mapshaper, jq)
./scripts/gadm_to_clean.sh

# Process specific countries only
COUNTRIES_FILTER="FRA,DEU" ./scripts/gadm_to_clean.sh

# Custom simplification
SIMPLIFY_PERCENT="2%" ./scripts/gadm_to_clean.sh scripts/input/gadm_410.gpkg scripts/output
```

**Processing Phases:**
1. Validate dependencies and input GPKG
2. Discover all countries and their max admin levels (SQL query)
3. Extract per-country GeoJSON from GPKG (ogr2ogr, resumable)
4. Simplify finest level + dissolve upward for each country (mapshaper)
5. Merge all ADM_0 files into global `gadm41_ADM_0.json`
6. Verify all expected output files

**Data Files:**
- `scripts/input/gadm_410.gpkg` - Single-layer GPKG with finest-level features (used by the script)
- `scripts/input/gadm_410-levels.gpkg` - Multi-layer GPKG (not used, causes topology misalignment)
- `scripts/output/<GID_0>/gadm41_<GID_0>_<level>.json` - Per-country, per-level GeoJSON
- `scripts/output/gadm41_ADM_0.json` - Global country outlines

### Critical Constraint

**IMPORTANT**: The `gadm_to_clean.sh` script should never be run without explicit approval. It processes ~263 countries from a 2.76 GB GPKG and can take several hours to complete.

## Known Limitations

- GADM database size causes QGIS Desktop crashes
- `gadm_410-levels.gpkg` has independently-drawn boundaries per level that cannot be reconciled during simplification
- International boundaries between adjacent countries are simplified independently (per-country processing)

## File Organization

```
src/
  main.js              # Main D3 visualization code
  style.css            # Globe and UI styling
  preprocess-geojson.js # Utility to scan GeoJSON files (not currently used)

scripts/
  gadm_to_clean.sh     # Topology-preserving processing pipeline (ogr2ogr + mapshaper)
  input/               # Source GADM data (GPKG)
  output/              # Per-country folders with GeoJSON files + global ADM_0
  README.md            # Pipeline documentation and topology explanation

index.html            # Application entry point
```

## Technologies

- **Frontend**: D3.js v7, Vite
- **GIS Processing**: Mapshaper, ogr2ogr (GDAL), jq
- **Data Format**: GeoJSON (output), GeoPackage (source), TopoJSON (considered)
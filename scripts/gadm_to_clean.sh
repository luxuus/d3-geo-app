#!/bin/bash
# =============================================================================
# GADM 4.10 Topology-Preserving Processing Pipeline
# =============================================================================
#
# Processes the GADM single-layer GPKG into per-country, per-level GeoJSON
# files with guaranteed topology preservation between administrative levels.
#
# Strategy: "Dissolve-from-finest"
#   1. Extract finest-level features per country (ogr2ogr from GPKG to GeoJSON)
#   2. Simplify once in mapshaper (shared topology preserved via arc-node model)
#   3. Dissolve upward through the GID hierarchy to derive coarser levels
#   4. Output as Shapefile (mapshaper), then convert to GeoJSON (ogr2ogr)
#   This guarantees that parent boundaries are the exact union of child features.
#
# Usage:
#   ./gadm_to_clean.sh [input_gpkg] [output_dir]
#
# Environment variables:
#   COUNTRIES_FILTER  Comma-separated GID_0 codes to process (e.g. "FRA,DEU")
#   SIMPLIFY_PERCENT  Simplification level (default: 1%)
#   MIN_ISLAND_AREA   Minimum island area to keep (default: 5km2)
#   COORD_PRECISION   Coordinate decimal precision (default: 0.0001)
#   NODE_MEMORY       Node.js heap size in MB for mapshaper (default: 4096)
#   TMP_DIR           Temporary directory (default: /tmp/gadm_processing)
#
# Prerequisites: ogr2ogr (GDAL), mapshaper (npm install -g mapshaper), jq
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- Configuration ---
INPUT_GPKG="${1:-scripts/input/gadm_410.gpkg}"
OUTPUT_DIR="${2:-scripts/output}"
TMP_DIR="${TMP_DIR:-/tmp/gadm_processing}"

SIMPLIFY_PERCENT="${SIMPLIFY_PERCENT:-1%}"
MIN_ISLAND_AREA="${MIN_ISLAND_AREA:-5km2}"
COORD_PRECISION="${COORD_PRECISION:-0.0001}"
NODE_MEMORY="${NODE_MEMORY:-4096}"

LAYER_NAME="gadm_410"
LOG_FILE="$TMP_DIR/processing.log"
ERRORS_FILE="$TMP_DIR/errors.log"
META_FILE="$TMP_DIR/country_meta.tsv"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# =============================================================================
# Phase 0: Validation
# =============================================================================
phase_0_validate() {
    echo -e "${BLUE}=== Phase 0: Validation ===${NC}"

    for cmd in ogr2ogr ogrinfo mapshaper jq; do
        if ! command -v "$cmd" &>/dev/null; then
            echo -e "${RED}ERROR: '$cmd' not found. Please install it first.${NC}" >&2
            exit 1
        fi
    done

    if [ ! -f "$INPUT_GPKG" ]; then
        echo -e "${RED}ERROR: Input file not found: $INPUT_GPKG${NC}" >&2
        exit 1
    fi

    if ! ogrinfo -q "$INPUT_GPKG" "$LAYER_NAME" &>/dev/null; then
        echo -e "${RED}ERROR: Layer '$LAYER_NAME' not found in $INPUT_GPKG${NC}" >&2
        echo "Available layers:" >&2
        ogrinfo -q "$INPUT_GPKG" >&2
        exit 1
    fi

    mkdir -p "$TMP_DIR" "$OUTPUT_DIR"
    : > "$LOG_FILE"
    : > "$ERRORS_FILE"

    echo -e "${GREEN}  Dependencies OK. Input GPKG validated.${NC}"
}

# =============================================================================
# Phase 1: Discover country metadata
# =============================================================================
phase_1_discover() {
    echo -e "${BLUE}=== Phase 1: Discovering country metadata ===${NC}"

    if [ -f "$META_FILE" ] && [ -s "$META_FILE" ]; then
        local total
        total=$(wc -l < "$META_FILE")
        echo -e "${GREEN}  Using cached metadata ($total countries)${NC}"
        return
    fi

    # Single SQL query to discover all countries, feature counts, and max level.
    # GID_1..GID_5 are empty strings when a level doesn't exist for a country.
    ogrinfo "$INPUT_GPKG" -sql "
        SELECT GID_0, COUNT(*) AS feat_count,
            MAX(CASE WHEN GID_5 != '' THEN 5
                     WHEN GID_4 != '' THEN 4
                     WHEN GID_3 != '' THEN 3
                     WHEN GID_2 != '' THEN 2
                     WHEN GID_1 != '' THEN 1
                     ELSE 0 END) AS max_level
        FROM $LAYER_NAME
        GROUP BY GID_0
        ORDER BY GID_0
    " -q 2>>"$LOG_FILE" | awk '
        /GID_0 \(String\)/ { gsub(/.*= /, ""); gid=$0 }
        /feat_count \(Integer\)/ { gsub(/.*= /, ""); cnt=$0 }
        /max_level \(Integer\)/ { gsub(/.*= /, ""); lvl=$0 }
        /^$/ { if (gid != "") { print gid "\t" cnt "\t" lvl; gid="" } }
        END { if (gid != "") print gid "\t" cnt "\t" lvl }
    ' > "$META_FILE"

    local total
    total=$(wc -l < "$META_FILE")
    echo -e "${GREEN}  Found $total countries${NC}"
    echo "  Level distribution:"
    awk -F'\t' '{levels[$3]++} END {for (l in levels) printf "    ADM_0-%s: %d countries\n", l, levels[l]}' "$META_FILE" | sort
}

# =============================================================================
# Phase 2: Extract per-country GeoJSON from GPKG
# =============================================================================
phase_2_extract() {
    echo -e "${BLUE}=== Phase 2: Extracting per-country GeoJSON ===${NC}"

    local total current=0 skipped=0
    total=$(wc -l < "$META_FILE")

    while IFS=$'\t' read -r gid_0 feat_count max_level; do
        current=$((current + 1))

        # Apply country filter if set
        if [ -n "${COUNTRIES_FILTER:-}" ]; then
            if ! echo ",$COUNTRIES_FILTER," | grep -q ",$gid_0,"; then
                continue
            fi
        fi

        local country_tmp="$TMP_DIR/$gid_0"
        local extract_file="$country_tmp/finest.json"

        # Resume: skip if already extracted
        if [ -f "$extract_file" ]; then
            skipped=$((skipped + 1))
            continue
        fi

        mkdir -p "$country_tmp"
        echo -ne "  [$current/$total] $gid_0 ($feat_count features)..."

        ogr2ogr -f GeoJSON "$extract_file" "$INPUT_GPKG" \
            -sql "SELECT * FROM $LAYER_NAME WHERE GID_0 = '$gid_0'" \
            -lco COORDINATE_PRECISION=6 \
            2>>"$LOG_FILE"

        echo -e " ${GREEN}done${NC}"
    done < "$META_FILE"

    if [ "$skipped" -gt 0 ]; then
        echo -e "  ${YELLOW}Skipped $skipped already-extracted countries${NC}"
    fi
}

# =============================================================================
# Phase 3: Simplify and dissolve per country
# =============================================================================

# Build the list of fields to keep when outputting a given target level.
# Level 0 gets: GID_0, COUNTRY
# Level N gets: GID_0, COUNTRY, GID_1, NAME_1, ..., GID_N, NAME_N
get_fields_for_level() {
    local level=$1
    local fields="GID_0,COUNTRY"
    for i in $(seq 1 "$level"); do
        fields+=",GID_$i,NAME_$i"
    done
    echo "$fields"
}

process_country() {
    local gid_0=$1
    local max_level=$2
    local input_file="$TMP_DIR/$gid_0/finest.json"
    local country_out="$OUTPUT_DIR/$gid_0"

    mkdir -p "$country_out"

    # --- Special case: ADM_0 only (no subdivisions) ---
    if [ "$max_level" -eq 0 ]; then
        NODE_OPTIONS="--max-old-space-size=$NODE_MEMORY" \
        mapshaper "$input_file" \
            -simplify "$SIMPLIFY_PERCENT" keep-shapes \
            -filter-islands min-area="$MIN_ISLAND_AREA" \
            -clean \
            -each "COUNTRY = COUNTRY || NAME_0 || ''" \
            -filter-fields GID_0,COUNTRY \
            -o "$country_out/gadm41_${gid_0}_0.shp" format=shapefile precision="$COORD_PRECISION" \
            2>>"$LOG_FILE"
        return $?
    fi

    # --- Build a single mapshaper command chain ---
    # 1. Load + simplify (topology preserved via arc-node model)
    # 2. Create dissolved layers for each coarser level
    # 3. Output each layer with appropriate fields

    local cmd="NODE_OPTIONS='--max-old-space-size=$NODE_MEMORY' mapshaper \"$input_file\""
    cmd+=" -simplify $SIMPLIFY_PERCENT keep-shapes"
    cmd+=" -filter-islands min-area=$MIN_ISLAND_AREA"
    cmd+=" -clean"

    # Ensure COUNTRY field exists (some features have NAME_0 but not COUNTRY)
    cmd+=" -each \"COUNTRY = COUNTRY || NAME_0 || ''\""

    # Rename the input layer for clarity
    cmd+=" -rename-layers finest"

    # Create dissolved layers for each parent level.
    # Each dissolve operates on 'finest' directly (not cascaded),
    # because the GID hierarchy guarantees consistent grouping.
    for target_level in $(seq $((max_level - 1)) -1 0); do
        local dissolve_field
        if [ "$target_level" -eq 0 ]; then
            dissolve_field="GID_0"
        else
            dissolve_field="GID_$target_level"
        fi

        local copy_fields="GID_0,COUNTRY"
        for i in $(seq 1 "$target_level"); do
            copy_fields+=",GID_$i,NAME_$i"
        done

        cmd+=" -dissolve $dissolve_field copy-fields=$copy_fields + name=adm_${target_level} target=finest"
    done

    # --- Output finest level ---
    local finest_fields
    finest_fields=$(get_fields_for_level "$max_level")
    cmd+=" -target finest"
    cmd+=" -filter-fields $finest_fields"
    cmd+=" -o \"$country_out/gadm41_${gid_0}_${max_level}.shp\" format=shapefile precision=$COORD_PRECISION"

    # --- Output each dissolved level ---
    for target_level in $(seq $((max_level - 1)) -1 0); do
        local keep_fields
        keep_fields=$(get_fields_for_level "$target_level")
        cmd+=" -target adm_${target_level}"
        cmd+=" -filter-fields $keep_fields"
        cmd+=" -o \"$country_out/gadm41_${gid_0}_${target_level}.shp\" format=shapefile precision=$COORD_PRECISION"
    done

    eval "$cmd" 2>>"$LOG_FILE"
}

phase_3_process() {
    echo -e "${BLUE}=== Phase 3: Simplify and dissolve ===${NC}"

    local total current=0 failed=0 skipped=0 processed=0
    total=$(wc -l < "$META_FILE")

    while IFS=$'\t' read -r gid_0 feat_count max_level; do
        current=$((current + 1))

        # Apply country filter if set
        if [ -n "${COUNTRIES_FILTER:-}" ]; then
            if ! echo ",$COUNTRIES_FILTER," | grep -q ",$gid_0,"; then
                continue
            fi
        fi

        local expected_shp="$OUTPUT_DIR/$gid_0/gadm41_${gid_0}_0.shp"

        # Resume: skip if shapefiles already generated (phase 3 output)
        if [ -f "$expected_shp" ]; then
            skipped=$((skipped + 1))
            continue
        fi

        echo -ne "  [$current/$total] $gid_0: ${feat_count} features, ADM 0-${max_level}..."

        if process_country "$gid_0" "$max_level"; then
            echo -e " ${GREEN}OK${NC}"
            processed=$((processed + 1))
        else
            echo -e " ${RED}FAILED${NC}"
            echo "$gid_0: process_country exited with $?" >> "$ERRORS_FILE"
            failed=$((failed + 1))
        fi
    done < "$META_FILE"

    echo ""
    echo -e "  Processed: ${GREEN}$processed${NC}"
    [ "$skipped" -gt 0 ] && echo -e "  Skipped (already done): ${YELLOW}$skipped${NC}" || true
    [ "$failed" -gt 0 ] && echo -e "  Failed: ${RED}$failed${NC} (see $ERRORS_FILE)" || true
}

# =============================================================================
# Phase 4: Generate global ADM_0
# =============================================================================
phase_4_global_adm0() {
    echo -e "${BLUE}=== Phase 4: Generating global ADM_0 ===${NC}"

    local adm0_files=()

    for country_dir in "$OUTPUT_DIR"/*/; do
        local gid_0
        gid_0=$(basename "$country_dir")
        local adm0_file="$country_dir/gadm41_${gid_0}_0.shp"
        if [ -f "$adm0_file" ]; then
            adm0_files+=("$adm0_file")
        fi
    done

    if [ ${#adm0_files[@]} -eq 0 ]; then
        echo -e "${RED}  ERROR: No ADM_0 shapefiles found to merge${NC}" >&2
        return 1
    fi

    echo "  Merging ${#adm0_files[@]} country ADM_0 shapefiles..."

    NODE_OPTIONS="--max-old-space-size=$NODE_MEMORY" \
    mapshaper -i "${adm0_files[@]}" combine-files \
        -merge-layers force \
        -o "$OUTPUT_DIR/gadm41_ADM_0.shp" format=shapefile precision="$COORD_PRECISION" \
        2>>"$LOG_FILE"

    local size
    size=$(du -sh "$OUTPUT_DIR/gadm41_ADM_0.shp" | cut -f1)
    echo -e "${GREEN}  Global ADM_0: $size (${#adm0_files[@]} countries)${NC}"
}

# =============================================================================
# Phase 4b: Convert Shapefiles to GeoJSON with ogr2ogr
# =============================================================================
# Mapshaper outputs Shapefiles (which are well-supported and avoid GeoJSON
# formatting quirks). ogr2ogr then converts each Shapefile to GeoJSON.
#
# IMPORTANT: do NOT pass -lco RFC7946=YES. RFC 7946 forces counter-clockwise
# exterior rings, whereas d3-geo uses the spherical convention (clockwise
# exterior rings). With CCW rings d3.geoPath renders the complement of the
# polygon, i.e. the whole globe is filled instead of the country. The default
# GeoJSON writer keeps the Shapefile winding (CW exterior), which is what d3
# expects.
phase_4b_shp_to_geojson() {
    echo -e "${BLUE}=== Phase 4b: Converting Shapefiles to GeoJSON ===${NC}"

    # Convert COORD_PRECISION (e.g. 0.0001) to digit count (e.g. 4) for ogr2ogr
    local ogr_precision
    ogr_precision=$(awk "BEGIN {printf \"%.0f\", -log($COORD_PRECISION)/log(10)}")

    local converted=0 failed=0
    local shp_files=()
    local json_files=()

    # Collect per-country shapefiles (respects COUNTRIES_FILTER)
    while IFS=$'\t' read -r gid_0 feat_count max_level; do
        if [ -n "${COUNTRIES_FILTER:-}" ]; then
            if ! echo ",$COUNTRIES_FILTER," | grep -q ",$gid_0,"; then
                continue
            fi
        fi
        for level in $(seq 0 "$max_level"); do
            local f="$OUTPUT_DIR/$gid_0/gadm41_${gid_0}_${level}.shp"
            [ -f "$f" ] && shp_files+=("$f")
        done
    done < "$META_FILE"

    # Include global ADM_0
    [ -f "$OUTPUT_DIR/gadm41_ADM_0.shp" ] && shp_files+=("$OUTPUT_DIR/gadm41_ADM_0.shp")

    echo "  Converting ${#shp_files[@]} shapefiles to GeoJSON (precision=$ogr_precision)..."

    for shp_file in "${shp_files[@]}"; do
        local json_file="${shp_file%.shp}.json"
        local base="${shp_file%.shp}"

        if ogr2ogr -f GeoJSON "$json_file" "$shp_file" \
            -lco COORDINATE_PRECISION="$ogr_precision" \
            2>>"$LOG_FILE"; then
            converted=$((converted + 1))
            json_files+=("$json_file")
        else
            rm -f "$json_file"
            echo -e "  ${RED}FAILED: $(basename "$shp_file")${NC}"
            echo "ogr2ogr shp-to-geojson failed: $shp_file" >> "$ERRORS_FILE"
            failed=$((failed + 1))
        fi
    done

    echo -e "  Converted: ${GREEN}$converted${NC} files"
    [ "$failed" -gt 0 ] && echo -e "  Failed: ${RED}$failed${NC}" || true

    # Rounding to COORD_PRECISION can flip the winding of tiny slivers; a single
    # counter-clockwise exterior ring makes d3 fill the entire globe.
    if [ "${#json_files[@]}" -gt 0 ]; then
        echo "  Normalizing ring winding for d3-geo..."
        node "$SCRIPT_DIR/normalize_winding.mjs" "${json_files[@]}" 2>>"$LOG_FILE" \
            || echo -e "  ${RED}winding normalization failed${NC}"
    fi
}

# =============================================================================
# Phase 5: Verification
# =============================================================================
phase_5_verify() {
    echo -e "${BLUE}=== Phase 5: Verification ===${NC}"

    local missing=0 verified=0

    while IFS=$'\t' read -r gid_0 feat_count max_level; do
        # Apply country filter if set
        if [ -n "${COUNTRIES_FILTER:-}" ]; then
            if ! echo ",$COUNTRIES_FILTER," | grep -q ",$gid_0,"; then
                continue
            fi
        fi

        for level in $(seq 0 "$max_level"); do
            local expected="$OUTPUT_DIR/$gid_0/gadm41_${gid_0}_${level}.json"
            if [ ! -f "$expected" ]; then
                echo -e "  ${RED}MISSING: $expected${NC}"
                missing=$((missing + 1))
            else
                verified=$((verified + 1))
            fi
        done
    done < "$META_FILE"

    # Verify global ADM_0
    if [ -f "$OUTPUT_DIR/gadm41_ADM_0.json" ]; then
        local adm0_count
        adm0_count=$(jq '.features | length' "$OUTPUT_DIR/gadm41_ADM_0.json" 2>/dev/null || echo "?")
        echo -e "  Global ADM_0: $adm0_count countries"
    else
        echo -e "  ${RED}MISSING: $OUTPUT_DIR/gadm41_ADM_0.json${NC}"
        missing=$((missing + 1))
    fi

    echo -e "  Verified files: ${GREEN}$verified${NC}"
    if [ "$missing" -eq 0 ]; then
        echo -e "  ${GREEN}All expected files present.${NC}"
    else
        echo -e "  ${RED}$missing files missing!${NC}"
    fi
}

# =============================================================================
# Main
# =============================================================================
main() {
    local start_time
    start_time=$(date +%s)

    echo "============================================"
    echo "GADM 4.10 Processing Pipeline"
    echo "============================================"
    echo "Input:       $INPUT_GPKG"
    echo "Output:      $OUTPUT_DIR"
    echo "Tmp:         $TMP_DIR"
    echo "Simplify:    $SIMPLIFY_PERCENT"
    echo "Min island:  $MIN_ISLAND_AREA"
    echo "Precision:   $COORD_PRECISION"
    if [ -n "${COUNTRIES_FILTER:-}" ]; then
        echo "Filter:      $COUNTRIES_FILTER"
    fi
    echo "============================================"
    echo ""

    phase_0_validate
    phase_1_discover
    phase_2_extract
    phase_3_process
    phase_4_global_adm0
    phase_4b_shp_to_geojson
    phase_5_verify

    local end_time elapsed
    end_time=$(date +%s)
    elapsed=$(( (end_time - start_time) / 60 ))

    echo ""
    echo "============================================"
    echo -e "${GREEN}Processing complete in ${elapsed} minutes${NC}"
    echo "Output: $OUTPUT_DIR"
    echo "Log:    $LOG_FILE"
    echo "============================================"
}

main "$@"

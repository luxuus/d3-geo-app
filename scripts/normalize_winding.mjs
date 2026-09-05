#!/usr/bin/env node
// Normalize GeoJSON ring winding for d3-geo (spherical convention):
//   exterior rings clockwise, holes counter-clockwise.
//
// ogr2ogr / RFC 7946 use the opposite convention, and rounding to
// COORDINATE_PRECISION can also flip tiny slivers. A single reversed ring
// makes d3.geoPath fill the whole globe (it renders the complement).
//
// Rounding can also collapse a sliver into a ring with zero area (all points
// collinear, or fewer than 3 distinct points). Those cannot be fixed by
// reversing - a zero-area ring has no winding - and d3.geoArea reports them as
// covering the entire sphere, so they are dropped instead.
//
// Usage: node normalize_winding.mjs <file.json> [file2.json ...]
import { readFileSync, writeFileSync } from "node:fs";

// Signed planar area (shoelace). > 0 => clockwise in lon/lat space.
const signedArea = (ring) => {
  let s = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    s += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
  }
  return s;
};

// Well below any ring representable at COORD_PRECISION=0.0001: the smallest
// non-collinear triangle on that grid spans ~5e-9 deg2. Only rings that are
// exactly degenerate fall under this.
const AREA_EPSILON = 1e-12;

// Drop consecutive duplicate points left behind by coordinate rounding.
const dedupe = (ring) => {
  const out = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    const p = ring[i];
    const q = out[out.length - 1];
    if (p[0] !== q[0] || p[1] !== q[1]) out.push(p);
  }
  return out;
};

// A ring needs 3 distinct vertices plus the closing point, and a non-zero area.
const isDegenerate = (ring) =>
  ring.length < 4 || Math.abs(signedArea(ring)) < AREA_EPSILON;

const stats = { rewound: 0, droppedRings: 0, droppedPolygons: 0 };

// Returns the cleaned ring list, or null if the polygon must be dropped.
const fixPolygon = (rings) => {
  const cleaned = [];
  for (let i = 0; i < rings.length; i++) {
    const ring = dedupe(rings[i]);
    if (isDegenerate(ring)) {
      stats.droppedRings++;
      // A degenerate exterior ring takes the whole polygon with it.
      if (i === 0) return null;
      continue;
    }
    const cw = signedArea(ring) > 0;
    const wantCw = cleaned.length === 0; // exterior clockwise, holes ccw
    cleaned.push(cw === wantCw ? ring : [...ring].reverse());
  }
  return cleaned.length ? cleaned : null;
};

const fixGeometry = (g) => {
  if (!g) return { drop: true, changed: 0 };
  if (g.type === "Polygon") {
    const before = JSON.stringify(g.coordinates);
    const fixed = fixPolygon(g.coordinates);
    if (fixed === null) {
      stats.droppedPolygons++;
      return { drop: true, changed: 1 };
    }
    g.coordinates = fixed;
    return { drop: false, changed: JSON.stringify(fixed) === before ? 0 : 1 };
  }
  if (g.type === "MultiPolygon") {
    let n = 0;
    const kept = [];
    for (const poly of g.coordinates) {
      const before = JSON.stringify(poly);
      const fixed = fixPolygon(poly);
      if (fixed === null) {
        stats.droppedPolygons++;
        n++;
        continue;
      }
      if (JSON.stringify(fixed) !== before) n++;
      kept.push(fixed);
    }
    g.coordinates = kept;
    return { drop: kept.length === 0, changed: n };
  }
  if (g.type === "GeometryCollection") {
    let n = 0;
    g.geometries = g.geometries.filter((sub) => {
      const r = fixGeometry(sub);
      n += r.changed;
      return !r.drop;
    });
    return { drop: g.geometries.length === 0, changed: n };
  }
  return { drop: false, changed: 0 };
};

let total = 0;
let droppedFeatures = 0;
for (const file of process.argv.slice(2)) {
  const json = JSON.parse(readFileSync(file, "utf8"));
  const isCollection = json.type === "FeatureCollection";
  const features = isCollection ? json.features : [json];
  let fixed = 0;
  const kept = [];
  for (const f of features) {
    const r = fixGeometry(f.geometry);
    fixed += r.changed;
    // A feature whose geometry was entirely degenerate keeps its properties but
    // has nothing to draw; drop it rather than emit a null geometry.
    if (r.drop) {
      const id = f.properties?.GID_5 || f.properties?.GID_4 ||
        f.properties?.GID_3 || f.properties?.GID_2 ||
        f.properties?.GID_1 || f.properties?.GID_0 || "?";
      console.log(`  dropped fully-degenerate feature ${id} in ${file}`);
      droppedFeatures++;
      continue;
    }
    kept.push(f);
  }
  if (fixed > 0) {
    if (isCollection) json.features = kept;
    writeFileSync(file, JSON.stringify(json));
    console.log(`  rewound ${fixed} polygon(s): ${file}`);
  }
  total += fixed;
}
console.log(
  `  Total polygons rewound: ${total}` +
    (stats.droppedRings
      ? ` (dropped ${stats.droppedRings} degenerate ring(s), ` +
        `${stats.droppedPolygons} polygon(s), ${droppedFeatures} feature(s))`
      : "")
);

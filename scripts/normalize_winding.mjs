#!/usr/bin/env node
// Normalize GeoJSON ring winding for d3-geo (spherical convention):
//   exterior rings clockwise, holes counter-clockwise.
//
// ogr2ogr / RFC 7946 use the opposite convention, and rounding to
// COORDINATE_PRECISION can also flip tiny slivers. A single reversed ring
// makes d3.geoPath fill the whole globe (it renders the complement).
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

const fixPolygon = (rings) =>
  rings.map((ring, i) => {
    const cw = signedArea(ring) > 0;
    const wantCw = i === 0; // exterior clockwise, holes counter-clockwise
    return cw === wantCw ? ring : [...ring].reverse();
  });

const fixGeometry = (g) => {
  if (!g) return 0;
  if (g.type === "Polygon") {
    const before = JSON.stringify(g.coordinates);
    g.coordinates = fixPolygon(g.coordinates);
    return JSON.stringify(g.coordinates) === before ? 0 : 1;
  }
  if (g.type === "MultiPolygon") {
    let n = 0;
    g.coordinates = g.coordinates.map((poly) => {
      const before = JSON.stringify(poly);
      const fixed = fixPolygon(poly);
      if (JSON.stringify(fixed) !== before) n++;
      return fixed;
    });
    return n;
  }
  if (g.type === "GeometryCollection") {
    return g.geometries.reduce((n, sub) => n + fixGeometry(sub), 0);
  }
  return 0;
};

let total = 0;
for (const file of process.argv.slice(2)) {
  const json = JSON.parse(readFileSync(file, "utf8"));
  const features = json.type === "FeatureCollection" ? json.features : [json];
  let fixed = 0;
  for (const f of features) fixed += fixGeometry(f.geometry);
  if (fixed > 0) {
    writeFileSync(file, JSON.stringify(json));
    console.log(`  rewound ${fixed} polygon(s): ${file}`);
  }
  total += fixed;
}
console.log(`  Total polygons rewound: ${total}`);

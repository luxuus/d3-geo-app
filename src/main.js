import * as d3 from "d3";

const mapWrapper = document.getElementById("map-wrapper");

// Dimensions dynamiques : le globe occupe tout l'espace disponible
let width = mapWrapper.clientWidth || window.innerWidth;
let height = mapWrapper.clientHeight || window.innerHeight;
const scale = 400;

// Create SVG and append to the DOM
const svg = d3
  .select("#map-wrapper")
  .append("svg")
  .attr("width", width)
  .attr("height", height)
  .attr("viewBox", [0, 0, width, height]);

// Define the projection
const orthographic = d3
  .geoOrthographic()
  .scale(scale)
  .translate([width / 2, height / 2])
  .rotate([-0.2, -46]);

const backgroundGlobe = svg
  .append("circle")
  .attr("cx", width / 2)
  .attr("cy", height / 2)
  .attr("r", orthographic.scale())
  .attr("class", "globe-background");

let projection = orthographic;

const geoGenerator = d3.geoPath().projection(projection);

const graticule = d3.geoGraticule10();

svg
  .append("path")
  .datum(graticule)
  .attr("d", geoGenerator)
  .attr("class", "globe-graticule");

svg.append("defs");
const gradient = svg
  .select("defs")
  .append("radialGradient")
  .attr("cx", width / 2)
  .attr("cy", height / 2)
  .attr("r", orthographic.scale())
  .attr("id", "grSea")
  .attr("gradientUnits", "userSpaceOnUse");

gradient
  .append("stop")
  .attr("offset", 0)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0;");
gradient
  .append("stop")
  .attr("offset", 0.5)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0.006;");
gradient
  .append("stop")
  .attr("offset", 0.56)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0.009;");
gradient
  .append("stop")
  .attr("offset", 0.64)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0.017;");
gradient
  .append("stop")
  .attr("offset", 0.7)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0.039;");
gradient
  .append("stop")
  .attr("offset", 0.74)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0.055;");
gradient
  .append("stop")
  .attr("offset", 1)
  .attr("style", "stop-color: rgb(0, 0, 0); stop-opacity: 0.142;");

// Add zoom behavior
// const zoom = d3
//   .zoom()
//   .scaleExtent([scale, 2500])
//   .on("zoom", (event) => {
//     projection.scale(event.transform.k);
//     svg.selectAll("path").attr("d", geoGenerator);
//     svg.select("circle").attr("r", projection.scale());
//   });

const zoom = d3
  .zoom()
  .scaleExtent([scale, 100000])
  .on("zoom", (event) => {
    // Modifie l'échelle et recentre la projection dû au fitExtent qui modifie la translation
    projection.scale(event.transform.k).translate([width / 2, height / 2]);

    svg.selectAll("path").attr("d", geoGenerator);
    svg.selectAll("circle").attr("r", projection.scale());
    // Le dégradé est en userSpaceOnUse : son rayon doit suivre celui du globe
    gradient.attr("r", projection.scale());
  });

const drag = d3
  .drag()
  .filter((event) => event.button === 0)
  .on("drag", (event) => {
    const [yaw, pitch] = projection.rotate();
    const scale = projection.scale();

    const deltaX = event.dx;
    const deltaY = event.dy;
    const scaledFactor = 200 / scale;

    const angles = [
      yaw + deltaX * scaledFactor,
      Math.max(Math.min(pitch - deltaY * scaledFactor, 90), -90),
    ];
    projection.rotate(angles);
    svg.selectAll("path").attr("d", geoGenerator);
  });

svg.call(drag).call(zoom);

// Recalcule les dimensions et recentre le globe quand la fenêtre change de taille
function resize() {
  width = mapWrapper.clientWidth || window.innerWidth;
  height = mapWrapper.clientHeight || window.innerHeight;

  svg
    .attr("width", width)
    .attr("height", height)
    .attr("viewBox", [0, 0, width, height]);

  projection.translate([width / 2, height / 2]);

  svg.selectAll("circle").attr("cx", width / 2).attr("cy", height / 2);
  gradient
    .attr("cx", width / 2)
    .attr("cy", height / 2)
    .attr("r", projection.scale());
  svg.selectAll("path").attr("d", geoGenerator);
}

window.addEventListener("resize", resize);

const DATA_ROOT = "../scripts/output";
const MAX_ADM_LEVEL = 5;
// Marge conservée autour d'une région cadrée par fitExtent
const FIT_PADDING = 40;
// Doit rester aligné sur le scaleExtent du zoom, sinon la première molette
// après un cadrage ramènerait brutalement l'échelle dans les bornes.
const MAX_SCALE = 100000;

// Feature sélectionnée à chaque niveau : selection[0] = pays, selection[1] = région...
const selection = [];

const regionLabel = (d) =>
  d.properties.NAME_5 ||
  d.properties.NAME_4 ||
  d.properties.NAME_3 ||
  d.properties.NAME_2 ||
  d.properties.NAME_1 ||
  d.properties.COUNTRY;

const redraw = () => svg.selectAll("path").attr("d", geoGenerator);

// Chaque niveau GADM porte les GID de ses ancêtres : les enfants d'une feature
// de niveau L sont les features de niveau L+1 partageant le même GID_L.
const childrenOf = (features, parent, level) =>
  features.filter(
    (f) => f.properties[`GID_${level}`] === parent.properties[`GID_${level}`],
  );

const tooltip = d3.select("#tooltip");

const withTooltip = (sel) =>
  sel
    .on("mouseover", (event, d) => {
      tooltip.transition().duration(200).style("opacity", 0.9);
      tooltip
        .html(regionLabel(d))
        .style("left", event.pageX + 10 + "px")
        .style("top", event.pageY - 10 + "px");
    })
    .on("mousemove", (event) => {
      tooltip
        .style("left", event.pageX + 10 + "px")
        .style("top", event.pageY - 10 + "px");
    })
    .on("mouseout", () => {
      tooltip.transition().duration(500).style("opacity", 0);
    });

// Applique une échelle en gardant globe, dégradé et tracés cohérents
function applyScale(value) {
  projection.scale(Math.min(value, MAX_SCALE));
  // Le zoom mémorise sa propre échelle : sans resynchronisation, la molette
  // suivante repartirait de celle d'avant le cadrage.
  svg.property("__zoom", d3.zoomIdentity.scale(projection.scale()));
  svg.selectAll("circle").attr("r", projection.scale());
  gradient.attr("r", projection.scale());
}

// Amène la feature au centre du globe (rotation), puis la cadre (fitExtent)
function focusOn(feature) {
  const [lon, lat] = d3.geoCentroid(feature);

  return d3
    .transition()
    .duration(750)
    .tween("rotate", () => {
      const r = d3.interpolate(projection.rotate(), [-lon, -lat]);
      return (t) => {
        projection.rotate(r(t));
        redraw();
      };
    })
    .end()
    .then(
      () => {
        // fitExtent ajuste échelle ET translation pour cadrer la région
        projection.fitExtent(
          [
            [FIT_PADDING, FIT_PADDING],
            [width - FIT_PADDING, height - FIT_PADDING],
          ],
          feature,
        );
        applyScale(projection.scale());
        redraw();
      },
      // Transition interrompue par une autre sélection : on laisse la main
      () => {},
    );
}

// Dessine un niveau administratif et branche son propre drill-down
function drawLevel(features, level) {
  return withTooltip(
    svg
      .selectAll(`.adm__${level}`)
      .data(features, (d) => d.properties[`GID_${level}`])
      .join("path")
      .attr("class", `adm adm__${level} adm--active`)
      .attr("d", geoGenerator),
  ).on("click", (event, d) => {
    event.stopPropagation();
    drillDown(d, level);
  });
}

async function drillDown(feature, level) {
  selection[level] = feature;
  selection.length = level + 1;

  // La région choisie reste active, ses voisines de même niveau passent en fond
  svg
    .selectAll(`.adm__${level}`)
    .attr("class", (d) =>
      d === feature
        ? `adm adm__${level} adm--active`
        : `adm adm__${level} adm--inactive`,
    );

  // Efface les niveaux plus fins issus d'une sélection précédente
  for (let l = level + 1; l <= MAX_ADM_LEVEL; l++) {
    svg.selectAll(`.adm__${l}`).remove();
  }

  await focusOn(feature);

  if (level >= MAX_ADM_LEVEL) return;

  const gid0 = feature.properties.GID_0;
  const next = level + 1;

  let json;
  try {
    json = await d3.json(`${DATA_ROOT}/${gid0}/gadm41_${gid0}_${next}.json`);
  } catch {
    // Le pays s'arrête à ce niveau administratif : rien à afficher de plus
    return;
  }

  drawLevel(childrenOf(json.features, feature, level), next);
}

d3.json(`${DATA_ROOT}/gadm41_ADM_0.json`).then((json) => {
  drawLevel(json.features, 0);

  const gradientCircle = svg
    .append("circle")
    .attr("cx", width / 2)
    .attr("cy", height / 2)
    .attr("r", orthographic.scale())
    .attr("fill", "url(#grSea)")
    .attr("stroke", "#AAAAAA")
    .attr("stroke-width", "1.5")
    .attr("pointer-events", "none");

  const globeBorder = svg
    .append("circle")
    .attr("cx", width / 2)
    .attr("cy", height / 2)
    .attr("r", orthographic.scale())
    .attr("class", "globe-border");
});

document.addEventListener("DOMContentLoaded", async () => {
  document.getElementById("reset-globe").addEventListener("click", () => {
    selection.length = 0;

    for (let l = 1; l <= MAX_ADM_LEVEL; l++) {
      svg.selectAll(`.adm__${l}`).remove();
    }
    svg.selectAll(".adm__0").attr("class", "adm adm__0 adm--active");

    d3.transition()
      .duration(500)
      .tween("zoom", () => {
        // Interpole aussi la translation, que fitExtent a pu déplacer
        const s = d3.interpolate(projection.scale(), scale);
        const t = d3.interpolate(projection.translate(), [
          width / 2,
          height / 2,
        ]);

        return (k) => {
          projection.translate(t(k));
          applyScale(s(k));
          redraw();
        };
      });
  });
});

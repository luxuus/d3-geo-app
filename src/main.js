import * as d3 from "d3";
import * as topojson from "topojson-client";

const width = 800;
const height = 600;

// Create SVG and append to the DOM
const svg = d3
  .select("#app")
  .append("svg")
  .attr("width", width)
  .attr("height", height);

// Define the projection
const orthographic = d3
  .geoOrthographic()
  .scale(250)
  .translate([width / 2, height / 2])
  .rotate([-0.2, -46]);

// const mercator = d3
//   .geoMercator()
//   .scale(150)
//   .translate([width / 2, height / 2]);

const globeBackground = svg
  .append("circle")
  .attr("fill", "#cce5f6")
  .attr("stroke", "#333")
  .attr("stroke-width", 0.5)
  .attr("cx", width / 2)
  .attr("cy", height / 2)
  .attr("r", orthographic.scale());

let projection = orthographic;

// Path generator
const geoGenerator = d3.geoPath().projection(projection);

// Graticule (grid lines on the globe)
const graticule = d3.geoGraticule10();

svg
  .append("path")
  .datum(graticule)
  .attr("d", geoGenerator)
  .attr("fill", "none")
  .attr("stroke", "#ccc")
  .attr("stroke-width", 0.5);

// Add zoom behavior
const zoom = d3
  .zoom()
  .scaleExtent([250, 2500])
  .on("zoom", (event) => {
    projection.scale(event.transform.k);
    svg.selectAll("path").attr("d", geoGenerator);
    svg.select("circle").attr("r", projection.scale());
  });

const drag = d3
  .drag()
  .filter((event) => event.button === 0)
  .on("drag", (event) => {
    // if (projection === mercator) {
    //   // Récupération des coordonnées de rotation actuelles [x, y, z]
    //   const rotate = projection.rotate();
    //   // Récupération de la largeur du SVG pour calculer les degrés par pixel
    //   const degreesPerPixel = 360 / width;

    //   // Calcul des nouvelles coordonnées de rotation
    //   const newRotate = [(rotate[0] + event.dx * degreesPerPixel) % 360, 0];
    //   projection.rotate(newRotate);
    // } else {
    const rotate = projection.rotate();
    const newRotate = [
      rotate[0] + event.dx * 0.5,
      Math.max(Math.min(rotate[1] - event.dy * 0.5, 90), -90),
    ];
    projection.rotate(newRotate);
    // }

    svg.selectAll("path").attr("d", geoGenerator);
  });

// Apply both behaviors
svg.call(drag).call(zoom);

// Variable to track the selected country
let selectedCountry = null;

d3.json("/src/data/adm0.json").then((json) => {
  svg
    .selectAll(".country")
    .data(json.features)
    .join("path")
    .attr("class", "country")
    .attr("d", geoGenerator)
    .attr("fill", "white")
    .attr("stroke", "#000")
    .attr("stroke-width", 0.1)
    .on("mouseover", (event, d) => {
      const tooltip = d3.select("#tooltip");
      tooltip.transition().duration(200).style("opacity", 0.9);
      tooltip
        .html(d.properties.COUNTRY)
        .style("left", event.pageX + 10 + "px")
        .style("top", event.pageY - 10 + "px");
    })
    .on("mousemove", (event) => {
      const tooltip = d3.select("#tooltip");
      tooltip
        .style("left", event.pageX + 10 + "px")
        .style("top", event.pageY - 10 + "px");
    })
    .on("mouseout", () => {
      const tooltip = d3.select("#tooltip");
      tooltip.transition().duration(500).style("opacity", 0);
    })
    .on("click", (event, d) => {
      event.stopPropagation();

      const centroid = d3.geoCentroid(d);

      // Ajuste la rotation pour centrer le pays sélectionné
      d3.transition()
        .duration(1000)
        .tween("rotate", () => {
          const r = d3.interpolate(projection.rotate(), [
            -centroid[0],
            -centroid[1],
          ]);
          return (t) => {
            projection.rotate(r(t));
            svg.selectAll("path").attr("d", geoGenerator);
          };
        });

      // Ajuste la projection à la taille du pays sélectionné
      setTimeout(() => {
        geoGenerator.projection(
          projection.fitExtent(
            [
              [20, 20],
              [width - 20, height - 20],
            ],
            d
          )
        );

        selectedCountry = d.properties.COUNTRY;

        svg
          .selectAll("path.country")
          .attr("fill", (country) =>
            country.properties.COUNTRY === selectedCountry
              ? "#ffffff"
              : "#d3d3d3"
          );

        // TODO : Affiche les divisions administratives du pays sélectionné
        svg.select("circle").attr("r", projection.scale());
        svg.selectAll("path").attr("d", geoGenerator);
        svg.select("circle").attr("r", geoGenerator);
      }, 1000);
    });
});

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("reset-globe").addEventListener("click", () => {
    console.log(projection.scale(), geoGenerator);

    // Reset projection to orthographic
    // Ajuste la rotation pour centrer le pays sélectionné
    d3.transition()
      .duration(500)
      .tween("zoom", () => {
        const s = d3.interpolate(projection.scale(), 250);
        return (t) => {
          projection.scale(s(t));
          svg.selectAll("path").attr("d", geoGenerator);
          svg.selectAll(".country").attr("fill", "#ffffff");
          svg.selectAll("circle").attr("r", 250);
        };
      });
  });
});

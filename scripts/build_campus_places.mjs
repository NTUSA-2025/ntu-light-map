import fs from "node:fs";

// Input: an Overpass dump of named OSM features around campus, kept out of git:
//   [out:json];nwr["name"](25.0109,121.5322,25.0229,121.5469);out center tags;
const INPUT_PATH = "reference/osm/campus_named.json";
const AREA_PATH = "data/ntu_area.geojson";
const OUTPUT_PATH = "data/campus_places.geojson";

// Names that are too generic to place anything (the whole map is the campus).
const HIDDEN_NAMES = new Set(["國立臺灣大學", "國立台灣大學", "臺大", "台大", "臺灣大學", "台灣大學"]);

// Common names students use, on top of OSM short and alternative names.
const ALIASES = {
  "總圖書館": ["總圖", "圖書館"],
  "第一學生活動中心": ["活大", "一活"],
  "第二學生活動中心": ["二活"],
  "小福樓": ["小福"],
  "新生教學館": ["新生"],
  "普通教學館": ["普通"],
  "博雅教學館": ["博雅"],
  "共同教學館": ["共同", "共教"],
  "綜合教學館": ["綜合"],
  "綜合體育館": ["新體", "新體育館", "小巨蛋"],
  "臺大體育館": ["舊體", "舊體育館"],
  "行政大樓": ["行政"],
  "社會科學院大樓": ["社科院", "社科"],
  "台大正門": ["正門", "校門"],
};

// Places missing from OSM as point/area features; coordinates from Nominatim lookups.
const EXTRA_PLACES = [
  { name: "小福樓", category: "landmark", lat: 25.01846, lng: 121.5376 },
];

// MapLibre zoom at which each kind of place starts to show (Leaflet zoom is one higher).
const MINZOOM = { landmark: 15, building: 16, department: 16.5, sport: 16.5, food: 16.5, bus: 16.5 };
const CATEGORY_ORDER = ["landmark", "building", "department", "sport", "food", "bus"];

function category(tags) {
  const { amenity, building, leisure, tourism, historic, shop, office, natural, highway } = tags;
  if (highway === "bus_stop" || tags.public_transport === "platform") return "bus";
  if (["library", "university", "college", "arts_centre", "theatre"].includes(amenity)) return "landmark";
  if (["museum", "attraction"].includes(tourism) || ["monument", "memorial"].includes(historic)) return "landmark";
  if (natural === "water" || leisure === "park" || leisure === "garden") return "landmark";
  if (highway === "pedestrian" && tags.area === "yes") return "landmark";
  if (["stadium", "sports_centre", "track", "swimming_pool", "pitch"].includes(leisure)) return "sport";
  if (["restaurant", "cafe", "fast_food", "food_court"].includes(amenity) || shop === "convenience") return "food";
  if (["clinic", "hospital", "post_office", "place_of_worship", "kindergarten"].includes(amenity)) return "building";
  if (office === "university") return "department";
  if (["university", "dormitory", "school", "college", "library", "public", "civic", "office", "yes", "sports_hall",
    "stadium"].includes(building)) return "building";
  return null;
}

function cleanName(tags) {
  const raw = tags["name:zh-Hant"] || tags["name:zh"] || tags.name;
  // Drop direction or stop notes such as "傅鐘 (往城中校區)".
  return String(raw).replace(/\s*[（(][^）)]*[）)]\s*/g, "").trim();
}

// OSM short and alternative names such as 活大, 二活 and 舊體.
function osmAliases(tags) {
  return ["short_name:zh", "short_name", "alt_name:zh", "alt_name"]
    .flatMap((k) => (tags[k] ? tags[k].split(";") : []))
    .map((alias) => alias.trim())
    .filter(Boolean);
}

function key(point) {
  return point.map((value) => value.toFixed(7)).join(",");
}

function buildBoundaryRing(areaGeojson) {
  const edges = areaGeojson.features.map((feature, index) => {
    const coords = feature.geometry.coordinates;
    return { index, start: key(coords[0]), end: key(coords[coords.length - 1]), coords };
  });
  const adjacency = new Map();
  for (const edge of edges) {
    for (const endpoint of [edge.start, edge.end]) {
      if (!adjacency.has(endpoint)) adjacency.set(endpoint, []);
      adjacency.get(endpoint).push(edge);
    }
  }
  const used = new Set();
  const ring = [];
  let edge = edges[0];
  let cursor = edge.start;
  while (edge && !used.has(edge.index)) {
    used.add(edge.index);
    const forward = edge.start === cursor;
    const segment = forward ? edge.coords : [...edge.coords].reverse();
    cursor = forward ? edge.end : edge.start;
    ring.push(...(ring.length ? segment.slice(1) : segment));
    edge = adjacency.get(cursor).find((candidate) => !used.has(candidate.index));
  }
  return ring;
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const ring = buildBoundaryRing(JSON.parse(fs.readFileSync(AREA_PATH, "utf8")));
const elements = JSON.parse(fs.readFileSync(INPUT_PATH, "utf8")).elements;
// Same-named features within this distance (e.g. a bus stop on each side of the road) are one place;
// farther ones are separate branches (e.g. two 萊爾富 shops) and keep their own coordinates.
const MERGE_METERS = 80;
const byName = new Map();

function meters([lng1, lat1], [lng2, lat2]) {
  const dx = (lng1 - lng2) * 111320 * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.hypot(dx, (lat1 - lat2) * 111320);
}

function centroid(points) {
  return [
    points.reduce((sum, [x]) => sum + x, 0) / points.length,
    points.reduce((sum, [, y]) => sum + y, 0) / points.length,
  ];
}

function add(name, kind, lng, lat, aliases = []) {
  if (!name || HIDDEN_NAMES.has(name) || !pointInRing([lng, lat], ring)) return;
  if (!byName.has(name)) byName.set(name, []);
  const clusters = byName.get(name);
  const cluster = clusters.find((candidate) => meters(centroid(candidate.points), [lng, lat]) <= MERGE_METERS);
  if (!cluster) {
    clusters.push({ name, category: kind, points: [[lng, lat]], aliases: new Set(aliases) });
    return;
  }
  cluster.points.push([lng, lat]);
  aliases.forEach((alias) => cluster.aliases.add(alias));
  if (CATEGORY_ORDER.indexOf(kind) < CATEGORY_ORDER.indexOf(cluster.category)) cluster.category = kind;
}

for (const element of elements) {
  const tags = element.tags || {};
  const kind = category(tags);
  if (!kind) continue;
  const lat = element.lat ?? element.center?.lat;
  const lng = element.lon ?? element.center?.lon;
  if (lat == null || lng == null) continue;
  add(cleanName(tags), kind, lng, lat, osmAliases(tags));
}
for (const place of EXTRA_PLACES) {
  if (!byName.has(place.name)) add(place.name, place.category, place.lng, place.lat);
}

const round = (value) => Number(value.toFixed(7));
const places = [...byName.values()].flatMap((clusters) => clusters.map((cluster) => ({
  ...cluster,
  point: centroid(cluster.points),
  duplicated: clusters.length > 1,
})));
// Unique landmarks and buildings used to tell branches with the same name apart in search results.
const referencePlaces = places.filter((place) => !place.duplicated && ["landmark", "building"].includes(place.category));

function nearestReference(point) {
  let best = null;
  for (const place of referencePlaces) {
    const distance = meters(place.point, point);
    if (!best || distance < best.distance) best = { name: place.name, distance };
  }
  return best?.name;
}

const features = places
  .map((place) => {
    const aliases = [...new Set([...place.aliases, ...(ALIASES[place.name] || [])])]
      .filter((alias) => alias !== place.name);
    const properties = { name: place.name, category: place.category, minzoom: MINZOOM[place.category], aliases };
    if (place.duplicated) properties.near = nearestReference(place.point);
    return {
      type: "Feature",
      properties,
      geometry: { type: "Point", coordinates: place.point.map(round) },
    };
  })
  .sort((a, b) => CATEGORY_ORDER.indexOf(a.properties.category) - CATEGORY_ORDER.indexOf(b.properties.category)
    || a.properties.name.localeCompare(b.properties.name, "zh-Hant"));

fs.writeFileSync(OUTPUT_PATH, [
  "{",
  '"type": "FeatureCollection",',
  '"name": "campus_places",',
  '"features": [',
  features.map((feature) => JSON.stringify(feature)).join(",\n"),
  "]",
  "}",
  "",
].join("\n"));
const counts = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, features.filter((f) => f.properties.category === c).length]));
console.log(`Wrote ${features.length} campus places to ${OUTPUT_PATH}`, counts);

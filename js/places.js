import { assetUrl } from './config.js';

let placesPromise = null;

export function loadPlaces() {
  placesPromise ??= fetch(assetUrl('/data/campus_places.geojson'))
    .then(response => {
      if (!response.ok) throw new Error(`campus_places_http_${response.status}`);
      return response.json();
    });
  return placesPromise;
}

let places = [];
loadPlaces()
  .then(geojson => {
    places = geojson.features.map(feature => ({
      name: feature.properties.name,
      category: feature.properties.category,
      aliases: feature.properties.aliases || [],
      // Only set for same-named branches, e.g. two 萊爾富 shops.
      near: feature.properties.near,
      lng: feature.geometry.coordinates[0],
      lat: feature.geometry.coordinates[1],
    }));
  })
  .catch(error => console.error('campus_places_load_failed', error));

// 臺 and 台 are used interchangeably; spacing and case should not matter either.
function normalize(text) {
  return String(text).toLowerCase().replace(/臺/g, '台').replace(/\s+/g, '');
}

const CATEGORY_RANK = { landmark: 0, building: 1, department: 2, sport: 3, food: 4, bus: 5 };

export function searchPlaces(query, limit = 6) {
  const q = normalize(query);
  if (!q) return [];
  const scored = [];
  for (const place of places) {
    const names = [place.name, ...place.aliases].map(normalize);
    let score = Infinity;
    for (const name of names) {
      if (name === q) score = Math.min(score, 0);
      else if (name.startsWith(q)) score = Math.min(score, 1);
      else if (name.includes(q)) score = Math.min(score, 2);
    }
    if (score !== Infinity) scored.push({ place, score });
  }
  return scored
    .sort((a, b) => a.score - b.score
      || CATEGORY_RANK[a.place.category] - CATEGORY_RANK[b.place.category]
      || a.place.name.length - b.place.name.length)
    .slice(0, limit)
    .map(entry => entry.place);
}

// Closest campus place within `maxMeters`, for "確認位置 · 總圖書館附近".
export function nearestPlace(latlng, maxMeters = 60) {
  const metersPerDegLat = 111320;
  const metersPerDegLng = 111320 * Math.cos(latlng.lat * Math.PI / 180);
  let best = null;
  for (const place of places) {
    const distance = Math.hypot(
      (place.lat - latlng.lat) * metersPerDegLat,
      (place.lng - latlng.lng) * metersPerDegLng,
    );
    if (distance <= maxMeters && (!best || distance < best.distance)) best = { place, distance };
  }
  return best?.place ?? null;
}

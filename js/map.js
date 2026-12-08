import { assetUrl } from './config.js';
import { dom } from './dom.js';
import { state } from './state.js';
import { escapeHtml } from './utils.js';

const L = window.L;

const CAMPUS_CENTER = [25.0168654, 121.53955895];

export const map = L.map('map', {
  zoomControl: false,
  minZoom: 14
}).setView(CAMPUS_CENTER, 15);

function waitForMapLayout() {
  return new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function fitCampusBounds(bounds) {
  map.invalidateSize();
  map.fitBounds(bounds, { padding: [20, 20], maxZoom: 16 });
}

map.createPane('brightnessPane'); map.getPane('brightnessPane').style.zIndex = 350;
map.createPane('trackPane');      map.getPane('trackPane').style.zIndex = 380;
map.createPane('safetyPane');     map.getPane('safetyPane').style.zIndex = 300;
map.createPane('protectPane');    map.getPane('protectPane').style.zIndex = 250;
map.createPane('incidentPane'); map.getPane('incidentPane').style.zIndex = 400;
map.createPane('reportPane');   map.getPane('reportPane').style.zIndex = 450;
map.createPane('labelPane');    map.getPane('labelPane').style.zIndex = 420;
map.getPane('labelPane').style.pointerEvents = 'none';

const VECTOR_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const VECTOR_ATTRIBUTION = '&copy; <a href="https://openfreemap.org/">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/">OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
// Leaflet zoom is one level above MapLibre zoom here; these minzooms keep the campus overview to main roads and landmarks.
const LABEL_LAYER_MINZOOM = {
  'highway-name-major': 13,
  'highway-name-minor': 16.5,
  'highway-name-path': 17,
  'poi_r1': 15,
  'poi_r7': 16.5,
  'poi_r20': 17.5,
  'water_name_point_label': 14,
};
const CHINESE_NAME = ['coalesce', ['get', 'name:nonlatin'], ['get', 'name']];
// The whole map is the campus, so its own name only clutters the middle of the view.
const HIDDEN_LABELS = ['國立臺灣大學', '國立台灣大學'];
const PLACE_LABEL_LAYERS = ['poi_r1', 'poi_r7', 'poi_r20', 'water_name_point_label'];
const LABEL_BOX_IMAGE = 'label-box';
// Campus bounding box with a small margin; place names outside it only add noise around the map.
const CAMPUS_AREA = {
  type: 'Polygon',
  coordinates: [[
    [121.5322, 25.0109], [121.5469, 25.0109], [121.5469, 25.0229], [121.5322, 25.0229], [121.5322, 25.0109],
  ]],
};

// Street and place names in Chinese only, muted to sit quietly over the brightness hexes.
function labelStyle(style) {
  const layers = style.layers
    .filter(layer => layer.id in LABEL_LAYER_MINZOOM)
    .map(layer => {
      const { 'icon-image': _icon, 'text-anchor': _anchor, 'text-offset': _offset, ...layout } = layer.layout || {};
      const isRoad = layer.id.startsWith('highway');
      // Unnamed POIs would otherwise draw an empty label box.
      const filter = [
        'all',
        layer.filter,
        ['to-boolean', CHINESE_NAME],
        ['!', ['in', CHINESE_NAME, ['literal', HIDDEN_LABELS]]],
      ];
      return {
        ...layer,
        minzoom: LABEL_LAYER_MINZOOM[layer.id],
        filter: isRoad ? filter : [...filter, ['within', CAMPUS_AREA]],
        layout: {
          ...layout,
          'text-field': CHINESE_NAME,
          'text-font': ['Noto Sans Regular'],
          'text-size': isRoad ? 11 : 12,
          'text-letter-spacing': 0.04,
          'text-max-width': 7,
          ...(isRoad ? {} : {
            'text-anchor': 'center',
            'icon-image': LABEL_BOX_IMAGE,
            'icon-text-fit': 'both',
            'icon-text-fit-padding': [3, 6, 3, 6],
          }),
        },
        paint: {
          'text-color': isRoad ? 'rgba(200, 206, 203, 0.62)' : 'rgba(225, 229, 226, 0.82)',
          'text-halo-color': 'rgba(7, 10, 13, 0.92)',
          'text-halo-width': isRoad ? 1.4 : 0.8,
          'text-halo-blur': 0.4,
        },
      };
    });
  return { ...style, layers };
}

// Stretchable rounded box drawn at 2x; `content` marks where the label text sits inside it.
function addLabelBoxImage(mlMap) {
  if (mlMap.hasImage(LABEL_BOX_IMAGE)) return;
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.roundRect(1, 1, size - 2, size - 2, 8);
  ctx.fillStyle = 'rgba(7, 10, 13, 0.62)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(231, 232, 229, 0.26)';
  ctx.stroke();
  mlMap.addImage(LABEL_BOX_IMAGE, ctx.getImageData(0, 0, size, size), {
    pixelRatio: 2,
    stretchX: [[12, 36]],
    stretchY: [[12, 36]],
    content: [12, 12, 36, 36],
  });
}

let labelMap = null;

// Name of the closest rendered campus place label to a location, for "確認位置 · 總圖書館附近".
// The GL canvas is padded beyond the Leaflet container, so project the location in GL space.
export function nearestPlaceName(latlng, radius = 90) {
  if (!labelMap?.isStyleLoaded()) return null;
  const point = labelMap.project([latlng.lng, latlng.lat]);
  const layers = PLACE_LABEL_LAYERS.filter(id => labelMap.getLayer(id));
  const features = labelMap.queryRenderedFeatures(
    [[point.x - radius, point.y - radius], [point.x + radius, point.y + radius]],
    { layers },
  );
  let best = null;
  for (const feature of features) {
    const name = feature.properties?.['name:nonlatin'] || feature.properties?.name;
    if (!name || feature.geometry.type !== 'Point') continue;
    const p = labelMap.project(feature.geometry.coordinates);
    const distance = Math.hypot(p.x - point.x, p.y - point.y);
    if (!best || distance < best.distance) best = { name, distance };
  }
  return best?.name ?? null;
}

async function loadVectorBasemap() {
  const style = await loadJSON(VECTOR_STYLE_URL);
  L.maplibreGL({
    style: { ...style, layers: style.layers.filter(layer => layer.type !== 'symbol' && layer.id !== 'natural_earth') },
    attribution: VECTOR_ATTRIBUTION
  }).addTo(map);
  // Labels live in their own pane above the hexes; the tile pane's invert filter would also distort their colours.
  const labels = L.maplibreGL({ style: labelStyle(style), pane: 'labelPane', interactive: false }).addTo(map);
  labelMap = labels.getMaplibreMap();
  labelMap.on('styleimagemissing', event => {
    if (event.id === LABEL_BOX_IMAGE) addLabelBoxImage(labelMap);
  });
}

loadVectorBasemap().catch(error => {
  console.error('vector_basemap_load_failed', error);
});

export const layerMap = {};
export const incidentHexRenderer = L.svg({ pane: 'incidentPane' });
export const reportHexRenderer = L.svg({ pane: 'reportPane' });
const trackRenderer = L.canvas({ pane: 'trackPane' });
export const incidentHexLayer = L.layerGroup().addTo(map);
layerMap.incident = incidentHexLayer;

export function makeToggle(id, layerKey, loadLayer) {
  const btn = document.getElementById(id);
  let loading = false;
  btn.addEventListener('click', async () => {
    if (loading) return;
    btn.classList.toggle('off');
    btn.setAttribute('aria-pressed', String(!btn.classList.contains('off')));
    let layer = layerMap[layerKey];
    if (!layer && loadLayer) {
      loading = true;
      btn.disabled = true;
      try {
        layer = await loadLayer();
        layerMap[layerKey] = layer;
      } catch (error) {
        console.error('layer_load_failed', layerKey, error);
        btn.classList.add('off');
        btn.setAttribute('aria-pressed', 'false');
        return;
      } finally {
        loading = false;
        btn.disabled = false;
      }
    }
    if (!layer) return;
    if (btn.classList.contains('off')) map.removeLayer(layer);
    else layer.addTo(map);
  });
}

async function loadJSON(url) {
  const response = await fetch(url);
  return response.json();
}
function readBrightnessRecord(feature) {
  const props = feature?.properties ?? {};
  const brightness = props.brightness && typeof props.brightness === 'object'
    ? props.brightness
    : null;
  const rawValue = brightness?.value
    ?? (typeof props.brightness === 'number' ? props.brightness : undefined)
    ?? props.brightness_filled
    ?? props.brightness_mean;
  const numericValue = Number(rawValue);
  const value = Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : null;
  const source = String(
    brightness?.source
      ?? props.brightness_source
      ?? props._filled_from
      ?? (value == null ? 'unavailable' : 'unknown'),
  ).toLowerCase();
  const status = value == null || source === 'unavailable' || source === 'missing'
    ? 'unavailable'
    : source === 'observed' || source === 'measured'
      ? 'observed'
      : 'estimated';

  return {
    id: props.id ?? '-',
    unit: brightness?.unit ?? props.brightness_unit ?? 'lux',
    value,
    status,
  };
}

function brightnessStatusLabel(status) {
  return status === 'observed'
    ? '實測'
    : status === 'estimated'
      ? '推估'
      : '尚未量測';
}

function formatBrightness(record) {
  if (record.value == null) return brightnessStatusLabel(record.status);
  return `${record.value.toFixed(2)} ${record.unit} · ${brightnessStatusLabel(record.status)}`;
}

const ramp = ['#0b1020', '#1f2a5a', '#2f6f9f', '#6fd0c2', '#f3f6ff'];
// Breakpoints follow the EN 13201-2 P-class average illuminance for footpaths (P6 2, P4 5, P2 10, P1 15 lux).
const getColor = value => value == null
  ? '#596575'
  : value < 2 ? ramp[0]
    : value < 5 ? ramp[1]
      : value < 10 ? ramp[2]
        : value < 15 ? ramp[3]
          : ramp[4];

export async function loadTrackLayer() {
  const response = await fetch(assetUrl('/data/lux_survey_track.geojson'));
  if (!response.ok) throw new Error(`Track layer request failed: ${response.status}`);
  const geoTrack = await response.json();
  return L.geoJSON(geoTrack, {
    pane: 'trackPane',
    pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
      pane: 'trackPane',
      renderer: trackRenderer,
      radius: 2.5,
      stroke: false,
      fillOpacity: 0.9,
      fillColor: getColor(feature.properties.lux)
    }),
    onEachFeature: (feature, layer) => {
      const { t, lux } = feature.properties;
      layer.on('mouseover', () => {
        dom.hexTooltip.textContent = `${t.slice(11, 19)} · ${lux.toFixed(2)} lux`;
        dom.hexTooltip.classList.add('show');
      });
      layer.on('mouseout', () => dom.hexTooltip.classList.remove('show'));
    }
  });
}

export async function loadCampusBoundary() {
  try {
    const response = await fetch(assetUrl('/data/ntu_area.geojson'));
    if (!response.ok) throw new Error(`boundary_http_${response.status}`);
    const geo = await response.json();
    const ntuLine = L.geoJSON(geo, {
      style: { color: '#eef2f7', weight: 1.05, opacity: 0.9 }
    }).addTo(map);
    await waitForMapLayout();
    fitCampusBounds(ntuLine.getBounds());
  } catch (error) {
    console.error('campus_boundary_load_failed', error);
    await waitForMapLayout();
    map.invalidateSize();
    map.setView(CAMPUS_CENTER, 15);
  }
}

export async function loadMapLayers(onSelectReportHex, hexTooltip) {
  const geoBrightness = await loadJSON(assetUrl('/data/lux_survey_hexes.geojson'));

  const brightLayer = L.geoJSON(geoBrightness, {
    pane: 'brightnessPane',
    style: feature => {
      const record = readBrightnessRecord(feature);
      return {
        color: 'rgba(6,10,18,.55)',
        weight: 0.25,
        fillColor: getColor(record.value),
        fillOpacity: 0.9
      };
    },
    onEachFeature: (feature, layer) => {
      const record = readBrightnessRecord(feature);
      const id = String(record.id);
      const value = formatBrightness(record);
      layer.on('mouseover', () => {
        hexTooltip.textContent = `Hex ${id}  ·  ${value}`;
        hexTooltip.classList.add('show');
      });
      layer.on('mouseout', () => hexTooltip.classList.remove('show'));
      layer.bindPopup(`<div style="font:12px/1.5 system-ui;min-width:120px;"><b style="font-size:13px">Hex ${escapeHtml(id)}</b><br><span style="background:#f1f5fb;padding:3px 6px;border-radius:5px;display:inline-block;margin-top:4px;">${escapeHtml(value)}</span></div>`);
    }
  }).addTo(map);
  layerMap.brightness = brightLayer;

  const geoSafety = await loadJSON(assetUrl('/data/hex_hit_with_safe.geojson'));
  const safetyLayer = L.geoJSON(geoSafety, {
    pane: 'safetyPane',
    interactive: false,
    style: {
      color: '#7bcfa1',
      weight: 1.05,
      opacity: 0.9,
      fillOpacity: 0,
      fill: false
    }
  }).addTo(map);
  layerMap.safety = safetyLayer;

  const geoProtect = await loadJSON(assetUrl('/data/protect_square_4326.geojson'));
  const protectLayer = L.geoJSON(geoProtect, {
    pane: 'protectPane',
    style: { color: '#b79af5', fillColor: '#b79af5', fillOpacity: 0.18, weight: 0 }
  }).addTo(map);
  layerMap.protect = protectLayer;

  const geoReport = await loadJSON(assetUrl('/data/report_hex_cells_4326.geojson'));
  state.reportHexFeatureById.clear();
  geoReport.features.forEach(feature => {
    const id = Number(feature.properties?.id);
    if (Number.isInteger(id)) state.reportHexFeatureById.set(id, feature);
  });

  state.reportHexLayer = L.geoJSON(geoReport, {
    pane: 'reportPane',
    renderer: reportHexRenderer,
    style: {
      color: '#f1f6f4',
      weight: 0.8,
      opacity: 0.42,
      fillColor: '#9ce7d8',
      fillOpacity: 0.035
    },
    onEachFeature: (feature, layer) => {
      layer.on('click', event => onSelectReportHex(feature, layer, event));
      layer.on('mouseover', () => layer.setStyle({
        color: '#f0997b',
        opacity: 0.95,
        fillOpacity: 0.13,
        weight: 1.35
      }));
      layer.on('mouseout', () => layer.setStyle({
        color: '#f1f6f4',
        opacity: 0.42,
        fillOpacity: 0.035,
        weight: 0.8
      }));
    }
  });

  if (
    dom.incDialog.classList.contains('show') &&
    !dom.reportSec.classList.contains('hidden') &&
    !map.hasLayer(state.reportHexLayer)
  ) {
    state.reportHexLayer.addTo(map);
  }
}

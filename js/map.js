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

const VECTOR_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const VECTOR_ATTRIBUTION = '&copy; <a href="https://openfreemap.org/">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/">OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

// Shared by the main map and the report thumbnail so the style is fetched once.
const basemapStylePromise = loadJSON(VECTOR_STYLE_URL).then(style => {
  style.layers = style.layers.filter(layer => layer.type !== 'symbol' && layer.id !== 'natural_earth');
  return style;
});

async function loadVectorBasemap() {
  const style = await basemapStylePromise;
  L.maplibreGL({
    style,
    attribution: VECTOR_ATTRIBUTION
  }).addTo(map);
}

loadVectorBasemap().catch(error => {
  console.error('vector_basemap_load_failed', error);
});

const THUMBNAIL_ZOOM = 17;
let thumbnailMap = null;
let thumbnailHexLayer = null;

function centerReportThumbnail() {
  if (!thumbnailMap || !thumbnailHexLayer) return;
  const container = thumbnailMap.getContainer();
  // The thumbnail is hidden while picking and on desktop; skip until it has a size.
  if (!container.offsetWidth || !container.offsetHeight) return;
  thumbnailMap.invalidateSize({ pan: false });
  thumbnailMap.setView(thumbnailHexLayer.getBounds().getCenter(), THUMBNAIL_ZOOM, { animate: false });
}

function createReportThumbnail(container) {
  thumbnailMap = L.map(container, {
    attributionControl: false,
    zoomControl: false,
    dragging: false,
    touchZoom: false,
    scrollWheelZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false,
    zoomAnimation: false,
    fadeAnimation: false
  }).setView(CAMPUS_CENTER, THUMBNAIL_ZOOM);

  basemapStylePromise
    .then(style => L.maplibreGL({ style: structuredClone(style), interactive: false }).addTo(thumbnailMap))
    .catch(error => console.error('thumbnail_basemap_load_failed', error));

  new ResizeObserver(centerReportThumbnail).observe(container);
}

export function showReportThumbnail(container, feature) {
  if (!thumbnailMap) createReportThumbnail(container);
  if (thumbnailHexLayer) thumbnailHexLayer.remove();
  thumbnailHexLayer = L.geoJSON(feature, {
    interactive: false,
    style: {
      color: '#F0997B',
      weight: 2.5,
      opacity: 1,
      fillColor: '#D85A30',
      fillOpacity: 0.35
    }
  }).addTo(thumbnailMap);
  centerReportThumbnail();
}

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

  return {
    id: props.id ?? '-',
    unit: brightness?.unit ?? props.brightness_unit ?? 'lux',
    value,
  };
}

function formatBrightness(record) {
  if (record.value == null) return '尚未量測';
  return `${record.value.toFixed(2)} ${record.unit}`;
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
      layer.on('click', () => onSelectReportHex(feature, layer));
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

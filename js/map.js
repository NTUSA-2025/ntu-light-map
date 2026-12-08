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
// The hex under the pick crosshair; separate so the report grid can fade as one pane while dragging.
map.createPane('pickPreviewPane'); map.getPane('pickPreviewPane').style.zIndex = 455;
map.createPane('labelPane');    map.getPane('labelPane').style.zIndex = 420;
map.getPane('labelPane').style.pointerEvents = 'none';

// Phones stuttered with two GL maps re-rendering every 32ms during a drag. Between updates each canvas
// moves with the map pane, so the basemap refreshes less often and labels wait for the drag to end
// (pinch zoom still redraws every frame). A fast swipe can outrun the padded margin before either
// refresh, so both redraw at once when the drag has used most of it. The pixel ratio cap halves the
// fill work on 3x screens.
const GL_PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 2);
const GL_EARLY_REFRESH = 0.6;
const CampusGL = L.MaplibreGL.extend({
  getEvents() {
    return { ...L.MaplibreGL.prototype.getEvents.call(this), move: this._onMove, moveend: this._update };
  },

  _onMove() {
    if (this._zooming || !this._offset) return;
    // `_offset` is the layer point of the map's top-left corner at the last redraw.
    const moved = this._map.containerPointToLayerPoint([0, 0]).subtract(this._offset);
    const margin = this._map.getSize().multiplyBy(this.options.padding * GL_EARLY_REFRESH);
    if (Math.abs(moved.x) > margin.x || Math.abs(moved.y) > margin.y) this._update();
    else if (!this.options.redrawOnMoveEnd) this._throttledUpdate();
  },
});

const VECTOR_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const VECTOR_ATTRIBUTION = '&copy; <a href="https://openfreemap.org/">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/">OpenMapTiles</a> · <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
// Leaflet zoom is one level above MapLibre zoom here; these minzooms keep the campus overview to main roads.
const ROAD_LABEL_MINZOOM = {
  'highway-name-major': 13,
  'highway-name-minor': 16.5,
  'highway-name-path': 17,
};
const CHINESE_NAME = ['coalesce', ['get', 'name:nonlatin'], ['get', 'name']];
const LABEL_FONT = ['Noto Sans Regular'];
const LABEL_HALO = {
  'text-halo-color': 'rgba(7, 10, 13, 0.92)',
  'text-halo-width': 1.4,
  'text-halo-blur': 0.4,
};
// Lower keys win label collisions, so landmarks survive at crowded zooms.
const PLACE_SORT_KEY = ['match', ['get', 'category'],
  'landmark', 0, 'building', 1, 'department', 2, 'sport', 3, 'food', 4, 5];

// Road names come from the basemap; place names come from the curated campus list in data/campus_places.geojson.
function labelStyle(style) {
  const roadLayers = style.layers
    .filter(layer => layer.id in ROAD_LABEL_MINZOOM)
    .map(layer => ({
      ...layer,
      minzoom: ROAD_LABEL_MINZOOM[layer.id],
      filter: ['all', layer.filter, ['to-boolean', CHINESE_NAME]],
      layout: {
        ...layer.layout,
        'text-field': CHINESE_NAME,
        'text-font': LABEL_FONT,
        'text-size': 11,
        'text-letter-spacing': 0.04,
      },
      paint: { 'text-color': 'rgba(200, 206, 203, 0.62)', ...LABEL_HALO },
    }));
  const placeLayer = {
    id: 'campus-places',
    type: 'symbol',
    source: 'campus-places',
    minzoom: 15,
    filter: ['>=', ['zoom'], ['get', 'minzoom']],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': LABEL_FONT,
      'text-size': ['match', ['get', 'category'], 'landmark', 12.5, 11.5],
      'text-letter-spacing': 0.04,
      'text-max-width': 7,
      'text-anchor': 'center',
      'symbol-sort-key': PLACE_SORT_KEY,
    },
    paint: { 'text-color': 'rgba(225, 229, 226, 0.78)', ...LABEL_HALO },
  };
  return {
    ...style,
    sources: {
      ...style.sources,
      'campus-places': {
        type: 'geojson',
        data: new URL(assetUrl('/data/campus_places.geojson'), location.href).href,
      },
    },
    layers: [...roadLayers, placeLayer],
  };
}

// Flat building footprints instead of 3D extrusions: the map is viewed straight down and extrusions are
// the heaviest layer to draw on phones.
function basemapStyle(style) {
  const layers = style.layers
    .filter(layer => layer.type !== 'symbol' && layer.type !== 'fill-extrusion' && layer.id !== 'natural_earth')
    .map(layer => (layer.id === 'building' ? { ...layer, maxzoom: 24 } : layer));
  return { ...style, layers };
}

// Shared by the main map and its labels so the style is fetched once.
const vectorStylePromise = loadJSON(VECTOR_STYLE_URL);

async function loadVectorBasemap() {
  const style = await vectorStylePromise;
  new CampusGL({
    style: basemapStyle(style),
    attribution: VECTOR_ATTRIBUTION,
    updateInterval: 150,
    padding: 0.25,
    pixelRatio: GL_PIXEL_RATIO,
  }).addTo(map);
  // Labels live in their own pane above the hexes; the tile pane's invert filter would also distort their colours.
  new CampusGL({
    style: labelStyle(style),
    pane: 'labelPane',
    interactive: false,
    padding: 0.25,
    pixelRatio: GL_PIXEL_RATIO,
    redrawOnMoveEnd: true,
  }).addTo(map);
}

loadVectorBasemap().catch(error => {
  console.error('vector_basemap_load_failed', error);
});

export const layerMap = {};
export const incidentHexRenderer = L.svg({ pane: 'incidentPane' });
export const reportHexRenderer = L.svg({ pane: 'reportPane' });
export const pickPreviewRenderer = L.svg({ pane: 'pickPreviewPane' });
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
// The lowest band is almost black. Zoomed in it keeps its dark fill and gets a light outline; zoomed out a
// hex is under ~13px, where that outline reads as noise, so overview cells get a lifted slate fill instead.
const LOW_LUX_OUTLINE = '#b4bfdc';
const LOW_LUX_OVERVIEW_FILL = '#343a4b';
const LOW_LUX_DETAIL_ZOOM = 16.5;
const isLowLux = value => value != null && value < 2;
const isLowLuxDetail = () => map.getZoom() >= LOW_LUX_DETAIL_ZOOM;

// Hexes and legend switch through CSS on this class; the canvas track dots are restyled in loadTrackLayer.
function syncLowLuxMode() {
  document.documentElement.classList.toggle('lux-overview', !isLowLuxDetail());
}
map.on('zoomend', syncLowLuxMode);
syncLowLuxMode();

const lowLuxDotStyle = detail => (detail
  ? { stroke: true, fillColor: ramp[0] }
  : { stroke: false, fillColor: LOW_LUX_OVERVIEW_FILL });

export async function loadTrackLayer() {
  const response = await fetch(assetUrl('/data/lux_survey_track.geojson'));
  if (!response.ok) throw new Error(`Track layer request failed: ${response.status}`);
  const geoTrack = await response.json();
  const lowDots = [];
  let detail = isLowLuxDetail();
  map.on('zoomend', () => {
    if (isLowLuxDetail() === detail) return;
    detail = !detail;
    const style = lowLuxDotStyle(detail);
    lowDots.forEach(dot => dot.setStyle(style));
  });
  return L.geoJSON(geoTrack, {
    pane: 'trackPane',
    pointToLayer: (feature, latlng) => {
      const low = isLowLux(feature.properties.lux);
      const dot = L.circleMarker(latlng, {
        pane: 'trackPane',
        renderer: trackRenderer,
        radius: 2.5,
        stroke: false,
        color: LOW_LUX_OUTLINE,
        weight: 0.8,
        fillOpacity: 0.9,
        fillColor: getColor(feature.properties.lux),
        ...(low ? lowLuxDotStyle(detail) : {}),
      });
      if (low) lowDots.push(dot);
      return dot;
    },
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
      const low = isLowLux(record.value);
      return {
        color: low ? LOW_LUX_OUTLINE : 'rgba(6,10,18,.55)',
        weight: low ? 1 : 0.25,
        opacity: low ? 0.85 : 1,
        fillColor: getColor(record.value),
        fillOpacity: 0.9,
        ...(low ? { className: 'low-lux-cell' } : {})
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

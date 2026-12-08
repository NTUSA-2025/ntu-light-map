import { dom } from './js/dom.js';
import { state } from './js/state.js';
import { map, reportHexRenderer, pickPreviewRenderer, makeToggle, loadCampusBoundary, loadMapLayers, loadTrackLayer } from './js/map.js';
import { searchPlaces, nearestPlace } from './js/places.js';
import { renderIncidents } from './js/render.js';
import { findReportHexForCoords } from './js/utils.js';



const L = window.L;
const {
  panel,
  btnPanel,
  btnLogout,
  btnPanelClose,
  incFab,
  incDialog,
  dlgClose,
  authSec,
  reportSec,
  authStatus,
  reportStatus,
  authEmail,
  authCode,
  authCodeField,
  authVerifyActions,
  btnRequestCode,
  btnVerifyCode,
  authStepEmail,
  authStepCode,
  incType,
  incTypeOptions,
  incDesc,
  incDescCount,
  reporterEmail,
  followupConsent,
  reportLocationValue,
  reportStepLocation,
  reportStepDetails,
  btnReselect,
  btnSubmit,
  btnCancel,
  hexTooltip,
  reportHint,
  btnPickCancel,
  btnPickGps,
  btnGps,
  mapInfoToggle,
  mapInfo,
  mapInfoClose,
} = dom;

function syncVisualViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;

  document.documentElement.style.setProperty(
    '--visual-viewport-height',
    `${Math.round(viewport.height)}px`,
  );
  document.documentElement.style.setProperty(
    '--visual-viewport-offset-top',
    `${Math.round(viewport.offsetTop)}px`,
  );
}

const keyboardFields = [authEmail, authCode, incDesc];

let incidentFlowPending = false;
let focusedReportHexLayer = null;


if (window.visualViewport) {
  syncVisualViewport();
  window.visualViewport.addEventListener('resize', syncVisualViewport);
  window.visualViewport.addEventListener('scroll', syncVisualViewport);
}

keyboardFields.forEach(field => {
  field.addEventListener('focus', () => {
    document.documentElement.classList.add('keyboard-open');
    syncVisualViewport();
  });
  field.addEventListener('blur', () => {
    window.setTimeout(() => {
      if (!keyboardFields.includes(document.activeElement)) {
        document.documentElement.classList.remove('keyboard-open');
      }
    }, 150);
  });
});

makeToggle('tog-brightness', 'brightness');
makeToggle('tog-track', 'track', loadTrackLayer);
makeToggle('tog-safety', 'safety');
makeToggle('tog-incident', 'incident');
makeToggle('tog-protect', 'protect');

function syncPanelButtonState(open) {
  btnPanel.classList.toggle('active', open);
  btnPanel.setAttribute('aria-pressed', String(open));
}

btnPanel.addEventListener('click', () => {
  setMapInfoOpen(false);
  const closed = panel.classList.toggle('closed');
  syncPanelButtonState(!closed);
  window.setTimeout(() => map.invalidateSize(), 280);
});

btnPanelClose.addEventListener('click', () => {
  setMapInfoOpen(false);

  panel.classList.add('closed');
  syncPanelButtonState(false);
  window.setTimeout(() => map.invalidateSize(), 280);
});



function setStatus(el, message, state = '') {
  el.textContent = message;
  el.className = `dlg-status ${state}`.trim();
}
function setMapInfoOpen(open) {
  if (open && !panel.classList.contains('closed')) {
    panel.classList.add('closed');
    syncPanelButtonState(false);
    window.setTimeout(() => map.invalidateSize(), 280);
  }

  mapInfo.hidden = !open;
  mapInfoToggle.setAttribute('aria-expanded', String(open));
  mapInfoToggle.setAttribute('aria-label', open ? '關閉地圖說明' : '開啟地圖說明');
  mapInfoToggle.classList.toggle('active', open);
}

mapInfoToggle.addEventListener('click', () => {
  setMapInfoOpen(mapInfo.hidden);
});
mapInfoClose.addEventListener('click', () => setMapInfoOpen(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !mapInfo.hidden) setMapInfoOpen(false);
});


const panelAdminLink = document.getElementById('panel-admin-link');

function setAuthSession(session) {
  state.authSession = session?.authenticated ? session : null;
  reporterEmail.value = state.authSession?.email || '';
  btnLogout.disabled = !state.authSession;
  // Only NTUSA accounts can be admins; the admin API still enforces group membership.
  const email = String(state.authSession?.email || '').toLowerCase();
  panelAdminLink.hidden = Boolean(email) && !email.endsWith('@ntusa.ntu.edu.tw');
  updateSubmitState();
}



function setAuthStep(step) {
  const emailComplete = step === 'code' || step === 'complete';
  const codeVisible = step !== 'email';
  authStepEmail.classList.toggle('is-active', step === 'email');
  authStepEmail.classList.toggle('is-complete', emailComplete);
  authStepCode.classList.toggle('is-active', step === 'code');
  authStepCode.classList.toggle('is-complete', step === 'complete');
  authCodeField.hidden = !codeVisible;
  authVerifyActions.hidden = !codeVisible;
}

function setReportStep(step) {
  const details = step === 'details';
  reportStepLocation.classList.toggle('is-active', !details);
  reportStepLocation.classList.toggle('is-complete', details);
  reportStepDetails.classList.toggle('is-active', details);
}

function updateDescriptionCount() {
  incDescCount.textContent = `${incDesc.value.length} / ${incDesc.maxLength}`;
}

function clearSelectedReportHex() {
  state.selectedHex = null;
  if (state.selectedHexLayer) {
    state.selectedHexLayer.remove();
    state.selectedHexLayer = null;
  }
  reportLocationValue.textContent = '尚未選擇';
  btnReselect.disabled = true;
  setReportStep('location');
}

function setIncidentType(type) {
  const selectedType = type === 'harassment' ? 'harassment' : 'accident';
  incType.value = selectedType;
  incTypeOptions.forEach(option => {
    const selected = option.dataset.incidentType === selectedType;
    option.classList.toggle('is-selected', selected);
    option.setAttribute('aria-checked', String(selected));
    option.tabIndex = selected ? 0 : -1;
  });
}

function showAuth() {
  authSec.classList.remove('hidden');
  reportSec.classList.add('hidden');
  setAuthStep('email');
  clearSelectedReportHex();
  setReportPickMode(false);
  if (state.reportHexLayer && map.hasLayer(state.reportHexLayer)) map.removeLayer(state.reportHexLayer);
}

function showReport() {
  authSec.classList.add('hidden');
  reportSec.classList.remove('hidden');
  setReportStep(state.selectedHex ? 'details' : 'location');
  if (state.reportHexLayer && !map.hasLayer(state.reportHexLayer)) state.reportHexLayer.addTo(map);
}

// A hex is only ~9px at campus zoom, so picking is two-step everywhere: a click zooms in, then a centre crosshair chooses the hex.
const PICK_ZOOM = 18;
const pickCrosshair = document.getElementById('pick-crosshair');
const pickBar = document.getElementById('pick-bar');
const btnPickConfirm = document.getElementById('btn-pick-confirm');
// Half the desktop pick bar width plus a margin; the dialog must clear this band around the map centre.
const PICK_CENTER_CLEARANCE = 170;
const isMobileViewport = () => window.matchMedia('(max-width: 760px)').matches;
let twoStepPickActive = false;
let pickPreviewFeature = null;
let pickPreviewLayer = null;
let pickPreviewFrame = 0;
// Hex the "使用目前位置" jump landed on; confirming it labels the location as the current position.
let gpsPickHexId = null;

function isPrecisePickZoom() {
  return map.getZoom() >= PICK_ZOOM - 0.25;
}

function clearPickPreview() {
  pickPreviewLayer?.remove();
  pickPreviewLayer = null;
  pickPreviewFeature = null;
}

function updatePickPreview() {
  pickPreviewFrame = 0;
  if (!twoStepPickActive) return;
  const precise = isPrecisePickZoom();
  pickCrosshair.hidden = !precise;
  pickBar.hidden = false;

  const center = map.getCenter();
  const feature = precise
    ? findReportHexForCoords(center.lat, center.lng, Array.from(state.reportHexFeatureById.values()))
    : null;
  if (feature !== pickPreviewFeature) {
    clearPickPreview();
    if (feature) {
      pickPreviewFeature = feature;
      pickPreviewLayer = L.geoJSON(feature, {
        pane: 'pickPreviewPane',
        renderer: pickPreviewRenderer,
        interactive: false,
        className: 'pick-preview-cell',
        style: { color: '#F0997B', weight: 2.5, opacity: 1, fillColor: '#D85A30', fillOpacity: 0.35 }
      }).addTo(map);
    }
  }
  btnPickConfirm.disabled = !pickPreviewFeature;
  if (!precise) {
    btnPickConfirm.textContent = '點地圖上的大概位置';
  } else if (!pickPreviewFeature) {
    btnPickConfirm.textContent = '移動地圖，將準星對準可回報的區域';
  } else {
    const place = nearestPlace(center)?.name;
    btnPickConfirm.textContent = `確認位置 · ${place ? `${place}附近` : `Hex ${pickPreviewFeature.properties.id}`}`;
  }
}

function schedulePickPreview() {
  if (twoStepPickActive && !pickPreviewFrame) pickPreviewFrame = requestAnimationFrame(updatePickPreview);
}

map.on('move zoomend', schedulePickPreview);
// Hide the top hint and bottom bar while the map is being moved so they don't block the view.
map.on('movestart', () => {
  if (twoStepPickActive) document.documentElement.classList.add('pick-moving');
});
map.on('moveend', () => document.documentElement.classList.remove('pick-moving'));

function handleReportHexClick(feature, layer, event) {
  if (!twoStepPickActive) {
    selectReportHex(feature, layer);
    return;
  }
  const target = event?.latlng || layer.getBounds().getCenter();
  if (isPrecisePickZoom()) {
    map.panTo(layer.getBounds().getCenter());
  } else {
    map.flyTo(target, PICK_ZOOM, { duration: 0.6 });
  }
}

const placeSearch = document.getElementById('place-search');
const placeResults = document.getElementById('place-results');
const PLACE_CATEGORY_LABEL = {
  landmark: '地標', building: '建築', department: '系所', sport: '運動', food: '餐飲', bus: '公車站',
};
let placeMatches = [];

function renderPlaceResults() {
  const query = placeSearch.value.trim();
  placeMatches = searchPlaces(query);
  placeResults.replaceChildren();
  placeResults.hidden = !query;
  if (!query) return;
  if (!placeMatches.length) {
    const empty = document.createElement('li');
    empty.className = 'place-results-empty';
    empty.textContent = '找不到符合的地點';
    placeResults.append(empty);
    return;
  }
  placeMatches.forEach((place, index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.dataset.index = String(index);
    const name = document.createElement('span');
    name.textContent = place.name;
    const category = document.createElement('small');
    const label = PLACE_CATEGORY_LABEL[place.category] || '';
    category.textContent = place.near ? `${label} · ${place.near}附近` : label;
    button.append(name, category);
    item.append(button);
    placeResults.append(item);
  });
}

function resetPlaceSearch() {
  placeSearch.value = '';
  placeMatches = [];
  placeResults.replaceChildren();
  placeResults.hidden = true;
}

// Jump straight to the crosshair step at the chosen place.
function goToPlace(place) {
  if (!place) return;
  resetPlaceSearch();
  placeSearch.blur();
  map.flyTo([place.lat, place.lng], PICK_ZOOM, { duration: 0.8 });
}

placeSearch.addEventListener('input', renderPlaceResults);
placeSearch.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    goToPlace(placeMatches[0]);
  } else if (event.key === 'Escape') {
    resetPlaceSearch();
  }
});
placeResults.addEventListener('click', event => {
  const button = event.target.closest('button[data-index]');
  if (button) goToPlace(placeMatches[Number(button.dataset.index)]);
});

// Narrow desktop windows put the left-hand dialog over the map centre, where the crosshair sits.
function dialogCoversPickCenter() {
  incDialog.classList.remove('pick-mode');
  const dialog = incDialog.getBoundingClientRect();
  const mapRect = map.getContainer().getBoundingClientRect();
  const centerX = mapRect.left + mapRect.width / 2;
  return dialog.width > 0
    && dialog.right > centerX - PICK_CENTER_CLEARANCE && dialog.left < centerX + PICK_CENTER_CLEARANCE;
}

function setReportPickMode(active) {
  const pickActive = Boolean(active);
  const hideDialogForPicking = pickActive && (isMobileViewport() || dialogCoversPickCenter());
  incDialog.classList.toggle('pick-mode', hideDialogForPicking);
  reportHint.classList.toggle('show', pickActive);
  map.getContainer().classList.toggle('report-picking', pickActive);

  twoStepPickActive = pickActive;
  gpsPickHexId = null;
  if (twoStepPickActive) {
    updatePickPreview();
    return;
  }
  clearPickPreview();
  resetPlaceSearch();
  pickCrosshair.hidden = true;
  pickBar.hidden = true;
}

function closeDialog() {
  incDialog.classList.remove('show');
  document.documentElement.classList.remove('keyboard-open');
  document.documentElement.classList.remove('report-dialog-open');

  incFab.setAttribute('aria-pressed', 'false');
  authSec.classList.remove('hidden');
  reportSec.classList.add('hidden');
  setReportPickMode(false);
  clearSelectedReportHex();
  incDesc.value = '';
  authCode.value = '';
  followupConsent.checked = false;
  updateDescriptionCount();
  setAuthStep('email');
  updateSubmitState();
  setStatus(reportStatus, '');
  if (state.reportHexLayer && map.hasLayer(state.reportHexLayer)) map.removeLayer(state.reportHexLayer);
}

function updateSubmitState() {
  const hasVerifiedEmail = Boolean(state.authSession?.authenticated && state.authSession.email && reporterEmail.value);
  btnSubmit.disabled = !hasVerifiedEmail || !state.selectedHex || incDesc.value.trim().length === 0;
}

function incidentSubmitErrorMessage(errorData) {
  if (errorData?.error === 'rate_limited') return '近期回報次數已達上限，請稍後再試';
  if (errorData?.error === 'incident_create_failed') return '系統暫時無法儲存，請稍後再試';
  if (errorData?.message === 'invalid_incident') return '回報資料無效，請重新選擇回報區';
  return errorData?.message || errorData?.error || '送出失敗';
}

function selectReportHex(feature, layer, { fromCurrentLocation = false } = {}) {
  const id = Number(feature.properties?.id);
  if (!Number.isInteger(id)) return;

  state.selectedHex = { id, center: layer.getBounds().getCenter(), feature };
  if (state.selectedHexLayer) state.selectedHexLayer.remove();

  state.selectedHexLayer = L.geoJSON(feature, {
    pane: 'reportPane',
    renderer: reportHexRenderer,
    interactive: false,
    className: 'selected-report-cell',
    style: {
      color: '#F0997B',
      weight: 2.5,
      opacity: 1,
      fillColor: '#D85A30',
      fillOpacity: 0.35
    }
  }).addTo(map);
  setReportPickMode(false);
  reportLocationValue.textContent = fromCurrentLocation ? '目前位置' : `Hex ${id}`;
  btnReselect.disabled = false;
  setReportStep('details');

  setStatus(reportStatus, '');
  updateSubmitState();
}
function updateUserLocationMarker(lat, lng, accuracy) {
  state.userLocation = { lat, lng, accuracy };

  if (state.userAccuracyCircle) {
    state.userAccuracyCircle.setLatLng([lat, lng]);
    state.userAccuracyCircle.setRadius(accuracy || 30);
  } else {
    state.userAccuracyCircle = L.circle([lat, lng], {
      radius: accuracy || 30,
      color: '#9ce7d8',
      fillColor: '#9ce7d8',
      fillOpacity: 0.15,
      weight: 1,
      pane: 'incidentPane',
      interactive: false
    }).addTo(map);
  }

  if (state.userLocationMarker) {
    state.userLocationMarker.setLatLng([lat, lng]);
  } else {
    state.userLocationMarker = L.circleMarker([lat, lng], {
      radius: 7,
      color: '#ffffff',
      fillColor: '#2563eb',
      fillOpacity: 1,
      weight: 2,
      pane: 'incidentPane',
      interactive: false
    }).addTo(map);
  }
}

function requestUserLocation({ pan = true, onFound = null, onError = null } = {}) {
  if (!navigator.geolocation) {
    alert('你的瀏覽器不支援 GPS 定位功能');
    return;
  }

  if (btnGps) btnGps.classList.add('loading');
  if (btnPickGps) btnPickGps.disabled = true;

  navigator.geolocation.getCurrentPosition(
    position => {
      if (btnGps) btnGps.classList.remove('loading');
      if (btnGps) btnGps.classList.add('located');
      if (btnPickGps) btnPickGps.disabled = false;

      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      const accuracy = position.coords.accuracy;

      updateUserLocationMarker(lat, lng, accuracy);

      if (pan) {
        map.flyTo([lat, lng], Math.max(map.getZoom(), 16), { duration: 1 });
      }

      if (typeof onFound === 'function') {
        onFound({ lat, lng, accuracy });
      }
    },
    error => {
      if (btnGps) btnGps.classList.remove('loading');
      if (btnPickGps) btnPickGps.disabled = false;

      console.warn('geolocation_error', error);
      let msg = '無法取得目前位置，請確認定位權限';
      if (error.code === 1) { // PERMISSION_DENIED
        msg = '定位權限被拒絕，請在瀏覽器設定中允許網站存取位置';
      } else if (error.code === 2) { // POSITION_UNAVAILABLE
        msg = '目前無法取得位置訊號，請稍候再試';
      } else if (error.code === 3) { // TIMEOUT
        msg = '定位逾時，請至收訊良好處重試';
      }

      if (typeof onError === 'function') {
        onError(msg);
      } else {
        alert(msg);
      }
    },
    {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 30000
    }
  );
}

function selectHexByCurrentLocation() {
  requestUserLocation({
    pan: false,
    onFound: ({ lat, lng }) => {
      // The user may have cancelled or picked by hand while the location was being resolved.
      if (!reportHint.classList.contains('show')) return;
      const features = Array.from(state.reportHexFeatureById.values());
      const feature = findReportHexForCoords(lat, lng, features);
      if (!feature) {
        alert('目前位置不在台大校園回報區內，請手動點選地圖上的六角格');
        return;
      }
      // Jump straight to the crosshair step so the user can still adjust before confirming.
      gpsPickHexId = feature.properties.id;
      map.flyTo([lat, lng], PICK_ZOOM, { duration: 0.8 });
    },
    onError: msg => {
      alert(msg);
    }
  });
}

async function loadIncidents() {
  const response = await fetch('/api/incidents', { headers: { accept: 'application/json' } });
  if (!response.ok) return;
  const data = await response.json();
  state.allIncidents = Array.isArray(data.incidents) ? data.incidents : [];
  renderIncidents();
}
function focusReportHexFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const rawHexId = params.get('focus_hex') || '';
  if (!/^\d+$/.test(rawHexId)) return;

  const hexId = Number(rawHexId);
  if (!Number.isSafeInteger(hexId)) return;
  const feature = state.reportHexFeatureById.get(hexId);
  if (!feature) return;

  focusedReportHexLayer?.remove();
  focusedReportHexLayer = L.geoJSON(feature, {
    pane: 'reportPane',
    renderer: reportHexRenderer,
    interactive: false,
    className: 'admin-focused-cell',
    style: {
      color: '#fff2bf',
      weight: 3.5,
      opacity: 1,
      fillColor: '#ffb347',
      fillOpacity: 0.62
    }
  }).addTo(map);

  const bounds = focusedReportHexLayer.getBounds();
  map.flyToBounds(bounds, { padding: [90, 90], maxZoom: 18, duration: 0.85 });

  const incidentId = Number(params.get('focus_incident'));
  if (Number.isSafeInteger(incidentId) && incidentId > 0) {
    focusedReportHexLayer
      .bindTooltip(`回報 #${incidentId}`, { direction: 'top', offset: [0, -10], permanent: true })
      .openTooltip();
  }
}



async function getAuthSession() {
  try {
    const response = await fetch('/api/protected/session', {
      headers: { accept: 'application/json' }
    });
    if (!response.ok) return null;
    return response.json();
  } catch {
    return null;
  }
}

async function refreshAuthSession() {
  setAuthSession(await getAuthSession());
}

async function beginIncidentFlow() {
  if (incidentFlowPending) return;
  incidentFlowPending = true;

  try {
    document.documentElement.classList.add('report-dialog-open');
    panel.classList.add('closed');
    syncPanelButtonState(false);
    window.setTimeout(() => map.invalidateSize(), 280);

    if (incDialog.classList.contains('show')) {
      closeDialog();
      return;
    }
    if (!state.authSession) await refreshAuthSession();
    incDialog.classList.add('show');
    setMapInfoOpen(false);
    incFab.setAttribute('aria-pressed', 'true');
    if (state.authSession?.authenticated) {
      showReport();
      setReportPickMode(true);
    } else {
      showAuth();
    }
    if (!incDialog.classList.contains('pick-mode')) dlgClose.focus();
  } finally {
    incidentFlowPending = false;
  }
}

incFab.addEventListener('click', beginIncidentFlow);
dlgClose.addEventListener('click', closeDialog);
btnPickCancel.addEventListener('click', closeDialog);
btnPickConfirm.addEventListener('click', () => {
  const feature = pickPreviewFeature;
  if (!feature) return;
  const bounds = L.geoJSON(feature).getBounds();
  // Confirming the hex the GPS jump landed on counts as the current location.
  const fromCurrentLocation = feature.properties.id === gpsPickHexId;
  selectReportHex(feature, { getBounds: () => bounds }, { fromCurrentLocation });
});
btnCancel.addEventListener('click', closeDialog);
btnGps.addEventListener('click', () => requestUserLocation({ pan: true }));
if (btnPickGps) {
  btnPickGps.addEventListener('click', selectHexByCurrentLocation);
}
btnReselect.addEventListener('click', () => {
  if (!state.authSession?.authenticated) return;
  clearSelectedReportHex();
  setStatus(reportStatus, '');
  setReportPickMode(true);
});
incDesc.addEventListener('input', () => {
  updateDescriptionCount();
  updateSubmitState();
});
incTypeOptions.forEach((option, index) => {
  option.addEventListener('click', () => setIncidentType(option.dataset.incidentType));
  option.addEventListener('keydown', event => {
    const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
    if (!direction) return;
    event.preventDefault();
    const nextIndex = (index + direction + incTypeOptions.length) % incTypeOptions.length;
    const nextOption = incTypeOptions[nextIndex];
    setIncidentType(nextOption.dataset.incidentType);
    nextOption.focus();
  });
});
authEmail.addEventListener('keydown', event => {
  if (event.key === 'Enter') btnRequestCode.click();
});
authCode.addEventListener('keydown', event => {
  if (event.key === 'Enter') btnVerifyCode.click();
});
setIncidentType(incType.value);
updateDescriptionCount();

btnLogout.addEventListener('click', async () => {
  if (btnLogout.disabled) return;
  const previousSession = state.authSession;
  btnLogout.disabled = true;

  try {
    const response = await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { accept: 'application/json' }
    });
    if (!response.ok) throw new Error('logout_failed');

    setAuthSession(null);
    closeDialog();
    setStatus(authStatus, '已登出，請重新登入');
  } catch {
    setAuthSession(previousSession);
    if (!incDialog.classList.contains('show')) {
      incDialog.classList.add('show');
      incFab.setAttribute('aria-pressed', 'true');
    }
    showReport();
    setReportPickMode(true);
    setStatus(reportStatus, '登出失敗，請稍後再試', 'err');
  }
});

function isAllowedNtuEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  const parts = normalized.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;

  const domain = parts[1];
  return domain === 'ntu.edu.tw'
    || domain === 'ntusa.ntu.edu.tw'
    || domain.endsWith('.ntusa.ntu.edu.tw');
}

btnRequestCode.addEventListener('click', async () => {
  const email = authEmail.value.trim().toLowerCase();
  if (!isAllowedNtuEmail(email)) {
    setStatus(authStatus, '請輸入有效的 NTU 或 NTUSA Email', 'err');
    return;
  }


  btnRequestCode.disabled = true;
  setStatus(authStatus, '寄送中');

  try {
    const response = await fetch('/api/auth/request-code', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({ email })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      if (response.status === 429 || errorData.error === 'rate_limited') {
        setStatus(authStatus, '近期寄送次數已達上限，請 10 分鐘後再試', 'err');
      } else if (response.status === 502 || errorData.error === 'email_send_failed') {
        setStatus(authStatus, '驗證碼寄送失敗，請確認信箱正確或稍後再試', 'err');
      } else if (errorData.detail === 'missing_hash_salt' || errorData.error === 'server_misconfigured') {
        setStatus(authStatus, '系統伺服器未完成安全性配置，請聯繫管理員', 'err');
      } else {
        setStatus(authStatus, errorData.message || errorData.error || '寄送失敗', 'err');
      }
      return;
    }

    setStatus(authStatus, '驗證碼已寄出，請檢查信箱', 'ok');
    setAuthStep('code');
    authCode.focus();
  } catch {
    setStatus(authStatus, '寄送失敗', 'err');
  } finally {
    btnRequestCode.disabled = false;
  }
});

btnVerifyCode.addEventListener('click', async () => {
  const email = authEmail.value.trim().toLowerCase();
  const code = authCode.value.trim();
  if (!isAllowedNtuEmail(email) || !/^\d{6}$/.test(code)) {
    setStatus(authStatus, '請輸入 NTU 或 NTUSA Email 與 6 位數驗證碼', 'err');
    return;
  }

  btnVerifyCode.disabled = true;
  setStatus(authStatus, '驗證中');

  try {
    const response = await fetch('/api/auth/verify-code', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({ email, code })
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      if (errorData.error === 'invalid_code') {
        setStatus(authStatus, '驗證碼錯誤或已過期，請重新輸入', 'err');
      } else {
        setStatus(authStatus, errorData.message || errorData.error || '驗證失敗', 'err');
      }
      return;
    }

    setAuthSession(await response.json());
    setAuthStep('complete');
    setStatus(authStatus, '驗證完成', 'ok');
    showReport();
    setReportPickMode(true);
    setStatus(reportStatus, '');
  } catch {
    setStatus(authStatus, '驗證失敗', 'err');
  } finally {
    btnVerifyCode.disabled = false;
  }
});


btnSubmit.addEventListener('click', async () => {
  if (reportSec.classList.contains('hidden')) return;
  if (!state.selectedHex) {
    setStatus(reportStatus, '請先點選回報區', 'err');
    return;
  }

  btnSubmit.disabled = true;
  setStatus(reportStatus, '送出中');

  try {
    const response = await fetch('/api/protected/incidents', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({
        report_hex_id: state.selectedHex.id,
        lat: state.selectedHex.center.lat,
        lng: state.selectedHex.center.lng,
        type: incType.value,
        description: incDesc.value.trim(),
        followup_requested: followupConsent.checked
      })
    });

    if (response.status === 401 || response.status === 403) {
      setAuthSession(null);
      showAuth();
      setStatus(authStatus, '請先驗證 NTU Email', 'err');
      return;
    }
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      setStatus(reportStatus, incidentSubmitErrorMessage(errorData), 'err');
      updateSubmitState();
      return;
    }

    const data = await response.json();
    if (data.incident) {
      state.allIncidents.unshift(data.incident);
      renderIncidents();
    }
    closeDialog();
  } catch {
    setStatus(reportStatus, '網路連線失敗，請稍後再試', 'err');
    updateSubmitState();
  }
});

refreshAuthSession();
const campusBoundsReady = loadCampusBoundary();
loadMapLayers(handleReportHexClick, hexTooltip).then(() => loadIncidents()).then(async () => {
  await campusBoundsReady;
  focusReportHexFromQuery();
  if (window.location.hash === '#new-incident') {
    history.replaceState(null, '', location.pathname + location.search);
    beginIncidentFlow();
  }
});

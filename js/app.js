/* SensNia Deployment Dashboard (web) - CONFIDENTIAL - INTERNAL R&D USE ONLY
 * Static page: reads the Google Sheet through the Apps Script web app (kind "read" and "list").
 * The web app URL and token are typed in by the user and kept in this browser only.
 * Requests are sent as text/plain so the browser makes no CORS pre-flight (Apps Script cannot answer one).
 */
'use strict';

const APP_VERSION = 'v0_2A';
const POLL_MS = 15000;
const FETCH_LIMIT = 5000;
const ROW_PERIOD_S = 10;
const UPLOAD_PERIOD_S = 60;
const ONLINE_LIMIT_S = 2.5 * UPLOAD_PERIOD_S;   // no new row for longer than this = INACTIVE
const N_CH = 8;
const CH_COLOURS = ['#4E9BFF', '#FF8A3D', '#3DDC84', '#FF5C7A', '#B48CFF', '#C49A6C', '#FF7FD0', '#A8B3BD'];
const WINDOWS = [['Last 15 min', 900], ['Last 1 h', 3600], ['Last 6 h', 21600], ['Last 24 h', 86400], ['All', null]];
const IST_MS = 5.5 * 3600 * 1000;
const KEY = 'snd.';                             // localStorage / sessionStorage prefix

const CARDS = [
  ['device', 'Device ID'], ['fw', 'Firmware'], ['location', 'Location'], ['deployed', 'Deployed'],
  ['status', 'Status'], ['last_seen', 'Last row received'], ['runtime', 'Run time'], ['delay', 'Upload delay'],
  ['boots', 'Boots logged'], ['reset', 'Last reset'], ['wifi', 'Wi-Fi at last boot'], ['received', 'Rows received'],
  ['lost', 'Rows lost (missing)'], ['dups', 'Duplicates'], ['dropped', 'Dropped on device'],
  ['gaps', 'Time gaps > 15 s'], ['mac', 'MAC'],
];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/* ---- time: Sheet times are IST wall-clock strings; work on them as if UTC so the PC's zone never matters */
const toMs = (s) => { const v = Date.parse(String(s).trim().replace(' ', 'T') + 'Z'); return Number.isNaN(v) ? null : v; };
const nowIstMs = () => Date.now() + IST_MS;
const msToStr = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min ${sec % 60} s`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min`;
  return `${Math.floor(sec / 86400)} d ${Math.floor((sec % 86400) / 3600)} h`;
}

/* ---- settings ------------------------------------------------------------------------------- */
function loadCfg() {
  const read = (k) => localStorage.getItem(KEY + k) ?? sessionStorage.getItem(KEY + k);
  return {
    url: read('url') || '', token: read('token') || '', serial: read('serial') || 'SNA-TEST01',
    locations: JSON.parse(localStorage.getItem(KEY + 'locations') || '{}'),
    theme: localStorage.getItem(KEY + 'theme') || 'dark',
    lastDevice: localStorage.getItem(KEY + 'last_device') || '',
  };
}
function saveCfg(url, token, serial, remember) {
  for (const st of [localStorage, sessionStorage]) ['url', 'token', 'serial'].forEach((k) => st.removeItem(KEY + k));
  const st = remember ? localStorage : sessionStorage;
  st.setItem(KEY + 'url', url); st.setItem(KEY + 'token', token); st.setItem(KEY + 'serial', serial);
}
function forgetCfg() {
  for (const st of [localStorage, sessionStorage]) ['url', 'token', 'serial'].forEach((k) => st.removeItem(KEY + k));
}

/* ---- state ---------------------------------------------------------------------------------- */
const cfg = loadCfg();
const S = {
  serial: cfg.lastDevice || cfg.serial,
  devices: [], serverVersion: '', d: fresh(),
  lastOk: null, loading: true, loadT0: Date.now(),
  view: { user: false, x: null, y: {}, lastX: null }, internal: false,
  rec: null, pollTimer: null, busy: false, again: false,
};
function fresh() {
  return { idx: [], x: [], xm: [], st: [], temp: [], rh: [], r: Array.from({ length: N_CH }, () => []),
           recv: [], seen: new Set(), dups: 0, boots: [], sheetLast: null, after: 0 };
}

/* ---- API ------------------------------------------------------------------------------------ */
async function api(body) {
  const res = await fetch(cfg.url, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: cfg.token, ...body }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  if (!j.ok) throw new Error(`server error ${j.error || '?'}`);
  return j;
}

function ingest(serial, j) {
  const d = S.d;
  d.sheetLast = j.last;
  d.boots = (j.boots || []).filter((b) => b.length >= 9 && b[1] !== 'manual');
  const fresh = [];
  for (const row of j.rows || []) {
    const i = Math.round(Number(row[0]));
    const xm = toMs(`${row[1]} ${row[2]}`);
    const vals = row.slice(6, 16).map(Number);
    if (!Number.isFinite(i) || xm === null || vals.some((v) => !Number.isFinite(v))) continue;
    if (d.seen.has(i)) { d.dups += 1; continue; }
    d.seen.add(i);
    d.idx.push(i); d.x.push(`${row[1]} ${row[2]}`); d.xm.push(xm); d.st.push(row[4]);
    d.temp.push(vals[0]); d.rh.push(vals[1]);
    for (let n = 0; n < N_CH; n++) d.r[n].push(vals[2 + n]);
    d.recv.push(row.length > 16 ? toMs(row[16]) : null);
    d.after = Math.max(d.after, i);
    fresh.push(row);
  }
  if (S.rec && fresh.length) {
    for (const row of fresh) S.rec.rows.push([...row.slice(0, 8), ...S.rec.ch.map((n) => row[8 + n])]);
    S.rec.count += fresh.length;
    $('rec-btn').textContent = `Stop Recording (${S.rec.count})`;
  }
  return fresh.length;
}

async function poll() {
  if (!cfg.url || !cfg.token) { openSettings(true); return; }
  if (S.busy) { S.again = true; return; }
  S.busy = true;
  clearTimeout(S.pollTimer);
  const serial = S.serial;
  try {
    let more = true;
    while (more && serial === S.serial) {
      const t0 = performance.now();
      loadLog(`Requesting rows for ${serial} after Index ${S.d.after}`);
      const j = await api({ serial, kind: 'read', after: S.d.after, limit: FETCH_LIMIT });
      if (serial !== S.serial) break;
      const rows = j.rows || [];
      const added = ingest(serial, j);
      more = rows.length >= FETCH_LIMIT;
      loadLog(`Received ${rows.length} rows${rows.length ? ` (Index ${rows[0][0]} to ${rows[rows.length - 1][0]})` : ''}, ${(j.boots || []).length} boot records`);
      setStatus(true, `${serial}: fetched ${rows.length} new rows in ${Math.round(performance.now() - t0)} ms; Sheet last Index ${j.last}`);
      if (added) renderPlot();
    }
    loadLog('Requesting device list');
    const L = await api({ serial, kind: 'list' });
    S.devices = L.devices || []; S.serverVersion = L.version || '';
    loadLog(`Device list: ${S.devices.length} devices, web app ${S.serverVersion || '?'}`);
    renderSidebar(); renderCards();
    loadReady();
  } catch (e) {
    setStatus(false, `${serial}: fetch failed (${e.message})`);
    loadError(e.message);
  } finally {
    S.busy = false;
    if (S.again) { S.again = false; poll(); } else S.pollTimer = setTimeout(poll, POLL_MS);
  }
}

function setStatus(ok, msg) {
  S.lastOk = ok;
  const now = new Date().toLocaleTimeString('en-GB');
  let info = `[${now}] ${ok ? 'OK' : 'ERROR'}: ${msg}`;
  if (S.rec) info += ` | RECORDING ${S.rec.count} rows, ${S.rec.ch.length} ch`;
  $('status').textContent = info;
  $('status').className = ok ? '' : 'err';
}

/* ---- startup card --------------------------------------------------------------------------- */
const logLines = [];
function loadLog(text, cls = '') {
  if (!S.loading) return;
  const ts = new Date().toLocaleTimeString('en-GB');
  logLines.push(`<span class="ts">${ts}</span> <span class="${cls}">${esc(text)}</span>`);
  $('loading-log').innerHTML = logLines.slice(-9).join('<br>');
}
function loadState(text, cls = '') { const el = $('loading-state'); el.textContent = text; el.className = `loading-state ${cls}`; }
function loadError(msg) {
  if (!S.loading) return;
  loadLog(msg, 'err');
  loadState(`Fetch failed, retrying every ${POLL_MS / 1000} s`, 'err');
  $('retry-btn').hidden = false;
}
function loadReady() {
  if (!S.loading) return;
  loadLog(`Loaded ${S.d.idx.length} rows for ${S.serial}; opening dashboard`, 'ok');
  loadState('Ready', 'ok');
  $('retry-btn').hidden = true;
  setTimeout(endLoading, Math.max(700, 1400 - (Date.now() - S.loadT0)));
}
function endLoading() {
  if (!S.loading) return;
  S.loading = false;
  $('app').classList.remove('blurred');
  const ov = $('loading');
  ov.classList.add('fade');
  setTimeout(() => { ov.hidden = true; }, 360);
  renderPlot();
}

/* ---- sidebar -------------------------------------------------------------------------------- */
const online = (dv) => { const t = toMs(dv.last_received || ''); return t !== null && (nowIstMs() - t) / 1000 <= ONLINE_LIMIT_S; };
const lostOf = (dv) => Math.max(0, (Number(dv.last) - Number(dv.first || 1) + 1) - Number(dv.rows || 0));

function renderSidebar() {
  const devs = S.devices;
  if (devs.length) {
    const on = devs.filter(online).length;
    const rows = devs.reduce((a, d) => a + Number(d.rows || 0), 0);
    const lost = devs.reduce((a, d) => a + lostOf(d), 0);
    const boots = devs.reduce((a, d) => a + Number(d.boots || 0), 0);
    const c = (good) => `style="color:var(${good ? '--good' : '--bad'})"`;
    $('summary').innerHTML = `<h3>FLEET SUMMARY</h3><table>
      <tr><td>Devices</td><td>${devs.length}</td></tr>
      <tr><td>Active</td><td ${c(on === devs.length)}>${on} / ${devs.length}</td></tr>
      <tr><td>Inactive</td><td ${c(on === devs.length)}>${devs.length - on}</td></tr>
      <tr><td>Rows received</td><td>${rows.toLocaleString('en-IN')}</td></tr>
      <tr><td>Rows lost</td><td ${c(lost === 0)}>${lost}</td></tr>
      <tr><td>Boots logged</td><td>${boots}</td></tr>
      <tr><td>Web app</td><td>${esc(S.serverVersion || '-')}</td></tr>
      <tr><td>Dashboard</td><td>${APP_VERSION}</td></tr></table>
      <div class="upd">Updated ${new Date().toLocaleTimeString('en-GB')}</div>`;
  }
  const serials = devs.map((d) => d.serial);
  if (!serials.includes(S.serial)) serials.unshift(S.serial);
  $('dev-list').innerHTML = serials.map((sr) => {
    const dv = devs.find((x) => x.serial === sr);
    let pill = '<span class="pill muted">NO DATA</span>', strip = 'var(--muted)', info = 'not in the Sheet yet';
    if (dv) {
      const on = online(dv);
      pill = `<span class="pill ${on ? 'good' : 'bad'}">${on ? 'ACTIVE' : 'INACTIVE'}</span>`;
      strip = on ? 'var(--good)' : 'var(--bad)';
      const ts = toMs(dv.last_received || '');
      const seen = ts !== null ? `last row ${fmtDur((nowIstMs() - ts) / 1000)} ago` : 'no rows yet';
      const lost = lostOf(dv);
      const fw = String(dv.fw || '-').replace('gsp-test-', '');
      const rssi = dv.rssi !== '' && dv.rssi != null ? `, ${esc(dv.rssi)} dBm` : '';
      info = `${Number(dv.rows || 0).toLocaleString('en-IN')} rows &middot; <span style="color:var(${lost ? '--bad' : '--good'})">${lost} lost</span> &middot; fw ${esc(fw)}<br>${seen}${rssi}`;
    }
    const loc = cfg.locations[sr];
    if (loc) info += `<br>${esc(loc)}`;
    return `<button class="dev${sr === S.serial ? ' sel' : ''}" role="option" aria-selected="${sr === S.serial}" data-serial="${esc(sr)}">
      <span class="strip" style="background:${strip}"></span>
      <span><span class="top"><span class="name">${esc(sr)}</span>${pill}</span><span class="info">${info}</span></span></button>`;
  }).join('');
}

function selectDevice(serial) {
  if (serial === S.serial) return;
  if (S.rec) { toast(`Stop the recording of ${S.serial} before switching device.`, true); return; }
  S.serial = serial;
  localStorage.setItem(KEY + 'last_device', serial);
  S.d = fresh();
  S.view = { user: false, x: null, y: {}, lastX: null };
  renderSidebar(); renderCards(); renderPlot();
  poll();
}

/* ---- cards and banner ----------------------------------------------------------------------- */
function renderCards() {
  const d = S.d, now = nowIstMs();
  const lb = d.boots.length ? d.boots[d.boots.length - 1] : null;
  const fb = d.boots.length ? d.boots[0] : null;
  const v = {};
  const set = (k, text, cls = '') => { v[k] = [text, cls]; };
  set('device', S.serial);
  set('fw', lb ? lb[1] : '-');
  const loc = cfg.locations[S.serial];
  set('location', loc || 'not set (use Set location)', loc ? '' : 'mutedv');
  set('mac', lb && lb[9] ? lb[9] : '-');
  set('deployed', fb ? fb[0] : d.x.length ? d.x[0] : '-');
  for (const k of ['status', 'last_seen', 'runtime', 'delay', 'boots', 'reset', 'wifi', 'received', 'lost', 'dups', 'dropped', 'gaps']) set(k, '-');

  const recv = d.recv.filter((x) => x !== null);
  let active = null, age = null;
  if (recv.length) {
    age = (now - recv[recv.length - 1]) / 1000;
    active = age <= ONLINE_LIMIT_S;
    set('status', `<span class="pill ${active ? 'good' : 'bad'}">${active ? 'ACTIVE' : 'INACTIVE'}</span>`);
    set('last_seen', `${msToStr(recv[recv.length - 1]).slice(11)} (${fmtDur(age)} ago)`);
  } else if (S.lastOk === false) set('status', '<span class="pill bad">NO CONNECTION</span>');

  if (d.xm.length) {
    set('runtime', fmtDur((d.xm[d.xm.length - 1] - d.xm[0]) / 1000));
    const pairs = [];
    for (let k = Math.max(0, d.xm.length - 60); k < d.xm.length; k++) if (d.recv[k] !== null) pairs.push((d.recv[k] - d.xm[k]) / 1000);
    if (pairs.length) {
      const s = [...pairs].sort((a, b) => a - b);
      const med = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
      set('delay', `median ${med.toFixed(0)} s, max ${Math.max(...pairs).toFixed(0)} s`);
    }
  }
  if (lb) {
    set('boots', `${d.boots.length} (device counter ${esc(lb[2])})`);
    set('reset', `${esc(lb[3])} at ${esc(String(lb[0]).slice(-8))}`);
    set('wifi', `${esc(lb[4])}, ${esc(lb[5])} dBm`);
    const dropped = Math.round(Number(lb[8] || 0)) || 0;
    set('dropped', String(dropped), dropped ? 'bad' : 'good');
  }
  if (d.idx.length) {
    let lo = Infinity, hi = -Infinity;
    for (const i of d.idx) { if (i < lo) lo = i; if (i > hi) hi = i; }
    const expected = hi - lo + 1, got = d.idx.length, lost = expected - got;
    set('received', `${got} (Index ${lo} to ${hi})`);
    set('lost', `${lost} (${(100 * got / expected).toFixed(2)} % delivered)`, lost ? 'bad' : 'good');
    set('dups', String(d.dups), d.dups ? 'bad' : 'good');
    let gaps = 0;
    for (let k = 1; k < d.xm.length; k++) if ((d.xm[k] - d.xm[k - 1]) / 1000 > 1.5 * ROW_PERIOD_S) gaps++;
    set('gaps', String(gaps), gaps ? 'bad' : 'good');
  }
  $('cards').innerHTML = CARDS.map(([k, title]) =>
    `<div class="card-item"><div class="t">${title}</div><div class="v ${v[k][1]}" data-k="${k}">${k === 'status' ? v[k][0] : (k === 'boots' || k === 'reset' || k === 'wifi') ? v[k][0] : esc(v[k][0])}</div></div>`).join('');

  // banner
  $('head-name').textContent = S.serial;
  const pill = $('head-pill');
  if (active === null) { pill.className = 'pill big muted'; pill.textContent = 'NO DATA'; }
  else { pill.className = `pill big ${active ? 'good' : 'bad'}`; pill.textContent = active ? 'ACTIVE' : 'INACTIVE'; }
  $('head-note').textContent = (age === null ? 'Waiting for rows' : `Last row ${fmtDur(age)} ago`) + (loc ? `   |   ${loc}` : '');
  document.title = `SensNia Deployment Dashboard ${APP_VERSION} - ${S.serial}`;
}

/* ---- plot ----------------------------------------------------------------------------------- */
function windowStart() {
  const d = S.d;
  if (!d.xm.length) return 0;
  const span = WINDOWS[$('window-sel').selectedIndex][1];
  if (span === null) return 0;
  const end = d.xm[d.xm.length - 1];
  let k = d.xm.length - 1;
  while (k > 0 && (end - d.xm[k - 1]) / 1000 <= span) k--;
  return k;
}

function seriesData() {
  const d = S.d, lo = windowStart(), dr = $('ymode-sel').value === 'dr';
  const xs = d.x.slice(lo), xm = d.xm.slice(lo);
  const sensors = [];
  document.querySelectorAll('#ch-boxes input').forEach((cb) => {
    if (!cb.checked) return;
    const n = Number(cb.dataset.ch);
    const r0 = d.r[n][0];
    const y = d.r[n].slice(lo).map((v) => dr ? (v - r0) / r0 * 100 : v / 1000);
    sensors.push({ n, y });
  });
  return { xs, xm, sensors, temp: d.temp.slice(lo), rh: d.rh.slice(lo), st: d.st.slice(lo), dr };
}

function fitRange(xm, ys, x0, x1) {
  let lo = Infinity, hi = -Infinity;
  for (const y of ys) for (let k = 0; k < xm.length; k++) {
    if (xm[k] < x0 || xm[k] > x1 || !Number.isFinite(y[k])) continue;
    if (y[k] < lo) lo = y[k]; if (y[k] > hi) hi = y[k];
  }
  if (lo === Infinity) return null;
  const pad = (hi - lo) * 0.06 || Math.max(Math.abs(hi) * 0.02, 0.5);
  return [lo - pad, hi + pad];
}

function shading(st, xs) {
  const shapes = [];
  let start = 0;
  for (let k = 1; k <= st.length; k++) {
    if (k === st.length || st[k] !== st[start]) {
      const fill = st[start] === 'EXPOSURE' ? css('--expo') : st[start] === 'BASELINE' ? css('--base') : null;
      if (fill) shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: xs[start], x1: xs[Math.min(k, xs.length - 1)],
                              y0: 0, y1: 1, fillcolor: fill, opacity: st[start] === 'EXPOSURE' ? 0.14 : 0.11, line: { width: 0 }, layer: 'below' });
      start = k;
    }
  }
  return shapes;
}

function renderPlot() {
  if (typeof Plotly === 'undefined') return;
  const el = $('plot'), sd = seriesData(), showT = $('show-t').checked, showRH = $('show-rh').checked;
  const both = showT && showRH, autoY = $('autoy').checked;
  const traces = sd.sensors.map(({ n, y }) => ({
    x: sd.xs, y, name: `S${n}`, type: 'scatter', mode: 'lines', yaxis: 'y',
    line: { color: CH_COLOURS[n], width: 1.4 }, hovertemplate: sd.dr ? '%{y:.3f} %' : '%{y:.3f} kOhm',
  }));
  if (showT) traces.push({ x: sd.xs, y: sd.temp, name: 'Temp (dash-dot)', yaxis: 'y2', mode: 'lines',
    line: { color: css('--T'), width: 1.5, dash: 'dashdot' }, hovertemplate: '%{y:.2f} degC' });
  if (showRH) traces.push({ x: sd.xs, y: sd.rh, name: 'Humidity (dashed)', yaxis: 'y3', mode: 'lines',
    line: { color: css('--RH'), width: 1.5, dash: 'dash' }, hovertemplate: '%{y:.2f} %' });

  // X: whole window tight to the rows held, or the user's zoom; a zoom touching the newest row follows it
  let xr = null;
  if (sd.xm.length) {
    const first = sd.xm[0], last = sd.xm[sd.xm.length - 1];
    if (S.view.user && S.view.x) {
      let [a, b] = S.view.x;
      if (S.view.lastX !== null && b >= S.view.lastX - 1000) { a += last - S.view.lastX; b += last - S.view.lastX; }
      xr = [a, b];
    } else {
      xr = [first, last + Math.max((last - first) * 0.01, 5000)];
    }
    S.view.x = S.view.user ? xr : null;
    S.view.lastX = last;
  }
  const yr = {};
  if (xr) {
    if (autoY) {
      yr.y = fitRange(sd.xm, sd.sensors.map((s) => s.y), xr[0], xr[1]);
      yr.y2 = fitRange(sd.xm, [sd.temp], xr[0], xr[1]);
      yr.y3 = fitRange(sd.xm, [sd.rh], xr[0], xr[1]);
    } else Object.assign(yr, S.view.y);
  }
  const axis = { gridcolor: css('--grid'), linecolor: css('--grid'), zeroline: false, tickfont: { color: css('--tick'), size: 11 } };
  const r0note = sd.dr && S.d.idx.length ? `   [R0 = first sample, Index ${S.d.idx[0]}]` : '';
  const layout = {
    paper_bgcolor: css('--card'), plot_bgcolor: css('--ax'),
    font: { family: 'Segoe UI, system-ui, sans-serif', color: css('--text'), size: 12 },
    margin: { l: 68, r: both ? 120 : 80, t: 58, b: 48 },
    title: { text: 'Sensors, temperature and humidity. Shading: baseline grey, exposure red, purge clear',
             x: 0, xref: 'paper', y: 0.985, yref: 'container', font: { size: 13, color: css('--title') } },
    showlegend: true,
    legend: { orientation: 'h', x: 1, xanchor: 'right', y: 1.0, yanchor: 'bottom', font: { size: 11 }, bgcolor: 'rgba(0,0,0,0)' },
    hovermode: 'x unified',
    hoverlabel: { bgcolor: css('--card'), bordercolor: css('--grid'), font: { color: css('--text') } },
    xaxis: { ...axis, type: 'date', title: { text: 'Time (IST)', standoff: 8 }, range: xr ? [msToStr(xr[0]), msToStr(xr[1])] : undefined,
             autorange: !xr, showspikes: true, spikemode: 'across', spikethickness: 1, spikecolor: css('--muted'), spikedash: 'dot',
             tickformatstops: [
               { dtickrange: [null, 60000], value: '%H:%M:%S' }, { dtickrange: [60000, 86400000], value: '%H:%M' },
               { dtickrange: [86400000, null], value: '%d-%b' }] },
    yaxis: { ...axis, title: { text: sd.dr ? `dR/R0 (%)${r0note}` : 'R (kOhm), unfiltered' }, range: yr.y || undefined, autorange: !yr.y },
    yaxis2: { ...axis, overlaying: 'y', side: 'right', showgrid: false, tickmode: 'sync', visible: showT,
              tickfont: { color: css('--T'), size: 11 }, tickformat: '.2f', range: yr.y2 || undefined, autorange: !yr.y2,
              title: both ? undefined : { text: 'Temperature (degC)', font: { color: css('--T') } } },
    yaxis3: { ...axis, overlaying: 'y', side: 'right', anchor: 'x', showgrid: false, showline: !both, ticks: both ? '' : 'outside',
              tickmode: 'sync', visible: showRH, tickfont: { color: css('--RH'), size: 11 }, tickformat: '.1f',
              ticklabelstandoff: both ? 44 : 4, range: yr.y3 || undefined, autorange: !yr.y3,
              title: both ? { text: `<span style="color:${css('--T')}">Temperature (degC)</span>   <span style="color:${css('--RH')}">Humidity (%)</span>`, standoff: 10 }
                          : { text: 'Humidity (%)', font: { color: css('--RH') } } },
    shapes: shading(sd.st, sd.xs),
    modebar: { bgcolor: 'rgba(0,0,0,0)', color: css('--muted'), activecolor: css('--title') },
  };
  const config = { responsive: true, displaylogo: false, scrollZoom: true,
                   modeBarButtonsToRemove: ['lasso2d', 'select2d', 'autoScale2d'],
                   toImageButtonOptions: { format: 'png', filename: `${S.serial}_plot`, scale: 2 } };
  S.internal = true;
  Plotly.react(el, traces, layout, config).then(() => { S.internal = false; });
  if (!el._bound) {
    el._bound = true;
    el.on('plotly_relayout', onRelayout);
  }
}

function onRelayout(ev) {
  if (S.internal) return;
  if (ev['xaxis.autorange'] || ev.autosize) { S.view.user = false; S.view.x = null; renderPlot(); return; }
  const a = ev['xaxis.range[0]'] ?? (ev['xaxis.range'] || [])[0];
  const b = ev['xaxis.range[1]'] ?? (ev['xaxis.range'] || [])[1];
  if (a !== undefined && b !== undefined) { S.view.user = true; S.view.x = [toMs(String(a).slice(0, 19)), toMs(String(b).slice(0, 19))]; }
  for (const ax of ['yaxis', 'yaxis2', 'yaxis3']) {
    const lo = ev[`${ax}.range[0]`], hi = ev[`${ax}.range[1]`];
    if (lo !== undefined && hi !== undefined) { S.view.y[ax.replace('axis', '')] = [lo, hi]; S.view.user = true; }
  }
  if (!$('autoy').checked && S.view.x === null) return;
  renderPlot();
}

function autoView() {
  S.view = { user: false, x: null, y: {}, lastX: null };
  $('autoy').checked = true;
  renderPlot();
}

/* ---- recording (channels locked at start; ticking boxes later changes the plot only) -------- */
function toggleRecording() {
  const btn = $('rec-btn');
  if (!S.rec) {
    const ch = [...document.querySelectorAll('#ch-boxes input')].filter((c) => c.checked).map((c) => Number(c.dataset.ch));
    if (!ch.length) { toast('Tick at least one channel before recording.', true); return; }
    S.rec = { serial: S.serial, ch, rows: [], count: 0, start: new Date() };
    btn.textContent = 'Stop Recording (0)'; btn.className = 'btn danger';
    toast(`Recording ${S.serial}: ${ch.map((n) => `S${n}`).join(', ')} locked. New rows are kept until you stop.`);
  } else {
    const r = S.rec; S.rec = null;
    btn.textContent = 'Start Recording CSV'; btn.className = 'btn primary';
    const head = ['Index', 'Date', 'Time', 'Cycle', 'State', 'State_Time_s', 'Temperature_C', 'Humidity_Pct', ...r.ch.map((n) => `S${n}_Ohm`)];
    const stamp = r.start.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    download(`GSP_${r.serial}_${r.ch.length}ch_${stamp}.csv`, toCsv([head, ...r.rows]));
    toast(`Recording Saved: ${r.count} rows, ${r.ch.length} channels.`);
  }
}

/* ---- exports -------------------------------------------------------------------------------- */
const toCsv = (rows) => rows.map((r) => r.map((v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n') + '\r\n';
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function doExport(kind) {
  $('export-menu').hidden = true;
  const d = S.d, day = msToStr(nowIstMs()).slice(0, 10);
  if (kind === 'report') { preparePrint(); setTimeout(() => window.print(), 300); return; }
  if (kind === 'log') {
    const head = ['Index', 'Date', 'Time', 'State', 'Temperature_C', 'Humidity_Pct', ...Array.from({ length: N_CH }, (_, n) => `S${n}_Ohm`), 'Received_At'];
    const rows = d.idx.map((i, k) => [i, d.x[k].slice(0, 10), d.x[k].slice(11), d.st[k], d.temp[k], d.rh[k], ...d.r.map((c) => c[k]), d.recv[k] === null ? '' : msToStr(d.recv[k])]);
    download(`${S.serial}_log_${day}.csv`, toCsv([head, ...rows]));
  } else if (kind === 'boots') {
    download(`${S.serial}_boots_${day}.csv`, toCsv([['Received_At', 'Firmware', 'Boot_Count', 'Reset_Reason', 'IP', 'RSSI_dBm',
      'Next_Index_Device', 'Last_Index_Sheet', 'Dropped_Rows', 'MAC'], ...d.boots]));
  } else if (kind === 'fleet') {
    const rows = S.devices.map((dv) => [dv.serial, online(dv) ? 'ACTIVE' : 'INACTIVE', dv.rows, lostOf(dv), dv.boots, dv.fw, dv.rssi, dv.last_received, cfg.locations[dv.serial] || '']);
    download(`fleet_summary_${day}.csv`, toCsv([['Device_ID', 'Status', 'Rows', 'Rows_Lost', 'Boots', 'Firmware', 'RSSI_dBm', 'Last_Received', 'Location'], ...rows]));
  }
  toast('Export Saved (see your Downloads folder).');
}

/* ---- dialogs, theme, toast ------------------------------------------------------------------ */
function openSettings(first = false) {
  $('set-url').value = cfg.url; $('set-token').value = cfg.token; $('set-serial').value = cfg.serial;
  $('set-cancel').hidden = first;
  $('loading').hidden = true;              // one card at a time; the startup card returns on Save
  $('settings').hidden = false;
  if (first) { loadState('Waiting for connection settings'); }
  $('set-url').focus();
}
function toast(msg, bad = false) {
  const t = $('toast'); t.textContent = msg; t.className = `toast${bad ? ' bad' : ''}`; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, 4500);
}
const SUN = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4.6" fill="#FFC857"/><g stroke="#FFC857" stroke-width="1.9" stroke-linecap="round">' +
  Array.from({ length: 8 }, (_, k) => { const a = k * Math.PI / 4; return `<line x1="${12 + Math.cos(a) * 7.4}" y1="${12 + Math.sin(a) * 7.4}" x2="${12 + Math.cos(a) * 10.2}" y2="${12 + Math.sin(a) * 10.2}"/>`; }).join('') + '</g></svg>';
const MOON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#334155" d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1z"/></svg>';
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(KEY + 'theme', theme);
  const b = $('theme-btn');
  b.innerHTML = theme === 'dark' ? SUN : MOON;
  b.title = theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme';
  renderSidebar(); renderCards(); renderPlot();
}

/* ---- print report: A4 landscape, 20 mm margins = 257 x 170 mm printable --------------------- */
function preparePrint() {
  $('print-head').textContent = `Device report: ${S.serial}   |   generated ${msToStr(nowIstMs())} IST   |   dashboard ${APP_VERSION}, web app ${S.serverVersion || '-'}`;
  if (typeof Plotly !== 'undefined' && $('plot').data) Plotly.relayout($('plot'), { width: 960, height: 400, autosize: false });
}
function endPrint() {
  if (typeof Plotly !== 'undefined' && $('plot').data) {
    Plotly.relayout($('plot'), { width: null, height: null, autosize: true }).then(() => Plotly.Plots.resize($('plot')));
  }
}
window.addEventListener('beforeprint', preparePrint);
window.addEventListener('afterprint', endPrint);
window.preparePrint = preparePrint;

/* ---- start ---------------------------------------------------------------------------------- */
function init() {
  document.querySelectorAll('.ver').forEach((e) => { e.textContent = APP_VERSION; });
  $('app-version').textContent = APP_VERSION;
  $('app').classList.add('blurred');
  WINDOWS.forEach(([name], k) => $('window-sel').add(new Option(name, k, false, k === 1)));
  $('ch-boxes').innerHTML = CH_COLOURS.map((c, n) =>
    `<label class="chip" style="--c:${c}"><input type="checkbox" data-ch="${n}" checked><span>S${n}</span></label>`).join('');

  $('dev-list').addEventListener('click', (e) => { const b = e.target.closest('.dev'); if (b) selectDevice(b.dataset.serial); });
  $('window-sel').addEventListener('change', autoView);
  $('ymode-sel').addEventListener('change', autoView);
  $('autoy').addEventListener('change', () => { S.view.y = {}; renderPlot(); });
  document.querySelectorAll('#ch-boxes input, #show-t, #show-rh').forEach((cb) => cb.addEventListener('change', renderPlot));
  $('auto-btn').addEventListener('click', autoView);
  $('rec-btn').addEventListener('click', toggleRecording);
  $('export-btn').addEventListener('click', (e) => { e.stopPropagation(); $('export-menu').hidden = !$('export-menu').hidden; });
  document.addEventListener('click', () => { $('export-menu').hidden = true; });
  $('export-menu').addEventListener('click', (e) => { const b = e.target.closest('button[data-export]'); if (b) doExport(b.dataset.export); });
  $('theme-btn').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  $('settings-btn').addEventListener('click', () => openSettings(false));
  $('set-cancel').addEventListener('click', () => { $('settings').hidden = true; });
  // fill the dialog from the desktop dashboard's settings file (read in the browser, never uploaded)
  $('set-import').addEventListener('click', () => $('set-file').click());
  $('set-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!j.url || !j.token) throw new Error('no "url" or "token" in the file');
      $('set-url').value = j.url; $('set-token').value = j.token;
      if (j.serial) $('set-serial').value = j.last_device || j.serial;
      if (j.locations && typeof j.locations === 'object') {
        Object.assign(cfg.locations, j.locations);
        localStorage.setItem(KEY + 'locations', JSON.stringify(cfg.locations));
      }
      toast('Settings loaded from the file. Press "Save and connect".');
    } catch (err) { toast(`Could not read the settings file: ${err.message}`, true); }
  });
  $('set-forget').addEventListener('click', () => { forgetCfg(); cfg.url = ''; cfg.token = ''; $('set-url').value = ''; $('set-token').value = ''; toast('Connection settings removed from this browser.'); });
  $('settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    cfg.url = $('set-url').value.trim(); cfg.token = $('set-token').value.trim(); cfg.serial = $('set-serial').value.trim() || 'SNA-TEST01';
    saveCfg(cfg.url, cfg.token, cfg.serial, $('set-remember').checked);
    $('settings').hidden = true;
    if (S.loading) $('loading').hidden = false;
    if (!S.devices.length && !S.d.idx.length) S.serial = cfg.serial;
    loadState('Fetching data...');
    loadLog('Connection settings saved in this browser');
    poll();
  });
  $('loc-btn').addEventListener('click', () => {
    $('loc-serial').textContent = S.serial; $('loc-input').value = cfg.locations[S.serial] || '';
    $('loc-dlg').hidden = false; $('loc-input').focus();
  });
  $('loc-cancel').addEventListener('click', () => { $('loc-dlg').hidden = true; });
  $('loc-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('loc-input').value.trim();
    if (v) cfg.locations[S.serial] = v; else delete cfg.locations[S.serial];
    localStorage.setItem(KEY + 'locations', JSON.stringify(cfg.locations));
    $('loc-dlg').hidden = true; renderSidebar(); renderCards();
  });
  $('skip-btn').addEventListener('click', endLoading);
  $('retry-btn').addEventListener('click', () => { loadLog('Retry requested'); loadState('Fetching data...'); $('retry-btn').hidden = true; poll(); });
  setInterval(() => { renderCards(); renderSidebar(); }, 5000);
  // keep the plot the size of its panel when the cards above it change height
  new ResizeObserver(() => { if (typeof Plotly !== 'undefined' && $('plot').data) Plotly.Plots.resize($('plot')); }).observe(document.querySelector('.plot-panel'));

  applyTheme(cfg.theme);
  loadLog('Settings read from this browser');
  if (typeof Plotly === 'undefined') loadLog('Plot library did not load (no internet?)', 'err');
  if (cfg.url) {
    try { loadLog(`Web app host: ${new URL(cfg.url).host}`); } catch { loadLog('Web app URL is not valid', 'err'); }
  }
  loadLog(`Selected device: ${S.serial}`);
  poll();
}

document.addEventListener('DOMContentLoaded', init);

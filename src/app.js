import { buildRamp, rampInterpolator, HUES, MID, simulateCVD } from "./color.js";
import { computeBreaks, classify, makeFormatter } from "./scales.js";
import { parseTable, guessColumns, decodeText } from "./parse.js";
import { buildIndex, joinRows, resolve } from "./match.js";
import { SAMPLES } from "./samples.js";
import { LEGACY_CSV, LEGACY_TEXT, LEGACY_UNITS, hash } from "./legacy.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const SVG_TAGS = new Set(["svg", "path", "g", "text", "rect", "defs", "pattern", "linearGradient", "stop"]);
const el = (tag, attrs = {}, ...kids) => {
  const n = SVG_TAGS.has(tag)
    ? document.createElementNS("http://www.w3.org/2000/svg", tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.setAttribute("class", v);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "html") n.innerHTML = v;
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(kid));
  return n;
};

// ---------------------------------------------------------------- map defs
const MAPS = {
  "us-states": {
    label: "美国各州 US states",
    file: "data/us-states-10m.json", object: "states", outline: "nation",
    regions: "data/regions-us-states.json", idWidth: 2,
    projected: true, viewBox: [0, 0, 975, 610], keyHint: "州名 / 缩写，如 California、CA、加利福尼亚",
  },
  "us-counties": {
    label: "美国各县 US counties",
    file: "data/us-counties-10m.json", object: "counties", outline: "states",
    regions: "data/regions-us-counties.json", idWidth: 5,
    projected: true, viewBox: [0, 0, 975, 610], keyHint: "5 位 FIPS 或 “Dane, WI”",
  },
  world: {
    label: "世界各国 World",
    file: "data/world-countries-50m.json", object: "countries", outline: null,
    regions: "data/regions-world.json", idWidth: 3,
    projected: false, viewBox: [0, 0, 960, 500], keyHint: "国名 / ISO 代码，如 China、CN、CHN、中国",
  },
};
const PROJECTIONS = {
  equalEarth: { label: "等积 Equal Earth", fn: () => d3.geoEqualEarth() },
  naturalEarth: { label: "自然地球 Natural Earth", fn: () => d3.geoNaturalEarth1() },
  robinson: { label: "等距圆柱 Equirectangular", fn: () => d3.geoEquirectangular() },
  mercator: { label: "墨卡托 Mercator", fn: () => d3.geoMercator() },
};
const METHODS = {
  quantile: "分位数 Quantile",
  jenks: "自然断点 Jenks",
  equal: "等距 Equal interval",
  log: "对数 Log",
  diverging: "对称分位 Symmetric quantile",
  divergingEqual: "对称等距 Symmetric equal",
};

// ---------------------------------------------------------------- state
const DEFAULTS = {
  map: "us-states",
  raw: "",
  sample: "us-gdp",
  keyIndex: 0,
  valueIndex: 1,
  kind: "sequential",
  hue: "blue",
  hue2: "red",
  method: "quantile",
  bins: 5,
  continuous: false,
  reverse: false,
  center: 0,
  fmtStyle: "auto",
  decimals: "",
  unit: "",
  labels: "auto",
  cvd: "none",
  theme: "auto",
  projection: "equalEarth",
  hideAntarctica: true,
  title: "",
  subtitle: "",
  source: "",
  fileTitle: "", // title taken from an uploaded file name
};
let S = { ...DEFAULTS };
const geoCache = new Map();
let geo = null;      // { key, features, outline, index }
let view = null;     // derived render data
let selected = null;
let lastGood = null; // settings behind the map on screen

// What a sample says about its own data. It must not outlive that data.
const LABEL_FIELDS = ["title", "subtitle", "source", "unit", "fmtStyle", "decimals", "center"];
const sampleState = (key) => {
  const s = SAMPLES[key];
  return {
    sample: key, map: s.map, raw: s.csv, title: s.title, subtitle: s.subtitle || "", source: s.source || "",
    unit: s.unit || "", fmtStyle: s.fmtStyle || "auto", method: s.method || "quantile", kind: s.kind || "sequential",
    hue: s.hue || "blue", center: s.center ?? 0, decimals: s.decimals ?? "",
  };
};
/** The data is no longer the sample's: drop every label the visitor did not write. */
function dropSampleLabels() {
  if (SAMPLES[S.sample]) {
    const s = sampleState(S.sample);
    for (const f of LABEL_FIELDS) if (String(S[f]) === String(s[f])) S[f] = DEFAULTS[f];
    // A diverging scale only means something around the sample's own center.
    if (s.kind === "diverging" && S.kind === "diverging") { S.kind = "sequential"; S.method = "quantile"; }
  }
  S.sample = "";
}

// An untouched sample is stored by name only, so visitors get its current numbers.
const save = () => {
  const out = { ...S, v: 2 };
  delete out._autoCols;
  if (S.sample) {
    const s = sampleState(S.sample);
    delete out.raw;
    for (const f of LABEL_FIELDS) if (String(S[f]) === String(s[f])) delete out[f];
  }
  try { localStorage.setItem("datamap.v1", JSON.stringify(out)); } catch {}
};
/** Sessions saved before v2 hold the full sample text and its old labels. */
function migrate(j) {
  const key = j.raw ? LEGACY_CSV[hash(j.raw)] : j.sample;
  const own = !SAMPLES[key];
  for (const f of ["title", "subtitle", "source"]) if (LEGACY_TEXT.has(hash(j[f] || ""))) delete j[f];
  if (!own || !("title" in j)) {
    if (LEGACY_UNITS.includes(j.unit)) delete j.unit;
    for (const f of ["fmtStyle", "decimals", "center"]) delete j[f];
  }
  if (own) j.sample = "";
  else { j.sample = key; delete j.raw; }
  return j;
}
const load = () => {
  let j = null;
  try {
    j = JSON.parse(localStorage.getItem("datamap.v1") || "null");
    if (j && !j.v) j = migrate(j);
  } catch { j = null; }
  if (!j || typeof j !== "object") j = {};
  // Skip anything this version does not know, so a renamed option cannot blank the page.
  const allowed = {
    map: MAPS, projection: PROJECTIONS, method: METHODS, hue: HUES, hue2: HUES, sample: { ...SAMPLES, "": 1 },
    kind: { sequential: 1, diverging: 1 }, labels: { none: 1, auto: 1, value: 1 }, theme: { auto: 1, light: 1, dark: 1 },
    fmtStyle: { auto: 1, number: 1, compact: 1, percent: 1, currency: 1 }, cvd: { none: 1, protanopia: 1, deuteranopia: 1, tritanopia: 1 },
    bins: { 3: 1, 4: 1, 5: 1, 6: 1, 7: 1 },
  };
  for (const k of Object.keys(j)) {
    const ok = k in DEFAULTS && (allowed[k] ? Object.hasOwn(allowed[k], j[k])
      : ["keyIndex", "valueIndex"].includes(k) ? Number.isInteger(j[k]) && j[k] >= 0
      : ["center", "decimals"].includes(k) ? ["string", "number"].includes(typeof j[k]) // text box content
      : typeof j[k] === typeof DEFAULTS[k]);
    if (!ok) delete j[k];
  }
  const sample = j.sample ?? (j.raw ? "" : DEFAULTS.sample);
  S = { ...DEFAULTS, ...(sample ? sampleState(sample) : {}), ...j, sample };
  if (sample) S.raw = SAMPLES[sample].csv;
  if (!("keyIndex" in j)) S._autoCols = true;
};

const effMode = () =>
  S.theme === "auto" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : S.theme;

// ---------------------------------------------------------------- loading UI
// Basemaps are 250-750KB. On a slow link that is tens of seconds, so the wait
// needs a visible, progressing indicator or the map just looks frozen.
function showLoading(label) {
  const host = $("#mapWrap");
  hideLoading();
  $("#mapError")?.remove();
  host.append(el("div", { id: "loading", class: "loading" },
    el("div", { class: "spinner" }),
    el("div", { class: "loading-text" }, `正在加载${label}底图… Loading basemap…`),
    el("div", { class: "loading-bar" }, el("i", {})),
    el("div", { class: "loading-pct" }, "")));
}
function setLoadingProgress(pct) {
  const bar = $("#loading .loading-bar i"), out = $("#loading .loading-pct");
  if (!bar) return;
  if (pct == null) { bar.style.width = "100%"; bar.classList.add("indeterminate"); if (out) out.textContent = "…"; return; }
  bar.style.width = Math.round(pct * 100) + "%";
  if (out) out.textContent = Math.round(pct * 100) + "%";
}
const hideLoading = () => $("#loading")?.remove();
function showMapError(err, retry) {
  $("#mapWrap").append(el("div", { id: "mapError", class: "map-error" + (geo ? " over" : ""), role: "alert" },
    el("div", {}, `底图加载失败 Basemap failed to load (${err.message})`),
    geo ? el("div", {}, "仍显示原来的地图 Still showing the previous map") : null,
    el("button", { class: "btn", type: "button", onclick: () => { $("#mapError")?.remove(); retry(); } }, "重试 Retry")));
}

/** fetch + JSON parse with download progress when the server sends a length. */
async function fetchJSON(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const total = Number(res.headers.get("content-length")) || 0;
  if (!res.body || !total) { onProgress?.(null); return res.json(); }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(Math.min(1, got / total));
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return JSON.parse(new TextDecoder().decode(buf));
}

// ---------------------------------------------------------------- data load
const inflight = new Map();
function loadGeo(key) {
  if (!inflight.has(key)) inflight.set(key, fetchGeo(key).finally(() => inflight.delete(key)));
  return inflight.get(key);
}
async function fetchGeo(key) {
  const def = MAPS[key];
  const [topo, regions] = await Promise.all([
    fetchJSON(def.file, (pct) => { if (S.map === key) setLoadingProgress(pct); }),
    fetchJSON(def.regions),
  ]);
  const fc = topojson.feature(topo, topo.objects[def.object]);
  const outline = def.outline
    ? topojson.mesh(topo, topo.objects[def.outline], (a, b) => a !== b || def.outline === "nation")
    : null;
  const g = {
    key,
    features: fc.features.map((f) => ({ ...f, id: f.id == null ? "x-" + (f.properties?.name || "").toLowerCase().replace(/[^a-z]+/g, "-") : String(f.id) })),
    outline,
    index: buildIndex(regions, { idWidth: def.idWidth }),
    regions,
  };
  geoCache.set(key, g);
  return g;
}

/**
 * Load the basemap S.map asks for, then draw. Only the newest request may draw.
 * If it fails, `undo` puts the settings back to match the map still on screen.
 */
let showSeq = 0;
async function showMap({ undo, retry }) {
  const my = ++showSeq, key = S.map;
  if (!geoCache.has(key)) {
    setStatus("加载地图数据… Loading map data…", "");
    showLoading(MAPS[key].label);
    try { await loadGeo(key); } catch (err) {
      if (my !== showSeq) return;
      hideLoading();
      setStatus("", "");
      if (lastGood) undo();
      refresh();
      showMapError(err, retry);
      return;
    }
    if (my !== showSeq) return;
  }
  hideLoading();
  $("#mapError")?.remove();
  geo = geoCache.get(key);
  refresh();
}

function pickMap(key) {
  S.map = key; S._autoCols = true; selected = null; autoNote = "";
  return showMap({ undo: () => { S.map = lastGood.map; }, retry: () => pickMap(key) });
}
function pickSample(key) {
  if (!SAMPLES[key]) return;
  S = { ...S, ...sampleState(key), continuous: false, _autoCols: true };
  autoNote = ""; selected = null;
  $("#raw").value = S.raw;
  syncInputs();
  return showMap({ undo: () => { S = { ...lastGood }; $("#raw").value = S.raw; }, retry: () => pickSample(key) });
}

/**
 * Pasting state names while the world map is showing should just work: score the
 * key column against every basemap and switch if another one clearly wins.
 * Returns the winning map key, or null when the current one is fine.
 */
async function detectMap(parsed, keyIndex) {
  if (!parsed.rows.length) return null;
  const probe = parsed.rows.slice(0, 80).map((r) => r[keyIndex]).filter((k) => k != null && String(k).trim() !== "");
  if (probe.length < 3) return null;
  const score = async (key) => {
    if (geoCache.has(key)) indexCache.set(key, geoCache.get(key).index);
    else if (!indexCache.has(key)) {
      const def = MAPS[key];
      const regions = await fetchJSON(def.regions);
      indexCache.set(key, buildIndex(regions, { idWidth: def.idWidth }));
    }
    const idx = indexCache.get(key);
    // A county name shared by several states still says "this is the county map".
    const weight = { ambiguous: 0.65, none: 0, empty: 0 };
    return probe.reduce((sum, p) => sum + (weight[resolve(idx, p).how] ?? 1), 0) / probe.length;
  };
  const scores = {};
  for (const key of Object.keys(MAPS)) scores[key] = await score(key);
  const mine = scores[S.map];
  const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  // Only switch on a decisive win, so a partly-matching dataset is never yanked away.
  // When nothing fits the current map, a smaller share is decisive.
  if (best[0] !== S.map && best[1] >= (mine ? 0.6 : 0.3) && best[1] > mine + 0.25) return best[0];
  return null;
}
const indexCache = new Map();
let autoNote = "";

/** Paste / upload entry point: re-guess columns, auto-pick the basemap, re-render. */
async function onDataChanged() {
  if (S.sample && S.raw !== SAMPLES[S.sample].csv) dropSampleLabels();
  const { raw, map } = S;
  const parsed = parseTable(raw);
  const g = parsed.columns.length ? guessColumns(parsed) : { keyIndex: 0, valueIndex: 1 };
  S._autoCols = true;
  let target = null;
  try { target = await detectMap(parsed, g.keyIndex); } catch {}
  if (S.raw !== raw || S.map !== map) return; // newer data or another map won
  autoNote = target ? `已自动切换到 Switched to「${MAPS[target].label}」` : "";
  if (target) { S.map = target; selected = null; }
  return showMap({ undo: () => { S.map = lastGood.map; autoNote = ""; }, retry: onDataChanged });
}

// ---------------------------------------------------------------- pipeline
function compute() {
  const parsed = parseTable(S.raw);
  const cols = parsed.columns.length;
  let ki = Math.min(S.keyIndex, Math.max(0, cols - 1));
  let vi = Math.min(S.valueIndex, Math.max(0, cols - 1));
  if (S._autoCols && cols) {
    const g = guessColumns(parsed);
    ki = g.keyIndex; vi = g.valueIndex;
    S.keyIndex = ki; S.valueIndex = vi; S._autoCols = false;
  }
  const join = joinRows(geo.index, parsed.rows, ki, vi);
  const values = [...join.values.values()].filter(Number.isFinite);
  // "3.5%" is stored as 0.035; the center box stays in percent.
  const center = (+S.center || 0) / (join.percent ? 100 : 1);
  const symmetric = S.method === "diverging" || S.method === "divergingEqual";
  const { breaks, min, max, note } = computeBreaks(values, { method: S.method, n: +S.bins, center });
  const n = breaks.length - 1;
  const mode = effMode();
  if (S.kind === "diverging" && S.hue === S.hue2) S.hue2 = S.hue === "red" ? "blue" : "red";
  const colors = n > 0 ? buildRamp({ kind: S.kind, hue: S.hue, hue2: S.hue2, n, mode, reverse: S.reverse }) : [];
  const interp = rampInterpolator({ kind: S.kind, hue: S.hue, hue2: S.hue2, mode, reverse: S.reverse });
  const fmtOpts = {
    style: S.fmtStyle === "auto" && join.percent ? "percent" : S.fmtStyle,
    decimals: S.decimals === "" ? null : Math.min(6, Math.max(0, Math.trunc(+S.decimals) || 0)),
    values,
  };
  const fmt = makeFormatter({ ...fmtOpts, unit: S.unit });
  // Legend ticks drop the unit — it already sits in the legend title, and
  // repeating it on every tick makes adjacent labels collide.
  const fmtTick = makeFormatter({ ...fmtOpts, tick: true });

  // Continuous diverging runs the same distance either side of the center.
  const span = Math.max(Math.abs(max - center), Math.abs(min - center)) || 1;
  const [lo, hi] = S.kind === "diverging" ? [center - span, center + span] : [min, max];
  // An even number of classes has no middle one for values exactly on the center.
  const centerColor = S.kind === "diverging" && symmetric && n % 2 === 0 && values.includes(center) ? MID[mode] : null;

  const colorOf = (v) => {
    if (!Number.isFinite(v)) return null;
    if (S.continuous) return interp(hi === lo ? 0.5 : (v - lo) / (hi - lo));
    if (centerColor && v === center) return centerColor;
    return colors[classify(v, breaks, symmetric ? center : null)];
  };

  view = { parsed, join, values, breaks, colors, interp, fmt, fmtTick, min, max, lo, hi, center, centerColor, note, colorOf, mode };
}

// ---------------------------------------------------------------- render map
const cvd = (hex) => (S.cvd === "none" ? hex : simulateCVD(hex, S.cvd));

/** Labels are 9 units, or larger when a small screen would shrink them under 8px. */
const labelSize = () => {
  const w = $("#mapWrap").clientWidth - 20;
  return w > 0 ? Math.min(24, Math.max(9, (8 * MAPS[S.map].viewBox[2]) / w)) : 9;
};
let drawnLabelSize = 9;

function renderMap() {
  drawnLabelSize = labelSize();
  const svg = drawMap({ size: drawnLabelSize, paint: cvd });
  $("#mapWrap").replaceChildren(svg);
  wireMapEvents(svg);
}

/** Build the map. Exports call this with true colors and the standard label size. */
function drawMap({ size, paint }) {
  const def = MAPS[S.map];
  const [, , VW, VH] = def.viewBox;
  const svg = el("svg", { id: "map", viewBox: `0 0 ${VW} ${VH}`, role: "img", preserveAspectRatio: "xMidYMid meet" });
  svg.setAttribute("aria-label", (S.title || "数据地图 DataMap") + ": " + describeForSR());

  let path, feats = geo.features;
  if (def.projected) {
    path = d3.geoPath();
  } else {
    if (S.hideAntarctica) feats = feats.filter((f) => f.id !== "010");
    const proj = PROJECTIONS[S.projection].fn();
    proj.fitExtent([[8, 8], [VW - 8, VH - 8]], { type: "FeatureCollection", features: feats });
    path = d3.geoPath(proj);
    svg.append(el("path", { class: "sphere", d: path({ type: "Sphere" }) }));
  }

  const g = el("g", { class: "regions" });
  let na = paint(getCss("--nodata"));
  // The neutral class of a diverging scale is nearly the no-data grey, so hatch no-data.
  if (S.kind === "diverging") {
    svg.prepend(el("defs", {}, el("pattern", { id: "nodata", width: 5, height: 5, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" },
      el("rect", { width: 5, height: 5, fill: na }), el("rect", { width: 1.2, height: 5, fill: paint(getCss("--hatch")) }))));
    na = "url(#nodata)";
  }
  for (const f of feats) {
    const v = view.join.values.get(f.id);
    const c = view.colorOf(v);
    const p = el("path", {
      class: "region hit" + (selected === f.id ? " sel" : ""),
      d: path(f) || "",
      fill: c ? paint(c) : na,
      "data-id": f.id,
    });
    p.__f = f;
    g.append(p);
  }
  svg.append(g);
  if (geo.outline) svg.append(el("path", { class: "outline", d: path(geo.outline) }));

  // Selective direct labels: only where the shape holds the text AND nothing is
  // already there. Biggest shapes claim their label first.
  if (S.labels !== "none") {
    const lg = el("g", { class: "labels" });
    const placed = [];
    const overlaps = (a) => placed.some((b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0);
    const cands = [];
    for (const f of feats) {
      const v = view.join.values.get(f.id);
      if (S.labels === "value" && !Number.isFinite(v)) continue;
      const short = shortLabel(geo.index.byId.get(f.id), f);
      if (!short) continue;
      const b = path.bounds(f);
      const w = b[1][0] - b[0][0], h = b[1][1] - b[0][1];
      if (!Number.isFinite(w)) continue;
      // Real projected ink, not the bounding box: a scattered archipelago
      // (Micronesia, French Polynesia) has a huge box and almost no landmass.
      cands.push({ f, v, short, w, h, area: Math.abs(path.area(f)) });
    }
    cands.sort((a, b) => b.area - a.area);
    for (const c of cands) {
      const text = S.labels === "value" ? view.fmt(c.v) : c.short;
      const tw = text.length * size * 0.578 + 4, th = size + 2;
      if (c.w < tw || c.h < th || c.area < tw * th * 0.6) continue;
      const [cx, cy] = path.centroid(c.f);
      if (!Number.isFinite(cx)) continue;
      const box = { x0: cx - tw / 2 - 1, x1: cx + tw / 2 + 1, y0: cy - th / 2 - 1, y1: cy + th / 2 + 1 };
      if (overlaps(box)) continue;
      placed.push(box);
      lg.append(el("text", { class: "lbl", x: cx.toFixed(1), y: (cy + size / 3).toFixed(1), style: `font-size:${size.toFixed(1)}px` }, text));
    }
    svg.append(lg);
  }

  return svg;
}

function shortLabel(region, f) {
  // 3,142 counties have no useful short form — only a handful would survive the
  // collision pass anyway, and those few read as arbitrary.
  if (S.map === "us-counties" && S.labels !== "value") return "";
  if (!region) return f.properties?.name || "";
  if (S.map === "us-states") {
    const ab = region.aliases.find((a) => /^[A-Z]{2}$/.test(a));
    return ab || region.name;
  }
  return region.iso2 || region.name;
}

function describeForSR() {
  const n = view.values.length;
  return `${n} 个地区着色，范围 ${view.fmt(view.min)} 至 ${view.fmt(view.max)} / ${n} regions colored, ${view.fmt(view.min)} to ${view.fmt(view.max)}`;
}

// ---------------------------------------------------------------- tooltip
const tip = el("div", { class: "tooltip", role: "status" });
document.body.append(tip);
function showTip(f, ev) {
  const v = view.join.values.get(f.id);
  const r = geo.index.byId.get(f.id);
  const name = r ? r.name : f.properties?.name || f.id;
  const zh = r && r.zh && r.zh !== name ? r.zh : "";
  const c = view.colorOf(v);
  const rank = rankOf(f.id);
  tip.replaceChildren(
    el("div", { class: "t-name" }, (zh ? zh + " · " : "") + name),
    el("div", { class: "t-val" },
      el("i", { class: "t-chip", style: `background:${cvd(c || getCss("--nodata"))}` }),
      Number.isFinite(v) ? view.fmt(v) : "无数据 no data"),
    rank ? el("div", { class: "t-meta" }, `第 ${rank.i} / ${rank.n} 位 Rank`) : null
  );
  tip.style.opacity = "1";
  moveTip(ev);
}
function moveTip(ev) {
  const pad = 14;
  const r = tip.getBoundingClientRect();
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if (x + r.width > innerWidth - 8) x = ev.clientX - r.width - pad;
  if (y + r.height > innerHeight - 8) y = ev.clientY - r.height - pad;
  tip.style.left = Math.max(8, x) + "px";
  tip.style.top = Math.max(8, y) + "px";
}
const hideTip = () => { tip.style.opacity = "0"; };

function rankOf(id) {
  const v = view.join.values.get(id);
  if (!Number.isFinite(v)) return null;
  const sorted = view.values.slice().sort((a, b) => b - a);
  return { i: sorted.indexOf(v) + 1, n: sorted.length };
}

function wireMapEvents(svg) {
  svg.addEventListener("pointerover", (e) => {
    const p = e.target.closest?.(".region");
    if (p && p.__f) showTip(p.__f, e);
  });
  svg.addEventListener("pointermove", (e) => { if (tip.style.opacity === "1") moveTip(e); });
  // A finger leaves the map on every tap; keep the readout until the next tap or scroll.
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") hideTip(); });
  svg.addEventListener("click", (e) => {
    const p = e.target.closest?.(".region");
    selected = !p || selected === p.dataset.id ? null : p.dataset.id;
    $$(".region", svg).forEach((n) => n.classList.toggle("sel", n.dataset.id === selected));
    if (selected) { showTip(p.__f, e); highlightRow(selected); }
    else if (!p || e.pointerType === "touch") hideTip();
  });
}
addEventListener("scroll", () => hideTip(), { passive: true });
addEventListener("pointerdown", (e) => { if (!e.target.closest?.("#map")) hideTip(); });

// ---------------------------------------------------------------- legend
function renderLegend() {
  const host = $("#legend");
  const { breaks, colors, fmtTick: fmt } = view;
  const kids = [];
  const title = el("div", { class: "legend-title" }, S.unit ? `图例 Legend · ${S.unit}` : "图例 Legend");

  if (!view.values.length) {
    host.replaceChildren(el("div", { class: "lg-na" }, el("i", {}), "尚无数据 — 粘贴或选择一个示例数据集 / No data yet: paste some or pick a sample"));
    return;
  }
  if (S.continuous) {
    const stops = Array.from({ length: 24 }, (_, i) => cvd(view.interp(i / 23)));
    kids.push(el("div", {},
      title,
      el("div", { class: "lg-cont", style: `background:linear-gradient(90deg,${stops.join(",")})` }),
      el("div", { class: "lg-cont-labels" }, legendEnds().map((v) => el("span", {}, fmt(v))))
    ));
  } else {
    const bins = el("div", { class: "lg-bins" });
    const w = binWidth(breaks.map(fmt), 10.5);
    // Zero-width leading cell so the scale's lower bound is labelled too.
    if (breaks[0] < breaks[1]) bins.append(el("div", { class: "lg-bin start" }, el("i", { style: "width:0;margin-right:2px" }), el("span", {}, fmt(breaks[0]))));
    for (let i = 0; i < colors.length; i++) {
      bins.append(el("div", { class: "lg-bin" + (i === 0 ? " first" : "") + (i === colors.length - 1 ? " last" : "") },
        el("i", { style: `background:${cvd(colors[i])};width:${w}px;margin-right:2px` }),
        el("span", {}, fmt(breaks[i + 1]))
      ));
    }
    kids.push(el("div", {}, title, bins));
  }
  if (view.centerColor && !S.continuous) kids.push(el("div", { class: "lg-na" }, el("i", { style: `background:${cvd(view.centerColor)}` }), centerNote()));
  const missing = missingCount();
  if (missing) kids.push(el("div", { class: "lg-na" }, el("i", { class: S.kind === "diverging" ? "hatch" : "" }), `无数据 No data ${missing}`));
  if (view.note) kids.push(el("div", { class: "lg-na" }, view.note));
  host.replaceChildren(...kids);
  thinTicks();
}

/** On a narrow screen, hide ticks that would touch a neighbour. The two ends always stay. */
function thinTicks() {
  const spans = $$("#legend .lg-bin span");
  const box = (n) => { const g = document.createRange(); g.selectNodeContents(n); return g.getBoundingClientRect(); };
  const shown = [];
  for (const n of [spans.at(-1), ...spans.slice(0, -1)].filter(Boolean)) {
    const b = box(n), hit = shown.some((o) => b.left < o.right + 3 && b.right > o.left - 3);
    n.style.visibility = hit ? "hidden" : "";
    if (!hit) shown.push(b);
  }
}

const ruler = document.createElement("canvas").getContext("2d");
const textWidth = (t, px, weight = 400) => {
  ruler.font = `${weight} ${px}px ${getComputedStyle(document.body).fontFamily}`;
  return ruler.measureText(t).width;
};
/** Cell width that keeps neighbouring ticks apart. The first tick starts at the edge, the rest are centered. */
const binWidth = (ticks, px) => {
  const w = ticks.map((t) => textWidth(t, px));
  return Math.ceil(Math.max(46, ...w.slice(1).map((x, i) => (i ? w[i] / 2 : w[0]) + x / 2 + 6)));
};
const legendEnds = () => (S.kind === "diverging" ? [view.lo, view.center, view.hi] : [view.lo, view.hi]);
const centerNote = () => `等于中心值 At center ${view.fmtTick(view.center)}`;
const missingCount = () => geo.features.filter((f) => !Number.isFinite(view.join.values.get(f.id))).length;

// ---------------------------------------------------------------- tiles
function renderTiles() {
  const host = $("#tiles");
  const vals = view.values;
  if (!vals.length) { host.replaceChildren(); return; }
  const sorted = vals.slice().sort((a, b) => a - b);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  const topId = [...view.join.values.entries()].filter(([, v]) => Number.isFinite(v)).sort((a, b) => b[1] - a[1])[0];
  const botId = [...view.join.values.entries()].filter(([, v]) => Number.isFinite(v)).sort((a, b) => a[1] - b[1])[0];
  const nm = (id) => { const r = geo.index.byId.get(id); return r ? (r.zh || r.name) : id; };
  const tile = (k, v, sub) => el("dl", { class: "tile" }, el("dt", {}, k), el("dd", {}, v, sub ? el("small", {}, sub) : null));
  host.replaceChildren(
    tile("覆盖 Coverage", `${vals.length}`, `共 ${geo.features.length} 个地区 regions`),
    tile("最高 Max", view.fmt(view.max), topId ? nm(topId[0]) : ""),
    tile("最低 Min", view.fmt(view.min), botId ? nm(botId[0]) : ""),
    tile("中位数 Median", view.fmt(med), ""),
    // Mean, not sum: a total is meaningless for rates, ages and per-capita figures.
    tile("平均 Mean", view.fmt(mean), "")
  );
}

// ---------------------------------------------------------------- table view
let sortKey = "value", sortDir = -1;
function renderTable() {
  const host = $("#tableHost");
  const rows = [...view.join.values.entries()].map(([id, v]) => {
    const r = geo.index.byId.get(id);
    return { id, name: r ? r.name : id, zh: r ? r.zh : "", value: v, color: view.colorOf(v), raw: view.join.labels.get(id) };
  });
  rows.sort((a, b) => {
    if (sortKey === "name") return sortDir * a.name.localeCompare(b.name);
    const av = Number.isFinite(a.value) ? a.value : -Infinity, bv = Number.isFinite(b.value) ? b.value : -Infinity;
    return sortDir * (av - bv);
  });
  const th = (key, label, cls = "") =>
    el("th", { class: cls, "aria-sort": sortKey === key ? (sortDir > 0 ? "ascending" : "descending") : "none" },
      el("button", { type: "button", "data-sort": key,
        onclick: () => {
          if (sortKey === key) sortDir *= -1; else { sortKey = key; sortDir = key === "name" ? 1 : -1; }
          renderTable();
          $(`[data-sort="${key}"]`).focus({ preventScroll: true });
        } },
        label + (sortKey === key ? (sortDir > 0 ? " ↑" : " ↓") : "")));
  const pick = (id) => { selected = id; renderMap(); };
  // One tab stop for all rows: arrows move between them, Enter selects.
  const onKey = (e) => {
    const tr = e.target.closest("tbody tr");
    if (!tr) return;
    const next = { ArrowDown: tr.nextElementSibling, ArrowUp: tr.previousElementSibling }[e.key];
    if (next) { e.preventDefault(); tr.tabIndex = -1; next.tabIndex = 0; next.focus(); }
    else if (e.key === "Enter") pick(tr.dataset.id);
  };

  const table = el("table", { class: "data" },
    el("thead", {}, el("tr", {}, el("th", { class: "num" }, "#"), th("name", "地区 Region"), th("value", "数值 Value", "num"))),
    el("tbody", { onkeydown: onKey }, rows.map((r, i) =>
      el("tr", { "data-id": r.id, tabindex: i ? "-1" : "0", onclick: () => pick(r.id) },
        el("td", { class: "rank" }, String(i + 1)),
        el("td", {}, el("i", { class: "chip", style: `background:${cvd(r.color || getCss("--nodata"))}` }), (r.zh ? r.zh + " · " : "") + r.name),
        el("td", { class: "num" }, view.fmt(r.value))
      ))
    )
  );
  const kids = [el("div", { class: "tw" }, table)];
  const un = view.join.unmatched;
  if (un.length) {
    kids.push(el("div", { class: "unmatched" },
      el("div", { style: "margin-bottom:5px" }, `⚠ ${un.length} 行未能匹配到地区（已跳过）/ rows not matched (skipped):`),
      ...[...new Set(un)].slice(0, 60).map((u) => el("code", {}, u)),
      un.length > 60 ? el("span", {}, ` …等 ${un.length} 行 rows`) : null,
      view.join.ambiguous.length ? el("div", { style: "margin-top:5px" }, `其中 ${view.join.ambiguous.length} 行的名称对应不止一个地区，请写全名（县名加州名）或用代码 / fit more than one place: write the full name (county plus state) or a code`) : null
    ));
  }
  const bad = view.join.invalid;
  if (bad.length) {
    kids.push(el("div", { class: "unmatched" },
      el("div", { style: "margin-bottom:5px" }, `⚠ ${bad.length} 行的数值无法识别（按无数据处理）/ values not readable (shown as no data):`),
      ...bad.slice(0, 60).map((u) => el("code", {}, u))));
  }
  host.replaceChildren(...kids);
  $("#tableCount").textContent = `${rows.length} 行 rows` + (un.length ? ` · ${un.length} 未匹配 unmatched` : "");
}
function highlightRow(id) {
  const tv = $("#tableView");
  const tr = $(`tr[data-id="${CSS.escape(id)}"]`);
  if (!tr) return;
  tv.open = true;
  // Scroll inside the table only; the page stays on the map.
  const box = tr.closest(".tw");
  box.scrollTop = tr.offsetTop - (box.clientHeight - tr.offsetHeight) / 2;
  tr.animate([{ background: getCss("--grid") }, { background: "transparent" }], { duration: 1200 });
}

// ---------------------------------------------------------------- export
/** The map with its title, legend and source, as one standalone SVG. */
function serializeSVG() {
  const [, , W, H] = MAPS[S.map].viewBox;
  const X = 20, ink = getCss("--text-primary"), ink2 = getCss("--text-secondary"), muted = getCss("--muted"), surface = getCss("--surface-1"), axis = getCss("--axis");
  const font = getComputedStyle(document.body).fontFamily.replace(/"/g, "'");
  const root = el("svg", { width: W, role: "img" });
  let y = 14;
  const text = (t, x, ty, px, fill, { weight = 400, anchor = "start" } = {}) =>
    root.append(el("text", { x: x.toFixed(1), y: ty.toFixed(1), "font-size": px, "font-weight": weight, fill, "text-anchor": anchor }, t));
  // Wrap at spaces, or between any two Chinese characters.
  const para = (t, px, fill, weight) => {
    let line = "";
    const flush = () => { if (line.trim()) { y += px * 1.35; text(line.trim(), X, y - px * 0.3, px, fill, { weight }); } line = ""; };
    for (const w of t.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+\s*|\s+/gu) || []) {
      if (line && textWidth(line + w.trimEnd(), px, weight) > W - 2 * X) flush();
      line += w;
    }
    flush();
  };
  para(S.title, 22, ink, 650);
  para(S.subtitle, 13, ink2, 400);

  const map = drawMap({ size: 9, paint: (c) => c });
  root.setAttribute("aria-label", map.getAttribute("aria-label"));
  root.append(el("g", { transform: `translate(0 ${(y + 4).toFixed(1)})` }, [...map.childNodes]));
  y += H + 10;

  if (view.values.length) {
    const { breaks, colors, fmtTick } = view;
    y += 14;
    text(S.unit ? `图例 Legend · ${S.unit}` : "图例 Legend", X, y, 12, ink2);
    y += 8;
    let x = X;
    if (S.continuous) {
      const stops = Array.from({ length: 24 }, (_, i) => el("stop", { offset: i / 23, "stop-color": view.interp(i / 23) }));
      const ends = legendEnds(), w = 300;
      root.append(el("defs", {}, el("linearGradient", { id: "ramp" }, stops)), el("rect", { x, y, width: w, height: 12, rx: 3, fill: "url(#ramp)" }));
      ends.forEach((v, i) => text(fmtTick(v), x + (w * i) / (ends.length - 1), y + 25, 11, muted, { anchor: i === 0 ? "start" : i === ends.length - 1 ? "end" : "middle" }));
      x += w + 30;
    } else {
      const ticks = breaks.map(fmtTick);
      const w = Math.min((W - 2 * X - 170) / colors.length, binWidth(ticks, 11));
      colors.forEach((c, i) => root.append(el("rect", { x: x + i * w, y, width: w - 2, height: 12, rx: 2, fill: c })));
      ticks.forEach((t, i) => {
        if (i === 0 && breaks[0] === breaks[1]) return;
        text(t, x + i * w - 1, y + 25, 11, muted, { anchor: i ? "middle" : "start" });
      });
      x += colors.length * w + 30;
    }
    const chip = (fill, t) => {
      const w = 20 + textWidth(t, 12) + 18;
      if (x + w > W) { x = X; y += 34; }
      root.append(el("rect", { x, y, width: 14, height: 12, rx: 3, fill, stroke: axis, "stroke-width": 0.6 }));
      text(t, x + 20, y + 10.5, 12, muted);
      x += w;
    };
    if (view.centerColor && !S.continuous) chip(view.centerColor, centerNote());
    const missing = missingCount();
    if (missing) chip(S.kind === "diverging" ? "url(#nodata)" : getCss("--nodata"), `无数据 No data ${missing}`);
    y += 32;
  }
  if (S.source.trim()) { y += 4; para("来源 Source: " + S.source, 11.5, muted, 400); }
  const h = Math.ceil(y + 14);
  root.setAttribute("height", h);
  root.setAttribute("viewBox", `0 0 ${W} ${h}`);
  // Plain values, no CSS variables: Illustrator and Inkscape ignore those.
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = `text{font-family:${font}}
  .region{stroke:${surface};stroke-width:.6px;stroke-linejoin:round}
  .outline{fill:none;stroke:${axis};stroke-width:.7px}
  .sphere{fill:${getCss("--ocean")};stroke:${axis};stroke-width:.7px}
  text.lbl{font-weight:600;fill:${ink};paint-order:stroke;stroke:${surface};stroke-width:2.4px;text-anchor:middle}`;
  root.prepend(style, el("rect", { width: W, height: h, fill: surface }));
  return { text: new XMLSerializer().serializeToString(root), w: W, h };
}
function download(blob, name) {
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const slug = () => (S.title || "datamap").replace(/[\\/:*?"<>|]/g, "").trim().slice(0, 60) || "datamap";

function exportSVG() {
  if (!view) return;
  const { text } = serializeSVG();
  download(new Blob([text], { type: "image/svg+xml;charset=utf-8" }), slug() + ".svg");
}
function exportPNG(scale = 2) {
  if (!view) return;
  const { text, w, h } = serializeSVG();
  const img = new Image();
  img.onload = () => {
    const c = el("canvas");
    c.width = w * scale; c.height = h * scale;
    const ctx = c.getContext("2d");
    ctx.fillStyle = getCss("--surface-1");
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    c.toBlob((b) => download(b, slug() + ".png"), "image/png");
  };
  img.onerror = () => setStatus("PNG 导出失败，请改用 SVG", "warn");
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(text);
}
function exportCSV() {
  if (!view) return;
  const rows = [...view.join.values.entries()].map(([id, v]) => {
    const r = geo.index.byId.get(id);
    return [id, r ? r.name : id, r ? r.zh : "", Number.isFinite(v) ? v : ""];
  }).sort((a, b) => (a[3] === "") - (b[3] === "") || b[3] - a[3]);
  const esc = (s) => (/[",\n]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s));
  const csv = "﻿" + ["id,name,name_zh,value", ...rows.map((r) => r.map(esc).join(","))].join("\n");
  download(new Blob([csv], { type: "text/csv;charset=utf-8" }), slug() + ".csv");
}

// ---------------------------------------------------------------- helpers
const getCss = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function setStatus(msg, cls = "") {
  const n = $("#status");
  n.replaceChildren(el("div", { class: cls }, msg));
}

// ---------------------------------------------------------------- panel UI
function buildPanel() {
  const p = $("#panel");
  const opt = (v, l, sel) => el("option", { value: v, selected: sel === v }, l);
  // Tie each label to its control; button groups get the label as their name.
  const field = (label, ctl) => {
    const native = /^(select|input|textarea)$/i.test(ctl.tagName);
    if (!native) { ctl.setAttribute("role", "group"); ctl.setAttribute("aria-label", label); }
    return el("div", { class: "field" }, el("label", native ? { for: ctl.id } : {}, label), ctl);
  };
  const group = (title, ...kids) => el("section", { class: "group" }, el("h2", {}, title), ...kids);

  // --- map ---
  const mapSel = el("select", { id: "mapSel", onchange: (e) => pickMap(e.target.value) },
    ...Object.entries(MAPS).map(([k, m]) => opt(k, m.label, S.map)));
  const projSel = el("select", { id: "projSel", onchange: (e) => { S.projection = e.target.value; refresh(); } },
    ...Object.entries(PROJECTIONS).map(([k, m]) => opt(k, m.label, S.projection)));
  const antCheck = el("label", { class: "check" },
    el("input", { type: "checkbox", id: "antCheck", checked: S.hideAntarctica, onchange: (e) => { S.hideAntarctica = e.target.checked; refresh(); } }),
    "隐藏南极洲 Hide Antarctica");
  const worldOnly = el("div", { id: "worldOnly" }, field("投影 Projection", projSel), antCheck);

  // --- data ---
  const sampleSel = el("select", {
    id: "sampleSel",
    onchange: (e) => pickSample(e.target.value),
  }, opt("", "— 选择示例 Sample —", ""), ...Object.entries(SAMPLES).map(([k, s]) => opt(k, s.label, S.sample)));

  const raw = el("textarea", {
    id: "raw", spellcheck: "false", placeholder: "地区,数值\nCalifornia,3987\nTexas,2664\n德克萨斯,2664\n\n支持逗号 / 制表符 / 分号；可直接从 Excel 粘贴",
    oninput: debounce(() => { S.raw = $("#raw").value; onDataChanged(); }, 350),
  });
  raw.value = S.raw;

  const fileBtn = el("input", { type: "file", id: "file", accept: ".csv,.tsv,.txt", style: "display:none",
    onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      S.raw = decodeText(await f.arrayBuffer());
      $("#raw").value = S.raw;
      e.target.value = ""; // the same file can be picked again
      if (S.sample && S.raw !== SAMPLES[S.sample].csv) dropSampleLabels();
      if (!S.sample && (!S.title || S.title === S.fileTitle)) S.title = S.fileTitle = f.name.replace(/\.[^.]+$/, "");
      syncInputs();
      onDataChanged();
    } });

  const keySel = el("select", { id: "keySel", onchange: (e) => { S.keyIndex = +e.target.value; refresh(); } });
  const valSel = el("select", { id: "valSel", onchange: (e) => { S.valueIndex = +e.target.value; refresh(); } });

  // --- color ---
  const kindSeg = el("div", { class: "seg" },
    ...[["sequential", "顺序 Sequential"], ["diverging", "发散 Diverging"]].map(([k, l]) =>
      el("button", { type: "button", "data-k": k, "aria-pressed": String(S.kind === k),
        onclick: () => { S.kind = k; if (k === "diverging" && S.method !== "diverging") S.method = "diverging"; if (k === "sequential" && S.method === "diverging") S.method = "quantile"; syncInputs(); refresh(); } }, l)));

  const hueRow = (which) => el("div", { class: "swatches", "data-hue": which },
    ...Object.entries(HUES).map(([k]) => {
      return el("button", { class: "swatch", type: "button", "data-hue-key": k, title: HUES[k].label, "aria-label": HUES[k].label,
        onclick: () => { S[which] = k; refresh(); } });
    }));

  const methodSel = el("select", { id: "methodSel", onchange: (e) => { S.method = e.target.value; refresh(); } });
  const binsInput = el("input", { id: "binsInput", type: "range", min: "3", max: "7", step: "1", value: S.bins,
    oninput: (e) => { S.bins = +e.target.value; $("#binsOut").textContent = S.bins; refresh(); } });
  const contCheck = el("label", { class: "check" },
    el("input", { type: "checkbox", id: "contCheck", checked: S.continuous, onchange: (e) => { S.continuous = e.target.checked; syncInputs(); refresh(); } }),
    "连续色阶 Continuous");
  const revCheck = el("label", { class: "check" },
    el("input", { type: "checkbox", id: "revCheck", checked: S.reverse, onchange: (e) => { S.reverse = e.target.checked; refresh(); } }),
    "反转 Reverse");
  const centerInput = el("input", { type: "number", id: "centerInput", value: S.center, step: "any",
    oninput: debounce((e) => { S.center = e.target.value; refresh(); }, 300) });

  // --- display ---
  const fmtSel = el("select", { id: "fmtSel", onchange: (e) => { S.fmtStyle = e.target.value; refresh(); } },
    ...[["auto", "自动 Auto"], ["number", "整数 Number"], ["compact", "紧凑 Compact 1.2M"], ["percent", "百分比 Percent %"], ["currency", "货币 Currency $"]].map(([v, l]) => opt(v, l, S.fmtStyle)));
  const decInput = el("input", { id: "decInput", type: "number", min: "0", max: "6", placeholder: "自动 Auto", value: S.decimals,
    oninput: debounce((e) => { S.decimals = e.target.value; refresh(); }, 250) });
  const unitInput = el("input", { id: "unitInput", type: "text", placeholder: "如 亿美元 / people", value: S.unit,
    oninput: debounce((e) => { S.unit = e.target.value; refresh(); }, 250) });
  const labelSel = el("select", { id: "labelSel", onchange: (e) => { S.labels = e.target.value; refresh(); } },
    ...[["none", "不显示 None"], ["auto", "地区名 Region"], ["value", "数值 Value"]].map(([v, l]) => opt(v, l, S.labels)));
  const cvdSel = el("select", { id: "cvdSel", onchange: (e) => { S.cvd = e.target.value; refresh(); } },
    ...[["none", "正常视觉 Normal"], ["protanopia", "红色盲 Protanopia"], ["deuteranopia", "绿色盲 Deuteranopia"], ["tritanopia", "蓝色盲 Tritanopia"]].map(([v, l]) => opt(v, l, S.cvd)));
  const themeSeg = el("div", { class: "seg" },
    ...[["auto", "跟随系统 System"], ["light", "浅色 Light"], ["dark", "深色 Dark"]].map(([k, l]) =>
      el("button", { type: "button", "data-t": k, "aria-pressed": String(S.theme === k),
        onclick: () => { S.theme = k; applyTheme(); refresh(); } }, l)));

  p.replaceChildren(
    el("div", { class: "brand" }, el("h1", {}, "DataMap 数据地图")),

    group("地图 Map", field("底图 Basemap", mapSel), worldOnly),

    group("数据 Data",
      field("示例数据 Samples", sampleSel),
      field("粘贴数据 Paste", raw),
      el("div", { class: "btn-row" },
        el("button", { class: "btn", type: "button", onclick: () => $("#file").click() }, "上传文件 Upload"),
        el("button", { class: "btn ghost", type: "button", onclick: clearData }, "清空 Clear"),
        fileBtn),
      el("div", { class: "row", style: "margin-top:10px" },
        field("地区列 Region", keySel),
        field("数值列 Value", valSel)),
      el("p", { class: "hint", id: "keyHint" }),
      el("div", { class: "status", id: "status" })),

    group("配色 Color",
      field("类型 Type", kindSeg),
      field("主色 Hue", hueRow("hue")),
      el("div", { id: "hue2Field" }, field("对侧色 Second hue", hueRow("hue2")), field("中心值 Center", centerInput)),
      field("分级方式 Method", methodSel),
      el("div", { id: "binsField" }, el("div", { class: "field" }, el("label", { for: "binsInput" }, "级数 Classes: ", el("b", { id: "binsOut" }, String(S.bins))), binsInput)),
      contCheck, revCheck),

    group("显示 Display",
      field("数值格式 Format", fmtSel),
      el("div", { class: "row" }, field("小数位 Decimals", decInput), field("单位 Unit", unitInput)),
      field("地图标签 Labels", labelSel),
      field("色觉模拟 CVD preview", cvdSel),
      field("主题 Theme", themeSeg))
  );
  syncInputs();
}

function clearData() {
  for (const f of LABEL_FIELDS) S[f] = DEFAULTS[f];
  S.raw = ""; S.sample = ""; S.fileTitle = ""; autoNote = ""; selected = null;
  $("#raw").value = "";
  refresh();
}

// Controls that simply mirror one setting.
const MIRROR = { mapSel: "map", sampleSel: "sample", projSel: "projection", fmtSel: "fmtStyle", decInput: "decimals", unitInput: "unit", centerInput: "center", labelSel: "labels", cvdSel: "cvd", chartTitle: "title", chartSub: "subtitle", sourceInput: "source" };
const MIRROR_CHECK = { contCheck: "continuous", revCheck: "reverse", antCheck: "hideAntarctica" };

/** Title, subtitle and source wrap instead of running off a phone screen. */
function fitText() {
  for (const n of $$("textarea.line")) { n.style.height = "auto"; n.style.height = n.scrollHeight + 2 + "px"; }
}

function syncInputs() {
  const p = $("#panel");
  if (!p) return;
  $("#worldOnly").style.display = S.map === "world" ? "" : "none";
  $("#hue2Field").style.display = S.kind === "diverging" ? "" : "none";
  $("#binsField").style.display = S.continuous ? "none" : "";
  $("#keyHint").textContent = MAPS[S.map].keyHint;
  $$("[data-k]", p).forEach((b) => b.setAttribute("aria-pressed", String(S.kind === b.dataset.k)));
  $$("[data-t]", p).forEach((b) => b.setAttribute("aria-pressed", String(S.theme === b.dataset.t)));
  const mode = effMode();
  for (const b of $$(".swatch", p)) {
    const which = b.parentElement.dataset.hue, k = b.dataset.hueKey;
    b.setAttribute("aria-pressed", String(S[which] === k));
    // Both ends of a diverging scale in one color would hide the sign.
    b.disabled = S.kind === "diverging" && S[which === "hue" ? "hue2" : "hue"] === k;
    if (b.dataset.mode !== mode) {
      b.dataset.mode = mode;
      b.replaceChildren(...buildRamp({ kind: "sequential", hue: k, n: 4, mode }).map((c) => el("i", { style: `width:25%;background:${c}` })));
    }
  }

  const ms = $("#methodSel");
  const allowed = S.kind === "diverging"
    ? ["diverging", "divergingEqual", "quantile", "jenks", "equal"]
    : ["quantile", "jenks", "equal", "log"];
  ms.replaceChildren(...allowed.map((k) => el("option", { value: k, selected: S.method === k }, METHODS[k])));
  if (!allowed.includes(S.method)) { S.method = allowed[0]; ms.value = S.method; }

  // Leave the box being typed in alone.
  for (const [id, f] of Object.entries(MIRROR)) { const n = $("#" + id); if (n !== document.activeElement || n.tagName === "SELECT") n.value = S[f]; }
  for (const [id, f] of Object.entries(MIRROR_CHECK)) $("#" + id).checked = S[f];
  fitText();
  $("#binsInput").value = S.bins;
  $("#binsOut").textContent = S.bins;
}

function syncColumnPickers() {
  const cols = view.parsed.columns;
  const fill = (sel, cur) => sel.replaceChildren(...cols.map((c, i) => el("option", { value: i, selected: i === cur }, `${i + 1}. ${c}`)));
  fill($("#keySel"), S.keyIndex);
  fill($("#valSel"), S.valueIndex);
  $("#keySel").disabled = $("#valSel").disabled = !cols.length;
}

function applyTheme() {
  document.documentElement.setAttribute("data-theme", S.theme === "auto" ? "" : S.theme);
  if (S.theme === "auto") document.documentElement.removeAttribute("data-theme");
}

// ---------------------------------------------------------------- refresh
function refresh() {
  // While another basemap loads, settings change but the old map is not redrawn with them.
  if (geo?.key !== S.map) { syncInputs(); return; }
  hideTip(); // it describes the old data
  compute();
  syncColumnPickers();
  renderMap();
  renderLegend();
  renderTiles();
  renderTable();
  reportStatus();
  syncInputs();
  save();
  lastGood = { ...S };
}

function reportStatus() {
  const { matched, unmatched, duplicates, invalid, blank } = view.join;
  const total = geo.features.length;
  const kids = [];
  if (autoNote) kids.push(el("div", { class: "ok" }, "↔ " + autoNote));
  if (!view.parsed.rows.length) kids.push(el("div", { class: "" }, "等待数据… Waiting for data…"));
  else {
    const warn = (text) => el("button", { class: "warn", type: "button",
      onclick: () => { $("#tableView").open = true; $("#tableHost .unmatched").scrollIntoView({ behavior: "smooth", block: "center" }); } }, text);
    kids.push(el("div", { class: matched.length ? "ok" : "" }, `${matched.length ? "✓ " : ""}已匹配 Matched ${matched.length} 行 rows → ${view.values.length} 个地区 regions（共 of ${total}）`));
    if (unmatched.length) kids.push(warn(`⚠ ${unmatched.length} 行未匹配 rows unmatched — 点击查看 click to view`));
    if (invalid.length) kids.push(warn(`⚠ ${invalid.length} 行数值无法识别 values not readable — 点击查看 click to view`));
    if (blank) kids.push(el("div", {}, `${blank} 行没有数值 rows without a value`));
    if (duplicates.length) kids.push(el("div", { class: "warn" }, `⚠ ${duplicates.length} 个重复地区，取最后一次出现的值 / duplicate regions, last value kept`));
  }
  $("#status").replaceChildren(...kids);
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ---------------------------------------------------------------- boot
async function boot() {
  load();
  applyTheme();
  buildPanel();

  for (const [id, f] of [["chartTitle", "title"], ["chartSub", "subtitle"], ["sourceInput", "source"]]) {
    const n = $("#" + id);
    n.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); n.blur(); } });
    n.addEventListener("input", () => {
      if (/[\r\n]/.test(n.value)) n.value = n.value.replace(/\s*[\r\n]+\s*/g, " ");
      S[f] = n.value;
      fitText();
      if (geo?.key === S.map) { lastGood = { ...S }; save(); }
    });
  }
  addEventListener("resize", debounce(() => {
    fitText();
    thinTicks();
    if (view && geo?.key === S.map && Math.abs(labelSize() - drawnLabelSize) > 0.5) renderMap();
  }, 150));
  $("#btnPNG").addEventListener("click", () => exportPNG(2));
  $("#btnSVG").addEventListener("click", exportSVG);
  $("#btnCSV").addEventListener("click", exportCSV);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (S.theme === "auto") refresh(); });

  const start = () => showMap({ undo: () => {}, retry: start });
  await start();
}
boot();

// Resolve arbitrary user-typed region names to atlas feature ids.
// A name that could mean two places is reported as ambiguous, never guessed.
import { readColumn } from "./parse.js";

const DIACRITICS = /[̀-ͯ]/g;

export function norm(s) {
  return String(s ?? "")
    .normalize("NFD").replace(DIACRITICS, "")
    .toLowerCase()
    .replace(/[’'`´]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}
// Same folding, but words stay separated.
const words = (s) => String(s ?? "")
  .normalize("NFD").replace(DIACRITICS, "")
  .toLowerCase()
  .replace(/[’'`´.]/g, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Drop trailing footnote marks: "Alabama[1]", "Alaska *".
const stripNotes = (s) => String(s ?? "").trim().replace(/(\s*\[[^\]]{0,8}\]|\s*[*†‡])+$/u, "").trim();

// Words that carry no identity on each basemap ("State of Texas" == "Texas").
const LOOSE = {
  2: (w) => w.replace(/^the /, "").replace(/^(state|commonwealth) of /, "").replace(/ state$/, "").replace(/州$/u, ""),
  3: (w) => w.replace(/^the /, "").replace(/^(republic|state|kingdom) of (the )?/, "").replace(/ the$/, "").replace(/ republic of( the)?$/, ""),
};

const AMBIGUOUS = Symbol("ambiguous");

// ---------------------------------------------------------------- counties
const STATES = "01 AL Alabama|02 AK Alaska|04 AZ Arizona|05 AR Arkansas|06 CA California|08 CO Colorado|09 CT Connecticut|10 DE Delaware|11 DC District of Columbia|12 FL Florida|13 GA Georgia|15 HI Hawaii|16 ID Idaho|17 IL Illinois|18 IN Indiana|19 IA Iowa|20 KS Kansas|21 KY Kentucky|22 LA Louisiana|23 ME Maine|24 MD Maryland|25 MA Massachusetts|26 MI Michigan|27 MN Minnesota|28 MS Mississippi|29 MO Missouri|30 MT Montana|31 NE Nebraska|32 NV Nevada|33 NH New Hampshire|34 NJ New Jersey|35 NM New Mexico|36 NY New York|37 NC North Carolina|38 ND North Dakota|39 OH Ohio|40 OK Oklahoma|41 OR Oregon|42 PA Pennsylvania|44 RI Rhode Island|45 SC South Carolina|46 SD South Dakota|47 TN Tennessee|48 TX Texas|49 UT Utah|50 VT Vermont|51 VA Virginia|53 WA Washington|54 WV West Virginia|55 WI Wisconsin|56 WY Wyoming"
  .split("|").map((r) => { const [fips, abbr, ...name] = r.split(" "); return { fips, abbr: abbr.toLowerCase(), name: name.join(" ").toLowerCase() }; });
// Longest first, so "West Virginia" wins over "Virginia".
const STATE_TAILS = STATES.flatMap((s) => [[s.name, s.fips], [s.abbr, s.fips]]).sort((a, b) => b[0].length - a[0].length);

// County-equivalents and the state FIPS each word is used in (null = any).
const COUNTY_WORDS = [
  ["city and borough", "02"], ["census area", "02"], ["municipality", "02"], ["borough", "02"],
  ["parish", "22"], ["city and county", null], ["county", null], ["co", null], ["city", "city"],
];
const countyKey = (w) => w.replace(/\bsaint\b/g, "st").replace(/ /g, "");
// Independent cities carry county codes from 510 up (Baltimore, St. Louis, Virginia).
const isCity = (id) => +id.slice(2) >= 510 && ["24", "29", "32", "51"].includes(id.slice(0, 2));

function resolveCounty(index, s) {
  let w = words(s).replace(/ (usa|us|united states)$/, "");
  if (/^washington (dc|d c|district of columbia)$/.test(w)) return { id: "11001", how: "exact" };
  const find = (base, st, type) => {
    let hits = index.counties.get(countyKey(base)) || [];
    if (st) hits = hits.filter((id) => id.startsWith(st));
    if (type === "city") hits = hits.filter(isCity);
    else if (type !== undefined) hits = hits.filter((id) => !isCity(id) && (!type || id.startsWith(type)));
    return hits;
  };
  const attempt = (base, st) => {
    const whole = find(base, st); // "Carson City", "James City" are full names
    if (whole.length) return whole;
    for (const [word, type] of COUNTY_WORDS) {
      if (base.endsWith(" " + word)) return find(base.slice(0, -word.length - 1), st, type);
    }
    return [];
  };
  let hits = [];
  const tail = STATE_TAILS.find(([t]) => w.endsWith(" " + t));
  if (tail) hits = attempt(w.slice(0, -tail[0].length - 1), tail[1]);
  else hits = attempt(w, "");
  if (hits.length === 1) return { id: hits[0], how: "exact" };
  return { id: null, how: hits.length ? "ambiguous" : "none" };
}

// ---------------------------------------------------------------- index
export function buildIndex(regions, { idWidth = 0 } = {}) {
  const byId = new Map(regions.map((r) => [r.id, r]));
  if (idWidth === 5) {
    const counties = new Map();
    for (const r of regions) {
      const k = countyKey(words(r.base));
      if (!counties.has(k)) counties.set(k, []);
      counties.get(k).push(r.id);
    }
    return { counties, byId, regions, idWidth };
  }
  const exact = new Map();
  const fuzzy = new Map();
  const add = (map, key, id) => {
    if (!key) return;
    if (map.has(key) && map.get(key) !== id) map.set(key, AMBIGUOUS);
    else map.set(key, id);
  };
  const loose = LOOSE[idWidth] || ((w) => w);
  for (const r of regions) {
    for (const a of new Set([...r.aliases, r.name, r.zh])) {
      add(exact, norm(a), r.id);
      add(fuzzy, norm(loose(words(a))), r.id);
    }
  }
  return { exact, fuzzy, byId, regions, idWidth, loose };
}

/** @returns {{id:string|null, how:string}} */
export function resolve(index, raw) {
  const s = stripNotes(raw);
  if (!s) return { id: null, how: "empty" };

  // Numeric codes: accept unpadded FIPS / ISO-numeric.
  if (/^\d+$/.test(s)) {
    const padded = s.padStart(index.idWidth, "0");
    return index.byId.has(padded) ? { id: padded, how: "code" } : { id: null, how: "none" };
  }
  if (index.counties) return resolveCounty(index, s);

  const pick = (id, how) => (id === AMBIGUOUS ? { id: null, how: "ambiguous" } : { id, how });
  const n = norm(s);
  if (index.exact.has(n)) return pick(index.exact.get(n), "exact");
  const l = norm(index.loose(words(s)));
  if (index.fuzzy.has(l)) return pick(index.fuzzy.get(l), "loose");
  return { id: null, how: "none" };
}

/**
 * Join parsed rows to regions.
 * `invalid` lists rows whose region matched but whose value could not be read;
 * `blank` counts rows with an empty or "n/a" value.
 */
export function joinRows(index, rows, keyIndex, valueIndex) {
  const values = new Map();
  const labels = new Map();
  const matched = [];
  const unmatched = [];
  const ambiguous = [];
  const duplicates = [];
  const invalid = [];
  let blank = 0;
  const seen = new Set();
  const column = readColumn(rows.map((r) => r[valueIndex]));
  rows.forEach((row, i) => {
    const key = row[keyIndex];
    if (key == null || String(key).trim() === "") return;
    const { id, how } = resolve(index, key);
    if (!id) {
      unmatched.push(String(key));
      if (how === "ambiguous") ambiguous.push(String(key));
      return;
    }
    const cell = column.cells[i];
    if (seen.has(id)) duplicates.push(String(key));
    seen.add(id);
    if (!Number.isFinite(cell.value)) {
      if (cell.blank) blank++;
      else invalid.push(`${key}: ${row[valueIndex]}`);
      // An unreadable repeat never erases a good value.
      if (!values.has(id)) { values.set(id, NaN); labels.set(id, String(key)); }
      return;
    }
    values.set(id, cell.value);
    labels.set(id, String(key));
    matched.push({ id, key: String(key), how, value: cell.value });
  });
  return { values, labels, matched, unmatched, ambiguous, duplicates, invalid, blank, percent: column.percent };
}

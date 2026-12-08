// Delimited-text parsing + numeric coercion.

/**
 * Sniff the delimiter from the first few lines. Commas also appear inside numbers
 * (39,355,309), so a tab, semicolon or pipe that splits most lines always wins.
 */
function sniff(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 12);
  for (const d of ["\t", ";", "|"]) {
    const counts = lines.map((l) => splitLine(l, d).length);
    const split = counts.filter((c) => c > 1);
    if (split.length * 2 <= lines.length) continue;
    // Tabs never occur in prose; the other two must also split evenly.
    if (d === "\t" || split.filter((c) => c === split[0]).length >= lines.length * 0.8) return d;
  }
  return ",";
}

/** RFC4180-ish single-line split honouring double quotes. */
function splitLine(line, delim) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Split full text into rows, keeping quoted newlines together. */
function splitRows(text, delim) {
  const rows = [];
  let cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') q = !q;
    if (!q && (c === "\n" || c === "\r")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      rows.push(cur); cur = "";
    } else cur += c;
  }
  if (cur) rows.push(cur);
  return rows.filter((r) => r.trim()).map((r) => splitLine(r, delim));
}

/**
 * "California,39,355,309" under a two-column header (or in rows of uneven width)
 * is one number with thousands separators, not three columns.
 */
function rejoinThousands(cells) {
  const isNum = (r) => r.length > 1 && /^[-−(]?[$¥€£]?\d{1,3}$/.test(r[1]) && r.slice(2).every((c) => /^\d{3}(\.\d+)?\)?$/.test(c));
  const start = cells.length > 1 && cells[0].every((c) => !looksNumeric(c)) ? 1 : 0;
  const body = cells.slice(start);
  const widths = new Set(body.map((r) => r.length));
  const signal = start ? cells[0].length === 2 && Math.max(...widths) > 2 : widths.size > 1;
  if (!signal || !body.every(isNum)) return cells;
  return [...cells.slice(0, start), ...body.map((r) => [r[0], r.slice(1).join(",")])];
}

// ---------------------------------------------------------------- numbers
const BLANK = /^(|n\/?a|nan|null|none|nil|-+|[–—−]|\.{2,3}|…|无|暂无|无数据|缺失)$/i;
const isBlank = (raw) => raw == null || BLANK.test(String(raw).trim());
// 1234.5 · 1,234.5 · 1 234.5 · 12,34,567 (Indian grouping)
const PLAIN = /^(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
const GROUPED = /^(\d{1,3}([, '_]\d{3})+|\d{1,2}(,\d{2})+,\d{3})(\.\d+)?$/;
// 1234,5 · 1.234,5 · 1 234,5 · 1.234.567
const COMMA_DECIMAL = /^(\d+|\d{1,3}([. ']\d{3})+)(,\d+)?$/;

/** Strip sign, currency, percent and 万/亿/K/M/B/T. Returns null for empty text. */
function unwrap(raw) {
  let s = String(raw)
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)) // full-width forms
    .replace(/\s+/g, " ").replace(/’/g, "'").trim()
    .replace(/\s*\[[^\]]{0,8}\]$/, ""); // footnote mark
  let mult = 1, neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
  const percent = /^%|%$/.test(s);
  if (percent) { mult = 0.01; s = s.replace(/^%|%$/g, "").trim(); }
  const bare = () => { s = s.replace(/^(US|HK|NT|CA|AU)?[$¥€£₹]\s*/i, "").replace(/\s*[$¥€£₹]$/, ""); };
  const sign = () => { const m = s.match(/^[-+−–]\s*/); if (m) { if (m[0][0] !== "+") neg = !neg; s = s.slice(m[0].length); return true; } return false; };
  const signed = sign();
  bare();
  if (!signed) sign();
  const suffix = { k: 1e3, m: 1e6, b: 1e9, t: 1e12, 万: 1e4, 亿: 1e8, 千: 1e3, 百万: 1e6, 十亿: 1e9 };
  const m = s.match(/^(.*\d\.?)\s*(百万|十亿|万|亿|千|[kmbt])$/i);
  if (m) { s = m[1]; mult *= suffix[m[2].toLowerCase()]; }
  return { s, mult: neg ? -mult : mult, percent };
}

/** "$1,234.5万" -> 12345000. Returns NaN when not numeric. */
export function toNumber(raw, { decimalComma = false } = {}) {
  if (typeof raw === "number") return raw;
  if (isBlank(raw)) return NaN;
  const { s, mult } = unwrap(raw);
  let n = NaN;
  if (decimalComma) {
    if (COMMA_DECIMAL.test(s)) n = Number(s.replace(/[. ']/g, "").replace(",", "."));
  } else if (PLAIN.test(s) || GROUPED.test(s)) n = Number(s.replace(/[, '_]/g, ""));
  if (!Number.isFinite(n)) return NaN;
  // Rounding off float noise keeps 4.1% at 0.041 instead of 0.040999999999999995.
  return Number((n * mult).toPrecision(15));
}

/**
 * Read a whole value column at once. One cell like "2345,67" proves the column uses
 * decimal commas; a column that is mostly percentages makes a bare "4" unreadable
 * rather than 400%.
 */
export function readColumn(raws) {
  const filled = raws.filter((r) => !isBlank(r));
  const onlyComma = filled.some((r) => !Number.isFinite(toNumber(r)) && Number.isFinite(toNumber(r, { decimalComma: true })));
  const onlyPoint = filled.some((r) => Number.isFinite(toNumber(r)) && !Number.isFinite(toNumber(r, { decimalComma: true })));
  const decimalComma = onlyComma && !onlyPoint;
  const isPct = (r) => typeof r !== "number" && unwrap(r).percent;
  const nonZero = filled.filter((r) => toNumber(r, { decimalComma }) !== 0);
  const percent = nonZero.filter(isPct).length * 2 > nonZero.length;
  const cells = raws.map((r) => {
    if (isBlank(r)) return { value: NaN, blank: true };
    const value = toNumber(r, { decimalComma });
    return { value: value && isPct(r) !== percent ? NaN : value, blank: false };
  });
  return { cells, percent, decimalComma };
}

const looksNumeric = (v) => Number.isFinite(toNumber(v)) || Number.isFinite(toNumber(v, { decimalComma: true }));

// ---------------------------------------------------------------- table
const isYear = (v) => /^(19|20)\d\d$/.test(String(v).trim());
const KEY_WORD = /^(|.*(name|region|state|country|county|province|area|geo|entity|location|place|fips|iso|code|地区|名称|省|州|国家|国别|县|区域).*)$/i;

/** "State,2022,2023": year labels look numeric but head the columns. */
function yearHeader(first, body) {
  const rest = first.slice(1);
  if (!rest.length || !rest.every(isYear) || looksNumeric(first[0])) return false;
  const cells = body.slice(0, 20).flatMap((r) => r.slice(1)).filter((c) => !isBlank(c));
  if (cells.length && cells.every(isYear)) return false; // the data itself is years
  const steps = rest.slice(1).map((y, i) => y - rest[i]);
  const ordered = steps.length > 0 && (steps.every((d) => d > 0) || steps.every((d) => d < 0));
  return KEY_WORD.test(first[0]) || ordered;
}

/**
 * Parse pasted/uploaded text into { columns, rows, headerUsed }.
 * Header detection: first row is a header if it is non-numeric where later rows are numeric.
 */
export function parseTable(text) {
  const clean = String(text || "").replace(/^﻿/, "").replace(/^[\r\n]+|\s+$/g, "");
  if (!clean.trim()) return { columns: [], rows: [], delimiter: "," };
  const delim = sniff(clean);
  let cells = splitRows(clean, delim);
  if (!cells.length) return { columns: [], rows: [], delimiter: delim };
  if (delim === ",") cells = rejoinThousands(cells);

  const width = Math.max(...cells.map((r) => r.length));
  cells = cells.map((r) => (r.length === width ? r : [...r, ...new Array(width - r.length).fill("")]));

  const first = cells[0];
  const body = cells.slice(1);
  let header = false;
  if (body.length) {
    const firstNumeric = first.filter(looksNumeric).length;
    const bodyNumeric = body.slice(0, 20).map((r) => r.filter(looksNumeric).length);
    const avgBody = bodyNumeric.reduce((a, b) => a + b, 0) / bodyNumeric.length;
    header = yearHeader(first, body) || firstNumeric < avgBody || (firstNumeric === 0 && avgBody === 0 && body.length > 1 && /name|region|state|country|value|地区|名称|省|州|国家|数值/i.test(first.join(" ")));
  }
  const columns = header ? first.map((h, i) => h || `列 Col ${i + 1}`) : first.map((_, i) => `列 Col ${i + 1}`);
  const rows = header ? body : cells;
  return { columns, rows, delimiter: delim, headerUsed: header };
}

// "county_fips" / "popEstimate2024" -> whole lower-case words
const tokens = (h) => h.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\p{Script=Han}#]+/u).filter(Boolean);
const VALUE_WORD = /^(values?|gdp|pop.*|counts?|totals?|amounts?|rates?|scores?)$/;
const VALUE_ZH = /数值|人口|总量|数量|金额|指标/;
const ID_WORD = /^(fips|geoid|id|codes?|zip|rank|ranking|year|no|lat|lon|lng|latitude|longitude|#)$/;
const ID_ZH = /序号|排名|编码|代码|编号|年份|邮编|经度|纬度/;

/** Pick the most likely key column (text) and value column (numeric). */
export function guessColumns({ columns, rows }) {
  if (!columns.length) return { keyIndex: 0, valueIndex: 1 };
  const sample = rows.slice(0, 60);
  const numericRatio = columns.map((_, c) => {
    const vals = sample.map((r) => r[c]).filter((v) => v !== "" && v != null);
    if (!vals.length) return 0;
    return vals.filter(looksNumeric).length / vals.length;
  });
  const nameHint = /name|region|state|country|county|province|code|地区|名称|省|州|国家|城市|县/i;
  const valueHint = (c) => VALUE_ZH.test(c) || tokens(c).some((t) => VALUE_WORD.test(t));
  const idLike = (c) => ID_ZH.test(c) || tokens(c).some((t) => ID_WORD.test(t));

  // County FIPS beats a bare county name, which is often shared by several states.
  let keyIndex = columns.findIndex((c, i) => /fips|geoid/i.test(c) && sample.length && sample.every((r) => /^\d{4,5}$/.test(r[i])));
  if (keyIndex < 0) keyIndex = columns.findIndex((c, i) => numericRatio[i] < 0.5 && nameHint.test(c));
  if (keyIndex < 0) keyIndex = numericRatio.findIndex((r) => r < 0.5);
  if (keyIndex < 0) keyIndex = 0;

  const numeric = columns.map((_, i) => i).filter((i) => i !== keyIndex && numericRatio[i] >= 0.6);
  const usable = numeric.filter((i) => !idLike(columns[i]));
  let valueIndex = usable.find((i) => valueHint(columns[i])) ?? usable[0] ?? numeric[0] ?? -1;
  if (valueIndex < 0) valueIndex = columns.length > 1 ? (keyIndex === 0 ? 1 : 0) : 0;
  return { keyIndex, valueIndex };
}

/** Decode an uploaded file: UTF-8, UTF-16 (Excel "Unicode text"), Chinese or Western Excel CSV. */
export function decodeText(buffer) {
  const b = new Uint8Array(buffer);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch {}
  // Chinese characters are pairs of high bytes; Western accents stand alone between letters.
  let runs = 0, single = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] < 0x80) continue;
    let len = 1;
    while (b[i + len] >= 0x80) len++;
    runs++;
    if (len === 1) single++;
    i += len;
  }
  return new TextDecoder(single * 2 > runs ? "windows-1252" : "gb18030").decode(b);
}

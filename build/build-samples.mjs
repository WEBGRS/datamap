// Generate src/samples.js from the fetched raw sources in build/.
// Any missing column, changed line or implausible value stops the build before it writes.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, resolve } from "../src/match.js";
import { parseTable } from "../src/parse.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const SRC = process.env.SRC || HERE; // the unit test points these at a damaged copy
const OUT = process.env.OUT || path.join(ROOT, "src/samples.js");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const readJson = (f) => JSON.parse(read(f));
const regions = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", f), "utf8"));

const usIndex = buildIndex(regions("regions-us-states.json"), { idWidth: 2 });
const worldIndex = buildIndex(regions("regions-world.json"), { idWidth: 3 });
const countyIndex = buildIndex(regions("regions-us-counties.json"), { idWidth: 5 });

const must = (ok, msg) => { if (!ok) throw new Error("build-samples: " + msg); };
const round = (v, d) => (Number.isFinite(v) ? Number(v.toFixed(d)) : NaN);
/** CSV with a header -> rows read by column name. An unknown column throws. */
function table(file) {
  const { columns, rows } = parseTable(fs.readFileSync(path.join(SRC, file), "latin1"));
  const at = (name) => { const i = columns.indexOf(name); must(i >= 0, `${file} has no column "${name}"`); return i; };
  return { at, rows };
}
const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// ---------- US states: BEA GDP by state + Census population ----------
const YEAR = "2025", PREV = "2024";
function beaLine(file, line, description) {
  const { at, rows } = table(file);
  const c = { geo: at("GeoFIPS"), line: at("LineCode"), desc: at("Description"), now: at(YEAR), prev: at(PREV) };
  const out = new Map();
  for (const r of rows) {
    if (r[c.line] !== line || !/^(?!00)\d\d000$/.test(r[c.geo]) || !usIndex.byId.has(r[c.geo].slice(0, 2))) continue;
    must(r[c.desc].startsWith(description), `${file} line ${line} is "${r[c.desc]}", expected "${description}"`);
    out.set(r[c.geo].slice(0, 2), { now: Number(r[c.now]), prev: Number(r[c.prev]) });
  }
  must(out.size === 51, `${file} line ${line} has ${out.size} states, expected 51`);
  return out;
}
function beaUpdated() {
  const m = read("SAGDP1.csv").match(/Last updated: ([A-Z][a-z]+ \d+, \d{4})/);
  must(m, "SAGDP1.csv has no release date");
  return new Date(m[1] + " UTC").toISOString().slice(0, 10);
}
function usStateRows() {
  const real = beaLine("SAGDP1.csv", "1", "Real GDP (millions of chained");
  const gdp = beaLine("SAGDP1.csv", "3", "Current-dollar GDP (millions of current dollars)");
  // BEA's own separate tables: total GDP, and the published percent change in real GDP.
  const check = beaLine("SAGDP2.csv", "1", "All industry total");
  const change = beaLine("SAGDP11.csv", "1", "All industry total");
  const pop = new Map();
  const st = table("st-est.csv");
  for (const r of st.rows) if (/^0?40$/.test(r[st.at("SUMLEV")])) pop.set(r[st.at("STATE")].padStart(2, "0"), Number(r[st.at("POPESTIMATE" + YEAR)]));
  return usIndex.regions.map(({ id, name }) => {
    const growth = change.get(id).now;
    const computed = (real.get(id).now / real.get(id).prev - 1) * 100;
    const row = { name, gdp: gdp.get(id).now, growth, pop: pop.get(id) };
    must(Math.abs(check.get(id).now - row.gdp) <= 0.2, `${name}: SAGDP1 GDP ${row.gdp} differs from SAGDP2 ${check.get(id).now}`);
    must(Math.abs(computed - growth) <= 0.06, `${name}: SAGDP1 growth ${computed.toFixed(2)} differs from SAGDP11 ${growth}`);
    row.pcap = (row.gdp * 1e6) / row.pop;
    must(row.gdp > 2e4 && row.gdp < 1e7, `${name}: GDP ${row.gdp} out of range`);
    must(Math.abs(growth) < 15, `${name}: growth ${growth} out of range`);
    must(row.pop > 4e5 && row.pop < 6e7, `${name}: population ${row.pop} out of range`);
    must(row.pcap > 3e4 && row.pcap < 5e5, `${name}: GDP per capita ${row.pcap} out of range`);
    return row;
  });
}

// ---------- World Bank ----------
function wbRows(file, indicator, year, min, [low, high]) {
  const j = readJson(file);
  must(Array.isArray(j[1]), `${file} holds no rows`);
  const out = [];
  for (const r of j[1] || []) {
    must(r.indicator.id === indicator && r.date === year, `${file} is ${r.indicator.id} ${r.date}, expected ${indicator} ${year}`);
    if (r.value == null) continue;
    // ISO3 only. The name fallback would let regional aggregates ("Latin America
    // & Caribbean") land on a real country.
    const code = r.countryiso3code;
    const hit = resolve(worldIndex, code);
    if (!hit.id) continue;
    must(r.value >= low && r.value <= high, `${file}: ${code} ${r.value} out of range`);
    out.push({ id: hit.id, name: worldIndex.byId.get(hit.id).name, iso3: code, value: r.value, date: r.date });
  }
  // World Bank aggregates can collapse onto the same region; keep the first.
  const seen = new Set();
  const kept = out.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  must(kept.length >= min, `${file} covers ${kept.length} countries, expected at least ${min}`);
  return kept;
}

// ---------- Census counties ----------
function countyRows() {
  const { at, rows } = table("co-est.csv");
  const iS = at("STATE"), iC = at("COUNTY"), iSum = at("SUMLEV"), iPop = at("POPESTIMATE" + YEAR), iBase = at("ESTIMATESBASE2020");
  // The atlas predates two boundary changes. Chugach + Copper River exactly
  // partition the old Valdez-Cordova borough, so they can be summed back.
  // Connecticut's 9 planning regions do NOT partition its 8 old counties, so
  // those stay unmatched rather than being faked.
  const MERGE = { "02063": "02261", "02066": "02261" };
  const acc = new Map();
  for (const c of rows) {
    if (!/^0?50$/.test(c[iSum])) continue; // county records only
    const raw = c[iS].padStart(2, "0") + c[iC].padStart(3, "0");
    const fips = MERGE[raw] || raw;
    if (!countyIndex.byId.has(fips)) continue;
    const cur = acc.get(fips) || { fips, pop: 0, base: 0 };
    cur.pop += Number(c[iPop]);
    cur.base += Number(c[iBase]);
    acc.set(fips, cur);
  }
  const out = [...acc.values()].map((r) => ({ fips: r.fips, pop: r.pop, growth: ((r.pop - r.base) / r.base) * 100 }));
  must(out.length === 3134, `co-est.csv matches ${out.length} counties, expected 3134`);
  for (const r of out) must(r.pop > 20 && r.pop < 2e7 && Math.abs(r.growth) < 100, `county ${r.fips}: ${r.pop} people, ${r.growth}% out of range`);
  return out;
}

// ---------- assemble ----------
const q = (s) => (/[",]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s));
const csv = (header, rows) => [header, ...rows].join("\n");

const us = usStateRows();
const counties = countyRows();
const wbGdp = wbRows("wb_gdp.json", "NY.GDP.MKTP.CD", "2024", 195, [1e7, 1e14]);
const wbPcap = wbRows("wb_pcap.json", "NY.GDP.PCAP.CD", "2024", 195, [100, 5e5]);
const wbPop = wbRows("wb_pop.json", "SP.POP.TOTL", "2025", 210, [5e3, 2e9]);
const wbLife = wbRows("wb_life.json", "SP.DYN.LE00.IN", "2024", 210, [40, 90]);
const bea = beaUpdated();
// "$4297.4B" keeps the paste box readable and still reads as dollars.
const usd = (v) => `$${Number((v / 1e9).toPrecision(5))}B`;
const usMedGrowth = round(median(us.map((r) => r.growth)), 1);

console.log(`us states ${us.length} | counties ${counties.length} | wb gdp ${wbGdp.length} pcap ${wbPcap.length} pop ${wbPop.length} life ${wbLife.length}`);
console.log("median us growth:", usMedGrowth);

const SAMPLES = {
  "us-gdp": {
    label: "美国 · 各州 GDP 2025 · US state GDP", map: "us-states",
    title: "美国各州 GDP · US state GDP · 2025", subtitle: "名义 GDP，美元 (Nominal GDP, US$)",
    unit: "", fmtStyle: "currency", decimals: 2, method: "jenks", kind: "sequential", hue: "blue",
    source: `U.S. Bureau of Economic Analysis (BEA), SAGDP1, updated ${bea}`,
    csv: csv("州 State,GDP (US$)", us.map((r) => `${q(r.name)},${usd(r.gdp * 1e6)}`)),
  },
  "us-gdp-pc": {
    label: "美国 · 各州人均 GDP 2025 · US GDP per capita", map: "us-states",
    title: "美国各州人均 GDP · US state GDP per capita · 2025", subtitle: "名义人均 GDP，美元 (Nominal GDP per capita, US$)",
    unit: "", fmtStyle: "currency", method: "quantile", kind: "sequential", hue: "teal",
    source: `BEA SAGDP1, updated ${bea} ÷ U.S. Census Bureau, Vintage 2025 population`,
    csv: csv("州 State,人均 GDP per capita (US$)", us.map((r) => `${q(r.name)},${Math.round(r.pcap)}`)),
  },
  "us-growth": {
    label: "美国 · 各州实际 GDP 增速 · US real GDP growth", map: "us-states",
    title: "美国各州实际 GDP 增速 · US state real GDP growth · 2024→2025",
    subtitle: `实际 GDP 同比变化，以全国中位数 ${usMedGrowth}% 为分界 (Real GDP growth vs. median)`,
    unit: "%", fmtStyle: "number", method: "diverging", kind: "diverging", hue: "blue",
    decimals: 1, center: usMedGrowth,
    source: `U.S. Bureau of Economic Analysis (BEA), SAGDP1, updated ${bea}`,
    csv: csv("州 State,增速 Growth (%)", us.map((r) => `${q(r.name)},${round(r.growth, 1)}`)),
  },
  "us-pop": {
    label: "美国 · 各州人口 2025 · US state population", map: "us-states",
    title: "美国各州人口 · US state population · 2025", subtitle: "常住人口估计 (Resident population estimate)",
    unit: "people", fmtStyle: "compact", method: "jenks", kind: "sequential", hue: "violet",
    source: "U.S. Census Bureau, Vintage 2025 state estimates",
    csv: csv("州 State,人口 Population", us.map((r) => `${q(r.name)},${Math.round(r.pop)}`)),
  },
  "county-pop": {
    label: "美国 · 各县人口 2025 · US county population", map: "us-counties",
    title: "美国各县人口 · US county population · 2025", subtitle: "3,142 个县级行政区，对数分级 (3,142 counties, log scale)",
    unit: "people", fmtStyle: "compact", method: "log", kind: "sequential", hue: "blue",
    source: "U.S. Census Bureau, Vintage 2025 county estimates（康涅狄格 8 县因 2022 年改划规划区，底图无对应单元 / 8 Connecticut counties became planning regions in 2022 and have no basemap shape）",
    csv: csv("FIPS,人口 Population", counties.map((r) => `${r.fips},${r.pop}`)),
  },
  "county-growth": {
    label: "美国 · 各县人口变化 2020→25 · US county pop. change", map: "us-counties",
    title: "美国各县人口变化 · US county population change · 2020→2025", subtitle: "相对 2020 普查基数的变化 (% change vs 2020 base)",
    unit: "%", fmtStyle: "number", method: "diverging", kind: "diverging", hue: "blue",
    decimals: 1, center: 0,
    source: "U.S. Census Bureau, Vintage 2025 county estimates（康涅狄格 8 县因 2022 年改划规划区，底图无对应单元 / 8 Connecticut counties became planning regions in 2022 and have no basemap shape）",
    csv: csv("FIPS,变化 Change (%)", counties.filter((r) => Number.isFinite(r.growth)).map((r) => `${r.fips},${round(r.growth, 2)}`)),
  },
  "world-gdp": {
    label: "世界 · 各国 GDP 2024 · World GDP", map: "world",
    title: "世界各国 GDP · World GDP · 2024", subtitle: "名义 GDP，美元，对数分级 (Nominal GDP, US$, log scale)",
    unit: "", fmtStyle: "currency", decimals: 2, method: "log", kind: "sequential", hue: "blue",
    source: "World Bank, World Development Indicators (NY.GDP.MKTP.CD)",
    csv: csv("国家 Country,GDP (US$)", wbGdp.map((r) => `${q(r.iso3)},${usd(r.value)}`)),
  },
  "world-gdp-pc": {
    label: "世界 · 各国人均 GDP 2024 · World GDP per capita", map: "world",
    title: "世界各国人均 GDP · World GDP per capita · 2024", subtitle: "名义人均 GDP，美元 (GDP per capita, current US$)",
    unit: "", fmtStyle: "currency", method: "quantile", kind: "sequential", hue: "teal",
    source: "World Bank, World Development Indicators (NY.GDP.PCAP.CD)",
    csv: csv("国家 Country,人均 GDP per capita (US$)", wbPcap.map((r) => `${q(r.iso3)},${Math.round(r.value)}`)),
  },
  "world-pop": {
    label: "世界 · 各国人口 2025 · World population", map: "world",
    title: "世界各国人口 · World population · 2025", subtitle: "总人口，对数分级 (Total population, log scale)",
    unit: "people", fmtStyle: "compact", method: "log", kind: "sequential", hue: "violet",
    source: "World Bank, World Development Indicators (SP.POP.TOTL)",
    csv: csv("国家 Country,人口 Population", wbPop.map((r) => `${q(r.iso3)},${Math.round(r.value)}`)),
  },
  "world-life": {
    label: "世界 · 各国预期寿命 2024 · World life expectancy", map: "world",
    title: "世界各国预期寿命 · World life expectancy · 2024", subtitle: "出生时预期寿命，岁 (Life expectancy at birth, years)",
    unit: "years", fmtStyle: "number", decimals: 1, method: "quantile", kind: "sequential", hue: "orange",
    source: "World Bank, World Development Indicators (SP.DYN.LE00.IN)",
    csv: csv("国家 Country,预期寿命 Life expectancy (years)", wbLife.map((r) => `${q(r.iso3)},${round(r.value, 1)}`)),
  },
};

for (const [k, s] of Object.entries(SAMPLES)) must(!/NaN|undefined|Infinity/.test(s.csv), `${k} holds an invalid value`);

const banner = `// GENERATED by build/build-samples.mjs - do not edit by hand.
// Sources: U.S. Bureau of Economic Analysis, U.S. Census Bureau, World Bank WDI.
`;
fs.writeFileSync(OUT, banner + "export const SAMPLES = " + JSON.stringify(SAMPLES, null, 1) + ";\n", "utf8");
const size = fs.statSync(OUT).size;
console.log(`wrote src/samples.js (${(size / 1024).toFixed(0)}KB, ${Object.keys(SAMPLES).length} datasets)`);
for (const [k, s] of Object.entries(SAMPLES)) console.log("  ", k.padEnd(14), String(s.csv.split("\n").length - 1).padStart(5), "rows");

// Parsing, matching and classing checks. No browser, no server.
// ROOT=<other checkout> runs the same cases against another version.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT || path.join(HERE, "..");
const mod = (f) => import(pathToFileURL(path.join(ROOT, "src", f)).href);
const json = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "data", f), "utf8"));
const { parseTable, guessColumns, toNumber } = await mod("parse.js");
const { buildIndex, resolve, joinRows } = await mod("match.js");
const { computeBreaks, classify } = await mod("scales.js");

let fails = 0;
const same = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const IDX = {
  us: buildIndex(json("regions-us-states.json"), { idWidth: 2 }),
  county: buildIndex(json("regions-us-counties.json"), { idWidth: 5 }),
  world: buildIndex(json("regions-world.json"), { idWidth: 3 }),
};
// Paste text -> { region id: value }
const join = (map, text) => {
  const p = parseTable(text), g = guessColumns(p);
  return joinRows(IDX[map], p.rows, g.keyIndex, g.valueIndex);
};
const paste = (map, text) => Object.fromEntries([...join(map, text).values].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => ["_" + k, v]));

// --- #1 delimiters and thousands separators
const big = { _06: 39355309, _12: 23462518, _48: 31709821 };
same("#1 Excel paste with thousands separators", paste("us", "California\t39,355,309\nTexas\t31,709,821\nFlorida\t23,462,518"), big);
same("#1 Excel paste, 12 rows and a header", paste("us", "State\tPopulation\n" + "CA TX FL NY PA IL OH GA NC MI NJ VA".split(" ").map((s, i) => `${s}\t${39 - i},355,309`).join("\n"))._06, 39355309);
same("#1 semicolons with thousands separators", paste("us", "California;39,355,309\nTexas;31,709,821\nFlorida;23,462,518"), big);
same("#1 pipes with thousands separators", paste("us", "California|39,355,309\nTexas|31,709,821\nFlorida|23,462,518"), big);
same("#1 unquoted thousands under a two-column CSV header", paste("us", "State,Population\nCalifornia,39,355,309\nTexas,31,709,821\nFlorida,23,462,518"), big);
same("#1 three real columns stay three columns", parseTable("州,人口,面积\nCalifornia,39,163\nTexas,30,268").columns.length, 3);
same("#1 quoted thousands", paste("us", 'State,Pop\nCalifornia,"39,355,309"\nTexas,"31,709,821"\nFlorida,"23,462,518"'), big);

// --- #3 counties
const id = (map, name) => resolve(IDX[map], name).id;
for (const [name, want] of Object.entries({
  "Cook County": null, "Orange County": null, "Washington": null, "Norfolk": null,
  "Dane County": "55025", "Dane": "55025", "Dane, WI": "55025", "Dane WI": "55025", "Dane County WI": "55025",
  "Dane County, Wisconsin": "55025", "Dane, Wisconsin": "55025", "Dane County, Wisconsin, USA": "55025",
  "Washington County, Maryland": "24043", "Maricopa County, Arizona": "04013", "Stone County, Mississippi": "28131",
  "Fairfax County, VA": "51059", "Fairfax city, VA": "51600", "Fairfax, VA": null,
  "St. Louis County, MO": "29189", "St. Louis city, MO": "29510", "Saint Louis City, Missouri": "29510", "St. Louis, MO": null, "St. Louis County, MN": "27137",
  "Baltimore County, MD": "24005", "Baltimore city, Maryland": "24510", "Baltimore": null,
  "Orleans Parish, LA": "22071", "Orleans Parish": "22071", "Orleans County, New York": "36073",
  "Carson City, NV": "32510", "James City County, VA": "51095", "Norfolk city, VA": "51710", "Norfolk County, VA": null,
  "Washington, DC": "11001", "Juneau City and Borough, Alaska": "02110", "Ohio County, West Virginia": "54069", "Doña Ana County, New Mexico": "35013",
  "Cook County, Atlantis": null, "California": null, "1001": "01001", "01001": "01001",
})) same(`#3 county "${name}"`, id("county", name), want);
// Every official Census name, when the source file has been fetched.
const census = path.join(HERE, "co-est.csv");
if (fs.existsSync(census)) {
  const rows = parseTable(fs.readFileSync(census, "latin1"));
  const c = (n) => rows.columns.indexOf(n);
  let n = 0;
  const bad = [];
  for (const r of rows.rows) {
    if (r[c("SUMLEV")] !== "050") continue;
    const fips = r[c("STATE")] + r[c("COUNTY")], name = `${r[c("CTYNAME")]}, ${r[c("STNAME")]}`;
    const want = IDX.county.byId.has(fips) ? fips : null;
    n++;
    if (id("county", name) !== want) bad.push(`${name} -> ${id("county", name)}`);
  }
  same(`#3 all ${n} official Census county names`, bad, []);
}

// --- #4 continents, cities and groups are not countries or states; #18 missing names
for (const n of ["Africa", "Latin America", "North America", "South America", "Central America", "South Georgia", "Netherlands Antilles", "England", "Mexico State", "Luxembourg Province", "刚果", "Virgin Islands"]) same(`#4 world "${n}"`, id("world", n), null);
for (const n of ["New York City", "Kansas City", "Oklahoma City", "Iowa City", "Mexico", "Jersey", "York", "Northern Virginia", "New York County", "Washington County", "纽约市", "华盛顿", "俄州"]) same(`#4 state "${n}"`, id("us", n), null);
for (const [n, want] of Object.entries({
  "Kyrgyz Republic": "417", "Slovak Republic": "703", "West Bank and Gaza": "275", "Korea, Dem. People's Rep.": "408", "Korea, Rep.": "410",
  "St. Vincent and the Grenadines": "670", "St. Martin (French part)": "663", "Naoero": "520", "沙特": "682", "澳洲": "036", "波黑": "070",
  "Yemen, Rep.": "887", "Bahamas, The": "044", "Micronesia, Fed. Sts.": "583", "Trinidad": "780", "巴勒斯坦": "275", "The Netherlands": "528",
  "Republic of China": "158", "China": "156", "156": "156", "Côte d'Ivoire": "384", "Republic of Ireland": "372", "France[a]": "250",
})) same(`#18 world "${n}"`, id("world", n), want);
for (const [n, want] of Object.entries({
  "爱荷华": "19", "俄克拉荷马": "40", "北卡罗莱纳": "37", "南卡罗莱纳": "45", "密西根州": "26", "罗德岛": "44", "华盛顿州": "53", "华盛顿特区": "11", "加州": "06",
  "Washington": "53", "Washington, DC": "11", "Washington State": "53", "State of Texas": "48", "Georgia (U.S. state)": "13", "Alaska *": "02", "Calif.": "06", "6": "06", "US-CA": "06", "德克萨斯州": "48",
})) same(`#18 state "${n}"`, id("us", n), want);
// Every World Bank country name, when fetched. Aggregates must stay unmatched.
const wb = path.join(HERE, "wb_pop.json");
if (fs.existsSync(wb)) {
  const bad = [];
  for (const r of JSON.parse(fs.readFileSync(wb, "utf8"))[1]) {
    const want = r.countryiso3code ? id("world", r.countryiso3code) : null;
    if (id("world", r.country.value) !== want) bad.push(`${r.country.value} (${r.countryiso3code}) -> ${id("world", r.country.value)}, want ${want}`);
  }
  same("#18 all World Bank names", bad, []);
}

// --- #13 decimal commas
same("#13 decimal commas", paste("world", "Land;BIP\nFrance;1234,5\nGermany;2345,67\nItaly;987"), { _250: 1234.5, _276: 2345.67, _380: 987 });
same("#13 decimal commas pasted from Excel", paste("world", "France\t1.234,5\nGermany\t2.345,67\nItaly\t1.987"), { _250: 1234.5, _276: 2345.67, _380: 1987 });
same("#13 mixed conventions are not guessed", paste("us", "State;V\nCA;1,234.5\nTX;99,5\nOH;7"), { _06: 1234.5, _39: 7, _48: null });

// --- #14 unreadable values
for (const [raw, want] of Object.entries({
  "−3.5": -3.5, "–3.5": -3.5, "-$5": -5, "$-5": -5, "(1200)": -1200, "１２３": 123, "1 234 567": 1234567, "12,34,567": 1234567, "1,234[1]": 1234, "US$ 5": 5,
  "$1,234.5万": 12345000, "7.2M": 7200000, "1.2亿": 120000000, "3.5%": 0.035, "4.1%": 0.041, "(3.5%)": -0.035, "1e5": 100000,
  "5 6": null, "0x10": null, "$": null, "%": null, "1,2": null, "about 5": null, "5²": null, "n/a": null, "—": null,
})) { const n = toNumber(raw); same(`#14 number "${raw}"`, Number.isFinite(n) ? n : null, want); }
const j = join("us", "State,V\nCalifornia,n/a\nTexas,about 5\nOhio,−3.5\nIowa,2");
same("#14 unreadable rows are reported, blanks counted apart", [j.matched.length, j.invalid, j.blank], [2, ["Texas: about 5"], 1]);

// --- #15 percentages
same("#15 percent column is flagged", join("us", "CA,3.5%\nTX,4.1%\nNY,2%").percent, true);
same("#15 a bare number in a percent column is not 400%", join("us", "CA,3.5%\nTX,4\nNY,2%\nOH,0").invalid, ["TX: 4"]);

// --- #16 year headers
same("#16 year columns", parseTable("State,2022,2023\nCalifornia,5,8\nTexas,6,9").columns, ["State", "2022", "2023"]);
same("#16 single year column", parseTable("Country,2023\nChina,5\nFrance,6").columns, ["Country", "2023"]);
same("#16 year values without a header stay data", parseTable("California,1850\nTexas,1845\nOhio,1803").rows.length, 3);

// --- #17 code columns are never the value
const cols = (t) => { const g = guessColumns(parseTable(t)); return [g.keyIndex, g.valueIndex]; };
same("#17 county_fips", cols("county,county_fips,unemployment\nDane,55025,2.1\nCook,17031,4.5\nKing,53033,3.9"), [1, 2]);
same("#17 rank column", cols("Rank,State,Cats\n1,California,50\n2,Texas,40\n3,Ohio,30"), [1, 2]);
same("#17 Country,Year,Value", cols("Country,Year,Value\nChina,2020,5\nFrance,2021,6"), [0, 2]);

// --- #21 center values are neutral, #23 few values
const classes = (values, opts) => { const b = computeBreaks(values, opts).breaks; return { n: b.length - 1, at: values.map((v) => classify(v, b, opts.method.startsWith("div") ? opts.center : null)) }; };
same("#21 zeros land in the middle class", (({ n, at }) => at.slice(0, 5).every((i) => i === (n - 1) / 2))(classes([0, 0, 0, 0, 0, -5, 3, 8], { method: "diverging", n: 5, center: 0 })), true);
same("#21 no zero-width classes", (({ breaks }) => breaks.every((x, i) => !i || x > breaks[i - 1]))(computeBreaks([0, 0, 0, 0, 0, -5, 3, 8], { method: "diverging", n: 6, center: 0 })), true);
same("#21 -5 and 5 sit on opposite sides", classes([-5, 5], { method: "diverging", n: 5, center: 0 }).at, [0, 2]);
same("#21 equal values keep their side of the center", classes([5, 5], { method: "diverging", n: 5, center: 0 }).at, [2, 2]);
same("#23 Jenks: 2 values", classes([1, 100], { method: "jenks", n: 5 }), { n: 2, at: [0, 1] });
same("#23 Jenks: 3 values", classes([1, 50, 100], { method: "jenks", n: 5 }), { n: 3, at: [0, 1, 2] });
same("#23 Jenks: 5 values", classes([1, 2, 50, 90, 100], { method: "jenks", n: 5 }).at, [0, 1, 2, 3, 4]);
same("#23 single value is one class", classes([5], { method: "jenks", n: 5 }), { n: 1, at: [0] });
same("log: one positive value is apart from the rest", classes([-5, 0, 3], { method: "log", n: 5 }).at, [0, 0, 1]);

// --- #5 #10 a changed source table stops the rebuild (needs `npm run fetch`)
const { SAMPLES } = await mod("samples.js");
same("#10 no invalid numbers in the samples", Object.entries(SAMPLES).filter(([, s]) => /NaN|undefined/.test(s.csv)).map(([k]) => k), []);
if (fs.existsSync(path.join(HERE, "SAGDP1.csv"))) {
  const FILES = ["SAGDP1.csv", "SAGDP2.csv", "SAGDP11.csv", "st-est.csv", "co-est.csv", "wb_gdp.json", "wb_pcap.json", "wb_pop.json", "wb_life.json"];
  const rebuild = (file, edit) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "datamap-"));
    for (const f of FILES) fs.copyFileSync(path.join(HERE, f), path.join(dir, f));
    if (file) fs.writeFileSync(path.join(dir, file), edit(fs.readFileSync(path.join(dir, file), "latin1")), "latin1");
    const out = path.join(dir, "samples.js");
    const { status } = spawnSync(process.execPath, [path.join(ROOT, "build/build-samples.mjs")], { env: { ...process.env, SRC: dir, OUT: out } });
    const result = [status === 0, fs.existsSync(out)];
    fs.rmSync(dir, { recursive: true });
    return result;
  };
  same("#10 intact sources rebuild", rebuild(), [true, true]);
  same("#10 renamed year column stops it", rebuild("SAGDP1.csv", (t) => t.replace(",2025", ",2025p")), [false, false]);
  same("#10 reordered lines stop it", rebuild("SAGDP1.csv", (t) => t.replaceAll('"Real GDP (', '"Something else (')), [false, false]);
  same("#10 a wrong value stops it", rebuild("SAGDP2.csv", (t) => t.replace(/(GeoFIPS[^]*?"06000"[^\n]*,)[\d.]+/, "$11.0")), [false, false]);
  same("#10 missing population stops it", rebuild("st-est.csv", (t) => t.replace("POPESTIMATE2025", "POP2025")), [false, false]);
  same("#10 another year from the World Bank stops it", rebuild("wb_pop.json", (t) => t.replaceAll('"date":"2025"', '"date":"2026"')), [false, false]);
}

console.log(fails ? `\n${fails} FAILING` : "\nall unit checks pass");
process.exit(fails ? 1 : 0);

// Download every raw source the data + sample builders read. Run before them.
// Files already in build/ are kept; `npm run fetch -- --force` downloads them again.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CENSUS = "https://www2.census.gov/programs-surveys/popest/datasets/2020-2025/";
const WB = (indicator, year) => `https://api.worldbank.org/v2/country/all/indicator/${indicator}?date=${year}&format=json&per_page=400`;

const SOURCES = {
  "iso3166.json": "https://raw.githubusercontent.com/lukes/ISO-3166-Countries-with-Regional-Codes/master/all/all.json",
  // BEA "GDP by state": SAGDP1 feeds the samples, SAGDP2 and SAGDP11 cross-check it.
  "SAGDP.zip": "https://apps.bea.gov/regional/zip/SAGDP.zip",
  "st-est.csv": CENSUS + "state/totals/NST-EST2025-ALLDATA.csv",
  "co-est.csv": CENSUS + "counties/totals/co-est2025-alldata.csv",
  // 2025 GDP is out but still misses 14 places that 2024 covers (UAE, Lebanon, ...).
  "wb_gdp.json": WB("NY.GDP.MKTP.CD", 2024),
  "wb_pcap.json": WB("NY.GDP.PCAP.CD", 2024),
  "wb_pop.json": WB("SP.POP.TOTL", 2025),
  "wb_life.json": WB("SP.DYN.LE00.IN", 2024),
};

/** Read the entries of a zip whose names match. */
function unzip(buf, wanted) {
  const out = {};
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), at = buf.readUInt32LE(p + 42);
    const n = buf.readUInt16LE(p + 28), skip = buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const name = buf.toString("utf8", p + 46, p + 46 + n);
    if (wanted.test(name)) {
      const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
      const raw = buf.subarray(start, start + size);
      out[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    }
    p += 46 + n + skip;
  }
  return out;
}

const force = process.argv.includes("--force");
for (const [name, url] of Object.entries(SOURCES)) {
  const dest = path.join(HERE, name);
  if (fs.existsSync(dest) && !force) { console.log("  ·", name, "(cached)"); continue; }
  const res = await fetch(url, { headers: { "user-agent": "datamap-build/1.0 (build script)" } });
  if (!res.ok) { console.error("  ✗", name, res.status); process.exitCode = 1; continue; }
  const body = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, body);
  console.log("  +", name, (body.length / 1024).toFixed(0) + "KB");
}
const zip = path.join(HERE, "SAGDP.zip");
if (fs.existsSync(zip)) {
  const files = unzip(fs.readFileSync(zip), /^SAGDP(1|2|11)__ALL_AREAS_/);
  for (const t of ["SAGDP1", "SAGDP2", "SAGDP11"]) {
    const name = Object.keys(files).find((f) => f.startsWith(t + "__"));
    if (!name) { console.error("  ✗", t, "missing from SAGDP.zip"); process.exitCode = 1; continue; }
    fs.writeFileSync(path.join(HERE, t + ".csv"), files[name]);
    console.log("  +", t + ".csv", `(${name})`);
  }
}

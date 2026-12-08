// Browser checks for labels, loading, exports, phones and saved sessions.
// Numbers in the names refer to the 2026-12 audit.
import { chromium } from "playwright";
import fs from "node:fs";
import { SAMPLES } from "../src/samples.js";

const BASE = process.env.BASE || "http://localhost:8123";
const only = process.argv[2]; // run the checks whose name contains this
const browser = await chromium.launch({ channel: "msedge" });
let fails = 0;

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
async function test(name, fn, opts = {}) {
  if (only && !name.includes(only)) return;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", acceptDownloads: true, ...opts });
  ctx.setDefaultTimeout(6000);
  await ctx.route(/workers\.dev|challenges\.cloudflare/, (r) => r.abort());
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  let msg = "";
  try { msg = (await fn(page, ctx)) || ""; } catch (e) { msg = "threw " + e.message.split("\n")[0]; }
  if (!msg && errs.length) msg = "page error: " + errs[0];
  if (msg) fails++;
  console.log(`${msg ? "FAIL" : "PASS"}  ${name}${msg ? "  — " + msg : ""}`);
  await ctx.close();
}
const ready = (p) => p.waitForSelector("svg#map .region");
const open = async (p) => { await p.goto(BASE); await ready(p); await p.waitForTimeout(250); };
const wait = (p, ms = 700) => p.waitForTimeout(ms);
const paste = async (p, t) => { await p.fill("#raw", t); await wait(p, 1100); };
const val = (p, s) => p.$eval(s, (e) => e.value);
const txt = (p, s) => p.$eval(s, (e) => e.innerText.replace(/\s+/g, " ").trim());
const fill = (p, id) => p.$eval(`svg#map [data-id="${id}"]`, (e) => e.getAttribute("fill"));
const drawn = (p) => p.$$eval("svg#map .region", (n) => n.length);
const want = (label, got, exp) => (JSON.stringify(got) === JSON.stringify(exp) ? "" : `${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(exp)}; `);
const download = async (p, sel) => {
  const [d] = await Promise.all([p.waitForEvent("download"), p.click(sel)]);
  return { name: d.suggestedFilename(), body: fs.readFileSync(await d.path()) };
};
const CATS = "State,Cats\nCalifornia,120\nTexas,90\nOhio,40";
const ctl = (p, value) => p.evaluate((v) => [...document.querySelectorAll("#panel select")].find((s) => [...s.options].some((o) => o.value === v)).value, value);

// --- labels follow the data
await test("#2 own data drops the sample's title, source and unit", async (p) => {
  await open(p); await paste(p, CATS);
  return want("title", await val(p, "#chartTitle"), "") + want("source", await val(p, "#sourceInput"), "") + want("sample", await val(p, "#sampleSel"), "")
    + want("max", (await txt(p, "#tiles .tile:nth-child(2) dd")).split(" ")[0] + "/" + /bn|\$/.test(await txt(p, "#tiles")), "120/false");
});
await test("#2 a title the visitor wrote is kept", async (p) => {
  await open(p); await p.fill("#chartTitle", "My cats"); await paste(p, CATS);
  return want("title", await val(p, "#chartTitle"), "My cats") + want("source", await val(p, "#sourceInput"), "");
});
await test("#2 own data after a diverging sample starts on a plain scale", async (p) => {
  await open(p); await p.selectOption("#sampleSel", "us-growth"); await wait(p); await paste(p, CATS);
  return want("type", await p.$eval('[data-k="sequential"]', (b) => b.getAttribute("aria-pressed")), "true");
});
await test("#2 upload uses the file name as title", async (p) => {
  await open(p);
  const up = async (name) => { await p.setInputFiles("#file", { name, mimeType: "text/csv", buffer: Buffer.from(CATS) }); await wait(p, 1100); };
  await up("cats.csv"); const a = await val(p, "#chartTitle");
  await up("dogs.csv");
  return want("titles", [a, await val(p, "#chartTitle")], ["cats", "dogs"]);
});
await test("#2 controls show what the sample uses", async (p) => {
  await open(p); await p.selectOption("#sampleSel", "us-growth"); await wait(p);
  return want("center", await val(p, "#centerInput"), String(SAMPLES["us-growth"].center)) + want("format", await ctl(p, "currency"), "number");
});

// --- loading
const slow = (ctx, ms) => ctx.route("**/us-counties-10m.json", async (r) => { await new Promise((f) => setTimeout(f, ms)); await r.continue().catch(() => {}); });
await test("#6 the last of two quick picks wins", async (p, ctx) => {
  await open(p); await slow(ctx, 2000);
  await p.selectOption("#sampleSel", "county-pop"); await wait(p, 300);
  await p.selectOption("#sampleSel", "world-gdp"); await wait(p, 3500);
  const a = await drawn(p);
  await p.selectOption("#sampleSel", "world-pop"); await wait(p);
  return want("drawn", [a > 200 && a < 260, (await drawn(p)) < 260, /未匹配/.test(await txt(p, "#status"))], [true, true, false]);
});
await test("#6 a setting changed while loading does not mix two maps", async (p, ctx) => {
  await open(p); await slow(ctx, 1500);
  await p.selectOption("#sampleSel", "county-pop"); await wait(p, 200);
  await p.click("text=反转 Reverse"); await wait(p, 200);
  const during = /未匹配/.test(await txt(p, "#status"));
  await p.waitForFunction(() => document.querySelectorAll("svg#map .region").length > 3000);
  return want("unmatched while loading", during, false) + want("still reversed", await p.isChecked("text=反转 Reverse"), true);
});
await test("#29 failed basemap returns to the previous map and offers a retry", async (p, ctx) => {
  await open(p);
  const block = (r) => r.abort();
  await ctx.route("**/world-countries-50m.json", block);
  await p.selectOption("#sampleSel", "world-gdp"); await wait(p);
  let m = want("after failure", [await val(p, "#mapSel"), await val(p, "#sampleSel"), /美国各州 GDP/.test(await val(p, "#chartTitle")), await drawn(p)], ["us-states", "us-gdp", true, 51]);
  await ctx.unroute("**/world-countries-50m.json", block);
  await p.click("#mapWrap button"); await wait(p, 1500);
  return m + want("after retry", [await val(p, "#mapSel"), (await drawn(p)) > 200], ["world", true]);
});
await test("#29 a failed basemap never discards pasted data", async (p, ctx) => {
  await open(p); await ctx.route("**/world-countries-50m.json", (r) => r.abort());
  await paste(p, "Country,V\nChina,1\nFrance,2\nItaly,3\nSpain,4");
  return want("state", [(await val(p, "#raw")).includes("Spain"), await val(p, "#mapSel"), await p.$$eval("#mapWrap button", (b) => b.length)], [true, "us-states", 1]);
});
await test("#29 first load failure shows a retry in the map card", async (p, ctx) => {
  const block = (r) => r.abort();
  await ctx.route("**/us-states-10m.json", block);
  await p.goto(BASE); await wait(p);
  if (!(await p.$("#mapWrap button"))) return "no retry button";
  await ctx.unroute("**/us-states-10m.json", block);
  await p.click("#mapWrap button"); await wait(p, 900);
  return want("drawn", await drawn(p), 51);
});

// --- exports
await test("#7 SVG carries title, legend, unit and source", async (p) => {
  await open(p); await p.selectOption("#sampleSel", "us-growth"); await wait(p);
  const s = (await download(p, "#btnSVG")).body.toString("utf8"), { title, source } = SAMPLES["us-growth"];
  const plain = [...s.matchAll(/<text[^>]*>([^<]*)</g)].map((m) => m[1]).join("").replace(/\s/g, "");
  return want("parts", [title, source, "图例 Legend · %"].map((t) => plain.includes(t.replace(/\s/g, ""))), [true, true, true]) + want("css variables", s.includes("var(--"), false);
});
await test("#7 PNG is taller than the bare map", async (p) => {
  await open(p);
  const b = (await download(p, "#btnPNG")).body;
  return want("size", [b.readUInt32BE(16), b.readUInt32BE(20) > 1350], [1950, true]);
});
await test("#25 color-vision preview stays out of exports", async (p) => {
  await open(p);
  const color = (s) => s.match(/<path[^>]*data-id="06"[^>]*>/)[0].match(/fill="([^"]+)"/)[1];
  const a = color((await download(p, "#btnSVG")).body.toString());
  await p.evaluate(() => { const s = [...document.querySelectorAll("#panel select")].find((x) => [...x.options].some((o) => o.value === "deuteranopia")); s.value = "deuteranopia"; s.dispatchEvent(new Event("change")); });
  await wait(p, 300);
  const b = color((await download(p, "#btnSVG")).body.toString());
  return want("export", b, a) + ((await fill(p, "06")) === a ? "preview did not change the screen" : "");
});
await test("#20 CSV keeps 0 between positive and negative", async (p) => {
  await open(p); await paste(p, "State,V\nCA,-5\nTX,0\nOH,7\nNY,-9\nIA,3\nFL,n/a");
  const c = (await download(p, "#btnCSV")).body.toString().trim().split("\n").slice(1).map((l) => l.split(",").pop());
  return want("order", c, ["7", "3", "0", "-5", "-9", ""]);
});

// --- colors and legend
const DIV = async (p, text) => { await paste(p, text); await p.click('[data-k="diverging"]'); await wait(p, 300); };
await test("#8 continuous diverging legend ends match the colors", async (p) => {
  await open(p); await DIV(p, "State,V\nCA,-5\nTX,2\nOH,20\nNY,50"); await p.check("#contCheck"); await wait(p, 300);
  return want("ticks", await p.$$eval(".lg-cont-labels span", (n) => n.map((e) => e.textContent)), ["-50", "0", "50"]);
});
const ZEROS = "State,V\nCA,0\nTX,0\nOH,0\nNY,0\nIA,0\nFL,-5\nWA,3\nOR,8";
await test("#21 values on the center are neutral, with 5 and 6 classes", async (p) => {
  await open(p); await DIV(p, ZEROS);
  const a = await fill(p, "06");
  await p.$eval("#binsInput", (n) => { n.value = 6; n.dispatchEvent(new Event("input")); }); await wait(p, 300);
  return want("fill", [a, await fill(p, "06")], ["#f0efec", "#f0efec"]);
});
await test("#22 no-data is hatched on diverging maps", async (p) => {
  await open(p); await DIV(p, ZEROS);
  return want("no data", await fill(p, "48") === "#f0efec" && /^url/.test(await fill(p, "01")), true);
});
await test("#23 legend has one cell per class", async (p) => {
  await open(p);
  const cells = () => p.$$eval("#legend .lg-bin:not(.start)", (n) => n.map((e) => e.textContent));
  await paste(p, "CA,1\nTX,100\n"); const a = await cells(), diff = (await fill(p, "06")) !== (await fill(p, "48"));
  await paste(p, "CA,5");
  return want("cells", [a, diff, await cells()], [["1", "100"], true, ["5"]]);
});
for (const [where, opts] of [["desktop", {}], ["phone", PHONE]]) {
  await test(`legend ticks never overlap, ${where}`, async (p) => {
    await open(p);
    let bad = "";
    for (const k of ["us-gdp", "us-gdp-pc", "us-growth", "us-pop", "world-gdp", "world-gdp-pc", "world-pop", "world-life"]) for (const n of [5, 7]) {
      await p.selectOption("#sampleSel", k);
      await p.waitForFunction((m) => (document.querySelectorAll("svg#map .region").length > 60) === m, SAMPLES[k].map === "world");
      await p.$eval("#binsInput", (e, v) => { e.value = v; e.dispatchEvent(new Event("input")); }, n); await wait(p, 150);
      const hit = await p.evaluate(() => {
        const r = [...document.querySelectorAll(".lg-bin span")].filter((e) => e.style.visibility !== "hidden").map((e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); });
        return r.some((x, i) => i && x.left < r[i - 1].right + 1) || r.at(-1).right > innerWidth;
      });
      if (hit) bad += `${k}/${n} `;
    }
    return bad;
  }, opts);
}
await test("#24 both ends of a diverging scale cannot share a color", async (p) => {
  await open(p); await DIV(p, ZEROS);
  return want("blue disabled", await p.$eval('.swatches[data-hue="hue2"] .swatch', (b) => b.disabled), true);
});
await test("#15 percentages read as percentages", async (p) => {
  await open(p); await paste(p, "State,Rate\nCA,3.5%\nTX,4.1%\nNY,2.2%");
  return want("max", (await txt(p, "#tiles .tile:nth-child(2) dd")).split(" ")[0], "4.1%");
});
await test("#26 GDP reads in dollars", async (p) => {
  await open(p);
  return /^\$4\.\d+T/.test(await txt(p, "#tiles .tile:nth-child(2) dd")) ? "" : await txt(p, "#tiles .tile:nth-child(2) dd");
});
await test("#27 swatches repaint with the theme", async (p) => {
  await open(p); const c = () => p.$eval(".swatch i", (n) => n.style.background);
  const a = await c(); await p.click('[data-t="dark"]'); await wait(p, 200);
  return (await c()) === a ? "unchanged" : "";
});

// --- status
await test("#14 unreadable values are listed", async (p) => {
  await open(p); await paste(p, "State,V\nCA,about 5\nTX,n/a\nOH,3\nNY,−4");
  const s = await txt(p, "#status");
  return want("status", [/Matched 2 /.test(s), /1 行数值无法识别/.test(s), /1 行没有数值/.test(s)], [true, true, true]);
});
await test("#3 shared county names switch to counties and ask for the state", async (p) => {
  await open(p); await paste(p, "County,V\nCook County,1\nOrange County,2\nJefferson County,3\nWashington County,4");
  return want("result", [await val(p, "#mapSel"), /4 行未匹配/.test(await txt(p, "#status")), /不止一个地区/.test(await p.$eval("#tableHost", (e) => e.textContent))], ["us-counties", true, true]);
});
await test("#4 half countries, half continents: world map, continents unmatched", async (p) => {
  await open(p); await paste(p, "Africa,1500\nLatin America,660\nFrance,68\nChina,1400");
  return want("result", [await val(p, "#mapSel"), /Matched 2 /.test(await txt(p, "#status")), /2 行未匹配/.test(await txt(p, "#status"))], ["world", true, true]);
});
await test("#19 Chinese, Western and UTF-16 CSV files", async (p) => {
  await open(p);
  const up = async (buffer) => { await p.setInputFiles("#file", { name: "a.csv", mimeType: "text/csv", buffer }); await wait(p, 1300); return (await txt(p, "#status")).match(/Matched (\d+)/)?.[1]; };
  const gbk = Buffer.from("d6dd2cbcdbd6b50abcd3d6dd2c350ab5c2d6dd2c360ac5a6d4bc2c390a", "hex"); // 州,价值 / 加州,5 / 德州,6 / 纽约,9
  return want("matched", [await up(gbk), await up(Buffer.from("Country,V\nCôte d'Ivoire,1\nCuraçao,2\nRéunion,3\nFrance,4\nSpain,5\nItaly,6", "latin1")), await up(Buffer.from("﻿State\tV\nCA\t1\nTX\t2\nOH\t3", "utf16le"))], ["3", "5", "3"]);
});

// --- clearing and saved sessions
await test("#30 clear removes labels, stays cleared, allows the same sample", async (p) => {
  await open(p); await p.click("text=清空"); await wait(p, 300);
  const now = [await val(p, "#chartTitle"), await val(p, "#sourceInput"), await val(p, "#sampleSel")];
  await p.reload(); await ready(p); await wait(p, 300);
  const later = await val(p, "#raw");
  await p.selectOption("#sampleSel", "us-gdp"); await wait(p, 300);
  return want("cleared", now, ["", "", ""]) + want("after reload", later, "") + want("sample back", (await val(p, "#raw")).includes("California"), true);
});
const stored = (o) => (p) => p.addInitScript((v) => { if (!sessionStorage.seeded) { sessionStorage.seeded = 1; localStorage.setItem("datamap.v1", v); } }, JSON.stringify(o));
await test("#12 an untouched sample is saved by name, settings kept", async (p) => {
  await open(p); await p.selectOption("#sampleSel", "us-pop"); await wait(p); await p.click("text=反转 Reverse"); await wait(p, 200);
  const raw = await p.evaluate(() => JSON.parse(localStorage.getItem("datamap.v1")).raw ?? null);
  await p.reload(); await ready(p); await wait(p, 300);
  return want("saved", [raw, await val(p, "#sampleSel"), await p.isChecked("text=反转 Reverse"), (await val(p, "#raw")) === SAMPLES["us-pop"].csv], [null, "us-pop", true, true]);
});
// Sample text and labels exactly as 869172c published them (kept short: us-growth).
const OLD = JSON.parse(fs.readFileSync(new URL("./fixtures/session-869172c.json", import.meta.url), "utf8"));
await test("#12 returning visitors get the current sample", async (p) => {
  await stored(OLD)(p); await open(p);
  return want("text", (await val(p, "#raw")) === SAMPLES["us-growth"].csv, true) + want("source", await val(p, "#sourceInput"), SAMPLES["us-growth"].source);
});
await test("#12 returning visitors with own data lose only the sample's labels", async (p) => {
  await stored({ ...OLD, raw: CATS, subtitle: "my note" })(p); await open(p);
  return want("state", [await val(p, "#raw"), await val(p, "#chartTitle"), await val(p, "#chartSub"), await val(p, "#sourceInput"), (await txt(p, "#tiles")).includes("%")], [CATS, "", "my note", "", false]);
});
await test("#36 unknown saved settings fall back", async (p) => {
  await stored({ v: 2, sample: "gone", map: "mars", projection: "x", hue: "x", hue2: 5, method: "x", bins: 99, decimals: "99", keyIndex: -1, title: null })(p); await open(p);
  return want("drawn", await drawn(p), 51);
});

// --- phone
await test("#9 a tap shows the value and the page stays put", async (p) => {
  await open(p); await p.tap('[data-id="48"]'); await wait(p, 900);
  const s = await p.evaluate(() => ({ y: scrollY, tip: getComputedStyle(document.querySelector(".tooltip")).opacity, t: document.querySelector(".tooltip").textContent }));
  const over = await p.evaluate(() => { const r = document.querySelector("table.data td.num").getBoundingClientRect(); return r.right > innerWidth; });
  await p.selectOption("#sampleSel", "us-pop"); await wait(p);
  const stale = await p.$eval(".tooltip", (e) => getComputedStyle(e).opacity);
  return want("tap", [s.y, s.tip, s.t.includes("Texas"), over, stale], [0, "1", true, false, "0"]);
}, PHONE);
await test("#9 a desktop click keeps the page still and marks the row", async (p) => {
  await open(p); await p.click('[data-id="54"]'); await wait(p, 900);
  const r = await p.evaluate(() => { const t = document.querySelector('tr[data-id="54"]').getBoundingClientRect(), b = document.querySelector(".tw").getBoundingClientRect(); return [scrollY, t.top >= b.top && t.bottom <= b.bottom]; });
  return want("scroll, row in view", r, [0, true]);
});
await test("#31 long titles and sources are fully visible", async (p) => {
  await open(p); await p.selectOption("#sampleSel", "county-growth"); await p.waitForFunction(() => document.querySelectorAll("svg#map .region").length > 3000);
  return want("cut off", await p.$$eval("#chartTitle, #chartSub, #sourceInput", (n) => n.map((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)), [false, false, false]);
}, PHONE);
await test("#32 labels are readable, map has no blank band, starts in the top 40%", async (p) => {
  await open(p);
  const us = await p.evaluate(() => ({ px: parseFloat(getComputedStyle(document.querySelector("text.lbl")).fontSize) * document.querySelector("#map").getBoundingClientRect().width / 975, top: document.querySelector("#mapWrap").getBoundingClientRect().top }));
  await p.selectOption("#sampleSel", "world-gdp"); await p.waitForFunction(() => document.querySelectorAll("svg#map .region").length > 200);
  const gap = await p.evaluate(() => document.querySelector("#mapWrap").getBoundingClientRect().height - document.querySelector("#map").getBoundingClientRect().height);
  return want(JSON.stringify({ ...us, gap }), [us.px >= 7.5, us.top < 338, gap < 30], [true, true, true]);
}, PHONE);
await test("#33 touch targets and input text are large enough", async (p) => {
  await open(p);
  const small = await p.evaluate(() => [
    ...[...document.querySelectorAll(".panel button:not(.warn), .panel select, .panel .check, .panel input[type=range], .toolbar button")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 39.5).map((e) => "h " + (e.id || e.className || e.textContent)),
    ...[...document.querySelectorAll(".panel select, .panel textarea, .panel input[type=text], .panel input[type=number]")].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => "font " + (e.id || e.tagName)),
  ]);
  return (small.length ? small.join(", ") : "") + ((await p.$eval("#raw", (e) => e.offsetHeight)) < 120 ? " paste box too short" : "");
}, PHONE);

// --- keyboard and contrast
await test("#34 every control has a name, sorting and rows work from the keyboard", async (p) => {
  await open(p); await paste(p, "State,V\nCA,1\nTX,2\nMars,3\nOH,4");
  const unnamed = await p.$$eval("#panel select, #panel textarea, #panel input:not([type=file])", (n) => n.filter((e) => !e.labels?.length && !e.ariaLabel).length);
  await p.focus("#status .warn"); await p.keyboard.press("Enter"); await wait(p, 300);
  const opened = await p.$eval("#tableView", (e) => e.open);
  await p.focus("th:nth-child(2) button"); await p.keyboard.press("Enter");
  const sorted = await p.$eval("th:nth-child(2)", (e) => e.ariaSort);
  await p.focus("tbody tr"); await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter");
  return want("result", [unnamed, opened, sorted, await p.$$eval(".region.sel", (n) => n.map((e) => e.dataset.id))], [0, true, "ascending", ["39"]]);
});
for (const scheme of ["light", "dark"]) {
  await test(`#35 small text contrast, ${scheme}`, async (p) => {
    await open(p); await paste(p, "State,V\nCA,1\nTX,2\nMars,3\nOH,4");
    const low = await p.evaluate(() => {
      const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
      const lum = (c) => rgb(c).slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
      const bg = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && rgb(c)[3] !== 0) return c; } return "rgb(255,255,255)"; };
      return [...document.querySelectorAll(".group > h2, .hint, .status > *, .tile dt, .tile small, .legend span, .legend-title, .lg-na, .seg button, summary em, td.rank, .foot textarea")]
        .map((e) => { const a = lum(getComputedStyle(e).color), b = lum(bg(e)); return [(Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), e.className || e.tagName]; })
        .filter(([r]) => r < 4.5).map(([r, n]) => `${n} ${r.toFixed(2)}`);
    });
    return low.length ? [...new Set(low)].join(", ") : "";
  }, { colorScheme: scheme });
}

// Edge sometimes never confirms the close; exiting ends it anyway.
await Promise.race([browser.close(), new Promise((f) => setTimeout(f, 5000))]);
console.log(fails ? `\n${fails} FAILING` : "\nall browser checks pass");
process.exit(fails ? 1 : 0);

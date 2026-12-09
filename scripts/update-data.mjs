// Päivittää data.json:n virallisista rajapinnoista. Ajo: node scripts/update-data.mjs
// Node 20+ (sisäänrakennettu fetch). Ei riippuvuuksia.
// Jos jonkin mittarin haku epäonnistuu, sen vanhat arvot säilyvät ja virhe tulostetaan.
import { readFile, writeFile } from "node:fs/promises";

const DATA = new URL("../data.json", import.meta.url);
const PX = "https://pxdata.stat.fi/PxWeb/api/v1/fi/StatFin";

// StatFin-mittarit. Muuttujat ja arvot valitaan tekstin perusteella, koska koodit voivat muuttua.
// must = kaikkien pitää osua "Tiedot"-arvon tekstiin, prefer = osumat nostavat pisteitä.
// pick = muiden muuttujien arvon valinta (muuttujan nimi -> regex). Muuten valitaan "Yhteensä" tai ensimmäinen.
const STATFIN = [
  { id: "tyottomyysaste", folder: "tyti", table: "135z", start: "2023M06",
    must: [/työttömyysaste/i, /trendi/i], prefer: [/15\s*[-–]\s*74/] },
  { id: "tyollisyysaste", folder: "tyti", table: "135z", start: "2023M06",
    must: [/työllisyysaste/i, /trendi/i], prefer: [/20\s*[-–]\s*64/] },
  { id: "velkasuhde", folder: "jyev", table: "12sy", start: "2023Q2",
    must: [], prefer: [/bkt/i], pick: { "sektori": /julkisyhteisöt|^S13/i } },
  { id: "konkurssit", folder: "kony", table: "13fb", start: "2022M07", rolling12: true, baselinePeriod: "2023M06",
    must: [/konkurss/i], prefer: [/vireille/i, /yhteensä/i] },
  { id: "lapsikoyhyys", folder: "tjt", table: "128j", start: "2023",
    must: [/pienituloisuusaste/i], prefer: [], exclude: /pitkittyn/i, pick: { "ikä": /0\s*[-–]\s*17/, "sukupuoli": /yhteensä|kaikki/i } },
  { id: "pienituloiset", folder: "tjt", table: "128j", start: "2023",
    must: [/pienituloisuusaste/i], prefer: [], exclude: /pitkittyn/i, pick: { "ikä": /yhteensä|kaikki/i, "sukupuoli": /yhteensä|kaikki/i } },
];

const TOTAL = /^(yhteensä|kaikki|koko maa|total|sss)/i;

async function getJson(url, body) {
  const res = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

const tableCache = new Map();
async function tablePath(folder, code) {
  const key = folder + code;
  if (!tableCache.has(key)) {
    const list = await getJson(`${PX}/${folder}/`);
    const t = list.find((x) => x.type === "t" && x.id.includes(code));
    if (!t) throw new Error(`taulukkoa ${code} ei löydy kansiosta ${folder}`);
    tableCache.set(key, `${PX}/${folder}/${t.id}`);
  }
  return tableCache.get(key);
}

function chooseMeasure(v, cfg) {
  let best = null;
  v.valueTexts.forEach((t, i) => {
    if (!cfg.must.every((r) => r.test(t))) return;
    if (cfg.exclude && cfg.exclude.test(t)) return;
    const score = (cfg.prefer || []).filter((r) => r.test(t)).length * 100 - t.length;
    if (!best || score > best.score) best = { i, score };
  });
  if (!best) throw new Error(`ei sopivaa arvoa muuttujassa ${v.text}: ${v.valueTexts.join(" | ")}`);
  return v.values[best.i];
}

function chooseOther(v, cfg) {
  const rule = Object.entries(cfg.pick || {}).find(([name]) => v.text.toLowerCase().includes(name));
  const re = rule ? rule[1] : TOTAL;
  const i = v.valueTexts.findIndex((t, j) => re.test(t) || re.test(v.values[j]));
  return v.values[i >= 0 ? i : 0];
}

async function statfin(cfg) {
  const url = await tablePath(cfg.folder, cfg.table);
  const meta = await getJson(url);
  const query = meta.variables.map((v) => {
    let values;
    if (v.time) values = v.values.filter((p) => p >= cfg.start);
    else if (/tiedot/i.test(v.text)) values = [chooseMeasure(v, cfg)];
    else values = [chooseOther(v, cfg)];
    return { code: v.code, selection: { filter: "item", values } };
  });
  const js = await getJson(url, { query, response: { format: "json-stat2" } });
  const timeId = js.id.find((d) => js.role?.time?.includes(d)) || js.id.find((d) => js.size[js.id.indexOf(d)] > 1);
  const idx = js.dimension[timeId].category.index;
  const periods = Object.keys(idx).sort((a, b) => idx[a] - idx[b]);
  let series = periods.map((p, i) => [p, js.value[i]]).filter(([, v]) => v !== null);
  if (cfg.rolling12) {
    series = series.map(([p], i) => (i < 11 ? null : [p, series.slice(i - 11, i + 1).reduce((s, [, v]) => s + v, 0)])).filter(Boolean);
  }
  return series;
}

// Valtionvelka: Valtiokonttorin etusivun tilastouutinen, esim. "Valtionvelka oli marraskuun lopussa 201,5 miljardia euroa".
const KK = ["tammikuun", "helmikuun", "maaliskuun", "huhtikuun", "toukokuun", "kesäkuun", "heinäkuun", "elokuun", "syyskuun", "lokakuun", "marraskuun", "joulukuun"];
async function valtionvelka() {
  const html = await (await fetch("https://www.valtionvelka.fi")).text();
  const m = html.match(/Valtionvelka oli (\p{L}+) lopussa ([\d\s,]+) miljardia/u);
  if (!m) throw new Error("valtionvelka.fi: lukua ei löytynyt sivulta");
  const month = KK.indexOf(m[1].toLowerCase()) + 1;
  if (!month) throw new Error(`tuntematon kuukausi ${m[1]}`);
  const now = new Date();
  const year = month > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear();
  return [`${year}M${String(month).padStart(2, "0")}`, Number(m[2].replace(/\s/g, "").replace(",", "."))];
}

const data = JSON.parse(await readFile(DATA, "utf8"));
const byId = Object.fromEntries(data.indicators.map((x) => [x.id, x]));
let ok = 0, fail = 0;

for (const cfg of STATFIN) {
  const ind = byId[cfg.id];
  try {
    const series = await statfin(cfg);
    if (!series.length) throw new Error("tyhjä aikasarja");
    const basePeriod = cfg.baselinePeriod || cfg.start;
    const base = series.find(([p]) => p === basePeriod) || series[0];
    ind.series = series.filter(([p]) => p >= basePeriod);
    ind.baseline = { period: base[0], value: base[1] };
    const last = series.at(-1);
    ind.latest = { period: last[0], value: last[1] };
    ok++;
    console.log(`✓ ${cfg.id}: ${base[0]} ${base[1]} → ${last[0]} ${last[1]}`);
  } catch (e) {
    fail++;
    console.warn(`✗ ${cfg.id}: ${e.message}`);
  }
}

try {
  const [p, v] = await valtionvelka();
  const ind = byId.valtionvelka;
  ind.series = (ind.series || []).filter(([q]) => q !== p).concat([[p, v]]).sort();
  ind.latest = { period: p, value: v };
  ok++;
  console.log(`✓ valtionvelka: ${p} ${v}`);
} catch (e) {
  fail++;
  console.warn(`✗ valtionvelka: ${e.message}`);
}

data.updated = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Helsinki" });
await writeFile(DATA, JSON.stringify(data, null, 2) + "\n");
console.log(`Valmis: ${ok} onnistui, ${fail} epäonnistui.`);
if (ok === 0) process.exit(1);

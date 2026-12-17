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
  // Yritysdemografia: kasvuyritysten lukumäärä, kaikki toimialat. Vuositilasto, ilmestyy joulukuussa.
  { id: "kasvuyritykset", folder: "bdem", table: "157n", start: "2023",
    must: [/kasvuyritysten lukumäärä/i], prefer: [], exclude: /muutos/i, pick: { "toimiala": /^yhteensä/i } },
  // Taulukossa ei ole valmista ikäryhmää 0–17, joten aste lasketaan itse ikäryhmistä 0–3 … 16–17:
  // pienituloisten lasten määrä / kaikki lapset × 100 (sama 60 %:n raja kuin Tilastokeskuksella).
  { id: "lapsikoyhyys", folder: "tjt", table: "128j", start: "2023",
    ratio: { num: /^pienituloisten henkilöiden lukumäärä/i, den: /^asuntoväestö, henkilöä/i },
    pickAll: { "ikä": /^(0|4|8|12|16)\s*-\s*(3|7|11|15|17)$/ }, expectCount: { "ikä": 5 },
    pick: { "sukupuoli": /yhteensä|kaikki/i } },
  { id: "pienituloiset", folder: "tjt", table: "128j", start: "2023",
    must: [/pienituloisuusaste/i], prefer: [], exclude: /pitkittyn/i, pick: { "ikä": /yhteensä|kaikki/i, "sukupuoli": /yhteensä|kaikki/i } },
  { id: "pienituloisetlkm", folder: "tjt", table: "128j", start: "2023",
    must: [/^pienituloisten henkilöiden lukumäärä/i], prefer: [], exclude: /pitkittyn|kiinte/i, pick: { "ikä": /yhteensä|kaikki/i, "sukupuoli": /yhteensä|kaikki/i } },
  { id: "elinajanodote", folder: "kuol", table: "12am", start: "2023",
    must: [/elinajanodote/i], prefer: [], pick: { "sukupuoli": /yhteensä/i } },
  // Taulukossa 15au on vain vuodet 2024–, joten vuoden 2023 lähtötaso (5 972 €, Palkkarakenne 2023 -julkaisu)
  // on kirjattu data.json:iin käsin ja säilytetään (keepEarlier).
  { id: "hyvatuloraja", folder: "pra", table: "15au", start: "2023", keepEarlier: true,
    must: [/kokonaisansion 9\.\s*desiili/i], prefer: [], pick: { "sektori": /yhteensä/i, "sukupuoli": /yhteensä/i } },
];

const TOTAL = /^(yhteensä|kaikki|koko maa|total|sss)/i;

async function getJson(url, body) {
  // PxWeb rajoittaa kyselyitä (429), joten odotetaan ja yritetään uudelleen.
  for (let tries = 0; ; tries++) {
    const res = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
    if (res.status === 429 && tries < 3) { await new Promise((r) => setTimeout(r, 15000 * (tries + 1))); continue; }
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json();
  }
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
  if (process.env.DEBUG_PX) console.log(`  [${cfg.table}] ${v.text}: ${v.valueTexts[best.i]}`);
  return v.values[best.i];
}

function chooseOther(v, cfg) {
  const all = Object.entries(cfg.pickAll || {}).find(([name]) => v.text.toLowerCase().includes(name));
  if (all) {
    const vals = v.values.filter((c, j) => all[1].test(v.valueTexts[j].trim()) || all[1].test(c));
    const want = cfg.expectCount?.[all[0]];
    if (!vals.length || (want && vals.length !== want)) throw new Error(`muuttujasta ${v.text} löytyi ${vals.length} arvoa, odotettiin ${want ?? "vähintään 1"}`);
    return vals;
  }
  const rule = Object.entries(cfg.pick || {}).find(([name]) => v.text.toLowerCase().includes(name));
  const re = rule ? rule[1] : TOTAL;
  const i = v.valueTexts.findIndex((t, j) => re.test(t) || re.test(v.values[j]));
  // Jos säännölle ei löydy osumaa, virhe on parempi kuin hiljaa väärä luku (esim. koko väestö lasten sijaan).
  if (i < 0 && rule) throw new Error(`muuttujasta ${v.text} ei löytynyt arvoa ${re}: ${v.valueTexts.join(" | ")}`);
  if (process.env.DEBUG_PX) console.log(`  [${cfg.table}] ${v.text}: ${v.valueTexts[i >= 0 ? i : 0]}`);
  return [v.values[i >= 0 ? i : 0]];
}

function chooseRatio(v, cfg) {
  const find = (re) => {
    const j = v.valueTexts.findIndex((t) => re.test(t.trim()) && !/pitkittyn/i.test(t));
    if (j < 0) throw new Error(`ei arvoa ${re} muuttujassa ${v.text}`);
    return v.values[j];
  };
  return [find(cfg.ratio.num), find(cfg.ratio.den)];
}

async function statfin(cfg) {
  const url = await tablePath(cfg.folder, cfg.table);
  const meta = await getJson(url);
  const query = meta.variables.map((v) => {
    let values;
    if (v.time) values = v.values.filter((p) => p >= cfg.start);
    else if (/tiedot/i.test(v.text)) values = cfg.ratio ? chooseRatio(v, cfg) : [chooseMeasure(v, cfg)];
    else values = chooseOther(v, cfg);
    return { code: v.code, selection: { filter: "item", values } };
  });
  const js = await getJson(url, { query, response: { format: "json-stat2" } });
  const timeId = js.id.find((d) => js.role?.time?.includes(d)) || js.id.find((d) => js.size[js.id.indexOf(d)] > 1);
  const idx = js.dimension[timeId].category.index;
  const periods = Object.keys(idx).sort((a, b) => idx[a] - idx[b]);
  let series;
  if (cfg.ratio) {
    // Summataan osoittaja ja nimittäjä kaikkien valittujen ryhmien yli vuosittain.
    const ti = js.id.indexOf(timeId), ci = js.id.findIndex((d) => /content|tiedot/i.test(d));
    const [numCode] = query.find((q) => q.code === js.id[ci]).selection.values;
    const cIdx = js.dimension[js.id[ci]].category.index;
    const num = {}, den = {};
    js.value.forEach((val, flat) => {
      let rest = flat; const coord = [];
      for (let d = js.size.length - 1; d >= 0; d--) { coord[d] = rest % js.size[d]; rest = Math.floor(rest / js.size[d]); }
      const p = periods[coord[ti]];
      const bucket = coord[ci] === cIdx[numCode] ? num : den;
      bucket[p] = val === null || bucket[p] === null ? null : (bucket[p] || 0) + val;
    });
    series = periods.map((p) => [p, num[p] == null || !den[p] ? null : Math.round((num[p] / den[p]) * 1000) / 10]).filter(([, v]) => v !== null);
  } else {
    series = periods.map((p, i) => [p, js.value[i]]).filter(([, v]) => v !== null);
  }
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

// Ajetaan ensin, koska PxWeb rajoittaa kyselyitä ja 15iq on herkkä 429-virheelle.
try {
  console.log(`✓ asuntohinnat: ${await asuntohinnat()}`);
  ok++;
} catch (e) {
  fail++;
  console.warn(`✗ asuntohinnat: ${e.message}`);
}


for (const cfg of STATFIN) {
  const ind = byId[cfg.id];
  try {
    const series = await statfin(cfg);
    if (!series.length) throw new Error("tyhjä aikasarja");
    if (cfg.keepEarlier) series.unshift(...(ind.series || []).filter(([p]) => p < series[0][0]));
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

// Reaaliansiot: reaaliansioindeksi (ati), vuositaso 14un ja neljännesvuodet 14um, kaikki sektorit.
// Vuosimuutokset lasketaan indeksistä. series = indeksin taso, jotta muutos lähtötasosta 2023 näkyy palkkikaaviossa.
async function reaaliansiot() {
  const ind = byId.reaaliansiot;
  const base = { folder: "ati", must: [/reaaliansio/i], prefer: [/indeksi/i], exclude: /muutos|paino|lukum/i,
    pick: { "sektori": /^koko kansantalous/i } };
  const yearly = await statfin({ ...base, table: "14un", start: "2022" });
  const yoy = (a, b) => Math.round((a / b - 1) * 1000) / 10;
  const changes = yearly.slice(1).map(([p, v], i) => [p, yoy(v, yearly[i][1])]).filter(([p]) => p >= "2023");
  if (!changes.length) throw new Error("ei vuosimuutoksia");
  ind.yoy = changes;
  const b = yearly.find(([p]) => p === "2023");
  if (!b) throw new Error("vuoden 2023 indeksi puuttuu");
  ind.series = yearly.filter(([p]) => p >= "2023");
  ind.baseline = { period: "2023", value: b[1] };
  ind.latest = { period: yearly.at(-1)[0], value: yearly.at(-1)[1] };
  // Uusin neljännes verrattuna vuotta aiempaan, jos se on uudempi kuin viimeisin kokonainen vuosi.
  try {
    const q = await statfin({ ...base, table: "14um", start: "2022Q1" });
    const [lp, lv] = q.at(-1);
    const prev = q.find(([p]) => p === `${+lp.slice(0, 4) - 1}${lp.slice(4)}`);
    ind.quarter = prev && lp.slice(0, 4) > ind.latest.period ? { period: lp, yoy: yoy(lv, prev[1]) } : null;
  } catch (e) {
    console.warn(`  (reaaliansiot, neljännes: ${e.message})`);
  }
  return `${changes.map(([p, v]) => `${p} ${v}`).join(", ")}${ind.quarter ? `; ${ind.quarter.period} ${ind.quarter.yoy}` : ""}`;
}
try {
  console.log(`✓ reaaliansiot: ${await reaaliansiot()}`);
  ok++;
} catch (e) {
  fail++;
  console.warn(`✗ reaaliansiot: ${e.message}`);
}

// Kotitalouksien reaalitulot: tulonjakotilasto tjt 11wh, käytettävissä oleva rahatulo kulutusyksikköä kohden,
// keskiarvo koko väestöstä. Tilastokeskus ilmoittaa euromäärät uusimman tilastovuoden rahassa, joten muutokset ovat reaalisia.
async function kotitaloustulot() {
  const ind = byId.kotitaloustulot;
  const base = { folder: "tjt", table: "11wh", start: "2023", prefer: [], pick: { "tulokymmenys": /^yhteensä/i } };
  const level = await statfin({ ...base, must: [/^käytettävissä oleva rahatulo kulutusyksikköä kohden, keskiarvo/i] });
  const changes = await statfin({ ...base, must: [/^vuosimuutos \(%\), käytettävissä oleva rahatulo kulutusyksikköä kohden, keskiarvo/i] });
  const b = level.find(([p]) => p === "2023");
  if (!b || !changes.length) throw new Error("vuoden 2023 luvut puuttuvat");
  ind.series = level;
  ind.baseline = { period: "2023", value: b[1] };
  ind.latest = { period: level.at(-1)[0], value: level.at(-1)[1] };
  ind.yoy = changes;
  ind.quarter = null;
  return `${level.map(([p, v]) => `${p} ${v} €`).join(", ")}; muutokset ${changes.map(([p, v]) => `${p} ${v}`).join(", ")}`;
}
try {
  console.log(`✓ kotitaloustulot: ${await kotitaloustulot()}`);
  ok++;
} catch (e) {
  fail++;
  console.warn(`✗ kotitaloustulot: ${e.message}`);
}

// Asuntojen hinnat: kuukausitaulukko 15iq (2025=100) alkaa vasta 2025M01. Lähtötaso on vuoden 2023 keskiarvo
// vuositaulukosta 13mq (2020=100), muunnettuna samaan perusvuoteen: 100 × indeksi 2023 / indeksi 2025.
async function asuntohinnat() {
  const ind = byId.asuntohinnat;
  const base = { folder: "ashi", must: [/indeksi/i], prefer: [], exclude: /muutos|lukum|neliö|kauppa|kpl/i,
    pick: { "alue": /^koko maa/i, "talotyyppi": /yhteensä/i, "huoneluku": /yhteensä/i } };
  const yearly = await statfin({ ...base, table: "13mq", start: "2023" });
  const monthly = await statfin({ ...base, table: "15iq", start: "2025M01" });
  const y = Object.fromEntries(yearly);
  if (!y["2023"] || !y["2025"] || !monthly.length) throw new Error("vuosien 2023 ja 2025 tai kuukausien luvut puuttuvat");
  const r = (v) => Math.round(v * 10) / 10;
  const series = yearly.map(([p, v]) => [p, r((100 * v) / y["2025"])]);
  const last = monthly.at(-1);
  ind.series = series.concat([last]);
  ind.baseline = { period: "2023", value: series.find(([p]) => p === "2023")[1], offset: "vuosi 2023" };
  ind.latest = { period: last[0], value: last[1] };
  return `${series.map(([p, v]) => `${p} ${v}`).join(", ")} → ${last[0]} ${last[1]}`;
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

// THL Sotkanet: vuositason indikaattorit koko maasta (alue 658 = Koko maa).
const SOTKANET = [
  { id: "terveyskeskus7pv", indicator: 6411, start: 2023 },
];
for (const cfg of SOTKANET) {
  try {
    const ind = byId[cfg.id];
    const years = Array.from({ length: new Date().getFullYear() - cfg.start + 1 }, (_, k) => `years=${cfg.start + k}`).join("&");
    const rows = await getJson(`https://sotkanet.fi/rest/1.1/json?indicator=${cfg.indicator}&${years}&genders=total`);
    const series = rows.filter((r) => r.region === 658 && r.value != null).map((r) => [String(r.year), r.value]).sort();
    if (!series.length) throw new Error("tyhjä aikasarja");
    const base = series.find(([p]) => p === String(cfg.start)) || series[0];
    ind.series = series;
    ind.baseline = { period: base[0], value: base[1] };
    ind.latest = { period: series.at(-1)[0], value: series.at(-1)[1] };
    ok++;
    console.log(`✓ ${cfg.id}: ${base[0]} ${base[1]} → ${ind.latest.period} ${ind.latest.value}`);
  } catch (e) {
    fail++;
    console.warn(`✗ ${cfg.id}: ${e.message}`);
  }
}

data.updated = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Helsinki" });
await writeFile(DATA, JSON.stringify(data, null, 2) + "\n");
console.log(`Valmis: ${ok} onnistui, ${fail} epäonnistui.`);
if (ok === 0) process.exit(1);

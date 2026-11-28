#!/usr/bin/env node
// Phase 3 — Universal Blueprint Synthesis (seeksophie.com, Surabaya–Banyuwangi–Bali)
// 1) Recomputes visibleWordCount (strips <script>/<style>).
// 2) Extracts faqs + linkableFaqsData fan-out from pageProps.
// 3) Synthesises a domain-agnostic IA blueprint.
import { load } from "cheerio";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const RAW = join(ROOT, "audit", "raw");
const BLUEPRINT_DIR = join(ROOT, "blueprints");
const OUT = join(BLUEPRINT_DIR, "universal-ia-blueprint.json");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DELAY_MS = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countWords = (s) => (s.match(/[\p{L}\p{N}]+/gu) || []).length;
const avg = (arr) => arr.length ? +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2) : 0;

const LANG = new Set(["id","zh","ms","de","nl","en"]);

function classifyTarget(url) {
  try {
    const u = new URL(url);
    if (u.host !== "www.seeksophie.com" && u.host !== "seeksophie.com") return { internal: false };
    let segs = u.pathname.split("/").filter(Boolean);
    let lang = "en", rest = segs;
    if (segs.length && LANG.has(segs[0].toLowerCase())) { lang = segs[0].toLowerCase(); rest = segs.slice(1); }
    const first = rest[0];
    let archetype;
    if (!first) archetype = "home";
    else if (first === "experiences") archetype = "experiences";
    else if (first === "hosts") archetype = "hosts";
    else if (first === "collections") archetype = "collections";
    else if (first === "magazine") archetype = "magazine";
    else if (first === "cities") archetype = "cities";
    else if (first === "countries") archetype = "countries";
    else if (first === "itineraries") archetype = "itineraries";
    else if (first === "best-of-seek-sophie") archetype = "best-of";
    else if (first === "ambassador") archetype = "ambassador";
    else archetype = "static";
    return { internal: true, archetype, lang, path: u.pathname };
  } catch { return { internal: false }; }
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": UA } });
  return { text: await res.text(), status: res.status };
}

function extractFaqFanOut(pageProps) {
  let list = [], source = "none";
  if (Array.isArray(pageProps.faqs)) { list = pageProps.faqs; source = "faqs[]"; }
  else if (pageProps.faqs && Array.isArray(pageProps.faqs.data)) { list = pageProps.faqs.data; source = "faqs.data[]"; }
  else if (pageProps.linkableFaqsData && Array.isArray(pageProps.linkableFaqsData.data)) { list = pageProps.linkableFaqsData.data; source = "linkableFaqsData.data[]"; }

  const faqs = list.map((q) => {
    const answerHtml = q.formattedAnswer || "";
    const $a = load(answerHtml);
    const answerText = $a.text() || "";
    const links = [];
    $a("a[href]").each((_, el) => { const h = $a(el).attr("href"); if (h) links.push(h); });
    const archCount = {};
    for (const l of links) {
      const t = classifyTarget(l);
      if (t.internal) archCount[t.archetype] = (archCount[t.archetype] || 0) + 1;
    }
    return {
      question: (q.question || q.groupTitle || "").trim(),
      groupTitle: (q.groupTitle || "").trim(),
      answerWordCount: countWords(answerText),
      featured: !!q.featured,
      linkCount: links.length,
      internalTargetArchetypes: archCount,
    };
  });

  const fanOutArch = {};
  for (const f of faqs) for (const [a, c] of Object.entries(f.internalTargetArchetypes)) fanOutArch[a] = (fanOutArch[a] || 0) + c;

  return {
    count: faqs.length,
    source,
    answerWordCountTotal: faqs.reduce((s, f) => s + f.answerWordCount, 0),
    avgAnswerWords: faqs.length ? +(faqs.reduce((s, f) => s + f.answerWordCount, 0) / faqs.length).toFixed(1) : 0,
    fanOutByArchetype: fanOutArch,
    questions: faqs.map((f) => f.question),
  };
}

function collectJsonLdTypes(blocks) {
  const types = new Set();
  for (const b of blocks || []) {
    if (b.parsed == null) continue;
    const arr = Array.isArray(b.parsed) ? b.parsed : [b.parsed];
    for (const n of arr) {
      if (n["@type"]) types.add(n["@type"]);
      if (n["@graph"]) for (const g of n["@graph"]) if (g && g["@type"]) types.add(g["@type"]);
    }
  }
  return [...types];
}

function pagePropsKeys(rec) {
  const pp = rec.nextData && rec.nextData.pageProps;
  return pp && typeof pp === "object" ? Object.keys(pp) : [];
}

// Generic role mapping (domain-agnostic)
const ROLE = {
  magazine: { role: "TOFU_Guide", funnel: "top", intent: "informational" },
  itineraries: { role: "TOFU_Guide", funnel: "top", intent: "informational" },
  cities: { role: "MOFU_Hub", funnel: "middle", intent: "navigational" },
  collections: { role: "MOFU_Hub", funnel: "middle", intent: "navigational" },
  experiences: { role: "BOFU_Product", funnel: "bottom", intent: "transactional" },
  hosts: { role: "Entity_Host", funnel: "entity", intent: "entity" },
  locale_id: { role: "Locale_Layer", funnel: "cross-cutting", intent: "localized variant" },
};

async function main() {
  await mkdir(BLUEPRINT_DIR, { recursive: true });
  const files = (await readdir(RAW)).filter((f) => f.endsWith(".json"));
  const recs = [];
  for (const f of files) {
    const d = JSON.parse(await readFile(join(RAW, f), "utf8"));
    recs.push({ file: f, data: d });
  }

  // ---- Correction pass ----
  for (let i = 0; i < recs.length; i++) {
    const { file, data } = recs[i];
    if (i > 0) await sleep(DELAY_MS);
    try {
      const { text, status } = await fetchText(data.url);
      const $ = load(text);
      $("script, style").remove();
      const visibleText = $("body").text() || "";
      const visibleWordCount = countWords(visibleText);
      const visibleImages = $("img").length;
      const density = +((visibleImages / Math.max(1, visibleWordCount)) * 1000).toFixed(2);
      const pageProps = (data.nextData && data.nextData.pageProps) || {};
      const faqFanOut = extractFaqFanOut(pageProps);
      data.corrections = { visibleWordCount, visibleImages, imageDensityPer1kVisibleWords: density, fetchStatus: status };
      data.faqFanOut = faqFanOut;
      await writeFile(join(RAW, file), JSON.stringify(data, null, 2), "utf8");
      console.log("  corrected " + file + " -> visibleWords=" + visibleWordCount + " imgs=" + visibleImages + " density=" + density + " faqs=" + faqFanOut.count);
    } catch (e) {
      data.corrections = { error: String(e) };
      console.log("  ERROR " + file + " " + String(e));
    }
  }

  // ---- Synthesis ----
  const byArch = {};
  for (const { data } of recs) (byArch[data.archetype] ||= []).push(data);

  const archStats = {};
  for (const [arch, list] of Object.entries(byArch)) {
    const st = list.map((r) => r.stats || {});
    const h1 = avg(st.map((s) => s.h1 || 0));
    const h2 = avg(st.map((s) => s.h2 || 0));
    const h3 = avg(st.map((s) => s.h3 || 0));
    const vw = avg(list.map((r) => (r.corrections && r.corrections.visibleWordCount) || 0));
    const vi = avg(list.map((r) => (r.corrections && r.corrections.visibleImages) || 0));
    const density = avg(list.map((r) => (r.corrections && r.corrections.imageDensityPer1kVisibleWords) || 0));
    const faqCount = avg(list.map((r) => (r.faqFanOut && r.faqFanOut.count) || 0));
    const ldTypes = [...new Set(list.flatMap((r) => collectJsonLdTypes(r.jsonLd || [])))];
    const ppKeys = [...new Set(list.flatMap((r) => pagePropsKeys(r)))];
    const linkOut = aggregateLinkOut(list);
    archStats[arch] = { h1, h2, h3, visibleWordCount: vw, visibleImages: vi, imageDensityPer1kVisibleWords: density, faqCount, jsonLdTypes: ldTypes, pagePropsKeys: ppKeys, linkOut };
  }

  function aggregateLinkOut(list) {
    const sum = {};
    for (const r of list) for (const [k, v] of Object.entries((r.internalLinkGraph || {}).byArchetype || {})) sum[k] = (sum[k] || 0) + v;
    const out = {};
    for (const [k, v] of Object.entries(sum)) out[k] = +(v / list.length).toFixed(1);
    return out;
  }

  const stages = [];
  const STAGE_DEFS = [
    { id: "TOFU_Guide", label: "TOFU — Guide", archetypes: ["magazine", "itineraries"] },
    { id: "MOFU_Hub", label: "MOFU — City / Collection Hub", archetypes: ["cities", "collections"] },
    { id: "BOFU_Product", label: "BOFU — Product", archetypes: ["experiences"] },
    { id: "Entity_Host", label: "Entity — Host Profile", archetypes: ["hosts"] },
  ];
  for (const s of STAGE_DEFS) {
    const members = s.archetypes.filter((a) => archStats[a]);
    const h1 = avg(members.map((a) => archStats[a].h1));
    const h2 = avg(members.map((a) => archStats[a].h2));
    const h3 = avg(members.map((a) => archStats[a].h3));
    const density = avg(members.map((a) => archStats[a].imageDensityPer1kVisibleWords));
    const faqCount = avg(members.map((a) => archStats[a].faqCount));
    const ldTypes = [...new Set(members.flatMap((a) => archStats[a].jsonLdTypes))];
    const ppKeys = [...new Set(members.flatMap((a) => archStats[a].pagePropsKeys))];
    const linkOut = {};
    for (const a of members) for (const [k, v] of Object.entries(archStats[a].linkOut)) linkOut[k] = Math.max(linkOut[k] || 0, v);
    stages.push({
      id: s.id, label: s.label, archetypes: members, funnelPosition: ROLE[members[0]].funnel, intent: ROLE[members[0]].intent,
      metrics: {
        headingRatio: { h1: +h1.toFixed(1), h2: +h2.toFixed(1), h3: +h3.toFixed(1), string: "1 : " + h2.toFixed(1) + " : " + h3.toFixed(1) },
        imageDensityPer1kVisibleWords: +density.toFixed(2),
        avgFaqQuestionsPerPage: +faqCount.toFixed(1),
        jsonLdTypes: ldTypes,
        pagePropsKeys: ppKeys,
        internalLinksOut: linkOut,
      },
    });
  }

  // cross-archetype matrix
  const matrix = {};
  for (const [src, list] of Object.entries(byArch)) matrix[src] = aggregateLinkOut(list);

  // Q&A fan-out (aggregate)
  const qaFanOut = { totalQuestions: 0, byArchetype: {}, byFanOutTarget: {}, avgAnswerWords: 0 };
  const allFaqs = [];
  for (const { data } of recs) {
    const f = data.faqFanOut;
    if (!f) continue;
    qaFanOut.totalQuestions += f.count;
    qaFanOut.byArchetype[data.archetype] = (qaFanOut.byArchetype[data.archetype] || 0) + f.count;
    for (const [a, c] of Object.entries(f.fanOutByArchetype)) qaFanOut.byFanOutTarget[a] = (qaFanOut.byFanOutTarget[a] || 0) + c;
    if (f.count) allFaqs.push(f);
  }
  qaFanOut.avgAnswerWords = allFaqs.length ? avg(allFaqs.map((f) => f.avgAnswerWords)) : 0;

  const blueprint = {
    meta: {
      title: "Universal Information-Architecture Blueprint",
      version: "1.0.0",
      domainAgnostic: true,
      sourceDomain: "seeksophie.com",
      sourceCluster: "Surabaya–Banyuwangi(Ijen)–Bali (Indonesia)",
      generatedAt: new Date().toISOString(),
      generator: "scripts/phase3-blueprint.mjs",
      sample: "21 pages / 7 archetypes (incl. 3 /id/ locale variants)",
    },
    roleMapping: ROLE,
    funnelModel: stages,
    crossArchetypeLinkMatrix: matrix,
    qaQueryFanOut: qaFanOut,
    localeLayer: {
      note: "Setiap archetype punya varian /{locale}/ dengan konten yang diterjemahkan penuh (bukan duplikat). Struktur heading, JSON-LD, dan pageProps identik; teks (H1, title, FAQ, body) dilokalkan. Template lokal: /{locale}/{path-sama}.",
      observedLocales: ["id", "zh", "ms", "de", "nl"],
      translatedSample: { id: "Tur Gunung Bromo Terbaik / Segala yang Perlu Kamu Ketahui tentang Gunung Ijen, Indonesia" },
    },
    principles: [
      "Satu H1 per halaman sebagai anchor entity; kedalaman H2/H3 tumbuh seiring niat (informasional < navigasional < transaksional).",
      "Kepadatan gambar menurun dari entitas (image-heavy) ke editorial (text-forward); produk/hub berada di tengah.",
      "Setiap halaman menautkan satu level 'naik' (ke hub/destinasi) dan satu level 'turun' (ke produk/sub-koleksi/entitas terkait).",
      "FAQ/query fan-out menanam internal link bermakna dari jawaban ke produk/koleksi/hub, memperkuat topical cluster.",
      "JSON-LD mengikuti jenis entitas: Article+Product (panduan), TouristDestination/Product (hub), Product+TouristTrip (produk), Organization (entitas).",
      "pageProps adalah kontrak data per-archetype: daftar terkait, FAQ, review, dan translations/locale selalu ada.",
    ],
  };

  await writeFile(OUT, JSON.stringify(blueprint, null, 2), "utf8");
  console.log("\nWrote " + OUT);
  console.log("QA fan-out total questions:", qaFanOut.totalQuestions);
}

main().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env node
// Phase 2 — Deep Anatomy Extraction for seeksophie.com
// Scoped strictly to the Surabaya–Banyuwangi(Ijen)–Bali cluster.
// fetch + cheerio, with automatic playwright fallback (only if no JSON-LD / headings).
// 1.5s delay between requests. Writes per-page anatomy to audit/raw/*.json
// and a comparison summary to audit/phase2-summary.json.
import { load } from "cheerio";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const AUDIT = resolve(ROOT, "audit");
const RAW = resolve(AUDIT, "raw");
const SITEMAP = resolve(AUDIT, "sitemap-map.json");
const SUMMARY = resolve(AUDIT, "phase2-summary.json");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const DELAY_MS = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GEO_KEYWORDS = ["surabaya","banyuwangi","ijen","bromo","tumpak-sewu","east-java","bali","ubud","canggu","batur","nusa-penida"];
const LANG = new Set(["id","zh","ms","de","nl","en"]);

// Deterministic primary sample set (curated from sitemap-map.json via geo keyword filter).
const PRIMARY = [
  { archetype: "magazine", url: "https://www.seeksophie.com/magazine/a/everything-you-need-to-know-about-mount-ijen-indonesia", note: "Ijen guide" },
  { archetype: "magazine", url: "https://www.seeksophie.com/magazine/a/mt-bromo-java-guide", note: "Bromo guide" },
  { archetype: "magazine", url: "https://www.seeksophie.com/magazine/a/things-to-do-bali", note: "Bali guide" },
  { archetype: "itineraries", url: "https://www.seeksophie.com/itineraries/bali-7-days-itinerary-first-time", note: "Bali itinerary" },
  { archetype: "itineraries", url: "https://www.seeksophie.com/itineraries/8-days-bali-ubud-canggu-penida", note: "Bali Ubud/Canggu/Penida itinerary" },
  { archetype: "itineraries", url: "https://www.seeksophie.com/itineraries/bali-ubud-7-days-itinerary", note: "Bali Ubud itinerary" },
  { archetype: "collections", url: "https://www.seeksophie.com/collections/surabaya-mount-bromo-experiences-cl2ze62e57", note: "Surabaya/Bromo collection" },
  { archetype: "collections", url: "https://www.seeksophie.com/collections/banyuwangi-ijen-experiences-c4k5v6n6ze", note: "Banyuwangi/Ijen collection" },
  { archetype: "collections", url: "https://www.seeksophie.com/collections/bali-things-to-do-in-bali-cxp5wyxzr0", note: "Bali collection" },
  { archetype: "cities", url: "https://www.seeksophie.com/cities/surabaya", note: "Surabaya city landing" },
  { archetype: "cities", url: "https://www.seeksophie.com/cities/banyuwangi", note: "Banyuwangi city landing" },
  { archetype: "cities", url: "https://www.seeksophie.com/cities/bali", note: "Bali city landing" },
  { archetype: "experiences", url: "https://www.seeksophie.com/experiences/surabaya-4d3n-bromo-ijen-tumpak-sewu-waterfall-rainbow-village-trip-ow8jke3qjp", note: "Surabaya Bromo+Ijen+Tumpak Sewu (p=1.0)" },
  { archetype: "experiences", url: "https://www.seeksophie.com/experiences/banyuwangi-ijen-blue-flame-trek-return-transport-from-bali-o035rod159", note: "Banyuwangi Ijen blue flame (p=1.0)" },
  { archetype: "experiences", url: "https://www.seeksophie.com/experiences/bali-mount-batur-sunrise-trek-bali-sunrise-trekking-owe5op3mjo", note: "Bali Mt Batur sunrise (p=1.0)" },
];

// ---- helpers ----
async function fetchText(url) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": UA, "Accept": "text/html" } });
  const text = await res.text();
  return { text, status: res.status, finalUrl: res.url };
}

async function fetchHtmlWithFallback(url) {
  const { text, status, finalUrl } = await fetchText(url);
  const $ = load(text);
  const hasHeading = $("h1, h2, h3").length > 0;
  const hasJsonLd = $('script[type="application/ld+json"]').length > 0;
  if (hasHeading && hasJsonLd) return { html: text, status, finalUrl, method: "cheerio" };
  try {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const html = await page.content();
    await browser.close();
    return { html, status: 200, finalUrl: url, method: "playwright" };
  } catch (e) {
    return { html: text, status, finalUrl, method: "cheerio", fallbackError: "playwright unavailable: " + String(e).slice(0, 120) };
  }
}

function textContent(node) {
  if (!node) return "";
  if (node.type === "text") return node.data || "";
  if (node.type === "tag" || node.type === "root") return (node.children || []).map(textContent).join("");
  return "";
}
function countWords(s) {
  return (s.match(/[\p{L}\p{N}]+/gu) || []).length;
}

// Walk the DOM in document order; attribute words & images to the deepest active heading section.
function extractHeadings($) {
  const headings = [];
  const stack = [];
  const rootNode = $.root().get(0);
  function visit(node) {
    for (const k of node.children || []) {
      const t = k.type;
      if (t === "tag") {
        const name = (k.name || "").toLowerCase();
        if (name === "h1" || name === "h2" || name === "h3") {
          const level = Number(name[1]);
          while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
          const text = textContent(k).replace(/\s+/g, " ").trim();
          const sec = { level, text, words: 0, images: 0 };
          stack.push(sec);
          headings.push(sec);
        } else {
          if (name === "img" && stack.length) stack[stack.length - 1].images += 1;
          visit(k);
        }
      } else if (t === "text") {
        const w = countWords(k.data || "");
        if (w && stack.length) stack[stack.length - 1].words += w;
      }
      // ignore script/style/comment/directive/cdata
    }
  }
  visit(rootNode);
  return headings;
}

function buildTree(headings) {
  const root = { level: 0, children: [] };
  const stack = [root];
  for (const h of headings) {
    const node = { level: h.level, text: h.text, words: h.words, images: h.images, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root.children;
}

function extractJsonLd($) {
  const blocks = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).html() || $(el).text() || "";
    let parsed = null, error = null;
    try { parsed = JSON.parse(raw); } catch (e) { error = String(e); }
    blocks.push({ raw: raw.slice(0, 200000), parsed, error });
  });
  return blocks;
}

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "object") return "object";
  return typeof v;
}
function summarize(obj) {
  if (obj === null) return { type: "null" };
  if (Array.isArray(obj)) return { type: "array", length: obj.length, first: obj.length ? summarize(obj[0]) : null };
  if (typeof obj === "object") {
    const keys = [];
    for (const k of Object.keys(obj).slice(0, 200)) {
      const v = obj[k];
      keys.push({ key: k, type: typeOf(v), len: (typeof v === "string" ? v.length : Array.isArray(v) ? v.length : undefined) });
    }
    return { type: "object", keyCount: Object.keys(obj).length, keys };
  }
  return { type: typeof obj, sample: typeof obj === "string" ? obj.slice(0, 100) : obj };
}

function extractNextData($) {
  const out = { present: false, pageProps: null, pagePropsKeys: [], buildId: null };
  const el = $('#__NEXT_DATA__').first();
  if (!el.length) return out;
  const raw = el.html() || "";
  try {
    const data = JSON.parse(raw);
    out.present = true;
    out.buildId = data.buildId || null;
    const pageProps = data.props && data.props.pageProps;
    out.pageProps = pageProps;
    out.pagePropsKeys = pageProps && typeof pageProps === "object" ? summarize(pageProps) : null;
  } catch (e) {
    out.present = false;
    out.error = String(e);
  }
  return out;
}

function classifyTarget(url) {
  try {
    const u = new URL(url);
    if (u.host !== "www.seeksophie.com" && u.host !== "seeksophie.com") return { internal: false };
    let segs = u.pathname.split("/").filter(Boolean);
    let lang = "en", rest = segs;
    if (segs.length && LANG.has(segs[0].toLowerCase())) { lang = segs[0].toLowerCase(); rest = segs.slice(1); }
    const first = rest[0];
    let archetype, subtype;
    if (!first) { archetype = "home"; subtype = "home"; }
    else if (first === "experiences") { archetype = "experiences"; subtype = "experience"; }
    else if (first === "hosts") { archetype = "hosts"; subtype = "plain"; }
    else if (first === "collections") { archetype = "collections"; subtype = rest.length >= 3 ? "sub-collection" : "collection"; }
    else if (first === "magazine") { archetype = "magazine"; subtype = rest[1] === "a" ? "article" : "other"; }
    else if (first === "cities") { archetype = "cities"; subtype = rest.length >= 3 ? rest[2] : "landing"; }
    else if (first === "countries") { archetype = "countries"; subtype = rest.length >= 3 ? rest[2] : "landing"; }
    else if (first === "itineraries") { archetype = "itineraries"; subtype = "itinerary"; }
    else if (first === "best-of-seek-sophie") { archetype = "best-of"; subtype = "list"; }
    else if (first === "ambassador") { archetype = "ambassador"; subtype = "page"; }
    else { archetype = "static"; subtype = first; }
    return { internal: true, host: u.host, path: u.pathname, lang, archetype, subtype };
  } catch {
    return { internal: false };
  }
}

function extractInternalLinks($, baseUrl) {
  const map = new Map();
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    if (!href) return;
    let abs;
    try { abs = new URL(href, baseUrl); } catch { return; }
    const t = classifyTarget(abs.href);
    if (!t.internal) return;
    const text = ($(el).text() || "").replace(/\s+/g, " ").trim().slice(0, 200);
    const key = abs.pathname + abs.search;
    if (!map.has(key)) map.set(key, { href: abs.href, path: abs.pathname, ...t, count: 0, anchorTexts: [] });
    const rec = map.get(key);
    rec.count += 1;
    if (text && !rec.anchorTexts.includes(text) && rec.anchorTexts.length < 6) rec.anchorTexts.push(text);
  });
  return [...map.values()];
}

function extractAnatomy(html, url, archetype, note) {
  const $ = load(html);
  const headings = extractHeadings($);
  const jsonLd = extractJsonLd($);
  const nextData = extractNextData($);
  const internalLinks = extractInternalLinks($, url);

  const title = $("title").first().text().trim();
  const metaDescription = $('meta[name="description"]').attr("content") || null;
  const canonical = $('link[rel="canonical"]').attr("href") || null;
  const hreflang = [];
  $('link[rel="alternate"][hreflang]').each((_, el) => hreflang.push({ hreflang: $(el).attr("hreflang"), href: $(el).attr("href") }));

  const totalImages = $("img").length;
  const totalWords = countWords($("body").text() || "");

  const byArch = {};
  for (const l of internalLinks) byArch[l.archetype] = (byArch[l.archetype] || 0) + 1;

  const h1 = headings.filter(h => h.level === 1).length;
  const h2 = headings.filter(h => h.level === 2).length;
  const h3 = headings.filter(h => h.level === 3).length;

  return {
    url, archetype, note,
    fetchedAt: new Date().toISOString(),
    meta: { title, metaDescription, canonical, hreflang },
    stats: {
      h1, h2, h3, totalHeadings: headings.length,
      totalWords, totalImages,
      imageToWordRatio: +((totalImages / Math.max(1, totalWords)) * 1000).toFixed(2),
      jsonLdBlocks: jsonLd.length,
      internalLinkCount: internalLinks.length,
    },
    headingHierarchy: buildTree(headings),
    headings,
    jsonLd,
    nextData,
    internalLinkGraph: {
      outgoingCount: internalLinks.length,
      byArchetype: byArch,
      outgoing: internalLinks.map(l => ({ href: l.href, archetype: l.archetype, subtype: l.subtype, lang: l.lang, count: l.count, anchorTexts: l.anchorTexts })),
    },
  };
}

function slugify(u) {
  let p;
  try { p = new URL(u).pathname; } catch { p = u; }
  return p.replace(/^\//, "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 90) || "root";
}

async function main() {
  await mkdir(RAW, { recursive: true });
  const sm = JSON.parse(await readFile(SITEMAP, "utf8"));
  const idxByLoc = new Map(sm.urlIndex.map(u => [u.loc, u]));

  const allRecords = [];
  const hostCandidates = [];
  const idCandidates = [];

  // Pass 1 — primary 15 pages
  for (let i = 0; i < PRIMARY.length; i++) {
    const s = PRIMARY[i];
    if (i > 0) await sleep(DELAY_MS);
    let rec;
    try {
      const { html, status, finalUrl, method, fallbackError } = await fetchHtmlWithFallback(s.url);
      rec = extractAnatomy(html, s.url, s.archetype, s.note);
      rec.fetch = { status, finalUrl, method, fallbackError: fallbackError || null };
    } catch (e) {
      rec = { url: s.url, archetype: s.archetype, note: s.note, error: String(e) };
    }
    const file = slugify(s.url) + ".json";
    rec.file = file;
    await writeFile(resolve(RAW, file), JSON.stringify(rec, null, 2), "utf8");
    allRecords.push(rec);

    // collect host links
    for (const l of (rec.internalLinkGraph && rec.internalLinkGraph.outgoing) || []) {
      if (l.archetype === "hosts") hostCandidates.push(l.href);
    }
    // collect hreflang id from sitemap (primary is en, so id alternate lives in sitemap)
    const sitemapEntry = idxByLoc.get(s.url);
    if (sitemapEntry) {
      const idAlt = (sitemapEntry.hreflang || []).find(h => h.hreflang === "id");
      if (idAlt && idAlt.href) idCandidates.push(idAlt.href);
    }
    console.log("  [" + s.archetype + "] " + s.url + " -> " + file + " (h" + (rec.stats ? rec.stats.h1 : "?") + ")");
  }

  // Pass 2 selection — hosts (from experience internal links, prefer geo-matched)
  const seenHosts = [...new Set(hostCandidates)];
  const geoMatch = (u) => GEO_KEYWORDS.some(k => u.toLowerCase().includes(k));
  const rankedHosts = [...seenHosts].sort((a, b) => (geoMatch(b) ? 1 : 0) - (geoMatch(a) ? 1 : 0));
  const chosenHosts = rankedHosts.slice(0, 3);

  // Pass 2 selection — locale_id (Ijen guide, Surabaya/Bromo collection, Bali guide)
  const idWanted = [
    "https://www.seeksophie.com/magazine/a/everything-you-need-to-know-about-mount-ijen-indonesia",
    "https://www.seeksophie.com/collections/surabaya-mount-bromo-experiences-cl2ze62e57",
    "https://www.seeksophie.com/magazine/a/things-to-do-bali",
  ].map(u => (idxByLoc.get(u) && (idxByLoc.get(u).hreflang || []).find(h => h.hreflang === "id")) ? (idxByLoc.get(u).hreflang.find(h => h.hreflang === "id").href) : null).filter(Boolean);
  const chosenId = idWanted.slice(0, 3);

  // Pass 2 — extract hosts + locale_id
  const extra = [
    ...chosenHosts.map(u => ({ archetype: "hosts", url: u, note: "Host discovered from experience internal links" })),
    ...chosenId.map(u => ({ archetype: "locale_id", url: u, note: "Bahasa Indonesia (hreflang=id) version" })),
  ];

  for (let i = 0; i < extra.length; i++) {
    const s = extra[i];
    await sleep(DELAY_MS);
    let rec;
    try {
      const { html, status, finalUrl, method, fallbackError } = await fetchHtmlWithFallback(s.url);
      rec = extractAnatomy(html, s.url, s.archetype, s.note);
      rec.fetch = { status, finalUrl, method, fallbackError: fallbackError || null };
    } catch (e) {
      rec = { url: s.url, archetype: s.archetype, note: s.note, error: String(e) };
    }
    const file = slugify(s.url) + ".json";
    rec.file = file;
    await writeFile(resolve(RAW, file), JSON.stringify(rec, null, 2), "utf8");
    allRecords.push(rec);
    console.log("  [" + s.archetype + "] " + s.url + " -> " + file);
  }

  // Summary
  const summary = {
    scope: "Surabaya–Banyuwangi(Ijen)–Bali cluster",
    generatedAt: new Date().toISOString(),
    totalPages: allRecords.length,
    chosenHosts,
    chosenLocaleId: chosenId,
    samples: allRecords.map(r => ({
      archetype: r.archetype, url: r.url, file: r.file, note: r.note,
      status: r.fetch ? r.fetch.status : null, method: r.fetch ? r.fetch.method : null,
      h1: r.stats ? r.stats.h1 : null, h2: r.stats ? r.stats.h2 : null, h3: r.stats ? r.stats.h3 : null,
      totalWords: r.stats ? r.stats.totalWords : null,
      images: r.stats ? r.stats.totalImages : null,
      jsonLdBlocks: r.stats ? r.stats.jsonLdBlocks : null,
      internalLinks: r.stats ? r.stats.internalLinkCount : null,
      error: r.error || null,
    })),
  };
  await writeFile(SUMMARY, JSON.stringify(summary, null, 2), "utf8");

  console.log("\nPhase 2 complete. pages=" + allRecords.length + " summary=" + SUMMARY);
}

main().catch(e => { console.error(e); process.exit(1); });

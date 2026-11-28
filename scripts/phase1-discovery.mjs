#!/usr/bin/env node
// Phase 1 — Discovery & Taxonomy for seeksophie.com
// Fetches robots.txt, traverses every sitemap (incl. sub-sitemaps),
// classifies all URLs into archetypes by path pattern, and writes
// complete statistics to audit/sitemap-map.json.
import { gunzipSync } from "node:zlib";
import { writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT_DIR = resolve(ROOT, "audit");
const OUT_FILE = resolve(OUT_DIR, "sitemap-map.json");

const BASE = "https://seeksophie.com";
const UA = "IA-RE-Bot/1.0 (+information-architecture reverse-engineering research)";

async function fetchBytes(url) {
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error("HTTP " + res.status + " for " + url);
  return { buf: Buffer.from(await res.arrayBuffer()), finalUrl: res.url };
}
async function fetchText(url) {
  const { buf, finalUrl } = await fetchBytes(url);
  return { text: buf.toString("utf8"), finalUrl };
}
function gunzipText(buf) {
  try { return gunzipSync(buf).toString("utf8"); }
  catch { return buf.toString("utf8"); }
}

function parseRobots(txt) {
  const disallow = [], allow = [], sitemaps = [], userAgents = [];
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const [, key, val] = m;
    const k = key.toLowerCase();
    if (k === "user-agent") userAgents.push(val.trim());
    else if (k === "disallow") disallow.push(val.trim());
    else if (k === "allow") allow.push(val.trim());
    else if (k === "sitemap") sitemaps.push(val.trim());
  }
  return { disallow, allow, sitemaps, userAgents };
}

function parseSitemap(xml) {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const entries = [];
  const blocks = xml.match(/<(?:url|sitemap)>[\s\S]*?<\/(?:url|sitemap)>/g) || [];
  for (const b of blocks) {
    const loc = (b.match(/<loc>([\s\S]*?)<\/loc>/) || [])[1];
    if (!loc) continue;
    const lastmod = (b.match(/<lastmod>([\s\S]*?)<\/lastmod>/) || [])[1];
    const alts = [...b.matchAll(/<xhtml:link\b[^>]*>/g)]
      .map(m => m[0])
      .map(tag => ({
        href: (tag.match(/\bhref="([^"]*)"/) || [])[1],
        hreflang: (tag.match(/\bhreflang="([^"]*)"/) || [])[1],
      }))
      .filter(a => a.href);
    entries.push({ loc: loc.trim(), lastmod, alts });
  }
  return { isIndex, entries };
}

async function traverseSitemap(url, out, visited = new Set()) {
  if (visited.has(url)) return;
  visited.add(url);
  const { buf, finalUrl } = await fetchBytes(url);
  const xml = gunzipText(buf);
  const { isIndex, entries } = parseSitemap(xml);
  out.sources.push({ url, finalUrl, isIndex, entries: entries.length });
  if (isIndex) {
    for (const e of entries) {
      out.subSitemaps.push(e.loc);
      await traverseSitemap(e.loc, out, visited);
    }
  } else {
    for (const e of entries) out.urls.push(e);
  }
}

const LANG_CODES = new Set(["id","zh","ms","de","nl","en","fr","es","ja","ko","th","vi","it","pt","ru","ar","hi","pl","tr","uk"]);
const ID_RE = /^[a-z0-9]{10,12}$/;
const SLUG_ID_RE = /^(.+)-([a-z0-9]{10,12})$/;

function classify(loc) {
  const u = new URL(loc);
  const segs = u.pathname.split("/").filter(Boolean);
  let lang = "en";
  let rest = segs;
  if (segs.length && LANG_CODES.has(segs[0].toLowerCase())) {
    lang = segs[0].toLowerCase();
    rest = segs.slice(1);
  }
  const first = rest[0];
  let archetype = "static", subtype = first || "home", pattern = "/" + rest.join("/");

  if (!first) { archetype = "home"; subtype = "home"; pattern = "/"; }
  else if (first === "experiences") { archetype = "experiences"; subtype = "experience"; pattern = "/experiences/{slug}-{id}"; }
  else if (first === "hosts") {
    archetype = "hosts"; pattern = "/hosts/{slug}";
    if (rest.length === 2) {
      const s = rest[1];
      if (ID_RE.test(s)) subtype = "id-only";
      else if (SLUG_ID_RE.test(s)) subtype = "with-id";
      else subtype = "plain";
    } else subtype = "plain";
  }
  else if (first === "collections") {
    archetype = "collections";
    if (rest.length === 2) { subtype = "collection"; pattern = "/collections/{slug}-{id}"; }
    else if (rest.length === 3) { subtype = "sub-collection"; pattern = "/collections/{slug}-{id}/{sub-slug}"; }
    else subtype = "other";
  }
  else if (first === "magazine") {
    archetype = "magazine"; subtype = "article"; pattern = "/magazine/a/{slug}";
    if (rest[1] !== "a") { subtype = "other"; pattern = "/magazine/{x}/{slug}"; }
  }
  else if (first === "cities") {
    archetype = "cities";
    if (rest.length === 2) { subtype = "landing"; pattern = "/cities/{city}"; }
    else if (rest.length === 3) { subtype = rest[2]; pattern = "/cities/{city}/" + rest[2]; }
    else subtype = "other";
  }
  else if (first === "countries") {
    archetype = "countries";
    if (rest.length === 2) { subtype = "landing"; pattern = "/countries/{country}"; }
    else if (rest.length === 3) { subtype = rest[2]; pattern = "/countries/{country}/" + rest[2]; }
    else subtype = "other";
  }
  else if (first === "itineraries") { archetype = "itineraries"; subtype = "itinerary"; pattern = "/itineraries/{slug}"; }
  else if (first === "best-of-seek-sophie") {
    archetype = "best-of";
    if (rest.length === 1) { subtype = "landing"; pattern = "/best-of-seek-sophie"; }
    else { subtype = "list"; pattern = "/best-of-seek-sophie/{slug}-{id}"; }
  }
  else if (first === "ambassador") { archetype = "ambassador"; subtype = rest[1] || "landing"; pattern = "/ambassador/{page}"; }
  else { archetype = "static"; subtype = first; pattern = "/" + first; }

  return { loc, host: u.host, path: u.pathname, lang, archetype, subtype, pattern, segs: rest };
}

async function main() {
  const out = { sources: [], subSitemaps: [], urls: [] };

  let robotsRaw = "", robots = null;
  try {
    const r = await fetchText(BASE + "/robots.txt");
    robotsRaw = r.text;
    robots = parseRobots(r.text);
  } catch (e) {
    robots = { disallow: [], allow: [], sitemaps: [], userAgents: [], error: String(e) };
  }

  const roots = (robots && robots.sitemaps && robots.sitemaps.length) ? robots.sitemaps : [BASE + "/sitemap.xml"];
  for (const r of roots) {
    try { await traverseSitemap(r, out); }
    catch (e) { out.errors = out.errors || []; out.errors.push({ url: r, error: String(e) }); }
  }

  // dedupe by loc (keep the entry with the most hreflang alternates)
  const byLoc = new Map();
  for (const e of out.urls) {
    const prev = byLoc.get(e.loc);
    if (!prev || (e.alts.length > prev.alts.length)) byLoc.set(e.loc, e);
  }
  const uniq = [...byLoc.values()];

  const rows = uniq.map(e => ({ ...classify(e.loc), lastmod: e.lastmod, alts: e.alts }));

  const ARCH_LABELS = {
    home: "Homepage",
    experiences: "Experiences (produk / pengalaman)",
    hosts: "Hosts (penyedia pengalaman)",
    collections: "Collections (koleksi)",
    magazine: "Magazine (panduan / artikel)",
    cities: "Cities (kota / destinasi)",
    countries: "Countries (negara)",
    itineraries: "Itineraries (rencana perjalanan)",
    "best-of": "Best-of Seek Sophie (kurasi)",
    ambassador: "Ambassador (program afiliasi)",
    static: "Static / utility pages",
  };

  const archetypeMap = new Map();
  for (const r of rows) {
    if (!archetypeMap.has(r.archetype)) archetypeMap.set(r.archetype, []);
    archetypeMap.get(r.archetype).push(r);
  }

  const archetypes = [];
  for (const [id, list] of [...archetypeMap.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const patterns = new Map(), subtypes = new Map();
    let minLm = null, maxLm = null;
    for (const r of list) {
      patterns.set(r.pattern, (patterns.get(r.pattern) || 0) + 1);
      subtypes.set(r.subtype, (subtypes.get(r.subtype) || 0) + 1);
      const lm = r.lastmod;
      if (lm) { if (!minLm || lm < minLm) minLm = lm; if (!maxLm || lm > maxLm) maxLm = lm; }
    }
    archetypes.push({
      id, label: ARCH_LABELS[id] || id, count: list.length,
      sharePct: +((list.length / rows.length) * 100).toFixed(2),
      patterns: [...patterns.entries()].map(([template, count]) => ({ template, count })).sort((a, b) => b.count - a.count),
      subtypes: Object.fromEntries([...subtypes.entries()].sort((a, b) => b[1] - a[1])),
      lastmod: { min: minLm, max: maxLm },
      samples: list.slice(0, 5).map(r => r.loc),
    });
  }

  // changefreq / priority + duplicate characterization (re-parse raw urlset)
  const cfByLoc = new Map(), prioByLoc = new Map();
  const rawEntriesByLoc = new Map();
  try {
    const { buf } = await fetchBytes(roots[0]);
    const xml = gunzipText(buf);
    for (const b of xml.match(/<url>[\s\S]*?<\/url>/g) || []) {
      const loc = ((b.match(/<loc>([\s\S]*?)<\/loc>/) || [])[1] || "").trim();
      if (!loc) continue;
      const cf = (b.match(/<changefreq>([\s\S]*?)<\/changefreq>/) || [])[1] || null;
      const pr = (b.match(/<priority>([\s\S]*?)<\/priority>/) || [])[1] || null;
      const lm = (b.match(/<lastmod>([\s\S]*?)<\/lastmod>/) || [])[1] || null;
      const alts = [...b.matchAll(/<xhtml:link\b[^>]*>/g)].map(m => m[0]).map(t => ({
        href: (t.match(/\bhref="([^"]*)"/) || [])[1],
        hreflang: (t.match(/\bhreflang="([^"]*)"/) || [])[1],
      })).filter(a => a.href);
      if (cf) cfByLoc.set(loc, cf);
      if (pr) prioByLoc.set(loc, pr);
      if (!rawEntriesByLoc.has(loc)) rawEntriesByLoc.set(loc, []);
      rawEntriesByLoc.get(loc).push({ loc, lastmod: lm, changefreq: cf, priority: pr, alts });
    }
  } catch {}

  const dupDiff = new Map(), dupByArch = new Map(), dupLocs = [];
  const ARCH_ALIAS = { "best-of-seek-sophie": "best-of" };
  for (const [loc, list] of rawEntriesByLoc.entries()) {
    if (list.length < 2) continue;
    dupLocs.push(loc);
    let seg = "(root)";
    try { seg = new URL(loc).pathname.split("/").filter(Boolean)[0] || "(root)"; } catch {}
    const archOf = seg === "(root)" ? "home" : (ARCH_ALIAS[seg] || (["experiences","hosts","collections","magazine","cities","countries","itineraries","ambassador"].includes(seg) ? seg : "static"));
    dupByArch.set(archOf, (dupByArch.get(archOf) || 0) + 1);
    const a = list[0], b = list[1];
    const diffs = [];
    if (a.lastmod !== b.lastmod) diffs.push("lastmod");
    if (a.changefreq !== b.changefreq) diffs.push("changefreq");
    if (a.priority !== b.priority) diffs.push("priority");
    if (JSON.stringify(a.alts) !== JSON.stringify(b.alts)) diffs.push("hreflang");
    dupDiff.set(diffs.length ? diffs.join("+") : "identical", (dupDiff.get(diffs.length ? diffs.join("+") : "identical") || 0) + 1);
  }

  for (const a of archetypes) {
    const list = archetypeMap.get(a.id) || [];
    const cf = new Map(), prio = new Map();
    for (const r of list) {
      const c = cfByLoc.get(r.loc); if (c) cf.set(c, (cf.get(c) || 0) + 1);
      const p = prioByLoc.get(r.loc); if (p) prio.set(p, (prio.get(p) || 0) + 1);
    }
    a.changefreq = Object.fromEntries([...cf.entries()].sort());
    a.priority = Object.fromEntries([...prio.entries()].sort());
  }

  const langCount = new Map(), langSamples = new Map();
  let altTotal = 0;
  for (const r of rows) {
    for (const a of r.alts) {
      altTotal++;
      const hl = a.hreflang || "x-default";
      langCount.set(hl, (langCount.get(hl) || 0) + 1);
      if (!langSamples.has(hl)) langSamples.set(hl, []);
      if (langSamples.get(hl).length < 5) langSamples.get(hl).push(a.href);
    }
  }

  const hostCount = new Map();
  for (const r of rows) hostCount.set(r.host, (hostCount.get(r.host) || 0) + 1);

  const urlIndex = rows.map(r => ({
    loc: r.loc, archetype: r.archetype, subtype: r.subtype, pattern: r.pattern, lang: r.lang,
    lastmod: r.lastmod || null,
    changefreq: cfByLoc.get(r.loc) || null,
    priority: prioByLoc.get(r.loc) || null,
    hreflang: r.alts,
  }));

  const result = {
    meta: {
      project: "seeksophie.com — information-architecture reverse engineering",
      phase: 1,
      title: "Sitemap Discovery & Taxonomy",
      generatedAt: new Date().toISOString(),
      generator: "scripts/phase1-discovery.mjs",
      baseUrl: BASE,
    },
    robotsTxt: {
      raw: robotsRaw,
      sitemaps: (robots && robots.sitemaps) || [],
      disallow: (robots && robots.disallow) || [],
      allow: (robots && robots.allow) || [],
      userAgents: (robots && robots.userAgents) || [],
    },
    sitemapDiscovery: {
      sources: out.sources,
      subSitemaps: out.subSitemaps,
      fetchedCount: out.sources.length,
      errors: out.errors || [],
    },
    summary: {
      totalEntries: out.urls.length,
      uniqueUrls: uniq.length,
      hosts: Object.fromEntries(hostCount),
      withHreflangAlternates: rows.filter(r => r.alts.length > 0).length,
      totalHreflangAlternates: altTotal,
      duplicates: {
        extraEntries: out.urls.length - uniq.length,
        affectedLocs: dupLocs.length,
        byDifference: Object.fromEntries([...dupDiff.entries()].sort((a, b) => b[1] - a[1])),
        byArchetype: Object.fromEntries([...dupByArch.entries()].sort((a, b) => b[1] - a[1])),
        locs: dupLocs,
      },
    },
    archetypes,
    languageVersions: {
      note: "Bahasa (id/zh/ms/de/nl) hadir sebagai hreflang alternate, bukan <loc> terpisah. URL /id/, /zh/, /ms/, /de/, /nl/ dapat diakses langsung lewat href alternate.",
      totalAlternates: altTotal,
      byHreflang: Object.fromEntries([...langCount.entries()].sort((a, b) => b[1] - a[1])),
      samples: Object.fromEntries([...langSamples.entries()].sort()),
    },
    urlIndex,
  };

  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(result, null, 2), "utf8");

  console.log("Phase 1 complete. totalEntries=" + out.urls.length + " uniqueUrls=" + uniq.length + " duplicates=" + dupLocs.length);
  for (const a of archetypes) console.log("  " + a.id.padEnd(16) + a.count.toString().padStart(5) + "  (" + a.sharePct + "%)");
  console.log("Wrote " + OUT_FILE);
}

main().catch(e => { console.error(e); process.exit(1); });

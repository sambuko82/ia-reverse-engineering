# IA Reverse-Engineering Engine

A reusable pipeline that reverse-engineers the **information architecture** of any
content/commerce site — taxonomy, page anatomy, and a domain-agnostic blueprint —
starting from only `robots.txt` and the sitemap. Built and validated against a live
Southeast-Asia experiences marketplace (Surabaya–Banyuwangi(Ijen)–Bali cluster).

## Pipeline (3 phases)

| Phase | Script | Input | Output |
|-------|--------|-------|--------|
| 1 · Discovery & Taxonomy | `scripts/phase1-discovery.mjs` | `robots.txt` + sitemap(s) | `audit/sitemap-map.json` |
| 2 · Deep Anatomy Extraction | `scripts/phase2-extraction.mjs` | sampled URLs | `audit/raw/*.json` |
| 3 · Universal Blueprint Synthesis | `scripts/phase3-blueprint.mjs` | `audit/raw/*` | `blueprints/universal-ia-blueprint.json` |

## Requirements

- Node.js ≥ 20.18
- pnpm
- Cheerio (installed via pnpm)

```bash
pnpm install   # installs cheerio (flat node_modules via .npmrc)
```

> **Playwright fallback** (optional): phase 2 falls back to Playwright automatically
> only when a page has no JSON-LD *and* no headings in the initial HTML. It is not
> required for server-rendered sites. To enable it: `pnpm add -D playwright` then
> `pnpm exec playwright install chromium`.

## Analyze a new domain

1. **Discovery** — edit `BASE` (and `UA`) at the top of
   `scripts/phase1-discovery.mjs`, then run it. It fetches `robots.txt`, follows every
   sitemap (including sub-sitemaps), classifies URLs by path pattern, and writes full
   statistics to `audit/sitemap-map.json`.
2. **Extraction** — edit the `PRIMARY` sample list (archetype + URL + note) and the
   `GEO_KEYWORDS` in `scripts/phase2-extraction.mjs` to target the cluster you care
   about, then run it. It writes per-page anatomy (heading tree, JSON-LD,
   `__NEXT_DATA__.props.pageProps`, internal-link graph) to `audit/raw/`.
3. **Blueprint** — run `scripts/phase3-blueprint.mjs`. It recomputes
   `visibleWordCount` (strips `<script>`/`<style>`), extracts FAQ/query fan-out, and
   synthesizes a domain-agnostic blueprint into `blueprints/universal-ia-blueprint.json`.

### Run

```bash
node scripts/phase1-discovery.mjs
node scripts/phase2-extraction.mjs
node scripts/phase3-blueprint.mjs
```

### Adapting the archetype model

Archetypes are detected by path pattern in `phase1` and by a curated sample list in
`phase2`. The blueprint maps them to a generic funnel model
(TOFU Guide → MOFU Hub → BOFU Product → Entity) so the same rules transfer to other
domains. Edit `ROLE` in `scripts/phase3-blueprint.mjs` to remap your own archetypes.

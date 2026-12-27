# Site Cloner

**Autonomous Website & Architecture Cloner** - A production-grade system that crawls, extracts, and synthesizes complete Next.js clones of target websites.

## Overview

Site Cloner is an autonomous agent-based system that:

1. **Crawls & Renders** - Uses headless Chromium (Playwright) to fully render SPAs, handle lazy-loading, interactive states, and multiple viewports
2. **Extracts & Reverse-Engineers** - Derives design tokens (colors, fonts, spacing, shadows), component hierarchy, layout zones, routing graphs, assets, and API contracts
3. **Synthesizes Clean Code** - Generates a production-ready Next.js 14+ App Router project with TypeScript, Tailwind CSS, and inferred API routes
4. **Verifies & Repairs** - Runs visual/functional regression against original captures, automatically fixing discrepancies in a loop

## Architecture

```
site-cloner/
├── src/
│   ├── cli.ts                    # CLI entrypoint
│   ├── config.ts                 # Zod-validated configuration
│   ├── types/site-spec.ts        # Complete TypeScript/Zod schemas for SiteSpec
│   ├── crawler/
│   │   ├── browser-pool.ts       # Managed Playwright browser/context pool
│   │   ├── url-normalizer.ts     # Canonicalization, deduplication, filtering
│   │   ├── page-harvester.ts     # DOM capture, screenshots, performance metrics
│   │   ├── network-interceptor.ts # XHR/Fetch/GraphQL capture + schema inference
│   │   └── crawl-orchestrator.ts # BFS/priority crawl loop
│   ├── analyzer/
│   │   ├── token-extractor.ts    # Design system extraction (colors, fonts, spacing...)
│   │   ├── layout-segmenter.ts   # Shared layouts vs page-specific sections
│   │   ├── asset-downloader.ts   # Local asset download + manifest rewriting
│   │   └── spec-builder.ts       # Compiles raw artifacts → site-spec.json
│   ├── agent/
│   │   ├── tools.ts              # File/shell/screenshot tools for agents
│   │   ├── prompts.ts            # Specialized system prompts (Architect, UI Coder, API Synthesizer, Visual Fixer)
│   │   ├── generator.ts          # Multi-phase code generation pipeline
│   │   └── verifier.ts           # Visual/functional verification + repair loop
│   └── utils/
│       ├── dom-compressor.ts     # Noise removal, semantic compression
│       └── schema-inferrer.ts    # TypeScript interfaces + mock fixtures from API payloads
```

## Installation

```bash
# Clone and install
git clone <repo>
cd site-cloner
npm install

# Install Playwright browsers
npx playwright install chromium

# Build
npm run build
```

## Configuration

Copy `.env.example` to `.env` and configure:

```bash
# LLM Provider (required for generation)
LLM_PROVIDER=openai          # or anthropic, kilo-gateway
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o

# Crawler settings
CRAWL_MAX_CONCURRENCY=3
CRAWL_VIEWPORT_WIDTH=1440
CRAWL_VIEWPORT_HEIGHT=900

# Verification thresholds
VERIFY_PIXELMATCH_THRESHOLD=0.1
VERIFY_MAX_VISUAL_DIFF=0.05
```

## Usage

### Interactive console

Run with no arguments (or `menu` / `wizard`) for a TTY menu — clone, run, verify, list, estimate, prune:

```bash
npm run cloner
npm run cloner -- menu
```

The clone wizard matches your URL, probes the site (`robots.txt`, sitemaps, homepage links), prints a size estimate plus the candidate page list, then lets you pick: full site with a page cap, first N pages, a page range (`11-30`), or only paths matching a filter. It asks for depth, viewports and concurrency, shows a summary, then offers to run the clone locally when it finishes.

### Basic Clone

```bash
# Full pipeline: crawl → analyze → mirror snapshot → verify (default engine: mirror)
npm run cloner -- https://example.com --max-pages 20 --max-depth 3

# Or using the built binary
./dist/cli.js https://example.com -p 20 -d 3

# Probe a site without cloning — candidate count + ordered page list
npm run cloner -- estimate https://example.com --preview 40

# Whole-site clone (all discoverable pages, safety cap 2000; override with --max-pages)
npm run cloner -- clone https://example.com --full
npm run cloner -- clone https://example.com --full --max-pages 500

# Slice the candidate list (from `estimate`): first N, range, or explicit ordinals
npm run cloner -- clone https://example.com --pages first:25
npm run cloner -- clone https://example.com --pages 11-30
npm run cloner -- clone https://example.com --pages 1,3,5
npm run cloner -- clone https://example.com --pages 2-3 --viewports desktop --concurrency 2

# Only paths matching filters, or size the crawl from the estimate
npm run cloner -- clone https://example.com --pages /about,/admission
npm run cloner -- clone https://example.com --max-pages auto

# Serve the mirrored clone later (id can be a unique prefix/substring)
npm run cloner -- run <clone-id-or-prefix> --port 4500
npm run cloner -- serve <clone-id> --port 4500
npm run cloner -- run              # pick from a numbered list of runnable clones

# Re-verify a clone (runs asset/title repair passes on failure)
npm run cloner -- verify <clone-id> --viewport mobile --fail-fast
npm run cloner -- test <clone-id>

# List (JSON available) or prune workspaces
npm run cloner -- list
npm run cloner -- list --json
npm run cloner -- prune --older-than 7 --keep 3 --failed
```

### Mirror engine (default)

`--engine mirror` produces a static, self-contained snapshot of the site under
`workspace/<clone-id>/snapshot/`: every page is rewritten to local `_assets/`, CSS
`url()` / `@import` references are localised, internal links become root-relative, and
the built-in server handles clean URLs (`/about` → `/about.html`), section prefixes
(`/about/team` → `/about`), and SPA shells (catch-all route `*` recorded in
`routes.json`). Verification boots the snapshot, pixel-compares every route against the
original crawl screenshot, checks titles / console errors / failed local requests, and
runs a bounded repair loop that restores missing assets and patches titles before
re-checking failed routes. Captured same-origin XHR/fetch responses (any HTTP verb)
are written under `snapshot/api/` and served via `api-routes.json`, keyed by
`<METHOD> <path+query>` with a bare-path fallback, so client boot calls that expect
JSON (countdowns, carousels) and form POSTs still resolve offline. Non-GET requests
without a captured mock return 405. Verification also writes
`verification/contact-sheet.html` — an offline gallery of original / clone / diff
screenshots per route and viewport. The legacy synthesis pipeline remains available
with `--engine macro`.

### Multi-viewport capture and verification

Set `CRAWL_SCREENSHOT_VIEWPORTS` (default `desktop,mobile`) to a comma list of
`desktop`, `mobile`, and `tablet` (`768x1024`). Each page is captured at every selected
viewport, the mirror copies each baseline screenshot, and the verifier checks the
clone at every viewport the crawl captured, writing `clone-<slug>-<w>x<h>.png` and
`diff-<slug>-<w>x<h>.png` per viewport and reporting the worst diff at route level.
`desktop` uses the configured crawl viewport (`CRAWL_VIEWPORT_WIDTH/HEIGHT`, default
`1440x900`); `mobile` is `390x844`. Process environment variables now override `.env`
values in `src/config.ts`.

Filter verification to specific viewports (repairs and reports only touch what was
checked):

```bash
npm run cloner -- verify <clone-id> --viewport mobile
npm run cloner -- verify <clone-id> --viewport desktop,tablet
npm run cloner -- test <clone-id> --viewport 390x844

# Stop at the first failing route and skip the repair loop
npm run cloner -- verify <clone-id> --fail-fast
npm run cloner -- test <clone-id> --fail-fast
```

**Body-hash API matching:** non-GET XHR/fetch captures record `sha256(requestBody).slice(0,16)`.
`api-routes.json` stores exact `METHOD path#hash` entries plus the first-seen
`METHOD path` fallback, and the static server reads the incoming body to pick the
matching reply (wrong body falls back to the first-seen mock for that route).

**Contact sheet repair highlighting:** repaired routes get an amber card accent, a
`REPAIRED` badge, the list of repair actions taken, and the diff panel outlined in
amber with an `after repair` caption.

### Advanced Options

```bash
# With authentication cookies
npm run cloner -- https://app.example.com \
  --auth-cookies '[{"name":"session","value":"abc123","domain":"app.example.com"}]'

# Resume from existing job
npm run cloner -- https://example.com --resume <job-uuid>

# Skip phases
npm run cloner -- https://example.com --skip-crawl --skip-verify

# Verification only on existing output
npm run cloner -- https://example.com --verify-only

# Custom output directory
npm run cloner -- https://example.com -o ./my-clone
```

### CLI Options

| Option | Description | Default |
|--------|-------------|---------|
| `<url>` | Seed URL to clone (omit for interactive console) | Required for one-shot clone |
| `--full` | Clone all discoverable pages up to the page cap (default 2000) | false |
| `--pages <spec>` | `all`, `first:N`, `first:auto`, `N`, `A-B`, `1,3,5`, or `/path,/other` (range/list use the estimate candidate list) | all |
| `-p, --max-pages <n\|auto>` | Maximum pages to crawl, or `auto` to size from the site estimate | 50 (2000 with `--full`) |
| `-d, --max-depth` | Maximum crawl depth | 3 (50 with `--full`) |
| `--include <patterns...>` | Only crawl URLs matching any regex/substring | [] |
| `--exclude <patterns...>` | Never crawl URLs matching any regex/substring | [] |
| `--viewports <list>` | Screenshot viewports (`desktop,mobile,tablet`) | `desktop,mobile` |
| `--concurrency <n>` | Parallel browser tabs | 3 |
| `--fail-fast` | Verification: stop at first failing route, skip repairs | false |
| `--serve` / `--port <n>` | Serve the clone after it completes | false / auto |

### Commands

| Command | Description |
|---------|-------------|
| `cloner [url] [options]` / `cloner clone <url>` | Clone a site (same options) |
| `cloner menu` (alias `wizard`) | Interactive console |
| `cloner estimate <url>` | Probe sitemaps + homepage links without cloning (`--json`, `--preview <n>`) |
| `cloner run [clone-id]` | Serve a mirrored clone locally; no id opens a picker |
| `cloner serve [clone-id]` | Same as `run` |
| `cloner verify <clone-id>` | Re-run visual verification (`--viewport`, `--fail-fast`) |
| `cloner test <clone-id>` | Verify a clone (mirror verifier or legacy test runner) |
| `cloner list` | List workspaces (status, pages, size, runnable, created, URL) |
| `cloner prune` | Delete old/failed workspaces |
| `--allowed-domains` | Additional allowed domains | [] |
| `--blocked-paths` | Paths to block | [] |
| `--blocked-patterns` | Regex patterns to block | [] |
| `--auth-cookies` | Auth cookies as JSON | [] |
| `-o, --output-dir` | Output directory | ./workspace/output-app |
| `--dry-run` | Run without changes | false |
| `-v, --verbose` | Verbose logging | false |
| `--resume` | Resume from job ID | - |
| `--skip-crawl` | Skip crawling | false |
| `--skip-analyze` | Skip analysis | false |
| `--skip-generate` | Skip generation | false |
| `--skip-verify` | Skip verification | false |
| `--verify-only` | Run verification only | false |
| `--engine` | `mirror` (static snapshot) or `macro` (Next.js synthesis) | `mirror` |
| `--test-run` / `--no-test-run` | Verify the clone after generation | `true` |

## Output Structure

```
workspace/<clone-id>/
├── manifest.json           # status, engine, artifact paths, mirror stats
├── raw/                    # Raw crawl artifacts per page
│   ├── pages/<slug>/
│   │   ├── page-spec.json
│   │   └── page.html
│   └── screenshots/        # Original full-page captures (baseline)
├── spec/
│   └── site-spec.json      # Compact IR: pages, design tokens, CSS variables
├── snapshot/               # Self-contained mirror (default engine)
│   ├── routes.json         # Route map (+ "*" for SPA shell when detected)
│   ├── assets.json         # original URL -> local path
│   ├── pages/<slug>/index.html
│   ├── _assets/<host>/...
│   └── screenshots/
├── verification/
│   ├── clone-*.png         # Re-captured screenshots
│   ├── diff-*.png          # Visual diffs
│   └── verification-report.json
└── mirror/                 # Legacy synthesis output path (macro engine)
    ├── app/
    │   ├── layout.tsx
    │   ├── page.tsx
    │   ├── api/
    │   └── <routes>/
    ├── components/
    │   ├── ui/             # Atomic components (Button, Input, Card...)
    │   ├── layout/         # Layout components (Header, Footer, Container...)
    │   ├── composite/      # Composite components (Dropdown, Tabs, Modal...)
    │   └── sections/       # Page sections (Hero, Features, Pricing...)
    ├── lib/
    │   ├── api/            # API client functions
    │   ├── mocks/          # Mock data fixtures
    │   └── utils.ts
    ├── styles/
    │   ├── globals.css
    │   └── variables.css   # CSS custom properties from design tokens
    ├── public/assets/      # Downloaded images, fonts, SVGs
    ├── tailwind.config.ts  # Generated from design tokens
    ├── tsconfig.json
    ├── next.config.js
    └── package.json
```

## SiteSpec (Intermediate Representation)

The core data structure capturing everything about the target site:

```typescript
interface SiteSpec {
  version: "1.0.0";
  jobId: string;
  seedUrl: string;
  baseUrl: string;
  domain: string;
  crawledAt: string;
  
  designTokens: DesignTokens;      // Colors, fonts, spacing, shadows, radii, breakpoints, z-indices, transitions
  pages: PageSpec[];               // Per-page DOM, screenshots, assets, network, console
  routes: PageRoute[];             // Routing graph with dynamic params
  components: Component[];         // Identified components with instances
  layoutZones: LayoutZone[];       # Shared layouts (header, footer, sidebar...)
  assets: Asset[];                 # All images, fonts, SVGs with local paths
  apiEndpoints: ApiEndpoint[];     # Intercepted APIs with inferred TS types
  metadata: { ... };               # Counts, durations, errors
}
```

## Generation Pipeline

The generator runs in phases with dependencies:

1. **Architecture** → Creates architecture specification from SiteSpec
2. **Design System** → Tailwind config, CSS variables, global styles, ThemeProvider
3. **Atomic Components** → Button, Input, Card, Badge, Avatar, Icon
4. **Layout Components** → Container, Grid, Header, Footer, Navigation, Sidebar
5. **Composite Components** → Dropdown, Tabs, Accordion, Modal, Toast
6. **Section Components** → Hero, Features, Pricing, Testimonials, CTA
7. **API Routes** → Next.js route handlers with Zod validation + mock data
8. **Pages** → App Router pages with data fetching
9. **Configuration** → package.json, tsconfig, next.config, eslint, prettier
10. **Assets** → Copied to public/assets with manifest

## Verification & Repair Loop

The verifier:
1. Starts Next.js dev server
2. Captures screenshots at multiple viewports (desktop, tablet, mobile)
3. Compares against original using pixelmatch
4. Audits console errors, network failures, DOM structure, computed styles
5. Generates repair actions (fix-style, fix-code, fix-asset, fix-api, rebuild-*)
6. Applies automated fixes
6. Repeats until passing or max iterations reached

## Ethics & Constraints

- Only extracts **publicly observable** client-side structure, styling, assets, and public API response shapes
- Never bypasses authentication, scrapes private user data, or circumvents access controls
- Requires explicit authorized session cookies for authenticated areas
- Respects `robots.txt` by default (configurable)
- Rate limits and concurrency controls built-in

## Development

```bash
# Type checking
npm run typecheck

# Linting
npm run lint

# Tests
npm run test

# Development mode with auto-reload
npm run dev
```

## Extending

### Custom Agent Prompts

Modify `src/agent/prompts.ts` to customize generation behavior for specific frameworks or patterns.

### Additional Component Types

Add new component generators in `src/agent/generator.ts` following the existing patterns.

### New Verification Checks

Extend `src/agent/verifier.ts` with additional comparison logic.

## License

MIT
# Site Cloner

Autonomous website cloner that captures a runnable, offline static snapshot of a site — pages, stylesheets, scripts, fonts, images, CSS variables, SPA fallback routes and captured API responses — then verifies the clone pixel-by-pixel against the original and repairs what it can.

Each clone gets its own workspace folder, so you can keep many clones side by side and run any of them locally later.

---

## What kind of clone is this?

The default (`mirror`) engine produces a **static snapshot with mocked client-side API** — not a dynamic fullstack application.

| Layer | How it works |
|---|---|
| Pages | Mirrored HTML under `snapshot/pages/...`, served by the built-in static server |
| Assets | Original CSS, JS, images and fonts downloaded to `snapshot/_assets/<host>/...`; URLs rewritten to local paths |
| Client-side behaviour | Original site JS runs in the browser (sliders, carousels, tabs, menus, hydration) |
| API calls | Captured XHR/fetch responses saved under `snapshot/api/` and replayed via `api-routes.json` (including body-hash matching for POSTs) |
| Backend | None — no database, no application server, no real business logic |
| Forms / mutations | Replay a captured mock if one exists; otherwise the static server answers `405` |
| Fresh data | Not live — API responses are frozen at clone time |
| Runtime requests | Runtime `/_next/...` chunks, image optimizer URLs and root-relative media resolve through `assets.json` and the `_assets` tree |

A legacy `macro` engine (`--engine macro`) exists that synthesizes a Next.js 14 App Router project with components, Tailwind styles and mocked route handlers. It is a rebuild, not a fullstack copy of the original backend, and has lower visual fidelity than the mirror engine.

---

## Requirements

- **Node.js 20+**
- **npm**
- **Chromium for Playwright** (`npx playwright install chromium`)

No LLM API key is needed for the default `mirror` engine. LLM settings in `.env` are only used by the legacy `macro` synthesis engine.

---

## Installation

```bash
git clone https://github.com/FahiimReza/website-cloner.git
cd website-cloner

npm install
npx playwright install chromium

# Optional: build the compiled CLI
npm run build
```

`workspace/` is git-ignored — cloned sites stay on your machine and are never committed.

---

## Quick Start

```bash
# 1. Probe a site without cloning (sitemap + homepage links estimate)
npm run cloner -- estimate https://example.com

# 2. Clone 20 pages
npm run cloner -- clone https://example.com --max-pages 20 --max-depth 3

# 3. Run the clone later
npm run cloner -- run <clone-id>

# Or open the interactive console
npm run cloner
```

After `npm run build`, the compiled binary works the same way:

```bash
node dist/cli.js https://example.com -p 20 -d 3
```

---

## Interactive Console

Run with no arguments (or `menu` / `wizard`) on a terminal:

```bash
npm run cloner
npm run cloner -- menu
```

Menu:

1. **Clone a site** — probes the site, prints the page estimate and candidate list, then lets you pick scope: full site with page cap, first N pages, page range (`11-30`), or only matching paths. Asks for depth, viewports, concurrency and whether to verify after cloning. Offers to serve the clone when it finishes.
2. **Run a clone** — pick from a numbered list of runnable clones and serve locally.
3. **Verify a clone** — re-run visual verification, optional viewport filter and fail-fast.
4. **List clones** — status, pages, size, date and runnable flag.
5. **Estimate a site** — probe only, no clone.
6. **Prune clones** — delete old/failed workspaces with confirmation.

The console reads piped input as well as interactive TTY input.

---

## Scope Selection

Choose how much of a site to clone:

| Goal | CLI | Wizard choice |
|---|---|---|
| Whole site (all discoverable pages, safety cap 2000) | `--full` | `1) Full site` |
| Whole site with custom cap | `--full --max-pages 500` | full site + page cap |
| First N pages | `--pages first:25` or `--max-pages 25` | `2) First N pages` |
| Size crawl from the estimate | `--max-pages auto` | — |
| Page range from the estimate candidate list | `--pages 11-30` | `3) Page range` |
| Specific ordinals from the candidate list | `--pages 1,3,5` | — |
| Only matching paths (regex/substring, case-insensitive) | `--pages /about,/admission` | `4) Only matching paths` |
| Extra include/exclude filters | `--include <patterns...>` / `--exclude <patterns...>` | — |

Behavior details:

- **`--full`** probes the site first, sets depth to 50 and cap to 2000 (or `--max-pages` if given), then BFS-crawls all same-site links.
- **`--pages A-B` / `1,3,5`** crawl exactly the selected URLs from the estimate candidate list (no link following).
- **`--pages first:N`** follows links until N pages are crawled.
- **`--pages /path,...`** crawls the seed and only queues discovered links matching one of the filters.
- The wizard's default full-site page cap is `min(2000, max(20, estimatedPages + 10))`.

---

## CLI Reference

### Commands

| Command | What it does |
|---|---|
| `cloner [url] [options]` / `cloner clone <url>` | Clone a site |
| `cloner menu` (alias `wizard`) | Interactive console |
| `cloner estimate <url>` | Probe sitemaps + homepage links without cloning (`--json`, `--preview <n>`) |
| `cloner run [clone-id]` | Serve a mirrored clone locally; no id opens a picker |
| `cloner serve [clone-id]` | Same as `run` |
| `cloner verify <clone-id>` | Re-run visual verification (`--viewport <list>`, `--fail-fast`) |
| `cloner test <clone-id>` | Verify a clone (mirror verifier, or legacy test runner) |
| `cloner list` | List workspaces; `--json` for machine-readable output |
| `cloner prune` | Delete old/failed workspaces (`--older-than 7 --keep 3 --failed`) |

Clone IDs accept an exact id or any unique prefix/substring, e.g. `run iub` resolves `iub.ac.bd-my...` when unambiguous.

### Clone Options

| Option | Description | Default |
|---|---|---|
| `--full` | Clone all discoverable pages up to the cap | `false` |
| `--pages <spec>` | `all`, `first:N`, `first:auto`, `N`, `A-B`, `1,3,5`, or `/path,/other` | `all` |
| `-p, --max-pages <number\|auto>` | Max pages, or `auto` to size from the site estimate | `50` (`2000` with `--full`) |
| `-d, --max-depth <number>` | Max link depth | `3` (`50` with `--full`) |
| `--include <patterns...>` | Only crawl URLs matching any regex/substring | `[]` |
| `--exclude <patterns...>` | Never crawl matching URLs | `[]` |
| `--viewports <list>` | Screenshot viewports: `desktop,mobile,tablet` | env `desktop,mobile` |
| `--concurrency <number>` | Parallel browser tabs | `3` |
| `--allowed-domains <domains...>` | Extra hosts treated as same-site | `[]` |
| `--blocked-paths <paths...>` | Paths never crawled | `[]` |
| `--blocked-patterns <patterns...>` | Regex URL blocks | `[]` |
| `--auth-cookies <json>` | Cookies as JSON array for authenticated pages | `[]` |
| `--resume <clone-id>` | Resume from an existing workspace | — |
| `--skip-crawl`, `--skip-analyze`, `--skip-generate`, `--skip-verify` | Skip phases | `false` |
| `--verify-only` | Verification only on existing output | `false` |
| `--test-run` / `--no-test-run` | Verify the clone after mirroring | `true` |
| `--fail-fast` | Verification: stop at first failing route, skip repair | `false` |
| `--serve` / `--port <number>` | Serve after clone completes | `false` / auto |
| `--engine <mirror\|macro>` | Clone engine | `mirror` |
| `--dry-run`, `-v, --verbose`, `-o, --output-dir <path>` | Legacy/general options | — |

### Examples

```bash
# Full-site clone
npm run cloner -- clone https://example.com --full --max-pages 500

# Desktop-only slice of pages 2–3
npm run cloner -- clone https://example.com --pages 2-3 --viewports desktop --concurrency 2

# Only certain paths
npm run cloner -- clone https://example.com --pages /about,/admission

# Verify mobile only, stop on first failure
npm run cloner -- verify <clone-id> --viewport mobile --fail-fast

# Serve a clone on a fixed port
npm run cloner -- run <clone-id> --port 4500

# List workspaces as JSON
npm run cloner -- list --json

# Remove anything older than 7 days but keep newest 3
npm run cloner -- prune --older-than 7 --keep 3
```

---

## How It Works

### Mirror pipeline (default)

1. **Estimate** (when scope needs it) — reads `robots.txt`, sitemap indexes and homepage anchors to produce an ordered candidate list and page estimate.
2. **Crawl** — Playwright renders each page at every selected viewport; saves rendered DOM, screenshots, network captures and page metadata under `raw/`.
3. **Analyze** — builds `spec/site-spec.json` with pages, design tokens, CSS variables and routes.
4. **Mirror** — rewrites HTML/CSS to local `_assets/`, downloads assets, captures same-origin XHR/fetch responses under `snapshot/api/`, writes `routes.json`, `api-routes.json` and `assets.json`. SPA shells and section prefix fallbacks are detected.
5. **Verify** — serves the snapshot, re-captures each route at each captured viewport, pixel-compares against original screenshots, checks titles, console errors and failed local requests. Runs a bounded repair pass (restore missing assets, patch titles) and writes `verification/verification-report.json` plus `verification/contact-sheet.html`.

### Multi-viewport capture and verification

- `desktop` uses `CRAWL_VIEWPORT_WIDTH/HEIGHT` (default `1440x900`)
- `mobile` is `390x844`
- `tablet` is `768x1024`

Each captured viewport gets its own clone/diff screenshots and a route passes only at the viewports checked. Verification can be filtered with `--viewport`; repairs and reports only touch what was checked.

### API mirroring

- Same-origin XHR/fetch responses are saved per `METHOD path+query`.
- Non-GET captures record `sha256(requestBody).slice(0,16)`; `api-routes.json` stores exact `METHOD path#hash` entries plus a first-seen `METHOD path` fallback.
- The static server reads incoming POST bodies and selects the matching mock; wrong/unknown bodies fall back to the first-seen entry; uncaptured non-GET requests return `405`.

### Contact sheet

`verification/contact-sheet.html` is an offline gallery of original / clone / diff screenshots per route and viewport. Repaired routes get an amber accent and a `REPAIRED` badge with the actions taken.

---

## Workspace Layout

```
workspace/<clone-id>/
├── manifest.json               # status, engine, scope, artifact paths, mirror stats
├── raw/
│   ├── pages/<slug>/           # rendered page.html + page-spec.json
│   └── screenshots/            # original full-page screenshots per viewport
├── spec/
│   └── site-spec.json          # pages, design tokens, CSS variables, routes
├── snapshot/                   # runnable static mirror
│   ├── routes.json             # route map (+ "*" SPA shell when detected)
│   ├── api-routes.json         # captured API responses
│   ├── assets.json             # original URL -> local asset path
│   ├── assets-failed.json      # downloads that failed and why
│   ├── api/                    # mock response bodies
│   ├── pages/<slug>/index.html
│   ├── _assets/<host>/...
│   └── screenshots/
└── verification/
    ├── clone-*.png             # clone screenshots per route/viewport
    ├── diff-*.png              # pixel diffs
    ├── verification-report.json
    └── contact-sheet.html
```

Clone statuses in `manifest.json`: `pending`, `crawling`, `analyzing`, `generating`, `testing`, `completed`, `failed`.

---

## Configuration

Copy `.env.example` to `.env` if you want to override defaults. Process environment variables take precedence over `.env`. Common ones:

| Variable | Default | Purpose |
|---|---|---|
| `CRAWL_MAX_CONCURRENCY` | `3` | Parallel browser tabs |
| `CRAWL_VIEWPORT_WIDTH/HEIGHT` | `1440` / `900` | Desktop viewport |
| `CRAWL_SCREENSHOT_VIEWPORTS` | `desktop,mobile` | Viewports captured |
| `CRAWL_REQUEST_TIMEOUT` | `30000` | Per-request timeout (ms) |
| `CRAWL_NAVIGATION_TIMEOUT` | `60000` | Page navigation timeout (ms) |
| `VERIFY_PIXELMATCH_THRESHOLD` | `0.1` | Pixelmatch color threshold |
| `VERIFY_MAX_VISUAL_DIFF` | `0.05` | Allowed visual difference ratio |
| `VERIFY_CONSOLE_ERRORS_ALLOWED` | `0` | Console errors tolerated |
| `VERIFY_NETWORK_ERRORS_ALLOWED` | `0` | Failed requests tolerated |
| `ASSET_MAX_SIZE_MB` | `10` | Max downloaded asset size |
| `WORKSPACE_ROOT` | `./workspace` | Where clone workspaces live |
| `WORKSPACE_MAX_TOTAL_MB` | `500` | Per-workspace size cap before the clone aborts |
| `LOG_LEVEL` / `LOG_PRETTY` | `info` / `true` | Logging |

Secrets (`.env`) and cloned sites (`workspace/`) are git-ignored and never committed.

---

## Local Test Fixture

The repository ships with a small fixture site and server for smoke tests:

```bash
# Terminal 1 — start fixture server (default http://127.0.0.1:4310)
node tests/fixture-server.mjs

# Terminal 2 — clone and verify the fixture
npm run cloner -- clone http://127.0.0.1:4310/ --viewports desktop --concurrency 2
npm run cloner -- run <clone-id>
npm run cloner -- verify <clone-id> --viewport desktop
```

`tests/fixture-spa` provides an SPA-shell fixture for fallback testing.

---

## Development

```bash
npm run typecheck     # tsc --noEmit
npm run build         # tsc -> dist/
npm run dev           # tsx watch src/cli.ts
npm test              # vitest run (if test files are present)
```

---

## Project Structure

```
src/
├── cli.ts                      # CLI entrypoint + commands
├── cli-interactive.ts          # Interactive console (wizard, pickers, LineQueue)
├── cli-options.ts              # Shared CLI request/result types
├── config.ts                   # Zod-validated configuration
├── types/site-spec.ts          # SiteSpec schemas
├── crawler/
│   ├── browser-pool.ts         # Playwright browser/context pool
│   ├── url-normalizer.ts       # Canonicalization, dedup, filtering
│   ├── page-harvester.ts       # DOM capture, screenshots, metadata
│   ├── network-interceptor.ts  # XHR/fetch/GraphQL capture
│   ├── crawl-orchestrator.ts   # BFS crawl loop
│   ├── site-estimate.ts        # robots.txt/sitemap/homepage pre-probe
│   └── page-plan.ts            # --pages / --full / include scope planning
├── analyzer/                   # Design tokens, layout zones, assets, spec builder
├── mirror/
│   ├── mirror-builder.ts       # Static snapshot builder (HTML/CSS/API rewrite)
│   └── server.ts               # Static server, route fallback, API + asset mocks
├── agent/
│   ├── mirror-verifier.ts      # Pixel verification + repair loop
│   ├── verifier.ts             # Legacy macro-engine verifier
│   ├── test-runner.ts          # Legacy test runner
│   ├── generator.ts            # Legacy Next.js synthesis pipeline
│   ├── prompts.ts              # Agent system prompts
│   └── tools.ts                # File/shell/screenshot tools
└── utils/                      # DOM compressor, schema inferrer

tests/
├── fixture-server.mjs          # Local fixture server
├── fixture/                    # Multi-page static fixture
└── fixture-spa/                # SPA fixture
```

---

## Limitations

- Mirror clones are static snapshots plus recorded API mocks; they do not include a real backend, database, auth system or live data.
- Forms and mutations only work where the original call was captured during the crawl.
- Verification compares screenshots at exact dimensions; a full-page height difference currently fails the route as a dimension mismatch even when the rendered page is visually close.
- Heavily bot-protected, login-gated or WebSocket-driven sites need auth cookies or manual extension; WebSocket traffic is not replayed.
- External third-party requests (analytics, embeds) may fail offline or be blocked; the mirror only guarantees same-origin assets.
- `robots.txt` is respected by default.

---

## License

MIT

import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import { chromium, Browser, BrowserContext, Page } from "playwright";
import pino from "pino";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { startStaticServer, StaticServerHandle } from "../mirror/server.js";

const logger = pino({ name: "mirror-verifier" });

export interface MirrorVerifierOptions {
  cloneRoot: string;
  snapshotDir: string;
  rawDir: string;
  verificationDir: string;
  maxVisualDiff: number;
  pixelmatchThreshold: number;
  captureFullPage: boolean;
  viewport: { width: number; height: number };
  /** Number of repair + re-verify passes after a failed route. 0 disables repair. */
  maxRepairAttempts?: number;
}

export interface MirrorRouteCheck {
  url: string;
  route: string;
  httpStatus?: number;
  passed: boolean;
  titleMatch: boolean;
  originalTitle?: string;
  cloneTitle?: string;
  visualDiffRatio: number;
  pixelsDifferent?: number;
  totalPixels?: number;
  dimensionsMatch?: boolean;
  originalDimensions?: { width: number; height: number };
  cloneDimensions?: { width: number; height: number };
  consoleErrors: string[];
  failedRequests: string[];
  externalRequests?: string[];
  externalConsoleErrors?: string[];
  originalScreenshot?: string;
  cloneScreenshot?: string;
  diffImage?: string;
  error?: string;
  repaired?: boolean;
  repairActions?: string[];
}

export interface MirrorVerificationReport {
  cloneId: string;
  verifiedAt: string;
  snapshotDir: string;
  passed: boolean;
  routesChecked: number;
  routesPassed: number;
  routesFailed: number;
  missingRoutes: string[];
  repairIterations: number;
  repairActionsTotal: number;
  maxVisualDiff: number;
  checks: MirrorRouteCheck[];
  durationMs: number;
}

interface RawPage {
  url: string;
  title?: string;
  htmlPath?: string;
  screenshots?: Array<{ path: string; fullPage?: boolean; viewport?: { width: number; height: number } }>;
}

interface RouteEntry {
  file: string;
  path: string;
  title?: string;
  kind?: string;
}

async function loadRawPages(rawDir: string): Promise<RawPage[]> {
  const pagesDir = path.join(rawDir, "pages");
  const entries = await fs.readdir(pagesDir, { withFileTypes: true }).catch(() => []);
  const pages: RawPage[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      pages.push(JSON.parse(await fs.readFile(path.join(pagesDir, entry.name, "page-spec.json"), "utf-8")));
    } catch {
      // skip unreadable spec
    }
  }
  return pages;
}

function escapeTitle(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function extractUrl(entry: string): string | null {
  const m = entry.match(/https?:\/\/[^\s)]+/);
  return m ? m[0] : null;
}

function insideRoot(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

/** Reconstruct the original asset URL from a local mirror path (`/_assets/<host_key>/<rest>`). */
function originalFromLocal(localPath: string, pageUrl: string): string | null {
  const m = localPath.match(/^\/_assets\/([^/]+)\/(.+)$/);
  if (!m) return null;
  let hostKey = m[1];
  const rest = m[2].split("/").map((seg) => {
    // Mirror sanitizes query into __q<hash> and duplicate suffixes into __<hash>; strip them.
    return seg.replace(/__q[0-9a-f]{6}(?=\.[^.]*$|$)/i, "").replace(/__[0-9a-f]{6}(?=\.[^.]*$|$)/i, "");
  });
  const portMatch = hostKey.match(/^(.*)_(\d+)$/);
  if (portMatch) hostKey = `${portMatch[1]}:${portMatch[2]}`;
  try {
    const base = new URL(pageUrl);
    return `${base.protocol}//${hostKey}/${rest.join("/")}`;
  } catch {
    return null;
  }
}

class MirrorChecker {
  private options: MirrorVerifierOptions;
  private server: StaticServerHandle;
  private context: BrowserContext;
  routeCache = new Map<string, string>();

  constructor(options: MirrorVerifierOptions, server: StaticServerHandle, context: BrowserContext) {
    this.options = options;
    this.server = server;
    this.context = context;
  }

  async check(page: RawPage, routeEntry: RouteEntry): Promise<MirrorRouteCheck> {
    const check: MirrorRouteCheck = {
      url: page.url,
      route: routeEntry.path,
      passed: false,
      titleMatch: false,
      originalTitle: page.title,
      visualDiffRatio: 1,
      consoleErrors: [],
      failedRequests: [],
      externalRequests: [],
      externalConsoleErrors: [],
    };
    const serverOrigin = new URL(this.server.url).origin;
    const localPage: Page = await this.context.newPage();
    try {
      localPage.on("console", (msg) => {
        if (msg.type() !== "error") return;
        const loc = msg.location()?.url || "";
        const isLocal = loc === "" || loc.startsWith(this.server.url) || loc.startsWith("/");
        if (!isLocal && /^https?:/i.test(loc)) {
          check.externalConsoleErrors!.push(`${loc}: ${msg.text().slice(0, 200)}`);
        } else {
          check.consoleErrors.push(msg.text().slice(0, 300));
        }
      });
      localPage.on("pageerror", (err) => check.consoleErrors.push(`pageerror: ${String(err).slice(0, 300)}`));
      localPage.on("requestfailed", (req) => {
        let local = false;
        try {
          local = new URL(req.url()).origin === serverOrigin;
        } catch {
          local = false;
        }
        const line = `${req.method()} ${req.url()} (${req.failure()?.errorText || "failed"})`;
        if (local) check.failedRequests.push(line);
        else if (/^https?:/i.test(req.url())) check.externalRequests!.push(line);
      });
      localPage.on("response", (res) => {
        if (res.status() < 400) return;
        let local = false;
        try {
          local = new URL(res.url()).origin === serverOrigin;
        } catch {
          local = false;
        }
        const line = `${res.status()} ${res.url()}`;
        if (local) check.failedRequests.push(line);
        else if (/^https?:/i.test(res.url())) check.externalRequests!.push(line);
      });

      const response = await localPage.goto(this.server.url + ensureLeadingSlash(routeEntry.path), {
        waitUntil: "networkidle",
        timeout: 30000,
      });
      check.httpStatus = response?.status();

      // Wait for webfonts, lazy images, and layout to settle before the snapshot.
      await localPage.waitForTimeout(200);
      await localPage
        .evaluate(async () => {
          try {
            const fonts = (document as any).fonts;
            if (fonts?.ready) await fonts.ready;
          } catch {
            // fonts API unavailable
          }
          const images = Array.from(document.images || []);
          await Promise.all(
            images.map((img) =>
              img.complete
                ? Promise.resolve()
                : new Promise<void>((resolve) => {
                    const done = () => resolve();
                    img.addEventListener("load", done, { once: true });
                    img.addEventListener("error", done, { once: true });
                    setTimeout(done, 3000);
                  })
            )
          );
        })
        .catch(() => {});
      await localPage.waitForTimeout(150);

      check.cloneTitle = await localPage.title();
      check.titleMatch = (page.title || "").trim() === (check.cloneTitle || "").trim();

      const slug = routeEntry.path === "/" ? "root" : routeEntry.path.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
      const cloneShotPath = path.join(this.options.verificationDir, `clone-${slug}.png`);
      await localPage.screenshot({ path: cloneShotPath, fullPage: this.options.captureFullPage, type: "png" });
      check.cloneScreenshot = cloneShotPath;

      const originalShotPath = page.screenshots?.[0]?.path;
      if (!originalShotPath) {
        check.error = "no original screenshot for baseline comparison";
        check.passed = false;
      } else {
        check.originalScreenshot = originalShotPath;
        try {
          const [origBuf, cloneBuf] = await Promise.all([fs.readFile(originalShotPath), fs.readFile(cloneShotPath)]);
          const orig = PNG.sync.read(origBuf);
          const clone = PNG.sync.read(cloneBuf);
          check.originalDimensions = { width: orig.width, height: orig.height };
          check.cloneDimensions = { width: clone.width, height: clone.height };
          check.dimensionsMatch = orig.width === clone.width && orig.height === clone.height;

          if (check.dimensionsMatch) {
            const diff = new PNG({ width: orig.width, height: orig.height });
            const different = pixelmatch(orig.data, clone.data, diff.data, orig.width, orig.height, {
              threshold: this.options.pixelmatchThreshold,
            });
            const total = orig.width * orig.height;
            check.pixelsDifferent = different;
            check.totalPixels = total;
            check.visualDiffRatio = Number((different / total).toFixed(4));
            const diffPath = path.join(this.options.verificationDir, `diff-${slug}.png`);
            await fs.writeFile(diffPath, PNG.sync.write(diff));
            check.diffImage = diffPath;
            check.passed =
              check.visualDiffRatio <= this.options.maxVisualDiff &&
              check.consoleErrors.length === 0 &&
              check.failedRequests.length === 0 &&
              check.titleMatch;
          } else {
            check.visualDiffRatio = 1;
            check.error = `dimension mismatch: original ${orig.width}x${orig.height} vs clone ${clone.width}x${clone.height}`;
            check.passed = false;
          }
        } catch (diffError) {
          check.visualDiffRatio = 1;
          check.error = `diff failed: ${String(diffError)}`;
          check.passed = false;
        }
      }
    } catch (err) {
      check.error = String(err);
      check.passed = false;
    } finally {
      await localPage.close().catch(() => {});
    }
    return check;
  }
}

function ensureLeadingSlash(p: string): string {
  if (/^https?:\/\//i.test(p)) return new URL(p).pathname;
  return p.startsWith("/") ? p : "/" + p;
}

interface RepairOutcome {
  changed: boolean;
  actionsByUrl: Map<string, string[]>;
}

async function repairFailedPages(
  failed: MirrorRouteCheck[],
  pagesByUrl: Map<string, RawPage>,
  routes: Record<string, RouteEntry>,
  options: MirrorVerifierOptions,
  reverseAssets: Map<string, string>
): Promise<RepairOutcome> {
  const actionsByUrl = new Map<string, string[]>();
  let changed = false;

  for (const check of failed) {
    const actions: string[] = [];
    actionsByUrl.set(check.url, actions);
    const page = pagesByUrl.get(check.url);
    const routeEntry = routes[check.route];
    if (!page || !routeEntry) continue;
    const htmlPath = path.join(options.snapshotDir, routeEntry.file);

    // 1. Title is pure text: patch it from the raw capture.
    let html = "";
    try {
      html = await fs.readFile(htmlPath, "utf-8");
    } catch {
      continue;
    }
    let htmlChanged = false;
    if (!check.titleMatch && page.title) {
      const escaped = escapeTitle(page.title);
      if (/<title[\s>][\s\S]*?<\/title>/i.test(html)) {
        const next = html.replace(/<title[\s>][\s\S]*?<\/title>/i, () => `<title>${escaped}</title>`);
        if (next !== html) {
          html = next;
          htmlChanged = true;
          actions.push(`title repaired -> "${page.title.slice(0, 60)}"`);
        }
      } else if (/<\/head>/i.test(html)) {
        const next = html.replace(/<\/head>/i, () => `<title>${escaped}</title></head>`);
        html = next;
        htmlChanged = true;
        actions.push(`title inserted -> "${page.title.slice(0, 60)}"`);
      }
    }

    // 2. Re-fetch missing local assets referenced by the page or left broken at runtime.
    const candidates = new Set<string>();
    for (const line of check.failedRequests) {
      const u = extractUrl(line);
      if (u) candidates.add(u);
    }
    const assetPathRe = /(?:["'(])(\/_assets\/[^"'()\s\\]+)/g;
    let m: RegExpExecArray | null;
    while ((m = assetPathRe.exec(html)) !== null) candidates.add(m[1]);

    for (const raw of candidates) {
      let localPath: string;
      let originalUrl: string | null = null;
      try {
        if (/^https?:\/\//i.test(raw)) {
          const u = new URL(raw);
          localPath = decodeURIComponent(u.pathname);
          originalUrl = raw;
        } else {
          localPath = decodeURIComponent(raw.split("?")[0]);
        }
      } catch {
        continue;
      }
      if (!localPath.startsWith("/_assets/")) continue;
      const localFs = path.join(options.snapshotDir, localPath.replace(/^\/+/, ""));
      if (!insideRoot(options.snapshotDir, localFs)) continue;
      if (fsSync.existsSync(localFs)) continue;

      const mapped = reverseAssets.get(localPath) || reverseAssets.get(localPath.replace(/__q[0-9a-f]{6}/i, "").replace(/__[0-9a-f]{6}(?=\.)/i, ""));
      if (mapped) originalUrl = mapped;
      if (!originalUrl) originalUrl = originalFromLocal(localPath, page.url);
      if (!originalUrl) continue;

      try {
        const res = await fetch(originalUrl, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; SiteCloner/1.0)", Accept: "*/*" },
          signal: AbortSignal.timeout(15000),
          redirect: "follow",
        });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength === 0) continue;
        await fs.mkdir(path.dirname(localFs), { recursive: true });
        await fs.writeFile(localFs, buf);
        actions.push(`asset restored ${localPath}`);
        changed = true;
      } catch {
        // leave for the re-check to report
      }
    }

    if (htmlChanged) {
      try {
        await fs.writeFile(htmlPath, html, "utf-8");
        changed = true;
      } catch {
        // read-only snapshot
      }
    }
  }

  return { changed, actionsByUrl };
}

export async function verifyMirror(options: MirrorVerifierOptions): Promise<MirrorVerificationReport> {
  const start = Date.now();
  const cloneId = path.basename(path.resolve(options.cloneRoot));
  const maxRepairAttempts = Math.max(0, options.maxRepairAttempts ?? 2);
  const report: MirrorVerificationReport = {
    cloneId,
    verifiedAt: new Date().toISOString(),
    snapshotDir: options.snapshotDir,
    passed: false,
    routesChecked: 0,
    routesPassed: 0,
    routesFailed: 0,
    missingRoutes: [],
    repairIterations: 0,
    repairActionsTotal: 0,
    maxVisualDiff: options.maxVisualDiff,
    checks: [],
    durationMs: 0,
  };

  const routesFile = path.join(options.snapshotDir, "routes.json");
  let routes: Record<string, RouteEntry>;
  try {
    routes = JSON.parse(await fs.readFile(routesFile, "utf-8"));
  } catch {
    throw new Error(`No routes.json in ${options.snapshotDir}; run the clone with --engine mirror first`);
  }

  const rawPages = await loadRawPages(options.rawDir);
  const pagesByUrl = new Map(rawPages.map((p) => [p.url, p]));
  await fs.mkdir(options.verificationDir, { recursive: true });

  const reverseAssets = new Map<string, string>();
  try {
    const assets = JSON.parse(await fs.readFile(path.join(options.snapshotDir, "assets.json"), "utf-8")) as Record<string, string>;
    for (const [orig, local] of Object.entries(assets)) reverseAssets.set(local, orig);
  } catch {
    // assets.json missing: URL reconstruction fallback still applies
  }

  let server: StaticServerHandle | null = null;
  let browser: Browser | null = null;

  try {
    server = await startStaticServer({ rootDir: options.snapshotDir });
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: options.viewport.width, height: options.viewport.height },
      deviceScaleFactor: 1,
    });
    // tsx/esbuild keepNames injects __name() into serialized page functions; make it a no-op.
    await context.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");
    const checker = new MirrorChecker(options, server, context);

    const checkedRoutes: Array<{ page: RawPage; routeEntry: RouteEntry }> = [];
    for (const page of rawPages) {
      const pageUrl = new URL(page.url);
      const routePath = pageUrl.pathname + pageUrl.search;
      const routeEntry = routes[routePath];
      if (!routeEntry) {
        report.missingRoutes.push(routePath);
        report.checks.push({
          url: page.url,
          route: routePath,
          passed: false,
          titleMatch: false,
          visualDiffRatio: 1,
          consoleErrors: [],
          failedRequests: [],
          error: "route missing from snapshot routes.json",
        });
        continue;
      }
      checkedRoutes.push({ page, routeEntry });
      const check = await checker.check(page, routeEntry);
      report.checks.push(check);
      logger.info(
        { route: routePath, passed: check.passed, diff: check.visualDiffRatio, consoleErrors: check.consoleErrors.length, failedRequests: check.failedRequests.length },
        "Route checked"
      );
    }

    const recompute = () => {
      report.routesChecked = report.checks.length;
      report.routesPassed = report.checks.filter((c) => c.passed).length;
      report.routesFailed = report.routesChecked - report.routesPassed;
      report.passed = report.routesFailed === 0 && report.missingRoutes.length === 0 && report.routesChecked > 0;
    };
    recompute();

    for (let attempt = 0; attempt < maxRepairAttempts && report.routesFailed > 0; attempt++) {
      const failed = report.checks.filter((c) => !c.passed && pagesByUrl.has(c.url) && !!routes[c.route]);
      if (failed.length === 0) break;
      const outcome = await repairFailedPages(failed, pagesByUrl, routes, options, reverseAssets);
      if (!outcome.changed) break;

      report.repairIterations = attempt + 1;
      let totalActions = 0;
      for (const old of failed) {
        const page = pagesByUrl.get(old.url)!;
        const routeEntry = routes[old.route];
        const actions = outcome.actionsByUrl.get(old.url) || [];
        for (const a of actions) logger.info({ route: old.route, action: a }, "Mirror repair applied");
        const fresh = await checker.check(page, routeEntry);
        const previousActions = old.repairActions || [];
        const mergedActions = [...previousActions, ...actions];
        fresh.repairActions = mergedActions;
        fresh.repaired = mergedActions.length > 0;
        totalActions += actions.length;
        const idx = report.checks.findIndex((c) => c.url === old.url);
        if (idx >= 0) report.checks[idx] = fresh;
        logger.info({ route: old.route, passed: fresh.passed, diff: fresh.visualDiffRatio, repaired: fresh.repaired }, "Route re-checked after repair");
      }
      report.repairActionsTotal += totalActions;
      recompute();
    }
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }

  report.durationMs = Date.now() - start;
  await fs.writeFile(path.join(options.verificationDir, "verification-report.json"), JSON.stringify(report, null, 2), "utf-8");
  return report;
}

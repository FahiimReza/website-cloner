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
  /** Optional viewport names to verify (desktop, mobile, tablet, or WxH). Empty = all captured. */
  viewportFilter?: string[];
  /** Write verification/contact-sheet.html alongside the report. Default true. */
  generateContactSheet?: boolean;
  /** Stop after the first failing route and skip the repair loop. */
  failFast?: boolean;
}

export interface ViewportCheckResult {
  name: string;
  width: number;
  height: number;
  passed: boolean;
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
}

export interface MirrorRouteCheck {
  url: string;
  route: string;
  httpStatus?: number;
  passed: boolean;
  titleMatch: boolean;
  originalTitle?: string;
  cloneTitle?: string;
  /** Worst visual diff across all verified viewports. */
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
  viewports?: ViewportCheckResult[];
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
  viewportFilter?: string[];
  failFast?: boolean;
  contactSheet?: string;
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

const NAMED_LABELS: Record<number, string> = { 1440: "desktop", 390: "mobile", 768: "tablet" };

function viewportLabel(width: number, height: number): string {
  return NAMED_LABELS[width] || `${width}x${height}`;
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

function ensureLeadingSlash(p: string): string {
  if (/^https?:\/\//i.test(p)) return new URL(p).pathname;
  return p.startsWith("/") ? p : "/" + p;
}

class MirrorChecker {
  private options: MirrorVerifierOptions;
  private server: StaticServerHandle;
  private context: BrowserContext;

  constructor(options: MirrorVerifierOptions, server: StaticServerHandle, context: BrowserContext) {
    this.options = options;
    this.server = server;
    this.context = context;
  }

  private baselinesFor(page: RawPage): Array<{ path?: string; width: number; height: number }> {
    const out: Array<{ path?: string; width: number; height: number }> = [];
    const seen = new Set<string>();
    for (const shot of page.screenshots || []) {
      const vp = shot.viewport;
      if (!vp) continue;
      const key = `${vp.width}x${vp.height}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ path: shot.path, width: vp.width, height: vp.height });
    }
    if (out.length === 0) {
      out.push({ path: undefined, width: this.options.viewport.width, height: this.options.viewport.height });
    }
    const filter = (this.options.viewportFilter || []).map((f) => f.trim().toLowerCase()).filter(Boolean);
    if (filter.length === 0) return out;
    return out.filter((b) => {
      const name = viewportLabel(b.width, b.height).toLowerCase();
      const dims = `${b.width}x${b.height}`.toLowerCase();
      if (filter.includes(name) || filter.includes(dims)) return true;
      // "desktop" also matches a non-1440 crawl viewport.
      return filter.includes("desktop") && b.width === this.options.viewport.width && b.height === this.options.viewport.height;
    });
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
      viewports: [],
    };

    const slug = routeEntry.path === "/" ? "root" : routeEntry.path.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
    const baselines = this.baselinesFor(page);
    if (baselines.length === 0) {
      check.error = `no captured baseline matches viewport filter: ${(this.options.viewportFilter || []).join(",")}`;
      return check;
    }

    for (const baseline of baselines) {
      const vpName = viewportLabel(baseline.width, baseline.height);
      const vpResult: ViewportCheckResult = {
        name: vpName,
        width: baseline.width,
        height: baseline.height,
        passed: false,
        visualDiffRatio: 1,
        consoleErrors: [],
        failedRequests: [],
        externalRequests: [],
        externalConsoleErrors: [],
        originalScreenshot: baseline.path,
      };
      const serverOrigin = new URL(this.server.url).origin;
      const localPage: Page = await this.context.newPage();
      try {
        await localPage.setViewportSize({ width: baseline.width, height: baseline.height });
        localPage.on("console", (msg) => {
          if (msg.type() !== "error") return;
          const loc = msg.location()?.url || "";
          const isLocal = loc === "" || loc.startsWith(this.server.url) || loc.startsWith("/");
          if (!isLocal && /^https?:/i.test(loc)) {
            vpResult.externalConsoleErrors!.push(`${loc}: ${msg.text().slice(0, 200)}`);
          } else {
            vpResult.consoleErrors.push(msg.text().slice(0, 300));
          }
        });
        localPage.on("pageerror", (err) => vpResult.consoleErrors.push(`pageerror: ${String(err).slice(0, 300)}`));
        localPage.on("requestfailed", (req) => {
          let local = false;
          try {
            local = new URL(req.url()).origin === serverOrigin;
          } catch {
            local = false;
          }
          const line = `${req.method()} ${req.url()} (${req.failure()?.errorText || "failed"})`;
          if (local) vpResult.failedRequests.push(line);
          else if (/^https?:/i.test(req.url())) vpResult.externalRequests!.push(line);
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
          if (local) vpResult.failedRequests.push(line);
          else if (/^https?:/i.test(res.url())) vpResult.externalRequests!.push(line);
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

        const cloneTitle = await localPage.title();
        if (check.cloneTitle === undefined) check.cloneTitle = cloneTitle;
        const titleOk = (page.title || "").trim() === (cloneTitle || "").trim();

        const cloneShotPath = path.join(this.options.verificationDir, `clone-${slug}-${baseline.width}x${baseline.height}.png`);
        await localPage.screenshot({ path: cloneShotPath, fullPage: this.options.captureFullPage, type: "png" });
        vpResult.cloneScreenshot = cloneShotPath;

        if (!baseline.path) {
          vpResult.error = "no original screenshot for baseline comparison";
          vpResult.passed = false;
        } else {
          try {
            const [origBuf, cloneBuf] = await Promise.all([fs.readFile(baseline.path), fs.readFile(cloneShotPath)]);
            const orig = PNG.sync.read(origBuf);
            const clone = PNG.sync.read(cloneBuf);
            vpResult.originalDimensions = { width: orig.width, height: orig.height };
            vpResult.cloneDimensions = { width: clone.width, height: clone.height };
            vpResult.dimensionsMatch = orig.width === clone.width && orig.height === clone.height;

            if (vpResult.dimensionsMatch) {
              const diff = new PNG({ width: orig.width, height: orig.height });
              const different = pixelmatch(orig.data, clone.data, diff.data, orig.width, orig.height, {
                threshold: this.options.pixelmatchThreshold,
              });
              const total = orig.width * orig.height;
              vpResult.pixelsDifferent = different;
              vpResult.totalPixels = total;
              vpResult.visualDiffRatio = Number((different / total).toFixed(4));
              const diffPath = path.join(this.options.verificationDir, `diff-${slug}-${baseline.width}x${baseline.height}.png`);
              await fs.writeFile(diffPath, PNG.sync.write(diff));
              vpResult.diffImage = diffPath;
              vpResult.passed =
                vpResult.visualDiffRatio <= this.options.maxVisualDiff &&
                vpResult.consoleErrors.length === 0 &&
                vpResult.failedRequests.length === 0 &&
                titleOk;
            } else {
              vpResult.visualDiffRatio = 1;
              vpResult.error = `dimension mismatch: original ${orig.width}x${orig.height} vs clone ${clone.width}x${clone.height}`;
              vpResult.passed = false;
            }
          } catch (diffError) {
            vpResult.visualDiffRatio = 1;
            vpResult.error = `diff failed: ${String(diffError)}`;
            vpResult.passed = false;
          }
        }
      } catch (err) {
        vpResult.error = String(err);
        vpResult.passed = false;
      } finally {
        await localPage.close().catch(() => {});
      }
      check.viewports!.push(vpResult);
    }

    // Aggregate route-level fields from the worst viewport for quick console summary.
    const vps = check.viewports!;
    const worst = vps.reduce((a, b) => (b.visualDiffRatio >= a.visualDiffRatio ? b : a), vps[0]);
    check.visualDiffRatio = worst.visualDiffRatio;
    check.pixelsDifferent = worst.pixelsDifferent;
    check.totalPixels = worst.totalPixels;
    check.dimensionsMatch = vps.every((v) => v.dimensionsMatch !== false);
    check.originalDimensions = worst.originalDimensions;
    check.cloneDimensions = worst.cloneDimensions;
    check.cloneScreenshot = worst.cloneScreenshot;
    check.diffImage = worst.diffImage;
    check.originalScreenshot = baselines[0]?.path;
    const uniq = (arr: string[]) => Array.from(new Set(arr));
    check.consoleErrors = uniq(vps.flatMap((v) => v.consoleErrors));
    check.failedRequests = uniq(vps.flatMap((v) => v.failedRequests));
    check.externalRequests = uniq(vps.flatMap((v) => v.externalRequests || []));
    check.externalConsoleErrors = uniq(vps.flatMap((v) => v.externalConsoleErrors || []));
    check.titleMatch = (page.title || "").trim() === (check.cloneTitle || "").trim();
    const failedVp = vps.find((v) => v.error);
    check.error = failedVp ? failedVp.error : undefined;
    check.passed = vps.length > 0 && vps.every((v) => v.passed);
    return check;
  }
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
    const titleIsWrong = (page.title || "").trim() !== (check.cloneTitle || "").trim();
    if (titleIsWrong && page.title) {
      const escaped = escapeTitle(page.title);
      if (/<title[\s>][\s\S]*?<\/title>/i.test(html)) {
        const next = html.replace(/<title[\s>][\s\S]*?<\/title>/i, () => `<title>${escaped}</title>`);
        if (next !== html) {
          html = next;
          htmlChanged = true;
          actions.push(`title repaired -> "${page.title.slice(0, 60)}"`);
        }
      } else if (/<\/head>/i.test(html)) {
        html = html.replace(/<\/head>/i, () => `<title>${escaped}</title></head>`);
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

      const mapped =
        reverseAssets.get(localPath) ||
        reverseAssets.get(localPath.replace(/__q[0-9a-f]{6}/i, "").replace(/__[0-9a-f]{6}(?=\.)/i, ""));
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
    viewportFilter: options.viewportFilter?.length ? options.viewportFilter : undefined,
    failFast: options.failFast || undefined,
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
        if (options.failFast) break;
        continue;
      }
      const check = await checker.check(page, routeEntry);
      report.checks.push(check);
      logger.info(
        {
          route: routePath,
          passed: check.passed,
          diff: check.visualDiffRatio,
          viewports: (check.viewports || []).map((v) => `${v.name}:${v.passed ? "ok" : "fail"}@${v.visualDiffRatio}`).join(","),
          consoleErrors: check.consoleErrors.length,
          failedRequests: check.failedRequests.length,
        },
        "Route checked"
      );
      if (options.failFast && !check.passed) {
        logger.info({ route: routePath }, "Fail-fast: stopping after first failing route");
        break;
      }
    }

    const recompute = () => {
      report.routesChecked = report.checks.length;
      report.routesPassed = report.checks.filter((c) => c.passed).length;
      report.routesFailed = report.routesChecked - report.routesPassed;
      report.passed = report.routesFailed === 0 && report.missingRoutes.length === 0 && report.routesChecked > 0;
    };
    recompute();

    for (let attempt = 0; !options.failFast && attempt < maxRepairAttempts && report.routesFailed > 0; attempt++) {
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
        logger.info(
          { route: old.route, passed: fresh.passed, diff: fresh.visualDiffRatio, repaired: fresh.repaired },
          "Route re-checked after repair"
        );
      }
      report.repairActionsTotal += totalActions;
      recompute();
    }
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }

  report.durationMs = Date.now() - start;
  if (options.generateContactSheet !== false) {
    try {
      report.contactSheet = await writeContactSheet(report, options.verificationDir);
    } catch (err) {
      logger.warn({ error: String(err) }, "Contact sheet generation failed");
    }
  }
  await fs.writeFile(path.join(options.verificationDir, "verification-report.json"), JSON.stringify(report, null, 2), "utf-8");
  return report;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function relFrom(baseDir: string, filePath: string | undefined): string | null {
  if (!filePath) return null;
  try {
    return path.relative(baseDir, filePath).split(path.sep).join("/");
  } catch {
    return null;
  }
}

async function writeContactSheet(report: MirrorVerificationReport, verificationDir: string): Promise<string> {
  const cards: string[] = [];
  const totalVp = report.checks.reduce((n, c) => n + (c.viewports?.length || 0), 0);
  const passedVp = report.checks.reduce((n, c) => n + (c.viewports || []).filter((v) => v.passed).length, 0);

  for (const c of report.checks) {
    const vps = c.viewports && c.viewports.length > 0
      ? c.viewports
      : [{
          name: "default",
          width: c.originalDimensions?.width || 0,
          height: c.originalDimensions?.height || 0,
          passed: c.passed,
          visualDiffRatio: c.visualDiffRatio,
          originalScreenshot: c.originalScreenshot,
          cloneScreenshot: c.cloneScreenshot,
          diffImage: c.diffImage,
          consoleErrors: c.consoleErrors,
          failedRequests: c.failedRequests,
          error: c.error,
        } as ViewportCheckResult];

    for (const v of vps) {
      const orig = relFrom(verificationDir, v.originalScreenshot);
      const clone = relFrom(verificationDir, v.cloneScreenshot);
      const diff = relFrom(verificationDir, v.diffImage);
      const pct = (v.visualDiffRatio * 100).toFixed(2);
      const badge = v.passed ? "pass" : "fail";
      const img = (src: string | null, alt: string) =>
        src ? `<img loading="lazy" src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">` : `<div class="missing">${escapeHtml(alt)} unavailable</div>`;
      const repaired = !!c.repaired;
      const repairActions = c.repairActions || [];
      const repairedBadge = repaired ? ` <span class="badge repaired">REPAIRED</span>` : "";
      const repairsList = repaired && repairActions.length
        ? `<ul class="repairs">${repairActions.map((a) => `<li>${escapeHtml(a)}</li>`).join("")}</ul>`
        : "";
      cards.push(`<section class="card ${badge}${repaired ? " repaired" : ""}">
  <header>
    <div><span class="badge ${badge}">${v.passed ? "PASS" : "FAIL"}</span>${repairedBadge} <strong>${escapeHtml(c.route)}</strong> <span class="vp">${escapeHtml(v.name)} ${v.width}x${v.height}</span></div>
    <div class="meta">diff <b>${pct}%</b> · console ${v.consoleErrors.length} · netfail ${v.failedRequests.length}${repaired ? ` · repaired (${repairActions.length})` : ""}</div>
  </header>
  ${v.error ? `<div class="error">${escapeHtml(v.error)}</div>` : ""}
  ${repairsList}
  <div class="shots">
    <figure>${img(orig, "original")}<figcaption>original</figcaption></figure>
    <figure>${img(clone, "clone")}<figcaption>clone</figcaption></figure>
    <figure class="difffig${repaired ? " repaired" : ""}">${img(diff, "diff")}<figcaption>diff${repaired ? " · after repair" : ""}</figcaption></figure>
  </div>
</section>`);
    }
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Mirror verification — ${escapeHtml(report.cloneId)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #111317; color: #e6e8ec; font-family: ui-sans-serif, system-ui, "Segoe UI", sans-serif; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .summary { color: #9aa3b2; margin-bottom: 20px; font-size: 14px; }
  .summary b.ok { color: #55d68b; } .summary b.bad { color: #ff6b6b; }
  .card { background: #181b21; border: 1px solid #2a2f39; border-left: 4px solid #55d68b; border-radius: 8px; padding: 14px; margin-bottom: 16px; }
  .card.fail { border-left-color: #ff6b6b; }
  .card.repaired { border-left-color: #f5b942; background: linear-gradient(90deg, rgba(245,185,66,.06), transparent 220px) #181b21; }
  .card.repaired.fail { border-left-color: #ff6b6b; }
  .card header { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; flex-wrap: wrap; margin-bottom: 10px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; letter-spacing: .04em; }
  .badge.pass { background: #173d28; color: #55d68b; } .badge.fail { background: #45191c; color: #ff6b6b; }
  .badge.repaired { background: #4a3512; color: #f5b942; }
  .repairs { margin: 0 0 10px; padding: 8px 12px 8px 28px; background: #221c10; border: 1px solid #4a3512; border-radius: 6px; color: #f5cf7a; font-size: 12px; }
  .repairs li { margin: 2px 0; }
  figure.repaired img { border-color: #f5b942; box-shadow: 0 0 0 1px #f5b942; }
  .vp { color: #9aa3b2; font-size: 13px; margin-left: 6px; }
  .meta { color: #9aa3b2; font-size: 13px; } .meta b { color: #e6e8ec; }
  .error { margin: 0 0 10px; padding: 8px 10px; background: #2b1719; color: #ffb3b3; border-radius: 6px; font-size: 13px; white-space: pre-wrap; }
  .shots { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
  figure { margin: 0; } img { width: 100%; height: auto; display: block; border: 1px solid #2a2f39; border-radius: 4px; background: #0b0d10; }
  figcaption { margin-top: 4px; font-size: 12px; color: #9aa3b2; }
  .missing { padding: 28px 8px; text-align: center; color: #7c8594; border: 1px dashed #333a46; border-radius: 4px; font-size: 12px; }
</style>
</head>
<body>
<h1>Mirror verification — ${escapeHtml(report.cloneId)}</h1>
<div class="summary">${report.passed ? `<b class="ok">PASSED</b>` : `<b class="bad">FAILED</b>`} · routes ${report.routesPassed}/${report.routesChecked} · viewports ${passedVp}/${totalVp} · verified ${escapeHtml(report.verifiedAt)} · ${(report.durationMs / 1000).toFixed(1)}s${report.viewportFilter ? ` · filter ${escapeHtml(report.viewportFilter.join(","))}` : ""}${report.failFast ? " · fail-fast" : ""}</div>
${cards.join("\n")}
</body>
</html>
`;
  const outPath = path.join(verificationDir, "contact-sheet.html");
  await fs.writeFile(outPath, html, "utf-8");
  return outPath;
}

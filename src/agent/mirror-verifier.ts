import * as fs from "fs/promises";
import * as path from "path";
import { chromium, Browser } from "playwright";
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
  originalScreenshot?: string;
  cloneScreenshot?: string;
  diffImage?: string;
  error?: string;
}

export interface MirrorVerificationReport {
  cloneId: string;
  verifiedAt: string;
  snapshotDir: string;
  passed: boolean;
  routesChecked: number;
  routesPassed: number;
  routesFailed: number;
  maxVisualDiff: number;
  checks: MirrorRouteCheck[];
  missingRoutes: string[];
  durationMs: number;
}

interface RawPage {
  url: string;
  title?: string;
  htmlPath?: string;
  screenshots?: Array<{ path: string; fullPage?: boolean; viewport?: { width: number; height: number } }>;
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

export async function verifyMirror(options: MirrorVerifierOptions): Promise<MirrorVerificationReport> {
  const start = Date.now();
  const cloneId = path.basename(path.resolve(options.cloneRoot));
  const report: MirrorVerificationReport = {
    cloneId,
    verifiedAt: new Date().toISOString(),
    snapshotDir: options.snapshotDir,
    passed: false,
    routesChecked: 0,
    routesPassed: 0,
    routesFailed: 0,
    maxVisualDiff: options.maxVisualDiff,
    checks: [],
    missingRoutes: [],
    durationMs: 0,
  };

  const routesFile = path.join(options.snapshotDir, "routes.json");
  let routes: Record<string, { file: string; path: string }>;
  try {
    routes = JSON.parse(await fs.readFile(routesFile, "utf-8"));
  } catch {
    throw new Error(`No routes.json in ${options.snapshotDir}; run the clone with --engine mirror first`);
  }

  const rawPages = await loadRawPages(options.rawDir);
  await fs.mkdir(options.verificationDir, { recursive: true });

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

      const check: MirrorRouteCheck = {
        url: page.url,
        route: routePath,
        passed: false,
        titleMatch: false,
        originalTitle: page.title,
        visualDiffRatio: 1,
        consoleErrors: [],
        failedRequests: [],
      };

      const localPage = await context.newPage();
      try {
        localPage.on("console", (msg) => {
          if (msg.type() === "error") check.consoleErrors.push(msg.text().slice(0, 300));
        });
        localPage.on("pageerror", (err) => check.consoleErrors.push(`pageerror: ${String(err).slice(0, 300)}`));
        localPage.on("requestfailed", (req) => {
          check.failedRequests.push(`${req.method()} ${req.url()} (${req.failure()?.errorText || "failed"})`);
        });
        localPage.on("response", (res) => {
          if (res.status() >= 400) check.failedRequests.push(`${res.status()} ${res.url()}`);
        });

        const response = await localPage.goto(server.url + routePath, { waitUntil: "networkidle", timeout: 30000 });
        check.httpStatus = response?.status();
        await localPage.waitForTimeout(250);

        check.cloneTitle = await localPage.title();
        check.titleMatch = (page.title || "").trim() === (check.cloneTitle || "").trim();

        const slug = routePath === "/" ? "root" : routePath.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
        const cloneShotPath = path.join(options.verificationDir, `clone-${slug}.png`);
        await localPage.screenshot({ path: cloneShotPath, fullPage: options.captureFullPage, type: "png" });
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
                threshold: options.pixelmatchThreshold,
              });
              const total = orig.width * orig.height;
              check.pixelsDifferent = different;
              check.totalPixels = total;
              check.visualDiffRatio = Number((different / total).toFixed(4));
              const diffPath = path.join(options.verificationDir, `diff-${slug}.png`);
              await fs.writeFile(diffPath, PNG.sync.write(diff));
              check.diffImage = diffPath;
              check.passed =
                check.visualDiffRatio <= options.maxVisualDiff &&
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
        await localPage.close();
      }

      report.routesChecked++;
      if (check.passed) report.routesPassed++;
      else report.routesFailed++;
      report.checks.push(check);
      logger.info(
        { route: routePath, passed: check.passed, diff: check.visualDiffRatio, consoleErrors: check.consoleErrors.length, failedRequests: check.failedRequests.length },
        "Route checked"
      );
    }

    report.passed = report.routesFailed === 0 && report.missingRoutes.length === 0 && report.routesChecked > 0;
  } finally {
    await browser?.close().catch(() => {});
    await server?.close().catch(() => {});
  }

  report.durationMs = Date.now() - start;
  await fs.writeFile(path.join(options.verificationDir, "verification-report.json"), JSON.stringify(report, null, 2), "utf-8");
  return report;
}

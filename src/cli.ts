import { program } from "commander";
import * as fs from "fs/promises";
import * as path from "path";
import { v4 as uuidv4 } from "uuid";
import pino from "pino";
import { loadConfig, createDefaultConfig, FullConfig } from "./config.js";
import { CrawlOrchestrator, createCrawlOrchestrator } from "./crawler/index.js";
import { TokenExtractor, createTokenExtractor } from "./analyzer/token-extractor.js";
import { SpecBuilder, createSpecBuilder } from "./analyzer/spec-builder.js";
import { Generator, createGenerator } from "./agent/generator.js";
import { Verifier, createVerifier } from "./agent/verifier.js";
import { SiteSpec, PageSpec, PageRoute, Component, DesignTokens } from "./types/site-spec.js";
import { WorkspaceManager, createWorkspaceManager, CloneManifest, CloneWorkspacePaths } from "./workspace/manager.js";
import { TestRunner, createTestRunner } from "./agent/test-runner.js";
import { createMirrorBuilder, MirrorResult } from "./mirror/mirror-builder.js";
import { startStaticServer } from "./mirror/server.js";
import { verifyMirror, MirrorVerificationReport } from "./agent/mirror-verifier.js";
import { fetchCssTexts, harvestCssVariablesFromDir } from "./analyzer/css-harvester.js";

const logger = pino({ name: "cli" });

interface CliOptions {
  url: string;
  maxPages?: number;
  maxDepth?: number;
  allowedDomains?: string[];
  blockedPaths?: string[];
  blockedPatterns?: string[];
  authCookies?: string;
  outputDir?: string;
  dryRun?: boolean;
  verbose?: boolean;
  resume?: string;
  skipCrawl?: boolean;
  skipAnalyze?: boolean;
  skipGenerate?: boolean;
  skipVerify?: boolean;
  verifyOnly?: boolean;
  testRun?: boolean;
  noTestRun?: boolean;
  engine?: "mirror" | "macro";
}

async function main() {
  program
    .name("cloner")
    .description("Autonomous Website & Architecture Cloner")
    .version("1.0.0")
    .argument("<url>", "Seed URL to clone")
    .option("-p, --max-pages <number>", "Maximum pages to crawl", "50")
    .option("-d, --max-depth <number>", "Maximum crawl depth", "3")
    .option("--allowed-domains <domains...>", "Additional allowed domains")
    .option("--blocked-paths <paths...>", "Paths to block from crawling")
    .option("--blocked-patterns <patterns...>", "Regex patterns to block")
    .option("--auth-cookies <json>", "Authentication cookies as JSON array")
    .option("-o, --output-dir <path>", "Output directory (legacy, ignored when test-run enabled)")
    .option("--dry-run", "Run without making changes", false)
    .option("-v, --verbose", "Verbose logging", false)
    .option("--resume <clone-id>", "Resume from existing clone workspace")
    .option("--skip-crawl", "Skip crawling phase", false)
    .option("--skip-analyze", "Skip analysis phase", false)
    .option("--skip-generate", "Skip generation phase", false)
    .option("--skip-verify", "Skip verification phase", false)
    .option("--verify-only", "Run verification only on existing output", false)
    .option("--test-run", "Enable test run after generation (default: true)", true)
    .option("--no-test-run", "Disable test run after generation")
    .option("--engine <engine>", "Clone engine: mirror (static snapshot, default) or macro (Next.js synthesis)", "mirror")
    .action(async (url: string, options: CliOptions) => {
      await runCloner(url, options);
    });

  program
    .command("test <clone-id>")
    .description("Run test verification on an existing clone workspace")
    .option("-p, --port <number>", "Specific port to use (default: auto)")
    .option("--no-install", "Skip npm install", false)
    .option("--no-build", "Skip npm run build", false)
    .option("--viewport <list>", "Comma-separated viewport names to verify (desktop,mobile,tablet or WxH)")
    .option("--fail-fast", "Stop after the first failing route and skip repairs", false)
    .action(async (cloneId: string, options: { port?: number; noInstall?: boolean; noBuild?: boolean; viewport?: string; failFast?: boolean }) => {
      await runTestCommand(cloneId, options);
    });

  program
    .command("verify <clone-id>")
    .description("Verify a mirrored clone against the original screenshots")
    .option("--viewport <list>", "Comma-separated viewport names to verify (desktop,mobile,tablet or WxH)")
    .option("--fail-fast", "Stop after the first failing route and skip repairs", false)
    .action(async (cloneId: string, options: { viewport?: string; failFast?: boolean }) => {
      await runVerifyCommand(cloneId, options);
    });

  program
    .command("list")
    .description("List clone workspaces with status, target and size")
    .action(async () => {
      await runListCommand();
    });

  program
    .command("serve <clone-id>")
    .description("Serve a mirrored clone workspace locally")
    .option("--port <number>", "Port to listen on (default: first free from 3000)")
    .action(async (cloneId: string, options: { port?: string }) => {
      await runServeCommand(cloneId, options.port ? parseInt(options.port, 10) : undefined);
    });

  program
    .command("prune")
    .description("Delete old or failed clone workspaces")
    .option("--older-than <days>", "Remove workspaces older than N days", "7")
    .option("--keep <n>", "Always keep the N newest workspaces", "0")
    .option("--failed", "Also remove failed/incomplete workspaces", false)
    .action(async (options: { olderThan: string; keep: string; failed?: boolean }) => {
      const result = await createWorkspaceManager().prune({
        olderThanDays: parseInt(options.olderThan, 10),
        keepLatest: parseInt(options.keep, 10),
        deleteFailed: !!options.failed,
      });
      console.log(`removed ${result.removed.length} workspace(s), freed ${(result.freedBytes / 1024 / 1024).toFixed(1)} MB`);
      for (const id of result.removed) console.log(`  - ${id}`);
    });

  program.parse();
}

async function runCloner(seedUrl: string, cliOptions: CliOptions): Promise<void> {
  const workspaceManager = createWorkspaceManager();
  const testRunEnabled = cliOptions.testRun !== false && !cliOptions.noTestRun;

  let workspacePaths: CloneWorkspacePaths;
  let manifest: CloneManifest;

  if (cliOptions.resume) {
    workspacePaths = (await workspaceManager.loadWorkspace(cliOptions.resume))!;
    if (!workspacePaths) {
      logger.error({ cloneId: cliOptions.resume }, "Clone workspace not found");
      process.exit(1);
    }
    manifest = await workspaceManager.readManifest(workspacePaths.manifest);
    logger.info({ cloneId: manifest.cloneId }, "Resuming existing clone");
  } else {
    workspacePaths = await workspaceManager.createWorkspace({
      seedUrl,
      testRunEnabled,
    });
    manifest = await workspaceManager.readManifest(workspacePaths.manifest);
    logger.info({ cloneId: manifest.cloneId, workspace: workspacePaths.root }, "Created new clone workspace");
  }

  const config = loadConfig({
    seedUrl,
    maxPages: cliOptions.maxPages,
    maxDepth: cliOptions.maxDepth,
    allowedDomains: cliOptions.allowedDomains || [],
    blockedPaths: cliOptions.blockedPaths || [],
    blockedPatterns: cliOptions.blockedPatterns || [],
    authCookies: cliOptions.authCookies ? JSON.parse(cliOptions.authCookies) : [],
    dryRun: cliOptions.dryRun,
    verbose: cliOptions.verbose,
    jobId: manifest.cloneId,
  });

  let siteSpec: SiteSpec | null = null;
  let rawPages: PageSpec[] = [];

  if (!cliOptions.skipCrawl && !cliOptions.verifyOnly) {
    await workspaceManager.updateStatus(workspacePaths.manifest, "crawling");
    const crawlResult = await runCrawlPhase(config, workspacePaths);
    siteSpec = crawlResult.siteSpec;
    rawPages = crawlResult.rawPages;
    await workspaceManager.updateManifest(workspacePaths.manifest, {
      artifactPaths: { ...manifest.artifactPaths, raw: workspacePaths.raw, spec: workspacePaths.spec },
    });
    await enforceWorkspaceCap(workspaceManager, workspacePaths.root, config);
  } else if (cliOptions.resume) {
    siteSpec = await loadExistingSpec(workspacePaths.spec);
  }

  if (!siteSpec && !cliOptions.verifyOnly) {
    logger.error("No site spec available, exiting");
    await workspaceManager.setError(workspacePaths.manifest, "No site spec available");
    process.exit(1);
  }

  if (!cliOptions.skipAnalyze && !cliOptions.verifyOnly && siteSpec) {
    await workspaceManager.updateStatus(workspacePaths.manifest, "analyzing");
    siteSpec = await runAnalyzePhase(siteSpec, config, workspacePaths, rawPages);
    await enforceWorkspaceCap(workspaceManager, workspacePaths.root, config);
  }

  const engine = cliOptions.engine === "macro" ? "macro" : "mirror";

  if (engine === "mirror") {
    if (!cliOptions.skipGenerate && !cliOptions.verifyOnly) {
      await workspaceManager.updateStatus(workspacePaths.manifest, "generating");
      const mirrorResult = await runMirrorPhase(config, workspacePaths, rawPages);
      await workspaceManager.updateManifest(workspacePaths.manifest, {
        artifactPaths: { ...manifest.artifactPaths, snapshot: workspacePaths.snapshot, app: workspacePaths.snapshot },
        engine,
        mirror: {
          pagesMirrored: mirrorResult.pagesMirrored,
          assetsDownloaded: mirrorResult.assetsDownloaded,
          assetsFailed: mirrorResult.assetsFailed,
          assetsMb: Number((mirrorResult.assetsBytes / 1024 / 1024).toFixed(2)),
        },
      });
      await enforceWorkspaceCap(workspaceManager, workspacePaths.root, config);

      // Merge custom properties from every downloaded stylesheet (including @import'd ones).
      const snapshotVars = await harvestCssVariablesFromDir(workspacePaths.snapshot);
      const specPath = path.join(workspacePaths.spec, "site-spec.json");
      try {
        const spec = JSON.parse(await fs.readFile(specPath, "utf-8")) as SiteSpec;
        if (spec.designTokens) {
          const merged: Record<string, string> = { ...(spec.designTokens.rawCssVariables || {}) };
          for (const [name, value] of Object.entries(snapshotVars)) merged[name] = value;
          spec.designTokens.rawCssVariables = merged;
          spec.cssVariables = { ...(spec.cssVariables || {}), ...Object.fromEntries(Object.entries(merged).map(([k, v]) => [`--${k}`, v])) };
          await fs.writeFile(specPath, JSON.stringify(spec, null, 1));
          logger.info({ cssVariables: Object.keys(merged).length }, "Merged stylesheet CSS variables into spec");
        }
      } catch {
        // spec missing or unreadable: skip merge
      }
    }
    if (testRunEnabled && !cliOptions.verifyOnly) {
      await workspaceManager.updateStatus(workspacePaths.manifest, "testing");
      const report = await runMirrorVerify(config, workspacePaths);
      await workspaceManager.updateManifest(workspacePaths.manifest, {
        artifactPaths: { ...manifest.artifactPaths, verification: workspacePaths.verification },
      });
      if (!report.passed) {
        await workspaceManager.setError(workspacePaths.manifest, `mirror verification failed: ${report.routesFailed}/${report.routesChecked} routes`);
        logger.error({ cloneId: manifest.cloneId, failed: report.routesFailed }, "Mirror verification failed");
        process.exitCode = 1;
        return;
      }
    }
    await workspaceManager.updateStatus(workspacePaths.manifest, "completed");
    const routesFile = path.join(workspacePaths.snapshot, "routes.json");
    const routes = await fs.readFile(routesFile, "utf-8").then((t) => JSON.parse(t)).catch(() => ({}));
    const count = Object.keys(routes).filter((k) => k !== "*").length;
    logger.info({ cloneId: manifest.cloneId, routes: count, spa: !!routes["*"] }, "Mirror clone completed");
    console.log(`\nmirror ready: ${manifest.cloneId}`);
    console.log(`serve it:  npx tsx src/cli.ts serve ${manifest.cloneId}`);
    return;
  }

  if (!cliOptions.skipGenerate && !cliOptions.verifyOnly && siteSpec) {
    await workspaceManager.updateStatus(workspacePaths.manifest, "generating");
    await runGeneratePhase(siteSpec, config, workspacePaths);
    await workspaceManager.updateManifest(workspacePaths.manifest, {
      artifactPaths: { ...manifest.artifactPaths, app: workspacePaths.app },
    });
  }

  if (!cliOptions.skipVerify && siteSpec) {
    await runVerifyPhase(siteSpec, config, workspacePaths);
    await enforceWorkspaceCap(workspaceManager, workspacePaths.root, config);
  }

  if (testRunEnabled && !cliOptions.skipGenerate && !cliOptions.verifyOnly && siteSpec) {
    await workspaceManager.updateStatus(workspacePaths.manifest, "testing");
    const testResult = await runTestRun(workspacePaths, manifest.cloneId);

    if (testResult.success) {
      await workspaceManager.updateStatus(workspacePaths.manifest, "completed");
      logger.info({ cloneId: manifest.cloneId, port: testResult.port }, "Test run passed");
    } else {
      await workspaceManager.setError(workspacePaths.manifest, testResult.error || "Test run failed");
      logger.error({ cloneId: manifest.cloneId, error: testResult.error }, "Test run failed");
    }
  } else {
    await workspaceManager.updateStatus(workspacePaths.manifest, "completed");
    logger.info("Site cloner completed successfully (test run disabled)");
    printManualCommands(workspacePaths.app);
  }
}

async function runTestCommand(cloneId: string, options: { port?: number; noInstall?: boolean; noBuild?: boolean; viewport?: string; failFast?: boolean }): Promise<void> {
  const workspaceManager = createWorkspaceManager();
  const workspacePaths = await workspaceManager.loadWorkspace(cloneId);

  if (!workspacePaths) {
    logger.error({ cloneId }, "Clone workspace not found");
    process.exit(1);
  }

  const manifest = await workspaceManager.readManifest(workspacePaths.manifest);
  logger.info({ cloneId: manifest.cloneId }, "Running test on existing clone");

  const mirrorRoutes = await fs
    .readFile(path.join(workspacePaths.snapshot, "routes.json"), "utf-8")
    .then(() => true)
    .catch(() => false);
  if (mirrorRoutes) {
    await runVerifyCommand(cloneId, { viewport: options.viewport, failFast: options.failFast });
    if (process.exitCode === 1) process.exit(1);
    return;
  }

  await workspaceManager.updateStatus(workspacePaths.manifest, "testing");

  const testRunner = await createTestRunner({
    cloneWorkspace: workspacePaths.root,
    appPath: workspacePaths.app,
    verificationPath: workspacePaths.verification,
    port: options.port,
    skipInstall: options.noInstall,
    skipBuild: options.noBuild,
  });

  const testResult = await testRunner.run();

  if (testResult.success) {
    await workspaceManager.updateStatus(workspacePaths.manifest, "completed");
    logger.info({ cloneId: manifest.cloneId, port: testResult.port }, "Test run passed");
  } else {
    await workspaceManager.setError(workspacePaths.manifest, testResult.error || "Test run failed");
    logger.error({ cloneId: manifest.cloneId, error: testResult.error }, "Test run failed");
    process.exit(1);
  }
}

async function runTestRun(workspacePaths: CloneWorkspacePaths, cloneId: string): Promise<{ success: boolean; port: number; error?: string }> {
  const testRunner = await createTestRunner({
    cloneWorkspace: workspacePaths.root,
    appPath: workspacePaths.app,
    verificationPath: workspacePaths.verification,
  });

  const result = await testRunner.run();
  return { success: result.success, port: result.port, error: result.error };
}

function printManualCommands(appPath: string): void {
  console.log("\n=== Manual Test Run Commands ===");
  console.log(`cd ${appPath}`);
  console.log("npm install");
  console.log("npm run build");
  console.log("npm run dev");
  console.log("===============================\n");
}

async function runCrawlPhase(config: FullConfig, workspacePaths: CloneWorkspacePaths): Promise<{ siteSpec: SiteSpec; rawPages: PageSpec[] }> {
  logger.info("Starting crawl phase");

  const orchestrator = await createCrawlOrchestrator({
    jobId: config.jobId!,
    seedUrl: config.seedUrl,
    maxPages: config.maxPages ?? 50,
    maxDepth: config.maxDepth ?? 3,
    allowedDomains: config.allowedDomains ?? [],
    blockedPaths: config.blockedPaths ?? [],
    blockedPatterns: config.blockedPatterns ?? [],
    authCookies: config.authCookies ?? [],
    config: config.crawler,
    workspacePath: workspacePaths.raw,
    onProgress: (progress: { jobId: string; pagesDiscovered: number; pagesCrawled: number; pagesFailed: number; queueSize: number; currentUrl?: string; status: "pending" | "running" | "completed" | "failed" | "cancelled"; errors: string[] }) => {
      logger.info(progress, "Crawl progress");
    },
  });

  const result = await orchestrator.run();

  const specBuilder = createSpecBuilder({
    jobId: config.jobId!,
    seedUrl: config.seedUrl,
    config,
    workspacePath: workspacePaths.spec,
  });

  for (const page of result.pages) {
    specBuilder.addPage(page);
  }

  const routes = result.pages.map((p: PageSpec) => ({
    url: p.url,
    path: new URL(p.url).pathname,
    routeSegments: [],
    pageType: "static" as const,
    children: [],
    depth: 0,
    priority: 0,
  }));

  specBuilder.addRoutes(routes);

  const siteSpec = await specBuilder.build();
  return { siteSpec, rawPages: result.pages };
}

async function runAnalyzePhase(siteSpec: SiteSpec, config: FullConfig, workspacePaths: CloneWorkspacePaths, rawPages: PageSpec[]): Promise<SiteSpec> {
  logger.info("Starting analysis phase");

  const tokenExtractor = createTokenExtractor({
    colorClusterThreshold: config.analyzer.colorClusterThreshold,
    fontMinUsage: config.analyzer.fontMinUsage,
    spacingBaseUnit: config.analyzer.spacingBaseUnit,
    extractCssVariables: config.analyzer.extractCssVariables,
  });

  const pagesWithCss = await Promise.all(
    rawPages.map(async (p: PageSpec) => {
      const cssUrls = (p.assets || [])
        .filter((a) => a.type === "css" || /\.css(\?|$)/i.test(a.url))
        .map((a) => a.url);
      const computedStyles = cssUrls.length
        ? await fetchCssTexts(cssUrls, config.crawler.userAgent, Math.min(config.crawler.requestTimeout, 10000))
        : undefined;
      return { url: p.url, elements: p.elements, computedStyles };
    })
  );

  const designTokens = tokenExtractor.extractFromPages(pagesWithCss);

  const specBuilder = createSpecBuilder({
    jobId: config.jobId!,
    seedUrl: config.seedUrl,
    config,
    workspacePath: workspacePaths.spec,
  });

  for (const page of rawPages) {
    specBuilder.addPage(page);
  }

  specBuilder.setDesignTokens(designTokens);
  specBuilder.addRoutes(siteSpec.routes);
  specBuilder.addAssets(siteSpec.assets);
  specBuilder.addApiEndpoints(siteSpec.apiEndpoints);

  const updatedSpec = await specBuilder.build();
  return updatedSpec;
}

async function runMirrorPhase(config: FullConfig, workspacePaths: CloneWorkspacePaths, rawPages: PageSpec[]): Promise<MirrorResult> {
  let pages = rawPages;
  if (pages.length === 0) {
    pages = [];
    const pagesRoot = path.join(workspacePaths.raw, "pages");
    const entries = await fs.readdir(pagesRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const specPath = path.join(pagesRoot, entry.name, "page-spec.json");
      try {
        pages.push(JSON.parse(await fs.readFile(specPath, "utf-8")));
      } catch {
        // skip unreadable page spec
      }
    }
  }

  const mirrorBuilder = createMirrorBuilder({
    snapshotDir: workspacePaths.snapshot,
    seedUrl: config.seedUrl,
    userAgent: config.crawler.userAgent,
    timeoutMs: Math.min(config.crawler.requestTimeout, 20000),
    maxAssetBytes: config.analyzer.assetMaxSizeMb * 1024 * 1024,
    concurrency: Math.max(2, config.crawler.maxConcurrency * 2),
  });

  return mirrorBuilder.build(pages);
}

async function runMirrorVerify(
  config: FullConfig,
  workspacePaths: CloneWorkspacePaths,
  opts: { viewportFilter?: string[]; failFast?: boolean } = {}
): Promise<MirrorVerificationReport> {
  return verifyMirror({
    cloneRoot: workspacePaths.root,
    snapshotDir: workspacePaths.snapshot,
    rawDir: workspacePaths.raw,
    verificationDir: workspacePaths.verification,
    maxVisualDiff: config.verifier.maxVisualDiff,
    pixelmatchThreshold: config.verifier.pixelmatchThreshold,
    captureFullPage: config.verifier.captureFullPage,
    viewport: { width: config.crawler.viewport.width, height: config.crawler.viewport.height },
    maxRepairAttempts: config.verifier.maxMirrorRepairAttempts,
    viewportFilter: opts.viewportFilter,
    failFast: opts.failFast,
  });
}

function parseViewportFilter(value?: string): string[] | undefined {
  const list = (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : undefined;
}

function printMirrorReport(report: MirrorVerificationReport): void {
  for (const c of report.checks) {
    const status = c.passed ? "PASS" : "FAIL";
    const diffPct = (c.visualDiffRatio * 100).toFixed(2);
    const repairTag = c.repaired ? `  [repaired: ${(c.repairActions || []).length}]` : "";
    const vpSummary = c.viewports?.length ? `  vp=${c.viewports.map((v) => `${v.name}:${(v.visualDiffRatio * 100).toFixed(2)}%`).join(" ")}` : "";
    console.log(
      `${status}  ${c.route.padEnd(28)} diff ${diffPct.padStart(6)}%  console ${c.consoleErrors.length}  netfail ${c.failedRequests.length}${vpSummary}${repairTag}${c.error ? `  (${c.error})` : ""}`
    );
    if (!c.passed && c.viewports) {
      for (const v of c.viewports.filter((x) => !x.passed)) {
        console.log(`      @${v.name} ${v.width}x${v.height} diff ${(v.visualDiffRatio * 100).toFixed(2)}% console ${v.consoleErrors.length} netfail ${v.failedRequests.length}${v.error ? `  (${v.error})` : ""}`);
      }
    }
  }
  const repairSummary = report.repairIterations
    ? `  repairs ${report.repairIterations} round(s), ${report.repairActionsTotal} action(s)`
    : "";
  console.log(
    `${report.passed ? "PASSED" : "FAILED"}  ${report.routesPassed}/${report.routesChecked} routes${report.viewportFilter ? `  viewports=${report.viewportFilter.join(",")}` : ""}${report.failFast ? "  fail-fast" : ""}${repairSummary}  ${(report.durationMs / 1000).toFixed(1)}s`
  );
}

async function runVerifyCommand(cloneId: string, options: { viewport?: string; failFast?: boolean } = {}): Promise<void> {
  const wm = createWorkspaceManager();
  const workspacePaths = await wm.loadWorkspace(cloneId);
  if (!workspacePaths) {
    logger.error({ cloneId }, "Clone workspace not found");
    process.exit(1);
  }
  const manifest = await wm.readManifest(workspacePaths.manifest);
  const config = loadConfig({ seedUrl: manifest.seedUrl });
  const viewportFilter = parseViewportFilter(options.viewport);
  await wm.updateStatus(workspacePaths.manifest, "testing");
  const report = await runMirrorVerify(config, workspacePaths, { viewportFilter, failFast: options.failFast });
  await wm.updateManifest(workspacePaths.manifest, {
    artifactPaths: { ...manifest.artifactPaths, verification: workspacePaths.verification },
  });
  if (report.passed) await wm.updateStatus(workspacePaths.manifest, "completed");
  else await wm.setError(workspacePaths.manifest, `mirror verification failed: ${report.routesFailed}/${report.routesChecked} routes`);
  printMirrorReport(report);
  const reportPath = path.join(workspacePaths.verification, "verification-report.json");
  console.log(`report: ${reportPath}`);
  if (report.contactSheet) console.log(`contact sheet: ${report.contactSheet}`);
  if (!report.passed) process.exitCode = 1;
}

async function runServeCommand(cloneId: string, port?: number): Promise<void> {
  const wm = createWorkspaceManager();
  const workspacePaths = await wm.loadWorkspace(cloneId);
  if (!workspacePaths) {
    logger.error({ cloneId }, "Clone workspace not found");
    process.exit(1);
  }
  const snapshotDir = path.join(workspacePaths.root, "snapshot");
  const routes = await fs.readFile(path.join(snapshotDir, "routes.json"), "utf-8").then((t) => JSON.parse(t)).catch(() => null);
  if (!routes) {
    logger.error({ cloneId }, "No mirror snapshot found; run a clone with --engine mirror first");
    process.exit(1);
  }
  const handle = await startStaticServer({ rootDir: snapshotDir, port });
  console.log(`serving ${cloneId} at ${handle.url}`);
  for (const route of Object.keys(routes).filter((r) => r !== "*").sort()) console.log(`  ${handle.url}${route}`);
  if (routes["*"]) console.log(`  catch-all: SPA shell + nearest section fallback`);
  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
}

async function enforceWorkspaceCap(workspaceManager: WorkspaceManager, cloneId: string, config: FullConfig): Promise<void> {
  const maxMb = config.workspace.maxTotalSizeMb;
  const bytes = await workspaceManager.getWorkspaceSizeBytes(cloneId);
  const mb = bytes / 1024 / 1024;
  if (mb > maxMb) {
    throw new Error(`Workspace ${cloneId} is ${mb.toFixed(1)} MB, exceeds cap ${maxMb} MB (WORKSPACE_MAX_TOTAL_MB)`);
  }
}

async function runListCommand(): Promise<void> {
  const wm = createWorkspaceManager();
  const ids = await wm.listWorkspaces();
  if (ids.length === 0) {
    console.log("no clones yet");
    return;
  }
  for (const id of ids) {
    try {
      const m = await wm.readManifest(path.join(wm.baseDir(), id, "manifest.json"));
      const bytes = await wm.getWorkspaceSizeBytes(id);
      console.log(`${id}  ${m.status.padEnd(11)}  ${(bytes / 1024 / 1024).toFixed(1).padStart(7)} MB  ${m.assignedPort ?? "-"}  ${m.seedUrl}`);
    } catch {
      console.log(`${id}  (no manifest)`);
    }
  }
}

async function runGeneratePhase(siteSpec: SiteSpec, config: FullConfig, workspacePaths: CloneWorkspacePaths): Promise<void> {
  logger.info("Starting generation phase");

  const generator = await createGenerator({
    siteSpec,
    config: config.generator || {
      targetFramework: "nextjs-app-router",
      language: "typescript",
      styling: "tailwind",
      uiLibrary: "none",
      iconLibrary: "lucide",
      includeTests: false,
      includeStorybook: false,
      includeE2E: false,
      apiMocking: "nextjs-api-routes",
      outputPath: workspacePaths.app,
      overwrite: false,
      generateComponents: true,
      generatePages: true,
      generateLayouts: true,
      generateApiRoutes: true,
      generateStyles: true,
      generateAssets: true,
      generateConfig: true,
      useCssVariables: true,
      useTailwindConfig: true,
      componentNamingConvention: "pascal",
      fileNamingConvention: "kebab",
      maxComponentSize: 500,
      extractSharedLayouts: true,
      inferComponentProps: true,
      inferComponentState: true,
      inferResponsiveBehavior: true,
      inferInteractiveStates: true,
      inferAnimations: true,
      inferAccessibility: true,
    },
    workspacePath: workspacePaths.spec,
    outputPath: workspacePaths.app,
    llmProvider: config.agent.provider,
    llmModel: config.agent.model,
    llmApiKey: config.agent.apiKey,
    llmBaseUrl: config.agent.baseUrl,
  });

  const result = await generator.generate();

  if (!result.success) {
    logger.error({ errors: result.errors }, "Generation failed");
    throw new Error("Generation failed: " + result.errors.join(", "));
  }

  logger.info({ filesGenerated: result.filesGenerated }, "Generation completed");
}

async function runVerifyPhase(siteSpec: SiteSpec, config: FullConfig, workspacePaths: CloneWorkspacePaths): Promise<void> {
  logger.info("Starting verification phase");

  const verifier = await createVerifier({
    siteSpec,
    workspacePath: workspacePaths.spec,
    outputPath: workspacePaths.app,
    port: 3000,
    config: {
      pixelmatchThreshold: config.verifier.pixelmatchThreshold,
      maxVisualDiff: config.verifier.maxVisualDiff,
      consoleErrorsAllowed: config.verifier.consoleErrorsAllowed,
      networkErrorsAllowed: config.verifier.networkErrorsAllowed,
      viewports: config.verifier.viewports,
      captureFullPage: config.verifier.captureFullPage,
      waitForNetworkIdle: config.verifier.waitForNetworkIdle,
      networkIdleTimeout: config.verifier.networkIdleTimeout,
      compareDomStructure: config.verifier.compareDomStructure,
      compareComputedStyles: config.verifier.compareComputedStyles,
      compareAccessibility: config.verifier.compareAccessibility,
      generateDiffImages: config.verifier.generateDiffImages,
      strictMode: config.verifier.strictMode,
    },
    maxIterations: config.agent.maxVerificationIterations,
  });

  const report = await verifier.verify();

  const reportPath = path.join(workspacePaths.verification, "verification-report.json");
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));

  logger.info({ passed: report.verification.passed, score: report.verification.overallScore }, "Verification completed");

  if (!report.verification.passed) {
    logger.warn("Verification found issues - check verification-report.json");
  }
}

async function loadExistingSpec(specPath: string): Promise<SiteSpec | null> {
  const siteSpecPath = path.join(specPath, "site-spec.json");
  try {
    const content = await fs.readFile(siteSpecPath, "utf-8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}

main().catch((error) => {
  logger.error({ error: String(error) }, "CLI error");
  process.exit(1);
});
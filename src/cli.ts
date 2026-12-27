import { Command, program } from "commander";
import * as fs from "fs/promises";
import * as path from "path";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { v4 as uuidv4 } from "uuid";
import pino from "pino";
import { loadConfig, createDefaultConfig, FullConfig } from "./config.js";
import { CrawlOrchestrator, createCrawlOrchestrator, estimateSiteSize, resolvePagePlan, DEFAULT_FULL_MAX_PAGES, PagePlan, SiteEstimate } from "./crawler/index.js";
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
import { CliOptions, CloneRequest, CloneResult, VerifyRequest } from "./cli-options.js";
import {
  normalizeSeedUrl,
  validateSeedUrl,
  printEstimate,
  pickWorkspace,
  createLineQueue,
  startInteractiveMenu,
  InteractiveActions,
  yellow,
  red,
  green,
  dim,
  bold,
} from "./cli-interactive.js";

const logger = pino({ name: "cli" });

function parseOptionalInt(value: string | number | undefined, name: string): number | undefined {
  if (value === undefined || value === "") return undefined;
  const n = typeof value === "number" ? value : parseInt(String(value), 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number (got "${value}")`);
  return n;
}

interface ResolvedScope {
  plan: PagePlan;
  estimate?: SiteEstimate;
}

function resolveScopeFromOptions(cliOptions: CliOptions, seedUrl: string, estimate?: SiteEstimate): ResolvedScope {
  const maxPagesRaw = cliOptions.maxPages;
  const maxPagesAuto = typeof maxPagesRaw === "string" && maxPagesRaw.trim().toLowerCase() === "auto";
  const maxPages = maxPagesAuto ? undefined : parseOptionalInt(maxPagesRaw, "--max-pages");
  const maxDepth = parseOptionalInt(cliOptions.maxDepth, "--max-depth");
  const includes = [...(cliOptions.include || [])];
  const excludes = [...(cliOptions.exclude || []), ...(cliOptions.blockedPatterns || [])];
  const plan = resolvePagePlan({
    pageSpec: cliOptions.pages,
    full: !!cliOptions.full,
    maxPages,
    maxPagesAuto,
    maxDepth,
    includes,
    excludes,
    candidates: estimate?.candidates,
    estimatedPages: estimate?.estimatedPages,
    hardCap: maxPages && cliOptions.full ? maxPages : DEFAULT_FULL_MAX_PAGES,
  });
  void seedUrl;
  return { plan, estimate };
}

function needsSiteEstimate(cliOptions: CliOptions): boolean {
  if (cliOptions.full) return true;
  const pages = (cliOptions.pages || "").trim().toLowerCase();
  if (!pages) {
    return typeof cliOptions.maxPages === "string" && cliOptions.maxPages.trim().toLowerCase() === "auto";
  }
  if (pages === "all" || pages === "first:auto") return true;
  if (/^\d+-\d+$/.test(pages)) return true;
  if (/^\d+(,\d+)+$/.test(pages)) return true;
  return false;
}

async function estimateForSeed(seedUrl: string): Promise<SiteEstimate> {
  return estimateSiteSize(seedUrl, { timeoutMs: 10000 });
}

function addCloneOptions(cmd: Command): Command {
  return cmd
    .option("-p, --max-pages <number|auto>", "Max pages to crawl, or 'auto' to size the crawl from the site estimate (default: 50; 2000 with --full)")
    .option("-d, --max-depth <number>", "Maximum crawl depth (default: 3; 50 with --full)")
    .option("--full", "Clone the whole site — all discoverable pages up to the safety cap (--max-pages overrides the cap)", false)
    .option("--pages <spec>", "Which pages to clone: all | first:N | N | A-B | 1,3,5 | /path,/other-path (range/list use the sitemap+homepage candidate list)")
    .option("--include <patterns...>", "Only crawl URLs matching these regexes/substrings")
    .option("--exclude <patterns...>", "Never crawl URLs matching these regexes/substrings")
    .option("--viewports <list>", "Comma-separated screenshot viewports: desktop,mobile,tablet")
    .option("--concurrency <number>", "Parallel browser tabs")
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
    .option("--fail-fast", "Verification: stop at first failing route and skip repairs", false)
    .option("--serve", "Serve the clone after it completes", false)
    .option("--port <number>", "Port for --serve (default: first free from 3000)")
    .option("--engine <engine>", "Clone engine: mirror (static snapshot, default) or macro (Next.js synthesis)", "mirror");
}

async function runClonerAction(url: string, options: CliOptions): Promise<void> {
  try {
    const result = await runCloner(url, options);
    if (!result.ok) process.exitCode = 1;
  } catch (err) {
    console.error(`clone failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

async function main() {
  program
    .name("cloner")
    .description("Autonomous Website & Architecture Cloner — run with no arguments for the interactive console")
    .version("1.0.0");

  addCloneOptions(
    program
      .argument("[url]", "Seed URL to clone (omit for the interactive console)")
      .action(async (url: string | undefined, _options: unknown, command: Command) => {
        if (!url) {
          if (process.stdin.isTTY) {
            await startInteractiveMenu(buildInteractiveActions());
          } else {
            program.help();
          }
          return;
        }
        await runClonerAction(url, command.opts<CliOptions>());
      })
  );

  addCloneOptions(
    program
      .command("clone <url>")
      .description("Clone a site (same options as bare `cloner <url>`)")
      .action(async (url: string, _options: unknown, command: Command) => {
        // Root program declares the same option names; Commander stores values there for subcommand flags.
        const options = { ...program.opts<CliOptions>(), ...command.opts<CliOptions>() };
        await runClonerAction(url, options);
      })
  );

  program
    .command("menu")
    .alias("wizard")
    .description("Open the interactive console: clone, run, verify, list, estimate, prune")
    .action(async () => {
      await startInteractiveMenu(buildInteractiveActions());
    });

  program
    .command("estimate <url>")
    .description("Probe a site without cloning: sitemap + homepage candidate count and page list")
    .option("--json", "Print the raw estimate as JSON", false)
    .option("--preview <n>", "Number of candidate URLs to list", "40")
    .action(async (url: string, options: { json?: boolean; preview?: string }) => {
      try {
        const seedUrl = validateSeedUrl(url);
        const est = await estimateSiteSize(seedUrl, { timeoutMs: 10000 });
        if (options.json) {
          console.log(JSON.stringify(est, null, 2));
          return;
        }
        console.log(`site: ${seedUrl}`);
        printEstimate(est, parseInt(options.preview || "40", 10) || 40);
      } catch (err) {
        console.error(`estimate failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      }
    });

  program
    .command("run [clone-id]")
    .description("Run (serve) a cloned site locally; with no id, choose from a list")
    .option("--port <number>", "Port to listen on (default: first free from 3000)")
    .action(async (cloneId: string | undefined, _options: unknown, command: Command) => {
      const options = { ...program.opts<{ port?: string }>(), ...command.opts<{ port?: string }>() };
      await runOrPickCommand(cloneId, options.port ? parseInt(options.port, 10) : undefined);
    });

  program
    .command("test <clone-id>")
    .description("Run test verification on an existing clone workspace")
    .option("-p, --port <number>", "Specific port to use (default: auto)")
    .option("--no-install", "Skip npm install", false)
    .option("--no-build", "Skip npm run build", false)
    .option("--viewport <list>", "Comma-separated viewport names to verify (desktop,mobile,tablet or WxH)")
    .option("--fail-fast", "Stop after the first failing route and skip repairs", false)
    .action(async (cloneId: string, _options: unknown, command: Command) => {
      const options = { ...program.opts<{ failFast?: boolean; port?: string }>(), ...command.opts<{ port?: string; noInstall?: boolean; noBuild?: boolean; viewport?: string; failFast?: boolean }>() };
      await runTestCommand(cloneId, { ...options, port: options.port ? parseInt(String(options.port), 10) : undefined });
    });

  program
    .command("verify <clone-id>")
    .description("Verify a mirrored clone against the original screenshots")
    .option("--viewport <list>", "Comma-separated viewport names to verify (desktop,mobile,tablet or WxH)")
    .option("--fail-fast", "Stop after the first failing route and skip repairs", false)
    .action(async (cloneId: string, _options: unknown, command: Command) => {
      const options = { ...program.opts<{ failFast?: boolean }>(), ...command.opts<{ viewport?: string; failFast?: boolean }>() };
      const ok = await runVerifyCommand(cloneId, options);
      if (!ok) process.exitCode = 1;
    });

  program
    .command("list")
    .description("List clone workspaces with status, target, pages, size and runnable flag")
    .option("--json", "Print workspace summaries as JSON", false)
    .action(async (options: { json?: boolean }) => {
      await runListCommand(options);
    });

  program
    .command("serve [clone-id]")
    .description("Serve a mirrored clone workspace locally; with no id, choose from a list")
    .option("--port <number>", "Port to listen on (default: first free from 3000)")
    .action(async (cloneId: string | undefined, _options: unknown, command: Command) => {
      const options = { ...program.opts<{ port?: string }>(), ...command.opts<{ port?: string }>() };
      await runOrPickCommand(cloneId, options.port ? parseInt(options.port, 10) : undefined);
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

function buildInteractiveActions(): InteractiveActions {
  const workspaceRoot = createWorkspaceManager().baseDir();
  return {
    workspaceRoot,
    clone: (req) => runCloner(req.url, req),
    listClones: () => createWorkspaceManager().listWorkspaceInfos(),
    runClone: (id, port) => runServeCommand(id, port).then(() => undefined),
    verifyClone: (id, opts) => runVerifyCommand(id, opts).then(() => undefined),
    estimateSite: (url) => estimateSiteSize(url, { timeoutMs: 10000 }),
    pruneClones: (opts) => createWorkspaceManager().prune(opts),
  };
}

async function runCloner(seedUrlRaw: string, cliOptions: CliOptions): Promise<CloneResult> {
  const seedUrl = validateSeedUrl(seedUrlRaw);
  const workspaceManager = createWorkspaceManager();
  const testRunEnabled = cliOptions.testRun !== false && !cliOptions.noTestRun;

  // Resolve page scope before creating a workspace so bad specs fail fast with no junk folder.
  let estimate: SiteEstimate | undefined;
  let plan: PagePlan;
  if (!cliOptions.resume && !cliOptions.verifyOnly) {
    if (needsSiteEstimate(cliOptions)) {
      console.log(`probing site size: ${seedUrl}`);
      try {
        estimate = await estimateForSeed(seedUrl);
        console.log(
          `estimate: ~${estimate.estimatedPages} page(s)  (sitemap ${estimate.sitemapUrls.length} from ${estimate.sitemapFiles.length} file(s), homepage links ${estimate.homepageLinks.length})`
        );
      } catch (err) {
        logger.warn({ error: String(err) }, "Site estimate failed; continuing without it");
      }
    }
    const resolved = resolveScopeFromOptions(cliOptions, seedUrl, estimate);
    plan = resolved.plan;
    if (plan.explicitUrls && plan.explicitUrls.length === 0) {
      const spec = cliOptions.pages;
      throw new Error(
        `page selection "${spec}" produced 0 URLs` +
          (estimate ? ` (candidate list has ${estimate.candidates.length} page(s))` : " (no sitemap/homepage candidate list available — try `cloner estimate <url>` or `--pages first:N`)")
      );
    }
    console.log(`scope: ${plan.summary}`);
  } else {
    plan = resolveScopeFromOptions(cliOptions, seedUrl, estimate).plan;
  }

  let workspacePaths: CloneWorkspacePaths;
  let manifest: CloneManifest;

  if (cliOptions.resume) {
    const found = await workspaceManager.resolveWorkspace(cliOptions.resume);
    if (!found) {
      const matches = await workspaceManager.findWorkspaceMatches(cliOptions.resume);
      const detail = matches.length > 1 ? ` (ambiguous: ${matches.join(", ")})` : "";
      logger.error({ cloneId: cliOptions.resume, detail }, "Clone workspace not found");
      return { cloneId: cliOptions.resume, ok: false, workspaceRoot: "" };
    }
    workspacePaths = found;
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
    maxPages: plan.maxPages,
    maxDepth: plan.maxDepth,
    allowedDomains: cliOptions.allowedDomains || [],
    blockedPaths: cliOptions.blockedPaths || [],
    blockedPatterns: [...(cliOptions.blockedPatterns || []), ...(cliOptions.exclude || [])],
    authCookies: cliOptions.authCookies ? JSON.parse(cliOptions.authCookies) : [],
    dryRun: cliOptions.dryRun,
    verbose: cliOptions.verbose,
    jobId: manifest.cloneId,
    concurrency: parseOptionalInt(cliOptions.concurrency, "--concurrency"),
    screenshotViewports: cliOptions.viewports
      ? cliOptions.viewports.split(",").map((v) => v.trim()).filter(Boolean)
      : undefined,
  });

  await workspaceManager.updateManifest(workspacePaths.manifest, {
    scope: {
      pages: plan.spec.raw,
      full: plan.full,
      maxPages: plan.maxPages,
      maxDepth: plan.maxDepth,
      viewports: config.crawler.screenshotViewports,
    },
  });

  let siteSpec: SiteSpec | null = null;
  let rawPages: PageSpec[] = [];

  if (!cliOptions.skipCrawl && !cliOptions.verifyOnly) {
    await workspaceManager.updateStatus(workspacePaths.manifest, "crawling");
    const crawlResult = await runCrawlPhase(config, workspacePaths, plan);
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
    return { cloneId: manifest.cloneId, ok: false, workspaceRoot: workspacePaths.root };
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
      const report = await runMirrorVerify(config, workspacePaths, { failFast: cliOptions.failFast });
      await workspaceManager.updateManifest(workspacePaths.manifest, {
        artifactPaths: { ...manifest.artifactPaths, verification: workspacePaths.verification },
      });
      printMirrorReport(report);
      if (!report.passed) {
        await workspaceManager.setError(workspacePaths.manifest, `mirror verification failed: ${report.routesFailed}/${report.routesChecked} routes`);
        logger.error({ cloneId: manifest.cloneId, failed: report.routesFailed }, "Mirror verification failed");
        console.log(`\nmirror failed verification: ${manifest.cloneId} (${report.routesFailed}/${report.routesChecked} routes)`);
        console.log(`inspect: ${path.join(workspacePaths.verification, "contact-sheet.html")}`);
        return { cloneId: manifest.cloneId, ok: false, workspaceRoot: workspacePaths.root };
      }
    }
    await workspaceManager.updateStatus(workspacePaths.manifest, "completed");
    const routesFile = path.join(workspacePaths.snapshot, "routes.json");
    const routes = await fs.readFile(routesFile, "utf-8").then((t) => JSON.parse(t)).catch(() => ({}));
    const count = Object.keys(routes).filter((k) => k !== "*").length;
    logger.info({ cloneId: manifest.cloneId, routes: count, spa: !!routes["*"] }, "Mirror clone completed");
    console.log(`\nmirror ready: ${manifest.cloneId}  (${count} route(s), ${plan.summary})`);
    console.log(`run it:    npx tsx src/cli.ts run ${manifest.cloneId}`);
    if (cliOptions.serve) {
      const port = parseOptionalInt(cliOptions.port, "--port");
      await runServeCommand(manifest.cloneId, port);
    }
    return { cloneId: manifest.cloneId, ok: true, workspaceRoot: workspacePaths.root };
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
      return { cloneId: manifest.cloneId, ok: false, workspaceRoot: workspacePaths.root };
    }
  } else {
    await workspaceManager.updateStatus(workspacePaths.manifest, "completed");
    logger.info("Site cloner completed successfully (test run disabled)");
    printManualCommands(workspacePaths.app);
  }
  return { cloneId: manifest.cloneId, ok: true, workspaceRoot: workspacePaths.root };
}

async function runTestCommand(cloneId: string, options: { port?: number; noInstall?: boolean; noBuild?: boolean; viewport?: string; failFast?: boolean }): Promise<void> {
  const workspaceManager = createWorkspaceManager();
  const workspacePaths = await workspaceManager.resolveWorkspace(cloneId);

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
    const ok = await runVerifyCommand(manifest.cloneId, { viewport: options.viewport, failFast: options.failFast });
    if (!ok) process.exit(1);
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

async function runCrawlPhase(
  config: FullConfig,
  workspacePaths: CloneWorkspacePaths,
  plan?: PagePlan
): Promise<{ siteSpec: SiteSpec; rawPages: PageSpec[] }> {
  logger.info(
    {
      maxPages: plan?.maxPages ?? config.maxPages ?? 50,
      maxDepth: plan?.maxDepth ?? config.maxDepth ?? 3,
      explicitUrls: plan?.explicitUrls?.length,
      includes: plan?.includeRegexes.map((r) => r.source),
    },
    "Starting crawl phase"
  );

  const orchestratorOptions = {
    jobId: config.jobId!,
    seedUrl: config.seedUrl,
    maxPages: plan?.maxPages ?? config.maxPages ?? 50,
    maxDepth: plan?.maxDepth ?? config.maxDepth ?? 3,
    allowedDomains: config.allowedDomains ?? [],
    blockedPaths: config.blockedPaths ?? [],
    blockedPatterns: config.blockedPatterns ?? [],
    authCookies: config.authCookies ?? [],
    config: config.crawler,
    workspacePath: workspacePaths.raw,
    includedPatterns: plan?.includeRegexes.length ? plan.includeRegexes.map((r) => r.source) : config.includedPatterns,
    explicitUrls: plan?.explicitUrls,
    followLinks: plan?.followLinks !== false,
    onProgress: (progress: { jobId: string; pagesDiscovered: number; pagesCrawled: number; pagesFailed: number; queueSize: number; currentUrl?: string; status: "pending" | "running" | "completed" | "failed" | "cancelled"; errors: string[] }) => {
      logger.info(progress, "Crawl progress");
    },
  };

  const orchestrator = await createCrawlOrchestrator(orchestratorOptions);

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

async function resolveOrReport(wm: WorkspaceManager, cloneId: string): Promise<CloneWorkspacePaths | null> {
  const found = await wm.resolveWorkspace(cloneId);
  if (found) return found;
  const matches = await wm.findWorkspaceMatches(cloneId);
  if (matches.length > 1) {
    console.error(`ambiguous clone id "${cloneId}" — matches: ${matches.join(", ")}`);
  } else {
    console.error(`clone workspace not found: ${cloneId}  (try: cloner list)`);
  }
  return null;
}

async function runVerifyCommand(cloneId: string, options: { viewport?: string; failFast?: boolean } = {}): Promise<boolean> {
  const wm = createWorkspaceManager();
  const workspacePaths = await resolveOrReport(wm, cloneId);
  if (!workspacePaths) return false;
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
  return report.passed;
}

async function runServeCommand(cloneId: string, port?: number): Promise<boolean> {
  const wm = createWorkspaceManager();
  const workspacePaths = await resolveOrReport(wm, cloneId);
  if (!workspacePaths) return false;
  const manifest = await wm.readManifest(workspacePaths.manifest).catch(() => null);
  const resolvedId = manifest?.cloneId || cloneId;
  const snapshotDir = path.join(workspacePaths.root, "snapshot");
  const routes = await fs.readFile(path.join(snapshotDir, "routes.json"), "utf-8").then((t) => JSON.parse(t)).catch(() => null);
  if (!routes) {
    console.error(`no mirror snapshot for ${resolvedId}; run a clone with the mirror engine first`);
    return false;
  }
  const handle = await startStaticServer({ rootDir: snapshotDir, port });
  console.log(`serving ${resolvedId} at ${handle.url}`);
  for (const route of Object.keys(routes).filter((r) => r !== "*").sort()) console.log(`  ${handle.url}${route}`);
  if (routes["*"]) console.log(`  catch-all: SPA shell + nearest section fallback`);
  console.log("Ctrl+C to stop");
  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
  return true;
}

async function runOrPickCommand(cloneId: string | undefined, port?: number): Promise<void> {
  if (cloneId) {
    const ok = await runServeCommand(cloneId, port);
    if (!ok) process.exitCode = 1;
    return;
  }
  const wm = createWorkspaceManager();
  const infos = await wm.listWorkspaceInfos();
  const rl = readline.createInterface({ input, output });
  let picked;
  try {
    picked = await pickWorkspace(createLineQueue(rl), infos, "Run a clone (serve locally)", { runnableOnly: true, allowCancel: true });
  } finally {
    rl.close();
  }
  if (!picked) return;
  const ok = await runServeCommand(picked.id, port);
  if (!ok) process.exitCode = 1;
}

async function enforceWorkspaceCap(workspaceManager: WorkspaceManager, cloneId: string, config: FullConfig): Promise<void> {
  const maxMb = config.workspace.maxTotalSizeMb;
  const bytes = await workspaceManager.getWorkspaceSizeBytes(cloneId);
  const mb = bytes / 1024 / 1024;
  if (mb > maxMb) {
    throw new Error(`Workspace ${cloneId} is ${mb.toFixed(1)} MB, exceeds cap ${maxMb} MB (WORKSPACE_MAX_TOTAL_MB)`);
  }
}

async function runListCommand(options: { json?: boolean } = {}): Promise<void> {
  const wm = createWorkspaceManager();
  const infos = await wm.listWorkspaceInfos();
  if (options.json) {
    console.log(JSON.stringify(infos.map(({ manifest: _m, ...rest }) => rest), null, 2));
    return;
  }
  if (infos.length === 0) {
    console.log(`no clones yet  (${wm.baseDir()})`);
    return;
  }
  console.log(`${"#".padStart(2)}  ${"clone id".padEnd(44)} ${"status".padEnd(10)} ${"pages".padStart(5)} ${"size".padStart(9)}  run       created           url`);
  infos.forEach((w, i) => {
    const size = w.sizeBytes >= 1024 * 1024 ? `${(w.sizeBytes / 1024 / 1024).toFixed(1)} MB` : `${(w.sizeBytes / 1024).toFixed(0)} KB`;
    const pages = w.pages !== undefined ? String(w.pages) : "-";
    const run = w.runnable ? "yes" : "no";
    const created = (w.createdAt || "").slice(0, 16).replace("T", " ");
    console.log(
      `${String(i + 1).padStart(2)}  ${w.id.padEnd(44)} ${w.status.padEnd(10)} ${pages.padStart(5)} ${size.padStart(9)}  ${run.padEnd(9)} ${created.padEnd(16)}  ${w.seedUrl}`
    );
  });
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
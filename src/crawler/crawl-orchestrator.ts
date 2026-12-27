import { v4 as uuidv4 } from "uuid";
import PQueue from "p-queue";
import * as fs from "fs/promises";
import * as path from "path";
import pino from "pino";
import { BrowserPool, createBrowserPool, PooledContext } from "./browser-pool.js";
import { UrlNormalizer, createUrlNormalizer, NormalizedUrl } from "./url-normalizer.js";
import { PageHarvester, createPageHarvester, HarvestResult } from "./page-harvester.js";
import { NetworkInterceptor, createNetworkInterceptor } from "./network-interceptor.js";
import { CrawlerConfig } from "../config.js";
import { Viewport, CrawlJob, PageSpec } from "../types/site-spec.js";

const logger = pino({ name: "crawl-orchestrator" });

export interface CrawlOrchestratorOptions {
  jobId: string;
  seedUrl: string;
  maxPages: number;
  maxDepth: number;
  allowedDomains: string[];
  blockedPaths: string[];
  blockedPatterns: string[];
  authCookies: Array<{ name: string; value: string; domain: string; path: string }>;
  config: CrawlerConfig;
  workspacePath: string;
  /** When set, only discovered links matching at least one regex are queued. The seed/explicit URLs always crawl. */
  includedPatterns?: string[];
  /** Explicit URL list to crawl instead of (or in addition to) the seed; when set without the seed, links are only followed if followLinks is true. */
  explicitUrls?: string[];
  /** Follow links discovered on crawled pages. Default true. */
  followLinks?: boolean;
  onProgress?: (progress: CrawlProgress) => void;
}

export interface CrawlProgress {
  jobId: string;
  pagesDiscovered: number;
  pagesCrawled: number;
  pagesFailed: number;
  queueSize: number;
  currentUrl?: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  errors: string[];
}

export interface CrawlResult {
  job: CrawlJob;
  pages: PageSpec[];
  rawArtifactsPath: string;
}

export class CrawlOrchestrator {
  private options: CrawlOrchestratorOptions;
  private browserPool: BrowserPool | null = null;
  private urlNormalizer: UrlNormalizer | null = null;
  private pageHarvester: PageHarvester | null = null;
  private networkInterceptor: NetworkInterceptor | null = null;
  private queue: PQueue;
  private discoveredUrls: Map<string, NormalizedUrl> = new Map();
  private crawledUrls: Set<string> = new Set();
  private failedUrls: Map<string, string> = new Map();
  private job: CrawlJob;
  private cancelled = false;
  private startTime: number = 0;
  private includeRegexes: RegExp[];

  constructor(options: CrawlOrchestratorOptions) {
    this.options = options;
    this.queue = new PQueue({ concurrency: options.config.maxConcurrency });
    this.includeRegexes = (options.includedPatterns || [])
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        try {
          return new RegExp(p, "i");
        } catch {
          return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        }
      });

    this.job = {
      id: options.jobId,
      seedUrl: options.seedUrl,
      config: options.config,
      status: "pending",
      pagesDiscovered: 0,
      pagesCrawled: 0,
      pagesFailed: 0,
      totalAssets: 0,
      totalApiEndpoints: 0,
      errors: [],
      workspacePath: options.workspacePath,
    };
  }

  async initialize(): Promise<void> {
    await fs.mkdir(path.join(this.options.workspacePath, "pages"), { recursive: true });
    await fs.mkdir(path.join(this.options.workspacePath, "screenshots"), { recursive: true });

    this.browserPool = await createBrowserPool({
      maxConcurrency: this.options.config.maxConcurrency,
      defaultViewport: this.options.config.viewport,
      mobileViewport: this.options.config.mobileViewport,
      userAgent: this.options.config.userAgent,
      extraHeaders: this.options.config.extraHeaders,
      blockResources: this.options.config.blockResources,
    });

    this.urlNormalizer = createUrlNormalizer({
      baseUrl: this.options.seedUrl,
      allowedDomains: this.options.allowedDomains,
      blockedPaths: this.options.blockedPaths,
      blockedPatterns: this.options.blockedPatterns,
      respectFragment: false,
      respectQueryParams: [],
      stripTrackingParams: true,
      maxUrlLength: 2048,
    });

    this.pageHarvester = createPageHarvester({
      viewport: this.options.config.viewport,
      scrollPause: this.options.config.scrollPause,
      maxScrollAttempts: this.options.config.maxScrollAttempts,
      waitUntil: this.options.config.waitUntil,
      scrollToBottom: this.options.config.scrollToBottom,
      triggerLazyLoad: this.options.config.triggerLazyLoad,
      clickInteractiveElements: this.options.config.clickInteractiveElements,
      captureScreenshots: this.options.config.captureScreenshots,
      screenshotFullPage: this.options.config.screenshotFullPage,
      screenshotViewports: this.options.config.screenshotViewports,
      blockResources: this.options.config.blockResources,
    });

    this.networkInterceptor = createNetworkInterceptor({
      captureGraphQL: true,
      captureWebSockets: false,
      captureEventSource: false,
      maxBodySize: 1024 * 1024,
      ignoredDomains: ["google-analytics.com", "googletagmanager.com", "facebook.net", "doubleclick.net"],
      ignoredPaths: ["/analytics", "/tracking", "/pixel", "/beacon"],
    });

    const hasExplicit = !!(this.options.explicitUrls && this.options.explicitUrls.length > 0);
    const startUrls = hasExplicit ? this.options.explicitUrls! : [this.options.seedUrl];
    for (const rawUrl of startUrls) {
      if (this.crawledUrls.size + this.queue.size >= this.options.maxPages) break;
      const normalized = this.urlNormalizer.normalize(rawUrl);
      if (!normalized.isValid || normalized.isBlocked) continue;
      // Include filters narrow link discovery and explicit URL lists; the seed itself always crawls.
      if (hasExplicit && this.includeRegexes.length > 0 && !this.includeRegexes.some((re) => re.test(normalized.normalized))) continue;
      if (this.discoveredUrls.has(normalized.hash)) continue;
      this.discoveredUrls.set(normalized.hash, normalized);
      this.job.pagesDiscovered++;
      this.queue.add(() => this.crawlPage(normalized.normalized, 0));
    }

    this.job.status = "running";
    this.startTime = Date.now();
    await this.saveJob();
  }

  async run(): Promise<CrawlResult> {
    try {
      await this.queue.onIdle();
      this.job.status = "completed";
    } catch (error) {
      this.job.status = "failed";
      this.job.errors.push(String(error));
      logger.error({ error: String(error) }, "Crawl failed");
    } finally {
      await this.cleanup();
      await this.saveJob();
    }

    const pages = await this.loadAllPages();

    return {
      job: this.job,
      pages,
      rawArtifactsPath: path.join(this.options.workspacePath, "raw"),
    };
  }

  private async crawlPage(url: string, depth: number): Promise<void> {
    if (this.cancelled) return;
    if (this.crawledUrls.has(url)) return;
    if (depth > this.options.maxDepth) return;
    if (this.crawledUrls.size >= this.options.maxPages) return;

    this.crawledUrls.add(url);
    this.job.pagesCrawled++;
    this.emitProgress({ currentUrl: url });

    logger.info({ url, depth, crawled: this.crawledUrls.size }, "Crawling page");

    let pooled: PooledContext | null = null;

    try {
      pooled = await this.browserPool!.acquire("desktop");

      if (this.options.authCookies.length > 0) {
        await pooled.context.addCookies(this.options.authCookies);
      }

      this.networkInterceptor!.attach(pooled.page, url);

      const harvestResult = await this.pageHarvester!.harvest(pooled.page, url);

      this.networkInterceptor!.detach(pooled.page);

      await this.savePageArtifacts(harvestResult, depth);

      this.job.totalAssets += harvestResult.assets.length;
      const endpoints = this.networkInterceptor!.buildApiEndpoints();
      this.job.totalApiEndpoints = endpoints.length;

      await this.extractAndQueueLinks(harvestResult, depth);

      this.emitProgress();
    } catch (error) {
      const errorMsg = String(error);
      this.failedUrls.set(url, errorMsg);
      this.job.pagesFailed++;
      this.job.errors.push(`Failed to crawl ${url}: ${errorMsg}`);
      logger.error({ url, error: errorMsg }, "Page crawl failed");
      this.emitProgress();
    } finally {
      if (pooled) {
        await this.browserPool!.release(pooled);
      }
    }
  }

  private async extractAndQueueLinks(harvestResult: HarvestResult, depth: number): Promise<void> {
    if (this.options.followLinks === false) return;
    const links = harvestResult.links || [];

    for (const link of links) {
      if (this.crawledUrls.size + this.queue.size >= this.options.maxPages) break;

      const normalized = this.urlNormalizer!.normalize(link, harvestResult.url);

      if (!normalized.isValid) continue;
      if (normalized.isExternal) continue;
      if (normalized.isBlocked) continue;
      if (normalized.pathDepth > this.options.maxDepth) continue;
      if (this.includeRegexes.length > 0 && !this.includeRegexes.some((re) => re.test(normalized.normalized))) continue;
      if (this.discoveredUrls.has(normalized.hash)) continue;
      if (this.crawledUrls.has(normalized.normalized)) continue;

      this.discoveredUrls.set(normalized.hash, normalized);
      this.job.pagesDiscovered++;

      this.queue.add(() => this.crawlPage(normalized.normalized, depth + 1));
    }
  }

  private async savePageArtifacts(harvestResult: HarvestResult, depth: number): Promise<void> {
    const slug = harvestResult.url.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 100);
    const pageDir = path.join(this.options.workspacePath, "pages", slug);
    await fs.mkdir(pageDir, { recursive: true });

    const htmlPath = path.join(pageDir, "page.html");
    await fs.writeFile(htmlPath, harvestResult.html, "utf-8");

    const screenshots = [];
    for (let i = 0; i < harvestResult.screenshots.length; i++) {
      const shot = harvestResult.screenshots[i];
      const screenshotPath = path.join(this.options.workspacePath, "screenshots", `${slug}-${i}.png`);
      await fs.writeFile(screenshotPath, shot.buffer);
      screenshots.push({
        viewport: shot.viewport,
        path: screenshotPath,
        fullPage: shot.fullPage,
        timestamp: shot.timestamp,
        dimensions: shot.dimensions,
        devicePixelRatio: shot.devicePixelRatio,
      });
    }

    const pageSpec: PageSpec = {
      url: harvestResult.url,
      canonicalUrl: harvestResult.url,
      title: harvestResult.title,
      description: harvestResult.description,
      viewport: this.options.config.viewport,
      htmlPath,
      elements: harvestResult.elements,
      screenshots,
      assets: harvestResult.assets.map((a) => ({
        url: a.url,
        type: a.type,
        mimeType: a.mimeType,
        size: a.size,
        width: a.width,
        height: a.height,
        altText: a.altText,
        referrerPages: [harvestResult.url],
        isCritical: a.isCritical,
        isDownloaded: false,
        originalUrl: a.url,
      })),
      apiCalls: [],
      consoleMessages: harvestResult.consoleMessages.filter((m) => m.type === "error").slice(0, 50),
      networkRequests: [],
      networkResponses: harvestResult.networkResponses.slice(0, 100),
      components: [],
      layoutZones: [],
      performanceMetrics: harvestResult.performanceMetrics,
      capturedAt: harvestResult.capturedAt,
      crawlDuration: harvestResult.crawlDuration,
      errors: harvestResult.errors,
      warnings: harvestResult.warnings,
    };

    await fs.writeFile(path.join(pageDir, "page-spec.json"), JSON.stringify(pageSpec, null, 1));
    void depth;
  }

  private async loadAllPages(): Promise<PageSpec[]> {
    const pagesRoot = path.join(this.options.workspacePath, "pages");
    const pages: PageSpec[] = [];

    try {
      const entries = await fs.readdir(pagesRoot, { withFileTypes: true });

      for (const entry of entries) {
        if (entry.isDirectory()) {
          const specPath = path.join(pagesRoot, entry.name, "page-spec.json");
          try {
            const content = await fs.readFile(specPath, "utf-8");
            pages.push(JSON.parse(content));
          } catch {
          }
        }
      }
    } catch {
    }

    return pages;
  }

  private emitProgress(extra: Partial<CrawlProgress> = {}): void {
    if (this.options.onProgress) {
      this.options.onProgress({
        jobId: this.job.id,
        pagesDiscovered: this.job.pagesDiscovered,
        pagesCrawled: this.job.pagesCrawled,
        pagesFailed: this.job.pagesFailed,
        queueSize: this.queue.size,
        status: this.job.status,
        errors: this.job.errors,
        ...extra,
      });
    }
  }

  private async saveJob(): Promise<void> {
    const jobPath = path.join(this.options.workspacePath, "job.json");
    await fs.writeFile(jobPath, JSON.stringify(this.job, null, 2));
  }

  private async cleanup(): Promise<void> {
    if (this.browserPool) {
      await this.browserPool.close();
    }
  }

  cancel(): void {
    this.cancelled = true;
    this.queue.clear();
    this.job.status = "cancelled";
  }

  getJob(): CrawlJob {
    return this.job;
  }

  getStats(): { discovered: number; crawled: number; failed: number; queueSize: number } {
    return {
      discovered: this.discoveredUrls.size,
      crawled: this.crawledUrls.size,
      failed: this.failedUrls.size,
      queueSize: this.queue.size,
    };
  }
}

export async function createCrawlOrchestrator(options: CrawlOrchestratorOptions): Promise<CrawlOrchestrator> {
  const orchestrator = new CrawlOrchestrator(options);
  await orchestrator.initialize();
  return orchestrator;
}
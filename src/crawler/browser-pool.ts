import { Browser, BrowserContext, Page, chromium, devices } from "playwright";
import pino from "pino";
import { Viewport } from "../types/site-spec.js";

const logger = pino({ name: "browser-pool" });

export interface BrowserPoolOptions {
  maxConcurrency: number;
  defaultViewport: Viewport;
  mobileViewport: Viewport;
  userAgent: string;
  extraHeaders?: Record<string, string>;
  blockResources?: string[];
}

export interface PooledContext {
  context: BrowserContext;
  page: Page;
  viewport: Viewport;
  inUse: boolean;
  createdAt: number;
  lastUsedAt: number;
}

export class BrowserPool {
  private browser: Browser | null = null;
  private contexts: PooledContext[] = [];
  private options: BrowserPoolOptions;
  private initialized = false;

  constructor(options: BrowserPoolOptions) {
    this.options = options;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;

    this.browser = await chromium.launch({
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-accelerated-2d-canvas",
        "--disable-gpu",
        "--window-size=1920,1080",
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disable-features=TranslateUI",
        "--disable-ipc-flooding-protection",
        "--metrics-recording-only",
      ],
    });

    this.browser.on("disconnected", () => {
      logger.warn("Browser disconnected");
      this.initialized = false;
      this.browser = null;
      this.contexts = [];
    });

    this.initialized = true;
    logger.info("Browser pool initialized");
  }

  async acquire(viewport: "desktop" | "mobile" = "desktop"): Promise<PooledContext> {
    if (!this.initialized || !this.browser) {
      await this.initialize();
    }

    const targetViewport = viewport === "mobile" ? this.options.mobileViewport : this.options.defaultViewport;

    let pooled = this.contexts.find(
      (c) => !c.inUse && c.viewport.width === targetViewport.width && c.viewport.height === targetViewport.height
    );

    if (pooled) {
      pooled.inUse = true;
      pooled.lastUsedAt = Date.now();
      return pooled;
    }

    if (this.contexts.length >= this.options.maxConcurrency) {
      await this.waitForAvailable();
      return this.acquire(viewport);
    }

    const context = await this.browser!.newContext({
      viewport: { width: targetViewport.width, height: targetViewport.height },
      deviceScaleFactor: targetViewport.deviceScaleFactor,
      isMobile: targetViewport.isMobile,
      hasTouch: targetViewport.hasTouch,
      userAgent: this.options.userAgent,
      extraHTTPHeaders: this.options.extraHeaders,
      locale: "en-US",
      timezoneId: "UTC",
      permissions: [],
      colorScheme: "light",
      reducedMotion: "reduce",
      forcedColors: "none",
    });

    if (this.options.blockResources && this.options.blockResources.length > 0) {
      await context.route("**/*", (route) => {
        const resourceType = route.request().resourceType();
        if (this.options.blockResources!.includes(resourceType)) {
          route.abort("blockedbyclient");
        } else {
          route.continue();
        }
      });
    }

    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        logger.debug({ type: msg.type(), text: msg.text() }, "Console error");
      }
    });

    page.on("pageerror", (error) => {
      logger.debug({ message: error.message }, "Page error");
    });

    pooled = {
      context,
      page,
      viewport: targetViewport,
      inUse: true,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    };

    this.contexts.push(pooled);
    logger.debug({ viewport, totalContexts: this.contexts.length }, "Created new browser context");

    return pooled;
  }

  async release(pooled: PooledContext): Promise<void> {
    pooled.inUse = false;
    pooled.lastUsedAt = Date.now();

    try {
      await pooled.page.goto("about:blank", { waitUntil: "commit", timeout: 5000 });
    } catch {
    }

    this.cleanupIdle();
  }

  private async waitForAvailable(timeout = 30000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const available = this.contexts.some((c) => !c.inUse);
      if (available) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Timeout waiting for available browser context");
  }

  private cleanupIdle(maxIdleMs = 300000): void {
    const now = Date.now();
    this.contexts = this.contexts.filter((c) => {
      if (!c.inUse && now - c.lastUsedAt > maxIdleMs && this.contexts.length > this.options.maxConcurrency / 2) {
        c.context.close().catch(() => {});
        return false;
      }
      return true;
    });
  }

  async close(): Promise<void> {
    for (const pooled of this.contexts) {
      try {
        await pooled.context.close();
      } catch {
      }
    }
    this.contexts = [];

    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
    this.initialized = false;
    logger.info("Browser pool closed");
  }

  getStats(): { total: number; inUse: number; idle: number } {
    return {
      total: this.contexts.length,
      inUse: this.contexts.filter((c) => c.inUse).length,
      idle: this.contexts.filter((c) => !c.inUse).length,
    };
  }
}

export async function createBrowserPool(options: BrowserPoolOptions): Promise<BrowserPool> {
  const pool = new BrowserPool(options);
  await pool.initialize();
  return pool;
}
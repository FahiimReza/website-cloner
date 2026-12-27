import { Page } from "playwright";
import pino from "pino";
import { CapturedElement, Viewport } from "../types/site-spec.js";

const logger = pino({ name: "page-harvester" });

export interface PageHarvesterOptions {
  viewport: Viewport;
  scrollPause: number;
  maxScrollAttempts: number;
  waitUntil: "load" | "domcontentloaded" | "networkidle" | "commit";
  scrollToBottom: boolean;
  triggerLazyLoad: boolean;
  clickInteractiveElements: boolean;
  captureScreenshots: boolean;
  screenshotFullPage: boolean;
  blockResources: string[];
}

export interface HarvestScreenshot {
  viewport: Viewport;
  fullPage: boolean;
  timestamp: string;
  dimensions: { width: number; height: number };
  devicePixelRatio: number;
  buffer: Buffer;
}

export interface HarvestResult {
  url: string;
  title: string;
  description?: string;
  html: string;
  elements: CapturedElement[];
  links: string[];
  screenshots: HarvestScreenshot[];
  assets: AssetInfo[];
  consoleMessages: ConsoleMessage[];
  networkRequests: NetworkRequest[];
  networkResponses: NetworkResponse[];
  performanceMetrics: PerformanceMetrics;
  errors: string[];
  warnings: string[];
  capturedAt: string;
  crawlDuration: number;
}

export interface AssetInfo {
  url: string;
  type: "image" | "font" | "svg" | "css" | "js" | "video" | "audio" | "other";
  mimeType?: string;
  size?: number;
  width?: number;
  height?: number;
  altText?: string;
  isCritical: boolean;
}

export interface ConsoleMessage {
  type: "log" | "debug" | "info" | "warning" | "error" | "trace";
  text: string;
  location?: { url?: string; lineNumber?: number; columnNumber?: number };
  timestamp: string;
}

export interface NetworkRequest {
  url: string;
  method: string;
  resourceType: string;
  requestHeaders?: Record<string, string>;
  postData?: string;
  timestamp: string;
  wallTime: number;
}

export interface NetworkResponse {
  url: string;
  status: number;
  statusText: string;
  headers?: Record<string, string>;
  contentType?: string;
  body?: unknown;
  timing?: { requestStart?: number; responseStart?: number; responseEnd?: number };
  fromCache: boolean;
  timestamp: string;
}

export interface PerformanceMetrics {
  loadTime?: number;
  domContentLoaded?: number;
  firstPaint?: number;
  firstContentfulPaint?: number;
  largestContentfulPaint?: number;
  cumulativeLayoutShift?: number;
  firstInputDelay?: number;
  totalBlockingTime?: number;
}

const KEY_STYLE_PROPS = [
  "display", "position", "color", "backgroundColor", "backgroundImage",
  "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing",
  "marginTop", "marginRight", "marginBottom", "marginLeft",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "gap", "borderRadius", "boxShadow", "borderColor", "borderWidth",
  "flexDirection", "justifyContent", "alignItems", "textAlign",
  "width", "height", "opacity", "zIndex", "transition", "overflow",
];

export class PageHarvester {
  private options: PageHarvesterOptions;
  private consoleMessages: ConsoleMessage[] = [];
  private networkRequests: NetworkRequest[] = [];
  private networkResponses: NetworkResponse[] = [];
  private assetMap: Map<string, AssetInfo> = new Map();

  constructor(options: PageHarvesterOptions) {
    this.options = options;
  }

  async harvest(page: Page, url: string): Promise<HarvestResult> {
    const startTime = Date.now();
    this.resetCollectors();
    this.setupListeners(page);
    // esbuild/tsx keepNames wraps nested functions with __name(); make it a no-op in the page.
    await page.addInitScript("globalThis.__name = globalThis.__name || function (fn) { return fn; };");

    try {
      await page.goto(url, {
        waitUntil: this.options.waitUntil,
        timeout: 60000,
      });
    } catch (error) {
      logger.error({ url, error: String(error) }, "Navigation failed");
      throw error;
    }

    await this.waitForStable(page);

    if (this.options.scrollToBottom) {
      await this.scrollToBottom(page);
    }

    if (this.options.triggerLazyLoad) {
      await this.triggerLazyLoad(page);
    }

    const [html, elements, links, screenshots, performanceMetrics, title, description] = await Promise.all([
      page.content(),
      this.captureElements(page),
      this.captureLinks(page),
      this.captureScreenshots(page),
      this.capturePerformanceMetrics(page),
      page.title(),
      page.locator('meta[name="description"]').first().getAttribute("content").catch(() => null),
    ]);

    return {
      url: page.url() || url,
      title,
      description: description || undefined,
      html,
      elements,
      links,
      screenshots,
      assets: Array.from(this.assetMap.values()),
      consoleMessages: this.consoleMessages,
      networkRequests: this.networkRequests,
      networkResponses: this.networkResponses,
      performanceMetrics,
      errors: [],
      warnings: [],
      capturedAt: new Date().toISOString(),
      crawlDuration: Math.max(1, Date.now() - startTime),
    };
  }

  private resetCollectors(): void {
    this.consoleMessages = [];
    this.networkRequests = [];
    this.networkResponses = [];
    this.assetMap.clear();
  }

  private setupListeners(page: Page): void {
    page.on("console", (msg) => {
      this.consoleMessages.push({
        type: msg.type() as ConsoleMessage["type"],
        text: msg.text().slice(0, 500),
        location: msg.location(),
        timestamp: new Date().toISOString(),
      });
    });

    page.on("request", (request) => {
      this.networkRequests.push({
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
        timestamp: new Date().toISOString(),
        wallTime: Date.now(),
      });
      this.trackAsset(request);
    });

    page.on("response", (response) => {
      const request = response.request();
      const existing = this.assetMap.get(response.url());
      if (existing) {
        const headers = response.headers();
        existing.mimeType = headers["content-type"]?.split(";")[0]?.trim();
        const len = parseInt(headers["content-length"] || "", 10);
        if (!isNaN(len)) existing.size = len;
      }
      if (response.status() >= 400) {
        this.networkResponses.push({
          url: response.url(),
          status: response.status(),
          statusText: response.statusText(),
          contentType: response.headers()["content-type"],
          fromCache: false,
          timestamp: new Date().toISOString(),
        });
      }
      void request;
    });

    page.on("requestfailed", (request) => {
      logger.debug({ url: request.url(), failure: request.failure() }, "Request failed");
    });
  }

  private trackAsset(request: any): void {
    const url: string = request.url();
    if (!/^https?:/i.test(url) || this.assetMap.has(url)) return;

    const resourceType: string = request.resourceType();
    let type: AssetInfo["type"] = "other";
    let isCritical = false;

    switch (resourceType) {
      case "image":
        type = "image";
        isCritical = true;
        break;
      case "font":
        type = "font";
        isCritical = true;
        break;
      case "stylesheet":
        type = "css";
        isCritical = true;
        break;
      case "script":
        type = "js";
        break;
      case "media":
        type = "video";
        break;
      case "document":
        return;
      case "other":
        if (/\.svg(\?|$)/i.test(url)) type = "svg";
        break;
    }

    this.assetMap.set(url, { url, type, isCritical });
  }

  private async waitForStable(page: Page, timeout = 5000): Promise<void> {
    await page.waitForTimeout(Math.min(this.options.scrollPause, 1000));
    await page.waitForLoadState("networkidle", { timeout }).catch(() => {});
  }

  private async scrollToBottom(page: Page): Promise<void> {
    let previousHeight = 0;
    let attempts = 0;

    while (attempts < this.options.maxScrollAttempts) {
      const currentHeight = (await page.evaluate("document.body.scrollHeight")) as number;
      if (currentHeight === previousHeight) break;
      previousHeight = currentHeight;
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(Math.min(this.options.scrollPause, 750));
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
      attempts++;
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(300);
  }

  private async triggerLazyLoad(page: Page): Promise<void> {
    await page.evaluate(() => {
      document.querySelectorAll("[data-src], [data-srcset], img[loading=lazy]").forEach((el) => {
        const img = el as HTMLImageElement;
        if (img.dataset?.src) img.setAttribute("src", img.dataset.src);
        if (img.dataset?.srcset) img.setAttribute("srcset", img.dataset.srcset);
        img.loading = "eager";
      });
    });
    await page.waitForTimeout(300);
  }

  private async captureLinks(page: Page): Promise<string[]> {
    return page.evaluate(() => {
      const out: string[] = [];
      document.querySelectorAll("a[href]").forEach((a) => {
        const href = (a as HTMLAnchorElement).href;
        if (href && /^https?:/i.test(href)) out.push(href);
      });
      return Array.from(new Set(out)).slice(0, 500);
    });
  }

  private async captureElements(page: Page): Promise<CapturedElement[]> {
    const props = KEY_STYLE_PROPS;
    const raw = await page.evaluate((styleProps: string[]) => {
      const textTags = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "a", "button", "li", "label", "span", "blockquote", "figcaption", "td", "th"]);
      const skipTags = new Set(["script", "style", "noscript", "link", "meta", "head", "template", "svg", "path", "defs", "symbol"]);
      const out: any[] = [];
      const MAX_ELEMENTS = 450;
      const MAX_DEPTH = 14;

      function walk(el: Element, depth: number) {
        if (out.length >= MAX_ELEMENTS || depth > MAX_DEPTH) return;
        const tag = el.tagName.toLowerCase();
        if (skipTags.has(tag)) return;

        const cs = window.getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return;

        const rect = el.getBoundingClientRect();
        const visible = rect.width > 0 && rect.height > 0;
        if (visible) {
          const styles: Record<string, string> = {};
          for (const p of styleProps) {
            const v = (cs as any)[p];
            if (typeof v === "string" && v && v !== "none" && v !== "normal" && v !== "auto" && v !== "0px") {
              styles[p] = v.length > 140 ? v.slice(0, 140) : v;
            }
          }
          const item: any = {
            tag,
            id: el.id || undefined,
            className: typeof el.className === "string" && el.className ? el.className.slice(0, 200) : undefined,
            role: el.getAttribute("role") || undefined,
            rect: {
              x: Math.round(rect.x),
              y: Math.round(rect.y + window.scrollY),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            styles,
          };
          if (textTags.has(tag)) {
            const text = ((el as HTMLElement).innerText || el.textContent || "").replace(/\s+/g, " ").trim();
            if (text) item.text = text.slice(0, 180);
          }
          if (tag === "a") item.href = (el as HTMLAnchorElement).href;
          if (tag === "img") {
            item.src = (el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src;
            item.alt = el.getAttribute("alt") || undefined;
          }
          if (tag === "input" || tag === "button") item.text = (el.getAttribute("placeholder") || el.getAttribute("aria-label") || (el as HTMLElement).innerText || "").trim().slice(0, 120) || undefined;
          out.push(item);
        }

        for (const child of Array.from(el.children)) walk(child, depth + 1);
      }

      if (document.body) walk(document.body, 0);
      return out;
    }, props);

    return raw as CapturedElement[];
  }

  private async captureScreenshots(page: Page): Promise<HarvestScreenshot[]> {
    if (!this.options.captureScreenshots) return [];
    try {
      const buffer = await page.screenshot({
        fullPage: this.options.screenshotFullPage,
        type: "png",
      });
      const png = await import("pngjs");
      const image = png.PNG.sync.read(buffer);
      return [
        {
          viewport: this.options.viewport,
          fullPage: this.options.screenshotFullPage,
          timestamp: new Date().toISOString(),
          dimensions: { width: image.width, height: image.height },
          devicePixelRatio: this.options.viewport.deviceScaleFactor,
          buffer,
        },
      ];
    } catch (error) {
      logger.warn({ error: String(error) }, "Screenshot capture failed");
      return [];
    }
  }

  private async capturePerformanceMetrics(page: Page): Promise<PerformanceMetrics> {
    return page.evaluate(() => {
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
      const metrics: PerformanceMetrics = {};
      if (navigation) {
        metrics.loadTime = navigation.loadEventEnd - navigation.startTime;
        metrics.domContentLoaded = navigation.domContentLoadedEventEnd - navigation.startTime;
      }
      for (const entry of performance.getEntriesByType("paint")) {
        if (entry.name === "first-paint") metrics.firstPaint = entry.startTime;
        if (entry.name === "first-contentful-paint") metrics.firstContentfulPaint = entry.startTime;
      }
      return metrics;
    });
  }
}

export function createPageHarvester(options: PageHarvesterOptions): PageHarvester {
  return new PageHarvester(options);
}

import * as fs from "fs/promises";
import * as path from "path";
import * as crypto from "crypto";
import * as cheerio from "cheerio";
import pino from "pino";
import { PageSpec } from "../types/site-spec.js";

const logger = pino({ name: "mirror-builder" });

export interface MirrorBuilderOptions {
  snapshotDir: string;
  seedUrl: string;
  userAgent: string;
  timeoutMs?: number;
  maxAssetBytes?: number;
  maxAssets?: number;
  concurrency?: number;
}

export interface MirrorRoute {
  url: string;
  path: string;
  file: string;
  title?: string;
  screenshot?: string;
  screenshots?: string[];
}

export interface MirrorResult {
  pagesMirrored: number;
  assetsDownloaded: number;
  assetsFailed: number;
  assetsBytes: number;
  routes: MirrorRoute[];
}

const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "font/woff": ".woff",
  "font/woff2": ".woff2",
  "font/ttf": ".ttf",
  "font/otf": ".otf",
  "application/font-woff": ".woff",
  "application/font-woff2": ".woff2",
  "text/css": ".css",
  "application/javascript": ".js",
  "text/javascript": ".js",
  "application/json": ".json",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
};

function sanitizeSegment(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // keep raw
  }
  const clean = decoded.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+$/, "_");
  return clean.slice(0, 120) || "_";
}

function hashShort(input: string, len = 8): string {
  return crypto.createHash("sha1").update(input).digest("hex").slice(0, len);
}

class AssetStore {
  private map = new Map<string, string>();
  private failed = new Map<string, string>();
  private inflight = new Map<string, Promise<string | null>>();
  private usedPaths = new Map<string, string>();
  private cssFiles = new Map<string, string>(); // local fs path -> original url
  private options: MirrorBuilderOptions;
  private assetsDir: string;
  assetsDownloaded = 0;
  assetsFailed = 0;
  assetsBytes = 0;
  downloadedUrls: string[] = [];

  constructor(options: MirrorBuilderOptions) {
    this.options = options;
    this.assetsDir = path.join(options.snapshotDir, "_assets");
  }

  resolve(url: string, base: string): string | null {
    try {
      const u = new URL(url, base);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      u.hash = "";
      return u.href;
    } catch {
      return null;
    }
  }

  localUrlFor(absUrl: string): string {
    const u = new URL(absUrl);
    const host = u.host.replace(/[^a-zA-Z0-9.-]/g, "_");
    let pathname = u.pathname;
    if (!pathname || pathname.endsWith("/")) pathname += "index.html";
    const segments = pathname.split("/").filter(Boolean).map(sanitizeSegment);
    let file = "_assets/" + host + "/" + segments.join("/");
    if (u.search) {
      const extIdx = file.lastIndexOf(".");
      const q = "__q" + hashShort(u.search, 6);
      file = extIdx > file.lastIndexOf("/") ? file.slice(0, extIdx) + q + file.slice(extIdx) : file + q;
    }
    const mapped = this.usedPaths.get(file);
    if (mapped && mapped !== absUrl) {
      const extIdx = file.lastIndexOf(".");
      const h = "__" + hashShort(absUrl, 6);
      file = extIdx > file.lastIndexOf("/") ? file.slice(0, extIdx) + h + file.slice(extIdx) : file + h;
    }
    this.usedPaths.set(file, absUrl);
    return "/" + file;
  }

  async ensure(rawUrl: string, base: string): Promise<string | null> {
    if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:") || rawUrl.startsWith("#")) return null;
    const abs = this.resolve(rawUrl, base);
    if (!abs) return null;
    const existing = this.map.get(abs);
    if (existing) return existing;
    const failed = this.failed.get(abs);
    if (failed) return null;
    const pending = this.inflight.get(abs);
    if (pending) return pending;

    const promise = this.download(abs).finally(() => this.inflight.delete(abs));
    this.inflight.set(abs, promise);
    return promise;
  }

  private async download(absUrl: string): Promise<string | null> {
    const maxAssets = this.options.maxAssets ?? 1500;
    if (this.assetsDownloaded + this.assetsFailed >= maxAssets) {
      this.failed.set(absUrl, "asset cap reached");
      return null;
    }
    if (this.map.size >= maxAssets) {
      this.failed.set(absUrl, "asset cap reached");
      return null;
    }

    const maxBytes = this.options.maxAssetBytes ?? 10 * 1024 * 1024;
    const timeoutMs = this.options.timeoutMs ?? 15000;

    try {
      const response = await fetch(absUrl, {
        headers: { "User-Agent": this.options.userAgent, Accept: "*/*" },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "follow",
      });
      if (!response.ok) {
        this.failed.set(absUrl, `HTTP ${response.status}`);
        this.assetsFailed++;
        return null;
      }
      const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (contentType === "text/html" || contentType === "application/xhtml+xml") {
        this.failed.set(absUrl, "html skipped");
        return null;
      }
      const lenHeader = parseInt(response.headers.get("content-length") || "", 10);
      if (!isNaN(lenHeader) && lenHeader > maxBytes) {
        this.failed.set(absUrl, "too large");
        this.assetsFailed++;
        return null;
      }
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        this.failed.set(absUrl, "too large");
        this.assetsFailed++;
        return null;
      }

      let localUrl = this.localUrlFor(absUrl);
      const localFsPath = path.join(this.options.snapshotDir, localUrl.replace(/^\//, ""));
      if (!path.extname(localFsPath)) {
        const ext = MIME_EXT[contentType] || ".bin";
        localUrl += ext;
      }
      const finalFsPath = path.join(this.options.snapshotDir, localUrl.replace(/^\//, ""));
      await fs.mkdir(path.dirname(finalFsPath), { recursive: true });
      await fs.writeFile(finalFsPath, buf);

      this.map.set(absUrl, localUrl);
      this.downloadedUrls.push(absUrl);
      this.assetsDownloaded++;
      this.assetsBytes += buf.byteLength;
      if (contentType.includes("css") || localUrl.endsWith(".css")) {
        this.cssFiles.set(finalFsPath, absUrl);
      }
      return localUrl;
    } catch (error) {
      this.failed.set(absUrl, String(error));
      this.assetsFailed++;
      logger.debug({ url: absUrl, error: String(error) }, "asset download failed");
      return null;
    }
  }

  getMapping(): Record<string, string> {
    return Object.fromEntries(this.map);
  }

  getFailures(): Record<string, string> {
    return Object.fromEntries(this.failed);
  }

  async rewriteCssUrls(): Promise<void> {
    const processed = new Set<string>();
    const queue = Array.from(this.cssFiles.entries());
    while (queue.length > 0) {
      const [fsPath, originalUrl] = queue.shift()!;
      if (processed.has(fsPath)) continue;
      processed.add(fsPath);
      let css: string;
      try {
        css = await fs.readFile(fsPath, "utf-8");
      } catch {
        continue;
      }
      let changed = false;
      const urls = extractCssUrls(css);
      let m: RegExpExecArray | null;
      const importRegex = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?/g;
      const imports: Array<{ full: string; target: string }> = [];
      while ((m = importRegex.exec(css)) !== null) {
        imports.push({ full: m[0], target: m[2].trim() });
      }
      for (const item of urls) {
        if (item.target.startsWith("data:") || item.target.startsWith("#")) continue;
        const abs = this.resolve(item.target, originalUrl);
        if (!abs) continue;
        const local = await this.ensure(item.target, originalUrl);
        if (!local) continue;
        // Relative url() references already resolve correctly because the path tree is preserved.
        const isAbsoluteOrRoot = /^(https?:)?\/\//i.test(item.target) || item.target.startsWith("/");
        if (isAbsoluteOrRoot) {
          css = css.split(item.full).join(`url(${item.quote}${local}${item.quote})`);
          changed = true;
        }
        const newCssFs = path.join(this.options.snapshotDir, local.replace(/^\//, ""));
        if (newCssFs.toLowerCase().endsWith(".css") && !this.cssFiles.has(newCssFs)) {
          // imported / referenced css discovered via url() is rare; only map by local served path
          const served = "/" + path.relative(this.options.snapshotDir, newCssFs).split(path.sep).join("/");
          this.cssFiles.set(newCssFs, abs);
          queue.push([newCssFs, abs]);
          void served;
        }
      }
      for (const imp of imports) {
        if (imp.target.startsWith("data:")) continue;
        const local = await this.ensure(imp.target, originalUrl);
        if (local) {
          const abs = this.resolve(imp.target, originalUrl);
          const isAbsoluteOrRoot = /^(https?:)?\/\//i.test(imp.target) || imp.target.startsWith("/");
          if (isAbsoluteOrRoot) {
            css = css.split(imp.target).join(local);
            changed = true;
          }
          const newCssFs = path.join(this.options.snapshotDir, local.replace(/^\//, ""));
          if (newCssFs.toLowerCase().endsWith(".css") && !this.cssFiles.has(newCssFs) && abs) {
            this.cssFiles.set(newCssFs, abs);
            queue.push([newCssFs, abs]);
          }
        }
      }
      if (changed) await fs.writeFile(fsPath, css, "utf-8");
    }
  }
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Quoted url() may legally contain parentheses, e.g. `photo(1).jpg`. */
function extractCssUrls(css: string): Array<{ full: string; target: string; quote: string }> {
  const out: Array<{ full: string; target: string; quote: string }> = [];
  const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const target = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!target) continue;
    const quote = m[1] !== undefined ? '"' : m[2] !== undefined ? "'" : "";
    out.push({ full: m[0], target, quote });
  }
  return out;
}

const SRCSET_SPLIT = /\s*,\s*(?=(?:https?:|\/|\.|data:))/;

function parseSrcset(value: string): string[] {
  return value
    .split(SRCSET_SPLIT)
    .map((part) => part.trim().split(/\s+/)[0])
    .filter((u) => u && !u.startsWith("data:"));
}

function slugForPage(url: string): string {
  const u = new URL(url);
  const p = u.pathname;
  if (p === "/" || p === "") return "root";
  return p.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120) || "root";
}

export class MirrorBuilder {
  private options: MirrorBuilderOptions;

  constructor(options: MirrorBuilderOptions) {
    this.options = options;
  }

  async build(pages: PageSpec[]): Promise<MirrorResult> {
    const snapshotDir = this.options.snapshotDir;
    await fs.rm(snapshotDir, { recursive: true, force: true });
    await fs.mkdir(path.join(snapshotDir, "pages"), { recursive: true });
    await fs.mkdir(path.join(snapshotDir, "_assets"), { recursive: true });
    await fs.mkdir(path.join(snapshotDir, "screenshots"), { recursive: true });

    const store = new AssetStore(this.options);
    const seedOrigin = new URL(this.options.seedUrl).origin;
    const routes: MirrorRoute[] = [];
    const pageList = pages.filter((p) => p.htmlPath);

    // Download network-captured assets first so the original directory tree is complete.
    const trackedUrls = new Set<string>();
    for (const p of pageList) for (const a of p.assets) if (a.url) trackedUrls.add(a.url);
    await mapPool(Array.from(trackedUrls), this.options.concurrency ?? 6, async (url) => {
      await store.ensure(url, url);
    });

    let pagesMirrored = 0;
    for (const page of pageList) {
      try {
        let html: string;
        try {
          html = await fs.readFile(page.htmlPath!, "utf-8");
        } catch {
          logger.warn({ url: page.url }, "page html missing");
          continue;
        }
        const $ = cheerio.load(html);
        const pageUrl = page.url;
        const slug = slugForPage(pageUrl);
        const pageFileRel = `pages/${slug}/index.html`;
        const pageFile = path.join(snapshotDir, pageFileRel);

        const ensureAttr = async (el: cheerio.Cheerio<any>, attr: string) => {
          const raw = el.attr(attr);
          if (!raw) return;
          const local = await store.ensure(raw, pageUrl);
          if (local) el.attr(attr, local);
        };

        const linkEls = $("link[href]").toArray();
        await mapPool(linkEls, 6, async (node) => {
          const el = $(node);
          const rel = (el.attr("rel") || "").toLowerCase();
          el.removeAttr("integrity");
          el.removeAttr("crossorigin");
          if (rel.includes("preconnect") || rel.includes("dns-prefetch") || rel.includes("canonical") || rel.includes("alternate") || rel.includes("manifest")) {
            if (rel.includes("canonical")) el.attr("href", new URL(pageUrl).pathname);
            return;
          }
          await ensureAttr(el, "href");
        });

        await mapPool($("script[src]").toArray(), 6, async (node) => {
          const el = $(node);
          el.removeAttr("integrity");
          el.removeAttr("crossorigin");
          await ensureAttr(el, "src");
        });

        await mapPool($("img[src]").toArray(), 6, async (node) => {
          await ensureAttr($(node), "src");
        });
        await mapPool($("img[srcset], source[srcset]").toArray(), 6, async (node) => {
          const el = $(node);
          const raw = el.attr("srcset");
          if (!raw) return;
          const parts = raw.split(SRCSET_SPLIT).map((p) => p.trim());
          const out: string[] = [];
          for (const part of parts) {
            const [u, ...desc] = part.split(/\s+/);
            if (!u) continue;
            const local = await store.ensure(u, pageUrl);
            out.push([local || u, ...desc].join(" "));
          }
          el.attr("srcset", out.join(", "));
        });
        for (const selector of ["source[src]", "video[src]", "video[poster]", "audio[src]", "embed[src]", "object[data]", "input[type=image][src]", "track[src]"]) {
          const attr = selector.includes("poster") ? "poster" : selector.includes("data]") ? "data" : "src";
          await mapPool($(selector).toArray(), 6, async (node) => {
            await ensureAttr($(node), attr);
          });
        }

        // Inline style attributes and <style> blocks: rewrite absolute/root url() to local.
        const rewriteCssText = async (css: string, base: string): Promise<string> => {
          const urls = extractCssUrls(css);
          for (const item of urls) {
            if (item.target.startsWith("data:") || item.target.startsWith("#")) continue;
            const local = await store.ensure(item.target, base);
            if (local && (/^(https?:)?\/\//i.test(item.target) || item.target.startsWith("/"))) {
              css = css.split(item.full).join(`url("${local}")`);
            }
          }
          return css;
        };

        await mapPool($("[style]").toArray(), 6, async (node) => {
          const el = $(node);
          const style = el.attr("style");
          if (style) el.attr("style", await rewriteCssText(style, pageUrl));
        });
        await mapPool($("style").toArray(), 4, async (node) => {
          const el = $(node);
          const text = el.html();
          if (text) el.html(await rewriteCssText(text, pageUrl));
        });

        // Internal links become local paths so the mirror navigates offline.
        $("a[href]").each((_, node) => {
          const el = $(node);
          const href = el.attr("href") || "";
          if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) return;
          try {
            const resolved = new URL(href, pageUrl);
            if (resolved.origin === seedOrigin) {
              el.attr("href", resolved.pathname + resolved.search + resolved.hash);
            }
          } catch {
            // leave as-is
          }
        });
        $("base").remove();

        // Inline JSON state and script-built URLs can reference assets by root-relative path.
        // Replace known original paths outside existing /_assets/ URLs with their local copies.
        let outputHtml = $.html();
        const mapping = store.getMapping();
        const originPaths = new Map<string, string>();
        for (const [originalAbs, local] of Object.entries(mapping)) {
          try {
            const u = new URL(originalAbs);
            if (u.pathname.length < 6) continue;
            originPaths.set(u.pathname + u.search, local);
            originPaths.set(u.pathname, local);
          } catch {
            // ignore malformed
          }
        }
        if (originPaths.size > 0) {
          const parts = outputHtml.split(/(\/_assets\/[^\s"'`)<>\\]+)/);
          const sortedPaths = Array.from(originPaths.entries()).sort((a, b) => b[0].length - a[0].length);
          for (let pi = 0; pi < parts.length; pi += 2) {
            let segment = parts[pi];
            const inserted: string[] = [];
            // Longest keys first so query variants win over bare paths.
            for (const [pathKey, local] of sortedPaths) {
              if (pathKey === "/") continue;
              // Placeholders stop one rewrite from being re-matched by a shorter path key.
              for (const variant of [pathKey, pathKey.replace(/\//g, "\\/")]) {
                if (!segment.includes(variant)) continue;
                const token = `\u0000MIRROR${inserted.length}\u0000`;
                inserted.push(variant === pathKey ? local : local.replace(/\//g, "\\/"));
                segment = segment.split(variant).join(token);
              }
            }
            for (let i = 0; i < inserted.length; i++) {
              segment = segment.split(`\u0000MIRROR${i}\u0000`).join(inserted[i]);
            }
            parts[pi] = segment;
          }
          outputHtml = parts.join("");
        }

        await fs.mkdir(path.dirname(pageFile), { recursive: true });
        await fs.writeFile(pageFile, outputHtml, "utf-8");

        let screenshotRel: string | undefined;
        const screenshotRels: string[] = [];
        for (let si = 0; si < (page.screenshots?.length || 0); si++) {
          const shot = page.screenshots![si];
          if (!shot?.path) continue;
          try {
            const vp = shot.viewport;
            const suffix = vp ? `-${vp.width}x${vp.height}` : "";
            const shotName = `${slug}${suffix}.png`;
            await fs.copyFile(shot.path, path.join(snapshotDir, "screenshots", shotName));
            const rel = `screenshots/${shotName}`;
            screenshotRels.push(rel);
            if (!screenshotRel) screenshotRel = rel;
          } catch {
            // screenshot optional
          }
        }

        const urlObj = new URL(pageUrl);
        routes.push({
          url: pageUrl,
          path: urlObj.pathname + urlObj.search,
          file: pageFileRel,
          title: page.title,
          screenshot: screenshotRel,
          screenshots: screenshotRels,
        });
        pagesMirrored++;
      } catch (error) {
        logger.warn({ url: page.url, error: String(error) }, "page mirror failed");
      }
    }

    await store.rewriteCssUrls();

    // Persist captured same-origin XHR/fetch responses (any verb) so dynamic pages
    // keep booting and form posts get a real reply without a backend.
    // Keys are `<METHOD> <pathname><search>` plus a bare-path fallback per method.
    const apiRoutes: Record<string, string> = {};
    const apiSeen = new Set<string>();
    await fs.mkdir(path.join(snapshotDir, "api"), { recursive: true });
    for (const page of pageList) {
      for (const resp of page.networkResponses || []) {
        if (resp.resourceType && resp.resourceType !== "xhr" && resp.resourceType !== "fetch") continue;
        if (resp.status < 200 || resp.status >= 300) continue;
        if (typeof resp.body !== "string" || resp.body.length === 0) continue;
        let u: URL;
        try {
          u = new URL(resp.url);
        } catch {
          continue;
        }
        if (u.origin !== seedOrigin) continue;
        const method = (resp.method || "GET").toUpperCase();
        const exactKey = `${method} ${u.pathname}${u.search}`;
        const bodyHash = resp.requestBodyHash || "";
        // Same verb + URL can return different payloads per request body; hash-keyed
        // entries are exact, the plain key stays as the first-seen fallback.
        const hashKey = bodyHash ? `${exactKey}#${bodyHash}` : "";
        const seenKey = hashKey || exactKey;
        if (apiSeen.has(seenKey)) continue;
        apiSeen.add(seenKey);
        const apiFile = `api/${hashShort(`${seenKey}`, 16)}.json`;
        await fs.writeFile(path.join(snapshotDir, apiFile), resp.body, "utf-8");
        if (hashKey) apiRoutes[hashKey] = apiFile;
        if (!(exactKey in apiRoutes)) apiRoutes[exactKey] = apiFile;
        const bareKey = `${method} ${u.pathname}`;
        if (!(bareKey in apiRoutes)) apiRoutes[bareKey] = apiFile;
      }
    }
    if (Object.keys(apiRoutes).length > 0) {
      await fs.writeFile(path.join(snapshotDir, "api-routes.json"), JSON.stringify(apiRoutes, null, 2), "utf-8");
      logger.info({ apiRoutes: Object.keys(apiRoutes).length }, "Static API responses captured");
    }

    const routesByPath: Record<string, MirrorRoute & { kind?: string }> = {};
    for (const r of routes) routesByPath[r.path] = r;

    // Detect client-rendered shells (Next/Vite/CRA/Nuxt/SvelteKit) so the server can
    // serve the shell for dynamic routes that were never crawled.
    const rootRoute = routes.find((r) => r.path === "/") ?? routes[0];
    if (rootRoute) {
      const rootHtml = await fs.readFile(path.join(snapshotDir, rootRoute.file), "utf-8").catch(() => "");
      const hasShellRoot = /id=["'](__next|root|app|__nuxt|svelte|___gatsby)["']|data-reactroot|ng-version=/i.test(rootHtml);
      const hasScript = /<script\b/i.test(rootHtml);
      const anchorCount = (rootHtml.match(/<a\b/gi) || []).length;
      if (hasShellRoot && hasScript && anchorCount <= 8) {
        routesByPath["*"] = { ...rootRoute, path: "*", kind: "spa-shell" };
        logger.info({ route: rootRoute.path }, "SPA shell detected, catch-all registered");
      }
    }

    await fs.writeFile(path.join(snapshotDir, "routes.json"), JSON.stringify(routesByPath, null, 2), "utf-8");
    await fs.writeFile(path.join(snapshotDir, "assets.json"), JSON.stringify(store.getMapping(), null, 2), "utf-8");
    await fs.writeFile(path.join(snapshotDir, "assets-failed.json"), JSON.stringify(store.getFailures(), null, 2), "utf-8");

    logger.info(
      { pages: pagesMirrored, assets: store.assetsDownloaded, failed: store.assetsFailed, mb: (store.assetsBytes / 1024 / 1024).toFixed(1) },
      "Mirror snapshot built"
    );

    return {
      pagesMirrored,
      assetsDownloaded: store.assetsDownloaded,
      assetsFailed: store.assetsFailed,
      assetsBytes: store.assetsBytes,
      routes,
    };
  }
}

export function createMirrorBuilder(options: MirrorBuilderOptions): MirrorBuilder {
  return new MirrorBuilder(options);
}

import * as zlib from "zlib";

export interface SiteEstimateOptions {
  userAgent?: string;
  timeoutMs?: number;
  /** Extra hosts treated as same-site when collecting sitemap/link URLs. */
  allowedDomains?: string[];
  maxSitemapFiles?: number;
  maxUrls?: number;
}

export interface SiteEstimate {
  seedUrl: string;
  origin: string;
  /** Ordered candidate page URLs: seed, homepage links, then sitemap entries. */
  candidates: string[];
  homepageLinks: string[];
  sitemapUrls: string[];
  sitemapFiles: string[];
  estimatedPages: number;
  notes: string[];
}

const DEFAULT_USER_AGENT = "Mozilla/5.0 (compatible; SiteCloner/1.0; +https://github.com/site-cloner)";

const SKIP_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif", "svg", "ico", "bmp", "tiff",
  "css", "js", "mjs", "cjs", "json", "xml", "rss", "atom",
  "pdf", "zip", "rar", "7z", "gz", "tar", "tgz", "bz2",
  "mp3", "mp4", "m4a", "wav", "ogg", "webm", "mov", "avi", "mkv",
  "woff", "woff2", "ttf", "otf", "eot",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "txt",
  "apk", "exe", "dmg", "iso", "map",
]);

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(parseInt(n, 10)));
}

function isPageLikeUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const last = u.pathname.split("/").pop() || "";
    const dot = last.lastIndexOf(".");
    if (dot > 0) {
      const ext = last.slice(dot + 1).toLowerCase();
      if (SKIP_EXTENSIONS.has(ext)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchBuffer(url: string, timeoutMs: number, userAgent: string, maxBytes = 5 * 1024 * 1024): Promise<Buffer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": userAgent, accept: "*/*" },
    });
    if (!res.ok) return null;
    const len = parseInt(res.headers.get("content-length") || "0", 10);
    if (len > maxBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) return null;
    return buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function maybeGunzip(buf: Buffer): string {
  let data = buf;
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      data = zlib.gunzipSync(buf);
    } catch {
      data = buf;
    }
  }
  return data.toString("utf-8");
}

function extractLocs(xml: string): string[] {
  const out: string[] = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const value = decodeEntities(m[1].trim());
    if (value) out.push(value);
  }
  return out;
}

function extractAnchors(html: string): string[] {
  const out: string[] = [];
  const re = /<a\s+(?:[^>]*?\s)?href\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = decodeEntities(m[1].trim());
    if (!href || /^(javascript:|mailto:|tel:|data:|#)/i.test(href)) continue;
    out.push(href);
  }
  return out;
}

function sameSite(u: URL, seed: URL, allowed: string[]): boolean {
  const host = u.hostname.toLowerCase();
  if (host === seed.hostname.toLowerCase()) return true;
  return allowed.some((d) => {
    const clean = d.toLowerCase().replace(/^\.+/, "");
    return host === clean || host.endsWith(`.${clean}`);
  });
}

function normalizeForIndex(raw: string, base: string, seed: URL, allowed: string[]): string | null {
  try {
    const u = new URL(raw, base);
    if (u.origin === "null") return null;
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!sameSite(u, seed, allowed)) return null;
    u.hash = "";
    const href = u.href;
    if (href.length > 2048) return null;
    return isPageLikeUrl(href) ? href : null;
  } catch {
    return null;
  }
}

function robotsSitemaps(robotsTxt: string, origin: string): string[] {
  const out: string[] = [];
  for (const line of robotsTxt.split(/\r?\n/)) {
    const m = /^\s*sitemap\s*:\s*(\S+)\s*$/i.exec(line);
    if (m) {
      try {
        out.push(new URL(m[1], origin).href);
      } catch {
        // malformed sitemap line
      }
    }
  }
  return out;
}

/**
 * Lightweight pre-crawl probe: reads robots.txt + sitemap(s) and the seed HTML,
 * returning an ordered, deduped candidate URL list and a page-count estimate.
 * Never throws on network failure; every miss is recorded in `notes`.
 */
export async function estimateSiteSize(seedUrl: string, options: SiteEstimateOptions = {}): Promise<SiteEstimate> {
  const userAgent = options.userAgent || DEFAULT_USER_AGENT;
  const timeoutMs = options.timeoutMs ?? 10000;
  const allowed = options.allowedDomains || [];
  const maxSitemapFiles = options.maxSitemapFiles ?? 25;
  const maxUrls = options.maxUrls ?? 50000;
  const notes: string[] = [];

  let seed: URL;
  try {
    seed = new URL(seedUrl);
    seed.hash = "";
  } catch {
    throw new Error(`Invalid URL: ${seedUrl}`);
  }
  const origin = seed.origin;

  const homepageLinks: string[] = [];
  const sitemapUrls: string[] = [];
  const sitemapFiles: string[] = [];
  const seenSitemap = new Set<string>();

  // 1. Homepage anchors (in document order).
  const homeBuf = await fetchBuffer(seed.href, timeoutMs, userAgent, 3 * 1024 * 1024);
  if (homeBuf) {
    const html = homeBuf.toString("utf-8");
    for (const href of extractAnchors(html)) {
      const url = normalizeForIndex(href, seed.href, seed, allowed);
      if (url && !homepageLinks.includes(url)) homepageLinks.push(url);
    }
  } else {
    notes.push("homepage fetch failed");
  }

  // 2. robots.txt -> sitemap list, fallback to /sitemap.xml.
  const roots: string[] = [];
  const robotsBuf = await fetchBuffer(`${origin}/robots.txt`, timeoutMs, userAgent, 512 * 1024);
  if (robotsBuf) {
    for (const s of robotsSitemaps(robotsBuf.toString("utf-8"), origin)) {
      if (!roots.includes(s)) roots.push(s);
    }
  }
  if (roots.length === 0) roots.push(`${origin}/sitemap.xml`);

  // 3. Walk sitemap indexes up to the file cap.
  const queue: Array<{ url: string; depth: number }> = roots.map((url) => ({ url, depth: 0 }));
  while (queue.length > 0 && sitemapFiles.length < maxSitemapFiles) {
    const { url, depth } = queue.shift()!;
    if (seenSitemap.has(url)) continue;
    seenSitemap.add(url);
    const buf = await fetchBuffer(url, timeoutMs, userAgent, 5 * 1024 * 1024);
    if (!buf) continue;
    sitemapFiles.push(url);
    const text = maybeGunzip(buf);
    if (!/<(urlset|sitemapindex)\b/i.test(text)) continue;
    const locs = extractLocs(text);
    if (/<sitemapindex\b/i.test(text)) {
      if (depth < 2) {
        for (const loc of locs) {
          if (!seenSitemap.has(loc)) queue.push({ url: loc, depth: depth + 1 });
        }
      } else {
        notes.push("sitemap index nesting deeper than 2 skipped");
      }
      continue;
    }
    for (const loc of locs) {
      const url2 = normalizeForIndex(loc, url, seed, allowed);
      if (url2 && !sitemapUrls.includes(url2)) sitemapUrls.push(url2);
      if (sitemapUrls.length >= maxUrls) break;
    }
  }
  if (sitemapFiles.length === 0) notes.push("no sitemap found");

  // 4. Ordered candidates: seed, homepage links, sitemap entries.
  const candidates: string[] = [];
  const push = (u: string) => {
    if (candidates.length < maxUrls && !candidates.includes(u)) candidates.push(u);
  };
  push(seed.href);
  for (const u of homepageLinks) push(u);
  for (const u of sitemapUrls) push(u);

  return {
    seedUrl: seed.href,
    origin,
    candidates,
    homepageLinks,
    sitemapUrls,
    sitemapFiles,
    estimatedPages: candidates.length,
    notes,
  };
}

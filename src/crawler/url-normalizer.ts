import { URL } from "url";
import pino from "pino";

const logger = pino({ name: "url-normalizer" });

export interface UrlNormalizerOptions {
  baseUrl: string;
  allowedDomains: string[];
  blockedPaths: string[];
  blockedPatterns: string[];
  respectFragment: boolean;
  respectQueryParams: string[];
  stripTrackingParams: boolean;
  maxUrlLength: number;
}

export interface NormalizedUrl {
  original: string;
  normalized: string;
  hash: string;
  isValid: boolean;
  isExternal: boolean;
  isBlocked: boolean;
  blockedReason?: string;
  pathDepth: number;
  queryParams: Record<string, string>;
  fragment: string;
}

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "utm_source_platform",
  "utm_creative_format",
  "utm_marketing_tactic",
  "fbclid",
  "gclid",
  "msclkid",
  "ttclid",
  "li_fat_id",
  "twclid",
  "igshid",
  "ref",
  "referrer",
  "source",
  "campaign",
  "medium",
  "content",
  "term",
  "_ga",
  "_gl",
  "mc_cid",
  "mc_eid",
  "yclid",
  "dm_i",
  "ef_id",
  "s_kwcid",
  "dm_i",
  "r",
  "ref_src",
  "ref_url",
]);

const PAGINATION_PARAMS = new Set(["page", "p", "offset", "limit", "per_page", "size", "count", "start", "from", "cursor", "after", "before"]);

const SORT_PARAMS = new Set(["sort", "order", "orderby", "order_by", "direction", "dir", "asc", "desc"]);

export class UrlNormalizer {
  private baseUrl: URL;
  private allowedDomains: Set<string>;
  private blockedPaths: Set<string>;
  private blockedPatterns: RegExp[];
  private options: UrlNormalizerOptions;

  constructor(options: UrlNormalizerOptions) {
    this.baseUrl = new URL(options.baseUrl);
    this.allowedDomains = new Set(options.allowedDomains.map((d) => d.toLowerCase()));
    this.blockedPaths = new Set(options.blockedPaths.map((p) => p.toLowerCase()));
    this.blockedPatterns = options.blockedPatterns.map((p) => new RegExp(p, "i"));
    this.options = options;
  }

  normalize(url: string, referrer?: string): NormalizedUrl {
    let parsed: URL;
    try {
      parsed = new URL(url, referrer || this.baseUrl.href);
    } catch {
      return this.createInvalid(url, "Invalid URL format");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return this.createInvalid(url, `Unsupported protocol: ${parsed.protocol}`);
    }

    if (parsed.href.length > this.options.maxUrlLength) {
      return this.createInvalid(url, `URL exceeds max length: ${parsed.href.length}`);
    }

    const isExternal = this.isExternalDomain(parsed.hostname);
    const isBlocked = this.checkBlocked(parsed);

    let normalized = parsed.href;
    let queryParams: Record<string, string> = {};

    if (!isExternal && !isBlocked) {
      const { href, params } = this.normalizeUrl(parsed);
      normalized = href;
      queryParams = params;
    } else {
      for (const [key, value] of parsed.searchParams) {
        queryParams[key] = value;
      }
    }

    const hash = this.generateHash(normalized);
    const pathDepth = this.calculatePathDepth(parsed.pathname);
    const fragment = parsed.hash;

    return {
      original: url,
      normalized,
      hash,
      isValid: true,
      isExternal,
      isBlocked,
      blockedReason: isBlocked ? this.getBlockedReason(parsed) : undefined,
      pathDepth,
      queryParams,
      fragment,
    };
  }

  private normalizeUrl(parsed: URL): { href: string; params: Record<string, string> } {
    const params: Record<string, string> = {};
    const preservedParams = new Set(this.options.respectQueryParams.map((p) => p.toLowerCase()));

    for (const [key, value] of parsed.searchParams) {
      const lowerKey = key.toLowerCase();

      if (this.options.stripTrackingParams && TRACKING_PARAMS.has(lowerKey)) {
        continue;
      }

      if (PAGINATION_PARAMS.has(lowerKey)) {
        continue;
      }

      if (SORT_PARAMS.has(lowerKey)) {
        continue;
      }

      if (!preservedParams.has(lowerKey)) {
        continue;
      }

      params[key] = value;
    }

    const sortedParams = Object.keys(params)
      .sort()
      .reduce((acc, key) => {
        acc[key] = params[key];
        return acc;
      }, {} as Record<string, string>);

    const newSearch = new URLSearchParams(sortedParams).toString();
    const hash = this.options.respectFragment ? parsed.hash : "";

    const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}${newSearch ? `?${newSearch}` : ""}${hash}`;

    return { href: normalized, params: sortedParams };
  }

  private isExternalDomain(hostname: string): boolean {
    const lowerHost = hostname.toLowerCase();
    const baseHost = this.baseUrl.hostname.toLowerCase();

    if (lowerHost === baseHost) return false;

    if (this.allowedDomains.size > 0) {
      for (const allowed of this.allowedDomains) {
        if (lowerHost === allowed || lowerHost.endsWith(`.${allowed}`)) {
          return false;
        }
      }
    }

    return true;
  }

  private checkBlocked(parsed: URL): boolean {
    const path = parsed.pathname.toLowerCase();

    for (const blocked of this.blockedPaths) {
      if (path.startsWith(blocked.toLowerCase())) {
        return true;
      }
    }

    for (const pattern of this.blockedPatterns) {
      if (pattern.test(parsed.href)) {
        return true;
      }
    }

    return false;
  }

  private getBlockedReason(parsed: URL): string {
    const path = parsed.pathname.toLowerCase();

    for (const blocked of this.blockedPaths) {
      if (path.startsWith(blocked.toLowerCase())) {
        return `Path blocked: ${blocked}`;
      }
    }

    for (const pattern of this.blockedPatterns) {
      if (pattern.test(parsed.href)) {
        return `Pattern blocked: ${pattern.source}`;
      }
    }

    return "Unknown block reason";
  }

  private calculatePathDepth(pathname: string): number {
    return pathname.split("/").filter((p) => p.length > 0).length;
  }

  private generateHash(url: string): string {
    let hash = 0;
    for (let i = 0; i < url.length; i++) {
      const char = url.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash |= 0;
    }
    return Math.abs(hash).toString(36);
  }

  private createInvalid(original: string, reason: string): NormalizedUrl {
    return {
      original,
      normalized: original,
      hash: "",
      isValid: false,
      isExternal: false,
      isBlocked: true,
      blockedReason: reason,
      pathDepth: 0,
      queryParams: {},
      fragment: "",
    };
  }

  isAllowed(normalized: NormalizedUrl, maxDepth: number): boolean {
    if (!normalized.isValid) return false;
    if (normalized.isExternal) return false;
    if (normalized.isBlocked) return false;
    if (normalized.pathDepth > maxDepth) return false;
    return true;
  }

  extractLinks(html: string, baseUrl: string): string[] {
    const links: string[] = [];
    const linkRegex = /<a\s+(?:[^>]*?\s)?href\s*=\s*["']([^"']+)["']/gi;
    let match;

    while ((match = linkRegex.exec(html)) !== null) {
      const href = match[1].trim();
      if (href && !href.startsWith("javascript:") && !href.startsWith("mailto:") && !href.startsWith("tel:")) {
        links.push(href);
      }
    }

    return links;
  }

  resolveUrl(relativeUrl: string, fromUrl: string): string {
    try {
      return new URL(relativeUrl, fromUrl).href;
    } catch {
      return relativeUrl;
    }
  }

  getBaseUrl(): string {
    return this.baseUrl.href;
  }

  getAllowedDomains(): string[] {
    return Array.from(this.allowedDomains);
  }
}

export function createUrlNormalizer(options: UrlNormalizerOptions): UrlNormalizer {
  return new UrlNormalizer(options);
}
export type PageSpecMode = "all" | "first" | "range" | "list" | "include";

export interface ParsedPageSpec {
  mode: PageSpecMode;
  /** first:N — number of pages; undefined with mode "first" means auto (estimate). */
  count?: number;
  start?: number;
  end?: number;
  ordinals?: number[];
  includes?: string[];
  raw: string;
}

export const PAGE_SPEC_USAGE =
  "page spec must be one of: all | first:N | first:auto | N | A-B | 1,3,5 | /path,/other-path";

function parsePositiveInt(token: string, spec: string): number {
  if (!/^\d+$/.test(token.trim())) throw new Error(`Invalid page number "${token}" in "${spec}". ${PAGE_SPEC_USAGE}`);
  const n = parseInt(token.trim(), 10);
  if (n < 1) throw new Error(`Page numbers start at 1 in "${spec}". ${PAGE_SPEC_USAGE}`);
  return n;
}

function compilePathFilter(token: string): string {
  const t = token.trim();
  if (!t) return t;
  try {
    // Validate; keep the source so callers compile once with the "i" flag.
    new RegExp(t, "i");
    return t;
  } catch {
    return t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
}

/**
 * Parse the CLI `--pages` selector.
 *  - (empty) / "all"          -> whole crawl within maxPages
 *  - "first:N" / "N"          -> first N pages
 *  - "first:auto"             -> first N where N comes from site estimate
 *  - "A-B"                    -> ordinal range A..B from the discovered candidate list
 *  - "1,3,5"                  -> explicit ordinals from that list
 *  - "/path,/other"           -> only URLs matching one of these regexes/substrings
 */
export function parsePageSpec(input?: string): ParsedPageSpec {
  const raw = (input ?? "").trim();
  if (!raw || /^all$/i.test(raw)) return { mode: "all", raw: "all" };

  const firstMatch = /^first:(auto|\d+)$/i.exec(raw);
  if (firstMatch) {
    if (/^auto$/i.test(firstMatch[1])) return { mode: "first", raw };
    return { mode: "first", count: parsePositiveInt(firstMatch[1], raw), raw };
  }

  if (/^\d+$/.test(raw)) {
    return { mode: "first", count: parsePositiveInt(raw, raw), raw };
  }

  const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(raw);
  if (rangeMatch) {
    const start = parsePositiveInt(rangeMatch[1], raw);
    const end = parsePositiveInt(rangeMatch[2], raw);
    if (end < start) throw new Error(`Range end (${end}) is before start (${start}) in "${raw}". ${PAGE_SPEC_USAGE}`);
    return { mode: "range", start, end, raw };
  }

  if (/^\d+(\s*,\s*\d+)+$/.test(raw)) {
    const ordinals = Array.from(new Set(raw.split(",").map((t) => parsePositiveInt(t, raw)))).sort((a, b) => a - b);
    return { mode: "list", ordinals, raw };
  }

  // Anything with a slash or comma is treated as a list of path/URL filters.
  if (/[\/,]/.test(raw)) {
    const includes = raw
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .map(compilePathFilter);
    if (includes.length === 0) throw new Error(`Empty path filter in "${raw}". ${PAGE_SPEC_USAGE}`);
    return { mode: "include", includes, raw };
  }

  throw new Error(`Unrecognized page spec "${raw}". ${PAGE_SPEC_USAGE}`);
}

export function compilePageFilters(patterns: string[] | undefined): RegExp[] {
  return (patterns || [])
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      try {
        return new RegExp(p, "i");
      } catch {
        return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      }
    });
}

export interface PagePlan {
  spec: ParsedPageSpec;
  full: boolean;
  autoMaxPages: boolean;
  maxPages?: number;
  maxDepth?: number;
  includeRegexes: RegExp[];
  /** Set when crawling exactly a selected slice of the candidate list. */
  explicitUrls?: string[];
  followLinks: boolean;
  /** Human-readable summary for logs/CLI. */
  summary: string;
}

export interface ResolvePagePlanInput {
  pageSpec?: string;
  full?: boolean;
  maxPages?: number;
  maxPagesAuto?: boolean;
  maxDepth?: number;
  includes?: string[];
  excludes?: string[];
  /** Candidate URL list from estimateSiteSize, when an estimate ran. */
  candidates?: string[];
  estimatedPages?: number;
  /** Safety ceiling for --full and auto modes. */
  hardCap?: number;
}

export const DEFAULT_FULL_MAX_PAGES = 2000;

export function resolvePagePlan(input: ResolvePagePlanInput): PagePlan {
  const hardCap = input.hardCap ?? DEFAULT_FULL_MAX_PAGES;
  const spec = parsePageSpec(input.pageSpec);
  const specProvided = !!(input.pageSpec && input.pageSpec.trim());
  const full = !!input.full || (specProvided && spec.mode === "all");
  const includePatterns = [...(input.includes || [])];
  if (spec.mode === "include" && spec.includes) includePatterns.push(...spec.includes);
  const includeRegexes = compilePageFilters(includePatterns);

  let explicitUrls: string[] | undefined;
  let followLinks = true;
  let maxPages: number | undefined = input.maxPages;
  let maxDepth: number | undefined = input.maxDepth;
  let autoMaxPages = !!input.maxPagesAuto || (spec.mode === "first" && spec.count === undefined);

  if (input.full) {
    // Explicit --full ignores a page spec unless maxPages also given.
    maxPages = input.maxPages ?? hardCap;
    maxDepth = input.maxDepth ?? 50;
  }

  if (spec.mode === "range" || spec.mode === "list") {
    const candidates = input.candidates || [];
    let picked: string[] = [];
    if (spec.mode === "range") {
      picked = candidates.slice((spec.start! - 1), spec.end!);
    } else {
      picked = spec.ordinals!.map((n) => candidates[n - 1]).filter((u): u is string => !!u);
    }
    explicitUrls = picked;
    followLinks = false;
    maxPages = Math.max(picked.length, 0);
    maxDepth = input.maxDepth ?? 50;
  } else if (spec.mode === "first") {
    if (spec.count !== undefined) {
      maxPages = spec.count;
    }
  } else if (!full) {
    // Plain default crawl: respect configured maxPages (default 50).
    maxPages = input.maxPages;
  }

  if (autoMaxPages && maxPages === undefined) {
    const est = input.estimatedPages ?? 0;
    maxPages = est > 0 ? Math.min(hardCap, Math.max(5, Math.ceil(est * 1.1))) : 50;
  }
  if (full && maxPages === undefined) maxPages = hardCap;
  if (maxPages === undefined && spec.mode !== "range" && spec.mode !== "list") maxPages = 50;

  const parts: string[] = [];
  if (explicitUrls) {
    parts.push(`${spec.raw} -> ${explicitUrls.length} selected URL(s)`);
  } else if (full) {
    parts.push(`full site (cap ${maxPages ?? hardCap} pages, depth ${maxDepth ?? 3})`);
  } else if (spec.mode === "first") {
    parts.push(`first ${maxPages} page(s)`);
  } else if (spec.mode === "include") {
    parts.push(`matching paths: ${includePatterns.join(", ")}`);
  } else {
    parts.push(`up to ${maxPages ?? 50} page(s)`);
  }
  if (input.estimatedPages !== undefined) parts.push(`estimate ${input.estimatedPages}`);

  return {
    spec,
    full,
    autoMaxPages,
    maxPages,
    maxDepth,
    includeRegexes,
    explicitUrls,
    followLinks,
    summary: parts.join(" · "),
  };
}

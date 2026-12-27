export interface CliOptions {
  url: string;
  maxPages?: string;
  maxDepth?: string;
  full?: boolean;
  pages?: string;
  include?: string[];
  exclude?: string[];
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
  engine?: string;
  viewports?: string;
  concurrency?: string;
  failFast?: boolean;
  serve?: boolean;
  port?: string;
}

export interface CloneRequest extends CliOptions {
  url: string;
}

export interface CloneResult {
  cloneId: string;
  ok: boolean;
  workspaceRoot: string;
}

export interface VerifyRequest {
  viewport?: string;
  failFast?: boolean;
}

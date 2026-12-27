import { z } from "zod";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const CrawlerConfigSchema = z.object({
  maxConcurrency: z.number().int().positive().default(3),
  requestTimeout: z.number().int().positive().default(30000),
  navigationTimeout: z.number().int().positive().default(60000),
  scrollPause: z.number().int().nonnegative().default(1500),
  viewport: z.object({
    width: z.number().int().positive().default(1440),
    height: z.number().int().positive().default(900),
    deviceScaleFactor: z.number().positive().default(1),
    isMobile: z.boolean().default(false),
    hasTouch: z.boolean().default(false),
    isLandscape: z.boolean().default(false),
  }),
  mobileViewport: z.object({
    width: z.number().int().positive().default(390),
    height: z.number().int().positive().default(844),
    deviceScaleFactor: z.number().positive().default(2),
    isMobile: z.boolean().default(true),
    hasTouch: z.boolean().default(true),
    isLandscape: z.boolean().default(false),
  }),
  userAgent: z.string().default("Mozilla/5.0 (compatible; SiteCloner/1.0; +https://github.com/site-cloner)"),
  extraHeaders: z.record(z.string()).default({}),
  cookies: z.array(z.object({
    name: z.string(),
    value: z.string(),
    domain: z.string(),
    path: z.string().default("/"),
    expires: z.number().optional(),
    httpOnly: z.boolean().default(false),
    secure: z.boolean().default(true),
    sameSite: z.enum(["Strict", "Lax", "None"]).default("Lax"),
  })).default([]),
  blockResources: z.array(z.string()).default([]),
  waitUntil: z.enum(["load", "domcontentloaded", "networkidle", "commit"]).default("networkidle"),
  scrollToBottom: z.boolean().default(true),
  triggerLazyLoad: z.boolean().default(true),
  clickInteractiveElements: z.boolean().default(false),
  maxScrollAttempts: z.number().int().positive().default(10),
  captureScreenshots: z.boolean().default(true),
  screenshotFullPage: z.boolean().default(true),
  screenshotViewports: z.array(z.string()).default(["desktop", "mobile"]),
  // (desktop uses the desktop viewport; mobile/tablet are named presets) — override via CRAWL_SCREENSHOT_VIEWPORTS
  respectRobotsTxt: z.boolean().default(true),
  followRedirects: z.boolean().default(true),
  maxRedirects: z.number().int().positive().default(10),
});

export type CrawlerConfig = z.infer<typeof CrawlerConfigSchema>;

export const AnalyzerConfigSchema = z.object({
  colorClusterThreshold: z.number().int().positive().default(12),
  fontMinUsage: z.number().int().positive().default(2),
  spacingBaseUnit: z.number().int().positive().default(4),
  minComponentUsage: z.number().int().positive().default(2),
  layoutSimilarityThreshold: z.number().min(0).max(1).default(0.85),
  assetMaxSizeMb: z.number().int().positive().default(10),
  assetAllowedTypes: z.array(z.string()).default(["image/*", "font/*", "application/font-*", "text/css", "application/javascript"]),
  assetDownloadTimeout: z.number().int().positive().default(15000),
  downloadAssets: z.boolean().default(true),
  rewriteAssetUrls: z.boolean().default(true),
  inferTypeScript: z.boolean().default(true),
  inferMockFixtures: z.boolean().default(true),
  clusterApiEndpoints: z.boolean().default(true),
  detectDesignSystem: z.boolean().default(true),
  extractCssVariables: z.boolean().default(true),
  compressDom: z.boolean().default(true),
  domMaxDepth: z.number().int().positive().default(50),
  domMaxNodes: z.number().int().positive().default(10000),
});

export type AnalyzerConfig = z.infer<typeof AnalyzerConfigSchema>;

export const AgentConfigSchema = z.object({
  provider: z.enum(["openai", "anthropic", "kilo-gateway"]).default("openai"),
  model: z.string().default("gpt-4o"),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  temperature: z.number().min(0).max(2).default(0.1),
  maxTokens: z.number().int().positive().default(8192),
  maxRetries: z.number().int().nonnegative().default(3),
  timeout: z.number().int().positive().default(120000),
  verificationThreshold: z.number().min(0).max(1).default(0.95),
  maxVerificationIterations: z.number().int().positive().default(5),
  parallelAgents: z.number().int().positive().default(3),
  useStructuredOutputs: z.boolean().default(true),
  enableToolCalling: z.boolean().default(true),
  systemPromptOverride: z.string().optional(),
});

export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const GeneratorConfigSchema = z.object({
  targetFramework: z.enum(["nextjs-app-router", "nextjs-pages-router", "vite-react", "astro", "remix"]).default("nextjs-app-router"),
  language: z.enum(["typescript", "javascript"]).default("typescript"),
  styling: z.enum(["tailwind", "css-modules", "styled-components", "emotion", "plain-css"]).default("tailwind"),
  uiLibrary: z.enum(["none", "shadcn", "radix", "headless-ui", "chakra", "mui"]).default("none"),
  iconLibrary: z.enum(["lucide", "heroicons", "tabler", "phosphor", "feather"]).default("lucide"),
  includeTests: z.boolean().default(false),
  includeStorybook: z.boolean().default(false),
  includeE2E: z.boolean().default(false),
  apiMocking: z.enum(["msw", "nextjs-api-routes", "json-server", "none"]).default("nextjs-api-routes"),
  outputPath: z.string().default("./workspace/output-app"),
  overwrite: z.boolean().default(false),
  generateComponents: z.boolean().default(true),
  generatePages: z.boolean().default(true),
  generateLayouts: z.boolean().default(true),
  generateApiRoutes: z.boolean().default(true),
  generateStyles: z.boolean().default(true),
  generateAssets: z.boolean().default(true),
  generateConfig: z.boolean().default(true),
  useCssVariables: z.boolean().default(true),
  useTailwindConfig: z.boolean().default(true),
  componentNamingConvention: z.enum(["pascal", "kebab"]).default("pascal"),
  fileNamingConvention: z.enum(["kebab", "pascal"]).default("kebab"),
  maxComponentSize: z.number().int().positive().default(500),
  extractSharedLayouts: z.boolean().default(true),
  inferComponentProps: z.boolean().default(true),
  inferComponentState: z.boolean().default(true),
  inferResponsiveBehavior: z.boolean().default(true),
  inferInteractiveStates: z.boolean().default(true),
  inferAnimations: z.boolean().default(true),
  inferAccessibility: z.boolean().default(true),
});

export type GeneratorConfig = z.infer<typeof GeneratorConfigSchema>;

export const VerifierConfigSchema = z.object({
  pixelmatchThreshold: z.number().min(0).max(1).default(0.1),
  maxVisualDiff: z.number().min(0).max(1).default(0.05),
  consoleErrorsAllowed: z.number().int().nonnegative().default(0),
  networkErrorsAllowed: z.number().int().nonnegative().default(0),
  viewports: z.array(z.object({
    name: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    deviceScaleFactor: z.number().positive().default(1),
    isMobile: z.boolean().default(false),
    hasTouch: z.boolean().default(false),
    isLandscape: z.boolean().default(false),
  })).default([
    { name: "desktop", width: 1440, height: 900 },
    { name: "mobile", width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    { name: "tablet", width: 768, height: 1024, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  ]),
  captureFullPage: z.boolean().default(true),
  waitForNetworkIdle: z.boolean().default(true),
  networkIdleTimeout: z.number().int().positive().default(5000),
  compareDomStructure: z.boolean().default(true),
  compareComputedStyles: z.boolean().default(true),
  compareAccessibility: z.boolean().default(true),
  comparePerformance: z.boolean().default(false),
  generateDiffImages: z.boolean().default(true),
  strictMode: z.boolean().default(false),
  maxMirrorRepairAttempts: z.number().int().nonnegative().default(2),
});

export type VerifierConfig = z.infer<typeof VerifierConfigSchema>;

export const WorkspaceConfigSchema = z.object({
  root: z.string().default("./workspace"),
  maxTotalSizeMb: z.number().int().positive().default(500),
  cleanupAfterDays: z.number().int().positive().default(7),
  keepRawArtifacts: z.boolean().default(true),
  keepSpecs: z.boolean().default(true),
  keepOutputs: z.boolean().default(true),
  compressArtifacts: z.boolean().default(false),
});

export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

export const LoggingConfigSchema = z.object({
  level: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  pretty: z.boolean().default(true),
  file: z.string().optional(),
  redactKeys: z.array(z.string()).default(["apiKey", "token", "secret", "password", "authorization", "cookie"]),
});

export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;

export const CliConfigSchema = z.object({
  seedUrl: z.string().url(),
  maxPages: z.union([z.number().int().positive(), z.string()]).transform(v => typeof v === "string" ? parseInt(v, 10) : v).optional(),
  maxDepth: z.union([z.number().int().positive(), z.string()]).transform(v => typeof v === "string" ? parseInt(v, 10) : v).optional(),
  allowedDomains: z.array(z.string()).optional(),
  blockedPaths: z.array(z.string()).optional(),
  blockedPatterns: z.array(z.string()).optional(),
  includedPatterns: z.array(z.string()).optional(),
  screenshotViewports: z.array(z.string()).optional(),
  concurrency: z.number().int().positive().optional(),
  authCookies: z.array(z.object({
    name: z.string(),
    value: z.string(),
    domain: z.string(),
    path: z.string().default("/"),
  })).optional(),
  agent: AgentConfigSchema.optional(),
  generator: GeneratorConfigSchema.optional(),
  verifier: VerifierConfigSchema.optional(),
  workspace: WorkspaceConfigSchema.optional(),
  logging: LoggingConfigSchema.optional(),
  dryRun: z.boolean().default(false),
  verbose: z.boolean().default(false),
  resumeFrom: z.string().optional(),
  jobId: z.string().optional(),
});

export type CliConfig = z.infer<typeof CliConfigSchema>;

export const FullConfigSchema = CliConfigSchema.extend({
  crawler: CrawlerConfigSchema,
  analyzer: AnalyzerConfigSchema,
  agent: AgentConfigSchema,
  generator: GeneratorConfigSchema.optional(),
  verifier: VerifierConfigSchema,
  workspace: WorkspaceConfigSchema,
  logging: LoggingConfigSchema,
});

export type FullConfig = z.infer<typeof FullConfigSchema>;

function loadEnvFile(envPath: string): Record<string, string> {
  // Process environment overrides .env so shell overrides (CI, one-off runs) take effect.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  try {
    const content = fs.readFileSync(envPath, "utf-8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) {
        const idx = trimmed.indexOf("=");
        if (idx > 0) {
          const key = trimmed.slice(0, idx).trim();
          const value = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
          if (!(key in env)) env[key] = value;
        }
      }
    }
  } catch {
  }
  return env;
}

function getEnvInt(env: Record<string, string>, key: string, def: number): number {
  const val = env[key];
  if (!val) return def;
  const parsed = parseInt(val, 10);
  return isNaN(parsed) ? def : parsed;
}

function getEnvFloat(env: Record<string, string>, key: string, def: number): number {
  const val = env[key];
  if (!val) return def;
  const parsed = parseFloat(val);
  return isNaN(parsed) ? def : parsed;
}

function getEnvString(env: Record<string, string>, key: string, def: string): string {
  return env[key] || def;
}

function getEnvBool(env: Record<string, string>, key: string, def: boolean): boolean {
  const val = env[key];
  if (!val) return def;
  return val === "true";
}

export function loadConfig(cliArgs: Partial<CliConfig> = {}): FullConfig {
  const envPath = path.resolve(process.cwd(), ".env");
  const envVars = loadEnvFile(envPath);

  const config = FullConfigSchema.parse({
    seedUrl: cliArgs.seedUrl || "",
    maxPages: cliArgs.maxPages,
    maxDepth: cliArgs.maxDepth,
    allowedDomains: cliArgs.allowedDomains,
    blockedPaths: cliArgs.blockedPaths,
    blockedPatterns: cliArgs.blockedPatterns,
    includedPatterns: cliArgs.includedPatterns,
    screenshotViewports: cliArgs.screenshotViewports,
    concurrency: cliArgs.concurrency,
    authCookies: cliArgs.authCookies,
    dryRun: cliArgs.dryRun,
    verbose: cliArgs.verbose,
    resumeFrom: cliArgs.resumeFrom,
    jobId: cliArgs.jobId,
    crawler: {
      maxConcurrency: cliArgs.concurrency ?? getEnvInt(envVars, "CRAWL_MAX_CONCURRENCY", 3),
      requestTimeout: getEnvInt(envVars, "CRAWL_REQUEST_TIMEOUT", 30000),
      navigationTimeout: getEnvInt(envVars, "CRAWL_NAVIGATION_TIMEOUT", 60000),
      scrollPause: getEnvInt(envVars, "CRAWL_SCROLL_PAUSE", 1500),
      viewport: {
        width: getEnvInt(envVars, "CRAWL_VIEWPORT_WIDTH", 1440),
        height: getEnvInt(envVars, "CRAWL_VIEWPORT_HEIGHT", 900),
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
        isLandscape: false,
      },
      mobileViewport: {
        width: getEnvInt(envVars, "CRAWL_MOBILE_VIEWPORT_WIDTH", 390),
        height: getEnvInt(envVars, "CRAWL_MOBILE_VIEWPORT_HEIGHT", 844),
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        isLandscape: false,
      },
      userAgent: getEnvString(envVars, "CRAWL_USER_AGENT", "Mozilla/5.0 (compatible; SiteCloner/1.0; +https://github.com/site-cloner)"),
      screenshotViewports: (cliArgs.screenshotViewports && cliArgs.screenshotViewports.length
        ? cliArgs.screenshotViewports
        : getEnvString(envVars, "CRAWL_SCREENSHOT_VIEWPORTS", "desktop,mobile").split(",")
      )
        .map((s) => s.trim())
        .filter(Boolean),
    },
    analyzer: {
      colorClusterThreshold: getEnvInt(envVars, "ANALYZER_COLOR_CLUSTER_THRESHOLD", 12),
      fontMinUsage: getEnvInt(envVars, "ANALYZER_FONT_MIN_USAGE", 2),
      spacingBaseUnit: getEnvInt(envVars, "ANALYZER_SPACING_BASE_UNIT", 4),
      assetMaxSizeMb: getEnvInt(envVars, "ASSET_MAX_SIZE_MB", 10),
      assetDownloadTimeout: getEnvInt(envVars, "ASSET_DOWNLOAD_TIMEOUT", 15000),
    },
    agent: {
      provider: (envVars.LLM_PROVIDER as "openai" | "anthropic" | "kilo-gateway") || "openai",
      model: envVars.OPENAI_MODEL || envVars.ANTHROPIC_MODEL || "gpt-4o",
      baseUrl: envVars.OPENAI_BASE_URL || envVars.ANTHROPIC_BASE_URL || envVars.KILO_GATEWAY_URL,
      apiKey: envVars.OPENAI_API_KEY || envVars.ANTHROPIC_API_KEY || envVars.KILO_GATEWAY_API_KEY,
      temperature: getEnvFloat(envVars, "AGENT_TEMPERATURE", 0.1),
      maxTokens: getEnvInt(envVars, "AGENT_MAX_TOKENS", 8192),
      maxRetries: getEnvInt(envVars, "AGENT_MAX_RETRIES", 3),
      verificationThreshold: getEnvFloat(envVars, "AGENT_VERIFICATION_THRESHOLD", 0.95),
    },
    verifier: {
      pixelmatchThreshold: getEnvFloat(envVars, "VERIFY_PIXELMATCH_THRESHOLD", 0.1),
      maxVisualDiff: getEnvFloat(envVars, "VERIFY_MAX_VISUAL_DIFF", 0.05),
      consoleErrorsAllowed: getEnvInt(envVars, "VERIFY_CONSOLE_ERRORS_ALLOWED", 0),
      networkErrorsAllowed: getEnvInt(envVars, "VERIFY_NETWORK_ERRORS_ALLOWED", 0),
      maxMirrorRepairAttempts: getEnvInt(envVars, "VERIFY_MIRROR_REPAIR_ATTEMPTS", 2),
    },
    workspace: {
      root: getEnvString(envVars, "WORKSPACE_ROOT", "./workspace"),
      maxTotalSizeMb: getEnvInt(envVars, "WORKSPACE_MAX_TOTAL_MB", 500),
      cleanupAfterDays: getEnvInt(envVars, "WORKSPACE_CLEANUP_AFTER_DAYS", 7),
    },
    logging: {
      level: (envVars.LOG_LEVEL as "trace" | "debug" | "info" | "warn" | "error" | "fatal") || "info",
      pretty: getEnvBool(envVars, "LOG_PRETTY", true),
    },
  });

  return config;
}

export function validateConfig(config: unknown): FullConfig {
  return FullConfigSchema.parse(config);
}

export function createDefaultConfig(seedUrl: string): FullConfig {
  return FullConfigSchema.parse({
    seedUrl,
    maxPages: 50,
    maxDepth: 3,
    allowedDomains: [],
    blockedPaths: [],
    blockedPatterns: [],
    authCookies: [],
    dryRun: false,
    verbose: false,
    crawler: {},
    analyzer: {},
    agent: {},
    generator: {},
    verifier: {},
    workspace: {},
    logging: {},
  });
}
import { z } from "zod";

export const ViewportSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  deviceScaleFactor: z.number().positive().default(1),
  isMobile: z.boolean().default(false),
  hasTouch: z.boolean().default(false),
  isLandscape: z.boolean().default(false),
});

export type Viewport = z.infer<typeof ViewportSchema>;

export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
  left: z.number(),
});

export type Rect = z.infer<typeof RectSchema>;

export const ComputedStyleSchema = z.object({
  display: z.string().optional(),
  position: z.string().optional(),
  top: z.string().optional(),
  right: z.string().optional(),
  bottom: z.string().optional(),
  left: z.string().optional(),
  width: z.string().optional(),
  height: z.string().optional(),
  minWidth: z.string().optional(),
  minHeight: z.string().optional(),
  maxWidth: z.string().optional(),
  maxHeight: z.string().optional(),
  margin: z.string().optional(),
  marginTop: z.string().optional(),
  marginRight: z.string().optional(),
  marginBottom: z.string().optional(),
  marginLeft: z.string().optional(),
  padding: z.string().optional(),
  paddingTop: z.string().optional(),
  paddingRight: z.string().optional(),
  paddingBottom: z.string().optional(),
  paddingLeft: z.string().optional(),
  border: z.string().optional(),
  borderTop: z.string().optional(),
  borderRight: z.string().optional(),
  borderBottom: z.string().optional(),
  borderLeft: z.string().optional(),
  borderRadius: z.string().optional(),
  backgroundColor: z.string().optional(),
  backgroundImage: z.string().optional(),
  color: z.string().optional(),
  fontFamily: z.string().optional(),
  fontSize: z.string().optional(),
  fontWeight: z.string().optional(),
  fontStyle: z.string().optional(),
  lineHeight: z.string().optional(),
  letterSpacing: z.string().optional(),
  textAlign: z.string().optional(),
  textDecoration: z.string().optional(),
  whiteSpace: z.string().optional(),
  overflow: z.string().optional(),
  overflowX: z.string().optional(),
  overflowY: z.string().optional(),
  visibility: z.string().optional(),
  opacity: z.string().optional(),
  zIndex: z.string().optional(),
  flexDirection: z.string().optional(),
  flexWrap: z.string().optional(),
  justifyContent: z.string().optional(),
  alignItems: z.string().optional(),
  alignContent: z.string().optional(),
  gap: z.string().optional(),
  gridTemplateColumns: z.string().optional(),
  gridTemplateRows: z.string().optional(),
  transform: z.string().optional(),
  transition: z.string().optional(),
  animation: z.string().optional(),
  boxShadow: z.string().optional(),
  filter: z.string().optional(),
  backdropFilter: z.string().optional(),
  cursor: z.string().optional(),
  pointerEvents: z.string().optional(),
  userSelect: z.string().optional(),
  isolation: z.string().optional(),
  mixBlendMode: z.string().optional(),
  objectFit: z.string().optional(),
  objectPosition: z.string().optional(),
  clipPath: z.string().optional(),
  mask: z.string().optional(),
});

export type ComputedStyle = z.infer<typeof ComputedStyleSchema>;

export const DomNodeSchema: z.ZodTypeAny = z.lazy(() =>
  z.object({
    tagName: z.string(),
    id: z.string().optional(),
    className: z.string().optional(),
    attributes: z.record(z.string()).optional(),
    computedStyles: ComputedStyleSchema.optional(),
    boundingRect: RectSchema.optional(),
    textContent: z.string().optional(),
    innerHTML: z.string().optional(),
    outerHTML: z.string().optional(),
    children: z.array(DomNodeSchema).optional(),
    shadowRoot: z.boolean().default(false),
    pseudoElements: z
      .record(
        z.object({
          content: z.string().optional(),
          computedStyles: ComputedStyleSchema.optional(),
        })
      )
      .optional(),
    dataset: z.record(z.string()).optional(),
    aria: z.record(z.string()).optional(),
    role: z.string().optional(),
    isVisible: z.boolean().default(true),
    isInteractive: z.boolean().default(false),
    xpath: z.string().optional(),
    cssSelector: z.string().optional(),
    depth: z.number().int().nonnegative().default(0),
    indexInParent: z.number().int().nonnegative().default(0),
  })
);

export type DomNode = z.infer<typeof DomNodeSchema>;

export const ColorTokenSchema = z.object({
  name: z.string(),
  value: z.string(),
  format: z.enum(["hex", "rgb", "rgba", "hsl", "hsla", "oklch", "named"]),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  isSemantic: z.boolean().default(false),
  semanticRole: z
    .enum([
      "primary",
      "secondary",
      "tertiary",
      "success",
      "warning",
      "error",
      "info",
      "background",
      "surface",
      "border",
      "text",
      "textMuted",
      "link",
      "focus",
      "disabled",
      "overlay",
    ])
    .optional(),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type ColorToken = z.infer<typeof ColorTokenSchema>;

export const FontTokenSchema = z.object({
  family: z.string(),
  weights: z.array(z.number().int().min(100).max(900)),
  styles: z.array(z.string()),
  display: z.enum(["auto", "block", "swap", "fallback", "optional"]).default("swap"),
  src: z.array(z.string()).optional(),
  unicodeRange: z.string().optional(),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  isSystemFont: z.boolean().default(false),
  isVariableFont: z.boolean().default(false),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type FontToken = z.infer<typeof FontTokenSchema>;

export const SpacingTokenSchema = z.object({
  name: z.string(),
  value: z.number(),
  unit: z.enum(["px", "rem", "em", "%", "vw", "vh"]).default("px"),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  isBaseUnit: z.boolean().default(false),
  scaleStep: z.number().int().optional(),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type SpacingToken = z.infer<typeof SpacingTokenSchema>;

export const BorderRadiusTokenSchema = z.object({
  name: z.string(),
  value: z.string(),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type BorderRadiusToken = z.infer<typeof BorderRadiusTokenSchema>;

export const ShadowTokenSchema = z.object({
  name: z.string(),
  value: z.string(),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type ShadowToken = z.infer<typeof ShadowTokenSchema>;

export const BreakpointTokenSchema = z.object({
  name: z.string(),
  minWidth: z.number().int().nonnegative().optional(),
  maxWidth: z.number().int().positive().optional(),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  tailwindClass: z.string().optional(),
});

export type BreakpointToken = z.infer<typeof BreakpointTokenSchema>;

export const ZIndexTokenSchema = z.object({
  name: z.string(),
  value: z.number().int(),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type ZIndexToken = z.infer<typeof ZIndexTokenSchema>;

export const TransitionTokenSchema = z.object({
  name: z.string(),
  value: z.string(),
  usageCount: z.number().int().positive(),
  contexts: z.array(z.string()),
  cssVariable: z.string().optional(),
  tailwindClass: z.string().optional(),
});

export type TransitionToken = z.infer<typeof TransitionTokenSchema>;

export const DesignTokensSchema = z.object({
  colors: z.array(ColorTokenSchema),
  fonts: z.array(FontTokenSchema),
  spacing: z.array(SpacingTokenSchema),
  borderRadius: z.array(BorderRadiusTokenSchema),
  shadows: z.array(ShadowTokenSchema),
  breakpoints: z.array(BreakpointTokenSchema),
  zIndices: z.array(ZIndexTokenSchema),
  transitions: z.array(TransitionTokenSchema),
  rawCssVariables: z.record(z.string()).optional(),
  extractedAt: z.string().datetime(),
  sourceUrl: z.string().url(),
});

export type DesignTokens = z.infer<typeof DesignTokensSchema>;

export const AssetSchema = z.object({
  url: z.string().url(),
  localPath: z.string().optional(),
  type: z.enum(["image", "font", "svg", "css", "js", "video", "audio", "other"]),
  mimeType: z.string().optional(),
  size: z.number().int().nonnegative().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  hash: z.string().optional(),
  altText: z.string().optional(),
  referrerPages: z.array(z.string().url()),
  isCritical: z.boolean().default(false),
  isDownloaded: z.boolean().default(false),
  downloadError: z.string().optional(),
  originalUrl: z.string().url(),
});

export type Asset = z.infer<typeof AssetSchema>;

export const ApiParameterSchema = z.object({
  name: z.string(),
  in: z.enum(["query", "path", "header", "cookie", "body"]),
  required: z.boolean().default(false),
  schema: z.record(z.unknown()).optional(),
  description: z.string().optional(),
  example: z.unknown().optional(),
});

export type ApiParameter = z.infer<typeof ApiParameterSchema>;

export const ApiResponseSchema = z.object({
  statusCode: z.number().int().positive(),
  contentType: z.string().optional(),
  schema: z.record(z.unknown()).optional(),
  example: z.unknown().optional(),
  headers: z.record(z.string()).optional(),
  description: z.string().optional(),
});

export type ApiResponse = z.infer<typeof ApiResponseSchema>;

export const ApiEndpointSchema = z.object({
  url: z.string().url(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"]),
  parameters: z.array(ApiParameterSchema).default([]),
  requestBody: z.record(z.unknown()).optional(),
  responses: z.array(ApiResponseSchema).default([]),
  authentication: z
    .object({
      type: z.enum(["none", "bearer", "basic", "apiKey", "cookie", "oauth2"]),
      scheme: z.string().optional(),
      location: z.string().optional(),
    })
    .optional(),
  isGraphQL: z.boolean().default(false),
  graphQLQuery: z.string().optional(),
  graphQLVariables: z.record(z.unknown()).optional(),
  observedCount: z.number().int().positive().default(1),
  referrerPages: z.array(z.string().url()),
  inferredTypeScriptInterface: z.string().optional(),
  mockFixture: z.unknown().optional(),
});

export type ApiEndpoint = z.infer<typeof ApiEndpointSchema>;

export const RouteSegmentSchema = z.object({
  path: z.string(),
  params: z.array(z.string()).default([]),
  isDynamic: z.boolean().default(false),
  isCatchAll: z.boolean().default(false),
  isOptionalCatchAll: z.boolean().default(false),
});

export type RouteSegment = z.infer<typeof RouteSegmentSchema>;

export const PageRouteSchema = z.object({
  url: z.string().url(),
  path: z.string(),
  routeSegments: z.array(RouteSegmentSchema).default([]),
  pageType: z.enum(["static", "dynamic", "api", "redirect", "not-found", "layout"]),
  parentLayout: z.string().optional(),
  children: z.array(z.string()).default([]),
  depth: z.number().int().nonnegative().default(0),
  priority: z.number().default(0),
  title: z.string().optional(),
  description: z.string().optional(),
  canonicalUrl: z.string().url().optional(),
  hreflang: z.record(z.string()).optional(),
});

export type PageRoute = z.infer<typeof PageRouteSchema>;

export const ComponentSchema = z.object({
  name: z.string(),
  type: z.enum(["layout", "section", "ui", "composite", "atomic"]),
  selector: z.string().optional(),
  xpath: z.string().optional(),
  instances: z.array(
    z.object({
      pageUrl: z.string().url(),
      rect: RectSchema.optional(),
      parentSelector: z.string().optional(),
      props: z.record(z.unknown()).optional(),
      state: z.record(z.unknown()).optional(),
    })
  ),
  designTokens: z.object({
    colors: z.array(z.string()).default([]),
    fonts: z.array(z.string()).default([]),
    spacing: z.array(z.string()).default([]),
    borderRadius: z.array(z.string()).default([]),
    shadows: z.array(z.string()).default([]),
  }),
  htmlStructure: z.string().optional(),
  cssClasses: z.array(z.string()).default([]),
  tailwindClasses: z.array(z.string()).default([]),
  propsInterface: z.string().optional(),
  dependencies: z.array(z.string()).default([]),
  isShared: z.boolean().default(false),
  usageCount: z.number().int().positive().default(1),
  variations: z
    .array(
      z.object({
        name: z.string(),
        conditions: z.record(z.unknown()),
        classOverrides: z.array(z.string()).default([]),
        styleOverrides: z.record(z.string()).default({}),
      })
    )
    .default([]),
});

export type Component = z.infer<typeof ComponentSchema>;

export const LayoutZoneSchema = z.object({
  name: z.string(),
  type: z.enum(["header", "footer", "sidebar", "main", "hero", "navigation", "content", "aside", "overlay", "modal", "toast", "custom"]),
  selector: z.string(),
  xpath: z.string().optional(),
  pages: z.array(z.string().url()),
  rect: RectSchema.optional(),
  components: z.array(z.string()).default([]),
  isSticky: z.boolean().default(false),
  isFixed: z.boolean().default(false),
  zIndex: z.number().int().optional(),
  breakpointBehavior: z
    .record(
      z.object({
        display: z.string().optional(),
        position: z.string().optional(),
        width: z.string().optional(),
        height: z.string().optional(),
        order: z.number().int().optional(),
      })
    )
    .default({}),
});

export type LayoutZone = z.infer<typeof LayoutZoneSchema>;

export const ScreenshotSchema = z.object({
  viewport: ViewportSchema,
  path: z.string(),
  fullPage: z.boolean().default(false),
  timestamp: z.string().datetime(),
  hash: z.string().optional(),
  dimensions: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  devicePixelRatio: z.number().positive().default(1),
});

export type Screenshot = z.infer<typeof ScreenshotSchema>;

export const ConsoleMessageSchema = z.object({
  type: z.enum(["log", "debug", "info", "warning", "error", "trace"]),
  text: z.string(),
  location: z
    .object({
      url: z.string().url().optional(),
      lineNumber: z.number().int().positive().optional(),
      columnNumber: z.number().int().positive().optional(),
    })
    .optional(),
  timestamp: z.string().datetime(),
});

export type ConsoleMessage = z.infer<typeof ConsoleMessageSchema>;

export const NetworkRequestSchema = z.object({
  url: z.string().url(),
  method: z.string(),
  resourceType: z.string(),
  requestHeaders: z.record(z.string()).optional(),
  postData: z.string().optional(),
  timestamp: z.string().datetime(),
  wallTime: z.number(),
});

export type NetworkRequest = z.infer<typeof NetworkRequestSchema>;

export const NetworkResponseSchema = z.object({
  url: z.string().url(),
  status: z.number().int(),
  statusText: z.string(),
  headers: z.record(z.string()).optional(),
  contentType: z.string().optional(),
  body: z.unknown().optional(),
  method: z.string().optional(),
  resourceType: z.string().optional(),
  /** sha256(body).slice(0,16) for non-GET XHR/fetch requests; used to pick the matching mock. */
  requestBodyHash: z.string().optional(),
  timing: z
    .object({
      requestStart: z.number().optional(),
      responseStart: z.number().optional(),
      responseEnd: z.number().optional(),
    })
    .optional(),
  fromCache: z.boolean().default(false),
  timestamp: z.string().datetime(),
});

export type NetworkResponse = z.infer<typeof NetworkResponseSchema>;

export const CapturedElementSchema = z.object({
  tag: z.string(),
  id: z.string().optional(),
  className: z.string().optional(),
  role: z.string().optional(),
  text: z.string().optional(),
  href: z.string().optional(),
  src: z.string().optional(),
  alt: z.string().optional(),
  rect: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
  styles: z.record(z.string()).default({}),
});

export type CapturedElement = z.infer<typeof CapturedElementSchema>;

export const PageSpecSchema = z.object({
  url: z.string().url(),
  canonicalUrl: z.string().url().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  viewport: ViewportSchema,
  domTree: DomNodeSchema.optional(),
  elements: z.array(CapturedElementSchema).optional(),
  htmlPath: z.string().optional(),
  compressedDomTree: z.string().optional(),
  screenshots: z.array(ScreenshotSchema).default([]),
  assets: z.array(AssetSchema).default([]),
  apiCalls: z.array(ApiEndpointSchema).default([]),
  consoleMessages: z.array(ConsoleMessageSchema).default([]),
  networkRequests: z.array(NetworkRequestSchema).default([]),
  networkResponses: z.array(NetworkResponseSchema).default([]),
  components: z.array(z.string()).default([]),
  layoutZones: z.array(z.string()).default([]),
  route: PageRouteSchema.optional(),
  computedDesignTokens: DesignTokensSchema.optional(),
  performanceMetrics: z
    .object({
      loadTime: z.number().optional(),
      domContentLoaded: z.number().optional(),
      firstPaint: z.number().optional(),
      firstContentfulPaint: z.number().optional(),
      largestContentfulPaint: z.number().optional(),
      cumulativeLayoutShift: z.number().optional(),
      firstInputDelay: z.number().optional(),
      totalBlockingTime: z.number().optional(),
    })
    .optional(),
  capturedAt: z.string().datetime(),
  crawlDuration: z.number().positive(),
  errors: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
});

export type PageSpec = z.infer<typeof PageSpecSchema>;

export const CrawlJobSchema = z.object({
  id: z.string().uuid(),
  seedUrl: z.string().url(),
  config: z.record(z.unknown()),
  status: z.enum(["pending", "running", "completed", "failed", "cancelled"]),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  pagesDiscovered: z.number().int().nonnegative().default(0),
  pagesCrawled: z.number().int().nonnegative().default(0),
  pagesFailed: z.number().int().nonnegative().default(0),
  totalAssets: z.number().int().nonnegative().default(0),
  totalApiEndpoints: z.number().int().nonnegative().default(0),
  errors: z.array(z.string()).default([]),
  workspacePath: z.string(),
});

export type CrawlJob = z.infer<typeof CrawlJobSchema>;

export const SiteSpecSchema = z.object({
  version: z.string().default("1.0.0"),
  jobId: z.string().uuid(),
  seedUrl: z.string().url(),
  baseUrl: z.string().url(),
  domain: z.string(),
  crawledAt: z.string().datetime(),
  crawlConfig: z.record(z.unknown()),
  designTokens: DesignTokensSchema,
  pages: z.array(PageSpecSchema),
  routes: z.array(PageRouteSchema),
  components: z.array(ComponentSchema),
  layoutZones: z.array(LayoutZoneSchema),
  assets: z.array(AssetSchema),
  apiEndpoints: z.array(ApiEndpointSchema),
  globalStyles: z.string().optional(),
  cssVariables: z.record(z.string()).default({}),
  metadata: z.object({
    totalPages: z.number().int().nonnegative(),
    totalAssets: z.number().int().nonnegative(),
    totalComponents: z.number().int().nonnegative(),
    totalApiEndpoints: z.number().int().nonnegative(),
    totalLayoutZones: z.number().int().nonnegative(),
    uniqueColors: z.number().int().nonnegative(),
    uniqueFonts: z.number().int().nonnegative(),
    uniqueSpacingValues: z.number().int().nonnegative(),
    crawlDuration: z.number().positive(),
    errors: z.array(z.string()).default([]),
    warnings: z.array(z.string()).default([]),
  }),
});

export type SiteSpec = z.infer<typeof SiteSpecSchema>;

export const GenerationConfigSchema = z.object({
  targetFramework: z.enum(["nextjs-app-router", "nextjs-pages-router", "vite-react", "astro", "remix"]).default("nextjs-app-router"),
  language: z.enum(["typescript", "javascript"]).default("typescript"),
  styling: z.enum(["tailwind", "css-modules", "styled-components", "emotion", "plain-css"]).default("tailwind"),
  uiLibrary: z.enum(["none", "shadcn", "radix", "headless-ui", "chakra", "mui"]).default("none"),
  iconLibrary: z.enum(["lucide", "heroicons", "tabler", "phosphor", "feather"]).default("lucide"),
  includeTests: z.boolean().default(false),
  includeStorybook: z.boolean().default(false),
  includeE2E: z.boolean().default(false),
  apiMocking: z.enum(["msw", "nextjs-api-routes", "json-server", "none"]).default("nextjs-api-routes"),
  outputPath: z.string(),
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

export type GenerationConfig = z.infer<typeof GenerationConfigSchema>;

export const VerificationResultSchema = z.object({
  passed: z.boolean(),
  overallScore: z.number().min(0).max(1),
  visualDiffScore: z.number().min(0).max(1),
  functionalScore: z.number().min(0).max(1),
  accessibilityScore: z.number().min(0).max(1),
  performanceScore: z.number().min(0).max(1),
  screenshots: z.array(
    z.object({
      viewport: ViewportSchema,
      original: z.string(),
      generated: z.string(),
      diff: z.string().optional(),
      score: z.number().min(0).max(1),
      passed: z.boolean(),
    })
  ),
  consoleErrors: z.array(ConsoleMessageSchema),
  networkErrors: z.array(NetworkResponseSchema),
  layoutIssues: z.array(
    z.object({
      selector: z.string(),
      issue: z.string(),
      severity: z.enum(["critical", "major", "minor", "info"]),
      originalRect: RectSchema.optional(),
      generatedRect: RectSchema.optional(),
      originalStyles: ComputedStyleSchema.optional(),
      generatedStyles: ComputedStyleSchema.optional(),
    })
  ),
  missingAssets: z.array(z.string()),
  extraAssets: z.array(z.string()),
  apiMismatches: z.array(
    z.object({
      endpoint: z.string(),
      issue: z.string(),
      severity: z.enum(["critical", "major", "minor"]),
    })
  ),
  timestamp: z.string().datetime(),
  duration: z.number().positive(),
});

export type VerificationResult = z.infer<typeof VerificationResultSchema>;

export const RepairActionSchema = z.object({
  type: z.enum(["fix-code", "fix-style", "fix-asset", "fix-api", "fix-config", "rebuild-component", "rebuild-page", "rebuild-layout"]),
  target: z.string(),
  description: z.string(),
  priority: z.number().int().positive(),
  automated: z.boolean().default(true),
  patch: z.string().optional(),
  newCode: z.string().optional(),
  filePath: z.string().optional(),
});

export type RepairAction = z.infer<typeof RepairActionSchema>;

export const VerificationReportSchema = z.object({
  jobId: z.string().uuid(),
  iteration: z.number().int().positive(),
  verification: VerificationResultSchema,
  repairs: z.array(RepairActionSchema),
  appliedRepairs: z.array(RepairActionSchema),
  remainingIssues: z.array(RepairActionSchema),
  nextIterationRequired: z.boolean(),
  maxIterationsReached: z.boolean(),
});

export type VerificationReport = z.infer<typeof VerificationReportSchema>;
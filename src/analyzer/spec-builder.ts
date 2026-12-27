import * as fs from "fs/promises";
import * as path from "path";
import { v4 as uuidv4 } from "uuid";
import pino from "pino";
import { SiteSpec, PageSpec, DesignTokens, PageRoute, Component, LayoutZone, Asset, ApiEndpoint, CrawlJob } from "../types/site-spec.js";
import { FullConfig } from "../config.js";

const logger = pino({ name: "spec-builder" });

export interface SpecBuilderOptions {
  jobId: string;
  seedUrl: string;
  config: FullConfig;
  workspacePath: string;
}

export class SpecBuilder {
  private options: SpecBuilderOptions;
  private pages: PageSpec[] = [];
  private designTokens: DesignTokens | null = null;
  private routes: PageRoute[] = [];
  private components: Component[] = [];
  private layoutZones: LayoutZone[] = [];
  private assets: Asset[] = [];
  private apiEndpoints: ApiEndpoint[] = [];

  constructor(options: SpecBuilderOptions) {
    this.options = options;
  }

  addPage(page: PageSpec): void {
    this.pages.push(page);
  }

  setDesignTokens(tokens: DesignTokens): void {
    this.designTokens = tokens;
  }

  addRoutes(routes: PageRoute[]): void {
    this.routes = routes;
  }

  addComponents(components: Component[]): void {
    this.components = components;
  }

  addLayoutZones(zones: LayoutZone[]): void {
    this.layoutZones = zones;
  }

  addAssets(assets: Asset[]): void {
    this.assets = assets;
  }

  addApiEndpoints(endpoints: ApiEndpoint[]): void {
    this.apiEndpoints = endpoints;
  }

  async build(): Promise<SiteSpec> {
    if (!this.designTokens) {
      this.designTokens = {
        colors: [],
        fonts: [],
        spacing: [],
        borderRadius: [],
        shadows: [],
        breakpoints: [],
        zIndices: [],
        transitions: [],
        rawCssVariables: {},
        extractedAt: new Date().toISOString(),
        sourceUrl: this.options.seedUrl,
      };
    }

    this.designTokens.sourceUrl = this.options.seedUrl;

    const baseUrl = new URL(this.options.seedUrl).origin;
    const domain = new URL(this.options.seedUrl).hostname;

    const uniqueColors = new Set(this.designTokens.colors.map((c) => c.value)).size;
    const uniqueFonts = new Set(this.designTokens.fonts.map((f) => f.family)).size;
    const uniqueSpacingValues = new Set(this.designTokens.spacing.map((s) => `${s.value}${s.unit}`)).size;

    const globalStyles = await this.extractGlobalStyles();
    const cssVariables = this.extractCssVariables();

    const siteSpec: SiteSpec = {
      version: "1.0.0",
      jobId: this.options.jobId,
      seedUrl: this.options.seedUrl,
      baseUrl,
      domain,
      crawledAt: new Date().toISOString(),
      crawlConfig: {
        maxPages: this.options.config.maxPages,
        maxDepth: this.options.config.maxDepth,
        allowedDomains: this.options.config.allowedDomains,
      } as any,
      designTokens: this.designTokens,
      pages: this.pages.map((p) => ({
        url: p.url,
        canonicalUrl: p.canonicalUrl,
        title: p.title,
        description: p.description,
        viewport: p.viewport,
        htmlPath: p.htmlPath,
        screenshots: p.screenshots,
        assets: p.assets.map((a) => ({ ...a, mimeType: a.mimeType, size: a.size })),
        apiCalls: [],
        consoleMessages: p.consoleMessages,
        networkRequests: [],
        networkResponses: [],
        components: p.components,
        layoutZones: p.layoutZones,
        route: p.route,
        performanceMetrics: p.performanceMetrics,
        capturedAt: p.capturedAt,
        crawlDuration: p.crawlDuration || 1,
        errors: p.errors,
        warnings: p.warnings,
      })),
      routes: this.routes,
      components: this.components,
      layoutZones: this.layoutZones,
      assets: this.assets,
      apiEndpoints: this.apiEndpoints,
      globalStyles,
      cssVariables,
      metadata: {
        totalPages: this.pages.length,
        totalAssets: this.assets.length,
        totalComponents: this.components.length,
        totalApiEndpoints: this.apiEndpoints.length,
        totalLayoutZones: this.layoutZones.length,
        uniqueColors,
        uniqueFonts,
        uniqueSpacingValues,
        crawlDuration: Math.max(1, this.pages.reduce((sum, p) => sum + (p.crawlDuration || 0), 0)),
        errors: this.pages.flatMap((p) => p.errors),
        warnings: this.pages.flatMap((p) => p.warnings),
      },
    };

    await this.saveSiteSpec(siteSpec);
    return siteSpec;
  }

  private async extractGlobalStyles(): Promise<string> {
    let styles = "";
    for (const page of this.pages) {
      if (page.domTree) {
        styles += this.extractStylesFromDom(page.domTree) + "\n";
      }
    }
    return styles;
  }

  private extractStylesFromDom(node: any): string {
    let styles = "";
    if (node.computedStyles) {
      const selector = node.cssSelector || node.xpath;
      if (selector) {
        const rules: string[] = [];
        for (const [prop, value] of Object.entries(node.computedStyles)) {
          if (value && value !== "initial" && value !== "inherit" && value !== "unset") {
            rules.push(`${this.camelToKebab(prop)}: ${value};`);
          }
        }
        if (rules.length > 0) {
          styles += `${selector} { ${rules.join(" ")} }\n`;
        }
      }
    }
    if (node.children) {
      for (const child of node.children) {
        styles += this.extractStylesFromDom(child);
      }
    }
    return styles;
  }

  private camelToKebab(str: string): string {
    return str.replace(/([A-Z])/g, "-$1").toLowerCase();
  }

  private extractCssVariables(): Record<string, string> {
    const variables: Record<string, string> = {};

    for (const color of this.designTokens!.colors) {
      if (color.cssVariable) {
        variables[color.cssVariable] = color.value;
      }
    }

    for (const font of this.designTokens!.fonts) {
      if (font.cssVariable) {
        variables[font.cssVariable] = font.family;
      }
    }

    for (const spacing of this.designTokens!.spacing) {
      if (spacing.cssVariable) {
        variables[spacing.cssVariable] = `${spacing.value}${spacing.unit}`;
      }
    }

    for (const radius of this.designTokens!.borderRadius) {
      if (radius.cssVariable) {
        variables[radius.cssVariable] = radius.value;
      }
    }

    for (const shadow of this.designTokens!.shadows) {
      if (shadow.cssVariable) {
        variables[shadow.cssVariable] = shadow.value;
      }
    }

    for (const zIndex of this.designTokens!.zIndices) {
      if (zIndex.cssVariable) {
        variables[zIndex.cssVariable] = String(zIndex.value);
      }
    }

    for (const transition of this.designTokens!.transitions) {
      if (transition.cssVariable) {
        variables[transition.cssVariable] = transition.value;
      }
    }

    return variables;
  }

  private async saveSiteSpec(siteSpec: SiteSpec): Promise<void> {
    await fs.mkdir(this.options.workspacePath, { recursive: true });

    const specPath = path.join(this.options.workspacePath, "site-spec.json");
    await fs.writeFile(specPath, JSON.stringify(siteSpec, null, 1));

    logger.info({ specPath, pages: siteSpec.pages.length }, "Site spec saved");
  }

  async loadSiteSpec(): Promise<SiteSpec | null> {
    const specPath = path.join(this.options.workspacePath, "site-spec.json");
    try {
      const content = await fs.readFile(specPath, "utf-8");
      return JSON.parse(content);
    } catch {
      return null;
    }
  }
}

export function createSpecBuilder(options: SpecBuilderOptions): SpecBuilder {
  return new SpecBuilder(options);
}
import * as fs from "fs/promises";
import * as path from "path";
import { execa } from "execa";
import pino from "pino";
import { SiteSpec, PageSpec, VerificationResult, VerificationReport, RepairAction, Viewport, Rect, ComputedStyle } from "../types/site-spec.js";
import { AgentTools, createAgentTools } from "./tools.js";

const logger = pino({ name: "verifier" });

export interface VerifierOptions {
  siteSpec: SiteSpec;
  workspacePath: string;
  outputPath: string;
  port: number;
  /** When false the caller already runs the server at baseUrlOverride (or localhost:port). */
  manageServer?: boolean;
  baseUrlOverride?: string;
  config: {
    pixelmatchThreshold: number;
    maxVisualDiff: number;
    consoleErrorsAllowed: number;
    networkErrorsAllowed: number;
    viewports: Viewport[];
    captureFullPage: boolean;
    waitForNetworkIdle: boolean;
    networkIdleTimeout: number;
    compareDomStructure: boolean;
    compareComputedStyles: boolean;
    compareAccessibility: boolean;
    generateDiffImages: boolean;
    strictMode: boolean;
  };
  maxIterations: number;
}

export class Verifier {
  private options: VerifierOptions;
  private tools: AgentTools;
  private devServer: any = null;
  private baseUrl: string;

  constructor(options: VerifierOptions) {
    this.options = options;
    this.tools = createAgentTools(options.workspacePath, options.outputPath);
    this.baseUrl = options.baseUrlOverride || `http://localhost:${options.port}`;
  }

  async verify(): Promise<VerificationReport> {
    logger.info("Starting verification process");

    const ownsServer = this.options.manageServer !== false;
    if (ownsServer) {
      await this.startDevServer();
    }

    try {
      let iteration = 1;
      let nextIterationRequired = true;
      const appliedRepairs: RepairAction[] = [];
      const allRemainingIssues: RepairAction[] = [];

      while (nextIterationRequired && iteration <= this.options.maxIterations) {
        logger.info({ iteration }, "Verification iteration");

        const verification = await this.runVerification(iteration);
        const repairs = this.generateRepairs(verification);

        const { applied, remaining } = await this.applyRepairs(repairs);
        appliedRepairs.push(...applied);
        allRemainingIssues.push(...remaining);

        nextIterationRequired = !verification.passed && remaining.length > 0 && iteration < this.options.maxIterations;
        iteration++;
      }

      const finalVerification = await this.runVerification(iteration);

      return {
        jobId: this.options.siteSpec.jobId,
        iteration: iteration - 1,
        verification: finalVerification,
        repairs: this.generateRepairs(finalVerification),
        appliedRepairs,
        remainingIssues: allRemainingIssues,
        nextIterationRequired: false,
        maxIterationsReached: iteration > this.options.maxIterations,
      };
    } finally {
      if (ownsServer) await this.stopDevServer();
    }
  }

  private async startDevServer(): Promise<void> {
    logger.info("Starting Next.js dev server");

    this.devServer = execa("npm", ["run", "dev", "--", "-p", String(this.options.port)], {
      cwd: this.options.outputPath,
      stdio: ["ignore", "pipe", "pipe"],
    });

    this.devServer.stdout?.on("data", (data: Buffer) => {
      const output = data.toString();
      if (output.includes("ready") || output.includes("started server on")) {
        logger.info("Dev server ready");
      }
    });

    await this.waitForServer();
  }

  private async waitForServer(timeout = 60000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const response = await fetch(this.baseUrl);
        if (response.ok) return;
      } catch {
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("Dev server failed to start");
  }

  private async stopDevServer(): Promise<void> {
    if (this.devServer) {
      this.devServer.kill("SIGTERM");
      try {
        await this.devServer;
      } catch {
      }
    }
  }

  private async runVerification(iteration: number): Promise<VerificationResult> {
    const startTime = Date.now();
    const screenshots: VerificationResult["screenshots"] = [];
    const consoleErrors: VerificationResult["consoleErrors"] = [];
    const networkErrors: VerificationResult["networkErrors"] = [];
    const layoutIssues: VerificationResult["layoutIssues"] = [];
    const missingAssets: string[] = [];
    const extraAssets: string[] = [];
    const apiMismatches: VerificationResult["apiMismatches"] = [];

    for (const viewport of this.options.config.viewports) {
      for (const page of this.options.siteSpec.pages) {
        const result = await this.verifyPage(page, viewport, iteration);
        screenshots.push(result.screenshot);
        consoleErrors.push(...result.consoleErrors);
        networkErrors.push(...result.networkErrors);
        layoutIssues.push(...result.layoutIssues);
      }
    }

    for (const asset of this.options.siteSpec.assets) {
      if (asset.isDownloaded && asset.localPath) {
        const exists = await this.checkAssetExists(asset.localPath);
        if (!exists) missingAssets.push(asset.url);
      }
    }

    const visualDiffScore = screenshots.reduce((sum, s) => sum + s.score, 0) / (screenshots.length || 1);
    const passed = visualDiffScore >= 1 - this.options.config.maxVisualDiff &&
      consoleErrors.length <= this.options.config.consoleErrorsAllowed &&
      networkErrors.length <= this.options.config.networkErrorsAllowed &&
      layoutIssues.filter((i) => i.severity === "critical").length === 0;

    return {
      passed,
      overallScore: (visualDiffScore + (1 - consoleErrors.length / 10) + (1 - networkErrors.length / 10)) / 3,
      visualDiffScore,
      functionalScore: 1 - (consoleErrors.length + networkErrors.length) / 20,
      accessibilityScore: 1 - layoutIssues.filter((i) => i.severity === "critical" || i.severity === "major").length / 10,
      performanceScore: 1,
      screenshots,
      consoleErrors,
      networkErrors,
      layoutIssues,
      missingAssets,
      extraAssets,
      apiMismatches,
      timestamp: new Date().toISOString(),
      duration: Date.now() - startTime,
    };
  }

  private async verifyPage(page: PageSpec, viewport: Viewport, iteration: number): Promise<{
    screenshot: VerificationResult["screenshots"][0];
    consoleErrors: VerificationResult["consoleErrors"];
    networkErrors: VerificationResult["networkErrors"];
    layoutIssues: VerificationResult["layoutIssues"];
  }> {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.deviceScaleFactor,
      isMobile: viewport.isMobile,
    });
    const pageObj = await context.newPage();

    const consoleErrors: VerificationResult["consoleErrors"] = [];
    const networkErrors: VerificationResult["networkErrors"] = [];

    pageObj.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push({
          type: "error",
          text: msg.text(),
          location: msg.location(),
          timestamp: new Date().toISOString(),
        });
      }
    });

    pageObj.on("response", (response) => {
      if (response.status() >= 400) {
        networkErrors.push({
          url: response.url(),
          status: response.status(),
          statusText: response.statusText(),
          headers: response.headers(),
          contentType: response.headers()["content-type"],
          fromCache: false,
          timestamp: new Date().toISOString(),
        });
      }
    });

    const originalScreenshot = page.screenshots.find((s) => s.viewport.width === viewport.width && s.viewport.height === viewport.height);
    const generatedUrl = `${this.baseUrl}${new URL(page.url).pathname}`;

    await pageObj.goto(generatedUrl, { waitUntil: "networkidle", timeout: 30000 });

    if (this.options.config.waitForNetworkIdle) {
      await pageObj.waitForLoadState("networkidle", { timeout: this.options.config.networkIdleTimeout }).catch(() => {});
    }

    await pageObj.waitForTimeout(1000);

    const generatedScreenshotPath = path.join(this.options.workspacePath, "verification", `iter-${iteration}-${path.basename(page.url)}-${viewport.width}x${viewport.height}.png`);
    await fs.mkdir(path.dirname(generatedScreenshotPath), { recursive: true });
    await pageObj.screenshot({ path: generatedScreenshotPath, fullPage: this.options.config.captureFullPage });

    let screenshotResult: VerificationResult["screenshots"][0] = {
      viewport,
      original: "",
      generated: generatedScreenshotPath,
      score: 0,
      passed: false,
    };

    if (originalScreenshot && originalScreenshot.path) {
      const diffPath = path.join(this.options.workspacePath, "verification", `diff-iter-${iteration}-${path.basename(page.url)}-${viewport.width}x${viewport.height}.png`);
      const compareResult = await this.tools.compareScreenshots(
        originalScreenshot.path,
        generatedScreenshotPath,
        diffPath,
        this.options.config.pixelmatchThreshold
      );
      screenshotResult = {
        viewport,
        original: originalScreenshot.path,
        generated: generatedScreenshotPath,
        diff: compareResult.diffPath,
        score: compareResult.score,
        passed: compareResult.passed,
      };
    }

    const layoutIssues: VerificationResult["layoutIssues"] = [];
    if (this.options.config.compareDomStructure) {
      const domIssues = await this.compareDomStructure(pageObj, page);
      layoutIssues.push(...domIssues);
    }

    if (this.options.config.compareComputedStyles) {
      const styleIssues = await this.compareComputedStyles(pageObj, page);
      layoutIssues.push(...styleIssues);
    }

    await browser.close();

    return { screenshot: screenshotResult, consoleErrors, networkErrors, layoutIssues };
  }

  private async compareDomStructure(pageObj: any, pageSpec: PageSpec): Promise<VerificationResult["layoutIssues"]> {
    const issues: VerificationResult["layoutIssues"] = [];
    if (!pageSpec.domTree) return issues;

    try {
      const generatedTree = await pageObj.evaluate(() => {
        function serialize(node: Element, depth = 0): any {
          if (depth > 10) return null;
          const children = Array.from(node.children).map((c) => serialize(c, depth + 1)).filter(Boolean);
          return {
            tag: node.tagName.toLowerCase(),
            id: node.id || undefined,
            class: node.className || undefined,
            children,
          };
        }
        return serialize(document.body);
      });

      const originalTree = pageSpec.domTree;

      function compareTrees(orig: any, gen: any, path = "") {
        if (!orig && !gen) return;
        if (!orig) {
          issues.push({
            selector: path,
            issue: "Extra element in generated",
            severity: "minor",
          });
          return;
        }
        if (!gen) {
          issues.push({
            selector: path,
            issue: "Missing element in generated",
            severity: "major",
          });
          return;
        }
        if (orig.tag !== gen.tag) {
          issues.push({
            selector: path,
            issue: `Tag mismatch: ${orig.tag} vs ${gen.tag}`,
            severity: "major",
          });
        }
        if (orig.id && gen.id && orig.id !== gen.id) {
          issues.push({
            selector: path,
            issue: `ID mismatch: ${orig.id} vs ${gen.id}`,
            severity: "minor",
          });
        }
        const origChildren = orig.children || [];
        const genChildren = gen.children || [];
        const maxLen = Math.max(origChildren.length, genChildren.length);
        for (let i = 0; i < maxLen; i++) {
          compareTrees(origChildren[i], genChildren[i], `${path} > ${origChildren[i]?.tag || genChildren[i]?.tag}`);
        }
      }

      compareTrees(originalTree, generatedTree);
    } catch (error) {
      logger.warn({ error: String(error) }, "DOM structure comparison failed");
    }

    return issues;
  }

  private async compareComputedStyles(pageObj: any, pageSpec: PageSpec): Promise<VerificationResult["layoutIssues"]> {
    const issues: VerificationResult["layoutIssues"] = [];
    if (!pageSpec.domTree) return issues;

    try {
      const originalStyles = this.extractKeyStyles(pageSpec.domTree);
      const generatedStyles = await pageObj.evaluate(() => {
        const elements = document.querySelectorAll("*");
        const styles: Record<string, any> = {};
        elements.forEach((el, i) => {
          const computed = window.getComputedStyle(el);
          const selector = this.getCssSelector(el);
          styles[selector] = {
            display: computed.display,
            position: computed.position,
            width: computed.width,
            height: computed.height,
            margin: computed.margin,
            padding: computed.padding,
            color: computed.color,
            backgroundColor: computed.backgroundColor,
            fontSize: computed.fontSize,
            fontFamily: computed.fontFamily,
            fontWeight: computed.fontWeight,
          };
        });
        return styles;
      });

      for (const [selector, origStyle] of Object.entries(originalStyles)) {
        const genStyle = generatedStyles[selector];
        if (!genStyle) continue;

        for (const [prop, origValue] of Object.entries(origStyle)) {
          const genValue = genStyle[prop];
          if (origValue !== genValue && origValue && genValue) {
            issues.push({
              selector,
              issue: `Style mismatch ${prop}: ${origValue} vs ${genValue}`,
              severity: this.getStyleSeverity(prop),
              originalStyles: { [prop]: origValue } as ComputedStyle,
              generatedStyles: { [prop]: genValue } as ComputedStyle,
            });
          }
        }
      }
    } catch (error) {
      logger.warn({ error: String(error) }, "Style comparison failed");
    }

    return issues;
  }

  private extractKeyStyles(node: any): Record<string, Record<string, string>> {
    const styles: Record<string, Record<string, string>> = {};
    const keyProps = ["display", "position", "width", "height", "margin", "padding", "color", "backgroundColor", "fontSize", "fontFamily", "fontWeight"];

    function traverse(n: any) {
      if (n.computedStyles && n.cssSelector) {
        const extracted: Record<string, string> = {};
        for (const prop of keyProps) {
          if (n.computedStyles[prop]) {
            extracted[prop] = n.computedStyles[prop];
          }
        }
        if (Object.keys(extracted).length > 0) {
          styles[n.cssSelector] = extracted;
        }
      }
      if (n.children) {
        for (const child of n.children) {
          traverse(child);
        }
      }
    }

    traverse(node);
    return styles;
  }

  private getCssSelector(element: Element): string {
    if (element.id) return `#${element.id}`;
    const parts: string[] = [];
    let current: Element | null = element;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      let selector = current.tagName.toLowerCase();
      if (current.className) {
        const classes = current.className.trim().split(/\s+/).filter((c) => c);
        if (classes.length > 0) selector += "." + classes.join(".");
      }
      parts.unshift(selector);
      current = current.parentElement;
    }
    return parts.join(" > ");
  }

  private getStyleSeverity(prop: string): "critical" | "major" | "minor" | "info" {
    const critical = ["display", "position", "width", "height"];
    const major = ["margin", "padding", "color", "backgroundColor", "fontSize", "fontFamily"];
    if (critical.includes(prop)) return "critical";
    if (major.includes(prop)) return "major";
    return "minor";
  }

  private async checkAssetExists(localPath: string): Promise<boolean> {
    try {
      const fullPath = path.join(this.options.outputPath, "public", localPath);
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  private generateRepairs(verification: VerificationResult): RepairAction[] {
    const repairs: RepairAction[] = [];

    for (const issue of verification.layoutIssues) {
      if (issue.severity === "critical" || issue.severity === "major") {
        repairs.push({
          type: "fix-style",
          target: issue.selector,
          description: issue.issue,
          priority: issue.severity === "critical" ? 1 : 2,
          automated: true,
          filePath: this.findFileForSelector(issue.selector),
        });
      }
    }

    for (const error of verification.consoleErrors) {
      repairs.push({
        type: "fix-code",
        target: "console error",
        description: error.text,
        priority: 1,
        automated: true,
      });
    }

    for (const error of verification.networkErrors) {
      repairs.push({
        type: "fix-api",
        target: error.url,
        description: `Network error: ${error.status} ${error.statusText}`,
        priority: 2,
        automated: true,
      });
    }

    for (const asset of verification.missingAssets) {
      repairs.push({
        type: "fix-asset",
        target: asset,
        description: `Missing asset: ${asset}`,
        priority: 2,
        automated: true,
      });
    }

    for (const screenshot of verification.screenshots) {
      if (!screenshot.passed && screenshot.score < 0.95) {
        repairs.push({
          type: "fix-style",
          target: `viewport-${screenshot.viewport.width}x${screenshot.viewport.height}`,
          description: `Visual diff score ${(screenshot.score * 100).toFixed(1)}% below threshold`,
          priority: 2,
          automated: true,
        });
      }
    }

    return repairs.sort((a, b) => a.priority - b.priority);
  }

  private findFileForSelector(selector: string): string | undefined {
    if (selector.includes("header") || selector.includes("nav")) return "components/layout/Header/Header.tsx";
    if (selector.includes("footer")) return "components/layout/Footer/Footer.tsx";
    if (selector.includes("sidebar")) return "components/layout/Sidebar/Sidebar.tsx";
    if (selector.includes("button")) return "components/ui/Button/Button.tsx";
    if (selector.includes("input")) return "components/ui/Input/Input.tsx";
    if (selector.includes("card")) return "components/ui/Card/Card.tsx";
    return undefined;
  }

  private async applyRepairs(repairs: RepairAction[]): Promise<{ applied: RepairAction[]; remaining: RepairAction[] }> {
    const applied: RepairAction[] = [];
    const remaining: RepairAction[] = [];

    for (const repair of repairs) {
      if (!repair.automated) {
        remaining.push(repair);
        continue;
      }

      try {
        if (repair.patch && repair.filePath) {
          await this.tools.patchFile(repair.filePath, [{ oldStr: repair.patch.split("s/")[1].split("/")[0], newStr: repair.patch.split("s/")[1].split("/")[1] }]);
        } else if (repair.newCode && repair.filePath) {
          await this.tools.writeFile(repair.filePath, repair.newCode);
        }
        applied.push(repair);
      } catch (error) {
        logger.warn({ repair, error: String(error) }, "Failed to apply repair");
        remaining.push(repair);
      }
    }

    return { applied, remaining };
  }
}

export async function createVerifier(options: VerifierOptions): Promise<Verifier> {
  return new Verifier(options);
}
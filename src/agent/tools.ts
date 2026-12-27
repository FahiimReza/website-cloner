import * as fs from "fs/promises";
import * as path from "path";
import { execa } from "execa";
import pino from "pino";
import { SiteSpec, PageSpec, Component, DesignTokens } from "../types/site-spec.js";

const logger = pino({ name: "agent-tools" });

export interface FileOperationResult {
  success: boolean;
  path: string;
  error?: string;
}

export interface ShellResult {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ScreenshotDiffResult {
  success: boolean;
  diffPath?: string;
  score: number;
  passed: boolean;
  error?: string;
}

export class AgentTools {
  private workspaceRoot: string;
  private outputRoot: string;

  constructor(workspaceRoot: string, outputRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.outputRoot = outputRoot;
  }

  async readFile(relativePath: string): Promise<{ success: boolean; content?: string; error?: string }> {
    try {
      const fullPath = path.join(this.outputRoot, relativePath);
      const content = await fs.readFile(fullPath, "utf-8");
      return { success: true, content };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  async writeFile(relativePath: string, content: string): Promise<FileOperationResult> {
    try {
      const fullPath = path.join(this.outputRoot, relativePath);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, content, "utf-8");
      return { success: true, path: relativePath };
    } catch (error) {
      return { success: false, path: relativePath, error: String(error) };
    }
  }

  async patchFile(relativePath: string, patches: Array<{ oldStr: string; newStr: string }>): Promise<FileOperationResult> {
    try {
      const fullPath = path.join(this.outputRoot, relativePath);
      let content = await fs.readFile(fullPath, "utf-8");

      for (const { oldStr, newStr } of patches) {
        if (!content.includes(oldStr)) {
          return { success: false, path: relativePath, error: `Pattern not found: ${oldStr.slice(0, 100)}` };
        }
        content = content.replace(oldStr, newStr);
      }

      await fs.writeFile(fullPath, content, "utf-8");
      return { success: true, path: relativePath };
    } catch (error) {
      return { success: false, path: relativePath, error: String(error) };
    }
  }

  async listFiles(dir: string, pattern?: string): Promise<{ success: boolean; files?: string[]; error?: string }> {
    try {
      const fullPath = path.join(this.outputRoot, dir);
      const entries = await fs.readdir(fullPath, { withFileTypes: true, recursive: true });

      let files = entries
        .filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name).replace(fullPath + path.sep, ""));

      if (pattern) {
        const regex = new RegExp(pattern);
        files = files.filter((f) => regex.test(f));
      }

      return { success: true, files };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  async runShell(command: string, args: string[], options?: { cwd?: string; timeout?: number }): Promise<ShellResult> {
    try {
      const cwd = options?.cwd ? path.join(this.outputRoot, options.cwd) : this.outputRoot;
      const result = await execa(command, args, {
        cwd,
        timeout: options?.timeout || 120000,
        reject: false,
      });

      return {
        success: result.exitCode === 0,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode ?? 0,
      };
    } catch (error) {
      return {
        success: false,
        stdout: "",
        stderr: String(error),
        exitCode: -1,
      };
    }
  }

  async runNpmScript(script: string, options?: { cwd?: string }): Promise<ShellResult> {
    return this.runShell("npm", ["run", script], options);
  }

  async runNextBuild(): Promise<ShellResult> {
    return this.runNpmScript("build");
  }

  async runNextDev(port = 3000): Promise<ShellResult> {
    return this.runShell("npm", ["run", "dev", "--", "-p", String(port)], { timeout: 30000 });
  }

  async captureScreenshot(url: string, viewport: { width: number; height: number }, outputPath: string): Promise<ScreenshotDiffResult> {
    try {
      const { chromium } = await import("playwright");
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage({
        viewport: { width: viewport.width, height: viewport.height },
      });

      await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
      await page.waitForTimeout(1000);
      await page.screenshot({ path: outputPath, fullPage: true });

      await browser.close();

      return { success: true, score: 1, passed: true };
    } catch (error) {
      return { success: false, score: 0, passed: false, error: String(error) };
    }
  }

  async compareScreenshots(originalPath: string, generatedPath: string, diffPath: string, threshold = 0.1): Promise<ScreenshotDiffResult> {
    try {
      const { PNG } = await import("pngjs");
      const pixelmatch = (await import("pixelmatch")).default;

      const originalBuffer = await fs.readFile(originalPath);
      const generatedBuffer = await fs.readFile(generatedPath);

      const img1 = PNG.sync.read(originalBuffer);
      const img2 = PNG.sync.read(generatedBuffer);

      const width = Math.max(img1.width, img2.width);
      const height = Math.max(img1.height, img2.height);

      const diff = new PNG({ width, height });

      const numDiffPixels = pixelmatch(
        img1.data,
        img2.data,
        diff.data,
        width,
        height,
        { threshold, includeAA: true }
      );

      const totalPixels = width * height;
      const score = 1 - numDiffPixels / totalPixels;

      await fs.writeFile(diffPath, PNG.sync.write(diff));

      return {
        success: true,
        diffPath,
        score,
        passed: score >= 1 - threshold,
      };
    } catch (error) {
      return { success: false, score: 0, passed: false, error: String(error) };
    }
  }

  async getSiteSpec(): Promise<SiteSpec | null> {
    try {
      const specPath = path.join(this.workspaceRoot, "spec", "site-spec.json");
      const content = await fs.readFile(specPath, "utf-8");
      return JSON.parse(content);
    } catch {
      return null;
    }
  }

  async getPageSpecs(): Promise<PageSpec[]> {
    const spec = await this.getSiteSpec();
    return spec?.pages || [];
  }

  async getDesignTokens(): Promise<DesignTokens | null> {
    const spec = await this.getSiteSpec();
    return spec?.designTokens || null;
  }

  async getComponents(): Promise<Component[]> {
    const spec = await this.getSiteSpec();
    return spec?.components || [];
  }

  async getApiEndpoints() {
    const spec = await this.getSiteSpec();
    return spec?.apiEndpoints || [];
  }

  async getRoutes() {
    const spec = await this.getSiteSpec();
    return spec?.routes || [];
  }

  async getAssets() {
    const spec = await this.getSiteSpec();
    return spec?.assets || [];
  }

  async getLayoutZones() {
    const spec = await this.getSiteSpec();
    return spec?.layoutZones || [];
  }
}

export function createAgentTools(workspaceRoot: string, outputRoot: string): AgentTools {
  return new AgentTools(workspaceRoot, outputRoot);
}

export const toolDefinitions = [
  {
    name: "read_file",
    description: "Read a file from the generated project",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path from project root" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: "Write a file to the generated project",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path from project root" },
        content: { type: "string", description: "File content" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "patch_file",
    description: "Apply patches to an existing file",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path from project root" },
        patches: {
          type: "array",
          items: {
            type: "object",
            properties: {
              oldStr: { type: "string" },
              newStr: { type: "string" },
            },
            required: ["oldStr", "newStr"],
          },
        },
      },
      required: ["path", "patches"],
    },
  },
  {
    name: "list_files",
    description: "List files in the generated project",
    parameters: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Directory to list" },
        pattern: { type: "string", description: "Optional regex pattern" },
      },
      required: ["dir"],
    },
  },
  {
    name: "run_shell",
    description: "Run a shell command in the project directory",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        cwd: { type: "string" },
        timeout: { type: "number" },
      },
      required: ["command", "args"],
    },
  },
  {
    name: "run_npm_script",
    description: "Run an npm script",
    parameters: {
      type: "object",
      properties: {
        script: { type: "string" },
        cwd: { type: "string" },
      },
      required: ["script"],
    },
  },
  {
    name: "capture_screenshot",
    description: "Capture a screenshot of a URL",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        viewport: {
          type: "object",
          properties: {
            width: { type: "number" },
            height: { type: "number" },
          },
          required: ["width", "height"],
        },
        outputPath: { type: "string" },
      },
      required: ["url", "viewport", "outputPath"],
    },
  },
  {
    name: "compare_screenshots",
    description: "Compare two screenshots using pixelmatch",
    parameters: {
      type: "object",
      properties: {
        originalPath: { type: "string" },
        generatedPath: { type: "string" },
        diffPath: { type: "string" },
        threshold: { type: "number" },
      },
      required: ["originalPath", "generatedPath", "diffPath"],
    },
  },
  {
    name: "get_site_spec",
    description: "Get the full site specification",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_page_specs",
    description: "Get all page specifications",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_design_tokens",
    description: "Get extracted design tokens",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_components",
    description: "Get identified components",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_api_endpoints",
    description: "Get intercepted API endpoints",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_routes",
    description: "Get routing graph",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_assets",
    description: "Get asset manifest",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_layout_zones",
    description: "Get layout zones",
    parameters: { type: "object", properties: {} },
  },
];
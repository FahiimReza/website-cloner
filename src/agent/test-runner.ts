import * as fs from "fs/promises";
import * as path from "path";
import * as net from "net";
import { spawn, ChildProcess, SpawnOptions } from "child_process";
import pino from "pino";
import { Verifier, createVerifier } from "./verifier.js";
import type { SiteSpec } from "../types/site-spec.js";

const logger = pino({ name: "test-runner" });

export interface TestRunnerOptions {
  cloneWorkspace: string;
  appPath: string;
  verificationPath: string;
  port?: number;
  skipInstall?: boolean;
  skipBuild?: boolean;
  installTimeoutMs?: number;
  buildTimeoutMs?: number;
  startupTimeoutMs?: number;
  testTimeoutMs?: number;
}

export interface TestRunResult {
  success: boolean;
  port: number;
  buildLog: string;
  serverLog: string;
  verificationReport?: string;
  error?: string;
}

function findFreePort(startPort = 3000, maxPort = 9999): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const tryPort = () => {
      if (port > maxPort) {
        reject(new Error(`No free port found in range ${startPort}-${maxPort}`));
        return;
      }
      const server = net.createServer();
      server.once("error", () => {
        port++;
        tryPort();
      });
      server.once("listening", () => {
        server.close(() => resolve(port));
      });
      server.listen(port);
    };
    tryPort();
  });
}

function runCommand(
  command: string,
  args: string[],
  options: SpawnOptions,
  logFile: string,
  timeoutMs: number
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let killed = false;

    const child = spawn(command, args, options);

    const timeout = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(" ")}`));
    }, timeoutMs);

    child.stdout?.on("data", (data) => {
      const chunk = data.toString();
      stdout += chunk;
      fs.appendFile(logFile, chunk).catch(() => {});
    });

    child.stderr?.on("data", (data) => {
      const chunk = data.toString();
      stderr += chunk;
      fs.appendFile(logFile, chunk).catch(() => {});
    });

    child.on("close", (code) => {
      clearTimeout(timeout);
      if (killed) return;
      resolve({ exitCode: code ?? 0, stdout, stderr });
    });

    child.on("error", (err) => {
      clearTimeout(timeout);
      if (killed) return;
      reject(err);
    });
  });
}

export class TestRunner {
  private options: TestRunnerOptions;
  private serverProcess: ChildProcess | null = null;
  private buildLogPath: string;
  private serverLogPath: string;

  constructor(options: TestRunnerOptions) {
    this.options = {
      installTimeoutMs: 180000,
      buildTimeoutMs: 180000,
      startupTimeoutMs: 60000,
      testTimeoutMs: 120000,
      ...options,
    };
    this.buildLogPath = path.join(this.options.verificationPath, "build.log");
    this.serverLogPath = path.join(this.options.verificationPath, "server.log");
  }

  async run(): Promise<TestRunResult> {
    await fs.mkdir(this.options.verificationPath, { recursive: true });
    await fs.writeFile(this.buildLogPath, "");
    await fs.writeFile(this.serverLogPath, "");

    const port = this.options.port || (await findFreePort());

    try {
      logger.info({ port }, "Starting test run");

      if (!this.options.skipInstall) await this.runNpmInstall(port);
      if (!this.options.skipBuild) await this.runNpmBuild(port);

      const serverUrl = await this.startDevServer(port);

      const verificationResult = await this.runVerification(serverUrl, port);

      return {
        success: verificationResult.success,
        port,
        buildLog: await fs.readFile(this.buildLogPath, "utf-8"),
        serverLog: await fs.readFile(this.serverLogPath, "utf-8"),
        verificationReport: verificationResult.reportPath,
        error: verificationResult.error,
      };
    } catch (error) {
      return {
        success: false,
        port,
        buildLog: await fs.readFile(this.buildLogPath, "utf-8").catch(() => ""),
        serverLog: await fs.readFile(this.serverLogPath, "utf-8").catch(() => ""),
        error: String(error),
      };
    } finally {
      await this.cleanup();
    }
  }

  private async runNpmInstall(port: number): Promise<void> {
    logger.info("Running npm install");
    const result = await runCommand(
      "npm",
      ["install"],
      { cwd: this.options.appPath, stdio: ["ignore", "pipe", "pipe"] },
      this.buildLogPath,
      this.options.installTimeoutMs!
    );

    if (result.exitCode !== 0) {
      throw new Error(`npm install failed with exit code ${result.exitCode}`);
    }
    logger.info("npm install completed");
  }

  private async runNpmBuild(port: number): Promise<void> {
    logger.info("Running npm run build");
    const result = await runCommand(
      "npm",
      ["run", "build"],
      { cwd: this.options.appPath, stdio: ["ignore", "pipe", "pipe"] },
      this.buildLogPath,
      this.options.buildTimeoutMs!
    );

    if (result.exitCode !== 0) {
      throw new Error(`npm run build failed with exit code ${result.exitCode}`);
    }
    logger.info("npm run build completed");
  }

  private async startDevServer(port: number): Promise<string> {
    logger.info({ port }, "Starting dev server");

    const serverUrl = `http://127.0.0.1:${port}`;
    await fs.appendFile(this.serverLogPath, `\n=== starting next dev on ${port} ===\n`);

    this.serverProcess = spawn("npm", ["run", "dev", "--", "-p", String(port)], {
      cwd: this.options.appPath,
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
      shell: true,
    });

    this.serverProcess.stdout?.on("data", (d: Buffer) => fs.appendFile(this.serverLogPath, d.toString()).catch(() => {}));
    this.serverProcess.stderr?.on("data", (d: Buffer) => fs.appendFile(this.serverLogPath, d.toString()).catch(() => {}));

    let exited = false;
    this.serverProcess.on("exit", () => { exited = true; });

    const deadline = Date.now() + this.options.startupTimeoutMs!;
    let lastError = "no response";
    while (Date.now() < deadline) {
      if (exited) {
        const log = await fs.readFile(this.serverLogPath, "utf-8").catch(() => "");
        throw new Error(`Server process exited before becoming ready:\n${log.slice(-1500)}`);
      }
      try {
        const res = await fetch(serverUrl, { signal: AbortSignal.timeout(3000) });
        if (res.status < 500) {
          logger.info({ serverUrl }, "Dev server responding");
          return serverUrl;
        }
        lastError = `HTTP ${res.status}`;
      } catch (error) {
        lastError = String(error);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`Server startup timed out after ${this.options.startupTimeoutMs}ms (${lastError})`);
  }

  private async runVerification(serverUrl: string, port: number): Promise<{ success: boolean; reportPath?: string; error?: string }> {
    logger.info("Running verification");

    const reportPath = path.join(this.options.verificationPath, "verification-report.json");

    try {
      const specPath = path.join(this.options.cloneWorkspace, "spec", "site-spec.json");
      const specContent = await fs.readFile(specPath, "utf-8");
      const siteSpec = JSON.parse(specContent) as SiteSpec;

      const verifier = await createVerifier({
        siteSpec,
        workspacePath: this.options.cloneWorkspace,
        outputPath: this.options.appPath,
        port,
        manageServer: false,
        baseUrlOverride: serverUrl,
        config: {
          pixelmatchThreshold: 0.1,
          maxVisualDiff: 0.05,
          consoleErrorsAllowed: 0,
          networkErrorsAllowed: 0,
          viewports: [
            { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false, isLandscape: false },
            { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true, isLandscape: false },
          ],
          captureFullPage: true,
          waitForNetworkIdle: true,
          networkIdleTimeout: 5000,
          compareDomStructure: true,
          compareComputedStyles: true,
          compareAccessibility: true,
          generateDiffImages: true,
          strictMode: false,
        },
        maxIterations: 3,
      });

      const report = await verifier.verify();
      await fs.writeFile(reportPath, JSON.stringify(report, null, 2));

      return { success: report.verification.passed, reportPath };
    } catch (error) {
      const errorMsg = String(error);
      logger.error({ error: errorMsg }, "Verification failed");
      return { success: false, error: errorMsg };
    }
  }

  private async cleanup(): Promise<void> {
    if (this.serverProcess && !this.serverProcess.killed) {
      logger.info("Terminating dev server process");
      this.serverProcess.kill("SIGTERM");

      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          if (!this.serverProcess?.killed) {
            this.serverProcess?.kill("SIGKILL");
          }
          resolve();
        }, 5000);

        this.serverProcess?.on("exit", () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
  }
}

export async function createTestRunner(options: TestRunnerOptions): Promise<TestRunner> {
  return new TestRunner(options);
}
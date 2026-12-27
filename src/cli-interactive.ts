import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { WorkspaceInfo } from "./workspace/manager.js";
import { SiteEstimate } from "./crawler/site-estimate.js";
import { CloneRequest, CloneResult, VerifyRequest } from "./cli-options.js";

export interface InteractiveActions {
  workspaceRoot: string;
  clone(req: CloneRequest): Promise<CloneResult>;
  listClones(): Promise<WorkspaceInfo[]>;
  runClone(id: string, port?: number): Promise<void>;
  verifyClone(id: string, opts: VerifyRequest): Promise<void>;
  estimateSite(url: string): Promise<SiteEstimate>;
  pruneClones(opts: { olderThanDays: number; keepLatest: number; deleteFailed: boolean }): Promise<{ removed: string[]; freedBytes: number }>;
}

type Rl = readline.Interface;

const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string, text: string): string => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (t: string) => paint("1", t);
const dim = (t: string) => paint("2", t);
const cyan = (t: string) => paint("36", t);
const green = (t: string) => paint("32", t);
const yellow = (t: string) => paint("33", t);
const red = (t: string) => paint("31", t);

/** Thrown when stdin reaches EOF (or Ctrl+C closes the interface). */
export class InteractiveExit extends Error {
  constructor() {
    super("input closed");
    this.name = "InteractiveExit";
  }
}

/**
 * Buffered line reader on top of readline. Unlike rl.question it never drops
 * piped/queued lines: every "line" event is buffered and next() drains in order.
 */
export class LineQueue {
  private lines: string[] = [];
  private waiters: Array<(line: string | null) => void> = [];
  private closed = false;

  constructor(rl: Rl) {
    rl.on("line", (line) => {
      const waiter = this.waiters.shift();
      if (waiter) waiter(line);
      else this.lines.push(line);
    });
    rl.on("close", () => {
      this.closed = true;
      while (this.waiters.length) this.waiters.shift()!(null);
    });
  }

  async next(): Promise<string> {
    if (this.lines.length) return this.lines.shift()!;
    if (this.closed) throw new InteractiveExit();
    const line = await new Promise<string | null>((resolve) => this.waiters.push(resolve));
    if (line === null) throw new InteractiveExit();
    return line;
  }
}

export function createLineQueue(rl: Rl): LineQueue {
  return new LineQueue(rl);
}

export function normalizeSeedUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("URL is empty");
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function validateSeedUrl(raw: string): string {
  const url = normalizeSeedUrl(raw);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Only http:// and https:// URLs can be cloned (got ${parsed.protocol})`);
  }
  return parsed.href;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(iso?: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "-" : d.toISOString().slice(0, 16).replace("T", " ");
}

async function ask(q: LineQueue, question: string): Promise<string> {
  output.write(question);
  return (await q.next()).trim();
}

async function askDefault(q: LineQueue, label: string, def: string): Promise<string> {
  const answer = await ask(q, `${label} ${dim(`[${def}]`)}: `);
  return answer || def;
}

async function askYesNo(q: LineQueue, label: string, def: boolean): Promise<boolean> {
  const hint = def ? "Y/n" : "y/N";
  const answer = (await ask(q, `${label} ${dim(`[${hint}]`)}: `)).toLowerCase();
  if (!answer) return def;
  return answer === "y" || answer === "yes";
}

async function askInt(q: LineQueue, label: string, def: number, min = 1): Promise<number> {
  const answer = await askDefault(q, label, String(def));
  const n = parseInt(answer, 10);
  if (!Number.isFinite(n) || n < min) {
    console.log(yellow(`  need a whole number >= ${min}; using ${def}`));
    return def;
  }
  return n;
}

export function printEstimate(est: SiteEstimate, preview = 20): void {
  console.log(
    `  estimate: ${bold(`~${est.estimatedPages} pages`)}  ` +
      dim(`(sitemap ${est.sitemapUrls.length} url(s) in ${est.sitemapFiles.length} file(s), homepage links ${est.homepageLinks.length})`)
  );
  if (est.notes.length) console.log(dim(`  notes: ${est.notes.join("; ")}`));
  const previewCount = Math.min(preview, est.candidates.length);
  if (previewCount > 0) {
    console.log(dim(`  first ${previewCount} candidate page(s):`));
    for (let i = 0; i < previewCount; i++) {
      console.log(`    ${String(i + 1).padStart(3)}. ${est.candidates[i]}`);
    }
    if (est.candidates.length > previewCount) {
      console.log(dim(`    ... ${est.candidates.length - previewCount} more`));
    }
  }
}

function printWorkspaceTable(infos: WorkspaceInfo[], startIndex = 1): void {
  for (let i = 0; i < infos.length; i++) {
    const w = infos[i];
    const idx = String(startIndex + i).padStart(2);
    const status = w.status === "completed" ? green(w.status.padEnd(10)) : w.status === "failed" ? red(w.status.padEnd(10)) : yellow(w.status.padEnd(10));
    const pages = w.pages !== undefined ? `${String(w.pages).padStart(4)} pg` : "     - ";
    const run = w.runnable ? green("runnable") : dim("no snapshot");
    console.log(`  ${idx}) ${bold(w.id)}`);
    console.log(`      ${status}  ${pages}  ${formatBytes(w.sizeBytes).padStart(8)}  ${formatDate(w.createdAt)}  ${run}`);
    console.log(`      ${dim(w.seedUrl)}${w.error ? red(`  (${w.error})`) : ""}`);
  }
}

/**
 * Prompt for a workspace from a numbered list. Accepts a list number, full id,
 * or any unique id prefix/substring. Returns null when there is nothing to pick
 * or the user cancels.
 */
export async function pickWorkspace(
  q: LineQueue,
  infos: WorkspaceInfo[],
  title: string,
  opts: { runnableOnly?: boolean; allowCancel?: boolean } = {}
): Promise<WorkspaceInfo | null> {
  const list = opts.runnableOnly ? infos.filter((w) => w.runnable) : infos;
  if (list.length === 0) {
    console.log(yellow(opts.runnableOnly ? "  no runnable clones yet (run a clone with the mirror engine first)" : "  no clones yet"));
    return null;
  }
  console.log(`\n${bold(title)}`);
  printWorkspaceTable(list);
  if (opts.allowCancel) console.log(dim("  c) cancel"));
  for (let attempt = 0; attempt < 5; attempt++) {
    const answer = await ask(q, `Select number or id ${dim(list.length === 1 ? "[1]" : "")}: `);
    if (answer.toLowerCase() === "c" || answer.toLowerCase() === "cancel") return null;
    if (!answer && list.length === 1) return list[0];
    if (/^\d+$/.test(answer)) {
      const i = parseInt(answer, 10);
      if (i >= 1 && i <= list.length) return list[i - 1];
    }
    if (answer) {
      const lower = answer.toLowerCase();
      const exact = list.find((w) => w.id.toLowerCase() === lower);
      if (exact) return exact;
      const prefix = list.filter((w) => w.id.toLowerCase().startsWith(lower));
      if (prefix.length === 1) return prefix[0];
      const contains = list.filter((w) => w.id.toLowerCase().includes(lower));
      if (contains.length === 1) return contains[0];
    }
    console.log(yellow("  not a valid selection — enter a listed number or a unique id."));
  }
  return null;
}

async function cloneWizard(q: LineQueue, actions: InteractiveActions): Promise<void> {
  console.log(`\n${bold("Clone a site")}`);
  let url: string;
  try {
    url = validateSeedUrl(await ask(q, "Site URL: "));
  } catch (err) {
    if (err instanceof InteractiveExit) throw err;
    console.log(red(`  ${err instanceof Error ? err.message : String(err)}`));
    return;
  }

  console.log(dim("\n  probing site size (robots.txt, sitemap, homepage links)..."));
  let estimate: SiteEstimate | null = null;
  try {
    estimate = await actions.estimateSite(url);
    printEstimate(estimate);
  } catch (err) {
    console.log(yellow(`  estimate unavailable: ${err instanceof Error ? err.message : String(err)}`));
  }

  console.log(`\n${bold("How much of the site?")}`);
  console.log(`  1) Full site — all discoverable pages (safety cap 2000)`);
  console.log(`  2) First N pages`);
  console.log(`  3) Page range (e.g. 11-30 from the candidate list above)`);
  console.log(`  4) Only paths matching (regex/substring, comma-separated)`);
  console.log(`  0) Back`);
  const scope = await ask(q, `Scope ${dim("[1]")}: `);
  const scopeChoice = scope || "1";

  const req: CloneRequest = {
    url,
    engine: "mirror",
    testRun: true,
    viewports: "desktop,mobile,tablet",
  };
  let scopeLabel = "";
  if (scopeChoice === "0") return;
  if (scopeChoice === "1") {
    req.full = true;
    scopeLabel = "full site";
    if (estimate && estimate.estimatedPages > 0) {
      const defaultCap = Math.min(2000, Math.max(20, estimate.estimatedPages + 10));
      const cap = await askInt(q, "  page cap", defaultCap, 1);
      req.maxPages = String(cap);
      scopeLabel = `full site (cap ${cap})`;
      if (estimate.estimatedPages > cap) {
        console.log(yellow(`  note: estimate is ${estimate.estimatedPages}; cap of ${cap} will only cover part of it.`));
      }
    }
  } else if (scopeChoice === "2") {
    const suggested = estimate ? Math.min(estimate.estimatedPages, 25) || 25 : 25;
    const n = await askInt(q, "  number of pages", suggested, 1);
    req.pages = `first:${n}`;
    scopeLabel = `first ${n} page(s)`;
  } else if (scopeChoice === "3") {
    const total = estimate?.candidates.length || 0;
    if (total === 0) {
      console.log(yellow("  no candidate list available (no sitemap/homepage links). use 'first N' or paths instead."));
      return;
    }
    const start = await askInt(q, `  start page (1-${total})`, 1, 1);
    const end = await askInt(q, `  end page (${start}-${total})`, Math.min(total, start + 19), start);
    if (end < start) {
      console.log(red("  end is before start"));
      return;
    }
    if (end > total) {
      console.log(yellow(`  candidate list only has ${total} page(s); clamping end to ${total}`));
    }
    req.pages = `${start}-${Math.min(end, total)}`;
    scopeLabel = `pages ${start}-${Math.min(end, total)}`;
  } else if (scopeChoice === "4") {
    const filter = await ask(q, "  path filters (e.g. /about,/admission): ");
    if (!filter) return;
    req.pages = filter;
    scopeLabel = `paths: ${filter}`;
  } else {
    console.log(red("  unknown choice"));
    return;
  }

  const defaultDepth = req.full ? 50 : req.pages && /^\d+-\d+$/.test(req.pages) ? 50 : 3;
  req.maxDepth = String(await askInt(q, "  max link depth", defaultDepth, 1));
  req.viewports = await askDefault(q, "  viewports (desktop,mobile,tablet)", req.viewports!);
  req.concurrency = await askDefault(q, "  parallel browser tabs", "3");
  const verify = await askYesNo(q, "  verify + repair against original screenshots after cloning?", true);
  req.testRun = verify;

  console.log(`\n${bold("Ready to clone")}`);
  console.log(`  url:         ${url}`);
  console.log(`  scope:       ${scopeLabel}`);
  console.log(`  depth:       ${req.maxDepth}`);
  console.log(`  viewports:   ${req.viewports}`);
  console.log(`  concurrency: ${req.concurrency}`);
  console.log(`  verify:      ${verify ? "yes" : "no"}`);
  const go = await askYesNo(q, "  start?", true);
  if (!go) {
    console.log(dim("  cancelled"));
    return;
  }

  const result = await actions.clone(req);
  if (!result.ok) return;

  const runNow = await askYesNo(q, "  run it now (serve locally)?", true);
  if (runNow) {
    await actions.runClone(result.cloneId);
  }
}

async function runPicker(q: LineQueue, actions: InteractiveActions): Promise<void> {
  const infos = await actions.listClones();
  const picked = await pickWorkspace(q, infos, "Run a clone (serve locally)", { runnableOnly: true, allowCancel: true });
  if (!picked) return;
  const portAnswer = await ask(q, `Port ${dim("[auto]")}: `);
  let port: number | undefined;
  if (portAnswer) {
    const n = parseInt(portAnswer, 10);
    if (Number.isFinite(n) && n > 0 && n < 65536) port = n;
    else console.log(yellow("  invalid port; using auto"));
  }
  console.log(dim("  starting server — Ctrl+C to stop"));
  await actions.runClone(picked.id, port);
}

async function verifyPicker(q: LineQueue, actions: InteractiveActions): Promise<void> {
  const infos = await actions.listClones();
  const picked = await pickWorkspace(q, infos, "Verify a clone", { allowCancel: true });
  if (!picked) return;
  const viewport = await ask(q, `Viewports ${dim("[all captured]")} (e.g. mobile or desktop,tablet): `);
  const failFast = await askYesNo(q, "  fail fast (stop at first failing route, skip repair)?", false);
  await actions.verifyClone(picked.id, { viewport: viewport || undefined, failFast });
}

async function listClonesAction(actions: InteractiveActions): Promise<void> {
  const infos = await actions.listClones();
  console.log(`\n${bold("Clones")}  ${dim(actions.workspaceRoot)}`);
  if (infos.length === 0) {
    console.log(yellow("  no clones yet"));
    return;
  }
  printWorkspaceTable(infos);
}

async function estimateAction(q: LineQueue, actions: InteractiveActions): Promise<void> {
  console.log(`\n${bold("Estimate a site")}`);
  let url: string;
  try {
    url = validateSeedUrl(await ask(q, "Site URL: "));
  } catch (err) {
    if (err instanceof InteractiveExit) throw err;
    console.log(red(`  ${err instanceof Error ? err.message : String(err)}`));
    return;
  }
  console.log(dim("  probing..."));
  try {
    const est = await actions.estimateSite(url);
    printEstimate(est, 40);
  } catch (err) {
    console.log(red(`  ${err instanceof Error ? err.message : String(err)}`));
  }
}

async function pruneAction(q: LineQueue, actions: InteractiveActions): Promise<void> {
  console.log(`\n${bold("Prune clones")}`);
  const olderThanDays = await askInt(q, "  remove clones older than (days)", 7, 1);
  const keepLatest = await askInt(q, "  always keep newest N", 0, 0);
  const includeFailed = await askYesNo(q, "  also remove failed/incomplete clones (even if newer)?", false);
  const go = await askYesNo(q, `  delete matching clones in ${actions.workspaceRoot}?`, false);
  if (!go) {
    console.log(dim("  cancelled"));
    return;
  }
  const result = await actions.pruneClones({ olderThanDays, keepLatest, deleteFailed: includeFailed });
  console.log(`  removed ${result.removed.length} workspace(s), freed ${formatBytes(result.freedBytes)}`);
  for (const id of result.removed) console.log(`    - ${id}`);
}

function printMenu(actions: InteractiveActions): void {
  console.log("");
  console.log(bold("  SITE CLONER"));
  console.log(dim(`  workspace: ${actions.workspaceRoot}`));
  console.log("  ────────────────────────────────────────────");
  console.log("  1) Clone a site");
  console.log("  2) Run a clone (serve locally)");
  console.log("  3) Verify a clone");
  console.log("  4) List clones");
  console.log("  5) Estimate a site (no clone)");
  console.log("  6) Prune clones");
  console.log("  0) Exit");
}

/**
 * Interactive main menu. Loops until exit, EOF or Ctrl+C; every action returns here.
 * `rl` is created and closed here so callers just await the menu.
 */
export async function startInteractiveMenu(actions: InteractiveActions): Promise<void> {
  const rl = readline.createInterface({ input, output });
  const q = new LineQueue(rl);
  const close = () => {
    try {
      rl.close();
    } catch {
      // already closed
    }
  };
  process.once("SIGINT", () => {
    close();
    process.exit(0);
  });
  try {
    while (true) {
      printMenu(actions);
      const choice = await ask(q, `\n  select ${dim(">")} `);
      try {
        switch (choice) {
          case "1":
            await cloneWizard(q, actions);
            break;
          case "2":
            await runPicker(q, actions);
            break;
          case "3":
            await verifyPicker(q, actions);
            break;
          case "4":
            await listClonesAction(actions);
            break;
          case "5":
            await estimateAction(q, actions);
            break;
          case "6":
            await pruneAction(q, actions);
            break;
          case "0":
          case "q":
          case "exit":
            close();
            return;
          case "":
            break;
          default:
            console.log(yellow(`  unknown option "${choice}"`));
        }
      } catch (err) {
        if (err instanceof InteractiveExit) throw err;
        console.log(red(`  ${err instanceof Error ? err.message : String(err)}`));
      }
    }
  } catch (err) {
    if (err instanceof InteractiveExit) {
      close();
      return;
    }
    close();
    throw err;
  }
}

export { red, green, yellow, cyan, dim, bold };

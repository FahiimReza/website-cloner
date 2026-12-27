import * as fs from "fs/promises";
import * as path from "path";

/**
 * Parse custom property declarations. :root blocks win; other scopes are a fallback.
 */
export function parseCssVariables(css: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const rootBlocks: string[] = [];
  const rootRe = /:root\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rootRe.exec(css)) !== null) rootBlocks.push(m[1]);

  const collect = (text: string) => {
    const varRe = /--([a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);?/g;
    let vm: RegExpExecArray | null;
    while ((vm = varRe.exec(text)) !== null) {
      const name = vm[1].trim();
      const value = vm[2].replace(/!important\s*$/i, "").trim();
      if (name && value && value.length < 400) vars[name] = value;
    }
  };

  if (rootBlocks.length > 0) {
    for (const block of rootBlocks) collect(block);
  }
  // Pick up definitions outside :root too, without clobbering root values.
  const stripped = css.replace(rootRe, "");
  const rest: Record<string, string> = {};
  const before = { ...vars };
  collect(stripped);
  for (const [k, v] of Object.entries(vars)) {
    if (!(k in before)) rest[k] = v;
  }
  // keep original root-defined entries first
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(before)) result[k] = v;
  for (const [k, v] of Object.entries(rest)) if (!(k in result)) result[k] = v;
  return result;
}

async function walkCss(dir: string, out: string[]): Promise<void> {
  let entries: import("fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkCss(full, out);
    else if (entry.name.toLowerCase().endsWith(".css")) out.push(full);
  }
}

export async function harvestCssVariablesFromDir(rootDir: string): Promise<Record<string, string>> {
  const files: string[] = [];
  await walkCss(rootDir, files);
  const merged: Record<string, string> = {};
  for (const file of files.sort()) {
    try {
      const css = await fs.readFile(file, "utf-8");
      Object.assign(merged, parseCssVariables(css));
    } catch {
      // unreadable css skipped
    }
  }
  return merged;
}

export async function fetchCssTexts(urls: string[], userAgent: string, timeoutMs = 10000, maxFiles = 20): Promise<string> {
  const unique = Array.from(new Set(urls.filter((u) => /^https?:\/\//i.test(u)))).slice(0, maxFiles);
  const texts = await Promise.all(
    unique.map(async (url) => {
      try {
        const res = await fetch(url, {
          headers: { "User-Agent": userAgent, Accept: "text/css,*/*;q=0.1" },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "follow",
        });
        if (!res.ok) return "";
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct && !ct.includes("css") && !ct.includes("text/plain")) return "";
        return await res.text();
      } catch {
        return "";
      }
    })
  );
  return texts.filter(Boolean).join("\n");
}

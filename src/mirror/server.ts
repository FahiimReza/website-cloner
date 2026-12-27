import * as http from "http";
import * as fs from "fs/promises";
import * as fsSync from "fs";
import * as path from "path";
import * as net from "net";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
  ".bin": "application/octet-stream",
};

export interface StaticServerOptions {
  rootDir: string;
  port?: number;
  host?: string;
}

export interface StaticServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export function findFreePort(startPort = 3000, maxPort = 9999): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const tryPort = () => {
      if (port > maxPort) {
        reject(new Error(`No free port in ${startPort}-${maxPort}`));
        return;
      }
      const srv = net.createServer();
      srv.once("error", () => {
        port++;
        tryPort();
      });
      srv.once("listening", () => {
        srv.close(() => resolve(port));
      });
      srv.listen(port, "127.0.0.1");
    };
    tryPort();
  });
}

function safeJoin(root: string, relative: string): string | null {
  const normalized = path.posix.normalize("/" + relative.replace(/\\/g, "/")).slice(1);
  const full = path.resolve(root, normalized);
  const rootResolved = path.resolve(root);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) return null;
  return full;
}

export async function startStaticServer(options: StaticServerOptions): Promise<StaticServerHandle> {
  const rootDir = path.resolve(options.rootDir);
  const host = options.host || "127.0.0.1";
  const port = options.port ?? (await findFreePort());

  let routes: Record<string, { file: string }> = {};
  try {
    routes = JSON.parse(await fs.readFile(path.join(rootDir, "routes.json"), "utf-8"));
  } catch {
    routes = {};
  }

  let apiRoutes: Record<string, string> = {};
  try {
    apiRoutes = JSON.parse(await fs.readFile(path.join(rootDir, "api-routes.json"), "utf-8"));
  } catch {
    apiRoutes = {};
  }

  const sendFile = async (res: http.ServerResponse, filePath: string, method: string, extraHeaders: Record<string, string> = {}) => {
    const stat = await fs.stat(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] || "application/octet-stream",
      "content-length": stat.size,
      "cache-control": "no-cache",
      ...extraHeaders,
    });
    if (method === "HEAD") {
      res.end();
      return;
    }
    fsSync.createReadStream(filePath).pipe(res);
  };

  // Docker/static hosts not involved: this mirrors how Next/Astro/etc. resolve clean URLs locally.
  const resolveHtmlRoute = (pathname: string): { file: string; kind: string } | null => {
    const clean = pathname.replace(/\/+$/, "") || "/";
    const variants = [
      pathname,
      clean,
      `${clean}/`,
      `${clean}.html`,
      clean === "/" ? "/index.html" : `${clean}/index.html`,
    ];
    for (const v of variants) {
      if (routes[v]?.file) return { file: routes[v].file, kind: "exact" };
    }
    return null;
  };

  const resolveCatchAll = (pathname: string): { file: string; kind: string } | null => {
    // Longest crawled section prefix wins (e.g. /blog/post-1 -> /blog).
    const clean = pathname.replace(/\/+$/, "") || "/";
    const normalizedRoutes = Object.keys(routes)
      .filter((k) => k !== "*")
      .map((k) => ({
        key: k,
        prefix: (k.replace(/\/index\.html$/i, "").replace(/\.html$/i, "").replace(/\/+$/, "") || "/"),
      }))
      .filter((r) => r.prefix !== "/");
    const candidates = normalizedRoutes
      .filter((r) => clean === r.prefix || clean.startsWith(r.prefix + "/"))
      .sort((a, b) => b.prefix.length - a.prefix.length);
    if (candidates.length > 0) {
      const winner = candidates[0];
      return { file: routes[winner.key].file, kind: "prefix" };
    }
    // SPA shell explicitly recorded by the mirror builder, then root.
    if (routes["*"]?.file) return { file: routes["*"].file, kind: "spa-shell" };
    if (routes["/"]?.file) return { file: routes["/"].file, kind: "spa-shell" };
    return null;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      const urlObj = new URL(req.url || "/", `http://${host}:${port}`);
      let pathname = decodeURIComponent(urlObj.pathname);

      // Captured XHR/fetch responses: exact method+path+query first, then method+path,
      // then legacy GET-style keys from snapshots built before method-keyed routes.
      const apiFile =
        apiRoutes[`${method} ${pathname}${urlObj.search}`] ||
        apiRoutes[`${method} ${pathname}`] ||
        (method === "GET" || method === "HEAD"
          ? apiRoutes[pathname + urlObj.search] || apiRoutes[pathname]
          : undefined);
      if (apiFile) {
        const target = safeJoin(rootDir, apiFile);
        if (target && fsSync.existsSync(target)) {
          // Drain the request body so keep-alive connections stay usable for form posts.
          req.resume();
          await sendFile(res, target, method, { "x-mirror-api": "static" });
          return;
        }
      }
      if (method !== "GET" && method !== "HEAD") {
        req.resume();
        res.writeHead(405, { "content-type": "text/plain" });
        res.end("method not allowed");
        return;
      }

      // Route table from the snapshot: exact, clean URL, .html, /index.html.
      const htmlRoute = resolveHtmlRoute(pathname);
      if (htmlRoute) {
        const target = safeJoin(rootDir, htmlRoute.file);
        if (target && fsSync.existsSync(target)) {
          await sendFile(res, target, method);
          return;
        }
      }

      const candidate = safeJoin(rootDir, pathname);
      if (!candidate) {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("forbidden");
        return;
      }
      if (fsSync.existsSync(candidate)) {
        const st = await fs.stat(candidate);
        if (st.isDirectory()) {
          const idx = path.join(candidate, "index.html");
          if (fsSync.existsSync(idx)) {
            await sendFile(res, idx, method);
            return;
          }
        } else {
          await sendFile(res, candidate, method);
          return;
        }
      }
      if (fsSync.existsSync(candidate + ".html")) {
        await sendFile(res, candidate + ".html", method);
        return;
      }

      // Dynamic / un-crawled route fallback for navigations: nearest section page, then SPA shell.
      const accept = String(req.headers.accept || "");
      if (accept.includes("text/html")) {
        const fallbackRoute = resolveCatchAll(pathname);
        if (fallbackRoute) {
          const fallback = safeJoin(rootDir, fallbackRoute.file);
          if (fallback && fsSync.existsSync(fallback)) {
            await sendFile(res, fallback, method, { "x-mirror-fallback": fallbackRoute.kind });
            return;
          }
        }
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    } catch (error) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  return {
    port,
    url: `http://${host}:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

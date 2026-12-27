import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), process.env.FIXTURE_DIR || "fixture");
const port = parseInt(process.env.PORT || "4310", 10);
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

http
  .createServer((req, res) => {
    let urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (urlPath === "/api/greeting" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "hello" }));
      return;
    }
    if (urlPath === "/api/submit" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        let ok = false;
        try {
          ok = JSON.parse(body).name === "fixture";
        } catch {
          ok = false;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok, received: body }));
      });
      return;
    }
    if (urlPath === "/") urlPath = "/index.html";
    let file = path.join(root, urlPath);
    if (!fs.existsSync(file) && fs.existsSync(path.join(root, urlPath + ".html"))) {
      file = path.join(root, urlPath + ".html");
    }
    if (!fs.existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, "127.0.0.1", () => console.log(`fixture on http://127.0.0.1:${port}`));

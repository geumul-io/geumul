// Serves a folder of releases the way GitHub serves geumul's, so install.sh
// and `geumul update` can be tried without publishing anything:
//
//   <dir>/v0.1.0/geumul-linux-x64.tar.gz, checksums.txt, …   one folder per tag
//
//   GET /releases/latest                    302 to /releases/tag/<the highest vX.Y.Z folder>
//   GET /releases/download/<tag>/<file>     the file
//
//   node scripts/serve-release.mjs <dir> [port]
//   then: GEUMUL_DOWNLOAD_BASE=http://127.0.0.1:<port>/releases bash install.sh
//
// It listens on 127.0.0.1 only.

import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import console from "node:console";
import { pathToFileURL, URL } from "node:url";

const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;

function newest(dir) {
  const tags = readdirSync(dir).filter((t) => STABLE.test(t) && statSync(path.join(dir, t)).isDirectory());
  tags.sort((a, b) => {
    const x = STABLE.exec(a).slice(1).map(Number);
    const y = STABLE.exec(b).slice(1).map(Number);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  return tags.at(-1);
}

/** Starts the server; resolves to { url, port, close }. */
export function serveReleases(dir, port = 0) {
  const root = path.resolve(dir);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] === "releases" && parts[1] === "latest" && parts.length === 2) {
      const tag = newest(root);
      if (!tag) return void res.writeHead(404).end("no releases");
      return void res.writeHead(302, { location: `/releases/tag/${tag}` }).end();
    }
    if (parts[0] === "releases" && parts[1] === "tag" && parts.length === 3) return void res.writeHead(200).end(parts[2]);
    if (parts[0] === "releases" && parts[1] === "download" && parts.length === 4 && !parts.slice(2).some((p) => p.startsWith(".") || p.includes("/"))) {
      const file = path.join(root, parts[2], parts[3]);
      if (existsSync(file) && statSync(file).isFile()) {
        res.writeHead(200, { "content-length": statSync(file).size, "content-type": "application/octet-stream" });
        return void createReadStream(file).pipe(res);
      }
    }
    res.writeHead(404).end("not found");
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const p = server.address().port;
      resolve({ url: `http://127.0.0.1:${p}/releases`, port: p, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [dir, port] = process.argv.slice(2);
  if (!dir) {
    console.error("usage: node scripts/serve-release.mjs <dir> [port]");
    process.exit(2);
  }
  const s = await serveReleases(dir, Number(port ?? 0));
  console.log(s.url);
  console.error(`[serve-release] ${path.resolve(dir)} at ${s.url}; latest is ${newest(path.resolve(dir)) ?? "(none)"}`);
}

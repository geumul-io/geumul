// `npm run dev:mock`: the Vite dev server answers the API itself.
//
// A middleware hands each /api request to handleMock as a fetch Request and
// writes its Response back; a null (a route the mock doesn't know) goes on to
// the proxy, so it reaches `geumul app` if one is running. The live socket's
// upgrade is taken here before the proxy sees it.

import { createReadStream, existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import type { Plugin } from "vite";
import { WebSocketServer } from "ws";
import { handleMock } from "./handlers.ts";
import { mockSocket } from "./socket.ts";

/** The request as a fetch Request, body and all. */
async function toRequest(req: IncomingMessage): Promise<Request> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const chunks: Buffer[] = [];
  if (req.method !== "GET" && req.method !== "HEAD") for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  return new Request(url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
}

async function send(res: ServerResponse, response: Response) {
  res.statusCode = response.status;
  response.headers.forEach((v, k) => res.setHeader(k, v));
  res.end(Buffer.from(await response.arrayBuffer()));
}

/** The sample models `npm run samples` builds from their sculta scripts (web/samples/samples.ts). */
const BUILT = fileURLToPath(new URL("../../../.cache/samples/", import.meta.url));

export function geumulMock(): Plugin {
  return {
    name: "geumul-mock",
    configureServer(server) {
      // the built samples, at /mock/samples/<name>.glb: gitignored, and only ever served in mock mode
      server.middlewares.use("/mock/samples", (req, res) => {
        const name = (req.url ?? "").split("?")[0].replace(/^\//, "");
        const file = join(BUILT, name);
        if (!/^[a-z0-9-]+\.glb$/.test(name) || !existsSync(file)) {
          res.statusCode = 404;
          res.setHeader("content-type", "text/plain");
          res.end(`${name} isn't built: npm run samples (it needs sculta: geumul install --sculta)\n`);
          return;
        }
        res.setHeader("content-type", "model/gltf-binary");
        createReadStream(file).pipe(res);
      });
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith("/api/") || req.url.startsWith("/api/live")) return next();
        toRequest(req)
          .then(handleMock)
          .then((response) => (response ? send(res, response) : next()))
          .catch((e: Error) => {
            server.config.logger.error(`[mock] ${req.method} ${req.url}: ${e.stack ?? e.message}`);
            res.statusCode = 500;
            res.end(JSON.stringify({ error: e.message }));
          });
      });

      const wss = new WebSocketServer({ noServer: true });
      // Before Vite's own listeners (the proxy's among them), so the proxy never takes /api/live.
      server.httpServer?.prependListener("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (new URL(req.url ?? "/", "http://x").pathname !== "/api/live") return;
        // claimed: the proxy's own listener must leave it alone
        (req as IncomingMessage & { url: string }).url = "/__geumul_mock_live__";
        wss.handleUpgrade(req, socket, head, (ws) => {
          const live = mockSocket((frame) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(frame)));
          ws.on("message", (data) => live.receive(String(data)));
          ws.on("close", () => live.close());
        });
      });
      server.config.logger.info("  [mock] /api and /api/live come from web/src/mocks (GEUMUL_UI_MOCK=1)");
    },
  };
}

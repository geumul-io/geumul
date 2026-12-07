// Renders the whole app at a path, as the browser would, with the server
// faked: a live socket that opens at once (or never) and answers `watch` from
// a set of scenes, and /api answered from a list of projects. Or, with
// `mock: true`, on dev:mock's stories: /api and the socket answered by
// web/src/mocks, as `npm run dev:mock` answers them.

import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import { Providers } from "@/app";
import type { ScenePush } from "@/scene/live.ts";
import { readScene } from "@/scene/validate.ts";
import type { Project } from "@/lib/api";
import { resetAssetCache, type ApiAsset } from "@/lib/assets";
import { handleMock, mockSocket, resetMock } from "@/mocks";
import { routes } from "@/routes";

export function project(slug: string, extra: Partial<Project> = {}): Project {
  return { slug, name: slug, path: `/work/${slug}`, addedAt: "2026-12-05T00:00:00Z", missing: false, scenes: [], shots: {}, edited: {}, room: null, ...extra };
}

/** A scene as the server would push it, read from the file's text. */
export function scenePush(project: string, scene: string, text: string, extra: Partial<ScenePush> = {}): ScenePush {
  const read = readScene(text);
  return {
    type: "scene",
    project,
    scene,
    file: `scenes/${scene}.scene.json`,
    version: 1,
    data: read.scene,
    raw: read.raw,
    warnings: read.problems.filter((p) => p.level === "warn"),
    errors: read.problems.filter((p) => p.level === "error").map((p) => `scenes/${scene}.scene.json ${p.path}: ${p.message}`),
    files: {},
    changed: [],
    log: [],
    ...extra,
  };
}

export interface FakeServer {
  /** Every message the page sent, parsed. */
  sent: Record<string, unknown>[];
  /** Sends a message to the page. */
  push: (message: unknown) => void;
  /** Every scene write the page posted: the URL and the body. */
  writes: { url: string; body: unknown }[];
}

function fakeSocket(online: boolean, scenes: Record<string, ScenePush>, server: FakeServer) {
  return () => {
    const socket = {
      onopen: null,
      onclose: null,
      onmessage: null,
      readyState: 0,
      close() {},
      send(data: string) {
        const m = JSON.parse(data);
        server.sent.push(m);
        if (m.type === "watch") {
          const push = scenes[`${m.project}/${m.scene}`];
          queueMicrotask(() =>
            server.push(push ?? { type: "scene-missing", project: m.project, scene: m.scene, error: `no scene "${m.scene}" in ${m.project}` }),
          );
        }
      },
    } as unknown as WebSocket & { readyState: number };
    server.push = (message) => socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
    queueMicrotask(() => {
      if (online) {
        socket.readyState = 1;
        socket.onopen?.(new Event("open"));
      } else socket.onclose?.(new CloseEvent("close"));
    });
    return socket;
  };
}

const noCustomTheme = async () => null;

/** The mock's socket, behind a WebSocket's face. */
function mockedSocket(server: FakeServer) {
  return () => {
    const socket = {
      onopen: null,
      onclose: null,
      onmessage: null,
      readyState: 0,
      close() {
        live.close();
      },
      send(data: string) {
        server.sent.push(JSON.parse(data));
        live.receive(data);
      },
    } as unknown as WebSocket & { readyState: number };
    server.push = (message) => socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
    // frames the mock sends before the page is listening wait for it
    const early: unknown[] = [];
    const live = mockSocket((f) => (socket.readyState === 1 ? server.push(f) : early.push(f)));
    queueMicrotask(() => {
      socket.readyState = 1;
      socket.onopen?.(new Event("open"));
      for (const f of early.splice(0)) server.push(f);
    });
    return socket;
  };
}

export function renderApp(
  path: string,
  {
    projects = [] as Project[],
    online = true,
    scenes = {} as Record<string, ScenePush>,
    assets = {} as Record<string, ApiAsset[]>,
    mock = false,
  } = {},
) {
  const server: FakeServer = { sent: [], push: () => {}, writes: [] };
  resetAssetCache();
  if (mock) {
    resetMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/set") && init?.method === "POST") server.writes.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return (await handleMock(new Request(new URL(String(url), "http://localhost"), init))) ?? new Response(null, { status: 404 });
      }),
    );
  } else vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/projects") return new Response(JSON.stringify({ projects }), { headers: { "content-type": "application/json" } });
      const list = String(url).match(/^\/api\/projects\/([^/]+)\/assets$/);
      if (list) return new Response(JSON.stringify({ assets: assets[decodeURIComponent(list[1])] ?? [], offset: 0 }), { headers: { "content-type": "application/json" } });
      // an asset's history: v1 up to its head, each by the same hand, the head's note on the head alone
      const hist = String(url).match(/^\/api\/projects\/([^/]+)\/assets\/([^/]+)\/versions$/);
      const owner = hist && (assets[decodeURIComponent(hist[1])] ?? []).find((x) => x.id === decodeURIComponent(hist[2]));
      if (hist && owner) {
        const versions = Array.from({ length: owner.head.v }, (_, i) => ({
          ...owner.head, v: i + 1, hash: `${i + 1}`.padEnd(64, "0"), note: i + 1 === owner.head.v ? owner.head.note : undefined,
          present: true, url: `/api/projects/${hist[1]}/assets/${owner.id}/v/${i + 1}`,
        }));
        return new Response(JSON.stringify({ asset: owner, versions }), { headers: { "content-type": "application/json" } });
      }
      if (String(url).endsWith("/set") && init?.method === "POST") {
        server.writes.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ changes: [], warnings: [] }), { headers: { "content-type": "application/json" } });
      }
      return new Response(null, { status: 404 });
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const connect = mock ? mockedSocket(server) : fakeSocket(online, scenes, server);
  return {
    router,
    server,
    ...render(
      <Providers connect={connect} loadCustomTheme={noCustomTheme}>
        <RouterProvider router={router} />
      </Providers>,
    ),
  };
}

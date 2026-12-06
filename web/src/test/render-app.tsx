// Renders the whole app at a path, as the browser would, with the server
// faked: a live socket that opens at once (or never) and answers `watch` from
// a set of scenes, and /api answered from a list of projects.

import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import { Providers } from "@/app";
import type { ScenePush } from "@scene/live.ts";
import { readScene } from "@scene/validate.ts";
import type { InboxItem, Project } from "@/lib/api";
import { routes } from "@/routes";

export function project(slug: string, extra: Partial<Project> = {}): Project {
  return { slug, name: slug, path: `/work/${slug}`, addedAt: "2026-12-05T00:00:00Z", missing: false, scenes: [], ...extra };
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
  /** Every inbox answer the page posted: the URL and the body. */
  answers: { url: string; body: unknown }[];
}

/** An ask as the server lists it. */
export function inboxItem(project: string, scene: string, extra: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "7f3c2a1b",
    project,
    scene,
    file: `scenes/${scene}.scene.json`,
    mode: "pick",
    ask: "4 variants, waiting for your pick",
    who: "coder",
    askedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    round: 1,
    variants: ["A", "B", "C", "D"],
    state: "waiting",
    ...extra,
  };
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

export function renderApp(
  path: string,
  { projects = [] as Project[], online = true, scenes = {} as Record<string, ScenePush>, inbox = [] as InboxItem[] } = {},
) {
  const server: FakeServer = { sent: [], push: () => {}, writes: [], answers: [] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/projects") return new Response(JSON.stringify({ projects }), { headers: { "content-type": "application/json" } });
      if (String(url) === "/api/inbox") return new Response(JSON.stringify({ items: inbox }), { headers: { "content-type": "application/json" } });
      if (String(url).endsWith("/answer") && init?.method === "POST") {
        server.answers.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ item: {} }), { headers: { "content-type": "application/json" } });
      }
      if (String(url).endsWith("/set") && init?.method === "POST") {
        server.writes.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ changes: [], warnings: [] }), { headers: { "content-type": "application/json" } });
      }
      return new Response(null, { status: 404 });
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const connect = fakeSocket(online, scenes, server);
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

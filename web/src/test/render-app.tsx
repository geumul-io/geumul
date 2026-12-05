// Renders the whole app at a path, as the browser would, with the server
// faked: a live socket that opens at once (or never), and /api answered from
// a list of projects.

import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";
import { Providers } from "@/app";
import type { Project } from "@/lib/api";
import { routes } from "@/routes";

export function project(slug: string, extra: Partial<Project> = {}): Project {
  return { slug, name: slug, path: `/work/${slug}`, addedAt: "2026-12-05T00:00:00Z", missing: false, scenes: [], ...extra };
}

function fakeSocket(online: boolean) {
  return () => {
    const socket = { onopen: null, onclose: null, close() {} } as unknown as WebSocket;
    queueMicrotask(() => {
      if (online) socket.onopen?.(new Event("open"));
      else socket.onclose?.(new CloseEvent("close"));
    });
    return socket;
  };
}

const noCustomTheme = async () => null;

export function renderApp(path: string, { projects = [] as Project[], online = true } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      String(url) === "/api/projects"
        ? new Response(JSON.stringify({ projects }), { headers: { "content-type": "application/json" } })
        : new Response(null, { status: 404 }),
    ),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const connect = fakeSocket(online);
  return {
    router,
    ...render(
      <Providers connect={connect} loadCustomTheme={noCustomTheme}>
        <RouterProvider router={router} />
      </Providers>,
    ),
  };
}

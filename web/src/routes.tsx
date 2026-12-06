import type { RouteObject } from "react-router";
import { AppShell } from "@/components/app-shell";
import { HomePage } from "@/routes/home";
import { NotFoundPage } from "@/routes/not-found";
import { LibraryPage } from "@/routes/library";
import { HistoryPage } from "@/routes/placeholders";

// The studio (and three.js with it) loads only when a studio page opens.
const studio = () => import("@/routes/studio").then((m) => ({ Component: m.StudioPage }));
const viewer = () => import("@/viewer/viewer-page").then((m) => ({ Component: m.ViewerPage }));

/** Every page is a real path. The shell is drawn once, around all of them. */
export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "studio/:project/:scene", lazy: studio },
      { path: "studio/:project/:scene/:mode", lazy: studio },
      { path: "view/:project", lazy: viewer },
      { path: "library", element: <LibraryPage /> },
      { path: "history", element: <HistoryPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

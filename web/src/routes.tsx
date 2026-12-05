import type { RouteObject } from "react-router";
import { AppShell } from "@/components/app-shell";
import { HomePage } from "@/routes/home";
import { NotFoundPage } from "@/routes/not-found";
import { HistoryPage, LibraryPage } from "@/routes/placeholders";

// The studio (and three.js with it) loads only when a studio page opens.
const studio = () => import("@/routes/studio").then((m) => ({ Component: m.StudioPage }));

/** Every page is a real path. The shell is drawn once, around all of them. */
export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "studio/:project/:scene", lazy: studio },
      { path: "studio/:project/:scene/:mode", lazy: studio },
      { path: "library", element: <LibraryPage /> },
      { path: "history", element: <HistoryPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

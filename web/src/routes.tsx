import { Navigate, type RouteObject } from "react-router";
import { AppShell } from "@/components/app-shell";
import { HomePage } from "@/routes/home";
import { NotFoundPage } from "@/routes/not-found";
import { LibraryPage } from "@/routes/library";
import { ActivityPage, ProjectPage } from "@/routes/project";
import { RefPage } from "@/routes/ref";

// The studio (and three.js with it) loads only when a studio page opens.
const studio = () => import("@/routes/studio").then((m) => ({ Component: m.StudioPage }));
const viewer = () => import("@/viewer/viewer-page").then((m) => ({ Component: m.ViewerPage }));
// A picture for the backlinks discussion, outside geumul's shell (see the file).
const myceliumMock = () => import("@/routes/mycelium-mock").then((m) => ({ Component: m.MyceliumMockPage }));
const panesMock = () => import("@/routes/panes-prototype").then((m) => ({ Component: m.PanesPrototypePage }));
const threadsMock = () => import("@/routes/threads-prototype").then((m) => ({ Component: m.ThreadsPrototypePage }));
const roomsMock = () => import("@/routes/rooms-prototype").then((m) => ({ Component: m.RoomsPrototypePage }));

/** Every page is a real path. The shell is drawn once, around all of them. */
export const routes: RouteObject[] = [
  { path: "prototype/mycelium", lazy: myceliumMock },
  { path: "prototype/rooms", lazy: roomsMock },
  { path: "prototype/panes", lazy: panesMock },
  { path: "prototype/threads", lazy: threadsMock },
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "studio/:project/:scene", lazy: studio },
      { path: "view/:project", lazy: viewer },
      { path: "library", element: <LibraryPage /> },
      { path: "activity", element: <ActivityPage /> },
      // the old History page, folded into Activity
      { path: "history", element: <Navigate to="/activity" replace /> },
      { path: "p/:place", element: <ProjectPage /> },
      { path: "p/:place/:view", element: <ProjectPage /> },
      // a geumul reference, as a link in a Mycelium message opens it: the whole rest of the
      // path, since the browser hands it over with its "/" decoded (shelf%2Fscene%2Fdesk)
      { path: "a/*", element: <RefPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

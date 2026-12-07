import { Navigate, type RouteObject } from "react-router";
import { AppShell } from "@/components/app-shell";
import { HomePage } from "@/routes/home";
import { NotFoundPage } from "@/routes/not-found";
import { LibraryPage } from "@/routes/library";
import { ActivityPage, ProjectPage } from "@/routes/project";
import { RefPage } from "@/routes/ref";
import { SettingsScreen } from "@/routes/settings";

// The studio (and three.js with it) loads only when a studio page opens.
const studio = () => import("@/routes/studio").then((m) => ({ Component: m.StudioPage }));
const viewer = () => import("@/viewer/viewer-page").then((m) => ({ Component: m.ViewerPage }));
// A picture for the backlinks discussion, outside geumul's shell (see the file).
// A picture of folders in the Library, for the plan on the board (see the file).
const libraryFoldersMock = () => import("@/routes/library-folders-mock").then((m) => ({ Component: m.LibraryFoldersMockPage }));
const myceliumMock = () => import("@/routes/mycelium-mock").then((m) => ({ Component: m.MyceliumMockPage }));

/** Every page is a real path. The shell is drawn once, around all of them. */
export const routes: RouteObject[] = [
  { path: "prototype/mycelium", lazy: myceliumMock },
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "studio/:project/:scene", lazy: studio },
      { path: "view/:project", lazy: viewer },
      { path: "library", element: <LibraryPage /> },
      { path: "prototype/library-folders", lazy: libraryFoldersMock },
      { path: "activity", element: <ActivityPage /> },
      { path: "settings", element: <Navigate to="/settings/keys" replace /> },
      { path: "settings/:page", element: <SettingsScreen /> },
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

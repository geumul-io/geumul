// A project's page: the views under its row in the rail. Its Home (what's
// been going on in it: every change, as a feed), its Library (the gallery, in
// this project), its Scenes and its Shots. A project is a folder; the Library
// at /library is the same gallery across all of them, and /activity the same
// feed.

import { CheckoutsNotice } from "@/components/checkouts-notice";
import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Clapperboard, Film } from "lucide-react";
import { ActivityFeed } from "@/components/activity-feed";
import { NoAssets } from "@/components/asset-gallery";
import { folderLink, ProjectLibrary } from "@/components/library-folders";
import { VIEW_LABELS } from "@/components/projects-sidebar";
import { SceneList } from "@/components/scene-list";
import { EmptyState } from "@/components/empty-state";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { useActivity } from "@/lib/activity";
import { useAssets, type Asset } from "@/lib/asset-model";
import { PROJECT_VIEWS, projectPath, studioPath, type ProjectView } from "@/lib/paths";
import { usePlaces, type Place } from "@/lib/places";
import { NotFoundPage } from "@/routes/not-found";

export function ProjectPage() {
  const { place: slug = "", view: rawView } = useParams();
  const view = (rawView ?? "home") as ProjectView;
  const { places, assets } = usePlaces();
  const { loading, errors } = useAssets();
  const place = places.find((p) => p.place === slug);
  const own = useMemo(() => assets.filter((a) => a.place === slug), [assets, slug]);
  const projects = useMemo(() => [slug], [slug]);
  const activity = useActivity(projects, headsOf(own));

  if (!PROJECT_VIEWS.includes(view)) return <NotFoundPage />;
  if (!place) return loading ? null : <NotFoundPage />;

  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>
          <Link to={projectPath(place.place)} className="hover:underline">
            {place.name}
          </Link>
          <span className="text-muted-foreground">/ {VIEW_LABELS[view]}</span>
          {view === "library" && <FolderCrumbs />}
        </Crumb>
      </ShellSlot>
      {(view === "home" || view === "scenes") && <CheckoutsNotice project={place.place} />}
      {view === "library" && <ProjectLibrary place={place} assets={assets} places={places} loading={loading} errors={errors} />}
      {view === "scenes" && <Scenes place={place} />}
      {view === "shots" && <Shots place={place} />}
      {view === "home" &&
        (activity.events === undefined ? null : (
          <ActivityFeed
            events={activity.events}
            assets={own}
            where={place.name}
            older={activity.more}
            loadingOlder={activity.loadingMore}
            empty={loading ? null : <NoAssets errors={[...errors, ...(activity.error ? [activity.error] : [])]} where={place.name} />}
          />
        ))}
    </>
  );
}

/** The folder open in the Library, each part a link: models / furniture. */
function FolderCrumbs() {
  const [params] = useSearchParams();
  const parts = (params.get("in") ?? "").split("/").filter(Boolean);
  return parts.map((p, i) => (
    <span key={i} className="text-muted-foreground">
      {" / "}
      <Link to={folderLink(parts.slice(0, i + 1).join("/"))} className="hover:underline">
        {p}
      </Link>
    </span>
  ));
}

function Scenes({ place }: { place: Place }) {
  const scenes = place.project.scenes;
  if (scenes.length === 0)
    return (
      <EmptyState
        icon={Clapperboard}
        className="h-full"
        title={`No scenes in ${place.name}`}
        description={<>A scene is a <code className="font-mono">scenes/*.json</code> file in the project.</>}
      />
    );
  return <SceneList project={place.place} names={scenes} />;
}

function Shots({ place }: { place: Place }) {
  const shots = Object.entries(place.project.shots ?? {}).flatMap(([scene, list]) => list.map((shot) => ({ scene, ...shot })));
  if (shots.length === 0)
    return <EmptyState icon={Film} className="h-full" title={`No shots in ${place.name}`} description="A shot is a camera move over a scene." />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <ul className="flex flex-col gap-2">
        {shots.map((s) => (
          <li key={`${s.scene}/${s.name}`}>
            <Link
              to={`${studioPath(place.place, s.scene)}?shot=${encodeURIComponent(s.name)}`}
              className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 transition-colors hover:border-border2"
            >
              <Film className="size-4 flex-shrink-0 text-muted-foreground" strokeWidth={1.8} />
              <span className="text-label text-text">{s.name}</span>
              <span className="text-micro text-muted-foreground">in {s.scene}</span>
              <span className="ml-auto tabular text-micro text-faint">{s.duration} s</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Changes when a version comes in, so the feed asks again. */
function headsOf(assets: Asset[]): string {
  // a move or rename is news too: the path is part of it
  return assets.map((a) => `${a.place}/${a.id}@${a.head.v}:${a.path}`).join(" ");
}

/** Everything that's happened, across every project. */
export function ActivityPage() {
  const { places, assets } = usePlaces();
  const projects = useMemo(() => places.map((p) => p.place), [places]);
  const activity = useActivity(projects, headsOf(assets));
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>Activity</Crumb>
      </ShellSlot>
      {activity.events && <ActivityFeed events={activity.events} assets={assets} older={activity.more} loadingOlder={activity.loadingMore} />}
    </>
  );
}

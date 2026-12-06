// A project's page: the views under its row in the rail. Its Home (what's
// been going on in it: every change, as a feed), its Library (the gallery, in
// this project), its Scenes and its Shots. A project is a folder; the Library
// at /library is the same gallery across all of them, and /activity the same
// feed.

import { useMemo } from "react";
import { Link, useParams } from "react-router";
import { Clapperboard, Film, Play } from "lucide-react";
import { ActivityFeed } from "@/components/activity-feed";
import { AssetGallery, NoAssets } from "@/components/asset-gallery";
import { VIEW_LABELS } from "@/components/projects-sidebar";
import { EmptyState } from "@/components/empty-state";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { useActivity } from "@/lib/activity";
import { useAssets, type Asset } from "@/lib/asset-model";
import { PROJECT_VIEWS, projectPath, studioPath, type ProjectView } from "@/lib/paths";
import { usePlaces, type Place } from "@/lib/places";
import { hasShots, SHOT } from "@/motion/data";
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
        </Crumb>
      </ShellSlot>
      {view === "library" && (
        <AssetGallery
          assets={assets}
          places={places}
          where={{ project: place.place }}
          loading={loading}
          empty={<NoAssets errors={errors} where={place.name} />}
        />
      )}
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
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
        {scenes.map((s) => (
          <li key={s}>
            <Link
              to={studioPath(place.place, s)}
              className="flex h-full items-center gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5 transition-colors hover:border-border2"
            >
              <Clapperboard className="size-4 flex-shrink-0 text-muted-foreground" strokeWidth={1.8} />
              <span className="min-w-0 flex-1 truncate text-label text-text">{s}</span>
              {hasShots(s) && (
                <span className="flex items-center gap-0.5 rounded bg-accent-soft px-1 text-[11px] text-accent">
                  <Play className="size-2.5 fill-current" />1 shot
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Shots({ place }: { place: Place }) {
  const scenes = place.project.scenes.filter(hasShots);
  if (scenes.length === 0)
    return <EmptyState icon={Film} className="h-full" title={`No shots in ${place.name}`} description="A shot is a camera move over a scene, made in the motion studio." />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <ul className="flex flex-col gap-2">
        {scenes.map((s) => (
          <li key={s}>
            <Link
              to={`${studioPath(place.place, s)}?shot=${SHOT.id}`}
              className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 transition-colors hover:border-border2"
            >
              <Film className="size-4 flex-shrink-0 text-muted-foreground" strokeWidth={1.8} />
              <span className="text-label text-text">
                {SHOT.id} {SHOT.name}
              </span>
              <span className="text-micro text-muted-foreground">in {s}</span>
              <span className="ml-auto tabular text-micro text-faint">
                {SHOT.duration} s · {SHOT.fps} fps
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Changes when a version comes in, so the feed asks again. */
function headsOf(assets: Asset[]): string {
  return assets.map((a) => `${a.place}/${a.id}@${a.head.v}`).join(" ");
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

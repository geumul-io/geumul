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
import { Button } from "@/components/ui/button";
import { eventsFromAssets, type ActivityEvent } from "@/lib/activity";
import { useAssets } from "@/lib/asset-model";
import { sampleActivity } from "@/mock/catalog";
import { PROJECT_VIEWS, projectPath, studioPath, type ProjectView } from "@/lib/paths";
import { usePlaces, type Place } from "@/lib/places";
import { cn } from "@/lib/utils";
import { hasShots, SHOT } from "@/motion/data";
import { NotFoundPage } from "@/routes/not-found";

/** The sample data's switch, in the title bar of the pages that show assets. */
export function SampleToggle({ sample, setSample }: { sample: boolean; setSample: (on: boolean) => void }) {
  return (
    <>
      {sample && (
        <span className="rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 font-mono text-micro text-yellow">prototype · sample data</span>
      )}
      <Button variant="outline" size="xs" aria-pressed={sample} onClick={() => setSample(!sample)} className={cn(sample && "border-accent bg-accent-soft text-text")}>
        Sample data
      </Button>
    </>
  );
}

export function ProjectPage() {
  const { place: slug = "", view: rawView } = useParams();
  const view = (rawView ?? "home") as ProjectView;
  const { places, assets } = usePlaces();
  const { loading, errors, sample, setSample } = useAssets();
  const place = places.find((p) => p.place === slug);
  const own = useMemo(() => assets.filter((a) => a.place === slug), [assets, slug]);
  const events = useMemo(() => withSample(eventsFromAssets(own), sample, slug), [own, sample, slug]);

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
      <ShellSlot name="headerRight">
        <SampleToggle sample={sample} setSample={setSample} />
      </ShellSlot>
      {view === "library" && (
        <AssetGallery
          assets={assets}
          places={places}
          where={{ project: place.place }}
          loading={loading}
          empty={<NoAssets errors={errors} where={place.name} onSample={sample || place.sample ? undefined : () => setSample(true)} />}
        />
      )}
      {view === "scenes" && <Scenes place={place} />}
      {view === "shots" && <Shots place={place} />}
      {view === "home" && (
        <ActivityFeed
          events={events}
          assets={own}
          where={place.name}
          empty={loading ? null : <NoAssets errors={errors} where={place.name} onSample={sample || place.sample ? undefined : () => setSample(true)} />}
        />
      )}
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
        description={place.sample ? "The sample data has assets only." : <>A scene is a <code className="font-mono">scenes/*.json</code> file in the project.</>}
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

/** With the sample on, its hand-written events (scene edits, renames…) join the ones its assets tell. */
function withSample(events: ActivityEvent[], sample: boolean, place?: string): ActivityEvent[] {
  if (!sample) return events;
  return [...events, ...sampleActivity().filter((e) => !place || e.project === place)];
}

/** Everything that's happened, across every project. */
export function ActivityPage() {
  const { assets, sample } = usePlaces();
  const events = useMemo(() => withSample(eventsFromAssets(assets), sample), [assets, sample]);
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>Activity</Crumb>
      </ShellSlot>
      <ActivityFeed events={events} assets={assets} />
    </>
  );
}

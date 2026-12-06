// A project's page: the views under its row in the rail. Its Library (the
// gallery, in this project), its Scenes, its Shots, and its History (every
// version of every asset, newest first). A project is a folder; the Library
// at /library is the same gallery across all of them.

import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { Clapperboard, Film, History as HistoryIcon, Play } from "lucide-react";
import { AssetGallery, NoAssets } from "@/components/asset-gallery";
import { VIEW_LABELS } from "@/components/projects-sidebar";
import { EmptyState } from "@/components/empty-state";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { Button } from "@/components/ui/button";
import { RoomAvatar } from "@/components/ui/room-avatar";
import { ago, useAssets, type Asset, type Version } from "@/lib/asset-model";
import { dayLabel, localDay } from "@/lib/asset-files";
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
  const view = (rawView ?? "library") as ProjectView;
  const { places, assets } = usePlaces();
  const { loading, errors, sample, setSample } = useAssets();
  const place = places.find((p) => p.place === slug);
  const own = useMemo(() => assets.filter((a) => a.place === slug), [assets, slug]);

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
      {view === "history" && <HistoryList assets={own} where={place.name} />}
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

/** History across every project. */
export function HistoryPage() {
  const { assets } = usePlaces();
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>History</Crumb>
      </ShellSlot>
      <HistoryList assets={assets} />
    </>
  );
}

const HISTORY_PAGE = 150;

/**
 * Every version of these assets, newest first, by day: who made it, of what,
 * with its note, each a link to the viewer at that version. A real asset's
 * older versions are fetched when its viewer opens, so only its newest is
 * listed here; the sample data has all of them.
 */
export function HistoryList({ assets, where }: { assets: Asset[]; where?: string }) {
  const [count, setCount] = useState(HISTORY_PAGE);
  const rows = useMemo(
    () => assets.flatMap((a) => (a.versions ?? [a.head]).map((v) => ({ a, v }))).sort((x, y) => y.v.at - x.v.at),
    [assets],
  );
  const partial = assets.some((a) => !a.versions && a.count > 1);
  const days = useMemo(() => {
    const out: { label: string; rows: { a: Asset; v: Version }[] }[] = [];
    for (const r of rows.slice(0, count)) {
      const label = dayLabel(localDay(new Date(r.v.at)));
      const last = out[out.length - 1];
      if (last?.label === label) last.rows.push(r);
      else out.push({ label, rows: [r] });
    }
    return out;
  }, [rows, count]);

  if (rows.length === 0)
    return <EmptyState icon={HistoryIcon} className="h-full" title={where ? `Nothing has changed in ${where} yet` : "Nothing has changed yet"} description="Each version of each asset shows here as it's added." />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
        {days.map((d) => (
          <section key={d.label} aria-label={d.label}>
            <h3 className="mb-1.5 text-micro font-medium text-muted-foreground">{d.label}</h3>
            <ol className="overflow-hidden rounded-lg border border-border bg-surface">
              {d.rows.map(({ a, v }) => (
                <li key={`${a.slug}/${a.id}@${v.v}`} className="border-b border-border last:border-b-0">
                  <Link
                    to={`${a.to}${a.to.includes("?") ? "&" : "?"}v=${v.v}`}
                    className="flex items-center gap-2.5 px-3 py-1.5 transition-colors hover:bg-hairline"
                  >
                    <RoomAvatar name={v.by || "?"} className="size-5 rounded-full text-[8px]" />
                    <span className="min-w-0 flex-1 truncate text-label">
                      <span className="text-muted-foreground">{v.agent ? `@${v.by}` : v.by}</span>{" "}
                      <span className="text-text">
                        {a.name} <span className={cn("font-mono text-micro", v.v === a.head.v ? "text-accent" : "text-faint")}>v{v.v}</span>
                      </span>
                      {v.note && <span className="text-muted-foreground"> · {v.note}</span>}
                    </span>
                    {!where && <span className="hidden truncate text-micro text-faint sm:inline">{a.project}</span>}
                    <span className="flex-shrink-0 tabular text-micro text-faint">{ago(v.at)}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        ))}
        {count < rows.length && (
          <Button variant="outline" size="xs" className="self-center" onClick={() => setCount((n) => n + HISTORY_PAGE)}>
            Show {Math.min(HISTORY_PAGE, rows.length - count)} more of {(rows.length - count).toLocaleString()}
          </Button>
        )}
        {partial && <p className="text-center text-micro text-faint">A real asset&apos;s older versions are listed in its viewer.</p>}
      </div>
    </div>
  );
}


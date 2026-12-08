// Home: recent models first, then what changed lately across every project
// (new versions, scenes' changes, scenes made or changed on disk, by you or an
// agent), newest first, then every scene, newest edit first.

import { Bot, Box, Clapperboard, FolderInput, History, Play, User } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ago, isVideo, useAssets, type Asset } from "@/lib/asset-model";
import { AssetCard } from "@/components/asset-gallery";
import { assetPage, useQuickLook, type QuickLookTarget } from "@/components/asset-preview";
import { EmptyNote } from "@/components/empty-state";
import { FirstProject } from "@/components/add-project";
import { studioPath } from "@/lib/paths";
import { Crumb } from "@/components/title-bar";
import { ShellSlot } from "@/components/shell-slots";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { cardAt, cardWho, folderOf, groupActivity, headsOf, isRestore, tagsOf, useActivity, type Card } from "@/lib/activity";
import type { Project } from "@/lib/api";
import { sceneCount, useProjects } from "@/lib/projects";
import { SCENE_SORTS, editedAt, editedKey, useSceneSort, type SceneSort } from "@/lib/scene-edited";
import { isAgentWho, whoName } from "@/scene/changes.ts";
import { cn } from "@/lib/utils";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const nameOf = (path: string) => path.split("/").pop() ?? path;
/** Rows of the stream on Home; the rest is on Activity. */
const STREAM = 8;
/** Scenes listed before "Show all". */
const SCENES = 12;

export function HomePage() {
  // a project whose folder is gone isn't listed (#156)
  const projects = useProjects().projects?.filter((p) => !p.missing);
  const { assets, loading } = useAssets();
  // a click opens a model's full page; Space, its quick look
  const quick = useQuickLook();
  const live = useMemo(() => projects ?? [], [projects]);
  const activity = useActivity(
    useMemo(() => live.map((p) => p.slug), [live]),
    `${headsOf(assets)}\n${editedKey(live)}`,
  );
  const cards = useMemo(() => (activity.events ? groupActivity(activity.events).slice(0, STREAM) : undefined), [activity.events]);
  const byKey = useMemo(() => new Map(assets.map((a) => [`${a.place}/${a.id}`, a])), [assets]);
  const names = useMemo(() => new Map(live.map((p) => [p.slug, p.name])), [live]);
  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>Home</Crumb>
      </ShellSlot>
      {projects && (
        <ShellSlot name="statusRight">
          <span className="tabular">
            {plural(projects.length, "project")} · {plural(sceneCount(projects), "scene")}
          </span>
        </ShellSlot>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {projects?.length === 0 ? (
          // a first launch: nothing to list yet, only where to start
          <div className="mx-auto flex max-w-4xl flex-col px-6 py-16">
            <FirstProject />
          </div>
        ) : (
          <div className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-8">
            <section aria-labelledby="recent">
              <div className="mb-2 flex items-baseline justify-between">
                <h2 id="recent" className="text-ui font-medium text-text">Recent models</h2>
                <Link to="/library" className="text-label text-accent hover:underline">Library</Link>
              </div>
              {assets.length === 0 ? (
                <EmptyNote>{loading ? "Reading each project's assets…" : <>No assets yet. Add some with <code className="font-mono">geumul add ./models</code>.</>}</EmptyNote>
              ) : (
                <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                  {assets.slice(0, 6).map((a) => <AssetCard key={`${a.slug}/${a.id}`} a={a} quickLook={quick.target({ asset: a })} />)}
                </ul>
              )}
            </section>

            {cards && cards.length > 0 && (
              <section aria-labelledby="changed">
                <div className="mb-2 flex items-baseline justify-between">
                  <h2 id="changed" className="text-ui font-medium text-text">Recently changed</h2>
                  <Link to="/activity" className="text-label text-accent hover:underline">Activity</Link>
                </div>
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                  {cards.map((c) => (
                    <li key={c.key}>
                      <StreamRow card={c} byKey={byKey} project={names.get(c.events[0].project) ?? c.events[0].project} quick={(asset, v) => quick.target({ asset, v })} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {projects && <Scenes projects={live} />}
          </div>
        )}
      </div>
      {quick.window}
    </>
  );
}

// ---------- the stream ----------

/** One row of the stream: a card from the activity feed, in a line. */
function StreamRow({ card: c, byKey, project, quick }: { card: Card; byKey: Map<string, Asset>; project: string; quick: (a: Asset, v?: number) => QuickLookTarget }) {
  const slug = c.events[0].project;
  const at = cardAt(c);
  const row = (to: string | null, still: ReactNode, title: ReactNode, detail: ReactNode, extra: QuickLookTarget | object = {}) => {
    const body = (
      <>
        {still}
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2 text-label">{title}</span>
          <span className="block truncate text-micro text-muted-foreground">{detail}</span>
        </span>
        <span className="flex items-center gap-1 text-micro text-muted-foreground">
          {c.by ? (
            <>
              {c.agent ? <Bot className="size-3" /> : <User className="size-3" />}
              {cardWho(c)}
            </>
          ) : null}
        </span>
        <span className="w-20 text-right text-micro text-faint">{ago(at)}</span>
      </>
    );
    const className = "flex items-center gap-3 px-3 py-2";
    return to ? <Link to={to} {...extra} className={cn(className, "hover:bg-hairline")}>{body}</Link> : <div className={className}>{body}</div>;
  };
  const icon = (Icon: typeof Box) => (
    <span className="flex size-9 flex-shrink-0 items-center justify-center rounded bg-muted">
      <Icon className="size-4 text-faint" />
    </span>
  );
  const name = (text: string) => <span className="truncate font-medium text-text">{text}</span>;
  const tag = (text: string) => <span className="flex-shrink-0 font-mono text-micro text-muted-foreground">{text}</span>;

  if (c.kind === "scene" || c.kind === "scene-file") {
    const scene = c.scene;
    const what =
      c.kind === "scene" ? tag(plural(c.events.length, "change"))
      : tag(c.events[0].made ? "added" : "changed on disk");
    const detail = c.kind === "scene" ? `${project} · ${c.events[0].path}` : project;
    return row(studioPath(slug, scene), icon(Clapperboard), <>{name(scene)}{what}</>, detail);
  }

  if (c.kind === "versions" || c.kind === "added") {
    const newest = c.events[0];
    const asset = byKey.get(`${slug}/${newest.id}`);
    const thumb = newest.thumb ?? asset?.thumb;
    const still = thumb ? <img src={thumb} alt="" className="size-9 flex-shrink-0 rounded bg-viewport-bg object-contain" />
      : asset && isVideo(asset) && asset.head.src ? <video src={`${asset.head.src}#t=0.5`} muted playsInline preload="metadata" className="size-9 flex-shrink-0 rounded bg-black object-cover" />
      : icon(Box);
    const n = c.events.length;
    if (c.kind === "added" && n > 1)
      return row(`/p/${encodeURIComponent(slug)}`, still, <>{name(`${n} assets`)}{tag(c.folder ? `added to ${c.folder}/` : "added")}</>, `${project} · ${c.events.map((e) => nameOf(e.path)).join(", ")}`);
    const v = newest.v ?? 1;
    const label = c.kind === "added" ? "added · v1" : n > 1 ? `${n} versions · v${v}` : v > 1 ? `v${v - 1} → v${v}` : `v${v}`;
    return row(asset ? assetPage(asset, { v }) : null, still, <>{name(asset?.name ?? nameOf(newest.path))}{tag(label)}</>, newest.note ?? project, asset ? quick(asset, v) : {});
  }

  const e = c.events[0];
  if (e.kind === "move") {
    // a whole move, one row: what moved, and the folder it went to, which the row opens
    const first = e.moved[0];
    const where = folderOf(first?.path ?? "");
    const same = e.moved.every((m) => folderOf(m.path) === where);
    const back = e.undoes ? " back" : "";
    const title =
      e.moved.length === 1 ? nameOf(first.path)
      : e.files === e.moved.length ? `${e.moved.length} files`
      : `${e.moved.length} items`;
    const verb =
      e.moved.length === 1 && !e.undoes && folderOf(first.from) === where ? `renamed from ${nameOf(first.from)}`
      : same ? `moved${back} to ${where || "the top"}/`
      : `moved${back}`;
    const to = `/p/${encodeURIComponent(slug)}/library${where && same ? `?in=${encodeURIComponent(where)}` : ""}`;
    return row(to, icon(FolderInput), <>{name(title)}{tag(verb)}</>, project);
  }
  const asset = byKey.get(`${slug}/${e.id}`);
  if (c.kind === "tags") {
    const { on, off } = tagsOf(c);
    const n = c.events.length;
    const what = n === 1 ? (on.length ? `tagged ${on[0]}` : `${off[0]} taken off`) : off.length ? `${n} tag changes` : `${n} tags`;
    const detail = [project, on.join(" "), off.length ? `${off.join(" ")} taken off` : ""].filter(Boolean).join(" · ");
    return row(asset ? assetPage(asset) : null, icon(History), <>{name(nameOf(c.path))}{tag(what)}</>, n === 1 ? project : detail, asset ? quick(asset) : {});
  }

  // a rename, move, removal or restore
  const verb =
    e.op === "version" && isRestore(e) ? `restored to ${e.from}`
    : e.op === "rename" ? `renamed from ${nameOf(e.was ?? "")}`
    : e.op === "move" ? `moved from ${folderOf(e.was ?? "") || "the top"}/`
    : e.op === "remove" ? "removed"
    : e.op === "tag" ? `tagged #${e.tag}`
    : e.op === "untag" ? `#${e.tag} taken off`
    : "changed";
  return row(asset && e.op !== "remove" ? assetPage(asset) : null, icon(History), <>{name(nameOf(e.path))}{tag(verb)}</>, project, asset ? quick(asset) : {});
}

// ---------- every scene ----------

/** Every scene in every project, newest edit first (or by name), with who edited it last and when. */
function Scenes({ projects }: { projects: Project[] }) {
  const [sort, setSort] = useSceneSort();
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const list = projects.flatMap((p) => p.scenes.map((s) => ({ p, s, at: editedAt(p, s), who: p.edited?.[s]?.who })));
    return list.sort((a, b) => (sort === "edited" && b.at - a.at) || a.s.localeCompare(b.s, undefined, { numeric: true }) || a.p.name.localeCompare(b.p.name));
  }, [projects, sort]);
  const shown = all ? rows : rows.slice(0, SCENES);
  return (
    <section aria-labelledby="scenes">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="scenes" className="text-ui font-medium text-text">Scenes</h2>
        {rows.length > 1 && (
          <Select aria-label="Sort scenes" value={sort} onChange={(e) => setSort(e.target.value as SceneSort)} size="xs">
            {SCENE_SORTS.map((s) => (
              <option key={s.sort} value={s.sort}>
                {s.label}
              </option>
            ))}
          </Select>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyNote>No scenes yet.</EmptyNote>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border" aria-label="Scenes">
          {shown.map(({ p, s, at, who }) => (
            <li key={`${p.slug}/${s}`} className="flex items-center gap-3 px-3 py-2">
              <Clapperboard className="size-4 flex-shrink-0 text-faint" />
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                <Link to={studioPath(p.slug, s)} className="truncate text-label font-medium text-text hover:underline">{s}</Link>
                {(p.shots?.[s] ?? []).map((shot) => (
                  <Link key={shot.name} to={`${studioPath(p.slug, s)}?shot=${encodeURIComponent(shot.name)}`} title="Open the shot" className="flex items-center gap-0.5 rounded bg-accent-soft px-1 text-[11px] text-accent hover:underline">
                    <Play className="size-2.5 fill-current" />{shot.name}
                  </Link>
                ))}
                <span className="truncate text-micro text-faint">{p.name}</span>
              </span>
              {who && (
                <span className="flex items-center gap-1 text-micro text-muted-foreground">
                  {!isAgentWho(who) ? <User className="size-3" /> : <Bot className="size-3" />}
                  {!isAgentWho(who) ? whoName(who) : `@${whoName(who)}`}
                </span>
              )}
              <span className="w-20 text-right text-micro text-faint">{at ? ago(at) : ""}</span>
            </li>
          ))}
        </ul>
      )}
      {rows.length > SCENES && (
        <Button variant="outline" size="xs" className="mt-2" onClick={() => setAll((x) => !x)}>
          {all ? "Show fewer" : `Show all ${rows.length.toLocaleString()}`}
        </Button>
      )}
    </section>
  );
}

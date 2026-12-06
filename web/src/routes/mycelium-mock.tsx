// A static mock of the other side of the backlinks: how a Mycelium room could
// show geumul assets. A message that says `geumul:chair@v3` gets an asset
// card (thumbnail, name, version, open in geumul), and the thread's side
// panel lists every asset its messages mention. This page lives outside
// geumul's shell, at /prototype/mycelium, and nothing links to it. It's a
// picture for the design discussion, not a Mycelium feature. Its links open
// the furniture studio's chair and lamp in `npm run dev:mock`.

import type { ReactNode } from "react";
import { Link } from "react-router";
import { Box, ExternalLink, Hash, MessageSquare, Search } from "lucide-react";
import { cn } from "@/lib/utils";

const ROOMS = ["furniture-kit", "geumul", "showroom", "factory-sim"];

interface Ref { id: string; name: string; v: number; latest: number; thumb: string; tris: number; to: string }
const CHAIR: Ref = { id: "chair", name: "Chair", v: 3, latest: 3, thumb: "/mock/thumbs/chair.png", tris: 592, to: "/view/furniture-studio?file=models/chair.glb" };
const CHAIR_V1: Ref = { ...CHAIR, v: 1, thumb: "/mock/thumbs/chair-v1.png", tris: 188, to: "/view/furniture-studio?file=models/chair.glb&v=1" };
const LAMP: Ref = { id: "lamp", name: "Desk lamp", v: 2, latest: 2, thumb: "/mock/thumbs/lamp.png", tris: 632, to: "/view/furniture-studio?file=models/desk-lamp.glb" };

const MESSAGES: { who: string; agent?: boolean; when: string; body: ReactNode; refs?: Ref[] }[] = [
  { who: "julia", when: "09:12", body: <>the chair reads heavy from the front, can we thin the back? <Code>geumul:chair@v2</Code></> },
  { who: "design", agent: true, when: "09:40", body: <>v3 is up: one wide rail, bevelled seat, teal felt.</>, refs: [CHAIR] },
  { who: "coder", agent: true, when: "09:52", body: <>the showroom scene still places <Code>geumul:chair@v1</Code>, I'll move it to v3 with the lamp next to it.</>, refs: [CHAIR_V1, LAMP] },
  { who: "julia", when: "10:05", body: <>yes, v3 and the lamp. ship it</> },
];

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1 font-mono text-[12px] text-accent">{children}</code>;
}

function AssetCard({ r }: { r: Ref }) {
  return (
    <div className="mt-2 flex w-[400px] items-center gap-3 rounded-lg border border-border bg-surface p-2">
      <img src={r.thumb} alt="" className="size-16 rounded-md border border-border bg-viewport-bg object-contain" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span className="truncate text-label font-medium text-text">{r.name}</span>
          <span className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">v{r.v}</span>
        </div>
        <div className="font-mono text-[11px] whitespace-nowrap text-faint">geumul:{r.id}@v{r.v} · {r.tris.toLocaleString()} tris</div>
        {r.v < r.latest && <div className="text-micro text-yellow">v{r.latest} is the newest</div>}
      </div>
      <Link to={r.to} className="flex items-center gap-1 self-start rounded-md border border-border bg-bg px-2 py-1 text-micro text-text hover:border-accent">
        Open in geumul<ExternalLink className="size-3" />
      </Link>
    </div>
  );
}

export function MyceliumMockPage() {
  const assets = new Map<string, { r: Ref; versions: Set<number>; mentions: number }>();
  for (const m of MESSAGES) for (const r of m.refs ?? []) {
    const e = assets.get(r.id) ?? { r, versions: new Set(), mentions: 0 };
    e.versions.add(r.v);
    e.mentions++;
    assets.set(r.id, e);
  }
  return (
    <div className="flex h-screen flex-col bg-bg text-text" data-mock="mycelium">
      <header className="flex h-10 flex-shrink-0 items-center gap-3 border-b border-border bg-surface px-3">
        <span className="text-label font-semibold">Mycelium</span>
        <span className="text-faint">/</span>
        <span className="text-label">furniture-kit</span>
        <span className="ml-auto rounded border border-yellow/40 bg-yellow/10 px-1.5 py-0.5 font-mono text-micro text-yellow">mock · how a room could show geumul assets</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="w-52 flex-shrink-0 border-r border-border p-2">
          <div className="mb-2 flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-micro text-faint"><Search className="size-3" />Search</div>
          {ROOMS.map((r) => (
            <div key={r} className={cn("flex h-7 items-center gap-1.5 rounded px-2 text-label", r === "furniture-kit" ? "bg-hairline font-medium" : "text-muted-foreground")}>
              <Hash className="size-3.5" />{r}
            </div>
          ))}
        </nav>
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-9 flex-shrink-0 items-center gap-2 border-b border-border px-4 text-label">
            <MessageSquare className="size-3.5 text-muted-foreground" />
            <span className="font-medium">the chair's back</span>
            <span className="text-faint">· 4 messages</span>
          </div>
          <ol className="flex flex-col gap-4 overflow-y-auto px-4 py-4">
            {MESSAGES.map((m, i) => (
              <li key={i} className="flex gap-3">
                <span className={cn("flex size-7 flex-shrink-0 items-center justify-center rounded-md text-micro font-semibold", m.agent ? "bg-accent-soft text-accent" : "bg-muted text-text")}>
                  {m.who.slice(0, 2).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="text-label font-medium">@{m.who}</span>
                    {m.agent && <span className="rounded bg-muted px-1 text-[10.5px] text-muted-foreground">agent</span>}
                    <span className="text-micro text-faint">{m.when}</span>
                  </div>
                  <p className="text-body">{m.body}</p>
                  {m.refs?.map((r) => <AssetCard key={`${r.id}@${r.v}`} r={r} />)}
                </div>
              </li>
            ))}
          </ol>
        </main>
        <aside className="w-72 flex-shrink-0 border-l border-border">
          <div className="flex h-9 items-center border-b border-border px-3 text-label text-muted-foreground">Assets in this thread</div>
          <ul className="flex flex-col gap-1 p-2">
            {[...assets.values()].map(({ r, versions, mentions }) => (
              <li key={r.id}>
                <Link to={r.to} className="flex items-center gap-2.5 rounded-md p-1.5 hover:bg-hairline">
                  <img src={r.thumb} alt="" className="size-10 rounded border border-border bg-viewport-bg object-contain" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-label font-medium">{r.name}</span>
                    <span className="block font-mono text-[11px] text-faint">{[...versions].sort().map((v) => `v${v}`).join(", ")} · {mentions} mention{mentions === 1 ? "" : "s"}</span>
                  </span>
                  <Box className="size-3.5 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}

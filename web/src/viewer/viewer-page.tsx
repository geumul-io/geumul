// The Viewer: the studio with a model and no scene. Any GLB in a project
// opens here (/view/:project?file=<path>), and so do the mock library's
// samples (/view/mock?file=<file>). The path is a query because the server
// serves anything ending in an extension as a file, not as the app. Orbit, four view styles, a measure tool, the inspect
// panel and a few actions. Only View shows in the mode bar: there's no scene
// to edit, and nothing has been asked.
//
// The model, its stats and the measure are real. The actions are a prototype.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { Check, Clapperboard, Columns2, Download, Focus, Images, Ruler, TriangleAlert } from "lucide-react";
import { useDocumentTitle } from "@/components/brand";
import { ShellSlot } from "@/components/shell-slots";
import { Crumb } from "@/components/title-bar";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tooltip } from "@/components/ui/tooltip";
import { useTheme } from "@/components/theme-provider";
import { cn } from "@/lib/utils";
import { bytes } from "@/mock/catalog";
import { ModelView, type Measure, type ModelStats, type ViewStyle } from "@/viewer/model-view";

const STYLES: { id: ViewStyle; label: string; key: string }[] = [
  { id: "shaded", label: "Shaded", key: "z" },
  { id: "wireframe", label: "Wireframe", key: "x" },
  { id: "normals", label: "Normals", key: "c" },
  { id: "uv", label: "UV", key: "v" },
];

export function ViewerPage() {
  const { project = "" } = useParams();
  const file = useSearchParams()[0].get("file") ?? "";
  const src = project === "mock" ? `/mock/models/${file}` : `/api/projects/${encodeURIComponent(project)}/files/${file}`;
  const name = file.split("/").pop() ?? file;
  useDocumentTitle(name);
  return <Viewer key={src} src={src} project={project === "mock" ? "samples" : project} file={file} name={name} />;
}

function Viewer({ src, project, file, name }: { src: string; project: string; file: string; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef<ModelView>(null);
  const [stats, setStats] = useState<ModelStats>();
  const [error, setError] = useState<string>();
  const [style, setStyle] = useState<ViewStyle>("shaded");
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<Measure>({ points: 0 });
  const [note, setNote] = useState<string>();
  const dark = useTheme().mode === "dark";

  useEffect(() => {
    const v = new ModelView(canvas.current!, dark);
    view.current = v;
    v.onMeasure = setMeasure;
    v.load(src).then(setStats, (e: Error) => setError(e.message));
    (window as unknown as { __viewer?: ModelView }).__viewer = v;
    return () => v.dispose();
  }, [src, dark]);
  useEffect(() => view.current?.setStyle(style), [style, stats]);
  useEffect(() => view.current?.setMeasuring(measuring), [measuring]);

  const act = (what: string) => {
    setNote(what);
    window.setTimeout(() => setNote(undefined), 3200);
  };

  return (
    <>
      <ShellSlot name="crumb">
        <Crumb>
          <span className="truncate text-muted-foreground">{project}</span>
          <span aria-hidden className="text-faint">›</span>
          <span className="truncate font-medium">{name}</span>
        </Crumb>
      </ShellSlot>
      <ShellSlot name="headerRight">
        <nav aria-label="Mode" className="flex h-7 items-center rounded-md border border-border bg-bg p-0.5">
          <span aria-current="page" className="flex h-full items-center rounded bg-surface px-2.5 text-label font-medium text-text shadow-sm">View</span>
        </nav>
      </ShellSlot>
      <ShellSlot name="statusLeft">
        <span>three.js</span>
        <span className="font-mono">{file}</span>
      </ShellSlot>
      <ShellSlot name="statusRight">
        {stats && <span className="tabular-nums">{stats.triangles.toLocaleString()} triangles · {bytes(stats.bytes)}</span>}
      </ShellSlot>

      <ResizablePanelGroup className="min-h-0 flex-1">
        <ResizablePanel id="viewer-stage" minSize="40%" className="relative flex min-w-0 bg-viewport-bg">
          <canvas ref={canvas} className="size-full" data-viewer-canvas />
          {/* view styles */}
          <div className="absolute top-3 left-3 flex h-8 items-center rounded-md border border-border bg-bg/90 p-0.5 shadow-sm backdrop-blur">
            {STYLES.map((s) => (
              <button key={s.id} type="button" onClick={() => setStyle(s.id)} aria-pressed={style === s.id}
                className={cn("flex h-full items-center rounded px-2.5 text-label transition-colors", style === s.id ? "bg-surface font-medium text-text shadow-sm" : "text-muted-foreground hover:text-text")}>
                {s.label}
              </button>
            ))}
          </div>
          <div className="absolute top-3 right-3 flex gap-1.5">
            <Tooltip content="Measure: click two points" side="bottom">
              <button type="button" aria-pressed={measuring} aria-label="Measure" onClick={() => setMeasuring((m) => !m)}
                className={cn("flex size-8 items-center justify-center rounded-md border shadow-sm backdrop-blur", measuring ? "border-red/60 bg-red/10 text-red" : "border-border bg-bg/90 text-muted-foreground hover:text-text")}>
                <Ruler className="size-4" />
              </button>
            </Tooltip>
            <Tooltip content="Frame the model" side="bottom">
              <button type="button" aria-label="Frame the model" onClick={() => view.current?.frameAll()}
                className="flex size-8 items-center justify-center rounded-md border border-border bg-bg/90 text-muted-foreground shadow-sm backdrop-blur hover:text-text">
                <Focus className="size-4" />
              </button>
            </Tooltip>
          </div>
          {measuring && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md border border-border bg-bg/90 px-2.5 py-1 text-micro text-muted-foreground shadow-sm">
              {measure.points === 0 ? "Click a point on the model" : measure.points === 1 ? "Click a second point" : "Click again to start over"}
            </div>
          )}
          {measure.label && (
            <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-[140%] rounded bg-red px-1.5 py-0.5 font-mono text-micro text-white tabular-nums shadow"
              style={{ left: measure.label.x, top: measure.label.y }}>
              {length(measure.label.metres)}
            </span>
          )}
          {error && <p role="alert" className="absolute inset-x-0 top-1/2 text-center text-label text-red">Couldn't load {name}: {error}</p>}
          {note && (
            <div role="status" className="absolute bottom-3 left-3 max-w-md rounded-md border border-border bg-bg px-3 py-2 text-label shadow-md">
              {note}
            </div>
          )}
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="viewer-inspect" defaultSize="280px" minSize="230px" maxSize="400px" groupResizeBehavior="preserve-pixel-size" className="flex flex-col">
          <section aria-label="Inspect" className="flex min-h-0 flex-1 flex-col bg-bg">
            <header className="flex h-8 flex-shrink-0 items-center border-b border-border bg-surface px-3 text-label text-muted-foreground">Inspect</header>
            <div className="min-h-0 flex-1 overflow-y-auto">{stats ? <Inspect stats={stats} /> : <p className="px-3 py-2 text-label text-faint">{error ? "—" : "Loading…"}</p>}
              <Section title="Actions">
                <div className="flex flex-col gap-1 px-2 pb-3">
                  <Action icon={<Images className="size-3.5" />} label="Render a sheet" hint="6 angles, light and dark" onClick={() => act(`Prototype: this would run geumul render ${file} --sheet, and put the sheet in the inbox.`)} />
                  <Action icon={<Download className="size-3.5" />} label="Export…" hint="GLB, USDZ, STL" onClick={() => act("Prototype: export to GLB, USDZ or STL, with a scale and up-axis.")} />
                  <Action icon={<Columns2 className="size-3.5" />} label="Compare with…" hint="another model or version" onClick={() => act("Prototype: pick another model or an earlier version, and see them side by side in Review.")} />
                  <Action icon={<Clapperboard className="size-3.5" />} label="Make a scene from it" hint="lights, camera, shots" onClick={() => act(`Prototype: this would run geumul new with ${name} as its first object, and open it in Edit.`)} />
                </div>
              </Section>
            </div>
          </section>
        </ResizablePanel>
      </ResizablePanelGroup>
    </>
  );
}

function length(m: number): string {
  return m >= 1 ? `${m.toFixed(2)} m` : m >= 0.01 ? `${(m * 100).toFixed(1)} cm` : `${(m * 1000).toFixed(1)} mm`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="px-3 pt-3 pb-1.5 text-micro font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between px-3 py-0.5 text-label">
      <span className="text-muted-foreground">{k}</span>
      <span className="font-mono text-micro tabular-nums">{children}</span>
    </div>
  );
}

function Inspect({ stats }: { stats: ModelStats }) {
  const [w, h, d] = stats.size;
  const span = Math.max(w, h, d);
  const checks: [boolean, string, string][] = [
    [span > 0.01 && span < 50, "Real-world scale", `${length(span)} at its largest`],
    [stats.triangles < 100_000, "Triangle budget", "under 100k"],
    [stats.hasNormals, "Normals", stats.hasNormals ? "on every mesh" : "missing on some"],
    [stats.hasUVs, "UVs", stats.hasUVs ? "on every mesh" : "missing: textures won't map"],
  ];
  return (
    <>
      <Section title="Size">
        <Row k="Width">{length(w)}</Row>
        <Row k="Height">{length(h)}</Row>
        <Row k="Depth">{length(d)}</Row>
      </Section>
      <Section title="Geometry">
        <Row k="Triangles">{stats.triangles.toLocaleString()}</Row>
        <Row k="Vertices">{stats.vertices.toLocaleString()}</Row>
        <Row k="Meshes">{stats.meshes}</Row>
        <Row k="File">{bytes(stats.bytes)}</Row>
      </Section>
      <Section title={`Materials · ${stats.materials.length}`}>
        <ul className="flex flex-col px-3">
          {stats.materials.map((m) => (
            <li key={m.name} className="flex items-center gap-2 py-0.5 text-label">
              <span className="size-3 rounded-sm border border-border" style={{ background: m.color }} />
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              <span className="font-mono text-[11px] text-faint">{m.metal > 0.5 ? "metal" : "dielectric"} · r {m.rough.toFixed(2)}</span>
            </li>
          ))}
        </ul>
        <Row k="Textures">{stats.textures}</Row>
      </Section>
      <Section title="Checks">
        <ul className="flex flex-col gap-1 px-3">
          {checks.map(([ok, label, hint]) => (
            <li key={label} className="flex items-start gap-2 text-label">
              {ok ? <Check className="mt-0.5 size-3.5 text-green" /> : <TriangleAlert className="mt-0.5 size-3.5 text-yellow" />}
              <span className="flex-1">{label}<span className="block text-micro text-faint">{hint}</span></span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function Action({ icon, label, hint, onClick }: { icon: ReactNode; label: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-2.5 rounded-md border border-border px-2.5 py-1.5 text-left hover:bg-hairline">
      <span className="text-muted-foreground">{icon}</span>
      <span className="flex-1">
        <span className="block text-label">{label}</span>
        <span className="block text-micro text-faint">{hint}</span>
      </span>
    </button>
  );
}

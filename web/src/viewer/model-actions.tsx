// The model page's actions that make something: a sheet of pictures, a file in
// another format, a scene. Each is the CLI's command on the same route
// (lib/model-actions.ts), and each shows what it made.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { Clapperboard, Download, Images } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { bytes, type Asset } from "@/lib/asset-model";
import { addExport, exportModel, isThereAlready, newScene, renderSheet, sceneName, sizeText, UP, type ExportFormat, type Exported, type UpAxis } from "@/lib/model-actions";
import { studioPath } from "@/lib/paths";
import { useProjects } from "@/lib/projects";
import { cn } from "@/lib/utils";

export function Action({ icon, label, hint, onClick }: { icon: ReactNode; label: string; hint: string; onClick: () => void }) {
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

/** The three actions, and their windows: `v` is the version on show, what Export… writes. */
export function useModelActions(asset: Asset, v: number) {
  const [open, setOpen] = useState<"sheet" | "export" | "scene" | null>(null);
  // a new run each time it opens: a window remembers nothing from the last
  const [run, setRun] = useState(0);
  const show = (which: "sheet" | "export" | "scene") => {
    setRun((n) => n + 1);
    setOpen(which);
  };
  const close = () => setOpen(null);
  return {
    sheet: <Action icon={<Images className="size-3.5" />} label="Render a sheet" hint="4 angles, light and dark" onClick={() => show("sheet")} />,
    export: <Action icon={<Download className="size-3.5" />} label="Export…" hint="GLB, USDZ or STL" onClick={() => show("export")} />,
    scene: <Action icon={<Clapperboard className="size-3.5" />} label="Make a scene from it" hint="lights, camera, shots" onClick={() => show("scene")} />,
    windows: (
      <>
        {open === "sheet" && <SheetWindow key={run} asset={asset} onClose={close} />}
        {open === "export" && <ExportWindow key={run} asset={asset} v={v} onClose={close} />}
        {open === "scene" && <SceneWindow key={run} asset={asset} onClose={close} />}
      </>
    ),
  };
}

function Window({ title, children, onClose, wide = false }: { title: ReactNode; children: ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn("gap-3", wide ? "max-w-4xl sm:max-w-4xl" : "max-w-md sm:max-w-md")}>
        <DialogHeader>
          <DialogTitle className="text-ui font-semibold text-text">{title}</DialogTitle>
          <DialogDescription className="sr-only">{typeof title === "string" ? title : ""}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-label whitespace-pre-line text-destructive">{children}</p>;
}

function SheetWindow({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const [state, setState] = useState<{ at: "rendering" } | { at: "done"; path: string; url: string } | { at: "failed"; error: string }>({ at: "rendering" });
  useEffect(() => {
    let live = true;
    renderSheet(asset.slug, asset.path).then(
      (got) => live && setState({ at: "done", ...got }),
      (e: Error) => live && setState({ at: "failed", error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [asset.slug, asset.path]);
  return (
    <Window title={`Sheet of ${asset.name}`} onClose={onClose} wide={state.at === "done"}>
      {state.at === "rendering" && <p className="text-label text-muted-foreground">Rendering…</p>}
      {state.at === "failed" && <Problem>{state.error}</Problem>}
      {state.at === "done" && (
        <>
          <img src={state.url} alt={`${asset.name} from the front, right, top and at an angle, in light and dark`} className="max-h-[65vh] w-full rounded-md border border-border bg-viewport-bg object-contain" />
          <DialogFooter className="items-center sm:justify-between">
            <code className="truncate font-mono text-micro text-muted-foreground">{state.path}</code>
            <a href={state.url} download={state.path.split("/").pop()} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Download
            </a>
          </DialogFooter>
        </>
      )}
    </Window>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-3">
      <span className="w-14 text-label text-muted-foreground">{label}</span>
      <span className="flex overflow-hidden rounded-md border border-border">
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
            className={cn("border-r border-border px-2.5 py-1 font-mono text-micro last:border-r-0", value === o.value ? "bg-accent-soft text-accent" : "text-muted-foreground hover:bg-hairline")}>
            {o.label}
          </button>
        ))}
      </span>
    </div>
  );
}

function ExportWindow({ asset, v, onClose }: { asset: Asset; v: number; onClose: () => void }) {
  const [format, setFormat] = useState<ExportFormat>("usdz");
  const [up, setUp] = useState<UpAxis>(UP.usdz);
  const [scale, setScale] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [made, setMade] = useState<Exported | null>(null);
  const [added, setAdded] = useState<{ id: string; v: number } | null>(null);
  const n = Number(scale);
  const scaleOk = scale.trim() !== "" && Number.isFinite(n) && n > 0;

  const go = async (force = false) => {
    setBusy(true);
    setError(null);
    try {
      setMade(await exportModel(asset.slug, { asset: asset.id, format, scale: n, up, v, force }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    if (!made) return;
    setBusy(true);
    setError(null);
    try {
      setAdded(await addExport(asset.slug, made));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (scaleOk && !busy) void go();
  };

  if (made)
    return (
      <Window title={`Exported ${asset.name} v${made.from.v}`} onClose={onClose}>
        <div className="flex flex-col gap-1">
          <code className="font-mono text-label break-all text-text">{made.path}</code>
          <span className="text-micro text-muted-foreground">
            {[made.format.toUpperCase(), `${made.up.toUpperCase()} up`, made.scale !== 1 && `scale ${made.scale}`, sizeText(made.size, made.scale), bytes(made.bytes)].filter(Boolean).join(", ")}
          </span>
        </div>
        {error !== null && <Problem>{(error as Error).message}</Problem>}
        <DialogFooter>
          {added ? (
            <Link to={`/view/${encodeURIComponent(asset.slug)}?asset=${encodeURIComponent(added.id)}`} onClick={onClose} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Open v{added.v}
            </Link>
          ) : (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void add()}>
              {busy ? "Adding…" : "Add as an asset"}
            </Button>
          )}
          <Button size="sm" onClick={onClose}>Done</Button>
        </DialogFooter>
      </Window>
    );

  return (
    <Window title={`Export ${asset.name} v${v}`} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Choice label="Format" value={format} onChange={(f) => { setFormat(f); setUp(UP[f]); setError(null); }}
          options={[{ value: "glb", label: "GLB" }, { value: "usdz", label: "USDZ" }, { value: "stl", label: "STL" }]} />
        <Choice label="Up" value={up} onChange={setUp} options={[{ value: "y", label: "Y" }, { value: "z", label: "Z" }]} />
        <label className="flex items-center gap-3">
          <span className="w-14 text-label text-muted-foreground">Scale</span>
          <input value={scale} onChange={(e) => setScale(e.target.value)} inputMode="decimal" aria-invalid={!scaleOk}
            className="w-24 rounded-md border border-border bg-transparent px-2 py-1 font-mono text-micro text-text outline-none focus:border-border2 aria-[invalid=true]:border-destructive" />
        </label>
        {error !== null && <Problem>{(error as Error).message}</Problem>}
        <DialogFooter>
          {isThereAlready(error) ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void go(true)}>
              Write over it
            </Button>
          ) : (
            <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          )}
          <Button type="submit" size="sm" disabled={busy || !scaleOk}>
            {busy ? "Exporting…" : "Export"}
          </Button>
        </DialogFooter>
      </form>
    </Window>
  );
}

function SceneWindow({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const { projects } = useProjects();
  const taken = projects?.find((p) => p.slug === asset.slug)?.scenes ?? [];
  const [name, setName] = useState(() => sceneName(asset.path, taken));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const made = await newScene(asset.slug, name.trim(), asset.path);
      onClose();
      navigate(studioPath(asset.slug, made.name));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Window title={`Make a scene from ${asset.name}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <label className="flex items-center gap-3">
          <span className="w-14 text-label text-muted-foreground">Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 py-1 font-mono text-label text-text outline-none focus:border-border2" />
        </label>
        {error && <Problem>{error}</Problem>}
        <DialogFooter>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" size="sm" disabled={busy || !name.trim()}>{busy ? "Making…" : "Make scene"}</Button>
        </DialogFooter>
      </form>
    </Window>
  );
}

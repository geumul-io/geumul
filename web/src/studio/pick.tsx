// Pick mode: the scene's variants side by side, for Julia to choose from.
//
// Each variant shows at 512 px on light and on dark, and at 64 px on both (as
// a favicon or an avatar would show it), drawn by the server's render engine:
// the studio's own renderer, so what she picks is what `geumul render` makes.
// Under the grid she answers the agent's ask: pick one, pick one with changes
// (a note), or reject them all (a note). `geumul feedback` hears it.

import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Check, ImageOff, PencilLine } from "lucide-react";
import { variantNote } from "@scene/validate.ts";
import { EmptyNote } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { answerInbox, tileUrl, type InboxItem, type Verdict } from "@/lib/api";
import { useInbox } from "@/lib/inbox";
import { ago } from "@/lib/time";
import { cn } from "@/lib/utils";
import { modePath } from "@/studio/modes";
import type { SceneState } from "@/studio/use-scene";

type Theme = "light" | "dark";

export function PickArea({ project, scene, live }: { project: string; scene: string; live: SceneState }) {
  const { items, waitingFor, reload } = useInbox();
  const raw = live.push?.raw;
  const names = Object.keys(live.push?.data?.variants ?? {});
  const waiting = waitingFor(project, scene);
  const last = items?.find((i) => i.project === project && i.scene === scene && i.mode === "pick" && i.state !== "replaced");
  const [chosen, setChosen] = useState<string>();
  // A choice that's no longer on offer clears.
  const shown = chosen && names.includes(chosen) ? chosen : undefined;

  if (!live.push) {
    return (
      <Frame>
        <EmptyNote>Loading the scene…</EmptyNote>
      </Frame>
    );
  }
  if (!names.length) {
    return (
      <Frame>
        <EmptyNote className="max-w-sm text-center">
          This scene has no variants yet. An agent adds them under <code className="font-mono text-micro">"variants"</code>, then asks with{" "}
          <code className="font-mono text-micro">geumul studio {scene} --mode pick</code>.
        </EmptyNote>
      </Frame>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-viewport-bg" data-studio-area="pick">
      <AskBar item={waiting ?? last} />
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <ul aria-label="Variants" className="grid grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-3">
          {names.map((name) => (
            <VariantCard
              key={name}
              project={project}
              scene={scene}
              name={name}
              note={variantNote(raw, name)}
              version={live.push!.version}
              chosen={shown === name}
              picked={last?.state === "answered" && last.answer?.variant === name}
              onChoose={() => setChosen((c) => (c === name ? undefined : name))}
            />
          ))}
        </ul>
      </div>
      {waiting && <AnswerBar item={waiting} chosen={shown} onSent={reload} />}
    </div>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex size-full items-center justify-center bg-viewport-bg p-6" data-studio-area="pick">
      {children}
    </div>
  );
}

/** What the agent asked, or what she answered last. */
function AskBar({ item }: { item?: InboxItem }) {
  if (!item) {
    return (
      <div className="border-b border-border bg-surface px-4 py-2 text-label text-muted-foreground">
        No agent is waiting on this scene. You can still look, and open a variant to edit it.
      </div>
    );
  }
  if (item.state === "waiting") {
    return (
      <div className="flex items-baseline gap-2 border-b border-border bg-surface px-4 py-2">
        <span className="text-label font-medium text-text">{item.ask}</span>
        <span className="ml-auto flex-shrink-0 text-micro text-faint">
          {item.who} · round {item.round} · {ago(item.askedAt)}
        </span>
      </div>
    );
  }
  const a = item.answer;
  const words =
    item.state !== "answered" || !a
      ? `The last ask was ${item.state}.`
      : a.verdict === "rejected"
        ? "You rejected them all"
        : `You picked ${a.variant}${a.verdict === "changes" ? ", with changes" : ""}`;
  return (
    <div role="status" className="flex items-baseline gap-2 border-b border-border bg-surface px-4 py-2 text-label">
      <Check className="size-3.5 self-center text-accent" aria-hidden />
      <span className="text-text">{words}</span>
      {a?.note && <span className="truncate text-muted-foreground">“{a.note}”</span>}
      <span className="ml-auto flex-shrink-0 text-micro text-faint">
        round {item.round}
        {item.closedAt ? ` · ${ago(item.closedAt)}` : ""}
      </span>
    </div>
  );
}

function VariantCard({
  project,
  scene,
  name,
  note,
  version,
  chosen,
  picked,
  onChoose,
}: {
  project: string;
  scene: string;
  name: string;
  note?: string;
  version: number;
  chosen: boolean;
  picked: boolean;
  onChoose: () => void;
}) {
  const tile = (theme: Theme, size: 64 | 512) => tileUrl(project, scene, { variant: name, theme, size, v: version });
  return (
    <li
      data-variant={name}
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border bg-surface transition-colors",
        chosen ? "border-accent ring-2 ring-accent/40" : "border-border hover:border-border2",
      )}
    >
      <button type="button" aria-pressed={chosen} aria-label={`Choose ${name}`} onClick={onChoose} className="grid grid-cols-2 gap-px bg-border text-left">
        <Tile key={tile("light", 512)} src={tile("light", 512)} alt={`${name} on light, 512 px`} />
        <Tile key={tile("dark", 512)} src={tile("dark", 512)} alt={`${name} on dark, 512 px`} />
      </button>
      <div className="flex items-start gap-3 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-mono text-ui font-medium text-text">{name}</span>
            {picked && <span className="rounded bg-accent/15 px-1.5 text-micro font-medium text-accent">picked</span>}
          </div>
          {note ? <p className="text-label text-muted-foreground">{note}</p> : <p className="text-label text-faint">No note.</p>}
          <Link
            to={`${modePath(project, scene, "edit")}?variant=${encodeURIComponent(name)}`}
            className="mt-1 inline-flex items-center gap-1 text-micro text-accent hover:underline"
          >
            <PencilLine className="size-3" /> Open in Edit
          </Link>
        </div>
        {/* As small as it will ever be shown: a favicon, an avatar. */}
        <div className="flex flex-shrink-0 gap-1" aria-label="At 64 px">
          <Tile key={tile("light", 64)} src={tile("light", 64)} alt={`${name} on light, 64 px`} small />
          <Tile key={tile("dark", 64)} src={tile("dark", 64)} alt={`${name} on dark, 64 px`} small />
        </div>
      </div>
    </li>
  );
}

function Tile({ src, alt, small }: { src: string; alt: string; small?: boolean }) {
  // Keyed by src where it's used, so a new picture starts loading afresh.
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  return (
    <div className={cn("relative flex items-center justify-center bg-viewport-bg", small ? "size-16 rounded border border-border" : "aspect-square")}>
      {state === "failed" ? (
        <span className="flex flex-col items-center gap-1 text-micro text-faint" title="The renderer couldn't draw it; `geumul doctor` says why">
          <ImageOff className="size-4" aria-hidden />
          {!small && "Couldn't draw it"}
        </span>
      ) : (
        <img
          src={src}
          alt={alt}
          width={small ? 64 : undefined}
          height={small ? 64 : undefined}
          onLoad={() => setState("ok")}
          onError={() => setState("failed")}
          className={cn("size-full object-contain transition-opacity", state === "loading" && "opacity-0")}
        />
      )}
      {state === "loading" && !small && <span className="absolute text-micro text-faint">Rendering…</span>}
    </div>
  );
}

/** Her answer: pick the chosen one, pick it with changes, or reject them all. */
function AnswerBar({ item, chosen, onSent }: { item: InboxItem; chosen?: string; onSent: () => Promise<void> }) {
  const [verdict, setVerdict] = useState<Verdict>("picked");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const needsVariant = verdict !== "rejected";
  const needsNote = verdict !== "picked";
  const ready = (!needsVariant || !!chosen) && (!needsNote || note.trim() !== "");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || sending) return;
    setSending(true);
    setError(undefined);
    try {
      await answerInbox(item.project, item.id, { verdict, variant: needsVariant ? chosen : undefined, note: note.trim() || undefined });
      await onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const label = verdict === "rejected" ? "Reject all" : !chosen ? "Choose a variant" : verdict === "changes" ? `Pick ${chosen} with changes` : `Pick ${chosen}`;
  const placeholder =
    verdict === "rejected" ? "What should the agent try instead?" : verdict === "changes" ? `What to change, e.g. "${chosen ?? "C"}, but in B's blue"` : "A note, if you like";

  return (
    <form aria-label="Your answer" onSubmit={submit} className="flex flex-col gap-2 border-t border-border bg-surface px-4 py-3">
      <div role="radiogroup" aria-label="Answer" className="flex items-center gap-1">
        {(
          [
            ["picked", "Pick one"],
            ["changes", "Pick with changes"],
            ["rejected", "Reject all"],
          ] as const
        ).map(([v, text]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={verdict === v}
            onClick={() => setVerdict(v)}
            className={cn(
              "h-7 rounded-md px-2.5 text-label transition-colors",
              verdict === v ? "bg-hairline font-medium text-text" : "text-muted-foreground hover:text-text",
            )}
          >
            {text}
          </button>
        ))}
        <span className="ml-auto text-micro text-faint">{needsVariant ? (chosen ? `${chosen} chosen` : "click a variant to choose it") : "none of them"}</span>
      </div>
      <div className="flex items-start gap-2">
        <textarea
          aria-label="Note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={placeholder}
          rows={1}
          className="min-h-8 flex-1 resize-y rounded-md border border-border bg-bg px-2.5 py-1.5 text-label text-text placeholder:text-faint focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none"
        />
        <Button type="submit" disabled={!ready || sending} variant={verdict === "rejected" ? "outline" : "default"}>
          {label}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-label text-red">
          {error}
        </p>
      )}
    </form>
  );
}

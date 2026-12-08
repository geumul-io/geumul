// The studio's panels once a scene is loaded: the outliner (what's in the
// scene), properties (the selected thing's values, editable), the log strip
// (who changed what, in words) and the banner for a file that doesn't read.

import { Box, Camera as CameraIcon, ChevronRight, Eye, EyeOff, Folder, Lightbulb, Package, Search, X } from "lucide-react";
import { useDeferredValue, useMemo, useState, type ReactNode, type Ref } from "react";
import { describeChange, isAgentWho, whoName, type LogEntry } from "@/scene/changes.ts";
import { getAt, type Path } from "@/scene/paths.ts";
import type { Scene } from "@/scene/types.ts";
import { isLengthUnit, LENGTH_UNITS } from "@/scene/units.ts";
import { EmptyNote } from "@/components/empty-state";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { ColorField, NumberField, ReadOnlyField, Section, SelectField, SliderField, ToggleField, Vec3Field, round, type FieldIo } from "@/studio/fields";
import { isRobot } from "@/scene/robot.ts";
import { JointsSection, jointsOf, type JointDef } from "@/studio/joints";
import { groupsAround, groupTree, isGroupKey, membersOf, shownIn, soloHidden, toggleHidden, type GroupNode } from "@/studio/groups";
import { filterLights, filterObjects, markWords, pruneTree, queryWords } from "@/studio/outliner-filter";
import type { SelectKey } from "@/studio/scene-view";

const NO_HIDDEN: ReadonlySet<string> = new Set();
const NO_KEYS: ReadonlySet<SelectKey> = new Set();

export interface OutlinerProps {
  data: Scene;
  selected?: SelectKey;
  onSelect: (key: SelectKey) => void;
  /** Objects hidden from the studio's view (not from the file): the eyes. */
  hidden?: ReadonlySet<string>;
  /** Without it, no eyes. */
  onHidden?: (next: ReadonlySet<string>) => void;
  /** The filter field, for the page's `/` to focus. */
  filterRef?: Ref<HTMLInputElement>;
}

export function OutlinerList({ data, selected, onSelect, hidden = NO_HIDDEN, onHidden, filterRef }: OutlinerProps) {
  const fullTree = useMemo(() => groupTree(data), [data]);
  // The filter: typing stays quick over 685 objects; the list follows a beat behind.
  const [query, setQuery] = useState("");
  const words = useDeferredValue(useMemo(() => queryWords(query), [query]));
  const filtering = words.length > 0;
  const found = useMemo(() => (filtering ? filterObjects(data, words) : null), [data, words, filtering]);
  const foundSet = useMemo(() => (found ? new Set(found) : null), [found]);
  const tree = useMemo(() => (fullTree && foundSet ? pruneTree(fullTree, foundSet) : fullTree), [fullTree, foundSet]);
  // While filtering every group with a match is open; one closed by hand stays closed until the words change.
  const [filterClosed, setFilterClosed] = useState<{ words: string; keys: ReadonlySet<SelectKey> }>({ words: "", keys: new Set() });
  const wordsKey = words.join(" ");
  const closedNow = filterClosed.words === wordsKey ? filterClosed.keys : NO_KEYS;
  const mark = (text: string) =>
    filtering
      ? markWords(text, words).map((p, i) =>
          p.hit ? (
            <mark key={i} className="rounded-sm bg-accent-soft text-text">
              {p.text}
            </mark>
          ) : (
            p.text
          ),
        )
      : text;
  /**
   * The eye on a row: click to hide or show what it holds, Alt-click to show
   * only that. An object whose file says `visible: false` is hidden whatever the
   * eye says; its eye says so, and changes nothing.
   */
  const eye = (key: SelectKey, name: string) => {
    if (!onHidden) return null;
    const saved = !key.startsWith("objects.") || data.objects[key.slice("objects.".length)]?.visible;
    const shown = shownIn(data, hidden, key);
    const label = !saved ? `${name} is hidden in the scene file` : `${shown ? "Hide" : "Show"} ${name}`;
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={!shown}
        disabled={!saved}
        onClick={(e) => {
          e.stopPropagation();
          onHidden(e.altKey ? soloHidden(data, hidden, key) : toggleHidden(data, hidden, key));
        }}
        className={cn(
          "flex-shrink-0 rounded p-1 text-faint hover:text-text disabled:hover:text-faint",
          // Shown rows keep their eye out of the way until the row is hovered.
          shown && "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
        )}
      >
        {shown ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
      </button>
    );
  };
  // A selected group's objects show as selected too.
  const inGroup = useMemo(() => new Set(selected && isGroupKey(selected) ? membersOf(data, selected).map((n) => `objects.${n}`) : []), [data, selected]);
  // Groups open to show the selection, unless closed by hand; others open by hand.
  const around = useMemo(() => groupsAround(data, selected), [data, selected]);
  const [opened, setOpened] = useState<ReadonlySet<SelectKey>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<SelectKey>>(new Set());
  const isOpen = (key: SelectKey) => (filtering ? !closedNow.has(key) : opened.has(key) || (around.includes(key) && !closed.has(key)));
  const toggle = (key: SelectKey) => {
    if (filtering) {
      const next = new Set(closedNow);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setFilterClosed({ words: wordsKey, keys: next });
      return;
    }
    const open = !isOpen(key);
    const set = (s: ReadonlySet<SelectKey>, on: boolean) => {
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    };
    setOpened((s) => set(s, open));
    setClosed((s) => set(s, !open));
  };

  const item = (key: SelectKey, label: string, icon: ReactNode, hint?: string, faint?: boolean, depth = 0, eyeFor?: string) => (
    <li key={key} className="group/row flex items-center">
      <button
        type="button"
        aria-pressed={selected === key}
        onClick={() => onSelect(key)}
        style={depth ? { paddingLeft: `${0.5 + depth * 0.875}rem` } : undefined}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-label hover:bg-surface",
          (selected === key || inGroup.has(key)) && "bg-accent-soft text-text",
          faint && "text-faint",
        )}
      >
        <span className="text-muted-foreground">{icon}</span>
        {/* the name first: the hint gets what's left */}
        <span className={cn("min-w-0 truncate", !hint && "flex-1")}>{mark(label)}</span>
        {hint && <span className="min-w-0 flex-1 truncate text-right text-micro text-faint">{mark(hint)}</span>}
      </button>
      {eyeFor !== undefined && eye(key, eyeFor)}
    </li>
  );
  const objectItem = (name: string, depth = 0) => {
    const o = data.objects[name];
    return item(
      `objects.${name}`,
      name,
      o.source ? <Package className="size-3.5" /> : <Box className="size-3.5" />,
      o.source ? o.source.split("/").pop() : o.build?.primitive,
      !o.visible || hidden.has(name),
      depth,
      name,
    );
  };
  const groupItems = (node: GroupNode, depth: number): ReactNode[] =>
    node.items.map((it) => {
      if ("object" in it) return objectItem(it.object, depth);
      const g = it.group;
      const open = isOpen(g.key);
      return (
        <li key={g.key}>
          <div
            style={{ paddingLeft: `${depth * 0.875}rem` }}
            className={cn("group/row flex items-center rounded-md hover:bg-surface", selected === g.key && "bg-accent-soft text-text", !shownIn(data, hidden, g.key) && "text-faint")}
          >
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "Close" : "Open"} ${g.name}`}
              onClick={() => toggle(g.key)}
              className="flex-shrink-0 rounded p-1 text-muted-foreground hover:text-text"
            >
              <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
            </button>
            <button type="button" aria-pressed={selected === g.key} onClick={() => onSelect(g.key)} className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-2 text-left text-label">
              <Folder className="size-3.5 flex-shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{mark(g.name)}</span>
              <span className="tabular text-micro text-faint">{g.count.toLocaleString()}</span>
            </button>
            {eye(g.key, g.name)}
          </div>
          {open && <ul className="flex flex-col gap-px">{groupItems(g, depth + 1)}</ul>}
        </li>
      );
    });

  const all = Object.keys(data.objects);
  const objects = found ?? all;
  const lightNames = filtering ? filterLights(data, words) : Object.keys(data.lights);
  const cameraHint = typeof data.camera.view === "string" ? data.camera.view : "custom";
  const showCamera = !filtering || words.every((w) => `camera ${cameraHint}`.toLowerCase().includes(w));
  // Enter: the first thing found, as the list shows it.
  const first = (): SelectKey | undefined => {
    const walk = (node: GroupNode): string | undefined => {
      for (const it of node.items) {
        const name = "object" in it ? it.object : walk(it.group);
        if (name) return name;
      }
    };
    const object = tree ? walk(tree) : objects[0];
    if (object) return `objects.${object}`;
    if (lightNames[0]) return `lights.${lightNames[0]}`;
    return showCamera ? "camera" : undefined;
  };
  const nothing = filtering && !objects.length && !lightNames.length && !showCamera;
  return (
    <nav aria-label="Scene contents" className="flex flex-col gap-3">
      <div className="relative mx-1">
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint" />
        <input
          ref={filterRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              if (query) setQuery("");
              else e.currentTarget.blur();
            }
            if (e.key === "Enter") {
              const key = first();
              if (key) onSelect(key);
            }
          }}
          placeholder="Filter"
          title="Filter by name, group or file"
          aria-label="Filter the scene's contents"
          spellCheck={false}
          className="h-7 w-full rounded-md border border-border bg-background pr-7 pl-7 text-label text-text placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
        />
        {!query && (
          <Kbd size="xs" tone="muted" className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2">
            /
          </Kbd>
        )}
        {query && (
          <button type="button" aria-label="Clear the filter" onClick={() => setQuery("")} className="absolute top-1/2 right-1 -translate-y-1/2 rounded p-1 text-faint hover:text-text">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      {filtering && (
        <div className="-mt-2 flex items-center justify-between gap-2 px-2 text-micro">
          <span className="tabular truncate text-faint" aria-live="polite">
            {nothing ? <span className="text-muted-foreground">Nothing matches &ldquo;{query.trim()}&rdquo;.</span> : `${objects.length.toLocaleString()} of ${all.length.toLocaleString()}`}
          </span>
          {onHidden && objects.length > 0 && objects.length < all.length && (
            <button type="button" onClick={() => onHidden(new Set(all.filter((n) => !foundSet?.has(n))))} className="flex-shrink-0 rounded px-1 whitespace-nowrap text-muted-foreground hover:text-text">
              Show only these
            </button>
          )}
        </div>
      )}
      {(!filtering || objects.length > 0) && (
        <Group
          title="Objects"
          action={
            onHidden && hidden.size > 0 ? (
              <button type="button" onClick={() => onHidden(NO_HIDDEN)} className="rounded px-1 text-micro whitespace-nowrap text-muted-foreground hover:text-text">
                {hidden.size.toLocaleString()} hidden · Show all
              </button>
            ) : undefined
          }
        >
          {!all.length ? <li className="px-2 text-micro text-faint">none</li> : tree ? groupItems(tree, 0) : objects.map((name) => objectItem(name))}
        </Group>
      )}
      {(!filtering || lightNames.length > 0) && (
        <Group title="Lights">
          {lightNames.length ? lightNames.map((name) => item(`lights.${name}`, name, <Lightbulb className="size-3.5" />, data.lights[name].type)) : <li className="px-2 text-micro text-faint">none</li>}
        </Group>
      )}
      {showCamera && <Group title="Camera">{item("camera", "camera", <CameraIcon className="size-3.5" />, cameraHint)}</Group>}
    </nav>
  );
}

function Group({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2 px-2">
        <h3 className="text-micro font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
        {action}
      </div>
      <ul className="flex flex-col gap-px">{children}</ul>
    </div>
  );
}

/**
 * How a length goes back into the file: in the unit it was written in ("10cm"
 * stays in cm), else as a plain number in the file's `units`.
 */
export function lengthWriter(raw: unknown, units: string) {
  return (path: Path, metres: number): unknown => {
    const was = getAt(raw, path);
    const m = typeof was === "string" ? /(mm|cm|m|km|in|ft)\s*$/i.exec(was) : null;
    if (m) {
      const unit = m[1].toLowerCase() as keyof typeof LENGTH_UNITS;
      return `${round(metres / LENGTH_UNITS[unit])}${unit}`;
    }
    return round(metres / (isLengthUnit(units) ? LENGTH_UNITS[units] : 1));
  };
}

export function PropertiesFor({
  data,
  raw,
  selected,
  io,
  robots = {},
}: {
  data: Scene;
  raw: unknown;
  selected?: SelectKey;
  io: FieldIo;
  /** Each loaded robot's joints, by object name, as the viewport reports them. */
  robots?: Record<string, JointDef[]>;
}) {
  if (!selected) return <PanelNote>Select something to edit it.</PanelNote>;
  if (isGroupKey(selected)) {
    const n = membersOf(data, selected).length;
    return (
      <PanelNote>
        {selected.slice("group:".length)} holds {n.toLocaleString()} {n === 1 ? "object" : "objects"}. Select one to edit it.
      </PanelNote>
    );
  }
  const length = lengthWriter(raw, data.units);
  // The scene is in metres; fields show the file's own units.
  const unit = data.units;
  const perUnit = isLengthUnit(unit) ? LENGTH_UNITS[unit] : 1;
  const inUnits = (v: [number, number, number]) => v.map((m) => m / perUnit) as [number, number, number];

  if (selected === "camera") {
    const c = data.camera;
    return (
      <>
        <Section title="Camera" path="camera">
          <SelectField
            label="View"
            path={["camera", "view"]}
            value={typeof c.view === "string" ? c.view : "custom"}
            options={["front", "back", "left", "right", "top", "iso", ...(typeof c.view === "string" ? [] : ["custom"])].map((v) => ({ value: v, label: v }))}
            io={io}
          />
          <SliderField label="Fit" path={["camera", "fit"]} value={c.fit} io={io} min={0.1} max={1} />
          <NumberField label="Field of view" path={["camera", "fov"]} value={c.fov} io={io} step={1} suffix="°" />
          <ReadOnlyField label="Size" path={["camera", "size"]} value={`${c.size[0]} × ${c.size[1]}`} />
          <ReadOnlyField label="Background" path={["camera", "background"]} value={c.background} />
        </Section>
        <Section title="Look" path="look">
          <SelectField
            label="Tone mapping"
            path={["look", "toneMapping"]}
            value={data.look.toneMapping}
            options={[
              { value: "pbr-neutral", label: "PBR Neutral" },
              { value: "none", label: "none" },
            ]}
            io={io}
          />
          <SliderField label="Exposure" path={["look", "exposure"]} value={data.look.exposure} io={io} min={-4} max={4} step={0.1} />
          <SliderField label="Environment" path={["environment", "intensity"]} value={data.environment.intensity} io={io} min={0} max={4} step={0.05} />
          <NumberField label="Env. rotate" path={["environment", "rotate"]} value={data.environment.rotate} io={io} step={5} suffix="°" />
        </Section>
      </>
    );
  }

  const [kind, name] = splitKey(selected);
  if (kind === "objects") {
    const o = data.objects[name];
    if (!o) return <PanelNote>{name} is no longer in the scene.</PanelNote>;
    const base: Path = ["objects", name];
    const material = o.material ? data.materials[o.material] : undefined;
    return (
      <>
        <Section title={name} path={`objects.${name}`}>
          <ReadOnlyField label={o.source ? "Source" : "Shape"} path={o.source ? [...base, "source"] : [...base, "build"]} value={o.source ?? o.build?.primitive ?? "—"} />
          <ToggleField label="Visible" path={[...base, "visible"]} value={o.visible} io={io} />
        </Section>
        <Section title="Transform">
          <Vec3Field label="Position" path={[...base, "at"]} value={inUnits(o.at)} io={io} suffix={unit} toFile={(n, i) => length([...base, "at", i], n * perUnit)} />
          <Vec3Field label="Rotation" path={[...base, "rotate"]} value={o.rotate} io={io} step={1} suffix="°" />
          <Vec3Field label="Scale" path={[...base, "scale"]} value={o.scale} io={io} />
        </Section>
        {robots[name] && <JointsSection object={name} joints={jointsOf(robots[name], o.joints, data.units)} units={data.units} io={io} />}
        {o.material && material ? (
          <MaterialSection name={o.material} io={io} data={data} />
        ) : (
          <Section title="Material">
            <EmptyNote>{o.material ? `No material named ${o.material}.` : o.source ? (isRobot(o.source) ? "The robot's own materials." : "The GLB's own materials.") : "The default clay."}</EmptyNote>
          </Section>
        )}
      </>
    );
  }
  if (kind === "lights") {
    const l = data.lights[name];
    if (!l) return <PanelNote>{name} is no longer in the scene.</PanelNote>;
    const base: Path = ["lights", name];
    return (
      <Section title={name} path={`lights.${name}`}>
        <SelectField
          label="Type"
          path={[...base, "type"]}
          value={l.type}
          options={["point", "spot", "directional"].map((v) => ({ value: v, label: v }))}
          io={io}
        />
        <ColorField label="Color" path={[...base, "color"]} value={l.color} io={io} />
        <NumberField label="Intensity" path={[...base, "intensity"]} value={l.intensity} io={io} step={0.1} min={0} suffix={l.type === "directional" ? "lx" : "cd"} />
        {l.type === "directional" ? (
          <Vec3Field label="Direction" path={[...base, "direction"]} value={l.direction} io={io} step={0.02} unit />
        ) : (
          <Vec3Field label="Position" path={[...base, "at"]} value={inUnits(l.at)} io={io} suffix={unit} toFile={(n, i) => length([...base, "at", i], n * perUnit)} />
        )}
        {l.type === "spot" && <NumberField label="Angle" path={[...base, "angle"]} value={l.angle} io={io} step={1} min={1} max={89} suffix="°" />}
        <ToggleField label="Shadow" path={[...base, "shadow"]} value={l.shadow} io={io} />
      </Section>
    );
  }
  return <PanelNote>Select something to edit it.</PanelNote>;
}

function MaterialSection({ name, data, io }: { name: string; data: Scene; io: FieldIo }) {
  const m = data.materials[name];
  const base: Path = ["materials", name];
  return (
    <Section title="Material" path={`materials.${name}`}>
      <ColorField label="Base color" path={[...base, "baseColor"]} value={m.baseColor} io={io} />
      <SliderField label="Roughness" path={[...base, "roughness"]} value={m.roughness} io={io} min={0} max={1} />
      <SliderField label="Metallic" path={[...base, "metallic"]} value={m.metallic} io={io} min={0} max={1} />
      <ColorField label="Emissive" path={[...base, "emissive"]} value={m.emissive} io={io} />
      <NumberField label="Emission" path={[...base, "emissiveStrength"]} value={m.emissiveStrength} io={io} step={0.1} min={0} />
      <SliderField label="Opacity" path={[...base, "opacity"]} value={m.opacity} io={io} min={0} max={1} />
    </Section>
  );
}

/** "objects.key light" → ["objects", "key light"]: names may hold dots, so split once. */
export function splitKey(key: SelectKey): [string, string] {
  const i = key.indexOf(".");
  return i < 0 ? [key, ""] : [key.slice(0, i), key.slice(i + 1)];
}

/** The bottom strip: newest change first, in words. */
export function LogList({ entries }: { entries: LogEntry[] }) {
  if (!entries.length) return <EmptyNote>No changes yet</EmptyNote>;
  return (
    <ol aria-label="Changes" className="flex flex-col gap-0.5 font-mono text-micro">
      {[...entries].reverse().map((e, i) => (
        <li key={`${e.at}-${e.path}-${i}`} className="flex gap-3">
          <time dateTime={e.at} className="flex-shrink-0 whitespace-nowrap text-faint tabular">
            {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </time>
          {/* "Julia" and "agent" line up; a longer handle widens its row rather than run into the change */}
          <span title={whoName(e.who)} className={cn("min-w-10 max-w-32 flex-shrink-0 truncate", !isAgentWho(e.who) ? "text-accent" : "text-muted-foreground")}>{whoName(e.who)}</span>
          <span className="min-w-0 truncate text-text">{describeChange(e)}</span>
        </li>
      ))}
    </ol>
  );
}

/** Over the viewport when the file doesn't read: the scene below is the last one that did. */
export function SceneErrors({ errors, kept }: { errors: string[]; kept: boolean }) {
  if (!errors.length) return null;
  return (
    <div role="alert" className="absolute inset-x-2 top-2 z-10 rounded-md border border-red/50 bg-bg/95 px-3 py-2 text-label shadow-sm">
      <p className="mb-1 font-medium text-red">{kept ? "The scene file has a problem; showing the last version that read." : "The scene file has a problem."}</p>
      <ul className="flex flex-col gap-0.5 font-mono text-micro text-text">
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </div>
  );
}

/** An empty state in the properties panel, which has no padding of its own (its sections run edge to edge). */
function PanelNote({ children }: { children: ReactNode }) {
  return (
    <div className="px-3 py-2">
      <EmptyNote>{children}</EmptyNote>
    </div>
  );
}

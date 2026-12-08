// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/keymap.ts. Changed for geumul: geumul's
// table (the camera, views, look, model, animation and studio keys Julia
// approved in room message 3c55b9e8); scopes are global, viewer, studio and
// preview, and a binding may be live in several; `hold` bindings (WASD, Q/E, Shift)
// are held rather than pressed and match the physical key; `planned`
// bindings reserve a key for a feature that doesn't exist yet, out of the
// cheatsheet and the palette until it does; a Shift+digit chord is
// `shift+1`, whatever the layout types; no desktop-app keys or hint labels.

/** The app's keyboard vocabulary.
 *
 *  One table, declared once: the keybind dispatcher, the reveal badges drawn on
 *  the targets themselves, the ⌘K palette's shortcut column and the `?`
 *  cheatsheet all read from here, so a binding can't exist in one surface and
 *  be missing from another. `findConflicts` is asserted empty by a unit test,
 *  so a duplicate is a red gate rather than a key that silently stops working.
 *
 *  A person's changed keys are applied with `setKeyOverrides` (the provider
 *  reads them from localStorage, `geumul:keys`), and every lookup reads the
 *  table with them applied, so the dispatcher, the badges and the cheatsheet
 *  all show the person's keys rather than the defaults.
 *
 *  Notation: a chord is an optional `mod+` (⌘ on macOS, Ctrl elsewhere) and
 *  `alt+` (⌥ on macOS) prefix followed by the key — case-sensitive for bare
 *  letters, so "J" means shift+j. A digit with Shift is `shift+1`. A `hold`
 *  binding names physical keys in lower case ("w") and is held whatever
 *  modifiers are down, so Shift can make WASD faster. */

export type KeyScope = "global" | "viewer" | "studio" | "preview" | "library";

export interface Binding {
  /** Action id a component registers a handler for. */
  id: string;
  /** Chords that trigger it; any one of them fires the action. */
  keys: string[];
  label: string;
  /** Cheatsheet section. */
  group: string;
  /** Where the binding is live: "global" everywhere, else the scopes a page declares. */
  scope: KeyScope | readonly KeyScope[];
  /** List the chords as a first…last range; for runs like ⌥1 through ⌥9. */
  abbreviate?: boolean;
  /** Draw every chord, not the first (and an alternative): W A S D. */
  every?: boolean;
  /** Set false to keep the binding out of the command palette: a key that holds
   *  an overlay open, or one the palette itself answers better. */
  palette?: boolean;
  /** Held, not pressed: the handler hears the key go down and come up. */
  hold?: boolean;
  /** Reserved for a feature that doesn't exist yet: never fires, and stays out
   *  of the cheatsheet and the palette, but a conflict with it still fails. */
  planned?: boolean;
  /** A mouse gesture ("dblclick"), listed with the keys: the view it acts on
   *  handles the gesture itself, and registering the action says the page does. */
  mouse?: boolean;
}

/** The modifier that, held on its own, reveals every navigation key as a badge
 *  on the thing it selects. ⌥ rather than ⌘/Ctrl because the obvious mnemonic
 *  chords there — ⌘C, ⌘L, ⌘P, ⌘S — are all taken by the browser. */
export const REVEAL_MODIFIER_KEY = "Alt";

const PROJECT_DIGIT_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => `alt+${d}`);

/** The 3D views: the viewer's asset and the studio's scene. */
const VIEWS: readonly KeyScope[] = ["viewer", "studio"];

export const KEYMAP: Binding[] = [
  // ── Help ──────────────────────────────────────────────────────────────────
  { id: "palette.open", keys: ["mod+k"], label: "Command palette", group: "Help", scope: "global", palette: false },
  { id: "help.keys", keys: ["?"], label: "Keyboard shortcuts", group: "Help", scope: "global" },
  // The page's own search box (the Library's, a project's); where there's none, `/` is left alone.
  { id: "search.focus", keys: ["/"], label: "Search this page", group: "Help", scope: "global" },

  // ── Navigate ──────────────────────────────────────────────────────────────
  { id: "rail.toggle", keys: ["alt+b"], label: "Collapse / expand the sidebar", group: "Navigate", scope: "global" },
  // As Mycelium's `\` folds its rail: here, every side column on the page, and back (Julia, 0b3308fa).
  { id: "columns.toggle", keys: ["\\"], label: "Hide or show side panels", group: "Navigate", scope: "global" },
  {
    id: "projects.digit",
    keys: PROJECT_DIGIT_KEYS,
    abbreviate: true,
    label: "Jump to one of the first nine projects",
    group: "Navigate",
    scope: "global",
    // The palette lists the projects themselves, by name and past the ninth.
    palette: false,
  },
  { id: "projects.next", keys: ["alt+BracketRight"], label: "Next project", group: "Navigate", scope: "global" },
  { id: "projects.prev", keys: ["alt+BracketLeft"], label: "Previous project", group: "Navigate", scope: "global" },
  { id: "view.home", keys: ["alt+h"], label: "Project home", group: "Navigate", scope: "global" },
  { id: "view.library", keys: ["alt+l"], label: "Project library", group: "Navigate", scope: "global" },
  { id: "view.scenes", keys: ["alt+s"], label: "Project scenes", group: "Navigate", scope: "global" },
  { id: "view.shots", keys: ["alt+t"], label: "Project shots", group: "Navigate", scope: "global" },

  // ⌘/ shows and hides the thread panel, as Mycelium's agent screen opens with it; only where there's something to talk about.
  { id: "rooms.window", keys: ["mod+Slash"], label: "Show or hide threads", group: "Navigate", scope: "global" },
  // Live only while the thread panel's box is empty and says a plain `@` just went to someone working
  // (Mycelium's, as it is); with text in the box, ⌘↵ isn't taken.
  { id: "composer.interrupt", keys: ["mod+Enter"], label: "Interrupt who you just mentioned", group: "Navigate", scope: "global", palette: false },

  // ── Camera: the viewer and the studio ──────────────────────────────────────
  { id: "camera.move", keys: ["w", "a", "s", "d"], every: true, hold: true, label: "Move", group: "Camera", scope: VIEWS, palette: false },
  // The camera style (Settings → Keys) says which keys turn and rise: these are Gaming's,
  // Julia's default (a8f1dee8). 3D's are in STYLE_3D. Each run is in order: left, right; down, up.
  { id: "camera.turn", keys: ["q", "e"], every: true, hold: true, label: "Turn left / right", group: "Camera", scope: VIEWS, palette: false },
  // C, not Ctrl: Ctrl+W closes the browser tab
  { id: "camera.rise", keys: ["c", "Space"], every: true, hold: true, label: "Down / up", group: "Camera", scope: VIEWS, palette: false },
  { id: "camera.faster", keys: ["Shift"], hold: true, label: "Hold to move faster", group: "Camera", scope: VIEWS, palette: false },
  { id: "camera.walk", keys: ["o"], label: "Walk", group: "Camera", scope: VIEWS },
  { id: "camera.frame", keys: ["f"], label: "Frame selection", group: "Camera", scope: VIEWS },
  // Julia, via lead (bfbf3dfc): a smooth move that frames the thing and orbits about it; in the studio it selects it too
  { id: "camera.focus", keys: ["dblclick"], mouse: true, label: "Focus", group: "Camera", scope: VIEWS, palette: false },
  { id: "camera.frameAll", keys: ["Home"], label: "Frame everything", group: "Camera", scope: VIEWS },
  { id: "camera.scene", keys: ["0"], label: "Look through the scene's camera", group: "Camera", scope: "studio" },

  // ── Views ─────────────────────────────────────────────────────────────────
  { id: "camera.view", keys: ["1", "2", "3", "4"], every: true, label: "Front, right, top, iso", group: "Views", scope: VIEWS, palette: false },
  { id: "camera.viewOpposite", keys: ["shift+1", "shift+2", "shift+3", "shift+4"], every: true, label: "Opposite view", group: "Views", scope: VIEWS, palette: false },
  { id: "camera.ortho", keys: ["5"], label: "Perspective / orthographic", group: "Views", scope: VIEWS },

  // ── Look ──────────────────────────────────────────────────────────────────
  { id: "look.style", keys: ["z"], label: "Shaded, wireframe, normals, UV", group: "Look", scope: "viewer" },
  { id: "look.grid", keys: ["g"], label: "Show / hide the grid", group: "Look", scope: "viewer" },
  { id: "look.xray", keys: ["x"], label: "X-ray", group: "Look", scope: VIEWS },
  { id: "look.background", keys: ["b"], label: "Background", group: "Look", scope: VIEWS },
  // Julia (69de8150): what a scene costs to draw; P for performance
  { id: "look.stats", keys: ["p"], label: "Show / hide stats", group: "Look", scope: VIEWS },

  // ── Model ─────────────────────────────────────────────────────────────────
  // a model's versions in the viewer, a scene's in the studio
  { id: "version.prev", keys: ["["], label: "Previous version", group: "Model", scope: VIEWS },
  { id: "version.next", keys: ["]"], label: "Next version", group: "Model", scope: VIEWS },
  // V for versus: C is Gaming's down, held whatever modifiers are down (lead, Shift+C wouldn't fire)
  { id: "version.compare", keys: ["v"], label: "Compare with previous version", group: "Model", scope: "viewer" },
  { id: "tool.measure", keys: ["m"], label: "Measure", group: "Model", scope: "viewer" },
  { id: "panel.inspect", keys: ["i"], label: "Inspect", group: "Model", scope: "viewer" },

  // ── Animation: the viewer's clips, the motion studio's shot ─────────────────
  // K in Gaming, where Space goes up (as in video editors); Space in 3D
  { id: "anim.play", keys: ["k"], label: "Play / pause", group: "Animation", scope: VIEWS },
  // ← → too in the motion studio, as before; the preview's ← → step through assets.
  { id: "anim.stepBack", keys: [",", "ArrowLeft"], label: "Previous frame", group: "Animation", scope: "studio" },
  { id: "anim.stepForward", keys: [".", "ArrowRight"], label: "Next frame", group: "Animation", scope: "studio" },
  { id: "anim.deleteKey", keys: ["Delete", "Backspace"], label: "Delete the selected key", group: "Animation", scope: "studio" },
  { id: "anim.frameBack", keys: [","], label: "Previous frame", group: "Animation", scope: "viewer" },
  { id: "anim.frameForward", keys: ["."], label: "Next frame", group: "Animation", scope: "viewer" },
  { id: "anim.clipPrev", keys: ["j"], label: "Previous clip", group: "Animation", scope: "viewer" },
  { id: "anim.clipNext", keys: ["l"], label: "Next clip", group: "Animation", scope: "viewer" },

  // ── Studio ────────────────────────────────────────────────────────────────
  // T R Y, a row of their own: W E R (Unity) and G R S (Blender) both clash with WASD.
  { id: "tool.move", keys: ["t"], label: "Move handles", group: "Studio", scope: "studio" },
  { id: "tool.rotate", keys: ["r"], label: "Rotate handles", group: "Studio", scope: "studio" },
  { id: "tool.scale", keys: ["y"], label: "Scale handles", group: "Studio", scope: "studio" },
  { id: "selection.clear", keys: ["Escape"], label: "Select nothing", group: "Studio", scope: "studio", palette: false },
  // lead (1cd36e60): every value written in the studio is a step; the eyes aren't (they're the view's)
  { id: "edit.undo", keys: ["mod+z"], label: "Undo your last change", group: "Studio", scope: "studio" },
  { id: "edit.redo", keys: ["mod+shift+z", "mod+y"], label: "Redo", group: "Studio", scope: "studio" },
  // Julia (165d8485): hide a floor or a room to look inside; the view only, never the file
  { id: "view.hide", keys: ["h"], label: "Hide / show selection", group: "Studio", scope: "studio" },

  // ── Preview window ────────────────────────────────────────────────────────
  // as in Finder: Space on the card under the pointer (or focused) opens the quick look
  { id: "library.quicklook", keys: ["Space"], label: "Quick look", group: "Preview", scope: "library" },
  { id: "preview.prev", keys: ["ArrowLeft"], label: "Previous asset", group: "Preview", scope: "preview" },
  { id: "preview.next", keys: ["ArrowRight"], label: "Next asset", group: "Preview", scope: "preview" },
];

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "OS", "AltGraph"]);

/** True for the keydown a modifier fires on its own. */
export function isModifierKey(key: string): boolean {
  return MODIFIER_KEYS.has(key);
}

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/** The physical key behind an event, for chords where the produced character
 *  can't be trusted: ⌥C reports "ç" on macOS, and any non-QWERTY layout moves
 *  the letters around. */
export function physicalKey(code: string, fallback: string): string {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  // no code to go by (some keyboards, some test drivers): name the key the way the code would
  if (!code || code === "Unknown") return PUNCTUATION_CODES[fallback] ?? fallback;
  return code;
}

const PUNCTUATION_CODES: Record<string, string> = { "/": "Slash", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash" };

/** The chord a key event denotes, in the notation `keys` uses. The platform's
 *  *other* command modifier maps to an inert `foreign+` prefix that no binding
 *  can declare, so ⌃C on macOS never fires the binding on `c`. */
export function eventToChord(e: KeyboardEvent, mac: boolean): string {
  const parts: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) parts.push("mod");
  if (mac ? e.ctrlKey : e.metaKey) parts.push("foreign");
  if (e.altKey) parts.push("alt");
  // With ⌘/Ctrl or ⌥, Shift is part of the chord: ⇧⌘Z (redo) isn't ⌘Z.
  if (parts.length > 0 && e.shiftKey) parts.push("shift");
  if (parts.length > 0) parts.push(physicalKey(e.code, e.key));
  // Shift with a digit types !, @, # or something else by layout: the digit is what's meant.
  else if (e.shiftKey && /^Digit[0-9]$/.test(e.code)) parts.push("shift", e.code.slice(5));
  else parts.push(e.key === " " ? "Space" : e.key);
  return parts.join("+");
}

const CHORD_LABELS: Record<string, string> = {
  Escape: "Esc",
  Backslash: "\\",
  Slash: "/",
  BracketLeft: "[",
  BracketRight: "]",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  PageUp: "PgUp",
  PageDown: "PgDn",
  dblclick: "Double-click",
};

/** True for a chord the reveal modifier fires — the only kind a badge can
 *  honestly draw, since a badge is read while that modifier is held. */
export function isRevealChord(chord: string): boolean {
  return chord.startsWith("alt+");
}

/** True for a ⌘/Ctrl chord (stays live when text input has focus). */
export function isCommandChord(chord: string): boolean {
  return chord.startsWith("mod+");
}

/** The key half of a chord, as it reads on a badge or a keycap: "alt+c" → "C". */
export function chordKey(chord: string): string {
  const key = chord.split("+").pop() || "+";
  const label = CHORD_LABELS[key] ?? key;
  return label.length === 1 ? label.toUpperCase() : label;
}

/** Render a whole chord for display (⌥⌘ vs Alt/Ctrl by platform). */
export function formatChord(chord: string, mac: boolean): string {
  // "mod+/" splits into a trailing "/"; "+" alone is a key, not a separator
  const parts = chord.split("+");
  parts.pop();
  const mods = parts.map((m) => (m === "mod" ? (mac ? "⌘" : "Ctrl") : m === "shift" ? (mac ? "⇧" : "Shift") : mac ? "⌥" : "Alt"));
  // A plus between the keys on every platform, so a cap reads as keys pressed
  // together (⌘+Enter) rather than one cramped word.
  return [...mods, chordKey(chord)].join("+");
}

/** Actions whose keys can't be changed: a run of keys (⌥1–9) that only makes
 *  sense whole, and those whose order means something (W A S D). */
export const FIXED_BINDINGS: ReadonlySet<string> = new Set(["projects.digit", "camera.view", "camera.viewOpposite", "camera.focus"]);

/** How the camera keys feel: Gaming (Q/E turn, Space up, C down, K plays) or 3D
 *  (Q/E down and up, the mouse turns, Space plays), as most 3D tools have it. */
export type CameraStyle = "gaming" | "3d";
export const CAMERA_STYLES: readonly { value: CameraStyle; label: string }[] = [
  { value: "gaming", label: "Gaming" },
  { value: "3d", label: "3D" },
];
export const DEFAULT_CAMERA_STYLE: CameraStyle = "gaming";

/** 3D's keys where they differ from the table's; null: no such action in 3D. */
const STYLE_3D: Readonly<Record<string, readonly string[] | null>> = {
  "camera.turn": null,
  "camera.rise": ["q", "e"],
  "anim.play": ["Space"],
};

/** The table for a camera style, before anyone's changes. */
export function keymapFor(style: CameraStyle): Binding[] {
  if (style === "gaming") return KEYMAP;
  return KEYMAP.flatMap((b) => {
    const keys = STYLE_3D[b.id];
    if (keys === undefined) return [b];
    return keys ? [{ ...b, keys: [...keys] }] : [];
  });
}

let style: CameraStyle = DEFAULT_CAMERA_STYLE;
let overrides: Readonly<Record<string, readonly string[]>> = {};
let active: Binding[] = KEYMAP;
let version = 0;
const listeners = new Set<() => void>();

function rebuild(): void {
  active = applyOverrides(keymapFor(style), overrides);
  version += 1;
  for (const l of [...listeners]) l();
}

/** Hear the table change (a style picked, a key changed): for useSyncExternalStore. */
export function subscribeKeymap(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A number that changes whenever the table does. */
export function keymapVersion(): number {
  return version;
}

export function cameraStyle(): CameraStyle {
  return style;
}

export function setCameraStyle(next: CameraStyle): void {
  style = next;
  rebuild();
}

/** Replace the person's changed shortcuts. An override for an unknown or fixed
 *  action is ignored, and so is one for a held run with the wrong number of keys. */
export function setKeyOverrides(next: Readonly<Record<string, readonly string[]>>): void {
  overrides = next;
  rebuild();
}

/** The table with a set of overrides applied. */
export function applyOverrides(table: readonly Binding[], changes: Readonly<Record<string, readonly string[]>>): Binding[] {
  return table.map((b) => {
    const keys = changes[b.id];
    if (!keys || keys.length === 0 || FIXED_BINDINGS.has(b.id)) return b;
    // W A S D are forward, left, back, right: a change keeps one key for each
    if (b.every && keys.length !== b.keys.length) return b;
    return { ...b, keys: [...keys] };
  });
}

/** The person's changed keys, as saved. */
export function currentOverrides(): Record<string, string[]> {
  return Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, [...v]]));
}

/** The bindings in force: the table with the person's changes applied. */
export function activeKeymap(): readonly Binding[] {
  return active;
}

/** The keys an action has by default, before anyone changed them. */
export function defaultKeys(id: string): string[] {
  return keymapFor(style).find((b) => b.id === id)?.keys ?? [];
}

/** An action's keys in force, in order (a run's: left, right; down, up); empty where there's no such action. */
export function keysOf(id: string): readonly string[] {
  return active.find((b) => b.id === id)?.keys ?? [];
}

/** Whether the person changed an action's keys. */
export function isOverridden(id: string): boolean {
  return Boolean(overrides[id]) && !FIXED_BINDINGS.has(id);
}

/** The scopes a binding is live in. */
export function scopesOf(binding: Binding): readonly KeyScope[] {
  return typeof binding.scope === "string" ? [binding.scope] : binding.scope;
}

function inScope(binding: Binding, scopes: readonly KeyScope[]): boolean {
  return scopesOf(binding).some((s) => scopes.includes(s));
}

/** The bindings that fire here and the cheatsheet lists: live, and not planned. */
export function bindingsInScope(scopes: readonly KeyScope[]): Binding[] {
  return active.filter((b) => !b.planned && inScope(b, scopes));
}

/** Bindings a command palette row can stand for: live here, and not opted out. */
export function paletteBindings(scopes: readonly KeyScope[]): Binding[] {
  return bindingsInScope(scopes).filter((b) => b.palette !== false && !b.hold);
}

/** The binding a pressed chord fires, if any. Held bindings are matched by `heldBinding`. */
export function matchBinding(chord: string, scopes: readonly KeyScope[]): Binding | undefined {
  return active.find((b) => !b.planned && !b.hold && !b.mouse && inScope(b, scopes) && b.keys.includes(chord));
}

/** The held binding a physical key belongs to ("w", "Shift"), if any. */
export function heldBinding(key: string, scopes: readonly KeyScope[]): Binding | undefined {
  return active.find((b) => !b.planned && b.hold && inScope(b, scopes) && b.keys.includes(key));
}

/** The chord a given action answers to — what a target draws on its badge. */
export function chordFor(id: string): string | undefined {
  return active.find((b) => b.id === id)?.keys[0];
}

/** Whether two bindings can be live at once: they share a scope, or one is global. */
function overlap(a: Binding, b: Binding): boolean {
  const as = scopesOf(a);
  const bs = scopesOf(b);
  return as.includes("global") || bs.includes("global") || as.some((s) => bs.includes(s));
}

/** Whether a clash can be settled by swapping: a fixed action keeps its keys
 *  whatever is written for it, so a swap onto one would leave two actions on
 *  the same key. */
export function canSwap(clashes: readonly Binding[]): boolean {
  return clashes.every((b) => !FIXED_BINDINGS.has(b.id));
}

/** What giving ``id`` the keys ``keys`` would collide with, in the bindings in
 *  force: the other actions sharing one of those keys where both are live. */
export function conflictsFor(id: string, keys: readonly string[]): Binding[] {
  const self = active.find((b) => b.id === id);
  if (!self) return [];
  return active.filter((b) => b.id !== id && overlap(b, self) && b.keys.some((k) => keys.some((x) => sameKey(b, self, k, x))));
}

/** Whether chord `a` of binding `x` and chord `b` of binding `y` are the same key: a held
 *  "w" is the physical W, so it clashes with "w" and "W" alike. */
function sameKey(x: Binding, y: Binding, a: string, b: string): boolean {
  if (a === b) return true;
  if (x.hold || y.hold) return a.toLowerCase() === b.toLowerCase() && !a.includes("+") && !b.includes("+");
  return false;
}

/** Two bindings collide if they share a key in overlapping scopes, or reuse
 *  an action id. Planned bindings count: their keys are reserved. */
export function findConflicts(bindings: readonly Binding[] = KEYMAP): string[] {
  const conflicts: string[] = [];
  const seenIds = new Set<string>();
  for (const b of bindings) {
    if (seenIds.has(b.id)) conflicts.push(`duplicate action id "${b.id}"`);
    seenIds.add(b.id);
  }
  for (let i = 0; i < bindings.length; i += 1) {
    for (let j = i + 1; j < bindings.length; j += 1) {
      const a = bindings[i];
      const b = bindings[j];
      if (!overlap(a, b)) continue;
      for (const chord of a.keys) {
        const other = b.keys.find((k) => sameKey(a, b, chord, k));
        if (other !== undefined) conflicts.push(`${a.id} and ${b.id} both bind "${chord}"`);
      }
    }
  }
  return conflicts;
}

/** An action's key as this platform spells it ("⌥+B", "Alt+B"), for a tooltip or a hint; "" if it has none. */
export function keyLabel(id: string): string {
  const chord = chordFor(id);
  return chord ? formatChord(chord, isMacPlatform()) : "";
}

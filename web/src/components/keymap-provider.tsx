// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/keymap-provider.tsx. Changed for
// geumul: the palette stays geumul's own (lib/palette.tsx), which reads the
// live actions from here; held bindings (WASD) are tracked while down; a
// dialog marked `data-key-scope` (the Library's preview window, which holds a
// viewer) keeps the keys live; the person's changed keys are read from
// localStorage (`geumul:keys`), and the camera style (`geumul:camera-style`);
// no hint mode.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { Keyboard } from "lucide-react";
import { KeymapCheatsheet } from "@/components/keymap-cheatsheet";
import { Tooltip } from "@/components/ui/tooltip";
import type { PaletteCommand } from "@/lib/commands";
import {
  chordFor,
  eventToChord,
  heldBinding,
  isCommandChord,
  isMacPlatform,
  isModifierKey,
  matchBinding,
  paletteBindings,
  physicalKey,
  REVEAL_MODIFIER_KEY,
  cameraStyle,
  currentOverrides,
  keymapVersion,
  setCameraStyle,
  setKeyOverrides,
  subscribeKeymap,
  DEFAULT_CAMERA_STYLE,
  type CameraStyle,
  type KeyScope,
} from "@/lib/keymap";

/** Returning `false` says it had nothing to do, and leaves the key alone. */
type Handler = (chord: string) => unknown;

/** Where the person's changed keys are kept: `{ "camera.frame": ["v"] }`. */
export const OVERRIDES_KEY = "geumul:keys";
/** Where the camera style is kept: "gaming" or "3d". */
export const CAMERA_STYLE_KEY = "geumul:camera-style";

interface KeymapApi {
  /** Handle an action from the keymap while mounted. */
  register: (id: string, handler: Handler) => () => void;
  /** Mark a scope live (its bindings fire and list in the cheatsheet). */
  pushScope: (scope: KeyScope) => () => void;
  /** The actions the palette can run here: live, and handled. */
  commands: () => PaletteCommand[];
  /** The keys of a held action that are down now ("w", "d"); empty when none. */
  held: (id: string) => readonly string[];
  openHelp: () => void;
  subscribeReveal: (listener: (revealed: boolean) => void) => () => void;
  revealed: () => boolean;
  /** Hand the keymap a key from inside a dialog that stops keys reaching the window. */
  forward: (e: KeyboardEvent) => void;
  /** Run an action as its key would (a toolbar's button): `chord` picks among keys that differ, as "2" of the views. */
  run: (id: string, chord?: string) => boolean;
  /** Take every key press, before any binding, until the returned function is called (recording a new key). */
  capture: (handler: (e: KeyboardEvent) => void) => () => void;
}

const KeymapContext = createContext<KeymapApi | null>(null);

function useKeymap(hook: string): KeymapApi {
  const api = useContext(KeymapContext);
  if (!api) throw new Error(`${hook} must be used within a KeymapProvider`);
  return api;
}

function isEditable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

const CONTROL_ROLES = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "checkbox", "radio", "switch"]);

/** A focused control that Enter or Space presses: those keys are the control's. */
function isControl(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === "BUTTON" || tag === "SUMMARY" || (tag === "A" && el.hasAttribute("href"))) return true;
  const role = el.getAttribute("role");
  return role !== null && CONTROL_ROLES.has(role);
}

/** Keys stay out of the way of an open dialog: what's behind it isn't what the
 *  person is looking at, and the dialog owns its own Escape. A dialog that
 *  declares a scope of the keymap's (`data-key-scope`) is one the keys serve. */
function modalIsOpen(): boolean {
  if (typeof document === "undefined") return false;
  const open = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]');
  return [...open].some((d) => !d.closest("[data-key-scope]"));
}

function readStyle(): CameraStyle {
  try {
    const v = localStorage.getItem(CAMERA_STYLE_KEY);
    return v === "gaming" || v === "3d" ? v : DEFAULT_CAMERA_STYLE;
  } catch {
    return DEFAULT_CAMERA_STYLE;
  }
}

function readOverrides(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(OVERRIDES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((k) => typeof k === "string")));
  } catch {
    return {};
  }
}

/** Hosts the app's keybinds: one window-level listener that resolves key
 *  events against the central keymap and dispatches to whoever registered the
 *  action. Typing is typing — while a text input holds focus nothing fires but
 *  Escape, which blurs, and ⌘/Ctrl chords.
 *
 *  It sits above every page (and the palette), so a page's bindings register
 *  into the one context. */
export function KeymapProvider({ children }: { children: ReactNode }) {
  const handlers = useRef(new Map<string, Handler[]>());
  const [scopeCounts, setScopeCounts] = useState<Partial<Record<KeyScope, number>>>({ global: 1 });
  const [helpOpen, setHelpOpen] = useState(false);
  const [mac] = useState(isMacPlatform);
  // The person's changed keys, installed once, before anything reads the table.
  useState(() => {
    if (typeof localStorage !== "undefined") {
      setCameraStyle(readStyle());
      setKeyOverrides(readOverrides());
    }
    return true;
  });
  // A style picked or a key changed: the sheet and the palette read the table again.
  useSyncExternalStore(subscribeKeymap, keymapVersion);
  const captureRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  const capture = useCallback<KeymapApi["capture"]>((handler) => {
    captureRef.current = handler;
    heldRef.current.clear();
    return () => {
      if (captureRef.current === handler) captureRef.current = null;
    };
  }, []);

  // Reveal is pushed to subscribers rather than held in state: holding ⌥ would
  // otherwise re-render the whole app through the context value.
  const revealRef = useRef(false);
  const revealListeners = useRef(new Set<(revealed: boolean) => void>());
  const setRevealed = useCallback((next: boolean) => {
    if (revealRef.current === next) return;
    revealRef.current = next;
    for (const listener of [...revealListeners.current]) listener(next);
  }, []);

  // A key forwarded from a dialog may bubble on to the window too: each is handled once.
  const seen = useMemo(() => new WeakSet<KeyboardEvent>(), []);
  const forwardRef = useRef<(e: KeyboardEvent) => void>(() => {});
  const forward = useCallback((e: KeyboardEvent) => forwardRef.current(e), []);

  // The held actions and which of their keys are down; read by a frame loop, not rendered.
  const heldRef = useRef(new Map<string, Set<string>>());

  const scopes = useMemo(
    () => (Object.entries(scopeCounts) as [KeyScope, number][]).filter(([, n]) => n > 0).map(([s]) => s),
    [scopeCounts],
  );
  const scopesRef = useRef(scopes);
  useEffect(() => {
    scopesRef.current = scopes;
  }, [scopes]);

  const register = useCallback<KeymapApi["register"]>((id, handler) => {
    const list = handlers.current.get(id) ?? [];
    list.push(handler);
    handlers.current.set(id, list);
    return () => {
      const current = handlers.current.get(id);
      if (!current) return;
      const i = current.indexOf(handler);
      if (i >= 0) current.splice(i, 1);
      if (current.length === 0) handlers.current.delete(id);
    };
  }, []);

  const pushScope = useCallback<KeymapApi["pushScope"]>((scope) => {
    setScopeCounts((c) => ({ ...c, [scope]: (c[scope] ?? 0) + 1 }));
    return () => setScopeCounts((c) => ({ ...c, [scope]: Math.max(0, (c[scope] ?? 1) - 1) }));
  }, []);

  const dispatch = useCallback((id: string, chord: string): boolean => {
    const list = handlers.current.get(id);
    if (!list || list.length === 0) return false;
    let handled = false;
    for (const handler of [...list]) if (handler(chord) !== false) handled = true;
    return handled;
  }, []);

  const run = useCallback((id: string, chord?: string) => dispatch(id, chord ?? chordFor(id) ?? ""), [dispatch]);

  /** A binding contributes a palette row only where something handles it, which
   *  is what keeps the list honest about the current context. */
  const commands = useCallback((): PaletteCommand[] => {
    const out: PaletteCommand[] = [];
    for (const b of paletteBindings(scopesRef.current)) {
      if (!handlers.current.has(b.id) || b.id === "help.keys") continue;
      out.push({ id: b.id, title: b.label, group: b.group, chord: b.keys[0], run: () => dispatch(b.id, b.keys[0]) });
    }
    out.push({ id: "help.keys", title: "Keyboard shortcuts", group: "Help", chord: "?", run: () => setHelpOpen(true) });
    return out;
  }, [dispatch]);

  /** Whether something here answers an action: the sheet lists only the keys that do something. */
  const answered = useCallback((id: string) => id === "help.keys" || handlers.current.has(id), []);
  const held = useCallback<KeymapApi["held"]>((id) => [...(heldRef.current.get(id) ?? [])], []);
  const openHelp = useCallback(() => setHelpOpen(true), []);
  const subscribeReveal = useCallback<KeymapApi["subscribeReveal"]>((listener) => {
    revealListeners.current.add(listener);
    return () => {
      revealListeners.current.delete(listener);
    };
  }, []);
  const revealed = useCallback(() => revealRef.current, []);

  useEffect(() => {
    const release = (id: string, key: string) => {
      const keys = heldRef.current.get(id);
      if (!keys) return;
      keys.delete(key);
      if (keys.size === 0) heldRef.current.delete(id);
    };
    const releaseAll = () => heldRef.current.clear();
    /** A held key: "Shift" for Shift, else the physical key ("w" wherever W is). */
    const heldKey = (e: KeyboardEvent) => (e.key === "Shift" ? "Shift" : physicalKey(e.code, e.key.toLowerCase()));

    const onKeyDown = (e: KeyboardEvent) => {
      if (seen.has(e)) return;
      seen.add(e);
      if (captureRef.current) {
        captureRef.current(e);
        return;
      }
      if (e.defaultPrevented || e.isComposing || modalIsOpen()) return;
      const target = document.activeElement;
      const typing = isEditable(target);

      // A held key: down until it comes up. Not while typing, and not with ⌘/Ctrl/⌥ (their chords are the browser's);
      // and Space and Enter on a focused button press the button (Gaming's Space is up).
      const pressing = (e.key === " " || e.key === "Enter") && isControl(target);
      if (!typing && !pressing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const key = heldKey(e);
        const hold = heldBinding(key, scopesRef.current);
        if (hold && handlers.current.has(hold.id)) {
          if (!heldRef.current.has(hold.id)) heldRef.current.set(hold.id, new Set());
          heldRef.current.get(hold.id)!.add(key);
          if (key !== "Shift") e.preventDefault();
          if (!e.repeat) dispatch(hold.id, key);
          return;
        }
      }

      // Holding the reveal modifier draws every navigation key on the thing it selects.
      if (e.key === REVEAL_MODIFIER_KEY) {
        if (!typing) setRevealed(true);
        return;
      }
      if (isModifierKey(e.key)) return;

      const chord = eventToChord(e, mac);
      if (typing) {
        if (chord === "Escape") {
          (target as HTMLElement).blur();
          return;
        }
        // Typing is typing, but a ⌘/Ctrl chord isn't a character: the palette stays reachable from a field.
        if (!isCommandChord(chord)) return;
      }
      if ((chord === "Enter" || chord === "Space") && isControl(target)) return;

      const binding = matchBinding(chord, scopesRef.current);
      if (!binding) return;
      const surface = binding.id === "help.keys" ? () => setHelpOpen(true) : undefined;
      if (!surface && !handlers.current.has(binding.id)) return;
      setRevealed(false);
      if (surface) surface();
      else if (!dispatch(binding.id, chord)) return;
      e.preventDefault();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (seen.has(e)) return;
      seen.add(e);
      if (e.key === REVEAL_MODIFIER_KEY) setRevealed(false);
      const key = heldKey(e);
      for (const id of [...heldRef.current.keys()]) release(id, key);
      // Letting go of the letter with Shift down reports the shifted key; the code still says which.
      if (e.key !== "Shift" && /^Key[A-Z]$/.test(e.code)) for (const id of [...heldRef.current.keys()]) release(id, e.code.slice(3).toLowerCase());
    };
    // Tabbing away mid-hold never delivers the keyup, so the badges, and the camera, would stick.
    const onBlur = () => {
      setRevealed(false);
      releaseAll();
    };
    // Starting to type lets go of the camera too.
    const onFocusIn = (e: FocusEvent) => {
      if (isEditable(e.target as Element)) releaseAll();
    };

    forwardRef.current = (e) => (e.type === "keyup" ? onKeyUp(e) : onKeyDown(e));
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focusin", onFocusIn);
    };
  }, [setRevealed, dispatch, mac, seen]);

  const api = useMemo<KeymapApi>(
    () => ({ register, pushScope, commands, held, openHelp, subscribeReveal, revealed, forward, run, capture }),
    [register, pushScope, commands, held, openHelp, subscribeReveal, revealed, forward, run, capture],
  );

  return (
    <KeymapContext.Provider value={api}>
      {children}
      <KeymapCheatsheet open={helpOpen} onClose={() => setHelpOpen(false)} scopes={scopes} mac={mac} answered={answered} />
    </KeymapContext.Provider>
  );
}

/** Run `handler` when the keymap fires `id`. Latest render's closure wins, so
 *  the handler can close over state without re-registering. `enabled: false`
 *  unregisters it, and an unclaimed binding leaves the key alone. */
export function useKeyAction(id: string, handler: Handler, { enabled = true } = {}): void {
  const api = useKeymap("useKeyAction");
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => (enabled ? api.register(id, (chord) => latest.current(chord)) : undefined), [api, id, enabled]);
}

/** Runs an action as its key does, for a button that stands for a key: `run("camera.view", "2")`. False if nothing
 *  here handles it. Safe outside a provider: it just never runs. */
export function useRunAction(): (id: string, chord?: string) => boolean {
  return useContext(KeymapContext)?.run ?? noRun;
}
const noRun = () => false;

/** Declare a scope live for as long as the component is mounted. */
export function useKeyScope(scope: KeyScope, enabled = true): void {
  const api = useKeymap("useKeyScope");
  useEffect(() => (enabled ? api.pushScope(scope) : undefined), [api, scope, enabled]);
}

/** Props for a dialog the keys serve (with `data-key-scope`): base-ui's dialog keeps its keys from the window, so it passes them on. */
export function useKeyForwarding(): { onKeyDown: (e: ReactKeyboardEvent) => void; onKeyUp: (e: ReactKeyboardEvent) => void } {
  const api = useContext(KeymapContext);
  return useMemo(() => ({
    onKeyDown: (e: ReactKeyboardEvent) => api?.forward(e.nativeEvent),
    onKeyUp: (e: ReactKeyboardEvent) => api?.forward(e.nativeEvent),
  }), [api]);
}

/** Which keys of the held actions are down, read when asked (by a frame loop). Safe outside a provider. */
export function useHeldKeys(): (id: string) => readonly string[] {
  const api = useContext(KeymapContext);
  return api?.held ?? noneHeld;
}
const noneHeld = () => [] as const;

/** The keymap's actions live here, for the palette. Undefined outside a provider. */
export function useKeymapCommands(): (() => PaletteCommand[]) | undefined {
  return useContext(KeymapContext)?.commands;
}

/** True while the reveal modifier is held: the cue for a target to draw its own
 *  key. Safe outside a provider — it just never reveals. */
export function useKeyReveal(): boolean {
  const api = useContext(KeymapContext);
  const subscribe = useCallback((listener: () => void) => api?.subscribeReveal(listener) ?? (() => {}), [api]);
  const getSnapshot = useCallback(() => api?.revealed() ?? false, [api]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** The status bar's way to the `?` cheatsheet, for someone who doesn't know the key. */
export function KeymapHelpButton() {
  const api = useContext(KeymapContext);
  if (!api) return null;
  return (
    <Tooltip content="Keyboard shortcuts (?)" side="top">
      <button type="button" onClick={api.openHelp} aria-label="Keyboard shortcuts"
        className="flex flex-shrink-0 items-center gap-1 rounded px-1 text-micro text-muted-foreground transition-colors hover:text-text">
        <Keyboard className="size-3.5" />
        <span className="hidden xl:inline">keys</span>
      </button>
    </Tooltip>
  );
}

/** Take every key press while recording a new key; call what it returns to stop. */
export function useKeyCapture(): KeymapApi["capture"] {
  return useKeymap("useKeyCapture").capture;
}

/** The table's version: a component that draws keys re-renders when a style is picked or a key changed. */
export function useKeymapVersion(): number {
  return useSyncExternalStore(subscribeKeymap, keymapVersion);
}

/** The camera style, and a way to pick another (kept in this browser). */
export function useCameraStyle(): [CameraStyle, (next: CameraStyle) => void] {
  useKeymapVersion();
  const set = useCallback((next: CameraStyle) => {
    try {
      localStorage.setItem(CAMERA_STYLE_KEY, next);
    } catch {
      // private mode: it lasts until the page closes
    }
    setCameraStyle(next);
  }, []);
  return [cameraStyle(), set];
}

/** The person's changed keys, and a way to save new ones (kept in this browser). */
export function useKeyOverrides(): [Record<string, string[]>, (next: Record<string, string[]>) => void] {
  useKeymapVersion();
  const set = useCallback((next: Record<string, string[]>) => {
    try {
      if (Object.keys(next).length) localStorage.setItem(OVERRIDES_KEY, JSON.stringify(next));
      else localStorage.removeItem(OVERRIDES_KEY);
    } catch {
      // private mode: it lasts until the page closes
    }
    setKeyOverrides(next);
  }, []);
  return [currentOverrides(), set];
}

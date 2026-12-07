// What the palette offers from anywhere: the pages, every asset, each project's scenes, every clip and tag, and the
// preferences. A pasted geumul: token jumps to the asset, at its version.
// The viewer adds the open asset's own commands (viewer-page.tsx).

import { editedAt } from "@/lib/scene-edited";
import { useCallback, useMemo } from "react";
import { useNavigate } from "react-router";
import { studioPath } from "@/lib/paths";
import { useTheme } from "@/components/theme-provider";
import { useAssets, type Asset } from "@/lib/asset-model";
import type { PaletteCommand } from "@/lib/commands";
import { findToken, usePaletteCommands, usePaletteJump } from "@/lib/palette";
import { useProjects } from "@/lib/projects";
import { SYSTEM, THEMES } from "@/lib/themes";

const withParam = (to: string, k: string, v: string) => `${to}${to.includes("?") ? "&" : "?"}${k}=${encodeURIComponent(v)}`;

/** The asset a token names: geumul:<body> is a_<body>. */
export function assetForToken(assets: Asset[], body: string): Asset | undefined {
  return assets.find((a) => a.id === `a_${body}`);
}

export function PaletteSources() {
  const navigate = useNavigate();
  const { projects } = useProjects();
  const { assets } = useAssets();
  const { setTheme } = useTheme();

  const pages = useMemo<PaletteCommand[]>(
    () => [
      { id: "go:home", title: "Home", group: "Go to", keywords: ["start", "recent"], run: () => navigate("/") },
      { id: "go:library", title: "Library", group: "Go to", keywords: ["assets", "models", "browse"], run: () => navigate("/library") },
      { id: "go:activity", title: "Activity", group: "Go to", keywords: ["history", "log", "changes", "feed"], run: () => navigate("/activity") },
    ],
    [navigate],
  );

  // newest edit first, across projects: at rest the palette shows the scene just worked on
  const scenes = useMemo<PaletteCommand[]>(
    () =>
      (projects ?? [])
        .filter((p) => !p.missing)
        .flatMap((p) => p.scenes.map((s) => ({ p, s, at: editedAt(p, s) })))
        .sort((a, b) => b.at - a.at)
        .map(({ p, s }) => ({
          // the file too, so two scenes with one name are told apart (#163)
          id: `scene:${p.slug}/${s}`, title: s, hint: [`scene · ${p.name}`, p.sceneFiles?.[s]].filter(Boolean).join(" · "), group: "Scenes",
          keywords: [p.name, "scene", "studio", ...(p.sceneFiles?.[s] ? [p.sceneFiles[s]] : [])],
          run: () => navigate(studioPath(p.slug, s)),
        })),
    [projects, navigate],
  );

  // newest first, as useAssets gives them: at rest the palette shows the head
  const assetCommands = useMemo<PaletteCommand[]>(
    () =>
      assets.map((a) => ({
        id: `asset:${a.slug}/${a.id}`, title: a.name, group: "Assets",
        hint: `${a.project} · ${a.path} · v${a.head.v}`,
        keywords: [a.path, a.project, a.format, ...a.tags.map((t) => `#${t}`), ...(a.clips?.map((c) => c.name) ?? [])],
        run: () => navigate(a.to),
      })),
    [assets, navigate],
  );

  const clips = useMemo<PaletteCommand[]>(
    () =>
      assets.flatMap((a) =>
        (a.clips ?? []).map((c) => ({
          id: `clip:${a.slug}/${a.id}/${c.name}`, title: c.name, group: "Clips",
          hint: `clip · ${a.name} · ${c.duration.toFixed(1)} s`, keywords: [a.name, a.path, "clip", "animation"],
          run: () => navigate(withParam(a.to, "clip", c.name)),
        })),
      ),
    [assets, navigate],
  );

  const tags = useMemo<PaletteCommand[]>(() => {
    const n = new Map<string, number>();
    for (const a of assets) for (const t of a.tags) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n]
      .sort((x, y) => y[1] - x[1])
      .map(([t, count]) => ({
        id: `tag:${t}`, title: `#${t}`, group: "Tags", hint: `${count} asset${count === 1 ? "" : "s"}`, keywords: [t, "tag"],
        run: () => navigate(`/library?tag=${encodeURIComponent(t)}`),
      }));
  }, [assets, navigate]);

  const prefs = useMemo<PaletteCommand[]>(
    () => [
      ...[{ id: SYSTEM, label: "System" }, ...THEMES].map((t) => ({
        id: `theme:${t.id}`, title: `Theme: ${t.label}`, group: "Preferences", keywords: ["appearance", "colour", "color", "dark", "light"],
        run: () => setTheme(t.id),
      })),
    ],
    [setTheme],
  );

  const all = useMemo(() => [...pages, ...assetCommands, ...scenes, ...clips, ...tags, ...prefs], [pages, assetCommands, scenes, clips, tags, prefs]);
  usePaletteCommands(all);

  const jump = useCallback(
    (query: string): PaletteCommand | null => {
      const token = findToken(query);
      if (!token) return null;
      const a = assetForToken(assets, token.body);
      const label = `geumul:${token.body}${token.sha ? `@${token.sha}` : token.v ? `@v${token.v}` : ""}`;
      if (!a) return { id: `jump:${label}`, title: `Nothing here is ${label}`, hint: "not in these projects", group: "Jump", run: () => {} };
      // a version by its hash: the /a/ page finds which one it is
      if (token.sha)
        return {
          id: `jump:${label}`, title: a.name, group: "Jump", hint: `${label} · ${a.project} · ${a.path}`,
          run: () => navigate(`/a/${encodeURIComponent(`${a.slug}/${token.body}@${token.sha}`)}`),
        };
      const v = token.v && token.v <= a.count ? token.v : undefined;
      return {
        id: `jump:${label}`, title: `${a.name}${v ? ` at v${v}` : ""}`, group: "Jump",
        hint: `${label} · ${a.project} · ${a.path}${token.v && !v ? ` · No v${token.v}. Opens v${a.head.v}.` : ""}`,
        run: () => navigate(v ? withParam(a.to, "v", String(v)) : a.to),
      };
    },
    [assets, navigate],
  );
  usePaletteJump(jump);
  return null;
}

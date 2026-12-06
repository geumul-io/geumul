// `geumul studio`, `inbox` and `feedback`: how an agent asks Julia and hears
// back, without pasting a URL into chat.
//
//   geumul studio logo --mode pick --ask "4 angles: pick one"   puts the ask in her inbox
//   geumul feedback logo --wait                                 returns once she answers
//   geumul inbox                                                what's still waiting
//
// `feedback` exits 0 with her answer, and 1 while there is none yet (or when
// --wait runs out of time), so a script can loop on it.

import { parseArgs, parsePort } from "./args.ts";
import { EXIT, timing, UsageError, warn, type ExitCode, type Io } from "./output.ts";
import { projectFor } from "./scene-commands.ts";
import { allItems, answerText, ask, InboxError, latestFor, stamp, withdraw, type InboxItem } from "../inbox.ts";
import { registerProject } from "../registry.ts";
import { loadScene, resolveScene, SCENE_SUFFIX, type SceneRef } from "../scene/files.ts";
import { DEFAULT_PORT, findRunningServer, HOST } from "../server/app-server.ts";

function portFrom(flags: Map<string, string | true>): number {
  if (flags.has("port")) return parsePort(flags.get("port") as string);
  return process.env.GEUMUL_PORT ? parsePort(process.env.GEUMUL_PORT) : DEFAULT_PORT;
}

function sceneArg(root: string, name: string | undefined, cwd: string, command: string): SceneRef {
  if (!name) throw new UsageError(`${command} needs a scene: its name, or a path to its ${SCENE_SUFFIX} file`);
  const ref = resolveScene(root, name, cwd);
  if (!ref) throw new UsageError(`no scene "${name}" in ${root}`);
  return ref;
}

/** Who is asking: --as, GEUMUL_AGENT, or "agent". */
function asker(flags: Map<string, string | true>): string {
  const given = typeof flags.get("as") === "string" ? (flags.get("as") as string) : process.env.GEUMUL_AGENT;
  return given?.trim().slice(0, 40) || "agent";
}

export function studioUrl(port: number, slug: string, scene: string, mode: "edit" | "pick"): string {
  return `http://${HOST}:${port}/studio/${encodeURIComponent(slug)}/${encodeURIComponent(scene)}${mode === "pick" ? "/pick" : ""}`;
}

export async function studio(argv: string[], io: Io, cwd: string, now = new Date()): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["mode", "ask", "as", "port", "project"], bare: ["json"] });
  const [name, extra] = args;
  if (extra) throw new UsageError(`studio takes one scene, got "${extra}" as well`);
  const port = portFrom(flags);
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const project = registerProject(root);
  if (!project) throw new UsageError(`${root} isn't in a project (no git repository above it)`);
  const running = findRunningServer(port);

  if (!name) {
    if (flags.has("mode") || flags.has("ask")) throw new UsageError("--mode and --ask need a scene");
    io.out(`http://${HOST}:${port}/`);
    timing(io, "studio", performance.now() - t0, "Home");
    if (!(await running)) warn(io, `no geumul server on port ${port}; \`geumul app\` starts one`);
    return EXIT.ok;
  }

  const ref = sceneArg(root, name, cwd, "studio");
  const loaded = loadScene(root, ref);
  const variants = Object.keys(loaded.scene?.variants ?? (loaded.raw as { variants?: object })?.variants ?? {});
  const given = flags.get("mode");
  if (given !== undefined && given !== "edit" && given !== "pick" && given !== "review") {
    throw new UsageError(`--mode must be edit or pick, not "${given}"`);
  }
  if (given === "review") throw new UsageError("Review mode isn't built yet; use --mode pick or edit");
  const mode = (given as "edit" | "pick" | undefined) ?? (variants.length ? "pick" : "edit");
  if (mode === "edit" && flags.has("ask")) throw new UsageError("--ask goes with --mode pick: Edit mode asks Julia nothing");
  if (mode === "pick" && !variants.length) {
    throw new UsageError(`${ref.rel} declares no variants, so there's nothing to pick; add "variants", or use --mode edit`);
  }

  const url = studioUrl(port, project.slug, ref.name, mode);
  let item: InboxItem | undefined;
  let replaced: InboxItem | undefined;
  if (mode === "pick") ({ item, replaced } = ask(root, ref, { mode, line: flags.get("ask") as string | undefined, who: asker(flags), variants }, now));

  if (flags.has("json")) io.out(JSON.stringify({ url, item: item ?? null, replaced: replaced?.id ?? null }));
  else io.out(url);
  const crumb = `${project.slug} › ${ref.name}`;
  timing(io, "studio", performance.now() - t0, ...(item ? ["inbox: waiting for Julia", crumb, `pick · round ${item.round}`] : [crumb, "edit"]));
  if (replaced) warn(io, `replaced the ask that was waiting (${replaced.id}, ${ago(new Date(replaced.askedAt), now)})`);
  if (loaded.problems.some((p) => p.level === "error")) warn(io, `${ref.rel} doesn't read right now; Julia sees the error in the studio`);
  if (!(await running)) warn(io, `no geumul server on port ${port}, so Julia can't open it yet; \`geumul app\` starts one`);
  return EXIT.ok;
}

export function inbox(argv: string[], io: Io, cwd: string, now = new Date()): ExitCode {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["withdraw", "project"], bare: ["json", "all"] });
  if (args.length) throw new UsageError(`inbox takes no scene, got "${args[0]}"; use --withdraw <id|scene>`);

  if (flags.has("withdraw")) {
    const target = flags.get("withdraw");
    if (typeof target !== "string") throw new UsageError("--withdraw takes an item's id or a scene");
    const waiting = allItems().filter((i) => i.state === "waiting");
    let found = waiting.find((i) => i.id === target);
    if (!found) {
      const root = projectFor(cwd, flags.get("project") as string | undefined);
      const ref = resolveScene(root, target, cwd);
      found = ref ? waiting.find((i) => i.root === root && i.scene === ref.name) : undefined;
    }
    if (!found) throw new UsageError(`nothing waiting for "${target}"; \`geumul inbox\` lists what is`);
    try {
      withdraw(found.root, found.id, now);
    } catch (e) {
      if (e instanceof InboxError) throw new UsageError(e.message);
      throw e;
    }
    if (flags.has("json")) io.out(JSON.stringify({ withdrawn: found.id }));
    else io.out(found.id);
    timing(io, "inbox", performance.now() - t0, "withdrew", `${found.project} › ${found.scene}`);
    return EXIT.ok;
  }

  const items = allItems().filter((i) => flags.has("all") || i.state === "waiting");
  if (flags.has("json")) {
    io.out(JSON.stringify({ items: items.map(({ root: _root, ...i }) => i) }));
  } else {
    for (const i of items) {
      const state = i.state === "waiting" ? "" : `  ${i.state}`;
      io.out(`${i.id}  ${i.project} › ${i.scene}  ${i.mode} · round ${i.round}  ${ago(new Date(i.askedAt), now)}  "${i.ask}"${state}`);
    }
  }
  const waitingCount = items.filter((i) => i.state === "waiting").length;
  timing(io, "inbox", performance.now() - t0, `${waitingCount} waiting`);
  return EXIT.ok;
}

export async function feedback(argv: string[], io: Io, cwd: string): Promise<ExitCode> {
  const t0 = performance.now();
  const { args, flags } = parseArgs(argv, { valued: ["timeout", "project"], bare: ["wait", "json"] });
  const [name, extra] = args;
  if (extra) throw new UsageError(`feedback takes one scene, got "${extra}" as well`);
  let timeoutMs = Infinity;
  if (flags.has("timeout")) {
    if (!flags.has("wait")) throw new UsageError("--timeout goes with --wait");
    const m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(String(flags.get("timeout")));
    if (!m) throw new UsageError(`--timeout takes a time such as 90s, 10m or 1h, not "${flags.get("timeout")}"`);
    timeoutMs = Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5 }[(m[2] ?? "s") as "s" | "m" | "h"];
  }
  const root = projectFor(cwd, flags.get("project") as string | undefined);
  const ref = sceneArg(root, name, cwd, "feedback");

  let item = latestFor(root, ref.name);
  if (!item) throw new UsageError(`nothing has been asked about ${ref.name}; \`geumul studio ${ref.name} --mode pick\` asks Julia`);
  if (flags.has("wait")) {
    const until = Date.now() + timeoutMs;
    // The newest ask for the scene, each time: asking again while waiting moves to the new one.
    while (item!.state === "waiting" && Date.now() < until) {
      await new Promise((r) => setTimeout(r, Math.min(250, Math.max(0, until - Date.now()))));
      item = latestFor(root, ref.name) ?? item;
    }
  }

  const a = item!.answer;
  if (flags.has("json")) {
    io.out(
      JSON.stringify({
        id: item!.id,
        scene: item!.scene,
        round: item!.round,
        state: item!.state,
        verdict: a?.verdict ?? null,
        variant: a?.variant ?? null,
        note: a?.note ?? null,
        notPicked: a && a.verdict !== "rejected" ? item!.variants.filter((v) => v !== a.variant) : null,
        variants: item!.variants,
        at: a?.at ?? null,
      }),
    );
  } else if (a) {
    for (const line of answerText(item!)) io.out(line);
  } else {
    io.out(`${item!.scene} · round ${item!.round} · ${item!.state === "waiting" ? "WAITING" : item!.state.toUpperCase()} · asked ${stamp(new Date(item!.askedAt))} · "${item!.ask}"`);
  }
  const what = a ? `${a.verdict}${a.variant ? ` ${a.variant}` : ""}` : item!.state;
  timing(io, "feedback", performance.now() - t0, what, ref.rel);
  if (!a && flags.has("wait") && item!.state === "waiting") warn(io, `no answer within ${flags.get("timeout")}`);
  return a ? EXIT.ok : EXIT.check;
}

/** "4 min ago", "2 h ago", "3 d ago". */
export function ago(then: Date, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

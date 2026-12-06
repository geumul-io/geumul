// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

// The loading page: what the app is doing until the geumul server is up (the
// window then goes to the studio), and what went wrong when it won't start.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface Snapshot {
  phase: "starting" | "installing" | "ready" | "stopped";
  message: string;
  url: string | null;
  owned: boolean;
  program: string | null;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function show(s: Snapshot) {
  const message = $("message");
  message.textContent = s.message;
  message.dataset.phase = s.phase;
  $("program").textContent = s.program ? `geumul at ${s.program}` : "";
  $("actions").hidden = s.phase !== "stopped";
}

async function main() {
  await listen<Snapshot>("state", (e) => show(e.payload));
  show(await invoke<Snapshot>("get_state"));

  $("retry").addEventListener("click", () => void invoke("retry"));
  $("log").addEventListener("click", () => {
    invoke("open_log").catch((e) => ($("program").textContent = String(e)));
  });
  const autostart = $<HTMLInputElement>("autostart");
  autostart.checked = await invoke<boolean>("get_autostart");
  autostart.addEventListener("change", async () => {
    autostart.checked = await invoke<boolean>("set_autostart", { on: autostart.checked });
  });
}

void main();

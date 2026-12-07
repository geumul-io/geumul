// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/components/settings/settings-screen.tsx. Changed
// for geumul: one page so far, Keys, at /settings/keys; no profile, room, hub
// or desktop-app pages.

import type { ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router";
import { useKeyOverrides } from "@/components/keymap-provider";
import { KeysPage } from "@/settings/keys-page";
import { cn } from "@/lib/utils";

const PAGES = ["keys"] as const;
type Page = (typeof PAGES)[number];

function RailGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-4">
      <div className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wide text-faint">{title}</div>
      <ul className="space-y-0.5">{children}</ul>
    </div>
  );
}

function RailLink({ page, label, active, changed }: { page: Page; label: string; active: boolean; changed?: number }) {
  return (
    <li>
      <Link
        to={`/settings/${page}`}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex items-center gap-2 rounded-md px-2 py-1.5 text-label transition-colors",
          active ? "bg-surface text-text" : "text-muted-foreground hover:bg-hairline hover:text-text",
        )}
      >
        {label}
        {changed ? <span className="ml-auto text-micro text-faint">{changed} changed</span> : null}
      </Link>
    </li>
  );
}

/** Settings, one page at a time, each at its own address (`/settings/<page>`). */
export function SettingsScreen() {
  const { page } = useParams();
  const [overrides] = useKeyOverrides();
  if (!PAGES.includes(page as Page)) return <Navigate to="/settings/keys" replace />;
  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <nav aria-label="Settings" className="flex-shrink-0 overflow-x-auto border-b border-border px-3 py-4 md:w-56 md:overflow-y-auto md:border-b-0 md:border-r">
        <RailGroup title="This browser">
          <RailLink page="keys" label="Keys" active={page === "keys"} changed={Object.keys(overrides).length} />
        </RailGroup>
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">{page === "keys" && <KeysPage />}</div>
    </div>
  );
}

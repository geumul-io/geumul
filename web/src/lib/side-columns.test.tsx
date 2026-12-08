import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Folder, MessageSquare, SlidersHorizontal } from "lucide-react";
import { KeymapProvider } from "@/components/keymap-provider";
import { RailStrip } from "@/components/rail-strip";
import { SideColumnsProvider, useSideColumn, useSideColumns } from "@/lib/side-columns";

function Column({ id, side, label, icon, at = true }: { id: string; side: "left" | "right"; label: string; icon: typeof Folder; at?: boolean }) {
  const [open, setOpen] = useState(at);
  useSideColumn({ id, side, label, icon, open, setOpen, order: id === "threads" ? 100 : 0 });
  return open ? <section aria-label={label} /> : null;
}

/** The shell's right-hand strip, as app-shell.tsx draws it. */
function Right() {
  const columns = useSideColumns("right");
  if (!columns.some((c) => !c.open)) return null;
  return (
    <RailStrip
      side="right"
      label="Side panels"
      items={columns.map((c) => ({ id: c.id, label: c.label, icon: c.icon, open: c.open, onClick: () => c.setOpen(!c.open) }))}
      onShowAll={() => columns.forEach((c) => c.setOpen(true))}
    />
  );
}

function Page({ threads = true }: { threads?: boolean }) {
  return (
    <KeymapProvider>
      <SideColumnsProvider>
        <Column id="folders" side="left" label="Folders" icon={Folder} />
        <Column id="properties" side="right" label="Properties" icon={SlidersHorizontal} />
        <Column id="threads" side="right" label="Threads" icon={MessageSquare} at={threads} />
        <Right />
      </SideColumnsProvider>
    </KeymapProvider>
  );
}

const shown = () => screen.queryAllByRole("region").map((r) => r.getAttribute("aria-label"));

describe("side columns", () => {
  it("\\ hides every open column, and brings back the ones it hid", async () => {
    const user = userEvent.setup();
    render(<Page threads={false} />);
    expect(shown()).toEqual(["Folders", "Properties"]);
    await user.keyboard("\\");
    expect(shown()).toEqual([]);
    await user.keyboard("\\");
    // the threads were hidden before: they stay hidden
    expect(shown()).toEqual(["Folders", "Properties"]);
  });

  it("puts every right column on one strip while one is hidden, the page's first and the threads last", async () => {
    const user = userEvent.setup();
    render(<Page />);
    expect(screen.queryByRole("complementary", { name: "Side panels" })).toBeNull();
    await user.keyboard("\\");
    const strip = screen.getByRole("complementary", { name: "Side panels" });
    const buttons = strip.querySelectorAll("button[aria-pressed]");
    expect([...buttons].map((b) => b.getAttribute("aria-label"))).toEqual(["Properties", "Threads"]);
    await user.click(screen.getByRole("button", { name: "Threads" }));
    expect(shown()).toEqual(["Threads"]);
    expect(screen.getByRole("button", { name: "Threads" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Show side panels" }));
    expect(shown()).toEqual(["Properties", "Threads"]);
    expect(screen.queryByRole("complementary", { name: "Side panels" })).toBeNull();
  });

  it("leaves \\ alone while typing", async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="Name" />
        <Page />
      </>,
    );
    await user.type(screen.getByRole("textbox", { name: "Name" }), "a\\b");
    expect(shown()).toEqual(["Folders", "Properties", "Threads"]);
  });
});

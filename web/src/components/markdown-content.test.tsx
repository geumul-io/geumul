import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router";
import { MarkdownContent } from "@/components/markdown-content";
import { linkIndex, type LinkIndex } from "@/lib/message-links";

afterEach(cleanup);

function draw(text: string, files: LinkIndex | null = null) {
  return render(
    <MemoryRouter>
      <MarkdownContent files={files}>{text}</MarkdownContent>
    </MemoryRouter>,
  ).container;
}

describe("a message's markdown, as Mycelium draws it", () => {
  it("colors every kind of mention, dotted names and digits included, and none in code", () => {
    const body = draw("@julvalen and @3d, @~lead quietly, @!design now, @avery.quinn. Or `@coder`");
    const mention = (name: string) => screen.getByText(name);
    expect(mention("@julvalen")).toHaveClass("text-accent", "font-semibold");
    expect(mention("@3d")).toHaveClass("text-accent");
    expect(mention("@~lead")).toHaveClass("text-muted-foreground");
    expect(mention("@~lead")).toHaveAttribute("aria-description", "Mentioned silently, not notified");
    expect(mention("@!design")).toHaveAttribute("aria-description", "Interrupts the agent if it's working, so it reads this now");
    // the sentence's full stop stays out of the handle
    expect(mention("@avery.quinn")).toBeInTheDocument();
    expect(within(body).getByText("@coder").tagName).toBe("CODE");
  });

  it("draws lists, headings, tables, code blocks and quotes; a single newline breaks the line", () => {
    const body = draw("## Plan\n- one\n- two\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```\nconst x = '@lead';\n```\n\n> said\nfirst\nsecond");
    expect(body.querySelector("h2")).toHaveTextContent("Plan");
    expect([...body.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["one", "two"]);
    expect(body.querySelector("td:last-child")).toHaveStyle({ textAlign: "right" });
    expect(screen.getByRole("button", { name: "Copy table as Markdown" })).toBeInTheDocument();
    // a code block stays as written: no mention, no curly quotes
    expect(body.querySelector("pre")).toHaveTextContent("const x = '@lead';");
    expect(body.querySelector("blockquote")).toHaveTextContent("said");
    expect(body.querySelectorAll("br").length).toBeGreaterThan(0);
  });

  it("opens geumul links here, and the project's files by name, in prose or a code span", () => {
    const files = linkIndex([{ path: "models/desk-lamp.glb", to: "/view/furniture-studio?asset=a_lamp" }], [{ name: "showroom", to: "/studio/furniture-studio/showroom" }]);
    const body = draw("see geumul:furniture-studio/7k2p9qxm@v3, `scenes/showroom.scene.json` and desk-lamp.glb", files);
    const ref = within(body).getByRole("link", { name: "geumul:furniture-studio/7k2p9qxm@v3" });
    expect(ref).toHaveAttribute("href", `/a/${encodeURIComponent("furniture-studio/7k2p9qxm@v3")}`);
    // the @v3 of a link is never a mention
    expect(within(body).queryByText("@v3")).toBeNull();
    const scene = within(body).getByRole("link", { name: "scenes/showroom.scene.json" });
    expect(scene.closest("code")).not.toBeNull();
    expect(within(body).getByRole("link", { name: "desk-lamp.glb" })).toBeInTheDocument();
  });

  it("opens a link out of geumul beside it, and draws an image as a link to it", () => {
    const body = draw("[the docs](https://example.com/docs) ![a render](https://example.com/r.png) \"quoted\"");
    expect(within(body).getByRole("link", { name: "the docs" })).toHaveAttribute("target", "_blank");
    expect(body.querySelector("img")).toBeNull();
    expect(within(body).getByRole("link", { name: "a render" })).toHaveAttribute("href", "https://example.com/r.png");
    expect(body.textContent).toContain("“quoted”");
  });
});

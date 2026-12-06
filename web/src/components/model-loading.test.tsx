import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { LoadingCard } from "./model-loading";

describe("LoadingCard", () => {
  it("names the model and says how far along it is", () => {
    const { rerender } = render(<LoadingCard name="robot-spot.glb" state={{ phase: "fetching", progress: { loaded: 4_200_000, total: 7_900_000 } }} />);
    expect(screen.getByRole("status")).toHaveTextContent("robot-spot.glb4.2 of 7.9 MB");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "53");
    rerender(<LoadingCard name="robot-spot.glb" state={{ phase: "preparing" }} />);
    expect(screen.getByRole("status")).toHaveTextContent("Preparing…");
    rerender(<LoadingCard name="Loading the scene's models" state={{ phase: "counting", done: 12, total: 54 }} />);
    expect(screen.getByRole("status")).toHaveTextContent("12 of 54 loaded");
    rerender(<LoadingCard name="robot-spot.glb" state={{ phase: "ready" }} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says why it failed and offers to try again", async () => {
    const retry = vi.fn();
    render(<LoadingCard name="robot-spot.glb" state={{ phase: "failed", reason: "Couldn't load it: the file isn't there any more." }} onRetry={retry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("the file isn't there any more");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});

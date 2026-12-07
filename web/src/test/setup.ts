import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { resetPending } from "@/lib/pending-messages";
import { resetThreadReads } from "@/lib/threads";
import { resetMyceliumMe } from "@/lib/mycelium";

// jsdom has neither. The panels and the studio measure themselves with
// ResizeObserver; the theme and the layout ask matchMedia.
class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= NoResizeObserver as unknown as typeof ResizeObserver;

window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

// cmdk scrolls the selected row into view; jsdom has no layout to scroll (Mycelium's setup does the same).
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// base-ui waits on a closing popup's animations; jsdom runs none.
if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];

// The library remembers where it was left per history entry, and a test's
// first entry is always "default": each test starts from a fresh tab.
afterEach(() => sessionStorage.clear());

// Messages being sent, and each thread's last read, last as long as the page: each test is a fresh page.
afterEach(() => {
  resetPending();
  resetThreadReads();
  resetMyceliumMe();
});

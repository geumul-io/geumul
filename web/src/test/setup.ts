import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { resetPending } from "@/lib/pending-messages";
import { resetThreadReads } from "@/lib/threads";
import { resetMyceliumMe } from "@/lib/mycelium";

// Each test's clock reads today at midday, and keeps moving. The mock's
// fixtures are minutes before it started, and the feeds group by day: just
// after midnight they'd be yesterday's, and the tests that look for "Today"
// failed for the first minutes of every day. Only Date is faked: timers run.
// It moves a millisecond at a time, as the real one does (by default it'd step
// 20ms at once, and writes close together would share a time far more often).
const MIDDAY = new Date();
MIDDAY.setHours(12, 0, 0, 0);
vi.useFakeTimers({ toFake: ["Date"], now: MIDDAY, shouldAdvanceTime: true, advanceTimeDelta: 1 });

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

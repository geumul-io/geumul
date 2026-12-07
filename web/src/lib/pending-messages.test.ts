// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/pending-messages.test.ts. Changed for geumul:
// an entry holds the post's body and no sender; a read message's text has the
// ↳ line under what was typed; sending and Try again, against a fake post.

import { afterEach, describe, expect, it, vi } from "vitest";
import { matchLanded, pendingNow, resetPending, retryPending, sendPending, type Landed, type PendingMessage } from "@/lib/pending-messages";

const NOW = Date.parse("2026-10-08T12:00:00Z");
const CONTEXT = { token: "geumul:furniture-studio/7k2p9qxm@v3" };

function pending(over: Partial<PendingMessage> = {}): PendingMessage {
  return {
    id: "p1",
    room: "atlas",
    thread: null,
    body: { room: "atlas", text: "ship it", context: CONTEXT },
    at: NOW,
    state: "sending",
    error: null,
    messageId: null,
    ...over,
  };
}

const LINE = "↳ geumul:furniture-studio/7k2p9qxm@v3 · view from 1,1,1 to 0,0,0 at 35°\n(agents: run geumul ref or geumul render on the line above)";

function landed(over: Partial<Landed> = {}): Landed {
  return { id: "m1", kind: "person", text: `ship it\n${LINE}`, at: "2026-10-08T12:00:01Z", ...over };
}

afterEach(() => {
  resetPending();
  vi.unstubAllGlobals();
});

describe("matchLanded", () => {
  it("matches by the id the post returned", () => {
    const sent = pending({ state: "sent", messageId: "m9" });
    expect(matchLanded([sent], [landed({ id: "m9", text: "different text" })])).toEqual(new Set(["p1"]));
  });

  it("matches a person's message by what was typed, above its ↳ line", () => {
    expect(matchLanded([pending()], [landed({ id: "other-id" })])).toEqual(new Set(["p1"]));
    expect(matchLanded([pending()], [landed({ text: "ship it" })])).toEqual(new Set(["p1"]));
    expect(matchLanded([pending()], [landed({ text: `ship it now\n${LINE}` })]).size).toBe(0);
  });

  it("does not take an older message with the same words for the one just sent", () => {
    expect(matchLanded([pending()], [landed({ at: "2026-10-08T11:50:00Z" })]).size).toBe(0);
  });

  it("does not match an agent saying the same thing", () => {
    expect(matchLanded([pending()], [landed({ kind: "agent" })]).size).toBe(0);
  });

  it("lets one read message stand for one pending message", () => {
    const twice = [pending({ id: "p1" }), pending({ id: "p2" })];
    expect(matchLanded(twice, [landed()])).toEqual(new Set(["p1"]));
  });

  it("never matches a failed send, which stays until it is sent again or let go", () => {
    expect(matchLanded([pending({ state: "failed" })], [landed()]).size).toBe(0);
  });
});

describe("sendPending", () => {
  it("draws the message at once; refused, it says why, and Try again sends exactly that once more", async () => {
    const bodies: unknown[] = [];
    let answer = () => new Response("Mycelium isn't running", { status: 502 });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      return answer();
    }));
    const body = { room: "atlas", thread: "t1", text: "ship it", context: CONTEXT, snapshot: "data:image/png;base64,AA" };
    const sent = sendPending(body);
    expect(pendingNow().map((e) => [e.state, e.thread, e.body.text])).toEqual([["sending", "t1", "ship it"]]);
    expect(await sent).toBe(false);
    const [failed] = pendingNow();
    expect([failed.state, failed.error]).toEqual(["failed", "Mycelium isn't running"]);

    answer = () => new Response(JSON.stringify({ room: "atlas", thread: "t1", message_id: "m7", url: "" }));
    expect(await retryPending(failed.id)).toBe("m7");
    expect(bodies).toEqual([body, body]);
    expect(pendingNow().map((e) => [e.id, e.state, e.messageId])).toEqual([[failed.id, "sent", "m7"]]);
  });
});

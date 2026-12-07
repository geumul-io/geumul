// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Mycelium Contributors
//
// From mycelium-frontend/src/lib/mentions.ts. Changed for geumul: the sigils
// and the handle's pattern only, which the message renderer draws mentions by;
// the hub parses mentions, not geumul.

// `@handle` asks a member for something: the hub makes it a recipient, rings its
// doorbell and summons an engine by it. `@~handle` is a silent mention: it names
// the member (drawn as one, found by `mentions:`) and asks nothing of it.
// `@!handle` is a mention that interrupts: it asks, and stops a working agent's
// turn so it reads the message now.

export const MENTION_SIGIL = "@";
export const SILENT_MENTION_SIGIL = "@~";
export const INTERRUPT_MENTION_SIGIL = "@!";

// A handle is word characters, hyphens and dots, never ending on a dot, so
// `@avery.quinn` is one handle and a sentence's full stop stays out. It may end
// in `:name`, a subagent's, spelled the same way.
const PART = String.raw`[A-Za-z0-9](?:[\w.-]*[\w-])?`;
export const HANDLE_PATTERN = `${PART}(?::${PART})?`;

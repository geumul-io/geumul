// Every test gets its own geumul home and no Mycelium theme, so nothing a test
// does touches ~/.geumul or reads ~/.mycelium on the machine running it.
import path from "node:path";
import { afterAll } from "vitest";
import { removeTempDirs, tempDir } from "./temp.ts";

process.env.GEUMUL_HOME = tempDir("geumul-home-");
process.env.GEUMUL_MYCELIUM_THEME = path.join(process.env.GEUMUL_HOME, "no-theme.json");

// Writes go to the geumul server unless told otherwise; tests that want the
// server start one and clear this, so nothing here starts a background server.
process.env.GEUMUL_WRITER = "local";

// Asset writes say who made them; in tests, always the same agent.
delete process.env.MYCELIUM_AGENT_HANDLE;
process.env.GEUMUL_AGENT = "tester";

// Every temp folder a test file made goes when the file is done.
afterAll(removeTempDirs);

// Every test gets its own geumul home and no Mycelium theme, so nothing a test
// does touches ~/.geumul or reads ~/.mycelium on the machine running it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.GEUMUL_HOME = mkdtempSync(path.join(tmpdir(), "geumul-home-"));
process.env.GEUMUL_MYCELIUM_THEME = path.join(process.env.GEUMUL_HOME, "no-theme.json");

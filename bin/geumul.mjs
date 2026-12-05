#!/usr/bin/env node
// geumul's command line. The commands are TypeScript, run by Node as they are.
import { main } from "../src/cli/main.ts";

process.exitCode = await main(process.argv.slice(2));

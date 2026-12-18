#!/usr/bin/env -S node --no-warnings=ExperimentalWarning
import { runCli } from "../dist/cli/index.js";

const code = await runCli(process.argv.slice(2));
process.exit(code);

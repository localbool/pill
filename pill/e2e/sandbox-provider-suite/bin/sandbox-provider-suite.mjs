#!/usr/bin/env node
// The isolated, 8-category live E2E suite for a Pill sandbox provider plugin
// (Wave SP-0c). `--help` for the options; pill/scripts/test-sandbox-plugin-live.sh
// is the entry point most callers use.
import { main } from "../lib/runner.mjs";

const code = await main(process.argv.slice(2));
process.exit(code);

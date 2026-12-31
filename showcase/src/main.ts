#!/usr/bin/env node
import process from "node:process";
import { parseArguments } from "./arguments.ts";

// React picks its development or production build as it loads, so the app is imported after this.
process.env.NODE_ENV ??= "production";
const { ENTRIES, runShowcase } = await import("./index.tsx");

const request = parseArguments(
  process.argv.slice(2),
  ENTRIES.map((entry) => entry.slug),
);
if ("help" in request) {
  process.stdout.write(`${request.help}\n`);
} else if ("error" in request) {
  process.stderr.write(`${request.error}\n`);
  process.exitCode = 2;
} else {
  await runShowcase(request);
}

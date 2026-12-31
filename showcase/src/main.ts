#!/usr/bin/env node
import { readFileSync } from "node:fs";
import process from "node:process";
import { supportsNode } from "./node-range.ts";

// Asked before anything else loads: an old Node fails inside the library, without saying why.
const { engines } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { engines: { node: string } };
if (process.versions.bun === undefined && !supportsNode(process.versions.node, engines.node)) {
  process.stderr.write(
    `sytui-showcase needs Node.js ${engines.node}; this is ${process.versions.node}.\n`,
  );
  process.exit(1);
}

// React picks its development or production build as it loads, so the app is imported after this.
process.env.NODE_ENV ??= "production";
const { parseArguments } = await import("./arguments.ts");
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

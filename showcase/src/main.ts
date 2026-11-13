import process from "node:process";
import { parseArguments } from "./arguments.ts";
import { ENTRIES, runShowcase } from "./index.tsx";

const request = parseArguments(
  process.argv.slice(2),
  ENTRIES.map((entry) => entry.slug),
);
if ("error" in request) {
  process.stderr.write(`${request.error}\n`);
  process.exitCode = 2;
} else {
  await runShowcase(request);
}

#!/usr/bin/env node

// Runs package scripts one after the other. A failed one does not stop the rest; the names of the
// failed ones are the last lines, and the exit code is 1.
//
//   node scripts/check/run-each-script.mjs [<directory>#]<script>...
//
// A script that is itself a run of this file stands for the scripts it names.
// `pnpm run --no-bail "/<pattern>/"` over several packages names only the last failure of each.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const EACH_SCRIPT = /^node (?:\.\.\/)*scripts\/check\/run-each-script\.mjs (\S.*)$/u;

/** The scripts a command runs through this file, or undefined for any other command. */
export function eachScriptNames(command) {
  return EACH_SCRIPT.exec(command)?.[1].split(/\s+/u);
}

function steps(names, from) {
  return names.flatMap((name) => {
    const [script, directory = "."] = name.split("#").toReversed();
    const cwd = resolve(from, directory);
    const { scripts } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    const command = scripts?.[script];
    if (typeof command !== "string") throw new Error(`${cwd} has no script ${script}`);
    const nested = eachScriptNames(command);
    return nested === undefined ? [{ cwd, script }] : steps(nested, cwd);
  });
}

function main(names) {
  if (names.length === 0) throw new Error("name at least one script");
  const windows = process.platform === "win32";
  const failed = steps(names, process.cwd()).filter(({ cwd, script }) => {
    const result = spawnSync(windows ? "pnpm.cmd" : "pnpm", ["run", script], {
      cwd,
      shell: windows,
      stdio: "inherit",
    });
    if (result.error !== undefined) throw result.error;
    return result.status !== 0;
  });
  if (failed.length === 0) return;
  const lines = failed.map(({ cwd, script }) => {
    const directory = relative(process.cwd(), cwd);
    return `  ${directory === "" ? "" : `${directory}: `}${script}\n`;
  });
  process.stderr.write(`\nFailed scripts:\n${lines.join("")}`);
  process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

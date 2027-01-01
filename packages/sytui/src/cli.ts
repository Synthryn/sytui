#!/usr/bin/env node

import { fireAndReport } from "./runtime/promise-observation.ts";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDevArguments, runDev, SytuiDevError } from "./dev.ts";
import { parseTestArguments, runTests } from "./test-command.ts";
import {
  generateSytuiStarter,
  parseStarterTemplate,
  SytuiStarterError,
  type SytuiStarterOptions,
} from "./starter.ts";
import { VERSION } from "./runtime/version.ts";

const USAGE =
  "usage: sytui starter <directory> [--name <package-name>] [--template chat|logs|settings]\n" +
  "       sytui dev <entry> [--watch <path>]... [--inspect[=<port>]] [--no-console] [-- <app arguments>]\n" +
  "       sytui test [<file>...] [-- <node --test options>]\n" +
  "       sytui editor-css [--theme <file.css>]\n" +
  "       sytui apps|console|inspect|screen|frames [--help]   read a running app\n" +
  "       sytui --help\n" +
  "       sytui --version";

function parseStarterArguments(arguments_: readonly string[]): SytuiStarterOptions {
  const directory = arguments_[0];
  if (directory === undefined || directory.startsWith("--")) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      USAGE,
      "pass an empty destination directory to generate a starter",
    );
  }
  const values = new Map<string, string>();
  for (let index = 1; index < arguments_.length; index += 2) {
    const flag = arguments_[index] ?? "";
    if (flag !== "--name" && flag !== "--template") {
      throw new SytuiStarterError("starter-invalid-name", `unknown starter option: ${flag}`, USAGE);
    }
    const value = arguments_[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new SytuiStarterError("starter-invalid-name", `${flag} requires a value`, USAGE);
    }
    if (values.has(flag)) {
      throw new SytuiStarterError(
        "starter-invalid-name",
        `${flag} may only be supplied once`,
        USAGE,
      );
    }
    values.set(flag, value);
  }
  const name = values.get("--name");
  const template = values.get("--template");
  return {
    directory,
    ...(name === undefined ? {} : { name }),
    ...(template === undefined ? {} : { template: parseStarterTemplate(template) }),
  };
}

function reportTestFailure(cause: unknown): void {
  process.stderr.write(`sytui test: ${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exitCode = 1;
}

async function printEditorCss(arguments_: readonly string[]): Promise<void> {
  const [flag, file, ...more] = arguments_;
  if (flag !== undefined && (flag !== "--theme" || file === undefined || more.length > 0)) {
    throw new Error(`unknown editor-css arguments: ${arguments_.join(" ")}\n${USAGE}`);
  }
  // Loaded here: it brings the class compiler and the native addon.
  const { editorCss } = await import("./editor-css.ts");
  process.stdout.write(
    await editorCss(file === undefined ? {} : { theme: readFileSync(file, "utf8") }),
  );
}

const CONSOLE_COMMANDS = ["apps", "console", "inspect", "screen", "frames"] as const;

async function readRunningApp(
  command: (typeof CONSOLE_COMMANDS)[number],
  arguments_: readonly string[],
): Promise<void> {
  // Loaded here, so that the other commands start without it.
  const { runCommand } = await import("./console/commands.ts");
  const code = await runCommand(command, arguments_);
  for (const stream of [process.stdout, process.stderr]) {
    await new Promise<void>((resolve) => void stream.write("", () => resolve()));
  }
  // On Windows a connection to a busy pipe that was given up would keep the process for a while.
  process.exit(code);
}

/** `path` as one shell argument. */
function shellWord(path: string): string {
  return /^[\w./:\\-]+$/u.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

function run(arguments_: readonly string[]): void {
  const [command, ...rest] = arguments_;
  if (command === "--help" || command === "-h") {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (command === "--version" || command === "-v") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  // `sytui dev --help` and `sytui starter --help`; arguments after `--` belong to the app.
  const own = rest.includes("--") ? rest.slice(0, rest.indexOf("--")) : rest;
  if (
    ["dev", "starter", "test", "editor-css"].includes(command ?? "") &&
    own.some((a) => a === "--help" || a === "-h")
  ) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (command === "dev") {
    try {
      const session = runDev(parseDevArguments(rest));
      fireAndReport(
        session.done.then((code) => {
          process.exitCode = code;
          return code;
        }),
        (cause) => {
          process.stderr.write(`sytui dev: ${String(cause)}\n`);
          process.exitCode = 1;
        },
      );
    } catch (cause: unknown) {
      process.stderr.write(
        `sytui dev: ${cause instanceof SytuiDevError ? cause.message : String(cause)}\n`,
      );
      process.exitCode = 1;
    }
    return;
  }
  if (command === "test") {
    try {
      fireAndReport(
        runTests(parseTestArguments(rest)).then((code) => {
          process.exitCode = code;
          return code;
        }),
        reportTestFailure,
      );
    } catch (cause: unknown) {
      reportTestFailure(cause);
    }
    return;
  }
  if (command === "editor-css") {
    fireAndReport(printEditorCss(rest), (cause) => {
      process.stderr.write(
        `sytui editor-css: ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
      process.exitCode = 1;
    });
    return;
  }
  const reading = CONSOLE_COMMANDS.find((one) => one === command);
  if (reading !== undefined) {
    fireAndReport(readRunningApp(reading, rest), (cause) => {
      process.stderr.write(
        `sytui ${reading}: ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
      process.exitCode = 1;
    });
    return;
  }
  if (command !== "starter") {
    const unknown = command === undefined ? "" : `sytui: unknown command: ${command}\n`;
    process.stderr.write(`${unknown}${USAGE}\n`);
    process.exitCode = 1;
    return;
  }
  try {
    const result = generateSytuiStarter(parseStarterArguments(rest));
    process.stdout.write(
      `sytui starter: created ${result.packageName} in ${result.directory}\n` +
        `sytui starter: ${String(result.files.length)} files written\n` +
        `\nNext:\n  cd ${shellWord(result.directory)}\n  npm install\n  npm run dev\n`,
    );
  } catch (cause: unknown) {
    const message = cause instanceof SytuiStarterError ? cause.message : String(cause);
    const remedy = cause instanceof SytuiStarterError ? ` — ${cause.remedy}` : "";
    process.stderr.write(`sytui starter: ${message}${remedy}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1];
// Package managers install the bin as a symlink, which argv keeps and import.meta.url resolves.
if (
  invokedPath !== undefined &&
  realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url))
) {
  run(process.argv.slice(2));
}

import * as fs from "node:fs";
import {
  starterAppSource,
  starterBunSmokeSource,
  starterConfigSource,
  starterMainSource,
  starterTestSource,
} from "./starter-sources.ts";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { VERSION } from "./runtime/version.ts";

export type SytuiStarterErrorCode =
  | "starter-invalid-directory"
  | "starter-invalid-name"
  | "starter-path-traversal"
  | "starter-directory-not-empty"
  | "starter-write-failed";

/** A deterministic, actionable failure from the starter generator. */
export class SytuiStarterError extends Error {
  readonly code: SytuiStarterErrorCode;
  readonly remedy: string;

  constructor(code: SytuiStarterErrorCode, message: string, remedy: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "SytuiStarterError";
    this.code = code;
    this.remedy = remedy;
  }
}

export interface SytuiStarterOptions {
  /** Empty or not-yet-created destination directory for the generated app. */
  readonly directory: string;
  /** Lowercase package name; defaults to the destination basename. */
  readonly name?: string;
}

export interface SytuiStarterResult {
  readonly directory: string;
  readonly packageName: string;
  readonly files: readonly string[];
}

interface StarterFile {
  readonly path: string;
  readonly contents: string;
}

const PROJECT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,62}$/u;

/** Generate a fresh TSX application without downloading packages or touching a non-empty directory. */
export function generateSytuiStarter(options: SytuiStarterOptions): SytuiStarterResult {
  const directory = validateDirectory(options.directory);
  const packageName = validateProjectName(options.name ?? nameFromDirectory(basename(directory)));
  const occupant = ensureEmptyDirectory(directory);
  const files = starterFiles(packageName);
  const result: SytuiStarterResult = Object.freeze({
    directory,
    packageName,
    files: Object.freeze(files.map((file) => file.path)),
  });
  // A repository cannot be swapped out from under the files, so they are written into it.
  if (occupant === "repository") {
    try {
      for (const file of files) writeStarterFile(directory, file);
    } catch (cause: unknown) {
      if (cause instanceof SytuiStarterError) throw cause;
      throw writeFailure(`could not write the starter in ${directory}`, cause);
    }
    return result;
  }
  let stagingDirectory: string;
  try {
    stagingDirectory = createStagingDirectory(directory);
  } catch (cause: unknown) {
    throw writeFailure(`could not prepare the starter in ${directory}`, cause);
  }

  try {
    for (const file of files) writeStarterFile(stagingDirectory, file);
    commitStagedFiles(directory, stagingDirectory);
  } catch (cause: unknown) {
    cleanupStagingDirectory(stagingDirectory);
    if (cause instanceof SytuiStarterError) throw cause;
    throw writeFailure(`could not write the starter in ${directory}`, cause);
  }

  return result;
}

function writeFailure(message: string, cause: unknown): SytuiStarterError {
  return new SytuiStarterError(
    "starter-write-failed",
    message,
    "choose an empty writable directory and run the starter again",
    cause,
  );
}

/** A directory name as a package name: `My_App` is `my-app`. */
function nameFromDirectory(directory: string): string {
  const slug = directory
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^[^a-z]+/u, "")
    .slice(0, 63)
    .replace(/-$/u, "");
  return slug === "" ? directory : slug;
}

/** Familiar short alias for callers embedding the starter generator. */
export const createSytuiStarter = generateSytuiStarter;

function validateDirectory(value: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.includes("\0")) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      "starter directory must be a non-empty path",
      "pass one empty directory path to `sytui starter`",
    );
  }
  const directory = resolve(value);
  if (dirname(directory) === directory) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      "starter refuses to generate directly in a filesystem root",
      "choose a new child directory for the application",
    );
  }
  return directory;
}

function validateProjectName(value: string): string {
  if (typeof value !== "string" || !PROJECT_NAME_PATTERN.test(value)) {
    const traversal = typeof value === "string" && /\.\.|[/\\]/u.test(value);
    throw new SytuiStarterError(
      traversal ? "starter-path-traversal" : "starter-invalid-name",
      `invalid starter package name: ${value}`,
      "use lowercase letters, numbers, and hyphens, beginning with a letter",
    );
  }
  return value;
}

/** Refuse a destination that holds files; a fresh `git init` is not one. */
function ensureEmptyDirectory(directory: string): "nothing" | "repository" {
  try {
    if (!fs.existsSync(directory)) {
      fs.mkdirSync(dirname(directory), { recursive: true });
      return "nothing";
    }
    if (!fs.statSync(directory).isDirectory()) {
      throw new SytuiStarterError(
        "starter-invalid-directory",
        `starter destination is not a directory: ${directory}`,
        "choose a new directory path",
      );
    }
    const entries = fs.readdirSync(directory);
    if (entries.some((entry) => entry !== ".git")) {
      throw new SytuiStarterError(
        "starter-directory-not-empty",
        `starter destination is not empty: ${directory}`,
        "choose an empty directory; the starter never overwrites existing files",
      );
    }
    return entries.length === 0 ? "nothing" : "repository";
  } catch (cause: unknown) {
    if (cause instanceof SytuiStarterError) throw cause;
    throw new SytuiStarterError(
      "starter-write-failed",
      `could not inspect the starter destination: ${directory}`,
      "choose an empty writable directory and run the starter again",
      cause,
    );
  }
}

function createStagingDirectory(directory: string): string {
  return fs.mkdtempSync(join(dirname(directory), `.${basename(directory)}.sytui-starter-`));
}

function commitStagedFiles(directory: string, stagingDirectory: string): void {
  try {
    // Replacing the empty destination in one operation prevents a writer that
    // races the preflight check from being overwritten by individual renames.
    fs.renameSync(stagingDirectory, directory);
  } catch (cause: unknown) {
    const state = inspectDestination(directory);
    if (state === "non-empty-directory" || state === "non-directory" || state === "unreadable") {
      throw destinationConflictError(directory, state, cause);
    }
    if (!isEmptyDirectoryReplacementFailure(cause) || state === "missing") throw cause;
    removeEmptyDestination(directory);
    try {
      fs.renameSync(stagingDirectory, directory);
    } catch (publishCause: unknown) {
      const publishState = inspectDestination(directory);
      if (publishState !== "missing") {
        throw destinationConflictError(directory, publishState, publishCause);
      }
      const restoreCause = restoreEmptyDestination(directory);
      if (restoreCause !== undefined) {
        throw new Error("starter destination restore failed", {
          cause: publishCause,
        });
      }
      throw publishCause;
    }
  }
}

type DestinationState =
  | "missing"
  | "empty-directory"
  | "non-empty-directory"
  | "non-directory"
  | "unreadable";

function inspectDestination(directory: string): DestinationState {
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(directory);
  } catch (cause: unknown) {
    return nodeErrorCode(cause) === "ENOENT" ? "missing" : "unreadable";
  }
  if (!stats.isDirectory()) return "non-directory";
  try {
    return fs.readdirSync(directory).length === 0 ? "empty-directory" : "non-empty-directory";
  } catch (cause: unknown) {
    return nodeErrorCode(cause) === "ENOENT" ? "missing" : "unreadable";
  }
}

function destinationConflictError(
  directory: string,
  state: Exclude<DestinationState, "missing">,
  cause: unknown,
): SytuiStarterError {
  if (state === "non-directory") {
    return new SytuiStarterError(
      "starter-invalid-directory",
      `starter destination is not a directory: ${directory}`,
      "choose a new directory path",
      cause,
    );
  }
  return new SytuiStarterError(
    "starter-directory-not-empty",
    `starter destination is not an empty directory: ${directory}`,
    "choose an empty directory; the starter never overwrites existing files",
    cause,
  );
}

function isEmptyDirectoryReplacementFailure(cause: unknown): boolean {
  const code = nodeErrorCode(cause);
  return code === "EEXIST" || code === "ENOTEMPTY" || code === "EPERM";
}

function nodeErrorCode(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null || !("code" in cause)) return undefined;
  const code: unknown = cause.code;
  return typeof code === "string" ? code : undefined;
}

function removeEmptyDestination(directory: string): void {
  const state = inspectDestination(directory);
  if (state !== "empty-directory") {
    if (state === "missing") throw new Error("starter destination disappeared before publication");
    throw destinationConflictError(directory, state, new Error(`destination is ${state}`));
  }
  try {
    fs.rmdirSync(directory);
  } catch (removeCause: unknown) {
    const after = inspectDestination(directory);
    if (after !== "missing" && after !== "empty-directory") {
      throw destinationConflictError(directory, after, removeCause);
    }
    throw new Error("starter destination removal failed", {
      cause: removeCause,
    });
  }
}

function restoreEmptyDestination(directory: string): unknown {
  if (inspectDestination(directory) !== "missing") return undefined;
  try {
    fs.mkdirSync(directory);
    return undefined;
  } catch (cause: unknown) {
    return cause;
  }
}

function cleanupStagingDirectory(stagingDirectory: string): void {
  if (!fs.existsSync(stagingDirectory)) return;
  try {
    fs.rmSync(stagingDirectory, { force: true, recursive: true });
  } catch (cleanupCause: unknown) {
    throw new Error("starter staging cleanup failed", {
      cause: cleanupCause,
    });
  }
}

function writeStarterFile(directory: string, file: StarterFile): void {
  const output = resolve(directory, file.path);
  const relativeOutput = relative(directory, output);
  if (
    relativeOutput === "" ||
    relativeOutput.startsWith(`..${sep}`) ||
    isAbsolute(relativeOutput)
  ) {
    throw new SytuiStarterError(
      "starter-path-traversal",
      `starter output escapes its destination: ${file.path}`,
      "use the built-in starter file set without changing output paths",
    );
  }
  fs.mkdirSync(dirname(output), { recursive: true });
  fs.writeFileSync(output, file.contents, { encoding: "utf8", flag: "wx" });
}

const AGENT_NOTES = `# Notes for coding agents

This app is built with SyTUI. Before writing UI code, read
\`node_modules/@synthryn/sytui/skills/sytui/SKILL.md\`. The guides are in
\`node_modules/@synthryn/sytui/docs/\`.
`;

function starterFiles(packageName: string): readonly StarterFile[] {
  return Object.freeze([
    { path: "package.json", contents: packageManifest(packageName) },
    { path: "tsconfig.json", contents: projectTypeScriptConfig() },
    { path: "README.md", contents: projectReadme(packageName) },
    { path: "AGENTS.md", contents: AGENT_NOTES },
    { path: ".gitignore", contents: "dist/\nnode_modules/\n" },
    { path: "sytui.config.ts", contents: starterConfigSource() },
    { path: "src/app.tsx", contents: starterAppSource() },
    { path: "src/main.tsx", contents: starterMainSource() },
    { path: "src/app.test.tsx", contents: starterTestSource() },
    { path: "src/bun-smoke.test.tsx", contents: starterBunSmokeSource() },
  ]);
}

function packageManifest(packageName: string): string {
  return `${JSON.stringify(
    {
      name: packageName,
      version: "0.0.0",
      private: true,
      type: "module",
      description: "SyTUI starter application",
      scripts: {
        build: "tsc -p tsconfig.json",
        dev: "sytui dev src/main.tsx",
        start: "npm run build && node dist/main.js",
        test: "npm run build && node --test dist/app.test.js",
        "start:bun": "npm run build && bun dist/main.js",
        "test:bun": "npm run build && bun test dist/bun-smoke.test.js",
        check: "npm test",
      },
      dependencies: {
        react: "19.3.1",
        "@synthryn/sytui": VERSION,
      },
      devDependencies: {
        "@types/react": "19.3.0",
        "@types/node": "^22.0.0",
        esbuild: "^0.28.0",
        typescript: "^5.9.0",
      },
      engines: { node: ">=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27", bun: ">=1.3 <2" },
    },
    null,
    2,
  )}\n`;
}

function projectTypeScriptConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        // No DOM library: `window` and `document` do not exist in a terminal.
        lib: ["ES2023"],
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "@synthryn/sytui",
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        forceConsistentCasingInFileNames: true,
        skipLibCheck: true,
        declaration: true,
        declarationMap: true,
        sourceMap: true,
        outDir: "dist",
        rootDir: "src",
        types: ["node"],
      },
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: ["dist", "node_modules"],
    },
    null,
    2,
  )}\n`;
}

function projectReadme(packageName: string): string {
  return `# ${packageName}

A SyTUI starter app. SyTUI is alpha software: APIs can change between releases.

## Install

\`\`\`sh
npm install
\`\`\`

## Develop

\`npm run dev\` runs the app and restarts or refreshes it as you save.

## Start

\`npm start\`, or \`npm run start:bun\` under Bun.

## Test

\`npm test\`, or \`npm run test:bun\` under Bun.

## Edit

The interface is in \`src/app.tsx\`; \`src/main.tsx\` runs it.
`;
}

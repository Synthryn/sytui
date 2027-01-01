/**
 * `@synthryn/sytui/starter`: generate a new project.
 *
 * @packageDocumentation
 * @beta
 */
import * as fs from "node:fs";
import {
  starterAppSource,
  starterBunSmokeSource,
  starterConfigSource,
  starterMainSource,
  starterTestSource,
  starterThemeSource,
} from "./starter-sources.ts";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { VERSION } from "./runtime/version.ts";

export type SytuiStarterErrorCode =
  | "starter-invalid-directory"
  | "starter-invalid-name"
  | "starter-unknown-template"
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

const TEMPLATES = ["chat", "logs", "settings"] as const;

/** What a template holds besides `app.tsx`, `main.tsx` and `app.test.tsx`. */
const TEMPLATE_MODULES: Readonly<Record<(typeof TEMPLATES)[number], readonly string[]>> = {
  chat: [],
  // Sample data of its own, so that a save of the app keeps its state.
  logs: ["lines.ts"],
  settings: [],
};

/** An app to start from instead of the tabbed starter: a chat, a log viewer or a settings form. */
export type SytuiStarterTemplate = (typeof TEMPLATES)[number];

export interface SytuiStarterOptions {
  /** Empty or not-yet-created destination directory for the generated app. */
  readonly directory: string;
  /** Lowercase package name; defaults to the destination basename. */
  readonly name?: string;
  readonly template?: SytuiStarterTemplate;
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
  const template =
    options.template === undefined ? undefined : parseStarterTemplate(options.template);
  ensureEmptyDirectory(directory);
  const files = [...starterFiles(packageName, template), ...agentFiles()];
  // A repository may be a mount point, or sit where its parent cannot be written.
  const repository = holdsRepository(directory);
  let stagingDirectory: string;
  try {
    stagingDirectory = createStagingDirectory(directory, repository);
  } catch (cause: unknown) {
    throw writeFailure(`could not prepare the starter in ${directory}`, cause);
  }

  try {
    for (const file of files) writeStarterFile(stagingDirectory, file);
    if (repository) publishBesideRepository(directory, stagingDirectory);
    else commitStagedFiles(directory, stagingDirectory);
  } catch (cause: unknown) {
    cleanupStagingDirectory(stagingDirectory);
    if (cause instanceof SytuiStarterError) throw cause;
    throw writeFailure(`could not write the starter in ${directory}`, cause);
  }

  return Object.freeze({
    directory,
    packageName,
    files: Object.freeze(files.map((file) => file.path)),
  });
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

/** `value` as a template name; refuses one the generator does not have. */
export function parseStarterTemplate(value: string): SytuiStarterTemplate {
  const template = TEMPLATES.find((candidate) => candidate === value);
  if (template === undefined) {
    throw new SytuiStarterError(
      "starter-unknown-template",
      `unknown starter template: ${value}`,
      `use one of: ${TEMPLATES.join(", ")}`,
    );
  }
  return template;
}

/** Refuse a destination that holds files; a fresh `git init` is not one. */
function ensureEmptyDirectory(directory: string): void {
  try {
    if (!fs.existsSync(directory)) {
      fs.mkdirSync(dirname(directory), { recursive: true });
      return;
    }
    if (!fs.statSync(directory).isDirectory()) {
      throw new SytuiStarterError(
        "starter-invalid-directory",
        `starter destination is not a directory: ${directory}`,
        "choose a new directory path",
      );
    }
    if (fs.readdirSync(directory).some((name) => name !== ".git")) {
      throw new SytuiStarterError(
        "starter-directory-not-empty",
        `starter destination is not empty: ${directory}`,
        "choose an empty directory; the starter never overwrites existing files",
      );
    }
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

function holdsRepository(directory: string): boolean {
  return fs.existsSync(join(directory, ".git"));
}

/**
 * A folder that is already a repository keeps its `.git`: the files move in one by one, and a
 * failure takes the ones already moved out again.
 */
function publishBesideRepository(directory: string, stagingDirectory: string): void {
  const moved: string[] = [];
  try {
    for (const name of fs.readdirSync(stagingDirectory)) {
      const target = join(directory, name);
      if (fs.existsSync(target)) {
        throw destinationConflictError(directory, "non-empty-directory", new Error(target));
      }
      fs.renameSync(join(stagingDirectory, name), target);
      moved.push(target);
    }
    fs.rmdirSync(stagingDirectory);
  } catch (cause: unknown) {
    for (const path of moved) fs.rmSync(path, { force: true, recursive: true });
    throw cause;
  }
}

/** Beside the destination, so it can be renamed over it; inside a repository, which stays. */
function createStagingDirectory(directory: string, repository: boolean): string {
  const prefix = repository
    ? join(directory, ".sytui-starter-")
    : join(dirname(directory), `.${basename(directory)}.sytui-starter-`);
  return fs.mkdtempSync(prefix);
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

/** What the package ships outside `dist`, found from the built module or from the source tree. */
function shippedUrl(path: string): URL | undefined {
  return [`../${path}`, `../../../${path}`]
    .map((candidate) => new URL(candidate, import.meta.url))
    .find((candidate) => fs.existsSync(candidate));
}

function shipped(path: string): string | undefined {
  const url = shippedUrl(path);
  return url === undefined ? undefined : fs.readFileSync(url, "utf8");
}

/**
 * The package's instructions for coding agents, copied into the project: `AGENTS.md` to its root,
 * the rest of the skill's folder to where agents look for skills.
 */
function agentFiles(): readonly StarterFile[] {
  const notes = shipped("skills/sytui/AGENTS.md");
  const folder = shippedUrl("skills/sytui/");
  if (notes === undefined || folder === undefined) return [];
  const pages = fs
    .readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll(sep, "/"))
    .filter((name) => name.endsWith(".md") && name !== "AGENTS.md")
    .toSorted();
  return [
    { path: "AGENTS.md", contents: notes },
    { path: "CLAUDE.md", contents: "@AGENTS.md\n" },
    ...pages.map((name) => ({
      path: `.claude/skills/sytui/${name}`,
      contents: fs.readFileSync(new URL(name, folder), "utf8"),
    })),
  ];
}

/** The app of a template: the tested example of that name, with imports as `tsc` emits them. */
function templateSources(template: SytuiStarterTemplate): readonly StarterFile[] {
  return ["app.tsx", "main.tsx", "app.test.tsx", ...TEMPLATE_MODULES[template]].map((name) => {
    const source = shipped(`examples/${template}/${name}`);
    if (source === undefined) {
      throw new SytuiStarterError(
        "starter-write-failed",
        `the package does not hold the files of the ${template} template`,
        "reinstall @synthryn/sytui",
      );
    }
    // The example's first line says how to run it inside the repository.
    const contents = source
      .replace(/^\/\/ `npx sytui dev .*\n/u, "")
      .replace(/(from "\.\/[\w-]+)\.tsx?"/gu, '$1.js"');
    return { path: `src/${name}`, contents };
  });
}

/** `npm run lint`: the framework's own rules for classes and components a terminal cannot honour. */
function lintConfig(): string {
  const errors = ["known-class", "focus-lost", "keymap"];
  const warnings = [
    "inert-class",
    "flex-needs-flex",
    "no-inert-tag",
    "use-component",
    "no-control-height",
    "one-size-per-row",
    "name-controls",
  ];
  const rules: Record<string, "error" | "warn"> = {};
  for (const name of errors) rules[`sytui/${name}`] = "error";
  for (const name of warnings) rules[`sytui/${name}`] = "warn";
  return `${JSON.stringify({ jsPlugins: ["@synthryn/sytui/lint"], rules }, null, 2)}\n`;
}

function starterFiles(
  packageName: string,
  template: SytuiStarterTemplate | undefined,
): readonly StarterFile[] {
  return [
    { path: "package.json", contents: packageManifest(packageName, template) },
    { path: "tsconfig.json", contents: projectTypeScriptConfig() },
    { path: ".oxlintrc.json", contents: lintConfig() },
    { path: "README.md", contents: projectReadme(packageName, template) },
    { path: ".gitignore", contents: ".sytui-dev/\ndist/\nnode_modules/\n" },
    { path: "sytui.config.ts", contents: starterConfigSource() },
    ...(template === undefined
      ? [
          { path: "src/app.tsx", contents: starterAppSource() },
          { path: "src/theme.ts", contents: starterThemeSource() },
          { path: "src/main.tsx", contents: starterMainSource() },
          { path: "src/app.test.tsx", contents: starterTestSource() },
          { path: "src/bun-smoke.test.tsx", contents: starterBunSmokeSource() },
        ]
      : templateSources(template)),
  ];
}

function packageManifest(packageName: string, template: SytuiStarterTemplate | undefined): string {
  return `${JSON.stringify(
    {
      name: packageName,
      version: "0.0.0",
      private: true,
      type: "module",
      description: "SyTUI starter application",
      scripts: {
        dev: "sytui dev src/main.tsx --watch sytui.config.ts",
        build: "tsc -p tsconfig.json",
        start: "npm run build && node dist/main.js",
        test: "npm run build && node --test dist/app.test.js",
        "start:bun": "npm run build && bun dist/main.js",
        // Only the tabbed starter has a Bun smoke test.
        ...(template === undefined
          ? { "test:bun": "npm run build && bun test dist/bun-smoke.test.js" }
          : {}),
        lint: "oxlint src",
        check: "npm run lint && npm test",
      },
      dependencies: {
        react: "19.3.1",
        "@synthryn/sytui": VERSION,
      },
      devDependencies: {
        "@types/react": "19.3.0",
        "@types/node": "^22.0.0",
        // `sytui dev` and `sytui test` bundle with esbuild; with the two transform packages a save
        // keeps the app's state.
        esbuild: "^0.28.0",
        "oxc-transform": "^0.164.0",
        oxlint: "^1.94.0",
        "react-refresh": "^0.18.0",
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
        // No "dom": \`window\` and \`document\` do not exist in a terminal.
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

function projectReadme(packageName: string, template: SytuiStarterTemplate | undefined): string {
  return `# ${packageName}

A SyTUI starter app. SyTUI is alpha software: APIs can change between releases.

## Install

\`\`\`sh
npm install
\`\`\`

## Develop

\`npm run dev\` runs the app and follows your edits in \`src/\`. Types are not checked there:
\`npm run check\` does that, then lints and tests.

## Start

\`npm start\`, or \`npm run start:bun\` under Bun.

## Test

${template === undefined ? "`npm test`, or `npm run test:bun` under Bun." : "`npm test`."}

## Edit

The interface is in \`src/app.tsx\`; \`src/main.tsx\` runs it.
`;
}

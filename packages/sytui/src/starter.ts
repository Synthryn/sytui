import * as fs from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type SytuiStarterErrorCode =
  | "starter-invalid-directory"
  | "starter-invalid-name"
  | "starter-path-traversal"
  | "starter-directory-not-empty"
  | "starter-write-failed";

/** A deterministic, actionable failure from the private starter generator. */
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
const GENERATED_FILES = Object.freeze([
  "package.json",
  "tsconfig.json",
  "README.md",
  ".gitignore",
  "src/app.tsx",
  "src/main.tsx",
  "test/app.test.mjs",
  "test/bun-smoke.test.mjs",
]);

/**
 * Generate a fresh TSX application without downloading packages or touching a
 * non-empty directory. The output is intentionally plain files so the
 * project can later be copied into an extracted SyTUI repository unchanged.
 */
export function generateSytuiStarter(options: SytuiStarterOptions): SytuiStarterResult {
  const directory = validateDirectory(options.directory);
  const packageName = validateProjectName(options.name ?? basename(directory));
  ensureEmptyDirectory(directory);
  const files = starterFiles(packageName);
  let stagingDirectory: string;
  try {
    stagingDirectory = createStagingDirectory(directory);
  } catch (cause: unknown) {
    throw new SytuiStarterError(
      "starter-write-failed",
      `could not prepare the starter in ${directory}`,
      "choose an empty writable directory and run the starter again",
      cause,
    );
  }

  try {
    for (const file of files) writeStarterFile(stagingDirectory, file);
    commitStagedFiles(directory, stagingDirectory);
  } catch (cause: unknown) {
    cleanupStagingDirectory(stagingDirectory);
    if (cause instanceof SytuiStarterError) throw cause;
    throw new SytuiStarterError(
      "starter-write-failed",
      `could not write the starter in ${directory}`,
      "choose an empty writable directory and run the starter again",
      cause,
    );
  }

  return Object.freeze({
    directory,
    packageName,
    files: Object.freeze(files.map((file) => file.path)),
  });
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
  rejectTraversal(value, "directory");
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
  const traversal =
    typeof value === "string" &&
    (value.includes("..") || value.includes("/") || value.includes("\\"));
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    !PROJECT_NAME_PATTERN.test(value) ||
    value.includes("..")
  ) {
    throw new SytuiStarterError(
      traversal ? "starter-path-traversal" : "starter-invalid-name",
      `invalid starter package name: ${value}`,
      "use lowercase letters, numbers, and hyphens, beginning with a letter",
    );
  }
  return value;
}

function rejectTraversal(value: string, subject: string): void {
  const segments = value.replaceAll("\\", "/").split("/");
  if (!segments.includes("..")) return;
  throw new SytuiStarterError(
    "starter-path-traversal",
    `starter ${subject} cannot contain a parent-directory segment`,
    "pass a resolved destination below the directory where the app should be created",
  );
}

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
    if (fs.readdirSync(directory).length > 0) {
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

function starterFiles(packageName: string): readonly StarterFile[] {
  const files: readonly StarterFile[] = [
    { path: "package.json", contents: packageManifest(packageName) },
    { path: "tsconfig.json", contents: projectTypeScriptConfig() },
    { path: "README.md", contents: projectReadme(packageName) },
    { path: ".gitignore", contents: "dist/\nnode_modules/\n" },
    { path: "src/app.tsx", contents: starterAppSource() },
    { path: "src/main.tsx", contents: starterMainSource() },
    { path: "test/app.test.mjs", contents: starterTestSource() },
    { path: "test/bun-smoke.test.mjs", contents: starterBunSmokeSource() },
  ];
  if (files.length !== GENERATED_FILES.length) {
    throw new Error("SyTUI starter file inventory drifted");
  }
  return Object.freeze(files);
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
        start: "npm run build && node dist/main.js",
        test: "npm run build && node --test test/app.test.mjs",
        "start:bun": "npm run build && bun dist/main.js",
        "test:bun": "npm run build && bun test test/bun-smoke.test.mjs",
        check: "npm test",
      },
      dependencies: {
        "@sytui/react": "0.0.0",
        react: "19.3.0",
        sytui: "0.0.0",
      },
      devDependencies: {
        "@types/react": "19.3.0",
        "@sytui/testing": "0.0.0",
        "@types/node": "^22.0.0",
        typescript: "^5.9.0",
      },
      engines: { node: ">=22.22.1 <23", bun: ">=1.3 <2" },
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
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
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

This is a SyTUI starter application. It uses the documented
\`sytui\` facade and replaceable \`sytui/ui\` components; it does not own a
terminal renderer or a second lifecycle.
This is private incubation software; check the support matrix before relying
on a terminal route or publishing the generated application.

## Run from a SyTUI checkout

The package set may not be published to a registry yet. A plain \`npm install\`
is not a supported path when using unpublished packages: it would ask the
registry for packages that are only available in this checkout. Build and
install the local package archives instead:

\`\`\`sh
set -eu
SYTUI_ROOT=/absolute/path/to/sytui
APP_ROOT=/absolute/path/to/generated-app
PACK_DIR="$(mktemp -d)"
for package in sytui-spec sytui-core sytui-controllers sytui-extension-sdk sytui-extension-host sytui-host-node sytui-jsx sytui-ui sytui-react sytui-testing sytui; do
  npm --prefix "$SYTUI_ROOT/packages/$package" run build --silent
  (cd "$SYTUI_ROOT/packages/$package" && npm pack \\
    --ignore-scripts --pack-destination "$PACK_DIR" --silent
  )
done
npm --prefix "$APP_ROOT" install --offline --ignore-scripts --no-audit --no-fund \\
  --package-lock=false --no-save "$PACK_DIR"/sytui-*.tgz
npm --prefix "$APP_ROOT" run check
\`\`\`

The checkout's normal development dependencies must already be available
locally for the TypeScript compiler, and the offline npm cache must hold
the React runtime (\`react\` and \`react-reconciler\`) that \`@sytui/react\`
resolves. The install command never contacts a
registry, runs package install hooks, or publishes an archive. Run the app with
\`npm --prefix "$APP_ROOT" start\` (it rebuilds before starting), or use
\`npm --prefix "$APP_ROOT" run start:bun\` under Bun, then remove \`$PACK_DIR\`
when finished.

The generated \`src/app.tsx\` is deliberately small but interactive. It has a
semantic theme, filled application chrome, overview/activity tabs, responsive
split cards, and a compact Composer with one typed add-task action. Keep
application state and actions there, replace the catalogue components with your
own library when needed, and keep terminal ownership at the \`createReactApp\` boundary
in \`src/main.tsx\`. The Composer is attached with the public \`createInputRef\`
API, so the app discovers its controller without a numeric scene ID, manual
subscription, or an \`inputBinding\` option. Run \`npm test\` under Node to
exercise the source through the deterministic \`@sytui/testing\` renderer at
120x24, 80x24, 40x18, and 20x18, including keyboard and pointer actions, Escape
cancellation, accessible role/name queries, and the empty-task error path. At
20 columns, its compact hint stays bounded while retaining left/right tab
discoverability. Run
\`npm run test:bun\` under Bun for a clean packed consumer compile and
native-backed start/run smoke. The generated test uses the public user-event API;
it does not reproduce the facade's attachment registry or require scene
coordinates.

The sample also demonstrates Tailwind-like \`className\` utilities. It uses
the public \`cx\` helper through a small typed \`classes\` wrapper so composed
utility values remain valid with strict optional-property checking. For
example, \`col gap-1 p-1 bg-surface border-border\` gives a component a
terminal layout and theme paint without a CSS runtime. Utilities are bounded
SyTUI tokens; use \`style.utilities\` when a typed style object is easier to
compose.

The task action briefly renders a loading state before completing and renders
an accessible failure state when the task name is empty. Keep those states
when replacing the sample action with asynchronous application work.

Check the support matrix in the SyTUI checkout before relying on a terminal
route or publishing this app.

The installed facade executable is \`sytui\`. Use it when generating another
app from an installed local package:

\`\`\`sh
npm --prefix "$APP_ROOT" exec -- sytui starter "$APP_ROOT/another-app"
\`\`\`
`;
}

function starterAppSource(): string {
  const facadePackage = "sytui";
  const uiPackage = `${facadePackage}/ui`;
  return `${starterAppPrelude(facadePackage, uiPackage)}
${starterAppLogic()}
${starterRenderSource()}
`;
}

function starterAppPrelude(facadePackage: string, uiPackage: string): string {
  return `import {
  createInputRef,
  cx,
  defineTheme,
  type SytuiActionHandlers,
  type SytuiClassNameValue,
  type SytuiComposedClassName,
  type UIActionContext,
} from "${facadePackage}";
import {
  AppShell,
  Composer,
  dispatchControllerAction,
  Panel,
  SplitPane,
  Stack,
  StatusBar,
  Tabs,
  TabsController,
  Text,
  TextInputController,
  withUIThemeGlyphs,
} from "${uiPackage}";
import type { NativeScreenSource, RenderContext, UIElement } from "${facadePackage}";

function classes(...values: readonly SytuiClassNameValue[]): SytuiComposedClassName {
  const composed = cx(...values);
  if (composed === undefined) throw new Error("starter class composition unexpectedly empty");
  return composed;
}

export const STARTER_THEME = withUIThemeGlyphs(
  defineTheme({
    id: "sytui-starter",
    mode: "dark",
    colorDepth: "truecolor",
    tokens: {
      default: "default",
      canvas: "truecolor:090b10",
      surface: "truecolor:121722",
      raised: "truecolor:1f2a3d",
      text: "truecolor:f4f7fb",
      muted: "truecolor:9ca8bb",
      heading: "truecolor:ffffff",
      brand: "truecolor:56d6c9",
      focus: "truecolor:6f5700",
      selection: "truecolor:2456c7",
      border: "truecolor:4b5b75",
      success: "truecolor:57d88a",
      warning: "truecolor:ffd166",
      danger: "truecolor:ff6b7a",
    },
    tokenAliases: { accent: "brand" },
    utilityAliases: { card: "col gap-1 p-1 bg-surface border-border" },
    glyphs: {},
  }),
);
`;
}

function starterAppLogic(): string {
  return `export const OVERVIEW_TAB_ID = "overview" as const;
export const ACTIVITY_TAB_ID = "activity" as const;
const NAVIGATE_COMMAND = "starter.navigate" as const;
const SUBMIT_COMMAND = "starter.submit" as const;
const CANCEL_COMMAND = "starter.cancel" as const;

export type StarterTabId = typeof OVERVIEW_TAB_ID | typeof ACTIVITY_TAB_ID;

export interface StarterState {
  readonly activeTab: StarterTabId;
  readonly statusKind: "error" | "idle" | "loading" | "success";
  readonly status: string;
  readonly tasks: readonly string[];
}

export const inputController = new TextInputController({ maxLength: 120 });
export const inputRef = createInputRef(inputController);
export const tabsController = new TabsController({
  items: [
    { id: OVERVIEW_TAB_ID, label: "overview" },
    { id: ACTIVITY_TAB_ID, label: "activity" },
  ],
  loop: true,
});

const initialState: StarterState = Object.freeze({
  activeTab: OVERVIEW_TAB_ID,
  statusKind: "idle",
  tasks: [],
  status: "ready",
});

${starterSourceLogic()}
export const actions: SytuiActionHandlers = {
  [NAVIGATE_COMMAND]: (context: UIActionContext): void => {
    if (context.commandId !== NAVIGATE_COMMAND) return;
    const result = dispatchControllerAction(tabsController, context);
    if (!result.ok) throw new Error(\`starter navigation failed: \${result.error.code}\`);
    const active = tabsController.snapshot.items[tabsController.snapshot.activeIndex];
    if (active === undefined) throw new Error("starter navigation selected no tab");
    source.updateState((current) => ({
      ...current,
      activeTab: active.id as StarterTabId,
      statusKind: "success",
      status: \`viewing \${active.label}\`,
    }));
  },
  [SUBMIT_COMMAND]: (context: UIActionContext): void => {
    if (context.commandId !== SUBMIT_COMMAND) return;
    const task = inputController.snapshot.value.trim();
    if (task === "") {
      source.updateState((current) => ({
        ...current,
        status: "starter task name is required",
        statusKind: "error",
      }));
      throw new Error("starter task name is required");
    }
    source.updateState((current) => ({
      ...current,
      status: "adding task...",
      statusKind: "loading",
    }));
    queueMicrotask(() => {
      if (disposed || source.getSnapshot().statusKind !== "loading") return;
      const cleared = inputController.setValue("");
      if (!cleared.ok) {
        source.updateState((current) => ({
          ...current,
          status: \`starter input reset failed: \${cleared.error.code}\`,
          statusKind: "error",
        }));
        return;
      }
      source.updateState((current) => ({
        ...current,
        status: \`added \${task}\`,
        statusKind: "success",
        tasks: Object.freeze([...current.tasks, task].slice(-20)),
      }));
    });
  },
  [CANCEL_COMMAND]: (context: UIActionContext): void => {
    if (context.commandId !== CANCEL_COMMAND) return;
    source.updateState((current) => ({
      ...current,
      status: "cancelled",
      statusKind: "idle",
    }));
  },
};

let disposed = false;

export function disposeStarter(): void {
  if (disposed) return;
  disposed = true;
  inputController.dispose();
  tabsController.dispose();
}
`;
}

function starterSourceLogic(): string {
  return `export interface StarterSource extends NativeScreenSource<StarterState> {
  updateState(updater: (current: StarterState) => StarterState): void;
}

function createStarterSource(): StarterSource {
  let state = initialState;
  let closed = false;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    render: (snapshot: StarterState, context?: RenderContext): UIElement =>
      renderStarter(snapshot, context),
    subscribe: (listener) => {
      if (closed) return () => undefined;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    updateState: (updater) => {
      if (closed) return;
      const next = updater(state);
      if (Object.is(next, state)) return;
      state = next;
      for (const listener of listeners) listener();
    },
    dispose: () => {
      closed = true;
      listeners.clear();
    },
  };
}

export const source: StarterSource = createStarterSource();
`;
}

function starterRenderSource(): string {
  return `function renderStarter(snapshot: StarterState, context?: RenderContext): UIElement {\n  const columns = context?.viewport.columns ?? 80;\n  const rows = context?.viewport.rows ?? 24;\n  const compact = columns < 40;\n  const inputValue = inputController.snapshot.value;\n  const activePanel =\n    snapshot.activeTab === ACTIVITY_TAB_ID\n      ? "Activity shows the latest task updates."\n      : "Overview keeps the workspace ready for your next task.";\n  return (\n    <AppShell\n      id="starter.shell"\n      className={classes("col", "gap-1", "bg-canvas")}\n      columns={columns}\n      rows={rows}\n      label="starter workspace"\n      contentLabel="starter content"\n      navbarLabel="starter navigation"\n      statusBarLabel="starter status"\n      navbar={\n        <Stack\n          id="starter.nav-content"\n          className={classes("row", "gap-1", "bg-raised")}\n          direction="row"\n          gap={1}\n        >\n          <Text\n            id="starter.nav-brand"\n            className="fg-accent bold"\n            text={compact ? "sytui" : "sytui / starter"}\n            tone="accent"\n          />\n          <Text\n            id="starter.nav-route"\n            className="fg-muted"\n            text={compact ? "workspace" : "workspace > inbox"}\n            tone="muted"\n          />\n        </Stack>\n      }\n      statusBar={\n        <StatusBar\n          id="starter.status"\n          columns={columns}\n          compact={compact}\n          label="starter status"\n          items={[\n            {\n              id: "starter.status.state",\n              label: "status",\n              value: snapshot.status,\n              tone:\n                snapshot.statusKind === "error"\n                  ? "danger"\n                  : snapshot.statusKind === "loading"\n                    ? "accent"\n                    : "success",\n              required: true,\n            },\n            {\n              id: "starter.status.tasks",\n              label: "tasks",\n              value: snapshot.tasks.length,\n              tone: "muted",\n              priority: 1,\n            },\n            {\n              id: "starter.status.viewport",\n              label: "viewport",\n              value: \`\${columns}x\${rows}\`,\n              tone: "muted",\n              priority: 0,\n            },\n          ]}\n        />\n      }\n    >\n      <Stack\n        id="starter.content-stack"\n        className={classes("col", "gap-1", "overflow-clip")}\n        direction="column"\n        gap={1}\n      >\n        <Tabs\n          id="starter.tabs"\n          columns={columns}\n          className={classes("col", "gap-1", "bg-surface")}\n          label="workspace views"\n          activeId={snapshot.activeTab}\n          items={[\n            {\n              id: OVERVIEW_TAB_ID,\n              label: "overview",\n              commandId: NAVIGATE_COMMAND,\n              panel: <Text text={activePanel} />,\n            },\n            {\n              id: ACTIVITY_TAB_ID,\n              label: "activity",\n              commandId: NAVIGATE_COMMAND,\n              panel: <Text text={activePanel} />,\n            },\n          ]}\n          controller={tabsController}\n        />\n        <Text\n          id="starter.hint"\n          text={\n            compact\n              ? "left/right tabs"\n              : columns < 64\n                ? "left/right tabs · ctrl+enter add · esc"\n                : "left/right tabs · ctrl+enter add · esc cancel"\n          }\n          tone="muted"\n        />\n${starterTaskPanelSource()}\n${starterCardsSource()}\n      </Stack>\n    </AppShell>\n  );\n}\n`;
}

function starterCardsSource(): string {
  return `        <SplitPane\n          id="starter.cards"\n          columns={columns}\n          rows={rows}\n          label="dashboard cards"\n          compact={compact}\n          splitRatio={0.5}\n          minPaneSize={12}\n          gap={1}\n          primaryLabel="overview card"\n          secondaryLabel="activity card"\n          panes={[\n            <Panel\n              id="starter.overview-card"\n              className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}\n              label="overview card"\n            >\n              <Text id="starter.overview-title" className="fg-heading bold" text="overview" />\n              <Text\n                id="starter.overview-copy"\n                text={activePanel}\n                tone="muted"\n              />\n              <Text\n                id="starter.overview-count"\n                text={\`\${snapshot.tasks.length} task\${snapshot.tasks.length === 1 ? "" : "s"} tracked\`}\n                tone="success"\n              />\n            </Panel>,\n            <Panel\n              id="starter.activity-card"\n              className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}\n              label="activity card"\n            >\n              <Text id="starter.activity-title" className="fg-heading bold" text="activity" />\n              <Text\n                id="starter.activity-copy"\n                text={\n                  snapshot.tasks.length === 0\n                    ? "No activity yet."\n                    : \`added \${snapshot.tasks.at(-1)}\`\n                }\n                tone="muted"\n              />\n              <Text\n                id="starter.activity-view"\n                text={\`view: \${snapshot.activeTab}\`}\n                tone="muted"\n              />\n            </Panel>,\n          ]}\n        />\n`;
}
function starterTaskPanelSource(): string {
  return `        <Panel\n          id="starter.composer-card"\n          className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}\n          label="task composer"\n        >\n          <Text\n            id="starter.composer-title"\n            className="fg-accent bold"\n            text="new task"\n            tone="accent"\n          />\n          {inputRef.attach(\n            <Composer\n              id="starter.composer"\n              className={classes("col", "gap-1")}\n              columns={columns}\n              controller={inputController}\n              label="task name"\n              loading={snapshot.statusKind === "loading"}\n              placeholder={compact ? "task" : "add a task"}\n              semantics={{ role: "region", name: "task name" }}\n              status={snapshot.statusKind}\n              statusMessage={snapshot.status}\n              submitCommandId="starter.submit"\n              submitLabel="add task"\n              cancelCommandId="starter.cancel"\n              cancelLabel="cancel"\n            />,\n          )}\n          <Text\n            id="starter.task-summary"\n            text={\n              snapshot.tasks.length === 0\n                ? inputValue === ""\n                  ? "no tasks yet"\n                  : \`draft: \${inputValue}\`\n                : \`tasks: \${snapshot.tasks.join(", ")}\`\n            }\n            tone="muted"\n          />\n        </Panel>\n`;
}

function starterMainSource(): string {
  return `import { createElement } from "react";
import { NativeSource } from "@sytui/react";
import { runReactApp } from "sytui";
import { STARTER_THEME, actions, disposeStarter, source } from "./app.js";

try {
  await runReactApp({
    element: createElement(NativeSource, { source }),
    actions,
    theme: STARTER_THEME,
  });
} finally {
  source.dispose?.();
  disposeStarter();
}
`;
}

function starterTestSource(): string {
  return `import assert from "node:assert/strict";\nimport test from "node:test";\nconst { renderComponent } = await import("@sytui/testing");\nimport {\n  STARTER_THEME,\n  actions,\n  disposeStarter,\n  source,\n} from "../dist/app.js";\n\ntest("starter stays polished and interactive at wide and narrow viewports", async () => {\n  const renderer = renderComponent(source, {\n    actions,\n    theme: STARTER_THEME,\n    viewport: { columns: 80, rows: 24 },\n  });\n  try {\n    assert.ok(renderer.screen.getByRole("application", { name: "starter workspace" }));\n    assert.ok(renderer.screen.getByRole("application", { name: "starter navigation" }));\n    assert.ok(renderer.screen.getByRole("status", { name: "starter status" }));\n    assert.ok(renderer.screen.getByRole("region", { name: "workspace views" }));\n    assert.ok(renderer.screen.getByRole("region", { name: "dashboard cards" }));\n    assert.ok(renderer.screen.getByRole("region", { name: "task name" }));\n    assert.ok(renderer.screen.getByRole("textbox", { name: "task name input" }));\n    assert.match(renderer.screen.text, /sytui \\/ starter/u);\n\n    const activityTab = renderer.screen.getByRole("tab", { name: "activity" });\n    assert.equal((await renderer.user.clickTarget(activityTab)).ok, true);\n    await renderer.user.idle();\n    assert.match(renderer.screen.text, /viewing activity/u);\n\n    const overviewTab = renderer.screen.getByRole("tab", { name: "overview" });\n    assert.equal((await renderer.user.clickTarget(overviewTab)).ok, true);\n    assert.equal((await renderer.user.keyboard("ArrowRight")).ok, true);\n    await renderer.user.idle();\n    assert.match(renderer.screen.text, /viewing activity/u);\n\n    for (const nextViewport of [\n      { columns: 120, rows: 24 },\n      { columns: 40, rows: 18 },\n      { columns: 20, rows: 18 },\n    ]) {\n      assert.equal((await renderer.user.resize(nextViewport)).ok, true);\n      assert.equal(renderer.frame.columns, nextViewport.columns);\n      assert.equal(renderer.frame.rows, nextViewport.rows);\n      assert.ok(renderer.screen.getByRole("textbox", { name: "task name input" }));\n      const nextOverviewTab = renderer.screen.getByRole("tab", { name: "overview" });\n      assert.equal((await renderer.user.clickTarget(nextOverviewTab)).ok, true);\n      assert.equal((await renderer.user.keyboard("ArrowRight")).ok, true);\n      await renderer.user.idle();\n      assert.match(renderer.screen.text, /viewing activity/u);\n      assert.ok(renderer.screen.getByRole("tab", { name: "activity" }));\n      if (nextViewport.columns === 20) assert.match(renderer.screen.text, /left\\/right tabs/u);\n    }\n\n    const input = renderer.screen.getByRole("textbox", { name: "task name input" });\n    assert.equal((await renderer.user.clickTarget(input)).ok, true);\n    assert.equal((await renderer.user.fill("Ada")).ok, true);\n    assert.equal((await renderer.user.keyboard("Control+Enter")).ok, true);\n    await renderer.user.idle();\n    assert.match(renderer.screen.text, /added Ada/u);\n    assert.match(renderer.screen.text, /tasks: Ada/u);\n\n    assert.equal((await renderer.user.keyboard("Escape")).ok, true);\n    await renderer.user.idle();\n    assert.match(renderer.screen.text, /cancelled/u);\n\n    const narrowInput = renderer.screen.getByRole("textbox", { name: "task name input" });\n    assert.equal((await renderer.user.clickTarget(narrowInput)).ok, true);\n    assert.equal((await renderer.user.fill("Grace")).ok, true);\n    const addTaskButton = renderer.screen.getByRole("button", { name: "add task" });\n    assert.equal((await renderer.user.clickTarget(addTaskButton)).ok, true);\n    await renderer.user.idle();\n    assert.match(renderer.screen.text, /added Grace/u);\n\n    assert.equal((await renderer.user.fill("")).ok, true);\n    const failed = await renderer.user.clickTarget(\n      renderer.screen.getByRole("button", { name: "add task" }),\n    );\n    assert.equal(failed.ok, false);\n    if (failed.ok) throw new Error("expected empty task submission to fail");\n    assert.equal(failed.error.code, "component-test-interaction-failed");\n    await renderer.user.idle();\n    assert.ok(renderer.screen.getByRole("status", { name: "task name error" }));\n    assert.match(renderer.screen.text, /starter task name is required/u);\n  } finally {\n    renderer.dispose();\n    disposeStarter();\n    disposeStarter();\n  }\n});\n`;
}
function starterBunSmokeSource(): string {
  return `import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createElement } from "react";
import { NativeSource } from "@sytui/react";
import { createReactApp } from "sytui";
import { STARTER_THEME, disposeStarter, source } from "../dist/app.js";

test("starter starts and runs through the public facade under Bun", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const app = createReactApp({
    element: createElement(NativeSource, { source }),
    theme: STARTER_THEME,
    advanced: {
      input,
      inputOwnership: "owned",
      interrupts: { enabled: false },
      output,
      rawMode: false,
      environment: {
        dimensions: { columns: 20, rows: 8 },
        inputIsTTY: false,
        outputIsTTY: false,
      },
    },
  });
  try {
    const started = await app.start();
    assert.equal(started.state, "active");
    assert.ok(started.framesWritten > 0);
    input.end();
    const receipt = await app.run();
    assert.equal(receipt.outcome, "eof");
    assert.ok(receipt.framesWritten > 0);
  } finally {
    await app.close();
    disposeStarter();
  }
});
`;
}

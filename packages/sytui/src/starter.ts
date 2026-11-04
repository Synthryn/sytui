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
        jsxImportSource: "@sytui/react",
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

This is a SyTUI starter application. It is one React root hosted by the
documented \`sytui\` facade, built from \`@sytui/react\` components; it does not
own a terminal renderer or a second lifecycle.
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

The generated \`src/app.tsx\` is deliberately small but interactive: one React
component. It has a semantic theme, filled application chrome, overview/activity
tabs, responsive split cards, and a compact Composer with one typed add-task
action. Application state lives in React (\`useState\`), the controllers are owned by the
component, and each action handler is installed with \`useAction\`, which keeps
it live only while the component is committed. Keep terminal ownership at the
\`runReactApp\` boundary in \`src/main.tsx\`. The Composer discovers its
controller automatically, so no numeric scene ID or manual subscription is
needed. Run \`npm test\` under Node to exercise the component through the
deterministic \`@sytui/testing\` renderer at
120x24, 80x24, 40x18, and 20x18, including keyboard and pointer actions, Escape
cancellation, accessible role/name queries, and the empty-task error path. At
20 columns, its compact hint stays bounded while retaining left/right tab
discoverability. Run
\`npm run test:bun\` under Bun for a clean packed consumer compile and
native-backed start/run smoke. The generated test uses the public user-event API;
it does not require scene coordinates.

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
  return String.raw`import { useEffect, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  AppShell,
  Composer,
  Panel,
  SplitPane,
  Stack,
  StatusBar,
  Tabs,
  Text,
  useAction,
  useRenderContext,
} from "@sytui/react";
import {
  cx,
  defineTheme,
  type SytuiClassNameValue,
  type SytuiComposedClassName,
  type UIActionContext,
} from "sytui";
import {
  dispatchControllerAction,
  TabsController,
  TextInputController,
  withUIThemeGlyphs,
} from "sytui/ui";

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

export const OVERVIEW_TAB_ID = "overview" as const;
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

const initialState: StarterState = Object.freeze({
  activeTab: OVERVIEW_TAB_ID,
  statusKind: "idle",
  tasks: [],
  status: "ready",
});

/**
 * The whole starter is one React component: state lives in React, controllers
 * are owned by the component, and action handlers are owned by the component
 * subtree through useAction, so a late keypress for a removed screen is refused.
 */
export function StarterApp(): ReactElement {
  const { viewport } = useRenderContext();
  const [state, setState] = useState<StarterState>(initialState);
  const [input] = useState(() => new TextInputController({ maxLength: 120 }));
  const [tabs] = useState(
    () =>
      new TabsController({
        items: [
          { id: OVERVIEW_TAB_ID, label: "overview" },
          { id: ACTIVITY_TAB_ID, label: "activity" },
        ],
        loop: true,
      }),
  );
  const draft = useSyncExternalStore(input.subscribe, () => input.snapshot);
  useSyncExternalStore(tabs.subscribe, () => tabs.snapshot);
  useEffect(() => {
    let live = true;
    liveness.set(input, () => live);
    return () => {
      live = false;
      input.dispose();
      tabs.dispose();
    };
  }, [input, tabs]);

  useAction(NAVIGATE_COMMAND, (context: UIActionContext): void => {
    const result = dispatchControllerAction(tabs, context);
    if (!result.ok) throw new Error("starter navigation failed: " + result.error.code);
    const active = tabs.snapshot.items[tabs.snapshot.activeIndex];
    if (active === undefined) throw new Error("starter navigation selected no tab");
    setState((current) => ({
      ...current,
      activeTab: active.id as StarterTabId,
      statusKind: "success",
      status: "viewing " + active.label,
    }));
  });
  useAction(SUBMIT_COMMAND, (): void => {
    const task = input.snapshot.value.trim();
    if (task === "") {
      setState((current) => ({
        ...current,
        status: "starter task name is required",
        statusKind: "error",
      }));
      throw new Error("starter task name is required");
    }
    setState((current) => ({ ...current, status: "adding task...", statusKind: "loading" }));
    queueMicrotask(() => {
      if (liveness.get(input)?.() !== true) return;
      const cleared = input.setValue("");
      if (!cleared.ok) {
        setState((current) => ({
          ...current,
          status: "starter input reset failed: " + cleared.error.code,
          statusKind: "error",
        }));
        return;
      }
      setState((current) => ({
        ...current,
        status: "added " + task,
        statusKind: "success",
        tasks: Object.freeze([...current.tasks, task].slice(-20)),
      }));
    });
  });
  useAction(CANCEL_COMMAND, (): void => {
    setState((current) => ({ ...current, status: "cancelled", statusKind: "idle" }));
  });

  return <StarterScreen state={state} draft={draft.value} tabs={tabs} input={input} viewport={viewport} />;
}

const liveness = new WeakMap<object, () => boolean>();

interface StarterScreenProps {
  readonly state: StarterState;
  readonly draft: string;
  readonly tabs: TabsController;
  readonly input: TextInputController;
  readonly viewport: Readonly<{ columns: number; rows: number }>;
}

function StarterScreen({ state, draft, tabs, input, viewport }: StarterScreenProps): ReactElement {
  const { columns, rows } = viewport;
  const compact = columns < 40;
  const activePanel =
    state.activeTab === ACTIVITY_TAB_ID
      ? "Activity shows the latest task updates."
      : "Overview keeps the workspace ready for your next task.";
  return (
    <AppShell
      id="starter.shell"
      className={classes("col", "gap-1", "bg-canvas")}
      columns={columns}
      rows={rows}
      label="starter workspace"
      contentLabel="starter content"
      navbarLabel="starter navigation"
      statusBarLabel="starter status"
      navbar={
        <Stack
          id="starter.nav-content"
          className={classes("row", "gap-1", "bg-raised")}
          direction="row"
          gap={1}
        >
          <Text
            id="starter.nav-brand"
            className="fg-accent bold"
            text={compact ? "sytui" : "sytui / starter"}
            tone="accent"
          />
          <Text
            id="starter.nav-route"
            className="fg-muted"
            text={compact ? "workspace" : "workspace > inbox"}
            tone="muted"
          />
        </Stack>
      }
      statusBar={
        <StatusBar
          id="starter.status"
          columns={columns}
          compact={compact}
          label="starter status"
          items={[
            {
              id: "starter.status.state",
              label: "status",
              value: state.status,
              tone:
                state.statusKind === "error"
                  ? "danger"
                  : state.statusKind === "loading"
                    ? "accent"
                    : "success",
              required: true,
            },
            {
              id: "starter.status.tasks",
              label: "tasks",
              value: state.tasks.length,
              tone: "muted",
              priority: 1,
            },
            {
              id: "starter.status.viewport",
              label: "viewport",
              value: String(columns) + "x" + String(rows),
              tone: "muted",
              priority: 0,
            },
          ]}
        />
      }
    >
      <Stack
        id="starter.content-stack"
        className={classes("col", "gap-1", "overflow-clip")}
        direction="column"
        gap={1}
      >
        <Tabs
          id="starter.tabs"
          columns={columns}
          className={classes("col", "gap-1", "bg-surface")}
          label="workspace views"
          activeId={state.activeTab}
          items={[
            {
              id: OVERVIEW_TAB_ID,
              label: "overview",
              commandId: NAVIGATE_COMMAND,
              panel: <Text text={activePanel} />,
            },
            {
              id: ACTIVITY_TAB_ID,
              label: "activity",
              commandId: NAVIGATE_COMMAND,
              panel: <Text text={activePanel} />,
            },
          ]}
          controller={tabs}
        />
        <Text
          id="starter.hint"
          text={
            compact
              ? "left/right tabs"
              : columns < 64
                ? "left/right tabs · ctrl+enter add · esc"
                : "left/right tabs · ctrl+enter add · esc cancel"
          }
          tone="muted"
        />
        <Panel
          id="starter.composer-card"
          className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}
          label="task composer"
        >
          <Text
            id="starter.composer-title"
            className="fg-accent bold"
            text="new task"
            tone="accent"
          />
          <Composer
            id="starter.composer"
            className={classes("col", "gap-1")}
            columns={columns}
            controller={input}
            label="task name"
            loading={state.statusKind === "loading"}
            placeholder={compact ? "task" : "add a task"}
            semantics={{ role: "region", name: "task name" }}
            status={state.statusKind}
            statusMessage={state.status}
            submitCommandId={SUBMIT_COMMAND}
            submitLabel="add task"
            cancelCommandId={CANCEL_COMMAND}
            cancelLabel="cancel"
          />
          <Text
            id="starter.task-summary"
            text={
              state.tasks.length === 0
                ? draft === ""
                  ? "no tasks yet"
                  : "draft: " + draft
                : "tasks: " + state.tasks.join(", ")
            }
            tone="muted"
          />
        </Panel>
        <SplitPane
          id="starter.cards"
          columns={columns}
          rows={rows}
          label="dashboard cards"
          compact={compact}
          splitRatio={0.5}
          minPaneSize={12}
          gap={1}
          primaryLabel="overview card"
          secondaryLabel="activity card"
          panes={[
            <Panel
              id="starter.overview-card"
              className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}
              label="overview card"
            >
              <Text id="starter.overview-title" className="fg-heading bold" text="overview" />
              <Text id="starter.overview-copy" text={activePanel} tone="muted" />
              <Text
                id="starter.overview-count"
                text={
                  String(state.tasks.length) +
                  " task" +
                  (state.tasks.length === 1 ? "" : "s") +
                  " tracked"
                }
                tone="success"
              />
            </Panel>,
            <Panel
              id="starter.activity-card"
              className={classes("col", "gap-1", "p-1", "bg-surface", "border-border")}
              label="activity card"
            >
              <Text id="starter.activity-title" className="fg-heading bold" text="activity" />
              <Text
                id="starter.activity-copy"
                text={
                  state.tasks.length === 0 ? "No activity yet." : "added " + state.tasks.at(-1)
                }
                tone="muted"
              />
              <Text id="starter.activity-view" text={"view: " + state.activeTab} tone="muted" />
            </Panel>,
          ]}
        />
      </Stack>
    </AppShell>
  );
}
`;
}

function starterMainSource(): string {
  return String.raw`import { runReactApp } from "sytui";
import { STARTER_THEME, StarterApp } from "./app.js";

await runReactApp({ element: <StarterApp />, theme: STARTER_THEME });
`;
}

function starterTestSource(): string {
  return String.raw`import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { createRoot } from "@sytui/react";
const { testRender } = await import("@sytui/testing");
import { STARTER_THEME, StarterApp } from "../dist/app.js";

test("starter stays polished and interactive at wide and narrow viewports", async () => {
  const root = createRoot();
  root.render(createElement(StarterApp));
  const renderer = testRender(root, {
    actionRegistry: root.actionRegistry,
    theme: STARTER_THEME,
    viewport: { columns: 80, rows: 24 },
  });
  try {
    assert.ok(renderer.screen.getByRole("application", { name: "starter workspace" }));
    assert.ok(renderer.screen.getByRole("application", { name: "starter navigation" }));
    assert.ok(renderer.screen.getByRole("status", { name: "starter status" }));
    assert.ok(renderer.screen.getByRole("region", { name: "workspace views" }));
    assert.ok(renderer.screen.getByRole("region", { name: "dashboard cards" }));
    assert.ok(renderer.screen.getByRole("region", { name: "task name" }));
    assert.ok(renderer.screen.getByRole("textbox", { name: "task name input" }));
    assert.match(renderer.screen.text, /sytui \/ starter/u);

    const activityTab = renderer.screen.getByRole("tab", { name: "activity" });
    assert.equal((await renderer.user.clickTarget(activityTab)).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /viewing activity/u);

    const overviewTab = renderer.screen.getByRole("tab", { name: "overview" });
    assert.equal((await renderer.user.clickTarget(overviewTab)).ok, true);
    assert.equal((await renderer.user.keyboard("ArrowRight")).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /viewing activity/u);

    for (const nextViewport of [
      { columns: 120, rows: 24 },
      { columns: 40, rows: 18 },
      { columns: 20, rows: 18 },
    ]) {
      assert.equal((await renderer.user.resize(nextViewport)).ok, true);
      assert.equal(renderer.frame.columns, nextViewport.columns);
      assert.equal(renderer.frame.rows, nextViewport.rows);
      assert.ok(renderer.screen.getByRole("textbox", { name: "task name input" }));
      const nextOverviewTab = renderer.screen.getByRole("tab", { name: "overview" });
      assert.equal((await renderer.user.clickTarget(nextOverviewTab)).ok, true);
      assert.equal((await renderer.user.keyboard("ArrowRight")).ok, true);
      await renderer.user.idle();
      assert.match(renderer.screen.text, /viewing activity/u);
      assert.ok(renderer.screen.getByRole("tab", { name: "activity" }));
      if (nextViewport.columns === 20) assert.match(renderer.screen.text, /left\/right tabs/u);
    }

    const input = renderer.screen.getByRole("textbox", { name: "task name input" });
    assert.equal((await renderer.user.clickTarget(input)).ok, true);
    assert.equal((await renderer.user.fill("Ada")).ok, true);
    assert.equal((await renderer.user.keyboard("Control+Enter")).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /added Ada/u);
    assert.match(renderer.screen.text, /tasks: Ada/u);

    assert.equal((await renderer.user.keyboard("Escape")).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /cancelled/u);

    const narrowInput = renderer.screen.getByRole("textbox", { name: "task name input" });
    assert.equal((await renderer.user.clickTarget(narrowInput)).ok, true);
    assert.equal((await renderer.user.fill("Grace")).ok, true);
    const addTaskButton = renderer.screen.getByRole("button", { name: "add task" });
    assert.equal((await renderer.user.clickTarget(addTaskButton)).ok, true);
    await renderer.user.idle();
    assert.match(renderer.screen.text, /added Grace/u);

    assert.equal((await renderer.user.fill("")).ok, true);
    const failed = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "add task" }),
    );
    assert.equal(failed.ok, false);
    if (failed.ok) throw new Error("expected empty task submission to fail");
    assert.equal(failed.error.code, "component-test-interaction-failed");
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("status", { name: "task name error" }));
    assert.match(renderer.screen.text, /starter task name is required/u);
  } finally {
    renderer.dispose();
    root.unmount();
  }
});
`;
}

function starterBunSmokeSource(): string {
  return String.raw`import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createElement } from "react";
import { createReactApp } from "sytui";
import { STARTER_THEME, StarterApp } from "../dist/app.js";

test("starter starts and runs through the public facade under Bun", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const app = createReactApp({
    element: createElement(StarterApp),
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
  }
});
`;
}

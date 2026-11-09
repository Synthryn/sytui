/** Source text of the generated starter project (a React application). */
const STARTER_APP_SOURCE = String.raw`import { useEffect, useState, useSyncExternalStore, type ReactElement } from "react";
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
      accent: "truecolor:56d6c9",
      focus: "truecolor:6f5700",
      selection: "truecolor:2456c7",
      border: "truecolor:4b5b75",
      success: "truecolor:57d88a",
      warning: "truecolor:ffd166",
      danger: "truecolor:ff6b7a",
    },
    tokenAliases: { brand: "accent" },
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
  const draft = useSyncExternalStore(
    (listener) => input.subscribe(listener),
    () => input.snapshot,
  );
  useSyncExternalStore(
    (listener) => tabs.subscribe(listener),
    () => tabs.snapshot,
  );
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

export function starterAppSource(): string {
  return STARTER_APP_SOURCE;
}

export function starterMainSource(): string {
  return String.raw`import { run } from "sytui";
import { STARTER_THEME, StarterApp } from "./app.js";

await run(<StarterApp />, { theme: STARTER_THEME }).waitUntilExit();
`;
}

export function starterConfigSource(): string {
  return String.raw`import { defineConfig } from "sytui";

// Project settings, loaded automatically by run(). Precedence per setting: the
// options passed to run(), then SYTUI_LOG / SYTUI_PROFILE / SYTUI_RENDERER, then this file.
export default defineConfig({
  logging: { level: "off" }, // "error" | "warn" | "info" | "debug" | "trace", optional file
  profile: { enabled: false, budgetMs: 16, overlayKey: "f12" },
  strictUtilities: false, // true fails on unsupported utility classes
  renderer: "auto", // "kitty" | "cell" to force a backend
  // colorDepth: "truecolor", // never overrides NO_COLOR
  // mouse: "auto", // "capture" | "passthrough"
});
`;
}

export function starterTestSource(): string {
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

export function starterBunSmokeSource(): string {
  return String.raw`import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createElement } from "react";
import { run } from "sytui";
import { STARTER_THEME, StarterApp } from "../dist/app.js";

test("starter renders and exits through run() under Bun", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const handle = run(createElement(StarterApp), {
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
  output.once("data", () => handle.exit());
  const receipt = await handle.waitUntilExit();
  assert.equal(receipt.outcome, "closed");
  assert.ok(receipt.framesWritten > 0);
});
`;
}

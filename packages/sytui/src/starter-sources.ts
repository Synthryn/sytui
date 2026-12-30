/** Source text of the generated starter project (a React application). */
const STARTER_APP_SOURCE = String.raw`import { useState, type ReactElement } from "react";
import {
  Button,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  TextArea,
  TextField,
} from "@synthryn/sytui";

const OVERVIEW_TAB_ID = "overview" as const;
const ACTIVITY_TAB_ID = "activity" as const;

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

const CARD = "flex flex-col gap-1 p-1 bg-muted border border-border";
const STATUS_TONE = {
  error: "text-destructive",
  idle: "text-success",
  loading: "text-primary",
  success: "text-success",
} as const;

/**
 * The whole starter is one React component: state lives in React, layout is Tailwind
 * (breakpoints are measured in terminal columns) and the controls come from sytui.
 */
export function StarterApp(): ReactElement {
  const [state, setState] = useState<StarterState>(initialState);
  const [draft, setDraft] = useState("");

  const submit = (): void => {
    const task = draft.trim();
    if (task === "") {
      setState((current) => ({
        ...current,
        status: "starter task name is required",
        statusKind: "error",
      }));
      return;
    }
    setState((current) => ({ ...current, status: "adding task...", statusKind: "loading" }));
    queueMicrotask(() => {
      setDraft("");
      setState((current) => ({
        ...current,
        status: "added " + task,
        statusKind: "success",
        tasks: Object.freeze([...current.tasks, task].slice(-20)),
      }));
    });
  };
  const cancel = (): void => {
    setState((current) => ({ ...current, status: "cancelled", statusKind: "idle" }));
  };
  const select = (key: unknown): void => {
    const activeTab = key === ACTIVITY_TAB_ID ? ACTIVITY_TAB_ID : OVERVIEW_TAB_ID;
    setState((current) => ({
      ...current,
      activeTab,
      statusKind: "success",
      status: "viewing " + activeTab,
    }));
  };

  const activePanel =
    state.activeTab === ACTIVITY_TAB_ID
      ? "Activity shows the latest task updates."
      : "Overview keeps the workspace ready for your next task.";
  return (
    <div
      aria-label="starter workspace"
      className="flex flex-col gap-1 w-full h-full bg-background text-foreground"
    >
      <div
        role="navigation"
        aria-label="starter navigation"
        className="flex flex-row gap-1 px-1 bg-muted"
      >
        <span className="text-primary font-bold min-[40ch]:hidden">sytui</span>
        <span className="hidden text-primary font-bold min-[40ch]:block">sytui / starter</span>
        <span className="text-muted-foreground min-[40ch]:hidden">workspace</span>
        <span className="hidden text-muted-foreground min-[40ch]:block">workspace {">"} inbox</span>
      </div>
      <div className="flex flex-col flex-1 min-h-0 gap-1 overflow-y-auto px-1">
        <Tabs selectedKey={state.activeTab} onSelectionChange={select}>
          <TabList aria-label="workspace views" className="flex flex-row flex-wrap gap-1">
            <Tab id={OVERVIEW_TAB_ID}>overview</Tab>
            <Tab id={ACTIVITY_TAB_ID}>activity</Tab>
          </TabList>
          <TabPanel id={OVERVIEW_TAB_ID}>
            <span>{activePanel}</span>
          </TabPanel>
          <TabPanel id={ACTIVITY_TAB_ID}>
            <span>{activePanel}</span>
          </TabPanel>
        </Tabs>
        <span className="text-muted-foreground min-[40ch]:hidden">left/right tabs</span>
        <span className="hidden text-muted-foreground min-[40ch]:block">left/right tabs · esc cancel</span>
        <div role="region" aria-label="task composer" className={CARD}>
          <span className="text-primary font-bold">new task</span>
          <TextField
            aria-label="task name input"
            value={draft}
            onChange={setDraft}
            isInvalid={state.statusKind === "error"}
          >
            <TextArea
              placeholder="add a task"
              onKeyDown={(event) => {
                if (event.key === "Escape") cancel();
                else event.continuePropagation();
              }}
            />
          </TextField>
          <div className="flex flex-row gap-1">
            <Button onPress={submit}>add task</Button>
            <Button variant="secondary" onPress={cancel}>
              cancel
            </Button>
          </div>
          {state.statusKind === "error" ? (
            <span role="status" aria-label="task name error" className="text-destructive">
              {state.status}
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {state.tasks.length === 0
              ? draft === ""
                ? "no tasks yet"
                : "draft: " + draft
              : "tasks: " + state.tasks.join(", ")}
          </span>
        </div>
        <div
          role="region"
          aria-label="dashboard cards"
          className="flex flex-col gap-1 min-[40ch]:flex-row"
        >
          <div role="region" aria-label="overview card" className={CARD + " min-[40ch]:flex-1"}>
            <span className="text-foreground font-bold">overview</span>
            <span className="text-muted-foreground">{activePanel}</span>
            <span className="text-success">
              {String(state.tasks.length) +
                " task" +
                (state.tasks.length === 1 ? "" : "s") +
                " tracked"}
            </span>
          </div>
          <div role="region" aria-label="activity card" className={CARD + " min-[40ch]:flex-1"}>
            <span className="text-foreground font-bold">activity</span>
            <span className="text-muted-foreground">
              {state.tasks.length === 0 ? "No activity yet." : "added " + state.tasks.at(-1)}
            </span>
            <span className="text-muted-foreground">{"view: " + state.activeTab}</span>
          </div>
        </div>
      </div>
      <div
        role="status"
        aria-label="starter status"
        className="flex flex-col px-1 bg-muted min-[40ch]:flex-row min-[40ch]:gap-2"
      >
        <span className={STATUS_TONE[state.statusKind] + " min-[40ch]:hidden"}>{state.status}</span>
        <span className={STATUS_TONE[state.statusKind] + " hidden min-[40ch]:block"}>
          {"status: " + state.status}
        </span>
        <span className="text-muted-foreground">{"tasks: " + String(state.tasks.length)}</span>
      </div>
    </div>
  );
}
`;

export function starterAppSource(): string {
  return STARTER_APP_SOURCE;
}

export function starterThemeSource(): string {
  // Its own file: a save keeps state only in files that export nothing but components.
  return String.raw`import { componentThemeCss } from "@synthryn/sytui";

/** Semantic color tokens of the starter; every class below (bg-muted, text-primary, ...) reads them. */
export const STARTER_THEME = componentThemeCss({
  "--color-background": "#090b10",
  "--color-foreground": "#f4f7fb",
  "--color-primary": "#56d6c9",
  "--color-primary-foreground": "#090b10",
  "--color-muted": "#121722",
  "--color-muted-foreground": "#9ca8bb",
  "--color-border": "#4b5b75",
  "--color-ring": "#56d6c9",
  "--color-destructive": "#ff6b7a",
  "--color-success": "#57d88a",
});
`;
}

export function starterMainSource(): string {
  return String.raw`import { run } from "@synthryn/sytui";
import { StarterApp } from "./app.js";
import { STARTER_THEME } from "./theme.js";

await run(<StarterApp />, { tailwind: { theme: STARTER_THEME } }).waitUntilExit();
`;
}

export function starterConfigSource(): string {
  return String.raw`import { defineConfig } from "@synthryn/sytui";

// Project settings, loaded automatically by run(). Precedence per setting: the
// options passed to run(), then SYTUI_LOG / SYTUI_PROFILE / SYTUI_RENDERER / SYTUI_LOCALE,
// then this file.
export default defineConfig({
  logging: { level: "off" }, // "error" | "warn" | "info" | "debug" | "trace", optional file
  profile: { enabled: false, budgetMs: 16, overlayKey: "f12" },
  strictUtilities: false, // true fails on unsupported utility classes
  renderer: "auto", // "kitty" | "cell" to force a backend
  // colorDepth: "truecolor", // outranks NO_COLOR
  // colorScheme: "auto", // "dark" | "light" to stop following the terminal
  // mouse: "auto", // "capture" | "passthrough"
  // locale: "en-US", // the terminal's locale when unset
});
`;
}

export function starterTestSource(): string {
  return String.raw`import assert from "node:assert/strict";
import test from "node:test";
import { expectUsable, render } from "@synthryn/sytui/testing";
import { StarterApp } from "./app.js";
import { STARTER_THEME } from "./theme.js";

test("starter stays polished and interactive at wide and narrow viewports", async () => {
  const app = await render(<StarterApp />, {
    columns: 80,
    rows: 24,
    tailwind: { theme: STARTER_THEME },
  });
  const { user, getByRole, frame } = app;
  try {
    assert.ok(getByRole("status", { name: "starter status" }));
    assert.ok(getByRole("textbox", { name: "task name input" }));
    assert.match(frame(), /sytui \/ starter/u);
    // Every control can be reached, shows its focus and keeps its label whole.
    await expectUsable(app);

    await user.press(getByRole("tab", { name: "activity" }));
    assert.match(frame(), /viewing activity/u);

    await user.press(getByRole("tab", { name: "overview" }));
    await user.keyboard("{ArrowRight}");
    assert.match(frame(), /viewing activity/u);

    for (const [columns, rows] of [
      [120, 24],
      [40, 18],
      [20, 18],
    ] as const) {
      await user.resize(columns, rows);
      assert.ok(getByRole("textbox", { name: "task name input" }));
      await user.press(getByRole("tab", { name: "overview" }));
      await user.keyboard("{ArrowRight}");
      assert.match(frame(), /viewing activity/u);
      assert.ok(getByRole("tab", { name: "activity" }));
      if (columns === 20) assert.match(frame(), /left\/right tabs/u);
    }
    // The form checks need the whole composer on screen; the narrow loop leaves an 18-row terminal.
    await user.resize(80, 40);

    await user.press(getByRole("textbox", { name: "task name input" }));
    await user.type("Ada");
    await user.press(getByRole("button", { name: "add task" }));
    assert.match(frame(), /added Ada/u);
    assert.match(frame(), /tasks: Ada/u);

    await user.press(getByRole("textbox", { name: "task name input" }));
    await user.keyboard("{Escape}");
    assert.match(frame(), /cancelled/u);

    await user.press(getByRole("textbox", { name: "task name input" }));
    await user.type("Grace");
    await user.press(getByRole("button", { name: "add task" }));
    assert.match(frame(), /added Grace/u);

    await user.press(getByRole("button", { name: "add task" }));
    assert.ok(getByRole("status", { name: "task name error" }));
    assert.match(frame(), /starter task name is required/u);
  } finally {
    await app.unmount();
  }
});
`;
}

export function starterBunSmokeSource(): string {
  return String.raw`import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { run } from "@synthryn/sytui";
import { StarterApp } from "./app.js";
import { STARTER_THEME } from "./theme.js";

test("starter renders and exits through run() under Bun", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let printed = "";
  output.on("data", (chunk) => {
    printed += String(chunk);
  });
  const handle = run(<StarterApp />, {
    tailwind: { theme: STARTER_THEME },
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
  // Without a terminal, the last frame is printed once, when the app exits.
  handle.exit();
  const receipt = await handle.waitUntilExit();
  assert.equal(receipt.outcome, "closed");
  assert.ok(receipt.framesWritten > 0);
  assert.ok(printed.trim().length > 0);
});
`;
}

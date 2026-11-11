import { createElement, Profiler } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { componentThemeCss } from "sytui";
import { render, type RenderResult } from "sytui/testing";
import { createAgentConsoleModel } from "../src/index.ts";
import {
  MAX_PENDING_STREAM_BYTES,
  STREAM_OVERFLOW_MARKER,
  TRANSCRIPT_MAX_ENTRIES,
  type AgentConsoleModel,
} from "../src/model.ts";
import { AgentStream } from "../src/components.tsx";
import manifestFile from "../sytui.manifest.json" with { type: "json" };

const VIEWPORTS = Object.freeze([
  Object.freeze({ columns: 20, rows: 16 }),
  Object.freeze({ columns: 40, rows: 16 }),
  Object.freeze({ columns: 80, rows: 24 }),
  Object.freeze({ columns: 120, rows: 32 }),
]);

const LEGEND = [
  "open palette or dialog",
  "close overlay or cancel note",
  "move selection",
  "jump selection",
  "focus run note",
  "save run note",
] as const;

interface Mounted {
  readonly model: AgentConsoleModel;
  readonly rendered: RenderResult;
}

const mounted: Mounted[] = [];

/** Mount the console through `sytui/testing`; `afterEach` checks the legacy bridge stayed unused. */
async function mountConsole(
  model: AgentConsoleModel = createAgentConsoleModel(),
  viewport: { readonly columns: number; readonly rows: number } = { columns: 80, rows: 32 },
): Promise<RenderResult> {
  const rendered = await render(model.element, {
    ...viewport,
    tailwind: { theme: componentThemeCss() },
  });
  mounted.push({ model, rendered });
  return rendered;
}

afterEach(async () => {
  for (const { model, rendered } of mounted.splice(0)) {
    expect(rendered.legacyUsage()).toEqual({
      bridgeMounts: 0,
      bridgeUpdates: 0,
      rootFallbacks: 0,
      styleProps: 0,
      byComponent: {},
    });
    await rendered.unmount();
    model.dispose();
  }
});

const jobsRow = (rendered: RenderResult, job: string) =>
  rendered.screen.getByRole("row", { name: new RegExp(`^${job}`, "u") });

describe("agent console consumer", () => {
  it("keeps the packed surface on public SyTUI roots", () => {
    expect(manifestFile.publicImports).toEqual(["@sytui/react", "sytui", "sytui/testing"]);
  });

  it("normalizes one-byte and burst stream delivery to the same entries", () => {
    const oneByte = createAgentConsoleModel();
    for (const character of "first\nsecond\npartial") oneByte.appendStreamChunk(character);
    oneByte.flushStream();

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk("first\nsecond\npartial");
    burst.flushStream();

    expect(oneByte.transcript.snapshot.entries).toEqual(
      burst.transcript.snapshot.entries,
    );
    expect(oneByte.store.getState().status).toBe("streaming");
    oneByte.dispose();
    burst.dispose();
  });

  it("classifies streamed patch rows as diff transcript state", () => {
    const model = createAgentConsoleModel();
    model.appendStreamChunk("@@ -1 +1 @@\n-old\n+new\n");

    expect(model.transcript.snapshot.entries.slice(-3)).toMatchObject([
      { content: "@@ -1 +1 @@", kind: "diff" },
      { content: "-old", kind: "diff" },
      { content: "+new", kind: "diff" },
    ]);
    model.dispose();
  });

  it("marks oversized newline-free lines for one-byte and burst delivery", async () => {
    const oversized = "x".repeat(MAX_PENDING_STREAM_BYTES * 4);
    const oneByte = createAgentConsoleModel();
    for (const character of oversized) oneByte.appendStreamChunk(character);
    oneByte.flushStream();

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk(oversized);
    burst.flushStream();

    expect(oneByte.transcript.snapshot.entries).toEqual(
      burst.transcript.snapshot.entries,
    );
    const marker = oneByte.transcript.snapshot.entries.at(-1);
    expect(marker).toMatchObject({
      content: STREAM_OVERFLOW_MARKER,
      kind: "plain",
      role: "error",
    });
    expect(oneByte.transcript.snapshot.entries).toHaveLength(3);
    expect(oneByte.transcript.snapshot.bytes).toBeLessThanOrEqual(
      oneByte.transcript.snapshot.maxBytes,
    );
    expect(burst.transcript.snapshot.bytes).toBeLessThanOrEqual(
      burst.transcript.snapshot.maxBytes,
    );
    const rendered = await mountConsole(oneByte, { columns: 120, rows: 32 });
    expect(rendered.frame()).toContain(STREAM_OVERFLOW_MARKER);

    oneByte.appendStreamChunk("recovered\n");
    burst.appendStreamChunk("recovered\n");
    expect(oneByte.transcript.snapshot.entries.at(-1)?.content).toBe("recovered");
    expect(burst.transcript.snapshot.entries.at(-1)?.content).toBe("recovered");
    oneByte.dispose();
    burst.dispose();
  });

  it("consumes an oversized line once and preserves the following line", () => {
    const chunk = `${"x".repeat(MAX_PENDING_STREAM_BYTES * 2)}\nrecovered\n`;
    const oneByte = createAgentConsoleModel();
    for (const character of chunk) oneByte.appendStreamChunk(character);

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk(chunk);

    expect(oneByte.transcript.snapshot.entries).toEqual(
      burst.transcript.snapshot.entries,
    );
    expect(oneByte.transcript.snapshot.entries.at(-2)).toMatchObject({
      content: STREAM_OVERFLOW_MARKER,
      kind: "plain",
      role: "error",
    });
    expect(oneByte.transcript.snapshot.entries.at(-1)).toMatchObject({
      content: "recovered",
      role: "assistant",
    });
    oneByte.dispose();
    burst.dispose();
  });

  it("resets an overflow receipt at flush and replacement boundaries", () => {
    const model = createAgentConsoleModel();
    const oversized = "x".repeat(MAX_PENDING_STREAM_BYTES + 1);

    model.appendStreamChunk(oversized);
    expect(
      model.transcript.snapshot.entries.filter(
        (entry) => entry.content === STREAM_OVERFLOW_MARKER,
      ),
    ).toHaveLength(1);

    model.flushStream();
    model.flushStream();
    expect(
      model.transcript.snapshot.entries.filter(
        (entry) => entry.content === STREAM_OVERFLOW_MARKER,
      ),
    ).toHaveLength(1);

    model.appendStreamChunk("replacement");
    model.flushStream();
    model.appendStreamChunk("next\n");

    expect(model.transcript.snapshot.entries.slice(-2)).toMatchObject([
      { content: "replacement", role: "assistant" },
      { content: "next", role: "assistant" },
    ]);
    expect(
      model.transcript.snapshot.entries.filter(
        (entry) => entry.content === STREAM_OVERFLOW_MARKER,
      ),
    ).toHaveLength(1);
    model.dispose();
  });

  it("counts a surrogate pair split across chunks once", () => {
    const oneByte = createAgentConsoleModel();
    oneByte.appendStreamChunk("prefix\ud83d");
    oneByte.appendStreamChunk("\ude00tail\n");

    const burst = createAgentConsoleModel();
    burst.appendStreamChunk("prefix\u{1F600}tail\n");

    expect(oneByte.transcript.snapshot.entries).toEqual(
      burst.transcript.snapshot.entries,
    );
    expect(oneByte.transcript.snapshot.entries.at(-1)?.content).toBe(
      "prefix\u{1F600}tail",
    );
    oneByte.dispose();
    burst.dispose();
  });

  it("disposes the transcript with the model and rejects post-dispose appends", () => {
    const model = createAgentConsoleModel();
    let notifications = 0;
    let sourceNotifications = 0;
    model.transcript.subscribe(() => {
      notifications += 1;
    });
    model.store.subscribe(() => {
      sourceNotifications += 1;
    });
    const beforeDispose = model.transcript.snapshot;

    model.dispose();

    const append = model.transcript.append([
      { id: "after-dispose", content: "discarded", kind: "plain", role: "assistant" },
    ]);
    expect(append).toBe(false);
    expect(model.transcript.snapshot).toBe(beforeDispose);
    expect(notifications).toBe(0);
    expect(sourceNotifications).toBe(0);

    const oversizedAppend = model.transcript.append([
      {
        id: "after-dispose-oversized",
        content: "x".repeat(16 * 1024 * 1024),
        kind: "plain",
        role: "assistant",
      },
    ]);
    expect(oversizedAppend).toBe(false);
    expect(model.transcript.snapshot).toBe(beforeDispose);
  });

  it("disposes pending and overflowing stream state without publishing a tail", () => {
    const model = createAgentConsoleModel();
    model.appendStreamChunk("pending");
    model.appendStreamChunk("x".repeat(MAX_PENDING_STREAM_BYTES + 1));
    const beforeDispose = model.transcript.snapshot;

    model.dispose();
    model.flushStream();
    model.appendStreamChunk("discarded\n");

    expect(model.transcript.snapshot).toBe(beforeDispose);
    expect(model.transcript.snapshot.entries.at(-1)).toMatchObject({
      content: STREAM_OVERFLOW_MARKER,
      role: "error",
    });
  });

  it("notifies the store once per action", () => {
    const model = createAgentConsoleModel();
    let notifications = 0;
    const remove = model.store.subscribe(() => {
      notifications += 1;
    });

    model.actions.selectJob(103);

    expect(model.store.getState().selectedJob).toBe(103);
    expect(notifications).toBe(1);
    remove();
    model.dispose();
  });

  it("keeps a 10k logical transcript bounded in the rendered tree", async () => {
    const model = createAgentConsoleModel();
    const lines = Array.from({ length: 10_000 }, (_, index) => `event ${index}\n`).join("");
    model.appendStreamChunk(lines);
    model.flushStream();

    expect(model.transcript.snapshot.entries).toHaveLength(10_000);
    const rendered = await mountConsole(model);
    const frame = rendered.frame();
    expect(frame).toMatch(/event 99\d+/u);
    expect(frame).not.toContain("event 0");
    expect(frame.match(/event \d+/gu)?.length).toBeLessThan(10);
    expect(rendered.screen.getByRole("log", { name: "agent transcript" })).toMatchObject({
      role: "log",
      name: "agent transcript",
    });
  });

  it("mounts only the entries that fit the stream's rows", async () => {
    const entries = Array.from({ length: 10_000 }, (_, index) => ({
      id: `e${index}`,
      content: `row ${index}`,
      kind: "plain" as const,
      role: "assistant" as const,
    }));
    const rendered = await render(
      createElement(AgentStream, {
        label: "tail",
        emptyLabel: "none",
        entries,
        trimmed: 0,
        rows: 4,
      }),
      { columns: 40, rows: 8 },
    );
    expect(rendered.frame()).toBe(
      ["9997 older entries omitted", "row 9997", "row 9998", "row 9999"].join("\n"),
    );
    await rendered.unmount();
  });

  it("reports transcript eviction instead of silently losing the stream tail", async () => {
    const model = createAgentConsoleModel();
    const lines = Array.from(
      { length: TRANSCRIPT_MAX_ENTRIES + 32 },
      (_, index) => `event ${index}\n`,
    ).join("");
    model.appendStreamChunk(lines);

    expect(model.store.getState().streamEntries).toBe(TRANSCRIPT_MAX_ENTRIES);
    expect(model.store.getState().streamTrimmed).toBeGreaterThan(0);
    const rendered = await mountConsole(model);
    expect(rendered.frame()).toContain("older entries omitted");
  });

  it("coalesces a burst into far fewer renders than store notifications", async () => {
    const model = createAgentConsoleModel();
    let commits = 0;
    const rendered = await render(
      createElement(
        Profiler,
        {
          id: "console",
          onRender: () => {
            commits += 1;
          },
        },
        model.element,
      ),
      { columns: 80, rows: 32, tailwind: { theme: componentThemeCss() } },
    );
    mounted.push({ model, rendered });
    let notifications = 0;
    const removeNotifications = model.store.subscribe(() => {
      notifications += 1;
    });
    const before = commits;
    const lines = Array.from(
      { length: TRANSCRIPT_MAX_ENTRIES * 2 + 17 },
      (_, index) => `burst ${index}\n`,
    ).join("");

    model.appendStreamChunk(lines);
    await rendered.screen.findByText(`burst ${TRANSCRIPT_MAX_ENTRIES * 2 + 16}`);

    const snapshot = model.transcript.snapshot;
    expect(snapshot.entries).toHaveLength(TRANSCRIPT_MAX_ENTRIES);
    expect(snapshot.bytes).toBeLessThanOrEqual(snapshot.maxBytes);
    expect(snapshot.trimmed).toBeGreaterThan(0);
    expect(snapshot.entries.at(-1)?.content).toBe(`burst ${TRANSCRIPT_MAX_ENTRIES * 2 + 16}`);
    expect(model.store.getState().streamEntries).toBe(snapshot.entries.length);
    // One append per 256 completed lines notifies the store, and React renders the burst once.
    expect(notifications).toBeGreaterThan(50);
    expect(commits - before).toBeLessThanOrEqual(2);
    removeNotifications();
  });

  it("keeps a stable public surface across 20, 40, 80, and 120 columns", async () => {
    const rendered = await mountConsole(createAgentConsoleModel(), VIEWPORTS[0]);
    const snapshots: Record<string, string> = {};

    for (const viewport of VIEWPORTS) {
      await rendered.user.resize(viewport.columns, viewport.rows);
      const lines = rendered.frame().split("\n");
      snapshots[`${viewport.columns}x${viewport.rows}`] = lines.slice(0, 4).join("\n");
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(viewport.columns);
      expect(lines.length).toBeLessThanOrEqual(viewport.rows);
      expect(rendered.screen.getByRole("region", { name: "agent output" })).toBeDefined();
      for (const name of LEGEND) {
        expect(rendered.screen.getByRole("listitem", { name })).toMatchObject({ name });
      }
    }

    expect(snapshots).toMatchSnapshot();
  });

  it("uses keyboard and pointer bindings for modal state", async () => {
    const model = createAgentConsoleModel();
    const rendered = await mountConsole(model);
    const { user, screen } = rendered;

    await user.keyboard("{Enter}");
    expect(model.store.getState().paletteOpen).toBe(true);
    expect(screen.getByRole("dialog", { name: "command palette" })).toMatchObject({
      role: "dialog",
      name: "command palette",
    });

    await user.keyboard("{Escape}");
    expect(model.store.getState().paletteOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.press(screen.getByRole("textbox", { name: "run note" }));
    await user.press(screen.getByRole("button", { name: "open command palette" }));
    expect(model.store.getState().paletteOpen).toBe(true);
    expect(screen.getByRole("dialog", { name: "command palette" })).toBeDefined();
    expect(screen.getByRole("searchbox", { name: "command search" })).toBeDefined();

    // Escape clears a typed query first and only then closes the palette.
    await user.type("save");
    expect(model.store.getState().paletteQuery).toBe("save");
    await user.keyboard("{Escape}");
    expect(model.store.getState()).toMatchObject({ paletteOpen: true, paletteQuery: "" });
    await user.keyboard("{Escape}");
    expect(model.store.getState().paletteOpen).toBe(false);

    await user.press(screen.getByRole("button", { name: "open confirmation dialog" }));
    expect(model.store.getState().dialogOpen).toBe(true);
    expect(screen.getByRole("dialog", { name: "confirm run" })).toMatchObject({
      role: "dialog",
      name: "confirm run",
    });
    await user.keyboard("{Escape}");
    expect(model.store.getState().dialogOpen).toBe(false);
  });

  it("keeps table keyboard and pointer selection routed after repeated moves", async () => {
    for (const columns of [20, 80]) {
      const model = createAgentConsoleModel();
      const rendered = await mountConsole(model, { columns, rows: 32 });
      const selected = (): number | null => model.store.getState().selectedJob;

      await rendered.user.press(jobsRow(rendered, "compile"));
      expect(selected()).toBe(101);
      for (const expected of [102, 103, 104]) {
        await rendered.user.keyboard("{ArrowDown}");
        expect(selected()).toBe(expected);
      }
      for (const expected of [103, 102, 101]) {
        await rendered.user.keyboard("{ArrowUp}");
        expect(selected()).toBe(expected);
      }
      await rendered.user.press(jobsRow(rendered, "docs"));
      expect(selected()).toBe(104);
      expect(rendered.screen.getByRole("row", { name: /^docs/u, selected: true })).toBeDefined();
    }
  });

  it("keeps shortcuts complete and expands them around the focused note", async () => {
    const model = createAgentConsoleModel();
    const rendered = await mountConsole(model, { columns: 20, rows: 16 });
    const { screen, user } = rendered;

    expect(screen.getByRole("list", { name: "console shortcuts" })).toMatchObject({
      name: "console shortcuts",
    });
    for (const name of LEGEND) {
      expect(screen.getByRole("listitem", { name })).toMatchObject({ name });
    }
    expect(rendered.frame()).toContain("Esc close overlay");
    expect(rendered.frame()).not.toContain("Escape");

    await user.press(screen.getByRole("textbox", { name: "run note" }));
    expect(rendered.frame()).toContain("Escape");
    expect(rendered.frame()).not.toContain("Esc close overlay");

    await user.type("!");
    await user.press(screen.getByRole("button", { name: "save run note" }));
    expect(model.store.getState()).toMatchObject({
      status: "saved",
      savedNote: "review the latest run!",
    });
    await user.type("?");
    await user.press(screen.getByRole("button", { name: "cancel run note" }));
    expect(model.store.getState()).toMatchObject({
      status: "ready",
      note: "review the latest run!",
    });
    expect(rendered.frame()).toContain("Esc close overlay");
  });

  it("focuses the note with Ctrl+Enter from any control", async () => {
    const model = createAgentConsoleModel();
    const rendered = await mountConsole(model);

    await rendered.user.keyboard("\u001b[13;5u");
    await rendered.user.type("!");

    expect(model.store.getState().note).toBe("review the latest run!");
  });

  it("keeps streamed tails anchored after the transcript receives new lines", async () => {
    const model = createAgentConsoleModel();
    const rendered = await mountConsole(model);

    model.appendStreamChunk("first tail\n");
    model.flushStream();
    await rendered.screen.findByText("first tail");

    model.appendStreamChunk("latest tail\n");
    await rendered.screen.findByText("latest tail");
  });

  it("scrolls the virtualized activity list with the wheel", async () => {
    const rendered = await mountConsole();
    const list = rendered.screen.getByRole("listbox", { name: "activity list" });

    expect(rendered.frame()).toContain("activity 1: worker 0 ready");
    expect(rendered.frame()).not.toContain("activity 15:");
    await rendered.user.scroll(list, 5);
    expect(rendered.frame()).toContain("activity 15:");
    expect(rendered.frame()).not.toContain("activity 1: worker 0 ready");
  });

  it("updates state and the frame for table, palette, and editor commands", async () => {
    const model = createAgentConsoleModel();
    const rendered = await mountConsole(model);
    const { screen, user } = rendered;

    expect(screen.queryByRole("row", { name: /^tests/u, selected: true })).toBeNull();
    await user.press(jobsRow(rendered, "tests"));
    expect(model.store.getState().selectedJob).toBe(102);
    // The selected row is a filled pill, so the selection shows in paint and
    // semantic state rather than in the frame text.
    expect(screen.getByRole("row", { name: /^tests/u, selected: true })).toBeDefined();

    await user.press(screen.getByRole("textbox", { name: "run note" }));
    await user.keyboard("{Ctrl>}s{/Ctrl}");
    expect(model.store.getState().status).toBe("saved");
    await user.keyboard("{Escape}");
    expect(model.store.getState().status).toBe("ready");

    await user.press(screen.getByRole("button", { name: "open command palette" }));
    expect(model.store.getState().paletteOpen).toBe(true);
    await user.press(screen.getByRole("menuitem", { name: "save note" }));
    expect(model.store.getState()).toMatchObject({
      paletteOpen: false,
      paletteQuery: "",
      status: "saved",
    });

    await user.keyboard("{Enter}");
    await user.type("sav");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(model.store.getState()).toMatchObject({ paletteOpen: false, status: "saved" });
  });

  it("filters the palette by the typed query", async () => {
    const rendered = await mountConsole();

    await rendered.user.keyboard("{Enter}");
    expect(rendered.screen.getByRole("menuitem", { name: "open run" })).toBeDefined();
    await rendered.user.type("zzz");
    expect(rendered.frame()).toContain("no matching console commands");
    expect(rendered.screen.queryByRole("menuitem")).toBeNull();
  });

  it("keeps the note isolated from an overflowing stream", async () => {
    const model = createAgentConsoleModel();
    const rendered = await mountConsole(model);

    await rendered.user.press(rendered.screen.getByRole("textbox", { name: "run note" }));
    await rendered.user.type("!");
    model.appendStreamChunk(`${"x".repeat(MAX_PENDING_STREAM_BYTES + 1)}\nrecovered\n`);
    model.flushStream();

    expect(model.transcript.snapshot.entries.slice(-2)).toMatchObject([
      { content: STREAM_OVERFLOW_MARKER, role: "error" },
      { content: "recovered", role: "assistant" },
    ]);
    expect(model.store.getState()).toMatchObject({
      note: "review the latest run!",
      streamTrimmed: 0,
    });
    await rendered.screen.findByText("recovered");
  });

  it("records no legacy catalogue use for the whole console", async () => {
    const rendered = await mountConsole();

    await rendered.user.keyboard("{Enter}");
    await rendered.user.keyboard("{Escape}");
    await rendered.user.press(jobsRow(rendered, "release"));

    expect(rendered.legacyUsage()).toEqual({
      bridgeMounts: 0,
      bridgeUpdates: 0,
      rootFallbacks: 0,
      styleProps: 0,
      byComponent: {},
    });
  });
});

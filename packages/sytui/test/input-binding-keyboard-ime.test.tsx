/** @jsxImportSource @sytui-test/native-jsx */

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { TextInputController } from "../src/controllers/index.ts";
import { type InputInteractionArtifactSnapshot } from "../src/host/index.ts";
import { Fragment } from "@sytui-test/native-jsx/jsx-runtime";
import { artifactsFor } from "./support/artifacts-for.ts";

import { createActionInteractionOptions } from "../src/input-binding.ts";

import type { SytuiCommandInvocation, UIActionContext } from "../src/public-types.ts";
import {
  key,
  emptyArtifacts,
  bridge,
  requireActionCommandHandler,
  requireAsyncKeyHandler,
  requireAsyncTextHandler,
  requireInputHandlers,
} from "./input-binding-keyboard-support.tsx";
import { omitUndefined } from "../src/runtime/optional.ts";

describe("public input keyboard bridge", () => {
  it("absorbs bounded IME commits that exceed the controller text limit", () => {
    const controller = new TextInputController({ maxLength: 2 });
    const artifacts = artifactsFor(
      <input
        id={17n}
        semantics={{ name: "bounded composition input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onText = requireInputHandlers(
      createActionInteractionOptions(
        undefined,
        undefined,
        undefined,
        [{ nodeId: 17n, controller }],
        () => artifacts,
        () => 17n,
      ),
    ).onText;

    expect(
      onText({
        composition: "end",
        compositionCursor: 8,
        routeGeneration: "1",
        text: "too long",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot).toMatchObject({ value: "", composition: null });
  });

  it("routes a native final IME commit without a separate composition start", () => {
    const controller = new TextInputController({ value: "base" });
    const artifacts = artifactsFor(
      <input
        id={14n}
        semantics={{ name: "native composition input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const options = createActionInteractionOptions(
      undefined,
      undefined,
      undefined,
      [{ nodeId: 14n, controller }],
      () => artifacts,
      () => 14n,
    );
    const onText = requireInputHandlers(options).onText;

    expect(
      onText({
        composition: "end",
        compositionCursor: 2,
        routeGeneration: "1",
        text: "日本",
        type: "text",
      }),
    ).toBe(true);
    expect(controller.snapshot).toMatchObject({ value: "base日本", composition: null });
  });

  it("preserves Kitty shifted characters and treats empty text as a key event", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={6n}
        semantics={{ name: "layout input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onKey = bridge({ nodeId: 6n, controller }, artifacts);

    expect(onKey({ ...key("&"), baseLayoutKey: "1" })).toBe(true);
    expect(onKey({ ...key("a", ["shift"]), shiftedKey: "A", baseLayoutKey: "a" })).toBe(true);
    expect(onKey({ ...key("left"), text: "" })).toBe(true);
    expect(controller.snapshot.value).toBe("&A");
  });

  it("rejects Kitty super and hyper shortcuts instead of treating them as plain keys", () => {
    const controller = new TextInputController();
    const artifacts = artifactsFor(
      <input
        id={15n}
        semantics={{ name: "extended modifier input", role: "textbox" }}
        style={{ interaction: { focusable: true } }}
      />,
    );
    const onKey = bridge({ nodeId: 15n, controller }, artifacts);

    expect(onKey({ ...key("a", ["super"]) })).toBe(false);
    expect(onKey({ ...key("a", ["hyper"]) })).toBe(false);
    expect(controller.snapshot.value).toBe("");
  });

  it("pins associated Kitty text to the key-event focus across an async focus change", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const artifacts = artifactsFor(
      <Fragment>
        <input
          id={7n}
          semantics={{ name: "first input", role: "textbox" }}
          style={{ interaction: { focusable: true } }}
        />
        <input
          id={8n}
          semantics={{ name: "second input", role: "textbox" }}
          style={{ interaction: { focusable: true } }}
        />
      </Fragment>,
    );
    let focusedNodeId = 7n;
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const options = createActionInteractionOptions(
      {
        onKeyAsync: () => {
          entered.resolve();
          focusedNodeId = 8n;
          return resume.promise.then(() => false);
        },
        onTextAsync: () => Promise.resolve(false),
      },
      undefined,
      undefined,
      [
        { nodeId: 7n, controller: first },
        { nodeId: 8n, controller: second },
      ],
      () => artifacts,
      () => focusedNodeId,
    );
    const event = { ...key("x"), text: "x" };
    const pending = requireAsyncKeyHandler(options)(event);
    await entered.promise;
    resume.resolve();
    expect(await pending).toBe(false);
    expect(
      await requireAsyncTextHandler(options)({
        type: "text",
        text: "x",
        routeGeneration: "1",
        sourceKeyEvent: event,
      }),
    ).toBe(true);
    expect(first.snapshot.value).toBe("x");
    expect(second.snapshot.value).toBe("");
  });

  it("projects complete keyboard and pointer route details to action handlers", async () => {
    const contexts: UIActionContext[] = [];
    const invocations: SytuiCommandInvocation[] = [];
    const options = createActionInteractionOptions(
      {
        onCommand: (invocation) => {
          invocations.push(invocation);
        },
      },
      {
        probe: (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => null,
      () => null,
    );
    const onCommandAsync = requireActionCommandHandler(options);

    await onCommandAsync(
      omitUndefined({
        actionId: "7",
        arguments: {},
        button: undefined,
        commandId: "probe",
        gesture: undefined,
        inputRoute: "keyboard",
        key: "k",
        modifiers: ["control"],
        sequence: [{ key: "k", modifiers: ["control"] }],
        targetId: 1n,
      }),
    );
    await onCommandAsync({
      actionId: "8",
      arguments: {},
      button: "secondary",
      commandId: "probe",
      gesture: "context",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: 0,
        modifiers: ["shift"],
        phase: "press",
        column: 12,
        row: 3,
      },
      targetId: 1n,
    });
    await onCommandAsync({
      actionId: "9",
      arguments: {},
      button: "primary",
      commandId: "probe",
      gesture: "drag",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 2,
        deltaRow: -1,
        modifiers: ["control", "meta"],
        phase: "move",
        column: 14,
        row: 2,
      },
      targetId: 1n,
    });
    await onCommandAsync({
      actionId: "10",
      arguments: {},
      button: null,
      commandId: "probe",
      gesture: "scroll",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: -3,
        modifiers: ["alt"],
        phase: "wheel",
        column: 14,
        row: 2,
      },
      targetId: 1n,
    });

    expect(contexts).toEqual([
      {
        actionId: "7",
        commandId: "probe",
        inputRoute: "keyboard",
        key: "k",
        modifiers: ["control"],
        nodeId: "1",
        sequence: [{ key: "k", modifiers: ["control"] }],
      },
      {
        actionId: "8",
        button: "secondary",
        commandId: "probe",
        gesture: "context",
        inputRoute: "pointer",
        nodeId: "1",
        pointer: {
          dx: 0,
          dy: 0,
          modifiers: ["shift"],
          phase: "press",
          x: 12,
          y: 3,
        },
      },
      {
        actionId: "9",
        button: "primary",
        commandId: "probe",
        gesture: "drag",
        inputRoute: "pointer",
        nodeId: "1",
        pointer: {
          dx: 2,
          dy: -1,
          modifiers: ["control", "meta"],
          phase: "move",
          x: 14,
          y: 2,
        },
      },
      {
        actionId: "10",
        button: null,
        commandId: "probe",
        gesture: "scroll",
        inputRoute: "pointer",
        nodeId: "1",
        pointer: {
          axis: "vertical",
          deltaColumn: 0,
          deltaRow: -3,
          dx: 0,
          dy: -3,
          modifiers: ["alt"],
          phase: "wheel",
          wheel: {
            axis: "vertical",
            delta: -3,
            deltaColumn: 0,
            deltaRow: -3,
            direction: "up",
          },
          x: 14,
          y: 2,
        },
      },
    ]);
    expect(invocations).toHaveLength(4);
    expect(invocations[3]?.pointer).toEqual({
      axis: "vertical",
      column: 14,
      deltaColumn: 0,
      deltaRow: -3,
      modifiers: ["alt"],
      phase: "wheel",
      row: 2,
    });
  });

  it("captures the pointer target before an async observer can replace artifacts", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const contexts: UIActionContext[] = [];
    let artifacts: InputInteractionArtifactSnapshot = emptyArtifacts([
      { actionId: 7n, commandId: "probe", nodeId: 7n, semanticCommandId: "probe" },
    ]);
    const options = createActionInteractionOptions(
      {
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      },
      {
        probe: (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => artifacts,
      () => null,
    );
    const onCommandAsync = requireActionCommandHandler(options);
    const pending = onCommandAsync({
      actionId: null,
      arguments: {},
      button: "primary",
      commandId: "probe",
      gesture: "activate",
      inputRoute: "pointer",
      pointer: {
        deltaColumn: 0,
        deltaRow: 0,
        modifiers: [],
        phase: "release",
        column: 2,
        row: 1,
      },
      targetId: 7n,
    });
    await entered.promise;
    artifacts = emptyArtifacts([
      { actionId: 8n, commandId: "probe", nodeId: 8n, semanticCommandId: "replacement" },
    ]);
    release.resolve();

    await expect(pending).resolves.toBeUndefined();
    expect(contexts).toEqual([
      expect.objectContaining({ actionId: "7", commandId: "probe", nodeId: "7" }),
    ]);
  });

  it("rejects a mismatched focused-component command target on keyboard routes", async () => {
    const artifacts = {
      ...emptyArtifacts([
        { actionId: 7n, commandId: "probe", nodeId: 1n, semanticCommandId: "probe" },
      ]),
      bindings: [
        {
          actionId: 7n,
          id: "probe",
          keyboardRoutes: [{ keys: [{ key: "k" }] }],
          source: "focused-component" as const,
          targetId: 1n,
          title: "probe",
        },
      ],
    };
    const contexts: UIActionContext[] = [];
    const options = createActionInteractionOptions(
      undefined,
      {
        probe: (context) => {
          contexts.push(context);
        },
      },
      undefined,
      [],
      () => artifacts,
      () => 1n,
    );

    await requireActionCommandHandler(options)({
      actionId: "8",
      arguments: {},
      commandId: "probe",
      inputRoute: "keyboard",
      targetId: 1n,
    });

    expect(contexts).toHaveLength(0);
  });

  it("logs a command without a handler and goes on", async () => {
    const invocation = {
      actionId: "9",
      arguments: {},
      commandId: "document.save",
      inputRoute: "keyboard" as const,
      key: "s",
      modifiers: ["control"] as const,
      sequence: [{ key: "s", modifiers: ["control"] as const }],
      targetId: 1n,
    };
    const run = (policy?: "allow-unmanaged") =>
      requireActionCommandHandler(
        createActionInteractionOptions(
          undefined,
          {},
          policy,
          [],
          () => null,
          () => null,
        ),
      )(invocation);
    const directory = mkdtempSync(join(tmpdir(), "sytui-handler-"));
    const file = join(directory, "log");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    try {
      await run("allow-unmanaged");
      expect(existsSync(file)).toBe(false);
      await run();
      expect(readFileSync(file, "utf8")).toContain("sytui.action.handler-missing");
      expect(readFileSync(file, "utf8")).toContain("document.save");
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true });
    }
  });

  it("treats input.focus on an uncontrolled input as handled under strict policy", async () => {
    const options = createActionInteractionOptions(
      undefined,
      {},
      undefined,
      [],
      () => null,
      () => null,
    );
    await expect(
      requireActionCommandHandler(options)(
        omitUndefined({
          actionId: "10",
          arguments: {},
          button: undefined,
          commandId: "input.focus",
          gesture: undefined,
          inputRoute: "pointer" as const,
          modifiers: [],
          targetId: 1n,
        }),
      ),
    ).resolves.toBeUndefined();
  });
});

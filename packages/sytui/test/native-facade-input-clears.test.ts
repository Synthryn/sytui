import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import {
  createNativeSession,
  InputInteractionHost,
  type NativeSessionHandle,
  type NativeAppliedCommit,
} from "../src/host/index.ts";
import { decodeSliceMutationBatch } from "../src/jsx/index.ts";
import { directSource, nativeOutputReceipt } from "./native-facade-fixtures.ts";
import { FakeNativeSession, overlayNodes } from "./native-facade-fake-session.ts";
import { createNativeFacadeBridge } from "../src/native-facade.ts";
import type { NativeRootCommit } from "../src/native-root.ts";

const viewport = { columns: 20, rows: 4 };
const NATIVE_RUNTIME_SUPPORTED = /^2[2-4]\./u.test(process.versions.node);

/** One cell is 8 x 16 px in the direct path's length units. */
const FIXED_INPUT = "w-[64px] h-[48px]";

function inputIn(overlayClass: string, inputClass: string): (value: string) => ReactNode {
  return (value) =>
    createElement(
      "view",
      null,
      createElement("text", { key: "background" }, "background"),
      createElement(
        "overlay",
        { layer: "modal", className: overlayClass },
        createElement("view", {
          key: "backdrop",
          stacking: "backdrop",
          className: "absolute inset-0",
        }),
        createElement("input", { key: "in", id: "in", value, className: inputClass }),
      ),
    );
}

function publishArtifacts(interaction: InputInteractionHost, commit: NativeRootCommit): void {
  if (commit.phase !== "committed" || commit.artifacts === undefined) return;
  const result = interaction.replaceArtifacts(commit.artifacts);
  if (!result.ok) throw new Error(result.error.code);
}

async function nativeInputUpdate(
  initial: string,
  next: string,
  scene: (value: string) => ReactNode,
): Promise<{
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly screenText: string;
}> {
  const direct = directSource({ current: null }, scene(initial), viewport);
  await direct.ready;
  const sessions: NativeSessionHandle[] = [];
  const writes: Uint8Array[] = [];
  const commits: NativeAppliedCommit[] = [];
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  // The host publishes every committed frame's artifacts to its interaction host.
  const rootCommitSource = {
    ...direct.rootCommitSource,
    subscribe: (listener: Parameters<typeof direct.rootCommitSource.subscribe>[0]) =>
      direct.rootCommitSource.subscribe((commit) => {
        publishArtifacts(interaction, commit);
        listener(commit);
      }),
  };
  const bridge = createNativeFacadeBridge({
    ...direct,
    rootCommitSource,
    viewport,
    interaction,
    profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, osc8: false },
    inputIngressHost: { attachNativeInputIngress: () => () => undefined },
    sessionFactory: () => {
      const session = createNativeSession({ headless: true });
      sessions.push(session);
      return session;
    },
    onAcceptedAppliedCommit: (commit) => {
      if (commit !== null) commits.push(commit);
    },
    onOutput: (bytes) => {
      writes.push(new Uint8Array(bytes));
      return nativeOutputReceipt(bytes, writes.length);
    },
  });
  let bytes: Uint8Array;
  let screenText: string;
  try {
    await bridge.start();
    expect(writes.map((chunk) => new TextDecoder().decode(chunk)).join("")).toContain("\u001b[");
    const initialWriteCount = writes.length;
    direct.commit(scene(next));
    await bridge.whenIdle();
    expect(writes.length).toBeGreaterThan(initialWriteCount);
    const last = writes.at(-1);
    if (last === undefined) throw new Error("native input update did not publish output");
    bytes = last;
    // Native frame spans load lazily from the session, so read them before disposal.
    const frame = commits.at(-1)?.nativeFrame;
    if (frame === undefined) throw new Error("accepted native input frame is missing");
    screenText = frame.spans
      .toSorted((left, right) => left.row - right.row || left.column - right.column)
      .map((span) => span.text)
      .join("");
  } finally {
    await bridge.dispose();
  }
  expect(sessions).toHaveLength(1);
  expect(sessions[0]?.isDisposed()).toBe(true);
  return { bytes, text: new TextDecoder().decode(bytes), screenText };
}

function expectNoTerminalResets(text: string): void {
  const escape = String.fromCodePoint(0x1b);
  expect(text).not.toContain(`${escape}[2J`);
  expect(text).not.toContain(`${escape}[3J`);
  expect(text).not.toContain(`${escape}[?1049h`);
  expect(text).not.toContain(`${escape}[?1049l`);
}

describe("native facade input overlay clearing", () => {
  it.each([
    { name: "fixed", overlay: "w-full h-[48px]", input: FIXED_INPUT },
    { name: "full-width", overlay: "w-full h-[48px]", input: "w-full h-[16px]" },
    { name: "fraction", overlay: "w-full h-[48px]", input: "flex-1 h-[16px]" },
  ])(
    "keeps a $name single-line input edit incremental with the overlay plan re-admitted",
    async ({ overlay, input }) => {
      const scene = inputIn(overlay, input);
      const fixture = directSource({ current: null }, scene(""), viewport);
      const session = new FakeNativeSession();
      session.placedNodes = () => overlayNodes(fixture.source);
      const bridge = createNativeFacadeBridge({
        ...fixture,
        viewport,
        sessionFactory: () => session,
      });

      await fixture.ready;
      await bridge.start();
      fixture.commit(scene("a"));
      await bridge.whenIdle();

      // The edit changes the tree, so the direct path re-issues the overlay plan after it.
      expect(session.contexts.length).toBeGreaterThan(0);
      for (const context of session.contexts) expect(context.fullFrame).not.toBe(true);
      const planned = session.contexts.filter((context) => context.overlays !== undefined);
      expect(planned.length).toBeGreaterThanOrEqual(2);
      expect(planned.at(-1)?.overlays).toEqual(planned[0]?.overlays);
      const operations = session.commits.flatMap(
        (commit) => decodeSliceMutationBatch(commit).operations,
      );
      expect(operations).toContainEqual(expect.objectContaining({ kind: "set-text", text: "a" }));
      await bridge.dispose();
    },
  );

  it.skipIf(!NATIVE_RUNTIME_SUPPORTED)(
    "keeps a real native output patch free of terminal clears",
    async () => {
      const patch = await nativeInputUpdate("", "a", inputIn("w-full h-[48px]", "flex-1 h-[48px]"));
      expect(patch.screenText).toContain("a");
      expectNoTerminalResets(patch.text);
      expect(patch.bytes.byteLength).toBeLessThan(2048);
    },
  );

  it.each([
    {
      name: "intrinsic input",
      initial: "x",
      next: "xy",
      scene: (value: string): ReactNode =>
        createElement("view", null, createElement("input", { id: "in", value })),
    },
    {
      name: "wide Unicode input",
      initial: "a",
      next: "界",
      scene: (value: string): ReactNode =>
        createElement("view", null, createElement("input", { id: "in", value })),
    },
    {
      name: "nested containing geometry",
      initial: "a",
      next: "bc",
      scene: (value: string): ReactNode =>
        createElement(
          "view",
          null,
          createElement(
            "view",
            { className: "w-full h-[48px]" },
            createElement("input", { id: "in", value, className: FIXED_INPUT }),
          ),
        ),
    },
    {
      name: "fraction sibling flow",
      initial: "a",
      next: "bc",
      scene: (value: string): ReactNode =>
        createElement(
          "view",
          null,
          createElement(
            "view",
            { className: "flex-row w-full h-[48px]" },
            createElement("input", { id: "in", value, className: "flex-1 h-[48px]" }),
            createElement("input", { id: "stable", value: "stable", className: "flex-1 h-[48px]" }),
          ),
        ),
    },
  ])("publishes fresh $name geometry without terminal resets", async ({ initial, next, scene }) => {
    const patch = await nativeInputUpdate(initial, next, scene);
    expect(patch.screenText).toContain(next);
    expectNoTerminalResets(patch.text);
    // The changed rows are re-emitted whole because this headless profile cannot position the cursor.
    expect(patch.bytes.byteLength).toBeLessThan(4096);
  });

  it("publishes a multiline geometry change through one final output", async () => {
    const patch = await nativeInputUpdate("a", "a\nb", (value) =>
      createElement(
        "view",
        null,
        createElement("input", {
          id: "in",
          value,
          multiline: true,
          className: "w-[64px] h-[64px]",
        }),
      ),
    );
    expect(patch.screenText).toContain("b");
    expect(patch.bytes.byteLength).toBeLessThan(2048);
  });
});

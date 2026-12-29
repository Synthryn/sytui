import { UNAVAILABLE_TERMINAL_PROGRESS } from "../src/terminal-services/progress.ts";
import { UNAVAILABLE_NOTIFY } from "../src/terminal-services/notify.ts";
import { UNAVAILABLE_PROGRAM_STATUS_SUPPORT } from "../src/terminal-services/program-status.ts";
import { UNAVAILABLE_TERMINAL_TITLE } from "../src/terminal-services/title.ts";
import { UNAVAILABLE_WRITE_SEQUENCE } from "../src/terminal-services/write-sequence.ts";
import { UNAVAILABLE_TERMINAL_COLORS } from "../src/terminal-services/terminal-colors.ts";
import { describe, expect, it } from "vitest";

import type {
  SytuiApp,
  SytuiAppSnapshot,
  SytuiCapabilityInspection,
  SytuiCloseReport,
  SytuiInteraction,
  SytuiInteractionDispatchResult,
  SytuiInputBinding,
  SytuiRunReceipt,
  SytuiStepReceipt,
} from "../src/index.ts";
import { bindInputBindingLifecycle } from "../src/input-binding-lifecycle.ts";
import {
  createClipboardBindingLifecycle,
  registerClipboardBindingLifecycle,
} from "../src/input-clipboard.ts";
import { UNAVAILABLE_CLIPBOARD } from "../src/terminal-services/clipboard.ts";
import type { SytuiInputEvent } from "../src/public-types.ts";

const capabilities: SytuiCapabilityInspection = {
  snapshot: {
    route: "test",
    routeGeneration: "0",
    epoch: "0",
    records: [],
    evidence: [],
    quarantinedObservations: 0,
  },
  pointer: {
    feature: "mouse",
    state: "unknown",
    contactPolicy: "single-primary",
    record: {
      feature: "mouse",
      state: "unknown",
      route: "test",
      routeGeneration: "0",
      epoch: "0",
      source: "environment",
      observedAt: "0",
      recognition: "unknown",
      modeState: "unknown",
      immediatePeer: null,
      presentationObservation: false,
      conflict: false,
      contactPolicy: "single-primary",
    },
  },
  get: () => ({
    feature: "unknown",
    state: "unknown",
    route: "test",
    routeGeneration: "0",
    epoch: "0",
    source: "environment",
    observedAt: "0",
    recognition: "unknown",
    modeState: "unknown",
    immediatePeer: null,
    presentationObservation: false,
    conflict: false,
    contactPolicy: null,
  }),
  supports: () => false,
  subscribe: () => () => undefined,
};

interface Harness {
  readonly app: SytuiApp<null>;
  readonly interactionOptions: object;
  readonly calls: { close: number; run: number; unsubscribe: number };
  readonly failCleanup: { value: boolean };
}

function dispatchEvent(event: SytuiInputEvent): SytuiInteractionDispatchResult {
  return {
    ok: true,
    value: {
      command: null,
      event,
      handled: false,
      keyboard: null,
      pointer: null,
      route: "ignored",
      targetId: null,
      terminalFocused: false,
      viewport: null,
    },
  };
}

function createHarness(): Harness {
  const calls = { close: 0, run: 0, unsubscribe: 0 };
  const failCleanup = { value: true };
  const controller = {
    snapshot: { focused: false },
    dispatch: () => ({ ok: true as const, value: undefined }),
    subscribe: () => () => {
      calls.unsubscribe += 1;
      if (failCleanup.value) throw new Error("controller unsubscribe failed");
    },
  };
  const binding: SytuiInputBinding = {
    nodeId: 1n,
    controller,
    clipboard: { capability: {} },
  };
  const lifecycle = createClipboardBindingLifecycle(() => [binding]);
  const interactionOptions = {};
  registerClipboardBindingLifecycle(interactionOptions, lifecycle);

  const snapshot: SytuiAppSnapshot = {
    frameId: null,
    framesWritten: 0,
    inputEvents: 0,
    state: "closed",
  };
  const interaction: SytuiInteraction = {
    artifacts: null,
    snapshot: { focusedNodeId: null, terminalFocused: false, viewport: null },
    dispatch: dispatchEvent,
    dispatchAsync: (event) => Promise.resolve(dispatchEvent(event)),
    dispatchBatchAsync: (events) => Promise.resolve(events.map(dispatchEvent)),
    focus: () => ({ ok: true, value: null }),
    focusOnPublish: () => undefined,
  };
  const closeReport: SytuiCloseReport = {
    finishedAtMs: null,
    issues: [],
    outcome: "closed",
    startedAtMs: null,
    steps: [],
  };
  const runReceipt: SytuiRunReceipt = {
    close: closeReport,
    error: null,
    framesWritten: 0,
    inputEvents: 0,
    outcome: "closed",
    signal: null,
    steps: 0,
  };
  const stepReceipt: SytuiStepReceipt = {
    events: [],
    input: { error: null, events: [], outcome: "eof" },
    output: null,
    outcome: "eof",
  };
  const close = (): Promise<SytuiCloseReport> => {
    calls.close += 1;
    return Promise.resolve(closeReport);
  };
  const app: SytuiApp<null> = {
    snapshot,
    interaction,
    keymap: null,
    setKeymap: () => undefined,
    capabilities,
    notify: UNAVAILABLE_NOTIFY,
    terminalTitle: UNAVAILABLE_TERMINAL_TITLE,
    writeSequence: UNAVAILABLE_WRITE_SEQUENCE,
    terminalProgress: UNAVAILABLE_TERMINAL_PROGRESS,
    programStatusSupport: UNAVAILABLE_PROGRAM_STATUS_SUPPORT,
    terminalColors: UNAVAILABLE_TERMINAL_COLORS,
    clipboard: {
      ...UNAVAILABLE_CLIPBOARD,
      write: () =>
        Promise.resolve({
          ok: false as const,
          code: "SYTUI_CLIPBOARD_UNAVAILABLE" as const,
          message: "test app has no terminal",
        }),
    },
    styleEnvironment: {},
    lastError: null,
    start: () => Promise.resolve(snapshot),
    step: () => Promise.resolve(stepReceipt),
    run: () => {
      calls.run += 1;
      return Promise.resolve(runReceipt);
    },
    close,
    invalidate: () => Promise.resolve(null),
    suspend: () => undefined,
    repaint: () => undefined,
    withTerminal: async (work) => work(),
    setMouseReporting: () => undefined,
    whenIdle: () => Promise.resolve(),
    dispose: close,
  };
  return { app, calls, failCleanup, interactionOptions };
}

describe("input binding lifecycle cleanup", () => {
  it("attempts app close when binding cleanup fails and retries the failed disposer", async () => {
    const harness = createHarness();
    const app = bindInputBindingLifecycle(harness.app, harness.interactionOptions);

    await expect(app.close()).rejects.toBeInstanceOf(AggregateError);
    expect(harness.calls).toEqual({ close: 1, run: 0, unsubscribe: 1 });

    harness.failCleanup.value = false;
    await expect(app.dispose()).resolves.toMatchObject({ outcome: "closed" });
    expect(harness.calls).toEqual({ close: 2, run: 0, unsubscribe: 2 });
    await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(harness.calls).toEqual({ close: 3, run: 0, unsubscribe: 2 });
  });

  it("attempts app close after a run even when binding cleanup fails", async () => {
    const harness = createHarness();
    const app = bindInputBindingLifecycle(harness.app, harness.interactionOptions);

    await expect(app.run()).rejects.toBeInstanceOf(AggregateError);
    expect(harness.calls).toEqual({ close: 1, run: 1, unsubscribe: 1 });

    harness.failCleanup.value = false;
    await expect(app.run()).resolves.toMatchObject({ outcome: "closed" });
    expect(harness.calls).toEqual({ close: 1, run: 2, unsubscribe: 2 });
  });
});

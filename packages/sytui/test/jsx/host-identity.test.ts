import { describe, expect, it } from "vitest";

import { DEFAULT_THEME, type MotionCompilation, type StyleTheme } from "../../src/core/index.ts";

import {
  componentIdentityFor,
  createElement,
  createViewportElement,
  jsx,
  resolveViewportElement,
  resolveViewportTree,
} from "../../src/jsx/elements.ts";
import { retainElementUnmount } from "../../src/jsx/element-lifecycle.ts";
import { HostIdentityReconciler, type HostIdentityError } from "../../src/jsx/host-identity.ts";
import { hostStylesFor } from "../../src/jsx/host-values.ts";
import {
  inputControllerMetadataFor,
  retainInputControllerMetadata,
} from "../../src/jsx/input-controller.ts";
import { SLICE_MAX_RECORDS, type SliceHandle } from "../../src/jsx/mutation-slice.ts";
import { decodeSliceMutationCommit } from "../../src/jsx/host-identity-commit.ts";
import type { UIElement } from "../../src/jsx/types.ts";

function keyedText(key: string, text: string): UIElement {
  return createElement("text", { text }, undefined, key);
}

function unkeyedText(text: string): UIElement {
  return createElement("text", { text });
}

function rootWith(children: readonly UIElement[]): UIElement {
  return createElement("view", {}, children);
}

function animatedOpacity(opacity: number, withMotion = true): UIElement {
  return rootWith([
    createElement(
      "text",
      {
        ...(withMotion ? { className: "transition-opacity duration-200" } : {}),
        style: { paint: { opacity } },
        text: "motion",
      },
      undefined,
      "motion",
    ),
  ]);
}

function requiredStartIntent(
  intent: ReturnType<HostIdentityReconciler["reconcile"]>["motionIntents"][number] | undefined,
) {
  if (intent?.kind !== "start") throw new Error("expected a staged start intent");
  return intent;
}

function lifecycleMotionArtifact(policy: "full" | "reduced" = "full"): MotionCompilation {
  return {
    policy,
    transitions: [
      {
        properties: [
          {
            id: 140,
            name: "opacity",
            mode: "interpolated",
            valueKind: "fixed-point",
            invalidation: "paint",
          },
        ],
        timing: {
          durationMs: 200,
          delayMs: 0,
          easing: "linear",
          cubicBezier: null,
          steps: null,
          repeat: 1,
          infinite: false,
          fill: "none",
          direction: "normal",
          playState: "running",
        },
        status: "enabled",
        diagnostics: [],
      },
    ],
    keyframes: [],
    animations: [],
    diagnostics: [],
  };
}

function lifecycleOpacity(opacity: number, lifecycleMotion = true): UIElement {
  return rootWith([
    createElement(
      "text",
      {
        className: "transition-opacity duration-200",
        style: { paint: { opacity } },
        ...(lifecycleMotion
          ? {
              lifecycleMotion: {
                enter: { paint: { opacity: 0 } },
                exit: { paint: { opacity: 0 } },
              },
            }
          : {}),
        text: "motion",
      },
      undefined,
      "motion",
    ),
  ]);
}

function requiredElement(elements: readonly UIElement[], index: number): UIElement {
  const element = elements[index];
  if (element === undefined) throw new Error("responsive sibling is missing");
  return element;
}

function requiredHandle(handles: ReadonlyMap<string, SliceHandle>, identity: string): SliceHandle {
  const handle = handles.get(identity);
  if (handle === undefined) throw new Error("lifecycle handle is missing");
  return handle;
}

const denseNativeStyle = Object.freeze({
  layout: Object.freeze({
    direction: "column" as const,
    width: Object.freeze({ kind: "auto" as const }),
    height: Object.freeze({ kind: "auto" as const }),
    gap: 0,
    padding: 0,
    overflow: "visible" as const,
    overflowX: "visible" as const,
    overflowY: "visible" as const,
    scrollbarWidth: 0,
  }),
  paint: Object.freeze({
    foreground: "default",
    background: "default",
    emphasis: Object.freeze([]),
  }),
  interaction: Object.freeze({ disabled: false, focusable: false, pointerEvents: "auto" as const }),
});

function denseTree(childCount: number): UIElement {
  return createElement(
    "view",
    { style: denseNativeStyle },
    Array.from({ length: childCount }, (_, index) =>
      createElement("view", { style: denseNativeStyle }, undefined, `dense-${index}`),
    ),
  );
}

const First = (_props: Readonly<object>): UIElement => createElement("text", { text: "first" });
const Second = (_props: Readonly<object>): UIElement => createElement("text", { text: "second" });
const ResponsiveText = (props: Readonly<{ readonly text: string }>): UIElement =>
  createViewportElement(({ viewport }) =>
    createElement("text", { text: `${props.text}:${String(viewport.columns)}` }),
  );

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) throw new Error("expected an Error lifecycle failure");
  return error.message;
}

function cleanupAttempt(attempts: { value: number }): void {
  attempts.value += 1;
  if (attempts.value === 1) throw new Error("cleanup failed");
}

function reenterOnSecondError(
  count: { value: number },
  attempted: { value: boolean },
  failures: unknown[],
  action: () => void,
): void {
  count.value += 1;
  if (count.value !== 2 || attempted.value) return;
  attempted.value = true;
  try {
    action();
  } catch (cause: unknown) {
    failures.push(cause);
  }
}

function failThenDispose(attempts: { value: number }, dispose: () => void): void {
  attempts.value += 1;
  if (attempts.value === 1) throw new Error("cleanup failed");
  dispose();
}

describe("host identity reconciliation", () => {
  it("normalizes public text children before native append", () => {
    const reconciler = new HostIdentityReconciler({ session: 13n });
    const first = reconciler.reconcile(
      jsx("view", { children: [jsx("text", { children: "run" }, "status")] }),
    );
    const textCreation = first.batch.operations.find(
      (operation) => operation.kind === "create-text",
    );
    const appends = first.batch.operations.filter((operation) => operation.kind === "append");
    const textHandle = first.handles.get("root/key:status");

    expect(textCreation).toMatchObject({ kind: "create-text", text: "run" });
    expect(appends).toHaveLength(1);
    expect(appends[0]).toMatchObject({ child: textHandle, parent: first.handles.get("root") });

    const updated = reconciler.reconcile(
      jsx("view", { children: [jsx("text", { children: "stop" }, "status")] }),
    );
    expect(updated.handles.get("root/key:status")).toEqual(textHandle);
    expect(updated.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-text", text: "stop" })]),
    );
    expect(updated.batch.operations.some((operation) => operation.kind === "create-text")).toBe(
      false,
    );
    expect(updated.batch.operations.some((operation) => operation.kind === "append")).toBe(false);
    expect(updated.batch.operations.map((operation) => operation.kind)).toEqual([
      "set-text",
      "commit",
    ]);

    const replacement = reconciler.reconcile(
      jsx("view", { children: [jsx("view", { children: "replacement" }, "status")] }),
    );
    expect(replacement.handles.get("root/key:status")).not.toEqual(textHandle);
    expect(replacement.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "create-view" })]),
    );
  });

  it("keeps keyed handles through reorder while leaving keys out of bytes", () => {
    const reconciler = new HostIdentityReconciler({ session: 7n });
    const first = reconciler.reconcile(
      rootWith([keyedText("first", "A"), keyedText("second", "B")]),
    );
    const firstHandle = first.handles.get("root/key:first");
    const secondHandle = first.handles.get("root/key:second");
    expect(firstHandle).toBeDefined();
    expect(secondHandle).toBeDefined();

    const reordered = reconciler.reconcile(
      rootWith([keyedText("second", "B"), keyedText("first", "A")]),
    );
    expect(reordered.handles.get("root/key:second")).toEqual(secondHandle);
    expect(reordered.handles.get("root/key:first")).toEqual(firstHandle);
    // One move suffices to swap two siblings: the first child goes to the tail.
    expect(reordered.batch.operations).toEqual([
      { kind: "append", parent: first.handles.get("root"), child: firstHandle },
      { kind: "commit", transaction: 2n },
    ]);
    expect(new TextDecoder().decode(reordered.encoded)).not.toContain("first");
    expect(new TextDecoder().decode(reordered.encoded)).not.toContain("second");
  });

  it("retains keyed viewport identity across resize and sibling reorder", () => {
    const first = [
      jsx(ResponsiveText, { text: "first" }, "first"),
      jsx(ResponsiveText, { text: "second" }, "second"),
    ];
    const resolveRoot = (children: readonly UIElement[], columns: number): UIElement =>
      rootWith(
        children.map((child) => resolveViewportElement(child, { viewport: { columns, rows: 4 } })),
      );
    const firstElement = requiredElement(first, 0);
    const secondElement = requiredElement(first, 1);
    const resolved = resolveViewportElement(firstElement, {
      viewport: { columns: 20, rows: 4 },
    });
    const secondResolved = resolveViewportElement(secondElement, {
      viewport: { columns: 20, rows: 4 },
    });

    expect(resolved.key).toBe("first");
    expect(secondResolved.key).toBe("second");
    expect(componentIdentityFor(resolved)).toBe(ResponsiveText);
    expect(componentIdentityFor(secondResolved)).toBe(ResponsiveText);

    const reconciler = new HostIdentityReconciler({ session: 17n });
    const narrow = reconciler.reconcile(resolveRoot(first, 20));
    const firstHandle = narrow.handles.get("root/key:first");
    const secondHandle = narrow.handles.get("root/key:second");
    expect(firstHandle).toBeDefined();
    expect(secondHandle).toBeDefined();

    const wide = reconciler.reconcile(resolveRoot(first.toReversed(), 40));
    expect(wide.handles.get("root/key:first")).toEqual(firstHandle);
    expect(wide.handles.get("root/key:second")).toEqual(secondHandle);
    const encoded = new TextDecoder().decode(wide.encoded);
    expect(encoded).toContain("first:40");
    expect(encoded).toContain("second:40");
  });

  it("replaces a keyed node when its host kind changes", () => {
    const reconciler = new HostIdentityReconciler();
    const first = reconciler.reconcile(rootWith([keyedText("stable", "A")]));
    const previous = first.handles.get("root/key:stable");
    expect(previous).toBeDefined();

    const replacement = reconciler.reconcile(
      createElement("view", {}, [createElement("view", {}, undefined, "stable")]),
    );
    const next = replacement.handles.get("root/key:stable");
    expect(next).toBeDefined();
    expect(next).not.toEqual(previous);
    expect(replacement.batch.operations.some((operation) => operation.kind === "create-view")).toBe(
      true,
    );
  });

  it("emits text and callback-token mutations without serializing component keys", () => {
    const reconciler = new HostIdentityReconciler();
    const element = rootWith([keyedText("action", "before")]);
    const first = reconciler.reconcile(element, new Map([["root/key:action", 11n]]));
    const firstHandle = first.handles.get("root/key:action");
    expect(first.batch.operations.some((operation) => operation.kind === "callback-token")).toBe(
      true,
    );

    const second = reconciler.reconcile(
      rootWith([keyedText("action", "after")]),
      new Map([["root/key:action", 12n]]),
    );
    expect(second.handles.get("root/key:action")).toEqual(firstHandle);
    expect(second.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "set-text", text: "after" }),
        expect.objectContaining({ kind: "callback-token", token: 12n }),
      ]),
    );
    expect(new TextDecoder().decode(second.encoded)).not.toContain("action");
  });

  it("replaces a retained native target when its callback token is removed", () => {
    const reconciler = new HostIdentityReconciler({ session: 23n });
    const first = reconciler.reconcile(
      rootWith([keyedText("action", "stable")]),
      new Map([["root/key:action", 7n]]),
    );
    const previous = first.handles.get("root/key:action");
    const root = first.handles.get("root");
    expect(previous).toBeDefined();
    expect(root).toBeDefined();

    const removed = reconciler.reconcile(rootWith([keyedText("action", "stable")]));
    const next = removed.handles.get("root/key:action");

    expect(next).toBeDefined();
    expect(next).not.toEqual(previous);
    expect(removed.batch.operations).toEqual([
      { kind: "delete", handle: previous },
      { kind: "create-text", handle: next, parent: root, text: "stable" },
      { kind: "append", parent: root, child: next },
      { kind: "commit", transaction: 2n },
    ]);
    expect(removed.batch.operations.some((operation) => operation.kind === "callback-token")).toBe(
      false,
    );
  });

  it("detaches retained children before replacing a callback-owning parent", () => {
    const reconciler = new HostIdentityReconciler({ session: 24n });
    const child = keyedText("child", "stable");
    const rootElement = rootWith([createElement("view", {}, [child], "branch")]);
    const first = reconciler.reconcile(rootElement, new Map([["root/key:branch", 7n]]));
    const previousBranch = first.handles.get("root/key:branch");
    const previousChild = first.handles.get("root/key:branch/key:child");
    const root = first.handles.get("root");
    expect(previousBranch).toBeDefined();
    expect(previousChild).toBeDefined();
    expect(root).toBeDefined();

    const removed = reconciler.reconcile(rootElement);
    const nextBranch = removed.handles.get("root/key:branch");

    expect(nextBranch).toBeDefined();
    expect(nextBranch).not.toEqual(previousBranch);
    expect(removed.handles.get("root/key:branch/key:child")).toEqual(previousChild);
    expect(removed.batch.operations).toEqual([
      { kind: "remove", parent: previousBranch, child: previousChild },
      { kind: "delete", handle: previousBranch },
      { kind: "create-view", handle: nextBranch, parent: root },
      { kind: "append", parent: root, child: nextBranch },
      { kind: "append", parent: nextBranch, child: previousChild },
      { kind: "commit", transaction: 2n },
    ]);
  });

  it("retires a callback target without logical cleanup or lifecycle replacement", () => {
    const lifecycle: string[] = [];
    let cleanupCount = 0;
    const Component = (): UIElement => {
      const element = createElement("text", { text: "stable" });
      return retainElementUnmount(element, () => {
        cleanupCount += 1;
      });
    };
    const renderRoot = (): UIElement => rootWith([jsx(Component, undefined, "action")]);
    const reconciler = new HostIdentityReconciler({
      lifecycle: {
        onMount: (event) => lifecycle.push(`mount:${event.identity}`),
        onUpdate: (event) => lifecycle.push(`update:${event.identity}`),
        onUnmount: (event) => lifecycle.push(`unmount:${event.identity}`),
        onReplace: (event) => lifecycle.push(`replace:${event.identity}`),
      },
    });

    const first = reconciler.reconcile(renderRoot(), new Map([["root/key:action", 7n]]));
    const previous = first.handles.get("root/key:action");
    const second = reconciler.reconcile(renderRoot());

    expect(second.handles.get("root/key:action")).not.toEqual(previous);
    expect(lifecycle).toEqual(["mount:root/key:action", "update:root/key:action"]);
    expect(cleanupCount).toBe(0);

    reconciler.dispose();
    expect(lifecycle).toContain("unmount:root/key:action");
    expect(cleanupCount).toBe(1);
  });

  it("preserves focused input projection while retiring its callback target", () => {
    const input = createElement(
      "input",
      {
        text: "focused",
        style: { interaction: { focusable: true } },
      },
      undefined,
      "field",
    );
    const root = rootWith([input]);
    const reconciler = new HostIdentityReconciler({ session: 25n });
    const first = reconciler.reconcile(root, new Map([["root/key:field", 7n]]));
    const previous = first.handles.get("root/key:field");
    const second = reconciler.reconcile(root);
    const next = second.handles.get("root/key:field");

    expect(next).not.toEqual(previous);
    expect(second.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style", name: "focusable" })]),
    );
    expect(second.batch.operations.some((operation) => operation.kind === "callback-token")).toBe(
      false,
    );
  });

  it("emits scalar properties and flattened style deltas", () => {
    const reconciler = new HostIdentityReconciler();
    const first = reconciler.reconcile(
      rootWith([
        createElement(
          "view",
          {
            enabled: true,
            count: 2n,
            style: {
              layout: { direction: "row", gap: 2 },
              paint: { foreground: "accent" },
            },
          },
          undefined,
          "styled",
        ),
      ]),
    );
    const handle = first.handles.get("root/key:styled");
    expect(handle).toBeDefined();
    expect(first.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "set-property", name: "enabled" }),
        expect.objectContaining({
          kind: "set-property",
          name: "count",
          value: { kind: "integer", value: 2n },
        }),
        expect.objectContaining({
          kind: "set-style",
          name: "direction",
          value: { kind: "text", value: "row" },
        }),
        expect.objectContaining({
          kind: "set-style",
          name: "gap",
          value: { kind: "integer", value: 2n },
        }),
        expect.objectContaining({
          kind: "set-style",
          name: "foreground",
          value: { kind: "text", value: "dark-accent" },
        }),
      ]),
    );

    const second = reconciler.reconcile(
      rootWith([
        createElement(
          "view",
          { enabled: false, style: { layout: { direction: "column" } } },
          undefined,
          "styled",
        ),
      ]),
    );
    expect(second.handles.get("root/key:styled")).toEqual(handle);
    expect(second.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-property",
          name: "enabled",
          value: { kind: "bool", value: false },
        }),
        expect.objectContaining({ kind: "remove-style", name: "gap" }),
        expect.objectContaining({ kind: "remove-style", name: "foreground" }),
      ]),
    );
  });

  it("admits canonical justify layout values at the host boundary", () => {
    const element = createElement("view", { style: { layout: { justify: "center" } } });

    expect(hostStylesFor(element)).toEqual(
      new Map([["justify", { kind: "text", value: "center" }]]),
    );
    const invalid = createElement("view", { style: { layout: { unknown: "center" } } });
    expect(() => hostStylesFor(invalid)).toThrowError(
      expect.objectContaining<Partial<HostIdentityError>>({ code: "host-identity-invalid" }),
    );
  });

  it("retains resolved theme paint and invalidates it when terminal color changes", () => {
    const environment: { noColor: boolean } = { noColor: false };
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "host-style-theme",
      tokens: { ...DEFAULT_THEME.tokens, brand: "red" },
    };
    const reconciler = new HostIdentityReconciler({ theme, styleEnvironment: environment });
    const element = rootWith([
      createElement("text", { className: "bg-brand", text: "themed" }, undefined, "themed"),
    ]);

    const first = reconciler.reconcile(element);
    expect(first.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "background",
          value: { kind: "text", value: "red" },
        }),
      ]),
    );
    const second = reconciler.reconcile(element);
    expect(second.batch.operations).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style" })]),
    );
    expect(reconciler.styleCacheSize).toBe(2);

    environment.noColor = true;
    const monochrome = reconciler.reconcile(element);
    expect(monochrome.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "background",
          value: { kind: "text", value: "default" },
        }),
      ]),
    );
  });

  it("submits complete class lists as one Rust style operation", () => {
    const reconciler = new HostIdentityReconciler({ styleRuntime: "rust" });
    const first = reconciler.reconcile(
      rootWith([createElement("text", { className: "row gap-2 bg-red", text: "runtime" })]),
    );
    const classOperations = first.batch.operations.filter(
      (operation) => operation.kind === "set-style-classes",
    );
    expect(classOperations).toEqual([
      expect.objectContaining({ kind: "set-style-classes", source: "row gap-2 bg-red" }),
    ]);
    expect(first.batch.operations.some((operation) => operation.kind === "set-style")).toBe(false);

    const second = reconciler.reconcile(
      rootWith([createElement("text", { className: "col gap-2 bg-red", text: "runtime" })]),
    );
    expect(second.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "set-style-classes", source: "col gap-2 bg-red" }),
      ]),
    );
    expect(
      second.batch.operations.filter((operation) => operation.kind === "set-style-classes"),
    ).toHaveLength(1);
  });

  it("replaces retained motion artifacts without carrying stale state", () => {
    const artifact = {
      policy: "full" as const,
      transitions: [],
      keyframes: [],
      animations: [],
      diagnostics: [],
    };
    const reconciler = new HostIdentityReconciler({
      styleRuntime: "rust",
      motionAuthoring: {
        compile: () => artifact,
      },
    });
    const first = reconciler.reconcile(
      rootWith([
        createElement(
          "text",
          { className: "transition-opacity duration-200 ease-out", text: "motion" },
          undefined,
          "motion",
        ),
      ]),
    );
    expect(reconciler.motionFor("root/key:motion")).toBe(artifact);
    expect(first.batch.operations.some((operation) => operation.kind === "set-style-classes")).toBe(
      false,
    );

    reconciler.reconcile(
      rootWith([
        createElement("text", { className: "bg-red", text: "static" }, undefined, "motion"),
      ]),
    );
    expect(reconciler.motionFor("root/key:motion")).toBeNull();
    expect(reconciler.dispose().motionIntents).toEqual([]);
  });

  it("stages start and cancel intents without running native motion", () => {
    const artifact = {
      policy: "full" as const,
      transitions: [
        {
          properties: [
            {
              id: 140,
              name: "opacity",
              mode: "interpolated" as const,
              valueKind: "fixed-point",
              invalidation: "paint",
            },
          ],
          timing: {
            durationMs: 200,
            delayMs: 0,
            easing: "linear",
            cubicBezier: null,
            steps: null,
            repeat: 1,
            infinite: false,
            fill: "none",
            direction: "normal",
            playState: "running",
          },
          status: "enabled" as const,
          diagnostics: [],
        },
      ],
      keyframes: [],
      animations: [],
      diagnostics: [],
    };
    const reconciler = new HostIdentityReconciler({
      motionAuthoring: { compile: () => artifact },
      transactionAllocator: (() => {
        let next = 1n;
        return { allocate: () => next++ };
      })(),
    });
    expect(reconciler.reconcile(animatedOpacity(0)).motionIntents).toEqual([]);
    const start = requiredStartIntent(reconciler.reconcile(animatedOpacity(1)).motionIntents[0]);
    expect(start).toMatchObject({ kind: "start", identity: "root/key:motion", motion: artifact });
    expect(start.from.get("opacity")).toEqual({ kind: "integer", value: 0n });
    expect(start.to.get("opacity")).toEqual({ kind: "integer", value: 255n });

    const cancelled = reconciler.reconcile(animatedOpacity(1, false));
    expect(cancelled.motionIntents).toEqual([
      expect.objectContaining({ kind: "cancel", identity: "root/key:motion" }),
    ]);
    expect(cancelled.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "opacity",
          value: { kind: "integer", value: 255n },
        }),
      ]),
    );
  });

  it("retains lifecycle exits as tombstones until native playback settles", () => {
    const reconciler = new HostIdentityReconciler({
      motionAuthoring: { compile: () => lifecycleMotionArtifact() },
      transactionAllocator: (() => {
        let next = 1n;
        return { allocate: () => next++ };
      })(),
    });

    const first = reconciler.reconcile(lifecycleOpacity(1));
    const identity = "root/key:motion";
    const handle = requiredHandle(first.handles, identity);
    expect(first.motionIntents).toEqual([
      expect.objectContaining({ kind: "start", lifecycle: "enter", identity }),
    ]);

    const removed = reconciler.reconcile(rootWith([]));
    expect(removed.batch.operations.some((operation) => operation.kind === "delete")).toBe(false);
    expect(removed.handles.has(identity)).toBe(false);
    expect(removed.motionIntents).toEqual([
      expect.objectContaining({ kind: "start", lifecycle: "exit", identity }),
    ]);
    expect(reconciler.handleFor(identity)).toBeNull();

    expect(reconciler.settleLifecycleMotion({ identity, handle })).toBe(true);
    const completed = reconciler.reconcile(rootWith([]));
    expect(completed.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "delete", handle })]),
    );
    expect(reconciler.snapshot().has(identity)).toBe(false);
  });

  it("cancels an exit tombstone when the keyed element reappears", () => {
    const reconciler = new HostIdentityReconciler({
      motionAuthoring: { compile: () => lifecycleMotionArtifact() },
      transactionAllocator: (() => {
        let next = 1n;
        return { allocate: () => next++ };
      })(),
    });
    const first = reconciler.reconcile(lifecycleOpacity(1));
    const identity = "root/key:motion";
    const handle = requiredHandle(first.handles, identity);
    reconciler.reconcile(rootWith([]));

    const returned = reconciler.reconcile(lifecycleOpacity(1));
    expect(returned.handles.get(identity)).toEqual(handle);
    expect(returned.batch.operations.some((operation) => operation.kind === "delete")).toBe(false);
    expect(returned.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "opacity",
          value: { kind: "integer", value: 255n },
        }),
      ]),
    );
    expect(returned.motionIntents).toEqual([
      expect.objectContaining({ kind: "cancel", identity, handle }),
    ]);
    expect(reconciler.settleLifecycleMotion({ identity, handle })).toBe(false);
  });

  it("keeps an obsolete replacement cancel from targeting the new generation", () => {
    const reconciler = new HostIdentityReconciler({
      motionAuthoring: { compile: () => lifecycleMotionArtifact() },
      transactionAllocator: (() => {
        let next = 1n;
        return { allocate: () => next++ };
      })(),
    });
    const first = reconciler.reconcile(lifecycleOpacity(1));
    const identity = "root/key:motion";
    const oldHandle = requiredHandle(first.handles, identity);
    const replacement = reconciler.reconcile(
      rootWith([
        createElement(
          "view",
          {
            className: "transition-opacity duration-200",
            style: { paint: { opacity: 1 } },
            lifecycleMotion: {
              enter: { paint: { opacity: 0 } },
              exit: { paint: { opacity: 0 } },
            },
          },
          undefined,
          "motion",
        ),
      ]),
    );
    const newHandle = requiredHandle(replacement.handles, identity);

    expect(newHandle).not.toEqual(oldHandle);
    expect(replacement.motionIntents).toEqual([
      expect.objectContaining({ kind: "start", lifecycle: "enter", handle: newHandle }),
      expect.objectContaining({ kind: "cancel", handle: oldHandle }),
    ]);
  });

  it("cleans up exits immediately under reduced motion", () => {
    const reconciler = new HostIdentityReconciler({
      styleEnvironment: { reducedMotion: true },
      motionAuthoring: { compile: () => lifecycleMotionArtifact("reduced") },
      transactionAllocator: { allocate: () => 1n },
    });
    reconciler.reconcile(lifecycleOpacity(1));
    const removed = reconciler.reconcile(rootWith([]));
    expect(removed.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "delete" })]),
    );
    expect(removed.motionIntents).toEqual([]);
  });

  it("cancels retained motion when the next declaration disables it without a style change", () => {
    const enabled: MotionCompilation = {
      policy: "full" as const,
      transitions: [
        {
          properties: [
            {
              id: 140,
              name: "opacity",
              mode: "interpolated" as const,
              valueKind: "fixed-point",
              invalidation: "paint",
            },
          ],
          timing: {
            durationMs: 200,
            delayMs: 0,
            easing: "linear",
            cubicBezier: null,
            steps: null,
            repeat: 1,
            infinite: false,
            fill: "none",
            direction: "normal",
            playState: "running",
          },
          status: "enabled" as const,
          diagnostics: [],
        },
      ],
      keyframes: [],
      animations: [],
      diagnostics: [],
    };
    const disabled: MotionCompilation = { ...enabled, transitions: [] };
    const artifacts = [enabled, disabled];
    let artifactIndex = 0;
    const reconciler = new HostIdentityReconciler({
      motionAuthoring: { compile: () => artifacts[artifactIndex++] },
      transactionAllocator: (() => {
        let next = 1n;
        return { allocate: () => next++ };
      })(),
    });
    reconciler.reconcile(animatedOpacity(0));

    const next = rootWith([
      createElement(
        "text",
        {
          className: "transition-none",
          style: { paint: { opacity: 0 } },
          text: "motion",
        },
        undefined,
        "motion",
      ),
    ]);
    const result = reconciler.reconcile(next);
    expect(result.motionIntents).toEqual([
      expect.objectContaining({ kind: "cancel", identity: "root/key:motion" }),
    ]);
    expect(result.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "opacity",
          value: { kind: "integer", value: 0n },
        }),
      ]),
    );
  });

  it("keeps non-background predicate classes on the compatibility path", () => {
    const reconciler = new HostIdentityReconciler({ styleRuntime: "rust" });
    const result = reconciler.reconcile(
      rootWith([createElement("text", { className: "hover:bold", text: "runtime" })]),
    );
    expect(
      result.batch.operations.some((operation) => operation.kind === "set-style-classes"),
    ).toBe(false);
  });

  it("does not emit a fill for an inactive conditional background", () => {
    const reconciler = new HostIdentityReconciler({ styleRuntime: "rust" });
    const result = reconciler.reconcile(
      rootWith([createElement("text", { className: "focus:bg-default", text: "runtime" })]),
    );
    expect(result.batch.operations).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style", name: "background" })]),
    );
    expect(
      result.batch.operations.some((operation) => operation.kind === "set-style-classes"),
    ).toBe(false);
  });

  it("submits the bounded monochrome variant family as raw Rust classes", () => {
    const reconciler = new HostIdentityReconciler({ styleRuntime: "rust" });
    const result = reconciler.reconcile(
      rootWith([
        createElement("text", {
          className: "bold mono:bg-default",
          text: "runtime",
        }),
      ]),
    );

    expect(result.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style-classes",
          source: "bold mono:bg-default",
        }),
      ]),
    );
    expect(result.batch.operations).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style", name: "background" })]),
    );
  });

  it("keeps configured theme and environment classes on the compatibility path", () => {
    const reconciler = new HostIdentityReconciler({
      styleRuntime: "rust",
      theme: DEFAULT_THEME,
      styleEnvironment: { noColor: true, ascii: true },
    });
    const result = reconciler.reconcile(
      rootWith([createElement("text", { className: "bg-red", text: "runtime" })]),
    );
    expect(
      result.batch.operations.some((operation) => operation.kind === "set-style-classes"),
    ).toBe(false);
    expect(result.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "background",
          value: { kind: "text", value: "default" },
        }),
      ]),
    );
  });

  it("keeps a dense native tree within the atomic mutation record limit", () => {
    const result = new HostIdentityReconciler().reconcile(denseTree(300));

    expect(result.handles).toHaveLength(301);
    expect(result.batch.operations.length).toBeLessThanOrEqual(SLICE_MAX_RECORDS);
    expect(
      result.batch.operations.filter((operation) => operation.kind === "set-style"),
    ).toHaveLength(0);
    const appends = result.batch.operations.filter((operation) => operation.kind === "append");
    expect(appends).toHaveLength(300);
    const rootHandle = result.handles.get("root");
    expect(rootHandle).toBeDefined();
    const expectedAppends = [...result.handles.entries()]
      .filter(([identity]) => identity !== "root")
      .map(([, child]) => ({ kind: "append" as const, parent: rootHandle, child }));
    expect(appends).toEqual(expect.arrayContaining(expectedAppends));
    expect(result.batch.operations.at(-1)?.kind).toBe("commit");
  });

  it("refreshes immutable subtree styles after a terminal environment round trip", () => {
    const environment: { noColor: boolean } = { noColor: false };
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "host-style-round-trip",
      tokens: { ...DEFAULT_THEME.tokens, brand: "red" },
    };
    const reconciler = new HostIdentityReconciler({ theme, styleEnvironment: environment });
    const element = rootWith([
      createElement("text", { className: "bg-brand", text: "round-trip" }, undefined, "themed"),
    ]);

    reconciler.reconcile(element);
    environment.noColor = true;
    const monochrome = reconciler.reconcile(element);
    expect(monochrome.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "background",
          value: { kind: "text", value: "default" },
        }),
      ]),
    );

    environment.noColor = false;
    const restored = reconciler.reconcile(element);
    expect(restored.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "background",
          value: { kind: "text", value: "red" },
        }),
      ]),
    );
  });

  it("does not publish identity or allocation changes when encoding rejects a batch", () => {
    const reconciler = new HostIdentityReconciler();
    const initial = reconciler.reconcile(rootWith([keyedText("stable", "ok")]));
    const before = reconciler.snapshot();
    expect(() =>
      reconciler.reconcile(rootWith([createElement("view", { metadata: "x".repeat(65_537) })])),
    ).toThrow("batch");
    expect(reconciler.snapshot()).toEqual(before);

    const next = reconciler.reconcile(rootWith([keyedText("stable", "updated")]));
    expect(next.handles.get("root/key:stable")).toEqual(initial.handles.get("root/key:stable"));
    expect(next.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-text", text: "updated" })]),
    );
  });

  it("submits a dense tree over the wire record limit as one logical commit", () => {
    const reconciler = new HostIdentityReconciler();
    const result = reconciler.reconcile(denseTree(5_000));
    expect(result.batch.operations.length).toBeGreaterThan(SLICE_MAX_RECORDS);
    expect(result.handles).toHaveLength(5_001);
    expect(decodeSliceMutationCommit(result.encoded)).toEqual(result.batch);
    const next = reconciler.reconcile(denseTree(5_000));
    expect(next.handles).toEqual(result.handles);
    expect(next.batch.operations).toEqual([{ kind: "commit", transaction: 2n }]);
  });

  it("emits delete and ordered insertion while preserving keyed handles", () => {
    const reconciler = new HostIdentityReconciler({ session: 9n });
    const first = reconciler.reconcile(rootWith([keyedText("a", "A"), keyedText("b", "B")]));
    const handleA = first.handles.get("root/key:a");
    const handleB = first.handles.get("root/key:b");

    const inserted = reconciler.reconcile(
      rootWith([keyedText("new", "N"), keyedText("a", "A"), keyedText("b", "B")]),
    );
    expect(inserted.handles.get("root/key:a")).toEqual(handleA);
    expect(inserted.handles.get("root/key:b")).toEqual(handleB);
    expect(inserted.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "create-text", text: "N" }),
        expect.objectContaining({ kind: "insert-before" }),
      ]),
    );

    const deleted = reconciler.reconcile(rootWith([keyedText("b", "B"), keyedText("a", "A")]));
    expect(deleted.handles.get("root/key:a")).toEqual(handleA);
    expect(deleted.handles.get("root/key:b")).toEqual(handleB);
    expect(deleted.handles.has("root/key:new")).toBe(false);
    expect(deleted.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "delete" }),
        expect.objectContaining({ kind: "append", child: handleA }),
      ]),
    );
  });

  it("keeps unkeyed sibling identity positional across a bounded append", () => {
    const reconciler = new HostIdentityReconciler();
    const first = reconciler.reconcile(rootWith([unkeyedText("A"), unkeyedText("B")]));
    const firstA = first.handles.get("root/index:0");
    const firstB = first.handles.get("root/index:1");

    const appended = reconciler.reconcile(
      rootWith([unkeyedText("A"), unkeyedText("B"), unkeyedText("C")]),
    );
    expect(appended.handles.get("root/index:0")).toEqual(firstA);
    expect(appended.handles.get("root/index:1")).toEqual(firstB);
    expect(appended.handles.get("root/index:2")).toBeDefined();
  });

  it("rejects duplicate sibling keys without changing the active mapping", () => {
    const reconciler = new HostIdentityReconciler();
    expect(() =>
      reconciler.reconcile(rootWith([keyedText("same", "A"), keyedText("same", "B")])),
    ).toThrowError(expect.objectContaining<Partial<HostIdentityError>>({ code: "duplicate-key" }));
    expect(reconciler.snapshot().size).toBe(0);

    const valid = reconciler.reconcile(rootWith([keyedText("same", "A")]));
    expect(valid.handles.get("root")?.node).toBe(1n);
    expect(valid.handles.get("root/key:same")?.node).toBe(2n);
  });

  it("replaces a component with the same host kind and key", () => {
    const reconciler = new HostIdentityReconciler();
    const first = reconciler.reconcile(rootWith([jsx(First, {}, "component")]));
    const previous = first.handles.get("root/key:component");
    expect(previous).toBeDefined();

    const replacement = reconciler.reconcile(rootWith([jsx(Second, {}, "component")]));
    const next = replacement.handles.get("root/key:component");
    expect(next).toBeDefined();
    expect(next).not.toEqual(previous);
    expect(replacement.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "delete", handle: previous }),
        expect.objectContaining({ kind: "create-text", text: "second" }),
      ]),
    );
  });

  it("disposes the host tree once and rejects later reconciliation", () => {
    const reconciler = new HostIdentityReconciler();
    reconciler.reconcile(rootWith([keyedText("live", "L")]));
    const disposed = reconciler.dispose();
    expect(disposed.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "delete" })]),
    );
    expect(disposed.handles.size).toBe(0);
    expect(reconciler.dispose().encoded).toEqual(disposed.encoded);
    expect(reconciler.disposed).toBe(true);
    expect(() => reconciler.reconcile(rootWith([]))).toThrowError(
      expect.objectContaining<Partial<HostIdentityError>>({ code: "host-identity-disposed" }),
    );
  });

  it("publishes identity before lifecycle callbacks and rejects reentrant mutations", () => {
    let reconciler: HostIdentityReconciler;
    reconciler = new HostIdentityReconciler({
      lifecycle: {
        onMount: () => {
          expect(reconciler.snapshot().size).toBe(2);
          expect(() => reconciler.reconcile(rootWith([]))).toThrowError(
            expect.objectContaining<Partial<HostIdentityError>>({ code: "host-identity-invalid" }),
          );
          expect(() => reconciler.dispose()).toThrowError(
            expect.objectContaining<Partial<HostIdentityError>>({ code: "host-identity-invalid" }),
          );
        },
      },
    });

    reconciler.reconcile(rootWith([jsx(First, {}, "component")]));
    expect(reconciler.snapshot().size).toBe(2);
    expect(reconciler.disposed).toBe(false);
  });

  it("isolates lifecycle failures and reserves disposal before unmount callbacks", () => {
    const failures: string[] = [];
    let nestedDisposal: Uint8Array | null = null;
    let reconciler: HostIdentityReconciler;
    reconciler = new HostIdentityReconciler({
      lifecycle: {
        onMount: () => {
          throw new Error("mount failed");
        },
        onUpdate: () => {
          throw new Error("update failed");
        },
        onUnmount: (event) => {
          expect(reconciler.disposed).toBe(true);
          nestedDisposal = reconciler.dispose().encoded;
          expect(event.phase).toBe("unmount");
          throw new Error("unmount failed");
        },
        onError: (event) => {
          failures.push(errorMessage(event.error));
        },
      },
    });
    const element = rootWith([jsx(First, {}, "component")]);

    expect(() => reconciler.reconcile(element)).not.toThrow();
    expect(() =>
      reconciler.reconcile(rootWith([jsx(First, { value: "updated" }, "component")])),
    ).not.toThrow();
    const disposed = reconciler.dispose();

    expect(nestedDisposal).toEqual(disposed.encoded);
    expect(failures).toEqual(["mount failed", "update failed", "unmount failed"]);
    expect(reconciler.disposed).toBe(true);
  });

  it("reports a retained cleanup failure and retries it on the next reconcile", () => {
    const attempts = { value: 0 };
    const failures: string[] = [];
    const child = retainElementUnmount(keyedText("child", "C"), () => {
      cleanupAttempt(attempts);
    });
    const reconciler = new HostIdentityReconciler({
      lifecycle: { onError: (event) => failures.push(errorMessage(event.error)) },
    });

    reconciler.reconcile(rootWith([child]));
    const removed = reconciler.reconcile(rootWith([]));
    expect(removed.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "delete" })]),
    );
    expect(attempts.value).toBe(1);
    expect(failures).toEqual(["cleanup failed"]);

    const synchronized = reconciler.reconcile(rootWith([]));
    expect(synchronized.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "commit" })]),
    );
    expect(attempts.value).toBe(2);
    expect(failures).toEqual(["cleanup failed"]);
  });

  it("reports disposal cleanup failures and retries them on repeated dispose", () => {
    const attempts = { value: 0 };
    const failures: string[] = [];
    const child = retainElementUnmount(keyedText("child", "C"), () => {
      cleanupAttempt(attempts);
    });
    const reconciler = new HostIdentityReconciler({
      lifecycle: { onError: (event) => failures.push(errorMessage(event.error)) },
    });

    reconciler.reconcile(rootWith([child]));
    const first = reconciler.dispose();
    expect(attempts.value).toBe(1);
    expect(failures).toEqual(["cleanup failed"]);

    const second = reconciler.dispose();
    expect(second).toBe(first);
    expect(attempts.value).toBe(2);
    expect(failures).toEqual(["cleanup failed"]);
  });

  it("runs repeated retained cleanups once in registration order", () => {
    const order: string[] = [];
    const child = keyedText("child", "C");
    retainElementUnmount(child, () => order.push("first"));
    retainElementUnmount(child, () => order.push("second"));
    const reconciler = new HostIdentityReconciler();

    reconciler.reconcile(rootWith([child]));
    reconciler.reconcile(rootWith([]));
    reconciler.dispose();

    expect(order).toEqual(["first", "second"]);
  });

  it("runs later retained cleanup when an earlier callback fails and retries only the failure", () => {
    const firstAttempts = { value: 0 };
    const secondAttempts = { value: 0 };
    const failures: string[] = [];
    const child = keyedText("child", "C");
    retainElementUnmount(child, () => cleanupAttempt(firstAttempts));
    retainElementUnmount(child, () => {
      secondAttempts.value += 1;
    });
    const reconciler = new HostIdentityReconciler({
      lifecycle: { onError: (event) => failures.push(errorMessage(event.error)) },
    });

    reconciler.reconcile(rootWith([child]));
    reconciler.reconcile(rootWith([]));
    expect(firstAttempts.value).toBe(1);
    expect(secondAttempts.value).toBe(1);
    expect(failures).toEqual(["cleanup failed"]);

    reconciler.reconcile(rootWith([]));
    expect(firstAttempts.value).toBe(2);
    expect(secondAttempts.value).toBe(1);
    expect(failures).toEqual(["cleanup failed"]);
  });

  it("preserves target cleanup when copying retained metadata", () => {
    const order: string[] = [];
    const fallback = retainElementUnmount(keyedText("child", "fallback"), () =>
      order.push("fallback"),
    );
    const viewport = createViewportElement(
      () => retainElementUnmount(keyedText("child", "resolved"), () => order.push("resolved")),
      undefined,
      fallback.key,
      fallback,
    );
    const resolved = resolveViewportElement(viewport, { viewport: { columns: 20, rows: 4 } });
    const reconciler = new HostIdentityReconciler();

    reconciler.reconcile(rootWith([resolved]));
    reconciler.reconcile(rootWith([]));
    const sourceReconciler = new HostIdentityReconciler();
    sourceReconciler.reconcile(rootWith([fallback]));
    sourceReconciler.reconcile(rootWith([]));

    expect(order).toEqual(["fallback", "resolved"]);
  });

  it("resolves one live viewport tree while retaining input controller metadata", () => {
    const controller = {};
    const fallback = createElement("input", {});
    retainInputControllerMetadata(fallback, controller);
    const viewport = createViewportElement(
      () => createElement("input", {}),
      undefined,
      fallback.key,
      fallback,
    );

    const resolved = resolveViewportTree(viewport, { viewport: { columns: 20, rows: 4 } });

    expect(resolved.kind).toBe("input");
    expect(inputControllerMetadataFor(resolved)?.controller).toBe(controller);
  });

  it("keeps retained cleanup retries isolated between reconcilers", () => {
    const firstAttempts = { value: 0 };
    const firstFailures: string[] = [];
    const firstChild = retainElementUnmount(keyedText("first", "A"), () => {
      cleanupAttempt(firstAttempts);
    });
    const first = new HostIdentityReconciler({
      lifecycle: { onError: (event) => firstFailures.push(errorMessage(event.error)) },
    });
    first.reconcile(rootWith([firstChild]));
    first.reconcile(rootWith([]));

    const secondFailures: string[] = [];
    const second = new HostIdentityReconciler({
      lifecycle: { onError: (event) => secondFailures.push(errorMessage(event.error)) },
    });
    second.reconcile(rootWith([]));
    expect(firstAttempts.value).toBe(1);
    expect(firstFailures).toEqual(["cleanup failed"]);
    expect(secondFailures).toEqual([]);

    first.reconcile(rootWith([]));
    expect(firstAttempts.value).toBe(2);
    expect(firstFailures).toEqual(["cleanup failed"]);
  });

  it("rejects disposal from a pending cleanup before continuing reconciliation", () => {
    const attempts = { value: 0 };
    const failures: unknown[] = [];
    let reconciler: HostIdentityReconciler;
    const child = retainElementUnmount(keyedText("child", "C"), () => {
      failThenDispose(attempts, () => reconciler.dispose());
    });
    reconciler = new HostIdentityReconciler({
      lifecycle: { onError: (event) => failures.push(event.error) },
    });

    reconciler.reconcile(rootWith([child]));
    reconciler.reconcile(rootWith([]));
    const synchronized = reconciler.reconcile(rootWith([]));

    expect(synchronized.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "commit" })]),
    );
    expect(reconciler.disposed).toBe(false);
    expect(reconciler.snapshot().size).toBe(1);
    expect(attempts.value).toBe(2);
    expect(failures).toHaveLength(2);
    expect(failures[1]).toMatchObject({ code: "host-identity-invalid" });
  });

  it("guards onError reentry while retrying retained cleanup", () => {
    const attempts = { value: 0 };
    const errorCount = { value: 0 };
    const attempted = { value: false };
    const reentryFailures: unknown[] = [];
    let reconciler: HostIdentityReconciler;
    const child = retainElementUnmount(keyedText("child", "C"), () => {
      attempts.value += 1;
      throw new Error("cleanup failed");
    });
    reconciler = new HostIdentityReconciler({
      lifecycle: {
        onError: () =>
          reenterOnSecondError(errorCount, attempted, reentryFailures, () =>
            reconciler.reconcile(rootWith([])),
          ),
      },
    });

    reconciler.reconcile(rootWith([child]));
    reconciler.reconcile(rootWith([]));
    const retry = reconciler.reconcile(rootWith([]));

    expect(retry.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "commit" })]),
    );
    expect(attempts.value).toBe(2);
    expect(errorCount.value).toBe(2);
    expect(reentryFailures).toHaveLength(1);
    expect(reentryFailures[0]).toMatchObject({ code: "host-identity-invalid" });
    expect(reconciler.disposed).toBe(false);
  });

  it("cleans nested retained records child before parent on removal and disposal", () => {
    const removedOrder: string[] = [];
    const removedChild = retainElementUnmount(keyedText("child", "C"), () =>
      removedOrder.push("child"),
    );
    const removedParent = retainElementUnmount(
      createElement("view", {}, [removedChild], "parent"),
      () => removedOrder.push("parent"),
    );
    const removedReconciler = new HostIdentityReconciler();
    removedReconciler.reconcile(rootWith([removedParent]));
    removedReconciler.reconcile(rootWith([]));
    expect(removedOrder).toEqual(["child", "parent"]);

    const disposedOrder: string[] = [];
    const disposedChild = retainElementUnmount(keyedText("child", "C"), () =>
      disposedOrder.push("child"),
    );
    const disposedParent = retainElementUnmount(
      createElement("view", {}, [disposedChild], "parent"),
      () => disposedOrder.push("parent"),
    );
    const disposedReconciler = new HostIdentityReconciler();
    disposedReconciler.reconcile(rootWith([disposedParent]));
    disposedReconciler.dispose();
    expect(disposedOrder).toEqual(["child", "parent"]);
  });
});

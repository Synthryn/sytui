import { describe, expect, it } from "vitest";

import { createElement } from "../src/elements.ts";
import { HostIdentityReconciler } from "../src/host-identity.ts";

function keyedText(key: string, text: string) {
  return createElement("text", { text }, undefined, key);
}

function rootWith(children: readonly ReturnType<typeof keyedText>[]) {
  return createElement("view", {}, children);
}

describe("host identity reconciliation", () => {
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
    expect(new TextDecoder().decode(reordered.encoded)).not.toContain("first");
    expect(new TextDecoder().decode(reordered.encoded)).not.toContain("second");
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
    expect(first.batch.operations.some((operation) => operation.kind === "callback-token")).toBe(
      true,
    );

    const second = reconciler.reconcile(
      rootWith([keyedText("action", "after")]),
      new Map([["root/key:action", 12n]]),
    );
    expect(second.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "set-text", text: "after" }),
        expect.objectContaining({ kind: "callback-token", token: 12n }),
      ]),
    );
    expect(new TextDecoder().decode(second.encoded)).not.toContain("action");
  });
});

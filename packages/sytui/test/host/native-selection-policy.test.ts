import { afterEach, describe, expect, it } from "vitest";

import { createElement } from "react";
import { createDirectScene, withSpareBindings } from "./direct-scene.ts";

import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  type SliceHandle,
} from "../../src/jsx/index.ts";
import { createNativeSession, type NativeSessionHandle } from "../../src/host/index.ts";
import { eventually } from "../support/eventually.ts";

const sessions: NativeSessionHandle[] = [];
const NATIVE_RUNTIME_SUPPORTED = /^2[246]\./u.test(process.versions.node);

function required<Value>(value: Value | undefined | null, label: string): Value {
  if (value === undefined || value === null) throw new Error(`${label} is missing`);
  return value;
}

/** The direct root leaves callback ownership to the event layer; the native policy reads a token on the node. */
function withCallbackToken(encoded: Uint8Array, handle: SliceHandle): Uint8Array {
  const batch = decodeSliceMutationBatch(encoded);
  const commit = batch.operations.at(-1);
  if (commit?.kind !== "commit") throw new Error("the batch does not end in a commit");
  return encodeSliceMutationBatch({
    ...batch,
    operations: [
      ...batch.operations.slice(0, -1),
      { kind: "callback-token", handle, token: 1n },
      commit,
    ],
  });
}

describe("Rust-owned pointer capture and selection policy through the native addon", () => {
  afterEach(() => {
    for (const session of sessions.splice(0)) session.dispose();
  });

  it.skipIf(!NATIVE_RUNTIME_SUPPORTED)(
    "blocks selection start inside an actionable and allows it in plain text",
    async () => {
      const scene = await createDirectScene();
      const mutation = scene.render(
        createElement(
          "view",
          { id: "root", className: "flex flex-col w-16 h-8" },
          createElement(
            "view",
            { id: "button", className: "w-16 h-4", tabIndex: 0, onClick: () => undefined },
            createElement("text", { id: "label" }, "OK"),
          ),
          createElement("text", { id: "plain" }, "plain"),
        ),
      );
      const handles = withSpareBindings(
        ["root", "button", "label", "plain"].map((identity, index) => {
          const handle = required(mutation.handles.get(identity), identity);
          return {
            publicNode: String(index + 1),
            nativeNode: handle.node.toString(10),
            generation: handle.generation.toString(10),
          };
        }),
      );
      const session = createNativeSession({ headless: true });
      sessions.push(session);
      const acknowledgement = required(session.commitWithContext, "context commit").call(
        session,
        withCallbackToken(mutation.encoded, required(mutation.handles.get("button"), "button")),
        {
          sessionGeneration: "1",
          sceneRevision: "1",
          rootEpoch: "1",
          columns: 8,
          rows: 2,
          targetBindings: handles,
        },
      );
      expect(acknowledgement.accepted).toBe(true);
      // The native wait gives up after five seconds; a loaded host simply asks again.
      const waitForCommit = required(session.waitForCommit, "commit wait");
      await eventually(() => expect(waitForCommit.call(session, "1")).toBe(true));

      const hitTest = required(session.hitTest, "native hit test");
      const onLabel = required(hitTest.call(session, 0, 0), "label hit");
      expect(onLabel.selectionStartAllowed).toBe(false);
      const onButtonFill = required(hitTest.call(session, 6, 0), "button hit");
      expect(onButtonFill.selectionStartAllowed).toBe(false);
      const onPlain = required(hitTest.call(session, 1, 1), "plain text hit");
      expect(onPlain.target.node).toBe("4");
      expect(onPlain.selectionStartAllowed).toBe(true);
    },
  );
});

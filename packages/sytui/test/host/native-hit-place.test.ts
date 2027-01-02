import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { createNativeSession, type NativeSessionHandle } from "../../src/host/index.ts";
import { eventually } from "../support/eventually.ts";
import { createDirectScene, withSpareBindings } from "./direct-scene.ts";

const sessions: NativeSessionHandle[] = [];

function required<Value>(value: Value | undefined | null, label: string): Value {
  if (value === undefined || value === null) throw new Error(`${label} is missing`);
  return value;
}

const button = (id: string) =>
  createElement("view", {
    id,
    className: "w-[2ch] h-[1lh]",
    hitSlop: 48,
    tabIndex: 0,
    onPress: () => undefined,
  });

describe("hitTest of a native session", () => {
  afterEach(() => {
    for (const session of sessions.splice(0)) session.dispose();
  });

  it("goes by where in the cell the pointer is", async () => {
    const scene = await createDirectScene();
    const ids = ["root", "left", "right"];
    const mutation = scene.render(
      createElement(
        "view",
        { id: "root", className: "flex flex-row gap-[1ch] w-[5ch] h-[1lh]" },
        button("left"),
        button("right"),
      ),
    );
    const targetBindings = withSpareBindings(
      ids.map((id, index) => {
        const handle = required(mutation.handles.get(id), id);
        return {
          publicNode: String(index + 1),
          nativeNode: handle.node.toString(10),
          generation: handle.generation.toString(10),
        };
      }),
    );
    const session = createNativeSession({ headless: true });
    sessions.push(session);
    required(session.commitWithContext, "commit").call(session, mutation.encoded, {
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 8,
      rows: 2,
      targetBindings,
    });
    const waitForCommit = required(session.waitForCommit, "commit wait");
    await eventually(() => expect(waitForCommit.call(session, "1")).toBe(true));

    const hitTest = required(session.hitTest, "hit test");
    // The column between the buttons belongs to the nearer one.
    const between = (offset: number): string | undefined => {
      const hit = hitTest.call(session, 2, 0, null, offset, 128);
      return ids[Number(hit?.target.node) - 1];
    };
    expect([20, 236].map(between)).toEqual(["left", "right"]);
  });
});

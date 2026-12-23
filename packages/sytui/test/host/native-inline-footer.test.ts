import { describe, expect, it } from "vitest";

import { createElement } from "react";
import { createDirectScene } from "./direct-scene.ts";
import { eventually } from "../support/eventually.ts";
import { createNativeSession } from "../../src/host/native-loader.ts";

const viewport = Object.freeze({ columns: 40, rows: 40 });
const ESC = "\u001b[";

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} is missing`);
  return value;
}

async function commitFooter() {
  const scene = await createDirectScene({ fitHeight: true });
  return scene.render(
    createElement(
      "view",
      { id: "root", className: "flex flex-col" },
      createElement("text", { id: "one" }, "first"),
      createElement("text", { id: "two" }, "second"),
      createElement(
        "view",
        { id: "done", detached: true, className: "flex flex-col text-[#ff0000]" },
        createElement("text", { id: "line" }, "finished block"),
      ),
    ),
  );
}

describe("inline footer through the native session", () => {
  it("reports the content height of a fit-height root and paints a detached subtree", async () => {
    const reconciled = await commitFooter();
    const session = createNativeSession({ headless: true });
    try {
      const commit = required(
        session.commitWithContext?.(reconciled.encoded, {
          sessionGeneration: "1",
          sceneRevision: "1",
          rootEpoch: "1",
          ...viewport,
          colorDepth: "truecolor",
          targetBindings: [],
        }),
        "commitWithContext",
      );
      // Native gives up on one wait after five seconds; only the test limit ends this one.
      await eventually(() => expect(session.waitForCommit?.(commit.transaction)).toBe(true));
      const applied = session.lastAppliedCommit?.();
      expect(applied?.rows).toBe(40);
      expect(applied?.contentRows).toBe(2);

      const handle = required(reconciled.handles.get("done"), "native handle");
      const rows = required(
        session.paintDetached?.(
          {
            session: handle.session.toString(),
            node: handle.node.toString(),
            generation: handle.generation.toString(),
          },
          40,
        ),
        "paintDetached",
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain("finished block");
      expect(rows[0]).toContain("38;2;255;0;0");
      const joined = rows.join("");
      expect(joined).not.toContain("\n");
      // Every control sequence is SGR: no cursor movement leaks into scrollback rows.
      expect(
        joined
          .split(ESC)
          .slice(1)
          .every((part) => /^[\d;:]*m/u.test(part)),
      ).toBe(true);
    } finally {
      session.dispose();
    }
  });
});

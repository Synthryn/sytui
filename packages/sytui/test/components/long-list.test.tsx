import { createElement as h, createRef, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

describe("a screen with more nodes than one accessibility snapshot holds", () => {
  afterEach(unmountAll);

  it("keeps running, with the focused element published", async () => {
    const last = createRef<DirectHandle>();
    function Screen(): ReactElement {
      const [label, setLabel] = useState("Go");
      return h(
        "view",
        { className: "flex flex-col h-full overflow-y-auto" },
        Array.from({ length: 4200 }, (_, index) =>
          h("button", { key: index }, `line ${String(index)}`),
        ),
        h("button", { ref: last, onPress: () => setLabel("Done") }, label),
      );
    }
    const view = await mount(h(Screen), { columns: 40, rows: 10 });
    last.current?.focus();
    await view.user.keyboard("{Enter}");
    const { nodes, focusedNodeId } = view.accessibility();
    expect(nodes).toHaveLength(4096);
    expect(nodes.find((node) => node.id === focusedNodeId)?.name).toBe("Done");
  });
});

import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { useAction } from "../src/react/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

const BINDINGS = [{ id: "demo.run", title: "run", source: "application", keys: "F2" }] as const;

describe("useAction", () => {
  it("gives the handler the interaction an `actions` handler gets", async () => {
    const received: unknown[] = [];
    function Command(): ReactElement {
      useAction("demo.run", (_context, interaction) => {
        received.push(interaction?.signal.aborted);
      });
      return h("text", null, "ready");
    }
    const input = new TestInput();
    const app = createHostedApp({
      ...appOptions(input, new TestOutput()),
      element: h(Command),
      keymap: BINDINGS,
    });
    try {
      await app.start();
      await waitForInput(input);
      input.emit("data", "\u001BOQ");
      await eventually(() => expect(received).toEqual([false]));
    } finally {
      await app.close();
    }
  });
});

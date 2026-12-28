import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { useAction } from "../src/react/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

function Commands(): ReactElement {
  useAction("demo.throw", () => {
    throw new Error("sync action");
  });
  useAction("demo.reject", async () => {
    await Promise.resolve();
    throw new Error("async action");
  });
  return h("text", null, "ready");
}

const BINDINGS = [
  { id: "demo.throw", title: "throw", source: "application", keys: "F2" },
  { id: "demo.reject", title: "reject", source: "application", keys: "F3" },
  { id: "demo.listed", title: "listed", source: "application", keys: "F4" },
] as const;

function failOnX(key: string): boolean {
  if (key === "x") throw new Error("key callback");
  return false;
}

function errorSaying(message: string): unknown {
  return expect.objectContaining({ message });
}

describe("errors thrown by commands and input callbacks", () => {
  it("go to onError and leave the app running", async () => {
    const errors: unknown[] = [];
    const input = new TestInput();
    const app = createHostedApp({
      ...appOptions(input, new TestOutput()),
      element: h(Commands),
      keymap: BINDINGS,
      actions: {
        "demo.listed": () => {
          throw new Error("listed action");
        },
      },
      interactionOptions: {
        onKey: (event) => failOnX(event.key),
      },
      onError: (error) => errors.push(error),
    });
    try {
      await app.start();
      await waitForInput(input);
      input.emit("data", "\u001BOQ\u001BOR\u001BOSx");
      await eventually(() =>
        expect(errors).toEqual(
          ["sync action", "async action", "listed action", "key callback"].map(errorSaying),
        ),
      );
      await app.whenIdle();
    } finally {
      expect((await app.close()).outcome).not.toBe("failed");
    }
  });
});

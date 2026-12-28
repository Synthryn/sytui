import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../src/components/button/button.ts";
import { frameSpeaker } from "../src/linear-output.ts";
import { mount, unmountAll } from "./components/support.ts";

function Status() {
  const [text, setText] = useState("saved");
  return h(
    "div",
    null,
    h("div", { role: "log", "aria-label": "Reply" }, text),
    h(Button, { onPress: () => setText((value) => `${value} twice`) }, "Again"),
  );
}

describe("linear mode lines", () => {
  afterEach(unmountAll);

  it("speaks focus and only the text a live region gained", async () => {
    const lines: string[] = [];
    const view = await mount(h(Status));
    const speak = frameSpeaker((line) => lines.push(line));
    const frame = () => ({
      revision: "1",
      columns: 80,
      rows: 24,
      focusedNodeId: view.accessibility().focusedNodeId,
      hoveredNodeId: null,
      accessibility: view.accessibility(),
      nodes: [],
    });
    speak(frame());
    await view.user.keyboard("{Tab}");
    speak(frame());
    await view.user.keyboard("{Enter}");
    speak(frame());
    await view.user.keyboard("{Enter}");
    speak(frame());
    expect(lines.slice(-2)).toEqual(["saved twice", "twice"]);
  });
});

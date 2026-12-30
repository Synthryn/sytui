import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectInstance } from "../src/react/index.ts";
import { isFocusable, isTabStop } from "../src/direct-interaction-props.ts";
import { createFixture, defined } from "./direct-events-helpers.ts";
import { mount, unmountAll } from "./components/support.ts";

function nodeNamed<Node extends { name: string }>(nodes: readonly Node[], name: string): Node {
  const node = nodes.find((entry) => entry.name === name);
  if (node === undefined) throw new Error(`no accessibility node named ${name}`);
  return node;
}

describe("direct accessibility publication", () => {
  afterEach(unmountAll);

  it("keeps aria and data values with spaces off the style evidence instead of failing the commit", async () => {
    const { getByRole } = await mount(
      h(
        "view",
        { "aria-label": "Two words", "data-note": "a b", role: "group" },
        h("text", null, "x"),
      ),
    );
    expect(getByRole("group", { name: "Two words" })).toMatchObject({
      role: "group",
      name: "Two words",
    });
  });

  it("keeps running when a label holds a control character, as a hostile file name can", async () => {
    const { getByRole } = await mount(
      h("view", { "aria-label": "x\u001b[2Jy", role: "group" }, h("text", null, "x")),
    );
    expect(getByRole("group")).toMatchObject({ role: "group" });
  });

  it("draws text cut through an emoji and hostile labels without failing the frame", async () => {
    const view = await mount(
      h(
        "view",
        null,
        h("view", { role: "button", "aria-label": "a\ud800\u001b[31mb\u009b" }),
        h("view", { role: "status" }, h("text", null, "cut \ud83d")),
      ),
    );
    expect(view.getByRole("button", { name: "a\ufffd[31mb" })).toMatchObject({ role: "button" });
    expect(view.getByRole("status", { name: "cut \ufffd" })).toMatchObject({ role: "status" });
  });

  it("names an input from aria-labelledby, before its placeholder", async () => {
    const { getByRole } = await mount(
      h(
        "view",
        null,
        h("text", { id: "email-label" }, "Email"),
        h("input", { "aria-labelledby": "email-label", placeholder: "you@host" }),
      ),
    );
    expect(getByRole("textbox", { name: "Email" })).toMatchObject({
      role: "textbox",
      name: "Email",
    });
  });

  it("joins several referenced labels and prefers them over aria-label", async () => {
    const { getByRole } = await mount(
      h(
        "view",
        null,
        h("text", { id: "a" }, "First"),
        h("text", { id: "b" }, "name"),
        h("input", { "aria-labelledby": "a b", "aria-label": "ignored" }),
      ),
    );
    expect(getByRole("textbox", { name: "First name" })).toMatchObject({
      role: "textbox",
      name: "First name",
    });
  });

  it("ignores ids that resolve to nothing and falls back to aria-label", async () => {
    const { getByRole } = await mount(
      h("input", { "aria-labelledby": "missing", "aria-label": "Fallback" }),
    );
    expect(getByRole("textbox", { name: "Fallback" })).toMatchObject({
      role: "textbox",
      name: "Fallback",
    });
  });

  it("publishes aria-describedby as the description and links published nodes", async () => {
    const view = await mount(
      h(
        "view",
        null,
        h("text", { id: "hint" }, "At least 8 characters"),
        h(
          "view",
          { id: "err", role: "status", "aria-live": "polite" },
          h("text", null, "Too short"),
        ),
        h("input", { "aria-label": "Password", "aria-describedby": "hint err" }),
      ),
    );
    const nodes = view.accessibility().nodes;
    const input = nodeNamed(nodes, "Password");
    expect(input.description).toBe("At least 8 characters Too short");
    // The hint text publishes no node, so only the status node is a relationship.
    const status = nodeNamed(nodes, "Too short");
    expect(input.relationships).toEqual([status.id]);
  });

  it("publishes aria-valuetext, else aria-valuenow, else a string value for non-inputs", async () => {
    const view = await mount(
      h(
        "view",
        null,
        h("view", {
          role: "slider",
          "aria-label": "Volume",
          "aria-valuenow": "3",
          "aria-valuetext": "30%",
        }),
        h("view", { role: "progressbar", "aria-label": "Upload", "aria-valuenow": 40 }),
        h("view", { role: "meter", "aria-label": "Disk", value: "7 of 10" }),
      ),
    );
    const nodes = view.accessibility().nodes;
    expect(nodeNamed(nodes, "Volume").value).toBe("30%");
    expect(nodeNamed(nodes, "Upload").value).toBe("40");
    expect(nodeNamed(nodes, "Disk").value).toBe("7 of 10");
  });

  it("publishes aria-live as a live update for the node's text", async () => {
    const view = await mount(
      h("view", { role: "status", "aria-live": "assertive", "aria-label": "Saved" }, "Saved ok"),
    );
    const updates = view.accessibility().liveUpdates;
    expect(updates.some((update) => update.politeness === "assertive")).toBe(true);
  });
});

describe("tab stops", () => {
  it("keeps an excluded element focusable but off the Tab walk", () => {
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", { id: "plain", focusable: true }),
        h("view", { id: "excluded", focusable: true, excludeFromTabOrder: true }),
        h("view", { id: "negative", focusable: true, tabIndex: -1 }),
        h("view", { id: "pressable", onPress: () => undefined, excludeFromTabOrder: true }),
        h("input", { id: "disabled", isDisabled: true }),
      ),
    );
    const at = (id: string): DirectInstance => defined(fixture.graph.resolve(fixture.node(id)), id);
    const ids = ["plain", "excluded", "negative", "pressable", "disabled"];
    expect(ids.map((id) => isFocusable(at(id)))).toEqual([true, true, true, true, false]);
    expect(ids.map((id) => isTabStop(at(id)))).toEqual([true, false, false, false, false]);
  });
});

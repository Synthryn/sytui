import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TextArea } from "../src/components/index.ts";
import { useAction } from "../src/react/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const KEYS = [
  "pageup",
  "pagedown",
  "up",
  "down",
  "ctrl+pageup",
  "alt+pageup",
  "shift+pageup",
  "alt+shift+pagedown",
  "ctrl+pagedown",
];
const bindings = KEYS.map((keys) => ({
  id: keys,
  title: keys,
  source: "application" as const,
  keys,
}));

function Bound(props: { id: string; got: string[] }): null {
  useAction(props.id, () => void props.got.push(props.id));
  return null;
}

async function area(value: string) {
  const got: string[] = [];
  const view = await mount(
    h(
      "div",
      null,
      ...KEYS.map((id) => h(Bound, { id, got, key: id })),
      h(TextArea, { "aria-label": "P", autoFocus: true, defaultValue: value }),
    ),
    { keymap: bindings },
  );
  return { got, view };
}

describe("page keys in a TextArea", () => {
  afterEach(unmountAll);

  it("leaves every one of them to the app while the field is empty", async () => {
    const { got, view } = await area("");
    await view.user.keyboard("{PageUp}{PageDown}{ArrowUp}{ArrowDown}{Shift+PageUp}");
    expect(got).toEqual(["pageup", "pagedown", "up", "down", "shift+pageup"]);
  });

  it("leaves a page key with another modifier to the app", async () => {
    const { got, view } = await area("one\ntwo");
    await view.user.keyboard("{Control>}{PageUp}{/Control}{Alt>}{PageUp}{/Alt}");
    await view.user.keyboard("{Control>}{PageDown}{/Control}{Alt+Shift+PageDown}");
    expect(got).toEqual(["ctrl+pageup", "alt+pageup", "ctrl+pagedown", "alt+shift+pagedown"]);
  });

  it("takes a key that moves the caret, and passes it on at the end it is at", async () => {
    // The caret starts at the end of the text.
    const { got, view } = await area("one\ntwo");
    await view.user.keyboard("{PageDown}{ArrowDown}");
    expect(got).toEqual(["pagedown", "down"]);
    await view.user.keyboard("{PageUp}");
    expect(got).toEqual(["pagedown", "down"]);
    await view.user.keyboard("{PageUp}{ArrowUp}{PageDown}");
    expect(got).toEqual(["pagedown", "down", "pageup", "up"]);
  });
});

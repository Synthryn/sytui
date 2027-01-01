import { createElement as h, useContext, useEffect, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Form, FormStateContext } from "../../src/components/form/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { waitFor } from "../../src/testing-wait.ts";
import { createFixture, type DirectFixture } from "../direct-events-helpers.ts";
import { mount, unmountAll } from "./support.ts";

const SECRET = "hunter two";
const CLEAR = /hunter/u;

function noop(): void {}

/** A login whose one field asks for the password, then for a code; `F2` goes on. */
function Login(props: {
  seen: string[];
  later?: boolean;
  flip?: Readonly<Record<string, unknown>>;
}): ReactElement {
  const [step, setStep] = useState(0);
  const [value, setValue] = useState("");
  useEffect(() => {
    if (props.later === true && step === 1) setValue("");
  }, [props.later, step]);
  const next = (): void => {
    setStep(1);
    if (props.later !== true) setValue("");
  };
  return h(
    "div",
    {
      onKeyDown: (event: { key: string }) => {
        if (event.key === "F2") next();
      },
    },
    h("input" as string, {
      type: step === 0 ? "password" : "text",
      autoFocus: true,
      value,
      onChange: (text: string) => {
        props.seen.push(text);
        setValue(text);
      },
      ...(step === 0 ? {} : props.flip),
    }),
    h(Button, { onPress: next }, "Next"),
  );
}

function record(fixture: DirectFixture, text: string, composition: "start" | "update" | "end") {
  fixture.events.preRouteRecord({
    sequence: "1",
    routeGeneration: "native-1",
    event: { routeGeneration: "native-1", type: "text", text, composition },
    target: null,
  });
}

describe("a hidden value the app replaced", () => {
  afterEach(unmountAll);

  it.each<readonly [string, Omit<Parameters<typeof Login>[0], "seen">]>([
    ["in one commit", {}],
    ["in the commit after", { later: true }],
  ])("does not come back by undo once the field shows text, %s", async (_name, props) => {
    const seen: string[] = [];
    const view = await mount(h(Login, { seen, ...props }));
    await view.user.type(SECRET);
    seen.length = 0;
    await view.user.keyboard("{F2}{Ctrl+z}{Ctrl+z}{Ctrl+y}7");
    expect(seen).toEqual(["7"]);
    expect(view.frame()).not.toMatch(CLEAR);
  });

  it.each<readonly [string, Omit<Parameters<typeof Login>[0], "seen">]>([
    ["", {}],
    [", with other line rules", { flip: { multiline: true } }],
  ])("does not come back in a field that had no focus%s", async (_name, props) => {
    const seen: string[] = [];
    const view = await mount(h(Login, { seen, ...props }));
    await view.user.type(SECRET);
    seen.length = 0;
    await view.user.keyboard("{Tab}{Enter}{Shift+Tab}{Ctrl+z}{Ctrl+z}7");
    expect(seen).toEqual(["7"]);
    expect(view.frame()).not.toMatch(CLEAR);
  });

  it("does not come back while the field stays hidden, but the user's own steps do", async () => {
    const seen: string[] = [];
    let replace: (text: string) => void = noop;
    function App(): ReactElement {
      const [value, setValue] = useState("");
      replace = setValue;
      const onChange = (text: string): void => {
        seen.push(text);
        setValue(text);
      };
      return h(TextField, { type: "password", autoFocus: true, value, onChange }, h(Input));
    }
    const view = await mount(h(App));
    await view.user.paste(SECRET);
    await view.user.keyboard("{Ctrl+u}{Ctrl+z}");
    expect(seen.at(-1)).toBe(SECRET);
    seen.length = 0;
    replace("");
    await waitFor(() => expect(view.frame()).not.toContain("•"));
    await view.user.keyboard("{Ctrl+z}{Ctrl+y}");
    expect(seen).toEqual([]);
    await view.user.paste("abc");
    await view.user.keyboard("{Ctrl+z}");
    expect(seen).toEqual(["abc", ""]);
  });

  it("does not come back when onChange took it and cleared the field", async () => {
    const seen: string[] = [];
    const onChange = (text: string): void => void seen.push(text);
    const view = await mount(
      h(TextField, { type: "password", autoFocus: true, value: "", onChange }, h(Input)),
    );
    await view.user.paste(SECRET);
    await view.user.keyboard("{Ctrl+z}");
    expect(seen).toEqual([SECRET]);
  });

  it("does not come back after the form was reset", async () => {
    const seen: string[] = [];
    let reset: () => void = noop;
    function Grab(): null {
      const form = useContext(FormStateContext);
      reset = () => form?.reset();
      return null;
    }
    const onChange = (text: string): void => void seen.push(text);
    const view = await mount(
      h(
        Form,
        { "aria-label": "Sign in" },
        h(TextField, { type: "password", autoFocus: true, onChange }, h(Input)),
        h(Grab),
      ),
    );
    await view.user.type(SECRET);
    reset();
    await waitFor(() => expect(view.frame()).not.toContain("•"));
    seen.length = 0;
    await view.user.keyboard("{Ctrl+z}{Ctrl+z}");
    expect(seen).toEqual([]);
  });

  it("is gone with the composition that was open in it", async () => {
    const seen: string[] = [];
    const fixture = createFixture();
    const show = (props: Record<string, unknown>): void =>
      fixture.render(
        h("input" as string, {
          id: "in",
          onChange: (text: string) => void seen.push(text),
          ...props,
        }),
      );
    show({ type: "password", value: SECRET });
    await fixture.key("Tab");
    record(fixture, "に", "start");
    show({ type: "password", value: `${SECRET}に` });
    seen.length = 0;
    show({ type: "text", value: "" });
    record(fixture, "日本", "end");
    expect(seen.join("")).not.toMatch(CLEAR);
    await fixture.key("z", "press", ["control"]);
    expect(seen.join("")).not.toMatch(CLEAR);
  });
});

describe("the size of a hidden value", () => {
  afterEach(unmountAll);

  const HELD = 16_384;

  it("keeps the screen up with two full fields", async () => {
    const seen: string[] = [];
    const onChange = (text: string): void => void seen.push(text);
    const errors: unknown[] = [];
    const cuts: unknown[] = [];
    const onInputCut = (event: { droppedBytes: number; limitBytes: number }): void =>
      void cuts.push([event.droppedBytes, event.limitBytes]);
    const one = (label: string): ReactElement =>
      h(TextField, { type: "password", "aria-label": label, onChange }, h(Input, { onInputCut }));
    const view = await mount(h("div", null, one("A"), one("B"), "still here"), {
      onError: (error) => void errors.push(error),
    });
    await view.user.keyboard("{Tab}");
    await view.user.paste("x".repeat(HELD));
    await view.user.paste("x");
    await view.user.keyboard("{Tab}");
    await view.user.paste("x".repeat(HELD));
    await view.user.paste("x");
    expect(errors).toEqual([]);
    expect(view.frame()).toContain("still here");
    expect(seen.map((text) => text.length)).toEqual([HELD, HELD]);
    expect(cuts).toEqual([
      [1, HELD],
      [1, HELD],
    ]);
  });

  it("draws a longer value the app gave, and edits it at its end", async () => {
    const seen: string[] = [];
    const errors: unknown[] = [];
    const view = await mount(
      h(
        "div",
        null,
        h(
          TextField,
          {
            type: "password",
            autoFocus: true,
            defaultValue: "x".repeat(30_000),
            onChange: (text) => void seen.push(text),
          },
          h(Input),
        ),
        "still here",
      ),
      { onError: (error) => void errors.push(error) },
    );
    expect(errors).toEqual([]);
    expect(view.frame()).toContain("•");
    expect(view.frame()).toContain("still here");
    await view.user.keyboard("{End}{Backspace}");
    expect(seen.map((text) => text.length)).toEqual([29_999]);
    expect(view.frame()).toContain("•");
  });
});

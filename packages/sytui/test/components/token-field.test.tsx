import { createElement as h, useContext, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FieldError } from "../../src/components/field-error/index.ts";
import { Form, FormStateContext, type FormValue } from "../../src/components/form/index.ts";
import { Label } from "../../src/components/label/index.ts";
import {
  TokenField,
  TokenInput,
  type TokenFieldProps,
} from "../../src/components/token-field/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll } from "./support.ts";
import { Button } from "../../src/components/button/index.ts";

function field(props: TokenFieldProps = {}): ReactElement {
  return h(
    TokenField,
    props,
    h(Label, null, "Topics"),
    h(TokenInput, { id: "topics", placeholder: "Add" }),
    h(FieldError),
  );
}

function Controlled(props: { log: string[][]; initial: readonly string[] }): ReactElement {
  const [value, setValue] = useState(props.initial);
  return field({
    value,
    onChange: (next) => {
      props.log.push(next);
      setValue(next);
    },
  });
}

describe("TokenField", () => {
  afterEach(unmountAll);

  it("commits on Enter and on a comma, trimmed, each token once", async () => {
    const log: string[][] = [];
    const view = await mount(h(Controlled, { log, initial: [] }));
    await view.user.keyboard("{Tab}");
    await view.user.keyboard(" news {Enter}");
    await view.user.keyboard("travel,");
    await view.user.keyboard("news{Enter}");
    await view.user.keyboard("{Enter}");
    expect(log).toEqual([["news"], ["news", "travel"]]);
    view.getByText(/travel/);
  });

  it("removes the last token with Backspace only while the input is empty", async () => {
    const log: string[][] = [];
    const view = await mount(h(Controlled, { log, initial: ["news", "travel"] }));
    await view.user.keyboard("{Tab}{Tab}");
    await view.user.keyboard("x{Backspace}");
    expect(log).toEqual([]);
    await view.user.keyboard("{Backspace}");
    expect(log).toEqual([["news"]]);
    expect(view.queryByText(/travel/)).toBeNull();
  });

  it("reaches the tokens by keyboard, removes the focused one, then returns to the input", async () => {
    const view = await mount(field({ defaultValue: ["news", "travel"] }));
    await view.user.keyboard("{Tab}{ArrowRight}{Delete}");
    expect(view.queryByText(/travel/)).toBeNull();
    view.getByText(/news/);
    await view.user.keyboard("{Delete}");
    expect(view.queryByText(/news/)).toBeNull();
    await view.user.keyboard("art{Enter}");
    view.getByText(/art/);
  });

  it("removes a token with its button", async () => {
    const view = await mount(field({ defaultValue: ["news"] }));
    await view.user.press(view.getByRole("button", { name: /^Remove/ }));
    expect(view.queryByText(/news/)).toBeNull();
  });

  it("keeps a read-only field's tokens", async () => {
    const log: string[][] = [];
    const view = await mount(
      field({ isReadOnly: true, defaultValue: ["news"], onChange: (next) => log.push(next) }),
    );
    await view.user.keyboard("{Tab}{Delete}{Tab}{Backspace}art{Enter}");
    expect(log).toEqual([]);
    expect(view.queryByText("×")).toBeNull();
  });

  it("gives a form the tokens and holds back a required field without any", async () => {
    const data: Record<string, FormValue>[] = [];
    const view = await mount(
      h(
        Form,
        { onSubmit: (event) => data.push(event.data) },
        field({ name: "topics", isRequired: true }),
      ),
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(data).toEqual([]);
    await view.user.keyboard("news{Enter}{Enter}");
    expect(data).toEqual([{ topics: ["news"] }]);
  });

  it("names the input from its Label and grows as tokens wrap", async () => {
    const view = await mount(field({ defaultValue: ["alpha", "bravo", "charlie", "delta"] }), {
      columns: 24,
    });
    view.getByRole("textbox", { name: "Topics" });
    for (const token of ["alpha", "bravo", "charlie", "delta"])
      view.getByText(new RegExp(token, "u"));
    await view.user.press(view.getByText("Topics"));
    expect(getFocused()).not.toBeNull();
  });

  it("draws its remove buttons in ASCII", async () => {
    const view = await mount(field({ defaultValue: ["ada"] }), {
      styleEnvironment: { ascii: true },
    });
    expect(view.frame()).not.toContain("×");
  });

  it("fills a one-row box for focus only while its text has it", async () => {
    const view = await mount(
      h(
        TokenField,
        { "aria-label": "Topics", defaultValue: ["ada"] },
        h(TokenInput, { size: "small" }),
      ),
      { columns: 40, rows: 6, painted: true },
    );
    // Beyond the tokens and the text, where only the box paints.
    const box = () => view.cellAt(0, 37).background;
    const resting = box();
    // The first Tab shows the focus on the token.
    await view.user.keyboard("{Tab}");
    expect(box()).toEqual(resting);
    await view.user.keyboard("{Tab}");
    expect(box()).not.toEqual(resting);
  });
});

function Submit(): ReactElement {
  const form = useContext(FormStateContext);
  return h(Button, { onPress: () => form?.submit() }, "Send");
}

function Page(props: { sent: Readonly<Record<string, FormValue>>[] }): ReactElement {
  return h(
    Form,
    { "aria-label": "f", onSubmit: ({ data }) => props.sent.push(data) },
    field({ name: "t", isRequired: true }),
    h(Submit),
  );
}

describe("TokenField draft in a form", () => {
  afterEach(unmountAll);

  it("is a token by the time the submit button is pressed", async () => {
    const sent: Readonly<Record<string, FormValue>>[] = [];
    const view = await mount(h(Page, { sent }));
    await view.user.keyboard("bob");
    await view.user.press(view.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([{ t: ["bob"] }]);
  });

  it("goes with a submit while the text keeps the focus", async () => {
    const sent: Readonly<Record<string, FormValue>>[] = [];
    let form: (() => void) | undefined;
    function Grab(): null {
      const state = useContext(FormStateContext);
      form = () => state?.submit();
      return null;
    }
    const view = await mount(
      h(
        Form,
        { "aria-label": "f", onSubmit: ({ data }) => sent.push(data) },
        field({ name: "t", isRequired: true }),
        h(Grab),
      ),
    );
    await view.user.keyboard("bob");
    form?.();
    expect(sent).toEqual([{ t: ["bob"] }]);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import { Checkbox } from "../src/components/checkbox/index.ts";
import { Switch } from "../src/components/switch/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const rowsOf = async (element: ReactElement, columns = 40): Promise<string[]> => {
  const view = await mount(element, { columns, rows: 8 });
  return view
    .frame()
    .split("\n")
    .map((row) => row.trimEnd())
    .filter((row) => row !== "");
};

describe("controls on a line of text", () => {
  afterEach(unmountAll);

  it("puts an input after the words of its label, twenty columns wide", async () => {
    expect(
      await rowsOf(
        <label>
          Name <input value="bob" />|
        </label>,
      ),
    ).toEqual([`Name bob${" ".repeat(17)}|`]);
    expect(
      await rowsOf(
        <p>
          Note: <textarea value="one" /> end
        </p>,
      ),
    ).toEqual([`Note: one${" ".repeat(18)}end`]);
  });

  it("sizes an input by its class", async () => {
    expect(
      await rowsOf(
        <p>
          Name: <input className="w-[6ch]" value="bob" /> end
        </p>,
      ),
    ).toEqual(["Name: bob    end"]);
  });

  it("keeps a checkbox and a switch between the words around them", async () => {
    expect(
      await rowsOf(
        <p>
          I <Checkbox>agree</Checkbox> now
        </p>,
      ),
    ).toHaveLength(1);
    expect(
      await rowsOf(
        <p>
          Use <Switch>Wi-Fi</Switch> now
        </p>,
      ),
    ).toHaveLength(1);
  });
});

describe("a block of code", () => {
  afterEach(unmountAll);

  it("starts its first line in the column of the others", async () => {
    expect(
      await rowsOf(
        <pre>
          <code>{"one\n  two   z"}</code>
        </pre>,
      ),
    ).toEqual([" one", "   two   z"]);
  });

  it("keeps the padding of code between words", async () => {
    expect(
      await rowsOf(
        <p>
          run <code>ls</code>, then
        </p>,
      ),
    ).toEqual(["run  ls , then"]);
  });
});

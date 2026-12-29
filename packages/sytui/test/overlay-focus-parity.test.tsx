// A test is only worth trusting if a dialog moves the focus under `render()` as it does under
// `run()`: the same keys are sent to both and the same controls must take the focus.
import { useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { Button, Dialog, DialogTrigger, Input, Modal, run, TextField } from "../src/index.ts";
import { render } from "../src/testing.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

/** Tab to the trigger, open the dialog with Enter, move inside it, close it with Escape. */
const KEYS = ["\t", "\r", "\t", "\u001b[27u"] as const;

function focusInto(log: (entry: string) => void) {
  return (control: string) =>
    (isFocused: boolean): void => {
      if (isFocused) log(control);
    };
}

function App({ log }: { readonly log: (entry: string) => void }): ReactElement {
  const [name, setName] = useState("");
  const track = focusInto(log);
  return (
    <DialogTrigger>
      <Button onFocusChange={track("open")}>Rename</Button>
      <Modal>
        <Dialog aria-label="Rename">
          <TextField aria-label="Name" value={name} onChange={setName} autoFocus>
            <Input onFocus={() => log("name")} />
          </TextField>
          <Button onFocusChange={track("save")}>Save</Button>
        </Dialog>
      </Modal>
    </DialogTrigger>
  );
}

function streams(input: TestInput, output: TestOutput) {
  return appOptions(input, output).advanced ?? {};
}

const EXPECTED = ["open", "name", "save", "open"];

describe("overlay focus", () => {
  it("is the same under render() and run()", async () => {
    const tested: string[] = [];
    const view = await render(<App log={(entry) => void tested.push(entry)} />, {
      columns: 40,
      rows: 12,
    });
    for (const key of KEYS) await view.user.keyboard(key);
    await view.unmount();

    const lived: string[] = [];
    const input = new TestInput();
    const output = new TestOutput();
    output.columns = 40;
    output.rows = 12;
    const handle = run(<App log={(entry) => void lived.push(entry)} />, {
      id: "overlay-focus",
      advanced: streams(input, output),
    });
    await handle.whenIdle();
    for (const [index, key] of KEYS.entries()) {
      input.emit("data", Buffer.from(key));
      await eventually(() => expect(lived.length).toBeGreaterThan(index));
      await handle.whenIdle();
    }
    handle.exit();
    await handle.waitUntilExit();

    expect(tested).toEqual(EXPECTED);
    expect(lived).toEqual(EXPECTED);
  });
});

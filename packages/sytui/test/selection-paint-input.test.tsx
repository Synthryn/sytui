import { setImmediate as turn } from "node:timers/promises";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

const TEXT = "one two three four five six seven";

/** SGR mouse report at a zero-based cell. */
const mouse = (code: number, column: number, row: number, final = "M"): Buffer =>
  Buffer.from(`\u001b[<${code};${column + 1};${row + 1}${final}`);

/** An output that says once when it is written to, before the write is confirmed. */
class ToldOutput extends TestOutput {
  onWrite: (() => void) | null = null;

  override write(bytes: Uint8Array): boolean {
    const told = this.onWrite;
    this.onWrite = null;
    told?.();
    return super.write(bytes);
  }
}

async function pressed() {
  const selection = new TextSelectionController({ active: true });
  const input = new TestInput();
  const output = new ToldOutput();
  const app = createHostedApp({
    ...appOptions(input, output),
    element: createElement("text", { selectable: true }, TEXT),
    textSelection: selection,
  });
  await app.start();
  await app.whenIdle();
  input.emit("data", mouse(0, 0, 0));
  await app.whenIdle();
  return { app, input, output, selection };
}

describe("input that arrives while a selection is painted", () => {
  it("is taken after a paint that is being written", async () => {
    const { app, input, output, selection } = await pressed();
    output.onWrite = () => input.emit("data", mouse(32, 6, 0));
    input.emit("data", mouse(32, 2, 0));
    await eventually(() => expect(output.onWrite).toBeNull());
    input.emit("data", mouse(0, 6, 0, "m"));
    await app.whenIdle();
    expect(selection.copy()).toBe("one two");
    await app.close();
  });

  it.each([1, 2, 3, 4, 5])("does not end the app %i turns after the move", async (turns) => {
    const { app, input, selection } = await pressed();
    input.emit("data", mouse(32, 2, 0));
    for (let count = 0; count < turns; count += 1) await turn();
    input.emit("data", mouse(32, 4, 0));
    input.emit("data", mouse(32, 6, 0));
    await app.whenIdle();
    input.emit("data", mouse(0, 6, 0, "m"));
    await app.whenIdle();
    expect(selection.copy()).toBe("one two");
    await app.close();
  });
});

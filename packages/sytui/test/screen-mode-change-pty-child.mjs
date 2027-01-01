import process from "node:process";
import { createElement } from "react";
import { run } from "../dist/index.js";

// Runs one app and, as soon as it has closed, a second one on another screen, as a program does
// whose screen mode is a setting. `x` ends the first app and `q` the second, which then writes the
// keys that both got and how it ended. With `CRASH` an error is thrown between the two.
const { FIRST, SECOND, CRASH } = process.env;
let keys = "";
process.stdout.write(`\u001b]9;sytui-pid:${process.pid}\u0007`);

async function show(name, screenMode, leave) {
  const onKeyDown = (event) => {
    keys += event.key;
    if (event.key === leave) handle.exit();
  };
  const handle = run(
    createElement("view", { focusable: true, autoFocus: true, onKeyDown }, `${name}-ready`),
    { advanced: { screenMode, mouseCapture: "capture" } },
  );
  return await handle.waitUntilExit();
}

await show("first", FIRST, "x");
if (CRASH !== undefined) throw new Error("between the apps");
const { signal } = await show("second", SECOND, "q");
process.stdout.write(`\u001b]9;sytui-keys:${keys}:${signal}\u0007`);

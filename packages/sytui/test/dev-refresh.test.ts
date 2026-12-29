import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDev, type SytuiDevSession } from "../src/dev.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TESTING = pathToFileURL(join(HERE, "../src/testing.ts")).href;

function found(pattern: RegExp, output: string): RegExpMatchArray {
  const match = pattern.exec(output);
  if (match === null) throw new Error(output);
  return match;
}

describe("sytui dev with Fast Refresh", () => {
  let directory = "";
  let session: SytuiDevSession | undefined;
  afterEach(async () => {
    await session?.stop();
    rmSync(directory, { recursive: true, force: true });
  });

  it("keeps state across an edit and shows a syntax error over the running app", async () => {
    // Inside the package, so the app resolves React and the refresh packages.
    directory = mkdtempSync(join(HERE, ".dev-refresh-"));
    const counter = join(directory, "counter.ts");
    writeFileSync(
      join(directory, "app.ts"),
      `import { createElement } from "react";
import { render } from ${JSON.stringify(TESTING)};
import { Counter } from "./counter";
const view = await render(createElement(Counter), { columns: 60, rows: 10 });
let last = "";
setInterval(() => {
  const text = view.screen.queryAllByText(/./).map((match) => match.text).join("|");
  if (text !== last) console.log(JSON.stringify((last = text)));
}, 20);
`,
    );
    writeFileSync(
      counter,
      `import { createElement, useState } from "react";
const LABEL = "one";
export function Counter() {
  const [born] = useState(() => Date.now());
  return createElement("span", null, LABEL + " " + born);
}
`,
    );
    const edit = (from: string, to: string): void =>
      writeFileSync(counter, readFileSync(counter, "utf8").replace(from, to));
    let output = "";
    let starts = 0;
    session = runDev({
      entry: "app.ts",
      watch: [],
      appArguments: [],
      cwd: directory,
      log: () => undefined,
      onStart: () => (starts += 1),
      onOutput: (_stream, chunk) => (output += chunk),
    });
    const see = (pattern: RegExp): Promise<RegExpMatchArray> =>
      vi.waitFor(() => found(pattern, output), { timeout: 15_000 });

    const born = (await see(/"one (\d+)"/u))[1];
    edit('"one"', '"two"');
    await see(new RegExp(`"two ${born}"`, "u"));
    edit("return createElement", "return createElement(");
    await see(/update failed[^\n]*counter\.ts/su);
    edit("return createElement(", "return createElement");
    edit('"two"', '"three"');
    await see(new RegExp(`"three ${born}"`, "u"));
    expect(starts).toBe(1);
  }, 60_000);
});

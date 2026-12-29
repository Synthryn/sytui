import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDev, type SytuiDevSession } from "../src/dev.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TESTING = pathToFileURL(join(HERE, "../src/testing.ts")).href;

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
    const see = (pattern: RegExp): Promise<string> =>
      vi.waitFor(
        () => {
          expect(output).toMatch(pattern);
          return String(pattern.exec(output)?.[1]);
        },
        { timeout: 15_000 },
      );

    const born = await see(/"one (\d+)"/u);
    edit('"one"', '"two"');
    await see(new RegExp(`"two ${born}"`, "u"));
    edit("return createElement", "return createElement(");
    await see(/update failed[^\n]*counter\.ts/su);
    edit("return createElement(", "return createElement");
    edit('"two"', '"three"');
    await see(new RegExp(`"three ${born}"`, "u"));
    expect(starts).toBe(1);
  }, 60_000);

  it("applies the good files of a batch once the broken one is fixed", async () => {
    directory = mkdtempSync(join(HERE, ".dev-refresh-"));
    const part = (name: string, component: string, label: string): void =>
      writeFileSync(
        join(directory, name),
        `import { createElement } from "react";
export const ${component} = () => createElement("span", null, "${label}");
`,
      );
    writeFileSync(
      join(directory, "app.ts"),
      `import { createElement } from "react";
import { render } from ${JSON.stringify(TESTING)};
import { A } from "./a";
import { B } from "./b";
const view = await render(createElement("div", null, createElement(A), createElement(B)));
let last = "";
setInterval(() => {
  const text = view.screen.queryAllByText(/./).map((match) => match.text).join("|");
  if (text !== last) console.log(JSON.stringify((last = text)));
}, 20);
`,
    );
    part("a.ts", "A", "a=1");
    part("b.ts", "B", "b=1");
    let output = "";
    session = runDev({
      entry: "app.ts",
      watch: [],
      appArguments: [],
      cwd: directory,
      log: (line) => void (output += line),
      onOutput: (_stream, chunk) => (output += chunk),
    });
    const seeBoth = (pattern: RegExp): Promise<void> =>
      vi.waitFor(() => expect(output).toMatch(pattern), { timeout: 30_000 });

    await seeBoth(/b=1/u);
    part("a.ts", "A", "a=2");
    writeFileSync(join(directory, "b.ts"), "export const B = (;\n");
    await seeBoth(/update failed/u);
    part("b.ts", "B", "b=3");
    await seeBoth(/a=2[^\n]*b=3/u);
  }, 90_000);
});

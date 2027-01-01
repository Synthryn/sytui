import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import { afterAll, describe, expect, it } from "vitest";
import plugin, { createPlugin } from "../src/lint.ts";

const PLUGIN = fileURLToPath(new URL("../src/lint.ts", import.meta.url));
const OXLINT = fileURLToPath(new URL("../../../node_modules/oxlint/bin/oxlint", import.meta.url));
const IMPORT = 'import { Button, TextField, Input, defineKeymap } from "@synthryn/sytui";\n';

const directory = mkdtempSync(join(tmpdir(), "sytui-lint-"));

interface Finding {
  readonly code: string;
  readonly message: string;
}

/** The plugin's findings on `source`, as oxlint reports them. */
function lint(
  name: string,
  source: string,
): { readonly failed: boolean; readonly findings: Finding[] } {
  const file = join(directory, `${name}.tsx`);
  const config = join(directory, `${name}.json`);
  writeFileSync(file, IMPORT + source);
  writeFileSync(
    config,
    JSON.stringify({
      jsPlugins: [PLUGIN],
      categories: {},
      plugins: [],
      rules: plugin.configs.recommended.rules,
    }),
  );
  let output: string;
  let failed = false;
  try {
    output = execFileSync(process.execPath, [OXLINT, "-c", config, "--format", "json", file], {
      encoding: "utf8",
    });
  } catch (error: unknown) {
    failed = true;
    output = String(Reflect.get(Object(error), "stdout"));
  }
  const report: unknown = JSON.parse(output);
  const diagnostics: unknown = Reflect.get(Object(report), "diagnostics");
  const findings = (Array.isArray(diagnostics) ? diagnostics : [])
    .map((entry: object) => ({
      code: String(Reflect.get(entry, "code")),
      message: String(Reflect.get(entry, "message")),
    }))
    .filter((finding) => finding.code.startsWith("sytui("));
  return { failed, findings };
}

/** The plugin's findings on `source`, as ESLint reports them under the recommended config. */
function eslint(source: string): Finding[] {
  return new Linter()
    .verify(
      IMPORT + source,
      [
        {
          files: ["**/*.jsx"],
          languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
        },
        { files: ["**/*.jsx"], ...plugin.configs.recommended },
      ],
      { filename: "app.jsx" },
    )
    .map((entry) => ({ code: String(entry.ruleId), message: entry.message }));
}

const HABITS = `export const a = (
  <div className="flex-col gap-2">
    Total: <span>1</span>
    <Button className={() => "bg-primary"}>Go</Button>
    <Button size="small" className="h-12" />
    <TextField aria-label="n"><Input defaultValue="x" /></TextField>
    <div onClick={() => {}}>press</div>
    <select />
  </div>
);
export const k = defineKeymap([{ id: "a", title: "A", source: "application", keys: "ctrl-k" }]);
export const s = defineKeymap([
  { id: "a", title: "A", source: "application", keys: "g" },
  { id: "b", title: "B", source: "application", keys: "g g" },
]);`;

/** Each finding as its rule and message; the two linters spell the rule's name differently. */
const ruleAndMessage = (findings: readonly Finding[]): string[] =>
  findings
    .map((finding) => `${finding.code.replace(/^sytui[(/]([^)]*)\)?$/u, "$1")}: ${finding.message}`)
    .toSorted();

const rulesOf = (findings: readonly Finding[]): string[] =>
  findings.map((finding) => finding.code.replace(/^sytui\((.*)\)$/u, "$1")).toSorted();

describe("lint plugin", () => {
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("fails oxlint on a class that is not one, with the nearest name", () => {
    const { failed, findings } = lint(
      "misspelled",
      'export const a = <div className="flex bg-primry hover:itmes-center peer group/x" />;',
    );
    expect(failed).toBe(true);
    expect(findings.map((finding) => finding.message).toSorted()).toEqual([
      '"bg-primry" is not a class. Did you mean "bg-primary"?',
      '"hover:itmes-center" is not a class. Did you mean "hover:items-center"?',
    ]);
  });

  it("quotes control characters of the linted source as escapes", () => {
    const { findings } = lint(
      "control",
      'export const a = <div className={"flex \\u001b]52;c;aGk=\\u0007"} />;',
    );
    expect(findings.map((finding) => finding.message)).toEqual([
      expect.stringContaining("\\u{1b}]52;c;aGk=\\u{7}"),
    ]);
    expect(findings.map((finding) => finding.message).join("")).not.toMatch(/\p{Cc}/u);
  });

  it("reads no half class out of a concatenation and no keymap out of other objects", () => {
    const { findings } = lint(
      "unrelated",
      `const tone = "primary";
      export const a = <div className={"flex bg-" + tone + " p-1"} />;
      export const config = { keymap: {} };`,
    );
    expect(findings).toEqual([]);
  });

  it("checks the keymap handed to run", () => {
    const { findings } = lint(
      "started",
      `import { run as start } from "@synthryn/sytui";
      start(<div />, { keymap: [{ id: "a", title: "A", source: "application", keys: "ctrl-k" }] });`,
    );
    expect(rulesOf(findings)).toEqual(["keymap"]);
  });

  it("reports the habits that do not work in a terminal", () => {
    const { findings } = lint("habits", HABITS);
    expect(rulesOf(findings)).toEqual([
      "flex-needs-flex",
      "focus-lost",
      "keymap",
      "keymap",
      "name-controls",
      "no-control-height",
      "no-inert-tag",
      "no-inert-tag",
      "use-component",
    ]);
  });

  it("reports the same under ESLint as under oxlint", () => {
    const source = `${HABITS}\nexport const b = <div className="flex bg-primry" />;`;
    const reported = ruleAndMessage(eslint(source));
    expect(reported).toEqual(ruleAndMessage(lint("both", source).findings));
    expect(reported).toContainEqual(expect.stringContaining('known-class: "bg-primry"'));
  });

  it("stays quiet about code that works", () => {
    const { failed, findings } = lint(
      "clean",
      `export const a = (
        <div className="flex flex-col gap-2">
          <p>Total: <span>1</span></p>
          <div>Total: <span>1</span> <b>of 2</b></div>
          <Button className={({ isFocusVisible }) => (isFocusVisible ? "underline" : "")}>Go</Button>
          <Button className={({ defaultClassName }) => \`\${defaultClassName} w-full\`}>Go</Button>
          <Button size="small" className="bg-accent" aria-label="x" />
          <TextField>{() => <Input />}</TextField>
        </div>
      );
      export const k = defineKeymap([{ id: "a", title: "A", source: "application", keys: ["ctrl+k", "g g"] }]);`,
    );
    expect(findings).toEqual([]);
    expect(failed).toBe(false);
  });

  it("knows the colours of the app's theme", async () => {
    const own = await createPlugin({ theme: "@theme { --color-brand: #09f; }" });
    const reported: string[] = [];
    const visitors = own.rules["known-class"]?.create({
      report: (finding) => reported.push(finding.message),
      sourceCode: { getText: () => "" },
    });
    visitors?.["JSXAttribute"]?.({
      type: "JSXAttribute",
      name: { type: "JSXIdentifier", name: "className" },
      value: { type: "Literal", value: "bg-brand text-brnad" },
    });
    expect(reported).toEqual(['"text-brnad" is not a class. Did you mean "text-brand"?']);
  });
});
